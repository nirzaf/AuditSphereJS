import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { partnerAssignmentAt } from '../governance/public.js';

type EqrClient = Prisma.TransactionClient;

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');

/**
 * Revision 2.3 M2-03: the engagement Partner records whether an engagement quality review is
 * required, why, and (when required) the eligible independent reviewer.
 */
export const recordEqrApplicabilitySchema = z.strictObject({
  required: z.boolean(),
  rationale: z.string().trim().min(10).max(4000),
  reviewerUserId: uuid.nullable(),
  requestKey: uuid,
  expectedVersion: z.number().int().min(0),
});

/** States after which the applicability decision is part of the signed record and can no longer change. */
const FROZEN_STATES = new Set(['DELIVERABLE_RELEASE', 'COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY']);
const reviewerOptionWindow = 40;

type ApplicabilityEditContext = { state: string; serviceRoute: string | null; clientStatus: string; openHolds: number };

/** Display eligibility only. The existing write still locks and rechecks every scope, role and state. */
export async function canEditEqrApplicability(tx: EqrClient, scope: Scope, actorId: string, memberRole: string,
  context: ApplicabilityEditContext, at: Date): Promise<boolean> {
  return memberRole === 'APPROVER' && context.serviceRoute === 'FinancialStatementAudit' &&
    !FROZEN_STATES.has(context.state) && context.clientStatus !== 'ARCHIVED' && context.openHolds === 0 &&
    await hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope, at) && !!await partnerAssignmentAt(tx, scope, actorId, at);
}


export type EqrGateCode = 'EQR_APPLICABILITY_MISSING' | 'EQR_INCOMPLETE';

export type EqrSigningEvidence = {
  applicabilityId: string | null;
  required: boolean | null;
  reviewerUserId: string | null;
  decisionId: string | null;
  /** When the required review concurred; the report cannot carry an earlier date. */
  concurredAt: Date | null;
  unmet: { code: EqrGateCode; message: string } | null;
};

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

/** Latest applicability decision for the engagement, or null when none has been recorded. */
export async function currentEqrApplicability(client: EqrClient, scope: Scope) {
  return client.auditEqrApplicability.findFirst({
    where: scope,
    orderBy: { version: 'desc' },
  });
}

/**
 * Reasons the user cannot act as the independent quality reviewer: the engagement Partner, anyone who
 * prepared, tailored or reviewed workprogram procedures, submitted or approved the workprogram, compiled
 * the SRM, recorded the Partner clearance or authored the opinion. Empty means eligible.
 */
export async function eqrIndependenceConflicts(client: EqrClient, scope: Scope, userId: string, at = new Date()) {
  const [partner, adoption, procedureWork, submission, approval, srm, clearance, opinion] = await Promise.all([
    partnerAssignmentAt(client, scope, userId, at),
    client.auditWorkprogramAdoption.count({ where: { ...scope, adoptedByUserId: userId } }),
    client.auditWorkprogramProcedureEvent.count({ where: { ...scope, actorUserId: userId } }),
    client.auditWorkprogramSubmission.count({ where: { ...scope, submittedByUserId: userId } }),
    client.auditWorkprogramApproval.count({ where: { ...scope, approvedByUserId: userId } }),
    client.summaryReviewMemorandum.count({ where: { ...scope, compiledByUserId: userId } }),
    client.auditPartnerClearance.count({ where: { ...scope, partnerUserId: userId } }),
    client.auditOpinionRecord.count({ where: { ...scope, recordedByUserId: userId } }),
  ]);
  const reasons: string[] = [];
  if (partner) reasons.push('is the engagement Partner');
  if (adoption || procedureWork) reasons.push('adopted, tailored, prepared or reviewed workprogram procedures');
  if (submission) reasons.push('submitted the workprogram');
  if (approval) reasons.push('approved the workprogram as Manager reviewer');
  if (srm) reasons.push('compiled the summary review memorandum');
  if (clearance) reasons.push('recorded the Partner clearance');
  if (opinion) reasons.push('authored the audit opinion');
  return reasons;
}

async function requireEligibleReviewer(tx: Prisma.TransactionClient, scope: Scope, reviewerUserId: string, at: Date) {
  const membership = await tx.membership.findFirst({
    where: { ...scope, userId: reviewerUserId, role: { in: ['REVIEWER', 'APPROVER'] }, user: { active: true } },
    select: { userId: true },
  });
  if (!membership || !await hasCapability(tx, reviewerUserId, 'LIFECYCLE_COMMAND', scope, at)) {
    throw new UiError(409, 'EQR_REVIEWER_INELIGIBLE',
      'The quality reviewer needs an active reviewer or approver membership and scoped lifecycle authority on this engagement');
  }
  const conflicts = await eqrIndependenceConflicts(tx, scope, reviewerUserId, at);
  if (conflicts.length) {
    throw new UiError(409, 'EQR_REVIEWER_INELIGIBLE', `The quality reviewer is not independent: the user ${conflicts.join('; ')}`);
  }
}

/**
 * Records a new version of the engagement's EQR applicability decision. Only the effective engagement
 * Partner decides; a required review names an eligible independent reviewer.
 */
export async function recordEqrApplicability(
  actorId: string,
  engagementId: string,
  input: unknown,
  lockEngagement: (tx: Prisma.TransactionClient, engagementId: string) => Promise<{ id: string; firmId: string; clientId: string; state: string }>,
  authorize: (tx: Prisma.TransactionClient, scope: Scope, actorId: string) => Promise<void>,
) {
  const body = parseOrThrow(recordEqrApplicabilitySchema, input);
  if (body.required !== (body.reviewerUserId !== null)) {
    throw new UiError(400, 'request.invalid', body.required
      ? 'A required engagement quality review needs a named reviewer'
      : 'Do not name a reviewer when no engagement quality review is required');
  }

  return db.$transaction(async (tx) => {
    const engagement = await lockEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await authorize(tx, scope, actorId);
    const now = new Date();
    if (!await partnerAssignmentAt(tx, scope, actorId, now)) {
      throw new UiError(403, 'access.denied', 'Only the effective engagement Partner records whether an engagement quality review is required');
    }

    const existing = await tx.auditEqrApplicability.findUnique({ where: { requestKey: body.requestKey } });
    if (existing) {
      const same = existing.engagementId === engagement.id && existing.decidedByUserId === actorId &&
        existing.version === body.expectedVersion + 1 && existing.required === body.required &&
        existing.rationale === body.rationale && existing.reviewerUserId === body.reviewerUserId;
      if (!same) throw new UiError(409, 'idempotency.conflict', 'This applicability request key was already used with a different payload');
      return { id: existing.id, version: existing.version, required: existing.required, reviewerUserId: existing.reviewerUserId };
    }

    if (FROZEN_STATES.has(engagement.state)) {
      throw new UiError(409, 'state.conflict', `The EQR applicability decision is read-only after report authorization (current: ${engagement.state})`);
    }
    const current = await currentEqrApplicability(tx, scope);
    if ((current?.version ?? 0) !== body.expectedVersion) {
      throw new UiError(409, 'EQR_APPLICABILITY_STALE', 'The EQR applicability decision changed; refresh before recording a new one');
    }
    if (body.reviewerUserId) await requireEligibleReviewer(tx, scope, body.reviewerUserId, now);

    const record = await tx.auditEqrApplicability.create({
      data: {
        id: randomUUID(),
        ...scope,
        version: body.expectedVersion + 1,
        requestKey: body.requestKey,
        required: body.required,
        rationale: body.rationale,
        reviewerUserId: body.reviewerUserId,
        decidedByUserId: actorId,
      },
      select: { id: true, version: true, required: true, reviewerUserId: true },
    });
    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_EQR_APPLICABILITY_RECORDED',
        payload: {
          applicabilityId: record.id,
          version: record.version,
          required: record.required,
          reviewerUserId: record.reviewerUserId,
          previousApplicabilityId: current?.id ?? null,
        },
      },
    });
    return record;
  });
}

/**
 * Report signing evidence for M2-03 / AC-10: the applicability decision exists and, when a review is
 * required, the assigned reviewer is still independent and their latest decision concurs with the exact
 * report digest being signed, recorded after the current applicability decision.
 */
export async function eqrSigningEvidence(client: EqrClient, scope: Scope, reportSha256: string | null, at = new Date()): Promise<EqrSigningEvidence> {
  const applicability = await currentEqrApplicability(client, scope);
  if (!applicability) {
    return {
      applicabilityId: null, required: null, reviewerUserId: null, decisionId: null, concurredAt: null,
      unmet: { code: 'EQR_APPLICABILITY_MISSING', message: 'Record whether an engagement quality review is required before the report is signed' },
    };
  }
  const base = { applicabilityId: applicability.id, required: applicability.required, reviewerUserId: applicability.reviewerUserId };
  if (!applicability.required || !applicability.reviewerUserId) return { ...base, decisionId: null, concurredAt: null, unmet: null };

  const incomplete = (message: string, decisionId: string | null = null): EqrSigningEvidence =>
    ({ ...base, decisionId, concurredAt: null, unmet: { code: 'EQR_INCOMPLETE', message } });
  const conflicts = await eqrIndependenceConflicts(client, scope, applicability.reviewerUserId, at);
  if (conflicts.length) {
    return incomplete(`The assigned quality reviewer is no longer independent (the user ${conflicts.join('; ')}); assign an eligible reviewer`);
  }
  const decision = await client.auditEqrDecision.findFirst({
    where: scope,
    orderBy: { caseRevision: 'desc' },
    select: { id: true, status: true, reviewerUserId: true, reportSha256: true, decidedAt: true },
  });
  if (!decision || decision.reviewerUserId !== applicability.reviewerUserId || decision.decidedAt < applicability.decidedAt) {
    return incomplete('The required engagement quality review has no decision from the assigned reviewer', decision?.id ?? null);
  }
  if (decision.status !== 'CONCURRED') {
    return incomplete(`The required engagement quality review is ${decision.status}; a concurrence is required before signing`, decision.id);
  }
  if (!reportSha256 || decision.reportSha256 !== reportSha256) {
    return incomplete('The quality reviewer concurred with a different report version; the current report needs a new concurrence', decision.id);
  }
  return { ...base, decisionId: decision.id, concurredAt: decision.decidedAt, unmet: null };
}

/** Read model for the completion screen: the current decision, its history and the signing gate. */
export async function getEqrApplicability(actorId: string, engagementId: string) {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
  return db.$transaction(async (tx) => {
    const engagement = await tx.engagement.findUnique({ where: { id: idParsed.data },
      select: { id: true, firmId: true, clientId: true, state: true, serviceRoute: true, client: { select: { status: true } } } });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const member = await tx.membership.findFirst({ where: { ...scope, userId: actorId, user: { active: true } }, select: { role: true } });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Engagement read access is required');
    }
    const [history, opinion] = await Promise.all([
      tx.auditEqrApplicability.findMany({
        where: scope,
        orderBy: { version: 'desc' },
        select: { id: true, version: true, required: true, rationale: true, reviewerUserId: true, decidedByUserId: true, decidedAt: true },
      }),
      tx.auditOpinionRecord.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { reportDigest: true } }),
    ]);
    const now = new Date();
    const gate = await eqrSigningEvidence(tx, scope, opinion?.reportDigest ?? null, now);
    const decisions = history.map((h) => ({ ...h, decidedAt: h.decidedAt.toISOString() }));
    const openHolds = member.role === 'APPROVER' ? await tx.engagementHold.count({ where: { ...scope, releasedAt: null } }) : 0;
    const canRecord = await canEditEqrApplicability(tx, scope, actorId, member.role, {
      state: engagement.state, serviceRoute: engagement.serviceRoute, clientStatus: engagement.client.status, openHolds,
    }, now);
    const candidates = canRecord ? await tx.membership.findMany({
      where: { ...scope, userId: { not: actorId }, role: { in: ['REVIEWER', 'APPROVER'] }, user: { active: true } },
      orderBy: { userId: 'asc' }, take: reviewerOptionWindow + 1,
      select: { userId: true, user: { select: { displayName: true } } },
    }) : [];
    const reviewersAvailable = canRecord && candidates.length <= reviewerOptionWindow;
    const reviewers: { userId: string; name: string }[] = [];
    if (reviewersAvailable) for (const candidate of candidates) {
      try {
        await requireEligibleReviewer(tx, scope, candidate.userId, now);
        reviewers.push({ userId: candidate.userId, name: candidate.user.displayName?.trim().slice(0, 200) || candidate.userId });
      } catch (error) {
        if (!(error instanceof UiError) || (error.getResponse() as { code?: string }).code !== 'EQR_REVIEWER_INELIGIBLE') throw error;
      }
    }
    return {
      current: decisions[0] ?? null,
      history: decisions,
      canRecord,
      reviewersAvailable,
      reviewers,
      signingGate: gate.unmet ? { ready: false, code: gate.unmet.code, message: gate.unmet.message } : { ready: true, code: null, message: null },
    };
  });
}

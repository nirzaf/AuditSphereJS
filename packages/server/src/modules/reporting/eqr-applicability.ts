import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import { onSeparatedTeam } from '../../platform/team-separation.js';
import { UiError } from '../../platform/ui-errors.js';
import { currentPublicInterest, isQualityPartner, partnerAssignmentAt } from '../governance/public.js';
import { settingsAt } from '../../platform/firm-settings.js';
import { recordedMaterialUncertainty } from '../fieldwork/public.js';
import { opinionsSinceReturn } from './partner-return.js';

type EqrClient = Prisma.TransactionClient;

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');

/** The firm's list of cases that always need an engagement quality review (R23-D09). */
export const EQR_CRITERIA = ['PUBLIC_INTEREST_CLIENT', 'REQUIRED_BY_LAW', 'MODIFIED_OPINION', 'GOING_CONCERN_UNCERTAINTY',
  'PRIOR_YEAR_RESTATED', 'DIFFERENCE_OF_OPINION', 'HIGH_RISK_FIRST_YEAR', 'OVERSEAS_COMPONENTS', 'FEE_CONCENTRATION'] as const;
export type EqrCriterion = (typeof EQR_CRITERIA)[number];
const CRITERION_TEXT: Readonly<Record<EqrCriterion, string>> = {
  PUBLIC_INTEREST_CLIENT: 'the client is a public-interest entity', REQUIRED_BY_LAW: 'the law requires a review',
  MODIFIED_OPINION: 'the opinion is modified', GOING_CONCERN_UNCERTAINTY: 'there is material uncertainty about going concern',
  PRIOR_YEAR_RESTATED: 'prior-year figures are restated', DIFFERENCE_OF_OPINION: 'the team has an unresolved difference of opinion',
  HIGH_RISK_FIRST_YEAR: 'this is the first year of a high-risk client', OVERSEAS_COMPONENTS: 'the group has material overseas components',
  FEE_CONCENTRATION: 'the client is above the firm\'s limit for one client\'s share of total fees',
};
const criteriaText = (criteria: readonly EqrCriterion[]) => criteria.map(item => CRITERION_TEXT[item]).join('; ');

/** A firm partner, or a registered auditor from outside the firm when nobody in the firm qualifies. */
export const REVIEWER_BASES = ['FIRM_PARTNER', 'EXTERNAL_REGISTERED_AUDITOR'] as const;
type ReviewerBasis = (typeof REVIEWER_BASES)[number];

/** Marks the access an appointment gives, so ending the appointment removes exactly that access. */
const APPOINTMENT_REASON = 'Engagement quality review appointment';
const APPOINTMENT_CAPABILITIES = ['ENGAGEMENT_READ', 'EQR_REVIEW'] as const;

/**
 * Revision 2.3 M2-03 and R23-D09: the quality partner records whether an engagement quality review is
 * required, which of the firm's criteria apply, why, and (when required) the reviewer they appoint.
 */
export const recordEqrApplicabilitySchema = z.strictObject({
  required: z.boolean(),
  criteria: z.array(z.enum(EQR_CRITERIA)).max(EQR_CRITERIA.length).refine(items => new Set(items).size === items.length, 'Select each criterion once'),
  rationale: z.string().trim().min(10).max(4000),
  reviewerUserId: uuid.nullable(),
  reviewerBasis: z.enum(REVIEWER_BASES).nullable(),
  requestKey: uuid,
  expectedVersion: z.number().int().min(0),
});

/** States after which the applicability decision is part of the signed record and can no longer change. */
const FROZEN_STATES = new Set(['DELIVERABLE_RELEASE', 'COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY']);
export const eqrDecisionClosed = (state: string) => FROZEN_STATES.has(state);
const reviewerOptionWindow = 40;

type ApplicabilityEditContext = { state: string; serviceRoute: string | null; clientStatus: string; openHolds: number };

/** Whether the user has ever been an engagement Partner on this engagement. */
async function wasEngagementPartner(tx: EqrClient, scope: Scope, userId: string) {
  return await tx.engagementStaffAssignment.count({ where: { ...scope, userId, staffingLevel: 'ENGAGEMENT_PARTNER' } }) > 0;
}

/** Display eligibility only. The write still locks and rechecks every scope, authority and state. */
export async function canEditEqrApplicability(tx: EqrClient, scope: Scope, actorId: string,
  context: ApplicabilityEditContext, at: Date): Promise<boolean> {
  return context.serviceRoute === 'FinancialStatementAudit' && !FROZEN_STATES.has(context.state) &&
    context.clientStatus !== 'ARCHIVED' && context.openHolds === 0 &&
    await isQualityPartner(tx, scope.firmId, actorId, at) && !await wasEngagementPartner(tx, scope, actorId);
}

/**
 * The criteria the engagement's own records already establish. The quality partner adds the others, which are
 * judgements or facts held outside the file.
 */
export async function recordedCriteria(tx: EqrClient, scope: Scope): Promise<EqrCriterion[]> {
  const [marker, opinion, clearance, uncertainty, engagement] = await Promise.all([
    currentPublicInterest(tx, scope),
    tx.auditOpinionRecord.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { opinionType: true } }),
    // R23-D05: a missing Critical reply already means a modified opinion, before the opinion itself is recorded.
    tx.auditPartnerClearance.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { opinionEffect: true } }),
    recordedMaterialUncertainty(tx, scope),
    tx.engagement.findUniqueOrThrow({ where: { id: scope.engagementId }, select: { periodStart: true } }),
  ]);
  const start = engagement.periodStart;
  // The comparative year is the period that ends just before this engagement's own period starts.
  const restated = start !== null && await tx.clientPeriodRestatement.count({ where: { firmId: scope.firmId, clientId: scope.clientId,
    approval: { isNot: null }, period: { endDate: { lt: start, gte: new Date(start.getTime() - 31 * 86_400_000) } } } }) > 0;
  const found = new Set<EqrCriterion>();
  if (marker?.publicInterest) found.add('PUBLIC_INTEREST_CLIENT');
  if ((opinion && opinion.opinionType !== 'UNMODIFIED') || clearance?.opinionEffect) found.add('MODIFIED_OPINION');
  if (uncertainty) found.add('GOING_CONCERN_UNCERTAINTY');
  if (restated) found.add('PRIOR_YEAR_RESTATED');
  return EQR_CRITERIA.filter(item => found.has(item));
}

export type EqrGateCode = 'EQR_APPLICABILITY_MISSING' | 'EQR_REVIEW_MANDATORY' | 'EQR_INCOMPLETE';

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

/** When a former engagement Partner of this client may review it, or null when there is nothing to wait for. */
async function coolingOffEnds(client: EqrClient, scope: Scope, userId: string, at: Date): Promise<Date | null> {
  const [assignments, approvals] = await Promise.all([
    client.engagementStaffAssignment.findMany({ where: { firmId: scope.firmId, clientId: scope.clientId, userId,
      staffingLevel: 'ENGAGEMENT_PARTNER', assignedAt: { lte: at } }, select: { engagementId: true, revokedAt: true } }),
    client.auditReportSignatureApproval.findMany({ where: { firmId: scope.firmId, clientId: scope.clientId, partnerUserId: userId },
      select: { engagementId: true, approvedAt: true } }),
  ]);
  const ends = approvals.map(row => row.approvedAt);
  if (assignments.length) {
    const archived = new Set((await client.engagement.findMany({ where: { id: { in: assignments.map(row => row.engagementId) },
      state: 'ARCHIVED_READ_ONLY' }, select: { id: true } })).map(row => row.id));
    for (const row of assignments) {
      // An assignment left open on a closed file ended with the last report that person signed on it.
      const signed = approvals.filter(item => item.engagementId === row.engagementId).map(item => item.approvedAt.getTime());
      ends.push(row.revokedAt ?? (archived.has(row.engagementId) && signed.length ? new Date(Math.max(...signed)) : at));
    }
  }
  if (!ends.length) return null;
  const until = new Date(Math.max(...ends.map(value => value.getTime())));
  // Two years, or longer if the firm says so (platform/settings-catalogue.ts).
  until.setUTCFullYear(until.getUTCFullYear() + Number((await settingsAt(client, scope.firmId, 'QUALITY', at)).reviewerBreakYears));
  return until > at ? until : null;
}

/**
 * Reasons the user cannot act as the independent quality reviewer: the engagement Partner, anyone on the
 * engagement team, a former engagement Partner of this client inside the cooling-off time, anyone who prepared,
 * tailored or reviewed workprogram procedures, submitted or approved the workprogram, compiled the SRM, recorded
 * the Partner clearance, authored the opinion or prepares the client's accounts. Empty means eligible.
 */
export async function eqrIndependenceConflicts(client: EqrClient, scope: Scope, userId: string, at = new Date()) {
  const [partner, staffed, working, coolingOff, adoption, procedureWork, submission, approval, srm, clearance, opinion, accounts] = await Promise.all([
    partnerAssignmentAt(client, scope, userId, at),
    client.engagementStaffAssignment.count({ where: { ...scope, userId } }),
    client.roleGrant.count({ where: { ...scope, userId, capability: { notIn: [...APPOINTMENT_CAPABILITIES] },
      revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] } }),
    coolingOffEnds(client, scope, userId, at),
    client.auditWorkprogramAdoption.count({ where: { ...scope, adoptedByUserId: userId } }),
    client.auditWorkprogramProcedureEvent.count({ where: { ...scope, actorUserId: userId } }),
    client.auditWorkprogramSubmission.count({ where: { ...scope, submittedByUserId: userId } }),
    client.auditWorkprogramApproval.count({ where: { ...scope, approvedByUserId: userId } }),
    client.summaryReviewMemorandum.count({ where: { ...scope, compiledByUserId: userId } }),
    client.auditPartnerClearance.count({ where: { ...scope, partnerUserId: userId } }),
    client.auditOpinionRecord.count({ where: { ...scope, recordedByUserId: userId } }),
    onSeparatedTeam(client, scope, userId),
  ]);
  const reasons: string[] = [];
  if (partner) reasons.push('is the engagement Partner');
  else if (staffed || working) reasons.push('is or was on the engagement team');
  if (coolingOff && !partner) {
    reasons.push(`was an engagement Partner for this client and may review it from ${coolingOff.toISOString().slice(0, 10)}`);
  }
  if (adoption || procedureWork) reasons.push('adopted, tailored, prepared or reviewed workprogram procedures');
  if (submission) reasons.push('submitted the workprogram');
  if (approval) reasons.push('approved the workprogram as Manager reviewer');
  if (srm) reasons.push('compiled the summary review memorandum');
  if (clearance) reasons.push('recorded the Partner clearance');
  if (opinion) reasons.push('authored the audit opinion');
  if (accounts) reasons.push("prepares or prepared this client's accounts");
  return reasons;
}

const REVIEWER_ROLES = ['REVIEWER', 'APPROVER'];

/** A firm partner today, or a person from outside the firm. Other staff of the firm have neither basis. */
async function reviewerBasisOf(tx: EqrClient, firmId: string, userId: string, at: Date): Promise<ReviewerBasis | null> {
  const day = new Date(at.toISOString().slice(0, 10));
  const [user, grades, assignments] = await Promise.all([
    tx.user.findFirst({ where: { id: userId, active: true, role: { in: REVIEWER_ROLES },
      OR: [{ grants: { some: { firmId } } }, { firmIdentityBindings: { some: { firmId } } }] }, select: { id: true } }),
    tx.practiceStaffGradeAssignment.findMany({ where: { firmId, userId }, select: { grade: true, effectiveFrom: true, effectiveTo: true } }),
    tx.engagementStaffAssignment.count({ where: { firmId, userId } }),
  ]);
  if (!user) return null;
  const current = grades.filter(row => row.effectiveFrom <= day && (row.effectiveTo === null || row.effectiveTo > day));
  if (current.length === 1 && current[0]?.grade === 'ENGAGEMENT_PARTNER') return 'FIRM_PARTNER';
  return grades.length === 0 && assignments === 0 ? 'EXTERNAL_REGISTERED_AUDITOR' : null;
}

const ineligible = (message: string) => new UiError(409, 'EQR_REVIEWER_INELIGIBLE', message);

async function requireEligibleReviewer(tx: Prisma.TransactionClient, scope: Scope, reviewerUserId: string, at: Date): Promise<ReviewerBasis> {
  // Name the conflict first: it says more than a missing grade does.
  const conflicts = await eqrIndependenceConflicts(tx, scope, reviewerUserId, at);
  if (conflicts.length) throw ineligible(`The quality reviewer is not independent: the user ${conflicts.join('; ')}`);
  const basis = await reviewerBasisOf(tx, scope.firmId, reviewerUserId, at);
  if (!basis) {
    throw ineligible('The quality reviewer needs partner-level experience: a current partner of the firm, or a registered auditor from outside it');
  }
  const membership = await tx.membership.findFirst({ where: { ...scope, userId: reviewerUserId }, select: { role: true } });
  if (membership && !REVIEWER_ROLES.includes(membership.role)) throw ineligible('The quality reviewer is not independent: the user is on the engagement team');
  return basis;
}

/** The appointment itself opens the file to the reviewer: read access and the quality decision, nothing else. */
async function openReviewerAccess(tx: Prisma.TransactionClient, scope: Scope, reviewerUserId: string, actorId: string, at: Date) {
  await tx.membership.upsert({ where: { userId_engagementId: { userId: reviewerUserId, engagementId: scope.engagementId } },
    create: { ...scope, userId: reviewerUserId, role: 'REVIEWER' }, update: {} });
  const held = new Set((await tx.roleGrant.findMany({ where: { ...scope, userId: reviewerUserId, capability: { in: [...APPOINTMENT_CAPABILITIES] },
    revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] }, select: { capability: true } })).map(row => row.capability));
  const missing = APPOINTMENT_CAPABILITIES.filter(capability => !held.has(capability));
  if (missing.length) await tx.roleGrant.createMany({ data: missing.map(capability => ({ ...scope, userId: reviewerUserId, capability,
    grantedBy: actorId, grantedAt: at, reason: APPOINTMENT_REASON })) });
}

async function closeReviewerAccess(tx: Prisma.TransactionClient, scope: Scope, reviewerUserId: string, actorId: string, at: Date) {
  const revoked = await tx.roleGrant.updateMany({ where: { ...scope, userId: reviewerUserId, revokedAt: null, reason: APPOINTMENT_REASON },
    data: { revokedAt: at, revokedBy: actorId } });
  if (!revoked.count) return;
  // As in engagement staffing: the membership stays only while another right that names this engagement needs it.
  const remaining = await tx.roleGrant.count({ where: { ...scope, userId: reviewerUserId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] } });
  if (!remaining) await tx.membership.deleteMany({ where: { ...scope, userId: reviewerUserId } });
}

const receiptSelect = { id: true, version: true, required: true, reviewerUserId: true } as const;

/**
 * Records a new version of the engagement's EQR applicability decision. Only the quality partner decides, and
 * never on an engagement they lead; a required review appoints an eligible independent reviewer.
 */
export async function recordEqrApplicability(
  actorId: string,
  engagementId: string,
  input: unknown,
  lockEngagement: (tx: Prisma.TransactionClient, engagementId: string) => Promise<{ id: string; firmId: string; clientId: string; state: string }>,
) {
  const body = parseOrThrow(recordEqrApplicabilitySchema, input);
  if (body.required !== (body.reviewerUserId !== null) || body.required !== (body.reviewerBasis !== null)) {
    throw new UiError(400, 'request.invalid', body.required
      ? 'A required engagement quality review needs a named reviewer'
      : 'Do not name a reviewer when no engagement quality review is required');
  }
  const criteria = EQR_CRITERIA.filter(item => body.criteria.includes(item));
  if (!body.required && criteria.length) {
    throw new UiError(400, 'request.invalid', `An engagement quality review is mandatory: ${criteriaText(criteria)}`);
  }

  return db.$transaction(async (tx) => {
    const engagement = await lockEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const now = new Date();
    if (!await isQualityPartner(tx, scope.firmId, actorId, now)) {
      throw new UiError(403, 'access.denied', 'Only the quality partner records whether an engagement quality review is required');
    }
    if (await wasEngagementPartner(tx, scope, actorId)) {
      throw new UiError(403, 'access.denied', 'The engagement Partner cannot decide on the quality review of their own engagement');
    }

    const existing = await tx.auditEqrApplicability.findUnique({ where: { requestKey: body.requestKey } });
    if (existing) {
      const same = existing.engagementId === engagement.id && existing.decidedByUserId === actorId &&
        existing.version === body.expectedVersion + 1 && existing.required === body.required &&
        existing.rationale === body.rationale && existing.reviewerUserId === body.reviewerUserId &&
        existing.reviewerBasis === body.reviewerBasis && existing.criteria.join() === criteria.join();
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
    const marker = await currentPublicInterest(tx, scope);
    if (!marker) {
      throw new UiError(409, 'PUBLIC_INTEREST_UNCLASSIFIED', 'Record first whether the client is a public-interest entity');
    }
    const missing = (await recordedCriteria(tx, scope)).filter(item => !criteria.includes(item));
    if (missing.length) {
      throw new UiError(409, 'EQR_REVIEW_MANDATORY', `An engagement quality review is mandatory because ${criteriaText(missing)}; include this in the decision`);
    }
    if (body.reviewerUserId) {
      if (body.reviewerUserId === actorId) throw ineligible('The quality partner cannot appoint themselves as reviewer');
      const basis = await requireEligibleReviewer(tx, scope, body.reviewerUserId, now);
      if (basis !== body.reviewerBasis) {
        throw ineligible(basis === 'FIRM_PARTNER' ? 'This reviewer is a partner of the firm, not an external auditor'
          : 'This reviewer is not a partner of the firm; appoint them as an external registered auditor');
      }
    }

    const record = await tx.auditEqrApplicability.create({
      data: {
        id: randomUUID(),
        ...scope,
        version: body.expectedVersion + 1,
        requestKey: body.requestKey,
        required: body.required,
        criteria,
        rationale: body.rationale,
        reviewerUserId: body.reviewerUserId,
        reviewerBasis: body.reviewerBasis,
        publicInterestId: marker.id,
        decidedByUserId: actorId,
      },
      select: receiptSelect,
    });
    if (current?.reviewerUserId && current.reviewerUserId !== body.reviewerUserId) {
      await closeReviewerAccess(tx, scope, current.reviewerUserId, actorId, now);
    }
    if (body.reviewerUserId) await openReviewerAccess(tx, scope, body.reviewerUserId, actorId, now);
    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_EQR_APPLICABILITY_RECORDED',
        payload: {
          applicabilityId: record.id,
          version: record.version,
          required: record.required,
          criteria,
          reviewerUserId: record.reviewerUserId,
          reviewerBasis: body.reviewerBasis,
          publicInterestId: marker.id,
          previousApplicabilityId: current?.id ?? null,
        },
      },
    });
    return record;
  });
}

/**
 * Report signing evidence for M2-03 / AC-10 and R23-D09: the quality partner's applicability decision exists, still
 * agrees with the engagement's own records and, when a review is required, the assigned reviewer is still independent and their latest decision concurs with the exact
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
  // A decision without the marker was recorded by the engagement Partner before the quality partner took over.
  if (!applicability.publicInterestId || await wasEngagementPartner(client, scope, applicability.decidedByUserId)) {
    return { ...base, decisionId: null, concurredAt: null, unmet: { code: 'EQR_APPLICABILITY_MISSING',
      message: 'The engagement Partner recorded the current decision; the quality partner must decide before the report is signed' } };
  }
  if (!applicability.required || !applicability.reviewerUserId) {
    const mandatory = await recordedCriteria(client, scope);
    return { ...base, decisionId: null, concurredAt: null, unmet: mandatory.length === 0 ? null : { code: 'EQR_REVIEW_MANDATORY',
      message: `The current decision says no engagement quality review is needed, but ${criteriaText(mandatory)}; the quality partner must decide again` } };
  }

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
    const now = new Date();
    const qualityPartner = await isQualityPartner(tx, scope.firmId, actorId, now);
    if (!qualityPartner && !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Engagement read access is required');
    }
    const sinceReturn = await opinionsSinceReturn(tx, scope);
    const [history, opinion, marker, found] = await Promise.all([
      tx.auditEqrApplicability.findMany({
        where: scope,
        orderBy: { version: 'desc' },
        select: { id: true, version: true, required: true, criteria: true, rationale: true, reviewerUserId: true, reviewerBasis: true,
          publicInterestId: true, decidedByUserId: true, decidedAt: true },
      }),
      tx.auditOpinionRecord.findFirst({ where: { ...scope, ...sinceReturn }, orderBy: { version: 'desc' }, select: { reportDigest: true } }),
      currentPublicInterest(tx, scope),
      recordedCriteria(tx, scope),
    ]);
    const gate = await eqrSigningEvidence(tx, scope, opinion?.reportDigest ?? null, now);
    const decisions = history.map(({ publicInterestId, ...row }) =>
      ({ ...row, byQualityPartner: publicInterestId !== null, decidedAt: row.decidedAt.toISOString() }));
    const openHolds = qualityPartner ? await tx.engagementHold.count({ where: { ...scope, releasedAt: null } }) : 0;
    const canRecord = await canEditEqrApplicability(tx, scope, actorId, {
      state: engagement.state, serviceRoute: engagement.serviceRoute, clientStatus: engagement.client.status, openHolds,
    }, now);
    const day = new Date(now.toISOString().slice(0, 10));
    const candidates = canRecord ? await tx.user.findMany({
      where: { id: { not: actorId }, active: true, role: { in: REVIEWER_ROLES }, OR: [
        { practiceGradeAssignments: { some: { firmId: scope.firmId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: { lte: day },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }] } } },
        { practiceGradeAssignments: { none: { firmId: scope.firmId } },
          OR: [{ grants: { some: { firmId: scope.firmId } } }, { firmIdentityBindings: { some: { firmId: scope.firmId } } }] },
      ] },
      orderBy: { id: 'asc' }, take: reviewerOptionWindow + 1, select: { id: true, displayName: true },
    }) : [];
    const reviewersAvailable = canRecord && candidates.length <= reviewerOptionWindow;
    const reviewers: { userId: string; name: string; basis: ReviewerBasis }[] = [];
    if (reviewersAvailable) for (const candidate of candidates) {
      try {
        const basis = await requireEligibleReviewer(tx, scope, candidate.id, now);
        reviewers.push({ userId: candidate.id, name: candidate.displayName?.trim().slice(0, 200) || candidate.id, basis });
      } catch (error) {
        if (!(error instanceof UiError) || (error.getResponse() as { code?: string }).code !== 'EQR_REVIEWER_INELIGIBLE') throw error;
      }
    }
    return {
      current: decisions[0] ?? null,
      history: decisions,
      canRecord,
      publicInterest: marker && { publicInterest: marker.publicInterest, category: marker.category },
      recordedCriteria: found,
      feeSharePercent: Number((await settingsAt(tx, scope.firmId, 'QUALITY', now)).feeSharePercent),
      reviewersAvailable,
      reviewers,
      signingGate: gate.unmet ? { ready: false, code: gate.unmet.code, message: gate.unmet.message } : { ready: true, code: null, message: null },
    };
  });
}

/** How many audit engagements one page of the quality partner's list holds. */
const PAGE_SIZE = 50;

/** The quality partner's list: every open audit engagement of the firm, with what still needs a decision first. */
export async function qualityReviewList(actor: { userId: string; firmId: string }, pageInput: unknown) {
  const page = z.coerce.number().int().min(1).max(10_000).default(1).safeParse(pageInput);
  if (!page.success) throw new UiError(400, 'request.invalid', 'Invalid page');
  return db.$transaction(async (tx) => {
    const { firmId } = actor;
    if (!await isQualityPartner(tx, firmId, actor.userId)) {
      throw new UiError(403, 'access.denied', 'Quality reviews are limited to the quality partner');
    }
    const where = { firmId, serviceRoute: 'FinancialStatementAudit', state: { notIn: [...FROZEN_STATES] }, client: { status: { not: 'ARCHIVED' } } };
    const [total, engagements] = await Promise.all([
      tx.engagement.count({ where }),
      tx.engagement.findMany({ where, orderBy: [{ periodEnd: 'desc' }, { id: 'asc' }], skip: (page.data - 1) * PAGE_SIZE, take: PAGE_SIZE,
        select: { id: true, name: true, clientId: true, periodEnd: true, state: true, client: { select: { name: true } } } }),
    ]);
    const ids = engagements.map(row => row.id), clientIds = [...new Set(engagements.map(row => row.clientId))];
    const [markers, decisions, opinions] = await Promise.all([
      tx.clientPublicInterestClassification.findMany({ where: { firmId, clientId: { in: clientIds } }, distinct: ['clientId'],
        orderBy: [{ clientId: 'asc' }, { version: 'desc' }],
        select: { clientId: true, version: true, publicInterest: true, category: true, rationale: true } }),
      tx.auditEqrApplicability.findMany({ where: { firmId, engagementId: { in: ids } }, distinct: ['engagementId'],
        orderBy: [{ engagementId: 'asc' }, { version: 'desc' }], select: { engagementId: true, required: true, publicInterestId: true } }),
      tx.auditOpinionRecord.findMany({ where: { firmId, engagementId: { in: ids } }, distinct: ['engagementId'],
        orderBy: [{ engagementId: 'asc' }, { version: 'desc' }], select: { engagementId: true, opinionType: true } }),
    ]);
    const items = engagements.map((row) => {
      const marker = markers.find(item => item.clientId === row.clientId);
      const decision = decisions.find(item => item.engagementId === row.id && item.publicInterestId !== null);
      const opinion = opinions.find(item => item.engagementId === row.id)?.opinionType;
      const overtaken = decision?.required === false && (marker?.publicInterest === true || opinion !== undefined && opinion !== 'UNMODIFIED');
      return {
        engagementId: row.id, engagementName: row.name, clientId: row.clientId, clientName: row.client.name,
        periodEnd: row.periodEnd?.toISOString().slice(0, 10) ?? null, state: row.state,
        publicInterest: marker ? { version: marker.version, publicInterest: marker.publicInterest, category: marker.category, rationale: marker.rationale } : null,
        status: !marker ? 'MARKER_NEEDED' : !decision || overtaken ? 'DECISION_NEEDED' : decision.required ? 'REVIEW_REQUIRED' : 'NOT_REQUIRED',
      };
    });
    return { items, page: page.data, pageSize: PAGE_SIZE, total };
  });
}

import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { runUnitOfWork, type TransactionClient } from '../../platform/unit-of-work.js';
import { applyLifecycleCommand, evaluateEvidence } from './lifecycle.js';
import { isPlanningReviewer, partnerAssignmentAt } from './partner-authority.js';
import { planningProposal } from '../commercial/public.js';
import { lock } from './planning-commands.js';

const input = z.strictObject({
  expectedPlanDigest: z.string().regex(/^[a-f0-9]{64}$/), expectedVersion: z.number().int().positive(),
  idempotencyKey: z.uuid(), reason: z.string().trim().min(1).max(500), reviewed: z.literal(true),
});

async function canApprove(tx: TransactionClient, actor: StaffSessionActor, scope: Scope) {
  const at = new Date();
  return await planningCapability(tx, actor.userId, 'LIFECYCLE_COMMAND', scope, at) &&
    !!await tx.membership.findFirst({ where: { ...scope, userId: actor.userId, role: 'APPROVER' }, select: { userId: true } }) &&
    !!await partnerAssignmentAt(tx, scope, actor.userId, at);
}

export async function planApproval(tx: TransactionClient, actor: StaffSessionActor, scope: Scope) {
  if (!await canApprove(tx, actor, scope)) return null;
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId } });
  if (engagement.state === 'PORTAL_ACTIVE_PLANNING') {
    const review = await evaluateEvidence(tx, engagement, 'START_FIELDWORK', actor.userId);
    if (review.reportingBlocker) return { reportingBlocker: review.reportingBlocker };
    if (review.unmet.length || !review.planDigest || !review.initialReview) return null;
    return { initialApproval: { ...review.initialReview,
      acceptedProposal: await planningProposal(tx, actor, scope.clientId, review.proposalReference),
      serviceProfileId: engagement.serviceProfileId, expectedVersion: engagement.version, expectedPlanDigest: review.planDigest } };
  }
  if (engagement.state !== 'FIELDWORK_EXECUTION') return null;
  const review = await evaluateEvidence(tx, engagement, 'REAPPROVE_PLAN', actor.userId);
  if (review.reportingBlocker) return { reportingBlocker: review.reportingBlocker };
  if (review.unmet.length || !review.planDigest || !review.changedPlanSections?.length) return null;
  const details = review.initialReview;
  return { renewal: { currentPlan: details ? {
    publication: details.publication, periodMappingVersion: details.periodMappingVersion,
    reviewedProcedures: details.reviewedProcedures, team: details.team, fieldworkStart: details.fieldworkStart,
    draftReport: details.draftReport, finalReport: details.finalReport, filingCutoff: details.filingCutoff,
  } : null, expectedVersion: engagement.version, expectedPlanDigest: review.planDigest, sections: review.changedPlanSections,
    acceptedProposal: await planningProposal(tx, actor, scope.clientId, review.proposalReference),
    reportingProfile: review.reportingProfile, previousReportingProfile: review.previousReportingProfile,
    accountingBasis: review.accountingBasis, previousAccountingBasis: review.previousAccountingBasis,
    mandate: review.proposalReference ? 'ACCEPTED_LETTER' : review.initialReview?.mandate ?? null, signedPdfVerifiedAt: review.initialReview?.signedPdfVerifiedAt ?? null,
    receiptedProposalRevision: review.initialReview?.receiptedProposalRevision ?? null,
    serviceProfileId: engagement.serviceProfileId, previousScope: review.previousScope,
    periodStart: engagement.periodStart?.toISOString().slice(0, 10) ?? null,
    periodEnd: engagement.periodEnd?.toISOString().slice(0, 10) ?? null } };
}

export async function approvePlan(actor: StaffSessionActor, engagementId: string, raw: unknown, command: 'START_FIELDWORK' | 'REAPPROVE_PLAN') {
  const parsed = input.safeParse(raw);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  return runUnitOfWork(async work => {
    const { scope } = await lock(work.client, actor, engagementId);
    if (!await canApprove(work.client, actor, scope)) throw new UiError(403, 'scope.denied');
    const { expectedVersion, expectedPlanDigest, idempotencyKey, reason } = parsed.data;
    const result = await applyLifecycleCommand(engagementId, actor.userId, {
      command, expectedVersion, expectedPlanDigest, idempotencyKey, reason,
    }, work, { staffPlanApproval: true });
    await requireStaffSession(work.client, actor);
    return result;
  });
}

// Rework returns the engagement to fieldwork. It neither accepts a new plan
// nor clears any hold, review note or professional gate.
export async function planRework(tx: TransactionClient, actor: StaffSessionActor, scope: Scope) {
  if (!await isPlanningReviewer(tx, scope, actor.userId)) return null;
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId } });
  const impact = await evaluateEvidence(tx, engagement, 'REAPPROVE_PLAN', actor.userId);
  const comparable = impact.unmet.every(item => item.code === 'PLANNING_UNCHANGED');
  return { expectedVersion: engagement.version, sections: comparable ? impact.changedPlanSections ?? [] : null };
}

const reworkInput = input.omit({ expectedPlanDigest: true });
export async function returnPlanForRework(actor: StaffSessionActor, engagementId: string, raw: unknown) {
  const parsed = reworkInput.safeParse(raw);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  return runUnitOfWork(async work => {
    const tx = work.client;
    const { scope, engagement } = await lock(tx, actor, engagementId);
    if (!await isPlanningReviewer(tx, scope, actor.userId)) throw new UiError(403, 'scope.denied');
    if (engagement.client.status === 'ARCHIVED' || !await tx.engagement.findFirst({
      where: { id: engagementId, firmId: scope.firmId, clientId: scope.clientId, serviceRoute: 'FinancialStatementAudit' },
      select: { id: true },
    })) throw new UiError(409, 'gate.blocked');
    const { expectedVersion, idempotencyKey, reason } = parsed.data;
    const result = await applyLifecycleCommand(engagementId, actor.userId, {
      command: 'RETURN_FOR_REWORK', expectedVersion, idempotencyKey, reason,
    }, work);
    if (!await isPlanningReviewer(tx, scope, actor.userId)) throw new UiError(403, 'scope.denied');
    await requireStaffSession(tx, actor);
    return result;
  });
}

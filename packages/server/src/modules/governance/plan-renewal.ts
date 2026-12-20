import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { runUnitOfWork, type TransactionClient } from '../../platform/unit-of-work.js';
import { applyLifecycleCommand, evaluateEvidence } from './lifecycle.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { lock } from './planning-commands.js';

const input = z.strictObject({
  expectedPlanDigest: z.string().regex(/^[a-f0-9]{64}$/), expectedVersion: z.number().int().positive(),
  idempotencyKey: z.uuid(), reason: z.string().trim().min(1).max(500), reviewed: z.literal(true),
});

async function canRenew(tx: TransactionClient, actor: StaffSessionActor, scope: Scope) {
  const at = new Date();
  return await planningCapability(tx, actor.userId, 'LIFECYCLE_COMMAND', scope, at) &&
    !!await tx.membership.findFirst({ where: { ...scope, userId: actor.userId, role: 'APPROVER' }, select: { userId: true } }) &&
    !!await partnerAssignmentAt(tx, scope, actor.userId, at);
}

export async function planRenewal(tx: TransactionClient, actor: StaffSessionActor, scope: Scope) {
  if (!await canRenew(tx, actor, scope)) return null;
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId } });
  const review = await evaluateEvidence(tx, engagement, 'REAPPROVE_PLAN', actor.userId);
  if (review.unmet.length || !review.planDigest || !review.changedPlanSections?.length) return null;
  return { expectedVersion: engagement.version, expectedPlanDigest: review.planDigest, sections: review.changedPlanSections,
    periodStart: engagement.periodStart?.toISOString().slice(0, 10) ?? null,
    periodEnd: engagement.periodEnd?.toISOString().slice(0, 10) ?? null };
}

export async function renewPlan(actor: StaffSessionActor, engagementId: string, raw: unknown) {
  const parsed = input.safeParse(raw);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  return runUnitOfWork(async work => {
    const { scope } = await lock(work.client, actor, engagementId);
    if (!await canRenew(work.client, actor, scope)) throw new UiError(403, 'scope.denied');
    const { expectedVersion, expectedPlanDigest, idempotencyKey, reason } = parsed.data;
    const result = await applyLifecycleCommand(engagementId, actor.userId, {
      command: 'REAPPROVE_PLAN', expectedVersion, expectedPlanDigest, idempotencyKey, reason,
    }, work);
    await requireStaffSession(work.client, actor);
    return result;
  });
}

import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { commercialOnboardingCleared } from '../commercial/public.js';

export type CompletionTx = Prisma.TransactionClient;
export type CompletionActor = StaffSessionActor;
export const denied = () => new UiError(403, 'scope.denied', 'Access unavailable.');
export const stale = () => new UiError(409, 'generation.stale', 'The assessment basis changed. Refresh the current record and review it again.');
export const conflict = () => new UiError(409, 'idempotency.conflict', 'Use the exact request and its reviewed content.');
export const blocked = (reason?: string) => new UiError(409, 'gate.blocked', reason || 'Current professional authority and an active audit are required.');
const states = new Set(['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL']);

/**
 * Only native activated financial statement audits have a known safety basis here.
 * A generic seat, global administrator identity or legacy payment fallback does not
 * establish authority. Do not infer a file freeze from an unrelated hold or expose
 * professional writes on historical, archived or post-release engagements.
 */
async function authority(tx: CompletionTx, actor: CompletionActor, engagementId: string, options?: { allowPostReleaseRead?: boolean }) {
  if (!actor.staff) throw denied();
  await requireStaffSession(tx, actor);
  const userId = actor.userId, firmId = actor.firmId;
  const seat = await tx.membership.findFirst({
    where: { firmId, engagementId, userId, user: { active: true } },
    select: { clientId: true, role: true, user: { select: { role: true } } },
  });
  if (!seat || seat.role !== seat.user.role || !['PREPARER', 'REVIEWER', 'APPROVER'].includes(seat.role)) throw denied();
  const scope = { firmId, clientId: seat.clientId, engagementId };
  const at = new Date();
  if (!await planningCapability(tx, userId, 'ENGAGEMENT_READ', scope, at)) throw denied();
  const prepare = await planningCapability(tx, userId, 'FIELDWORK_WRITE', scope, at);
  const review = seat.role !== 'PREPARER' && await planningCapability(tx, userId, 'REVIEW_RESOLVE', scope, at);
  if (!prepare && !review) throw denied();
  const engagement = await tx.engagement.findFirst({
    where: { firmId, clientId: seat.clientId, id: engagementId },
    select: { state: true, version: true, serviceRoute: true, serviceProfileId: true,
      periodStart: true, periodEnd: true, currency: true, client: { select: { status: true, inputGeneration: true } } },
  });
  const activation = await tx.engagementActivation.findFirst({ where: scope, select: { id: true, reviewBasis: true } });
  if (!activation || !engagement || engagement.serviceRoute !== 'FinancialStatementAudit' ||
      !engagement.periodStart || !engagement.periodEnd || engagement.periodStart > engagement.periodEnd ||
      !/^[A-Z]{3}$/.test(engagement.currency)) throw blocked('This register requires a native activated financial statement audit.');
  const intent = await tx.clientPortalIntent.findFirst({
    where: { firmId, clientId: scope.clientId, activatedEngagementId: engagementId },
    select: { id: true, state: true, sourceProposalId: true, updatedAt: true },
  });
  const held = !!await tx.engagementHold.findFirst({ where: { ...scope, releasedAt: null }, select: { id: true } });
  const isPostSignoffRead = !!options?.allowPostReleaseRead &&
    (engagement.state === 'COMPLIANCE_COUNTDOWN' || engagement.state === 'ARCHIVED_READ_ONLY');
  const writable = isPostSignoffRead
    ? engagement.client.status === 'ACTIVE'
    : options?.allowPostReleaseRead && engagement.state === 'DELIVERABLE_RELEASE'
      ? !held && engagement.client.status === 'ACTIVE' &&
        (!intent || (intent.state === 'READY_TO_INVITE' && await commercialOnboardingCleared(tx, scope)))
      : !held && states.has(engagement.state) && engagement.client.status === 'ACTIVE' &&
        intent?.state === 'READY_TO_INVITE' && await commercialOnboardingCleared(tx, scope);
  const obstacle = writable ? null : held ? 'Professional work is held on this engagement.' : 'Professional work is blocked on this engagement.';
  const basis = dotnetJsonHash(['native-completion.authority.v1', scope, userId, actor.generation, seat.role,
    prepare, review, activation, intent, engagement.state, engagement.version, engagement.serviceRoute, engagement.serviceProfileId,
    engagement.periodStart, engagement.periodEnd, engagement.currency, engagement.client.status,
    String(engagement.client.inputGeneration), held, writable]);
  return { scope, prepare, review, obstacle, basis, currency: engagement.currency,
    staffRole: seat.role, activationId: activation.id, inputGeneration: engagement.client.inputGeneration,
    engagementVersion: engagement.version, stage: engagement.state, serviceRoute: engagement.serviceRoute,
    periodStart: engagement.periodStart.toISOString().slice(0, 10), periodEnd: engagement.periodEnd.toISOString().slice(0, 10) };
}
// Shared native audit safety context. Accounting commands must still enforce their own explicit grant.
export { authority as completionAuthority };
export type CompletionAuthority = Awaited<ReturnType<typeof authority>>;
type Operation<T> = (tx: CompletionTx, context: CompletionAuthority) => Promise<T>;

/** The result is never returned under an expired, replaced or newly narrowed authority. */
export async function completionRead<T>(actor: CompletionActor, id: string, read: Operation<T>, options?: { allowPostReleaseRead?: boolean }) {
  const first = await db.$transaction(async tx => {
    const context = await authority(tx, actor, id, options);
    return { basis: context.basis, result: await read(tx, context) };
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 });
  const fresh = await db.$transaction(tx => authority(tx, actor, id, options), { isolationLevel: 'RepeatableRead' });
  if (fresh.basis !== first.basis) throw stale();
  return first.result;
}

/** Serialize proposal receipts, assessments, commercial changes and holds in the established safety lock order. */
export async function completionWrite<T>(actor: CompletionActor, id: string, write: Operation<T>) {
  return db.$transaction(async tx => {
    const seat = await tx.membership.findFirst({ where: { firmId: actor.firmId, userId: actor.userId, engagementId: id },
      select: { clientId: true } });
    if (!actor.staff || !seat) throw denied();
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${seat.clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${id}::uuid AND "firmId" = ${actor.firmId}::uuid
      AND "clientId" = ${seat.clientId}::uuid FOR UPDATE`;
    await lockStaffSession(tx, actor);
    const context = await authority(tx, actor, id);
    if (context.scope.clientId !== seat.clientId) throw denied();
    const result = await write(tx, context);
    if ((await authority(tx, actor, id)).basis !== context.basis) throw stale();
    return result;
  }, { isolationLevel: 'ReadCommitted', timeout: 20_000 });
}

import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { runUnitOfWork, type TransactionClient } from '../../platform/unit-of-work.js';
import { isAuditManagerAt } from '../practice/public.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { lock } from './planning-commands.js';

const field = (max: number) => z.string().trim().min(1).max(max);
const command = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('CREATE'), expectedRevision: z.int().nonnegative(), expectedVersion: z.int().positive(),
    framework: field(100), edition: field(100), periodRule: field(200), accountingMethod: field(200),
    reviewHierarchy: field(200), templateFamily: field(200),
  }),
  z.strictObject({
    action: z.literal('ACCEPT'), profileId: z.uuid(), evidenceReference: field(2000),
    stage: z.enum(['LOCAL_CONSTRUCTION', 'METHOD_OWNER_APPROVAL', 'LIVE_EVIDENCE', 'RELEASED']),
  }),
]);
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'gate.blocked', 'Reload the current audit reporting profile and engagement.');

async function requireReviewer(tx: TransactionClient, scope: Scope, userId: string) {
  const at = new Date();
  if (!await planningCapability(tx, userId, 'LIFECYCLE_COMMAND', scope, at)) throw denied();
  const member = await tx.membership.findFirst({ where: { ...scope, userId }, select: { role: true } });
  if (member?.role === 'APPROVER' && await partnerAssignmentAt(tx, scope, userId, at)) return;
  if (member?.role === 'REVIEWER' && await isAuditManagerAt(tx, scope.firmId, userId, at) &&
    await tx.engagementStaffAssignment.findFirst({ where: { ...scope, userId, membershipRole: 'REVIEWER',
      staffingLevel: 'AUDIT_MANAGER', assignedAt: { lte: at }, OR: [{ revokedAt: null }, { revokedAt: { gt: at } }] },
      select: { id: true } })) return;
  throw denied();
}

// Internal audit-only profile evidence. No stage grants access or releases a report.
export async function recordAuditReportingProfile(actor: StaffSessionActor, engagementId: string, input: unknown) {
  const parsed = command.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid');
  const request = parsed.data;
  return runUnitOfWork(async ({ client: tx }) => {
    const { scope, engagement } = await lock(tx, actor, engagementId);
    await requireReviewer(tx, scope, actor.userId);
    if (engagement.client.status === 'ARCHIVED' || !['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION'].includes(engagement.state)
      || await tx.engagementHold.count({ where: { ...scope, releasedAt: null } })) throw stale();
    const activation = await tx.engagementActivation.findFirst({ where: { ...scope,
      engagement: { serviceRoute: 'FinancialStatementAudit' },
      decision: { serviceRoute: 'FinancialStatementAudit', decision: { in: ['Accepted', 'AcceptedWithConditions'] },
        OR: [{ engagementId: null }, { engagementId }] } },
      select: { id: true, engagement: { select: { currency: true, periodStart: true, periodEnd: true } } } });
    if (!activation) throw stale();
    const { currency, periodStart, periodEnd } = activation.engagement;
    if (!periodStart || !periodEnd || !/^[A-Z]{3}$/.test(currency)) throw stale();
    const latest = await tx.auditReportingProfile.findFirst({ where: scope, orderBy: { revision: 'desc' } });
    let profileId: string;
    if (request.action === 'CREATE') {
      const { expectedRevision, expectedVersion, action: _action, ...fields } = request;
      if (expectedVersion !== engagement.version || (latest?.revision ?? 0) !== expectedRevision) throw stale();
      const profile = await tx.auditReportingProfile.create({ data: { ...scope, ...fields, activationId: activation.id,
        currency, periodStart, periodEnd, revision: expectedRevision + 1, creatorId: actor.userId } });
      profileId = profile.id;
    } else {
      if (!latest || latest.id !== request.profileId || latest.activationId !== activation.id || latest.currency !== currency
        || latest.periodStart.getTime() !== periodStart.getTime() || latest.periodEnd.getTime() !== periodEnd.getTime()) throw stale();
      if (latest.creatorId === actor.userId && ['METHOD_OWNER_APPROVAL', 'RELEASED'].includes(request.stage))
        throw new UiError(409, 'gate.blocked', 'A different reviewer must accept this profile.');
      profileId = latest.id;
      const { stage, evidenceReference } = request;
      if (await tx.auditReportingDecision.findUnique({ where: { profileId_stage: { profileId, stage } } }))
        throw new UiError(409, 'idempotency.conflict');
      await tx.auditReportingDecision.create({ data: { profileId, stage, evidenceReference, actorId: actor.userId } });
    }
    await tx.securityEvent.create({ data: { actorId: actor.userId, action: 'audit.reporting-profile.' + request.action.toLowerCase(),
      detail: { ...scope, profileId, ...(request.action === 'ACCEPT' ? { stage: request.stage } : {}) } } });
    await requireReviewer(tx, scope, actor.userId);
    await requireStaffSession(tx, actor);
    return profileId;
  });
}

import { z } from 'zod';
import { normalizedRequestHash } from '../../platform/idempotency.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { runUnitOfWork, type TransactionClient } from '../../platform/unit-of-work.js';
import { isAuditManagerAt } from '../practice/public.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { lock } from './planning-commands.js';

const field = (max: number) => z.string().trim().min(1).max(max);
const fields = {
  framework: field(100), edition: field(100), periodRule: field(200), accountingMethod: field(200),
  reviewHierarchy: field(200), templateFamily: field(200),
};
const command = z.discriminatedUnion('action', [
  z.strictObject({ ...fields, action: z.literal('CREATE'), expectedRevision: z.int().nonnegative(), expectedVersion: z.int().positive() }),
  z.strictObject({
    action: z.literal('ACCEPT'), profileId: z.uuid(), evidenceReference: field(2000),
    stage: z.enum(['LOCAL_CONSTRUCTION', 'METHOD_OWNER_APPROVAL', 'LIVE_EVIDENCE', 'RELEASED']),
  }),
]);
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'gate.blocked', 'Reload the current audit reporting profile and engagement.');

async function isReviewer(tx: TransactionClient, scope: Scope, userId: string) {
  const at = new Date();
  if (!await planningCapability(tx, userId, 'LIFECYCLE_COMMAND', scope, at)) return false;
  const member = await tx.membership.findFirst({ where: { ...scope, userId }, select: { role: true } });
  if (member?.role === 'APPROVER' && await partnerAssignmentAt(tx, scope, userId, at)) return true;
  if (member?.role === 'REVIEWER' && await isAuditManagerAt(tx, scope.firmId, userId, at) &&
    await tx.engagementStaffAssignment.findFirst({ where: { ...scope, userId, membershipRole: 'REVIEWER',
      staffingLevel: 'AUDIT_MANAGER', assignedAt: { lte: at }, OR: [{ revokedAt: null }, { revokedAt: { gt: at } }] },
      select: { id: true } })) return true;
  return false;
}

function activeAudit(tx: TransactionClient, scope: Scope) {
  return tx.engagementActivation.findFirst({ where: { ...scope,
      engagement: { serviceRoute: 'FinancialStatementAudit' },
      decision: { serviceRoute: 'FinancialStatementAudit', decision: { in: ['Accepted', 'AcceptedWithConditions'] },
        OR: [{ engagementId: null }, { engagementId: scope.engagementId }] } },
      select: { id: true, engagement: { select: { currency: true, periodStart: true, periodEnd: true } } } });
}

export async function canManageReportingProfile(tx: TransactionClient, scope: Scope, userId: string) {
  return await isReviewer(tx, scope, userId) && !!await activeAudit(tx, scope);
}

async function profileContext(tx: TransactionClient, actor: StaffSessionActor, engagementId: string) {
  const { scope, engagement } = await lock(tx, actor, engagementId);
  if (!await isReviewer(tx, scope, actor.userId)) throw denied();
  if (engagement.client.status === 'ARCHIVED' || !['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION'].includes(engagement.state)
    || await tx.engagementHold.count({ where: { ...scope, releasedAt: null } })) throw stale();
  const activation = await activeAudit(tx, scope);
  if (!activation) throw stale();
  const { currency, periodStart, periodEnd } = activation.engagement;
  if (!periodStart || !periodEnd || !/^[A-Z]{3}$/.test(currency)) throw stale();
  const latest = await tx.auditReportingProfile.findFirst({ where: scope, orderBy: { revision: 'desc' },
    include: { decisions: { where: { stage: 'METHOD_OWNER_APPROVAL' }, select: { id: true } } } });
  return { scope, engagement, activation, currency, periodStart, periodEnd, latest };
}

type Context = Awaited<ReturnType<typeof profileContext>>;

function view(context: Context, actor: StaffSessionActor) {
  const { scope, engagement, activation, currency, periodStart, periodEnd, latest } = context;
  const period = { currency, periodStart: periodStart.toISOString().slice(0, 10), periodEnd: periodEnd.toISOString().slice(0, 10) };
  const approved = latest?.decisions[0]?.id ?? null;
  const matches = latest && latest.currency === currency && latest.periodStart.getTime() === periodStart.getTime()
    && latest.periodEnd.getTime() === periodEnd.getTime();
  const expectedDigest = normalizedRequestHash({ ...scope, ...period, actor: actor.userId, version: engagement.version,
    activationId: activation.id, profileId: latest?.id ?? null, approved });
  return { engagementId: scope.engagementId, ...period, expectedDigest,
    profile: latest ? { revision: latest.revision, framework: latest.framework, edition: latest.edition,
      periodRule: latest.periodRule, accountingMethod: latest.accountingMethod, reviewHierarchy: latest.reviewHierarchy,
      templateFamily: latest.templateFamily, status: !matches ? 'OUTDATED' : approved ? 'REVIEWED'
        : latest.creatorId === actor.userId ? 'AWAITING_OTHER_REVIEWER' : 'REVIEW_REQUIRED' } : null };
}

async function save(tx: TransactionClient, actor: StaffSessionActor, context: Context, request: z.infer<typeof command>) {
  const { scope, engagement, activation, currency, periodStart, periodEnd, latest } = context;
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
  if (!await isReviewer(tx, scope, actor.userId)) throw denied();
  await requireStaffSession(tx, actor);
  return profileId;
}

// Internal evidence stages are deliberately unavailable through the planning endpoint.
export async function recordAuditReportingProfile(actor: StaffSessionActor, engagementId: string, input: unknown) {
  const parsed = command.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid');
  return runUnitOfWork(async ({ client: tx }) =>
    save(tx, actor, await profileContext(tx, actor, engagementId), parsed.data));
}

export async function reportingProfileWorkspace(actor: StaffSessionActor, engagementId: string, query: unknown) {
  if (!z.strictObject({}).safeParse(query).success) throw new UiError(400, 'request.invalid');
  return runUnitOfWork(async ({ client: tx }) => {
    const context = await profileContext(tx, actor, engagementId);
    await requireStaffSession(tx, actor);
    return view(context, actor);
  });
}

const review = { expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true) };
const workspaceCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...fields, ...review, action: z.literal('CREATE') }),
  z.strictObject({ ...review, action: z.literal('RECORD_APPROVAL'), evidenceReference: field(2000) }),
]);

export async function submitReportingProfile(actor: StaffSessionActor, engagementId: string, input: unknown) {
  const parsed = workspaceCommand.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  return runUnitOfWork(async ({ client: tx }) => {
    const context = await profileContext(tx, actor, engagementId);
    const current = view(context, actor);
    const { expectedDigest, confirmed: _confirmed, ...request } = parsed.data;
    if (expectedDigest !== current.expectedDigest) throw stale();
    if (request.action === 'CREATE') {
      if (current.profile && current.profile.status !== 'OUTDATED' &&
        (Object.keys(fields) as (keyof typeof fields)[]).every(key => current.profile?.[key] === request[key]))
        throw new UiError(409, 'gate.blocked', 'Change at least one reporting profile field.');
      await save(tx, actor, context, { ...request, expectedVersion: context.engagement.version,
        expectedRevision: context.latest?.revision ?? 0 });
      return { revision: (context.latest?.revision ?? 0) + 1 };
    }
    if (!context.latest || current.profile?.status !== 'REVIEW_REQUIRED') throw stale();
    await save(tx, actor, context, { action: 'ACCEPT', profileId: context.latest.id,
      stage: 'METHOD_OWNER_APPROVAL', evidenceReference: request.evidenceReference });
    return { revision: context.latest.revision };
  });
}

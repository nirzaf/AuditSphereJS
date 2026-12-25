import { advancedMethods } from './advanced-calculation.js';
import { latestReport } from './consolidation-runs.js';
import { z } from 'zod';
import { Prisma, type ConsolidationScope } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { roleCapabilityAllowed } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');
const invalid = (message: string) => new UiError(400, 'mapping.invalid', message);
const text = (max: number) => z.string().trim().min(1).max(max);
const groupInput = z.strictObject({ code: text(100), name: text(300) });
const day = z.iso.date().refine(s => !s.startsWith('0000-')).transform(s => new Date(s));
const percentage = z.union([z.string(), z.number().transform(String)])
  .pipe(z.string().regex(/^\d{1,3}(\.\d{1,6})?$/)).transform(v => new Prisma.Decimal(v)).refine(v => v.lte(100));
const memberInput = z.strictObject({
  clientId: z.uuid(), effectiveFrom: day, effectiveTo: day.nullish(),
  controlMethod: text(100).toUpperCase().max(100), evidenceReference: text(2000),
  ownershipPercent: percentage, economicInterestPercent: percentage,
}).refine(v => !v.effectiveTo || v.effectiveTo >= v.effectiveFrom);
const integer = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative().max(2147483647));
const pageInput = z.strictObject({
  page: integer.default(0), pageSize: integer.pipe(z.int().min(1).max(100)).default(25),
  clientId: z.uuid().optional(), effectiveFrom: day.optional(),
}).refine(v => v.page * v.pageSize <= 2147483647 && !!v.clientId === !!v.effectiveFrom);

export function guarded<T>(a: Actor, write: boolean, work: (tx: Tx, role: string) => Promise<T>) {
  return db.$transaction(async tx => {
    if (!a.staff) throw denied();
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${a.firmId}::uuid ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`;
    await lockStaffSession(tx, a);
    const user = await tx.user.findFirst({ where: { id: a.userId, active: true }, select: { role: true } });
    if (!user || !['PREPARER', 'REVIEWER', 'APPROVER'].includes(user.role)) throw denied();
    const result = await work(tx, user.role);
    await requireStaffSession(tx, a);
    return result;
  }, { isolationLevel: 'ReadCommitted', timeout: 20000 });
}

async function canCreate(tx: Tx, a: Actor, role: string) {
  const now = new Date();
  return roleCapabilityAllowed(role, 'CONSOLIDATION_CREATE', role) && !!await tx.roleGrant.findFirst({
    where: { firmId: a.firmId, userId: a.userId, clientId: null, engagementId: null,
      capability: 'CONSOLIDATION_CREATE', revokedAt: null, grantedAt: { lte: now },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true },
  });
}

function active(a: Actor) {
  const now = new Date();
  return { firmId: a.firmId, userId: a.userId, revocation: null, grantedAt: { lte: now },
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

export async function groupAccess(tx: Tx, a: Actor, role: string, groupId: string) {
  const grants = await tx.consolidationGrant.findMany({ where: { ...active(a), groupId },
    distinct: ['role'], select: { role: true } });
  if (!grants.length) throw denied();
  const manage = role !== 'PREPARER' && grants.some(g => g.role === 'MANAGE');
  return { manage, prepare: manage || grants.some(g => g.role === 'PREPARE') };
}

/** Everybody may open the page. It has a menu entry for somebody who has a group or may create one. */
export const consolidationReader = (a: Actor) => guarded(a, false, async (tx, role) => await canCreate(tx, a, role) ||
  await tx.consolidationGroup.count({ where: { firmId: a.firmId, grants: { some: active(a) } }, take: 1 }) > 0);

export const consolidationOverview = (a: Actor) => guarded(a, false, async (tx, role) => {
  const groups = await tx.consolidationGroup.findMany({
    where: { firmId: a.firmId, grants: { some: active(a) } }, take: 501,
    orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, code: true, name: true, consolidationScopes: { include: { runs: { take: 1, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { approval: { select: { runId: true } } } }, approval: { select: { scopeId: true } }, _count: { select: { schedules: true, executions: true, journals: true, ownershipInterests: true, externalPacks: true } } }, take: 1001, orderBy: [{ version: 'desc' }, { id: 'asc' }] } },
  });
  if (groups.length > 500 || groups.some(g => g.consolidationScopes.length > 1000)) throw new UiError(400, 'scope.limit');
  const canCreateGroup = await canCreate(tx, a, role);
  const approvals = await tx.externalPack.groupBy({ by: ['scopeId'], where: { firmId: a.firmId,
    groupId: { in: groups.map(g => g.id) }, decisions: { some: { action: 'APPROVE' } } }, _count: { id: true } });
  const approved = new Map(approvals.map(row => [row.scopeId, row._count.id]));
  const pins = await tx.componentPin.groupBy({ by: ['scopeId'], where: { scope: { firmId: a.firmId,
    groupId: { in: groups.map(g => g.id) } } }, _count: { id: true } });
  const counts = new Map(pins.map(row => [row.scopeId, row._count.id]));
  const reviews = await tx.componentPin.groupBy({ by: ['scopeId'], where: { approval: { isNot: null },
    scope: { firmId: a.firmId, groupId: { in: groups.map(g => g.id) } } }, _count: { id: true } });
  const reviewed = new Map(reviews.map(row => [row.scopeId, row._count.id]));
  const matchWhere = { firmId: a.firmId, groupId: { in: groups.map(g => g.id) } };
  const matchCounts = async (filter: Prisma.IntercompanyMatchWhereInput) => new Map((await tx.intercompanyMatch.groupBy({
    by: ['scopeId'], where: { ...matchWhere, ...filter }, _count: { id: true },
  })).map(row => [row.scopeId, row._count.id]));
  const grouped = await matchCounts({ matchMode: 'GROUPED' });
  const outside = await matchCounts({ outsidePerimeterReview: true });
  const open = await matchCounts({ approval: null });
  const journalCounts = await tx.groupJournal.groupBy({ by: ['scopeId'], where: { scope: matchWhere, reviews: { some: { action: 'APPROVE' } } }, _count: { id: true } });
  const approvedJournals = new Map(journalCounts.map(r => [r.scopeId, r._count.id]));
  const scheduleReviews = new Map((await tx.advancedSchedule.groupBy({ by: ['scopeId'], where: { scope: matchWhere,
    approval: { isNot: null } }, _count: { id: true } })).map(r => [r.scopeId, r._count.id]));
  const executionReviews = new Map((await tx.advancedExecution.groupBy({ by: ['scopeId'], where: { scope: matchWhere,
    approval: { isNot: null } }, _count: { id: true } })).map(r => [r.scopeId, r._count.id]));
  const reports = new Map<string, Awaited<ReturnType<typeof latestReport>>>();
  for (const group of groups) for (const s of group.consolidationScopes)
    if (s.runs[0]?.approval) reports.set(s.id, await latestReport(tx, s, a));
  const stillVisible = await tx.consolidationGroup.count({ where: { firmId: a.firmId,
    id: { in: groups.map(g => g.id) }, grants: { some: active(a) } } });
  if (stillVisible !== groups.length) throw denied();
  return { canCreateGroup, groups: groups.map(({ consolidationScopes, ...g }) => ({ ...g,
    scopes: consolidationScopes.map(s => scopeRow(s, scheduleReviews.get(s.id) ?? 0, executionReviews.get(s.id) ?? 0, reports.get(s.id) ?? null, g.name, approvedJournals.get(s.id) ?? 0, s._count.ownershipInterests, s._count.externalPacks, approved.get(s.id) ?? 0, counts.get(s.id) ?? 0, reviewed.get(s.id) ?? 0, { groupedMatches: grouped.get(s.id) ?? 0, outsideReviews: outside.get(s.id) ?? 0, openMatchCount: open.get(s.id) ?? 0 })), accessMode: 'OPERATIONAL' })) };
});

export const createConsolidationGroup = (a: Actor, body: unknown) => guarded(a, true, async (tx, role) => {
  const input = groupInput.safeParse(body);
  if (!input.success) throw invalid('Group code and name are required.');
  await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "firmId" = ${a.firmId}::uuid AND "userId" = ${a.userId}::uuid
    AND capability = 'CONSOLIDATION_CREATE' AND "revokedAt" IS NULL FOR SHARE`;
  if (!await canCreate(tx, a, role)) throw denied();
  const { firmId, userId } = a;
  if (await tx.consolidationGroup.findFirst({ where: { firmId, code: input.data.code } }))
    throw new UiError(409, 'idempotency.conflict', 'The group code already exists.');
  const group = await tx.consolidationGroup.create({ data: { ...input.data, firmId, createdByUserId: userId } });
  await tx.consolidationGrant.create({ data: { firmId, groupId: group.id, userId,
    grantedByUserId: userId, grantedAt: group.createdAt, role: 'MANAGE' } });
  await tx.securityEvent.create({ data: { actorId: userId, action: 'consolidation.group.created', detail: { firmId, groupId: group.id } } });
  if (!await canCreate(tx, a, role)) throw denied();
  return { value: group.id };
});

export const groupMembers = (a: Actor, groupId: string, query: unknown) => guarded(a, false, async (tx, role) => {
  const input = pageInput.safeParse(query);
  if (!input.success) throw invalid('Membership page or reconciliation filter is invalid.');
  const { page, pageSize, clientId, effectiveFrom } = input.data;
  const canAddMember = (await groupAccess(tx, a, role, groupId)).manage;
  const firmId = a.firmId;
  const group = await tx.consolidationGroup.findUniqueOrThrow({ where: { firmId_id: { firmId, id: groupId } },
    include: { _count: { select: { members: true } } } });
  const where = { firmId, groupId, ...(clientId && effectiveFrom && { clientId, effectiveFrom }) };
  const total = clientId ? await tx.consolidationMember.count({ where }) : group._count.members;
  const rows = await tx.consolidationMember.findMany({ where, skip: page * pageSize, take: pageSize,
    orderBy: [{ effectiveFrom: 'desc' }, { clientId: 'asc' }, { id: 'asc' }], include: { client: { select: { name: true } } } });
  const clients = canAddMember ? await tx.client.findMany({ where: { firmId }, take: 10001,
    orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, name: true } }) : [];
  if (clients.length > 10000) throw new UiError(400, 'scope.limit');
  if (canAddMember !== (await groupAccess(tx, a, role, groupId)).manage) throw denied();
  return { groupId, groupCode: group.code, groupName: group.name, groupRevision: 1 + group._count.members,
    page, pageSize, total, canAddMember, accessMode: 'OPERATIONAL', accessReason: null,
    eligibleClients: clients.map(c => ({ id: c.id, legalName: c.name })),
    members: rows.map(m => ({ id: m.id, clientId: m.clientId, clientName: m.client.name,
      effectiveFrom: m.effectiveFrom.toISOString().slice(0, 10), effectiveTo: m.effectiveTo?.toISOString().slice(0, 10) ?? null,
      controlMethod: m.controlMethod, ownershipPercent: m.ownershipPercent.toFixed(),
      economicInterestPercent: m.economicInterestPercent.toFixed(), evidenceReference: m.evidenceReference,
      status: 'APPROVED', revision: 1 })) };
});

export const addGroupMember = (a: Actor, groupId: string, body: unknown) => guarded(a, true, async (tx, role) => {
  const input = memberInput.safeParse(body);
  if (!input.success) throw invalid('A group membership needs valid dates, method, ownership and evidence.');
  if (!(await groupAccess(tx, a, role, groupId)).manage) throw denied();
  const { firmId, userId } = a;
  const { clientId, effectiveFrom, effectiveTo } = input.data;
  if (!await tx.client.findFirst({ where: { firmId, id: clientId }, select: { id: true } })) throw denied();
  const overlap = await tx.consolidationMember.findFirst({ where: { firmId, groupId, clientId,
    ...(effectiveTo && { effectiveFrom: { lte: effectiveTo } }),
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: effectiveFrom } }] }, select: { id: true } });
  if (overlap) throw invalid('Overlapping historical group memberships are not allowed.');
  const member = await tx.consolidationMember.create({ data: { ...input.data, effectiveTo: effectiveTo ?? null,
    firmId, groupId, createdByUserId: userId } });
  await tx.securityEvent.create({ data: { actorId: userId, action: 'consolidation.member.added',
    detail: { firmId, groupId, memberId: member.id, clientId } } });
  if (!(await groupAccess(tx, a, role, groupId)).manage) throw denied();
  return { value: true };
});

function scopeRow(s: ConsolidationScope & { approval: { scopeId: string } | null; _count: { journals: number; schedules: number; executions: number }; runs: { approval: { runId: string } | null }[] }, approvedAdvancedScheduleCount: number, approvedAdvancedExecutionCount: number, report: Awaited<ReturnType<typeof latestReport>> | null, groupName: string, approvedEliminationJournalCount: number, ownershipEdges: number, externalPackCount: number, approvedExternalPackCount: number, componentCount: number, approvedComponentCount: number, matches: { groupedMatches: number; outsideReviews: number; openMatchCount: number }) {
  const isAdvanced = advancedMethods.some(m => m === s.method);
  const { schedules: advancedScheduleCount, executions: advancedExecutionCount } = s._count;
  const advancedScheduleStatus = !isAdvanced ? 'NOT_APPLICABLE' : !advancedScheduleCount ? 'REQUIRED'
    : approvedAdvancedScheduleCount !== advancedScheduleCount ? 'REVIEW_REQUIRED' : !advancedExecutionCount ? 'EXECUTION_REQUIRED'
    : approvedAdvancedExecutionCount ? 'APPROVED' : 'EXECUTION_REVIEW_REQUIRED';
  return { id: s.id, groupName, version: s.version, method: s.method, currency: s.reportingCurrency,
    ownershipEdges, ...matches, componentCount,
    approvedComponentCount, externalPackCount, approvedExternalPackCount, advancedScheduleCount,
    approvedAdvancedScheduleCount, advancedExecutionCount, approvedAdvancedExecutionCount,
    isAdvanced, advancedScheduleStatus, advancedScheduleGuidance: isAdvanced
      ? 'Readiness requires an approved current/comparative statement execution and separate reviewer approval; local evidence does not prove methodology or live acceptance.'
      : 'The selected bounded profile does not require an advanced-method schedule.',
    rateSetStatus: s.exchangeRateSetVersionId ? 'APPROVED' : 'SAME_CURRENCY_PROFILE',
    translationPolicyStatus: s.translationPolicyVersionId ? 'APPROVED' : 'NOT_CONFIGURED',
    eliminationJournalCount: s._count.journals, approvedEliminationJournalCount, status: s.approval ? 'APPROVED' : 'DRAFT', runStatus: !s.runs.length ? 'NO_RUN' : s.runs[0]?.approval ? 'APPROVED' : 'SUBMITTED', report };
}

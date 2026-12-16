import { supportedRoles, supportsAccountRole } from './account-role-types.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { lockNativeClient, nativeClientAccess } from './native-bookkeeping.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'mapping.invalid');
const blocked = () => new UiError(400, 'gate.blocked');
const requestError = () => new UiError(400, 'request.invalid');
const effective = z.iso.date().refine(value => value >= '0001-01-01').transform(value => new Date(value + 'T00:00:00.000Z'));
const reason = z.string().trim().min(1).max(2000).refine(text => !text.includes('\0'));
const selection = z.strictObject({ page: z.string().regex(/^\d{1,6}$/).default('0').transform(Number).refine(n => n <= 100000),
  accountSearch: z.string().trim().max(100).refine(text => !text.includes('\0')).default('') });
const proposal = z.strictObject({ reviewed: z.literal(true), proposal: z.strictObject({
  chartVersionId: z.uuid().toLowerCase(), accountId: z.uuid().toLowerCase(),
  role: z.string().trim().toUpperCase().min(1).max(25),
  effectiveFrom: effective.refine(value => uiDate(value) !== '0001-01-01'),
  effectiveTo: effective.nullable().default(null), reason,
}).refine(row => !row.effectiveTo || row.effectiveTo >= row.effectiveFrom) });
const decision = z.strictObject({ reviewed: z.literal(true), decision: z.enum(['APPROVE','REJECT']), reason });
async function access(tx: Tx, actor: Actor, clientId: string) {
  await requireStaffSession(tx, actor);
  const authority = await nativeClientAccess(tx, actor, clientId, 'accountRoles');
  if (!authority) throw deny();
  return authority;
}
type Option = { id: string; chartVersionId: string; accountCode: string; accountName: string; accountType: string };

export async function accountRoleList(actor: Actor, clientId: string, query: unknown) {
  const parsed = selection.safeParse(query);
  if (!parsed.success) throw invalid();
  const { page, accountSearch } = parsed.data;
  const { firmId } = actor;
  const snapshot = await db.$transaction(async tx => {
    const authority = await access(tx, actor, clientId);
    const rows = await tx.nativeClientAccountRoleConfiguration.findMany({ where: { firmId, clientId }, skip: page * 25, take: 26,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { decision: true } });
    // Literal substring search, not SQL pattern matching. A client-wide
    // approved chart is mandatory even when the search text is empty.
    const accounts = await tx.$queryRaw<Option[]>`SELECT a.id,a."chartId" AS "chartVersionId",
       a."accountCode",a."accountName",a."accountType"
      FROM "ClientLedgerAccount" a JOIN "ClientLedgerChart" c
        ON (a."firmId",a."clientId",a."chartId")=(c."firmId",c."clientId",c.id)
      WHERE a."firmId"=${firmId}::uuid AND a."clientId"=${clientId}::uuid
        AND c.status='APPROVED' AND c."publicationDigest" IS NOT NULL
        AND c."publishedByUserId"<>c."createdByUserId" AND c."publishedAt" IS NOT NULL
        AND a.status='ACTIVE' AND a."isPosting"
        AND (strpos(a."accountCode",${accountSearch})>0 OR strpos(a."accountName",${accountSearch})>0)
      ORDER BY a."accountCode",a."chartId",a.id LIMIT 51`;
    const configurations = rows.slice(0,25).map(row => ({
      id: row.id, chartVersionId: row.chartVersionId, accountId: row.accountId, role: row.role,
      effectiveFrom: uiDate(row.effectiveFrom), effectiveTo: row.effectiveTo && uiDate(row.effectiveTo),
      reason: row.reason, proposedByUserId: row.actorId, decision: row.decision?.decision ?? null,
      decisionReason: row.decision?.reason ?? null, reviewedByUserId: row.decision?.actorId ?? null,
    }));
    return { authority, result: { clientId, page, bookkeepingActive: !!authority.mandateId,
      canReview: authority.permission.canReview, canPropose: authority.permission.canManage,
      supportedRoles, hasMore: rows.length > 25, hasMoreAccounts: accounts.length > 50,
      configurations, accounts: accounts.slice(0,50) } };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(snapshot.authority, await access(db, actor, clientId))) throw deny();
  return snapshot.result;
}

async function approvedAccount(tx: Tx, where: { firmId: string; clientId: string }, chartId: string, accountId: string) {
  const row = await tx.clientLedgerAccount.findFirst({ where: { ...where, id: accountId, chartId,
    status: 'ACTIVE', isPosting: true, chart: { ...where, status: 'APPROVED' } },
    select: { accountType: true, chart: { select: { publicationDigest: true, publishedAt: true,
      publishedByUserId: true, createdByUserId: true, effectiveFrom: true, effectiveTo: true } } } });
  if (!row || !row.chart.publicationDigest || !row.chart.publishedAt || !row.chart.publishedByUserId ||
      row.chart.publishedByUserId === row.chart.createdByUserId) return null;
  return { accountType: row.accountType, digest: row.chart.publicationDigest,
    start: row.chart.effectiveFrom, end: row.chart.effectiveTo };
}

export async function changeAccountRole(actor: Actor, clientId: string, configurationId: string | null, input: unknown) {
  if (!input || typeof input !== 'object' || !('reviewed' in input) || input.reviewed !== true) throw requestError();
  const change = configurationId ? decision.safeParse(input) : proposal.safeParse(input);
  if (!change.success) throw invalid();
  const command = change.data;
  const initial = await access(db, actor, clientId);
  if (!(configurationId ? initial.reviewer : initial.writer)) throw deny();
  const where = { firmId: actor.firmId, clientId };
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const authority = await access(tx, actor, clientId);
    const authorityEngagementId = configurationId ? authority.reviewer : authority.writer;
    if (!authorityEngagementId) throw deny();
    if (!authority.profile || !authority.mandateId) throw blocked();
    if (!isDeepStrictEqual(initial, authority)) throw new UiError(400, 'revision.stale');
    const id = randomUUID();
    const audit = { ...where, id, authorityEngagementId, mandateId: authority.mandateId,
      actorId: actor.userId, actorEpoch: BigInt(actor.generation), profileRevision: 1n };
    if ('proposal' in command) {
      const details = command.proposal;
      if (details.role === 'AR' || details.role === 'AP') throw blocked();
      const account = await approvedAccount(tx, where, details.chartVersionId, details.accountId);
      if (!account || !supportsAccountRole(details.role, account.accountType) || details.effectiveFrom < account.start ||
          (account.end && (!details.effectiveTo || details.effectiveTo > account.end))) throw invalid();
      await tx.nativeClientAccountRoleConfiguration.create({ data: {
        ...audit, ...details, chartPublicationDigest: account.digest,
      } });
    } else {
      if (!configurationId) throw deny();
      const row = await tx.nativeClientAccountRoleConfiguration.findFirst({
        where: { ...where, id: configurationId }, include: { decision: true },
      });
      if (!row || row.actorId === actor.userId) throw deny();
      if (row.decision) {
        if (row.decision.actorId !== actor.userId || row.decision.decision !== command.decision ||
            row.decision.reason !== command.reason) throw new UiError(400, 'idempotency.conflict');
      } else {
        if (command.decision === 'APPROVE') {
          const account = await approvedAccount(tx, where, row.chartVersionId, row.accountId);
          if (!account || !supportsAccountRole(row.role, account.accountType) || account.digest !== row.chartPublicationDigest)
            throw blocked();
          const overlap = await tx.nativeClientAccountRoleConfiguration.count({ where: { ...where,
            role: row.role, chartVersionId: row.chartVersionId, decision: { is: { decision: 'APPROVE' } },
            ...(row.effectiveTo ? { effectiveFrom: { lte: row.effectiveTo } } : {}),
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: row.effectiveFrom } }],
          } });
          if (overlap) throw blocked();
        }
        await tx.nativeClientAccountRoleDecision.create({ data: { ...audit, configurationId,
          decision: command.decision, reason: command.reason } });
      }
    }
    if (!isDeepStrictEqual(authority, await access(tx, actor, clientId))) throw deny();
    return configurationId ? { saved: true } : { id };
  }, { isolationLevel: 'ReadCommitted' });
}

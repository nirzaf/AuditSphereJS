// Controlled first-period, balance-sheet-only opening. No open items, successors or external postings.
import { randomUUID } from 'node:crypto';
import { assertManualAccounts } from './native-account-controls.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { clientNativeStoredAmount } from './client-operational-journal-calculator.js';
import { lockNativeClient, nativeOpeningAccess } from './native-bookkeeping.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'mapping.invalid');
const blocked = () => new UiError(400, 'gate.blocked');
const stale = () => new UiError(400, 'revision.stale');
const revision = z.string().regex(/^[1-9]\d{0,18}$/).refine(value => BigInt(value) <= 9223372036854775807n);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const label = (length: number) => z.string().trim().min(1).max(length).refine(value => !value.includes('\0'));
const money = z.string().max(48).transform(value => clientNativeStoredAmount(value)?.toFixed() ?? '').refine(Boolean);
const line = z.strictObject({ accountCode: label(100), debit: money, credit: money });
const retainedLine = line.extend({ accountId: z.uuid(), accountName: z.string().min(1).max(200) });
const retainedGrid = z.array(retainedLine).min(2).max(5000);
const prepare = z.strictObject({ periodId: z.uuid().toLowerCase(), periodRevision: revision, reviewed: z.literal(true),
  asOfDate: z.iso.date(), currency: z.string().regex(/^[A-Z]{3}$/), evidenceReference: label(1000),
  evidenceSha256: z.string().trim().toLowerCase().pipe(digest), lines: z.array(line).min(2).max(5000),
  openItems: z.tuple([]).nullish() });
const approve = z.strictObject({ periodRevision: revision, reviewed: z.literal(true), manifestSha256: digest });

function reconciles(lines: readonly z.infer<typeof line>[]) {
  const codes = new Set<string>();
  let total = 0n;
  for (const row of lines) {
    const debit = clientNativeStoredAmount(row.debit);
    const credit = clientNativeStoredAmount(row.credit);
    if (codes.has(row.accountCode) || !debit || !credit || debit.isZero() === credit.isZero()) return false;
    codes.add(row.accountCode);
    total += debit.minor - credit.minor;
  }
  return total === 0n;
}

async function authorized(tx: Tx, actor: Actor, clientId: string, mode: 'read' | 'prepare' | 'approve') {
  await requireStaffSession(tx, actor);
  const access = await nativeOpeningAccess(tx, actor, clientId);
  if (!access || (mode === 'prepare' && !access.preparer) || (mode === 'approve' && !access.approver)) throw deny();
  return access;
}

type Scope = { firmId: string; clientId: string };
async function chartForOpening(tx: Tx, scope: Scope, start: Date, lines: readonly z.infer<typeof line>[]) {
  const charts = await tx.clientLedgerChart.findMany({ where: { ...scope, status: 'APPROVED',
    effectiveFrom: { lte: start }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }] },
    take: 2, select: { id: true, publicationDigest: true, publishedAt: true,
      createdByUserId: true, publishedByUserId: true } });
  const chart = charts[0];
  if (charts.length !== 1 || !chart?.publicationDigest || !chart.publishedAt || chart.publishedAt > new Date() ||
      !chart.publishedByUserId || chart.publishedByUserId === chart.createdByUserId) throw blocked();
  const accounts = await tx.clientLedgerAccount.findMany({ where: { ...scope, chartId: chart.id,
    status: 'ACTIVE', isPosting: true, accountType: { in: ['ASSET', 'LIABILITY', 'EQUITY'] },
    accountCode: { in: lines.map(row => row.accountCode) } },
    select: { id: true, accountCode: true, accountName: true }, take: 5001 });
  const byCode = new Map(accounts.map(account => [account.accountCode, account]));
  if (accounts.length !== lines.length || byCode.size !== lines.length || lines.some(row => !byCode.has(row.accountCode)))
    throw invalid();
  await assertManualAccounts(tx, scope, chart.id, accounts);
  return { chartVersionId: chart.id, chartPublicationDigest: chart.publicationDigest, byCode };
}

async function ensureNoPost(tx: Tx, where: Scope, periodId: string) {
  if (await tx.nativeOperationalJournalTransition.findFirst({
    where: { ...where, action: 'POST', journal: { periodId } }, select: { id: true },
  }) || await tx.nativeOperationalInvoiceApproval.findFirst({
    where: { ...where, openItem: { periodId } }, select: { id: true },
  })) throw blocked();
}

export async function getNativeOpening(actor: Actor, clientId: string, periodId: string) {
  const view = await db.$transaction(async tx => {
    const access = await authorized(tx, actor, clientId, 'read');
    if (access.period.id !== periodId) throw deny();
    const saved = await tx.nativeOperationalOpeningBalance.findFirst({
      where: { firmId: actor.firmId, clientId, periodId }, include: { approval: true },
    });
    if (!saved) return { access, data: undefined };
    const grid = retainedGrid.safeParse(saved.lines);
    const decision = saved.approval;
    if (saved.nativeProfileId !== access.profile.profileId || saved.periodRevision !== access.period.revision ||
        saved.currency !== access.period.currency || uiDate(saved.asOfDate) !== uiDate(access.period.startDate) ||
        !grid.success || !reconciles(grid.data) || (decision && (decision.actorId === saved.actorId ||
          decision.manifestSha256 !== saved.manifestSha256 || decision.periodRevision !== saved.periodRevision))) throw blocked();
    return { access, data: {
      id: saved.id, clientId, periodId, chartVersionId: saved.chartVersionId, periodRevision: saved.periodRevision.toString(),
      asOfDate: uiDate(saved.asOfDate), currency: saved.currency, evidenceReference: saved.evidenceReference,
      evidenceSha256: saved.evidenceSha256, manifestSha256: saved.manifestSha256, createdByUserId: saved.actorId,
      createdAt: saved.createdAt.toISOString(), approvedByUserId: decision?.actorId ?? null,
      approvedAt: decision?.createdAt.toISOString() ?? null, openItems: [],
      lines: grid.data.map(({ accountCode, accountName, debit, credit }) => ({ accountCode, accountName, debit, credit })),
    } };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(view.access, await authorized(db, actor, clientId, 'read'))) throw deny();
  return view.data;
}

export async function prepareNativeOpening(actor: Actor, clientId: string, input: unknown) {
  if (!input || typeof input !== 'object' || !('reviewed' in input) || input.reviewed !== true)
    throw new UiError(400, 'request.invalid');
  const parsed = prepare.safeParse(input);
  if (!parsed.success || !reconciles(parsed.data.lines)) throw invalid();
  const data = parsed.data;
  const initial = await authorized(db, actor, clientId, 'prepare');
  const scope = { firmId: actor.firmId, clientId };
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const access = await authorized(tx, actor, clientId, 'prepare');
    const { preparer, mandateId, period, profile } = access;
    if (!preparer || period.id !== data.periodId) throw deny();
    if (!mandateId) throw blocked();
    if (data.periodRevision !== period.revision.toString() || data.currency !== period.currency ||
        data.asOfDate !== uiDate(period.startDate) || !isDeepStrictEqual(initial, access)) throw stale();
    if (await tx.nativeOperationalOpeningBalance.count({ where: { ...scope, periodId: period.id } }))
      throw new UiError(400, 'idempotency.conflict');
    await ensureNoPost(tx, scope, period.id);
    const { chartVersionId, chartPublicationDigest } = await chartForOpening(tx, scope, period.startDate, data.lines);
    // The trigger resolves account labels, checks the amounts and computes the immutable manifest itself.
    const saved = await tx.nativeOperationalOpeningBalance.create({ data: {
      ...scope, id: randomUUID(), nativeProfileId: profile.profileId, profileRevision: 1n, mandateId,
      periodId: period.id, periodRevision: period.revision, actorId: actor.userId, actorEpoch: BigInt(actor.generation),
      authorityEngagementId: preparer, chartVersionId, chartPublicationDigest, currency: period.currency,
      asOfDate: period.startDate, evidenceSha256: data.evidenceSha256, evidenceReference: data.evidenceReference, lines: data.lines,
    }, select: { id: true } });
    if (!isDeepStrictEqual(access, await authorized(tx, actor, clientId, 'prepare'))) throw deny();
    return saved;
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 });
}

export async function approveNativeOpening(actor: Actor, clientId: string, openingId: string, input: unknown) {
  const parsed = approve.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const initial = await authorized(db, actor, clientId, 'approve');
  const scope = { firmId: actor.firmId, clientId };
  await db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const access = await authorized(tx, actor, clientId, 'approve');
    const { approver, mandateId, period, profile } = access;
    const saved = await tx.nativeOperationalOpeningBalance.findFirst({
      where: { ...scope, id: openingId, periodId: period.id }, include: { approval: { select: { id: true } } },
    });
    if (!approver || !saved || saved.actorId === actor.userId || saved.approval) throw deny();
    if (!mandateId) throw blocked();
    if (parsed.data.periodRevision !== period.revision.toString() || saved.periodRevision !== period.revision ||
        saved.manifestSha256 !== parsed.data.manifestSha256 || saved.nativeProfileId !== profile.profileId ||
        saved.currency !== period.currency || uiDate(saved.asOfDate) !== uiDate(period.startDate) ||
        !isDeepStrictEqual(access, initial)) throw stale();
    await ensureNoPost(tx, scope, period.id);
    const grid = retainedGrid.safeParse(saved.lines);
    if (!grid.success || !reconciles(grid.data)) throw blocked();
    const chart = await chartForOpening(tx, scope, period.startDate, grid.data);
    if (chart.chartVersionId !== saved.chartVersionId || chart.chartPublicationDigest !== saved.chartPublicationDigest ||
        grid.data.some(row => chart.byCode.get(row.accountCode)?.id !== row.accountId ||
          chart.byCode.get(row.accountCode)?.accountName !== row.accountName)) throw blocked();
    await tx.nativeOperationalOpeningApproval.create({ data: {
      ...scope, id: randomUUID(), openingId, nativeProfileId: profile.profileId, profileRevision: 1n,
      mandateId, periodId: period.id, periodRevision: period.revision, authorityEngagementId: approver,
      actorId: actor.userId, actorEpoch: BigInt(actor.generation), manifestSha256: saved.manifestSha256,
    }, select: { id: true } });
    if (!isDeepStrictEqual(access, await authorized(tx, actor, clientId, 'approve'))) throw deny();
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 });
}

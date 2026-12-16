import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma, NativeOperationalJournalDraft } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { nativePeriodAccess, lockNativeClient } from './native-bookkeeping.js';
import { clientNativeStoredAmount, calculateClientOperationalJournal } from './client-operational-journal-calculator.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'mapping.invalid');
const blocked = () => new UiError(400, 'gate.blocked');
const duplicate = () => new UiError(400, 'idempotency.conflict');
const stale = () => new UiError(400, 'revision.stale');
const trim = (limit: number, required = true) => z.string().trim().min(required ? 1 : 0).max(limit)
  .refine(text => !text.includes('\0'));
const idText = z.uuid().toLowerCase();
const pageNumber = z.string().regex(/^\d{1,5}$/).transform(Number);
const selection = z.strictObject({
  periodId: idText.optional(), status: z.enum(['DRAFT','RETURNED','SUBMITTED','POSTED']).optional(),
  page: pageNumber.refine(n => n <= 10000).default(0), pageSize: pageNumber.refine(n => n >= 1 && n <= 100).default(25),
});
const amount = z.string().max(48).transform(raw => clientNativeStoredAmount(raw)?.toFixed() ?? '').refine(Boolean);
const contentFields = {
  description: trim(1000),
  postingDate: z.iso.date().refine(value => value > '0001-01-01').transform(value => new Date(value + 'T00:00:00.000Z')),
  lines: z.array(z.strictObject({ accountCode: trim(100), description: trim(1000, false), debit: amount, credit: amount })).min(2).max(100),
};
const draft = z.strictObject({ ...contentFields, reviewed: z.literal(true), periodId: idText,
  acceptanceDecisionId: idText, journalNumber: trim(100) });

async function access(tx: Tx, actor: Actor, clientId: string, mode: 'period' | 'draft' | 'read') {
  await requireStaffSession(tx, actor);
  const authority = await nativePeriodAccess(tx, actor, clientId);
  if (!authority || !(mode === 'period' ? authority.manager : authority.writer)) throw deny();
  return authority;
}

export async function createNativePeriod(actor: Actor, clientId: string, nativeProfileId: string, mandateId: string,
  values: { periodCode: string; startDate: Date; endDate: Date; basis: string; currency: string }) {
  const initial = await access(db, actor, clientId, 'period');
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const current = await access(tx, actor, clientId, 'period');
    if (!current.manager) throw deny();
    if (!current.mandateId) throw blocked();
    if (current.profile.profileId !== nativeProfileId || mandateId !== current.mandateId) throw stale();
    if (current.period) throw duplicate();
    if (!isDeepStrictEqual(current, initial)) throw stale();
    if (values.currency !== current.profile.currency) throw invalid();
    const id = randomUUID();
    await tx.nativeBookkeepingPeriod.create({ data: {
      ...values, id, firmId: actor.firmId, clientId, actorId: actor.userId, actorEpoch: BigInt(actor.generation),
      authorityEngagementId: current.manager, mandateId, nativeProfileId, profileRevision: 1n,
    } });
    const after = await access(tx, actor, clientId, 'period');
    if (after.period?.id !== id || after.manager !== current.manager || after.mandateId !== mandateId) throw deny();
    return { id };
  }, { isolationLevel: 'ReadCommitted' });
}

async function chartForDraft(tx: Tx, scope: { firmId: string; clientId: string }, postingDate: Date,
  lines: z.infer<typeof draft>['lines']) {
  // Never guess that a later published chart silently supersedes another covering this date.
  const charts = await tx.clientLedgerChart.findMany({ where: { ...scope, status: 'APPROVED', effectiveFrom: { lte: postingDate },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: postingDate } }] }, take: 2,
    select: { id: true, publicationDigest: true, publishedAt: true, createdByUserId: true, publishedByUserId: true } });
  const chart = charts[0];
  if (charts.length !== 1 || !chart?.publicationDigest || !chart.publishedAt || chart.publishedAt > new Date() ||
      !chart.publishedByUserId || chart.publishedByUserId === chart.createdByUserId) throw blocked();
  const codes = [...new Set(lines.map(row => row.accountCode))];
  const accounts = await tx.clientLedgerAccount.findMany({ where: { ...scope, chartId: chart.id,
    status: 'ACTIVE', isPosting: true, accountCode: { in: codes } }, take: 101,
    select: { id: true, accountCode: true, accountName: true } });
  const byCode = new Map(accounts.map(account => [account.accountCode, account]));
  if (accounts.length !== codes.length || byCode.size !== codes.length || codes.some(code => !byCode.has(code))) throw invalid();
  return { chartVersionId: chart.id, chartPublicationDigest: chart.publicationDigest, byCode };
}

export async function createNativeJournal(actor: Actor, clientId: string, input: unknown) {
  if (!input || typeof input !== 'object' || !('reviewed' in input) || input.reviewed !== true)
    throw new UiError(400, 'request.invalid');
  const parsed = draft.safeParse(input);
  if (!parsed.success || !calculateClientOperationalJournal(parsed.data.lines).valid) throw invalid();
  const { periodId, journalNumber, description, postingDate, lines, acceptanceDecisionId } = parsed.data;
  const scope = { firmId: actor.firmId, clientId };
  const initial = await access(db, actor, clientId, 'draft');
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const current = await access(tx, actor, clientId, 'draft');
    const { writer, mandateId, period, profile } = current;
    if (!writer || period?.id !== periodId) throw deny();
    if (!mandateId || postingDate < period.startDate || postingDate > period.endDate) throw blocked();
    if (mandateId !== acceptanceDecisionId || !isDeepStrictEqual(initial, current)) throw stale();
    if (await tx.nativeOperationalJournalDraft.count({ where: { ...scope, periodId, journalNumber } })) throw duplicate();
    const { chartVersionId, chartPublicationDigest, byCode } = await chartForDraft(tx, scope, postingDate, lines);
    const id = randomUUID();
    await tx.nativeOperationalJournalDraft.create({ data: { ...scope, id, periodId, journalNumber, description, postingDate,
      nativeProfileId: profile.profileId, profileRevision: 1n, mandateId, actorId: actor.userId, actorEpoch: BigInt(actor.generation),
      authorityEngagementId: writer, chartVersionId, chartPublicationDigest, currency: period.currency, lineCount: lines.length } });
    await tx.nativeOperationalJournalDraftLine.createMany({ data: lines.map((line, index) => {
      const account = byCode.get(line.accountCode)!;
      return { ...scope, id: randomUUID(), journalId: id, chartVersionId, lineNumber: index + 1,
        ...line, accountId: account.id, accountName: account.accountName };
    }) });
    if (!isDeepStrictEqual(current, await access(tx, actor, clientId, 'draft'))) throw deny();
    return { id };
  }, { isolationLevel: 'ReadCommitted' });
}

function summary(row: NativeOperationalJournalDraft) {
  return { id: row.id, periodId: row.periodId, journalNumber: row.journalNumber, description: row.description,
    postingDate: uiDate(row.postingDate), currency: row.currency, status: row.status, revision: row.revision.toString(),
    createdByUserId: row.actorId, invoiceOrigin: null };
}

export async function readNativeJournals(actor: Actor, clientId: string, journalId: string | null, input: unknown) {
  const parsed = selection.safeParse(input);
  if (!parsed.success) throw invalid();
  const { page, pageSize, periodId, status } = parsed.data;
  const scope = { firmId: actor.firmId, clientId };
  const snapshot = await db.$transaction(async tx => {
    const authority = await access(tx, actor, clientId, 'read');
    if (periodId && authority.period?.id !== periodId) throw deny();
    const support = { nativeDraftOnly: true, canDraft: !!authority.mandateId && !!authority.period && !!authority.writer };
    if (journalId) {
      const row = await tx.nativeOperationalJournalDraft.findFirst({ where: { ...scope, id: journalId },
        include: { lines: { orderBy: { lineNumber: 'asc' } } } });
      if (!row || row.periodId !== authority.period?.id) throw deny();
      const lines = row.lines.map(line => ({ lineNumber: line.lineNumber, accountId: line.accountId,
        accountCode: line.accountCode, accountName: line.accountName, description: line.description,
        debit: line.debit.toFixed(6), credit: line.credit.toFixed(6) }));
      if (row.lineCount !== lines.length || !calculateClientOperationalJournal(lines).valid) throw blocked();
      return { authority, result: { ...support, ...summary(row), clientId, createdAt: row.createdAt.toISOString(),
        postedAt: null, postedByUserId: null, lines, decisions: [], reversalOf: null, reversedBy: null } };
    }
    const where = { ...scope, ...(periodId ? { periodId } : {}), ...(status ? { status } : {}) };
    const totalJournals = await tx.nativeOperationalJournalDraft.count({ where });
    const rows = await tx.nativeOperationalJournalDraft.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: page * pageSize, take: pageSize });
    return { authority, result: { ...support, clientId, periodId: periodId ?? null, status: status ?? null, page,
      pageSize, totalJournals, bookkeepingActive: !!authority.mandateId, journals: rows.map(summary) } };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(snapshot.authority, await access(db, actor, clientId, 'read'))) throw deny();
  return snapshot.result;
}

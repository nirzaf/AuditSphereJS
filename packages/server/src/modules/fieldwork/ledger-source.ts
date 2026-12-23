import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { GL_EXPLICIT_FLAGS, GL_STREAM_FLAGS } from './ledger-csv.js';
import { journalRiskPermissions } from './journal-risk.js';
import { Prisma, type ClientLedgerLine } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { accountingGeneration, selectedLedger } from './period-acceptance.js';
import { requireIntakeScope, type IntakeScope } from './period-ui.js';

type Query = Record<string, unknown>;
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const invalid = () => new UiError(400, 'import.rejected', 'The ledger page request is invalid.');
const journalLineLimit = 1000;
const date = z.iso.date().refine(d => !d.startsWith('0000')).optional();
const filters = z.object({
  account: z.string().max(100).trim().default(''), from: date, to: date,
  journal: z.string().max(200).trim().default(''), counterparty: z.string().max(200).trim().default(''),
});
function paging(q: Query, pageSize: number) {
  const raw = q['page'] ?? '1';
  if (typeof raw !== 'string' || !/^\d{1,10}$/.test(raw)) throw invalid();
  const page = Number(raw);
  const skip = (page - 1) * pageSize;
  if (page < 1 || skip > 2147483647) throw invalid();
  return { page, skip };
}

// Sealed rows never change. Reauthorize after materializing the response in case access changed during the query.
async function inspect<T>(actor: StaffSessionActor, engagementId: string, query: (scope: IntakeScope) => Promise<T>) {
  const scope = await requireIntakeScope(db, actor, engagementId, false);
  const result = await query(scope);
  if ((await requireIntakeScope(db, actor, engagementId, false)).clientId !== scope.clientId) throw denied();
  return result;
}

export function ledgerCatalogue(actor: StaffSessionActor, engagementId: string, q: Query) {
  return inspect(actor, engagementId, async scope => {
    const pageSize = 20;
    const { page, skip } = paging(q, pageSize);
    const where = { ...scope, importState: 'SEALED' };
    const [totalCount, rows] = await db.$transaction([
      db.clientLedgerBatch.count({ where }),
      db.clientLedgerBatch.findMany({ where, include: { period: { select: { periodCode: true } } },
        orderBy: [{ importedAt: 'desc' }, { id: 'asc' }], take: pageSize, skip }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { clientId: scope.clientId, engagementId, totalCount, page, pageSize,
      items: rows.map(b => ({ id: b.id, originKind: 'EXTERNAL', periodId: b.periodId, periodCode: b.period.periodCode,
        bookId: b.bookId, entity: b.entity, currency: b.currency, rowCount: b.rowCount, sourceHash: b.normalizedDatasetDigest,
        importedAt: b.importedAt.toISOString() })) };
  });
}

async function sourceContext(actor: StaffSessionActor, scope: IntakeScope, batchId: string) {
  const load = () => db.$transaction(async tx => {
    const context = await ledgerContext(tx, scope, batchId);
    const explicit = context.parserVersion === GL_EXPLICIT_FLAGS || context.parserVersion === GL_STREAM_FLAGS;
    const explicitStream = context.parserVersion === 'gl-stream-v2-explicit';
    const tooLarge = context.parserVersion === GL_STREAM_FLAGS && (await tx.clientLedgerBatch.findFirstOrThrow({
      where: { ...scope, id: batchId }, select: { journalCount: true },
    })).journalCount > 5000;
    const permissions = explicit && !tooLarge ? await journalRiskPermissions(tx, actor, scope, batchId)
      : { canAnalyzeJournalRisk: false, nativeJournalRiskReadOnly: true };
    return { ...context, ...permissions, unavailableMetadata: tooLarge ? ['Flag evidence retained. Interactive risk analysis supports up to 5,000 journals.'] : explicit ? [] : explicitStream ? ['Staged journal flags are retained. Risk analysis requires a separate flag attestation.'] :
      ['The original import does not prove explicit manual and year-end flags on every line.'] };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  const first = await load();
  const last = await load();
  if (!isDeepStrictEqual(first, last)) throw new UiError(409, 'revision.stale', 'Review the current ledger.');
  return last;
}

export async function ledgerContext(tx: Prisma.TransactionClient, scope: IntakeScope, batchId: string) {
  const batch = await tx.clientLedgerBatch.findFirst({ where: { ...scope, id: batchId, importState: 'SEALED' },
    include: { period: { select: { periodCode: true } } } });
  if (!batch) throw denied();
  const { inputGeneration } = await accountingGeneration(tx, scope);
  const selected = await selectedLedger(tx, scope, batch.periodId, inputGeneration);
  return {
    batchId, clientId: scope.clientId, engagementId: scope.engagementId, periodId: batch.periodId,
    periodCode: batch.period.periodCode, bookId: batch.bookId, entity: batch.entity, currency: batch.currency,
    importState: batch.importState, rawFileSha256: batch.rawFileSha256, originKind: 'EXTERNAL',
    unavailableMetadata: [], canAnalyzeJournalRisk: false, sourceHash: batch.normalizedDatasetDigest,
    profileVersion: batch.profileVersion, parserVersion: batch.parserVersion,
    importedByUserId: batch.importedByUserId, importedAt: batch.importedAt.toISOString(), selected,
  };
}

function amounts(line: ClientLedgerLine) {
  return { lineId: line.id, stableLineId: line.stableLineId, accountCode: line.accountCode,
    debit: line.debit.toFixed(6), credit: line.credit.toFixed(6), functionalAmount: line.functionalAmount.toFixed(6),
    originalCurrency: line.originalCurrency, originalAmount: line.originalAmount.toFixed(6), counterparty: line.intercompanyCounterparty };
}

async function totals(where: Prisma.ClientLedgerLineWhereInput) {
  const { _count, _sum } = await db.clientLedgerLine.aggregate({ where, _count: true, _sum: { debit: true, credit: true } });
  const totalDebit = _sum.debit?.toFixed(6) ?? '0.000000';
  const totalCredit = _sum.credit?.toFixed(6) ?? '0.000000';
  return { totalCount: _count, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

export function ledgerSource(actor: StaffSessionActor, engagementId: string, batchId: string, q: Query) {
  return inspect(actor, engagementId, async scope => {
    const context = await sourceContext(actor, scope, batchId);
    const pageSize = 100;
    const { page, skip } = paging(q, pageSize);
    const parsed = filters.safeParse(q);
    if (!parsed.success) throw invalid();
    const { account, journal, from, to, counterparty } = parsed.data;
    if (from && to && from > to) throw invalid();
    const filter = { accountCodePrefix: account, postedFrom: from ?? null, postedTo: to ?? null,
      stableJournalId: journal, counterparty };
    const where: Prisma.ClientLedgerLineWhereInput = {
      batchId,
      ...(account && { accountCode: { startsWith: account.replace(/[\\%_]/g, '\\$&') } }),
      ...(counterparty && { intercompanyCounterparty: counterparty }),
      journal: { batchId, ...(journal && { stableJournalId: journal }),
        postingDate: { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to) }) } },
    };
    const rows = await db.clientLedgerLine.findMany({ where, skip, take: pageSize,
      include: { journal: { select: { stableJournalId: true, postingDate: true } } },
      orderBy: [{ journal: { postingDate: 'asc' } }, { journal: { stableJournalId: 'asc' } },
        { stableLineId: 'asc' }, { id: 'asc' }] });
    const items = rows.map(l => ({ ...amounts(l), stableJournalId: l.journal.stableJournalId, postingDate: uiDate(l.journal.postingDate),
      branch: l.branch, costCentre: l.costCentre, department: l.department, project: l.project }));
    return { context, filter, rows: { items, page, pageSize, ...await totals(where) }, journalLineLimit };
  });
}

export function ledgerJournal(actor: StaffSessionActor, engagementId: string, batchId: string, q: Query) {
  return inspect(actor, engagementId, async scope => {
    const context = await sourceContext(actor, scope, batchId);
    const key = q['journal'];
    if (typeof key !== 'string' || !key.trim() || key.length > 200) throw invalid();
    const record = await db.clientLedgerJournal.findFirst({ where: { batchId, stableJournalId: key.trim() } });
    if (!record) throw denied();
    const where = { batchId, journalId: record.id };
    const lines = await db.clientLedgerLine.findMany({ where, orderBy: [{ stableLineId: 'asc' }, { id: 'asc' }],
      take: journalLineLimit + 1 });
    if (lines.length > journalLineLimit) throw new UiError(400, 'gate.blocked', 'This journal exceeds the interactive drill-down limit.');
    const { totalCount, ...sums } = await totals(where);
    const explicitFlags = [GL_EXPLICIT_FLAGS, GL_STREAM_FLAGS, 'gl-stream-v2-explicit'].includes(context.parserVersion);
    return { context, journalLineLimit, journal: { stableJournalId: record.stableJournalId, postingDate: uiDate(record.postingDate),
      documentNumber: record.documentNumber, currency: context.currency,
      isManual: explicitFlags || record.isManual ? record.isManual : null,
      isYearEnd: explicitFlags || record.isYearEnd ? record.isYearEnd : null,
      reversalReference: record.reversalReference, lines: lines.map(amounts), lineCount: totalCount, ...sums } };
  });
}

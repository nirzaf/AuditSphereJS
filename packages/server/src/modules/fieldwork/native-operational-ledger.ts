import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';

type Tx = Prisma.TransactionClient;
export type NativeLedgerScope = Readonly<{ firmId: string; clientId: string; periodId: string; startDate: Date;
  endDate: Date; currency: string; bookkeepingActive: boolean; periodCode: string; basis: string }>;

const invalid = () => new UiError(400, 'mapping.invalid');
const denied = () => new UiError(403, 'scope.denied');
// Includes approved opening-only accounts as well as accounts with posted period movements.
const maxSummaries = 10000;
const maxSignedBigint = 9223372036854775807n;
const digits = z.string().regex(/^\d{1,19}$/);
const bound = (min: number, max: number) => digits.transform(Number).pipe(z.number().int().min(min).max(max));
const isoDate = z.iso.date().refine(x => !x.startsWith('0000'));
const code = z.string().max(100).trim().refine(x => !x.includes('\0')).transform(x => x || undefined);
const schema = z.strictObject({
  periodId: z.guid().transform(x => x.toLowerCase()),
  page: bound(0, 10000),
  pageSize: bound(1, 200),
  fromDate: isoDate.optional(),
  toDate: isoDate.optional(),
  accountCodeFrom: code.optional(),
  accountCodeTo: code.optional(),
  reference: code.optional(),
  sourceType: z.string().max(100).trim().transform(x => x.toUpperCase()).pipe(z.enum(['', 'NATIVE_JOURNAL', 'REVERSAL', 'SALES_INVOICE', 'PURCHASE_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_CREDIT_NOTE'])).optional(),
  includeZeroAccounts: z.literal('false').optional(),
  postingSnapshotThrough: digits.transform(BigInt).refine(x => x <= maxSignedBigint).optional(),
});

export function decodeNativeLedgerQuery(query: unknown, scope: Pick<NativeLedgerScope, 'periodId' | 'startDate' | 'endDate'>) {
  const result = schema.safeParse(query);
  if (!result.success) throw invalid();
  const q = result.data;
  if (q.periodId !== scope.periodId.toLowerCase()) throw denied();
  const periodStart = scope.startDate.toISOString().slice(0, 10), periodEnd = scope.endDate.toISOString().slice(0, 10);
  const fromDate = q.fromDate ?? periodStart, toDate = q.toDate ?? periodEnd;
  if (fromDate < periodStart || toDate > periodEnd || fromDate > toDate ||
    (q.accountCodeFrom !== undefined && q.accountCodeTo !== undefined && q.accountCodeFrom > q.accountCodeTo) ||
    (q.page > 0 && q.postingSnapshotThrough === undefined)) throw invalid();
  return { ...q, fromDate, toDate };
}

type AccountIdentity = { accountId: string; accountCode: string; accountName: string };
type AccountRow = AccountIdentity & { debitMovement: string; creditMovement: string; netMovement: string };
type TrialBalanceRow = AccountIdentity & { openingDebit: string; openingCredit: string; periodDebit: string; periodCredit: string;
  closingDebit: string; closingCredit: string };
type EntryRow = { sourceType: 'NATIVE_JOURNAL' | 'REVERSAL' | 'SALES_INVOICE' | 'PURCHASE_INVOICE' | 'SALES_CREDIT_NOTE' | 'PURCHASE_CREDIT_NOTE';
  creditNoteId: string | null; creditSubmissionId: string | null; invoiceId: string | null; invoiceSubmissionId: string | null; journalId: string; journalNumber: string; postingDate: string; lineNumber: number;
  accountCode: string; accountName: string; description: string; debit: string; credit: string; reversesJournalId: string | null;
  reversedByJournalId: string | null; reversedByStatus: string | null };
type Summary = Omit<TrialBalanceRow, keyof AccountIdentity>;

const currencySides = ['openingDebit','openingCredit','periodDebit','periodCredit','closingDebit','closingCredit'] as const;

// tx is the authenticated service's repeatable-read transaction; don't use this selector directly from a route.
// Native standard journal POST transitions are the view's only physical rows; no legacy period, fake opening,
// derived postings or firm GL. All rows are aggregated in PostgreSQL before bounded transfer.
export async function readNativeOperationalLedger(tx: Tx, scope: NativeLedgerScope, query: unknown) {
  const q = decodeNativeLedgerQuery(query, scope);
  const opening = await tx.nativeOperationalOpeningBalance.findFirst({
    where: { firmId: scope.firmId, clientId: scope.clientId, periodId: scope.periodId },
    select: { manifestSha256: true, currency: true, asOfDate: true, lines: true,
      approval: { select: { manifestSha256: true } } },
  });
  if (opening && (!opening.approval || opening.approval.manifestSha256 !== opening.manifestSha256 ||
      opening.currency !== scope.currency || opening.asOfDate.toISOString().slice(0,10) !== scope.startDate.toISOString().slice(0,10)))
    throw new UiError(400, 'gate.blocked');
  const retainedOpening = z.array(z.strictObject({
    accountId: z.guid(), accountCode: z.string().min(1).max(100), accountName: z.string().min(1).max(200),
    debit: z.string().regex(/^\d{1,13}\.\d{6}$/), credit: z.string().regex(/^\d{1,13}\.\d{6}$/),
  })).max(5000).safeParse(opening?.lines ?? []);
  if (!retainedOpening.success || (opening && retainedOpening.data.length < 2) ||
      new Set(retainedOpening.data.map(x => x.accountId)).size !== retainedOpening.data.length)
    throw new UiError(400, 'gate.blocked');
  const exactScope = Prisma.sql`"firmId"=${scope.firmId}::uuid AND "clientId"=${scope.clientId}::uuid AND "periodId"=${scope.periodId}::uuid`;
  const [latest] = await tx.$queryRaw<{ sequence: bigint }[]>`
    SELECT COALESCE(MAX("postingSequence"),0)::bigint AS sequence FROM "NativeOperationalPostedLedgerLine" WHERE ${exactScope}`;
  // Approval is necessarily before the period's first retained POST. Preserve the old zero
  // as pre-opening and reserve milestone 1 only if independent approval exists.
  if (!latest) throw invalid();
  const milestone = opening ? 1n : 0n;
  const latestToken = latest.sequence + milestone;
  if (latestToken > maxSignedBigint || (q.postingSnapshotThrough !== undefined && q.postingSnapshotThrough > latestToken)) throw invalid();
  const token = q.postingSnapshotThrough ?? latestToken;
  const seeOpening = !!opening && token > 0n;
  const sequence = token === 0n ? 0n : token - milestone;
  const scoped = Prisma.sql`${exactScope} AND "postingSequence"<=${sequence}::bigint`;
  const periodRange = Prisma.sql`"postingDate" BETWEEN ${q.fromDate}::date AND ${q.toDate}::date`;
  const accountRange = Prisma.sql`${q.accountCodeFrom === undefined ? Prisma.empty : Prisma.sql` AND "accountCode" COLLATE "C" >= ${q.accountCodeFrom}`}
    ${q.accountCodeTo === undefined ? Prisma.empty : Prisma.sql` AND "accountCode" COLLATE "C" <= ${q.accountCodeTo}`}`;
  // strpos gives exact case-sensitive substring semantics without LIKE wildcard reinterpretation.
  const reference = q.reference === undefined ? Prisma.empty :
    Prisma.sql` AND (strpos("journalNumber",${q.reference})>0 OR strpos("journalDescription",${q.reference})>0)`;
  const source = q.sourceType ? Prisma.sql` AND "sourceType"=${q.sourceType}` : Prisma.empty;
  const entryScope = Prisma.sql`${scoped} AND ${periodRange} ${accountRange} ${reference} ${source}`;
  const grouped = Prisma.sql`"accountId","accountCode","accountName"`;
  const [counts] = await tx.$queryRaw<{ totalEntries: bigint; periodTotalEntries: bigint }[]>`
    SELECT count(*) FILTER(WHERE true ${accountRange} ${reference} ${source}) AS "totalEntries", count(*) AS "periodTotalEntries"
    FROM "NativeOperationalPostedLedgerLine" WHERE ${scoped} AND ${periodRange}`;
  if (!counts || counts.periodTotalEntries > 2147483647n || counts.totalEntries > 2147483647n) throw invalid();
  const accounts = await tx.$queryRaw<AccountRow[]>`
    SELECT ${grouped},sum(debit)::text AS "debitMovement",sum(credit)::text AS "creditMovement",
      sum("signedAmount")::text AS "netMovement"
    FROM "NativeOperationalPostedLedgerLine" WHERE ${entryScope} GROUP BY ${grouped}
    ORDER BY "accountCode" COLLATE "C","accountId","accountName" COLLATE "C" LIMIT ${maxSummaries+1}`;
  if (accounts.length > maxSummaries) throw invalid();
  const entryRows = await tx.$queryRaw<EntryRow[]>`
    SELECT "journalId","journalNumber","postingDate"::text,"lineNumber","accountCode","accountName",description,
      debit::text,credit::text,"reversesJournalId","sourceType","invoiceId","invoiceSubmissionId","creditNoteId","creditSubmissionId",
      CASE WHEN "reversedByPostingSequence"<=${sequence}::bigint THEN "reversedByJournalId" END AS "reversedByJournalId",
      CASE WHEN "reversedByPostingSequence"<=${sequence}::bigint THEN "reversedByStatus" END AS "reversedByStatus"
    FROM "NativeOperationalPostedLedgerLine" WHERE ${entryScope}
    ORDER BY "postingDate","journalNumber" COLLATE "C","journalId","lineNumber"
    LIMIT ${q.pageSize} OFFSET ${q.page*q.pageSize}`;
  const entries = entryRows.map(({ sourceType, invoiceId, invoiceSubmissionId, creditNoteId, creditSubmissionId, ...entry }) => {
    if (sourceType === 'SALES_CREDIT_NOTE' || sourceType === 'PURCHASE_CREDIT_NOTE') {
      if (!creditNoteId || !creditSubmissionId || invoiceId || invoiceSubmissionId ||
          entry.reversesJournalId || entry.reversedByJournalId || entry.reversedByStatus)
        throw new UiError(400, 'protected-state.denied');
      return { ...entry, sourceType, creditNoteId, creditSubmissionId };
    }
    if (creditNoteId || creditSubmissionId) throw new UiError(400, 'protected-state.denied');
    if (sourceType === 'SALES_INVOICE' || sourceType === 'PURCHASE_INVOICE') {
      if (!invoiceId || !invoiceSubmissionId || entry.reversesJournalId || entry.reversedByJournalId || entry.reversedByStatus)
        throw new UiError(400, 'protected-state.denied');
      return { ...entry, sourceType, invoiceId, invoiceSubmissionId };
    }
    if (invoiceId || invoiceSubmissionId || !['REVERSAL', 'NATIVE_JOURNAL'].includes(sourceType))
      throw new UiError(400, 'protected-state.denied');
    return entry;
  });
  // A reference filter narrows visible entries/account movements, not the trial balance basis.
  const rows = await tx.$queryRaw<TrialBalanceRow[]>`
    WITH movement AS (
      SELECT ${grouped},
        COALESCE(sum("signedAmount") FILTER (WHERE "postingDate"<${q.fromDate}::date),0) AS opening,
        COALESCE(sum(debit) FILTER (WHERE "postingDate">=${q.fromDate}::date),0) AS debit,
        COALESCE(sum(credit) FILTER (WHERE "postingDate">=${q.fromDate}::date),0) AS credit
      FROM "NativeOperationalPostedLedgerLine" WHERE ${scoped} AND "postingDate"<=${q.toDate}::date ${accountRange}
      GROUP BY ${grouped}
    ), combined AS (
      SELECT "accountId","accountCode","accountName", opening, debit, credit FROM movement
      UNION ALL
      SELECT "accountId","accountCode","accountName", debit-credit, 0::numeric, 0::numeric
      FROM jsonb_to_recordset(${JSON.stringify(seeOpening ? retainedOpening.data : [])}::jsonb) AS seed(
        "accountId" uuid,"accountCode" text,"accountName" text,debit numeric(19,6),credit numeric(19,6))
      WHERE true ${accountRange}
    ), balances AS (
      SELECT ${grouped},sum(opening) AS opening,sum(debit) AS debit,sum(credit) AS credit FROM combined GROUP BY ${grouped}
    )
    SELECT ${grouped}, trim_scale(greatest(opening,0))::text AS "openingDebit",trim_scale(greatest(-opening,0))::text AS "openingCredit",
      trim_scale(debit)::text AS "periodDebit",trim_scale(credit)::text AS "periodCredit",
      trim_scale(greatest(opening+debit-credit,0))::text AS "closingDebit",trim_scale(greatest(-(opening+debit-credit),0))::text AS "closingCredit"
    FROM balances WHERE opening<>0 OR debit<>0 OR credit<>0
    ORDER BY "accountCode" COLLATE "C","accountId","accountName" COLLATE "C" LIMIT ${maxSummaries+1}`;
  if (rows.length > maxSummaries) throw invalid();
  return { nativeManualLedger: true as const, nativeInvoicePosting: true as const, nativeCreditPosting: true as const, clientId: scope.clientId, periodId: scope.periodId, periodCode: scope.periodCode,
    currency: scope.currency, basis: scope.basis, page: q.page, pageSize: q.pageSize, totalEntries: Number(counts.totalEntries),
    periodTotalEntries: Number(counts.periodTotalEntries), postingSnapshotThrough: token.toString(), accounts, entries,
    bookkeepingActive: scope.bookkeepingActive,
    trialBalance: { fromDate: q.fromDate, toDate: q.toDate, source: seeOpening ? 'NATIVE_POSTED_ACTIVITY_WITH_REVIEWED_OPENING' : 'NATIVE_POSTED_PERIOD_ACTIVITY', ...sumNativeLedgerSides(rows), rows } };
}

// Each side is PG-trimmed exact decimal with at most 6 fractional digits. Summing as bigint preserves
// all original digits even if aggregate movements exceed the numeric(19,6) per-line storage range.
export function sumNativeLedgerSides(rows: readonly Summary[]): Summary {
  const scaled = (value: string) => {
    if (!/^\d+(?:\.\d{1,6})?$/.test(value)) throw invalid();
    const [whole, fractional = ''] = value.split('.');
    return BigInt(whole!) * 1000000n + BigInt(fractional.padEnd(6,'0'));
  };
  const format = (value: bigint) => {
    const fraction = (value % 1000000n).toString().padStart(6,'0').replace(/0+$/,'');
    return (value / 1000000n).toString() + (fraction ? '.' + fraction : '');
  };
  const sum = (key: keyof Summary) => format(rows.reduce((total, line) => total + scaled(line[key]), 0n));
  return { openingDebit: sum(currencySides[0]), openingCredit: sum(currencySides[1]),
    periodDebit: sum(currencySides[2]), periodCredit: sum(currencySides[3]), closingDebit: sum(currencySides[4]), closingCredit: sum(currencySides[5]) };
}

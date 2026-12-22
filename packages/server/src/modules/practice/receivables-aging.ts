import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { FEE_MILESTONE_SOURCE, financeAuthority, refusal } from './billing.js';

/**
 * GET /finance/receivables-aging and POST /finance/receivables-aging/export (source FirmReceivablesAgingQuery with
 * FirmReceivablesAgingPolicy): every posted firm invoice aged on a UTC as-of date for a firm-wide finance manager or
 * reviewer. Historical balances use the immutable posting, receipt, allocation, reversal-review and credit dates; the due
 * date is the last independently approved payment-terms revision reviewed before the cutoff. Currency totals are never
 * combined. The source also ages a CANCELLED invoice cancelled after the cutoff; the source has no command that cancels an
 * invoice and no cancellation date is stored here, so no such invoice can exist yet.
 */
const MAX_INVOICES = 10_000;
const MAX_TERMS_REVISIONS = 50_000;
const MS_PER_DAY = 86_400_000;

export const AGING_BUCKETS = {
  current: 'CURRENT_NOT_YET_DUE',
  overdue1To30: 'OVERDUE_1_30',
  overdue31To60: 'OVERDUE_31_60',
  overdue61To90: 'OVERDUE_61_90',
  overdueOver90: 'OVERDUE_OVER_90',
  undated: 'UNDATED_REVIEW_REQUIRED',
  settled: 'SETTLED',
} as const;

const DATE_BASIS = 'UTC invoice posting, receipt received/allocated, approved allocation-reversal review, credit issue, and terms-review dates; exclusive cutoff is midnight after the selected date. Reopened accounting periods do not rewrite these billing event timestamps.';
const BUCKET_POLICY = 'Due on or after the as-of date is Current / Not Yet Due; overdue day 1–30, 31–60, 61–90, and >90. Zero balance is Settled. Invoices without approved terms are undated; a pending or rejected change does not replace the last approved due date. There is no separate billing-dispute state; an outstanding balance remains aged until a credit or allocation reversal is approved. Unallocated cash is excluded. Currency totals are never combined.';

const zero = () => new Prisma.Decimal(0);
// Totalling individually valid invoices can exceed 20 significant digits. Keep the extra precision
// in the report's subtotals, without changing lookups, per-invoice amounts or other reports.
const SubtotalDecimal = Prisma.Decimal.clone({ precision: 40 });
const zeroSubtotal = () => new SubtotalDecimal(0);
const money = (value: Prisma.Decimal) => value.toFixed(6);
const day = (value: Date) => value.toISOString().slice(0, 10);
const dayNumber = (value: string) => Date.parse(`${value}T00:00:00Z`) / MS_PER_DAY;
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Source ParseAsOfDate: exactly yyyy-MM-dd and a real calendar date; DateOnly.MaxValue is refused by the query. */
export function parseAsOfDate(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(first)) return null;
  const parsed = new Date(`${first}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || day(parsed) !== first || first.startsWith('0000')) return null;
  return first;
}

/** Calendar-date arithmetic: a due date equal to the as-of date is not overdue. */
export function daysOverdue(dueDate: string | null, asOfDate: string): number | null {
  if (dueDate === null) return null;
  return dueDate < asOfDate ? dayNumber(asOfDate) - dayNumber(dueDate) : 0;
}

export function agingBucket(dueDate: string | null, asOfDate: string, outstanding: Prisma.Decimal): string {
  if (outstanding.isZero()) return AGING_BUCKETS.settled;
  if (dueDate === null) return AGING_BUCKETS.undated;
  const days = daysOverdue(dueDate, asOfDate) ?? 0;
  return days <= 0 ? AGING_BUCKETS.current : days <= 30 ? AGING_BUCKETS.overdue1To30 : days <= 60 ? AGING_BUCKETS.overdue31To60
    : days <= 90 ? AGING_BUCKETS.overdue61To90 : AGING_BUCKETS.overdueOver90;
}

type Row = {
  invoiceId: string; clientId: string; legalClientName: string; engagementId: string | null; engagementName: string | null;
  invoiceType: string; invoiceNumber: string; dueDate: string | null; originalAmount: Prisma.Decimal; appliedReceipts: Prisma.Decimal;
  reversedReceipts: Prisma.Decimal; appliedCredits: Prisma.Decimal; outstanding: Prisma.Decimal; daysOverdue: number | null;
  bucket: string; currency: string; paymentTermsStatus: string; financeRecipients: string[];
  effectivePaymentTermsRevision: string | null;
};

type Subtotal = {
  clientId: string | null; legalClientName: string | null; engagementId: string | null; engagementName: string | null; currency: string;
  invoiceCount: number; originalAmount: Prisma.Decimal; appliedReceipts: Prisma.Decimal; reversedReceipts: Prisma.Decimal;
  appliedCredits: Prisma.Decimal; outstanding: Prisma.Decimal;
};

export type ReceivablesAgingReport = { asOfDate: string; dateBasis: string; bucketPolicy: string; rows: Row[];
  clientCurrencySubtotals: Subtotal[]; engagementCurrencySubtotals: Subtotal[]; currencySubtotals: Subtotal[] };

const unavailable = () => refusal('scope.denied', 'Access denied.');
const invalidDate = () => refusal('finance.as-of-invalid', 'Choose a valid report date.');

/** Source GetAsync: a firm-wide finance authority, one repeatable-read snapshot, and access rechecked after the read. */
export async function receivablesAging(actor: StaffSessionActor, asOfDate: string, clientId: string | null = null): Promise<ReceivablesAgingReport> {
  if (asOfDate === '9999-12-31') throw invalidDate();
  if (!await financeAuthority(actor, 'BILLING', null)) throw unavailable();
  const report = await db.$transaction(tx => agingForSnapshot(tx, actor, asOfDate, clientId),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!await financeAuthority(actor, 'BILLING', null)) throw unavailable();
  return report;
}

/** Source GetForLockedSnapshotAsync: the caller owns the repeatable-read snapshot. */
export async function agingForSnapshot(tx: Prisma.TransactionClient, actor: StaffSessionActor, asOfDate: string,
  clientId: string | null = null): Promise<ReceivablesAgingReport> {
  if (asOfDate === '9999-12-31') throw invalidDate();
  if (!await financeAuthority(actor, 'BILLING', null, tx)) throw unavailable();
  const firmId = actor.firmId;
  const cutoff = new Date(Date.parse(`${asOfDate}T00:00:00Z`) + MS_PER_DAY);
  const asOfStart = new Date(`${asOfDate}T00:00:00Z`);

  const accounts = await tx.billingAccount.findMany({ where: { firmId, ...(clientId ? { clientId } : {}) }, select: { id: true, clientId: true, currency: true } });
  const accountById = new Map(accounts.map(account => [account.id, account]));
  const invoices = accounts.length === 0 ? [] : await tx.billingInvoice.findMany({
    where: { firmId, billingAccountId: { in: accounts.map(account => account.id) }, postedAt: { not: null, lt: cutoff }, status: { in: ['POSTED', 'SENT'] } },
    orderBy: [{ postedAt: 'asc' }, { id: 'asc' }], take: MAX_INVOICES + 1,
    select: { id: true, billingAccountId: true, currency: true, invoiceNumber: true, total: true },
  });
  if (invoices.length > MAX_INVOICES)
    throw refusal('finance.report-limit', 'This report exceeds the 10,000-invoice interactive limit. Narrow the report date range and try again.');
  const invoiceIds = invoices.map(invoice => invoice.id);
  const clientIds = [...new Set(invoices.map(invoice => accountById.get(invoice.billingAccountId)!.clientId))];
  const clientNames = new Map((clientIds.length === 0 ? [] : await tx.client.findMany({ where: { firmId, id: { in: clientIds } }, select: { id: true, legalName: true, name: true } }))
    .map(client => [client.id, client.legalName ?? client.name]));

  const terms = invoiceIds.length === 0 ? [] : await tx.billingInvoicePaymentTermsRevision.findMany({
    where: { firmId, invoiceId: { in: invoiceIds }, submittedAt: { lt: cutoff } }, orderBy: [{ invoiceId: 'asc' }, { revision: 'asc' }],
    take: MAX_TERMS_REVISIONS + 1, select: { invoiceId: true, revision: true, dueDate: true, status: true, reviewedAt: true },
  });
  if (terms.length > MAX_TERMS_REVISIONS)
    throw refusal('finance.report-limit', 'This report has too much retained payment-terms history to calculate safely. Contact a firm administrator.');
  const termsByInvoice = new Map<string, { dueDate: string | null; approvedRevision: string | null; status: string }>();
  // SQL orders revisions ascending. Replace the status at every revision but keep
  // the last effective approved due date through a later rejection or pending review.
  for (const term of terms) {
    const effective = term.reviewedAt !== null && term.reviewedAt < cutoff;
    const approved = effective && term.status === 'APPROVED';
    const previous = termsByInvoice.get(term.invoiceId);
    termsByInvoice.set(term.invoiceId, {
      dueDate: approved ? day(term.dueDate) : (previous?.dueDate ?? null),
      approvedRevision: approved ? term.revision.toString() : (previous?.approvedRevision ?? null),
      status: effective ? term.status : 'PENDING_REVIEW',
    });
  }

  // Source GetForLockedSnapshotAsync: aggregate before transfer. Separating allocations and approved
  // reversals prevents multiple reversal receipts from multiplying the original applied amount.
  const settlements = invoiceIds.length === 0 ? [] : await tx.$queryRaw<{
    invoiceId: string; appliedReceipts: Prisma.Decimal; reversedReceipts: Prisma.Decimal; appliedCredits: Prisma.Decimal;
  }[]>`
    WITH invoice_scope AS (
      SELECT unnest(ARRAY[${Prisma.join(invoiceIds)}]::uuid[]) AS id
    ), effective_allocations AS (
      SELECT a.id, a."firmId", a."invoiceId", a.amount
      FROM invoice_scope i
      JOIN "BillingReceiptAllocation" a ON a."invoiceId" = i.id AND a."firmId" = ${firmId}::uuid
      JOIN "BillingReceipt" r ON (r."firmId", r.id) = (a."firmId", a."receiptId")
      WHERE a."createdAt" < ${cutoff} AND r.status = 'RECORDED' AND r."receivedAt" < ${cutoff}
    ), movements AS (
      SELECT "invoiceId", SUM(amount) AS receipts, 0::numeric AS reversals, 0::numeric AS credits
      FROM effective_allocations GROUP BY "invoiceId"
      UNION ALL
      SELECT a."invoiceId", 0::numeric, SUM(v.amount), 0::numeric
      FROM effective_allocations a
      JOIN "BillingReceiptAllocationReversal" v ON (v."firmId", v."receiptAllocationId") = (a."firmId", a.id)
      WHERE v.status = 'APPROVED' AND v."reviewedAt" < ${cutoff}
      GROUP BY a."invoiceId"
      UNION ALL
      SELECT c."invoiceId", 0::numeric, 0::numeric, SUM(c.amount)
      FROM invoice_scope i
      JOIN "BillingCreditNote" c ON c."invoiceId" = i.id AND c."firmId" = ${firmId}::uuid
      WHERE c.status = 'ISSUED' AND c."createdAt" < ${cutoff}
      GROUP BY c."invoiceId"
    )
    SELECT "invoiceId", SUM(receipts) AS "appliedReceipts", SUM(reversals) AS "reversedReceipts", SUM(credits) AS "appliedCredits"
    FROM movements GROUP BY "invoiceId"`;
  const settlementsByInvoice = new Map(settlements.map(row => [row.invoiceId, row]));

  // Fee milestone bindings: one per invoice at most, and only to an agreement of the invoice's own client.
  const milestoneLines = invoiceIds.length === 0 ? [] : await tx.billingInvoiceLine.findMany({
    where: { firmId, invoiceId: { in: invoiceIds }, sourceKind: FEE_MILESTONE_SOURCE, sourceId: { not: null } }, select: { invoiceId: true, sourceId: true },
  });
  const milestones = new Map((milestoneLines.length === 0 ? [] : await tx.feeMilestone.findMany({
    where: { firmId, id: { in: [...new Set(milestoneLines.map(line => line.sourceId!))] }, kind: { in: ['ADVANCE', 'BALANCE'] } },
    select: { id: true, kind: true, agreement: { select: { practiceClientId: true, engagementId: true } } },
  })).map(milestone => [milestone.id, milestone]));
  const invoiceClient = new Map(invoices.map(invoice => [invoice.id, accountById.get(invoice.billingAccountId)!.clientId]));
  const milestoneLinks = milestoneLines.flatMap(line => {
    const milestone = milestones.get(line.sourceId!);
    return milestone && milestone.agreement.practiceClientId === invoiceClient.get(line.invoiceId)
      ? [{ invoiceId: line.invoiceId, kind: milestone.kind, engagementId: milestone.agreement.engagementId }] : [];
  });
  const milestoneByInvoice = new Map<string, typeof milestoneLinks[number]>();
  for (const link of milestoneLinks) {
    // ADR-0018: an invoice bound to more than one milestone is ambiguous and refuses the report.
    if (milestoneByInvoice.has(link.invoiceId))
      throw refusal('finance.fee-source-invalid', 'A posted fee invoice has an ambiguous milestone binding. Contact a firm administrator.');
    milestoneByInvoice.set(link.invoiceId, link);
  }

  // The source groups distinct retained (invoice, engagement) links. An invoice with several
  // engagements is still TIME, but has no single engagement subtotal. Transfer at most one row per invoice.
  const timeAttributions = invoiceIds.length === 0 ? [] : await tx.$queryRaw<{
    invoiceId: string; engagementId: string | null;
  }[]>`
    SELECT l."invoiceId", CASE WHEN COUNT(DISTINCT t."engagementId") = 1
      THEN MIN(t."engagementId"::text) END AS "engagementId"
    FROM "BillingInvoiceLine" l
    JOIN "PracticeTimeEntry" t ON (t."firmId", t.id) = (l."firmId", l."sourceId")
    WHERE l."firmId" = ${firmId}::uuid
      AND l."invoiceId" = ANY(ARRAY[${Prisma.join(invoiceIds)}]::uuid[])
      AND l."sourceKind" = 'TIME'
    GROUP BY l."invoiceId"`;
  const timeEngagementByInvoice = new Map(timeAttributions.map(link => [link.invoiceId, link.engagementId]));

  const engagementIds = [...new Set([...milestoneLinks.flatMap(link => link.engagementId ? [link.engagementId] : []),
    ...[...timeEngagementByInvoice.values()].flatMap(id => id ? [id] : [])])];
  const engagementNames = new Map((engagementIds.length === 0 ? [] : await tx.engagement.findMany({
    where: { firmId, id: { in: engagementIds } }, select: { id: true, serviceRoute: true, periodStart: true, periodEnd: true },
  })).map(engagement => [engagement.id,
    // Source SQL concatenation: any missing part leaves the name missing.
    engagement.serviceRoute !== null && engagement.periodStart && engagement.periodEnd
      ? `${engagement.serviceRoute} · ${day(engagement.periodStart)}–${day(engagement.periodEnd)}` : null]));

  // Source GetForLockedSnapshotAsync projects only the finance roles eligible at the as-of day.
  // Keep unrelated contact details in the database; this read never authorizes delivery.
  const contacts = clientIds.length === 0 ? [] : await tx.$queryRaw<{
    clientId: string; name: string; email: string;
  }[]>`
    SELECT DISTINCT c."clientId", c.name, c.email
    FROM "ClientContact" c
    WHERE c."firmId" = ${firmId}::uuid
      AND c."clientId" = ANY(ARRAY[${Prisma.join(clientIds)}]::uuid[])
      AND (c."validFrom" IS NULL OR c."validFrom" < ${cutoff})
      AND (c."validTo" IS NULL OR c."validTo" >= ${asOfStart})
      AND upper(c."contactRole") LIKE ANY (ARRAY['%BILLING%', '%FINANCE%', '%ACCOUNTS%'])
  `;
  const byClient = new Map<string, Set<string>>();
  for (const contact of contacts) {
    const names = byClient.get(contact.clientId) ?? new Set<string>();
    names.add(`${contact.name} <${contact.email}>`);
    byClient.set(contact.clientId, names);
  }
  const recipients = new Map([...byClient].map(([id, names]) => [id, [...names].sort(ordinal)]));

  const rows: Row[] = invoices.map(invoice => {
    const account = accountById.get(invoice.billingAccountId)!;
    const term = termsByInvoice.get(invoice.id);
    const dueDate = term?.dueDate ?? null;
    const settlement = settlementsByInvoice.get(invoice.id);
    const receiptsApplied = settlement?.appliedReceipts ?? zero();
    const receiptsReversed = settlement?.reversedReceipts ?? zero();
    const creditsApplied = settlement?.appliedCredits ?? zero();
    const balance = invoice.total.minus(receiptsApplied).plus(receiptsReversed).minus(creditsApplied);
    const outstanding = balance.isNegative() ? zero() : balance;
    const milestone = milestoneByInvoice.get(invoice.id);
    const invoiceType = milestone?.kind === 'ADVANCE' ? 'ADVANCE' : milestone?.kind === 'BALANCE' ? 'FINAL'
      : timeEngagementByInvoice.has(invoice.id) ? 'TIME' : 'OTHER';
    const engagementId = milestone ? milestone.engagementId : timeEngagementByInvoice.get(invoice.id) ?? null;
    return {
      invoiceId: invoice.id, clientId: account.clientId, legalClientName: clientNames.get(account.clientId) ?? '', engagementId,
      engagementName: engagementId ? engagementNames.get(engagementId) ?? null : null, invoiceType, invoiceNumber: invoice.invoiceNumber, dueDate,
      originalAmount: invoice.total, appliedReceipts: receiptsApplied, reversedReceipts: receiptsReversed, appliedCredits: creditsApplied, outstanding,
      daysOverdue: daysOverdue(dueDate, asOfDate), bucket: agingBucket(dueDate, asOfDate, outstanding), currency: invoice.currency || account.currency,
      paymentTermsStatus: term?.status ?? 'NOT_CONFIGURED', financeRecipients: recipients.get(account.clientId) ?? [],
      effectivePaymentTermsRevision: term?.approvedRevision ?? null,
    };
  });

  const subtotal = (key: Omit<Subtotal, 'invoiceCount' | 'originalAmount' | 'appliedReceipts' | 'reversedReceipts' | 'appliedCredits' | 'outstanding'>, group: Row[]): Subtotal => ({
    ...key, invoiceCount: group.length,
    originalAmount: group.reduce((total, row) => total.plus(row.originalAmount), zeroSubtotal()),
    appliedReceipts: group.reduce((total, row) => total.plus(row.appliedReceipts), zeroSubtotal()),
    reversedReceipts: group.reduce((total, row) => total.plus(row.reversedReceipts), zeroSubtotal()),
    appliedCredits: group.reduce((total, row) => total.plus(row.appliedCredits), zeroSubtotal()),
    outstanding: group.reduce((total, row) => total.plus(row.outstanding), zeroSubtotal()),
  });
  const groupBy = (source: Row[], key: (row: Row) => string) => {
    const groups = new Map<string, Row[]>();
    for (const row of source) {
      const k = key(row), group = groups.get(k);
      if (group) group.push(row);
      else groups.set(k, [row]);
    }
    return [...groups.values()];
  };
  const clientCurrencySubtotals = groupBy(rows, row => `${row.clientId}\u0000${row.currency}`)
    .sort((a, b) => ordinal(a[0].legalClientName, b[0].legalClientName) || ordinal(a[0].currency, b[0].currency))
    .map(group => subtotal({ clientId: group[0].clientId, legalClientName: group[0].legalClientName, engagementId: null, engagementName: null, currency: group[0].currency }, group));
  const engagementCurrencySubtotals = groupBy(rows.filter(row => row.engagementId !== null), row => `${row.clientId}\u0000${row.engagementId}\u0000${row.currency}`)
    .sort((a, b) => ordinal(a[0].legalClientName, b[0].legalClientName) || ordinal(a[0].engagementName ?? '', b[0].engagementName ?? '') || ordinal(a[0].currency, b[0].currency))
    .map(group => subtotal({ clientId: group[0].clientId, legalClientName: group[0].legalClientName, engagementId: group[0].engagementId,
      engagementName: group[0].engagementName, currency: group[0].currency }, group));
  const currencySubtotals = groupBy(rows, row => row.currency).sort((a, b) => ordinal(a[0].currency, b[0].currency))
    .map(group => subtotal({ clientId: null, legalClientName: null, engagementId: null, engagementName: null, currency: group[0].currency }, group));

  return { asOfDate, dateBasis: DATE_BASIS, bucketPolicy: BUCKET_POLICY, rows, clientCurrencySubtotals, engagementCurrencySubtotals, currencySubtotals };
}

// The approval revision is private snapshot evidence, not a finance view field.
const rowJson = ({ effectivePaymentTermsRevision: _effectiveRevision, ...row }: Row) => ({
  ...row, originalAmount: money(row.originalAmount), appliedReceipts: money(row.appliedReceipts), reversedReceipts: money(row.reversedReceipts),
  appliedCredits: money(row.appliedCredits), outstanding: money(row.outstanding),
});
const subtotalJson = (row: Subtotal) => ({
  ...row, originalAmount: money(row.originalAmount), appliedReceipts: money(row.appliedReceipts), reversedReceipts: money(row.reversedReceipts),
  appliedCredits: money(row.appliedCredits), outstanding: money(row.outstanding),
});

/** The UI read: the report with exact decimal strings. */
export async function receivablesAgingView(actor: StaffSessionActor, rawAsOf: unknown) {
  const asOfDate = parseAsOfDate(rawAsOf);
  if (asOfDate === null) throw refusal('finance.as-of-invalid', 'Provide the report date in YYYY-MM-DD format.');
  const report = await receivablesAging(actor, asOfDate);
  return {
    ...report, rows: report.rows.map(rowJson), clientCurrencySubtotals: report.clientCurrencySubtotals.map(subtotalJson),
    engagementCurrencySubtotals: report.engagementCurrencySubtotals.map(subtotalJson), currencySubtotals: report.currencySubtotals.map(subtotalJson),
  };
}

/** Source Cell: quoted, with a leading formula character neutralised. */
const cell = (value: string) => `"${(/^[=+\-@]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;

/** Source ExportAsync: the report as CSV rows, then client, engagement and currency subtotal rows. */
export async function receivablesAgingExport(actor: StaffSessionActor, body: unknown): Promise<{ fileName: string; asOfDate: string; csv: string }> {
  const raw = body && typeof body === 'object' ? (body as { asOfDate?: unknown }).asOfDate : undefined;
  const asOfDate = typeof raw === 'string' ? parseAsOfDate(raw) : null;
  if (asOfDate === null) throw refusal('finance.as-of-invalid', 'Provide the report date in YYYY-MM-DD format.');
  const report = await receivablesAging(actor, asOfDate);
  const lines = ['As of date,Invoice ID,Legal client,Client ID,Engagement,Engagement ID,Invoice type,Invoice number,Due date,Original amount,Applied receipts,Reversed receipt allocations,Applied credits,Outstanding,Days overdue,Bucket,Currency,Terms status,Finance recipients'];
  const date = cell(asOfDate);
  for (const row of report.rows)
    lines.push([date, cell(row.invoiceId), cell(row.legalClientName), cell(row.clientId), cell(row.engagementName ?? ''), cell(row.engagementId ?? ''),
      cell(row.invoiceType), cell(row.invoiceNumber), cell(row.dueDate ?? ''), money(row.originalAmount), money(row.appliedReceipts),
      money(row.reversedReceipts), money(row.appliedCredits), money(row.outstanding), cell(row.daysOverdue?.toString() ?? ''), cell(row.bucket),
      cell(row.currency), cell(row.paymentTermsStatus), cell(row.financeRecipients.join('; '))].join(','));
  const totals = (label: string, subtotal: Subtotal, engagement: boolean) =>
    [date, cell(label), cell(subtotal.legalClientName ?? ''), cell(subtotal.clientId ?? ''), cell(engagement ? subtotal.engagementName ?? '' : ''),
      cell(engagement ? subtotal.engagementId ?? '' : ''), cell(''), cell(''), cell(''), money(subtotal.originalAmount), money(subtotal.appliedReceipts),
      money(subtotal.reversedReceipts), money(subtotal.appliedCredits), money(subtotal.outstanding), cell(''), cell(''), cell(subtotal.currency), cell(''), cell('')].join(',');
  for (const subtotal of report.clientCurrencySubtotals) lines.push(totals('CLIENT CURRENCY TOTAL', subtotal, false));
  for (const subtotal of report.engagementCurrencySubtotals) lines.push(totals('ENGAGEMENT CURRENCY TOTAL', subtotal, true));
  for (const subtotal of report.currencySubtotals) lines.push(totals('CURRENCY TOTAL', subtotal, false));
  return { fileName: `firm-receivables-aging-${asOfDate}.csv`, asOfDate, csv: lines.map(line => `${line}\r\n`).join('') };
}

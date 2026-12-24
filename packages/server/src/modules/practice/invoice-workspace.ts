import { feeNoteSections, firmDocument } from '../commercial/public.js';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { creditedOnInvoice, denied, FEE_MILESTONE_SOURCE, financeAuthority, netAppliedToInvoice, normalizeMoney, refusal } from './billing.js';
import { isLedgerCalendarDate } from './ledger-calendar-date.js';

/**
 * GET /finance/invoices/{id} (source BillingInvoiceWorkspaceQuery with BillingService.GetInvoiceDetailAsync and the
 * .Sources part): one invoice with its lines and their exact source bindings, its receipt allocations and their reversal
 * history, a page of the billing account's receipts and of the invoice's credit notes, its payment-terms history, and
 * what the reader may do next. A finance manager or finance reviewer of the invoice's client may read it. The source also
 * opens it read-only to a firm-wide Administrator under oversight evidence, which waits for C02 (D-P21).
 */
const PAGE_LIMIT = 100;
const PAYMENT_TERMS_HISTORY_LIMIT = 20;
const MAX_DETAIL_ROWS = 5000;
const MAX_INVOICE_REVERSALS = 10_000;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
/** ISO 8601 instants as the source's DateTimeOffset query binder reads them from this UI: a date, a time and an offset. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.(\d{1,7}))?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;

const money = (value: Prisma.Decimal) => value.toFixed(6);
const zero = () => new Prisma.Decimal(0);
const sum = (values: Prisma.Decimal[]) => values.reduce((total, value) => total.plus(value), zero());
const max0 = (value: Prisma.Decimal) => value.isNegative() ? zero() : value;
const revisionNumber = (value: bigint) => Number(value);
const day = (value: Date) => value.toISOString().slice(0, 10);

export type InvoiceWorkspaceQuery = { receiptBefore?: unknown; receiptBeforeId?: unknown; creditBefore?: unknown; creditBeforeId?: unknown };

type Cursor = { at: string; id: string } | null;
type ReceiptHistoryRow = { id: string; reference: string; currency: string; amount: Prisma.Decimal; receivedAt: string };
type CreditHistoryRow = { id: string; kind: string; noteNumber: string; currency: string; amount: Prisma.Decimal; reason: string; createdAt: string };

// Preserve the established three-place representation when no finer stored value needs to be carried forward.
const historyInstant = (utc: string) => utc.replace(/(\.\d{3})000Z$/, '$1Z');

/** A history cursor is both values or neither; the id is a non-empty guid and the time an ISO instant. */
function cursorOf(before: unknown, beforeId: unknown): Cursor | undefined {
  const blank = (value: unknown) => value === undefined || value === '';
  if (blank(before) && blank(beforeId)) return null;
  if (typeof before !== 'string' || typeof beforeId !== 'string' || !GUID.test(beforeId) || beforeId === EMPTY_GUID) return undefined;
  const match = INSTANT.exec(before);
  if (!match || !isLedgerCalendarDate(before.slice(0, 10))) return undefined;
  const fraction = match[1] ?? '';
  if (/[1-9]/.test(fraction.slice(6))) return undefined; // The stored PostgreSQL boundary is exact to six places.
  const at = new Date(before);
  if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1 || at.getUTCFullYear() > 9999) return undefined;
  // Date resolves the offset but truncates fractional milliseconds. Keep the original microseconds in the UTC key.
  return { at: `${at.toISOString().slice(0, 20)}${fraction.slice(0, 6).padEnd(6, '0')}Z`, id: beforeId.toLowerCase() };
}

/** Source ResolveInvoiceForReadAsync: the invoice and its account, for a finance manager or reviewer of its client. */
async function resolveForRead(actor: StaffSessionActor, invoiceId: string, client: Prisma.TransactionClient | typeof db = db) {
  const invoice = await client.billingInvoice.findFirst({ where: { firmId: actor.firmId, id: invoiceId } });
  if (!invoice) return null;
  const account = await client.billingAccount.findFirst({ where: { firmId: actor.firmId, id: invoice.billingAccountId } });
  if (!account) return null;
  if (!await financeAuthority(actor, 'BILLING', account.clientId, client)) return null;
  return { invoice, account };
}

type Line = { id: string; quantity: Prisma.Decimal; lineTotal: Prisma.Decimal; sourceKind: string; sourceId: string | null; sourceRevision: bigint | null };

/** Source ReadLineSourcesAsync: exact invoice-bound source evidence, never staff narratives or unrelated records. */
async function lineSources(firmId: string, clientId: string, currency: string, lines: Line[]) {
  const ids = lines.map(line => line.id);
  const sourceIds = [...new Set(lines.flatMap(line => line.sourceId ? [line.sourceId] : []))];
  const bindings = ids.length === 0 ? [] : await db.billingSourceAllocation.findMany({ where: { firmId, invoiceLineId: { in: ids } } });
  const milestones = sourceIds.length === 0 ? [] : await db.feeMilestone.findMany({
    where: { firmId, id: { in: sourceIds }, agreement: { practiceClientId: clientId, currency } },
    select: { id: true, amount: true, kind: true, agreementId: true },
  });
  // A retained time entry is never edited (corrections replace it), so its only revision is 1.
  const time = sourceIds.length === 0 ? [] : await db.practiceTimeEntry.findMany({
    where: { firmId, id: { in: sourceIds }, clientId }, select: { id: true, workDate: true, minutes: true },
  });
  return lines.map(line => {
    if (line.sourceKind === '' && line.sourceId === null && line.sourceRevision === null)
      return { lineId: line.id, kind: 'MANUAL', state: 'MANUAL', sourceId: null, sourceRevision: null, feeAgreementId: null, workDate: null, durationMinutes: null,
        message: 'Manually described invoice line; no source record was bound.' };
    const bound = bindings.filter(binding => binding.invoiceLineId === line.id);
    const exact = bound.length === 1 && bound[0].sourceKind === line.sourceKind && bound[0].sourceId === line.sourceId &&
      bound[0].sourceRevision === line.sourceRevision && bound[0].quantity.equals(line.quantity) && bound[0].amount.equals(line.lineTotal);
    if (exact && line.sourceKind === FEE_MILESTONE_SOURCE && line.sourceRevision === 1n) {
      const source = milestones.find(milestone => milestone.id === line.sourceId);
      if (source && source.amount.equals(line.lineTotal))
        return { lineId: line.id, kind: line.sourceKind, state: 'AVAILABLE', sourceId: line.sourceId, sourceRevision: 1, feeAgreementId: source.agreementId,
          workDate: null, durationMinutes: null, message: `${source.kind} fee milestone. The settlement workspace rechecks current finance access.` };
    }
    if (exact && line.sourceKind === 'TIME' && line.sourceRevision === 1n) {
      const source = time.find(entry => entry.id === line.sourceId);
      if (source)
        return { lineId: line.id, kind: 'TIME', state: 'AVAILABLE', sourceId: line.sourceId, sourceRevision: 1, feeAgreementId: null,
          workDate: day(source.workDate), durationMinutes: source.minutes,
          message: 'Retained invoice-bound time source. Staff narrative and private rates are excluded.' };
    }
    return { lineId: line.id, kind: 'SOURCE', state: 'UNAVAILABLE', sourceId: null, sourceRevision: null, feeAgreementId: null, workDate: null, durationMinutes: null,
      message: 'Exact source binding is unavailable or requires reconciliation; no destination was inferred.' };
  });
}

export async function invoiceWorkspace(actor: StaffSessionActor, invoiceId: string, query: InvoiceWorkspaceQuery = {}) {
  const receiptCursor = cursorOf(query.receiptBefore, query.receiptBeforeId);
  const creditCursor = cursorOf(query.creditBefore, query.creditBeforeId);
  if (receiptCursor === undefined || creditCursor === undefined) throw refusal('billing.invalid', 'The billing history cursor is invalid.');

  // Source GetInvoiceDetailAsync.
  const resolved = await resolveForRead(actor, invoiceId);
  if (!resolved) throw denied();
  const { invoice, account } = resolved;
  const lines = await db.billingInvoiceLine.findMany({ where: { firmId: actor.firmId, invoiceId }, orderBy: { id: 'asc' }, take: MAX_DETAIL_ROWS + 1 });
  const detailAllocations = await db.billingReceiptAllocation.findMany({
    where: { firmId: actor.firmId, invoiceId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: MAX_DETAIL_ROWS + 1,
  });
  if (lines.length > MAX_DETAIL_ROWS || detailAllocations.length > MAX_DETAIL_ROWS)
    throw refusal('billing.history-limit', 'The invoice exceeds the supported detail history limit.');
  const credited = normalizeMoney(await creditedOnInvoice(db, actor.firmId, invoiceId));
  const allocated = await netAppliedToInvoice(db, actor.firmId, invoiceId);
  const outstanding = normalizeMoney(invoice.total.minus(credited).minus(allocated));
  if (!await resolveForRead(actor, invoiceId)) throw denied();

  // Receipts of the billing account, newest first, with what each still has to apply.
  const receiptBoundary = receiptCursor ? Prisma.sql` AND (r."receivedAt", r.id) < (${receiptCursor.at}::timestamptz, ${receiptCursor.id}::uuid)` : Prisma.empty;
  const receiptRows = await db.$queryRaw<ReceiptHistoryRow[]>`
    SELECT r.id, r.reference, r.currency, r.amount,
      to_char(r."receivedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS "receivedAt"
    FROM "BillingReceipt" r WHERE r."firmId" = ${actor.firmId}::uuid AND r."billingAccountId" = ${account.id}::uuid
      AND r.status = 'RECORDED' ${receiptBoundary}
    ORDER BY r."receivedAt" DESC, r.id DESC LIMIT ${PAGE_LIMIT + 1}`;
  const visibleReceipts = receiptRows.slice(0, PAGE_LIMIT);
  const receiptIds = visibleReceipts.map(receipt => receipt.id);
  const receiptAllocations = receiptIds.length === 0 ? [] : await db.billingReceiptAllocation.findMany({
    where: { firmId: actor.firmId, receiptId: { in: receiptIds } }, select: { id: true, receiptId: true, amount: true },
  });
  const receiptReversals = receiptAllocations.length === 0 ? [] : await db.billingReceiptAllocationReversal.findMany({
    where: { firmId: actor.firmId, status: 'APPROVED', receiptAllocationId: { in: receiptAllocations.map(item => item.id) } },
    select: { receiptAllocationId: true, amount: true },
  });
  const refunds = receiptIds.length === 0 ? [] : await db.billingAdjustment.findMany({ where: { firmId: actor.firmId, receiptId: { in: receiptIds }, status: 'APPROVED' }, select: { receiptId: true, amount: true } });
  const receiptOf = new Map(receiptAllocations.map(item => [item.id, item.receiptId]));
  const receipts = visibleReceipts.map(receipt => {
    const applied = sum(receiptAllocations.filter(item => item.receiptId === receipt.id).map(item => item.amount));
    const reversed = sum(receiptReversals.filter(item => receiptOf.get(item.receiptAllocationId) === receipt.id).map(item => item.amount));
    const allocatedFromReceipt = max0(applied.minus(reversed));
    const refunded = sum(refunds.filter(item => item.receiptId === receipt.id).map(item => item.amount));
    return { id: receipt.id, reference: receipt.reference, currency: receipt.currency, amount: money(receipt.amount), refunded: money(refunded),
      allocated: money(allocatedFromReceipt), remaining: money(normalizeMoney(receipt.amount.minus(allocatedFromReceipt).minus(refunded))), receivedAt: historyInstant(receipt.receivedAt) };
  });

  // The invoice's allocations with their reversal history.
  const allocationIds = detailAllocations.map(item => item.id);
  const allocationReceiptIds = [...new Set(detailAllocations.map(item => item.receiptId))];
  const allocationReceipts = new Map((allocationReceiptIds.length === 0 ? [] : await db.billingReceipt.findMany({
    where: { firmId: actor.firmId, id: { in: allocationReceiptIds } }, select: { id: true, reference: true, currency: true },
  })).map(receipt => [receipt.id, receipt]));
  const reversalCount = allocationIds.length === 0 ? 0 : await db.billingReceiptAllocationReversal.count({ where: { firmId: actor.firmId, receiptAllocationId: { in: allocationIds } } });
  if (reversalCount > MAX_INVOICE_REVERSALS)
    throw refusal('billing.history-limit', 'This invoice has too much receipt-reversal history to display at once.');
  const reversalRows = allocationIds.length === 0 ? [] : await db.billingReceiptAllocationReversal.findMany({
    where: { firmId: actor.firmId, receiptAllocationId: { in: allocationIds } }, orderBy: { revision: 'desc' },
  });
  const allocationRows = detailAllocations.map(allocation => {
    const history = reversalRows.filter(row => row.receiptAllocationId === allocation.id);
    const reversed = sum(history.filter(row => row.status === 'APPROVED').map(row => row.amount));
    const pending = history.find(row => row.status === 'PENDING_REVIEW');
    const receipt = allocationReceipts.get(allocation.receiptId);
    return { allocation, history, reversed, pending, receipt };
  });

  // Credit notes, newest first, and the latest payment-terms revisions.
  const creditBoundary = creditCursor ? Prisma.sql` AND (c."createdAt", c.id) < (${creditCursor.at}::timestamptz, ${creditCursor.id}::uuid)` : Prisma.empty;
  const creditRows = await db.$queryRaw<CreditHistoryRow[]>`
    SELECT c.id, c.kind, c."noteNumber", c.currency, c.amount, c.reason,
      to_char(c."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS "createdAt"
    FROM "BillingCreditNote" c WHERE c."firmId" = ${actor.firmId}::uuid AND c."invoiceId" = ${invoiceId}::uuid
      AND c.status = 'ISSUED' ${creditBoundary}
    ORDER BY c."createdAt" DESC, c.id DESC LIMIT ${PAGE_LIMIT + 1}`;
  const creditRequests = await db.billingAdjustment.findMany({ where: { firmId: actor.firmId, invoiceId, status: { not: 'APPROVED' } }, orderBy: [{ submittedAt: 'desc' }, { id: 'asc' }], take: 20 });
  const termsRows = await db.billingInvoicePaymentTermsRevision.findMany({
    where: { firmId: actor.firmId, invoiceId }, orderBy: { revision: 'desc' }, take: PAYMENT_TERMS_HISTORY_LIMIT + 1,
  });
  const visibleTerms = termsRows.slice(0, PAYMENT_TERMS_HISTORY_LIMIT);
  const latestTerms = visibleTerms[0];
  const sources = await lineSources(actor.firmId, account.clientId, invoice.currency, lines);

  // One snapshot for the reader's authority and the posting profile.
  const authority = await db.$transaction(async tx => {
    const operational = await financeAuthority(actor, 'BILLING', account.clientId, tx);
    const manager = await financeAuthority(actor, 'MANAGER', account.clientId, tx);
    const reviewer = await financeAuthority(actor, 'REVIEWER', account.clientId, tx);
    const postingProfile = await tx.firmFinanceProfile.count({ where: { firmId: actor.firmId, approved: true, functionalCurrency: account.currency } }) > 0;
    const canOpen = await resolveForRead(actor, invoiceId, tx) !== null;
    return { operational, manager, reviewer, postingProfile, canOpen };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!authority.canOpen) throw denied();

  const allocations = allocationRows.map(({ allocation, history, reversed, pending, receipt }) => ({
    id: allocation.id, receiptId: allocation.receiptId, receiptReference: receipt?.reference ?? 'Receipt reference unavailable',
    currency: receipt?.currency ?? account.currency, createdAt: allocation.createdAt.toISOString(), amount: money(allocation.amount),
    appliedAfterReversals: money(normalizeMoney(max0(allocation.amount.minus(reversed)))), reversed: money(reversed),
    remainingToReverse: money(normalizeMoney(max0(allocation.amount.minus(reversed).minus(pending?.amount ?? zero())))),
    latestReversalRevision: history[0] ? revisionNumber(history[0].revision) : 0,
    canRequestReversal: authority.manager && !pending && reversed.lessThan(allocation.amount),
    canReviewReversal: authority.reviewer && !!pending && pending.submittedByUserId !== actor.userId,
    reversals: history.map(row => ({
      id: row.id, receiptAllocationId: row.receiptAllocationId, revision: revisionNumber(row.revision), amount: money(row.amount), reference: row.reference,
      reason: row.reason, status: row.status, submittedByUserId: row.submittedByUserId, submittedAt: row.submittedAt.toISOString(),
      reviewedByUserId: row.reviewedByUserId, reviewedAt: row.reviewedAt?.toISOString() ?? null, reviewReason: row.reviewReason,
    })),
  }));

  return {
    id: invoice.id, billingAccountId: invoice.billingAccountId, invoiceNumber: invoice.invoiceNumber, currency: invoice.currency,
    subtotal: money(invoice.subtotal), tax: money(invoice.tax), total: money(invoice.total), revision: revisionNumber(invoice.revision), status: invoice.status,
    createdAt: invoice.createdAt.toISOString(), postedAt: invoice.postedAt?.toISOString() ?? null,
    outstanding: money(outstanding), credited: money(credited), allocated: money(allocated),
    lines: lines.map(line => ({
      id: line.id, description: line.description, quantity: money(line.quantity), unitPrice: money(line.unitPrice), lineTotal: money(line.lineTotal),
      source: sources.find(source => source.lineId === line.id) ?? null,
    })),
    allocations,
    receipts,
    receiptsHaveMore: receiptRows.length > PAGE_LIMIT,
    creditNotes: creditRows.slice(0, PAGE_LIMIT).map(note => ({
      id: note.id, kind: note.kind, noteNumber: note.noteNumber, currency: note.currency, amount: money(note.amount), reason: note.reason, createdAt: historyInstant(note.createdAt),
    })),
    creditNotesHaveMore: creditRows.length > PAGE_LIMIT,
    // Credits and write-offs wait for a Partner (R23-D07, docs/parity D-P75).
    creditRequests: creditRequests.map(row => ({
      id: row.id, kind: row.kind, noteNumber: row.reference, currency: row.currency, amount: money(row.amount), reason: row.reason, status: row.status,
      submittedAt: row.submittedAt.toISOString(), reviewReason: row.reviewReason,
    })),
    paymentTerms: visibleTerms.map(row => ({
      id: row.id, revision: revisionNumber(row.revision), dueDate: day(row.dueDate), basis: row.basis, termsDescription: row.termsDescription,
      evidenceReference: row.evidenceReference, status: row.status, submittedByUserId: row.submittedByUserId, submittedAt: row.submittedAt.toISOString(),
      reviewedByUserId: row.reviewedByUserId, reviewedAt: row.reviewedAt?.toISOString() ?? null, reviewReason: row.reviewReason,
    })),
    paymentTermsHaveMore: termsRows.length > PAYMENT_TERMS_HISTORY_LIMIT,
    canSubmitPaymentTerms: latestTerms?.status !== 'PENDING_REVIEW' && authority.manager,
    canReviewPaymentTerms: latestTerms?.status === 'PENDING_REVIEW' && latestTerms.submittedByUserId !== actor.userId && authority.reviewer,
    canIssueCreditNote: authority.manager,
    canApproveInvoice: invoice.createdByUserId !== actor.userId && authority.reviewer,
    canPostInvoice: authority.manager && authority.postingProfile,
    canSendInvoice: authority.operational,
    canAct: authority.operational,
    accessMode: 'OPERATIONAL',
    accessReason: null,
  };
}

/** GET /finance/invoices query (source BillingWorkbenchFilter and page); every value is optional and none grants access. */
export type InvoiceWorkbenchQuery = { clientId?: unknown; status?: unknown; currency?: unknown; number?: unknown; page?: unknown };

const WORKBENCH_STATUSES = ['DRAFT', 'REVIEW_REQUIRED', 'APPROVED', 'POSTED', 'SENT', 'CANCELLED'];
const WORKBENCH_PAGE_SIZE = 25;
type WorkbenchAmounts = {
  currency: string; basis: 'POSTED' | 'CANCELLED' | 'UNPOSTED'; count: number; total: Prisma.Decimal;
  credited: Prisma.Decimal; allocated: Prisma.Decimal;
};
type WorkbenchInvoice = {
  id: string; clientId: string; invoiceNumber: string; currency: string; status: string; revision: bigint;
  total: Prisma.Decimal; createdAt: Date; postedAt: Date | null; sentAt: Date | null;
};

/** Source PageAsync: the summary selects the same cohort as the detail page, with literal number matching. */
function invoiceWorkbenchCohort(firmId: string, clientId: string | null, status: string | null, currency: string | null, number: string | null) {
  return Prisma.sql`
    SELECT i.id, i."firmId", a."clientId", i."invoiceNumber", i.currency, i.status, i.revision,
           i.total, i."createdAt", i."postedAt", i."sentAt"
    FROM "BillingInvoice" i
    JOIN "BillingAccount" a ON a."firmId" = i."firmId" AND a.id = i."billingAccountId"
    WHERE i."firmId" = ${firmId}::uuid
      ${clientId === null ? Prisma.empty : Prisma.sql`AND a."clientId" = ${clientId}::uuid`}
      ${status === null ? Prisma.empty : Prisma.sql`AND i.status = ${status}`}
      ${currency === null ? Prisma.empty : Prisma.sql`AND i.currency = ${currency}`}
      ${number === null ? Prisma.empty : Prisma.sql`AND strpos(lower(i."invoiceNumber"), ${number}) > 0`}`;
}

async function invoiceWorkbenchSums(tx: Prisma.TransactionClient, cohort: Prisma.Sql) {
  // Sum each movement independently; joining all the legs together would multiply repeated allocations or credits.
  return tx.$queryRaw<WorkbenchAmounts[]>`
    WITH cohort AS (${cohort}),
    posted AS (SELECT id, "firmId", currency FROM cohort WHERE status IN ('POSTED', 'SENT')),
    grouped AS (
      SELECT currency, CASE WHEN status IN ('POSTED', 'SENT') THEN 'POSTED'
        WHEN status = 'CANCELLED' THEN 'CANCELLED' ELSE 'UNPOSTED' END AS basis,
        COUNT(*)::integer AS count, SUM(total) AS total
      FROM cohort GROUP BY currency, basis
    ),
    credits AS (
      SELECT p.currency, SUM(c.amount) AS total FROM posted p
      JOIN "BillingCreditNote" c ON c."firmId" = p."firmId" AND c."invoiceId" = p.id
      WHERE c.status = 'ISSUED' GROUP BY p.currency
    ),
    allocations AS (
      SELECT p.currency, SUM(a.amount) AS total FROM posted p
      JOIN "BillingReceiptAllocation" a ON a."firmId" = p."firmId" AND a."invoiceId" = p.id
      GROUP BY p.currency
    ),
    reversals AS (
      SELECT p.currency, SUM(r.amount) AS total FROM posted p
      JOIN "BillingReceiptAllocation" a ON a."firmId" = p."firmId" AND a."invoiceId" = p.id
      JOIN "BillingReceiptAllocationReversal" r ON r."firmId" = a."firmId" AND r."receiptAllocationId" = a.id
      WHERE r.status = 'APPROVED' GROUP BY p.currency
    )
    SELECT g.currency, g.basis, g.count, g.total, COALESCE(c.total, 0) AS credited,
      COALESCE(a.total, 0) - COALESCE(r.total, 0) AS allocated
    FROM grouped g
    LEFT JOIN credits c ON c.currency = g.currency
    LEFT JOIN allocations a ON a.currency = g.currency
    LEFT JOIN reversals r ON r.currency = g.currency`;
}

type WorkbenchSettlement = { invoiceId: string; credited: Prisma.Decimal; allocated: Prisma.Decimal };

/** Source PageAsync: group issued credits, allocations and approved reversals for the selected page in PostgreSQL. */
async function workbenchPageSettlements(tx: Prisma.TransactionClient, firmId: string, invoiceIds: string[]) {
  if (invoiceIds.length === 0) return new Map<string, WorkbenchSettlement>();
  const rows = await tx.$queryRaw<WorkbenchSettlement[]>`
    WITH selected AS (SELECT unnest(ARRAY[${Prisma.join(invoiceIds)}]::uuid[]) AS id),
    allocations AS (
      SELECT a.id, a."firmId", a."invoiceId", a.amount FROM selected s
      JOIN "BillingReceiptAllocation" a ON a."invoiceId" = s.id AND a."firmId" = ${firmId}::uuid
    ), movements AS (
      SELECT "invoiceId", 0::numeric AS credited, SUM(amount) AS allocated FROM allocations GROUP BY "invoiceId"
      UNION ALL
      SELECT a."invoiceId", 0::numeric, -SUM(r.amount) FROM allocations a
      JOIN "BillingReceiptAllocationReversal" r ON r."firmId" = a."firmId" AND r."receiptAllocationId" = a.id
      WHERE r.status = 'APPROVED' GROUP BY a."invoiceId"
      UNION ALL
      SELECT c."invoiceId", SUM(c.amount), 0::numeric FROM selected s
      JOIN "BillingCreditNote" c ON c."invoiceId" = s.id AND c."firmId" = ${firmId}::uuid
      WHERE c.status = 'ISSUED' GROUP BY c."invoiceId"
    )
    SELECT "invoiceId", SUM(credited) AS credited, SUM(allocated) AS allocated FROM movements GROUP BY "invoiceId"`;
  return new Map(rows.map(row => [row.invoiceId, row]));
}

/** A blank or absent query value binds as null, as the source's Blank helper does. */
const queryText = (value: unknown): string | null | undefined =>
  value === undefined ? null : typeof value !== 'string' ? undefined : value.trim() === '' ? null : value;

/**
 * GET /finance/invoices (source BillingWorkbenchQuery.PageAsync): firm invoices for a firm-wide finance manager or
 * reviewer, newest first in pages of 25, with complete per-currency totals over the filtered cohort from one snapshot.
 * Settlement figures follow the invoice detail formula. The source's administrator oversight read waits for C02 (D-P21).
 */
export async function invoiceWorkbench(actor: StaffSessionActor, query: InvoiceWorkbenchQuery = {}) {
  const invalid = () => refusal('request.invalid', 'Invalid invoice filter or page.');
  const clientIdText = queryText(query.clientId);
  const status = queryText(query.status);
  const currencyText = queryText(query.currency);
  const numberText = queryText(query.number);
  const pageText = queryText(query.page);
  if (clientIdText === undefined || status === undefined || currencyText === undefined || numberText === undefined || pageText === undefined) throw invalid();
  if (clientIdText !== null && (!GUID.test(clientIdText) || clientIdText === EMPTY_GUID)) throw invalid();
  if (pageText !== null && !/^[+-]?\d{1,10}$/.test(pageText.trim())) throw invalid();
  const page = pageText === null ? 0 : Number(pageText.trim());
  const currency = currencyText?.trim().toUpperCase() ?? null;
  const number = numberText?.trim().toLowerCase() ?? null;
  if (page < 0 || page > 10000 || (status !== null && !WORKBENCH_STATUSES.includes(status)) ||
      (currency !== null && !/^[A-Z]{3}$/.test(currency)) || (number !== null && (number.length === 0 || number.length > 50)))
    throw invalid();
  const clientId = clientIdText?.toLowerCase() ?? null;
  const unavailable = () => refusal('scope.denied', 'Invoices unavailable.');
  if (!await financeAuthority(actor, 'BILLING', null)) throw unavailable();

  const firmId = actor.firmId;
  const cohort = invoiceWorkbenchCohort(firmId, clientId, status, currency, number);

  // Rows and every total come from one observation, so a summary never describes a different cohort.
  const view = await db.$transaction(async tx => {
    const groups = await invoiceWorkbenchSums(tx, cohort);
    const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    const totals = groups.sort((a, b) => ordinal(a.currency, b.currency) || ordinal(a.basis, b.basis)).map(group => {
      const total = normalizeMoney(group.total);
      if (group.basis !== 'POSTED') return { currency: group.currency, basis: group.basis, count: group.count, total: money(total), credited: null, allocated: null, outstanding: null };
      const credit = normalizeMoney(group.credited);
      const applied = normalizeMoney(group.allocated);
      return { currency: group.currency, basis: 'POSTED', count: group.count, total: money(total), credited: money(credit), allocated: money(applied),
        outstanding: money(normalizeMoney(total.minus(credit).minus(applied))) };
    });

    const pageRows = await tx.$queryRaw<WorkbenchInvoice[]>`
      SELECT * FROM (${cohort}) AS page_rows
      ORDER BY "createdAt" DESC, id ASC LIMIT ${WORKBENCH_PAGE_SIZE} OFFSET ${page * WORKBENCH_PAGE_SIZE}`;
    const ids = pageRows.map(invoice => invoice.id);
    const clientIds = [...new Set(pageRows.map(invoice => invoice.clientId))];
    const clients = new Map((clientIds.length === 0 ? [] : await tx.client.findMany({ where: { firmId, id: { in: clientIds } }, select: { id: true, legalName: true, name: true } }))
      .map(client => [client.id, client.legalName ?? client.name]));
    const rowSettlements = await workbenchPageSettlements(tx, firmId, ids);
    const terms = ids.length === 0 ? [] : await tx.billingInvoicePaymentTermsRevision.findMany({
      where: { firmId, invoiceId: { in: ids }, status: { in: ['APPROVED', 'PENDING_REVIEW'] } }, orderBy: [{ revision: 'desc' }, { id: 'desc' }],
      select: { invoiceId: true, status: true, dueDate: true },
    });
    const sourceLines = ids.length === 0 ? [] : await tx.billingInvoiceLine.findMany({
      where: { firmId, invoiceId: { in: ids }, sourceKind: { in: [FEE_MILESTONE_SOURCE, 'TIME'] }, sourceId: { not: null } },
      select: { invoiceId: true, sourceKind: true, sourceId: true },
    });
    const milestoneIds = [...new Set(sourceLines.filter(line => line.sourceKind === FEE_MILESTONE_SOURCE).map(line => line.sourceId!))];
    const milestones = new Map((milestoneIds.length === 0 ? [] : await tx.feeMilestone.findMany({
      where: { firmId, id: { in: milestoneIds } }, select: { id: true, kind: true, agreement: { select: { engagementId: true, practiceClientId: true } } },
    })).map(milestone => [milestone.id, milestone]));
    const timeIds = [...new Set(sourceLines.filter(line => line.sourceKind === 'TIME').map(line => line.sourceId!))];
    const timeEntries = new Map((timeIds.length === 0 ? [] : await tx.practiceTimeEntry.findMany({ where: { firmId, id: { in: timeIds } }, select: { id: true, engagementId: true } }))
      .map(entry => [entry.id, entry.engagementId]));
    const engagementIds = [...new Set([...[...milestones.values()].flatMap(milestone => milestone.agreement.engagementId ? [milestone.agreement.engagementId] : []), ...timeEntries.values()])];
    const engagements = new Map((engagementIds.length === 0 ? [] : await tx.engagement.findMany({
      where: { firmId, id: { in: engagementIds } }, select: { id: true, serviceRoute: true, periodStart: true, periodEnd: true },
    })).map(engagement => [engagement.id,
      // Source SQL concatenation: any missing part leaves the name missing.
      engagement.serviceRoute !== null && engagement.periodStart && engagement.periodEnd ? `${engagement.serviceRoute} · ${day(engagement.periodStart)}–${day(engagement.periodEnd)}` : null]));

    const items = pageRows.map(invoice => {
      const invoiceClient = invoice.clientId;
      const bound = sourceLines.filter(line => line.invoiceId === invoice.id && line.sourceKind === FEE_MILESTONE_SOURCE)
        .flatMap(line => { const milestone = milestones.get(line.sourceId!); return milestone ? [milestone] : []; });
      const timeEngagements = [...new Set(sourceLines.filter(line => line.invoiceId === invoice.id && line.sourceKind === 'TIME')
        .flatMap(line => { const engagementId = timeEntries.get(line.sourceId!); return engagementId ? [engagementId] : []; }))];
      // A milestone bound twice, or to another client's agreement, is a data-quality condition, never a guessed link.
      const ambiguous = bound.length > 1 || bound.some(milestone => milestone.agreement.practiceClientId !== invoiceClient);
      const kind = ambiguous ? 'SOURCE_REVIEW'
        : bound.length === 1 ? (bound[0].kind === 'ADVANCE' ? 'ADVANCE' : bound[0].kind === 'BALANCE' ? 'FINAL' : 'SOURCE_REVIEW')
          : timeEngagements.length > 0 ? 'TIME' : 'OTHER';
      const engagementId = ambiguous ? null : bound.length === 1 ? bound[0].agreement.engagementId
        : timeEngagements.length === 1 ? timeEngagements[0] : null;
      const settlement = rowSettlements.get(invoice.id);
      const credit = normalizeMoney(settlement?.credited ?? zero());
      const applied = normalizeMoney(settlement?.allocated ?? zero());
      const approvedTerms = terms.find(row => row.invoiceId === invoice.id && row.status === 'APPROVED');
      return {
        id: invoice.id, invoiceNumber: invoice.invoiceNumber, clientId: invoiceClient, clientName: clients.get(invoiceClient) ?? 'Client', kind,
        engagementId, engagementName: engagementId ? engagements.get(engagementId) ?? null : null,
        multipleEngagements: bound.length === 0 && timeEngagements.length > 1, currency: invoice.currency, status: invoice.status,
        revision: revisionNumber(invoice.revision), createdAt: invoice.createdAt.toISOString(), postedAt: invoice.postedAt?.toISOString() ?? null,
        sentAt: invoice.sentAt?.toISOString() ?? null, total: money(invoice.total), credited: money(credit), allocated: money(applied),
        outstanding: money(normalizeMoney(invoice.total.minus(credit).minus(applied))),
        approvedDueDate: approvedTerms ? day(approvedTerms.dueDate) : null,
        paymentTermsPending: terms.some(row => row.invoiceId === invoice.id && row.status === 'PENDING_REVIEW'),
      };
    });
    return { items, total: groups.reduce((count, group) => count + group.count, 0), page, pageSize: WORKBENCH_PAGE_SIZE, totals };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

  if (!await financeAuthority(actor, 'BILLING', null)) throw unavailable();
  return { ...view, accessMode: 'OPERATIONAL', accessReason: null };
}

/** A posted invoice as a Word file on the firm's letterhead, for whoever may read the invoice. A draft has no document yet. */
export async function invoiceDocument(actor: StaffSessionActor, invoiceId: string) {
  const invoice = await invoiceWorkspace(actor, invoiceId);
  if (!['POSTED', 'SENT'].includes(invoice.status) || !invoice.postedAt) throw refusal('gate.blocked', 'Post the invoice first. A draft can still change.');
  const postedAt = new Date(invoice.postedAt), number = invoice.invoiceNumber;
  const bytes = await db.$transaction(async tx => {
    const { clientId } = await tx.billingAccount.findUniqueOrThrow({ where: { id: invoice.billingAccountId }, select: { clientId: true } });
    const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId }, select: { name: true, legalName: true } });
    const { sections } = await feeNoteSections(tx, actor.firmId, { kind: 'BALANCE_INVOICE', id: invoiceId, number, status: invoice.status });
    return firmDocument(tx, actor.firmId, { title: 'Invoice', reference: number, date: postedAt, addressedTo: client?.legalName?.trim() || client?.name || number, sections });
  }, { isolationLevel: 'RepeatableRead' });
  return { bytes, fileName: `Invoice-${number.replace(/[^A-Za-z0-9._-]/g, '-')}.docx` };
}

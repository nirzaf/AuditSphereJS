import { Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';
import { agingBucket } from './receivables-aging.js';
import { FEE_MILESTONE_SOURCE } from './billing.js';
import { invoiceSourceBindings } from './fee-milestone-billing.js';

type Milestone = {
  firmId: string; clientId: string; currency: string; milestoneId: string; kind: string; invoiceId: string;
};
type Position = { time: string; id: string; kind: string };
type Payment = { receiptId: string; reference: string; receivedAt: string; amount: string; appliedAmount: string };
const denied = () => new UiError(403, 'scope.denied', 'Finance documents unavailable.');
const inconsistent = () => new UiError(409, 'gate.blocked', 'Finance documents contain inconsistent currency sources.');
const money = (d: Prisma.Decimal) => d.toFixed(6);

/** Read a single exact milestone, including cash after approved reversals. The cursor never limits the totals. */
export async function portalMilestoneBilling(tx: Prisma.TransactionClient, source: Milestone, now: Date, limit: number, after?: Position) {
  const { firmId, invoiceId, kind } = source;
  const invoice = await tx.billingInvoice.findFirst({ where: { firmId, id: invoiceId } });
  if (!invoice) throw denied();
  const billingAccountId = invoice.billingAccountId;
  const account = await tx.billingAccount.findFirst({ where: { firmId, id: billingAccountId, clientId: source.clientId } });
  if (!account) throw denied();
  const bindings = await invoiceSourceBindings(tx, firmId, invoiceId);
  const bound = bindings[0];
  if (bindings.length !== 1 || !bound || bound.sourceId !== source.milestoneId || bound.lineSourceId !== source.milestoneId ||
      bound.sourceKind !== FEE_MILESTONE_SOURCE || bound.lineSourceKind !== FEE_MILESTONE_SOURCE) throw denied();
  const currency = account.currency;
  if ([invoice.currency, source.currency].some(value => value.toUpperCase() !== currency.toUpperCase())) throw inconsistent();

  const allocated = Prisma.sql`
    FROM "BillingReceiptAllocation" a
    JOIN "BillingReceipt" r ON r."firmId" = a."firmId" AND r.id = a."receiptId"
    LEFT JOIN LATERAL (
      SELECT sum(v.amount) AS reversed FROM "BillingReceiptAllocationReversal" v
      WHERE v."firmId" = a."firmId" AND v."receiptAllocationId" = a.id AND v.status = 'APPROVED'
    ) v ON true
    WHERE a."firmId" = ${firmId}::uuid AND a."invoiceId" = ${invoiceId}::uuid
      AND r."billingAccountId" = ${billingAccountId}::uuid AND r.status = 'RECORDED'`;
  const net = Prisma.sql`a.amount - COALESCE(v.reversed, 0)`;
  const [totals] = await tx.$queryRaw<{ cash: Prisma.Decimal; mismatch: boolean | null }[]>`
    SELECT COALESCE(sum(${net}), 0) AS cash, bool_or(upper(r.currency) <> upper(${currency})) AS mismatch ${allocated}`;
  const creditWhere = { firmId, invoiceId, billingAccountId, status: 'ISSUED' };
  if (!totals || totals.mismatch || await tx.billingCreditNote.findFirst({
    where: { ...creditWhere, currency: { not: currency, mode: 'insensitive' } }, select: { id: true },
  })) throw inconsistent();
  const cash = totals.cash;
  const credit = (await tx.billingCreditNote.aggregate({ where: creditWhere, _sum: { amount: true } }))._sum.amount ?? new Prisma.Decimal(0);
  const terms = await tx.billingInvoicePaymentTermsRevision.findFirst({
    where: { firmId, invoiceId }, orderBy: { revision: 'desc' }, select: { status: true, reviewedAt: true },
  });
  const approved = terms && await tx.billingInvoicePaymentTermsRevision.findFirst({
    where: { firmId, invoiceId, status: 'APPROVED', reviewedAt: { lte: now } }, orderBy: { revision: 'desc' }, select: { dueDate: true },
  });
  const dueDate = approved?.dueDate.toISOString().slice(0, 10) ?? null;
  const paymentTermsStatus = !terms ? 'NOT_CONFIGURED' : !terms.reviewedAt || terms.reviewedAt > now ? 'PENDING_REVIEW' : terms.status;
  const posted = !!invoice.postedAt && ['POSTED', 'SENT'].includes(invoice.status);
  const outstanding = posted ? Prisma.Decimal.max(0, invoice.total.minus(cash).minus(credit)) : new Prisma.Decimal(0);
  const collectionStatus = invoice.status === 'CANCELLED' ? 'CANCELLED' : !posted ? 'NOT_POSTED'
    : outstanding.gt(0) ? cash.gt(0) ? 'PARTIALLY_PAID' : credit.gt(0) ? 'PARTIALLY_CREDITED' : 'UNPAID'
    : cash.gte(invoice.total) && invoice.total.gt(0) ? 'PAID' : credit.gt(0) ? 'SETTLED_WITH_CREDIT' : 'SETTLED';
  const agingStatus = posted ? agingBucket(dueDate, now.toISOString().slice(0, 10), outstanding) : 'NOT_APPLICABLE';

  // PostgreSQL timestamps have six fractional digits. Passing the key through JS Date would lose three.
  const boundary = after ? Prisma.sql` AND (
    (r."receivedAt", r.id) < (${after.time}::timestamptz, ${after.id}::uuid)
    OR (r."receivedAt" = ${after.time}::timestamptz AND r.id = ${after.id}::uuid AND ${kind > after.kind})
  )` : Prisma.empty;
  const payments = await tx.$queryRaw<Payment[]>`
    SELECT r.id AS "receiptId", r.reference,
      to_char(r."receivedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '0+00:00' AS "receivedAt",
      a.amount::text AS amount, (${net})::numeric(19,6)::text AS "appliedAmount"
    ${allocated} ${boundary} ORDER BY r."receivedAt" DESC, r.id DESC LIMIT ${limit}`;
  return {
    invoice: { invoiceId, kind, invoiceNumber: invoice.invoiceNumber, status: invoice.status, amount: money(invoice.total), currency,
      postedAt: invoice.postedAt, sentAt: invoice.sentAt, deliveryStatus: 'NOT_TRACKED', collectionStatus, cashApplied: money(cash),
      creditApplied: money(credit), outstandingAmount: money(outstanding), dueDate, paymentTermsStatus, agingStatus },
    payments,
    cash,
  };
}

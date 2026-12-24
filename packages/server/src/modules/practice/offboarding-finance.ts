import { Prisma } from '../../generated/prisma/client.js';
import { collectReviewFacts } from '../../platform/review-facts.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { BillingRefusal, financeAuthority, INVOICE_APPROVED, INVOICE_DRAFT, INVOICE_REVIEW_REQUIRED } from './billing.js';
import { offboardingTime } from './unbilled-time.js';
import { agingForSnapshot } from './receivables-aging.js';

type Tx = Prisma.TransactionClient;
type Observation = { count: number | null; detail: string | null };
type ReversalFact = { id: string; revision: string; amount: string };
type AllocationFact = { id: string; invoiceId: string; amount: string; approvedReversals: ReversalFact[] };
type UnappliedReceiptFact = { id: string; billingAccountId: string; currency: string; amount: string;
  remaining: string; allocations: AllocationFact[] };
type ReceiptObservation = Observation & { facts: UnappliedReceiptFact[] | null };
const unknown = (detail: string): Observation => ({ count: null, detail });
// At most 20,000 retained decimal(19,6) amounts. Keep all digits when accumulating.
const Sum = Prisma.Decimal.clone({ precision: 30 });
const amounts = () => new Map<string, { count: number; total: Prisma.Decimal }>();
function add(byCurrency: ReturnType<typeof amounts>, currency: string, amount: Prisma.Decimal) {
  const current = byCurrency.get(currency) ?? { count: 0, total: new Sum(0) };
  byCurrency.set(currency, { count: current.count + 1, total: current.total.plus(amount) });
}

async function unapplied(tx: Tx, firmId: string, accounts: Map<string, string>): Promise<ReceiptObservation> {
  const unavailable = (detail: string): ReceiptObservation => ({ ...unknown(detail), facts: null });
  const receipts = await tx.billingReceipt.findMany({
    where: { firmId, billingAccountId: { in: [...accounts.keys()] } }, take: 5001, orderBy: { id: 'asc' },
    select: { id: true, billingAccountId: true, amount: true, currency: true, status: true },
  });
  if (receipts.length > 5000) return unavailable('The recorded-receipt population exceeds the supported assessment limit.');
  if (receipts.some(r => r.status !== 'RECORDED' || r.amount.lte(0) || !/^[a-z]{3}$/i.test(r.currency) ||
      r.currency.toUpperCase() !== accounts.get(r.billingAccountId)))
    return unavailable('Recorded receipt amount, state or account currency could not be reconciled safely.');
  const byReceipt = new Map(receipts.map(r => [r.id, r]));
  const allocations = await tx.billingReceiptAllocation.findMany({
    where: { firmId, receiptId: { in: [...byReceipt.keys()] } }, take: 20001, orderBy: { id: 'asc' },
    select: { id: true, receiptId: true, invoiceId: true, amount: true },
  });
  if (allocations.length > 20000) return unavailable('Receipt allocation history exceeds the supported assessment limit.');
  const invoices = await tx.billingInvoice.findMany({
    where: { firmId, id: { in: allocations.map(a => a.invoiceId) } },
    select: { id: true, billingAccountId: true, status: true, currency: true },
  });
  const byInvoice = new Map(invoices.map(i => [i.id, i]));
  for (const allocation of allocations) {
    const receipt = byReceipt.get(allocation.receiptId);
    const invoice = byInvoice.get(allocation.invoiceId);
    if (!receipt || allocation.amount.lte(0)) return unavailable('Receipt allocation history requires finance reconciliation.');
    if (!invoice || !['POSTED', 'SENT'].includes(invoice.status) || invoice.billingAccountId !== receipt.billingAccountId ||
        invoice.currency.toUpperCase() !== receipt.currency.toUpperCase())
      return unavailable('Receipt allocation source links require finance reconciliation.');
  }
  const allocated = new Map(allocations.map(a => [a.id, a.amount]));
  const reversals = await tx.billingReceiptAllocationReversal.findMany({
    where: { firmId, receiptAllocationId: { in: [...allocated.keys()] } }, take: 20001, orderBy: { id: 'asc' },
    select: { id: true, receiptAllocationId: true, revision: true, amount: true, status: true },
  });
  if (reversals.length > 20000) return unavailable('Receipt reversal history exceeds the supported assessment limit.');
  const reversed = new Map<string, { total: Prisma.Decimal; facts: ReversalFact[] }>();
  for (const r of reversals) {
    const amount = allocated.get(r.receiptAllocationId);
    if (!amount || r.amount.lte(0) || r.amount.gt(amount) || !['PENDING_REVIEW', 'APPROVED', 'REJECTED'].includes(r.status))
      return unavailable('Receipt allocation reversal history requires finance reconciliation.');
    if (r.status !== 'APPROVED') continue;
    const approved = reversed.get(r.receiptAllocationId) ?? { total: new Sum(0), facts: [] };
    approved.total = approved.total.plus(r.amount);
    if (approved.total.gt(amount)) return unavailable('Approved receipt reversals exceed their retained allocation.');
    approved.facts.push({ id: r.id, revision: r.revision.toString(), amount: r.amount.toFixed(6) });
    reversed.set(r.receiptAllocationId, approved);
  }
  const remaining = new Map(receipts.map(r => [r.id, new Sum(r.amount)]));
  const allocationsByReceipt = new Map<string, AllocationFact[]>();
  for (const a of allocations) {
    const approved = reversed.get(a.id);
    const value = remaining.get(a.receiptId)!.minus(a.amount).plus(approved?.total ?? 0);
    if (value.lt(0)) return unavailable('Net receipt application is outside the retained receipt amount.');
    remaining.set(a.receiptId, value);
    const facts = allocationsByReceipt.get(a.receiptId) ?? [];
    facts.push({ id: a.id, invoiceId: a.invoiceId, amount: a.amount.toFixed(6), approvedReversals: approved?.facts ?? [] });
    allocationsByReceipt.set(a.receiptId, facts);
  }
  // Money already paid back to the client waits for no invoice.
  for (const refund of await tx.billingAdjustment.findMany({ where: { firmId, receiptId: { in: [...byReceipt.keys()] }, status: 'APPROVED' }, select: { receiptId: true, amount: true } })) {
    const value = remaining.get(refund.receiptId!)!.minus(refund.amount);
    if (value.lt(0)) return unavailable('Approved refunds exceed their retained receipt.');
    remaining.set(refund.receiptId!, value);
  }
  const totals = amounts();
  const facts: UnappliedReceiptFact[] = [];
  // Both restorations of a displayed balance and reassignment of its underlying
  // cash are material to a review. Keep complete positive findings private.
  for (const receipt of receipts) {
    const value = remaining.get(receipt.id)!;
    if (!value.gt(0)) continue;
    const currency = receipt.currency.toUpperCase();
    add(totals, currency, value);
    facts.push({ id: receipt.id, billingAccountId: receipt.billingAccountId, currency, amount: receipt.amount.toFixed(6),
      remaining: value.toFixed(6), allocations: allocationsByReceipt.get(receipt.id) ?? [] });
  }
  const detail = [...totals.keys()].sort().map(currency => {
    const item = totals.get(currency)!;
    return `${currency} ${item.count} receipt(s), ${item.total.toFixed()} unapplied`;
  }).join('; ');
  return { count: facts.length, detail: detail || null, facts };
}

/** Firm finance only. A failure to age invoices does not invalidate unrelated cash evidence. */
export async function offboardingFinance(tx: Tx, actor: StaffSessionActor, clientId: string, asOf: string) {
  if (!await financeAuthority(actor, 'BILLING', null, tx)) return null;
  const firmId = actor.firmId;
  const accounts = await tx.billingAccount.findMany({ where: { firmId, clientId }, select: { id: true, currency: true } });
  // Count and bind the same invoice revisions, without loading monetary data.
  const accountIds = accounts.map(account => account.id);
  const pending = await collectReviewFacts([async (after, take) => {
    const rows = await tx.billingInvoice.findMany({
      where: { firmId, billingAccountId: { in: accountIds }, ...(after && { id: { gt: after } }),
        status: { in: [INVOICE_DRAFT, INVOICE_REVIEW_REQUIRED, INVOICE_APPROVED] } },
      orderBy: { id: 'asc' }, take, select: { id: true, revision: true, status: true },
    });
    return rows.map(row => ({ id: row.id, revision: row.revision.toString(), status: row.status }));
  }]);
  const unpostedInvoiceFacts = pending?.facts ?? null;
  const unposted = pending ? { count: pending.count, detail: null } : unknown('The unposted-invoice population could not be verified.');
  const receipts = await unapplied(tx, firmId, new Map(accounts.map(a => [a.id, a.currency.toUpperCase()])));
  let invoices: Observation;
  let postedReceivableFacts: { id: string; currency: string; outstanding: string;
    dueDate: string | null; effectiveTermsRevision: string | null }[] | null = null;
  try {
    const report = await agingForSnapshot(tx, actor, asOf, clientId);
    const owed = report.rows.filter(row => row.clientId === clientId && row.outstanding.gt(0));
    const totals = amounts();
    for (const row of owed) add(totals, row.currency, row.outstanding);
    const detail = [...totals.keys()].sort().map(currency => `${currency} ${totals.get(currency)!.total.toFixed()}`).join('; ');
    invoices = { count: owed.length, detail: detail || null };
    postedReceivableFacts = owed.map(row => ({
      id: row.invoiceId, currency: row.currency, outstanding: row.outstanding.toFixed(6),
      dueDate: row.dueDate, effectiveTermsRevision: row.effectivePaymentTermsRevision,
    })).sort((a, b) => a.id.localeCompare(b.id));
  } catch (error) {
    if (!(error instanceof BillingRefusal)) throw error;
    if (error.code === 'scope.denied') return null;
    invoices = unknown(error.message);
  }
  const time = await offboardingTime(tx, actor, clientId).catch((error: unknown) => {
    if (!(error instanceof BillingRefusal) || error.code === 'scope.denied') throw error;
    return { ...unknown('Approved-time billing links could not be fully classified.'), facts: null };
  });
  return { invoices, postedReceivableFacts, unposted, unpostedInvoiceFacts, receipts, time };
}

import { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { BillingRefusal, financeAuthority, INVOICE_APPROVED, INVOICE_DRAFT, INVOICE_REVIEW_REQUIRED } from './billing.js';
import { offboardingTime } from './unbilled-time.js';
import { agingForSnapshot } from './receivables-aging.js';

type Tx = Prisma.TransactionClient;
type Observation = { count: number | null; detail: string | null };
const unknown = (detail: string): Observation => ({ count: null, detail });
const MAX_UNPOSTED_INVOICE_FACTS = 10_000;
// At most 20,000 retained decimal(19,6) amounts. Keep all digits when accumulating.
const Sum = Prisma.Decimal.clone({ precision: 30 });
const amounts = () => new Map<string, { count: number; total: Prisma.Decimal }>();
function add(byCurrency: ReturnType<typeof amounts>, currency: string, amount: Prisma.Decimal) {
  const current = byCurrency.get(currency) ?? { count: 0, total: new Sum(0) };
  byCurrency.set(currency, { count: current.count + 1, total: current.total.plus(amount) });
}

async function unapplied(tx: Tx, firmId: string, accounts: Map<string, string>): Promise<Observation> {
  const receipts = await tx.billingReceipt.findMany({
    where: { firmId, billingAccountId: { in: [...accounts.keys()] } }, take: 5001,
    select: { id: true, billingAccountId: true, amount: true, currency: true, status: true },
  });
  if (receipts.length > 5000) return unknown('The recorded-receipt population exceeds the supported assessment limit.');
  if (receipts.some(r => r.status !== 'RECORDED' || r.amount.lte(0) || !/^[a-z]{3}$/i.test(r.currency) ||
      r.currency.toUpperCase() !== accounts.get(r.billingAccountId)))
    return unknown('Recorded receipt amount, state or account currency could not be reconciled safely.');
  const byReceipt = new Map(receipts.map(r => [r.id, r]));
  const allocations = await tx.billingReceiptAllocation.findMany({
    where: { firmId, receiptId: { in: [...byReceipt.keys()] } }, take: 20001,
    select: { id: true, receiptId: true, invoiceId: true, amount: true },
  });
  if (allocations.length > 20000) return unknown('Receipt allocation history exceeds the supported assessment limit.');
  const invoices = await tx.billingInvoice.findMany({
    where: { firmId, id: { in: allocations.map(a => a.invoiceId) } },
    select: { id: true, billingAccountId: true, status: true, currency: true },
  });
  const byInvoice = new Map(invoices.map(i => [i.id, i]));
  for (const allocation of allocations) {
    const receipt = byReceipt.get(allocation.receiptId);
    const invoice = byInvoice.get(allocation.invoiceId);
    if (!receipt || allocation.amount.lte(0)) return unknown('Receipt allocation history requires finance reconciliation.');
    if (!invoice || !['POSTED', 'SENT'].includes(invoice.status) || invoice.billingAccountId !== receipt.billingAccountId ||
        invoice.currency.toUpperCase() !== receipt.currency.toUpperCase())
      return unknown('Receipt allocation source links require finance reconciliation.');
  }
  const allocated = new Map(allocations.map(a => [a.id, a.amount]));
  const reversals = await tx.billingReceiptAllocationReversal.findMany({
    where: { firmId, receiptAllocationId: { in: [...allocated.keys()] } }, take: 20001,
    select: { receiptAllocationId: true, amount: true, status: true },
  });
  if (reversals.length > 20000) return unknown('Receipt reversal history exceeds the supported assessment limit.');
  const reversed = new Map<string, Prisma.Decimal>();
  for (const r of reversals) {
    const amount = allocated.get(r.receiptAllocationId);
    if (!amount || r.amount.lte(0) || r.amount.gt(amount) || !['PENDING_REVIEW', 'APPROVED', 'REJECTED'].includes(r.status))
      return unknown('Receipt allocation reversal history requires finance reconciliation.');
    if (r.status !== 'APPROVED') continue;
    const total = (reversed.get(r.receiptAllocationId) ?? new Sum(0)).plus(r.amount);
    if (total.gt(amount)) return unknown('Approved receipt reversals exceed their retained allocation.');
    reversed.set(r.receiptAllocationId, total);
  }
  const remaining = new Map(receipts.map(r => [r.id, new Sum(r.amount)]));
  for (const a of allocations) {
    const value = remaining.get(a.receiptId)!.minus(a.amount).plus(reversed.get(a.id) ?? 0);
    if (value.lt(0)) return unknown('Net receipt application is outside the retained receipt amount.');
    remaining.set(a.receiptId, value);
  }
  const totals = amounts();
  let count = 0;
  for (const [id, value] of remaining) if (value.gt(0)) {
    add(totals, byReceipt.get(id)!.currency.toUpperCase(), value);
    count++;
  }
  const detail = [...totals.keys()].sort().map(currency => {
    const item = totals.get(currency)!;
    return `${currency} ${item.count} receipt(s), ${item.total.toFixed()} unapplied`;
  }).join('; ');
  return { count, detail: detail || null };
}

/** Firm finance only. A failure to age invoices does not invalidate unrelated cash evidence. */
export async function offboardingFinance(tx: Tx, actor: StaffSessionActor, clientId: string, asOf: string) {
  if (!await financeAuthority(actor, 'BILLING', null, tx)) return null;
  const firmId = actor.firmId;
  const accounts = await tx.billingAccount.findMany({ where: { firmId, clientId }, select: { id: true, currency: true } });
  // A stable count does not mean the same invoices were reviewed. Read the count
  // and exact permitted invoice facts from one bounded, deterministic population.
  const pending = await tx.billingInvoice.findMany({
    where: {
      firmId, billingAccountId: { in: accounts.map(a => a.id) }, status: { in: [INVOICE_DRAFT, INVOICE_REVIEW_REQUIRED, INVOICE_APPROVED] },
    },
    orderBy: { id: 'asc' },
    take: MAX_UNPOSTED_INVOICE_FACTS + 1,
    select: { id: true, revision: true, status: true },
  });
  const unpostedInvoiceFacts = pending.length > MAX_UNPOSTED_INVOICE_FACTS ? null
    : pending.map(row => ({ id: row.id, revision: row.revision.toString(), status: row.status }));
  const unposted = unpostedInvoiceFacts === null
    ? unknown('The unposted-invoice population exceeds the supported assessment limit.')
    : { count: unpostedInvoiceFacts.length, detail: null };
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

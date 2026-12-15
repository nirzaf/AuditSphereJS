import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { normalizeMoney } from './billing.js';
import { billingDecimal, RECORD_RECEIPT } from './billing-commands.js';

/**
 * The billing evidence a fee milestone payment reads (source FeeAgreementService.Settlement, PaymentVouchers and the
 * receipt and allocation reads of RecordMilestonePaymentAsync). Commercial owns the milestone; Practice owns receipts,
 * allocations and command receipts, so the commercial payment flow reads them only through these functions.
 */
type Tx = Prisma.TransactionClient;

/**
 * Source BillingCommandWorkspace.DeriveRequestId: a name-based version 5 style guid from the SHA-256 of the stable
 * identity, laid out as .NET's Guid(byte[]) constructor reads it (the first three groups little-endian).
 */
export function deriveRequestId(stableIdentity: string): string {
  const bytes = createHash('sha256').update(stableIdentity, 'utf8').digest().subarray(0, 16);
  bytes[7] = (bytes[7] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = (from: number, to: number, reverse = false) => {
    const part = Array.from(bytes.subarray(from, to));
    return (reverse ? part.reverse() : part).map(b => b.toString(16).padStart(2, '0')).join('');
  };
  return `${hex(0, 4, true)}-${hex(4, 6, true)}-${hex(6, 8, true)}-${hex(8, 10)}-${hex(10, 16)}`;
}

/** Up to `take` receipts of one account under an exact stored reference, in identity order. */
export function receiptsByReference(tx: Tx, firmId: string, billingAccountId: string, reference: string, take: number) {
  return tx.billingReceipt.findMany({ where: { firmId, billingAccountId, reference }, orderBy: { id: 'asc' }, take });
}

/** Whether the account holds a receipt under the reference other than the named ones. */
export async function otherReceiptWithReference(tx: Tx, firmId: string, billingAccountId: string, reference: string, excluded: string[]) {
  return !!(await tx.billingReceipt.findFirst({ where: { firmId, billingAccountId, reference, id: { notIn: excluded } }, select: { id: true } }));
}

export const receiptById = (tx: Tx, firmId: string, receiptId: string) => tx.billingReceipt.findFirst({ where: { firmId, id: receiptId } });
export const billingAccountById = (tx: Tx, firmId: string, accountId: string) => tx.billingAccount.findFirst({ where: { firmId, id: accountId } });

/** Up to two command receipts the recorder retained under one request id (source BillingCommandReceipts read). */
export function recorderCommandReceipts(tx: Tx, firmId: string, actorId: string, requestId: string) {
  return tx.billingCommandReceipt.findMany({ where: { firmId, actorId, requestId }, take: 2 });
}

/** The retained outcome fields of a receipt command, or null when the stored outcome cannot be read. */
export function recordReceiptOutcome(outcomeJson: string): { action: unknown; resultId: unknown; receiptId: unknown; invoiceId: unknown; amount: unknown } | null {
  try {
    const value = JSON.parse(outcomeJson) as Record<string, unknown> | null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return { action: value.action, resultId: value.resultId, receiptId: value.receiptId ?? null, invoiceId: value.invoiceId ?? null, amount: value.amount ?? null };
  } catch {
    return null;
  }
}
export { RECORD_RECEIPT };

/** Up to two allocations of one receipt, in identity order. */
export function receiptAllocations(tx: Tx, firmId: string, receiptId: string) {
  return tx.billingReceiptAllocation.findMany({ where: { firmId, receiptId }, orderBy: { id: 'asc' }, take: 2 });
}

export type InvoiceSourceBinding = {
  sourceKind: string; sourceId: string; sourceRevision: bigint; lineSourceKind: string; lineSourceId: string | null; lineSourceRevision: bigint | null;
};

/** Up to two source allocations on one invoice's lines, with the line's own source facts, in identity order. */
export async function invoiceSourceBindings(tx: Tx, firmId: string, invoiceId: string): Promise<InvoiceSourceBinding[]> {
  const lines = await tx.billingInvoiceLine.findMany({ where: { firmId, invoiceId }, select: { id: true, sourceKind: true, sourceId: true, sourceRevision: true } });
  if (lines.length === 0) return [];
  const byLine = new Map(lines.map(line => [line.id, line]));
  const sources = await tx.billingSourceAllocation.findMany({
    where: { firmId, invoiceLineId: { in: lines.map(line => line.id) } }, orderBy: { id: 'asc' }, take: 2,
  });
  return sources.map(source => {
    const line = byLine.get(source.invoiceLineId)!;
    return {
      sourceKind: source.sourceKind, sourceId: source.sourceId, sourceRevision: source.sourceRevision,
      lineSourceKind: line.sourceKind, lineSourceId: line.sourceId, lineSourceRevision: line.sourceRevision,
    };
  });
}

/** An invoice of one account, by identity. */
export const invoiceOnAccount = (tx: Tx, firmId: string, invoiceId: string, billingAccountId: string) =>
  tx.billingInvoice.findFirst({ where: { firmId, id: invoiceId, billingAccountId }, select: { id: true, currency: true } });

/** What one receipt has applied to one invoice and how much of it approved reversals took back. */
export async function receiptAppliedToInvoice(tx: Tx, firmId: string, receiptId: string, invoiceId: string) {
  const allocations = await tx.billingReceiptAllocation.findMany({ where: { firmId, receiptId, invoiceId }, select: { id: true, amount: true } });
  const allocated = allocations.reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0));
  const reversals = allocations.length === 0 ? [] : await tx.billingReceiptAllocationReversal.findMany({
    where: { firmId, status: 'APPROVED', receiptAllocationId: { in: allocations.map(item => item.id) } }, select: { amount: true },
  });
  const reversed = reversals.reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0));
  return { allocated, reversed };
}

/** One payment applied to an invoice, net of approved allocation reversals (source InvoicePayment). */
export type InvoicePayment = { receiptId: string; receivedAt: Date; reference: string; amount: Prisma.Decimal; allocated: Prisma.Decimal };

/** Source InvoicePaymentsAsync: payments applied to the invoice, by received time then receipt identity, net of reversals. */
export async function invoicePayments(tx: Tx, firmId: string, invoiceId: string): Promise<InvoicePayment[]> {
  const allocations = await tx.billingReceiptAllocation.findMany({ where: { firmId, invoiceId }, select: { id: true, amount: true, receiptId: true } });
  if (allocations.length === 0) return [];
  const receipts = await tx.billingReceipt.findMany({ where: { firmId, id: { in: [...new Set(allocations.map(a => a.receiptId))] } } });
  const reversals = await tx.billingReceiptAllocationReversal.findMany({
    where: { firmId, status: 'APPROVED', receiptAllocationId: { in: allocations.map(a => a.id) } }, select: { receiptAllocationId: true, amount: true },
  });
  const reversed = new Map<string, Prisma.Decimal>();
  for (const r of reversals) reversed.set(r.receiptAllocationId, (reversed.get(r.receiptAllocationId) ?? new Prisma.Decimal(0)).plus(r.amount));
  const payments: InvoicePayment[] = [];
  for (const receipt of receipts) {
    const net = allocations.filter(a => a.receiptId === receipt.id)
      .reduce((sum, a) => sum.plus(a.amount.minus(reversed.get(a.id) ?? 0)), new Prisma.Decimal(0));
    const allocated = normalizeMoney(Prisma.Decimal.max(0, net));
    if (allocated.greaterThan(0))
      payments.push({ receiptId: receipt.id, receivedAt: receipt.receivedAt, reference: receipt.reference, amount: receipt.amount, allocated });
  }
  // Source OrderBy(ReceivedAt).ThenBy(ReceiptId): .NET Guid ordering of the identity (see guidOrder).
  return payments.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || guidOrder(a.receiptId, b.receiptId));
}

/** .NET Guid.CompareTo: the first three groups compare as unsigned integers, then the remaining bytes in order. */
export function guidOrder(a: string, b: string): number {
  const parts = (id: string) => id.toLowerCase().split('-');
  const pa = parts(a), pb = parts(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return parseInt(pa[i], 16) < parseInt(pb[i], 16) ? -1 : 1;
  const ra = pa[3] + pa[4], rb = pb[3] + pb[4];
  return ra === rb ? 0 : ra < rb ? -1 : 1;
}

export { billingDecimal };

import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, exactMoney, isUniqueViolation, lockAccount, lockClient, lockFirm, lockInvoice, refusal, requireFinance } from './billing.js';

/**
 * Maker/checker unapplying of a receipt allocation (source ReceiptAllocationReversalService). A finance manager asks to
 * reverse part of an allocation; a different finance reviewer approves or rejects it. Only an approved reversal changes
 * invoice and receipt balances, from the server-recorded review time. Each allocation's reversals are numbered by
 * revision, at most one is pending at a time, and the request names the revision it was made against.
 */
type Tx = Prisma.TransactionClient;

const PENDING = 'PENDING_REVIEW';
const APPROVED = 'APPROVED';
const REJECTED = 'REJECTED';
/** Source TryDecimal: invariant, optional leading sign and decimal point, nothing else. */
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
/** Amount columns are numeric(19,6). */
const MAX_AMOUNT = new Prisma.Decimal('9999999999999.999999');
const MAX_LONG = 9223372036854775807n;

const fields = (payload: unknown): Record<string, unknown> =>
  payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/**
 * Source Uri.TryCreate(value, UriKind.Absolute) on Linux: a scheme and a colon, a rooted path or a UNC path. A reference
 * is evidence text, never a link.
 */
const absoluteUri = (value: string) => /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('/') || value.startsWith('\\\\');

/** A JSON integer the source binds to its long ExpectedRevision; absent binds as 0. */
function revisionOf(value: unknown): bigint | null {
  if (value === undefined || value === null) return 0n;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d{1,19}$/.test(value)) return BigInt(value);
  return null;
}

type AllocationContext = { clientId: string; billingAccountId: string; receiptId: string; invoiceId: string };

/** Source ResolveAllocationAsync: the allocation's client, account, receipt and invoice, for a finance user of that client. */
async function resolveAllocation(actor: StaffSessionActor, allocationId: string, role: 'MANAGER' | 'REVIEWER'): Promise<AllocationContext> {
  const allocation = await db.billingReceiptAllocation.findFirst({ where: { firmId: actor.firmId, id: allocationId }, select: { receiptId: true, invoiceId: true } });
  if (!allocation) throw denied();
  const invoice = await db.billingInvoice.findFirst({ where: { firmId: actor.firmId, id: allocation.invoiceId }, select: { billingAccountId: true } });
  const account = invoice ? await db.billingAccount.findFirst({ where: { firmId: actor.firmId, id: invoice.billingAccountId }, select: { id: true, clientId: true } }) : null;
  if (!account) throw denied();
  await requireFinance(db, actor, role, account.clientId);
  return { clientId: account.clientId, billingAccountId: account.id, receiptId: allocation.receiptId, invoiceId: allocation.invoiceId };
}

/** The source's lock order: firm, client, account, receipt, invoice, then the allocation row itself. */
async function lockAllocation(tx: Tx, actor: StaffSessionActor, context: AllocationContext, allocationId: string) {
  await lockFirm(tx, actor.firmId);
  await lockClient(tx, actor.firmId, context.clientId);
  const account = await lockAccount(tx, actor.firmId, context.billingAccountId);
  const receipt = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BillingReceipt" WHERE id = ${context.receiptId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  const invoice = await lockInvoice(tx, actor.firmId, context.invoiceId);
  if (!account || receipt.length !== 1 || !invoice) throw denied();
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BillingReceiptAllocation" WHERE id = ${allocationId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  const allocation = rows.length === 1 ? await tx.billingReceiptAllocation.findFirst({ where: { firmId: actor.firmId, id: allocationId } }) : null;
  if (!allocation) throw denied();
  return allocation;
}

const latestRevision = async (tx: Tx, firmId: string, receiptAllocationId: string) =>
  (await tx.billingReceiptAllocationReversal.aggregate({ where: { firmId, receiptAllocationId }, _max: { revision: true } }))._max.revision ?? 0n;

async function approvedTotal(tx: Tx, firmId: string, receiptAllocationId: string, excludingId?: string) {
  const rows = await tx.billingReceiptAllocationReversal.findMany({
    where: { firmId, receiptAllocationId, status: APPROVED, ...(excludingId ? { id: { not: excludingId } } : {}) }, select: { amount: true },
  });
  return rows.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
}

/**
 * POST /finance/allocations/{id}/reversals {amount, reference, reason, expectedRevision, reviewed} (source SubmitAsync):
 * a finance manager asks to reverse part of an allocation. Repeating the same request by the same manager returns it.
 */
export async function requestAllocationReversal(actor: StaffSessionActor, allocationId: string, payload: unknown): Promise<string> {
  const input = fields(payload);
  const invalid = () => refusal('billing.reversal-invalid',
    'Confirm the requested reversal and provide a positive amount with at most six decimals, a bounded evidence reference and a reason.');
  if (typeof input.amount !== 'string' || !DECIMAL.test(input.amount) || new Prisma.Decimal(input.amount).abs().greaterThan(MAX_AMOUNT))
    throw refusal('billing.reversal-invalid', 'Review a positive exact reversal amount.');
  const amount = new Prisma.Decimal(input.amount);
  const reference = text(input.reference);
  const reason = text(input.reason);
  const expected = revisionOf(input.expectedRevision);
  if (input.reviewed !== true || amount.lessThanOrEqualTo(0) || !exactMoney(amount) || expected === null || expected < 0n || expected >= MAX_LONG ||
      reference.length < 1 || reference.length > 200 || reason.length < 1 || reason.length > 1000 ||
      absoluteUri(reference) || reference.includes('?') || reference.includes('#'))
    throw invalid();

  const context = await resolveAllocation(actor, allocationId, 'MANAGER');
  try {
    return await db.$transaction(async tx => {
      const allocation = await lockAllocation(tx, actor, context, allocationId);
      await requireFinance(tx, actor, 'MANAGER', context.clientId);
      const pending = await tx.billingReceiptAllocationReversal.findFirst({ where: { firmId: actor.firmId, receiptAllocationId: allocationId, status: PENDING } });
      const prior = await tx.billingReceiptAllocationReversal.findFirst({
        where: { firmId: actor.firmId, receiptAllocationId: allocationId, revision: expected + 1n, submittedByUserId: actor.userId, amount, reference, reason },
        select: { id: true },
      });
      if (prior) return prior.id;
      if (pending) throw refusal('gate.blocked', 'Another allocation reversal is awaiting independent review.');
      const latest = await latestRevision(tx, actor.firmId, allocationId);
      if (latest !== expected) throw refusal('revision.stale', 'Allocation reversal history changed. Refresh the invoice and review the current balance.');
      if (amount.greaterThan(allocation.amount.minus(await approvedTotal(tx, actor.firmId, allocationId))))
        throw refusal('billing.reversal-over-allocation', 'The requested reversal exceeds the remaining applied amount.');
      const id = randomUUID();
      await tx.billingReceiptAllocationReversal.create({
        data: {
          id, firmId: actor.firmId, receiptAllocationId: allocationId, revision: latest + 1n, amount, reference, reason, status: PENDING,
          submittedByUserId: actor.userId, submittedAt: new Date(),
        },
        select: { id: true },
      });
      return id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('revision.stale', 'The allocation reversal changed. Refresh the invoice and try again.');
    throw error;
  }
}

/**
 * POST /finance/allocation-reversals/{id}/review {approve, reason, reviewed} (source ReviewAsync): a finance reviewer other
 * than the requester decides the latest pending reversal. Repeating the same decision by the same reviewer succeeds.
 */
export async function reviewAllocationReversal(actor: StaffSessionActor, reversalId: string, payload: unknown): Promise<void> {
  const input = fields(payload);
  const reason = text(input.reason);
  if (input.reviewed !== true || reason.length < 1 || reason.length > 1000)
    throw refusal('billing.reversal-invalid', 'Confirm the independent review and provide a bounded decision reason.');
  const approve = input.approve === true;
  const snapshot = await db.billingReceiptAllocationReversal.findFirst({ where: { firmId: actor.firmId, id: reversalId }, select: { receiptAllocationId: true } });
  if (!snapshot) throw denied();
  const context = await resolveAllocation(actor, snapshot.receiptAllocationId, 'REVIEWER');
  await db.$transaction(async tx => {
    const allocation = await lockAllocation(tx, actor, context, snapshot.receiptAllocationId);
    const reversal = await tx.billingReceiptAllocationReversal.findFirst({ where: { firmId: actor.firmId, id: reversalId, receiptAllocationId: allocation.id } });
    if (!reversal) throw denied();
    await requireFinance(tx, actor, 'REVIEWER', context.clientId);
    const finalState = approve ? APPROVED : REJECTED;
    if (reversal.status === finalState && reversal.reviewedByUserId === actor.userId && reversal.reviewReason === reason) return;
    if (reversal.status !== PENDING || reversal.submittedByUserId === actor.userId)
      throw refusal('gate.blocked', 'Only a different FinanceReviewer can decide a pending allocation reversal.');
    if (await latestRevision(tx, actor.firmId, allocation.id) !== reversal.revision)
      throw refusal('revision.stale', 'Only the latest allocation reversal can be reviewed.');
    if (approve && reversal.amount.greaterThan(allocation.amount.minus(await approvedTotal(tx, actor.firmId, allocation.id, reversal.id))))
      throw refusal('billing.reversal-over-allocation', 'The allocation no longer has enough applied value for this reversal.');
    await tx.billingReceiptAllocationReversal.update({
      where: { id: reversal.id }, data: { status: finalState, reviewedByUserId: actor.userId, reviewedAt: new Date(), reviewReason: reason }, select: { id: true },
    });
  });
}

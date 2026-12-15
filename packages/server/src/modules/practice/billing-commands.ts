import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import {
  creditedOnInvoice, denied, exactMoney, financeAuthority, type FinanceRole, INVOICE_POSTED, INVOICE_SENT, isUniqueViolation, lockAccount, lockClient,
  lockFirm, lockInvoice, netAppliedToInvoice, normalizeMoney, refusal, requireFinance,
} from './billing.js';

/**
 * The three generic billing mutations with exact request identity and actor-scoped recovery (source BillingService
 * RecordReceiptAsync, AllocateReceiptCommandAsync and IssueCreditNoteAsync over BillingCommandWorkspace). Each command
 * carries a caller-chosen request id; the same actor repeating the same intent gets the retained outcome, and a changed
 * intent under that id is an idempotency conflict. The retained outcome is stored with camel-case keys, the shape the
 * source's UI endpoint returns.
 */
type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

export const RECORD_RECEIPT = 'RECORD_RECEIPT';
export const ALLOCATE_RECEIPT = 'ALLOCATE_RECEIPT';
export const ISSUE_CREDIT_NOTE = 'ISSUE_CREDIT_NOTE';
const RECEIPT_RECORDED = 'RECORDED';
const CREDIT_ISSUED = 'ISSUED';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
/** Source TryDecimal (invariant, optional sign and decimal point, no exponent, grouping or whitespace). */
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
/** Source TryReceivedAtUtc: exactly yyyy-MM-ddTHH:mm:ss.fffZ. */
const RECEIVED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Amount columns are numeric(19,6); a larger value can never be stored, so it is refused as invalid input. */
const MAX_AMOUNT = new Prisma.Decimal('9999999999999.999999');

export type BillingCommandOutcome = {
  action: string; resultId: string; receiptId: string | null; invoiceId: string | null; amount: string | null; createdAt: string;
};
export type BillingCommandReceiptView = { requestId: string; action: string; requestHash: string; outcome: BillingCommandOutcome; createdAt: string };
export type ReceiptAllocationOutcome = { allocationId: string; receiptId: string; invoiceId: string; amount: string };

const fields = (payload: unknown): Record<string, unknown> =>
  payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};

/** The request id of a billing command: a non-empty guid, else billing.command-invalid. */
function requestIdOf(input: Record<string, unknown>): string {
  const value = input.requestId;
  if (typeof value !== 'string' || !GUID.test(value) || value === EMPTY_GUID)
    throw refusal('billing.command-invalid', 'A valid billing request identity is required.');
  return value.toLowerCase();
}

function amountOf(value: unknown): Prisma.Decimal | null {
  if (typeof value !== 'string' || !DECIMAL.test(value)) return null;
  const amount = new Prisma.Decimal(value);
  return amount.abs().greaterThan(MAX_AMOUNT) ? null : amount;
}

/** Source BillingCommandWorkspace.Decimal: the exact value without trailing zeros (and never in exponent form). */
export const billingDecimal = (value: Prisma.Decimal) => value.toFixed();
const decimalText = billingDecimal;

/** Source BillingCommandWorkspace.IntentHash. */
function intentHash(action: string, firmId: string, clientId: string, values: (string | null)[]): string {
  return createHash('sha256').update(JSON.stringify({ version: 1, action, firmId, clientId, values })).digest('hex');
}

const authorityRole = (action: string): FinanceRole => action === ISSUE_CREDIT_NOTE ? 'MANAGER' : 'BILLING';

function decodeOutcome(json: string): BillingCommandOutcome | null {
  try {
    const value = JSON.parse(json) as Partial<BillingCommandOutcome>;
    if (!value || typeof value !== 'object' || typeof value.action !== 'string' || typeof value.resultId !== 'string' || typeof value.createdAt !== 'string')
      return null;
    return {
      action: value.action, resultId: value.resultId, receiptId: value.receiptId ?? null, invoiceId: value.invoiceId ?? null,
      amount: value.amount ?? null, createdAt: value.createdAt,
    };
  } catch {
    return null;
  }
}

/** Source FindReplayAsync: the actor's retained outcome for this request id, or null when the id is unused. */
async function replay(tx: Tx, actor: StaffSessionActor, clientId: string, requestId: string, action: string, requestHash: string) {
  const receipt = await tx.billingCommandReceipt.findFirst({ where: { firmId: actor.firmId, actorId: actor.userId, requestId } });
  if (!receipt) return null;
  if (receipt.clientId !== clientId || receipt.action !== action || receipt.requestHash !== requestHash)
    throw refusal('idempotency.conflict', 'Changed billing intent cannot reuse this request identity.');
  await requireFinance(tx, actor, authorityRole(action), clientId);
  const outcome = decodeOutcome(receipt.outcomeJson);
  if (!outcome) throw refusal('gate.blocked', 'The retained billing outcome is unavailable; keep this request unresolved.');
  return outcome;
}

async function retain(tx: Tx, actor: StaffSessionActor, clientId: string, requestId: string, action: string, requestHash: string, outcome: BillingCommandOutcome) {
  await tx.billingCommandReceipt.create({
    data: {
      id: randomUUID(), firmId: actor.firmId, clientId, actorId: actor.userId, actorGeneration: actor.generation, requestId, action, requestHash,
      resultId: outcome.resultId, outcomeJson: JSON.stringify(outcome), createdAt: new Date(outcome.createdAt),
    },
    select: { id: true },
  });
}

/** A concurrent claim of the same request id or allocation pair surfaces as the source's idempotency conflict. */
async function claimed<T>(work: () => Promise<T>, message: string): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('idempotency.conflict', message);
    throw error;
  }
}

async function lockReceipt(tx: Tx, firmId: string, receiptId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BillingReceipt" WHERE id = ${receiptId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  if (rows.length !== 1) return null;
  return tx.billingReceipt.findFirst({ where: { firmId, id: receiptId } });
}

/** Source GetNetAppliedToReceiptAsync: allocations from one receipt less their approved reversals. */
export async function netAppliedToReceipt(client: Client, firmId: string, receiptId: string): Promise<Prisma.Decimal> {
  const allocations = await client.billingReceiptAllocation.findMany({ where: { firmId, receiptId }, select: { id: true, amount: true } });
  const applied = allocations.reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0));
  if (allocations.length === 0) return normalizeMoney(applied);
  const reversals = await client.billingReceiptAllocationReversal.findMany({
    where: { firmId, status: 'APPROVED', receiptAllocationId: { in: allocations.map(item => item.id) } }, select: { amount: true },
  });
  return normalizeMoney(applied.minus(reversals.reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0))));
}

/**
 * POST /finance/billing-accounts/{id}/receipts {requestId, amount, reference, reviewed, receivedAt?} (source UI receipt
 * route and RecordReceiptAsync): a billing user records money received on the client's account.
 */
export async function recordReceipt(actor: StaffSessionActor, billingAccountId: string, payload: unknown): Promise<string> {
  const input = fields(payload);
  const requestId = requestIdOf(input);
  const amount = amountOf(input.amount);
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
  const receivedAtText = input.receivedAt;
  const receivedAtValid = receivedAtText === undefined || receivedAtText === null ||
    (typeof receivedAtText === 'string' && RECEIVED_AT.test(receivedAtText) && !Number.isNaN(Date.parse(receivedAtText)) && new Date(receivedAtText).toISOString() === receivedAtText);
  if (input.reviewed !== true || !amount || reference.length === 0 || reference.length > 200 || !receivedAtValid)
    throw refusal('billing.invalid', 'Review a positive receipt amount and a transaction reference of at most 200 characters.');
  if (amount.lessThanOrEqualTo(0) || !exactMoney(amount))
    throw refusal('billing.invalid', 'Receipt amount must be positive and have at most 6 decimals.');
  const receivedAt = typeof receivedAtText === 'string' ? new Date(receivedAtText) : null;
  const account = await db.billingAccount.findFirst({ where: { firmId: actor.firmId, id: billingAccountId } });
  if (!account) throw denied();
  await requireFinance(db, actor, 'BILLING', account.clientId);
  return claimed(() => db.$transaction(tx => recordReceiptIn(tx, actor, { billingAccountId: account.id, requestId, amount, reference, receivedAt })),
    CLAIMED_CONCURRENTLY);
}

const CLAIMED_CONCURRENTLY = 'The billing request identity was claimed concurrently. Recover its retained outcome before retrying.';

export type ReceiptCommand = { billingAccountId: string; requestId: string; amount: Prisma.Decimal; reference: string; receivedAt: Date | null };

/**
 * The receipt command inside the caller's transaction (source RecordReceiptAsync under an ambient transaction): the
 * caller has validated the amount and reference; this takes the firm, client and account locks, re-authorizes, and
 * replays or records. A unique violation aborts the caller's transaction and is reported by the caller.
 */
export async function recordReceiptIn(tx: Tx, actor: StaffSessionActor, command: ReceiptCommand): Promise<string> {
  const { amount, reference, receivedAt, requestId } = command;
  await lockFirm(tx, actor.firmId);
  const account = await tx.billingAccount.findFirst({ where: { firmId: actor.firmId, id: command.billingAccountId } });
  if (!account) throw denied();
  await lockClient(tx, actor.firmId, account.clientId);
  const locked = await lockAccount(tx, actor.firmId, account.id);
  if (!locked) throw denied();
  await requireFinance(tx, actor, 'BILLING', locked.clientId);
  const hash = receiptIntentHash(actor.firmId, locked.clientId, locked.id, amount, reference, receivedAt);
  const retained = await replay(tx, actor, locked.clientId, requestId, RECORD_RECEIPT, hash);
  if (retained) return retained.resultId;
  const id = randomUUID();
  await tx.billingReceipt.create({
    data: {
      id, firmId: actor.firmId, billingAccountId: locked.id, amount, currency: locked.currency, reference, status: RECEIPT_RECORDED,
      recordedByUserId: actor.userId, receivedAt: receivedAt ?? new Date(),
    },
    select: { id: true },
  });
  const createdAt = new Date().toISOString();
  await retain(tx, actor, locked.clientId, requestId, RECORD_RECEIPT, hash, { action: RECORD_RECEIPT, resultId: id, receiptId: id, invoiceId: null, amount: decimalText(amount), createdAt });
  return id;
}

/** The request hash a receipt command retains (source IntentHash over the account, amount, reference and received time). */
export const receiptIntentHash = (firmId: string, clientId: string, accountId: string, amount: Prisma.Decimal, reference: string, receivedAt: Date | null) =>
  intentHash(RECORD_RECEIPT, firmId, clientId, [accountId, decimalText(amount), reference, receivedAt?.toISOString() ?? null]);

/**
 * POST /finance/receipts/{id}/allocations {requestId, invoiceId, amount, reviewed} (source AllocateReceiptCommandAsync):
 * applies part of a recorded receipt to a posted invoice of the same account, within both balances.
 */
export async function allocateReceipt(actor: StaffSessionActor, receiptId: string, payload: unknown): Promise<ReceiptAllocationOutcome> {
  const input = fields(payload);
  const requestId = requestIdOf(input);
  const amount = amountOf(input.amount);
  const invoiceId = typeof input.invoiceId === 'string' && GUID.test(input.invoiceId) && input.invoiceId !== EMPTY_GUID ? input.invoiceId.toLowerCase() : null;
  if (input.reviewed !== true || !amount || !invoiceId)
    throw refusal('billing.invalid', 'Review a positive exact allocation amount for this invoice.');
  if (amount.lessThanOrEqualTo(0) || !exactMoney(amount))
    throw refusal('billing.invalid', 'Allocation amount must be positive and have at most 6 decimals.');
  const receipt = await db.billingReceipt.findFirst({ where: { firmId: actor.firmId, id: receiptId } });
  const invoice = await db.billingInvoice.findFirst({ where: { firmId: actor.firmId, id: invoiceId } });
  if (!receipt || !invoice || receipt.billingAccountId !== invoice.billingAccountId) throw denied();
  const account = await db.billingAccount.findFirst({ where: { firmId: actor.firmId, id: receipt.billingAccountId } });
  if (!account) throw denied();
  await requireFinance(db, actor, 'BILLING', account.clientId);
  return claimed(() => db.$transaction(tx => allocateReceiptIn(tx, actor, { receiptId, invoiceId, amount, requestId })),
    'The allocation or billing request identity changed concurrently. Recover its retained outcome before retrying.');
}

export type AllocationCommand = { receiptId: string; invoiceId: string; amount: Prisma.Decimal; requestId: string };

/** The allocation command inside the caller's transaction (source AllocateReceiptAsync under an ambient transaction). */
export async function allocateReceiptIn(tx: Tx, actor: StaffSessionActor, command: AllocationCommand): Promise<ReceiptAllocationOutcome> {
  const { receiptId, invoiceId, amount, requestId } = command;
  await lockFirm(tx, actor.firmId);
  const receipt = await tx.billingReceipt.findFirst({ where: { firmId: actor.firmId, id: receiptId }, select: { billingAccountId: true } });
  if (!receipt) throw denied();
  const account = await tx.billingAccount.findFirst({ where: { firmId: actor.firmId, id: receipt.billingAccountId } });
  if (!account) throw denied();
  const hash = intentHash(ALLOCATE_RECEIPT, actor.firmId, account.clientId, [receiptId, invoiceId, decimalText(amount)]);
  await lockClient(tx, actor.firmId, account.clientId);
  const lockedAccount = await lockAccount(tx, actor.firmId, account.id);
  if (!lockedAccount) throw denied();
  const lockedReceipt = await lockReceipt(tx, actor.firmId, receiptId);
  const lockedInvoice = await lockInvoice(tx, actor.firmId, invoiceId);
  if (!lockedReceipt || !lockedInvoice) throw denied();
  if (lockedReceipt.billingAccountId !== lockedInvoice.billingAccountId || lockedReceipt.billingAccountId !== lockedAccount.id) throw denied();
  await requireFinance(tx, actor, 'BILLING', lockedAccount.clientId);
  const retained = await replay(tx, actor, lockedAccount.clientId, requestId, ALLOCATE_RECEIPT, hash);
  if (retained) {
    if (!retained.receiptId || !retained.invoiceId || retained.amount === null)
      throw refusal('gate.blocked', 'The retained billing outcome is unavailable; keep this request unresolved.');
    return { allocationId: retained.resultId, receiptId: retained.receiptId, invoiceId: retained.invoiceId, amount: retained.amount };
  }
  const accountCurrency = lockedAccount.currency.toUpperCase();
  if (lockedReceipt.status !== RECEIPT_RECORDED || (lockedInvoice.status !== INVOICE_POSTED && lockedInvoice.status !== INVOICE_SENT) ||
      lockedReceipt.currency.toUpperCase() !== accountCurrency || lockedInvoice.currency.toUpperCase() !== accountCurrency)
    throw refusal('gate.blocked', 'Receipt allocation requires a posted invoice in the billing currency.');
  const receiptApplied = await netAppliedToReceipt(tx, actor.firmId, lockedReceipt.id);
  const invoiceApplied = await netAppliedToInvoice(tx, actor.firmId, lockedInvoice.id);
  const credited = await creditedOnInvoice(tx, actor.firmId, lockedInvoice.id);
  if (amount.greaterThan(lockedReceipt.amount.minus(receiptApplied)) || amount.greaterThan(lockedInvoice.total.minus(invoiceApplied).minus(credited)))
    throw refusal('billing.over-allocation', 'Allocation exceeds the receipt or invoice balance.');
  const id = randomUUID();
  const createdAt = new Date();
  await tx.billingReceiptAllocation.create({
    data: { id, firmId: actor.firmId, receiptId: lockedReceipt.id, invoiceId: lockedInvoice.id, amount, createdAt }, select: { id: true },
  });
  const outcome: ReceiptAllocationOutcome = { allocationId: id, receiptId: lockedReceipt.id, invoiceId: lockedInvoice.id, amount: decimalText(amount) };
  await retain(tx, actor, lockedAccount.clientId, requestId, ALLOCATE_RECEIPT, hash, {
    action: ALLOCATE_RECEIPT, resultId: id, receiptId: lockedReceipt.id, invoiceId: lockedInvoice.id, amount: outcome.amount, createdAt: createdAt.toISOString(),
  });
  return outcome;
}

/**
 * POST /finance/invoices/{id}/credit-notes {requestId, noteNumber, amount, reason, reviewed} (source IssueCreditNoteAsync):
 * a finance manager credits part of a posted invoice's unsettled value under a unique note number.
 */
export async function issueCreditNote(actor: StaffSessionActor, invoiceId: string, payload: unknown): Promise<string> {
  const input = fields(payload);
  const requestId = requestIdOf(input);
  const amount = amountOf(input.amount);
  const noteNumber = typeof input.noteNumber === 'string' ? input.noteNumber.trim() : '';
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (input.reviewed !== true || !amount || noteNumber.length === 0 || noteNumber.length > 64 || reason.length === 0 || reason.length > 1000)
    throw refusal('billing.invalid', 'Review a positive credit amount, unique note number, and reason.');
  if (amount.lessThanOrEqualTo(0) || !exactMoney(amount))
    throw refusal('billing.invalid', 'Credit amount must be positive and have at most 6 decimals.');
  const invoice = await db.billingInvoice.findFirst({ where: { firmId: actor.firmId, id: invoiceId } });
  if (!invoice) throw denied();
  const account = await db.billingAccount.findFirst({ where: { firmId: actor.firmId, id: invoice.billingAccountId } });
  if (!account) throw denied();
  await requireFinance(db, actor, 'MANAGER', account.clientId);
  const hash = intentHash(ISSUE_CREDIT_NOTE, actor.firmId, account.clientId, [invoiceId, noteNumber, decimalText(amount), reason]);
  return claimed(() => db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await lockClient(tx, actor.firmId, account.clientId);
    const lockedAccount = await lockAccount(tx, actor.firmId, account.id);
    const lockedInvoice = await lockInvoice(tx, actor.firmId, invoice.id);
    if (!lockedAccount || !lockedInvoice) throw denied();
    await requireFinance(tx, actor, 'MANAGER', lockedAccount.clientId);
    const retained = await replay(tx, actor, lockedAccount.clientId, requestId, ISSUE_CREDIT_NOTE, hash);
    if (retained) return retained.resultId;
    if ((lockedInvoice.status !== INVOICE_POSTED && lockedInvoice.status !== INVOICE_SENT) || lockedInvoice.currency.toUpperCase() !== lockedAccount.currency.toUpperCase())
      throw refusal('gate.blocked', 'A credit note requires a posted invoice in the billing currency.');
    const credited = await creditedOnInvoice(tx, actor.firmId, lockedInvoice.id);
    const allocated = await netAppliedToInvoice(tx, actor.firmId, lockedInvoice.id);
    if (amount.greaterThan(lockedInvoice.total.minus(credited).minus(allocated)))
      throw refusal('billing.over-credit', 'Credit notes cannot exceed the invoice value.');
    if (await tx.billingCreditNote.findFirst({ where: { firmId: actor.firmId, noteNumber }, select: { id: true } }))
      throw refusal('billing.duplicate', 'Credit note identity is already used.');
    const id = randomUUID();
    await tx.billingCreditNote.create({
      data: {
        id, firmId: actor.firmId, billingAccountId: lockedAccount.id, invoiceId: lockedInvoice.id, noteNumber, currency: lockedAccount.currency, amount,
        reason, status: CREDIT_ISSUED, createdByUserId: actor.userId, createdAt: new Date(),
      },
      select: { id: true },
    });
    await retain(tx, actor, lockedAccount.clientId, requestId, ISSUE_CREDIT_NOTE, hash, {
      action: ISSUE_CREDIT_NOTE, resultId: id, receiptId: null, invoiceId: lockedInvoice.id, amount: decimalText(amount), createdAt: new Date().toISOString(),
    });
    return id;
  }), CLAIMED_CONCURRENTLY);
}

/**
 * GET /finance/commands/receipts/{requestId} (source BillingCommandWorkspace.GetAsync): the signed-in actor's own retained
 * outcome, readable only while they still hold the finance role the command needed.
 */
export async function billingCommandReceipt(actor: StaffSessionActor, requestId: string): Promise<BillingCommandReceiptView> {
  if (requestId === EMPTY_GUID) throw refusal('billing.command-invalid', 'A valid billing request identity is required.');
  const unavailable = () => refusal('scope.denied', 'Billing command receipt is unavailable.');
  const row = await db.billingCommandReceipt.findFirst({ where: { firmId: actor.firmId, actorId: actor.userId, requestId } });
  if (!row) throw unavailable();
  if (!(await financeAuthority(actor, authorityRole(row.action), row.clientId))) throw unavailable();
  const outcome = decodeOutcome(row.outcomeJson);
  if (!outcome) throw refusal('gate.blocked', 'The retained billing outcome is unavailable.');
  return { requestId: row.requestId, action: row.action, requestHash: row.requestHash, outcome, createdAt: row.createdAt.toISOString() };
}

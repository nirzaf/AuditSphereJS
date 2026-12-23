import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, financeAuthority, isUniqueViolation, lockFirm, refusal } from './billing.js';
import { PERIOD_OPEN, approveExpenseJournalIn, cancelExpenseJournalIn, createFirmJournalDraftIn, firmJournalAmountExceedsCapacity, postExpenseJournalIn, submitExpenseJournalIn } from './firm-ledger.js';
import { uuidv7 } from '../../platform/uuid.js';
import { isLedgerCalendarDate } from './ledger-calendar-date.js';

/**
 * Firm expenses (source FirmExpenseService and FirmBooksWorkspaceQuery, docs/parity D-P25): the firm's own operating
 * expenses with their source document. A finance manager records and submits an expense, which drafts and submits its
 * balanced EXPENSE journal (Dr expense account, Cr payment account) in the expense's period; a finance reviewer other
 * than the preparer approves it (approving the journal) or rejects it with a reason (cancelling the journal); a finance
 * manager then posts it through the firm ledger. Each command runs the expense and its journal in one transaction, with
 * the firm, period and expense rows locked and authority checked again under those locks, as the source does.
 */
type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

export const FIRM_EXPENSE_CATEGORIES = ['RENT', 'SALARIES', 'PETTY_CASH', 'UTILITIES', 'OTHER'] as const;
export const MAX_EXPENSE_EVIDENCE_BYTES = 5 * 1024 * 1024;
export const MAX_EXPENSE_REVIEW_COMMENT_LENGTH = 1000;
const EXPENSE_PAGE_SIZE = 200;
/** The wider historical expense column still bounds amounts used to look up exact creation receipts. */
const AMOUNT_LIMIT = new Prisma.Decimal('10000000000000000');
/** The journal line "{payee}: {description}" is bounded at 300 characters by the firm ledger. */
const MAX_JOURNAL_LINE_DESCRIPTION = 300;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;

export type FirmExpenseRequest = {
  expenseDate: string; category: string; payee: string; description: string; amount: Prisma.Decimal; currency: string;
  expenseAccountId: string; paymentAccountId: string; evidenceFileName: string; evidenceContentType: string; evidenceContent: Buffer;
  requestId: string; requestHash: string;
};

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const part = (value: string) => `${Buffer.byteLength(value, 'utf8')}:${value}`;
const contentTypeOf = (value: string) => value.trim() || 'application/octet-stream';
const lookupId = (value: string) => GUID.test(value) ? value.toLowerCase() : EMPTY_GUID;
const dateOnly = (value: Date) => value.toISOString().slice(0, 10);

async function can(client: Tx | typeof db, actor: Actor, role: 'MANAGER' | 'REVIEWER') {
  return financeAuthority(actor, role, null, client);
}
async function requireRole(client: Tx | typeof db, actor: Actor, role: 'MANAGER' | 'REVIEWER') {
  if (!(await can(client, actor, role))) throw denied();
}

function requirePostableExpenseAmount(amount: Prisma.Decimal): void {
  if (firmJournalAmountExceedsCapacity(amount))
    throw refusal('expense.invalid', 'The expense amount must fit in the firm journal (at most 9,999,999,999,999.99).');
}

/**
 * Source CreationHash: SHA-256 over length-prefixed parts of the exact normalized form and the source bytes. The
 * browser computes the same value (apps/ui books-contracts hashExpenseCreation) before it sends the form.
 */
export function firmExpenseCreationHash(actor: Actor, request: FirmExpenseRequest): string {
  return sha256([
    'firm-expense-create-v1', actor.firmId.toLowerCase(), actor.userId.toLowerCase(), request.requestId.toLowerCase(), request.expenseDate,
    request.category.trim().toUpperCase(), request.payee.trim(), request.description.trim(), request.amount.toFixed(2),
    request.currency.trim().toUpperCase(), request.expenseAccountId.toLowerCase(), request.paymentAccountId.toLowerCase(),
    request.evidenceFileName.trim(), contentTypeOf(request.evidenceContentType), sha256(request.evidenceContent),
  ].map(part).join(''));
}

/** Source RecordAsync: a DRAFT expense with its source document, replayable by the preparer's creation reference. */
export async function recordFirmExpense(actor: Actor, request: FirmExpenseRequest): Promise<string> {
  const category = request.category.trim().toUpperCase();
  const payee = request.payee.trim();
  const description = request.description.trim();
  const currency = request.currency.trim().toUpperCase();
  const fileName = request.evidenceFileName.trim();
  const amount = request.amount;
  if (!(FIRM_EXPENSE_CATEGORIES as readonly string[]).includes(category) || amount.lte(0) || !amount.toDecimalPlaces(2).equals(amount) ||
      amount.gte(AMOUNT_LIMIT) || !payee || !description || !/^[A-Z]{3}$/.test(currency) || !isLedgerCalendarDate(request.expenseDate) ||
      request.evidenceContent.length < 1 || request.evidenceContent.length > MAX_EXPENSE_EVIDENCE_BYTES || !fileName)
    throw refusal('expense.invalid', 'Category, payee, description, a positive amount, currency and a source document (up to 5 MB) are required.');
  if (`${payee}: ${description}`.length > MAX_JOURNAL_LINE_DESCRIPTION)
    throw refusal('expense.invalid', `The payee and description together must fit in ${MAX_JOURNAL_LINE_DESCRIPTION - 2} characters.`);
  if (!GUID.test(request.requestId) || request.requestId === EMPTY_GUID)
    throw refusal('request.invalid', 'An exact expense creation reference is required.');
  const requestId = request.requestId.toLowerCase();
  const requestHash = firmExpenseCreationHash(actor, request);
  if (!HASH.test(request.requestHash) || request.requestHash !== requestHash)
    throw refusal('request.invalid', 'The expense creation reference does not match these exact fields and source bytes.');
  await requireRole(db, actor, 'MANAGER');
  try {
    return await db.$transaction(async tx => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR UPDATE`;
      if (locked.length !== 1) throw denied();
      await requireRole(tx, actor, 'MANAGER');
      const existing = await tx.firmExpense.findFirst({
        where: { firmId: actor.firmId, preparedByUserId: actor.userId, createRequestId: requestId }, select: { id: true, createRequestHash: true },
      });
      if (existing) {
        if (existing.createRequestHash !== requestHash)
          throw refusal('idempotency.conflict', 'This expense reference is already bound to different exact source evidence or fields.');
        return existing.id;
      }
      // Do not create unpostable drafts; exact persisted legacy receipts above still replay without any write.
      requirePostableExpenseAmount(amount);
      const ids = [lookupId(request.expenseAccountId), lookupId(request.paymentAccountId)];
      const accounts = await tx.firmAccount.findMany({ where: { firmId: actor.firmId, id: { in: ids } }, select: { id: true, accountType: true } });
      const typeOf = (id: string) => accounts.find(a => a.id === id)?.accountType;
      const paymentType = typeOf(ids[1]!);
      if (typeOf(ids[0]!) !== 'EXPENSE' || (paymentType !== 'ASSET' && paymentType !== 'LIABILITY'))
        throw refusal('expense.invalid', 'Choose an expense account and a cash, bank, petty-cash or payable account.');
      const id = uuidv7();
      await tx.firmExpense.create({ data: {
        id, firmId: actor.firmId, expenseDate: new Date(`${request.expenseDate}T00:00:00Z`), category, payee, description, amount, currency,
        expenseAccountId: ids[0]!, paymentAccountId: ids[1]!, evidenceFileName: fileName, evidenceContentType: contentTypeOf(request.evidenceContentType),
        evidenceContent: new Uint8Array(request.evidenceContent), evidenceSha256: sha256(request.evidenceContent),
        createRequestId: requestId, createRequestHash: requestHash, preparedByUserId: actor.userId, createdAt: new Date(),
      } });
      return id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('idempotency.conflict', 'This expense reference is already bound to different exact source evidence or fields.');
    throw error;
  }
}

/** Source LookupCreationAsync: whether the preparer's creation reference already recorded an expense, and its state. */
export async function lookupFirmExpenseCreation(actor: Actor, requestIdInput: string, requestHash: string) {
  if (!GUID.test(requestIdInput) || requestIdInput === EMPTY_GUID || !HASH.test(requestHash))
    throw refusal('request.invalid', 'The expense reference is invalid.');
  const unavailable = () => refusal('scope.denied', 'The expense creation receipt is unavailable.');
  if (!(await can(db, actor, 'MANAGER'))) throw unavailable();
  const requestId = requestIdInput.toLowerCase();
  const existing = await db.firmExpense.findFirst({
    where: { firmId: actor.firmId, preparedByUserId: actor.userId, createRequestId: requestId },
    select: { id: true, createRequestHash: true, status: true },
  });
  if (existing && existing.createRequestHash !== requestHash)
    throw refusal('idempotency.conflict', 'This reference is bound to a different expense intent.');
  if (!(await can(db, actor, 'MANAGER'))) throw unavailable();
  return existing
    ? { found: true, receipt: { expenseId: existing.id, actorId: actor.userId, requestId, requestHash, status: existing.status } }
    : { found: false, receipt: null };
}

type LockedExpense = NonNullable<Awaited<ReturnType<typeof lockExpense>>>;
type LockedPeriod = { id: string; periodCode: string; status: string };

async function lockExpense(tx: Tx, firmId: string, expenseId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "FirmExpense" WHERE id = ${expenseId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  return rows.length === 1 ? tx.firmExpense.findFirst({ where: { firmId, id: expenseId }, omit: { evidenceContent: true } }) : null;
}

/**
 * Source WithLockedExpenseAsync: the firm, the period of the expense date and the expense locked in one transaction,
 * with authority checked before and after the locks. A missing period is refused as gate.blocked naming it.
 */
async function withLockedExpense<T>(actor: Actor, expenseIdInput: string, role: 'MANAGER' | 'REVIEWER',
  command: (tx: Tx, expense: LockedExpense, period: LockedPeriod) => Promise<T>): Promise<T> {
  const expenseId = lookupId(expenseIdInput);
  const snapshot = await db.firmExpense.findFirst({ where: { firmId: actor.firmId, id: expenseId }, select: { expenseDate: true } });
  if (!snapshot) throw denied();
  await requireRole(db, actor, role);
  try {
    return await db.$transaction(async tx => {
      await lockFirm(tx, actor.firmId);
      const periodCode = dateOnly(snapshot.expenseDate).slice(0, 7);
      const periodRow = await tx.firmPeriod.findFirst({ where: { firmId: actor.firmId, periodCode }, select: { id: true } });
      if (!periodRow) {
        await requireRole(tx, actor, role);
        throw refusal('gate.blocked', `Open the firm period ${periodCode} first.`);
      }
      const periods = await tx.$queryRaw<LockedPeriod[]>`SELECT id, "periodCode", status FROM "FirmPeriod" WHERE id = ${periodRow.id}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
      const expense = await lockExpense(tx, actor.firmId, expenseId);
      await requireRole(tx, actor, role);
      const period = periods[0];
      if (!period || !expense) throw denied();
      if (expense.expenseDate.getTime() !== snapshot.expenseDate.getTime() || dateOnly(expense.expenseDate).slice(0, 7) !== period.periodCode)
        throw refusal('generation.stale', 'The expense period changed; reload before continuing.');
      return await command(tx, expense, period);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('ledger.duplicate', 'Journal or source identity is already used.');
    throw error;
  }
}

const changed = () => refusal('protected-state.denied', 'The expense changed; reload before continuing.');

/** Source SubmitAsync: drafts the balanced expense journal in the expense period, links it, and submits both for review. */
export async function submitFirmExpense(actor: Actor, expenseId: string): Promise<void> {
  await withLockedExpense(actor, expenseId, 'MANAGER', async (tx, expense, period) => {
    if (expense.status !== 'DRAFT' || expense.journalId !== null)
      throw refusal('protected-state.denied', 'Only an unlinked draft expense can be submitted.');
    if (period.status !== PERIOD_OPEN) throw refusal('gate.blocked', 'A closed period cannot receive an expense journal.');
    requirePostableExpenseAmount(expense.amount);
    const lineDescription = `${expense.payee}: ${expense.description}`;
    const journalId = await createFirmJournalDraftIn(tx, actor, {
      periodId: period.id, journalNumber: `EXP-${dateOnly(expense.expenseDate).replaceAll('-', '')}-${expense.id.replaceAll('-', '').toUpperCase()}`,
      sourceKind: 'EXPENSE', sourceKey: expense.id, sourceRevision: 1,
      postingPurpose: `Firm expense: ${expense.category.toLowerCase().replaceAll('_', ' ')}`, currency: expense.currency, evidence: null,
      lines: [
        { firmAccountId: expense.expenseAccountId, description: lineDescription, debit: expense.amount, credit: new Prisma.Decimal(0) },
        { firmAccountId: expense.paymentAccountId, description: lineDescription, debit: new Prisma.Decimal(0), credit: expense.amount },
      ],
    });
    const linked = await tx.firmExpense.updateMany({ where: { firmId: actor.firmId, id: expense.id, status: 'DRAFT', journalId: null }, data: { journalId } });
    if (linked.count !== 1) throw changed();
    await submitExpenseJournalIn(tx, actor, expense.id, journalId);
    const updated = await tx.firmExpense.updateMany({ where: { firmId: actor.firmId, id: expense.id, status: 'DRAFT', journalId }, data: { status: 'SUBMITTED' } });
    if (updated.count !== 1) throw changed();
  });
}

/** Source ReviewAsync: a reviewer other than the preparer approves a submitted expense, or rejects an unposted one with a reason. */
export async function reviewFirmExpense(actor: Actor, expenseId: string, approve: boolean, commentInput: string | null): Promise<void> {
  if (!approve && !commentInput?.trim()) throw refusal('expense.invalid', 'Explain why the expense is rejected.');
  const comment = commentInput?.trim() ? commentInput.trim() : null;
  if (comment !== null && comment.length > MAX_EXPENSE_REVIEW_COMMENT_LENGTH)
    throw refusal('expense.invalid', `The review comment must be ${MAX_EXPENSE_REVIEW_COMMENT_LENGTH} characters or fewer.`);
  await withLockedExpense(actor, expenseId, 'REVIEWER', async (tx, expense, period) => {
    if (expense.preparedByUserId === actor.userId) throw refusal('scope.denied', 'The preparer cannot review their own expense.');
    if (approve && expense.status !== 'SUBMITTED') throw refusal('protected-state.denied', 'Only a submitted expense can be approved.');
    if (!approve && expense.status !== 'SUBMITTED' && expense.status !== 'APPROVED')
      throw refusal('protected-state.denied', 'Only a submitted or approved, unposted expense can be rejected.');
    if (period.status !== PERIOD_OPEN) throw refusal('gate.blocked', 'A closed period cannot receive an expense review transition.');
    const journalId = expense.journalId;
    if (journalId === null) throw refusal('protected-state.denied', 'The expense has no linked review journal.');
    if (approve) await approveExpenseJournalWithReview(tx, actor, expense, journalId, comment);
    else {
      await cancelExpenseJournalIn(tx, actor, expense.id, journalId);
      const updated = await tx.firmExpense.updateMany({
        where: { firmId: actor.firmId, id: expense.id, status: expense.status, journalId },
        data: { status: 'REJECTED', reviewedByUserId: actor.userId, reviewedAt: new Date(), reviewComment: comment },
      });
      if (updated.count !== 1) throw changed();
    }
  });
}

/**
 * The source approves the journal first and then marks the expense APPROVED in the same transaction; the journal's
 * binding check reads the expense as SUBMITTED while the journal is REVIEW_REQUIRED, so the order is kept here too.
 */
async function approveExpenseJournalWithReview(tx: Tx, actor: Actor, expense: LockedExpense, journalId: string, comment: string | null) {
  await approveExpenseJournalIn(tx, actor, expense.id, journalId);
  const updated = await tx.firmExpense.updateMany({
    where: { firmId: actor.firmId, id: expense.id, status: 'SUBMITTED', journalId },
    data: { status: 'APPROVED', reviewedByUserId: actor.userId, reviewedAt: new Date(), reviewComment: comment },
  });
  if (updated.count !== 1) throw changed();
}

/** Source PostAsync: posts the approved expense journal through the firm ledger; a replay returns the same posting. */
export async function postFirmExpense(actor: Actor, expenseId: string): Promise<string> {
  return withLockedExpense(actor, expenseId, 'MANAGER', async (tx, expense) => {
    if (expense.status !== 'APPROVED' && expense.status !== 'POSTED') throw refusal('protected-state.denied', 'Only an approved expense can be posted.');
    const journalId = expense.journalId;
    if (journalId === null) throw refusal('protected-state.denied', 'The expense has no linked review journal.');
    const postingId = await postExpenseJournalIn(tx, actor, expense.id, journalId);
    if (expense.status === 'POSTED') return postingId;
    const updated = await tx.firmExpense.updateMany({
      where: { firmId: actor.firmId, id: expense.id, status: 'APPROVED', journalId }, data: { status: 'POSTED', postingId },
    });
    if (updated.count !== 1) throw changed();
    return postingId;
  });
}

/**
 * Source FirmBooksWorkspaceQuery: posting accounts, one page of expenses (200, newest first, or one exact expense) and
 * what the reader may do. Evidence bytes never leave the server. Administrator oversight reads are not ported (D-P24).
 */
export async function firmBooksWorkspace(actor: Actor, expensePage: number, expenseIdInput: string | null) {
  if (!Number.isInteger(expensePage) || expensePage < 1 || expensePage > 100_000 || expenseIdInput === EMPTY_GUID ||
      (expenseIdInput !== null && (!GUID.test(expenseIdInput) || expensePage !== 1)))
    throw refusal('finance.page-invalid', 'Choose a valid expense page or exact expense.');
  const firmWide = () => refusal('scope.denied', 'Firm books require a firm-wide finance assignment.');
  if (!(await can(db, actor, 'MANAGER')) && !(await can(db, actor, 'REVIEWER'))) throw firmWide();
  const expenseId = expenseIdInput?.toLowerCase() ?? null;
  const { accounts, rows } = await db.$transaction(async tx => ({
    accounts: await tx.firmAccount.findMany({
      where: { firmId: actor.firmId, postingAllowed: true }, orderBy: [{ code: 'asc' }, { id: 'asc' }],
      select: { id: true, code: true, name: true, accountType: true },
    }),
    rows: await tx.firmExpense.findMany({
      where: { firmId: actor.firmId, ...(expenseId ? { id: expenseId } : {}) },
      orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: (expensePage - 1) * EXPENSE_PAGE_SIZE, take: EXPENSE_PAGE_SIZE + 1,
      select: { id: true, expenseDate: true, category: true, payee: true, description: true, amount: true, currency: true,
        evidenceFileName: true, evidenceSha256: true, status: true, reviewComment: true, preparedByUserId: true },
    }),
  }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  const canPrepare = await can(db, actor, 'MANAGER');
  const canReview = await can(db, actor, 'REVIEWER');
  if (!canPrepare && !canReview) throw denied();
  return {
    accounts,
    expenses: rows.slice(0, EXPENSE_PAGE_SIZE).map(x => ({
      id: x.id, expenseDate: dateOnly(x.expenseDate), category: x.category, payee: x.payee, description: x.description,
      amount: x.amount.toFixed(2), currency: x.currency, evidenceFileName: x.evidenceFileName, evidenceSha256: x.evidenceSha256,
      status: x.status, reviewComment: x.reviewComment, preparedByMe: x.preparedByUserId === actor.userId,
    })),
    categories: [...FIRM_EXPENSE_CATEGORIES], canPrepare, canReview, maxEvidenceBytes: MAX_EXPENSE_EVIDENCE_BYTES,
    maxReviewCommentLength: MAX_EXPENSE_REVIEW_COMMENT_LENGTH, expensePage, hasMoreExpenses: rows.length > EXPENSE_PAGE_SIZE,
    accessMode: 'OPERATIONAL', accessReason: null,
  };
}

import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, exactMoney, financeAuthority, isUniqueViolation, lockFirm, normalizeMoney, refusal } from './billing.js';
import { isLedgerCalendarDate } from './ledger-calendar-date.js';

/**
 * The firm ledger (source LedgerService and FirmFinanceQuery, docs/parity D-P24): the firm's chart of accounts, monthly
 * fiscal periods, manual journals that move DRAFT -> REVIEW_REQUIRED -> APPROVED -> POSTED with a reviewer other than the
 * preparer, immutable postings copied from posted journals, reversals by a reviewer into an open period, and period
 * close and reopen decisions. Every command takes the firm lock, then the period and journal rows it changes, and
 * re-checks finance authority under those locks before it writes, as the source does.
 *
 * Authority follows D-P17: the source FinanceManager is MANAGER and FinanceReviewer is REVIEWER, both firm-wide
 * (a grant naming no client and no engagement).
 */
type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

export const LEDGER_ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;
export const JOURNAL_DRAFT = 'DRAFT';
export const JOURNAL_REVIEW_REQUIRED = 'REVIEW_REQUIRED';
export const JOURNAL_APPROVED = 'APPROVED';
export const JOURNAL_POSTED = 'POSTED';
export const JOURNAL_CANCELLED = 'CANCELLED';
export const PERIOD_OPEN = 'OPEN';
export const PERIOD_CLOSED = 'CLOSED';
export const YEAR_END_CLOSING_PURPOSE = 'YEAR_END_CLOSE';
export const END_OF_SERVICE_ACCRUAL_PURPOSE = 'END_OF_SERVICE_ACCRUAL';
export const MAX_JOURNAL_EVIDENCE_BYTES = 5 * 1024 * 1024;
const MANUAL_PURPOSES = ['MANUAL', 'OPENING_BALANCE', 'PARTNER_DRAWING', 'CAPITAL', 'MONTHLY_REVENUE', YEAR_END_CLOSING_PURPOSE, END_OF_SERVICE_ACCRUAL_PURPOSE];
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
/** numeric(19,6) holds at most 13 integer digits; a larger amount is refused as invalid instead of failing at the database. */
const MONEY_LIMIT = new Prisma.Decimal('10000000000000');
export const firmJournalAmountExceedsCapacity = (amount: Prisma.Decimal): boolean => amount.gte(MONEY_LIMIT);

export type JournalLineRequest = { firmAccountId: string; description: string; debit: Prisma.Decimal; credit: Prisma.Decimal };
export type JournalEvidence = { fileName: string; contentType: string; content: Buffer };
/** Source EndOfServiceAccrualBasis: the calculation a person performed outside the platform, with the reason for the entry. */
export type EndOfServiceBasis = { method: string; inputs: string; calculationDate: string; reason: string };
export type JournalDraftRequest = {
  periodId: string; journalNumber: string; sourceKind: string; sourceKey: string; sourceRevision: number;
  postingPurpose: string; currency: string; lines: JournalLineRequest[]; evidence: JournalEvidence | null;
  /** Only the end-of-service accrual command supplies a basis; every other journal carries none. */
  endOfServiceBasis?: EndOfServiceBasis | null;
};

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const upper = (value: string) => value.trim().toUpperCase();

let lastMillis = 0;
let sequence = 0;
/** A time-ordered UUID (version 7), as the source's Guid.CreateVersion7, so ids sort in creation order. */
export function uuidv7(): string {
  const now = Date.now();
  if (now > lastMillis) { lastMillis = now; sequence = randomBytes(2).readUInt16BE(0) & 0x7ff; } else sequence = (sequence + 1) & 0xfff;
  const bytes = randomBytes(16);
  bytes.writeUIntBE(lastMillis, 0, 6);
  bytes[6] = 0x70 | (sequence >> 8);
  bytes[7] = sequence & 0xff;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function requireLedger(client: Tx | typeof db, actor: Actor, role: 'MANAGER' | 'REVIEWER' | 'BILLING') {
  if (!(await financeAuthority(actor, role, null, client))) throw denied();
}

async function lockPeriod(tx: Tx, firmId: string, periodId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "FirmPeriod" WHERE id = ${periodId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  return rows.length === 1 ? tx.firmPeriod.findFirst({ where: { firmId, id: periodId } }) : null;
}

async function lockJournal(tx: Tx, firmId: string, journalId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "FirmJournal" WHERE id = ${journalId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  return rows.length === 1 ? tx.firmJournal.findFirst({ where: { firmId, id: journalId }, omit: { supportingEvidenceContent: true } }) : null;
}

const isGuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
/** A firm row is found only by a well-formed id in the actor's firm; anything else reads as not found. */
const lookupId = (value: string) => isGuid(value) ? value.toLowerCase() : EMPTY_GUID;

// ---------------------------------------------------------------------------------------------------------------------
// Accounts and periods

export type FirmAccountRequest = { code: string; name: string; accountType: string; normalSide: string; postingAllowed: boolean };

function accountError(request: FirmAccountRequest): string | null {
  if (!request.code.trim() || request.code.trim().length > 32) return 'Account code is required and bounded.';
  if (!request.name.trim() || request.name.trim().length > 200) return 'Account name is required and bounded.';
  if (!request.accountType.trim() || !(LEDGER_ACCOUNT_TYPES as readonly string[]).includes(upper(request.accountType))) return 'Account type is invalid.';
  if (!request.normalSide.trim() || !['DEBIT', 'CREDIT'].includes(upper(request.normalSide))) return 'Normal side is invalid.';
  return null;
}

/** Source CreateFirmAccountAsync: idempotent by code; the same code with a different definition is refused. */
export async function createFirmAccount(actor: Actor, request: FirmAccountRequest): Promise<string> {
  const validation = accountError(request);
  if (validation) throw refusal('ledger.invalid', validation);
  await requireLedger(db, actor, 'MANAGER');
  const code = request.code.trim();
  const name = request.name.trim();
  const accountType = upper(request.accountType);
  const normalSide = upper(request.normalSide);
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await requireLedger(tx, actor, 'MANAGER');
    const existing = await tx.firmAccount.findFirst({ where: { firmId: actor.firmId, code } });
    if (existing) {
      if (existing.name !== name || existing.accountType !== accountType || existing.normalSide !== normalSide || existing.postingAllowed !== request.postingAllowed)
        throw refusal('idempotency.conflict', 'This account code is already bound to a different account definition.');
      return existing.id;
    }
    const id = uuidv7();
    await tx.firmAccount.create({ data: { id, firmId: actor.firmId, code, name, accountType, normalSide, postingAllowed: request.postingAllowed } });
    return id;
  });
}

/** Source ValidPeriodCode: a real yyyy-MM month. */
export function validPeriodCode(value: string) {
  const trimmed = value.trim();
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed) && !trimmed.startsWith('0000');
}

/** Source CreateFirmPeriodAsync: idempotent by period code; a new period starts OPEN at revision 1. */
export async function createFirmPeriod(actor: Actor, periodCodeInput: string): Promise<string> {
  if (!validPeriodCode(periodCodeInput)) throw refusal('ledger.invalid', 'Period code must be YYYY-MM.');
  await requireLedger(db, actor, 'MANAGER');
  const periodCode = periodCodeInput.trim();
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await requireLedger(tx, actor, 'MANAGER');
    const existing = await tx.firmPeriod.findFirst({ where: { firmId: actor.firmId, periodCode } });
    if (existing) return existing.id;
    const id = uuidv7();
    await tx.firmPeriod.create({ data: { id, firmId: actor.firmId, periodCode } });
    return id;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Journals

/** Source SafeEvidenceFileName: the last path segment of the client's file name. */
export const safeEvidenceFileName = (value: string) =>
  value.trim().replaceAll('\\', '/').split('/').filter(Boolean).at(-1) ?? '';

const currencyError = (currency: string) =>
  currency.trim() && /^\p{L}{3}$/u.test(currency) ? null : 'Currency must be a three-letter code.';

function journalError(request: JournalDraftRequest): string | null {
  if (request.lines.length < 2 || request.lines.length > 200) return 'A journal needs 2 to 200 lines.';
  const { journalNumber, sourceKind, sourceKey, postingPurpose } = request;
  if (!journalNumber.trim() || journalNumber.trim().length > 64 || !sourceKind.trim() || sourceKind.trim().length > 64 ||
      !sourceKey.trim() || sourceKey.trim().length > 200 || !postingPurpose.trim() || postingPurpose.trim().length > 64 ||
      request.sourceRevision < 1) return 'Journal source identity is invalid.';
  const currency = currencyError(request.currency);
  if (currency) return currency;
  const manual = upper(sourceKind) === 'MANUAL';
  const purpose = upper(postingPurpose);
  if (manual && !MANUAL_PURPOSES.includes(purpose)) return 'Manual journal purpose is invalid.';
  const basisError = endOfServiceBasisError(request, purpose, manual);
  if (basisError) return basisError;
  const evidence = request.evidence;
  if (manual && (purpose === 'OPENING_BALANCE' || purpose === 'PARTNER_DRAWING') && !evidence)
    return 'Attach the source document for opening balances and Partner drawings (up to 5 MB).';
  if (evidence && (!evidence.fileName.trim() || !evidence.contentType.trim() || evidence.content.length < 1 ||
      evidence.content.length > MAX_JOURNAL_EVIDENCE_BYTES || safeEvidenceFileName(evidence.fileName).length < 1 ||
      safeEvidenceFileName(evidence.fileName).length > 255 || evidence.contentType.trim().length > 255))
    return 'The supporting document must have a file name, content type, and between 1 byte and 5 MB of content.';
  for (const line of request.lines) {
    if (line.firmAccountId === EMPTY_GUID || !isGuid(line.firmAccountId) || !line.description.trim() || line.description.trim().length > 300 ||
        line.debit.isNegative() || line.credit.isNegative() || !exactMoney(line.debit) || !exactMoney(line.credit) ||
        firmJournalAmountExceedsCapacity(line.debit) || firmJournalAmountExceedsCapacity(line.credit) ||
        (line.debit.isZero() && line.credit.isZero()) || (line.debit.gt(0) && line.credit.gt(0)))
      return 'Journal lines must have one exact non-zero debit or credit value.';
  }
  return null;
}

/** Source ValidateEndOfServiceBasis: an accrual journal always carries its entered basis, and no other journal may. */
function endOfServiceBasisError(request: JournalDraftRequest, purpose: string, manual: boolean): string | null {
  const basis = request.endOfServiceBasis ?? null;
  if (purpose !== END_OF_SERVICE_ACCRUAL_PURPOSE) return basis === null ? null : 'Only an end-of-service accrual carries a calculation basis.';
  if (!manual) return 'An end-of-service accrual is a manual journal.';
  if (!basis) return 'An end-of-service accrual needs its calculation basis (method, inputs, date) and a reason.';
  const within = (value: string, min: number, max: number) => value.trim().length >= min && value.trim().length <= max;
  if (!within(basis.method, 5, 2000)) return 'Describe the calculation method in 5 to 2000 characters.';
  if (!within(basis.inputs, 5, 4000)) return 'Record the calculation inputs in 5 to 4000 characters.';
  if (!within(basis.reason, 5, 1000)) return 'Record the reason for the accrual in 5 to 1000 characters.';
  const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  if (!isLedgerCalendarDate(basis.calculationDate) || basis.calculationDate === '0001-01-01' || basis.calculationDate > latest)
    return 'Record the date the calculation was performed; it cannot be in the future.';
  return null;
}

/** Source ValidatePostingLines: at least two lines whose debits equal their credits exactly. */
function balanceError(lines: readonly { debit: Prisma.Decimal; credit: Prisma.Decimal }[]): string | null {
  if (lines.length < 2) return 'A posting needs at least two lines.';
  const debit = normalizeMoney(lines.reduce((sum, l) => sum.plus(l.debit), new Prisma.Decimal(0)));
  const credit = normalizeMoney(lines.reduce((sum, l) => sum.plus(l.credit), new Prisma.Decimal(0)));
  return debit.equals(credit) ? null : 'Debit and credit totals must balance exactly.';
}

const lineKey = (accountId: string, description: string, debit: Prisma.Decimal, credit: Prisma.Decimal) =>
  `${accountId.toLowerCase()}\u0000${description}\u0000${debit.toFixed(6)}\u0000${credit.toFixed(6)}`;

type JournalRow = NonNullable<Awaited<ReturnType<typeof lockJournal>>>;

/** Source MatchesJournalRequest: a replay must describe the same journal, evidence and multiset of lines. */
function matchesRequest(existing: JournalRow, existingLines: readonly { firmAccountId: string; description: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[],
  request: JournalDraftRequest, sourceKind: string, purpose: string): boolean {
  const evidence = request.evidence;
  if (existing.periodId !== request.periodId || existing.journalNumber !== request.journalNumber.trim() || existing.sourceKind !== sourceKind ||
      existing.sourceKey !== request.sourceKey.trim() || Number(existing.sourceRevision) !== request.sourceRevision ||
      existing.postingPurpose !== purpose || existing.currency.toUpperCase() !== request.currency.trim().toUpperCase() ||
      existingLines.length !== request.lines.length ||
      existing.supportingEvidenceFileName !== (evidence ? safeEvidenceFileName(evidence.fileName) : null) ||
      existing.supportingEvidenceContentType !== (evidence ? evidence.contentType.trim() : null) ||
      existing.supportingEvidenceSha256 !== (evidence ? sha256(evidence.content) : null))
    return false;
  const persisted = existingLines.map(l => lineKey(l.firmAccountId, l.description, l.debit, l.credit)).sort();
  const proposed = request.lines.map(l => lineKey(l.firmAccountId, l.description.trim(), l.debit, l.credit)).sort();
  return persisted.every((key, index) => key === proposed[index]);
}

async function approvedProfileCurrency(client: Tx | typeof db, firmId: string): Promise<string | null> {
  const profile = await client.firmFinanceProfile.findFirst({ where: { firmId, approved: true }, select: { functionalCurrency: true } });
  return profile ? profile.functionalCurrency.trim().toUpperCase() : null;
}

/** Source CreateFirmJournalDraftAsync: a DRAFT journal in an open period, idempotent by its source identity. */
export async function createFirmJournalDraft(actor: Actor, request: JournalDraftRequest): Promise<string> {
  try {
    return await db.$transaction(tx => createFirmJournalDraftIn(tx, actor, request));
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('ledger.duplicate', 'Journal or source identity is already used.');
    throw error;
  }
}

/**
 * The draft command inside a transaction the caller owns, as the source runs it inside the expense transaction. A
 * unique violation aborts that transaction; the outermost caller turns it into ledger.duplicate.
 */
export async function createFirmJournalDraftIn(tx: Tx, actor: Actor, request: JournalDraftRequest): Promise<string> {
  const validation = journalError(request);
  if (validation) throw refusal('ledger.invalid', validation);
  const periodId = lookupId(request.periodId);
  const period = await tx.firmPeriod.findFirst({ where: { firmId: actor.firmId, id: periodId }, select: { id: true } });
  if (!period) throw denied();
  await requireLedger(tx, actor, 'MANAGER');
  if ((await approvedProfileCurrency(tx, actor.firmId)) !== request.currency.trim().toUpperCase())
    throw refusal('gate.blocked', 'An approved finance profile in the journal currency is required.');
  const sourceKind = upper(request.sourceKind);
  const sourceKey = request.sourceKey.trim();
  const purpose = upper(request.postingPurpose);
  const journalNumber = request.journalNumber.trim();
  await lockFirm(tx, actor.firmId);
  const locked = await lockPeriod(tx, actor.firmId, periodId);
  if (!locked) throw denied();
  // Re-evaluate current grants after the firm and period locks, before replay or mutation.
  await requireLedger(tx, actor, 'MANAGER');
  if (locked.status !== PERIOD_OPEN) throw refusal('gate.blocked', 'A closed period cannot receive a journal draft.');
  const existingSource = await tx.firmJournal.findFirst({
    where: { firmId: actor.firmId, sourceKind, sourceKey, sourceRevision: BigInt(request.sourceRevision), postingPurpose: purpose },
    omit: { supportingEvidenceContent: true },
  });
  if (existingSource) {
    const existingLines = await tx.firmJournalLine.findMany({ where: { firmId: actor.firmId, journalId: existingSource.id } });
    if (matchesRequest(existingSource, existingLines, { ...request, periodId }, sourceKind, purpose) &&
        await matchesEndOfServiceBasis(tx, actor.firmId, existingSource.id, request.endOfServiceBasis ?? null)) return existingSource.id;
    throw refusal('idempotency.conflict', 'This journal source is already bound to a different saved journal.');
  }
  if (await tx.firmJournal.findFirst({ where: { firmId: actor.firmId, journalNumber }, select: { id: true } }))
    throw refusal('ledger.duplicate', 'Journal or source identity is already used.');
  const accountIds = [...new Set(request.lines.map(l => l.firmAccountId.toLowerCase()))];
  const accounts = new Map((await tx.firmAccount.findMany({ where: { firmId: actor.firmId, id: { in: accountIds } } })).map(a => [a.id, a]));
  if (accounts.size !== accountIds.length) throw refusal('scope.denied', 'A journal account is outside the firm scope.');
  if ([...accounts.values()].some(a => !a.postingAllowed)) throw refusal('gate.blocked', 'A journal uses an account that is not open for posting.');
  const accountOf = (line: JournalLineRequest) => accounts.get(line.firmAccountId.toLowerCase())!;
  if (purpose === 'PARTNER_DRAWING' &&
      (request.lines.some(l => l.debit.gt(0) && accountOf(l).accountType !== 'EQUITY') ||
       request.lines.some(l => l.credit.gt(0) && accountOf(l).accountType !== 'ASSET') ||
       !request.lines.some(l => l.debit.gt(0)) || !request.lines.some(l => l.credit.gt(0))))
    throw refusal('ledger.drawing-accounts-invalid', 'Partner drawings must debit equity accounts and credit asset accounts such as cash.');
  const treatment = purpose === END_OF_SERVICE_ACCRUAL_PURPOSE ? await requireEndOfServiceTreatment(tx, actor.firmId, request.lines) : null;
  const id = uuidv7();
  const now = new Date();
  const evidence = request.evidence;
  await tx.firmJournal.create({ data: {
    id, firmId: actor.firmId, periodId: locked.id, journalNumber, sourceKind, sourceKey, sourceRevision: BigInt(request.sourceRevision),
    postingPurpose: purpose, currency: request.currency.trim().toUpperCase(), createdByUserId: actor.userId, createdAt: now,
    ...(evidence ? {
      supportingEvidenceFileName: safeEvidenceFileName(evidence.fileName), supportingEvidenceContentType: evidence.contentType.trim(),
      supportingEvidenceContent: new Uint8Array(evidence.content), supportingEvidenceSha256: sha256(evidence.content),
      supportingEvidenceUploadedByUserId: actor.userId, supportingEvidenceUploadedAt: now,
    } : {}),
  } });
  await tx.firmJournalLine.createMany({ data: request.lines.map((line, index) => ({
    id: uuidv7(), firmId: actor.firmId, journalId: id, firmAccountId: line.firmAccountId.toLowerCase(), lineNumber: index + 1,
    description: line.description.trim(), debit: line.debit, credit: line.credit,
  })) });
  if (treatment) {
    // Source EndOfServiceAccrualFor: the entered basis, recorded once with the draft it explains.
    const basis = request.endOfServiceBasis!;
    await tx.firmEndOfServiceAccrual.create({ data: {
      id: uuidv7(), firmId: actor.firmId, journalId: id, treatmentId: treatment.id, periodId: locked.id,
      amount: normalizeMoney(request.lines.reduce((sum, l) => sum.plus(l.debit), new Prisma.Decimal(0))),
      method: basis.method.trim(), inputs: basis.inputs.trim(), calculationDate: new Date(`${basis.calculationDate}T00:00:00Z`),
      reason: basis.reason.trim(), createdByUserId: actor.userId, createdAt: now,
    } });
  }
  return id;
}

// ---------------------------------------------------------------------------------------------------------------------
// End-of-service gates (source LedgerService.EndOfService)

export const END_OF_SERVICE_RECORDED = 'RECORDED';
export const END_OF_SERVICE_CONFIRMED = 'CONFIRMED';
export const END_OF_SERVICE_UNCONFIRMED =
  'End-of-service accruals are blocked: the accounting treatment named by a qualified accountant must be recorded and confirmed by a Partner first.';

/** Source LatestEndOfServiceTreatmentAsync: the firm's highest treatment version, if any. */
export const latestEndOfServiceTreatment = (client: Tx | typeof db, firmId: string) =>
  client.firmEndOfServiceTreatment.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });

type TreatmentAccounts = { expenseAccountId: string; provisionAccountId: string };
/** Source UsesTreatmentAccounts: debits only on the confirmed expense account, credits only on the confirmed provision account. */
function usesTreatmentAccounts(treatment: TreatmentAccounts, lines: readonly { firmAccountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]) {
  const debits = lines.filter(l => l.debit.gt(0));
  const credits = lines.filter(l => l.credit.gt(0));
  return debits.length > 0 && credits.length > 0 &&
    debits.every(l => l.firmAccountId.toLowerCase() === treatment.expenseAccountId) &&
    credits.every(l => l.firmAccountId.toLowerCase() === treatment.provisionAccountId);
}

/** Source RequireEndOfServiceTreatmentAsync: fails closed unless the latest version is confirmed and the lines use its accounts. */
async function requireEndOfServiceTreatment(tx: Tx, firmId: string, lines: readonly JournalLineRequest[]) {
  const treatment = await latestEndOfServiceTreatment(tx, firmId);
  if (!treatment || treatment.status !== END_OF_SERVICE_CONFIRMED) throw refusal('gate.blocked', END_OF_SERVICE_UNCONFIRMED);
  if (!usesTreatmentAccounts(treatment, lines))
    throw refusal('ledger.end-of-service-accounts-invalid',
      'An end-of-service accrual debits only the confirmed expense account and credits only the confirmed provision account.');
  return treatment;
}

/** Source MatchesEndOfServiceBasisAsync: a replayed draft request matches only when its entered basis is the stored basis. */
async function matchesEndOfServiceBasis(tx: Tx, firmId: string, journalId: string, basis: EndOfServiceBasis | null): Promise<boolean> {
  const stored = await tx.firmEndOfServiceAccrual.findFirst({ where: { firmId, journalId } });
  if (!stored || !basis) return !stored && !basis;
  return stored.method === basis.method.trim() && stored.inputs === basis.inputs.trim() &&
    stored.calculationDate.toISOString().slice(0, 10) === basis.calculationDate && stored.reason === basis.reason.trim();
}

/**
 * Source EndOfServicePostingGateAsync, re-checked under the posting lock: the journal's basis exists, the treatment it
 * was prepared under is still the firm's confirmed treatment, and the lines still agree with the entered amount and the
 * confirmed accounts.
 */
async function endOfServicePostingGate(tx: Tx, firmId: string, journalId: string,
  lines: readonly { firmAccountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]): Promise<void> {
  const accrual = await tx.firmEndOfServiceAccrual.findFirst({ where: { firmId, journalId } });
  if (!accrual) throw refusal('gate.blocked', 'This accrual has no recorded calculation basis and cannot be posted.');
  const treatment = await latestEndOfServiceTreatment(tx, firmId);
  if (!treatment || treatment.status !== END_OF_SERVICE_CONFIRMED) throw refusal('gate.blocked', END_OF_SERVICE_UNCONFIRMED);
  if (treatment.id !== accrual.treatmentId)
    throw refusal('gate.blocked', 'The accounting treatment changed after this accrual was prepared; prepare a new accrual under the current treatment.');
  if (!usesTreatmentAccounts(treatment, lines) ||
      !normalizeMoney(lines.reduce((sum, l) => sum.plus(l.debit), new Prisma.Decimal(0))).equals(accrual.amount))
    throw refusal('gate.blocked', 'The accrual journal no longer agrees with its recorded basis.');
}

const EXPENSE_STATUS_FOR_JOURNAL: Record<string, string> = {
  [JOURNAL_DRAFT]: 'DRAFT', [JOURNAL_REVIEW_REQUIRED]: 'SUBMITTED', [JOURNAL_APPROVED]: 'APPROVED', [JOURNAL_POSTED]: 'POSTED',
};
type ExpenseBinding = { id: string; expenseDate: Date; status: string; currency: string; expenseAccountId: string; paymentAccountId: string;
  amount: Prisma.Decimal; preparedByUserId: string; reviewedByUserId: string | null; reviewedAt: Date | null; postingId: string | null };
type PeriodRow = NonNullable<Awaited<ReturnType<typeof lockPeriod>>>;

/**
 * Source ResolveExpenseJournalAsync. Without an expense, a journal that is an EXPENSE source or that an expense links
 * moves only through the firm expense workflow. With one, the locked journal must be that expense's only journal, in
 * the matching state, period and currency, with exactly its two lines, and, once approved, approved by the expense's
 * independent reviewer.
 */
async function resolveExpenseJournal(tx: Tx, journal: JournalRow, period: PeriodRow, expenseId: string | null): Promise<ExpenseBinding | null> {
  const links: ExpenseBinding[] = await tx.firmExpense.findMany({
    where: { firmId: journal.firmId, journalId: journal.id }, take: 2,
    select: { id: true, expenseDate: true, status: true, currency: true, expenseAccountId: true, paymentAccountId: true, amount: true,
      preparedByUserId: true, reviewedByUserId: true, reviewedAt: true, postingId: true },
  });
  if (expenseId === null) {
    if (journal.sourceKind.toUpperCase() === 'EXPENSE' || links.length > 0)
      throw refusal('protected-state.denied', 'Use the firm expense workflow for this journal.');
    return null;
  }
  const binding = links.length === 1 ? links[0]! : null;
  if (!binding || binding.id !== expenseId || binding.status !== EXPENSE_STATUS_FOR_JOURNAL[journal.status] ||
      journal.sourceKind !== 'EXPENSE' || journal.sourceKey !== binding.id || journal.sourceRevision !== 1n ||
      journal.periodId !== period.id || journal.currency !== binding.currency ||
      binding.expenseDate.toISOString().slice(0, 7) !== period.periodCode)
    throw refusal('protected-state.denied', 'The journal does not match the retained expense source and state.');
  if ((binding.status === 'APPROVED' || binding.status === 'POSTED') &&
      (binding.reviewedByUserId === null || binding.reviewedByUserId === binding.preparedByUserId ||
       binding.reviewedByUserId === journal.createdByUserId || binding.reviewedByUserId !== journal.approvedByUserId ||
       binding.reviewedAt === null || journal.approvedAt === null))
    throw refusal('protected-state.denied', 'The journal does not match the independent expense review.');
  const lines = await tx.firmJournalLine.findMany({ where: { firmId: journal.firmId, journalId: journal.id }, take: 3 });
  if (lines.length !== 2 ||
      !lines.some(l => l.firmAccountId === binding.expenseAccountId && l.debit.equals(binding.amount) && l.credit.isZero()) ||
      !lines.some(l => l.firmAccountId === binding.paymentAccountId && l.debit.isZero() && l.credit.equals(binding.amount)))
    throw refusal('protected-state.denied', 'The journal lines do not match the retained expense.');
  return binding;
}

type TransitionRule = { expected: readonly string[]; next: string; role: 'MANAGER' | 'REVIEWER'; forbidPreparer: boolean; validateBalanced: boolean };
const SUBMIT: TransitionRule = { expected: [JOURNAL_DRAFT], next: JOURNAL_REVIEW_REQUIRED, role: 'MANAGER', forbidPreparer: false, validateBalanced: true };
const APPROVE: TransitionRule = { expected: [JOURNAL_REVIEW_REQUIRED], next: JOURNAL_APPROVED, role: 'REVIEWER', forbidPreparer: true, validateBalanced: true };
const CANCEL: TransitionRule = { expected: [JOURNAL_REVIEW_REQUIRED, JOURNAL_APPROVED], next: JOURNAL_CANCELLED, role: 'REVIEWER', forbidPreparer: false, validateBalanced: false };

/** Source TransitionJournalAsync, inside the caller's transaction. */
async function transitionJournalIn(tx: Tx, actor: Actor, journalIdInput: string, rule: TransitionRule, expenseId: string | null): Promise<void> {
  const journalId = lookupId(journalIdInput);
  const journal = await tx.firmJournal.findFirst({ where: { firmId: actor.firmId, id: journalId }, select: { periodId: true } });
  if (!journal) throw denied();
  await requireLedger(tx, actor, rule.role);
  await lockFirm(tx, actor.firmId);
  const period = await lockPeriod(tx, actor.firmId, journal.periodId);
  const locked = await lockJournal(tx, actor.firmId, journalId);
  if (!period || !locked) throw denied();
  // Re-evaluate current grants after all mutation locks, including replay.
  await requireLedger(tx, actor, rule.role);
  const binding = await resolveExpenseJournal(tx, locked, period, expenseId);
  if (locked.status === rule.next && binding === null) return;
  if (period.status !== PERIOD_OPEN || !rule.expected.includes(locked.status))
    throw refusal('protected-state.denied', 'The journal or period is not in the required state.');
  if (rule.forbidPreparer && locked.createdByUserId === actor.userId)
    throw refusal('protected-state.denied', 'Journal preparers cannot approve their own journal.');
  if (rule.validateBalanced) {
    const balance = balanceError(await tx.firmJournalLine.findMany({ where: { firmId: actor.firmId, journalId } }));
    if (balance) throw refusal('ledger.unbalanced', balance);
  }
  const changed = await tx.firmJournal.updateMany({
    where: { firmId: actor.firmId, id: journalId, status: { in: [...rule.expected] } },
    data: rule.next === JOURNAL_APPROVED ? { status: rule.next, approvedByUserId: actor.userId, approvedAt: new Date() } : { status: rule.next },
  });
  if (changed.count !== 1) throw refusal('ledger.conflict', 'The journal state changed; reload the journal.');
}

/** Source SubmitFirmJournalAsync: a finance manager sends a balanced draft for review. */
export const submitFirmJournal = (actor: Actor, journalId: string) =>
  db.$transaction(tx => transitionJournalIn(tx, actor, journalId, SUBMIT, null));

/** Source ApproveFirmJournalAsync: a finance reviewer other than the preparer approves a balanced journal. */
export const approveFirmJournal = (actor: Actor, journalId: string) =>
  db.$transaction(tx => transitionJournalIn(tx, actor, journalId, APPROVE, null));

/** Source SubmitExpenseJournalAsync, ApproveExpenseJournalAsync and CancelExpenseJournalAsync: only inside the expense transaction. */
export const submitExpenseJournalIn = (tx: Tx, actor: Actor, expenseId: string, journalId: string) =>
  transitionJournalIn(tx, actor, journalId, SUBMIT, expenseId);
export const approveExpenseJournalIn = (tx: Tx, actor: Actor, expenseId: string, journalId: string) =>
  transitionJournalIn(tx, actor, journalId, APPROVE, expenseId);
export const cancelExpenseJournalIn = (tx: Tx, actor: Actor, expenseId: string, journalId: string) =>
  transitionJournalIn(tx, actor, journalId, CANCEL, expenseId);

const sourceRequestKey = (journal: Pick<JournalRow, 'sourceKind' | 'sourceKey' | 'sourceRevision' | 'postingPurpose'>) =>
  `${journal.sourceKind}:${journal.sourceKey}:${journal.sourceRevision}:${journal.postingPurpose}`;

/** Source PostFirmJournalAsync: copies an approved, balanced journal into an immutable posting; replays return it. */
export async function postFirmJournal(actor: Actor, journalIdInput: string): Promise<string> {
  try {
    return await db.$transaction(tx => postJournalIn(tx, actor, journalIdInput, null));
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('ledger.conflict', 'The posting identity changed; reload the journal.');
    throw error;
  }
}

/** Source PostExpenseJournalAsync: only inside the expense transaction. */
export const postExpenseJournalIn = (tx: Tx, actor: Actor, expenseId: string, journalId: string) =>
  postJournalIn(tx, actor, journalId, expenseId);

/** Source PostJournalAsync, inside the caller's transaction. */
async function postJournalIn(tx: Tx, actor: Actor, journalIdInput: string, expenseId: string | null): Promise<string> {
  const journalId = lookupId(journalIdInput);
  const journal = await tx.firmJournal.findFirst({ where: { firmId: actor.firmId, id: journalId }, select: { periodId: true } });
  if (!journal) throw denied();
  await requireLedger(tx, actor, 'MANAGER');
  await lockFirm(tx, actor.firmId);
  const period = await lockPeriod(tx, actor.firmId, journal.periodId);
  const locked = await lockJournal(tx, actor.firmId, journalId);
  if (!period || !locked) throw denied();
  // Re-evaluate current grants after all mutation locks, including replay.
  await requireLedger(tx, actor, 'MANAGER');
  const binding = await resolveExpenseJournal(tx, locked, period, expenseId);
  const source = { firmId: actor.firmId, sourceKind: locked.sourceKind, sourceKey: locked.sourceKey, sourceRevision: locked.sourceRevision, postingPurpose: locked.postingPurpose };
  if (locked.status === JOURNAL_POSTED) {
    const existing = await tx.firmPosting.findFirst({ where: { firmId: actor.firmId, journalId }, select: { id: true, periodId: true, currency: true } });
    if (!existing || (binding !== null && (binding.postingId !== existing.id || existing.periodId !== period.id || existing.currency !== locked.currency ||
        !(await tx.ledgerSourceLink.findFirst({ where: { ...source, postingId: existing.id }, select: { id: true } })))))
      throw refusal('protected-state.denied', 'The retained posting does not match the journal source.');
    return existing.id;
  }
  if (period.status !== PERIOD_OPEN) throw refusal('gate.blocked', 'The fiscal period is closed.');
  if (locked.status !== JOURNAL_APPROVED) throw refusal('protected-state.denied', 'Only an approved journal can be posted.');
  if ((await approvedProfileCurrency(tx, actor.firmId)) !== locked.currency.toUpperCase())
    throw refusal('gate.blocked', 'An approved finance profile in the journal currency is required.');
  const lines = await tx.firmJournalLine.findMany({ where: { firmId: actor.firmId, journalId }, orderBy: { lineNumber: 'asc' } });
  const balance = balanceError(lines);
  if (balance) throw refusal('ledger.unbalanced', balance);
  if (locked.postingPurpose === END_OF_SERVICE_ACCRUAL_PURPOSE) await endOfServicePostingGate(tx, actor.firmId, journalId, lines);
  if (await tx.ledgerSourceLink.findFirst({ where: source, select: { id: true } }))
    throw refusal('ledger.duplicate', 'The source identity already has a posting.');
  const postingId = uuidv7();
  const postedAt = new Date();
  await tx.firmPosting.create({ data: { id: postingId, firmId: actor.firmId, periodId: period.id, journalId, currency: locked.currency, postedByUserId: actor.userId, postedAt } });
  await tx.firmPostingLine.createMany({ data: lines.map((line, index) => ({
    id: uuidv7(), firmId: actor.firmId, postingId, firmAccountId: line.firmAccountId, lineNumber: index + 1, debit: line.debit, credit: line.credit,
  })) });
  await tx.ledgerSourceLink.create({ data: { id: uuidv7(), ...source, postingId, createdAt: postedAt } });
  const requestKey = sourceRequestKey(locked);
  await tx.ledgerPostingReceipt.create({ data: { id: uuidv7(), firmId: actor.firmId, postingId, requestKey, requestDigest: sha256(requestKey), createdAt: postedAt } });
  const updated = await tx.firmJournal.updateMany({ where: { firmId: actor.firmId, id: journalId, status: JOURNAL_APPROVED }, data: { status: JOURNAL_POSTED, postedAt } });
  if (updated.count !== 1) throw refusal('ledger.conflict', 'The journal state changed; reload the journal.');
  return postingId;
}

/** Source ReverseFirmPostingAsync: a reviewer posts the mirror of a posting into an open period, once per posting. */
export async function reverseFirmPosting(actor: Actor, postingIdInput: string, periodIdInput: string, reason: string): Promise<string> {
  if (!reason.trim()) throw refusal('ledger.invalid', 'A reversal reason is required.');
  const postingId = lookupId(postingIdInput);
  const periodId = lookupId(periodIdInput);
  const original = await db.firmPosting.findFirst({ where: { firmId: actor.firmId, id: postingId } });
  const period = await db.firmPeriod.findFirst({ where: { firmId: actor.firmId, id: periodId }, select: { id: true } });
  if (!original || !period) throw denied();
  await requireLedger(db, actor, 'REVIEWER');
  try {
    return await db.$transaction(async tx => {
      await lockFirm(tx, actor.firmId);
      const locked = await lockPeriod(tx, actor.firmId, periodId);
      await requireLedger(tx, actor, 'REVIEWER');
      if (!locked || locked.status !== PERIOD_OPEN) throw refusal('gate.blocked', 'A reversal requires an open period.');
      const sourceKey = original.id;
      const existing = await tx.ledgerSourceLink.findFirst({ where: { firmId: actor.firmId, sourceKind: 'REVERSAL', sourceKey, postingPurpose: 'REVERSAL' } });
      if (existing) return existing.postingId;
      const originalLines = await tx.firmPostingLine.findMany({ where: { firmId: actor.firmId, postingId: original.id }, orderBy: { lineNumber: 'asc' } });
      const now = new Date();
      const journalId = uuidv7();
      await tx.firmJournal.create({ data: {
        id: journalId, firmId: actor.firmId, periodId: locked.id, journalNumber: `REV-${original.id.replaceAll('-', '')}`,
        sourceKind: 'REVERSAL', sourceKey, sourceRevision: 1n, postingPurpose: 'REVERSAL', currency: original.currency,
        status: JOURNAL_POSTED, createdByUserId: actor.userId, approvedByUserId: actor.userId, approvedAt: now, postedAt: now, createdAt: now,
      } });
      await tx.firmJournalLine.createMany({ data: originalLines.map((line, index) => ({
        id: uuidv7(), firmId: actor.firmId, journalId, firmAccountId: line.firmAccountId, lineNumber: index + 1,
        description: reason.trim(), debit: line.credit, credit: line.debit,
      })) });
      const reversalId = uuidv7();
      await tx.firmPosting.create({ data: {
        id: reversalId, firmId: actor.firmId, periodId: locked.id, journalId, currency: original.currency, postedByUserId: actor.userId,
        reversalOfPostingId: original.id, postedAt: now,
      } });
      await tx.firmPostingLine.createMany({ data: originalLines.map((line, index) => ({
        id: uuidv7(), firmId: actor.firmId, postingId: reversalId, firmAccountId: line.firmAccountId, lineNumber: index + 1, debit: line.credit, credit: line.debit,
      })) });
      await tx.ledgerSourceLink.create({ data: {
        id: uuidv7(), firmId: actor.firmId, postingId: reversalId, sourceKind: 'REVERSAL', sourceKey, sourceRevision: 1n, postingPurpose: 'REVERSAL', createdAt: now,
      } });
      const requestKey = `REVERSAL:${sourceKey}`;
      await tx.ledgerPostingReceipt.create({ data: { id: uuidv7(), firmId: actor.firmId, postingId: reversalId, requestKey, requestDigest: sha256(requestKey), createdAt: now } });
      return reversalId;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('ledger.conflict', 'The reversal identity changed; reload the posting.');
    throw error;
  }
}

/** Source CloseFiscalPeriodAsync: a reviewer closes an open period once every journal in it is posted or cancelled. */
export async function closeFirmPeriod(actor: Actor, periodIdInput: string, reason: string): Promise<void> {
  if (!reason.trim()) throw refusal('ledger.invalid', 'A close reason is required.');
  await requireLedger(db, actor, 'REVIEWER');
  const periodId = lookupId(periodIdInput);
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const period = await lockPeriod(tx, actor.firmId, periodId);
    if (!period) throw denied();
    await requireLedger(tx, actor, 'REVIEWER');
    if (period.status === PERIOD_CLOSED) return;
    if (period.status !== PERIOD_OPEN) throw refusal('protected-state.denied', 'Only an open period can be closed.');
    if (await tx.firmJournal.findFirst({ where: { firmId: actor.firmId, periodId, status: { notIn: [JOURNAL_POSTED, JOURNAL_CANCELLED] } }, select: { id: true } }))
      throw refusal('gate.blocked', 'All journals must be posted or cancelled before period close.');
    const now = new Date();
    const updated = await tx.firmPeriod.updateMany({ where: { firmId: actor.firmId, id: periodId, status: PERIOD_OPEN }, data: { status: PERIOD_CLOSED, revision: { increment: 1 }, closedAt: now } });
    if (updated.count !== 1) throw refusal('ledger.conflict', 'The fiscal period state changed; reload the period.');
    await tx.periodCloseDecision.create({ data: { id: uuidv7(), firmId: actor.firmId, periodId, decisionKind: 'CLOSE', reason: reason.trim(), decidedByUserId: actor.userId, decidedAt: now } });
  });
}

/** Source RequestPeriodReopenAsync: a finance manager reopens a closed period with a recorded reason. */
export async function reopenFirmPeriod(actor: Actor, periodIdInput: string, reason: string): Promise<void> {
  if (!reason.trim()) throw refusal('ledger.invalid', 'A reopen reason is required.');
  await requireLedger(db, actor, 'MANAGER');
  const periodId = lookupId(periodIdInput);
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const period = await lockPeriod(tx, actor.firmId, periodId);
    if (!period) throw denied();
    await requireLedger(tx, actor, 'MANAGER');
    if (period.status === PERIOD_OPEN) return;
    if (period.status !== PERIOD_CLOSED) throw refusal('protected-state.denied', 'Only a closed period can be reopened.');
    const now = new Date();
    const updated = await tx.firmPeriod.updateMany({ where: { firmId: actor.firmId, id: periodId, status: PERIOD_CLOSED }, data: { status: PERIOD_OPEN, revision: { increment: 1 }, closedAt: null } });
    if (updated.count !== 1) throw refusal('ledger.conflict', 'The fiscal period state changed; reload the period.');
    await tx.periodCloseDecision.create({ data: { id: uuidv7(), firmId: actor.firmId, periodId, decisionKind: 'REOPEN', reason: reason.trim(), decidedByUserId: actor.userId, decidedAt: now } });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Reads

const iso = (value: Date | null) => value ? value.toISOString() : null;

/** Source FirmFinanceQuery.GetAsync: the firm ledger workspace for a firm-wide finance manager or reviewer. */
export async function firmFinanceWorkspace(actor: Actor) {
  await requireLedger(db, actor, 'BILLING');
  return db.$transaction(async tx => {
    const firmId = actor.firmId;
    const [periods, accounts, postings, journals] = await Promise.all([
      tx.firmPeriod.findMany({ where: { firmId }, orderBy: { periodCode: 'desc' } }),
      tx.firmAccount.findMany({ where: { firmId }, orderBy: { code: 'asc' } }),
      tx.firmPosting.findMany({ where: { firmId }, orderBy: [{ postedAt: 'desc' }, { id: 'desc' }], take: 25 }),
      tx.firmJournal.findMany({ where: { firmId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50, omit: { supportingEvidenceContent: true } }),
    ]);
    const lines = journals.length === 0 ? [] : await tx.firmJournalLine.findMany({
      where: { firmId, journalId: { in: journals.map(j => j.id) } }, orderBy: [{ journalId: 'asc' }, { lineNumber: 'asc' }],
    });
    // Re-evaluate authority after the reads, as the source does, and derive the actions from that answer.
    await requireLedger(tx, actor, 'BILLING');
    const manager = await financeAuthority(actor, 'MANAGER', null, tx);
    const reviewer = await financeAuthority(actor, 'REVIEWER', null, tx);
    const accountById = new Map(accounts.map(a => [a.id, a]));
    const periodCode = new Map(periods.map(p => [p.id, p.periodCode]));
    return {
      canCreateSetup: manager, canClosePeriod: reviewer, canReviewJournals: reviewer, canPostJournals: manager, canCreateJournals: manager,
      canReversePostings: reviewer, canReopenPeriod: manager, accessMode: 'OPERATIONAL', accessReason: null,
      periods: periods.map(p => ({ id: p.id, periodCode: p.periodCode, status: p.status, revision: Number(p.revision), closedAt: iso(p.closedAt) })),
      accounts: accounts.map(a => ({ id: a.id, code: a.code, name: a.name, accountType: a.accountType, normalSide: a.normalSide, postingAllowed: a.postingAllowed })),
      postings: postings.map(p => ({ id: p.id, periodId: p.periodId, journalId: p.journalId, postedAt: p.postedAt.toISOString(), currency: p.currency, postedByUserId: p.postedByUserId, reversalOfPostingId: p.reversalOfPostingId })),
      journals: journals.filter(j => periodCode.has(j.periodId)).map(j => ({
        id: j.id, periodId: j.periodId, periodCode: periodCode.get(j.periodId)!, journalNumber: j.journalNumber, sourceKind: j.sourceKind, sourceKey: j.sourceKey,
        sourceRevision: Number(j.sourceRevision), postingPurpose: j.postingPurpose, currency: j.currency, status: j.status, createdByUserId: j.createdByUserId,
        approvedByUserId: j.approvedByUserId, supportingEvidenceFileName: j.supportingEvidenceFileName, supportingEvidenceSha256: j.supportingEvidenceSha256,
        createdAt: j.createdAt.toISOString(), approvedAt: iso(j.approvedAt), postedAt: iso(j.postedAt),
        lines: lines.filter(l => l.journalId === j.id && accountById.has(l.firmAccountId)).map(l => {
          const account = accountById.get(l.firmAccountId)!;
          return { firmAccountId: l.firmAccountId, accountCode: account.code, accountName: account.name, description: l.description, debit: l.debit.toFixed(6), credit: l.credit.toFixed(6) };
        }),
      })),
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

/** Source GetJournalEvidenceAsync: the retained supporting document, only while its stored hash still matches. */
export async function firmJournalEvidence(actor: Actor, journalIdInput: string): Promise<{ fileName: string; sha256: string; content: Buffer }> {
  if (!(await financeAuthority(actor, 'BILLING', null))) throw denied();
  const journal = await db.firmJournal.findFirst({
    where: { firmId: actor.firmId, id: lookupId(journalIdInput) },
    select: { supportingEvidenceFileName: true, supportingEvidenceContent: true, supportingEvidenceSha256: true },
  });
  const content = journal?.supportingEvidenceContent ? Buffer.from(journal.supportingEvidenceContent) : null;
  if (!journal?.supportingEvidenceFileName || !content || content.length === 0 || journal.supportingEvidenceSha256?.length !== 64 ||
      sha256(content) !== journal.supportingEvidenceSha256)
    throw refusal('scope.denied', 'The supporting document is unavailable.');
  if (!(await financeAuthority(actor, 'BILLING', null))) throw denied();
  return { fileName: journal.supportingEvidenceFileName, sha256: journal.supportingEvidenceSha256, content };
}

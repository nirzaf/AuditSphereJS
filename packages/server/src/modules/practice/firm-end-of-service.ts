import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { denied, financeAuthority, isUniqueViolation, lockFirm, refusal } from './billing.js';
import { END_OF_SERVICE_ACCRUAL_PURPOSE, END_OF_SERVICE_CONFIRMED, END_OF_SERVICE_RECORDED, END_OF_SERVICE_UNCONFIRMED, MAX_JOURNAL_EVIDENCE_BYTES, PERIOD_OPEN, createFirmJournalDraft, latestEndOfServiceTreatment, type JournalEvidence } from './firm-ledger.js';
import { uuidv7 } from '../../platform/uuid.js';

/**
 * End-of-service provision (source LedgerService.EndOfService and EndOfServiceWorkspaceQuery, docs/parity D-P27). A
 * finance manager records the accounting treatment a qualified accountant named, with the provision (credit liability)
 * and expense (debit expense) accounts; a firm Partner other than the recorder confirms it. Under the confirmed latest
 * version a finance manager prepares each monthly accrual as a two-line draft journal for an amount and basis a person
 * entered; the platform computes nothing. The journal then moves through the ordinary firm ledger maker and checker, and
 * is refused at draft and again at posting unless it still agrees with the confirmed treatment and its recorded basis.
 */
type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lookupId = (value: string) => GUID.test(value) ? value.toLowerCase() : EMPTY_GUID;
const READ_DENIED = 'The end-of-service provision requires a firm-wide finance or Partner assignment.';

export type EndOfServiceTreatmentRequest = {
  measurementTreatment: string; accountantName: string; accountantCredential: string;
  provisionAccountId: string; expenseAccountId: string; expectedVersion: number | null;
};

export type EndOfServiceAccrualRequest = {
  periodId: string; requestId: string; amount: Prisma.Decimal; calculationDate: string;
  method: string; inputs: string; reason: string; evidence: JournalEvidence | null;
};

const manager = (actor: Actor, client: Tx | typeof db = db) => financeAuthority(actor, 'MANAGER', null, client);
const partner = (actor: Actor, client: Tx | typeof db = db) => firmPartnerAuthority(actor, true, new Date(), client);
async function canRead(actor: Actor, client: Tx | typeof db = db): Promise<boolean> {
  return await financeAuthority(actor, 'BILLING', null, client) || await partner(actor, client);
}

/** Source RecordEndOfServiceTreatmentAsync: finance records the treatment; it governs nothing until a Partner confirms it. */
export async function recordEndOfServiceTreatment(actor: Actor, request: EndOfServiceTreatmentRequest): Promise<string> {
  const text = request.measurementTreatment.trim();
  const name = request.accountantName.trim();
  const credential = request.accountantCredential.trim();
  if (text.length < 20 || text.length > 4000)
    throw refusal('ledger.invalid', 'State the measurement basis and the standard it follows in 20 to 4000 characters.');
  if (name.length < 2 || name.length > 200 || credential.length < 2 || credential.length > 300)
    throw refusal('ledger.invalid', 'Name the qualified accountant and their qualification or membership reference.');
  const provisionId = lookupId(request.provisionAccountId);
  const expenseId = lookupId(request.expenseAccountId);
  if (request.provisionAccountId.toLowerCase() === request.expenseAccountId.toLowerCase())
    throw refusal('ledger.invalid', 'The provision and expense accounts must differ.');
  if (!(await manager(actor))) throw denied();
  try {
    return await db.$transaction(async tx => {
      await lockFirm(tx, actor.firmId);
      // Re-evaluate current grants under the firm lock, before replay or mutation.
      if (!(await manager(actor, tx))) throw denied();
      const accounts = new Map((await tx.firmAccount.findMany({ where: { firmId: actor.firmId, id: { in: [provisionId, expenseId] } } })).map(a => [a.id, a]));
      const provision = accounts.get(provisionId);
      const expense = accounts.get(expenseId);
      if (!provision || !expense) throw refusal('scope.denied', 'An account is outside the firm scope.');
      if (provision.accountType !== 'LIABILITY' || provision.normalSide !== 'CREDIT' || !provision.postingAllowed)
        throw refusal('ledger.end-of-service-accounts-invalid', 'The provision account must be a credit-normal liability account that is open for posting.');
      if (expense.accountType !== 'EXPENSE' || expense.normalSide !== 'DEBIT' || !expense.postingAllowed)
        throw refusal('ledger.end-of-service-accounts-invalid', 'The expense account must be a debit-normal expense account that is open for posting.');
      const latest = await latestEndOfServiceTreatment(tx, actor.firmId);
      const latestVersion = latest ? Number(latest.version) : 0;
      if (request.expectedVersion !== null && request.expectedVersion !== latestVersion)
        throw refusal('revision.stale', 'The recorded treatment changed; review the current version.');
      // An unchanged treatment is idempotent.
      if (latest && latest.measurementTreatment === text && latest.accountantName === name && latest.accountantCredential === credential &&
          latest.provisionAccountId === provision.id && latest.expenseAccountId === expense.id)
        return latest.id;
      const id = uuidv7();
      await tx.firmEndOfServiceTreatment.create({ data: {
        id, firmId: actor.firmId, version: BigInt(latestVersion + 1), measurementTreatment: text, accountantName: name,
        accountantCredential: credential, provisionAccountId: provision.id, expenseAccountId: expense.id,
        status: END_OF_SERVICE_RECORDED, recordedByUserId: actor.userId, recordedAt: new Date(),
      } });
      return id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('ledger.conflict', 'The recorded treatment changed; reload and retry.');
    throw error;
  }
}

/** Source ConfirmEndOfServiceTreatmentAsync: a firm Partner, never the recorder, confirms the latest version with a note. */
export async function confirmEndOfServiceTreatment(actor: Actor, treatmentIdInput: string, noteInput: string): Promise<void> {
  const note = noteInput.trim();
  if (note.length < 5 || note.length > 1000) throw refusal('ledger.invalid', 'Record a confirmation note of 5 to 1000 characters.');
  if (!(await partner(actor))) throw denied();
  const treatmentId = lookupId(treatmentIdInput);
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    if (!(await partner(actor, tx))) throw denied();
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "FirmEndOfServiceTreatment" WHERE id = ${treatmentId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    const treatment = rows.length === 1 ? await tx.firmEndOfServiceTreatment.findFirst({ where: { firmId: actor.firmId, id: treatmentId } }) : null;
    if (!treatment) throw denied();
    if (treatment.status === END_OF_SERVICE_CONFIRMED) {
      if (treatment.confirmedByUserId === actor.userId) return;
      throw refusal('protected-state.denied', 'This treatment version is already confirmed.');
    }
    const latest = await latestEndOfServiceTreatment(tx, actor.firmId);
    if (!latest || latest.id !== treatment.id)
      throw refusal('revision.stale', 'A newer treatment version was recorded; review the current version.');
    if (treatment.recordedByUserId === actor.userId)
      throw refusal('protected-state.denied', 'The person who recorded the treatment cannot confirm it.');
    const changed = await tx.firmEndOfServiceTreatment.updateMany({
      where: { firmId: actor.firmId, id: treatment.id, status: END_OF_SERVICE_RECORDED },
      data: { status: END_OF_SERVICE_CONFIRMED, confirmedByUserId: actor.userId, confirmedAt: new Date(), confirmationNote: note },
    });
    if (changed.count !== 1) throw refusal('ledger.conflict', 'The recorded treatment changed; reload and retry.');
  });
}

/**
 * Source CreateEndOfServiceAccrualDraftAsync: the accrual as a two-line draft journal (expense debit, provision credit)
 * for the entered amount, with its basis. The request identity makes a retry return the same draft; submit, review and
 * post use the ordinary firm ledger path.
 */
export async function createEndOfServiceAccrualDraft(actor: Actor, request: EndOfServiceAccrualRequest): Promise<string> {
  if (!GUID.test(request.requestId) || request.requestId === EMPTY_GUID)
    throw refusal('ledger.invalid', 'An accrual request identity is required.');
  if (!request.amount.gt(0) || !request.amount.toDecimalPlaces(2).equals(request.amount))
    throw refusal('ledger.invalid', 'Enter the accrual as a positive amount with at most two decimal places.');
  if (!(await manager(actor))) throw denied();
  const period = await db.firmPeriod.findFirst({ where: { firmId: actor.firmId, id: lookupId(request.periodId) } });
  if (!period) throw denied();
  const treatment = await latestEndOfServiceTreatment(db, actor.firmId);
  if (!treatment || treatment.status !== END_OF_SERVICE_CONFIRMED) throw refusal('gate.blocked', END_OF_SERVICE_UNCONFIRMED);
  const profile = await db.firmFinanceProfile.findFirst({ where: { firmId: actor.firmId, approved: true }, select: { functionalCurrency: true } });
  if (!profile) throw refusal('gate.blocked', 'An approved finance profile is required before an accrual can be prepared.');
  const requestId = request.requestId.toLowerCase();
  const description = `End-of-service accrual ${period.periodCode}`;
  return createFirmJournalDraft(actor, {
    periodId: period.id, journalNumber: `EOS-${period.periodCode}-${requestId.replaceAll('-', '')}`, sourceKind: 'MANUAL',
    sourceKey: `END-OF-SERVICE:${requestId}`, sourceRevision: 1, postingPurpose: END_OF_SERVICE_ACCRUAL_PURPOSE,
    currency: profile.functionalCurrency,
    lines: [
      { firmAccountId: treatment.expenseAccountId, description, debit: request.amount, credit: new Prisma.Decimal(0) },
      { firmAccountId: treatment.provisionAccountId, description, debit: new Prisma.Decimal(0), credit: request.amount },
    ],
    evidence: request.evidence,
    endOfServiceBasis: { method: request.method, inputs: request.inputs, calculationDate: request.calculationDate, reason: request.reason },
  });
}

const iso = (value: Date | null) => value ? value.toISOString() : null;

/** Source EndOfServiceWorkspaceQuery.GetAsync: the treatment, accruals and what the reader may do, for finance or a Partner. */
export async function endOfServiceWorkspace(actor: Actor) {
  if (!(await canRead(actor))) throw refusal('scope.denied', READ_DENIED);
  return db.$transaction(async tx => {
    const firmId = actor.firmId;
    const isManager = await manager(actor, tx);
    const isPartner = await partner(actor, tx);
    const [accounts, treatment, profile, openPeriods, rows] = await Promise.all([
      tx.firmAccount.findMany({ where: { firmId }, orderBy: { code: 'asc' } }),
      latestEndOfServiceTreatment(tx, firmId),
      tx.firmFinanceProfile.findFirst({ where: { firmId, approved: true }, select: { functionalCurrency: true } }),
      tx.firmPeriod.findMany({ where: { firmId, status: PERIOD_OPEN }, orderBy: { periodCode: 'desc' }, take: 60, select: { id: true, periodCode: true } }),
      tx.firmEndOfServiceAccrual.findMany({ where: { firmId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100 }),
    ]);
    const [journals, periods, versions] = rows.length === 0 ? [[], [], []] : await Promise.all([
      tx.firmJournal.findMany({ where: { firmId, id: { in: rows.map(r => r.journalId) } }, select: { id: true, journalNumber: true, currency: true, status: true } }),
      tx.firmPeriod.findMany({ where: { firmId, id: { in: [...new Set(rows.map(r => r.periodId))] } }, select: { id: true, periodCode: true } }),
      tx.firmEndOfServiceTreatment.findMany({ where: { firmId, id: { in: [...new Set(rows.map(r => r.treatmentId))] } }, select: { id: true, version: true } }),
    ]);
    const userIds = [...new Set([
      ...rows.map(r => r.createdByUserId),
      ...(treatment ? [treatment.recordedByUserId, ...(treatment.confirmedByUserId ? [treatment.confirmedByUserId] : [])] : []),
    ])];
    const users = userIds.length === 0 ? [] : await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, displayName: true, email: true } });
    const names = new Map(users.map(u => [u.id, u.displayName ?? u.email]));
    const name = (userId: string) => names.get(userId) || 'User unavailable';
    const accountById = new Map(accounts.map(a => [a.id, a]));
    const label = (accountId: string) => {
      const account = accountById.get(accountId);
      return account ? `${account.code} · ${account.name}` : 'Account unavailable';
    };
    // Keep the six posted decimal places when netting larger account totals.
    let balance = Decimal6.zero();
    if (treatment) {
      const totals = await tx.firmPostingLine.aggregate({ where: { firmId, firmAccountId: treatment.provisionAccountId }, _sum: { debit: true, credit: true } });
      const credit = Decimal6.from(totals._sum.credit?.toFixed(6) ?? '0');
      const debit = Decimal6.from(totals._sum.debit?.toFixed(6) ?? '0');
      balance = credit.subtract(debit);
    }
    const confirmed = treatment?.status === END_OF_SERVICE_CONFIRMED;
    const blocked = !confirmed ? END_OF_SERVICE_UNCONFIRMED
      : !profile ? 'An approved finance profile is required before an accrual can be prepared.'
      : openPeriods.length === 0 ? 'Open a firm period before preparing an accrual.'
      : null;
    // Authority is re-read after the data so a grant revoked mid-request cannot return protected content.
    if (!(await canRead(actor, tx))) throw refusal('scope.denied', READ_DENIED);
    const journalById = new Map(journals.map(j => [j.id, j]));
    const periodCode = new Map(periods.map(p => [p.id, p.periodCode]));
    const versionOf = new Map(versions.map(v => [v.id, Number(v.version)]));
    const options = (type: string, side: string) => accounts.filter(a => a.postingAllowed && a.accountType === type && a.normalSide === side)
      .map(a => ({ id: a.id, code: a.code, name: a.name }));
    return {
      canRecordTreatment: isManager,
      canConfirmTreatment: isPartner && treatment?.status === END_OF_SERVICE_RECORDED && treatment.recordedByUserId !== actor.userId,
      canPrepareAccrual: isManager && blocked === null,
      accrualBlockedReason: blocked,
      treatment: treatment ? {
        id: treatment.id, version: Number(treatment.version), status: treatment.status, measurementTreatment: treatment.measurementTreatment,
        accountantName: treatment.accountantName, accountantCredential: treatment.accountantCredential,
        provisionAccount: label(treatment.provisionAccountId), expenseAccount: label(treatment.expenseAccountId),
        recordedBy: name(treatment.recordedByUserId), recordedAt: treatment.recordedAt.toISOString(),
        confirmedBy: treatment.confirmedByUserId ? name(treatment.confirmedByUserId) : null, confirmedAt: iso(treatment.confirmedAt),
        confirmationNote: treatment.confirmationNote,
      } : null,
      treatmentVersion: treatment ? Number(treatment.version) : 0,
      currency: profile?.functionalCurrency ?? null,
      postedProvisionBalance: balance.toFixed(6),
      liabilityAccounts: options('LIABILITY', 'CREDIT'),
      expenseAccounts: options('EXPENSE', 'DEBIT'),
      openPeriods,
      accruals: rows.filter(r => journalById.has(r.journalId) && periodCode.has(r.periodId) && versionOf.has(r.treatmentId)).map(r => {
        const journal = journalById.get(r.journalId)!;
        return {
          id: r.id, journalId: r.journalId, journalNumber: journal.journalNumber, periodCode: periodCode.get(r.periodId)!,
          amount: r.amount.toFixed(6), currency: journal.currency, method: r.method, inputs: r.inputs,
          calculationDate: r.calculationDate.toISOString().slice(0, 10), reason: r.reason, journalStatus: journal.status,
          preparedBy: name(r.createdByUserId), treatmentVersion: versionOf.get(r.treatmentId)!, createdAt: r.createdAt.toISOString(),
        };
      }),
      maxEvidenceBytes: MAX_JOURNAL_EVIDENCE_BYTES,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

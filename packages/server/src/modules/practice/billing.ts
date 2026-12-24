import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { Capability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { clientRecordAuthority } from '../../platform/ui-scope.js';

/**
 * Billing core (source BillingService and FirmFinanceProfileService). One billing account per client and currency,
 * invoices whose identity and amounts never change, a forward-only status (DRAFT, REVIEW_REQUIRED, APPROVED, POSTED,
 * SENT) with a reviewer other than the preparer approving, and posting gated by the firm's approved finance profile in
 * the billing currency. Every command takes the firm lock, then the client lock, then the rows it changes, and
 * re-checks authority under those locks before it writes, as the source does.
 *
 * Authority follows docs/parity D-P17: the source's Finance Manager is a user whose role permits PRACTICE_MANAGE with
 * a current grant naming this client or the whole firm and no engagement; its Finance Reviewer is the same with
 * PRACTICE_POST; firm-wide (source RequireFirmWide) means the grant names no client. Maker and checker are told apart
 * by user, exactly as the source does.
 */
export type FinanceRole = 'BILLING' | 'MANAGER' | 'REVIEWER';
type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

/** A source CommandResult failure: the route decides how its code maps to an HTTP status. */
export class BillingRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
export const refusal = (code: string, message: string) => new BillingRefusal(code, message);
export const denied = () => refusal('scope.denied', 'Access denied.');

export const FEE_MILESTONE_SOURCE = 'FEE_MILESTONE';
export const INVOICE_DRAFT = 'DRAFT';
export const INVOICE_REVIEW_REQUIRED = 'REVIEW_REQUIRED';
export const INVOICE_APPROVED = 'APPROVED';
export const INVOICE_POSTED = 'POSTED';
export const INVOICE_SENT = 'SENT';
const MONEY_SCALE = 6;
const SHA256 = /^[0-9a-f]{64}$/;

const CAPABILITIES: Record<FinanceRole, readonly Capability[]> = {
  BILLING: ['PRACTICE_MANAGE', 'PRACTICE_POST'],
  MANAGER: ['PRACTICE_MANAGE'],
  REVIEWER: ['PRACTICE_POST'],
};

/** D-P17: the source finance roles on one client (clientId) or across the firm (clientId null, RequireFirmWide). */
export async function financeAuthority(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, role: FinanceRole, clientId: string | null,
  client: Client = db): Promise<boolean> {
  const at = new Date();
  for (const capability of CAPABILITIES[role])
    if (await clientRecordAuthority(actor, capability, clientId, at, client)) return true;
  return false;
}

export async function requireFinance(tx: Client, actor: StaffSessionActor, role: FinanceRole, clientId: string | null) {
  if (!(await financeAuthority(actor, role, clientId, tx))) throw denied();
}

/** Finance drafts invoices. The balance of a released report is drafted under the Partner who released it (R23-D01). */
async function requireDrafter(tx: Tx, actor: StaffSessionActor, clientId: string, releasedEngagementId?: string) {
  if (releasedEngagementId && await tx.engagementTransition.findFirst({ where: { engagementId: releasedEngagementId, command: 'AUTHORIZE_FINAL_REPORT',
    actorId: actor.userId, engagement: { firmId: actor.firmId, clientId } }, select: { id: true } })) return;
  await requireFinance(tx, actor, 'BILLING', clientId);
}

/** Source MoneyPolicy.Normalize: banker's rounding to six decimals. */
export const normalizeMoney = (value: Prisma.Decimal) => value.toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_EVEN);
export const exactMoney = (value: Prisma.Decimal) => normalizeMoney(value).equals(value);

export async function lockFirm(tx: Tx, firmId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
  if (rows.length !== 1) throw refusal('gate.blocked', 'Firm safety state is unavailable.');
}

export async function lockClient(tx: Tx, firmId: string, clientId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  if (rows.length !== 1) throw refusal('gate.blocked', 'Client safety state is unavailable.');
}

export async function lockAccount(tx: Tx, firmId: string, accountId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BillingAccount" WHERE id = ${accountId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  if (rows.length !== 1) return null;
  return tx.billingAccount.findFirst({ where: { firmId, id: accountId } });
}

export async function lockInvoice(tx: Tx, firmId: string, invoiceId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BillingInvoice" WHERE id = ${invoiceId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  if (rows.length !== 1) return null;
  return tx.billingInvoice.findFirst({ where: { firmId, id: invoiceId } });
}

export const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * Source CreateBillingAccountAsync, inside the caller's transaction: returns the client's account, creating it in the
 * requested currency when there is none. An account in another currency is refused.
 */
export async function ensureBillingAccount(tx: Tx, actor: StaffSessionActor, clientId: string, currencyInput: string, releasedEngagementId?: string): Promise<string> {
  const trimmed = currencyInput.trim();
  if (trimmed.length !== 3 || !/^\p{L}{3}$/u.test(trimmed)) throw refusal('billing.invalid', 'Currency must be a three-letter code.');
  await requireDrafter(tx, actor, clientId, releasedEngagementId);
  await lockFirm(tx, actor.firmId);
  await lockClient(tx, actor.firmId, clientId);
  const currency = trimmed.toUpperCase();
  const existing = await tx.billingAccount.findFirst({ where: { firmId: actor.firmId, clientId } });
  if (existing) {
    if (existing.currency.toUpperCase() !== currency)
      throw refusal('billing.currency-conflict', 'The client billing account already has another currency.');
    return existing.id;
  }
  if (!/^[A-Z]{3}$/.test(currency)) throw refusal('billing.invalid', 'Currency must be a three-letter code.');
  const account = await tx.billingAccount.create({
    data: { id: randomUUID(), firmId: actor.firmId, clientId, currency, createdAt: new Date() }, select: { id: true },
  });
  return account.id;
}

export type InvoiceLineRequest = {
  description: string; quantity: Prisma.Decimal; unitPrice: Prisma.Decimal;
  sourceKind?: string | null; sourceId?: string | null; sourceRevision?: number | null;
};
export type InvoiceDraftRequest = { billingAccountId: string; invoiceNumber: string; lines: InvoiceLineRequest[]; tax?: Prisma.Decimal; releasedEngagementId?: string };

/** Source ValidateInvoice. */
function invoiceProblem(request: InvoiceDraftRequest): string | null {
  const tax = request.tax ?? new Prisma.Decimal(0);
  if (!request.invoiceNumber.trim() || request.invoiceNumber.trim().length > 64) return 'Invoice number is required and bounded.';
  if (request.lines.length < 1 || request.lines.length > 200) return 'An invoice needs 1 to 200 lines.';
  if (tax.lt(0) || !exactMoney(tax)) return 'Tax must be non-negative and have at most 6 decimals.';
  for (const line of request.lines) {
    if (!line.description.trim() || line.description.trim().length > 500) return 'Invoice line descriptions are required and bounded.';
    if (line.quantity.lte(0) || line.unitPrice.lt(0) || !exactMoney(line.quantity) || !exactMoney(line.unitPrice))
      return 'Invoice quantities and prices must be exact non-negative decimal values.';
    const hasSource = line.sourceId != null || !!line.sourceKind?.trim() || line.sourceRevision != null;
    if (hasSource && (line.sourceId == null || !line.sourceKind?.trim() || line.sourceRevision == null || line.sourceRevision < 1))
      return 'Source allocations require kind, ID and positive revision together.';
  }
  return null;
}

/**
 * Source ValidateMilestoneSourceAsync. A fee milestone has no revision of its own: revision 1 names the agreed amount.
 * The source's other billable kind, approved TIME, has no caller that drafts an invoice from it; this application has
 * no approved-time workflow, so it is refused like any other kind the source does not bill.
 */
async function sourceProblem(tx: Tx, firmId: string, account: { clientId: string; currency: string }, line: InvoiceLineRequest,
  lineTotal: Prisma.Decimal): Promise<BillingRefusal | null> {
  const kind = line.sourceKind!.trim().toUpperCase();
  if (kind !== FEE_MILESTONE_SOURCE)
    return refusal('billing.source-unsupported', 'Only approved time or an agreed fee milestone can be billed as an invoice source.');
  const invalid = refusal('billing.source-invalid', 'Only an uninvoiced agreed fee milestone for this client in the account currency can be billed.');
  if (!/^[0-9a-f-]{36}$/i.test(line.sourceId!)) return invalid;
  const milestone = await tx.feeMilestone.findFirst({ where: { firmId, id: line.sourceId!.toLowerCase() } });
  const agreement = milestone
    ? await tx.engagementFeeAgreement.findFirst({ where: { firmId, id: milestone.agreementId, practiceClientId: account.clientId } })
    : null;
  if (!milestone || !agreement || line.sourceRevision !== 1 || milestone.invoiceId !== null || milestone.state !== 'PLANNED' ||
      agreement.currency.toUpperCase() !== account.currency.toUpperCase())
    return invalid;
  if (agreement.engagementId !== null &&
      !(await tx.engagement.findFirst({ where: { firmId, id: agreement.engagementId, clientId: account.clientId }, select: { id: true } })))
    return invalid;
  return !line.quantity.equals(1) || !lineTotal.equals(milestone.amount)
    ? refusal('billing.source-mismatch', 'The invoice line does not match the agreed fee milestone.')
    : null;
}

/** Source CreateInvoiceDraftAsync, inside the caller's transaction. Returns the new DRAFT invoice. */
export async function createInvoiceDraft(tx: Tx, actor: StaffSessionActor, request: InvoiceDraftRequest): Promise<string> {
  const problem = invoiceProblem(request);
  if (problem) throw refusal('billing.invalid', problem);
  const account = await tx.billingAccount.findFirst({ where: { firmId: actor.firmId, id: request.billingAccountId } });
  if (!account) throw denied();
  await requireDrafter(tx, actor, account.clientId, request.releasedEngagementId);
  const tax = request.tax ?? new Prisma.Decimal(0);
  const lines = request.lines.map(line => ({ line, total: normalizeMoney(line.quantity.mul(line.unitPrice)) }));
  const subtotal = normalizeMoney(lines.reduce((sum, item) => sum.plus(item.total), new Prisma.Decimal(0)));
  const total = normalizeMoney(subtotal.plus(tax));

  await lockFirm(tx, actor.firmId);
  await lockClient(tx, actor.firmId, account.clientId);
  const locked = await lockAccount(tx, actor.firmId, account.id);
  if (!locked) throw denied();
  const invoiceNumber = request.invoiceNumber.trim();
  if (await tx.billingInvoice.findFirst({ where: { firmId: actor.firmId, invoiceNumber }, select: { id: true } }))
    throw refusal('billing.duplicate', 'Invoice identity is already used.');

  // Every source is resolved through its owner and bound to the locked account's client before any reservation is
  // checked, so another client's source is refused without disclosing its allocation state.
  const keys = new Set<string>();
  for (const item of lines.filter(entry => entry.line.sourceId != null)) {
    const source = await sourceProblem(tx, actor.firmId, locked, item.line, item.total);
    if (source) throw source;
    const kind = item.line.sourceKind!.trim().toUpperCase();
    const sourceId = item.line.sourceId!.toLowerCase();
    const key = `${kind}:${sourceId}:${item.line.sourceRevision}`;
    if (keys.has(key) || await tx.billingSourceAllocation.findFirst({
      where: { firmId: actor.firmId, sourceKind: kind, sourceId, sourceRevision: BigInt(item.line.sourceRevision!) }, select: { id: true },
    })) throw refusal('billing.source-duplicate', 'An approved source is already allocated to an invoice.');
    keys.add(key);
  }
  await requireDrafter(tx, actor, locked.clientId, request.releasedEngagementId);

  const createdAt = new Date();
  const invoiceId = randomUUID();
  try {
    await tx.billingInvoice.create({
      data: {
        id: invoiceId, firmId: actor.firmId, billingAccountId: locked.id, invoiceNumber, currency: locked.currency,
        subtotal, tax, total, createdByUserId: actor.userId, createdAt,
      },
      select: { id: true },
    });
    for (const { line, total: lineTotal } of lines) {
      const lineId = randomUUID();
      const sourced = line.sourceId != null;
      const sourceKind = sourced ? line.sourceKind!.trim().toUpperCase() : '';
      await tx.billingInvoiceLine.create({
        data: {
          id: lineId, firmId: actor.firmId, invoiceId, description: line.description.trim(), quantity: line.quantity, unitPrice: line.unitPrice,
          lineTotal, sourceKind, sourceId: sourced ? line.sourceId!.toLowerCase() : null, sourceRevision: sourced ? BigInt(line.sourceRevision!) : null,
        },
        select: { id: true },
      });
      if (sourced)
        await tx.billingSourceAllocation.create({
          data: {
            id: randomUUID(), firmId: actor.firmId, invoiceLineId: lineId, sourceKind, sourceId: line.sourceId!.toLowerCase(),
            sourceRevision: BigInt(line.sourceRevision!), quantity: line.quantity, amount: lineTotal, createdAt,
          },
          select: { id: true },
        });
    }
  } catch (error) {
    if (isUniqueViolation(error)) throw refusal('billing.conflict', 'The billing identity or source allocation changed; retry from current state.');
    throw error;
  }
  return invoiceId;
}

/** Source TransitionInvoiceAsync: one forward step under the firm, client, account and invoice locks. */
async function transition(actor: StaffSessionActor, invoiceId: string, expected: string, next: string, role: FinanceRole,
  forbidPreparer: boolean): Promise<void> {
  const invoice = await db.billingInvoice.findFirst({ where: { firmId: actor.firmId, id: invoiceId } });
  if (!invoice) throw denied();
  const account = await db.billingAccount.findFirst({ where: { firmId: actor.firmId, id: invoice.billingAccountId } });
  if (!account) throw denied();
  await requireFinance(db, actor, role, account.clientId);
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await lockClient(tx, actor.firmId, account.clientId);
    const lockedAccount = await lockAccount(tx, actor.firmId, account.id);
    const locked = await lockInvoice(tx, actor.firmId, invoiceId);
    if (!lockedAccount || !locked) throw denied();
    // Access changes share the firm fence; refresh authority before mutation or replay.
    await requireFinance(tx, actor, role, lockedAccount.clientId);
    if (locked.status === next) return;
    if (locked.status !== expected) throw refusal('protected-state.denied', `Only an invoice in ${expected} can enter ${next}.`);
    if (forbidPreparer && locked.createdByUserId === actor.userId)
      throw refusal('protected-state.denied', 'Invoice preparers cannot approve their own invoice.');
    const now = new Date();
    await tx.billingInvoice.update({
      where: { id: locked.id },
      data: {
        status: next,
        ...(next === INVOICE_APPROVED ? { approvedByUserId: actor.userId, approvedAt: now } : {}),
        ...(next === INVOICE_SENT ? { sentAt: now } : {}),
      },
      select: { id: true },
    });
  });
}

/** POST /finance/invoices/{id}/submit (source SubmitInvoiceAsync). */
export const submitInvoice = (actor: StaffSessionActor, invoiceId: string) =>
  transition(actor, invoiceId, INVOICE_DRAFT, INVOICE_REVIEW_REQUIRED, 'BILLING', false);
/** POST /finance/invoices/{id}/approve (source ApproveInvoiceAsync): a finance reviewer other than the preparer. */
export const approveInvoice = (actor: StaffSessionActor, invoiceId: string) =>
  transition(actor, invoiceId, INVOICE_REVIEW_REQUIRED, INVOICE_APPROVED, 'REVIEWER', true);
/** POST /finance/invoices/{id}/send (source SendInvoiceAsync): delivery is recorded separately from posting. */
export const sendInvoice = (actor: StaffSessionActor, invoiceId: string) =>
  transition(actor, invoiceId, INVOICE_POSTED, INVOICE_SENT, 'BILLING', false);

/** POST /finance/invoices/{id}/post (source PostInvoiceCoreAsync): a finance manager, with an approved profile in the billing currency. */
export async function postInvoice(actor: StaffSessionActor, invoiceId: string): Promise<void> {
  const invoice = await db.billingInvoice.findFirst({ where: { firmId: actor.firmId, id: invoiceId } });
  if (!invoice) throw denied();
  const account = await db.billingAccount.findFirst({ where: { firmId: actor.firmId, id: invoice.billingAccountId } });
  if (!account) throw denied();
  await requireFinance(db, actor, 'MANAGER', account.clientId);
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await lockClient(tx, actor.firmId, account.clientId);
    const profile = await tx.firmFinanceProfile.findFirst({ where: { firmId: actor.firmId, approved: true } });
    if (!profile || profile.functionalCurrency.toUpperCase() !== account.currency.toUpperCase())
      throw refusal('gate.blocked', 'An approved finance profile in the billing currency is required.');
    const lockedAccount = await lockAccount(tx, actor.firmId, account.id);
    const locked = await lockInvoice(tx, actor.firmId, invoiceId);
    if (!lockedAccount || !locked) throw denied();
    await requireFinance(tx, actor, 'MANAGER', lockedAccount.clientId);
    if (locked.status === INVOICE_POSTED) return;
    if (locked.status !== INVOICE_APPROVED) throw refusal('protected-state.denied', 'Only an approved invoice can be posted.');
    await tx.billingInvoice.update({ where: { id: locked.id }, data: { status: INVOICE_POSTED, postedAt: new Date() }, select: { id: true } });
  });
}

/** Source GetNetAppliedToInvoiceAsync: receipt allocations less independently approved reversals. */
export async function netAppliedToInvoice(client: Client, firmId: string, invoiceId: string): Promise<Prisma.Decimal> {
  const allocations = await client.billingReceiptAllocation.findMany({ where: { firmId, invoiceId }, select: { id: true, amount: true } });
  const applied = allocations.reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0));
  if (allocations.length === 0) return normalizeMoney(applied);
  const reversals = await client.billingReceiptAllocationReversal.findMany({
    where: { firmId, status: 'APPROVED', receiptAllocationId: { in: allocations.map(item => item.id) } }, select: { amount: true },
  });
  return normalizeMoney(applied.minus(reversals.reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0))));
}

/** Issued credit notes against one invoice. */
export async function creditedOnInvoice(client: Client, firmId: string, invoiceId: string): Promise<Prisma.Decimal> {
  const notes = await client.billingCreditNote.findMany({ where: { firmId, invoiceId, status: 'ISSUED' }, select: { amount: true } });
  return notes.reduce((sum, item) => sum.plus(item.amount), new Prisma.Decimal(0));
}

/** The invoice behind a source allocation of one fee milestone (source ExistingInvoiceAsync). */
export async function invoiceForSource(client: Client, firmId: string, sourceKind: string, sourceId: string): Promise<string | null> {
  const allocation = await client.billingSourceAllocation.findFirst({ where: { firmId, sourceKind, sourceId }, select: { invoiceLineId: true } });
  if (!allocation) return null;
  const line = await client.billingInvoiceLine.findFirst({ where: { firmId, id: allocation.invoiceLineId }, select: { invoiceId: true } });
  return line?.invoiceId ?? null;
}

export type BillingInvoiceSummary = {
  id: string; billingAccountId: string; clientId: string; accountCurrency: string; invoiceNumber: string; currency: string;
  subtotal: Prisma.Decimal; tax: Prisma.Decimal; total: Prisma.Decimal; status: string;
};

/** One invoice with its account's client, for owners that bill through this module. */
export async function invoiceSummary(client: Client, firmId: string, invoiceId: string): Promise<BillingInvoiceSummary | null> {
  const invoice = await client.billingInvoice.findFirst({ where: { firmId, id: invoiceId } });
  if (!invoice) return null;
  const account = await client.billingAccount.findFirst({ where: { firmId, id: invoice.billingAccountId } });
  if (!account) return null;
  return {
    id: invoice.id, billingAccountId: account.id, clientId: account.clientId, accountCurrency: account.currency, invoiceNumber: invoice.invoiceNumber,
    currency: invoice.currency, subtotal: invoice.subtotal, tax: invoice.tax, total: invoice.total, status: invoice.status,
  };
}

export async function billingAccountForClient(client: Client, firmId: string, clientId: string) {
  return client.billingAccount.findFirst({ where: { firmId, clientId }, select: { id: true, currency: true } });
}

// ---------------------------------------------------------------------------------------------------------------------
// Firm finance profile (source FirmFinanceProfileService): a maker-owned draft, approved once by a different reviewer
// against its exact revision and basis hash. It records the profile inputs only; it selects no currency itself.

export type FirmFinanceProfileView = {
  id: string; functionalCurrency: string; profileKind: string; approved: boolean; revision: number | null; draftBasisSha256: string | null;
  createdByUserId: string | null; createdAt: string; approvedRevision: number | null; approvedDraftBasisSha256: string | null;
  approvedByUserId: string | null; approvedAt: string | null;
};
export type FirmFinanceProfileDraft = {
  id: string; functionalCurrency: string; profileKind: string; revision: number; draftBasisSha256: string; createdByUserId: string; createdAt: string;
};
export type FirmFinanceProfileApproval = {
  profileId: string; functionalCurrency: string; profileKind: string; approvedRevision: number; approvedDraftBasisSha256: string;
  approvedByUserId: string; approvedAt: string;
};

type ProfileRow = Prisma.FirmFinanceProfileGetPayload<object>;

/** Source DraftBasis: the SHA-256 of the draft's identity, inputs, maker, maker generation, creation time and revision. */
export function profileDraftBasis(profile: Pick<ProfileRow, 'firmId' | 'id' | 'functionalCurrency' | 'profileKind' | 'createdByUserId' |
  'createdByGeneration' | 'createdAt' | 'draftRevision'>): string {
  return createHash('sha256').update(JSON.stringify({
    FirmId: profile.firmId, Id: profile.id, FunctionalCurrency: profile.functionalCurrency, ProfileKind: profile.profileKind,
    Maker: profile.createdByUserId, MakerEpoch: profile.createdByGeneration, CreatedAt: profile.createdAt.toISOString(),
    Revision: Number(profile.draftRevision),
  })).digest('hex');
}

const profileView = (profile: ProfileRow): FirmFinanceProfileView => ({
  id: profile.id, functionalCurrency: profile.functionalCurrency, profileKind: profile.profileKind, approved: profile.approved,
  revision: Number(profile.draftRevision), draftBasisSha256: profile.draftBasisSha256, createdByUserId: profile.createdByUserId,
  createdAt: profile.createdAt.toISOString(), approvedRevision: profile.approvedDraftRevision === null ? null : Number(profile.approvedDraftRevision),
  approvedDraftBasisSha256: profile.approvedDraftBasisSha256, approvedByUserId: profile.approvedByUserId,
  approvedAt: profile.approvedAt?.toISOString() ?? null,
});

/** GET /finance/profile (source ReadAsync): firm-wide finance managers and reviewers. */
export async function readFinanceProfile(actor: StaffSessionActor): Promise<FirmFinanceProfileView> {
  if (!(await financeAuthority(actor, 'BILLING', null))) throw denied();
  const profile = await db.firmFinanceProfile.findFirst({ where: { firmId: actor.firmId } });
  if (!profile) throw refusal('finance.profile-not-found', 'No finance profile is configured for this firm.');
  return profileView(profile);
}

const fields = (payload: unknown): Record<string, unknown> =>
  payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};

/** POST /finance/profile {functionalCurrency, profileKind} (source CreateDraftAsync): a firm-wide finance manager. */
export async function createFinanceProfileDraft(actor: StaffSessionActor, payload: unknown): Promise<FirmFinanceProfileDraft> {
  const input = fields(payload);
  const currency = (typeof input.functionalCurrency === 'string' ? input.functionalCurrency : '').trim().toUpperCase();
  const kind = (typeof input.profileKind === 'string' ? input.profileKind : '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || (kind !== 'TEST' && kind !== 'PRODUCTION'))
    throw refusal('finance.profile-invalid', 'Choose a three-letter functional currency and an explicit TEST or PRODUCTION profile kind.');
  await requireFinance(db, actor, 'MANAGER', null);
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await requireFinance(tx, actor, 'MANAGER', null);
    // One profile per firm: existing setup is never reinterpreted or replaced.
    if (await tx.firmFinanceProfile.findFirst({ where: { firmId: actor.firmId }, select: { id: true } }))
      throw refusal('finance.profile-conflict', 'A finance profile already exists for this firm; existing setup is not overwritten.');
    const row = {
      id: randomUUID(), firmId: actor.firmId, functionalCurrency: currency, profileKind: kind, createdAt: new Date(),
      createdByUserId: actor.userId, createdByGeneration: actor.generation, draftRevision: 1n,
    };
    const draftBasisSha256 = profileDraftBasis(row);
    await tx.firmFinanceProfile.create({ data: { ...row, approved: false, draftBasisSha256 }, select: { id: true } });
    return {
      id: row.id, functionalCurrency: currency, profileKind: kind, revision: 1, draftBasisSha256, createdByUserId: actor.userId,
      createdAt: row.createdAt.toISOString(),
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

/** POST /finance/profile/{id}/approve {expectedRevision, expectedDraftBasisSha256} (source ApproveDraftAsync). */
export async function approveFinanceProfile(actor: StaffSessionActor, profileId: string, payload: unknown): Promise<FirmFinanceProfileApproval> {
  const input = fields(payload);
  const revision = input.expectedRevision;
  const basis = input.expectedDraftBasisSha256;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || typeof basis !== 'string' || !SHA256.test(basis))
    throw refusal('finance.profile-review-invalid', 'Reload the exact finance-profile draft before approval.');
  await requireFinance(db, actor, 'REVIEWER', null);
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await requireFinance(tx, actor, 'REVIEWER', null);
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "FirmFinanceProfile" WHERE "firmId" = ${actor.firmId}::uuid AND id = ${profileId}::uuid FOR UPDATE`;
    const profile = rows.length === 1 ? await tx.firmFinanceProfile.findFirst({ where: { firmId: actor.firmId, id: profileId } }) : null;
    if (!profile) throw denied();
    if (profile.approved) {
      if (profile.approvedByUserId === actor.userId && profile.approvedDraftRevision === BigInt(revision) && profile.approvedDraftBasisSha256 === basis)
        return {
          profileId: profile.id, functionalCurrency: profile.functionalCurrency, profileKind: profile.profileKind, approvedRevision: revision,
          approvedDraftBasisSha256: basis, approvedByUserId: actor.userId, approvedAt: profile.approvedAt!.toISOString(),
        };
      throw refusal('finance.profile-already-approved', 'This finance-profile draft was approved by another reviewer; it cannot be approved again.');
    }
    if (profile.draftRevision !== BigInt(revision) || !SHA256.test(profile.draftBasisSha256) ||
        profile.draftBasisSha256 !== profileDraftBasis(profile) || profile.draftBasisSha256 !== basis)
      throw refusal('generation.stale', 'The finance-profile draft changed; reload its current revision and basis before approval.');
    if (profile.createdByUserId === actor.userId) throw refusal('scope.denied', 'The finance-profile maker cannot approve their own draft.');
    const approvedAt = new Date();
    const changed = await tx.firmFinanceProfile.updateMany({
      where: { firmId: actor.firmId, id: profileId, approved: false, draftRevision: BigInt(revision), draftBasisSha256: basis, createdByUserId: profile.createdByUserId },
      data: { approved: true, approvedByUserId: actor.userId, approvedAt, approvedDraftRevision: BigInt(revision), approvedDraftBasisSha256: basis },
    });
    if (changed.count !== 1) throw refusal('generation.stale', 'The finance-profile draft changed before approval was recorded.');
    return {
      profileId: profile.id, functionalCurrency: profile.functionalCurrency, profileKind: profile.profileKind, approvedRevision: revision,
      approvedDraftBasisSha256: basis, approvedByUserId: actor.userId, approvedAt: approvedAt.toISOString(),
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

/** The invoice is posted and still has this much to pay. Locks it. */
export async function requireCreditable(tx: Tx, firmId: string, invoiceId: string, amount: Prisma.Decimal) {
  const found = await tx.billingInvoice.findFirst({ where: { firmId, id: invoiceId }, select: { billingAccountId: true } });
  const account = found && await tx.billingAccount.findFirst({ where: { firmId, id: found.billingAccountId } });
  if (!account) throw denied();
  await lockClient(tx, firmId, account.clientId);
  await lockAccount(tx, firmId, account.id);
  const invoice = await lockInvoice(tx, firmId, invoiceId);
  if (!invoice) throw denied();
  if ((invoice.status !== INVOICE_POSTED && invoice.status !== INVOICE_SENT) || invoice.currency.toUpperCase() !== account.currency.toUpperCase())
    throw refusal('gate.blocked', 'A credit note requires a posted invoice in the billing currency.');
  const left = invoice.total.minus(await creditedOnInvoice(tx, firmId, invoiceId)).minus(await netAppliedToInvoice(tx, firmId, invoiceId));
  if (amount.gt(left)) throw refusal('billing.over-credit', 'Credit notes cannot exceed the invoice value.');
  return { invoice, account };
}

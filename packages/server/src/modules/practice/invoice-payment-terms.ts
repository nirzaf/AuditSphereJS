import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, isUniqueViolation, lockClient, lockFirm, lockInvoice, refusal, requireFinance } from './billing.js';

/**
 * Maker/checker invoice payment terms (source InvoicePaymentTermsService). A finance manager proposes an
 * evidence-backed due date; a different finance reviewer approves or rejects it. Revisions are numbered per invoice, at
 * most one is pending, and a proposal names the revision it was made against.
 */
type Tx = Prisma.TransactionClient;

const PENDING = 'PENDING_REVIEW';
const APPROVED = 'APPROVED';
const REJECTED = 'REJECTED';
export const PAYMENT_TERMS_BASES = ['CONTRACTUAL_DUE_DATE', 'REVIEWED_TERMS_SNAPSHOT'] as const;
const MAX_LONG = 9223372036854775807n;

const fields = (payload: unknown): Record<string, unknown> =>
  payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** Source Uri.TryCreate(value, UriKind.Absolute) on Linux: a scheme and a colon, a rooted path or a UNC path. */
const absoluteUri = (value: string) => /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('/') || value.startsWith('\\\\');

/** A JSON integer the source binds to its long ExpectedRevision; absent binds as 0. */
function revisionOf(value: unknown): bigint | null {
  if (value === undefined || value === null) return 0n;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d{1,19}$/.test(value)) return BigInt(value);
  return null;
}

/**
 * The source binds DueDate as a DateOnly in ISO yyyy-MM-dd form. A real calendar day is required here; the source's
 * binder accepts a missing value as 0001-01-01, which is not ported (D-P20).
 */
function dueDateOf(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value || date.getUTCFullYear() < 1) return null;
  return date;
}

/** Source ResolveInvoiceAsync: the invoice's client, for a finance user of that client in the given role. */
async function resolveInvoice(actor: StaffSessionActor, invoiceId: string, role: 'MANAGER' | 'REVIEWER') {
  const invoice = await db.billingInvoice.findFirst({ where: { firmId: actor.firmId, id: invoiceId }, select: { billingAccountId: true } });
  const account = invoice ? await db.billingAccount.findFirst({ where: { firmId: actor.firmId, id: invoice.billingAccountId }, select: { clientId: true } }) : null;
  if (!account) throw denied();
  await requireFinance(db, actor, role, account.clientId);
  return account.clientId;
}

const latestRevision = async (tx: Tx, firmId: string, invoiceId: string) =>
  (await tx.billingInvoicePaymentTermsRevision.aggregate({ where: { firmId, invoiceId }, _max: { revision: true } }))._max.revision ?? 0n;

/**
 * POST /finance/invoices/{id}/payment-terms {dueDate, basis, termsDescription, evidenceReference, expectedRevision,
 * reviewed} (source SubmitAsync). Repeating the same proposal by the same manager returns it.
 */
export async function submitInvoicePaymentTerms(actor: StaffSessionActor, invoiceId: string, payload: unknown): Promise<string> {
  const input = fields(payload);
  const basis = text(input.basis).toUpperCase();
  const description = text(input.termsDescription);
  const evidence = text(input.evidenceReference);
  const expected = revisionOf(input.expectedRevision);
  const dueDate = dueDateOf(input.dueDate);
  if (input.reviewed !== true || dueDate === null || expected === null || expected < 0n || expected >= MAX_LONG ||
      !(PAYMENT_TERMS_BASES as readonly string[]).includes(basis) || description.length < 1 || description.length > 300 ||
      evidence.length < 1 || evidence.length > 500 || absoluteUri(evidence) || evidence.includes('?') || evidence.includes('#'))
    throw refusal('billing.terms-invalid',
      'Confirm the proposed terms and provide a supported basis, bounded description and evidence reference (document references only; no URLs).');

  const clientId = await resolveInvoice(actor, invoiceId, 'MANAGER');
  const stale = () => refusal('revision.stale', 'Payment terms changed. Refresh the invoice and review the current revision.');
  try {
    return await db.$transaction(async tx => {
      await lockFirm(tx, actor.firmId);
      await lockClient(tx, actor.firmId, clientId);
      if (!await lockInvoice(tx, actor.firmId, invoiceId)) throw denied();
      await requireFinance(tx, actor, 'MANAGER', clientId);
      const pending = await tx.billingInvoicePaymentTermsRevision.findFirst({ where: { firmId: actor.firmId, invoiceId, status: PENDING }, select: { id: true } });
      const prior = await tx.billingInvoicePaymentTermsRevision.findFirst({
        where: {
          firmId: actor.firmId, invoiceId, revision: expected + 1n, submittedByUserId: actor.userId, dueDate, basis,
          termsDescription: description, evidenceReference: evidence,
        },
        select: { id: true },
      });
      if (prior) return prior.id;
      if (pending) throw refusal('gate.blocked', 'Another payment-terms revision is awaiting independent review.');
      const latest = await latestRevision(tx, actor.firmId, invoiceId);
      if (latest !== expected) throw stale();
      await requireFinance(tx, actor, 'MANAGER', clientId);
      const id = randomUUID();
      await tx.billingInvoicePaymentTermsRevision.create({
        data: {
          id, firmId: actor.firmId, invoiceId, revision: latest + 1n, dueDate, basis, termsDescription: description,
          evidenceReference: evidence, status: PENDING, submittedByUserId: actor.userId, submittedAt: new Date(),
        },
        select: { id: true },
      });
      return id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw stale();
    throw error;
  }
}

/**
 * POST /finance/invoice-payment-terms/{id}/review {approve, reason, reviewed} (source ReviewAsync): a finance reviewer
 * other than the submitter decides the latest pending revision. Repeating the same decision by the same reviewer succeeds.
 */
export async function reviewInvoicePaymentTerms(actor: StaffSessionActor, revisionId: string, payload: unknown): Promise<void> {
  // Like the source JSON binder, accept case-insensitive names but never turn an invalid decision value into false.
  const input = new Map(Object.entries(fields(payload)).map(([name, value]) => [name.toLowerCase(), value]));
  const decision = input.get('approve');
  if (decision !== undefined && typeof decision !== 'boolean')
    throw refusal('request.invalid', 'Choose a valid approval or rejection for the proposed payment terms.');
  const reason = text(input.get('reason'));
  if (input.get('reviewed') !== true || reason.length < 1 || reason.length > 1000)
    throw refusal('billing.terms-invalid', 'Confirm the independent review and provide a bounded decision reason.');
  const approve = decision === true;
  const snapshot = await db.billingInvoicePaymentTermsRevision.findFirst({ where: { firmId: actor.firmId, id: revisionId }, select: { invoiceId: true } });
  if (!snapshot) throw denied();
  const clientId = await resolveInvoice(actor, snapshot.invoiceId, 'REVIEWER');
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await lockClient(tx, actor.firmId, clientId);
    const invoice = await lockInvoice(tx, actor.firmId, snapshot.invoiceId);
    if (!invoice) throw denied();
    const current = await tx.billingInvoicePaymentTermsRevision.findFirst({ where: { firmId: actor.firmId, id: revisionId, invoiceId: invoice.id } });
    if (!current) throw denied();
    await requireFinance(tx, actor, 'REVIEWER', clientId);
    const finalState = approve ? APPROVED : REJECTED;
    if (current.status === finalState && current.reviewedByUserId === actor.userId && current.reviewReason === reason) return;
    if (current.status !== PENDING || current.submittedByUserId === actor.userId)
      throw refusal('gate.blocked', 'Only a different FinanceReviewer can decide the latest pending payment-terms revision.');
    if (await latestRevision(tx, actor.firmId, invoice.id) !== current.revision)
      throw refusal('revision.stale', 'Only the latest payment-terms revision can be reviewed.');
    const updated = await tx.billingInvoicePaymentTermsRevision.updateMany({
      where: { id: current.id, status: PENDING }, data: { status: finalState, reviewedByUserId: actor.userId, reviewedAt: new Date(), reviewReason: reason },
    });
    if (updated.count !== 1) throw refusal('revision.stale', 'The payment-terms decision changed. Refresh the invoice.');
  });
}

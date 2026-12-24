import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { decimalInput } from '../../platform/decimal-input.js';
import { DOCX_CONTENT_TYPE } from '../../platform/docx.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { commercialFeeMilestoneLock } from '../../typed-sql/generated/sql.js';
import {
  allocateReceiptIn, billingAccountById, billingDecimal, BillingRefusal, creditedOnInvoice, deriveRequestId, exactMoney, FEE_MILESTONE_SOURCE,
  financeAuthority, invoiceOnAccount, invoicePayments, invoiceSourceBindings, invoiceSummary, isUniqueViolation, netAppliedToInvoice,
  normalizeMoney, otherReceiptWithReference, receiptAllocations, receiptAppliedToInvoice, receiptById, receiptIntentHash, receiptsByReference,
  RECORD_RECEIPT, recordReceiptIn, recordReceiptOutcome, recorderCommandReceipts, INVOICE_POSTED, INVOICE_SENT,
} from '../practice/public.js';
import type { BillingInvoiceSummary } from '../practice/public.js';
import {
  longDate, money, optionalPlaces, PAYMENT_VOUCHER_TEMPLATE, renderCommercialDocx, SETTLEMENT_RECEIPT_TEMPLATE, type CommercialDocumentModel,
} from './commercial-document-renderer.js';
import { lockFirm } from './proposals-ui.js';

/**
 * Manual fee milestone payments (source FeeAgreementService.RecordMilestonePaymentAsync, EnsurePaymentVoucherAsync,
 * EnsureReceiptDocumentAndEmailAsync and ResolveMilestoneReceiptAsync; CP-05, F-09). A finance user records a payment
 * received against the milestone's posted invoice: the payment becomes a billing receipt under a stable reference and
 * request identity, is allocated to the invoice, and gets one official voucher and one queued voucher email. Once the
 * milestone is fully paid it is marked PAID and gets one settlement receipt listing every payment, with one queued
 * receipt email. Repeating the same reference never records a second receipt, document or email; it completes any
 * voucher or email a missing firm profile or recipient left outstanding.
 *
 * The whole payment runs in one transaction under the firm lock, so concurrent retries serialize and the unique indexes
 * are only a backstop. The source's advance-paid portal refresh is not ported yet (docs/parity D-P19).
 */
export type FeePaymentResult = {
  id: string; paid: boolean; receiptDocumentId: string | null; emailQueued: boolean; voucherDocumentId: string | null; voucherEmailQueued: boolean;
};
type Kind = 'ADVANCE' | 'BALANCE';
type Tx = Prisma.TransactionClient;
type Agreement = Prisma.EngagementFeeAgreementGetPayload<object>;
type Milestone = Prisma.FeeMilestoneGetPayload<object>;
type Receipt = NonNullable<Awaited<ReturnType<typeof receiptById>>>;
type Recipient = { email: string; contactId: string | null; routingId: string | null; basis: string };

/** Source TryReceivedAtUtc: exactly yyyy-MM-ddTHH:mm:ss.fffZ, a real instant. */
const RECEIVED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The source FeeInvoiceFailure: { code } with 403 for scope.denied and 400 otherwise. */
const failure = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
const finance = (actor: StaffSessionActor, clientId: string, client: Tx | typeof db = db) => financeAuthority(actor, 'BILLING', clientId, client);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const compact = (id: string) => id.replaceAll('-', '').toLowerCase();
const zero = () => new Prisma.Decimal(0);

type PaymentInput = { amount: Prisma.Decimal; reference: string; receivedAt: Date | null };

/** The source endpoint's binding: reviewed, a DecimalInput amount, a non-blank reference of at most 120 characters, a valid received time. */
function paymentInput(payload: unknown): PaymentInput {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  const exact = typeof input.amount === 'string' && input.amount.length > 0 ? decimalInput(input.amount) : null;
  const reference = input.reference;
  const receivedAt = input.receivedAt;
  const receivedAtValid = receivedAt === undefined || receivedAt === null || (typeof receivedAt === 'string' && RECEIVED_AT.test(receivedAt) &&
    !Number.isNaN(Date.parse(receivedAt)) && new Date(receivedAt).toISOString() === receivedAt);
  if (input.reviewed !== true || !exact || typeof reference !== 'string' || !/\S/u.test(reference) || reference.length > 120 || !receivedAtValid)
    throw failure('request.invalid');
  const [whole, fraction = ''] = (input.amount as string).split('.');
  return {
    amount: new Prisma.Decimal(`${whole || '0'}${fraction ? `.${fraction}` : ''}`), reference,
    receivedAt: typeof receivedAt === 'string' ? new Date(receivedAt) : null,
  };
}

/**
 * POST /fee-agreements/{id}/advance-payment and /balance-payment {amount, reference, reviewed, receivedAt?} (source UI
 * payment routes): returns the receipt, whether the milestone is now paid, and the settlement receipt and voucher
 * documents with whether their emails are queued.
 */
export async function recordFeePayment(actor: StaffSessionActor, agreementId: string, kind: Kind, payload: unknown): Promise<FeePaymentResult> {
  const input = paymentInput(payload);
  try {
    return await recordMilestonePayment(actor, agreementId, kind, input);
  } catch (error) {
    if (error instanceof BillingRefusal) throw failure(error.code);
    // A concurrent claim of the same request identity surfaces as the source's idempotency conflict.
    if (isUniqueViolation(error)) throw failure('idempotency.conflict');
    throw error;
  }
}

async function recordMilestonePayment(actor: StaffSessionActor, agreementId: string, kind: Kind, input: PaymentInput): Promise<FeePaymentResult> {
  const reference = input.reference.trim();
  if (reference.length < 1 || reference.length > 120) throw failure('fee.invalid');
  const first = await db.engagementFeeAgreement.findFirst({ where: { firmId: actor.firmId, id: agreementId } });
  if (!first) throw failure('scope.denied');
  if (!(await finance(actor, first.practiceClientId))) throw failure('scope.denied');

  return db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw failure('gate.blocked');
    const agreement = await tx.engagementFeeAgreement.findFirst({ where: { firmId: actor.firmId, id: agreementId } });
    if (!agreement) throw failure('scope.denied');
    if (!(await finance(actor, agreement.practiceClientId, tx))) throw failure('scope.denied');
    const rows = await tx.$queryRawTyped(commercialFeeMilestoneLock(actor.firmId, agreementId, kind));
    const milestone = rows.length === 1 ? await tx.feeMilestone.findFirst({ where: { firmId: actor.firmId, id: rows[0].id } }) : null;
    if (!milestone) throw failure('gate.blocked');
    if (milestone.invoiceId === null) throw failure('gate.blocked');
    const invoice = await invoiceSummary(tx, actor.firmId, milestone.invoiceId);
    if (!invoice || invoice.clientId !== agreement.practiceClientId) throw failure('scope.denied');
    if (invoice.status !== INVOICE_POSTED && invoice.status !== INVOICE_SENT) throw failure('gate.blocked');

    const prefix = kind === 'ADVANCE' ? 'ADV' : 'BAL';
    let storedReference = `${prefix}-${compact(agreement.id).toUpperCase()}-${reference}`;
    const legacyReference = `${prefix}-${compact(agreement.id).slice(0, 8).toUpperCase()}-${reference}`;
    let receipt = await resolveMilestoneReceipt(tx, actor, agreement, milestone, invoice, storedReference, legacyReference);
    if (receipt) storedReference = receipt.reference;
    if (receipt && (!receipt.amount.equals(input.amount) || (input.receivedAt && receipt.receivedAt.getTime() !== input.receivedAt.getTime())))
      throw failure('fee.reference-conflict');
    if (!receipt) {
      if (input.amount.lte(0) || !exactMoney(input.amount)) throw failure('fee.invalid');
      if (input.amount.greaterThan(await outstanding(tx, actor.firmId, invoice))) throw failure('fee.over-payment');
      const requestId = deriveRequestId(`fee-milestone:receipt:${compact(agreement.id)}:${kind}:${storedReference}`);
      const id = await recordReceiptIn(tx, actor, {
        billingAccountId: invoice.billingAccountId, requestId, amount: input.amount, reference: storedReference, receivedAt: input.receivedAt,
      });
      receipt = await receiptById(tx, actor.firmId, id);
      if (!receipt) throw failure('gate.blocked');
    }
    const applied = await receiptAppliedToInvoice(tx, actor.firmId, receipt.id, invoice.id);
    const allocatedToInvoice = normalizeMoney(Prisma.Decimal.max(0, applied.allocated.minus(applied.reversed)));
    if (allocatedToInvoice.lessThan(receipt.amount)) {
      const requestId = deriveRequestId(`fee-milestone:allocation:${compact(agreement.id)}:${kind}:${storedReference}:${compact(receipt.id)}:` +
        `${compact(invoice.id)}:reversed:${billingDecimal(applied.reversed)}`);
      await allocateReceiptIn(tx, actor, { receiptId: receipt.id, invoiceId: invoice.id, amount: receipt.amount.minus(allocatedToInvoice), requestId });
    }

    // Receipt, allocation and settlement hold the same firm lock, so a reversal cannot interleave the cash projection.
    if (!(await finance(actor, agreement.practiceClientId, tx))) throw failure('scope.denied');
    const current = await tx.feeMilestone.findFirst({ where: { firmId: actor.firmId, id: milestone.id } });
    if (!current) throw failure('gate.blocked');
    // Credits never replace the mandatory cash advance; the balance keeps its credit-adjusted settlement.
    const netCash = await netAppliedToInvoice(tx, actor.firmId, invoice.id);
    const left = kind === 'ADVANCE' ? normalizeMoney(Prisma.Decimal.max(0, invoice.total.minus(netCash))) : await outstanding(tx, actor.firmId, invoice);
    // Every actual payment gets its own voucher and one dispatch intent, partial or not.
    const voucher = await ensurePaymentVoucher(tx, actor, agreement, current, invoice, receipt);
    if (left.greaterThan(0))
      return { id: receipt.id, paid: false, receiptDocumentId: null, emailQueued: false, voucherDocumentId: voucher.documentId, voucherEmailQueued: voucher.emailQueued };

    if (current.state !== 'PAID')
      await tx.feeMilestone.update({ where: { id: current.id }, data: { state: 'PAID', receiptId: receipt.id, paidAt: receipt.receivedAt }, select: { id: true } });
    const settled = await ensureSettlementReceipt(tx, actor, agreement, current, invoice, receipt);
    return {
      id: receipt.id, paid: true, receiptDocumentId: settled.documentId, emailQueued: settled.emailQueued,
      voucherDocumentId: voucher.documentId, voucherEmailQueued: voucher.emailQueued,
    };
  });
}

/** Source OutstandingAsync: the invoice total less net applied cash and issued credits. */
async function outstanding(tx: Tx, firmId: string, invoice: BillingInvoiceSummary) {
  const allocated = await netAppliedToInvoice(tx, firmId, invoice.id);
  const credited = await creditedOnInvoice(tx, firmId, invoice.id);
  return normalizeMoney(invoice.total.minus(allocated).minus(credited));
}

/**
 * Source ResolveMilestoneReceiptAsync: the receipt an earlier recording of this reference left, under the full
 * reference or the earlier eight-character one, proven by its retained command receipt or its allocation to this
 * milestone's invoice. Any evidence that disagrees is a reference conflict, never a second receipt.
 */
async function resolveMilestoneReceipt(tx: Tx, actor: StaffSessionActor, agreement: Agreement, milestone: Milestone, invoice: BillingInvoiceSummary,
  fullReference: string, legacyReference: string): Promise<Receipt | null> {
  const conflict = () => failure('fee.reference-conflict');
  if (agreement.firmId !== actor.firmId || milestone.firmId !== actor.firmId || milestone.agreementId !== agreement.id ||
      (milestone.kind !== 'ADVANCE' && milestone.kind !== 'BALANCE') || invoice.id !== milestone.invoiceId ||
      !/\S/u.test(fullReference) || !/\S/u.test(legacyReference) || fullReference === legacyReference)
    throw conflict();
  const account = await billingAccountById(tx, actor.firmId, invoice.billingAccountId);
  const currency = agreement.currency.toUpperCase();
  if (!account || account.clientId !== agreement.practiceClientId || account.currency.toUpperCase() !== currency || invoice.currency.toUpperCase() !== currency)
    throw conflict();

  /** Conflict, current (this milestone's payment), or proven to belong to another agreement's milestone (legacy only). */
  async function inspect(receipt: Receipt, legacy: boolean): Promise<'conflict' | 'current' | 'other'> {
    if (receipt.firmId !== actor.firmId || receipt.billingAccountId !== account!.id || receipt.currency.toUpperCase() !== account!.currency.toUpperCase() ||
        receipt.status !== 'RECORDED' || receipt.amount.lte(0) || !normalizeMoney(receipt.amount).equals(receipt.amount))
      return 'conflict';
    const requestId = deriveRequestId(`fee-milestone:receipt:${compact(agreement.id)}:${milestone.kind}:${receipt.reference}`);
    const commands = await recorderCommandReceipts(tx, actor.firmId, receipt.recordedByUserId, requestId);
    if (commands.length > 1) return 'conflict';
    let hasSourceCommand = false;
    if (commands.length === 1) {
      const command = commands[0];
      if (command.clientId !== agreement.practiceClientId || command.action !== RECORD_RECEIPT || command.resultId !== receipt.id) return 'conflict';
      const outcome = recordReceiptOutcome(command.outcomeJson);
      if (!outcome || outcome.action !== RECORD_RECEIPT || outcome.resultId !== receipt.id || outcome.receiptId !== receipt.id ||
          outcome.invoiceId !== null || outcome.amount !== billingDecimal(receipt.amount))
        return 'conflict';
      // The command hash binds the received time only when one was given; this application stores it to the millisecond.
      const hashFor = (receivedAt: Date | null) =>
        receiptIntentHash(actor.firmId, agreement.practiceClientId, account!.id, receipt.amount, receipt.reference.trim(), receivedAt);
      if (command.requestHash !== hashFor(null) && command.requestHash !== hashFor(receipt.receivedAt)) return 'conflict';
      hasSourceCommand = true;
    }

    const allocations = await receiptAllocations(tx, actor.firmId, receipt.id);
    if (allocations.length > 1) return 'conflict';
    let currentAllocation = false;
    let otherAllocation = false;
    if (allocations.length === 1) {
      const allocation = allocations[0];
      const bindings = await invoiceSourceBindings(tx, actor.firmId, allocation.invoiceId);
      if (bindings.length !== 1) return 'conflict';
      const binding = bindings[0];
      if (binding.sourceKind !== binding.lineSourceKind || binding.sourceId !== binding.lineSourceId || binding.sourceRevision !== binding.lineSourceRevision ||
          binding.sourceKind !== FEE_MILESTONE_SOURCE || binding.sourceRevision !== 1n)
        return 'conflict';
      if (allocation.invoiceId === invoice.id) {
        if (binding.sourceId !== milestone.id) return 'conflict';
        currentAllocation = true;
      } else {
        if (binding.sourceId === milestone.id) return 'conflict';
        otherAllocation = await belongsToOtherAgreement(tx, actor.firmId, agreement, milestone.kind, binding.sourceId, allocation.invoiceId, account!.id, currency);
        if (!otherAllocation) return 'conflict';
      }
    }
    if (hasSourceCommand && otherAllocation) return 'conflict';
    if (hasSourceCommand || currentAllocation) return 'current';
    if (legacy && otherAllocation) return 'other';
    return 'conflict';
  }

  const fullRows = await receiptsByReference(tx, actor.firmId, account.id, fullReference, 2);
  if (fullRows.length > 1) throw conflict();
  const legacyRows = await receiptsByReference(tx, actor.firmId, account.id, legacyReference, 2);
  if (legacyRows.length === 2 && await otherReceiptWithReference(tx, actor.firmId, account.id, legacyReference, legacyRows.map(r => r.id)))
    throw conflict();

  let fullMatch: Receipt | null = null;
  if (fullRows.length === 1) {
    if (await inspect(fullRows[0], false) !== 'current') throw conflict();
    fullMatch = fullRows[0];
  }
  let legacyMatch: Receipt | null = null;
  for (const candidate of legacyRows) {
    const inspected = await inspect(candidate, true);
    if (inspected === 'conflict') throw conflict();
    if (inspected === 'other') continue;
    if (legacyMatch) throw conflict();
    legacyMatch = candidate;
  }
  if (fullMatch && legacyMatch) throw conflict();
  return fullMatch ?? legacyMatch;
}

/** Whether a source binding names the same kind of milestone of another agreement of this client, on this account and currency. */
async function belongsToOtherAgreement(tx: Tx, firmId: string, agreement: Agreement, kind: string, milestoneId: string, invoiceId: string,
  accountId: string, currency: string): Promise<boolean> {
  const other = await tx.feeMilestone.findFirst({ where: { firmId, id: milestoneId, agreementId: { not: agreement.id }, kind, invoiceId } });
  if (!other) return false;
  const otherAgreement = await tx.engagementFeeAgreement.findFirst({ where: { firmId, id: other.agreementId } });
  if (!otherAgreement || otherAgreement.practiceClientId !== agreement.practiceClientId || otherAgreement.currency.toUpperCase() !== currency) return false;
  const otherInvoice = await invoiceOnAccount(tx, firmId, invoiceId, accountId);
  return !!otherInvoice && otherInvoice.currency !== null && otherInvoice.currency.toUpperCase() === currency;
}

const latestProfile = (tx: Tx, firmId: string) => tx.firmCommercialProfile.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });
async function clientName(tx: Tx, firmId: string, clientId: string) {
  const client = await tx.client.findFirst({ where: { firmId, id: clientId }, select: { name: true, legalName: true } });
  if (!client) throw failure('scope.denied');
  return client.legalName ?? client.name;
}
const profileModel = (profile: NonNullable<Awaited<ReturnType<typeof latestProfile>>>): CommercialDocumentModel['profile'] => ({
  legalName: profile.legalName, address: profile.address, contactEmail: profile.contactEmail, contactPhone: profile.contactPhone,
  accentColorHex: profile.accentColorHex, closingText: profile.closingText,
});
const amount = (value: Prisma.Decimal, currency: string) => money(value.toFixed(), currency);

/**
 * Source EnsurePaymentVoucherAsync: one immutable voucher per payment, stating what it applied and what remained on the
 * invoice after it (counting only payments received up to it), and one queued voucher email. Without a firm profile the
 * payment stays recorded and the voucher is issued when the same reference is recorded again.
 */
async function ensurePaymentVoucher(tx: Tx, actor: StaffSessionActor, agreement: Agreement, milestone: Milestone, invoice: BillingInvoiceSummary,
  receipt: Receipt): Promise<{ documentId: string | null; emailQueued: boolean }> {
  let document = await tx.commercialDocument.findFirst({
    where: { firmId: actor.firmId, receiptId: receipt.id, kind: 'PAYMENT_VOUCHER' }, select: { id: true, fileName: true, sha256Hex: true },
  });
  const profile = await latestProfile(tx, actor.firmId);
  const name = await clientName(tx, actor.firmId, agreement.practiceClientId);
  if (!document) {
    if (!profile) return { documentId: null, emailQueued: false };
    const payments = await invoicePayments(tx, actor.firmId, invoice.id);
    const position = payments.findIndex(p => p.receiptId === receipt.id);
    if (position < 0) return { documentId: null, emailQueued: false };
    const appliedThrough = normalizeMoney(payments.slice(0, position + 1).reduce((sum, p) => sum.plus(p.allocated), zero()));
    const remaining = normalizeMoney(Prisma.Decimal.max(0, invoice.total.minus(appliedThrough)));
    const label = milestone.kind === 'ADVANCE' ? `Advance (${optionalPlaces(agreement.advancePercent.toFixed(), 2)}%)` : 'Final balance';
    const voucherNumber = `PV-${compact(receipt.id).toUpperCase()}`;
    const bytes = renderCommercialDocx({
      profile: profileModel(profile), title: 'Official payment voucher', reference: voucherNumber, date: receipt.receivedAt, addressedTo: name,
      sections: [{
        heading: 'Payment received', paragraphs: [`We acknowledge receipt of ${amount(receipt.amount, agreement.currency)} from ${name}.`],
        table: {
          header: ['Item', 'Detail'], rightAligned: [1], rows: [
            ['Amount received', amount(receipt.amount, agreement.currency)],
            ['Received on', longDate(receipt.receivedAt)],
            ['Payment reference', receipt.reference],
            ['Applied to invoice', invoice.invoiceNumber],
            ['Milestone', `${label} — invoice total ${amount(invoice.total, agreement.currency)}`],
            ['Amount applied by this payment', amount(payments[position].allocated, agreement.currency)],
            ['Paid against this invoice to date', amount(appliedThrough, agreement.currency)],
            ['Remaining on this invoice after this payment', amount(remaining, agreement.currency)],
          ],
        },
      }],
      signatureBlock: false,
    });
    const id = randomUUID();
    const fileName = `Voucher-${voucherNumber}.docx`;
    const sha256Hex = sha256(bytes);
    await tx.commercialDocument.create({
      data: {
        id, firmId: actor.firmId, proposalId: agreement.proposalId, quotationVersionId: agreement.quotationVersionId, feeMilestoneId: milestone.id,
        receiptId: receipt.id, kind: 'PAYMENT_VOUCHER', templateVersion: PAYMENT_VOUCHER_TEMPLATE, profileVersion: profile.version, fileName,
        contentType: DOCX_CONTENT_TYPE, bytes: Buffer.from(bytes), sha256Hex, createdByUserId: actor.userId, createdAt: new Date(),
      },
      select: { id: true },
    });
    document = { id, fileName, sha256Hex };
  }

  if (await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, receiptId: receipt.id }, select: { id: true } }))
    return { documentId: document.id, emailQueued: true };
  const recipient = await resolveRecipient(tx, actor.firmId, agreement);
  if (!recipient) return { documentId: document.id, emailQueued: false };
  const firmName = profile?.legalName ?? '';
  await tx.commercialNotification.create({
    data: {
      id: randomUUID(), firmId: actor.firmId, kind: 'PAYMENT_VOUCHER', receiptId: receipt.id, practiceClientId: agreement.practiceClientId,
      documentId: document.id, offerSha256: document.sha256Hex, recipient: recipient.email, recipientContactId: recipient.contactId,
      recipientRoutingId: recipient.routingId, recipientAuthorityBasis: recipient.basis,
      subject: `Payment voucher ${document.fileName.replace('Voucher-', '').replace('.docx', '')} — ${firmName}`,
      body: `Dear ${name},\n\nWe confirm receipt of your payment of ${amount(receipt.amount, agreement.currency)} ` +
        `(reference ${receipt.reference}) against invoice ${invoice.invoiceNumber}.\n\n` +
        `Your official payment voucher is attached to this email and is retained on your engagement record.\n\n${firmName}`,
      createdAt: new Date(),
    },
    select: { id: true },
  });
  return { documentId: document.id, emailQueued: true };
}

/**
 * Source EnsureReceiptDocumentAndEmailAsync: the milestone's one settlement receipt, listing each constituent payment
 * with its own amount, date and reference, and one queued receipt email.
 */
async function ensureSettlementReceipt(tx: Tx, actor: StaffSessionActor, agreement: Agreement, milestone: Milestone, invoice: BillingInvoiceSummary,
  receipt: Receipt): Promise<{ documentId: string | null; emailQueued: boolean }> {
  const profile = await latestProfile(tx, actor.firmId);
  if (!profile) return { documentId: null, emailQueued: false };
  const name = await clientName(tx, actor.firmId, agreement.practiceClientId);
  const currency = agreement.currency;
  let document = await tx.commercialDocument.findFirst({
    where: { firmId: actor.firmId, feeMilestoneId: milestone.id, kind: 'PAYMENT_RECEIPT' }, select: { id: true, fileName: true, sha256Hex: true },
  });
  if (!document) {
    const receiptNumber = `RCT-${compact(milestone.id).toUpperCase()}`;
    const isAdvance = milestone.kind === 'ADVANCE';
    const payments = await invoicePayments(tx, actor.firmId, invoice.id);
    const paymentRows = payments.map((p, index) => [
      `Payment ${index + 1} received on ${longDate(p.receivedAt)} (reference ${p.reference})`, amount(p.allocated, currency),
    ]);
    const vatRow = invoice.tax.gt(0) ? [['VAT included in this invoice', amount(invoice.tax, currency)]] : [];
    const detailRows = isAdvance
      ? [
        ['Applied to invoice', invoice.invoiceNumber],
        ['Agreed engagement fee', amount(agreement.agreedFee, currency)],
        [`Advance (${optionalPlaces(agreement.advancePercent.toFixed(), 2)}%)`, `${amount(invoice.total, currency)} — paid`],
        ...vatRow,
        [`Balance due on delivery of the final report${invoice.tax.gt(0) ? ', before VAT' : ''}`, amount(agreement.agreedFee.minus(invoice.subtotal), currency)],
      ]
      : [
        ['Applied to invoice', invoice.invoiceNumber],
        ['Agreed engagement fee', amount(agreement.agreedFee, currency)],
        ...vatRow,
        ['Milestone settlement', `Final balance (${amount(invoice.total, currency)}) — paid in full`],
        ['Total outstanding balance', `0.00 ${currency}`],
      ];
    const bytes = renderCommercialDocx({
      profile: profileModel(profile), title: 'Official payment receipt', reference: receiptNumber, date: receipt.receivedAt, addressedTo: name,
      sections: [{
        heading: 'Payment received',
        paragraphs: [`We acknowledge settlement of ${amount(invoice.total, currency)} from ${name}, received in ${payments.length} payment(s) listed below. ` +
          'Each payment has its own official voucher.'],
        table: { header: ['Item', 'Detail'], rows: [...paymentRows, ...detailRows], rightAligned: [1] },
      }],
      signatureBlock: false,
    });
    const id = randomUUID();
    const fileName = `Receipt-${receiptNumber}.docx`;
    const sha256Hex = sha256(bytes);
    await tx.commercialDocument.create({
      data: {
        id, firmId: actor.firmId, proposalId: agreement.proposalId, quotationVersionId: agreement.quotationVersionId, feeMilestoneId: milestone.id,
        kind: 'PAYMENT_RECEIPT', templateVersion: SETTLEMENT_RECEIPT_TEMPLATE, profileVersion: profile.version, fileName, contentType: DOCX_CONTENT_TYPE,
        bytes: Buffer.from(bytes), sha256Hex, createdByUserId: actor.userId, createdAt: new Date(),
      },
      select: { id: true },
    });
    document = { id, fileName, sha256Hex };
  }

  if (!(await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, feeMilestoneId: milestone.id }, select: { id: true } }))) {
    const recipient = await resolveRecipient(tx, actor.firmId, agreement);
    if (!recipient) return { documentId: document.id, emailQueued: false };
    const total = amount(invoice.total, currency);
    const download = `Your official receipt voucher is available for authenticated download at /api/commercial/documents/${document.id}/download ` +
      `and is retained on your engagement record.\n\n${profile.legalName}`;
    const body = milestone.kind === 'ADVANCE'
      ? `Dear ${name},\n\nWe confirm that your advance of ${total} against invoice ${invoice.invoiceNumber} is now paid in full. ` +
        `The remaining balance is invoiced on delivery of the final report.\n\n${download}`
      : `Dear ${name},\n\nWe confirm that your final balance of ${total} against invoice ${invoice.invoiceNumber} is now paid in full. ` +
        `The engagement fee is now settled in full.\n\n${download}`;
    await tx.commercialNotification.create({
      data: {
        id: randomUUID(), firmId: actor.firmId, kind: 'RECEIPT', feeMilestoneId: milestone.id, practiceClientId: agreement.practiceClientId,
        documentId: document.id, offerSha256: document.sha256Hex, recipient: recipient.email, recipientContactId: recipient.contactId,
        recipientRoutingId: recipient.routingId, recipientAuthorityBasis: recipient.basis,
        subject: `Payment receipt ${document.fileName.replace('Receipt-', '').replace('.docx', '')} — ${profile.legalName}`, body, createdAt: new Date(),
      },
      select: { id: true },
    });
  }
  return { documentId: document.id, emailQueued: true };
}

/**
 * Source ResolveRecipientAsync: the client's current finance routing first, then its active primary contact, then the
 * originating lead's contact email. The recipient and the authority it was chosen under are frozen on the email.
 */
export async function resolveRecipient(tx: Tx, firmId: string, agreement: Agreement): Promise<Recipient | null> {
  const now = new Date();
  const asOf = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const validContact = { firmId, clientId: agreement.practiceClientId, isActive: true,
    AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: now } }] }, { OR: [{ validTo: null }, { validTo: { gte: now } }] }] };
  const routings = await tx.clientContactRouting.findMany({
    where: {
      firmId, clientId: agreement.practiceClientId, purpose: 'FINANCE', revokedAt: null, contact: validContact,
      AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: asOf } }] }, { OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOf } }] }],
    },
    orderBy: [{ isPrimaryForPurpose: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
    include: { contact: { select: { id: true, email: true } } },
  });
  const routed = paymentRecipient(routings, null, null);
  if (routed) return routed;
  const primary = await tx.clientContact.findFirst({ where: { ...validContact, clientPrimary: true }, select: { id: true, email: true } });
  const fallback = paymentRecipient([], primary, null);
  if (fallback) return fallback;

  const proposal = await tx.opportunityProposal.findFirst({ where: { firmId, id: agreement.proposalId }, select: { opportunityId: true } });
  if (!proposal) return null;
  const opportunity = await tx.opportunity.findFirst({ where: { firmId, id: proposal.opportunityId }, select: { leadId: true } });
  const lead = opportunity ? await tx.lead.findFirst({ where: { firmId, id: opportunity.leadId }, select: { contactEmail: true } }) : null;
  return paymentRecipient([], null, lead?.contactEmail);
}

// Queueing and worker delivery use the same finance routing precedence.
export function paymentRecipient(
  routings: readonly { id: string; contact: { id: string; email: string } }[],
  primary: { id: string; email: string } | null, leadEmail: string | null | undefined,
): Recipient | null {
  const routed = routings.find(r => /\S/u.test(r.contact.email));
  if (routed) return { email: routed.contact.email, contactId: routed.contact.id, routingId: routed.id, basis: 'CLIENT_FINANCE_ROUTING' };
  if (primary && /\S/u.test(primary.email)) return { email: primary.email, contactId: primary.id, routingId: null, basis: 'CLIENT_PRIMARY_CONTACT' };
  return leadEmail && /\S/u.test(leadEmail)
    ? { email: leadEmail, contactId: null, routingId: null, basis: 'PROSPECT_PRIMARY_CONTACT' }
    : null;
}

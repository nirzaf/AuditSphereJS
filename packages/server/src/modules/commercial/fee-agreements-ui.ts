import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { feeInvoiceAutomationPolicy } from '../../platform/fee-invoice-automation-config.js';
import { commercialFeeMilestoneLock } from '../../typed-sql/generated/sql.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { balanceMayBeInvoiced, balanceTriggerView, type BalanceTrigger } from './balance-trigger.js';
import { hasAcceptedTermsForFeeAgreement } from './engagement-letter-terms-ui.js';
import { firmCommercialAuthority, uiDate } from '../../platform/ui-scope.js';
import {
  BillingRefusal, billingAccountForClient, createInvoiceDraft, creditedOnInvoice, ensureBillingAccount, FEE_MILESTONE_SOURCE, financeAuthority,
  invoiceForSource, invoiceSummary, netAppliedToInvoice, normalizeMoney, INVOICE_POSTED, INVOICE_SENT, vatOn,
} from '../practice/public.js';
import type { BillingInvoiceSummary } from '../practice/public.js';
import { isCurrentAcceptedResponse, matchesAcceptedResponse } from './proposal-response-evidence.js';
import { lockFirm } from './proposals-ui.js';
import { advanceAmount, DEFAULT_ADVANCE_PERCENT, latestQuotation, matchesOfferPrice, QUOTATION_APPROVED } from './quotation-evidence.js';

/**
 * Fee agreements (source FeeAgreementService and FeeAgreementWorkspaceQuery, STE 4.1.3). One agreement per
 * accepted, converted proposal carries the approved quotation's fee exactly, with a 50% ADVANCE and a BALANCE
 * milestone; the agreed terms never change and the client's engagement is linked once. Creation repeats every
 * gate of the source: acceptance and conversion, the approved quotation equal to the accepted fee, the dispatch of
 * that exact quotation revision, and the immutable client response to that exact rendered offer.
 *
 * Authority is the firm-wide commercial authority, checked before and after every read and write. The finance
 * flag and the milestone invoices follow docs/parity D-P13 and D-P17: the source's client-scoped Finance Manager or
 * Finance Reviewer is a user whose role permits PRACTICE_MANAGE or PRACTICE_POST with a current grant naming this
 * client, or the whole firm, and no engagement.
 *
 * Each milestone is invoiced once through Practice billing (source IssueInvoiceAsync). The balance follows the
 * Engagement Partner's release of the signed report, or the signed letter's own trigger (R23-D01, D-P76).
 */
export type FeeMilestoneItem = {
  id: string; kind: string; amount: string; state: string; invoiceId: string | null; invoiceNumber: string | null;
  invoiceStatus: string | null; tax: string; allocated: string; outstanding: string; paidAt: string | null;
};
export type FeeEngagementOption = { id: string; serviceRoute: string; periodStart: string; periodEnd: string };
export type AdvanceInvoicePreparation = { state: string; message: string; reconciliationRequired: boolean };
export type BalanceDraftBlocker =
  'LINK_ENGAGEMENT' | 'ACCEPT_ENGAGEMENT_TERMS' | 'CLEAR_ADVANCE' | 'VERIFY_INTERNAL_PACKAGE_PUBLICATION';
export type FeeAgreementWorkspace = {
  proposalId: string; agreementId: string | null; clientId: string | null; engagementId: string | null; fee: string; currency: string;
  advancePercent: string; canCreate: boolean; canFinance: boolean; releaseRecorded: boolean; creationBlockers: string[];
  milestones: FeeMilestoneItem[]; engagements: FeeEngagementOption[]; advancePreparation: AdvanceInvoicePreparation;
  balanceDraftBlocker: BalanceDraftBlocker | null; balanceTrigger: BalanceTrigger | null; clientName: string | null;
};

type Client = Prisma.TransactionClient | typeof db;
export type Agreement = Prisma.EngagementFeeAgreementGetPayload<{ include: { milestones: true } }>;

export { advanceAmount, DEFAULT_ADVANCE_PERCENT };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const UNAVAILABLE = 'Fee agreement unavailable.';

/** The source endpoints answer 403 for scope.denied and 400 for every other refusal. */
const refuse = (code: string, message?: string) => new UiError(code === 'scope.denied' ? 403 : 400, code, message);
const unavailable = () => new UiError(403, 'scope.denied', UNAVAILABLE);
const authorized = (actor: StaffSessionActor, client: Client = db) => firmCommercialAuthority(actor, new Date(), client);
const finance = (actor: StaffSessionActor, clientId: string, client: Client = db) => financeAuthority(actor, 'BILLING', clientId, client);
const sameOffer = (a: string | null, b: string | null) => !!a && !!b && /\S/u.test(a) && /\S/u.test(b) && a.toLowerCase() === b.toLowerCase();

function reviewed(payload: unknown): boolean {
  return !!payload && typeof payload === 'object' && !Array.isArray(payload) && (payload as Record<string, unknown>).reviewed === true;
}

/**
 * Source AdvancePreparationAsync, from stored records only. With an advance invoice the source calls every status
 * other than DRAFT official, though its own DRAFT message says review and posting make an invoice official; per
 * docs/parity D-P18 an invoice still in review or approved but unposted is reported as a draft, and only a POSTED or
 * SENT invoice as official. The source's CANCELLED state has no command that produces it and is not ported.
 */
export async function advancePreparation(client: Client, agreement: Agreement | null, advanceInvoiceStatus: string | null): Promise<AdvanceInvoicePreparation> {
  const advance = agreement?.milestones.find(m => m.kind === 'ADVANCE');
  if (!agreement || !advance)
    return { state: 'NOT_APPLICABLE', message: 'Create the fee agreement to establish the 50% advance milestone.', reconciliationRequired: false };
  if (advance.invoiceId !== null)
    return advanceInvoiceStatus === INVOICE_POSTED || advanceInvoiceStatus === INVOICE_SENT
      ? { state: 'OFFICIAL_INVOICE', reconciliationRequired: false, message: `The advance invoice is ${advanceInvoiceStatus}. Delivery is recorded separately from posting.` }
      : { state: 'DRAFT_CREATED', reconciliationRequired: false, message: 'The advance invoice draft exists. Finance review and posting are still required before it is official.' };
  const letter = await client.commercialDocument.findFirst({
    where: { firmId: agreement.firmId, proposalId: agreement.proposalId, quotationVersionId: agreement.quotationVersionId, kind: 'ENGAGEMENT_LETTER' },
    select: { id: true },
  });
  if (!letter) return {
    state: 'AWAITING_ENGAGEMENT_LETTER', reconciliationRequired: false,
    message: 'Generate the Engagement Letter for this fee agreement\'s approved quotation before the advance invoice can be prepared.',
  };
  if (!(await hasAcceptedTermsForFeeAgreement(client, agreement))) return {
    state: 'AWAITING_ENGAGEMENT_TERMS_ACCEPTANCE', reconciliationRequired: false,
    message: 'Review and record client acceptance of the exact Engagement Letter terms pinned to this fee agreement before preparing the advance invoice.',
  };
  // Automatic drafting (D-P16): a blocked operation reads BLOCKED, any other unfinished one QUEUED, and otherwise the policy
  // decides. The policy counts only for the firm it names; the source's API reads one global flag.
  const statuses = (await client.feeInvoiceDraftOperation.findMany({ where: { firmId: agreement.firmId, milestoneId: advance.id }, select: { status: true } }))
    .map(row => row.status);
  if (statuses.some(status => status === 'AUTHORIZATION_BLOCKED' || status === 'BLOCKED' || status === 'DEAD_LETTER')) return {
    state: 'BLOCKED', reconciliationRequired: false,
    message: 'Automatic drafting was blocked. Finance must resolve the blocker before the draft can be retried.',
  };
  if (statuses.some(status => status !== 'COMPLETED'))
    return { state: 'QUEUED', reconciliationRequired: false, message: 'The advance invoice draft is queued. Queued is not yet a draft.' };
  const policy = feeInvoiceAutomationPolicy();
  return policy.enabled && policy.firmId === agreement.firmId.toLowerCase()
    ? { state: 'AWAITING_AUTOMATION', reconciliationRequired: false, message: 'Automatic drafting is enabled and will create one advance invoice draft.' }
    : {
      state: 'PENDING_AUTOMATION_DISABLED', reconciliationRequired: false,
      message: 'Advance-invoice preparation is pending: automatic drafting is disabled, so Finance must prepare the draft manually.',
    };
}

export type Milestone = Agreement['milestones'][number];

/**
 * Source IsMilestoneCurrentlyPaidAsync: a PAID marker is retained history, not proof that cash remains applied. The
 * milestone is currently paid only while its posted or sent invoice, for this client, currency and amount, still has
 * applied cash (and, for the balance, issued credit) covering the amount.
 */
export async function isCurrentlyPaid(client: Client, agreement: Pick<Agreement, 'firmId' | 'practiceClientId' | 'currency'>, milestone: Milestone,
  invoice?: BillingInvoiceSummary | null): Promise<boolean> {
  if (milestone.state !== 'PAID' || milestone.invoiceId === null) return false;
  const found = invoice ?? await invoiceSummary(client, agreement.firmId, milestone.invoiceId);
  const currency = agreement.currency.toUpperCase();
  if (!found || found.clientId !== agreement.practiceClientId || found.currency.toUpperCase() !== currency ||
      found.accountCurrency.toUpperCase() !== currency || !found.subtotal.equals(milestone.amount) ||
      (found.status !== INVOICE_POSTED && found.status !== INVOICE_SENT)) return false;
  let applied = await netAppliedToInvoice(client, agreement.firmId, found.id);
  if (milestone.kind === 'BALANCE') applied = applied.plus(await creditedOnInvoice(client, agreement.firmId, found.id));
  return applied.gte(found.total);
}

/** Source GetForProposalAsync's milestone views: invoice, current settlement, and the displayed state. */
async function projectMilestones(client: Client, agreement: Agreement): Promise<FeeMilestoneItem[]> {
  const ordered = [...agreement.milestones].sort((a, b) => (a.kind === 'ADVANCE' ? 0 : 1) - (b.kind === 'ADVANCE' ? 0 : 1));
  const items: FeeMilestoneItem[] = [];
  for (const milestone of ordered) {
    const invoice = milestone.invoiceId === null ? null : await invoiceSummary(client, agreement.firmId, milestone.invoiceId);
    let outstanding = milestone.amount;
    if (invoice) {
      const applied = await netAppliedToInvoice(client, agreement.firmId, invoice.id);
      outstanding = milestone.kind === 'ADVANCE'
        ? normalizeMoney(Prisma.Decimal.max(0, invoice.total.minus(applied)))
        : normalizeMoney(invoice.total.minus(applied).minus(await creditedOnInvoice(client, agreement.firmId, invoice.id)));
    }
    // The retained PAID milestone stays immutable history; the view shows current settlement.
    const state = milestone.state === 'PAID' && !(await isCurrentlyPaid(client, agreement, milestone, invoice)) ? 'INVOICED' : milestone.state;
    items.push({
      id: milestone.id, kind: milestone.kind, amount: milestone.amount.toFixed(6), state, invoiceId: milestone.invoiceId,
      invoiceNumber: invoice?.invoiceNumber ?? null, invoiceStatus: invoice?.status ?? null,
      tax: (invoice?.tax ?? new Prisma.Decimal(0)).toFixed(6), allocated: (invoice?.total ?? milestone.amount).minus(outstanding).toFixed(6), outstanding: outstanding.toFixed(6), paidAt: milestone.paidAt?.toISOString() ?? null,
    });
  }
  return items;
}

/**
 * R23-D01: the next prerequisite of the balance invoice, from the same scoped read snapshot. The balance follows the
 * Engagement Partner's committed release of the signed report, or the clause of the signed letter. This is not
 * authorization to draft or post.
 */
export async function balanceDraftBlocker(tx: Prisma.TransactionClient, agreement: Agreement | null,
  items: readonly FeeMilestoneItem[]): Promise<BalanceDraftBlocker | null> {
  const balance = items.find(item => item.kind === 'BALANCE');
  if (!agreement || !balance || balance.invoiceId !== null) return null;
  if (agreement.engagementId === null) return 'LINK_ENGAGEMENT';
  if (!(await hasAcceptedTermsForFeeAgreement(tx, agreement))) return 'ACCEPT_ENGAGEMENT_TERMS';
  // The existing milestone projection rechecks the actual applied payment, not just a historical PAID flag.
  if (!items.some(item => item.kind === 'ADVANCE' && item.state === 'PAID')) return 'CLEAR_ADVANCE';
  const { released, letterClause } = await balanceMayBeInvoiced(tx, agreement);
  return released || letterClause ? null : 'VERIFY_INTERNAL_PACKAGE_PUBLICATION';
}

/** Source ReadWithinSnapshotAsync: the fee projection of one authorized proposal inside the caller's RepeatableRead snapshot. */
export async function feeAgreementInSnapshot(tx: Prisma.TransactionClient, actor: StaffSessionActor, proposalId: string): Promise<FeeAgreementWorkspace> {
  if (!(await authorized(actor, tx))) throw unavailable();
  const p = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
  if (!p) throw unavailable();
  const opportunity = await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: p.opportunityId } });
  if (!opportunity || !(await tx.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId }, select: { id: true } }))) throw unavailable();
  const clientId = p.practiceClientId ?? opportunity.practiceClientId;
  const agreement = await tx.engagementFeeAgreement.findFirst({ where: { firmId: actor.firmId, proposalId }, include: { milestones: true } });

  const blockers: string[] = [];
  if (p.status !== 'ACCEPTED' || clientId === null)
    blockers.push('Record commercial acceptance and convert the proposal to a client before creating an agreement.');
  const quote = await latestQuotation(tx, actor.firmId, proposalId);
  if (!quote || quote.status !== QUOTATION_APPROVED || !matchesOfferPrice(quote, p))
    blockers.push('Approve the current quotation and match the accepted proposal fee.');
  if (p.status === 'ACCEPTED' && clientId !== null) {
    const dispatch = await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, proposalId, kind: 'PROPOSAL' } });
    if (p.sentAt === null || p.responseAt === null || !dispatch)
      blockers.push('Require a recorded dispatch and client response before creating the fee agreement.');
    else if (quote && dispatch.quotationVersionId !== quote.id)
      blockers.push('Dispatch the current approved quotation and record fresh client acceptance.');
    else if (!sameOffer(p.sentOfferSha256, dispatch.offerSha256) || !sameOffer(p.sentOfferSha256, p.responseOfferSha256))
      blockers.push('Record client acceptance against the exact dispatched offer identity.');
    else if (!(await isCurrentAcceptedResponse(tx, actor.firmId, p)))
      blockers.push('A current immutable response record and rendered offer are required before creating the fee agreement.');
  }
  const advance = advanceAmount(p.fee);
  if (advance.lte(0) || p.fee.minus(advance).lte(0)) blockers.push('The accepted fee must support positive advance and balance milestones.');
  const canFinance = clientId !== null && await finance(actor, clientId, tx);
  const engagements = clientId !== null && agreement?.engagementId == null
    ? await tx.engagement.findMany({
      where: { firmId: actor.firmId, clientId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100,
      select: { id: true, serviceRoute: true, name: true, periodStart: true, periodEnd: true },
    })
    : [];
  if (agreement && (agreement.milestones.length !== 2 || !['ADVANCE', 'BALANCE'].every(kind => agreement.milestones.filter(m => m.kind === kind).length === 1)))
    throw new UiError(403, 'gate.blocked', 'Fee milestones require reconciliation.');
  const items = agreement ? await projectMilestones(tx, agreement) : [];
  const client = clientId === null ? null
    : await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId }, select: { name: true, legalName: true } });
  return {
    proposalId, agreementId: agreement?.id ?? null, clientId, engagementId: agreement?.engagementId ?? null,
    fee: agreement ? agreement.agreedFee.toFixed(6) : p.fee.toFixed(6), currency: agreement?.currency ?? p.currency,
    advancePercent: agreement ? agreement.advancePercent.toFixed(4) : String(DEFAULT_ADVANCE_PERCENT),
    canCreate: blockers.length === 0 && !agreement, canFinance,
    releaseRecorded: !!agreement && (await balanceMayBeInvoiced(tx, agreement)).released, creationBlockers: blockers,
    milestones: items,
    engagements: engagements.map(e => ({ id: e.id, serviceRoute: e.serviceRoute ?? e.name, periodStart: uiDate(e.periodStart), periodEnd: uiDate(e.periodEnd) })),
    advancePreparation: await advancePreparation(tx, agreement, items.find(item => item.kind === 'ADVANCE')?.invoiceStatus ?? null),
    balanceDraftBlocker: await balanceDraftBlocker(tx, agreement, items), balanceTrigger: agreement && await balanceTriggerView(tx, agreement.firmId, agreement.id),
    clientName: client ? client.legalName ?? client.name : null,
  };
}

/** GET /proposals/{id}/fee-agreement (source FeeAgreementWorkspaceQuery.GetAsync). Every refusal answers 403. */
export async function feeAgreementWorkspace(actor: StaffSessionActor, proposalId: string): Promise<FeeAgreementWorkspace> {
  const view = await db.$transaction(tx => feeAgreementInSnapshot(tx, actor, proposalId), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!(await authorized(actor))) throw unavailable();
  if (view.canFinance && (view.clientId === null || !(await finance(actor, view.clientId)))) throw unavailable();
  return view;
}

/** Source EnsureReviewedAgreementWithinTransactionAsync; the caller holds the firm guard and has authorized. */
export async function ensureAgreement(tx: Prisma.TransactionClient, actor: StaffSessionActor, proposalId: string): Promise<string> {
  const existing = await tx.engagementFeeAgreement.findFirst({ where: { firmId: actor.firmId, proposalId }, select: { id: true } });
  if (existing) return existing.id;
  const proposal = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
  if (!proposal) throw refuse('scope.denied', 'Access denied.');
  if (proposal.status !== 'ACCEPTED' || proposal.sentAt === null || proposal.responseAt === null || proposal.practiceClientId === null)
    throw refuse('gate.blocked', 'A fee agreement needs an accepted proposal that has been converted to a client.');
  const quotation = await latestQuotation(tx, actor.firmId, proposalId);
  if (!quotation || quotation.status !== QUOTATION_APPROVED || !matchesOfferPrice(quotation, proposal))
    throw refuse('gate.blocked', 'The agreed fee must come from an approved quotation that matches the accepted proposal.');
  // A dispatched offer binds one quotation revision; a later approved revision needs a new dispatch and fresh acceptance.
  const dispatch = await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, proposalId, kind: 'PROPOSAL' } });
  if (!dispatch) throw refuse('gate.blocked', 'A recorded dispatch of the approved offer is required before creating the fee agreement.');
  if (dispatch.quotationVersionId !== quotation.id)
    throw refuse('revision.stale', 'The client accepted a different quotation revision than the current one; use a newly approved commercial revision with fresh acceptance before creating the fee agreement.');
  const response = await tx.proposalResponseRecord.findFirst({ where: { firmId: actor.firmId, proposalId } });
  const offer = dispatch.documentId ? await tx.commercialDocument.findFirst({ where: { firmId: actor.firmId, id: dispatch.documentId } }) : null;
  if (!matchesAcceptedResponse(proposal, dispatch, response, quotation, offer))
    throw refuse('generation.stale', 'A matching immutable client response to the exact current rendered offer is required before creating the fee agreement.');
  const advance = advanceAmount(proposal.fee);
  if (advance.lte(0) || proposal.fee.minus(advance).lte(0))
    throw refuse('gate.blocked', 'The agreed fee must support positive advance and balance milestones.');
  const createdAt = new Date();
  const agreement = await tx.engagementFeeAgreement.create({
    data: {
      id: randomUUID(), firmId: actor.firmId, proposalId, quotationVersionId: quotation.id, practiceClientId: proposal.practiceClientId,
      currency: proposal.currency.toUpperCase(), agreedFee: proposal.fee, advancePercent: DEFAULT_ADVANCE_PERCENT, createdByUserId: actor.userId, createdAt,
    },
    select: { id: true },
  });
  await tx.feeMilestone.createMany({
    data: [
      { id: randomUUID(), firmId: actor.firmId, agreementId: agreement.id, kind: 'ADVANCE', amount: advance, createdAt },
      { id: randomUUID(), firmId: actor.firmId, agreementId: agreement.id, kind: 'BALANCE', amount: proposal.fee.minus(advance), createdAt },
    ],
  });
  return agreement.id;
}

/** POST /proposals/{id}/fee-agreement {reviewed} (source CreateAgreementAsync): returns the agreement, existing or new. */
export async function createFeeAgreement(actor: StaffSessionActor, proposalId: string, payload: unknown): Promise<{ id: string }> {
  if (!reviewed(payload)) throw refuse('request.invalid');
  if (!(await authorized(actor))) throw refuse('scope.denied', 'Access denied.');
  const id = await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked', 'Firm safety state is unavailable.');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied', 'Access denied.');
    return ensureAgreement(tx, actor, proposalId);
  });
  return { id };
}

/** POST /fee-agreements/{id}/engagement {engagementId, reviewed} (source LinkEngagementAsync): links the client's engagement once. */
export async function linkFeeAgreementEngagement(actor: StaffSessionActor, agreementId: string, payload: unknown): Promise<void> {
  const engagementId = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>).engagementId : undefined;
  if (!reviewed(payload) || typeof engagementId !== 'string' || !GUID.test(engagementId) || engagementId === EMPTY_GUID) throw refuse('request.invalid');
  const engagement = engagementId.toLowerCase();
  if (!(await authorized(actor))) throw refuse('scope.denied', 'Access denied.');
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked', 'Firm safety state is unavailable.');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied', 'Access denied.');
    const agreement = await tx.engagementFeeAgreement.findFirst({ where: { firmId: actor.firmId, id: agreementId } });
    if (!agreement) throw refuse('scope.denied', 'Access denied.');
    if (agreement.engagementId === engagement) return;
    if (agreement.engagementId !== null) throw refuse('protected-state.denied', 'The agreement is already linked to an engagement.');
    const belongs = await tx.engagement.findFirst({ where: { firmId: actor.firmId, clientId: agreement.practiceClientId, id: engagement }, select: { id: true } });
    if (!belongs) throw refuse('scope.denied', 'Access denied.');
    const other = await tx.engagementFeeAgreement.findFirst({ where: { firmId: actor.firmId, engagementId: engagement, id: { not: agreement.id } }, select: { id: true } });
    if (other) throw refuse('gate.blocked', 'Another fee agreement is already linked to this engagement.');
    await tx.engagementFeeAgreement.update({ where: { id: agreement.id }, data: { engagementId: engagement }, select: { id: true } });
  });
}

/** The source FeeInvoiceFailure: { code } with 403 for scope.denied and 400 otherwise. */
const feeInvoiceFailure = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);

/** Source "{0:0.##}": at most two decimals, trailing zeros dropped. */
const percentText = (value: Prisma.Decimal) => value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toString();
/** Source ToString("N2", InvariantCulture): grouped thousands, two decimals. */
const amountText = (value: Prisma.Decimal) => {
  const [whole, fraction] = value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2).split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  return `${sign}${whole.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`;
};

/**
 * The body of source IssueInvoiceAsync inside the caller's transaction: takes the firm lock, rechecks the actor's
 * finance authority for the agreement's client, and drafts the milestone's invoice once (a repeat returns the linked
 * invoice). Refusals are UiError or BillingRefusal; the automatic drafting worker (D-P16) calls it with its finance identity.
 */
export async function draftFeeMilestoneInvoice(tx: Prisma.TransactionClient, actor: StaffSessionActor, agreementId: string,
  kind: 'ADVANCE' | 'BALANCE', releasedEngagementId?: string): Promise<string> {
  if (!(await lockFirm(tx, actor.firmId))) throw feeInvoiceFailure('gate.blocked');
  const agreement = await tx.engagementFeeAgreement.findFirst({ where: { firmId: actor.firmId, id: agreementId }, include: { milestones: true } });
  if (!agreement) throw feeInvoiceFailure('scope.denied');
  // On release the billing service checks the Partner's own committed release instead of a finance grant.
  if (releasedEngagementId ? agreement.engagementId !== releasedEngagementId : !(await finance(actor, agreement.practiceClientId, tx))) throw feeInvoiceFailure('scope.denied');
  const rows = await tx.$queryRawTyped(commercialFeeMilestoneLock(actor.firmId, agreementId, kind));
  const milestone = rows.length === 1 ? await tx.feeMilestone.findFirst({ where: { firmId: actor.firmId, id: rows[0].id } }) : null;
  if (!milestone) throw feeInvoiceFailure('gate.blocked');
  if (milestone.invoiceId !== null) return milestone.invoiceId;
  if (!(await hasAcceptedTermsForFeeAgreement(tx, agreement))) throw feeInvoiceFailure('gate.blocked');
  if (kind === 'BALANCE') {
    const advance = agreement.milestones.find(m => m.kind === 'ADVANCE');
    if (!advance || !(await isCurrentlyPaid(tx, agreement, advance))) throw feeInvoiceFailure('gate.blocked');
    const { released, letterClause } = await balanceMayBeInvoiced(tx, agreement);
    // On release the system leaves the balance alone when the signed letter sets another day.
    if (releasedEngagementId ? !released || letterClause : !released && !letterClause) throw feeInvoiceFailure('gate.blocked');
  }
  // A draft whose milestone link was never written keeps its source allocation: relink it.
  let invoiceId = await invoiceForSource(tx, actor.firmId, FEE_MILESTONE_SOURCE, milestone.id);
  if (invoiceId === null) {
    const account = await billingAccountForClient(tx, actor.firmId, agreement.practiceClientId);
    let accountId: string;
    if (!account) accountId = await ensureBillingAccount(tx, actor, agreement.practiceClientId, agreement.currency, releasedEngagementId);
    else if (account.currency.toUpperCase() !== agreement.currency.toUpperCase()) throw feeInvoiceFailure('gate.blocked');
    else accountId = account.id;
    const percent = kind === 'ADVANCE' ? agreement.advancePercent : new Prisma.Decimal(100).minus(agreement.advancePercent);
    const description = `${kind === 'ADVANCE' ? 'Advance' : 'Balance'} fee (${percentText(percent)}% of agreed fee ${amountText(agreement.agreedFee)} ${agreement.currency})`;
    // The full agreement identity keeps the number stable and unique across agreements.
    const invoiceNumber = `AGR-${agreement.id.replaceAll('-', '').toUpperCase()}-${kind === 'ADVANCE' ? 'ADV' : 'BAL'}`;
    invoiceId = await createInvoiceDraft(tx, actor, {
      billingAccountId: accountId, invoiceNumber, ...(releasedEngagementId && { releasedEngagementId }), tax: await vatOn(tx, actor.firmId, milestone.amount),
      lines: [{ description, quantity: new Prisma.Decimal(1), unitPrice: milestone.amount, sourceKind: FEE_MILESTONE_SOURCE, sourceId: milestone.id, sourceRevision: 1 }],
    });
  }
  await tx.feeMilestone.update({ where: { id: milestone.id }, data: { invoiceId, state: 'INVOICED' }, select: { id: true } });
  return invoiceId;
}

/**
 * POST /fee-agreements/{id}/advance-invoice and /balance-invoice {reviewed} (source IssueInvoiceAsync): drafts the
 * milestone's invoice once, through Practice billing, and links it to the milestone. Repeating the request returns the
 * same invoice. The balance needs the advance currently paid, and the released report or the letter's own trigger.
 */
export async function issueFeeInvoice(actor: StaffSessionActor, agreementId: string, kind: 'ADVANCE' | 'BALANCE', payload: unknown): Promise<{ id: string }> {
  if (!reviewed(payload)) throw feeInvoiceFailure('request.invalid');
  try {
    const first = await db.engagementFeeAgreement.findFirst({ where: { firmId: actor.firmId, id: agreementId } });
    if (!first) throw feeInvoiceFailure('scope.denied');
    if (!(await finance(actor, first.practiceClientId))) throw feeInvoiceFailure('scope.denied');
    const id = await db.$transaction(tx => draftFeeMilestoneInvoice(tx, actor, agreementId, kind));
    return { id };
  } catch (error) {
    if (error instanceof BillingRefusal) throw feeInvoiceFailure(error.code);
    throw error;
  }
}

/**
 * R23-D01: the release of the signed report drafts the balance invoice, if the advance is fully paid and the letter sets
 * no other day. Finance reviews and posts it. The release is already committed and stands whatever happens here;
 * finance can draft the invoice itself later.
 */
export async function draftBalanceOnRelease(actorId: string, engagementId: string): Promise<void> {
  try {
    const agreements = await db.engagementFeeAgreement.findMany({ where: { engagementId }, select: { id: true, firmId: true }, take: 2 });
    if (agreements.length !== 1) return;
    const { id, firmId } = agreements[0]!, actor: StaffSessionActor = { sessionId: '', userId: actorId, firmId, generation: '', staff: true, displayName: null, email: '' };
    await db.$transaction(tx => draftFeeMilestoneInvoice(tx, actor, id, 'BALANCE', engagementId));
  } catch (error) {
    if (error instanceof BillingRefusal || error instanceof UiError) return;
    new Logger('BalanceInvoice').error(`The balance invoice of released engagement ${engagementId} was not drafted: ${error instanceof Error ? error.name : 'unknown error'}`);
  }
}

import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { hasAcceptedTermsForFeeAgreement } from './engagement-letter-terms-ui.js';
import { clientAcceptanceAuthority, firmCommercialAuthority, uiDate } from '../../platform/ui-scope.js';
import { isCurrentAcceptedResponse, matchesAcceptedResponse } from './proposal-response-evidence.js';
import { lockFirm } from './proposals-ui.js';
import { latestQuotation, QUOTATION_APPROVED } from './quotation-evidence.js';

/**
 * Fee agreements (source FeeAgreementService and FeeAgreementWorkspaceQuery, STE 4.1.3). One agreement per
 * accepted, converted proposal carries the approved quotation's fee exactly, with a 50% ADVANCE and a BALANCE
 * milestone; the agreed terms never change and the client's engagement is linked once. Creation repeats every
 * gate of the source: acceptance and conversion, the approved quotation equal to the accepted fee, the dispatch of
 * that exact quotation revision, and the immutable client response to that exact rendered offer.
 *
 * Authority is the firm-wide commercial authority, checked before and after every read and write. The finance
 * flag follows docs/parity D-P13: the source's client-scoped Finance Manager or Finance Reviewer is a user whose
 * role permits PRACTICE_MANAGE with a current grant naming this client, or the whole firm, and no engagement.
 *
 * Invoicing and recording payment against the milestones need the billing and release
 * ports and are not served; the workspace reports only what the stored records show.
 */
export type FeeMilestoneItem = {
  id: string; kind: string; amount: string; state: string; invoiceId: string | null; invoiceNumber: string | null;
  invoiceStatus: string | null; allocated: string; outstanding: string; paidAt: string | null;
};
export type FeeEngagementOption = { id: string; serviceRoute: string; periodStart: string; periodEnd: string };
export type AdvanceInvoicePreparation = { state: string; message: string; reconciliationRequired: boolean };
export type FeeAgreementWorkspace = {
  proposalId: string; agreementId: string | null; clientId: string | null; engagementId: string | null; fee: string; currency: string;
  advancePercent: string; canCreate: boolean; canFinance: boolean; releaseRecorded: boolean; creationBlockers: string[];
  milestones: FeeMilestoneItem[]; engagements: FeeEngagementOption[]; advancePreparation: AdvanceInvoicePreparation; clientName: string | null;
};

type Client = Prisma.TransactionClient | typeof db;
type Agreement = Prisma.EngagementFeeAgreementGetPayload<{ include: { milestones: true } }>;

export const DEFAULT_ADVANCE_PERCENT = 50;
const CURRENCY_SCALE = 2;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const UNAVAILABLE = 'Fee agreement unavailable.';

/** The source endpoints answer 403 for scope.denied and 400 for every other refusal. */
const refuse = (code: string, message?: string) => new UiError(code === 'scope.denied' ? 403 : 400, code, message);
const unavailable = () => new UiError(403, 'scope.denied', UNAVAILABLE);
const authorized = (actor: StaffSessionActor, client: Client = db) => firmCommercialAuthority(actor, new Date(), client);
const finance = (actor: StaffSessionActor, clientId: string, client: Client = db) =>
  clientAcceptanceAuthority(actor, 'PRACTICE_MANAGE', clientId, new Date(), client);
/** Source MoneyPolicy.Normalize(fee * 50 / 100, CurrencyScale): banker's rounding to the currency scale. */
export const advanceAmount = (fee: Prisma.Decimal) =>
  fee.mul(DEFAULT_ADVANCE_PERCENT).div(100).toDecimalPlaces(CURRENCY_SCALE, Prisma.Decimal.ROUND_HALF_EVEN);
const sameOffer = (a: string | null, b: string | null) => !!a && !!b && /\S/u.test(a) && /\S/u.test(b) && a.toLowerCase() === b.toLowerCase();

function reviewed(payload: unknown): boolean {
  return !!payload && typeof payload === 'object' && !Array.isArray(payload) && (payload as Record<string, unknown>).reviewed === true;
}

/** Source AdvancePreparationAsync, from stored records only. */
async function advancePreparation(client: Client, agreement: Agreement | null): Promise<AdvanceInvoicePreparation> {
  const advance = agreement?.milestones.find(m => m.kind === 'ADVANCE');
  if (!agreement || !advance)
    return { state: 'NOT_APPLICABLE', message: 'Create the fee agreement to establish the 50% advance milestone.', reconciliationRequired: false };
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
  // The source's automatic advance-invoice drafting worker is not ported (docs/parity D-P16), so no drafting operation can
  // exist and drafting is reported as disabled, the source's state when AutomaticFeeInvoices:Enabled is off (its default).
  return {
    state: 'PENDING_AUTOMATION_DISABLED', reconciliationRequired: false,
    message: 'Advance-invoice preparation is pending: automatic drafting is disabled, so Finance must prepare the draft manually.',
  };
}

/** Source ReadWithinSnapshotAsync: the fee projection of one authorized proposal inside the caller's RepeatableRead snapshot. */
async function readWorkspace(tx: Prisma.TransactionClient, actor: StaffSessionActor, proposalId: string): Promise<FeeAgreementWorkspace> {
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
  if (!quote || quote.status !== QUOTATION_APPROVED || !quote.fee.equals(p.fee))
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
  // Milestone invoices come from the billing port; a milestone that names one cannot be projected here yet.
  if (agreement?.milestones.some(m => m.invoiceId !== null)) throw new UiError(403, 'gate.blocked', 'Fee milestones require reconciliation.');
  const client = clientId === null ? null
    : await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId }, select: { name: true, legalName: true } });
  const milestones = agreement ? [...agreement.milestones].sort((a, b) => (a.kind === 'ADVANCE' ? 0 : 1) - (b.kind === 'ADVANCE' ? 0 : 1)) : [];
  return {
    proposalId, agreementId: agreement?.id ?? null, clientId, engagementId: agreement?.engagementId ?? null,
    fee: agreement ? agreement.agreedFee.toFixed(6) : p.fee.toFixed(6), currency: agreement?.currency ?? p.currency,
    advancePercent: agreement ? agreement.advancePercent.toFixed(4) : String(DEFAULT_ADVANCE_PERCENT),
    canCreate: blockers.length === 0 && !agreement, canFinance,
    // No release record exists in this application yet, so none is recorded for the linked engagement.
    releaseRecorded: false, creationBlockers: blockers,
    milestones: milestones.map(m => ({
      id: m.id, kind: m.kind, amount: m.amount.toFixed(6), state: m.state, invoiceId: null, invoiceNumber: null, invoiceStatus: null,
      allocated: new Prisma.Decimal(0).toFixed(6), outstanding: m.amount.toFixed(6), paidAt: m.paidAt?.toISOString() ?? null,
    })),
    engagements: engagements.map(e => ({ id: e.id, serviceRoute: e.serviceRoute ?? e.name, periodStart: uiDate(e.periodStart), periodEnd: uiDate(e.periodEnd) })),
    advancePreparation: await advancePreparation(tx, agreement), clientName: client ? client.legalName ?? client.name : null,
  };
}

/** GET /proposals/{id}/fee-agreement (source FeeAgreementWorkspaceQuery.GetAsync). Every refusal answers 403. */
export async function feeAgreementWorkspace(actor: StaffSessionActor, proposalId: string): Promise<FeeAgreementWorkspace> {
  const view = await db.$transaction(tx => readWorkspace(tx, actor, proposalId), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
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
  if (!quotation || quotation.status !== QUOTATION_APPROVED || !quotation.fee.equals(proposal.fee))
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

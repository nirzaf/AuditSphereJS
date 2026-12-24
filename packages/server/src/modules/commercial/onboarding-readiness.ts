import { Prisma, type Engagement, type OpportunityProposal } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { engagementCommercialAuthority, uiServiceRoute } from '../../platform/ui-scope.js';
import { activationEligibleInSnapshot, canReviewActivation } from '../governance/public.js';
import { currentDataPlace, DATA_PLACE_REQUIRED } from './client-data-place.js';
import { hasCurrentLetterAcceptance } from './engagement-letter-terms-ui.js';
import { coversOpportunity, latestEngagementRiskDecision } from './engagement-risk-evidence.js';
import { feeAgreementInSnapshot, type FeeAgreementWorkspace } from './fee-agreements-ui.js';
import { isCurrentAcceptedResponse } from './proposal-response-evidence.js';
import { latestQuotation, matchesOfferPrice, QUOTATION_APPROVED } from './quotation-evidence.js';
import { resolveEngagementLetterTemplate } from './service-routes.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Quotation = Awaited<ReturnType<typeof latestQuotation>>;
type Decision = Awaited<ReturnType<typeof latestEngagementRiskDecision>>;
type Blocker = { code: string; label: string };
type Action = { key: string; label: string; href: string };
type Display = 'PENDING' | 'APPROVED' | 'AWAITING_EVIDENCE' | 'STALE' | 'REJECTED';
type ClientStatus = 'CURRENT' | 'AWAITING_CLIENT' | 'NOT_DISPATCHED' | 'DECLINED' | 'SUPERSEDED' | 'STALE' | 'QUOTATION_NOT_APPROVED';
type PartnerStatus = 'CURRENT' | 'MISSING' | 'STALE' | 'CONDITIONAL' | 'DECLINED' | 'DEFERRED' | 'UNAVAILABLE';
const display: Record<ClientStatus | PartnerStatus, Display> = {
  CURRENT: 'APPROVED', AWAITING_CLIENT: 'AWAITING_EVIDENCE', NOT_DISPATCHED: 'PENDING',
  DECLINED: 'REJECTED', SUPERSEDED: 'STALE', STALE: 'STALE', QUOTATION_NOT_APPROVED: 'PENDING',
  MISSING: 'PENDING', CONDITIONAL: 'PENDING', DEFERRED: 'PENDING', UNAVAILABLE: 'AWAITING_EVIDENCE',
};

const denied = () => new UiError(403, 'scope.denied', 'Engagement unavailable.');
function revision(value: bigint | undefined) {
  if (value === undefined) return null;
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new UiError(409, 'gate.blocked', 'The evidence revision cannot be displayed exactly.');
  return result;
}

// A malformed or ambiguous link cannot fall back to an unrelated accepted proposal.
export async function resolveProposal(tx: Tx, e: Engagement) {
  const { firmId, clientId, serviceRoute, periodStart, periodEnd } = e;
  if (!serviceRoute || !periodStart || !periodEnd) return null;
  const links = await tx.engagementFeeAgreement.findMany({
    where: { firmId, engagementId: e.id }, select: { practiceClientId: true, proposalId: true }, take: 2,
  });
  if (links.length > 1 || (links[0] && links[0].practiceClientId !== clientId)) return null;
  return tx.opportunityProposal.findFirst({
    where: {
      firmId, practiceClientId: clientId, periodStart, periodEnd, ...(links[0] ? { id: links[0].proposalId } : {}),
      opportunity: { firmId, serviceRoute, periodStart, periodEnd },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

async function commercialCard(tx: Tx, proposal: OpportunityProposal | null, quote: Quotation, blockers: Blocker[]) {
  const sent = proposal?.sentAt ? proposal : null;
  const card = (status: ClientStatus, label: string, code?: string, reason?: string) => {
    if (code) blockers.push({ code, label: reason ?? label });
    return {
      status, label, displayStatus: display[status], owner: proposal?.respondentName ?? null,
      evidenceHref: proposal ? `/app/practice/proposals/${proposal.id}` : null,
      fee: sent?.fee.toFixed(6) ?? null, currency: sent?.currency ?? null,
      quotationRevision: sent ? revision(quote?.revision) : null,
      respondedAtUtc: sent && ['ACCEPTED', 'DECLINED'].includes(sent.status) ? sent.responseAt?.toISOString() ?? null : null,
      offerSha256Prefix: sent?.sentOfferSha256 && sent.sentOfferSha256.length >= 12 ? sent.sentOfferSha256.slice(0, 12) : null,
    };
  };
  switch (sent?.status) {
    case 'DECLINED':
      return card('DECLINED', 'Client declined the dispatched offer.', 'CLIENT_OFFER_DECLINED',
        'The client declined the dispatched offer; revise and resend or close the opportunity.');
    case 'SUPERSEDED':
      return card('SUPERSEDED', 'The dispatched offer was superseded.', 'CLIENT_ACCEPTANCE_STALE',
        'The dispatched offer was superseded; the client must accept the current offer.');
    case 'SENT':
      return card('AWAITING_CLIENT', "Awaiting the client's response to the dispatched offer.", 'CLIENT_ACCEPTANCE_REQUIRED',
        'Client commercial acceptance of the dispatched offer is required.');
    case 'ACCEPTED':
      if (await isCurrentAcceptedResponse(tx, sent.firmId, sent))
        return card('CURRENT', 'The client accepted the exact current offer.');
      if (quote?.status !== QUOTATION_APPROVED || !matchesOfferPrice(quote, sent))
        return card('QUOTATION_NOT_APPROVED', 'The current quotation is not approved for this fee.', 'QUOTATION_NOT_APPROVED',
          'Approve the current quotation and match the accepted fee before the offer can stand.');
      return card('STALE', "The client's acceptance cites a different offer or quotation revision.", 'CLIENT_ACCEPTANCE_STALE',
        'Client acceptance does not cite the current dispatched offer; re-record acceptance against the exact current offer.');
    default:
      return card('NOT_DISPATCHED', 'The offer has not been dispatched to the client.', 'CLIENT_ACCEPTANCE_REQUIRED',
        'Dispatch the approved offer to the client.');
  }
}

async function partnerCard(tx: Tx, e: Engagement, decision: Decision, proposal: OpportunityProposal | null, blockers: Blocker[]) {
  const { firmId, clientId } = e;
  const decider = decision?.decidedByUserId ? await tx.user.findFirst({
    where: { id: decision.decidedByUserId, OR: [{ grants: { some: { firmId } } }, { memberships: { some: { firmId } } }] },
    select: { displayName: true },
  }) : null;
  const card = (status: PartnerStatus, label: string, code?: string, reason?: string) => {
    if (code) blockers.push({ code, label: reason ?? label });
    return {
      status, label, displayStatus: display[status], serviceRoute: uiServiceRoute(e),
      decidedAtUtc: decision?.decidedAt?.toISOString() ?? null, decidedByName: status === 'MISSING' ? null : decider?.displayName ?? null,
      generation: revision(decision?.generation), evidenceHref: `/app/clients/${clientId}/assessment`,
    };
  };
  if (!decision || (decision.decision === 'Accepted' && (!decision.decidedByUserId || !decision.decidedAt)))
    return card('MISSING', 'No unconditional Partner risk clearance is recorded for this service.', 'PARTNER_ACCEPTANCE_REQUIRED');
  if (decision.decision === 'Declined')
    return card('DECLINED', 'Partner declined the risk clearance.', 'PARTNER_ACCEPTANCE_DECLINED',
      'The Partner declined the risk clearance for this service.');
  if (decision.decision === 'AcceptedWithConditions' || (decision.decision === 'Accepted' && decision.conditions?.trim()))
    return card('CONDITIONAL', 'Partner clearance is conditional.', 'PARTNER_ACCEPTANCE_CONDITIONAL',
      'The latest Partner decision is conditional; only an unconditional clearance opens the letter.');
  if (decision.decision !== 'Accepted')
    return card('DEFERRED', 'Partner decision is deferred.', 'PARTNER_ACCEPTANCE_REQUIRED',
      'The latest Partner decision is deferred; an unconditional clearance is required.');
  const client = await tx.client.findFirst({ where: { firmId, id: clientId }, select: { inputGeneration: true } });
  if (!client) return card('UNAVAILABLE', 'Client safety state unavailable.', 'SAFETY_STATE_UNAVAILABLE',
    'The client safety state is unavailable, so the risk clearance cannot be confirmed.');
  if (proposal && !coversOpportunity(decision, proposal.opportunityId))
    return card('STALE', 'Partner clearance belongs to another opportunity.', 'PARTNER_ACCEPTANCE_STALE');
  if (decision.generation !== client.inputGeneration)
    return card('STALE', 'Partner clearance predates the current client inputs.', 'PARTNER_ACCEPTANCE_STALE',
      'The Partner risk clearance is stale: client inputs changed since it was given.');
  return card('CURRENT', 'Unconditional Partner risk clearance is current.');
}

async function letterCard(tx: Tx, e: Engagement, proposal: OpportunityProposal | null, quote: Quotation,
  currentDecision: Decision, blockers: Blocker[]) {
  const { firmId } = e;
  const letter = proposal && await tx.commercialDocument.findFirst({
    where: { firmId, proposalId: proposal.id, kind: 'ENGAGEMENT_LETTER' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, acceptanceDecisionId: true, quotationVersionId: true },
  });
  const card = (status: 'ISSUED' | 'TERMS_UNACCEPTED' | 'STALE' | 'NOT_ELIGIBLE' | 'ELIGIBLE', label: string) =>
    ({ status, label, documentId: letter?.id ?? null });
  if (letter && proposal) {
    if (!currentDecision || letter.acceptanceDecisionId !== currentDecision.id || !quote || letter.quotationVersionId !== quote.id) {
      blockers.push({ code: 'LETTER_STALE', label: 'The issued engagement letter belongs to an earlier clearance or quotation revision; a new approved revision is needed.' });
      return card('STALE', 'The issued letter is stale for the current evidence.');
    }
    if (await hasCurrentLetterAcceptance(tx, firmId, proposal.id, letter.id, currentDecision.id))
      return card('ISSUED', 'Partner-authorized engagement letter was dispatched and its separate client terms acceptance is recorded.');
    blockers.push({ code: 'LETTER_TERMS_NOT_ACCEPTED', label: 'The exact engagement letter still needs Partner authorization, recorded dispatch to the designated signatory and separate client terms acceptance with source evidence.' });
    return card('TERMS_UNACCEPTED', 'The generated letter is current, but separate client terms acceptance is not recorded.');
  }
  blockers.push({ code: 'LETTER_NOT_ISSUED', label: 'Engagement letter not generated for the current accepted offer.' });
  if (!currentDecision || !proposal)
    return card('NOT_ELIGIBLE', "Both approval keys must be current, on the engagement's service route, before a letter can be issued.");
  if (!e.serviceRoute || !resolveEngagementLetterTemplate(e.serviceRoute))
    return card('NOT_ELIGIBLE', 'No engagement letter template is configured for this service route.');
  if (!await tx.firmCommercialProfile.findFirst({ where: { firmId }, select: { id: true } }))
    return card('NOT_ELIGIBLE', 'Configure the firm commercial profile before the letter can be generated.');
  if (!await tx.firmSealSpecimen.findFirst({ where: { firmId }, select: { id: true } }))
    return card('NOT_ELIGIBLE', 'Register the official firm seal before the letter can be generated.');
  if (!await currentDataPlace(tx, firmId)) return card('NOT_ELIGIBLE', DATA_PLACE_REQUIRED);
  return card('ELIGIBLE', 'Both keys, the template, the profile and the seal are ready. Only a firm-wide Partner with a registered signature can generate the letter.');
}

function advanceCard(fee: FeeAgreementWorkspace | null, engagementId: string, blockers: Blocker[], actions: Action[]) {
  const advance = fee?.milestones.find(m => m.kind === 'ADVANCE');
  const card = (status: 'NO_AGREEMENT' | 'NOT_LINKED' | 'PAID' | 'PARTIALLY_ALLOCATED' | 'INVOICED_UNPAID' | 'NOT_INVOICED', label: string) => ({
    status, label, amount: advance?.amount ?? null, allocated: advance?.allocated ?? null, outstanding: advance?.outstanding ?? null,
    invoiceStatus: advance?.invoiceStatus ?? null, currency: fee?.currency ?? null, advancePercent: fee?.advancePercent ?? null,
    preparationState: fee?.advancePreparation.state ?? 'NOT_APPLICABLE',
  });
  if (!fee?.agreementId || !advance) {
    blockers.push({ code: 'FEE_AGREEMENT_REQUIRED', label: 'Create the fee agreement and its 50% advance milestone.' });
    return card('NO_AGREEMENT', 'No fee agreement yet; the 50% advance milestone is not established.');
  }
  if (fee.engagementId !== engagementId) {
    const label = 'Link the fee agreement to this engagement.';
    blockers.push({ code: 'FEE_AGREEMENT_NOT_LINKED', label });
    actions.push({ key: 'OPEN_FEE_AGREEMENT', label: 'Link the fee agreement to this engagement', href: `/app/practice/proposals/${fee.proposalId}` });
    return card('NOT_LINKED', 'The fee agreement is not linked to this engagement; activation refuses an unlinked agreement.');
  }
  if (advance.state === 'PAID') return card('PAID', 'Advance is paid and allocated; the milestone is marked paid.');
  blockers.push({ code: 'ADVANCE_NOT_ALLOCATED', label: `Advance payment is not fully allocated: ${advance.outstanding} outstanding.` });
  actions.push({ key: 'OPEN_FINANCE', label: 'Prepare and allocate the advance invoice in finance', href: '/app/finance' });
  if (new Prisma.Decimal(advance.allocated).gt(0))
    return card('PARTIALLY_ALLOCATED', `Advance partly allocated; ${advance.outstanding} outstanding.`);
  return advance.invoiceId ? card('INVOICED_UNPAID', 'Advance invoice exists; no receipt is allocated yet.')
    : card('NOT_INVOICED', 'Advance invoice not yet prepared.');
}

async function hasSignature(tx: Tx, actor: Actor) {
  return !!await tx.signatureSpecimen.findFirst({
    where: { firmId: actor.firmId, userId: actor.userId, revokedAt: null }, select: { id: true },
  });
}

async function snapshot(tx: Tx, actor: Actor, engagementId: string) {
  const at = new Date();
  if (!actor.staff || !await engagementCommercialAuthority(actor, engagementId, at, tx)) throw denied();
  const { firmId } = actor;
  const e = await tx.engagement.findFirst({ where: { firmId, id: engagementId } });
  if (!e) throw denied();
  const { clientId } = e;
  const blockers: Blocker[] = [];
  const nextActions: Action[] = [];
  const proposal = await resolveProposal(tx, e);
  const quote = proposal && await latestQuotation(tx, firmId, proposal.id);
  const clientApproval = await commercialCard(tx, proposal, quote, blockers);
  const href = clientApproval.evidenceHref;
  if (clientApproval.status !== 'CURRENT' && href)
    nextActions.push({ key: 'OPEN_PROPOSAL', label: 'Review the dispatched offer and client response', href });

  const decision = await latestEngagementRiskDecision(tx, firmId, e);
  const partnerRisk = await partnerCard(tx, e, decision, proposal, blockers);
  if (partnerRisk.status !== 'CURRENT')
    nextActions.push({ key: 'OPEN_ACCEPTANCE', label: 'Review the acceptance checklist and risk clearance', href: partnerRisk.evidenceHref });
  const cleared = clientApproval.status === 'CURRENT' && partnerRisk.status === 'CURRENT';
  const engagementLetter = await letterCard(tx, e, proposal, quote, cleared ? decision : null, blockers);
  const canGenerateLetter = engagementLetter.status === 'ELIGIBLE' && await hasSignature(tx, actor);
  if (canGenerateLetter && href) nextActions.push({ key: 'OPEN_LETTER', label: 'Generate the Engagement Letter', href });

  const fee = proposal && await feeAgreementInSnapshot(tx, actor, proposal.id);
  const advancePayment = advanceCard(fee, engagementId, blockers, nextActions);
  const scope = { firmId, clientId, engagementId };
  const holds = await tx.engagementHold.findMany({
    where: { ...scope, releasedAt: null }, select: { reason: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  for (const hold of holds) blockers.push({ code: 'ENGAGEMENT_HOLD_OPEN', label: `Open hold: ${hold.reason}` });

  // The retained activation and current evidence answer different questions after a recall.
  const active = !!await tx.engagementActivation.findFirst({ where: scope, select: { id: true } });
  const canActivate = !active && await canReviewActivation(tx, actor, engagementId, clientId);
  if (!active && !blockers.length && !await activationEligibleInSnapshot(tx, actor, e))
    blockers.push({ code: 'ACTIVATION_BLOCKED', label: 'Activation is not yet available.' });
  const activation = active ? { status: 'ACTIVE', label: 'Engagement is activated.' }
    : blockers.length ? { status: 'BLOCKED', label: blockers[0]!.label }
      : { status: 'READY_FOR_REVIEW', label: canActivate
        ? 'Every card is satisfied. Open the reviewed activation; it re-checks every guard before it activates.'
        : 'Every card is satisfied. A Partner on this engagement must open the reviewed activation.' };
  if (activation.status === 'READY_FOR_REVIEW' && canActivate)
    nextActions.push({ key: 'REVIEW_ACTIVATION', label: 'Review and activate the engagement', href: `/app/engagements/${engagementId}/activation` });
  return {
    engagementId, clientId, serviceRoute: uiServiceRoute(e), clientApproval, partnerRisk, engagementLetter, advancePayment,
    activation, canGenerateLetter, canActivate, blockers, nextActions, evaluatedAtUtc: at.toISOString(),
  };
}

/** WF-03 uses a single business snapshot. Revalidate authority after it closes, without mixing evidence from two reads. */
export async function onboardingReadiness(actor: Actor, engagementId: string) {
  const report = await db.$transaction(tx => snapshot(tx, actor, engagementId), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000,
  });
  if (!await engagementCommercialAuthority(actor, engagementId) || (report.canGenerateLetter && !await hasSignature(db, actor)) ||
      (report.canActivate && !await canReviewActivation(db, actor, engagementId, report.clientId))) throw denied();
  return report;
}

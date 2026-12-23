import type { Engagement, Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { latestEngagementRiskDecision } from './engagement-risk-evidence.js';
import { hasAcceptedTermsForFeeAgreement, letterTermsWorkspace } from './engagement-letter-terms-ui.js';
import { matchesFeeSplit } from './quotation-evidence.js';
import { isCurrentlyPaid } from './fee-agreements-ui.js';
import { isCurrentAcceptedResponse } from './proposal-response-evidence.js';
import { latestQuotation } from './quotation-evidence.js';

type Tx = Prisma.TransactionClient;
type Agreement = Prisma.EngagementFeeAgreementGetPayload<{ include: { proposal: true; milestones: true } }>;

async function commercialKey(tx: Tx, e: Engagement, agreement: Agreement) {
  const { firmId, clientId, serviceRoute, periodStart, periodEnd } = e;
  const { proposal, proposalId, quotationVersionId } = agreement;
  if (!serviceRoute || !periodStart || !periodEnd || agreement.practiceClientId !== clientId ||
      proposal.practiceClientId !== clientId || proposal.periodStart.getTime() !== periodStart.getTime() ||
      proposal.periodEnd.getTime() !== periodEnd.getTime() || !proposal.fee.equals(agreement.agreedFee) ||
      proposal.currency.toUpperCase() !== agreement.currency.toUpperCase()) return null;
  const opportunity = await tx.opportunity.findFirst({
    where: { firmId, id: proposal.opportunityId, practiceClientId: clientId, serviceRoute, periodStart, periodEnd },
  });
  if (!opportunity || !await isCurrentAcceptedResponse(tx, firmId, proposal)) return null;
  const quotation = await latestQuotation(tx, firmId, proposalId);
  if (!quotation || quotation.id !== quotationVersionId) return null;
  const dispatch = await tx.commercialNotification.findFirst({ where: { firmId, proposalId, quotationVersionId, kind: 'PROPOSAL' } });
  if (!dispatch?.offerSha256) return null;
  const response = await tx.proposalResponseRecord.findFirst({ where: { firmId, proposalId, commercialNotificationId: dispatch.id } });
  if (!response) return null;
  const approvals = await tx.quotationApproval.findMany({
    where: { firmId, quotationVersionId, revocation: null }, orderBy: { id: 'asc' }, select: { id: true },
  });
  return {
    feeAgreementId: agreement.id, proposalId, proposalRevision: String(proposal.revision),
    quotationVersionId, quotationRevision: String(quotation.revision), quotationApprovalIds: approvals.map(row => row.id),
    dispatchId: dispatch.id, offerSha256: dispatch.offerSha256, responseId: response.id, acceptedAt: response.recordedAt.toISOString(),
  };
}

export async function paidAdvance(tx: Tx, agreement: Agreement) {
  const advance = agreement.milestones.find(row => row.kind === 'ADVANCE');
  return !!advance && matchesFeeSplit(agreement) &&
    await isCurrentlyPaid(tx, agreement, advance);
}

/** Resolve both independent keys and the allocated advance in the caller's transaction. */
export async function activationEvidence(tx: Tx, actor: StaffSessionActor, e: Engagement) {
  const firmId = actor.firmId;
  const risk = await latestEngagementRiskDecision(tx, firmId, e);
  const decision = risk && {
    id: risk.id, decision: risk.decision, path: risk.path, generation: String(risk.generation), decidedAt: risk.decidedAt?.toISOString() ?? null,
  };
  const links = await tx.engagementFeeAgreement.findMany({
    where: { firmId, engagementId: e.id }, include: { proposal: true, milestones: true }, take: 2, orderBy: { id: 'asc' },
  });
  const agreement = links.length === 1 ? links[0] : null;
  const advance = agreement?.milestones.find(row => row.kind === 'ADVANCE');
  const advancePaid = !!agreement && await paidAdvance(tx, agreement);
  const commercial = agreement && await commercialKey(tx, e, agreement);
  const letterTerms = agreement && commercial && await letterTermsWorkspace(actor, agreement.proposal, tx);
  const acceptedTerms = !!(agreement && letterTerms?.status === 'ACCEPTED' && await hasAcceptedTermsForFeeAgreement(tx, agreement));
  const unconditional = !!(risk && risk.decision === 'Accepted' && risk.decidedAt && risk.decidedByUserId &&
    !risk.conditions?.trim() && (!risk.opportunityId || !agreement || risk.opportunityId === agreement.proposal.opportunityId));
  return {
    decision, unconditional, commercial, letterTerms, acceptedTerms, advancePaid, linked: links.map(row => row.id),
    advance: advance && agreement ? { id: advance.id, invoiceId: advance.invoiceId, receiptId: advance.receiptId,
      currency: agreement.currency, amount: advance.amount.toFixed(6) } : null,
  };
}

/** Readiness is not an invitation or a portal grant. Never retarget another proposal's contact. */
export async function activatePortalIntent(tx: Tx, e: Engagement, sourceProposalId: string, at: Date) {
  const where = { firmId: e.firmId, clientId: e.clientId, sourceProposalId, state: 'AWAITING_ACCEPTANCE', activatedEngagementId: null };
  const intent = await tx.clientPortalIntent.findFirst({ where, include: { clientContact: true } });
  if (!intent) return;
  const contact = intent.clientContact;
  if (!contact.isActive || (contact.validFrom && contact.validFrom > at) || (contact.validTo && contact.validTo <= at) ||
      contact.email?.trim().toLowerCase() !== intent.recipientEmail.trim().toLowerCase()) return;
  await tx.clientPortalIntent.updateMany({
    where: { ...where, id: intent.id }, data: { state: 'READY_TO_INVITE', activatedEngagementId: e.id, updatedAt: at },
  });
}

// Current risk is separate from the historical decision cited by the issued letter. Neither a
// persisted intent state nor an old activation by itself is sufficient after an input change.
async function onboardingCleared(tx: Tx, firmId: string, clientId: string, engagementId: string, proposalId: string) {
  const scope = { firmId, clientId, engagementId };
  if (!await tx.engagementActivation.findFirst({ where: scope, select: { id: true } })) return false;
  const e = await tx.engagement.findFirst({ where: { firmId, clientId, id: engagementId } });
  const client = await tx.client.findFirst({ where: { firmId, id: clientId }, select: { inputGeneration: true, status: true } });
  if (!e || !client || client.status === 'ARCHIVED' || ['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'].includes(e.state)) return false;
  const risk = await latestEngagementRiskDecision(tx, firmId, e);
  if (!risk || risk.decision !== 'Accepted' || !risk.decidedByUserId || !risk.decidedAt ||
      risk.conditions?.trim() || risk.generation !== client.inputGeneration) return false;
  const agreements = await tx.engagementFeeAgreement.findMany({
    where: { firmId, engagementId }, include: { proposal: true, milestones: true }, take: 2,
  });
  const agreement = agreements[0];
  if (agreements.length !== 1 || agreement.proposalId !== proposalId ||
      !await commercialKey(tx, e, agreement) || !await paidAdvance(tx, agreement) ||
      !await hasAcceptedTermsForFeeAgreement(tx, agreement)) return false;
  const letter = await tx.commercialDocument.findFirst({
    where: { firmId, proposalId, quotationVersionId: agreement.quotationVersionId, kind: 'ENGAGEMENT_LETTER' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { signatureSpecimen: { select: { userId: true } }, firmSealSpecimenId: true, createdByUserId: true,
      commercialAcceptedAt: true, acceptanceDecisionId: true, createdAt: true },
  });
  if (!letter?.acceptanceDecisionId || !letter.firmSealSpecimenId || letter.signatureSpecimen?.userId !== letter.createdByUserId ||
      !letter.commercialAcceptedAt || letter.commercialAcceptedAt.getTime() !== agreement.proposal.responseAt?.getTime()) return false;
  const original = await tx.clientAcceptanceDecision.findFirst({
    where: { firmId, clientId, id: letter.acceptanceDecisionId }, select: { conditions: true, decidedAt: true },
  });
  return !!original?.decidedAt && original.decidedAt <= letter.createdAt && !original.conditions?.trim();
}

/**
 * Conversion binds operational access to one engagement and one accepted proposal.
 * Older portal memberships have no conversion intent and keep the original payment gate.
 */
export async function commercialOnboardingCleared(tx: Tx, scope: { firmId: string; clientId: string; engagementId: string; advanceClearedAt?: Date | null }, now = new Date()) {
  // Staff scope checks lack a membership. Portal grants must already be effective.
  if (scope.advanceClearedAt !== undefined && (!scope.advanceClearedAt || scope.advanceClearedAt > now)) return false;
  const { firmId, clientId, engagementId } = scope;
  const intent = await tx.clientPortalIntent.findUnique({
    where: { firmId_clientId: { firmId, clientId } },
    select: { activatedEngagementId: true, sourceProposalId: true },
  });
  return !intent || (intent.activatedEngagementId === engagementId &&
    await onboardingCleared(tx, firmId, clientId, engagementId, intent.sourceProposalId));
}

export async function portalIntentView(tx: Tx, firmId: string, clientId: string) {
  const intent = await tx.clientPortalIntent.findFirst({ where: { firmId, clientId } });
  if (!intent) return null;
  const { activatedEngagementId, sourceProposalId, recipientEmail, updatedAt } = intent;
  const cleared = !!activatedEngagementId && await onboardingCleared(tx, firmId, clientId, activatedEngagementId, sourceProposalId);
  // Membership is engagement-specific here. A proposal-only invitation, a different period or
  // a closed operational membership cannot establish access to the newly activated engagement.
  const contactHasClientAccess = cleared && !!activatedEngagementId && !!await tx.portalMembership.findFirst({
    where: { firmId, clientId, engagementId: activatedEngagementId, advanceClearedAt: { lte: new Date() },
      releasedAt: null, revokedAt: null, archivedAt: null,
      portalUser: { active: true, email: { equals: recipientEmail, mode: 'insensitive' } } }, select: { id: true },
  });
  return { state: !cleared ? 'AWAITING_ACCEPTANCE' : contactHasClientAccess ? 'INVITED' : 'READY_TO_INVITE',
    recipientEmail, updatedAt: updatedAt.toISOString(), contactHasClientAccess };
}

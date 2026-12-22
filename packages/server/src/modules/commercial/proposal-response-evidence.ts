import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import type { db } from '../../platform/db.js';
import { latestQuotation, matchesOfferPrice, QUOTATION_APPROVED, requiredApprovalsStand, storedRequirements } from './quotation-evidence.js';

type Client = Prisma.TransactionClient | typeof db;
type Proposal = Prisma.OpportunityProposalGetPayload<object>;
type Dispatch = Prisma.CommercialNotificationGetPayload<object>;
type Response = Prisma.ProposalResponseRecordGetPayload<object>;
type Quotation = { id: string; status: string; fee: Prisma.Decimal; currency: string };
type Document = Prisma.CommercialDocumentGetPayload<object>;

const CHANNELS = ['EMAIL', 'SIGNED_LETTER', 'IN_PERSON', 'PHONE'];
const BASES = ['CLIENT_COMMERCIAL_ROUTING', 'PROSPECT_PRIMARY_CONTACT'];
const blank = (value: string | null) => value === null || !/\S/u.test(value);
const sameText = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) !== null && (b ?? null) !== null && a!.toLowerCase() === b!.toLowerCase();

/**
 * Source ProposalResponseEvidence.MatchesAcceptedResponse: the proposal's acceptance is the immutable
 * response record to its own dispatch, for the exact rendered quotation that is still the approved
 * offer, and the proposal's response columns are only a projection of that record.
 */
export function matchesAcceptedResponse(proposal: Proposal, dispatch: Dispatch | null, response: Response | null,
  quotation: Quotation | null, document: Document | null): boolean {
  if (proposal.status !== 'ACCEPTED' || proposal.sentAt === null || proposal.responseAt === null || dispatch === null || dispatch.kind !== 'PROPOSAL' ||
      response === null || response.decision !== 'ACCEPTED' || response.firmId !== proposal.firmId || response.proposalId !== proposal.id ||
      response.commercialNotificationId !== dispatch.id || !response.recordedByUserId || response.recordedAt.getTime() !== proposal.responseAt.getTime() ||
      blank(response.respondentName) || blank(response.evidenceReference) || response.channel === null || !CHANNELS.includes(response.channel) ||
      !sameText(response.dispatchRecipient, dispatch.recipient) || !sameText(response.respondentEmail, dispatch.recipient) ||
      response.authorityBasis !== dispatch.recipientAuthorityBasis || response.recipientContactId !== dispatch.recipientContactId ||
      response.recipientRoutingId !== dispatch.recipientRoutingId || blank(dispatch.offerSha256) ||
      !sameText(response.offerSha256, dispatch.offerSha256) || !sameText(proposal.sentOfferSha256, dispatch.offerSha256) ||
      !sameText(proposal.responseOfferSha256, dispatch.offerSha256) ||
      quotation === null || quotation.status !== QUOTATION_APPROVED || !matchesOfferPrice(quotation, proposal) || quotation.id !== dispatch.quotationVersionId ||
      dispatch.documentId === null || document === null || document.id !== dispatch.documentId || document.proposalId !== proposal.id ||
      document.quotationVersionId !== quotation.id || document.kind !== 'QUOTATION' || document.bytes.length === 0 ||
      !sameText(document.sha256Hex, dispatch.offerSha256) || !sameText(document.sha256Hex, createHash('sha256').update(document.bytes).digest('hex')))
    return false;
  const basis = dispatch.recipientAuthorityBasis;
  const routed = basis === 'CLIENT_COMMERCIAL_ROUTING';
  if (!basis || !BASES.includes(basis) || (routed && (!dispatch.recipientContactId || !dispatch.recipientRoutingId)) ||
      (!routed && (dispatch.recipientContactId || dispatch.recipientRoutingId))) return false;
  // The projection may not diverge, so a changed mutable row cannot shadow the record.
  return proposal.respondentName === response.respondentName && sameText(proposal.respondentEmail, response.respondentEmail) &&
    proposal.responseEvidenceReference === response.evidenceReference && proposal.responseChannel === response.channel &&
    proposal.responseReason === response.reason;
}

/** Source ProposalResponseEvidence.IsCurrentAcceptedAsync. Fails closed. */
export async function isCurrentAcceptedResponse(client: Client, firmId: string, proposal: Proposal): Promise<boolean> {
  if (proposal.firmId !== firmId) return false;
  const dispatch = await client.commercialNotification.findFirst({ where: { firmId, proposalId: proposal.id, kind: 'PROPOSAL' } });
  if (!dispatch) return false;
  const response = await client.proposalResponseRecord.findFirst({ where: { firmId, proposalId: proposal.id } });
  const quotation = await latestQuotation(client, firmId, proposal.id);
  if (!quotation) return false;
  let required;
  try { required = storedRequirements(quotation.requiredApprovals); } catch { return false; }
  if (!(await requiredApprovalsStand(client, firmId, quotation.id, required))) return false;
  const document = dispatch.documentId ? await client.commercialDocument.findFirst({ where: { firmId, id: dispatch.documentId } }) : null;
  return matchesAcceptedResponse(proposal, dispatch, response, quotation, document);
}

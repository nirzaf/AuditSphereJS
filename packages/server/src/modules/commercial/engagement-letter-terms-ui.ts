/**
 * Engagement letter terms (source EngagementLetterTermsService and UiEndpoints.CommercialDocuments): records the
 * firm's Partner authorization, the manual dispatch to the client's designated commercial signatory and the client's
 * response to one immutable engagement letter, and for a signed-letter response the retained signed PDF and its
 * Partner verification. It never sends correspondence, signs for the client, calls a signature provider or decides
 * legal sufficiency. Authority is a current firm-wide Partner (docs/parity D-P12), rechecked inside every write.
 */
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { amendmentBasis, readAmendedTerms } from './letter-amendment-terms.js';
import { db } from '../../platform/db.js';
import { isReadablePdf, isReadableStoredPdf } from '../../platform/pdf-readability.js';
import type { Scope } from '../../platform/authorization.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { resolveClientRouting, type RecipientResolution } from './client-routing-ui.js';
import { riskDecisionForPeriod } from './engagement-risk-evidence.js';
import { isCurrentAcceptedResponse } from './proposal-response-evidence.js';
import { field, lockFirm, proposalWorkspace, record } from './proposals-ui.js';
import { DEFAULT_ADVANCE_PERCENT, matchesFeeSplit, type FeeSplit, matchesOfferPrice, QUOTATION_APPROVED } from './quotation-evidence.js';

type Client = Prisma.TransactionClient | typeof db;
type Document = Prisma.CommercialDocumentGetPayload<object>;
type Dispatch = Prisma.CorrespondenceDispatchRecordGetPayload<object>;
type Authorization = Prisma.EngagementLetterAuthorizationGetPayload<object>;
type Acceptance = Prisma.EngagementLetterAcceptanceGetPayload<object>;
type Verification = Prisma.EngagementLetterSignedPdfVerificationGetPayload<object>;
type CurrentLetter = {
  proposal: Prisma.OpportunityProposalGetPayload<object>; clientId: string; quotation: { id: string; revision: number | bigint; fee: Prisma.Decimal; currency: string };
  riskDecisionId: string; document: Document;
};

export const MAX_SIGNED_LETTER_PDF_BYTES = 10 * 1024 * 1024;
const MAX_SIGNED_PDF_CANDIDATES = 20;
const DOCUMENT_TYPE = 'ENGAGEMENT_LETTER';
const COMMERCIAL = 'COMMERCIAL';
const SIGNED_LETTER = 'SIGNED_LETTER';
const CHANNELS = ['EMAIL', SIGNED_LETTER, 'IN_PERSON', 'PHONE'];
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';

const authorized = (actor: StaffSessionActor, client: Client = db) => firmCommercialAuthority(actor, new Date(), client);
/** These commands answer only the refusal code, 403 for scope and 400 otherwise (source endpoints). */
const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
/** The signed-PDF commands map codes as the source StatusFor does. */
const refusePdf = (code: string) => new UiError(code === 'scope.denied' ? 403 : code === 'generation.stale' || code === 'idempotency.conflict' ? 409 : 400, code);
const invalid = () => new UiError(400, 'request.invalid');
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const blank = (value: string | null | undefined) => value === null || value === undefined || value.trim().length === 0;
const sameIgnoringCase = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const day = (at: Date) => at.toISOString().slice(0, 10);
/** System.Text.Json's round-trip "O" format of a UTC instant, at this platform's millisecond precision. */
const roundTrip = (at: Date) => `${at.toISOString().slice(0, 23)}0000+00:00`;

const authorizationHash = (actorId: string, documentId: string, letterSha256: string) =>
  sha256(JSON.stringify({ actorId, documentId, sha256: letterSha256 }));
const acceptanceHash = (actorId: string, dispatchId: string, letterSha256: string, channel: string, evidenceReference: string, acceptedAt: Date) =>
  sha256(JSON.stringify({ actorId, dispatchId, sha256: letterSha256, channel, evidenceReference, acceptedAt: roundTrip(acceptedAt) }));
const verificationHash = (actorId: string, acceptanceEvidenceId: string, pdfEvidenceId: string, letterSha256: string, pdfSha256: string, reason: string) =>
  sha256(JSON.stringify({ actorId, acceptanceEvidenceId, pdfEvidenceId, letterSha256, pdfSha256, reason }));

/**
 * Source ResolveCurrentLetterAsync: the letter is the proposal's own, cites the newest approved quotation, the current
 * unconditional Partner clearance and its own bytes, and the client's commercial acceptance still stands.
 */
async function resolveCurrentLetter(client: Client, firmId: string, proposalId: string, documentId: string, expectedSha256: string | null): Promise<CurrentLetter | string> {
  const proposal = await client.opportunityProposal.findFirst({ where: { firmId, id: proposalId } });
  if (!proposal) return 'scope.denied';
  const opportunity = await client.opportunity.findFirst({ where: { firmId, id: proposal.opportunityId }, select: { serviceRoute: true } });
  if (!opportunity || proposal.practiceClientId === null || proposal.status !== 'ACCEPTED') return 'gate.blocked';
  const clientId = proposal.practiceClientId;
  const practiceClient = await client.client.findFirst({ where: { firmId, id: clientId }, select: { inputGeneration: true } });
  const decision = await riskDecisionForPeriod(client, firmId, clientId, opportunity.serviceRoute, proposal.periodStart, proposal.periodEnd, proposal.opportunityId);
  if (!practiceClient || !decision || decision.decision !== 'Accepted' || decision.decidedByUserId === null || decision.decidedAt === null
      || decision.generation !== practiceClient.inputGeneration) return 'generation.stale';
  const quotation = await client.quotationVersion.findFirst({
    where: { firmId, proposalId }, orderBy: [{ revision: 'desc' }, { id: 'desc' }], select: { id: true, revision: true, status: true, fee: true, currency: true },
  });
  if (!quotation || quotation.status !== QUOTATION_APPROVED || !matchesOfferPrice(quotation, proposal)
      || proposal.sentAt === null || proposal.responseAt === null || !(await isCurrentAcceptedResponse(client, firmId, proposal))) return 'generation.stale';
  const document = await client.commercialDocument.findFirst({ where: { firmId, id: documentId, proposalId, kind: DOCUMENT_TYPE } });
  if (!document || document.quotationVersionId !== quotation.id || document.acceptanceDecisionId !== decision.id || document.bytes.length === 0
      || document.sha256Hex !== sha256(document.bytes) || (expectedSha256 !== null && !sameIgnoringCase(document.sha256Hex, expectedSha256.trim())))
    return 'generation.stale';
  return { proposal, clientId, quotation, riskDecisionId: decision.id, document };
}

/** Source DispatchesFor: commercial dispatch records of this exact letter revision and digest. */
const dispatchesFor = (client: Client, firmId: string, letter: CurrentLetter) => client.correspondenceDispatchRecord.findMany({
  where: {
    firmId, clientId: letter.clientId, purpose: COMMERCIAL, documentType: DOCUMENT_TYPE, documentReference: letter.document.id,
    documentRevision: BigInt(letter.quotation.revision), documentSha256: letter.document.sha256Hex,
  },
  orderBy: [{ dispatchedAt: 'asc' }, { id: 'asc' }], take: 2,
});

async function currentAuthorization(client: Client, firmId: string, letter: CurrentLetter): Promise<Authorization | null> {
  const evidence = await client.engagementLetterAuthorization.findFirst({ where: { firmId, commercialDocumentId: letter.document.id } });
  if (!evidence || evidence.letterSha256 !== letter.document.sha256Hex || evidence.authorizedAt < letter.document.createdAt
      || evidence.authorizedAt > new Date() || evidence.requestHash !== authorizationHash(evidence.authorizedByUserId, letter.document.id, evidence.letterSha256))
    return null;
  return evidence;
}

/** A dispatch that carries the designated signatory evidence engagement terms need. */
const designatedDispatch = (dispatch: Dispatch, authorization: Authorization) =>
  dispatch.dispatchedAt >= authorization.authorizedAt && !dispatch.wasOverridden && dispatch.recipientRoutingId !== null && !blank(dispatch.recipientAuthorityBasis)
  && dispatch.dispatchChannel !== null && CHANNELS.includes(dispatch.dispatchChannel)
  && !blank(dispatch.dispatchEvidenceReference) && dispatch.dispatchEvidenceReference!.length <= 1000;

async function acceptanceEvidence(client: Client, firmId: string, letter: CurrentLetter, dispatch: Dispatch | null): Promise<Acceptance | null> {
  if (!dispatch) return null;
  const authorization = await currentAuthorization(client, firmId, letter);
  if (!authorization || !designatedDispatch(dispatch, authorization)) return null;
  const evidence = await client.engagementLetterAcceptance.findFirst({ where: { firmId, commercialDocumentId: letter.document.id } });
  if (!evidence || evidence.dispatchRecordId !== dispatch.id || evidence.clientId !== letter.clientId || evidence.respondentContactId !== dispatch.recipientContactId
      || evidence.letterSha256 !== letter.document.sha256Hex || evidence.respondentName !== dispatch.recipientName
      || !sameIgnoringCase(evidence.respondentEmail, dispatch.recipientEmail) || evidence.respondentAuthorityBasis !== dispatch.recipientAuthorityBasis
      || evidence.acceptedAt < dispatch.dispatchedAt || evidence.acceptedAt > new Date() || evidence.recordedAt < evidence.acceptedAt
      || !CHANNELS.includes(evidence.channel) || blank(evidence.evidenceReference)
      || evidence.requestHash !== acceptanceHash(evidence.recordedByUserId, dispatch.id, evidence.letterSha256, evidence.channel, evidence.evidenceReference, evidence.acceptedAt))
    return null;
  return evidence;
}

async function currentVerification(client: Client, firmId: string, letter: CurrentLetter, acceptance: Acceptance): Promise<Verification | null> {
  const verifications = await client.engagementLetterSignedPdfVerification.findMany({ where: { firmId, clientId: letter.clientId, acceptanceId: acceptance.id }, take: 2 });
  if (verifications.length !== 1) return null;
  const verification = verifications[0];
  const pdf = await client.engagementLetterSignedPdf.findFirst({
    where: { firmId, clientId: letter.clientId, acceptanceId: acceptance.id, id: verification.signedPdfId }, omit: { content: true },
  });
  if (!pdf) return null;
  // Every check of an engagement or a portal session comes here, so the database confirms the stored bytes without sending them.
  const [stored] = await client.$queryRaw<{ sha256: string; size: number }[]>`
    SELECT encode(sha256("content"), 'hex') AS sha256, octet_length("content") AS size FROM "EngagementLetterSignedPdf" WHERE id = ${pdf.id}::uuid`;
  if (!stored || verification.letterSha256 !== letter.document.sha256Hex || verification.signedPdfSha256 !== pdf.contentSha256
      || stored.size < 1 || stored.size > MAX_SIGNED_LETTER_PDF_BYTES || stored.sha256 !== pdf.contentSha256
      || verification.verifiedAt < pdf.uploadedAt || verification.verifiedAt > new Date()
      || blank(verification.reason) || verification.reason.length < 10 || verification.reason.length > 2000
      || verification.requestHash !== verificationHash(verification.verifiedByUserId, acceptance.id, pdf.id, verification.letterSha256, verification.signedPdfSha256, verification.reason)
      || !(await isReadableStoredPdf(pdf.contentSha256, async () =>
        (await client.engagementLetterSignedPdf.findUniqueOrThrow({ where: { id: pdf.id }, select: { content: true } })).content)))
    return null;
  return verification;
}

/** Source CurrentAcceptanceAsync: a signed-letter response stands only once a Partner verified its signed PDF. */
async function currentAcceptance(client: Client, firmId: string, letter: CurrentLetter, dispatch: Dispatch | null) {
  const acceptance = await acceptanceEvidence(client, firmId, letter, dispatch);
  if (!acceptance) return null;
  if (acceptance.channel !== SIGNED_LETTER) return { acceptance, verification: null };
  const verification = await currentVerification(client, firmId, letter, acceptance);
  return verification ? { acceptance, verification } : null;
}

/** Verify the exact current terms without loading dispatch routing or other UI details outside the snapshot. */
export async function hasCurrentLetterAcceptance(tx: Client, firmId: string, proposalId: string,
  documentId: string, decisionId: string) {
  return !!await acceptedLetterReference(tx, firmId, proposalId, documentId, decisionId);
}

type AgreementFee = FeeSplit & { currency: string };

function matchesQuotedFee(quotation: { fee: Prisma.Decimal; currency: string }, agreement: AgreementFee) {
  // Legacy terms can predate scheduling. Once a milestone exists both amounts must reconcile.
  return quotation.fee.equals(agreement.agreedFee) && sameIgnoringCase(quotation.currency, agreement.currency) &&
    (agreement.milestones.length ? matchesFeeSplit(agreement) : agreement.advancePercent.equals(DEFAULT_ADVANCE_PERCENT));
}

async function acceptedLetterReference(tx: Client, firmId: string, proposalId: string, documentId: string,
  decisionId: string, agreement?: AgreementFee) {
  const letter = await resolveCurrentLetter(tx, firmId, proposalId, documentId, null);
  if (typeof letter === 'string' || letter.riskDecisionId !== decisionId ||
      (agreement && !matchesQuotedFee(letter.quotation, agreement))) return null;
  const dispatches = await dispatchesFor(tx, firmId, letter);
  const current = dispatches.length === 1 ? await currentAcceptance(tx, firmId, letter, dispatches[0]) : null;
  if (!current || !letter.proposal.responseOfferSha256) return null;
  const { acceptance, verification } = current;
  return { proposalId, documentId, decisionId, letterSha256: letter.document.sha256Hex,
    offer: { revision: letter.proposal.revision.toString(), sha256: letter.proposal.responseOfferSha256 },
    ...(verification && { signedPdf: { signedPdfId: verification.signedPdfId, verificationId: verification.id,
      sha256: verification.signedPdfSha256, verifiedAt: verification.verifiedAt.toISOString() } }),
    acceptanceId: acceptance.id, dispatchId: acceptance.dispatchRecordId };
}

// Lifecycle has verified the advance and the unique immutable letter for this engagement.
// Only disclose the matching accepted service, never the letter text, fee or receipt.
export async function planningReceiptedService(client: Client, actor: StaffSessionActor, scope: Scope, revision?: number | null) {
  if (!revision || actor.firmId !== scope.firmId || !await authorized(actor, client)) return null;
  const letter = await client.engagementLetterRecord.findFirst({
    where: { ...scope, proposal: { ...scope, status: 'ACCEPTED', revision } },
    select: { issuedAt: true, proposal: { select: { service: true } } },
  });
  return letter ? { service: letter.proposal.service, issuedAt: letter.issuedAt.toISOString() } : null;
}

// Planning already checked the assigned Partner and exact accepted letter.
// Commercial prose requires its own current firm-wide authority, even for that Partner.
export async function planningProposal(client: Client, actor: StaffSessionActor, clientId: string,
  reference: { proposalId: string; documentId: string; letterSha256: string; acceptanceId: string; dispatchId: string;
    offer: { revision: string; sha256: string } } | undefined) {
  if (!reference || !await authorized(actor, client)) return null;
  const { documentId, letterSha256, acceptanceId, dispatchId, proposalId, offer } = reference;
  const response = await client.engagementLetterAcceptance.findFirst({
    where: { firmId: actor.firmId, clientId, id: acceptanceId, commercialDocumentId: documentId, letterSha256,
      dispatchRecordId: dispatchId, document: { kind: DOCUMENT_TYPE, sha256Hex: letterSha256,
        proposal: { practiceClientId: clientId, id: proposalId, status: 'ACCEPTED',
          revision: BigInt(offer.revision), responseOfferSha256: offer.sha256 } } },
    select: { channel: true, acceptedAt: true, dispatch: { select: { dispatchedAt: true, dispatchChannel: true } },
      document: { select: { supersedesDocumentId: true,
        letterAuthorizations: { where: { letterSha256 }, select: { authorizedAt: true } },
        proposal: { select: { serviceProfileId: true, scope: true, deliverables: true, exclusions: true, timeline: true, dependencies: true } },
      } } },
  });
  const authorization = response?.document.letterAuthorizations[0];
  if (!response?.document.proposal || !authorization || !response.dispatch.dispatchChannel) return null;
  let amendedTerms = null;
  if (response.document.supersedesDocumentId) {
    const letter = await client.commercialDocument.findFirst({ where: { firmId: actor.firmId, id: documentId,
      proposalId, sha256Hex: letterSha256 }, select: { bytes: true } });
    if (letter && sha256(letter.bytes) === letterSha256) amendedTerms = readAmendedTerms(letter.bytes);
  }
  return { ...response.document.proposal, revision: offer.revision, letter: { documentId, letterSha256,
    ...(amendedTerms && { amendedTerms }),
    amended: response.document.supersedesDocumentId !== null, authorizedAt: authorization.authorizedAt.toISOString(),
    dispatchedAt: response.dispatch.dispatchedAt.toISOString(), dispatchChannel: response.dispatch.dispatchChannel,
    acceptedAt: response.acceptedAt.toISOString(), acceptanceChannel: response.channel } };
}

/**
 * Whether the engagement's newest letter for its exact commercial scope has current accepted terms.
 * `absent` means no engagement letter exists for this scope (a legacy/synthetic engagement with no
 * commercial basis); the lifecycle gate decides whether that can start fieldwork.
 */
export async function engagementLetterTermsState(client: Client, engagement: {
  id: string; firmId: string; clientId: string; serviceRoute: string | null; periodStart: Date | null; periodEnd: Date | null;
}) {
  if (!engagement.serviceRoute || !engagement.periodStart || !engagement.periodEnd) return 'absent';
  const letter = await client.commercialDocument.findFirst({
    where: {
      firmId: engagement.firmId, kind: DOCUMENT_TYPE,
      proposal: { practiceClientId: engagement.clientId, periodStart: engagement.periodStart, periodEnd: engagement.periodEnd,
        opportunity: { serviceRoute: engagement.serviceRoute } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, proposalId: true, acceptanceDecisionId: true, quotationVersionId: true },
  });
  if (!letter) return 'absent';
  if (!letter.proposalId || !letter.acceptanceDecisionId) return 'not-accepted';
  // Check both directions. Neither a different engagement's agreement nor an
  // unrelated proposal for this engagement can establish the current mandate.
  const agreements = await client.engagementFeeAgreement.findMany({
    where: { firmId: engagement.firmId, practiceClientId: engagement.clientId,
      OR: [{ engagementId: engagement.id }, { proposalId: letter.proposalId }] },
    select: { id: true, engagementId: true, proposalId: true, quotationVersionId: true, agreedFee: true, currency: true, advancePercent: true,
      milestones: { select: { kind: true, amount: true } } }, take: 2,
  });
  const agreement = agreements[0];
  if (agreements.length > 1 || (agreement && ((agreement.engagementId !== null && agreement.engagementId !== engagement.id)
      || agreement.proposalId !== letter.proposalId || agreement.quotationVersionId !== letter.quotationVersionId))) return 'not-accepted';
  const reference = await acceptedLetterReference(client, engagement.firmId, letter.proposalId, letter.id, letter.acceptanceDecisionId, agreement);
  if (!reference) return 'not-accepted';
  return agreement?.engagementId ? { ...reference, feeAgreementId: agreement.id, quotationVersionId: agreement.quotationVersionId } : reference;
}

/** Runs a Partner command: authority, then the firm lock and the current letter, with authority rechecked inside. */
async function partnerCommand<T>(actor: StaffSessionActor, proposalId: string, documentId: string, expectedSha256: string,
  fail: (code: string) => UiError, body: (tx: Prisma.TransactionClient, letter: CurrentLetter) => Promise<T>): Promise<T> {
  if (!(await authorized(actor))) throw fail('scope.denied');
  try {
    return await db.$transaction(async tx => {
      if (!(await lockFirm(tx, actor.firmId))) throw fail('gate.blocked');
      const letter = await resolveCurrentLetter(tx, actor.firmId, proposalId, documentId, expectedSha256);
      if (typeof letter === 'string') throw fail(letter);
      if (!(await authorized(actor, tx))) throw fail('scope.denied');
      const result = await body(tx, letter);
      // Source: authority is checked again after the write, before commit.
      if (!(await authorized(actor, tx))) throw fail('scope.denied');
      return result;
    });
  } catch (error) {
    if (error instanceof UiError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw fail('idempotency.conflict');
    throw error;
  }
}

/** POST /proposals/{id}/documents/{documentId}/authorization (source RecordAuthorizationAsync). */
export async function recordLetterAuthorization(actor: StaffSessionActor, proposalId: string, documentId: string, payload: unknown): Promise<{ id: string }> {
  const body = record(payload);
  if (!body) throw invalid();
  const letterSha256 = field(body, 'letterSha256'), reviewed = field(body, 'reviewed');
  if (reviewed !== true || documentId === EMPTY_GUID || typeof letterSha256 !== 'string' || !HEX64.test(letterSha256)) throw invalid();
  return partnerCommand(actor, proposalId, documentId, letterSha256, refuse, async (tx, letter) => {
    const prior = await tx.engagementLetterAuthorization.findFirst({ where: { firmId: actor.firmId, commercialDocumentId: letter.document.id }, select: { id: true } });
    if (prior) {
      if (!(await currentAuthorization(tx, actor.firmId, letter))) throw refuse('protected-state.denied');
      return { id: prior.id };
    }
    const id = randomUUID();
    await tx.engagementLetterAuthorization.create({ data: {
      id, firmId: actor.firmId, commercialDocumentId: letter.document.id, letterSha256: letter.document.sha256Hex, authorizedByUserId: actor.userId,
      authorizedAt: new Date(), requestHash: authorizationHash(actor.userId, letter.document.id, letter.document.sha256Hex),
    } });
    return { id };
  });
}

async function commercialRoute(actor: StaffSessionActor, clientId: string): Promise<RecipientResolution | null> {
  try {
    return await resolveClientRouting(actor, clientId, { purpose: COMMERCIAL, asOfDate: day(new Date()) });
  } catch (error) {
    if (error instanceof UiError && error.getStatus() === 403) return null;
    throw error;
  }
}

/** POST /proposals/{id}/documents/{documentId}/dispatch (source RecordDispatchAsync and RecordCorrespondenceDispatchAsync). */
export async function recordLetterDispatch(actor: StaffSessionActor, proposalId: string, documentId: string, payload: unknown): Promise<{ id: string }> {
  const body = record(payload);
  if (!body) throw invalid();
  const rawChannel = field(body, 'channel'), rawReference = field(body, 'evidenceReference'), letterSha256 = field(body, 'letterSha256'), reviewed = field(body, 'reviewed');
  if (typeof rawChannel !== 'string' || blank(rawChannel) || rawChannel.length > 20 || typeof rawReference !== 'string' || blank(rawReference)
      || rawReference.length > 1000 || typeof letterSha256 !== 'string' || letterSha256.length !== 64) throw invalid();
  const channel = rawChannel.trim().toUpperCase(), evidenceReference = rawReference.trim();
  if (reviewed !== true || !HEX64.test(letterSha256) || !CHANNELS.includes(channel)) throw invalid();
  return partnerCommand(actor, proposalId, documentId, letterSha256, refuse, async (tx, letter) => {
    const authorization = await currentAuthorization(tx, actor.firmId, letter);
    if (!authorization) throw refuse('gate.blocked');
    const existing = await dispatchesFor(tx, actor.firmId, letter);
    if (existing.length > 1) throw refuse('protected-state.denied');
    if (existing.length === 1) {
      const prior = existing[0];
      if (!designatedDispatch(prior, authorization)) throw refuse('generation.stale');
      if (prior.dispatchChannel !== channel || prior.dispatchEvidenceReference !== evidenceReference) throw refuse('idempotency.conflict');
      return { id: prior.id };
    }
    const route = await commercialRoute(actor, letter.clientId);
    if (!route) throw refuse('scope.denied');
    if (route.status !== 'Resolved' || !route.clientContactId || !route.routingId) throw refuse('gate.blocked');
    const contact = await tx.clientContact.findFirst({ where: { firmId: actor.firmId, clientId: letter.clientId, id: route.clientContactId } });
    if (!contact || blank(contact.signatoryAuthority)) throw refuse('gate.blocked');
    const agreements = await tx.engagementFeeAgreement.findMany({ where: { firmId: actor.firmId, proposalId }, select: { engagementId: true }, take: 2 });
    if (agreements.length > 1) throw refuse('gate.blocked');

    // Source RecordCorrespondenceDispatchAsync: an active, effective contact on its current commercial route.
    const dispatchedAt = new Date();
    if (!contact.isActive || (contact.validFrom && contact.validFrom > dispatchedAt) || (contact.validTo && contact.validTo < dispatchedAt)) throw refuse('gate.blocked');
    const asOf = new Date(`${day(dispatchedAt)}T00:00:00.000Z`);
    const routing = await tx.clientContactRouting.findFirst({ where: {
      firmId: actor.firmId, clientId: letter.clientId, id: route.routingId, clientContactId: contact.id, purpose: COMMERCIAL, revokedAt: null,
      AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: asOf } }] }, { OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOf } }] }],
    }, select: { id: true } });
    const basis = contact.signatoryAuthority!.trim();
    if (!routing || contact.signatoryAuthority !== basis) throw refuse('generation.stale');
    const id = randomUUID();
    await tx.correspondenceDispatchRecord.create({ data: {
      id, firmId: actor.firmId, clientId: letter.clientId, engagementId: agreements[0]?.engagementId ?? null, purpose: COMMERCIAL,
      recipientContactId: contact.id, recipientRoutingId: routing.id, recipientAuthorityBasis: basis, recipientName: contact.name,
      recipientEmail: contact.email, documentType: DOCUMENT_TYPE, documentReference: letter.document.id, documentRevision: BigInt(letter.quotation.revision),
      documentSha256: letter.document.sha256Hex.toLowerCase(), wasOverridden: false, dispatchedByUserId: actor.userId, dispatchedAt,
      dispatchChannel: channel, dispatchEvidenceReference: evidenceReference,
    } });
    return { id };
  });
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** POST /proposals/{id}/documents/{documentId}/acceptance (source RecordAcceptanceAsync). */
export async function recordLetterAcceptance(actor: StaffSessionActor, proposalId: string, documentId: string, payload: unknown): Promise<{ id: string }> {
  const body = record(payload);
  if (!body) throw invalid();
  const dispatchRecordId = field(body, 'dispatchRecordId'), rawChannel = field(body, 'channel'), rawReference = field(body, 'evidenceReference');
  const letterSha256 = field(body, 'letterSha256'), rawAcceptedAt = field(body, 'acceptedAt'), reviewed = field(body, 'reviewed');
  if (typeof dispatchRecordId !== 'string' || !GUID.test(dispatchRecordId) || dispatchRecordId === EMPTY_GUID || typeof rawChannel !== 'string' || blank(rawChannel)
      || rawChannel.length > 20 || typeof rawReference !== 'string' || blank(rawReference) || rawReference.length > 1000
      || typeof letterSha256 !== 'string' || letterSha256.length !== 64 || typeof rawAcceptedAt !== 'string' || !ISO_INSTANT.test(rawAcceptedAt)) throw invalid();
  const channel = rawChannel.trim().toUpperCase(), evidenceReference = rawReference.trim();
  const acceptedAt = new Date(rawAcceptedAt);
  if (reviewed !== true || !HEX64.test(letterSha256) || !CHANNELS.includes(channel) || Number.isNaN(acceptedAt.getTime()) || acceptedAt > new Date()) throw invalid();
  return partnerCommand(actor, proposalId, documentId, letterSha256, refuse, async (tx, letter) => {
    const authorization = await currentAuthorization(tx, actor.firmId, letter);
    if (!authorization) throw refuse('gate.blocked');
    const dispatches = await dispatchesFor(tx, actor.firmId, letter);
    const dispatch = dispatches.length === 1 ? dispatches[0] : null;
    if (!dispatch || dispatch.id !== dispatchRecordId.toLowerCase() || !designatedDispatch(dispatch, authorization) || acceptedAt < dispatch.dispatchedAt) throw refuse('generation.stale');
    const requestHash = acceptanceHash(actor.userId, dispatch.id, letter.document.sha256Hex, channel, evidenceReference, acceptedAt);
    const prior = await tx.engagementLetterAcceptance.findFirst({ where: { firmId: actor.firmId, commercialDocumentId: letter.document.id } });
    if (prior) {
      if (prior.requestHash !== requestHash || !(await acceptanceEvidence(tx, actor.firmId, letter, dispatch))) throw refuse('idempotency.conflict');
      return { id: prior.id };
    }
    const id = randomUUID();
    await tx.engagementLetterAcceptance.create({ data: {
      id, firmId: actor.firmId, clientId: letter.clientId, commercialDocumentId: letter.document.id, dispatchRecordId: dispatch.id,
      respondentContactId: dispatch.recipientContactId, letterSha256: letter.document.sha256Hex, respondentName: dispatch.recipientName,
      respondentEmail: dispatch.recipientEmail, respondentAuthorityBasis: dispatch.recipientAuthorityBasis!, evidenceReference, channel, acceptedAt,
      recordedByUserId: actor.userId, recordedAt: new Date(), requestHash,
    } });
    return { id };
  });
}

/** A file part read from a multipart request: the client's file name and its bytes. */
export type SignedPdfUpload = { fileName: string; bytes: Uint8Array; letterSha256: string };

/** POST /proposals/{id}/documents/{documentId}/acceptance/{acceptanceEvidenceId}/signed-pdf (source UploadSignedAcceptancePdfAsync). */
export async function uploadSignedLetterPdf(actor: StaffSessionActor, proposalId: string, documentId: string, acceptanceEvidenceId: string, upload: SignedPdfUpload): Promise<{ id: string }> {
  const safeName = (upload.fileName.split(/[\\/]/).pop() ?? '').trim();
  if (documentId === EMPTY_GUID || acceptanceEvidenceId === EMPTY_GUID || !HEX64.test(upload.letterSha256) || safeName.length < 5 || safeName.length > 255
      || !safeName.toLowerCase().endsWith('.pdf') || upload.bytes.length < 1 || upload.bytes.length > MAX_SIGNED_LETTER_PDF_BYTES
      || !(await isReadablePdf(upload.bytes))) throw refusePdf('request.invalid');
  return partnerCommand(actor, proposalId, documentId, upload.letterSha256, refusePdf, async (tx, letter) => {
    const dispatches = await dispatchesFor(tx, actor.firmId, letter);
    const acceptance = await acceptanceEvidence(tx, actor.firmId, letter, dispatches.length === 1 ? dispatches[0] : null);
    if (!acceptance || acceptance.id !== acceptanceEvidenceId || acceptance.channel !== SIGNED_LETTER) throw refusePdf('generation.stale');
    const contentSha256 = sha256(upload.bytes);
    const prior = await tx.engagementLetterSignedPdf.findFirst({ where: { firmId: actor.firmId, acceptanceId: acceptance.id, contentSha256 } });
    if (prior) {
      if (!Buffer.from(prior.content).equals(Buffer.from(upload.bytes)) || sha256(prior.content) !== prior.contentSha256) throw refusePdf('idempotency.conflict');
      return { id: prior.id };
    }
    if (await tx.engagementLetterSignedPdfVerification.findFirst({ where: { firmId: actor.firmId, acceptanceId: acceptance.id }, select: { id: true } }))
      throw refusePdf('protected-state.denied');
    if (await tx.engagementLetterSignedPdf.count({ where: { firmId: actor.firmId, acceptanceId: acceptance.id } }) >= MAX_SIGNED_PDF_CANDIDATES)
      throw refusePdf('protected-state.denied');
    const id = randomUUID();
    await tx.engagementLetterSignedPdf.create({ data: {
      id, firmId: actor.firmId, clientId: letter.clientId, acceptanceId: acceptance.id, fileName: safeName, content: new Uint8Array(upload.bytes),
      contentSha256, uploadedByUserId: actor.userId, uploadedAt: new Date(),
    } });
    return { id };
  });
}

/** POST .../signed-pdfs/{pdfEvidenceId}/verification (source VerifySignedAcceptancePdfAsync). */
export async function verifySignedLetterPdf(actor: StaffSessionActor, proposalId: string, documentId: string, acceptanceEvidenceId: string,
  pdfEvidenceId: string, payload: unknown): Promise<{ id: string }> {
  const body = record(payload);
  if (!body) throw refusePdf('request.invalid');
  const letterSha256 = field(body, 'letterSha256'), pdfSha256 = field(body, 'pdfSha256'), reason = field(body, 'reason'), reviewed = field(body, 'reviewed');
  const normalizedReason = typeof reason === 'string' ? reason.trim() : '';
  if (reviewed !== true || documentId === EMPTY_GUID || acceptanceEvidenceId === EMPTY_GUID || pdfEvidenceId === EMPTY_GUID
      || typeof letterSha256 !== 'string' || !HEX64.test(letterSha256) || typeof pdfSha256 !== 'string' || !HEX64.test(pdfSha256)
      || (reason !== undefined && reason !== null && typeof reason !== 'string') || normalizedReason.length < 10 || normalizedReason.length > 2000)
    throw refusePdf('request.invalid');
  return partnerCommand(actor, proposalId, documentId, letterSha256, refusePdf, async (tx, letter) => {
    const dispatches = await dispatchesFor(tx, actor.firmId, letter);
    const acceptance = await acceptanceEvidence(tx, actor.firmId, letter, dispatches.length === 1 ? dispatches[0] : null);
    if (!acceptance || acceptance.id !== acceptanceEvidenceId || acceptance.channel !== SIGNED_LETTER) throw refusePdf('generation.stale');
    const pdf = await tx.engagementLetterSignedPdf.findFirst({ where: { firmId: actor.firmId, clientId: letter.clientId, acceptanceId: acceptance.id, id: pdfEvidenceId } });
    if (!pdf || pdf.contentSha256 !== pdfSha256 || sha256(pdf.content) !== pdf.contentSha256 || !(await isReadablePdf(pdf.content))) throw refusePdf('generation.stale');
    const requestHash = verificationHash(actor.userId, acceptance.id, pdf.id, letter.document.sha256Hex, pdf.contentSha256, normalizedReason);
    const prior = await tx.engagementLetterSignedPdfVerification.findFirst({ where: { firmId: actor.firmId, acceptanceId: acceptance.id } });
    if (prior) {
      if (prior.signedPdfId !== pdf.id || prior.requestHash !== requestHash || !(await currentVerification(tx, actor.firmId, letter, acceptance)))
        throw refusePdf('idempotency.conflict');
      return { id: prior.id };
    }
    const id = randomUUID();
    await tx.engagementLetterSignedPdfVerification.create({ data: {
      id, firmId: actor.firmId, clientId: letter.clientId, acceptanceId: acceptance.id, signedPdfId: pdf.id, letterSha256: letter.document.sha256Hex,
      signedPdfSha256: pdf.contentSha256, verifiedByUserId: actor.userId, verifiedAt: new Date(), reason: normalizedReason, requestHash,
    } });
    return { id };
  });
}

/** GET .../signed-pdfs/{pdfEvidenceId} (source GetSignedAcceptancePdfAsync): every failure reads as scope.denied. */
export async function signedLetterPdf(actor: StaffSessionActor, proposalId: string, documentId: string, acceptanceEvidenceId: string, pdfEvidenceId: string) {
  const denied = () => new UiError(403, 'scope.denied');
  await proposalWorkspace(actor, proposalId).catch(() => { throw denied(); });
  const document = await db.commercialDocument.findFirst({ where: { firmId: actor.firmId, proposalId, id: documentId, kind: DOCUMENT_TYPE } });
  const acceptance = await db.engagementLetterAcceptance.findFirst({ where: { firmId: actor.firmId, id: acceptanceEvidenceId, commercialDocumentId: documentId, channel: SIGNED_LETTER } });
  const pdf = await db.engagementLetterSignedPdf.findFirst({ where: { firmId: actor.firmId, acceptanceId: acceptanceEvidenceId, id: pdfEvidenceId } });
  if (!document || !acceptance || !pdf || acceptance.letterSha256 !== document.sha256Hex || sha256(document.bytes) !== document.sha256Hex
      || pdf.clientId !== acceptance.clientId || pdf.content.length < 1 || pdf.content.length > MAX_SIGNED_LETTER_PDF_BYTES
      || pdf.contentSha256.length !== 64 || sha256(pdf.content) !== pdf.contentSha256 || !(await isReadablePdf(pdf.content))) throw denied();
  await proposalWorkspace(actor, proposalId).catch(() => { throw denied(); });
  return { fileName: pdf.fileName, content: Buffer.from(pdf.content) };
}

type Candidate = { id: string; fileName: string; sha256: string; uploadedAt: string; uploadedByUserId: string; verifiedByUserId: string | null; verifiedAt: string | null; verificationReason: string | null };

/** The documents workspace's terms projection (source EngagementLetterTermsWorkspace), in the source field order. */
function terms(status: string, values: {
  document?: Document; authorization?: Authorization | null; dispatch?: Dispatch | null; recipient?: { name: string | null; email: string | null; basis: string | null };
  acceptance?: Acceptance | null; blocker: string | null; canRecordAuthorization?: boolean; canRecordDispatch?: boolean; canRecordAcceptance?: boolean;
  editableTerms?: ReturnType<typeof amendmentBasis>;
  dispatchDetails?: boolean; signedPdfEvidence?: Candidate[] | null; canUploadSignedPdf?: boolean; canVerifySignedPdf?: boolean;
}) {
  const { document, authorization, dispatch, acceptance } = values;
  return {
    ...(values.editableTerms && { editableTerms: values.editableTerms }),
    status, documentId: document?.id ?? null, documentSha256: document?.sha256Hex ?? null,
    authorizationEvidenceId: authorization?.id ?? null, authorizedAt: authorization?.authorizedAt.toISOString() ?? null,
    dispatchRecordId: dispatch?.id ?? null,
    recipientName: values.recipient ? values.recipient.name : dispatch?.recipientName ?? null,
    recipientEmail: values.recipient ? values.recipient.email : dispatch?.recipientEmail ?? null,
    recipientAuthorityBasis: values.recipient ? values.recipient.basis : dispatch?.recipientAuthorityBasis ?? null,
    dispatchedAt: dispatch?.dispatchedAt.toISOString() ?? null,
    acceptanceEvidenceId: acceptance?.id ?? null, acceptedAt: acceptance?.acceptedAt.toISOString() ?? null,
    channel: acceptance?.channel ?? null, evidenceReference: acceptance?.evidenceReference ?? null,
    blocker: values.blocker, canRecordAuthorization: values.canRecordAuthorization ?? false, canRecordDispatch: values.canRecordDispatch ?? false,
    canRecordAcceptance: values.canRecordAcceptance ?? false,
    dispatchChannel: values.dispatchDetails ? dispatch?.dispatchChannel ?? null : null,
    dispatchEvidenceReference: values.dispatchDetails ? dispatch?.dispatchEvidenceReference ?? null : null,
    signedPdfEvidence: values.signedPdfEvidence ?? null,
    canUploadSignedPdf: values.canUploadSignedPdf ?? false, canVerifySignedPdf: values.canVerifySignedPdf ?? false,
  };
}
export type LetterTerms = ReturnType<typeof terms>;

const MESSAGES: Record<string, string> = {
  'scope.denied': 'Document unavailable.',
  'gate.blocked': 'A converted client and the current accepted commercial offer are required.',
};
/** The source's message for a letter that is no longer current, by the step that failed. */
async function staleMessage(client: Client, firmId: string, proposal: { id: string; opportunityId: string; practiceClientId: string | null; periodStart: Date; periodEnd: Date }, code: string): Promise<string> {
  if (MESSAGES[code]) return MESSAGES[code];
  const opportunity = await client.opportunity.findFirst({ where: { firmId, id: proposal.opportunityId }, select: { serviceRoute: true } });
  const practiceClient = await client.client.findFirst({ where: { firmId, id: proposal.practiceClientId! }, select: { inputGeneration: true } });
  const decision = opportunity ? await riskDecisionForPeriod(client, firmId, proposal.practiceClientId!, opportunity.serviceRoute, proposal.periodStart, proposal.periodEnd, proposal.opportunityId) : null;
  if (!practiceClient || !decision || decision.decision !== 'Accepted' || decision.decidedByUserId === null || decision.decidedAt === null || decision.generation !== practiceClient.inputGeneration)
    return 'The current unconditional Partner clearance is missing or stale.';
  return 'Refresh the current engagement letter; its quotation, Partner clearance or immutable digest changed.';
}

/** Source WorkspaceForProposalAsync: where the newest engagement letter stands in its terms workflow. */
export async function letterTermsWorkspace(actor: StaffSessionActor, proposal: Prisma.OpportunityProposalGetPayload<object>, client: Client = db, allowAmendment = false): Promise<LetterTerms> {
  const firmId = actor.firmId;
  const hasPartner = await authorized(actor, client);
  const newest = await client.commercialDocument.findFirst({ where: { firmId, proposalId: proposal.id, kind: DOCUMENT_TYPE }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  if (!newest) return terms('NOT_GENERATED', { blocker: 'Generate the engagement letter from the current accepted offer and unconditional Partner clearance.' });
  if (proposal.practiceClientId === null) return terms('STALE', { document: newest, blocker: 'A converted client is required before the engagement letter can be issued.' });
  const letter = await resolveCurrentLetter(client, firmId, proposal.id, newest.id, null);
  if (typeof letter === 'string') return terms('STALE', { document: newest, blocker: await staleMessage(client, firmId, proposal, letter) });
  const document = letter.document;
  const authorization = await currentAuthorization(client, firmId, letter);
  const anyAuthorization = await client.engagementLetterAuthorization.findFirst({ where: { firmId, commercialDocumentId: document.id }, select: { id: true } });
  if (anyAuthorization && !authorization) return terms('STALE', { document, blocker: 'Retained Partner authorization evidence does not match this exact letter.' });
  if (!authorization) return terms('GENERATED', { document, blocker: 'A Partner must authorize this exact generated letter before dispatch.', canRecordAuthorization: hasPartner });
  const dispatches = await dispatchesFor(client, firmId, letter);
  if (dispatches.length > 1)
    return terms('STALE', { document, authorization, blocker: 'Multiple dispatch records exist for this exact letter; reconcile them before recording terms acceptance.' });
  if (dispatches.length === 0) {
    const route = await commercialRoute(actor, letter.clientId);
    const contact = route?.clientContactId ? await client.clientContact.findFirst({ where: { firmId, clientId: letter.clientId, id: route.clientContactId } }) : null;
    const canDispatch = hasPartner && route?.status === 'Resolved' && route.routingId !== null && !!contact?.isActive && !blank(contact.signatoryAuthority);
    return terms('PARTNER_AUTHORIZED', {
      document, authorization, recipient: { name: contact?.name ?? null, email: contact?.email ?? null, basis: contact?.signatoryAuthority ?? null },
      blocker: canDispatch ? 'Review the designated commercial signatory and record the completed dispatch.'
        : route?.message ?? 'A current designated commercial signatory with recorded authority is required.',
      canRecordDispatch: canDispatch,
    });
  }
  const dispatch = dispatches[0];
  if (!designatedDispatch(dispatch, authorization))
    return terms('STALE', { document, authorization, dispatch, blocker: 'Dispatch must follow Partner authorization and identify the designated signatory.' });
  const evidence = await acceptanceEvidence(client, firmId, letter, dispatch);
  const current = await currentAcceptance(client, firmId, letter, dispatch);
  const acceptance = current?.acceptance;
  const anyAcceptance = await client.engagementLetterAcceptance.findFirst({ where: { firmId, commercialDocumentId: document.id }, select: { id: true } });
  if (evidence?.channel === SIGNED_LETTER && !acceptance) {
    const verification = await client.engagementLetterSignedPdfVerification.findFirst({ where: { firmId, acceptanceId: evidence.id } });
    const rows = await client.engagementLetterSignedPdf.findMany({
      where: { firmId, clientId: letter.clientId, acceptanceId: evidence.id }, orderBy: [{ uploadedAt: 'desc' }, { id: 'asc' }], take: MAX_SIGNED_PDF_CANDIDATES + 1,
      select: { id: true, fileName: true, contentSha256: true, uploadedAt: true, uploadedByUserId: true },
    });
    const candidates = rows.map(row => {
      const verified = verification?.signedPdfId === row.id;
      return {
        id: row.id, fileName: row.fileName, sha256: row.contentSha256, uploadedAt: row.uploadedAt.toISOString(), uploadedByUserId: row.uploadedByUserId,
        verifiedByUserId: verified ? verification!.verifiedByUserId : null, verifiedAt: verified ? verification!.verifiedAt.toISOString() : null,
        verificationReason: verified ? verification!.reason : null,
      };
    });
    if (verification || candidates.length > MAX_SIGNED_PDF_CANDIDATES)
      return terms('STALE', {
        document, authorization, dispatch, acceptance: evidence, dispatchDetails: true, signedPdfEvidence: candidates.slice(0, MAX_SIGNED_PDF_CANDIDATES),
        blocker: verification ? 'Retained signed-PDF verification no longer matches the exact uploaded bytes; preserve it and resolve the integrity exception.'
          : 'Too many signed-PDF candidates exist for this response; resolve the evidence history before proceeding.',
      });
    return terms('SIGNED_PDF_PENDING', {
      document, authorization, dispatch, acceptance: evidence, dispatchDetails: true, signedPdfEvidence: candidates,
      blocker: 'The signed-letter response is recorded. Upload the exact signed PDF, then have a Partner review and verify that retained file before engagement work can begin.',
      canUploadSignedPdf: hasPartner, canVerifySignedPdf: hasPartner && candidates.length > 0,
    });
  }
  if (anyAcceptance && (!evidence || !acceptance))
    return terms('STALE', { document, authorization, dispatch, blocker: 'Retained client response evidence does not match this exact dispatch or letter.' });
  if (acceptance) {
    let signedPdfEvidence: Candidate[] | null = null;
    const verification = current.verification;
    if (verification) {
      const pdf = await client.engagementLetterSignedPdf.findFirstOrThrow({
        where: { firmId, clientId: letter.clientId, acceptanceId: acceptance.id, id: verification.signedPdfId },
        select: { id: true, fileName: true, contentSha256: true, uploadedAt: true, uploadedByUserId: true },
      });
      signedPdfEvidence = [{
        id: pdf.id, fileName: pdf.fileName, sha256: pdf.contentSha256, uploadedAt: pdf.uploadedAt.toISOString(), uploadedByUserId: pdf.uploadedByUserId,
        verifiedByUserId: verification.verifiedByUserId, verifiedAt: verification.verifiedAt.toISOString(), verificationReason: verification.reason,
      }];
    }
    return terms('ACCEPTED', {
      editableTerms: hasPartner && allowAmendment ? amendmentBasis(document, proposal) : null,
      document, authorization, dispatch, acceptance, dispatchDetails: true, signedPdfEvidence,
      blocker: 'Client terms acceptance is recorded against this exact letter. Staff evidence does not establish external signature-provider acceptance or legal validity.',
    });
  }
  return terms('DISPATCHED', {
    document, authorization, dispatch, dispatchDetails: true, canRecordAcceptance: hasPartner,
    blocker: 'Record the designated signatory\'s response only after reviewing its source evidence.',
  });
}

/**
 * Source HasAcceptedTermsForFeeAgreementAsync: the accepted terms pinned to a fee agreement's exact quotation. Unlike a
 * new letter, an existing agreement does not lose its terms when later client inputs make its risk decision stale.
 */
export async function hasAcceptedTermsForFeeAgreement(client: Client, agreement: Omit<AgreementFee, 'milestones'> & {
  milestones?: FeeSplit['milestones'];
  firmId: string; proposalId: string; quotationVersionId: string; practiceClientId: string; engagementId: string | null;
}): Promise<boolean> {
  // An amendment adds a new linked version; only the newest letter in the chain can record the current terms.
  const documents = await client.commercialDocument.findMany({
    where: { firmId: agreement.firmId, proposalId: agreement.proposalId, quotationVersionId: agreement.quotationVersionId, kind: DOCUMENT_TYPE },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,
  });
  const document = documents[0];
  if (!document || document.acceptanceDecisionId === null) return false;
  if (document.bytes.length === 0 || document.sha256Hex !== sha256(document.bytes)) return false;
  const proposal = await client.opportunityProposal.findFirst({ where: { firmId: agreement.firmId, id: agreement.proposalId, practiceClientId: agreement.practiceClientId } });
  if (!proposal) return false;
  const opportunity = await client.opportunity.findFirst({ where: { firmId: agreement.firmId, id: proposal.opportunityId }, select: { id: true, serviceRoute: true } });
  const practiceClient = await client.client.findFirst({ where: { firmId: agreement.firmId, id: agreement.practiceClientId }, select: { id: true } });
  const quotation = await client.quotationVersion.findFirst({ where: { firmId: agreement.firmId, proposalId: agreement.proposalId, id: agreement.quotationVersionId }, select: { id: true, revision: true, fee: true, currency: true } });
  const decision = await client.clientAcceptanceDecision.findFirst({
    where: { firmId: agreement.firmId, id: document.acceptanceDecisionId!, clientId: agreement.practiceClientId, decision: 'Accepted', decidedByUserId: { not: null }, decidedAt: { not: null } },
    select: { id: true, serviceRoute: true, opportunityId: true, engagementId: true },
  });
  const milestones = agreement.milestones ?? await client.feeMilestone.findMany({
    where: { firmId: agreement.firmId, agreement: { proposalId: agreement.proposalId } },
    select: { kind: true, amount: true },
  });
  if (!opportunity || !practiceClient || !quotation || !decision || decision.serviceRoute !== opportunity.serviceRoute
      || (decision.opportunityId !== null && decision.opportunityId !== opportunity.id)
      || !matchesQuotedFee(quotation, { ...agreement, milestones }) || (decision.engagementId !== null && decision.engagementId !== agreement.engagementId)) return false;
  const letter: CurrentLetter = { proposal, clientId: agreement.practiceClientId, quotation, riskDecisionId: decision.id, document };
  const dispatches = await dispatchesFor(client, agreement.firmId, letter);
  return dispatches.length === 1 && (await currentAcceptance(client, agreement.firmId, letter, dispatches[0])) !== null;
}

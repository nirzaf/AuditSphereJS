import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { DOCX_CONTENT_TYPE, readDocxCustomProperties } from '../../platform/docx.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import {
  money, n2, optionalPlaces, QUOTATION_TEMPLATE, renderCommercialDocx, signed, type DocumentSection,
} from './commercial-document-renderer.js';
import { renderDeliverableDocx, type DeliverableSection } from '../../platform/deliverable-docx.js';
import { currentDataPlace, DATA_PLACE_REQUIRED, dataPlaceSection, letterTellsPlace } from './client-data-place.js';
import { riskDecisionForPeriod } from './engagement-risk-evidence.js';
import { ensureAgreement } from './fee-agreements-ui.js';
import { isCurrentAcceptedResponse, matchesAcceptedResponse } from './proposal-response-evidence.js';
import { field, lockFirm, proposalWorkspace, record } from './proposals-ui.js';
import { netTrim } from './net-trim.js';
import { currentSignatureSpecimen, latestFirmSeal } from './signature-specimens-ui.js';
import { latestQuotation, matchesOfferPrice, QUOTATION_APPROVED } from './quotation-evidence.js';
import { readLines } from './quotations-ui.js';
import { hasCurrentLetterAcceptance, letterTermsWorkspace } from './engagement-letter-terms-ui.js';
import { AMENDMENT_FIELDS, type AmendmentField, amendmentBasis } from './letter-amendment-terms.js';
import { resolveEngagementLetterTemplate } from './service-routes.js';

/**
 * Generated commercial documents in the source wire shape (source CommercialDocumentService,
 * CommercialDocumentWorkspaceQuery and the staff branch of the document download): GET /api/ui/proposals/{id}/documents,
 * POST /api/ui/proposals/{id}/documents/quotation and GET /api/commercial/documents/{id}/download.
 *
 * The brief quotation renders the approved quotation of the proposal into an immutable Word file keyed to that exact
 * quotation version. The engagement letter (POST .../documents/letter) needs the accepted, dispatched offer and the
 * client's matching response, a current unconditional Partner risk clearance for the proposal period, and the Partner's
 * registered signature and the firm seal, which it embeds; generating it also ensures the reviewed fee agreement. The
 * comprehensive proposal (tender) follows separately.
 */
type Client = Prisma.TransactionClient | typeof db;

export const DOCUMENT_QUOTATION = 'QUOTATION';
export const DOCUMENT_ENGAGEMENT_LETTER = 'ENGAGEMENT_LETTER';
const PROPOSAL_ACCEPTED = 'ACCEPTED';
export const QUOTATION_TIMELINE_REQUIRED = 'Add an estimated execution timeline in a new proposal revision before generating a new brief quotation.';
const GUID_D = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const MAX_LONG = 9223372036854775807n;
/** The source stores a proposal period as the validated yyyy-MM-dd text and prints that text. */
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

const authorized = (actor: StaffSessionActor, client: Client = db) => firmCommercialAuthority(actor, new Date(), client);
const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const blank = (value: string | null | undefined) => value === null || value === undefined || netTrim(value).length === 0;
const latestProfile = (client: Client, firmId: string) =>
  client.firmCommercialProfile.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });
/** Decimal(19,6) comparison by value, as the source compares decimals. */

/** GET /proposals/{id}/documents: blockers per document kind and the metadata of every generated document. */
export async function documentsWorkspace(actor: StaffSessionActor, proposalId: string) {
  const denied = () => new UiError(403, 'scope.denied');
  const view = await proposalWorkspace(actor, proposalId).catch(() => { throw denied(); });
  const proposal = await db.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
  if (!proposal) throw denied();
  const quotation = await latestQuotation(db, actor.firmId, proposalId);
  if (!(await authorized(actor))) throw denied();
  const profile = await latestProfile(db, actor.firmId);
  if (!(await authorized(actor))) throw denied();

  const common: string[] = [];
  if (!quotation || quotation.status !== QUOTATION_APPROVED || !matchesOfferPrice(quotation, proposal))
    common.push('Approve the current quotation and ensure its fee matches the proposal.');
  if (!profile) common.push('Configure the firm commercial profile before generating documents.');
  const letter = [...common];
  // The source asks for a firm-wide Partner; here that is firm-wide commercial authority (docs/parity D-P12).
  if (!(await authorized(actor))) letter.push('A current firm-wide Partner must generate the engagement letter.');
  if (proposal.status !== PROPOSAL_ACCEPTED || proposal.responseAt === null || proposal.practiceClientId === null)
    letter.push('Record client commercial acceptance and convert the proposal to a prospect client.');
  else if (proposal.sentAt === null || !(await isCurrentAcceptedResponse(db, actor.firmId, proposal)))
    letter.push('Client acceptance must cite the current dispatched offer; re-record acceptance against the exact current offer.');
  if (proposal.practiceClientId !== null) {
    const client = await db.client.findFirst({ where: { firmId: actor.firmId, id: proposal.practiceClientId }, select: { inputGeneration: true } });
    const decision = await riskDecisionForPeriod(db, actor.firmId, proposal.practiceClientId, view.serviceRoute, proposal.periodStart, proposal.periodEnd, proposal.opportunityId);
    if (!client || !decision || decision.decision !== 'Accepted' || decision.generation !== client.inputGeneration
        || decision.decidedByUserId === null || decision.decidedAt === null)
      letter.push('Complete the current acceptance checklist and record unconditional Partner risk clearance for this service.');
  }
  if (!resolveEngagementLetterTemplate(view.serviceRoute)) letter.push('The engagement letter template is not configured for this service route.');
  if (!(await currentSignatureSpecimen(actor.firmId, actor.userId)) || !(await latestFirmSeal(actor.firmId)))
    letter.push('Register the approved Partner signature and official firm seal.');
  const dataPlace = await currentDataPlace(db, actor.firmId);
  if (!dataPlace) letter.push(DATA_PLACE_REQUIRED);
  const tender = [...common];
  if (profile && [profile.firmHistoryAndRegistrations, profile.industryCredentials, profile.auditMethodology].some(blank))
    tender.push('Configure reviewed firm history, industry credentials and methodology chapters in Commercial settings.');

  const documents = await db.commercialDocument.findMany({
    where: { firmId: actor.firmId, proposalId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100,
    select: { id: true, quotationVersionId: true, kind: true, templateVersion: true, profileVersion: true, fileName: true, contentType: true, sha256Hex: true, createdAt: true },
  });
  const quotationBlockers: string[] = [];
  if (blank(proposal.timeline) && (!quotation || !(await db.commercialDocument.findFirst({
    where: { firmId: actor.firmId, quotationVersionId: quotation.id, kind: DOCUMENT_QUOTATION }, select: { id: true },
  })))) quotationBlockers.push(QUOTATION_TIMELINE_REQUIRED);
  const written = await db.commercialDocument.findFirst({ where: { firmId: actor.firmId, proposalId, kind: DOCUMENT_ENGAGEMENT_LETTER },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { clientDataPlace: true } });
  await proposalWorkspace(actor, proposalId).catch(() => { throw denied(); });
  const terms = await letterTermsWorkspace(actor, proposal, db, letter.length === 0);
  return {
    proposalId, quotationId: quotation?.id ?? null, profileVersion: profile?.version.toString() ?? null, firmName: profile?.legalName ?? null,
    history: profile?.firmHistoryAndRegistrations ?? null, credentials: profile?.industryCredentials ?? null, methodology: profile?.auditMethodology ?? null,
    commonBlockers: common, letterBlockers: letter, tenderBlockers: tender,
    documents: documents.map(d => ({
      id: d.id, quotationId: d.quotationVersionId, kind: d.kind, templateVersion: d.templateVersion, profileVersion: d.profileVersion.toString(),
      fileName: d.fileName, contentType: d.contentType, sha256: d.sha256Hex, createdAt: d.createdAt.toISOString(),
    })),
    quotationBlockers, terms, dataPlaceNews: !!written && !!dataPlace && !letterTellsPlace(written.clientDataPlace, dataPlace),
  };
}

/** The endpoint's binding and validation (source CommercialDocumentInput). */
function documentInput(payload: unknown) {
  const invalid = () => new UiError(400, 'request.invalid');
  const body = record(payload);
  if (!body) throw invalid();
  const quotationId = field(body, 'quotationId'), profileVersion = field(body, 'profileVersion'), reviewed = field(body, 'reviewed');
  const teamCvs = field(body, 'teamCvs'), timeline = field(body, 'timeline');
  if (typeof quotationId !== 'string' || !GUID_D.test(quotationId) || typeof reviewed !== 'boolean' || typeof profileVersion !== 'string') throw invalid();
  if (![teamCvs, timeline].every(x => x === undefined || x === null || typeof x === 'string')) throw invalid();
  if (!reviewed || quotationId === EMPTY_GUID || !/^\d+$/.test(profileVersion) || BigInt(profileVersion) > MAX_LONG || BigInt(profileVersion) < 1n
      || (typeof teamCvs === 'string' && teamCvs.length > 16000) || (typeof timeline === 'string' && timeline.length > 8000)) throw invalid();
  return { quotationId: quotationId.toLowerCase(), profileVersion: BigInt(profileVersion), reviewed, teamCvs: typeof teamCvs === 'string' ? teamCvs : '', timeline: typeof timeline === 'string' ? timeline : '' };
}

/** POST /proposals/{id}/documents/quotation (source GenerateBriefQuotationAsync): available before client acceptance. */
export async function generateBriefQuotation(actor: StaffSessionActor, proposalId: string, payload: unknown): Promise<{ id: string }> {
  const input = documentInput(payload);
  if (!(await authorized(actor))) throw refuse('scope.denied');
  try {
    return await db.$transaction(async tx => {
      if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
      if (!(await authorized(actor, tx))) throw refuse('scope.denied');
      const proposal = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
      if (!proposal) throw refuse('scope.denied');
      const quotation = await tx.quotationVersion.findFirst({ where: { firmId: actor.firmId, proposalId }, orderBy: [{ revision: 'desc' }] });
      if (!quotation || quotation.status !== QUOTATION_APPROVED || !matchesOfferPrice(quotation, proposal)) throw refuse('gate.blocked');
      const profile = await latestProfile(tx, actor.firmId);
      if (!profile) throw refuse('gate.blocked');
      if (input.quotationId !== quotation.id || input.profileVersion !== profile.version) throw refuse('revision.stale');
      const opportunity = await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
      if (!opportunity) throw refuse('scope.denied');
      const existing = await tx.commercialDocument.findFirst({
        where: { firmId: actor.firmId, quotationVersionId: quotation.id, kind: DOCUMENT_QUOTATION }, select: { id: true },
      });
      if (existing) return existing;
      if (blank(proposal.timeline)) throw refuse('gate.blocked');

      const lead = await tx.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId } });
      if (!lead) throw refuse('scope.denied');
      let clientName = lead.legalName;
      if (proposal.practiceClientId) {
        const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: proposal.practiceClientId }, select: { name: true, legalName: true } });
        if (!client) throw refuse('scope.denied');
        clientName = client.legalName ?? client.name;
      }
      const addressee = blank(lead.contactName) ? clientName : `${clientName} (attention ${lead.contactName})`;
      const now = new Date();
      const reference = `${proposal.id.replaceAll('-', '').slice(0, 8).toUpperCase()}-R${quotation.revision}`;
      const fee = quotation.fee;
      // MoneyPolicy.Normalize: half to even at the currency scale.
      const advance = fee.mul(50).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_EVEN);
      const balance = fee.minus(advance);
      const text = (value: Prisma.Decimal) => value.toFixed(6);
      const lines = readLines(quotation.lines);
      const sections: (DocumentSection | null)[] = [
        { heading: 'Engagement', paragraphs: [
          `Service: ${opportunity.serviceRoute}`, `Entity scope: ${opportunity.entityScope}`,
          `Period: ${isoDay(proposal.periodStart)} to ${isoDay(proposal.periodEnd)}`, `Service profile: ${proposal.serviceProfileId}`] },
        { heading: 'Scope of work', paragraphs: [proposal.scope] },
        { heading: 'Deliverables', paragraphs: [proposal.deliverables] },
        blank(proposal.timeline) ? null : { heading: 'Timeline', paragraphs: [proposal.timeline] },
        blank(proposal.exclusions) ? null : { heading: 'Exclusions', paragraphs: [proposal.exclusions] },
        blank(proposal.dependencies) ? null : { heading: 'Client responsibilities and dependencies', paragraphs: [proposal.dependencies] },
        { heading: 'Fee', paragraphs: [], table: {
          header: ['Role', 'Activity', 'Hours', 'Rate / hour', 'Amount'], rightAligned: [2, 3, 4],
          rows: [
            ...lines.map(l => [l.role, l.activity, optionalPlaces(l.hours, 2), n2(l.ratePerHour), n2(l.amount)]),
            ['Subtotal (hours × rate)', '', '', '', n2(text(quotation.baseAmount))],
            [`Complexity factor × ${optionalPlaces(text(quotation.complexityFactor), 4)}`, '', '', '', signed(text(quotation.complexityAmount))],
            [`Risk premium ${optionalPlaces(text(quotation.riskPremiumPercent), 4)}%`, '', '', '', signed(text(quotation.riskPremiumAmount))],
            [`Discount ${optionalPlaces(text(quotation.discountPercent), 4)}%`, '', '', '', signed(text(quotation.discountAmount.neg()))],
            [`Total fee (${quotation.currency})`, '', '', '', n2(text(fee))],
          ],
        } },
        quotation.nonStandardTerms ? { heading: 'Non-standard terms', paragraphs: [quotation.nonStandardTermsNote ?? ''] } : null,
        { heading: 'Payment terms', paragraphs: [
          `The agreed fee is ${money(text(fee), quotation.currency)}.`,
          `50% (${money(text(advance), quotation.currency)}) is payable in advance to activate the engagement and is recorded manually on receipt.`,
          `The remaining 50% (${money(text(balance), quotation.currency)}) is invoiced on delivery and sign-off of the final report.`] },
      ];
      const bytes = renderCommercialDocx({
        profile, title: 'Quotation', reference, date: now, addressedTo: addressee, signatureBlock: false,
        sections: sections.filter((s): s is DocumentSection => s !== null),
      });
      const id = randomUUID();
      await tx.commercialDocument.create({
        data: {
          id, firmId: actor.firmId, proposalId: proposal.id, quotationVersionId: quotation.id, kind: DOCUMENT_QUOTATION,
          templateVersion: QUOTATION_TEMPLATE, profileVersion: profile.version, fileName: `Quotation-${reference}.docx`,
          contentType: DOCX_CONTENT_TYPE, bytes: Buffer.from(bytes), sha256Hex: sha256(bytes), createdByUserId: actor.userId, createdAt: now,
        },
      });
      return { id };
    });
  } catch (error) {
    if (error instanceof UiError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw refuse('commercial.conflict');
    throw error;
  }
}

const DOCUMENT_TENDER = 'COMPREHENSIVE_PROPOSAL';
/**
 * POST /proposals/{id}/documents/letter (source GenerateEngagementLetterAsync): a firm-wide Partner (docs/parity D-P12)
 * generates the engagement letter for the accepted, converted proposal from the exact dispatched and accepted offer,
 * under the current unconditional Partner risk clearance for the proposal period. The letter embeds the Partner's
 * registered signature and the firm seal and records all three; generating it ensures the reviewed fee agreement.
 * One letter exists per quotation version; asking again returns it while its risk clearance is still the current one.
 */
export async function generateEngagementLetter(actor: StaffSessionActor, proposalId: string, payload: unknown): Promise<{ id: string }> {
  const input = documentInput(payload);
  if (!(await authorized(actor))) throw refuse('scope.denied');
  try {
    return await db.$transaction(async tx => {
      if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
      if (!(await authorized(actor, tx))) throw refuse('scope.denied');
      const proposal = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
      if (!proposal) throw refuse('scope.denied');
      const quotation = await tx.quotationVersion.findFirst({ where: { firmId: actor.firmId, proposalId }, orderBy: [{ revision: 'desc' }] });
      if (!quotation || quotation.status !== QUOTATION_APPROVED || !matchesOfferPrice(quotation, proposal)) throw refuse('gate.blocked');
      const profile = await latestProfile(tx, actor.firmId);
      if (!profile) throw refuse('gate.blocked');
      if (input.quotationId !== quotation.id || input.profileVersion !== profile.version) throw refuse('revision.stale');
      const opportunity = await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
      if (!opportunity) throw refuse('scope.denied');
      // STE 4.1.4: the template comes from the approved service route; a route without one fails closed.
      const template = resolveEngagementLetterTemplate(opportunity.serviceRoute);
      if (!template) throw refuse('gate.blocked');
      if (proposal.status !== PROPOSAL_ACCEPTED || proposal.sentAt === null || proposal.responseAt === null || proposal.practiceClientId === null)
        throw refuse('gate.blocked');
      const clientId = proposal.practiceClientId;
      // The client's guard row (source ClientSafetyState) is held so its input generation cannot move under the letter.
      const guard = await tx.$queryRaw<{ inputGeneration: bigint }[]>`
        SELECT "inputGeneration" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
      const risk = await riskDecisionForPeriod(tx, actor.firmId, clientId, opportunity.serviceRoute, proposal.periodStart, proposal.periodEnd, proposal.opportunityId);
      if (guard.length !== 1 || !risk || risk.decision !== 'Accepted' || risk.decidedByUserId === null || risk.decidedAt === null) throw refuse('gate.blocked');
      if (risk.generation !== guard[0].inputGeneration) throw refuse('generation.stale');
      // The letter uses the exact accepted terms: the dispatch binds one quotation revision and the response cites it.
      const dispatch = await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, proposalId, kind: 'PROPOSAL' } });
      if (!dispatch) throw refuse('gate.blocked');
      if (dispatch.quotationVersionId !== quotation.id) throw refuse('revision.stale');
      const response = await tx.proposalResponseRecord.findFirst({ where: { firmId: actor.firmId, proposalId } });
      const offer = dispatch.documentId ? await tx.commercialDocument.findFirst({ where: { firmId: actor.firmId, id: dispatch.documentId } }) : null;
      if (!matchesAcceptedResponse(proposal, dispatch, response, quotation, offer)) throw refuse('generation.stale');

      const existing = await tx.commercialDocument.findFirst({
        where: { firmId: actor.firmId, quotationVersionId: quotation.id, kind: DOCUMENT_ENGAGEMENT_LETTER },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, acceptanceDecisionId: true },
      });
      if (existing) {
        // A letter issued under an earlier risk clearance is history; reissue needs a newly approved commercial revision.
        if (existing.acceptanceDecisionId !== risk.id) throw refuse('generation.stale');
        return { id: existing.id };
      }

      const lead = await tx.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId } });
      const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId }, select: { name: true, legalName: true } });
      if (!lead || !client) throw refuse('scope.denied');
      const clientName = client.legalName ?? client.name;
      const addressee = blank(lead.contactName) ? clientName : `${clientName} (attention ${lead.contactName})`;
      const signature = await currentSignatureSpecimen(actor.firmId, actor.userId, tx);
      const seal = await latestFirmSeal(actor.firmId, tx);
      const dataPlace = await currentDataPlace(tx, actor.firmId);
      if (!signature || !seal || !dataPlace) throw refuse('gate.blocked');
      const signatory = await tx.user.findFirst({ where: { id: actor.userId }, select: { displayName: true, email: true } });
      if (!signatory) throw refuse('scope.denied');

      const now = new Date();
      const reference = `${proposal.id.replaceAll('-', '').slice(0, 8).toUpperCase()}-R${quotation.revision}`;
      const fee = quotation.fee;
      const advance = fee.mul(50).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_EVEN);
      const balance = fee.minus(advance);
      const text = (value: Prisma.Decimal) => value.toFixed(6);
      const sections: (DeliverableSection | null)[] = [
        { heading: template.heading, paragraphs: [`We are pleased to confirm the terms on which ${profile.legalName} will act for ${clientName}.`] },
        { heading: 'Engagement', paragraphs: [
          `Service: ${opportunity.serviceRoute}`, `Entity scope: ${opportunity.entityScope}`,
          `Period: ${isoDay(proposal.periodStart)} to ${isoDay(proposal.periodEnd)}`, `Service profile: ${proposal.serviceProfileId}`] },
        { heading: 'Scope of work', paragraphs: [proposal.scope] },
        { heading: 'Deliverables', paragraphs: [proposal.deliverables] },
        blank(proposal.timeline) ? null : { heading: 'Timeline', paragraphs: [proposal.timeline] },
        blank(proposal.exclusions) ? null : { heading: 'Exclusions', paragraphs: [proposal.exclusions] },
        blank(proposal.dependencies) ? null : { heading: 'Client responsibilities and dependencies', paragraphs: [proposal.dependencies] },
        { heading: 'Firm contact', paragraphs: [profile.address, profile.contactEmail, profile.contactPhone] },
        { heading: 'Reviewed engagement terms', paragraphs: [profile.closingText] },
        { heading: 'Fee', paragraphs: [`Total agreed fee: ${money(text(fee), quotation.currency)}.`] },
        quotation.nonStandardTerms ? { heading: 'Non-standard terms', paragraphs: [quotation.nonStandardTermsNote ?? ''] } : null,
        { heading: 'Payment terms', paragraphs: [
          `The agreed fee is ${money(text(fee), quotation.currency)}.`,
          `50% (${money(text(advance), quotation.currency)}) is payable in advance to activate the engagement and is recorded manually on receipt.`,
          `The remaining 50% (${money(text(balance), quotation.currency)}) is invoiced on delivery and sign-off of the final report.`] },
        dataPlaceSection(dataPlace),
        { heading: 'Acceptance', paragraphs: ['For the client: ________________________   Date: __________'] },
      ];
      const bytes = renderDeliverableDocx({
        firmName: profile.legalName, title: 'Engagement letter', reference, date: now, addressedTo: addressee,
        sections: sections.filter((x): x is DeliverableSection => x !== null), signatureLabel: 'Engagement Partner',
        // The source prints the user's display name; an account without one prints its email address.
        signature: { png: signature.pngContent, widthPixels: signature.widthPixels, heightPixels: signature.heightPixels,
          signatoryName: signatory.displayName ?? signatory.email, signatoryRole: 'Engagement Partner', date: now },
        firmSeal: seal.pngContent,
      });
      try {
        await ensureAgreement(tx, actor, proposal.id);
      } catch (error) {
        // The source endpoint answers only the refusal code.
        if (error instanceof UiError) throw refuse(((error.getResponse() as { code?: string }).code) ?? 'gate.blocked');
        throw error;
      }
      const id = randomUUID();
      await tx.commercialDocument.create({
        data: {
          id, firmId: actor.firmId, proposalId: proposal.id, quotationVersionId: quotation.id, kind: DOCUMENT_ENGAGEMENT_LETTER,
          templateVersion: template.id, profileVersion: profile.version, fileName: `EngagementLetter-${reference}.docx`,
          contentType: DOCX_CONTENT_TYPE, bytes: Buffer.from(bytes), sha256Hex: sha256(bytes), createdByUserId: actor.userId, createdAt: now,
          acceptanceDecisionId: risk.id, commercialAcceptedAt: proposal.responseAt, signatureSpecimenId: signature.id, firmSealSpecimenId: seal.id, clientDataPlaceId: dataPlace.id,
        },
      });
      return { id };
    });
  } catch (error) {
    if (error instanceof UiError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw refuse('commercial.conflict');
    throw error;
  }
}


type AmendmentInput = { letterSha256: string; reason: string; changes: Partial<Record<AmendmentField, string | null>> };

/** The reviewed amendment request: the exact current letter digest, a reason and the changed terms, if any. */
function amendmentInput(payload: unknown): AmendmentInput {
  const body = record(payload);
  const changes = body ? record(field(body, 'changes')) : null;
  const letterSha256 = body ? field(body, 'letterSha256') : undefined;
  const reasonRaw = body ? field(body, 'reason') : undefined;
  const invalid = () => new UiError(400, 'request.invalid');
  if (!body || !changes || typeof letterSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(letterSha256) || typeof reasonRaw !== 'string') throw invalid();
  const reason = netTrim(reasonRaw);
  if (reason.length < 10 || reason.length > 2000 || reason.includes('\u0000')) throw invalid();
  const entries = Object.entries(changes);
  if (entries.some(([key]) => !(AMENDMENT_FIELDS as readonly string[]).includes(key))) throw invalid();
  const parsed: Partial<Record<AmendmentField, string | null>> = {};
  for (const [key, raw] of entries) {
    if (typeof raw !== 'string' || raw.length > 4000 || raw.includes('\u0000')) throw invalid();
    const value = netTrim(raw);
    if ((key === 'scope' || key === 'deliverables') && value.length === 0) throw invalid();
    parsed[key as AmendmentField] = value.length === 0 ? null : value;
  }
  return { letterSha256: letterSha256.toLowerCase(), reason, changes: parsed };
}

/**
 * POST /proposals/{id}/documents/{documentId}/amendment (AC-03, M1-04): a materially amended
 * Engagement Letter is a new linked immutable version. The current accepted letter is not
 * overwritten: the new document supersedes it, needs its own Partner authorization, dispatch and
 * client acceptance, and the superseded letter's evidence remains retained. Only a firm-wide
 * Partner may amend, and only a current accepted letter can be amended.
 */
export async function amendEngagementLetter(actor: StaffSessionActor, proposalId: string, documentId: string, payload: unknown): Promise<{ id: string }> {
  const input = amendmentInput(payload);
  if (!(await authorized(actor))) throw refuse('scope.denied');
  try {
    return await db.$transaction(async tx => {
      if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
      if (!(await authorized(actor, tx))) throw refuse('scope.denied');
      const proposal = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
      if (!proposal) throw refuse('scope.denied');
      if (proposal.status !== PROPOSAL_ACCEPTED || proposal.sentAt === null || proposal.responseAt === null || proposal.practiceClientId === null)
        throw refuse('gate.blocked');
      const quotation = await tx.quotationVersion.findFirst({ where: { firmId: actor.firmId, proposalId }, orderBy: [{ revision: 'desc' }, { id: 'desc' }] });
      if (!quotation || quotation.status !== QUOTATION_APPROVED || !matchesOfferPrice(quotation, proposal)) throw refuse('gate.blocked');
      const opportunity = await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
      if (!opportunity) throw refuse('scope.denied');
      const template = resolveEngagementLetterTemplate(opportunity.serviceRoute);
      if (!template) throw refuse('gate.blocked');
      const profile = await latestProfile(tx, actor.firmId);
      if (!profile) throw refuse('gate.blocked');
      const latest = await tx.commercialDocument.findFirst({
        where: { firmId: actor.firmId, proposalId, kind: DOCUMENT_ENGAGEMENT_LETTER },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { clientDataPlace: true },
      });
      if (!latest || latest.id !== documentId || latest.sha256Hex.toLowerCase() !== input.letterSha256) throw refuse('generation.stale');
      if (latest.quotationVersionId !== quotation.id || latest.acceptanceDecisionId === null) throw refuse('gate.blocked');
      // Only an executed (accepted) letter can be materially amended; an unaccepted draft is simply regenerated.
      if (!(await hasCurrentLetterAcceptance(tx, actor.firmId, proposalId, latest.id, latest.acceptanceDecisionId))) throw refuse('gate.blocked');
      const current = amendmentBasis(latest, proposal);
      if (!current) throw refuse('gate.blocked');
      const amended: Record<AmendmentField, string | null> = { ...current };
      for (const key of AMENDMENT_FIELDS) if (key in input.changes) amended[key] = input.changes[key] ?? null;
      const dataPlace = await currentDataPlace(tx, actor.firmId);
      // New data places are news to the client too (R23-D08), also when no other term changes.
      if (AMENDMENT_FIELDS.every(key => (amended[key] ?? '') === (current[key] ?? '')) && (!dataPlace || letterTellsPlace(latest.clientDataPlace, dataPlace))) throw refuse('request.invalid');
      const clientId = proposal.practiceClientId;
      const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId }, select: { name: true, legalName: true } });
      const lead = await tx.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId } });
      if (!client || !lead) throw refuse('scope.denied');
      const signature = await currentSignatureSpecimen(actor.firmId, actor.userId, tx);
      const seal = await latestFirmSeal(actor.firmId, tx);
      const signatory = await tx.user.findFirst({ where: { id: actor.userId }, select: { displayName: true, email: true } });
      if (!signature || !seal || !signatory || !dataPlace) throw refuse('gate.blocked');
      const clientName = client.legalName ?? client.name;
      const addressee = blank(lead.contactName) ? clientName : `${clientName} (attention ${lead.contactName})`;
      const version = await tx.commercialDocument.count({
        where: { firmId: actor.firmId, proposalId, quotationVersionId: quotation.id, kind: DOCUMENT_ENGAGEMENT_LETTER },
      }) + 1;
      const now = new Date(Math.max(Date.now(), latest.createdAt.getTime() + 1));
      const reference = `${proposal.id.replaceAll('-', '').slice(0, 8).toUpperCase()}-R${quotation.revision}-A${version}`;
      const fee = quotation.fee;
      const advance = fee.mul(50).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_EVEN);
      const balance = fee.minus(advance);
      const text = (value: Prisma.Decimal) => value.toFixed(6);
      const sections: (DeliverableSection | null)[] = [
        { heading: template.heading, paragraphs: [`We are pleased to confirm the terms on which ${profile.legalName} will act for ${clientName}.`] },
        { heading: 'Amendment to agreed terms', paragraphs: [
          `This version supersedes the engagement letter \"${latest.fileName}\" (SHA-256 ${latest.sha256Hex}) and records the amended terms below.`,
          `Reason for the amendment: ${input.reason}`] },
        { heading: 'Engagement', paragraphs: [
          `Service: ${opportunity.serviceRoute}`, `Entity scope: ${opportunity.entityScope}`,
          `Period: ${isoDay(proposal.periodStart)} to ${isoDay(proposal.periodEnd)}`, `Service profile: ${proposal.serviceProfileId}`] },
        { heading: 'Scope of work', paragraphs: [amended.scope ?? ''] },
        { heading: 'Deliverables', paragraphs: [amended.deliverables ?? ''] },
        blank(amended.timeline) ? null : { heading: 'Timeline', paragraphs: [amended.timeline!] },
        blank(amended.exclusions) ? null : { heading: 'Exclusions', paragraphs: [amended.exclusions!] },
        blank(amended.dependencies) ? null : { heading: 'Client responsibilities and dependencies', paragraphs: [amended.dependencies!] },
        { heading: 'Firm contact', paragraphs: [profile.address, profile.contactEmail, profile.contactPhone] },
        { heading: 'Reviewed engagement terms', paragraphs: [profile.closingText] },
        { heading: 'Fee', paragraphs: [`Total agreed fee: ${money(text(fee), quotation.currency)}.`] },
        quotation.nonStandardTerms ? { heading: 'Non-standard terms', paragraphs: [quotation.nonStandardTermsNote ?? ''] } : null,
        { heading: 'Payment terms', paragraphs: [
          `The agreed fee is ${money(text(fee), quotation.currency)}.`,
          `50% (${money(text(advance), quotation.currency)}) is payable in advance to activate the engagement and is recorded manually on receipt.`,
          `The remaining 50% (${money(text(balance), quotation.currency)}) is invoiced on delivery and sign-off of the final report.`] },
        dataPlaceSection(dataPlace),
        { heading: 'Acceptance', paragraphs: ['For the client: ________________________   Date: __________'] },
      ];
      const bytes = renderDeliverableDocx({
        firmName: profile.legalName, title: 'Engagement letter — amended terms', reference, date: now, addressedTo: addressee,
        sections: sections.filter((x): x is DeliverableSection => x !== null), signatureLabel: 'Engagement Partner',
        signature: { png: signature.pngContent, widthPixels: signature.widthPixels, heightPixels: signature.heightPixels,
          signatoryName: signatory.displayName ?? signatory.email, signatoryRole: 'Engagement Partner', date: now },
        firmSeal: seal.pngContent,
      });
      const id = randomUUID();
      await tx.commercialDocument.create({ data: {
        id, firmId: actor.firmId, proposalId: proposal.id, quotationVersionId: quotation.id, kind: DOCUMENT_ENGAGEMENT_LETTER,
        templateVersion: template.id, profileVersion: profile.version, fileName: `EngagementLetter-${reference}.docx`,
        contentType: DOCX_CONTENT_TYPE, bytes: Buffer.from(bytes), sha256Hex: sha256(bytes), createdByUserId: actor.userId, createdAt: now,
        acceptanceDecisionId: latest.acceptanceDecisionId, commercialAcceptedAt: latest.commercialAcceptedAt ?? proposal.responseAt,
        signatureSpecimenId: signature.id, firmSealSpecimenId: seal.id, clientDataPlaceId: dataPlace.id, supersedesDocumentId: latest.id, amendmentReason: input.reason,
      } });
      return { id };
    });
  } catch (error) {
    if (error instanceof UiError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw refuse('commercial.conflict');
    throw error;
  }
}


export const TENDER_TEMPLATE = 'COMMERCIAL-TENDER-v1';
const TENDER_INPUT_PROPERTY = 'AuditSphereTenderInputSha256';
const CUSTOM_PROPERTY_FORMAT = '{D5CDD505-2E9C-101B-9397-08002B2CF9AE}';

/**
 * System.Text.Json's default string encoding: printable ASCII stays as it is except the HTML-sensitive characters,
 * the two-character escapes are used where they exist, and everything else is a \uXXXX escape of its UTF-16 units.
 */
const JSON_SHORT: Record<number, string> = { 0x08: '\\b', 0x09: '\\t', 0x0a: '\\n', 0x0c: '\\f', 0x0d: '\\r', 0x5c: '\\\\' };
export function jsonString(value: string) {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (JSON_SHORT[code]) out += JSON_SHORT[code];
    else if (code >= 0x20 && code <= 0x7e && !'"&\'+<>`'.includes(value[i])) out += value[i];
    else out += `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return `${out}"`;
}

/**
 * The reviewed inputs of a comprehensive proposal, hashed in the source's record order and serializer shape
 * (source TenderInputHash, schema version 1): generation time and actor are excluded so a replay verifies.
 */
function tenderInputHash(fields: [string, string | number | bigint | null | { decimal: string }][]) {
  const json = `{${fields.map(([key, value]) => `"${key}":${value === null ? 'null' : typeof value === 'string' ? jsonString(value)
    : typeof value === 'object' ? value.decimal : value.toString()}`).join(',')}}`;
  return createHash('sha256').update(json, 'utf8').digest('hex');
}

/** The single input-hash property of a stored comprehensive proposal, or null when it is missing or malformed. */
function storedTenderInputHash(bytes: Uint8Array) {
  const matches = (readDocxCustomProperties(bytes) ?? []).filter(p => p.name.toLowerCase() === TENDER_INPUT_PROPERTY.toLowerCase());
  if (matches.length !== 1) return null;
  const [property] = matches;
  if (property.name !== TENDER_INPUT_PROPERTY || property.propertyId < 2 || property.formatId.toLowerCase() !== CUSTOM_PROPERTY_FORMAT.toLowerCase()) return null;
  return /^[0-9a-fA-F]{64}$/.test(property.value) ? property.value : null;
}

/**
 * POST /proposals/{id}/documents/tender (source GenerateTenderAsync): five reviewed chapters tied to one approved
 * price revision. The reviewed team CVs and timeline are part of the document's identity, so asking again with
 * different inputs for the same quotation is refused as stale rather than returning a document that does not
 * match them.
 */
export async function generateTender(actor: StaffSessionActor, proposalId: string, payload: unknown): Promise<{ id: string }> {
  const input = documentInput(payload);
  if (!(await authorized(actor))) throw refuse('scope.denied');
  if (!input.reviewed || blank(input.teamCvs) || blank(input.timeline)) throw refuse('commercial.invalid');
  try {
    return await db.$transaction(async tx => {
      if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
      if (!(await authorized(actor, tx))) throw refuse('scope.denied');
      const proposal = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
      if (!proposal) throw refuse('scope.denied');
      const quotation = await tx.quotationVersion.findFirst({ where: { firmId: actor.firmId, proposalId }, orderBy: [{ revision: 'desc' }] });
      if (!quotation || quotation.status !== QUOTATION_APPROVED || !matchesOfferPrice(quotation, proposal)) throw refuse('gate.blocked');
      if (input.quotationId !== quotation.id) throw refuse('revision.stale');
      const profile = await latestProfile(tx, actor.firmId);
      if (profile?.version !== input.profileVersion) throw refuse('revision.stale');
      const previous = await tx.commercialDocument.findFirst({ where: { firmId: actor.firmId, quotationVersionId: quotation.id, kind: DOCUMENT_TENDER } });
      const profileReady = ![profile.firmHistoryAndRegistrations, profile.industryCredentials, profile.auditMethodology].some(blank);
      const opportunity = await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
      const lead = opportunity && await tx.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId } });
      if (!opportunity || !lead) throw refuse('scope.denied');
      let clientName = lead.legalName;
      if (proposal.practiceClientId) {
        const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: proposal.practiceClientId }, select: { name: true, legalName: true } });
        if (!client) throw refuse('scope.denied');
        clientName = client.legalName ?? client.name;
      }
      const fee = quotation.fee;
      const advance = fee.mul('0.5').toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_EVEN);
      const balance = fee.minus(advance);
      const reference = `${proposalId.replaceAll('-', '').toLowerCase()}-R${quotation.revision}`;
      const teamCvs = netTrim(input.teamCvs), timeline = netTrim(input.timeline);
      const periodStart = isoDay(proposal.periodStart), periodEnd = isoDay(proposal.periodEnd);
      const inputHash = tenderInputHash([
        ['SchemaVersion', 1], ['TemplateVersion', TENDER_TEMPLATE], ['FirmId', actor.firmId.toLowerCase()], ['ProposalId', proposal.id],
        ['ProposalRevision', proposal.revision], ['QuotationVersionId', quotation.id], ['QuotationRevision', quotation.revision],
        ['ProfileId', profile.id], ['ProfileVersion', profile.version], ['LogoSha256Hex', profile.logoSha256Hex],
        ['FirmLegalName', profile.legalName], ['FirmAddress', profile.address], ['ContactEmail', profile.contactEmail],
        ['ContactPhone', profile.contactPhone], ['AccentColorHex', profile.accentColorHex], ['ClosingText', profile.closingText],
        ['FirmHistoryAndRegistrations', profile.firmHistoryAndRegistrations], ['IndustryCredentials', profile.industryCredentials],
        ['AuditMethodology', profile.auditMethodology], ['ServiceRoute', opportunity.serviceRoute], ['ClientName', clientName],
        ['Reference', reference], ['ProposalScope', proposal.scope], ['PeriodStart', periodStart], ['PeriodEnd', periodEnd],
        ['Fee', { decimal: fee.toFixed(6) }], ['Currency', quotation.currency], ['Advance', { decimal: advance.toFixed(2) }],
        ['Balance', { decimal: balance.toFixed(6) }], ['Deliverables', proposal.deliverables], ['AssignedTeamCvs', teamCvs],
        ['DeliverablesTimeline', timeline],
      ]);

      if (previous) {
        // Verify the bytes before reading the package's input-hash property.
        if (previous.bytes.length === 0 || previous.sha256Hex.toLowerCase() !== sha256(previous.bytes)
            || previous.proposalId !== proposalId || previous.templateVersion !== TENDER_TEMPLATE || !profileReady
            || previous.profileVersion !== profile.version || storedTenderInputHash(previous.bytes)?.toLowerCase() !== inputHash)
          // The source explains: the existing proposal is unverifiable or its reviewed inputs changed; a new quotation
          // revision is needed before revised content, and the saved document stays available. Its wire carries the code only.
          throw refuse('revision.stale');
        return { id: previous.id };
      }
      if (!profileReady) throw refuse('gate.blocked');
      const now = new Date();
      const money2 = (value: Prisma.Decimal) => n2(value.toFixed(6));
      const sections: DocumentSection[] = [
        { heading: '1. Firm profile, history and commercial registrations', paragraphs: [profile.firmHistoryAndRegistrations] },
        { heading: '2. Assigned Engagement Partner and audit team CVs', paragraphs: [teamCvs] },
        { heading: '3. Industry credentials and portfolio evidence', paragraphs: [profile.industryCredentials] },
        { heading: '4. Audit methodology', paragraphs: [profile.auditMethodology, `Service: ${opportunity.serviceRoute}. Scope: ${proposal.scope}.`] },
        { heading: '5. Fee schedule and deliverables timeline', paragraphs: [
          `Period: ${periodStart} to ${periodEnd}. Agreed fee: ${money2(fee)} ${quotation.currency}.`,
          `Advance 50%: ${money2(advance)} ${quotation.currency}; final balance: ${money2(balance)} ${quotation.currency}.`,
          proposal.deliverables, timeline] },
      ];
      const bytes = renderCommercialDocx(
        { profile, title: 'Comprehensive proposal', reference, date: now, addressedTo: clientName, sections, signatureBlock: false },
        [{ formatId: CUSTOM_PROPERTY_FORMAT, propertyId: 2, name: TENDER_INPUT_PROPERTY, value: inputHash }],
      );
      const id = randomUUID();
      await tx.commercialDocument.create({
        data: {
          id, firmId: actor.firmId, proposalId: proposal.id, quotationVersionId: quotation.id, kind: DOCUMENT_TENDER,
          templateVersion: TENDER_TEMPLATE, profileVersion: profile.version, fileName: `ComprehensiveProposal-${reference}.docx`,
          contentType: DOCX_CONTENT_TYPE, bytes: Buffer.from(bytes), sha256Hex: sha256(bytes), createdByUserId: actor.userId, createdAt: now,
        },
      });
      return { id };
    });
  } catch (error) {
    if (error instanceof UiError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw refuse('commercial.conflict');
    throw error;
  }
}

/**
 * GET /api/commercial/documents/{id}/download, staff branch (source CommercialDocumentService.GetAsync): firm-wide
 * commercial authority reads any document of the firm. Client users receive only official payment receipts, which
 * arrive with the fee agreement port; unknown and out-of-scope identifiers refuse alike.
 */
export async function commercialDocumentDownload(actor: StaffSessionActor, documentId: string) {
  const document = await db.commercialDocument.findFirst({
    where: { firmId: actor.firmId, id: documentId }, select: { bytes: true, contentType: true, fileName: true },
  });
  if (!document || !(await authorized(actor))) throw new UiError(403, 'scope.denied');
  return document;
}

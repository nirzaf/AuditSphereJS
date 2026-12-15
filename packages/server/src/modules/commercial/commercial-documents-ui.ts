import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { DOCX_CONTENT_TYPE } from '../../platform/docx.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import {
  invariantShortDate, money, n2, optionalPlaces, QUOTATION_TEMPLATE, renderCommercialDocx, signed, type DocumentSection,
} from './commercial-document-renderer.js';
import { field, lockFirm, netTrim, proposalWorkspace, record } from './proposals-ui.js';
import { latestQuotation, QUOTATION_APPROVED } from './quotation-evidence.js';
import { readLines } from './quotations-ui.js';
import { resolveEngagementLetterTemplate } from './service-routes.js';

/**
 * Generated commercial documents in the source wire shape (source CommercialDocumentService,
 * CommercialDocumentWorkspaceQuery and the staff branch of the document download): GET /api/ui/proposals/{id}/documents,
 * POST /api/ui/proposals/{id}/documents/quotation and GET /api/commercial/documents/{id}/download.
 *
 * The brief quotation renders the approved quotation of the proposal into an immutable Word file keyed to that exact
 * quotation version. The engagement letter needs the proposal's dispatch, the client's response, a Partner risk
 * clearance and registered signature and seal specimens, none of which is ported yet; the workspace therefore reports
 * its letter as not generated and lists what blocks it. The comprehensive proposal (tender) follows separately.
 */
type Client = Prisma.TransactionClient | typeof db;

export const DOCUMENT_QUOTATION = 'QUOTATION';
const DOCUMENT_ENGAGEMENT_LETTER = 'ENGAGEMENT_LETTER';
const PROPOSAL_ACCEPTED = 'ACCEPTED';
export const QUOTATION_TIMELINE_REQUIRED = 'Add an estimated execution timeline in a new proposal revision before generating a new brief quotation.';
const GUID_D = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const MAX_LONG = 9223372036854775807n;

const authorized = (actor: StaffSessionActor, client: Client = db) => firmCommercialAuthority(actor, new Date(), client);
const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const blank = (value: string | null | undefined) => value === null || value === undefined || netTrim(value).length === 0;
const latestProfile = (client: Client, firmId: string) =>
  client.firmCommercialProfile.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });
/** Decimal(19,6) comparison by value, as the source compares decimals. */
const sameAmount = (a: Prisma.Decimal, b: Prisma.Decimal) => a.equals(b);

/** The letter's terms when no engagement letter can be generated yet (source EngagementLetterTermsService). */
function letterTerms(status: 'NOT_GENERATED' | 'STALE', blocker: string) {
  return {
    status, documentId: null, documentSha256: null, authorizationEvidenceId: null, authorizedAt: null, dispatchRecordId: null,
    recipientName: null, recipientEmail: null, recipientAuthorityBasis: null, dispatchedAt: null, acceptanceEvidenceId: null,
    acceptedAt: null, channel: null, evidenceReference: null, blocker, canRecordAuthorization: false, canRecordDispatch: false,
    canRecordAcceptance: false, dispatchChannel: null, dispatchEvidenceReference: null, signedPdfEvidence: null,
    canUploadSignedPdf: false, canVerifySignedPdf: false,
  };
}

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
  if (!quotation || quotation.status !== QUOTATION_APPROVED || !sameAmount(quotation.fee, proposal.fee))
    common.push('Approve the current quotation and ensure its fee matches the proposal.');
  if (!profile) common.push('Configure the firm commercial profile before generating documents.');
  const letter = [...common];
  // The source asks for a firm-wide Partner; here that is firm-wide commercial authority (docs/parity D-P12).
  if (!(await authorized(actor))) letter.push('A current firm-wide Partner must generate the engagement letter.');
  if (proposal.status !== PROPOSAL_ACCEPTED || proposal.practiceClientId === null)
    letter.push('Record client commercial acceptance and convert the proposal to a prospect client.');
  else
    // Client responses and their evidence are not ported, so an acceptance can never be shown to cite the current offer.
    letter.push('Client acceptance must cite the current dispatched offer; re-record acceptance against the exact current offer.');
  if (proposal.practiceClientId !== null)
    // The engagement risk clearance for the proposal period is not ported, so it is never shown to stand.
    letter.push('Complete the current acceptance checklist and record unconditional Partner risk clearance for this service.');
  if (!resolveEngagementLetterTemplate(view.serviceRoute)) letter.push('The engagement letter template is not configured for this service route.');
  // Signature and seal specimens are not ported, so none is registered.
  letter.push('Register the approved Partner signature and official firm seal.');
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
  await proposalWorkspace(actor, proposalId).catch(() => { throw denied(); });
  const letters = await db.commercialDocument.count({ where: { firmId: actor.firmId, proposalId, kind: DOCUMENT_ENGAGEMENT_LETTER } });
  const terms = letters === 0
    ? letterTerms('NOT_GENERATED', 'Generate the engagement letter from the current accepted offer and unconditional Partner clearance.')
    : letterTerms('STALE', 'Terms workflow is unavailable for this proposal.');
  return {
    proposalId, quotationId: quotation?.id ?? null, profileVersion: profile?.version.toString() ?? null, firmName: profile?.legalName ?? null,
    history: profile?.firmHistoryAndRegistrations ?? null, credentials: profile?.industryCredentials ?? null, methodology: profile?.auditMethodology ?? null,
    commonBlockers: common, letterBlockers: letter, tenderBlockers: tender,
    documents: documents.map(d => ({
      id: d.id, quotationId: d.quotationVersionId, kind: d.kind, templateVersion: d.templateVersion, profileVersion: d.profileVersion.toString(),
      fileName: d.fileName, contentType: d.contentType, sha256: d.sha256Hex, createdAt: d.createdAt.toISOString(),
    })),
    quotationBlockers, terms,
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
  return { quotationId: quotationId.toLowerCase(), profileVersion: BigInt(profileVersion) };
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
      if (!quotation || quotation.status !== QUOTATION_APPROVED || !sameAmount(quotation.fee, proposal.fee)) throw refuse('gate.blocked');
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
          `Period: ${invariantShortDate(proposal.periodStart)} to ${invariantShortDate(proposal.periodEnd)}`, `Service profile: ${proposal.serviceProfileId}`] },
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

import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { mailAddress } from '../../platform/mail-address.js';
import { n2 } from './commercial-document-renderer.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { isCurrentUnconditionalAcceptance } from './client-acceptance-ui.js';
import { resolveClientRouting, type RecipientResolution } from './client-routing-ui.js';
import { latestQuotation, QUOTATION_APPROVED, requiredApprovalsStand, storedRequirements } from './quotation-evidence.js';

/**
 * Opportunity proposals in the source wire shape (source PracticeCrmService.ReviseProposalAsync and ApproveProposalAsync,
 * CommercialWorkspaceQuery.ProposalAsync): POST /api/ui/opportunities/{id}/proposals, GET /api/ui/proposals/{id} and
 * POST /api/ui/proposals/{id}/review. Every revision is a new row; the previous one is superseded and kept.
 *
 * POST /api/ui/proposals/{id}/sent (source SendProposalAsync) freezes the recipient and the exact rendered quotation in a
 * queued commercial notification, and POST /api/ui/proposals/{id}/response (source RecordProposalResponseAsync) records the
 * client's immutable answer to that exact dispatch. The rendered quotation artifact is read as the source reads it.
 */
type Client = Prisma.TransactionClient | typeof db;

export const PROPOSAL_DRAFT = 'DRAFT';
export const PROPOSAL_INTERNAL_REVIEW = 'INTERNAL_REVIEW';
const PROPOSAL_SENT = 'SENT';
const PROPOSAL_ACCEPTED = 'ACCEPTED';
const PROPOSAL_DECLINED = 'DECLINED';
const RESPONSE_CHANNELS = ['EMAIL', 'SIGNED_LETTER', 'IN_PERSON', 'PHONE'];
const PROPOSAL_SUPERSEDED = 'SUPERSEDED';
const MAX_TIMELINE = 4000;
const GUID_D = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const MAX_LONG = 9223372036854775807n;
/** .NET string.Trim(): Unicode white space at both ends. */
const WS = '\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const EDGES = new RegExp(`^[${WS}]+|[${WS}]+$`, 'g');
export const netTrim = (value: string) => value.replace(EDGES, '');
const blank = (value: string | null | undefined) => value === null || value === undefined || netTrim(value).length === 0;
const day = (date: Date) => date.toISOString().slice(0, 10);

/** The source binds JSON bodies case-insensitively (web defaults). */
export function field(body: Record<string, unknown>, name: string): unknown {
  if (name in body) return body[name];
  const lower = name.toLowerCase();
  const key = Object.keys(body).find(k => k.toLowerCase() === lower);
  return key === undefined ? undefined : body[key];
}
export const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
/** long.TryParse(text, NumberStyles.None): digits only, within a signed 64-bit value. */
export function longText(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= MAX_LONG ? parsed : null;
}

export async function lockFirm(tx: Prisma.TransactionClient, firmId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
  return rows.length === 1;
}
const authorized = (actor: StaffSessionActor, client: Client = db) => firmCommercialAuthority(actor, new Date(), client);

function isoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && day(date) === value && value >= '0001-01-01';
}

/** Exact fee text: digits with an optional point (decimal.TryParse with AllowDecimalPoint), kept as typed. */
type ExactFee = { whole: string; fraction: string };
function feeText(value: unknown): ExactFee | null {
  if (typeof value !== 'string' || !/^(\d+\.?\d*|\.\d+)$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const significant = whole.replace(/^0+/, '');
  // .NET decimal holds at most 28 to 29 significant integer digits; anything larger fails to parse there.
  if (significant.length > 28) return null;
  return { whole: significant || '0', fraction };
}
/** The fee as numeric(19, 6) text, or null when it has more than six decimals or thirteen integer digits. */
function storedFee(fee: ExactFee): string | null {
  const fraction = fee.fraction.replace(/0+$/, '');
  if (fraction.length > 6 || fee.whole.length > 13) return null;
  return `${fee.whole}.${fraction.padEnd(6, '0')}`;
}
/** decimal.ToString("G29") for a value of at most six decimals: no trailing zeros, scientific below 0.00001. */
export function g29(fixed6: string): string {
  const [whole, fraction] = fixed6.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  if (whole === '0' && /^0{5}[1-9]$/.test(fraction)) return `${fraction[5]}E-06`;
  return trimmed ? `${whole}.${trimmed}` : whole;
}

/** System.Text.Json's default encoder: ASCII only, with HTML-sensitive characters escaped. */
function jsonText(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (code < 0x20 || code > 0x7e || '"&\'+<>`'.includes(ch)) {
      for (let i = 0; i < ch.length; i++) out += '\\u' + ch.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
    } else out += ch;
  }
  return out + '"';
}

export type ProposalRevisionInput = {
  expectedRevision: bigint; serviceProfile: string; scope: string; exclusions: string; deliverables: string; dependencies: string;
  fee: ExactFee; currency: string; periodStart: string; periodEnd: string; requestId: string | null; timeline: string;
};

/** Source ComputeProposalCreateRequestHash: the canonical request fingerprint of an idempotent revision. */
export function proposalRequestHash(actor: Pick<StaffSessionActor, 'firmId' | 'userId'>, opportunityId: string, input: ProposalRevisionInput, fixed6: string): string {
  const parts: [string, string][] = [
    ['FirmId', jsonText(actor.firmId.toLowerCase())], ['ActorUserId', jsonText(actor.userId.toLowerCase())],
    ['RequestId', jsonText(input.requestId!.toLowerCase())], ['OpportunityId', jsonText(opportunityId.toLowerCase())],
    ['ExpectedRevision', input.expectedRevision.toString()], ['ServiceProfileId', jsonText(netTrim(input.serviceProfile))],
    ['Scope', jsonText(netTrim(input.scope))], ['Exclusions', jsonText(netTrim(input.exclusions))],
    ['Deliverables', jsonText(netTrim(input.deliverables))], ['Dependencies', jsonText(netTrim(input.dependencies))],
    ['Fee', jsonText(g29(fixed6))], ['Currency', jsonText(netTrim(input.currency).toUpperCase())],
    ['PeriodStart', jsonText(netTrim(input.periodStart))], ['PeriodEnd', jsonText(netTrim(input.periodEnd))],
  ];
  // Written only when a timeline is offered, so a revision created without one keeps its identity.
  if (!blank(input.timeline)) parts.push(['Timeline', jsonText(netTrim(input.timeline))]);
  const canonical = '{' + parts.map(([key, value]) => `"${key}":${value}`).join(',') + '}';
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** The source endpoint's shape checks: anything outside them is request.invalid before the service runs. */
function parseRevision(payload: unknown): ProposalRevisionInput {
  const invalid = () => new UiError(400, 'request.invalid');
  const body = record(payload);
  if (!body) throw invalid();
  const str = (name: string) => {
    const value = field(body, name);
    return typeof value === 'string' ? value : value === undefined || value === null ? null : undefined;
  };
  const expectedRevision = longText(field(body, 'expectedRevision'));
  const fee = feeText(field(body, 'fee'));
  const serviceProfile = str('serviceProfile'), scope = str('scope'), exclusions = str('exclusions'), deliverables = str('deliverables');
  const dependencies = str('dependencies'), currency = str('currency'), periodStart = str('periodStart'), periodEnd = str('periodEnd');
  const timeline = str('timeline'), requestIdRaw = field(body, 'requestId');
  let requestId: string | null = null;
  if (requestIdRaw !== undefined && requestIdRaw !== null) {
    if (typeof requestIdRaw !== 'string' || !GUID_D.test(requestIdRaw) || requestIdRaw === EMPTY_GUID) throw invalid();
    requestId = requestIdRaw.toLowerCase();
  }
  if (expectedRevision === null || fee === null || serviceProfile === undefined || blank(serviceProfile) || serviceProfile!.length > 100 ||
      scope === undefined || blank(scope) || scope!.length > 10_000 || exclusions === undefined || exclusions === null || exclusions.length > 10_000 ||
      deliverables === undefined || blank(deliverables) || deliverables!.length > 10_000 ||
      dependencies === undefined || dependencies === null || dependencies.length > 10_000 ||
      timeline === undefined || (timeline?.length ?? 0) > MAX_TIMELINE ||
      currency === undefined || currency === null || currency.length !== 3 ||
      periodStart === undefined || periodStart === null || periodStart.length !== 10 ||
      periodEnd === undefined || periodEnd === null || periodEnd.length !== 10) throw invalid();
  return {
    expectedRevision, fee, serviceProfile: serviceProfile!, scope: scope!, exclusions, deliverables: deliverables!, dependencies,
    currency, periodStart, periodEnd, requestId, timeline: timeline ?? '',
  };
}

/** Source ValidateProposal. Returns the stored fee text, or throws crm.invalid. */
function validateRevision(input: ProposalRevisionInput): string {
  const invalid = () => new UiError(400, 'crm.invalid');
  if (blank(input.serviceProfile) || blank(input.scope) || blank(input.deliverables) || blank(input.periodStart) || blank(input.periodEnd)) throw invalid();
  // The source accepts any Unicode letter; a currency column holds ISO 4217 letters, so only A to Z pass here (a documented deviation, docs/parity progress C05).
  if (netTrim(input.currency).length !== 3 || !/^[A-Za-z]{3}$/.test(input.currency)) throw invalid();
  const fee = storedFee(input.fee);
  if (fee === null) throw invalid();
  if (netTrim(input.timeline).length > MAX_TIMELINE) throw invalid();
  const start = netTrim(input.periodStart), end = netTrim(input.periodEnd);
  if (!isoDate(start) || !isoDate(end) || start > end) throw invalid();
  return fee;
}

/** POST /opportunities/{id}/proposals: a new draft revision of the opportunity's proposal. */
export async function reviseProposal(actor: StaffSessionActor, opportunityId: string, payload: unknown): Promise<{ id: string }> {
  const input = parseRevision(payload);
  const fee = validateRevision(input);
  // The revise endpoint answers 409 for an idempotency conflict and 400 for every other refusal, scope included.
  const refuse = (code: string) => new UiError(code === 'idempotency.conflict' ? 409 : 400, code);
  if (!(await authorized(actor))) throw refuse('scope.denied');

  return db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    const requestHash = input.requestId ? proposalRequestHash(actor, opportunityId, input, fee) : null;
    if (input.requestId) {
      const prior = await tx.opportunityProposal.findUnique({ where: { id: input.requestId } });
      if (prior) {
        const matches = prior.firmId === actor.firmId && prior.opportunityId === opportunityId && prior.preparedByUserId === actor.userId &&
          prior.revision === input.expectedRevision + 1n && prior.createRequestHash === requestHash;
        if (matches) return { id: prior.id };
        throw refuse('idempotency.conflict');
      }
    }
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Opportunity" WHERE "firmId" = ${actor.firmId}::uuid AND id = ${opportunityId}::uuid FOR UPDATE`;
    const opportunity = locked.length ? await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: opportunityId } }) : null;
    if (!opportunity) throw refuse('scope.denied');
    if (opportunity.stage === 'LOST' || opportunity.stage === 'WON') throw refuse('gate.blocked');
    if (!(await isCurrentUnconditionalAcceptance(tx, actor.firmId, opportunity.id))) throw refuse('gate.blocked');
    const scope = netTrim(input.scope), periodStart = netTrim(input.periodStart), periodEnd = netTrim(input.periodEnd);
    if (scope !== opportunity.entityScope || periodStart !== day(opportunity.periodStart) || periodEnd !== day(opportunity.periodEnd)) throw refuse('revision.stale');
    const previous = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, opportunityId }, orderBy: { revision: 'desc' } });
    if (input.expectedRevision !== (previous?.revision ?? 0n)) throw refuse('revision.stale');
    if (previous?.status === PROPOSAL_ACCEPTED || opportunity.practiceClientId !== null) throw refuse('gate.blocked');

    // The source records the prior status after it has already been superseded, so its history always reads SUPERSEDED.
    // The revision event here records the state the previous revision actually left (docs/parity progress, C05).
    const fromState = previous?.status ?? null;
    if (previous && previous.status !== PROPOSAL_SUPERSEDED)
      await tx.opportunityProposal.update({ where: { id: previous.id }, data: { status: PROPOSAL_SUPERSEDED } });
    const id = input.requestId ?? randomUUID();
    const revision = (previous?.revision ?? 0n) + 1n;
    const createdAt = new Date();
    const currency = netTrim(input.currency).toUpperCase();
    await tx.opportunityProposal.create({
      data: {
        id, firmId: actor.firmId, opportunityId, practiceClientId: opportunity.practiceClientId, revision, status: PROPOSAL_DRAFT,
        serviceProfileId: netTrim(input.serviceProfile), scope, exclusions: netTrim(input.exclusions), deliverables: netTrim(input.deliverables),
        dependencies: netTrim(input.dependencies), timeline: netTrim(input.timeline), fee, currency,
        periodStart: opportunity.periodStart, periodEnd: opportunity.periodEnd, supersedesId: previous?.id ?? null,
        preparedByUserId: actor.userId, createRequestHash: requestHash, createdAt,
      },
    });
    await tx.opportunity.update({ where: { id: opportunity.id }, data: { stage: 'PROPOSAL', expectedFee: fee, currency } });
    await tx.leadActivity.create({
      data: {
        firmId: actor.firmId, leadId: opportunity.leadId, action: 'PROPOSAL_REVISION_CREATED', occurredAt: createdAt, actorUserId: actor.userId,
        fromState, toState: PROPOSAL_DRAFT, opportunityId, serviceRoute: opportunity.serviceRoute, proposalId: id, proposalRevision: revision,
      },
    });
    return { id };
  });
}

/** POST /proposals/{id}/review: an independent reviewer moves a draft into internal review. */
export async function reviewProposal(actor: StaffSessionActor, proposalId: string): Promise<void> {
  const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
  if (!(await authorized(actor))) throw refuse('scope.denied');
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    const proposal = await tx.opportunityProposal.findFirst({ where: { id: proposalId, firmId: actor.firmId } });
    if (!proposal) throw refuse('scope.denied');
    if (proposal.status === PROPOSAL_INTERNAL_REVIEW) return;
    if (proposal.status !== PROPOSAL_DRAFT) throw refuse('protected-state.denied');
    if (!(await isCurrentUnconditionalAcceptance(tx, actor.firmId, proposal.opportunityId))) throw refuse('gate.blocked');
    if (!proposal.preparedByUserId || proposal.preparedByUserId === actor.userId) throw refuse('protected-state.denied');
    // A calculated quotation is authoritative for the fee: approved, every required approval standing, and equal to it.
    const quotation = await latestQuotation(tx, actor.firmId, proposal.id);
    if (quotation && (quotation.status !== QUOTATION_APPROVED || !quotation.fee.equals(proposal.fee) ||
        !(await requiredApprovalsStand(tx, actor.firmId, quotation.id, storedRequirements(quotation.requiredApprovals))))) throw refuse('gate.blocked');
    const approvedAt = new Date();
    await tx.opportunityProposal.update({
      where: { id: proposal.id }, data: { status: PROPOSAL_INTERNAL_REVIEW, approvedByUserId: actor.userId, approvedAt },
    });
    const opportunity = await tx.opportunity.findFirstOrThrow({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
    await tx.leadActivity.create({
      data: {
        firmId: actor.firmId, leadId: opportunity.leadId, action: 'PROPOSAL_REVIEWED', occurredAt: approvedAt, actorUserId: actor.userId,
        fromState: PROPOSAL_DRAFT, toState: PROPOSAL_INTERNAL_REVIEW, opportunityId: opportunity.id, serviceRoute: opportunity.serviceRoute,
        proposalId: proposal.id, proposalRevision: proposal.revision,
      },
    });
  });
}

const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * POST /proposals/{id}/sent (source SendProposalAsync): queues the dispatch of an internally reviewed proposal. The
 * recipient is frozen from the client's designated COMMERCIAL contact, or a prospect's primary contact, and the offer
 * identity is the SHA-256 of the current rendered quotation of the approved quotation revision. Sending again is
 * accepted only when the recorded dispatch still resolves to that exact artifact.
 */
export async function sendProposal(actor: StaffSessionActor, proposalId: string): Promise<void> {
  const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
  if (!(await authorized(actor))) throw refuse('scope.denied');
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    const proposal = await tx.opportunityProposal.findFirst({ where: { id: proposalId, firmId: actor.firmId } });
    if (!proposal) throw refuse('scope.denied');
    if (proposal.status === PROPOSAL_SENT) {
      const prior = await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, proposalId: proposal.id, kind: 'PROPOSAL' } });
      if (!proposal.sentAt || blank(proposal.sentOfferSha256) || !prior || !prior.documentId || !prior.quotationVersionId ||
          proposal.sentOfferSha256!.toLowerCase() !== (prior.offerSha256 ?? '').toLowerCase()) throw refuse('generation.stale');
      const artifact = await tx.commercialDocument.findFirst({ where: { firmId: actor.firmId, id: prior.documentId } });
      const quotation = await tx.quotationVersion.findFirst({ where: { firmId: actor.firmId, id: prior.quotationVersionId } });
      if (!artifact || !quotation || quotation.proposalId !== proposal.id || artifact.proposalId !== proposal.id ||
          artifact.quotationVersionId !== prior.quotationVersionId || artifact.kind !== 'QUOTATION' || artifact.bytes.length === 0 ||
          artifact.sha256Hex.toLowerCase() !== (prior.offerSha256 ?? '').toLowerCase() ||
          artifact.sha256Hex.toLowerCase() !== sha256Hex(artifact.bytes)) throw refuse('generation.stale');
      return;
    }
    if (proposal.status !== PROPOSAL_INTERNAL_REVIEW) throw refuse('protected-state.denied');
    const opportunity = await tx.opportunity.findFirstOrThrow({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
    if (!(await isCurrentUnconditionalAcceptance(tx, actor.firmId, opportunity.id))) throw refuse('gate.blocked');
    const lead = await tx.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId } });
    if (!lead) throw refuse('scope.denied');
    // An existing client uses its effective designated COMMERCIAL contact. A prospect has no client contacts yet, so its
    // captured primary contact is the route; either address is frozen here and a later edit never replaces it.
    const clientId = proposal.practiceClientId ?? opportunity.practiceClientId;
    let contactId: string | null = null, routingId: string | null = null, recipientName: string, recipient: string, basis: string;
    if (clientId) {
      let resolution: RecipientResolution;
      try {
        resolution = await resolveClientRouting(actor, clientId, { purpose: 'COMMERCIAL', asOfDate: day(new Date()) });
      } catch (error) {
        if (error instanceof UiError && error.getStatus() === 403) throw refuse('scope.denied');
        throw error;
      }
      if (resolution.status !== 'Resolved' || !resolution.clientContactId || !resolution.routingId || blank(resolution.email))
        throw refuse(resolution.status === 'Denied' ? 'scope.denied' : 'gate.blocked');
      contactId = resolution.clientContactId; routingId = resolution.routingId;
      recipientName = resolution.fullName ?? ''; recipient = netTrim(resolution.email!); basis = 'CLIENT_COMMERCIAL_ROUTING';
    } else {
      recipient = netTrim(lead.contactEmail ?? '');
      if (recipient.length === 0) throw refuse('gate.blocked');
      recipientName = lead.contactName ?? lead.legalName; basis = 'PROSPECT_PRIMARY_CONTACT';
    }
    const address = mailAddress(recipient);
    if (blank(recipientName) || recipientName.length > 200 || recipient.length > 320 || !address) throw refuse('gate.blocked');
    recipient = address;
    const quotation = await latestQuotation(tx, actor.firmId, proposal.id);
    const document = await tx.commercialDocument.findFirst({
      where: { firmId: actor.firmId, proposalId: proposal.id, kind: 'QUOTATION' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    // The offer is the artifact of one approved quotation revision: a document of an older quotation is regenerated first.
    if (!quotation || quotation.status !== QUOTATION_APPROVED) throw refuse('gate.blocked');
    if (!document) throw refuse('gate.blocked');
    if (document.quotationVersionId !== quotation.id) throw refuse('revision.stale');
    if (document.bytes.length === 0 || document.sha256Hex.toLowerCase() !== sha256Hex(document.bytes)) throw refuse('gate.blocked');
    // A revoked approval or an elapsed validity window invalidates the offer before it leaves the firm.
    if (quotation.validUntil && quotation.validUntil < new Date()) throw refuse('gate.blocked');
    if (!(await requiredApprovalsStand(tx, actor.firmId, quotation.id, storedRequirements(quotation.requiredApprovals)))) throw refuse('gate.blocked');
    const offerSha256 = document.sha256Hex;
    if (await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, proposalId: proposal.id }, select: { id: true } }))
      throw refuse('generation.stale');
    const revision = proposal.revision.toString();
    await tx.commercialNotification.create({
      data: {
        id: randomUUID(), firmId: actor.firmId, kind: 'PROPOSAL', proposalId: proposal.id, practiceClientId: clientId,
        quotationVersionId: quotation.id, documentId: document.id, offerSha256, recipientContactId: contactId, recipientRoutingId: routingId,
        recipientAuthorityBasis: basis, recipient,
        subject: `Proposal revision ${revision} \u2014 ${lead.legalName} (${opportunity.serviceRoute})`,
        body: `Dear ${recipientName},\n\nPlease find our proposal revision ${revision} for ${opportunity.serviceRoute} ` +
          `covering ${day(proposal.periodStart)} to ${day(proposal.periodEnd)}, fee ${n2(proposal.fee.toFixed(6))} ${proposal.currency}.\n\n` +
          `Offer identity: ${offerSha256}\n\n${lead.legalName}`,
        createdAt: new Date(),
      },
    });
    const sentAt = new Date();
    await tx.opportunityProposal.update({ where: { id: proposal.id }, data: { status: PROPOSAL_SENT, sentAt, sentOfferSha256: offerSha256 } });
    await tx.opportunity.update({ where: { id: opportunity.id }, data: { stage: 'NEGOTIATION' } });
    await tx.leadActivity.create({
      data: {
        firmId: actor.firmId, leadId: opportunity.leadId, action: 'PROPOSAL_MARKED_SENT', occurredAt: sentAt, actorUserId: actor.userId,
        fromState: PROPOSAL_INTERNAL_REVIEW, toState: PROPOSAL_SENT, opportunityId: opportunity.id, serviceRoute: opportunity.serviceRoute,
        proposalId: proposal.id, proposalRevision: proposal.revision,
      },
    });
  });
}

type ProposalResponseInput = {
  decision: string; reason: string | null; offerSha256: string | null; respondentName: string | null; respondentEmail: string | null;
  evidenceReference: string | null; channel: string | null;
};

/**
 * The endpoint's binding (source ProposalResponseInput): every field is a string or absent. A missing decision is
 * request.invalid here; the source dereferences it and fails with a server error.
 */
function responseInput(payload: unknown): ProposalResponseInput {
  const invalid = () => new UiError(400, 'request.invalid');
  const body = record(payload);
  if (!body) throw invalid();
  const str = (name: string) => {
    const value = field(body, name);
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw invalid();
    return value;
  };
  const input = {
    decision: str('decision'), reason: str('reason'), offerSha256: str('offerSha256'), respondentName: str('respondentName'),
    respondentEmail: str('respondentEmail'), evidenceReference: str('evidenceReference'), channel: str('channel'),
  };
  if (input.decision === null) throw invalid();
  return { ...input, decision: input.decision };
}

const trimOrNull = (value: string | null) => (blank(value) ? null : netTrim(value!));

/**
 * POST /proposals/{id}/response (source RecordProposalResponseAsync): records the client's acceptance or decline of the
 * exact dispatched offer, from the recipient frozen into that dispatch. Acceptance binds commercial terms, so it needs a
 * channel and cited evidence, a current acceptance of the opportunity and the dispatched quotation still standing.
 * Repeating the same response is accepted; a different one is a conflict.
 */
export async function recordProposalResponse(actor: StaffSessionActor, proposalId: string, payload: unknown): Promise<void> {
  const input = responseInput(payload);
  const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
  const decision = netTrim(input.decision).toUpperCase();
  if (decision !== PROPOSAL_ACCEPTED && decision !== PROPOSAL_DECLINED) throw refuse('crm.invalid');
  if (decision === PROPOSAL_DECLINED && blank(input.reason)) throw refuse('crm.invalid');
  // The channel is part of the commercial evidence: required on acceptance, optional on decline.
  const channel = blank(input.channel) ? null : RESPONSE_CHANNELS.find(c => c === netTrim(input.channel!).toUpperCase()) ?? null;
  if (!blank(input.channel) && channel === null) throw refuse('crm.invalid');
  if (decision === PROPOSAL_ACCEPTED && channel === null) throw refuse('crm.invalid');
  const citedOffer = netTrim(input.offerSha256 ?? '');
  if (!/^[0-9a-fA-F]{64}$/.test(citedOffer)) throw refuse('crm.invalid');
  const respondentName = trimOrNull(input.respondentName);
  const rawEmail = trimOrNull(input.respondentEmail);
  if (respondentName === null || rawEmail === null) throw refuse('crm.invalid');
  const evidenceReference = trimOrNull(input.evidenceReference);
  if (decision === PROPOSAL_ACCEPTED && evidenceReference === null) throw refuse('crm.invalid');
  const reason = trimOrNull(input.reason);
  const respondentEmail = mailAddress(rawEmail);
  if (respondentName.length > 200 || rawEmail.length > 320 || (evidenceReference?.length ?? 0) > 1000 || (reason?.length ?? 0) > 1000 ||
      !respondentEmail) throw refuse('crm.invalid');
  if (!(await authorized(actor))) throw refuse('scope.denied');
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    const proposal = await tx.opportunityProposal.findFirst({ where: { id: proposalId, firmId: actor.firmId } });
    if (!proposal) throw refuse('scope.denied');
    if (proposal.status === decision) {
      // A repeat succeeds only when it reproduces the whole immutable response.
      const prior = await tx.proposalResponseRecord.findFirst({ where: { firmId: actor.firmId, proposalId: proposal.id } });
      if (!prior) throw refuse('protected-state.denied');
      const same = prior.decision === decision && prior.offerSha256.toLowerCase() === citedOffer.toLowerCase() &&
        prior.respondentName === respondentName && prior.respondentEmail.toLowerCase() === respondentEmail.toLowerCase() &&
        prior.evidenceReference === evidenceReference && prior.channel === channel && prior.reason === reason;
      if (!same) throw refuse('crm.conflict');
      return;
    }
    if (proposal.status !== PROPOSAL_SENT) throw refuse('protected-state.denied');
    if (decision === PROPOSAL_ACCEPTED && !(await isCurrentUnconditionalAcceptance(tx, actor.firmId, proposal.opportunityId))) throw refuse('gate.blocked');
    const dispatch = await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, proposalId: proposal.id, kind: 'PROPOSAL' } });
    if (!dispatch || !dispatch.offerSha256 || !proposal.sentOfferSha256 || dispatch.offerSha256.toLowerCase() !== proposal.sentOfferSha256.toLowerCase())
      throw refuse('generation.stale');
    if (proposal.sentOfferSha256.toLowerCase() !== citedOffer.toLowerCase()) throw refuse('crm.stale-offer');
    if (respondentEmail.toLowerCase() !== dispatch.recipient.toLowerCase()) throw refuse('crm.unauthorized-respondent');
    const basis = dispatch.recipientAuthorityBasis;
    const routed = basis === 'CLIENT_COMMERCIAL_ROUTING';
    if (!basis || !['CLIENT_COMMERCIAL_ROUTING', 'PROSPECT_PRIMARY_CONTACT'].includes(basis) ||
        (routed && (!dispatch.recipientContactId || !dispatch.recipientRoutingId)) ||
        (!routed && (dispatch.recipientContactId || dispatch.recipientRoutingId))) throw refuse('generation.stale');
    // Only acceptance binds terms: the dispatched quotation must still be the current approved offer, unexpired, with its
    // approvals standing, and its stored bytes must still be the dispatched offer.
    if (decision === PROPOSAL_ACCEPTED) {
      if (!dispatch.documentId || !dispatch.quotationVersionId) throw refuse('generation.stale');
      const bound = await latestQuotation(tx, actor.firmId, proposal.id);
      if (!bound || bound.id !== dispatch.quotationVersionId || bound.status !== QUOTATION_APPROVED) throw refuse('crm.revoked-approval');
      if (bound.validUntil && bound.validUntil < new Date()) throw refuse('crm.expired-offer');
      if (!(await requiredApprovalsStand(tx, actor.firmId, bound.id, storedRequirements(bound.requiredApprovals)))) throw refuse('crm.revoked-approval');
      const document = await tx.commercialDocument.findFirst({
        where: { firmId: actor.firmId, id: dispatch.documentId, quotationVersionId: dispatch.quotationVersionId, kind: 'QUOTATION' },
      });
      if (!document || document.bytes.length === 0 || document.sha256Hex.toLowerCase() !== dispatch.offerSha256.toLowerCase() ||
          document.sha256Hex.toLowerCase() !== sha256Hex(document.bytes)) throw refuse('generation.stale');
    }
    const recordedAt = new Date();
    const offer = citedOffer.toLowerCase();
    await tx.proposalResponseRecord.create({
      data: {
        id: randomUUID(), firmId: actor.firmId, proposalId: proposal.id, commercialNotificationId: dispatch.id, decision, offerSha256: offer,
        dispatchRecipient: dispatch.recipient, recipientContactId: dispatch.recipientContactId, recipientRoutingId: dispatch.recipientRoutingId,
        authorityBasis: basis, respondentName, respondentEmail, evidenceReference, channel, reason, recordedByUserId: actor.userId, recordedAt,
      },
    });
    await tx.opportunityProposal.update({
      where: { id: proposal.id },
      data: {
        status: decision, responseAt: recordedAt, responseReason: reason, responseOfferSha256: offer, respondentName, respondentEmail,
        responseEvidenceReference: evidenceReference, responseChannel: channel,
      },
    });
    const opportunity = await tx.opportunity.findFirstOrThrow({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
    await tx.opportunity.update({ where: { id: opportunity.id }, data: { stage: decision === PROPOSAL_ACCEPTED ? 'WON' : 'LOST' } });
    await tx.leadActivity.create({
      data: {
        firmId: actor.firmId, leadId: opportunity.leadId, action: decision === PROPOSAL_ACCEPTED ? 'PROPOSAL_ACCEPTED' : 'PROPOSAL_DECLINED',
        occurredAt: recordedAt, actorUserId: actor.userId, fromState: PROPOSAL_SENT, toState: decision, opportunityId: opportunity.id,
        serviceRoute: opportunity.serviceRoute, proposalId: proposal.id, proposalRevision: proposal.revision,
      },
    });
  });
}

type DispatchPreview = {
  purpose: string; resolutionStatus: string; recipientName: string | null; recipientEmail: string | null; authorityBasis: string | null;
  resolvedAsOf: string; quotationStatus: string; quotationValidUntil: string | null; artifactStatus: string; offerSha256: string | null;
  canQueue: boolean; message: string;
};

const RESOLUTION: Record<RecipientResolution['status'], string> = {
  Resolved: 'RESOLVED', NoRecipient: 'NO_RECIPIENT', Ambiguous: 'AMBIGUOUS', Overridden: 'OVERRIDDEN', Denied: 'DENIED',
};

async function dispatchPreview(client: Prisma.TransactionClient, actor: StaffSessionActor, proposal: { id: string; status: string },
  clientId: string | null, lead: { legalName: string; contactName: string | null; contactEmail: string | null }, now: Date,
  hasDispatch: boolean): Promise<DispatchPreview> {
  let status: string, name: string | null, email: string | null, basis: string | null, message: string | null;
  if (clientId) {
    let resolution: RecipientResolution | null = null;
    try {
      resolution = await resolveClientRouting(actor, clientId, { purpose: 'COMMERCIAL', asOfDate: day(now) });
    } catch (error) {
      if (!(error instanceof UiError) || error.getStatus() !== 403) throw error;
      const response = error.getResponse() as { message?: string };
      status = 'DENIED'; name = null; email = null; basis = null; message = response.message ?? null;
    }
    if (resolution) {
      status = RESOLUTION[resolution.status]; name = resolution.fullName; email = resolution.email; message = resolution.message;
      basis = resolution.status === 'Resolved' ? 'CLIENT_COMMERCIAL_ROUTING' : null;
      if (resolution.status === 'Resolved') {
        const trimmedName = name === null ? null : netTrim(name), trimmedEmail = email === null ? null : netTrim(email);
        const address = trimmedEmail ? mailAddress(trimmedEmail) : null;
        if (!resolution.clientContactId || !resolution.routingId || blank(trimmedName) || trimmedName!.length > 200 ||
            blank(trimmedEmail) || trimmedEmail!.length > 320 || !address) {
          status = 'INVALID_RECIPIENT'; basis = null;
          message = 'The designated commercial contact must have valid authority, name and email details.';
        } else {
          name = trimmedName; email = address;
        }
      }
    }
  } else {
    name = netTrim(lead.contactName ?? lead.legalName);
    const raw = netTrim(lead.contactEmail ?? '');
    const address = raw ? mailAddress(raw) : null;
    if (blank(name) || blank(raw)) {
      status = 'NO_RECIPIENT'; email = null; basis = null; message = 'Record a valid prospect primary contact before dispatch.';
    } else if (name.length > 200 || raw.length > 320 || !address) {
      status = 'INVALID_RECIPIENT'; email = null; basis = null; message = 'The prospect primary contact must have a valid name and email address.';
    } else {
      status = 'RESOLVED'; email = address; basis = 'PROSPECT_PRIMARY_CONTACT';
      message = 'The prospect primary contact will be frozen when the proposal is dispatched.';
    }
  }
  const quotation = await latestQuotation(client, actor.firmId, proposal.id);
  const stands = quotation?.status === QUOTATION_APPROVED &&
    await requiredApprovalsStand(client, actor.firmId, quotation.id, storedRequirements(quotation.requiredApprovals));
  const expired = !!quotation?.validUntil && quotation.validUntil < now;
  const quotationStatus = !quotation ? 'MISSING' : quotation.status !== QUOTATION_APPROVED ? 'NOT_APPROVED' : expired ? 'EXPIRED'
    : !stands ? 'APPROVAL_REVOKED' : quotation.validUntil === null ? 'NO_EXPIRY' : 'CURRENT';
  const document = await client.commercialDocument.findFirst({
    where: { firmId: actor.firmId, proposalId: proposal.id, kind: 'QUOTATION' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { quotationVersionId: true, bytes: true, sha256Hex: true },
  });
  const artifactStatus = !document ? 'NOT_GENERATED' : !quotation || document.quotationVersionId !== quotation.id ? 'STALE_QUOTATION'
    : document.bytes.length === 0 || document.sha256Hex.toLowerCase() !== createHash('sha256').update(document.bytes).digest('hex') ? 'INVALID_DIGEST'
      : 'CURRENT';
  const blockers: string[] = [];
  if (status! !== 'RESOLVED') blockers.push(message! ?? 'A current commercial recipient is required.');
  if (['MISSING', 'NOT_APPROVED', 'EXPIRED', 'APPROVAL_REVOKED'].includes(quotationStatus))
    blockers.push(`The quotation state is ${quotationStatus.toLowerCase().replaceAll('_', ' ')}.`);
  if (artifactStatus !== 'CURRENT') blockers.push(`The rendered quotation state is ${artifactStatus.toLowerCase().replaceAll('_', ' ')}.`);
  if (proposal.status !== PROPOSAL_INTERNAL_REVIEW) blockers.push('The proposal must pass independent internal review before dispatch.');
  if (hasDispatch) blockers.push('A prior dispatch exists; reconcile it or create a new proposal revision.');
  return {
    purpose: 'COMMERCIAL', resolutionStatus: status!, recipientName: name!, recipientEmail: email!, authorityBasis: basis!, resolvedAsOf: day(now),
    quotationStatus, quotationValidUntil: quotation?.validUntil?.toISOString() ?? null, artifactStatus, offerSha256: artifactStatus === 'CURRENT' ? document!.sha256Hex : null,
    canQueue: proposal.status === PROPOSAL_INTERNAL_REVIEW && !hasDispatch && status! === 'RESOLVED' && quotation?.status === QUOTATION_APPROVED &&
      !expired && !!stands && artifactStatus === 'CURRENT',
    message: blockers.length === 0 ? 'Preview only. The server rechecks recipient, quotation and artifact before dispatch.' : blockers.join(' '),
  };
}

export type ProposalWorkspaceView = Awaited<ReturnType<typeof readProposal>>;

/** Source ReadWithinSnapshotAsync: the authorized proposal projection inside one RepeatableRead snapshot. */
async function readProposal(actor: StaffSessionActor, proposalId: string) {
  const denied = () => new UiError(403, 'scope.denied');
  return db.$transaction(async tx => {
    const now = new Date();
    if (!(await authorized(actor, tx))) throw denied();
    const p = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
    if (!p) throw denied();
    const opportunity = await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: p.opportunityId } });
    if (!opportunity) throw denied();
    const lead = await tx.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId } });
    if (!lead) throw denied();
    const versions = await tx.opportunityProposal.findMany({
      where: { firmId: actor.firmId, opportunityId: p.opportunityId }, orderBy: { revision: 'desc' }, take: 100,
    });
    const ownerId = opportunity.ownerUserId ?? lead.ownerUserId;
    const response = await tx.proposalResponseRecord.findFirst({ where: { firmId: actor.firmId, proposalId: p.id } });
    const involved = [...new Set([ownerId, p.preparedByUserId, p.approvedByUserId, response?.recordedByUserId ?? null]
      .filter((id): id is string => id !== null))];
    // Names come only from users of the session firm, so no other firm's user is named.
    const users = await tx.user.findMany({
      where: { id: { in: involved }, OR: [{ grants: { some: { firmId: actor.firmId } } }, { memberships: { some: { firmId: actor.firmId } } }] },
      select: { id: true, displayName: true, email: true },
    });
    const names = new Map(users.map(u => [u.id, u.displayName ?? u.email]));
    const name = (id: string | null, fallback: string) => (id && names.get(id)) || fallback;
    const clientId = p.practiceClientId ?? opportunity.practiceClientId;
    // Truthful dispatch evidence: the queued email's delivery outcome, not the commercial SENT status alone.
    const dispatch = await tx.commercialNotification.findFirst({ where: { firmId: actor.firmId, proposalId: p.id } });
    const preview = await dispatchPreview(tx, actor, p, clientId, lead, now, dispatch !== null);
    return {
      id: p.id, opportunityId: p.opportunityId, leadName: lead.legalName, serviceRoute: opportunity.serviceRoute, entityScope: opportunity.entityScope,
      stage: opportunity.stage, revision: p.revision.toString(), status: p.status, serviceProfile: p.serviceProfileId, scope: p.scope,
      exclusions: p.exclusions, deliverables: p.deliverables, dependencies: p.dependencies, fee: p.fee.toFixed(6), currency: p.currency,
      periodStart: day(p.periodStart), periodEnd: day(p.periodEnd), responseReason: response?.reason ?? p.responseReason, clientId,
      canApprove: p.preparedByUserId !== null && p.preparedByUserId !== actor.userId && p.status === PROPOSAL_DRAFT,
      ownerName: name(ownerId, 'Not assigned'),
      authorName: p.preparedByUserId ? name(p.preparedByUserId, 'Author unavailable') : 'Not recorded (legacy proposal)',
      reviewerName: p.approvedByUserId ? name(p.approvedByUserId, 'Reviewer unavailable') : 'Not recorded',
      approvedAt: p.approvedAt?.toISOString() ?? null, sentAt: p.sentAt?.toISOString() ?? null, responseAt: p.responseAt?.toISOString() ?? null, supersedesId: p.supersedesId,
      sentOfferSha256: p.sentOfferSha256, dispatchState: dispatch?.deliveryState ?? null, dispatchedAt: dispatch?.deliveredAt?.toISOString() ?? null,
      dispatchRecipient: dispatch?.recipient ?? null, responseOfferSha256: response?.offerSha256 ?? p.responseOfferSha256,
      respondentName: response?.respondentName ?? p.respondentName, respondentEmail: response?.respondentEmail ?? p.respondentEmail,
      responseEvidenceReference: response?.evidenceReference ?? p.responseEvidenceReference,
      versions: versions.map(v => ({
        id: v.id, revision: v.revision.toString(), status: v.status, fee: v.fee.toFixed(6), currency: v.currency,
        createdAt: v.createdAt.toISOString(), sentAt: v.sentAt?.toISOString() ?? null, responseAt: v.responseAt?.toISOString() ?? null,
      })),
      responseChannel: response?.channel ?? p.responseChannel, timeline: p.timeline, responseAuthorityBasis: response?.authorityBasis ?? null,
      responseRecordedByName: response ? name(response.recordedByUserId, 'Recorder unavailable') : null, dispatchPreview: preview,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

/** GET /proposals/{id} (source ProposalAsync): the projection, reauthorized after the snapshot closes. Every refusal is scope.denied. */
export async function proposalWorkspace(actor: StaffSessionActor, proposalId: string): Promise<ProposalWorkspaceView> {
  const view = await readProposal(actor, proposalId);
  if (!(await authorized(actor))) throw new UiError(403, 'scope.denied');
  return view;
}

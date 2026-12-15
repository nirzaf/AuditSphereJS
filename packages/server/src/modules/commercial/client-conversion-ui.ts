import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { mailAddress } from '../../platform/mail-address.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import { isCurrentUnconditionalAcceptance } from './client-acceptance-ui.js';
import { isCurrentAcceptedResponse } from './proposal-response-evidence.js';
import { lockFirm, netTrim } from './proposals-ui.js';

/**
 * Reviewed conversion of an accepted proposal into the canonical client (source ClientConversionWorkspace with
 * PracticeCrmService.ConvertToClientDraftAsync). The actor reads the conversion state, previews the exact legal
 * identity, then confirms it. Confirmation links the proposal and opportunity to the prospect the Partner already
 * evaluated, records the lead activity and a pending portal intent, and keeps an immutable receipt keyed by the
 * actor's request so a retry or a lost response recovers the same outcome. No client, engagement, invitation or
 * portal access is created.
 *
 * Field mapping: the source LegalName is this application's legal name, falling back to the client name
 * (COALESCE(legalName, name)); PracticeClient.Status is Client.commercialStatus; ClientSafetyState.InputGeneration
 * is Client.inputGeneration; the client primary contact is ClientContact.clientPrimary; the lead's primary contact
 * is Lead.contactName and Lead.contactEmail.
 *
 * Authority is the firm-wide commercial authority (source Administrator, Partner, Manager or Relationship Manager,
 * firm-wide and internal), checked before and after every read and write.
 */
export type ClientConversionFields = {
  legalName: string; commercialName: string | null; registrationNumber: string | null; jurisdiction: string | null; restrictedProfile: string | null;
};
export type ClientConversionState = {
  proposalId: string; proposalRevision: string; proposalStatus: string; canConvert: boolean; convertedClientId: string | null;
  suggestedLegalName: string; reviewBasis: string;
};
export type ClientConversionPreview = {
  proposalId: string; requestId: string; requestHash: string; reviewBasis: string; fields: ClientConversionFields; proposalRevision: string;
  serviceRoute: string; existingClientId: string | null; existingClientName: string | null; existingClientStatus: string | null;
  contactName: string; contactEmail: string; portalEffect: string; professionalEffect: string;
};
export type ClientConversionReceipt = {
  id: string; proposalId: string; clientId: string; actorId: string; requestId: string; requestHash: string; reviewBasis: string;
  preview: ClientConversionPreview; createdAt: string;
};
export type ClientConversionLookup = { found: boolean; receipt: ClientConversionReceipt | null };

type Client = Prisma.TransactionClient | typeof db;
type Request = { requestId: string; fields: ClientConversionFields; reviewBasis: string | null; requestHash: string | null; reviewed: boolean };
type ClientMatch = { id: string; legalName: string; registrationNumber: string | null; jurisdiction: string | null; commercialStatus: string; inputGeneration: bigint };

const UNAVAILABLE = 'Client conversion is unavailable.';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const HASH = /^[0-9a-f]{64}$/;
/** .NET char.IsControl: C0, DEL and C1. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const CONFLICT = new Set(['generation.stale', 'revision.stale', 'idempotency.conflict']);
const PORTAL_EFFECT = 'Records primary contact and pending portal intent only. No invitation or portal access is granted.';
const PROFESSIONAL_EFFECT = 'Links the already evaluated canonical prospect after commercial acceptance. No new client or engagement is created, and no work is activated.';

const refuse = (code: string, message?: string) =>
  new UiError(code === 'scope.denied' ? 403 : CONFLICT.has(code) ? 409 : 400, code, message);
const unavailable = () => refuse('scope.denied', UNAVAILABLE);
const authorized = (actor: StaffSessionActor, client: Client = db) => firmCommercialAuthority(actor, new Date(), client);
const blank = (value: string | null | undefined) => value === null || value === undefined || netTrim(value).length === 0;
const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  a !== null && a !== undefined && b !== null && b !== undefined && a.toUpperCase() === b.toUpperCase();
/** Rows carry bigints and decimals; the digest needs one stable text form. */
const json = (value: unknown) => JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item);
const sha256 = (value: unknown) => createHash('sha256').update(json(value)).digest('hex');
const guidValid = (value: unknown): value is string => typeof value === 'string' && GUID.test(value) && value !== EMPTY_GUID;
const hashValid = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);

/** Source TextValid: absent, or within the limit and free of control characters. */
const textValid = (value: unknown, max: number) => value === null || value === undefined || (typeof value === 'string' && value.length <= max && !CONTROL.test(value));
const optional = (value: unknown) => typeof value !== 'string' || blank(value) ? null : netTrim(value);

/** Source Canonical: bounded legal identity text, trimmed, with blank optional values absent. */
function canonical(raw: unknown): ClientConversionFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (typeof f.legalName !== 'string' || blank(f.legalName) || !textValid(f.legalName, 200) || !textValid(f.commercialName, 200) ||
      !textValid(f.registrationNumber, 100) || !textValid(f.jurisdiction, 100) || !textValid(f.restrictedProfile, 2000)) return null;
  return {
    legalName: netTrim(f.legalName), commercialName: optional(f.commercialName), registrationNumber: optional(f.registrationNumber),
    jurisdiction: optional(f.jurisdiction), restrictedProfile: optional(f.restrictedProfile),
  };
}

function request(payload: unknown): Request | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const body = payload as Record<string, unknown>;
  const fields = canonical(body.fields);
  if (!fields || !guidValid(body.requestId)) return null;
  const text = (value: unknown) => typeof value === 'string' ? value : null;
  return { requestId: body.requestId.toLowerCase(), fields, reviewBasis: text(body.reviewBasis), requestHash: text(body.requestHash), reviewed: body.reviewed === true };
}

function requestHash(actor: StaffSessionActor, id: string, requestId: string, fields: ClientConversionFields) {
  return sha256({ firmId: actor.firmId, userId: actor.userId, generation: actor.generation, id, requestId, action: 'CLIENT_CONVERSION', fields });
}

async function readContext(client: Client, firmId: string, proposalId: string) {
  const proposal = await client.opportunityProposal.findFirst({ where: { firmId, id: proposalId } });
  if (!proposal) return null;
  const opportunity = await client.opportunity.findFirst({ where: { firmId, id: proposal.opportunityId } });
  const lead = opportunity ? await client.lead.findFirst({ where: { firmId, id: opportunity.leadId } }) : null;
  return { proposal, opportunity, lead };
}

/** Clients whose legal name, or whose registration and jurisdiction together, match the identity (at most two). */
function identityMatches(client: Client, firmId: string, legalName: string, registration: string | null, jurisdiction: string | null) {
  return client.$queryRaw<ClientMatch[]>`
    SELECT id, COALESCE("legalName", name) AS "legalName", "registrationNumber", jurisdiction, "commercialStatus", "inputGeneration"
    FROM "Client"
    WHERE "firmId" = ${firmId}::uuid AND (upper(COALESCE("legalName", name)) = upper(${legalName}::text) OR
      (${registration}::text IS NOT NULL AND ${jurisdiction}::text IS NOT NULL AND "registrationNumber" IS NOT NULL AND jurisdiction IS NOT NULL AND
       upper("registrationNumber") = upper(${registration}::text) AND upper(jurisdiction) = upper(${jurisdiction}::text)))
    ORDER BY id LIMIT 2`;
}

/** Source StateAsync. */
export async function clientConversionState(actor: StaffSessionActor, proposalId: string): Promise<ClientConversionState> {
  if (!(await authorized(actor))) throw unavailable();
  return db.$transaction(async tx => {
    const context = await readContext(tx, actor.firmId, proposalId);
    if (!context?.opportunity || !context.lead) throw unavailable();
    const { proposal, opportunity, lead } = context;
    const canConvert = proposal.status === 'ACCEPTED' && opportunity.stage === 'WON' && proposal.practiceClientId === null &&
      await isCurrentAcceptedResponse(tx, actor.firmId, proposal);
    const reviewBasis = sha256({ firmId: actor.firmId, userId: actor.userId, generation: actor.generation, id: proposalId, proposal, opportunity, lead });
    if (!(await authorized(actor, tx))) throw unavailable();
    return {
      proposalId, proposalRevision: proposal.revision.toString(), proposalStatus: proposal.status, canConvert,
      convertedClientId: proposal.practiceClientId, suggestedLegalName: lead.legalName, reviewBasis,
    };
  }, { isolationLevel: 'RepeatableRead' });
}

/** Source PreviewAsync, on the caller's client so execution can repeat it under its locks. */
async function previewOn(client: Client, actor: StaffSessionActor, proposalId: string, input: Request | null): Promise<ClientConversionPreview> {
  if (!(await authorized(actor, client))) throw unavailable();
  if (!input) throw refuse('request.invalid', 'Enter bounded legal identity fields before review.');
  const { fields } = input;
  const proposal = await client.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
  if (!proposal) throw unavailable();
  if (proposal.practiceClientId !== null || proposal.status !== 'ACCEPTED')
    throw refuse('gate.blocked', 'Review an accepted proposal that is not already converted.');
  if (!(await isCurrentAcceptedResponse(client, actor.firmId, proposal)))
    throw refuse('gate.blocked', 'Client conversion requires an immutable acceptance record tied to the exact current rendered quotation.');
  const opportunity = await client.opportunity.findFirst({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
  if (!opportunity || opportunity.stage !== 'WON') throw unavailable();
  const lead = await client.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId } });
  if (!lead || mailAddress(lead.contactEmail) === null) throw refuse('gate.blocked', 'Review a valid primary contact email before conversion.');
  const matches = await identityMatches(client, actor.firmId, fields.legalName, fields.registrationNumber, fields.jurisdiction);
  if (matches.length > 1) throw refuse('crm.duplicate', 'Conflicting canonical clients require reviewed resolution.');
  const existing = matches[0] ?? null;
  if (existing && (!sameText(netTrim(existing.legalName), fields.legalName) ||
      (fields.registrationNumber !== null && existing.registrationNumber !== null && !sameText(existing.registrationNumber, fields.registrationNumber)) ||
      (fields.jurisdiction !== null && existing.jurisdiction !== null && !sameText(existing.jurisdiction, fields.jurisdiction))))
    throw refuse('crm.duplicate', 'The supplied legal identity conflicts with the canonical client.');
  const generation = existing?.inputGeneration ?? null;
  const reviewBasis = sha256({
    firmId: actor.firmId, userId: actor.userId, generation: actor.generation, id: proposalId, fields, proposal, opportunity, lead, existing,
    inputGeneration: generation,
  });
  if (!(await authorized(actor, client))) throw unavailable();
  return {
    proposalId, requestId: input.requestId, requestHash: requestHash(actor, proposalId, input.requestId, fields), reviewBasis, fields,
    proposalRevision: proposal.revision.toString(), serviceRoute: opportunity.serviceRoute, existingClientId: existing?.id ?? null,
    existingClientName: existing?.legalName ?? null, existingClientStatus: existing?.commercialStatus ?? null,
    contactName: lead.contactName ?? lead.contactEmail!, contactEmail: lead.contactEmail!, portalEffect: PORTAL_EFFECT, professionalEffect: PROFESSIONAL_EFFECT,
  };
}

export async function previewClientConversion(actor: StaffSessionActor, proposalId: string, payload: unknown): Promise<ClientConversionPreview> {
  if (!(await authorized(actor))) throw unavailable();
  const input = request(payload);
  return db.$transaction(tx => previewOn(tx, actor, proposalId, input), { isolationLevel: 'RepeatableRead' });
}

/** Source ConvertToClientDraftAsync, inside the execution transaction that already holds the firm lock. */
async function convert(tx: Prisma.TransactionClient, actor: StaffSessionActor, proposalId: string, fields: ClientConversionFields): Promise<string> {
  if (!(await authorized(actor, tx))) throw refuse('scope.denied', 'Access denied.');
  const proposal = await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId } });
  if (!proposal) throw refuse('scope.denied', 'Access denied.');
  if (proposal.practiceClientId) return proposal.practiceClientId;
  if (proposal.status !== 'ACCEPTED') throw refuse('gate.blocked', 'Only an accepted commercial proposal can complete canonical prospect conversion.');
  if (!(await isCurrentAcceptedResponse(tx, actor.firmId, proposal)))
    throw refuse('gate.blocked', 'Client conversion requires an immutable acceptance record tied to the exact current rendered quotation.');
  const opportunity = await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: proposal.opportunityId } });
  if (!opportunity || opportunity.stage !== 'WON') throw refuse('gate.blocked', 'The commercial opportunity is not won.');
  if (!(await isCurrentUnconditionalAcceptance(tx, actor.firmId, opportunity.id)))
    throw refuse('gate.blocked', 'Current unconditional Partner acceptance for this exact opportunity is required before commercial conversion.');
  if (!opportunity.acceptanceClientId) throw refuse('gate.blocked', 'The opportunity has no canonical prospect for acceptance.');
  const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: opportunity.acceptanceClientId } });
  const clientLegalName = client ? client.legalName ?? client.name : null;
  if (!client || !sameText(netTrim(clientLegalName!), fields.legalName))
    throw refuse('crm.duplicate', 'The commercial conversion identity differs from the prospect evaluated by the Partner.');
  const { registrationNumber, jurisdiction } = fields;
  if ((registrationNumber !== null && !sameText(client.registrationNumber, registrationNumber)) ||
      (jurisdiction !== null && !sameText(client.jurisdiction, jurisdiction)))
    throw refuse('revision.stale', 'Legal identity details differ from the prospect evaluated by the Partner; record and reassess those details before conversion.');
  const candidates = await identityMatches(tx, actor.firmId, clientLegalName!, registrationNumber, jurisdiction);
  if (candidates.length !== 1 || candidates[0]!.id !== client.id)
    throw refuse('crm.duplicate', 'Canonical client identity is ambiguous; reviewed resolution is required.');
  const lead = await tx.lead.findFirst({ where: { firmId: actor.firmId, id: opportunity.leadId } });
  if (!lead) throw unavailable();
  const email = mailAddress(lead.contactEmail) === null ? null : lead.contactEmail!;
  if (email === null) throw refuse('gate.blocked', 'Add a valid primary client contact before commercial conversion and portal onboarding.');
  const primary = await tx.clientContact.findFirst({
    where: { firmId: actor.firmId, clientId: client.id, clientPrimary: true, isActive: true }, orderBy: { id: 'asc' },
  });
  if (!primary) throw refuse('gate.blocked', 'A primary client contact must be established before professional acceptance and commercial conversion.');

  const now = new Date();
  await tx.opportunityProposal.update({ where: { id: proposal.id }, data: { practiceClientId: client.id } });
  await tx.opportunity.update({ where: { id: opportunity.id }, data: { practiceClientId: client.id } });
  await tx.leadActivity.create({
    data: {
      firmId: actor.firmId, leadId: opportunity.leadId, action: 'CLIENT_CONVERSION_LINKED', occurredAt: now, actorUserId: actor.userId,
      fromState: proposal.status, toState: client.commercialStatus, opportunityId: opportunity.id, serviceRoute: opportunity.serviceRoute,
      proposalId: proposal.id, proposalRevision: proposal.revision, clientId: client.id,
    },
  });
  // Conversion is the explicit portal trigger: one pending intent per client, which grants nothing.
  if (email.length > 3 && !(await tx.clientPortalIntent.findFirst({ where: { firmId: actor.firmId, clientId: client.id }, select: { id: true } }))) {
    await tx.clientPortalIntent.create({
      data: {
        id: randomUUID(), firmId: actor.firmId, clientId: client.id, clientContactId: primary.id, recipientEmail: primary.email,
        sourceProposalId: proposal.id, createdAt: now, updatedAt: now,
      },
    });
  }
  if (!(await authorized(actor, tx))) throw refuse('scope.denied', 'Access denied.');
  return client.id;
}

function receipt(row: Prisma.ClientConversionGetPayload<object>): ClientConversionReceipt {
  return {
    id: row.id, proposalId: row.proposalId, clientId: row.clientId, actorId: row.actorId, requestId: row.requestId, requestHash: row.requestHash,
    reviewBasis: row.reviewBasis, preview: JSON.parse(row.previewJson) as ClientConversionPreview, createdAt: row.createdAt.toISOString(),
  };
}

const lockClient = (tx: Prisma.TransactionClient, firmId: string, clientId: string) =>
  tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client" WHERE "firmId" = ${firmId}::uuid AND id = ${clientId}::uuid FOR UPDATE`;
const shareUser = (tx: Prisma.TransactionClient, actor: StaffSessionActor) =>
  tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR SHARE`;

/** Source ExecuteAsync. */
export async function executeClientConversion(actor: StaffSessionActor, proposalId: string, payload: unknown): Promise<ClientConversionReceipt> {
  if (!(await authorized(actor))) throw unavailable();
  const input = request(payload);
  if (!input || !input.reviewed || !hashValid(input.requestHash) || !hashValid(input.reviewBasis) ||
      input.requestHash !== requestHash(actor, proposalId, input.requestId, input.fields))
    throw refuse('request.invalid', 'Preview and confirm the exact prospect conversion.');
  return db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw unavailable();
    if (!(await authorized(actor, tx))) throw unavailable();
    const prior = await tx.clientConversion.findFirst({ where: { firmId: actor.firmId, actorId: actor.userId, requestId: input.requestId } });
    if (prior) {
      if (prior.proposalId !== proposalId || prior.requestHash !== input.requestHash)
        throw refuse('idempotency.conflict', 'Changed conversion cannot reuse the request.');
      if ((await lockClient(tx, actor.firmId, prior.clientId)).length !== 1) throw unavailable();
      await shareUser(tx, actor);
      if (!(await authorized(actor, tx))) throw unavailable();
      return receipt(prior);
    }
    let preview = await previewOn(tx, actor, proposalId, input);
    if (preview.existingClientId) {
      if ((await lockClient(tx, actor.firmId, preview.existingClientId)).length !== 1) throw unavailable();
      preview = await previewOn(tx, actor, proposalId, input);
    }
    await shareUser(tx, actor);
    if (!(await authorized(actor, tx))) throw unavailable();
    if (preview.reviewBasis !== input.reviewBasis) throw refuse('revision.stale', 'Conversion context changed. Refresh and review again.');
    const clientId = await convert(tx, actor, proposalId, input.fields);
    const row = await tx.clientConversion.create({
      data: {
        id: randomUUID(), firmId: actor.firmId, proposalId, clientId, actorId: actor.userId, actorGeneration: actor.generation,
        requestId: input.requestId, requestHash: input.requestHash!, reviewBasis: input.reviewBasis!, previewJson: JSON.stringify(preview), createdAt: new Date(),
      },
    });
    if (!(await authorized(actor, tx))) throw unavailable();
    return receipt(row);
  });
}

/** Source LookupAsync: recovers the actor's own receipt for a request after a lost response. */
export async function lookupClientConversion(actor: StaffSessionActor, proposalId: string, requestId: string, hash: unknown): Promise<ClientConversionLookup> {
  if (!(await authorized(actor)) || !guidValid(requestId) || !hashValid(hash)) throw unavailable();
  return db.$transaction(async tx => {
    const firm = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR SHARE`;
    if (firm.length !== 1) throw unavailable();
    if (!(await tx.opportunityProposal.findFirst({ where: { firmId: actor.firmId, id: proposalId }, select: { id: true } }))) throw unavailable();
    const row = await tx.clientConversion.findFirst({ where: { firmId: actor.firmId, actorId: actor.userId, requestId: requestId.toLowerCase() } });
    if (row && (row.proposalId !== proposalId || row.requestHash !== hash)) throw refuse('idempotency.conflict', 'This reference belongs to another conversion.');
    if (!(await authorized(actor, tx))) throw unavailable();
    return { found: row !== null, receipt: row ? receipt(row) : null };
  });
}

import { createHash } from 'node:crypto';
import { db } from '../../platform/db.js';
import { clientPreparationScope } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

/**
 * Reviewed, generation-fenced client profile maintenance for the ported UI (source
 * ClientMaintenanceWorkspace, PROFILE kind).
 *
 * The actor reads the exact profile and a review basis, previews the canonical change, then
 * confirms it. Confirmation saves the profile, advances the client's input generation and writes
 * an immutable receipt with the exact before and after details, keyed by the actor's request, so a
 * retry or a lost response recovers the same outcome.
 *
 * Field mapping: the source LegalName is this application's client name (Client.name, the name the
 * client pages show) and legalName together; TaxRegistrationNumber is Client.taxId and EntityType is
 * Client.legalForm; CommercialName, RegistrationNumber, Jurisdiction and RestrictedProfile have
 * their own columns (migration 202612140009).
 *
 * Authority is the client preparation scope, as for contact creation (source Administrator,
 * Partner, Manager or Relationship Manager on the client).
 */
export type ProfileMaintenanceFields = {
  legalName: string; commercialName: string | null; registrationNumber: string | null; taxRegistrationNumber: string | null;
  entityType: string | null; jurisdiction: string | null; restrictedProfile: string | null;
};
export type MaintenancePrimaryView = { id: string; name: string };
export type ClientMaintenanceState = {
  clientId: string; operationKind: 'PROFILE'; clientName: string; safetyGeneration: string; reviewBasis: string;
  profile: ProfileMaintenanceFields; contactId: null; contact: null; currentPrimary: MaintenancePrimaryView[];
};
export type ClientMaintenancePreview = {
  clientId: string; operationKind: 'PROFILE'; contactId: null; requestId: string; reviewBasis: string; requestHash: string;
  beforeJson: string; afterJson: string; replacedPrimary: MaintenancePrimaryView[]; resultPrimary: MaintenancePrimaryView[];
};
export type ClientMaintenanceReceiptValue = {
  id: string; clientId: string; contactId: string | null; operationKind: string; actorId: string; actorEpoch: number;
  requestId: string; requestHash: string; reviewBasis: string; previousGeneration: string; resultGeneration: string;
  beforeJson: string; afterJson: string; createdAt: string;
};
export type ClientMaintenanceLookup = { found: boolean; receipt: ClientMaintenanceReceiptValue | null };

const KIND = 'PROFILE';
const UNAVAILABLE = 'This client maintenance workspace is unavailable.';
const RECEIPT_UNAVAILABLE = 'The retained client maintenance request is unavailable.';
const INVALID = 'Enter valid client details before review.';
const CONFIRM = 'Preview and explicitly confirm the exact client maintenance intent.';
const MAX_GENERATION = 9223372036854775807n;
/** The source's authenticated JSON request limit, which bounds each receipt document. */
const MAX_RECEIPT_JSON = 10_000_000;
/** The UI's default decoder limit for these profile texts; the restricted profile allows the request limit. */
const MAX_TEXT = 20_000;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const HASH = /^[0-9a-f]{64}$/;
const PROFILE_KEYS = new Set(['legalName', 'commercialName', 'registrationNumber', 'taxRegistrationNumber', 'entityType', 'jurisdiction', 'restrictedProfile']);

const unavailable = () => new UiError(403, 'scope.denied', UNAVAILABLE);
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** .NET string.Trim: Unicode white space at both ends. */
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const identity = (value: unknown) => typeof value === 'string' && GUID.test(value) && value !== EMPTY_GUID ? value.toLowerCase() : null;

/** Source Optional: blank is null; a trimmed value over the limit makes the whole profile invalid. */
function optional(value: unknown, limit: number): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string' || value.includes('\u0000')) return { ok: false };
  const trimmed = trim(value);
  if (trimmed.length > limit) return { ok: false };
  return { ok: true, value: trimmed.length ? trimmed : null };
}

/** Source Normalize(ClientProfileMaintenanceFields): the canonical profile, or null when invalid. */
export function profileMaintenanceFields(raw: unknown): ProfileMaintenanceFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => !PROFILE_KEYS.has(key))) return null;
  const legal = input['legalName'];
  if (typeof legal !== 'string' || legal.includes('\u0000')) return null;
  const legalName = trim(legal);
  if (!legalName.length || legalName.length > MAX_TEXT) return null;
  const parts = {
    commercialName: optional(input['commercialName'], MAX_TEXT), registrationNumber: optional(input['registrationNumber'], MAX_TEXT),
    taxRegistrationNumber: optional(input['taxRegistrationNumber'], 64), entityType: optional(input['entityType'], 64),
    jurisdiction: optional(input['jurisdiction'], MAX_TEXT), restrictedProfile: optional(input['restrictedProfile'], MAX_RECEIPT_JSON),
  };
  const values: Record<string, string | null> = {};
  for (const [key, part] of Object.entries(parts)) {
    if (!part.ok) return null;
    values[key] = part.value;
  }
  return {
    legalName, commercialName: values['commercialName']!, registrationNumber: values['registrationNumber']!,
    taxRegistrationNumber: values['taxRegistrationNumber']!, entityType: values['entityType']!,
    jurisdiction: values['jurisdiction']!, restrictedProfile: values['restrictedProfile']!,
  };
}

type MaintenanceRequest = {
  requestId: string; reviewBasis: string; profile: ProfileMaintenanceFields; reviewed: boolean; expectedRequestHash: string | null;
};

function parseRequest(raw: unknown, message: string): MaintenanceRequest {
  const invalid = () => new UiError(400, 'crm.invalid', message);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const input = raw as Record<string, unknown>;
  const requestId = identity(input['requestId']);
  const profile = profileMaintenanceFields(input['profile']);
  const reviewed = input['reviewed'] ?? false, expected = input['expectedRequestHash'] ?? null;
  if (!requestId || typeof input['reviewBasis'] !== 'string' || !HASH.test(input['reviewBasis']) || !profile ||
    (input['contact'] !== undefined && input['contact'] !== null)) throw invalid();
  if (typeof reviewed !== 'boolean' || (expected !== null && typeof expected !== 'string')) throw invalid();
  return { requestId, reviewBasis: input['reviewBasis'], profile, reviewed, expectedRequestHash: expected as string | null };
}

const requestHash = (actor: StaffSessionActor, clientId: string, request: MaintenanceRequest) => sha256({
  firmId: actor.firmId, userId: actor.userId, generation: actor.generation, clientId, kind: KIND, contactId: null,
  requestId: request.requestId, reviewBasis: request.reviewBasis, profile: request.profile, contact: null,
});

async function authorized(actor: StaffSessionActor, clientId: string) {
  const scope = await clientPreparationScope(actor);
  return !!scope?.clientIds.has(clientId);
}

/** The source serializes receipt documents with PascalCase names; the receipts keep that shape. */
const sourceProfile = (p: ProfileMaintenanceFields) => ({
  LegalName: p.legalName, CommercialName: p.commercialName, RegistrationNumber: p.registrationNumber,
  TaxRegistrationNumber: p.taxRegistrationNumber, EntityType: p.entityType, Jurisdiction: p.jurisdiction, RestrictedProfile: p.restrictedProfile,
});
const receiptDocument = (profile: ProfileMaintenanceFields) => JSON.stringify({ Profile: sourceProfile(profile), Contact: null, Primary: [] });

type Reader = Pick<typeof db, 'client'>;

async function readState(reader: Reader, actor: StaffSessionActor, clientId: string): Promise<ClientMaintenanceState | null> {
  const client = await reader.client.findFirst({
    where: { id: clientId, firmId: actor.firmId },
    select: {
      name: true, legalName: true, taxId: true, legalForm: true, commercialName: true, registrationNumber: true,
      jurisdiction: true, restrictedProfile: true, inputGeneration: true,
    },
  });
  if (!client) return null;
  if (client.inputGeneration >= MAX_GENERATION) throw new UiError(400, 'gate.blocked', 'Client revision capacity is exhausted. Contact an administrator.');
  const profile: ProfileMaintenanceFields = {
    legalName: client.legalName ?? client.name, commercialName: client.commercialName, registrationNumber: client.registrationNumber,
    taxRegistrationNumber: client.taxId, entityType: client.legalForm, jurisdiction: client.jurisdiction, restrictedProfile: client.restrictedProfile,
  };
  const safetyGeneration = client.inputGeneration.toString();
  const reviewBasis = sha256({ firmId: actor.firmId, clientId, kind: KIND, contactId: null, generation: safetyGeneration, name: client.name, profile, contact: null, primary: [] });
  return { clientId, operationKind: KIND, clientName: client.name, safetyGeneration, reviewBasis, profile, contactId: null, contact: null, currentPrimary: [] };
}

export async function profileMaintenanceState(actor: StaffSessionActor, clientId: string): Promise<ClientMaintenanceState> {
  if (!(await authorized(actor, clientId))) throw unavailable();
  const state = await readState(db, actor, clientId);
  if (!state || !(await authorized(actor, clientId))) throw unavailable();
  return state;
}

async function currentState(reader: Reader, actor: StaffSessionActor, clientId: string, request: MaintenanceRequest) {
  const state = await readState(reader, actor, clientId);
  if (!state || !(await authorized(actor, clientId))) throw unavailable();
  if (state.reviewBasis !== request.reviewBasis) throw new UiError(409, 'generation.stale', 'Client context changed. Refresh and review again.');
  return state;
}

function documents(state: ClientMaintenanceState, request: MaintenanceRequest) {
  const beforeJson = receiptDocument(state.profile), afterJson = receiptDocument(request.profile);
  if (beforeJson.length > MAX_RECEIPT_JSON || afterJson.length > MAX_RECEIPT_JSON)
    throw new UiError(400, 'crm.invalid', 'The reviewed client details exceed the supported request size.');
  return { beforeJson, afterJson };
}

export async function previewProfileMaintenance(actor: StaffSessionActor, clientId: string, body: unknown): Promise<ClientMaintenancePreview> {
  const request = parseRequest(body, INVALID);
  if (!(await authorized(actor, clientId))) throw unavailable();
  const state = await currentState(db, actor, clientId, request);
  return {
    clientId, operationKind: KIND, contactId: null, requestId: request.requestId, reviewBasis: request.reviewBasis,
    requestHash: requestHash(actor, clientId, request), ...documents(state, request), replacedPrimary: [], resultPrimary: [],
  };
}

type ReceiptRow = {
  id: string; clientId: string; contactId: string | null; operationKind: string; actorId: string; actorGeneration: string;
  requestId: string; requestHash: string; reviewBasis: string; previousGeneration: bigint; resultGeneration: bigint;
  beforeJson: string; afterJson: string; createdAt: Date;
};
const receiptOf = (row: ReceiptRow): ClientMaintenanceReceiptValue => ({
  id: row.id, clientId: row.clientId, contactId: row.contactId, operationKind: row.operationKind, actorId: row.actorId,
  actorEpoch: Number(row.actorGeneration), requestId: row.requestId, requestHash: row.requestHash, reviewBasis: row.reviewBasis,
  previousGeneration: row.previousGeneration.toString(), resultGeneration: row.resultGeneration.toString(),
  beforeJson: row.beforeJson, afterJson: row.afterJson, createdAt: row.createdAt.toISOString(),
});
const sameIntent = (row: ReceiptRow, actor: StaffSessionActor, clientId: string, hash: string) =>
  row.clientId === clientId && row.contactId === null && row.operationKind === KIND && row.actorGeneration === actor.generation && row.requestHash === hash;

export async function executeProfileMaintenance(actor: StaffSessionActor, clientId: string, body: unknown): Promise<ClientMaintenanceReceiptValue> {
  const request = parseRequest(body, CONFIRM);
  if (!request.reviewed || !request.expectedRequestHash || !HASH.test(request.expectedRequestHash) ||
    request.expectedRequestHash !== requestHash(actor, clientId, request)) throw new UiError(400, 'crm.invalid', CONFIRM);
  if (!(await authorized(actor, clientId))) throw unavailable();
  return db.$transaction(async tx => {
    // Serialize changes per client, as the source locks the client safety state.
    const guard = await tx.$queryRaw<{ inputGeneration: bigint }[]>`SELECT "inputGeneration" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!guard.length) throw unavailable();
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR SHARE`;
    if (!(await authorized(actor, clientId))) throw unavailable();
    const prior = await tx.clientMaintenanceReceipt.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId: request.requestId } } });
    if (prior) {
      if (!sameIntent(prior, actor, clientId, request.expectedRequestHash!))
        throw new UiError(409, 'idempotency.conflict', 'A changed client maintenance intent cannot reuse this request identity.');
      if (!(await authorized(actor, clientId))) throw unavailable();
      return receiptOf(prior);
    }
    const before = guard[0]!.inputGeneration;
    if (before >= MAX_GENERATION) throw new UiError(400, 'gate.blocked', 'Client revision capacity is exhausted. Contact an administrator.');
    const state = await currentState(tx, actor, clientId, request);
    const { beforeJson, afterJson } = documents(state, request);
    const p = request.profile;
    await tx.client.update({
      where: { id: clientId },
      data: {
        name: p.legalName, legalName: p.legalName, commercialName: p.commercialName, registrationNumber: p.registrationNumber,
        taxId: p.taxRegistrationNumber, legalForm: p.entityType, jurisdiction: p.jurisdiction, restrictedProfile: p.restrictedProfile,
        inputGeneration: before + 1n,
      },
    });
    const row = await tx.clientMaintenanceReceipt.create({
      data: {
        firmId: actor.firmId, clientId, contactId: null, operationKind: KIND, actorId: actor.userId, actorGeneration: actor.generation,
        requestId: request.requestId, requestHash: request.expectedRequestHash!, reviewBasis: request.reviewBasis,
        previousGeneration: before, resultGeneration: before + 1n, beforeJson, afterJson, createdAt: new Date(),
      },
    });
    if (!(await authorized(actor, clientId))) throw unavailable();
    return receiptOf(row);
  });
}

export async function lookupProfileMaintenance(actor: StaffSessionActor, clientId: string, requestIdRaw: string, hash: unknown): Promise<ClientMaintenanceLookup> {
  const receiptUnavailable = () => new UiError(403, 'scope.denied', RECEIPT_UNAVAILABLE);
  const requestId = identity(requestIdRaw);
  if (!requestId || typeof hash !== 'string' || !HASH.test(hash) || !(await authorized(actor, clientId))) throw receiptUnavailable();
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { id: true } });
  if (!client) throw receiptUnavailable();
  const row = await db.clientMaintenanceReceipt.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } } });
  if (row && !sameIntent(row, actor, clientId, hash))
    throw new UiError(409, 'idempotency.conflict', 'This reference belongs to a different exact client maintenance intent.');
  if (!(await authorized(actor, clientId))) throw receiptUnavailable();
  return { found: !!row, receipt: row ? receiptOf(row) : null };
}

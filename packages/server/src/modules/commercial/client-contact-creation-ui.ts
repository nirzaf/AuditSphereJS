import { createHash, randomUUID } from 'node:crypto';
import { db } from '../../platform/db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { clientPreparationScope } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

/**
 * Reviewed client contact creation for the ported UI (source ClientContactCreationWorkspace).
 *
 * The actor reads a review basis for the client and its current primary contact, previews the
 * exact name, email, role and primary choice, then confirms it. Confirmation advances the client's
 * input generation, replaces the client's primary contact when asked, creates the contact and an
 * immutable receipt keyed by the actor's request, so a retry or a lost response recovers the same
 * outcome. The contact's email is never an identity binding: no portal or Microsoft access follows.
 *
 * The source's role is free text and its primary contact is one per client. Here the free text is
 * ClientContact.contactRole and the client primary is ClientContact.clientPrimary. The dispatch
 * routing role and its primaries (one per client and routing role, used to address documents) are
 * separate, and this workflow never sets or clears them (decision D-P6, docs/parity).
 *
 * Authority is the client preparation scope, as for engagement creation (source Administrator,
 * Partner, Manager or Relationship Manager on the client).
 */
export type ContactCreationFields = { name: string; email: string; role: string; primary: boolean };
export type ContactPrimaryView = { id: string; name: string };
export type ContactCreationState = { clientId: string; clientName: string; safetyGeneration: string; reviewBasis: string; currentPrimary: ContactPrimaryView[] };
export type ContactCreationPreview = {
  clientId: string; requestId: string; reviewBasis: string; requestHash: string; fields: ContactCreationFields; replacedPrimary: ContactPrimaryView[];
};
export type ContactCreationReceipt = {
  id: string; clientId: string; contactId: string; actorId: string; requestId: string; requestHash: string;
  reviewBasis: string; resultGeneration: string; createdAt: string;
};
export type ContactCreationLookup = { found: boolean; receipt: ContactCreationReceipt | null };

const UNAVAILABLE = 'This client contact workspace is unavailable.';
const RECEIPT_UNAVAILABLE = 'The retained contact request is unavailable.';
const MAX_GENERATION = 9223372036854775807n;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const HASH = /^[0-9a-f]{64}$/;
/** .NET char.IsControl: C0, DEL and C1. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** .NET char.IsWhiteSpace. */
const WHITE = /\p{White_Space}/u;
const FIELD_KEYS = new Set(['name', 'email', 'role', 'primary']);

const unavailable = () => new UiError(403, 'scope.denied', UNAVAILABLE);
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const identity = (value: unknown) => typeof value === 'string' && GUID.test(value) && value !== EMPTY_GUID ? value.toLowerCase() : null;
/** Source TextValid: not blank, within the limit before trimming, no control characters. */
const textValid = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && trim(value).length > 0 && value.length <= limit && !CONTROL.test(value);

/** Source Fields: the trimmed contact, or null when any part is invalid. */
export function contactCreationFields(raw: unknown): ContactCreationFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => !FIELD_KEYS.has(key))) return null;
  const { name, email, role } = input, primary = input['primary'] ?? false;
  if (!textValid(name, 200) || !textValid(email, 254) || !textValid(role, 200) || typeof primary !== 'boolean') return null;
  const address = trim(email), at = address.indexOf('@');
  if (at <= 0 || at !== address.lastIndexOf('@') || at >= address.length - 1 || WHITE.test(address)) return null;
  return { name: trim(name), email: address, role: trim(role), primary };
}

type CreationRequest = { requestId: string; reviewBasis: string; fields: ContactCreationFields; reviewed: boolean; expectedRequestHash: string | null };

function parseRequest(raw: unknown, message: string): CreationRequest {
  const invalid = () => new UiError(400, 'request.invalid', message);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const input = raw as Record<string, unknown>;
  const requestId = identity(input['requestId']);
  const fields = contactCreationFields(input['fields']);
  const reviewed = input['reviewed'] ?? false, expected = input['expectedRequestHash'] ?? null;
  if (!requestId || typeof input['reviewBasis'] !== 'string' || !HASH.test(input['reviewBasis']) || !fields) throw invalid();
  if (typeof reviewed !== 'boolean' || (expected !== null && typeof expected !== 'string')) throw invalid();
  return { requestId, reviewBasis: input['reviewBasis'], fields, reviewed, expectedRequestHash: expected as string | null };
}

const requestHash = (actor: StaffSessionActor, clientId: string, request: CreationRequest) => sha256({
  firmId: actor.firmId, userId: actor.userId, generation: actor.generation, clientId,
  requestId: request.requestId, action: 'CLIENT_CONTACT_CREATION', fields: request.fields,
});

async function authorized(actor: StaffSessionActor, clientId: string) {
  const scope = await clientPreparationScope(actor);
  return !!scope?.clientIds.has(clientId);
}

type Reader = Pick<typeof db, 'client' | 'clientContact'>;

async function readState(reader: Reader, actor: StaffSessionActor, clientId: string): Promise<ContactCreationState | null> {
  const client = await reader.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { name: true, inputGeneration: true } });
  if (!client) return null;
  if (client.inputGeneration >= MAX_GENERATION) throw new UiError(400, 'gate.blocked', 'Client revision capacity is exhausted. Contact an administrator.');
  const currentPrimary = await reader.clientContact.findMany({
    where: { firmId: actor.firmId, clientId, clientPrimary: true }, orderBy: { id: 'asc' }, take: 51, select: { id: true, name: true },
  });
  if (currentPrimary.length > 50) throw new UiError(400, 'gate.blocked', 'The primary contact set requires administrator review.');
  const safetyGeneration = client.inputGeneration.toString();
  const reviewBasis = sha256({ firmId: actor.firmId, clientId, name: client.name, generation: safetyGeneration, primary: currentPrimary });
  return { clientId, clientName: client.name, safetyGeneration, reviewBasis, currentPrimary };
}

export async function contactCreationState(actor: StaffSessionActor, clientId: string): Promise<ContactCreationState> {
  if (!(await authorized(actor, clientId))) throw unavailable();
  const state = await readState(db, actor, clientId);
  if (!state || !(await authorized(actor, clientId))) throw unavailable();
  return state;
}

async function currentState(reader: Reader, actor: StaffSessionActor, clientId: string, request: CreationRequest) {
  const state = await readState(reader, actor, clientId);
  if (!state || !(await authorized(actor, clientId))) throw unavailable();
  if (state.reviewBasis !== request.reviewBasis) throw new UiError(409, 'generation.stale', 'Client context changed. Refresh and review again.');
  return state;
}

export async function previewContactCreation(actor: StaffSessionActor, clientId: string, body: unknown): Promise<ContactCreationPreview> {
  const request = parseRequest(body, 'Enter a valid contact name, email and role before review.');
  if (!(await authorized(actor, clientId))) throw unavailable();
  const state = await currentState(db, actor, clientId, request);
  return {
    clientId, requestId: request.requestId, reviewBasis: request.reviewBasis, requestHash: requestHash(actor, clientId, request),
    fields: request.fields, replacedPrimary: request.fields.primary ? state.currentPrimary : [],
  };
}

type ReceiptRow = {
  id: string; clientId: string; contactId: string; actorId: string; requestId: string; requestHash: string; reviewBasis: string;
  resultGeneration: bigint; createdAt: Date;
};
const receiptOf = (row: ReceiptRow): ContactCreationReceipt => ({
  id: row.id, clientId: row.clientId, contactId: row.contactId, actorId: row.actorId, requestId: row.requestId,
  requestHash: row.requestHash, reviewBasis: row.reviewBasis, resultGeneration: row.resultGeneration.toString(), createdAt: row.createdAt.toISOString(),
});

type Writer = Prisma.TransactionClient;

/** Advances the client generation, replaces the primary when asked, creates the contact and its receipt. */
async function writeContact(tx: Writer, actor: StaffSessionActor, clientId: string, before: bigint, state: ContactCreationState,
  request: { requestId: string; reviewBasis: string; fields: ContactCreationFields; expectedRequestHash: string | null }) {
  await tx.client.update({ where: { id: clientId }, data: { inputGeneration: before + 1n } });
  if (request.fields.primary)
    await tx.clientContact.updateMany({ where: { firmId: actor.firmId, clientId, clientPrimary: true }, data: { clientPrimary: false } });
  const { name, email, role, primary } = request.fields;
  const contact = await tx.clientContact.create({
    data: { firmId: actor.firmId, clientId, name, email, role: null, contactRole: role, isPrimary: false, clientPrimary: primary, createdBy: actor.userId },
  });
  return tx.clientContactCreation.create({
    data: {
      firmId: actor.firmId, clientId, contactId: contact.id, actorId: actor.userId, actorGeneration: actor.generation,
      requestId: request.requestId, requestHash: request.expectedRequestHash!, reviewBasis: request.reviewBasis,
      previousGeneration: before, resultGeneration: before + 1n, fields: request.fields,
      previousPrimary: primary ? state.currentPrimary : [], createdAt: contact.createdAt,
    },
  });
}

export async function executeContactCreation(actor: StaffSessionActor, clientId: string, body: unknown): Promise<ContactCreationReceipt> {
  const message = 'Preview and explicitly confirm the exact contact intent.';
  const request = parseRequest(body, message);
  if (!request.reviewed || !request.expectedRequestHash || !HASH.test(request.expectedRequestHash) ||
    request.expectedRequestHash !== requestHash(actor, clientId, request)) throw new UiError(400, 'request.invalid', message);
  if (!(await authorized(actor, clientId))) throw unavailable();
  return db.$transaction(async tx => {
    // Serialize changes per client, as the source locks the client safety state.
    const guard = await tx.$queryRaw<{ inputGeneration: bigint }[]>`SELECT "inputGeneration" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!guard.length) throw unavailable();
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR SHARE`;
    if (!(await authorized(actor, clientId))) throw unavailable();
    const prior = await tx.clientContactCreation.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId: request.requestId } } });
    if (prior) {
      if (prior.clientId !== clientId || prior.requestHash !== request.expectedRequestHash)
        throw new UiError(409, 'idempotency.conflict', 'A changed contact intent cannot reuse this request identity.');
      if (!(await authorized(actor, clientId))) throw unavailable();
      return receiptOf(prior);
    }
    const state = await currentState(tx, actor, clientId, request);
    const row = await writeContact(tx, actor, clientId, guard[0]!.inputGeneration, state, request);
    if (!(await authorized(actor, clientId))) throw unavailable();
    return receiptOf(row);
  });
}

export async function lookupContactCreation(actor: StaffSessionActor, clientId: string, requestIdRaw: string, hash: unknown): Promise<ContactCreationLookup> {
  const receiptUnavailable = () => new UiError(403, 'scope.denied', RECEIPT_UNAVAILABLE);
  const requestId = identity(requestIdRaw);
  if (!requestId || typeof hash !== 'string' || !HASH.test(hash) || !(await authorized(actor, clientId))) throw receiptUnavailable();
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { id: true } });
  if (!client) throw receiptUnavailable();
  const row = await db.clientContactCreation.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } } });
  if (row && (row.clientId !== clientId || row.requestHash !== hash))
    throw new UiError(409, 'idempotency.conflict', 'This reference belongs to a different exact contact intent.');
  if (!(await authorized(actor, clientId))) throw receiptUnavailable();
  return { found: !!row, receipt: row ? receiptOf(row) : null };
}

/**
 * The source's plain contact route (POST /api/ui/clients/{id}/contacts): one body with the expected
 * client generation and no preview. It keeps the reviewed path's authority, generation lock and
 * primary replacement, and records its own receipt under a fresh request. Refusals carry only a code;
 * generation.stale answers 409, a refusal before the write starts 403, and every other refusal 400,
 * as the source's route does. Control characters are refused here as on the reviewed path (D-P54).
 */
export type DirectContactInput = { fields: ContactCreationFields; generation: bigint };
const MAX_LONG = 9223372036854775807n;

export function directContactInput(body: unknown): DirectContactInput {
  const bad = () => new UiError(400, 'request.invalid');
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw bad();
  const fields = new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
  const { name, email, role } = { name: fields.get('name'), email: fields.get('email'), role: fields.get('role') };
  const primary = fields.has('primary') ? fields.get('primary') : false;
  const safety = fields.get('safetygeneration');
  if (!textValid(name, 200) || !textValid(email, 254) || !textValid(role, 200) || typeof primary !== 'boolean') throw bad();
  if (typeof safety !== 'string' || !/^[0-9]+$/.test(safety)) throw bad();
  const generation = BigInt(safety);
  if (generation < 1n || generation > MAX_LONG) throw bad();
  return { fields: { name: trim(name), email: trim(email), role: trim(role), primary }, generation };
}

/** Source EmailError: one @, with text either side and no white space. */
const emailValid = (address: string) => {
  const at = address.indexOf('@');
  return at > 0 && at === address.lastIndexOf('@') && at < address.length - 1 && !WHITE.test(address);
};

export async function createContactDirect(actor: StaffSessionActor, clientId: string, body: unknown): Promise<{ id: string }> {
  const input = directContactInput(body);
  if (!(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied');
  if (!emailValid(input.fields.email)) throw new UiError(400, 'crm.invalid');
  const refused = (code: string) => new UiError(code === 'generation.stale' ? 409 : 400, code);
  try {
    return await db.$transaction(async tx => {
      const guard = await tx.$queryRaw<{ inputGeneration: bigint }[]>`SELECT "inputGeneration" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
      if (!guard.length) throw refused('gate.blocked');
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR SHARE`;
      if (!(await authorized(actor, clientId))) throw refused('scope.denied');
      const before = guard[0]!.inputGeneration;
      if (before !== input.generation) throw refused('generation.stale');
      const state = await readState(tx, actor, clientId);
      if (!state) throw refused('scope.denied');
      const request = { requestId: randomUUID(), reviewBasis: state.reviewBasis, fields: input.fields, reviewed: true, expectedRequestHash: null as string | null };
      request.expectedRequestHash = requestHash(actor, clientId, request);
      const row = await writeContact(tx, actor, clientId, before, state, request);
      if (!(await authorized(actor, clientId))) throw refused('scope.denied');
      return { id: row.contactId };
    });
  } catch (error) {
    // The reviewed path's own refusals (revision capacity, primary set) keep their code only.
    if (error instanceof UiError && error.getStatus() !== 409 && error.getStatus() !== 403) throw refused((error.getResponse() as { code: string }).code);
    throw error;
  }
}

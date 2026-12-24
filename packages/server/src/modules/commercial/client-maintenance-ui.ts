import { createHash } from 'node:crypto';
import { db } from '../../platform/db.js';
import { commercialClientGenerationLock } from '../../typed-sql/generated/sql.js';
import { canPrepareClient } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { endLoginOfEarlierAddress } from './client-login-records.js';

/**
 * Reviewed, generation-fenced client profile and contact maintenance for the ported UI (source
 * ClientMaintenanceWorkspace, PROFILE and CONTACT kinds).
 *
 * The actor reads the exact profile or contact and a review basis, previews the canonical change,
 * then confirms it. Confirmation saves the change, advances the client's input generation and
 * writes an immutable receipt with the exact before and after details, keyed by the actor's
 * request, so a retry or a lost response recovers the same outcome.
 *
 * Field mapping: the source LegalName is this application's client name (Client.name, the name the
 * client pages show) and legalName together; TaxRegistrationNumber is Client.taxId and EntityType is
 * Client.legalForm; CommercialName, RegistrationNumber, Jurisdiction and RestrictedProfile have
 * their own columns (migration 202612140009).
 *
 * Contacts: the source FullName is ClientContact.name, its free-text Role is contactRole and its
 * client primary is clientPrimary (decision D-P6). The dispatch routing role and its primaries are
 * never changed here. A contact that has a routing role keeps that role's stricter name and email
 * rules (a name of two or more characters and a dotted email domain), which the database enforces,
 * so an edit that would break them is refused as invalid rather than failing. Names and roles stay
 * within 200 characters and emails within 254, the limits the contact table has always had.
 *
 * Authority is the client preparation scope, as for contact creation (source Administrator,
 * Partner, Manager or Relationship Manager on the client).
 */
export type ProfileMaintenanceFields = {
  legalName: string; commercialName: string | null; registrationNumber: string | null; taxRegistrationNumber: string | null;
  entityType: string | null; jurisdiction: string | null; restrictedProfile: string | null;
};
export type ContactMaintenanceFields = {
  fullName: string; email: string; role: string; phone: string | null; title: string | null; signatoryAuthority: string | null;
  approvedScope: string | null; validFrom: string | null; validTo: string | null; primary: boolean; isActive: boolean;
};
export type MaintenanceKind = 'PROFILE' | 'CONTACT';
export type MaintenancePrimaryView = { id: string; name: string };
export type ClientMaintenanceState = {
  clientId: string; operationKind: MaintenanceKind; clientName: string; safetyGeneration: string; reviewBasis: string;
  profile: ProfileMaintenanceFields; contactId: string | null; contact: ContactMaintenanceFields | null; currentPrimary: MaintenancePrimaryView[];
};
export type ClientMaintenancePreview = {
  clientId: string; operationKind: MaintenanceKind; contactId: string | null; requestId: string; reviewBasis: string; requestHash: string;
  beforeJson: string; afterJson: string; replacedPrimary: MaintenancePrimaryView[]; resultPrimary: MaintenancePrimaryView[];
};
export type ClientMaintenanceReceiptValue = {
  id: string; clientId: string; contactId: string | null; operationKind: string; actorId: string; actorEpoch: number;
  requestId: string; requestHash: string; reviewBasis: string; previousGeneration: string; resultGeneration: string;
  beforeJson: string; afterJson: string; createdAt: string;
};
export type ClientMaintenanceLookup = { found: boolean; receipt: ClientMaintenanceReceiptValue | null };

/** The maintained record: the client profile, or one contact of the client. */
type Target = { kind: 'PROFILE'; contactId: null } | { kind: 'CONTACT'; contactId: string };
const PROFILE: Target = { kind: 'PROFILE', contactId: null };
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
const CONTACT_KEYS = new Set(['fullName', 'email', 'role', 'phone', 'title', 'signatoryAuthority', 'approvedScope', 'validFrom', 'validTo', 'primary', 'isActive']);
/** The instant form the UI decoder accepts. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const WHITE = /\p{White_Space}/u;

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

/** A required contact text: trimmed, not blank, within the limit, no NUL. */
function required(value: unknown, limit: number): string | null {
  if (typeof value !== 'string' || value.includes('\u0000')) return null;
  const trimmed = trim(value);
  return trimmed.length && trimmed.length <= limit ? trimmed : null;
}

/** An optional instant: null, or a valid timestamp in its canonical UTC form. */
function instant(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string' || !INSTANT.test(value)) return { ok: false };
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? { ok: false } : { ok: true, value: at.toISOString() };
}

/** Source Normalize(ClientContactMaintenanceFields): the canonical contact, or null when invalid. */
export function contactMaintenanceFields(raw: unknown): ContactMaintenanceFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => !CONTACT_KEYS.has(key))) return null;
  const fullName = required(input['fullName'], 200), address = required(input['email'], 254), role = required(input['role'], 200);
  const { primary, isActive } = input;
  if (!fullName || !address || !role || typeof primary !== 'boolean' || typeof isActive !== 'boolean') return null;
  const at = address.indexOf('@');
  if (at <= 0 || at !== address.lastIndexOf('@') || at >= address.length - 1 || WHITE.test(address)) return null;
  const phone = optional(input['phone'], 32), title = optional(input['title'], 100), signatory = optional(input['signatoryAuthority'], 64);
  const scope = optional(input['approvedScope'], MAX_RECEIPT_JSON), validFrom = instant(input['validFrom']), validTo = instant(input['validTo']);
  if (!phone.ok || !title.ok || !signatory.ok || !scope.ok || !validFrom.ok || !validTo.ok) return null;
  if (validFrom.value && validTo.value && validFrom.value > validTo.value) return null;
  return {
    fullName, email: address.toLowerCase(), role, phone: phone.value, title: title.value, signatoryAuthority: signatory.value,
    approvedScope: scope.value, validFrom: validFrom.value, validTo: validTo.value, primary, isActive,
  };
}

type MaintenanceRequest = {
  requestId: string; reviewBasis: string; profile: ProfileMaintenanceFields | null; contact: ContactMaintenanceFields | null;
  reviewed: boolean; expectedRequestHash: string | null;
};

function parseRequest(raw: unknown, target: Target, message: string): MaintenanceRequest {
  const invalid = () => new UiError(400, 'crm.invalid', message);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const input = raw as Record<string, unknown>;
  const requestId = identity(input['requestId']);
  const absent = (key: string) => input[key] === undefined || input[key] === null;
  const profile = target.kind === 'PROFILE' ? profileMaintenanceFields(input['profile']) : null;
  const contact = target.kind === 'CONTACT' ? contactMaintenanceFields(input['contact']) : null;
  const reviewed = input['reviewed'] ?? false, expected = input['expectedRequestHash'] ?? null;
  if (!requestId || typeof input['reviewBasis'] !== 'string' || !HASH.test(input['reviewBasis'])) throw invalid();
  if (target.kind === 'PROFILE' ? !profile || !absent('contact') : !contact || !absent('profile')) throw invalid();
  if (typeof reviewed !== 'boolean' || (expected !== null && typeof expected !== 'string')) throw invalid();
  return { requestId, reviewBasis: input['reviewBasis'], profile, contact, reviewed, expectedRequestHash: expected as string | null };
}

const requestHash = (actor: StaffSessionActor, clientId: string, target: Target, request: MaintenanceRequest) => sha256({
  firmId: actor.firmId, userId: actor.userId, generation: actor.generation, clientId, kind: target.kind, contactId: target.contactId,
  requestId: request.requestId, reviewBasis: request.reviewBasis, profile: request.profile, contact: request.contact,
});

const authorized = (actor: StaffSessionActor, clientId: string) => canPrepareClient(actor, clientId);

/** The source serializes receipt documents with PascalCase names; the receipts keep that shape. */
const sourceProfile = (p: ProfileMaintenanceFields) => ({
  LegalName: p.legalName, CommercialName: p.commercialName, RegistrationNumber: p.registrationNumber,
  TaxRegistrationNumber: p.taxRegistrationNumber, EntityType: p.entityType, Jurisdiction: p.jurisdiction, RestrictedProfile: p.restrictedProfile,
});
const sourceContact = (c: ContactMaintenanceFields) => ({
  FullName: c.fullName, Email: c.email, Role: c.role, Phone: c.phone, Title: c.title, SignatoryAuthority: c.signatoryAuthority,
  ApprovedScope: c.approvedScope, ValidFrom: c.validFrom, ValidTo: c.validTo, Primary: c.primary, IsActive: c.isActive,
});
/** Source receipt documents: { Profile, Contact, Primary }. A contact's after document carries no profile, as in the source. */
const receiptDocument = (profile: ProfileMaintenanceFields | null, contact: ContactMaintenanceFields | null, primary: MaintenancePrimaryView[]) =>
  JSON.stringify({
    Profile: profile && sourceProfile(profile), Contact: contact && sourceContact(contact),
    Primary: primary.map(p => ({ Id: p.id, Name: p.name })),
  });

type Reader = Pick<typeof db, 'client' | 'clientContact'>;
/** The state, and for a contact its dispatch routing role, which keeps the stricter name and email rules. */
type ReadResult = { state: ClientMaintenanceState; routingRole: string | null };

async function readState(reader: Reader, actor: StaffSessionActor, clientId: string, target: Target): Promise<ReadResult | null> {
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
  let contact: ContactMaintenanceFields | null = null, routingRole: string | null = null, currentPrimary: MaintenancePrimaryView[] = [];
  if (target.kind === 'CONTACT') {
    const row = await reader.clientContact.findFirst({
      where: { id: target.contactId, firmId: actor.firmId, clientId },
      select: {
        name: true, email: true, role: true, contactRole: true, phone: true, title: true, signatoryAuthority: true, approvedScope: true,
        validFrom: true, validTo: true, clientPrimary: true, isActive: true,
      },
    });
    if (!row) return null;
    routingRole = row.role;
    contact = {
      fullName: row.name, email: row.email, role: row.contactRole ?? row.role ?? '', phone: row.phone, title: row.title,
      signatoryAuthority: row.signatoryAuthority, approvedScope: row.approvedScope, validFrom: row.validFrom?.toISOString() ?? null,
      validTo: row.validTo?.toISOString() ?? null, primary: row.clientPrimary, isActive: row.isActive,
    };
    currentPrimary = await reader.clientContact.findMany({
      where: { firmId: actor.firmId, clientId, clientPrimary: true }, orderBy: { id: 'asc' }, take: 51, select: { id: true, name: true },
    });
    if (currentPrimary.length > 50) throw new UiError(400, 'gate.blocked', 'The primary contact set requires administrator review.');
  }
  const safetyGeneration = client.inputGeneration.toString();
  const reviewBasis = sha256({
    firmId: actor.firmId, clientId, kind: target.kind, contactId: target.contactId, generation: safetyGeneration, name: client.name,
    profile, contact, primary: currentPrimary,
  });
  return {
    routingRole,
    state: {
      clientId, operationKind: target.kind, clientName: client.name, safetyGeneration, reviewBasis, profile,
      contactId: target.contactId, contact, currentPrimary,
    },
  };
}

async function maintenanceState(actor: StaffSessionActor, clientId: string, target: Target): Promise<ClientMaintenanceState> {
  if (!(await authorized(actor, clientId))) throw unavailable();
  const read = await readState(db, actor, clientId, target);
  if (!read || !(await authorized(actor, clientId))) throw unavailable();
  return read.state;
}

async function currentState(reader: Reader, actor: StaffSessionActor, clientId: string, target: Target, request: MaintenanceRequest) {
  const read = await readState(reader, actor, clientId, target);
  if (!read || !(await authorized(actor, clientId))) throw unavailable();
  if (read.state.reviewBasis !== request.reviewBasis) throw new UiError(409, 'generation.stale', 'Client context changed. Refresh and review again.');
  const contact = request.contact;
  // A dispatch recipient keeps the routing rules the database enforces for it.
  if (contact && read.routingRole !== null && (contact.fullName.length < 2 || !contact.email.slice(contact.email.indexOf('@') + 1).includes('.')))
    throw new UiError(400, 'crm.invalid', INVALID);
  return read.state;
}

function outcome(state: ClientMaintenanceState, target: Target, request: MaintenanceRequest) {
  const before = state.currentPrimary, contact = request.contact;
  const resultPrimary = target.kind === 'CONTACT'
    ? contact!.primary ? [{ id: target.contactId, name: contact!.fullName }] : before.filter(p => p.id !== target.contactId)
    : [];
  const beforeJson = receiptDocument(state.profile, state.contact, before), afterJson = receiptDocument(request.profile, contact, resultPrimary);
  if (beforeJson.length > MAX_RECEIPT_JSON || afterJson.length > MAX_RECEIPT_JSON)
    throw new UiError(400, 'crm.invalid', 'The reviewed client details exceed the supported request size.');
  return { beforeJson, afterJson, replacedPrimary: target.kind === 'CONTACT' && contact!.primary ? before : [], resultPrimary };
}

async function previewMaintenance(actor: StaffSessionActor, clientId: string, target: Target, body: unknown): Promise<ClientMaintenancePreview> {
  const request = parseRequest(body, target, INVALID);
  if (!(await authorized(actor, clientId))) throw unavailable();
  const state = await currentState(db, actor, clientId, target, request);
  return {
    clientId, operationKind: target.kind, contactId: target.contactId, requestId: request.requestId, reviewBasis: request.reviewBasis,
    requestHash: requestHash(actor, clientId, target, request), ...outcome(state, target, request),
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
const sameIntent = (row: ReceiptRow, actor: StaffSessionActor, clientId: string, target: Target, hash: string) =>
  row.clientId === clientId && row.contactId === target.contactId && row.operationKind === target.kind &&
  row.actorGeneration === actor.generation && row.requestHash === hash;

async function executeMaintenance(actor: StaffSessionActor, clientId: string, target: Target, body: unknown): Promise<ClientMaintenanceReceiptValue> {
  const request = parseRequest(body, target, CONFIRM);
  if (!request.reviewed || !request.expectedRequestHash || !HASH.test(request.expectedRequestHash) ||
    request.expectedRequestHash !== requestHash(actor, clientId, target, request)) throw new UiError(400, 'crm.invalid', CONFIRM);
  if (!(await authorized(actor, clientId))) throw unavailable();
  return db.$transaction(async tx => {
    // Serialize changes per client, as the source locks the client safety state.
    const guard = await tx.$queryRawTyped(commercialClientGenerationLock(clientId, actor.firmId));
    if (!guard.length) throw unavailable();
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR SHARE`;
    if (!(await authorized(actor, clientId))) throw unavailable();
    const prior = await tx.clientMaintenanceReceipt.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId: request.requestId } } });
    if (prior) {
      if (!sameIntent(prior, actor, clientId, target, request.expectedRequestHash!))
        throw new UiError(409, 'idempotency.conflict', 'A changed client maintenance intent cannot reuse this request identity.');
      if (!(await authorized(actor, clientId))) throw unavailable();
      return receiptOf(prior);
    }
    const before = guard[0]!.inputGeneration;
    if (before >= MAX_GENERATION) throw new UiError(400, 'gate.blocked', 'Client revision capacity is exhausted. Contact an administrator.');
    const state = await currentState(tx, actor, clientId, target, request);
    const { beforeJson, afterJson } = outcome(state, target, request);
    const p = request.profile, c = request.contact;
    if (p) {
      await tx.client.update({
        where: { id: clientId },
        data: {
          name: p.legalName, legalName: p.legalName, commercialName: p.commercialName, registrationNumber: p.registrationNumber,
          taxId: p.taxRegistrationNumber, legalForm: p.entityType, jurisdiction: p.jurisdiction, restrictedProfile: p.restrictedProfile,
          inputGeneration: before + 1n,
        },
      });
    } else if (c && target.kind === 'CONTACT') {
      if (c.primary) await tx.clientContact.updateMany({
        where: { firmId: actor.firmId, clientId, clientPrimary: true, id: { not: target.contactId } }, data: { clientPrimary: false },
      });
      await tx.clientContact.update({
        where: { id: target.contactId },
        data: {
          name: c.fullName, email: c.email, contactRole: c.role, phone: c.phone, title: c.title, signatoryAuthority: c.signatoryAuthority,
          approvedScope: c.approvedScope, validFrom: c.validFrom ? new Date(c.validFrom) : null, validTo: c.validTo ? new Date(c.validTo) : null,
          clientPrimary: c.primary, isActive: c.isActive,
        },
      });
      await endLoginOfEarlierAddress(tx, actor.userId, { firmId: actor.firmId, clientId }, target.contactId, c.email, new Date());
      await tx.client.update({ where: { id: clientId }, data: { inputGeneration: before + 1n } });
    }
    const row = await tx.clientMaintenanceReceipt.create({
      data: {
        firmId: actor.firmId, clientId, contactId: target.contactId, operationKind: target.kind, actorId: actor.userId, actorGeneration: actor.generation,
        requestId: request.requestId, requestHash: request.expectedRequestHash!, reviewBasis: request.reviewBasis,
        previousGeneration: before, resultGeneration: before + 1n, beforeJson, afterJson, createdAt: new Date(),
      },
    });
    if (!(await authorized(actor, clientId))) throw unavailable();
    return receiptOf(row);
  });
}

async function lookupMaintenance(actor: StaffSessionActor, clientId: string, target: Target, requestIdRaw: string, hash: unknown): Promise<ClientMaintenanceLookup> {
  const receiptUnavailable = () => new UiError(403, 'scope.denied', RECEIPT_UNAVAILABLE);
  const requestId = identity(requestIdRaw);
  if (!requestId || typeof hash !== 'string' || !HASH.test(hash) || !(await authorized(actor, clientId))) throw receiptUnavailable();
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { id: true } });
  if (!client) throw receiptUnavailable();
  const row = await db.clientMaintenanceReceipt.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } } });
  if (row && !sameIntent(row, actor, clientId, target, hash))
    throw new UiError(409, 'idempotency.conflict', 'This reference belongs to a different exact client maintenance intent.');
  if (!(await authorized(actor, clientId))) throw receiptUnavailable();
  return { found: !!row, receipt: row ? receiptOf(row) : null };
}

/** A contact maintenance target; an empty identity is not a maintenance context (source request.invalid). */
function contactTarget(contactId: string): Target {
  const id = identity(contactId);
  if (!id) throw new UiError(400, 'request.invalid', 'A valid client maintenance context is required.');
  return { kind: 'CONTACT', contactId: id };
}

export const profileMaintenanceState = (actor: StaffSessionActor, clientId: string) => maintenanceState(actor, clientId, PROFILE);
export const previewProfileMaintenance = (actor: StaffSessionActor, clientId: string, body: unknown) => previewMaintenance(actor, clientId, PROFILE, body);
export const executeProfileMaintenance = (actor: StaffSessionActor, clientId: string, body: unknown) => executeMaintenance(actor, clientId, PROFILE, body);
export const lookupProfileMaintenance = (actor: StaffSessionActor, clientId: string, requestId: string, hash: unknown) =>
  lookupMaintenance(actor, clientId, PROFILE, requestId, hash);

export const contactMaintenanceState = async (actor: StaffSessionActor, clientId: string, contactId: string) =>
  maintenanceState(actor, clientId, contactTarget(contactId));
export const previewContactMaintenance = async (actor: StaffSessionActor, clientId: string, contactId: string, body: unknown) =>
  previewMaintenance(actor, clientId, contactTarget(contactId), body);
export const executeContactMaintenance = async (actor: StaffSessionActor, clientId: string, contactId: string, body: unknown) =>
  executeMaintenance(actor, clientId, contactTarget(contactId), body);
export const lookupContactMaintenance = async (actor: StaffSessionActor, clientId: string, contactId: string, requestId: string, hash: unknown) =>
  lookupMaintenance(actor, clientId, contactTarget(contactId), requestId, hash);

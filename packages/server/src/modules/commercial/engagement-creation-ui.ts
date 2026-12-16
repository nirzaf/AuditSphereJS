import { provisionAcceptedDirectory } from './accepted-directory.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { clientPreparationScope } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { validateAnnualReference } from './annual-engagement-preparation.js';

/**
 * Reviewed engagement creation for the ported UI (source EngagementCreationWorkspace).
 *
 * The actor reads a review basis for the client, previews the exact service, profile and period,
 * then confirms it. Confirmation creates one blocked draft engagement and an immutable receipt
 * keyed by the actor's request, so a retry or a lost response recovers the same outcome.
 *
 * Authority is the client preparation scope: a current client-wide or firm-wide engagement
 * preparation grant and a membership on the client whose role permits it (the source's Partner,
 * Manager or Relationship Manager client role). Creation adds no membership and no grant, as in
 * the source; reading or staffing the new engagement keeps its own authority (docs/parity C07).
 *
 * Annual preparation from a source engagement (the source's AnnualEngagementPreparationWorkspace,
 * `annual-engagement-preparation.ts`) uses the same preview and execute: annual fields must still match
 * the suggestion for their source engagement, which execute locks while creating (D-P49).
 */
export type EngagementCreationFields = {
  serviceRoute: string; serviceProfile: string; periodStart: string; periodEnd: string;
  annualSourceEngagementId?: string; annualTemplateRevisionId?: string;
};
export type EngagementCreationState = { clientId: string; clientName: string; clientGeneration: string; reviewBasis: string };
export type EngagementCreationPreview = {
  clientId: string; requestId: string; reviewBasis: string; requestHash: string;
  fields: EngagementCreationFields; existingEngagementId: string | null;
};
export type EngagementCreationReceipt = {
  id: string; clientId: string; engagementId: string; actorId: string; requestId: string; requestHash: string;
  reviewBasis: string; clientGeneration: string; engagementGeneration: string; fields: EngagementCreationFields; createdAt: string;
};
export type EngagementCreationLookup = { found: boolean; receipt: EngagementCreationReceipt | null };

const UNAVAILABLE = 'This engagement creation workspace is unavailable.';
export const PERIOD_OVERLAP_MESSAGE = 'An engagement for this client and service overlaps the requested period. Inspect the existing engagement and resolve any amendment explicitly before creating another.';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const HASH = /^[0-9a-f]{64}$/;
/** .NET char.IsControl: C0, DEL and C1. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const FIELD_KEYS = new Set(['serviceRoute', 'serviceProfile', 'periodStart', 'periodEnd', 'annualSourceEngagementId', 'annualTemplateRevisionId']);

const unavailable = () => new UiError(403, 'scope.denied', UNAVAILABLE);
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

/** DateOnly.TryParseExact(value, "yyyy-MM-dd"): a real calendar day from year 1. */
function exactDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, dayOfMonth] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || dayOfMonth < 1) return false;
  return dayOfMonth <= daysInMonth(year, month);
}
function daysInMonth(year: number, month: number) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
}

const identity = (value: unknown) =>
  typeof value === 'string' && GUID.test(value) && value !== EMPTY_GUID ? value.toLowerCase() : null;

/** Source Canonical: trimmed route 2..50, profile 1..100, an ordered exact period; null when invalid. */
export function canonicalFields(raw: unknown): EngagementCreationFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => !FIELD_KEYS.has(key))) return null;
  const { serviceRoute, serviceProfile, periodStart, periodEnd } = input;
  if (typeof serviceRoute !== 'string' || typeof serviceProfile !== 'string' || typeof periodStart !== 'string' || typeof periodEnd !== 'string') return null;
  const route = trim(serviceRoute), profile = trim(serviceProfile), start = trim(periodStart), end = trim(periodEnd);
  if (route.length < 2 || route.length > 50 || profile.length < 1 || profile.length > 100 || CONTROL.test(route) || CONTROL.test(profile)) return null;
  if (!exactDate(start) || !exactDate(end) || start > end) return null;
  const source = input['annualSourceEngagementId'] ?? null, template = input['annualTemplateRevisionId'] ?? null;
  const sourceId = source === null ? null : identity(source), templateId = template === null ? null : identity(template);
  if ((source !== null && !sourceId) || (template !== null && !templateId) || (templateId && !sourceId)) return null;
  return {
    serviceRoute: route, serviceProfile: profile, periodStart: start, periodEnd: end,
    ...(sourceId ? { annualSourceEngagementId: sourceId } : {}),
    ...(templateId ? { annualTemplateRevisionId: templateId } : {}),
  };
}

type CreationRequest = { requestId: string; reviewBasis: string; fields: EngagementCreationFields; reviewed: boolean; expectedRequestHash: string | null };

function parseRequest(raw: unknown, message: string): CreationRequest {
  const invalid = () => new UiError(400, 'request.invalid', message);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const input = raw as Record<string, unknown>;
  const requestId = identity(input['requestId']);
  const fields = canonicalFields(input['fields']);
  const reviewed = input['reviewed'] ?? false, expected = input['expectedRequestHash'] ?? null;
  if (!requestId || typeof input['reviewBasis'] !== 'string' || !HASH.test(input['reviewBasis']) || !fields) throw invalid();
  if (typeof reviewed !== 'boolean' || (expected !== null && typeof expected !== 'string')) throw invalid();
  return { requestId, reviewBasis: input['reviewBasis'], fields, reviewed, expectedRequestHash: expected as string | null };
}

const requestHash = (actor: StaffSessionActor, clientId: string, request: CreationRequest) => sha256({
  firmId: actor.firmId, userId: actor.userId, generation: actor.generation, clientId,
  requestId: request.requestId, action: 'BLOCKED_ENGAGEMENT_CREATION', fields: request.fields,
});

async function authorized(actor: StaffSessionActor, clientId: string) {
  const scope = await clientPreparationScope(actor);
  return !!scope?.clientIds.has(clientId);
}

type Reader = Parameters<typeof validateAnnualReference>[0];
const day = (value: string) => new Date(`${value}T00:00:00Z`);

async function readState(reader: Reader, actor: StaffSessionActor, clientId: string): Promise<EngagementCreationState | null> {
  const client = await reader.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { name: true, inputGeneration: true } });
  if (!client) return null;
  const clientGeneration = client.inputGeneration.toString();
  const reviewBasis = sha256({ firmId: actor.firmId, userId: actor.userId, generation: actor.generation, clientId, name: client.name, clientGeneration });
  return { clientId, clientName: client.name, clientGeneration, reviewBasis };
}

export async function engagementCreationState(actor: StaffSessionActor, clientId: string): Promise<EngagementCreationState> {
  if (!(await authorized(actor, clientId))) throw unavailable();
  const state = await readState(db, actor, clientId);
  if (!state || !(await authorized(actor, clientId))) throw unavailable();
  return state;
}

async function previewWith(reader: Reader, actor: StaffSessionActor, clientId: string, request: CreationRequest): Promise<EngagementCreationPreview> {
  const state = await readState(reader, actor, clientId);
  if (!state || !(await authorized(actor, clientId))) throw unavailable();
  if (state.reviewBasis !== request.reviewBasis) throw new UiError(409, 'generation.stale', 'Client context changed. Refresh and review again.');
  await validateAnnualReference(reader, actor, clientId, request.fields, false);
  const { serviceRoute, periodStart, periodEnd } = request.fields;
  const existing = await reader.engagement.findFirst({
    where: { firmId: actor.firmId, clientId, serviceRoute, periodStart: day(periodStart), periodEnd: day(periodEnd) },
    select: { id: true }, orderBy: { createdAt: 'asc' },
  });
  const overlap = !existing && await reader.engagement.findFirst({
    where: { firmId: actor.firmId, clientId, serviceRoute, periodStart: { lte: day(periodEnd) }, periodEnd: { gte: day(periodStart) } },
    select: { id: true },
  });
  if (!(await authorized(actor, clientId))) throw unavailable();
  if (overlap) throw new UiError(409, 'engagement.period-overlap', PERIOD_OVERLAP_MESSAGE);
  return {
    clientId, requestId: request.requestId, reviewBasis: request.reviewBasis, requestHash: requestHash(actor, clientId, request),
    fields: request.fields, existingEngagementId: existing?.id ?? null,
  };
}

export async function previewEngagementCreation(actor: StaffSessionActor, clientId: string, body: unknown): Promise<EngagementCreationPreview> {
  const request = parseRequest(body, 'Enter a service route, profile and valid period before review.');
  if (!(await authorized(actor, clientId))) throw unavailable();
  return previewWith(db, actor, clientId, request);
}

type ReceiptRow = {
  id: string; clientId: string; engagementId: string; actorId: string; requestId: string; requestHash: string; reviewBasis: string;
  clientGeneration: bigint; engagementGeneration: bigint; fields: unknown; createdAt: Date;
};
const receiptOf = (row: ReceiptRow): EngagementCreationReceipt => ({
  id: row.id, clientId: row.clientId, engagementId: row.engagementId, actorId: row.actorId, requestId: row.requestId,
  requestHash: row.requestHash, reviewBasis: row.reviewBasis, clientGeneration: row.clientGeneration.toString(),
  engagementGeneration: row.engagementGeneration.toString(), fields: row.fields as EngagementCreationFields, createdAt: row.createdAt.toISOString(),
});

type Writer = Prisma.TransactionClient;

/** Creates the blocked draft engagement, its directory, its creation receipt and the audit event. */
async function writeEngagement(tx: Writer, actor: StaffSessionActor, clientId: string, clientGeneration: bigint,
  request: { requestId: string; reviewBasis: string; fields: EngagementCreationFields; expectedRequestHash: string | null }, reviewed: boolean) {
  const { serviceRoute, serviceProfile, periodStart, periodEnd } = request.fields;
  const engagement = await tx.engagement.create({
    data: {
      firmId: actor.firmId, clientId, serviceRoute, serviceProfileId: serviceProfile,
      periodStart: day(periodStart), periodEnd: day(periodEnd),
      name: `${serviceRoute} ${periodStart} to ${periodEnd}`, period: `${periodStart} to ${periodEnd}`, currency: 'QAR',
    },
  });
  await provisionAcceptedDirectory(tx, actor.userId, engagement, clientGeneration);
  const row = await tx.engagementCreation.create({
    data: {
      firmId: actor.firmId, clientId, engagementId: engagement.id, actorId: actor.userId, actorGeneration: actor.generation,
      requestId: request.requestId, requestHash: request.expectedRequestHash!, reviewBasis: request.reviewBasis,
      clientGeneration: clientGeneration, engagementGeneration: BigInt(engagement.version),
      fields: request.fields, createdAt: engagement.createdAt,
    },
  });
  await tx.auditEvent.create({
    data: {
      engagementId: engagement.id, actorId: actor.userId, action: 'ENGAGEMENT_CREATED',
      resourceType: 'Engagement', resourceId: engagement.id, resourceVersion: engagement.version, correlationId: request.requestId,
      payload: { clientId, serviceRoute, serviceProfile, periodStart, periodEnd, receiptId: row.id, professionalWorkBlocked: true, ...(reviewed ? {} : { reviewed: false }) },
    },
  });
  return row;
}

export async function executeEngagementCreation(actor: StaffSessionActor, clientId: string, body: unknown): Promise<EngagementCreationReceipt> {
  const request = parseRequest(body, 'Preview and explicitly confirm the exact blocked engagement intent.');
  if (!request.reviewed || !request.expectedRequestHash || !HASH.test(request.expectedRequestHash) ||
    request.expectedRequestHash !== requestHash(actor, clientId, request)) {
    throw new UiError(400, 'request.invalid', 'Preview and explicitly confirm the exact blocked engagement intent.');
  }
  if (!(await authorized(actor, clientId))) throw unavailable();
  return db.$transaction(async tx => {
    // Serialize creation per client, as the source locks the client safety state.
    const guard = await tx.$queryRaw<{ inputGeneration: bigint }[]>`SELECT "inputGeneration" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!guard.length) throw unavailable();
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR SHARE`;
    if (!(await authorized(actor, clientId))) throw unavailable();
    const prior = await tx.engagementCreation.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId: request.requestId } } });
    if (prior) {
      if (prior.clientId !== clientId || prior.requestHash !== request.expectedRequestHash) {
        throw new UiError(409, 'idempotency.conflict', 'A changed engagement intent cannot reuse this request.');
      }
      return receiptOf(prior);
    }
    await validateAnnualReference(tx, actor, clientId, request.fields, true);
    const preview = await previewWith(tx, actor, clientId, request);
    if (preview.existingEngagementId) {
      throw new UiError(409, 'engagement.conflict', 'A matching service-period engagement already exists. Inspect it before continuing.');
    }
    const row = await writeEngagement(tx, actor, clientId, guard[0]!.inputGeneration, request, true);
    if (!(await authorized(actor, clientId))) throw unavailable();
    return receiptOf(row);
  });
}

export async function lookupEngagementCreation(actor: StaffSessionActor, clientId: string, requestIdRaw: string, hash: unknown): Promise<EngagementCreationLookup> {
  const requestId = identity(requestIdRaw);
  if (!requestId || typeof hash !== 'string' || !HASH.test(hash) || !(await authorized(actor, clientId))) throw unavailable();
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { id: true } });
  if (!client) throw unavailable();
  const row = await db.engagementCreation.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } } });
  if (row && (row.clientId !== clientId || row.requestHash !== hash)) {
    throw new UiError(409, 'idempotency.conflict', 'This reference belongs to a different engagement intent.');
  }
  if (!(await authorized(actor, clientId))) throw unavailable();
  return { found: !!row, receipt: row ? receiptOf(row) : null };
}

/**
 * The source's plain creation route (POST /api/ui/clients/{id}/engagements, EngagementLifecycleService
 * CreateDraftAsync): no preview, and a repeat of the same service and period answers the engagement
 * that already holds it, while a different service profile for it is refused. It keeps the reviewed
 * path's authority, client lock, overlap refusal and blocked draft, and records its own receipt
 * under a fresh request. Refusals carry only a code; scope.denied answers 403 and every other refusal
 * 400, as the source's route does. Control characters are refused here as on the reviewed path (D-P54).
 */
export function directEngagementFields(body: unknown): EngagementCreationFields {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new UiError(400, 'request.invalid');
  const input = new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
  const text = (name: string) => {
    const value = input.get(name);
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') throw new UiError(400, 'request.invalid');
    return value;
  };
  const fields = canonicalFields({
    serviceRoute: text('serviceroute'), serviceProfile: text('serviceprofile'), periodStart: text('periodstart'), periodEnd: text('periodend'),
  });
  if (!fields) throw new UiError(400, 'engagement.invalid');
  return fields;
}

export async function createEngagementDirect(actor: StaffSessionActor, clientId: string, body: unknown): Promise<{ id: string }> {
  const fields = directEngagementFields(body);
  const refused = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
  if (!(await authorized(actor, clientId))) throw refused('scope.denied');
  try {
    return await db.$transaction(async tx => {
      const guard = await tx.$queryRaw<{ inputGeneration: bigint }[]>`SELECT "inputGeneration" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
      if (!guard.length) throw refused('gate.blocked');
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR SHARE`;
      if (!(await authorized(actor, clientId))) throw refused('scope.denied');
      const { serviceRoute, serviceProfile, periodStart, periodEnd } = fields;
      const existing = await tx.engagement.findFirst({
        where: { firmId: actor.firmId, clientId, serviceRoute, periodStart: day(periodStart), periodEnd: day(periodEnd) },
        select: { id: true, serviceProfileId: true }, orderBy: { createdAt: 'asc' },
      });
      if (existing) {
        if (!(await authorized(actor, clientId))) throw refused('scope.denied');
        if (existing.serviceProfileId !== serviceProfile) throw refused('engagement.conflict');
        return { id: existing.id };
      }
      const overlap = await tx.engagement.findFirst({
        where: { firmId: actor.firmId, clientId, serviceRoute, periodStart: { lte: day(periodEnd) }, periodEnd: { gte: day(periodStart) } },
        select: { id: true },
      });
      if (overlap) throw refused('engagement.period-overlap');
      const state = await readState(tx, actor, clientId);
      if (!state) throw refused('scope.denied');
      const request = { requestId: randomUUID(), reviewBasis: state.reviewBasis, fields, reviewed: true, expectedRequestHash: null as string | null };
      request.expectedRequestHash = requestHash(actor, clientId, request);
      const row = await writeEngagement(tx, actor, clientId, guard[0]!.inputGeneration, request, false);
      if (!(await authorized(actor, clientId))) throw refused('scope.denied');
      return { id: row.engagementId };
    });
  } catch (error) {
    if (error instanceof UiError && error.getStatus() !== 403) throw refused((error.getResponse() as { code: string }).code);
    throw error;
  }
}

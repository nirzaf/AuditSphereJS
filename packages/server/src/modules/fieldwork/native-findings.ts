import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativeAuditFindingAmendment as Amendment } from '../../generated/prisma/client.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionAuthority, completionRead, completionWrite, conflict, denied, stale,
  type CompletionActor as Actor, type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';

const invalid = () => new UiError(400, 'request.invalid');
const changed = () => new UiError(409, 'revision.stale', 'Refresh the finding and review its current revision.');
const id = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i).toLowerCase()
  .refine(s => s !== '00000000-0000-0000-0000-000000000000');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.string().regex(/^[1-9]\d{0,18}$/).refine(s => BigInt(s) < 9223372036854775807n);
const text = (n: number) => z.string().max(n).refine(s => !/\p{Cs}/u.test(s) &&
  Array.from(s).every(c => c === '\t' || c === '\n' || c === '\r' || !/\p{Cc}/u.test(c))).pipe(z.string().trim().min(1));
const create = z.strictObject({
  findingType: text(100), impactDescription: text(20000),
  monetaryAmount: z.string().regex(/^(0|[1-9]\d{0,12})(\.\d{1,6})?$/).nullish(),
});
const fields = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('RECORD_RESPONSE'),
    response: z.strictObject({ managementResponse: text(20000), corrected: z.boolean() }), designation: z.null() }),
  z.strictObject({ action: z.literal('DESIGNATE_MANAGEMENT_LETTER'),
    response: z.null(), designation: z.strictObject({ recommendation: text(2000) }) }),
  z.strictObject({ action: z.literal('UNDESIGNATE_MANAGEMENT_LETTER'), response: z.null(), designation: z.null() }),
]);
const command = z.strictObject({
  requestId: id, expectedRevision: revision, reviewBasis: digest, fields,
  expectedRequestHash: digest.nullish(), reviewed: z.boolean().optional(),
});
const snapshot = z.strictObject({
  findingId: id, clientId: id, engagementId: id, revision: z.string().regex(/^[1-9]\d{0,18}$/), createdByUserId: id,
  findingType: text(100), impactDescription: text(20000), monetaryAmount: z.string().regex(/^\d{1,13}\.\d{6}$/).nullable(),
  corrected: z.boolean(), managementResponse: text(20000).nullable(), status: z.enum(['OPEN', 'EVALUATED', 'CORRECTED']),
  letterDesignatedAt: z.iso.datetime().nullable(), letterDesignatedByUserId: id.nullable(),
  letterRecommendation: text(2000).nullable(), createdAt: z.iso.datetime(),
});
const blockers = z.array(z.string().min(1).max(4000)).max(100);
const stateShape = z.strictObject({
  finding: snapshot, reviewBasis: digest, canRecordResponse: z.boolean(), canDesignate: z.boolean(),
  responseBlockers: blockers, designationBlockers: blockers,
});
const previewShape = z.strictObject({
  requestId: id, requestHash: digest, expectedRevision: revision, reviewBasis: digest, canonicalInput: fields,
  before: snapshot, nextRevision: z.string(), canProceed: z.boolean(), blockers, summary: text(20000),
});
type Request = z.infer<typeof command>;
type State = z.infer<typeof stateShape>;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const data = schema.safeParse(input);
  if (!data.success) throw invalid();
  return data.data;
}

export async function findingEngagement(actor: Actor, key: string) {
  const findingId = parse(id, key);
  if (!actor.staff) throw denied();
  const record = await db.nativeAuditFinding.findFirst({
    where: { id: findingId, firmId: actor.firmId,
      engagement: { memberships: { some: { userId: actor.userId } } } },
    select: { engagementId: true },
  });
  if (!record) throw denied();
  return { findingId, engagementId: record.engagementId };
}

async function permission(tx: Tx, actor: Actor, context: Context, action: string) {
  const respond = action === 'RECORD_RESPONSE';
  if (!context.prepare || (!respond && context.staffRole !== 'APPROVER') ||
      !await planningCapability(tx, actor.userId, respond ? 'NATIVE_FINDING_RESPOND' : 'NATIVE_FINDING_DESIGNATE', context.scope))
    throw denied();
}

export async function createFinding(actor: Actor, engagement: string, input: unknown) {
  const data = parse(create, input);
  return completionWrite(actor, parse(id, engagement), async (tx, context) => {
    await permission(tx, actor, context, 'RECORD_RESPONSE');
    if (context.obstacle) throw blocked(context.obstacle);
    if (await tx.nativeAuditFinding.count({ where: context.scope }) >= 2000) throw blocked('This register is full.');
    const row = await tx.nativeAuditFinding.create({
      data: { id: randomUUID(), ...pins(actor, context), findingType: data.findingType, impactDescription: data.impactDescription,
        monetaryAmount: data.monetaryAmount ?? null },
      select: { id: true, findingType: true },
    });
    return { findingId: row.id, findingType: row.findingType, corrected: false, status: 'OPEN' };
  });
}

function pins(actor: Actor, context: Context) {
  return { ...context.scope, activationId: context.activationId, inputGeneration: context.inputGeneration,
    engagementVersion: context.engagementVersion, actorId: actor.userId, actorEpoch: BigInt(actor.generation) };
}

// Reads bind the stored audit scope, current staff epoch and commercial eligibility.
// The database computes the same canonical state and digest for preview and INSERT.
async function current(tx: Tx, actor: Actor, context: Context, finding: string): Promise<State> {
  const { firmId, clientId, engagementId } = context.scope;
  const [result] = await tx.$queryRaw<{ state: unknown }[]>`
    SELECT public.native_audit_finding_state(${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid,
      ${finding}::uuid, ${actor.userId}::uuid, ${BigInt(actor.generation)}::bigint) AS state`;
  const value = stateShape.parse(result?.state);
  const saved = value.finding;
  if (saved.findingId !== finding || saved.engagementId !== engagementId || saved.clientId !== clientId) throw denied();
  if (!context.obstacle) return value;
  return { ...value, canRecordResponse: false, canDesignate: false,
    responseBlockers: [...value.responseBlockers, context.obstacle],
    designationBlockers: [...value.designationBlockers, context.obstacle] };
}

async function readCurrent<T>(actor: Actor, key: string,
  reader: (tx: Tx, context: Context, state: State) => Promise<T>) {
  const { findingId, engagementId } = await findingEngagement(actor, key);
  const result = await completionRead(actor, engagementId, async (tx, context) => {
    const state = await current(tx, actor, context, findingId);
    return { basis: context.basis, state, data: await reader(tx, context, state) };
  });
  await db.$transaction(async tx => {
    const context = await completionAuthority(tx, actor, engagementId);
    if (result.basis !== context.basis || !isDeepStrictEqual(result.state, await current(tx, actor, context, findingId)))
      throw changed();
  }, { isolationLevel: 'RepeatableRead' });
  return result.data;
}

export async function findingState(actor: Actor, key: string, query: unknown) {
  parse(z.strictObject({}), query);
  return readCurrent(actor, key, async (_tx, _context, state) => state);
}

export async function findingDetail(actor: Actor, key: string, query: unknown) {
  parse(z.strictObject({}), query);
  return readCurrent(actor, key, async (_tx, context, { finding: f, canRecordResponse, canDesignate }) => ({
    nativeManualFindings: true, id: f.findingId, engagementId: f.engagementId, findingType: f.findingType,
    impactDescription: f.impactDescription, monetaryAmount: f.monetaryAmount, corrected: f.corrected,
    managementResponse: f.managementResponse, status: f.status, createdAt: f.createdAt,
    professionalWorkBlocked: context.obstacle !== null, letterDesignatedAt: f.letterDesignatedAt,
    letterRecommendation: f.letterRecommendation, revision: f.revision, canRecordResponse, canDesignate,
  }));
}

async function preview(tx: Tx, actor: Actor, context: Context, state: State, request: Request) {
  if (state.finding.revision !== request.expectedRevision || state.reviewBasis !== request.reviewBasis) throw changed();
  const { firmId, clientId, engagementId } = context.scope;
  const [result] = await tx.$queryRaw<{ value: unknown }[]>`
    SELECT public.native_audit_finding_preview(${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid,
      ${state.finding.findingId}::uuid, ${actor.userId}::uuid, ${BigInt(actor.generation)}::bigint,
      ${request.requestId}::uuid, ${BigInt(request.expectedRevision)}::bigint, ${request.reviewBasis}::text,
      ${JSON.stringify(request.fields)}::jsonb) AS value`;
  const value = previewShape.parse(result?.value);
  if (value.requestId !== request.requestId || value.reviewBasis !== state.reviewBasis ||
      !isDeepStrictEqual(value.before, state.finding) || !isDeepStrictEqual(value.canonicalInput, request.fields)) throw changed();
  if (context.obstacle) return { ...value, canProceed: false, blockers: [...value.blockers, context.obstacle] };
  return value;
}

export async function previewFinding(actor: Actor, key: string, body: unknown) {
  const request = parse(command, body);
  if (request.reviewed || request.expectedRequestHash != null) throw invalid();
  return readCurrent(actor, key, (tx, context, state) => preview(tx, actor, context, state, request));
}

// Retain the original preview and snapshots for the exact actor, not a regenerated
// preview which could silently bind a different authority or a later revision.
function receipt(row: Amendment) {
  const actorEpoch = row.actorEpoch.toString(), createdAt = row.createdAt.toISOString();
  const before = snapshot.parse(row.before), after = snapshot.parse(row.after);
  const reviewed = previewShape.parse(row.preview);
  if (!row.reviewed || !reviewed.canProceed || reviewed.requestId !== row.requestId ||
      reviewed.requestHash !== row.requestHash || reviewed.reviewBasis !== row.reviewBasis ||
      reviewed.canonicalInput.action !== row.action || !isDeepStrictEqual(reviewed.canonicalInput, row.fields) ||
      !isDeepStrictEqual(before, reviewed.before) || row.findingId !== after.findingId ||
      reviewed.nextRevision !== after.revision || after.revision !== row.resultRevision.toString()) throw blocked();
  return { id: row.id, findingId: row.findingId, actorId: row.actorId, actorEpoch, requestId: row.requestId,
    requestHash: row.requestHash, reviewBasis: row.reviewBasis, action: row.action, createdAt, preview: reviewed,
    amendment: { id: row.amendmentId, actorId: row.actorId, actorEpoch, action: row.action, createdAt, before, after } };
}

async function retained(tx: Tx, actor: Actor, context: Context, findingId: string, requestId: string, hash: string) {
  const row = await tx.nativeAuditFindingAmendment.findUnique({
    where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } },
  });
  if (!row) return null;
  if (row.actorEpoch !== BigInt(actor.generation)) throw stale();
  if (row.findingId !== findingId || row.requestHash !== hash || row.engagementId !== context.scope.engagementId ||
      row.clientId !== context.scope.clientId) throw conflict();
  await permission(tx, actor, context, row.action);
  return row;
}

export async function findingLookup(actor: Actor, key: string, requestId: string, query: unknown) {
  const { requestHash } = parse(z.strictObject({ requestHash: digest }), query);
  const request = parse(id, requestId);
  return readCurrent(actor, key, async (tx, context, state) => {
    const row = await retained(tx, actor, context, state.finding.findingId, request, requestHash);
    return { found: !!row, receipt: row ? receipt(row) : null };
  });
}

export async function applyFinding(actor: Actor, key: string, body: unknown) {
  const request = parse(command, body);
  const { expectedRequestHash, requestId, expectedRevision, reviewBasis, fields } = request;
  if (!request.reviewed || !expectedRequestHash) throw invalid();
  const { findingId, engagementId } = await findingEngagement(actor, key);
  return completionWrite(actor, engagementId, async (tx, context) => {
    await permission(tx, actor, context, fields.action);
    const existing = await retained(tx, actor, context, findingId, requestId, expectedRequestHash);
    if (existing) {
      if (existing.expectedRevision !== BigInt(expectedRevision) || existing.reviewBasis !== reviewBasis ||
          !isDeepStrictEqual(fields, existing.fields)) throw conflict();
      return receipt(existing);
    }
    if (context.obstacle) throw blocked(context.obstacle);
    const state = await current(tx, actor, context, findingId);
    const approved = await preview(tx, actor, context, state, request);
    if (approved.requestHash !== expectedRequestHash) throw changed();
    if (!approved.canProceed) throw blocked();
    const row = await tx.nativeAuditFindingAmendment.create({ data: {
      ...pins(actor, context), id: randomUUID(), findingId, requestId, expectedRevision: BigInt(expectedRevision),
      action: fields.action, reviewed: true, fields, requestHash: expectedRequestHash, reviewBasis,
    } });
    return receipt(row);
  });
}

export async function planningFindings(tx: Tx, actor: Actor, scope: Scope) {
  const unavailable = { findings: [], nativeManualFindings: false, canCreateFinding: false };
  // A legacy planning seat is not an activated FSA. Keep its original limited
  // planning projection, without granting access to this register.
  if (!await tx.engagementActivation.findFirst({ where: scope, select: { id: true } })) return unavailable;
  let context: Context;
  try { context = await completionAuthority(tx, actor, scope.engagementId); }
  catch (error) {
    if (error instanceof UiError && [403,409].includes(error.getStatus())) return unavailable;
    throw error;
  }
  if (context.scope.clientId !== scope.clientId) throw denied();
  const findings = await tx.$queryRaw<{ id: string; findingType: string; monetaryAmount: string | null; status: string }[]>`
    SELECT f.id, f."findingType", trunc(f."monetaryAmount", 6)::text AS "monetaryAmount",
      coalesce((SELECT a."after"->>'status' FROM "NativeAuditFindingAmendment" a
        WHERE (a."firmId", a."clientId", a."engagementId", a."findingId", a."activationId") =
          (f."firmId", f."clientId", f."engagementId", f.id, f."activationId")
        ORDER BY a."resultRevision" DESC LIMIT 1), 'OPEN') AS status
    FROM "NativeAuditFinding" f WHERE (f."firmId", f."clientId", f."engagementId", f."activationId") =
      (${scope.firmId}::uuid, ${scope.clientId}::uuid, ${scope.engagementId}::uuid, ${context.activationId}::uuid)
    ORDER BY f."createdAt" DESC, f.id LIMIT 2001`;
  if (findings.length > 2000) throw blocked('This finding register exceeds the interactive limit.');
  const canCreateFinding = context.prepare && !context.obstacle && findings.length < 2000 &&
    await planningCapability(tx, actor.userId, 'NATIVE_FINDING_RESPOND', scope);
  return { findings, nativeManualFindings: true, canCreateFinding };
}

const directPins = { requestId: id, expectedRevision: revision, reviewBasis: digest,
  expectedRequestHash: digest, reviewed: z.literal(true) };
const directResponse = fields.options[0].shape.response.extend(directPins);
const directDesignation = z.discriminatedUnion('designated', [
  fields.options[1].shape.designation.extend({ ...directPins, designated: z.literal(true) }),
  z.strictObject({ ...directPins, designated: z.literal(false), recommendation: z.null() }),
]);

// Preserve the old result projection only. Both transports use the exact
// previewed command, authorization, immutable receipt and conflict checks.
export async function reviewedFindingResponse(actor: Actor, key: string, body: unknown, query: unknown) {
  parse(z.strictObject({}), query);
  const { managementResponse, corrected, ...pins } = parse(directResponse, body);
  const { amendment: { after } } = await applyFinding(actor, key, { ...pins, fields: {
    action: 'RECORD_RESPONSE', response: { managementResponse, corrected }, designation: null } });
  return { value: { findingId: after.findingId, status: after.status, corrected: after.corrected, nativeReviewedCommandOnly: true } };
}

export async function reviewedLetterDesignation(actor: Actor, key: string, body: unknown, query: unknown) {
  parse(z.strictObject({}), query);
  const { designated, recommendation, ...pins } = parse(directDesignation, body);
  const { amendment: { after } } = await applyFinding(actor, key, { ...pins, fields: {
    action: designated ? 'DESIGNATE_MANAGEMENT_LETTER' : 'UNDESIGNATE_MANAGEMENT_LETTER',
    response: null, designation: designated ? { recommendation } : null } });
  return { value: { findingId: after.findingId, designated: after.letterDesignatedAt !== null,
    designatedAt: after.letterDesignatedAt, recommendation: after.letterRecommendation, nativeReviewedCommandOnly: true } };
}

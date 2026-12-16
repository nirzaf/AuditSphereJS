import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { changeClientChart, clientChartAuthorized } from './client-chart.js';
import {
  buildDimensionSchemaSnapshot, DIMENSION_SCHEMA_DIGEST_VERSION, DIMENSION_SCHEMA_TYPES, generatedId,
  rehydrateDimensionSchema, upperOrdinal, type DimensionSchemaDraftDto, type DimensionSchemaRevision,
} from './client-schema-revision.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Scope = { firmId: string; clientId: string };
const denied = () => new UiError(403, 'scope.denied', 'Dimension schema unavailable.');
const invalid = () => new UiError(400, 'request.invalid', 'Choose valid definitions and exact dates.');
const stale = () => new UiError(400, 'revision.stale', 'The selected dimension revision changed.');
const changed = () => new UiError(409, 'generation.stale', 'The reviewed dimension content changed.');
const protectedState = () => new UiError(400, 'protected-state.denied', 'This revision is not in the required state.');
const corrupt = () => new UiError(400, 'gate.blocked', 'The stored dimension schema failed its integrity check.');
const mapping = (reason?: string) => new UiError(400, 'mapping.invalid', reason ?? 'Check the definitions and their exact member identities.');
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const guid = z.guid().toLowerCase().refine(id => id !== '00000000-0000-0000-0000-000000000000');
const text = z.string().refine(s => !s.includes('\0') && !/\p{Cs}/u.test(s));
const iso = z.iso.date().refine(s => !s.startsWith('0000'));
const value = z.strictObject({ code: text, name: text, active: z.boolean(), effectiveFrom: iso,
  effectiveTo: z.union([iso, z.string().trim().length(0).transform(() => null)]).nullish().transform(d => d ?? null),
  valueId: guid.nullish() });
const definition = z.strictObject({ dimensionType: text, code: text, name: text, required: z.boolean(),
  values: z.array(value), definitionId: guid.nullish() });
const draft = z.strictObject({ baseRevisionRef: guid.nullish().transform(id => id ?? null),
  draftRevisionRef: guid.nullish(), definitions: z.array(definition).min(1).max(DIMENSION_SCHEMA_TYPES.length),
  expectedCanonicalDigest: digest.nullish(), impactAcknowledged: z.boolean().default(false) });
function input(clientId: string, body: unknown): DimensionSchemaDraftDto {
  const parsed = draft.safeParse(body);
  if (!parsed.success) throw invalid();
  return { clientId, ...parsed.data };
}

const isoDay = (value: Date) => value.toISOString().slice(0, 10);
const midnight = (day: string) => new Date(day + 'T00:00:00Z');
const currentRevision = (tx: Tx, scope: Scope, id: string) => tx.clientDimensionRevision.findFirst({
  where: { ...scope, id }, include: { definitions: { include: { values: true } } },
});
type Persisted = NonNullable<Awaited<ReturnType<typeof currentRevision>>>;

async function load(tx: Tx, scope: Scope, id: string, lock = false) {
  if (lock) await tx.$queryRaw`SELECT id FROM "ClientDimensionRevision"
    WHERE id = ${id}::uuid AND "firmId" = ${scope.firmId}::uuid AND "clientId" = ${scope.clientId}::uuid FOR UPDATE`;
  const revision = await currentRevision(tx, scope, id);
  if (!revision) throw denied();
  return revision;
}

function verified(row: Persisted) {
  const built = rehydrateDimensionSchema({ ...row, definitions: row.definitions.map(d => {
    if (upperOrdinal(d.code) !== d.codeKey) throw corrupt();
    return { ...d, values: d.values.map(v => {
      if (upperOrdinal(v.code) !== v.codeKey) throw corrupt();
      return { ...v, effectiveFrom: isoDay(v.effectiveFrom), effectiveTo: v.effectiveTo && isoDay(v.effectiveTo) };
    }) };
  }) });
  if (!built.value) throw corrupt();
  return built.value;
}

async function publishedBase(tx: Tx, scope: Scope, id: string | null) {
  if (!id) return null;
  const row = await load(tx, scope, id);
  if (row.status !== 'APPROVED') throw stale();
  return verified(row);
}

function receipt(snapshot: DimensionSchemaRevision) {
  return { draftRevisionRef: snapshot.revisionId, schemaId: snapshot.schemaId, revision: Number(snapshot.revision),
    canonicalDigestVersion: DIMENSION_SCHEMA_DIGEST_VERSION, canonicalDigest: snapshot.canonicalDigest,
    definitions: snapshot.definitions.map(d => ({ dimensionType: d.dimensionType, code: d.code, name: d.name,
      required: d.isRequired, definitionId: d.id, values: d.values.map(v => ({ code: v.code, name: v.name,
        effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo, active: v.isActive, valueId: v.id })) })) };
}

async function replaceMembers(tx: Tx, snapshot: DimensionSchemaRevision, editVersion: number, editorId: string) {
  const owner = { firmId: snapshot.firmId, clientId: snapshot.clientId, schemaRevisionId: snapshot.revisionId };
  if (editVersion > 1) {
    await tx.clientDimensionValue.deleteMany({ where: owner });
    await tx.clientDimensionDefinition.deleteMany({ where: owner });
  }
  await tx.clientDimensionDefinition.createMany({ data: snapshot.definitions.map(d => ({
    ...owner, id: d.id, dimensionType: d.dimensionType, code: d.code, codeKey: upperOrdinal(d.code), name: d.name,
    isRequired: d.isRequired,
  })) });
  const members = snapshot.definitions.flatMap(d => d.values.map(v => ({
    ...owner, definitionId: d.id, id: v.id, code: v.code, codeKey: upperOrdinal(v.code), name: v.name, isActive: v.isActive,
    effectiveFrom: midnight(v.effectiveFrom), effectiveTo: v.effectiveTo ? midnight(v.effectiveTo) : null,
  })));
  if (members.length) await tx.clientDimensionValue.createMany({ data: members });
  // Recording the edit seals this version's members. Keep every editor, not only the initial author.
  await tx.clientDimensionEdit.create({ data: { ...owner, editVersion, editorId, recordedAt: new Date(),
    canonicalDigest: snapshot.canonicalDigest } });
}

export async function saveDimensionDraft(actor: Actor, clientId: string, body: unknown) {
  const request = input(clientId, body);
  return changeClientChart(actor, clientId, 'FIELDWORK_WRITE', async (tx, scope) => {
    const row = request.draftRevisionRef ? await load(tx, scope, request.draftRevisionRef, true) : null;
    if (row && row.status !== 'DRAFT') throw protectedState();
    if (row && (row.baseRevisionId !== request.baseRevisionRef || request.expectedCanonicalDigest !== row.canonicalDigest) ||
        !row && request.expectedCanonicalDigest != null) throw stale();
    const editable = row && verified(row);
    const prior = await publishedBase(tx, scope, request.baseRevisionRef);
    const revision = row?.revision ?? (prior?.revision ?? 0n) + 1n;
    // The source's exact resolve route accepts an Int32 ordinal. Do not mint an unreachable revision.
    if (revision > 2147483647n || row?.editVersion === 2147483647) throw protectedState();
    const latest = await tx.clientDimensionRevision.findFirst({ where: scope, orderBy: { revision: 'desc' },
      select: { id: true, revision: true } });
    if (latest && latest.revision >= revision && latest.id !== row?.id) throw stale();
    const schemaId = row?.schemaId ?? prior?.schemaId ?? generatedId();
    const id = row?.id ?? generatedId();
    const { value: snapshot } = buildDimensionSchemaSnapshot(scope.firmId, request, schemaId, id, revision, prior, editable);
    if (!snapshot) throw mapping();
    const editVersion = (row?.editVersion ?? 0) + 1;
    const data = { canonicalDigest: snapshot.canonicalDigest, editVersion, impactAcknowledged: !!request.impactAcknowledged };
    if (row) {
      const updated = await tx.clientDimensionRevision.updateMany({
        where: { ...scope, id, status: 'DRAFT', editVersion: row.editVersion, canonicalDigest: row.canonicalDigest }, data,
      });
      if (updated.count !== 1) throw stale();
    } else {
      await tx.clientDimensionRevision.create({ data: { ...scope, id, schemaId, revision, ...data,
        baseRevisionId: request.baseRevisionRef, createdByUserId: actor.userId, createdAt: new Date() } });
    }
    await replaceMembers(tx, snapshot, editVersion, actor.userId);
    return { value: receipt(snapshot) };
  });
}

async function independent(tx: Tx, row: Persisted, userId: string) {
  return row.createdByUserId !== userId && !await tx.clientDimensionEdit.findFirst({
    where: { firmId: row.firmId, clientId: row.clientId, schemaRevisionId: row.id, editorId: userId },
    select: { editVersion: true },
  });
}

/** The original UI cannot transfer a reviewed draft between sessions. Only an eligible
 * independent publisher with the exact client, schema, draft and digest can reload it. */
export async function reviewDimensionDraft(actor: Actor, clientId: string, schemaId: string, id: string, expected: unknown) {
  const parsed = digest.safeParse(expected);
  if (!parsed.success) throw invalid();
  const scope = { firmId: actor.firmId, clientId };
  const check = async (tx: Tx) => {
    if (!await clientChartAuthorized(tx, actor, clientId, 'FIELDWORK_FINALIZE') ||
        !await clientChartAuthorized(tx, actor, clientId, 'ENGAGEMENT_READ')) throw denied();
    const row = await load(tx, scope, id);
    if (row.schemaId !== schemaId || !await independent(tx, row, actor.userId)) throw denied();
    if (row.status !== 'DRAFT' || row.canonicalDigest !== parsed.data) throw changed();
    return row;
  };
  const options = { isolationLevel: 'RepeatableRead' as const, timeout: 30_000 };
  const reviewed = await db.$transaction(async tx => {
    const row = await check(tx);
    return { editVersion: row.editVersion, content: { clientId, baseRevisionRef: row.baseRevisionId, ...receipt(verified(row)) } };
  }, options);
  const current = await db.$transaction(check, options);
  if (current.editVersion !== reviewed.editVersion) throw changed();
  return reviewed.content;
}

export async function publishDimensionDraft(actor: Actor, clientId: string, schemaId: string, body: unknown) {
  const request = input(clientId, body);
  const id = request.draftRevisionRef;
  if (!id || !request.expectedCanonicalDigest || !request.impactAcknowledged) throw mapping();
  return changeClientChart(actor, clientId, 'FIELDWORK_FINALIZE', async (tx, scope) => {
    const row = await load(tx, scope, id, true);
    if (row.schemaId !== schemaId) throw denied();
    if (row.status !== 'DRAFT') throw protectedState();
    if (!await independent(tx, row, actor.userId)) throw mapping('Authors and editors cannot publish their own draft.');
    if (row.canonicalDigest !== request.expectedCanonicalDigest) throw changed();
    if (row.baseRevisionId !== request.baseRevisionRef) throw stale();
    const saved = verified(row);
    const prior = await publishedBase(tx, scope, row.baseRevisionId);
    if ((prior && (prior.schemaId !== row.schemaId || prior.revision + 1n !== row.revision)) ||
        (!prior && row.revision !== 1n) ||
        await tx.clientDimensionRevision.findFirst({ where: { ...scope, revision: { gt: row.revision } }, select: { id: true } })) throw stale();
    const rebuilt = buildDimensionSchemaSnapshot(scope.firmId, request, schemaId, id, row.revision, prior, saved);
    if (!rebuilt.value || rebuilt.value.canonicalDigest !== row.canonicalDigest) throw changed();

    const exact = { ...scope, schemaId, id, editVersion: row.editVersion, canonicalDigest: row.canonicalDigest };
    const validated = await tx.clientDimensionRevision.updateMany({
      where: { ...exact, status: 'DRAFT' }, data: { status: 'SUBMITTED', validatedAt: new Date() },
    });
    if (validated.count !== 1) throw stale();
    const published = await tx.clientDimensionRevision.updateMany({
      where: { ...exact, status: 'SUBMITTED' },
      data: { status: 'APPROVED', publishedByUserId: actor.userId, publishedAt: new Date(), impactAcknowledged: true },
    });
    if (published.count !== 1) throw protectedState();
    return { value: { schemaRevisionRef: id, schemaId, revision: Number(row.revision),
      canonicalDigestVersion: row.canonicalDigestVersion, canonicalDigest: row.canonicalDigest, status: 'APPROVED' } };
  });
}

const exactQuery = z.strictObject({ revisionId: guid, canonicalDigestVersion: z.literal('1'), canonicalDigest: digest });
export async function resolveDimensionRevision(actor: Actor, clientId: string, schemaId: string, ordinal: string, query: unknown) {
  const parsed = exactQuery.safeParse(query);
  if (!parsed.success || !/^[0-9]+$/.test(ordinal) || Number(ordinal) < 1 || Number(ordinal) > 2147483647) throw mapping();
  const { revisionId, canonicalDigest } = parsed.data;
  const scope = { firmId: actor.firmId, clientId };
  const reference = await db.$transaction(async tx => {
    if (!await clientChartAuthorized(tx, actor, clientId, 'FIELDWORK_WRITE')) throw denied();
    const row = await load(tx, scope, revisionId);
    if (row.schemaId !== schemaId || row.revision !== BigInt(ordinal)) throw denied();
    if (row.status !== 'APPROVED') throw protectedState();
    if (row.canonicalDigest !== canonicalDigest) throw changed();
    const snapshot = verified(row);
    return { schemaId, revisionId, revision: Number(snapshot.revision), canonicalDigestVersion: row.canonicalDigestVersion,
      canonicalDigest: snapshot.canonicalDigest };
  }, { isolationLevel: 'RepeatableRead' });
  if (!await clientChartAuthorized(db, actor, clientId, 'FIELDWORK_WRITE')) throw denied();
  return { ...scope, reference };
}

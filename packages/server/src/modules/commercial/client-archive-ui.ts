import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { clientPreparationScope } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { acknowledgedActions, matchesReviewHistory, reviewedEvidence } from './client-offboarding-evidence.js';

/**
 * Reversible client archive state for the ported UI (source PracticeCrmService.SetClientArchivedAsync).
 *
 * Each change appends a ClientLifecycleEvent; the latest event's revision is the archive revision
 * the UI fences on, and Client.status carries the resulting state (ARCHIVED, or ACTIVE after a
 * restore). Archiving hides nothing: engagement and evidence history keep their own authority.
 * Authority is the client preparation scope, this application's counterpart of the source's
 * client-scoped commercial roles.
 */
export type ClientArchiveState = { isArchived: boolean; lastArchivedAt: string | null; revision: string };
type Tx = Prisma.TransactionClient;

/** Current archive revision and last archive time; clients archived before this history began read revision 0. */
export async function clientArchiveHistory(reader: Pick<Tx, 'clientLifecycleEvent'>, firmId: string, clientId: string) {
  const [latest, archived] = await Promise.all([
    reader.clientLifecycleEvent.findFirst({ where: { firmId, clientId }, orderBy: { revision: 'desc' }, select: { revision: true } }),
    reader.clientLifecycleEvent.findFirst({ where: { firmId, clientId, eventKind: 'ARCHIVED' }, orderBy: { revision: 'desc' }, select: { occurredAt: true } }),
  ]);
  return { revision: latest?.revision ?? 0n, lastArchivedAt: archived?.occurredAt ?? null };
}

/** Appends the next lifecycle event for a client whose row the caller holds locked. */
export async function appendClientLifecycleEvent(tx: Tx, firmId: string, clientId: string, actorId: string, archived: boolean, at = new Date()) {
  const { revision } = await clientArchiveHistory(tx, firmId, clientId);
  return tx.clientLifecycleEvent.create({
    data: { firmId, clientId, actorId, revision: revision + 1n, eventKind: archived ? 'ARCHIVED' : 'RESTORED', occurredAt: at },
  });
}

async function authorized(actor: StaffSessionActor, clientId: string) {
  return !!(await clientPreparationScope(actor))?.clientIds.has(clientId);
}

export async function setClientArchiveState(actor: StaffSessionActor, clientId: string, body: unknown): Promise<ClientArchiveState> {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  const expected = input?.['expectedRevision'];
  if (!input || typeof input['isArchived'] !== 'boolean' || typeof expected !== 'string' || !/^\d{1,19}$/.test(expected) ||
    BigInt(expected) > 9223372036854775807n) {
    throw new UiError(400, 'request.invalid');
  }
  const isArchived = input['isArchived'];
  if (!(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied', 'Access denied.');
  return db.$transaction(async tx => {
    const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!rows.length) throw new UiError(403, 'scope.denied', 'Client unavailable.');
    if (!(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied', 'Access denied.');
    const history = await clientArchiveHistory(tx, actor.firmId, clientId);
    if (history.revision !== BigInt(expected)) {
      throw new UiError(409, 'generation.stale', 'Client archive state changed; refresh the profile and retry.');
    }
    const current = rows[0]!.status === 'ARCHIVED';
    if (current === isArchived) {
      return { isArchived: current, lastArchivedAt: history.lastArchivedAt?.toISOString() ?? null, revision: history.revision.toString() };
    }
    const event = await appendClientLifecycleEvent(tx, actor.firmId, clientId, actor.userId, isArchived);
    await tx.client.update({ where: { id: clientId }, data: { status: isArchived ? 'ARCHIVED' : 'ACTIVE' } });
    return {
      isArchived,
      lastArchivedAt: (isArchived ? event.occurredAt : history.lastArchivedAt)?.toISOString() ?? null,
      revision: event.revision.toString(),
    };
  });
}

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

const instant = z.iso.datetime({ precision: 3 });
const clientArchiveSnapshotSchema = z.strictObject({
  schemaVersion: z.literal('client-archive-snapshot.v1'),
  firmId: uuid,
  clientId: uuid,
  status: z.literal('ARCHIVED'),
  name: z.string().min(1),
  legalName: z.string().nullable(),
  commercialStatus: z.string().min(1),
  inputGeneration: z.string().regex(/^[1-9]\d{0,18}$/).refine(value => value.length < 19 || value <= '9223372036854775807'),
  archiveRevision: z.string().regex(/^\d+$/),
  lifecycleEvents: z.array(z.strictObject({
    revision: z.string().regex(/^\d+$/),
    eventKind: z.enum(['ARCHIVED', 'RESTORED']),
    actorId: uuid,
    occurredAt: instant,
  })).min(1),
  offboardingRecords: z.array(z.strictObject({
    id: uuid,
    status: z.literal('BLOCKED_DECISION'),
    readinessDigest: z.string().regex(/^[a-f0-9]{64}$/),
    dispositionNotes: z.string().max(2000).refine(value => !!value.trim() && !value.includes('\0')),
    acknowledgedActionItems: acknowledgedActions,
    decidedByUserId: uuid,
    decidedAt: instant,
    requestKey: uuid,
  })),
}).refine(({ lifecycleEvents, archiveRevision, offboardingRecords }) => {
  // An older archived client can begin its recorded history with RESTORED.
  // Once recording starts every transition advances exactly one revision.
  return archiveRevision === String(lifecycleEvents.length) && lifecycleEvents.at(-1)?.eventKind === 'ARCHIVED' &&
    lifecycleEvents.every((event, index) => event.revision === String(index + 1) &&
      event.eventKind !== lifecycleEvents[index - 1]?.eventKind) &&
    new Set(offboardingRecords.map(r => r.id)).size === offboardingRecords.length &&
    new Set(offboardingRecords.map(r => r.requestKey)).size === offboardingRecords.length;
});

/**
 * Export an immutable snapshot of an archived client's lifecycle history and
 * offboarding review receipts for isolated retention verification.
 */
export async function exportClientArchiveSnapshot(actor: StaffSessionActor, clientId: string) {
  if (!uuid.safeParse(clientId).success) throw new UiError(400, 'request.invalid');
  if (!(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied', 'Access denied.');

  return db.$transaction(async (tx) => {
    const [client, events, offboardingRecords] = await Promise.all([
      tx.client.findFirst({
        where: { id: clientId, firmId: actor.firmId },
        select: { id: true, firmId: true, name: true, legalName: true, status: true, commercialStatus: true, inputGeneration: true },
      }),
      tx.clientLifecycleEvent.findMany({
        where: { firmId: actor.firmId, clientId },
        orderBy: { revision: 'asc' },
        select: { revision: true, eventKind: true, actorId: true, occurredAt: true },
      }),
      tx.clientOffboardingRecord.findMany({
        where: { firmId: actor.firmId, clientId },
        orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, clientId: true, readinessSnapshot: true, status: true, readinessDigest: true, dispositionNotes: true, acknowledgedActionItems: true, decidedByUserId: true, decidedAt: true, requestKey: true },
      }),
    ]);

    if (!(await authorized(actor, clientId)) || !client || client.firmId !== actor.firmId) {
      throw new UiError(403, 'scope.denied', 'Access denied.');
    }
    if (client.status !== 'ARCHIVED' || events.length === 0 || events.at(-1)?.eventKind !== 'ARCHIVED') {
      throw new UiError(409, 'gate.blocked', 'An archived client is required before exporting an archive snapshot.');
    }

    const archiveRevision = events.at(-1)!.revision.toString();
    for (const record of offboardingRecords) {
      const review = reviewedEvidence(record);
      if (!review || BigInt(review.archiveRevision) > events.at(-1)!.revision)
        throw new UiError(409, 'gate.blocked', 'The retained offboarding review receipt is inconsistent.');
      if (!matchesReviewHistory(review, events[Math.max(0, Number(review.archiveRevision) - 1)]))
        throw new UiError(409, 'gate.blocked', 'The retained offboarding review does not match the client history.');
    }
    const snapshot = {
      schemaVersion: 'client-archive-snapshot.v1' as const,
      firmId: client.firmId,
      clientId: client.id,
      status: 'ARCHIVED' as const,
      name: client.name,
      legalName: client.legalName,
      commercialStatus: client.commercialStatus,
      inputGeneration: client.inputGeneration.toString(),
      archiveRevision,
      lifecycleEvents: events.map((ev) => ({
        revision: ev.revision.toString(),
        eventKind: ev.eventKind as 'ARCHIVED' | 'RESTORED',
        actorId: ev.actorId,
        occurredAt: ev.occurredAt.toISOString(),
      })),
      offboardingRecords: offboardingRecords.map((rec) => ({
        id: rec.id,
        status: rec.status,
        readinessDigest: rec.readinessDigest,
        dispositionNotes: rec.dispositionNotes,
        acknowledgedActionItems: rec.acknowledgedActionItems,
        decidedByUserId: rec.decidedByUserId,
        decidedAt: rec.decidedAt.toISOString(),
        requestKey: rec.requestKey,
      })),
    };
    if (!clientArchiveSnapshotSchema.safeParse(snapshot).success)
      throw new UiError(409, 'gate.blocked', 'The retained client history or offboarding evidence is inconsistent.');
    const bytes = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
    return {
      bytes,
      sha256: sha256Hex(bytes),
      fileName: `client-archive-${client.id}-rev-${archiveRevision}.json`,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

/**
 * Isolated restore verifier for an exported client archive snapshot.
 * Verifies SHA-256, firm/client identity, continuous lifecycle events and closeout receipts, and archived
 * status BEFORE writing any file to `targetDir`.
 */
export function verifyAndRestoreClientArchiveSnapshot(
  exportBytes: Uint8Array,
  expected: { firmId: string; clientId: string; expectedSha256: string },
  targetDir: string,
) {
  const actualSha = sha256Hex(exportBytes);
  if (actualSha !== expected.expectedSha256.toLowerCase()) {
    throw new Error('Client archive snapshot SHA-256 verification failed');
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(exportBytes));
  } catch {
    throw new Error('Client archive snapshot is not valid UTF-8 JSON');
  }
  const parsed = clientArchiveSnapshotSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new Error('Client archive snapshot schema validation failed');
  }
  const doc = parsed.data;
  if (doc.firmId !== expected.firmId.toLowerCase() || doc.clientId !== expected.clientId.toLowerCase()) {
    throw new Error('Client archive snapshot firm or client identity mismatch');
  }
  const root = resolve(targetDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error('Client archive restore requires an isolated directory.');
  const destination = join(root, 'client-archive-snapshot.json');
  const staging = mkdtempSync(join(root, '.client-archive-'));
  try {
    const complete = join(staging, 'snapshot.json');
    writeFileSync(complete, exportBytes, { flag: 'wx', mode: 0o600, flush: true });
    // Publish the complete file without replacing an existing restore, even if two operators race.
    try {
      linkSync(complete, destination);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
      const retained = lstatSync(destination);
      if (!retained.isFile() || retained.size !== exportBytes.byteLength || !readFileSync(destination).equals(exportBytes)) {
        throw new Error('Client archive restore destination already contains a different snapshot. Use a new isolated directory.');
      }
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return {
    clientId: doc.clientId,
    archiveRevision: doc.archiveRevision,
    lifecycleEventCount: doc.lifecycleEvents.length,
    offboardingRecordCount: doc.offboardingRecords.length,
    snapshotSha256: actualSha,
  };
}

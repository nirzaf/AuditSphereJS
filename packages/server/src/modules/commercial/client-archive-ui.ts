import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { clientPreparationScope } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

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

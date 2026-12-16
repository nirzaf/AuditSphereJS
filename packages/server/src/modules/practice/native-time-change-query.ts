import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { denied } from './billing.js';
import { covers, workAuthority } from './native-work-authority.js';
import {
  nativeTimeChangeHistoryPageSize, projectNativeTimeChangeLookup, projectNativeTimeChangePage,
  type NativeTimeChangeReceiptRow, type NativeTimeLinkedEntry,
} from './native-time-change-presenter.js';

type Tx = Prisma.TransactionClient;
const scopeOnly = {
  id: true, firmId: true, clientId: true, engagementId: true, workTaskId: true, workflowTaskBindingId: true,
  nativeTimeTaskId: true, ownerUserId: true,
} as const;
const blocked = () => new UiError(409, 'gate.blocked', 'The retained history could not be verified.');
const stale = () => new UiError(409, 'generation.stale', 'This authority changed. Reload before recovering the change.');

async function authorized(tx: Tx, actor: StaffSessionActor, id: string) {
  await requireStaffSession(tx, actor);
  const access = await workAuthority(tx, actor, new Date(), blocked);
  const target = await tx.nativePracticeTimeEntry.findFirst({
    where: { id, firmId: actor.firmId, narrativeVisibility: 'INTERNAL', billable: false }, select: scopeOnly,
  });
  if (!access || !target || !access.work.some(g => covers(g, target)) ||
      (target.ownerUserId !== actor.userId && !access.management.some(g => covers(g, target)))) throw denied();
  const { firmId, clientId, engagementId, workTaskId, workflowTaskBindingId, nativeTimeTaskId } = target;
  const scope = { firmId, clientId, engagementId, workTaskId };
  if (workflowTaskBindingId
    ? nativeTimeTaskId !== null || !await tx.workflowTaskBinding.findFirst({ where: { ...scope, id: workflowTaskBindingId }, select: { id: true } })
    : nativeTimeTaskId !== workTaskId || !await tx.nativePracticeTimeTask.findFirst({ where: scope, select: { workTaskId: true } }))
    throw denied();
  return { target, stamp: access.stamp, expiresAt: access.expiresAt };
}

async function secured<T>(actor: StaffSessionActor, id: string, read: (tx: Tx, entry: NativeTimeLinkedEntry) => Promise<T>) {
  const initial = await db.$transaction(async tx => {
    const scope = await authorized(tx, actor, id);
    return { ...scope, value: await read(tx, scope.target) };
  }, { isolationLevel: 'RepeatableRead', timeout: 20_000 });
  // Never hand out an old narrative after access was withdrawn during projection.
  const fresh = await db.$transaction(tx => authorized(tx, actor, id), { isolationLevel: 'RepeatableRead' });
  if (fresh.expiresAt <= Date.now() || fresh.stamp !== initial.stamp ||
      JSON.stringify(fresh.target) !== JSON.stringify(initial.target)) throw stale();
  return initial.value;
}

async function linked(tx: Tx, target: NativeTimeLinkedEntry, rows: readonly NativeTimeChangeReceiptRow[]) {
  const ids = [...new Set(rows.flatMap(r => [r.sourceEntryId, r.resultEntryId]))];
  const { id: _, ...exact } = target;
  const entries = await tx.nativePracticeTimeEntry.findMany({
    where: { ...exact, id: { in: ids }, narrativeVisibility: 'INTERNAL', billable: false }, select: scopeOnly,
  });
  if (entries.length !== ids.length) throw blocked();
  return new Map(entries.map(e => [e.id, e]));
}

function historyScope(target: NativeTimeLinkedEntry) {
  return Prisma.sql`r."firmId"=${target.firmId}::uuid AND r."clientId"=${target.clientId}::uuid
    AND r."engagementId"=${target.engagementId}::uuid
    AND (r."sourceEntryId"=${target.id}::uuid OR r."resultEntryId"=${target.id}::uuid)`;
}

// Preserve microseconds for history ordering and never return the stored JSON to a caller.
const columns = Prisma.sql`r.id, r."firmId", r."clientId", r."engagementId", r."sourceEntryId", r."resultEntryId",
  r."requestId", r."actorUserId", r."actorName", r."actorEpoch", r."requestHash", r.kind, r."sourceRevision",
  r."resultRevision", r.reason, r."sourceStatus", r."resultStatus", r."beforeJson", r."sourceAfterJson", r."resultJson",
  to_char(r."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`;

export function nativeTimeChangeHistory(actor: StaffSessionActor, id: string, beforeReceiptId: string | null) {
  return secured(actor, id, async (tx, target) => {
    const scope = historyScope(target);
    let after = Prisma.empty;
    if (beforeReceiptId !== null) {
      const [cursor] = await tx.$queryRaw<{ id: string }[]>`
        SELECT r.id FROM "NativePracticeTimeChangeReceipt" r WHERE ${scope} AND r.id=${beforeReceiptId}::uuid`;
      if (!cursor) throw new UiError(400, 'time.invalid', 'The history cursor is not part of this entry.');
      after = Prisma.sql`AND (r."createdAt", r.id) < (SELECT c."createdAt", c.id
        FROM "NativePracticeTimeChangeReceipt" c WHERE c.id=${cursor.id}::uuid)`;
    }
    const rows = await tx.$queryRaw<NativeTimeChangeReceiptRow[]>`
      SELECT ${columns} FROM "NativePracticeTimeChangeReceipt" r WHERE ${scope} ${after}
      ORDER BY r."createdAt" DESC, r.id DESC LIMIT ${nativeTimeChangeHistoryPageSize + 1}`;
    const page = projectNativeTimeChangePage(rows, target, await linked(tx, target, rows));
    if (!page) throw blocked();
    return page;
  });
}

export function nativeTimeChangeLookup(actor: StaffSessionActor, id: string, requestId: string) {
  return secured(actor, id, async (tx, target) => {
    const rows = await tx.$queryRaw<NativeTimeChangeReceiptRow[]>`
      SELECT ${columns} FROM "NativePracticeTimeChangeReceipt" r WHERE ${historyScope(target)}
      AND r."actorUserId"=${actor.userId}::uuid AND r."requestId"=${requestId}::uuid`;
    const result = projectNativeTimeChangeLookup(rows[0] ?? null, target, await linked(tx, target, rows),
      { ...actor, epoch: BigInt(actor.generation) }, requestId);
    if (!result.ok) throw result.code === 'generation.stale' ? stale() : blocked();
    return result.value;
  });
}

import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { denied } from './billing.js';
import { uuidv7 } from '../../platform/uuid.js';
import { authorizeTime, timeTaskForUpdate } from './native-time.js';
import { nativeTimeChangeRequestDigest, type NativeTimeChangeInput } from './native-time-change-input.js';

const conflict = (code: string, message: string) => new UiError(409, code, message);
const overlap = () => conflict('time.overlap', 'The revised time would overlap another active entry.');
const stale = () => conflict('revision.stale', 'The entry changed. Reload it before revising.');

/** The source remains a retained, unpriced time record. No financial ledger
 * records are eligible; the database transaction writes the explicit receipt,
 * advances the active interval and, for a correction, creates a new draft. */
export async function changeNativeTime(actor: StaffSessionActor, id: string, body: NativeTimeChangeInput) {
  const { firmId, userId } = actor;
  const { kind, requestId, expectedRevision, workDate, startMinute, durationMinutes, activity, narrative, reason } = body;
  const requestHash = nativeTimeChangeRequestDigest(actor, id, body);
  const actorEpoch = BigInt(actor.generation);
  try {
    return await db.$transaction(async tx => {
      await lockStaffSession(tx, actor);
      const entry = await tx.nativePracticeTimeEntry.findFirst({
        where: { id, firmId, billable: false, narrativeVisibility: 'INTERNAL' },
        select: { workTaskId: true, ownerUserId: true, clientId: true, engagementId: true, workflowTaskBindingId: true, nativeTimeTaskId: true },
      });
      if (!entry) throw denied();
      const { scope, binding } = await timeTaskForUpdate(tx, actor, entry.workTaskId);
      if (entry.clientId !== scope.clientId || entry.engagementId !== scope.engagementId ||
          entry.workflowTaskBindingId !== (binding?.id ?? null) ||
          entry.nativeTimeTaskId !== (binding ? null : entry.workTaskId)) throw denied();
      const elevated = entry.ownerUserId !== userId;
      await authorizeTime(tx, actor, scope, elevated);
      const prior = await tx.nativePracticeTimeChangeReceipt.findFirst({
        where: { firmId, actorUserId: userId, requestId },
        select: { sourceEntryId: true, resultEntryId: true, requestHash: true, actorEpoch: true },
      });
      // Resolve an exact retry after authorization but before checking current
      // status. A genuine correction has already superseded its source.
      if (prior) {
        if (prior.actorEpoch !== actorEpoch) throw conflict('generation.stale', 'This request belongs to an earlier session.');
        if (prior.sourceEntryId !== id || prior.requestHash !== requestHash)
          throw conflict('idempotency.conflict', 'This request identity was used for another change.');
        await requireStaffSession(tx, actor);
        await authorizeTime(tx, actor, scope, elevated);
        return prior.resultEntryId;
      }
      const current = await tx.nativePracticeTimeCurrent.findFirst({
        where: { ...scope, entryId: id, ownerUserId: entry.ownerUserId }, select: { status: true, revision: true },
      });
      if (!current) throw denied();
      if (current.revision !== expectedRevision) throw stale();
      if (expectedRevision === 9223372036854775807n || (kind === 'EDIT_UNAPPROVED'
        ? !['DRAFT', 'RETURNED'].includes(current.status) : current.status !== 'APPROVED'))
        throw conflict('protected-state.denied', 'The time entry is not eligible for this change.');
      const collisions = await tx.$queryRaw<{ entryId: string }[]>`
        SELECT "entryId" FROM "NativePracticeTimeCurrent"
        WHERE "firmId"=${firmId}::uuid AND "ownerUserId"=${entry.ownerUserId}::uuid
          AND status <> 'SUPERSEDED' AND "entryId"<>${id}::uuid AND "workDate"=${workDate}::date
          AND "startMinute" < ${startMinute + durationMinutes} AND "startMinute" + "durationMinutes" > ${startMinute}
        LIMIT 1`;
      if (collisions.length) throw overlap();
      const result = kind === 'EDIT_UNAPPROVED' ? id : uuidv7();
      // Only the command fields are insertable by the application role. The
      // trigger locks the latest source and derives the three snapshots itself.
      const inserted = await tx.$executeRaw`
        INSERT INTO "NativePracticeTimeChangeReceipt" (
          id,"firmId","clientId","engagementId","sourceEntryId","resultEntryId","requestId","actorUserId","actorEpoch",
          "requestHash",kind,"sourceRevision",reason,"workDate","startMinute","durationMinutes",activity,narrative
        ) VALUES (
          ${uuidv7()}::uuid,${firmId}::uuid,${scope.clientId}::uuid,${scope.engagementId}::uuid,
          ${id}::uuid,${result}::uuid,${requestId}::uuid,${userId}::uuid,${actorEpoch},${requestHash},
          ${kind},${expectedRevision},${reason},${workDate}::date,${startMinute},${durationMinutes},${activity},${narrative}
        )`;
      if (inserted !== 1) throw stale();
      await requireStaffSession(tx, actor);
      await authorizeTime(tx, actor, scope, elevated);
      return result;
    }, { timeout: 20_000 });
  } catch (error) {
    // Recognize only database classifications, never echo a driver message
    // (it may contain private narratives or retained history).
    const result = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
    const state = result?.meta?.driverAdapterError?.cause?.originalCode ?? result?.meta?.code;
    if (state === '23P01') throw overlap();
    if (state === 'PT001') throw new UiError(400, 'time.invalid',
      'The complete original and revised time records must fit in the change history.');
    throw error;
  }
}

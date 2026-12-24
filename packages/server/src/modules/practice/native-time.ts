import { archiveContentState } from '../governance/public.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { denied, lockClient, lockFirm, refusal } from './billing.js';
import { canManageEngagement, canWorkOnEngagement, holdsEngagementAuthority } from './engagement-authority.js';
import { uuidv7 } from '../../platform/uuid.js';
import type { NativeTimeDraftInput, NativeTimeTaskInput } from './native-time-input.js';

type Tx = Prisma.TransactionClient;
type Scope = { clientId: string; engagementId: string };
type Actor = StaffSessionActor;
type Action = 'SUBMITTED' | 'APPROVED' | 'RETURNED';
const protectedState = (message: string) => refusal('protected-state.denied', message);
const blocked = (message: string) => refusal('gate.blocked', message);

/** Authority follows the workflow grant matrix, not the daily priced ledger.
 * Managers must also have work access; an operational admin is not an approver. */
export async function authorizeTime(tx: Tx, actor: Actor, scope: Scope, elevated: boolean) {
  if (!actor.staff || !await canWorkOnEngagement(tx, actor, scope) ||
      (elevated && !await canManageEngagement(tx, actor, scope))) throw denied();
}

export async function timeTaskForUpdate(tx: Tx, actor: Actor, workTaskId: string) {
  const firmId = actor.firmId;
  await lockFirm(tx, firmId);
  const before = await tx.workTask.findFirst({ where: { id: workTaskId, firmId }, select: { clientId: true, engagementId: true } });
  if (!before?.clientId || !before.engagementId) throw denied();
  const scope = { firmId, clientId: before.clientId, engagementId: before.engagementId };
  await lockClient(tx, firmId, scope.clientId);
  await tx.$queryRaw`SELECT id FROM "WorkTask" WHERE "firmId"=${firmId}::uuid AND id=${workTaskId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "WorkflowTaskBinding" WHERE "firmId"=${firmId}::uuid AND "workTaskId"=${workTaskId}::uuid FOR UPDATE`;
  const task = await tx.workTask.findFirst({ where: { ...scope, id: workTaskId } });
  const binding = await tx.workflowTaskBinding.findFirst({ where: { ...scope, workTaskId },
    select: { id: true, heldAt: true, assigneeUserIdSnapshot: true } });
  const standalone = await tx.nativePracticeTimeTask.findFirst({ where: { ...scope, workTaskId },
    select: { createdByUserId: true } });
  // Exactly one genuine recorded origin; absence of a workflow binding is not
  // by itself proof of a time task.
  if (!task || (!!binding === !!standalone) ||
      (binding ? binding.assigneeUserIdSnapshot : standalone?.createdByUserId) !== task.assigneeUserId) throw denied();
  return { task, binding, scope };
}

/** Time-only tasks are created by the acting staff member, not by the
 * manager-only workflow plan command. The immutable origin distinguishes a
 * genuine time-only task from an incomplete or imported workflow row. */
export function createNativeTimeTask(actor: Actor, request: NativeTimeTaskInput) {
  return db.$transaction(async tx => {
    await lockStaffSession(tx, actor);
    const { firmId, userId } = actor;
    const { engagementId, title, dueDate } = request;
    await lockFirm(tx, firmId);
    const before = await tx.engagement.findFirst({ where: { firmId, id: engagementId }, select: { clientId: true } });
    if (!before) throw denied();
    await lockClient(tx, firmId, before.clientId);
    const scope = { firmId, clientId: before.clientId, engagementId };
    await authorizeTime(tx, actor, scope, false);
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Engagement" WHERE "firmId" = ${firmId}::uuid
      AND "clientId" = ${scope.clientId}::uuid AND id = ${engagementId}::uuid FOR UPDATE`;
    if (!locked.length) throw denied();
    if (await archiveContentState(tx, scope) !== 'WRITABLE')
      throw protectedState('Tasks cannot be created in a read-only engagement archive.');
    const id = uuidv7(), createdAt = new Date();
    await tx.workTask.create({ data: { id, ...scope, title, createdAt, assigneeUserId: userId, status: 'IN_PROGRESS',
      phase: 'UNASSIGNED', dueDate: dueDate === null ? null : new Date(dueDate + 'T00:00:00.000Z') } });
    await tx.nativePracticeTimeTask.create({ data: { ...scope, workTaskId: id, createdByUserId: userId, createdAt } });
    await requireStaffSession(tx, actor);
    await authorizeTime(tx, actor, scope, false);
    return id;
  });
}

/** A nonbillable draft and its immutable origin are one transaction. Never put
 * drafts in PracticeTimeEntry: that table feeds priced and uninvoiced work. */
export function saveNativeTime(actor: Actor, draft: NativeTimeDraftInput) {
  return db.$transaction(async tx => {
    await lockStaffSession(tx, actor);
    const { task, binding, scope } = await timeTaskForUpdate(tx, actor, draft.taskId);
    const elevated = actor.userId !== task.assigneeUserId;
    await authorizeTime(tx, actor, scope, elevated);
    if (!['OPEN', 'IN_PROGRESS'].includes(task.status)) throw blocked('Time cannot be added to a closed task.');
    if (binding?.heldAt) throw blocked('Time cannot be added while the task is on hold.');
    const { workDate, startMinute, durationMinutes, role, activity, narrative } = draft;
    const workDay = new Date(workDate + 'T00:00:00.000Z');
    // Locking the firm serializes all native writes, including across tasks and
    // clients. The exclusion constraint independently closes the database race.
    const overlap = await tx.$queryRaw<{ id: string }[]>`
      SELECT "entryId" AS id FROM "NativePracticeTimeCurrent"
      WHERE status <> 'SUPERSEDED' AND "firmId"=${actor.firmId}::uuid AND "ownerUserId"=${actor.userId}::uuid AND "workDate"=${workDate}::date
        AND "startMinute" < ${startMinute + durationMinutes} AND "startMinute" + "durationMinutes" > ${startMinute}
      LIMIT 1`;
    if (overlap.length) throw refusal('time.overlap', 'The time entry overlaps another active entry.');
    const id = uuidv7();
    await tx.nativePracticeTimeEntry.create({ data: {
      id, ...scope, ownerUserId: actor.userId, workflowTaskBindingId: binding?.id ?? null,
      nativeTimeTaskId: binding ? null : task.id, workTaskId: task.id,
      assigneeUserIdSnapshot: task.assigneeUserId, workDate: workDay, startMinute, durationMinutes,
      role, activity, narrative, narrativeVisibility: 'INTERNAL', billable: false, phase: task.phase,
      riskArea: task.riskArea, mappingVersionId: task.mappingVersionId, fsliCode: task.fsliCode,
    } });
    await tx.nativePracticeTimeEvent.create({ data: { id: uuidv7(), firmId: actor.firmId, entryId: id,
      action: 'DRAFT_CREATED', sequence: 1, submissionRound: 0, actorUserId: actor.userId } });
    await requireStaffSession(tx, actor);
    await authorizeTime(tx, actor, scope, elevated);
    return id;
  });
}

export function reviewNativeTime(actor: Actor, entryId: string, action: Action, reason: string | null = null) {
  return db.$transaction(async tx => {
    await lockStaffSession(tx, actor);
    const firmId = actor.firmId;
    const entry = await tx.nativePracticeTimeEntry.findFirst({ where: { firmId, id: entryId },
      select: { clientId: true, engagementId: true, workTaskId: true, workflowTaskBindingId: true, nativeTimeTaskId: true, ownerUserId: true } });
    if (!entry) throw denied();
    const { binding, scope } = await timeTaskForUpdate(tx, actor, entry.workTaskId);
    if ((binding?.id ?? null) !== entry.workflowTaskBindingId || entry.nativeTimeTaskId !== (binding ? null : entry.workTaskId) ||
        scope.clientId !== entry.clientId || scope.engagementId !== entry.engagementId)
      throw denied();
    const owner = entry.ownerUserId === actor.userId;
    const elevated = action !== 'SUBMITTED' || !owner;
    await authorizeTime(tx, actor, scope, elevated);
    // Approval is what makes the time no-charge, and only a Partner may do that (R23-D07). A manager can still return it.
    if (action === 'APPROVED' && !await holdsEngagementAuthority(tx, actor, scope, ['APPROVER'], 'REVIEW_RESOLVE'))
      throw protectedState('Only a Partner can approve no-charge time. You can return the entry.');
    if (owner && action !== 'SUBMITTED') throw protectedState('Time preparers cannot decide their own entry.');
    const previous = await tx.nativePracticeTimeEvent.findFirst({ where: { firmId, entryId }, orderBy: { sequence: 'desc' } });
    const current = await tx.nativePracticeTimeCurrent.findFirst({ where: { ...scope, entryId, ownerUserId: entry.ownerUserId },
      select: { status: true } });
    if (!previous || !current) throw blocked('This time entry has no verified history.');
    // Supersession intentionally leaves the original APPROVED event untouched.
    // A duplicate decision on that record must not succeed as a current approval.
    if (current.status === action && previous.action === action && action !== 'RETURNED') return true;
    if (action === 'SUBMITTED' ? !['DRAFT', 'RETURNED'].includes(current.status) :
      current.status !== 'SUBMITTED' || previous.action !== 'SUBMITTED' || previous.submissionRound < 1)
      throw protectedState('This action is not available for the current time entry state.');
    const submissionRound = previous.submissionRound + (action === 'SUBMITTED' ? 1 : 0);
    if (previous.sequence >= 2147483647 || submissionRound > 2147483647)
      throw protectedState('This time entry has reached its review history limit.');
    await tx.nativePracticeTimeEvent.create({ data: { id: uuidv7(), firmId, entryId, action,
      sequence: previous.sequence + 1, submissionRound, actorUserId: actor.userId, reason } });
    await requireStaffSession(tx, actor);
    await authorizeTime(tx, actor, scope, elevated);
    return true;
  });
}

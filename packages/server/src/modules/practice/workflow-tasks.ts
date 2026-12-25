import { archiveContentState } from '../governance/public.js';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { uiEngagementStatus } from '../../platform/ui-scope.js';
import { denied, lockClient, lockFirm, refusal } from './billing.js';
import { grantCoversScope, isActive, roleCapabilityAllowed } from '../../platform/authorization.js';
import { WORK_ROLES, canManageEngagement, canWorkOnEngagement } from './engagement-authority.js';
import { uuidv7 } from '../../platform/uuid.js';
import { closedTasks, hasCompletedDependent, NOT_APPLICABLE, taskPrerequisites } from './workflow-dependencies.js';
import { dateOfDay, dayOf, isoDay, trimText } from './resource-planning.js';

/**
 * Engagement workflow tasks (source EngagementWorkflowTaskService, the workflow parts of PracticeTimeService and
 * WorkflowTaskActivityQuery, docs/parity D-P46). A task is operational coordination only: completing one is never read by
 * the engagement lifecycle and never satisfies a professional, release or archive gate. Each command locks the firm, the
 * client and the task, checks the reviewed binding revision, advances it by exactly one and writes one immutable activity.
 *
 * Authority (D-P46): the source work roles (Staff, Senior, Manager, Partner, Administrator) on a grant covering the
 * engagement become an active PREPARER, REVIEWER or APPROVER with a current FIELDWORK_WRITE grant covering it; the source
 * management roles (Manager, Partner, Administrator) become an active REVIEWER or APPROVER with a current REVIEW_RESOLVE
 * grant covering it. The operational ADMIN holds no business authority (D-P10). The source reads grants alone; here the
 * actor must also be on the engagement's team (R23-D08). An assignee must hold the work authority, so they can complete
 * the task.
 */
type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;
export type WorkflowTaskActor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

export const WORKFLOW_TASK_PHASES = ['CLIENT_ONBOARDING', 'AUDIT_PLANNING', 'AUDIT_FIELDWORK', 'MANAGER_REVIEW', 'PARTNER_SIGNOFF', 'REPORT_DELIVERY', 'ARCHIVE_CLOSE'];
const STAFFING_LEVELS = ['ENGAGEMENT_PARTNER', 'AUDIT_MANAGER', 'SENIOR_AUDITOR', 'STAFF_ASSOCIATE'];
const OPEN = 'OPEN', IN_PROGRESS = 'IN_PROGRESS', COMPLETED = 'COMPLETED', CANCELLED = 'CANCELLED';
const MAX_REVISION = 9_007_199_254_740_991n;
const MAX_TASKS = 500;
const MAX_ASSIGNEES = 200;
const MAX_ALLOCATIONS = 5_000;
const ACTIVITY_DAYS = 90;
const INVALID = 'workflow.task-invalid';
const STALE = () => refusal('revision.stale', 'The workflow task changed. Refresh it and try again.');
const PROTECTED = (message: string) => refusal('protected-state.denied', message);
const GATE = (message: string) => refusal('gate.blocked', message);

const Kind = {
  Created: 'TASK_CREATED', Assigned: 'TASK_ASSIGNED', Reassigned: 'TASK_REASSIGNED', Completed: 'TASK_COMPLETED',
  DueDateChanged: 'TASK_DUE_DATE_CHANGED', Cancelled: 'TASK_CANCELLED', Reopened: 'TASK_REOPENED',
  Suspended: 'TASK_SUSPENDED', Resumed: 'TASK_RESUMED', NotApplicable: NOT_APPLICABLE,
} as const;

// ---------------------------------------------------------------- authority

type Scope = { clientId: string; engagementId: string };

async function requireWritable(tx: Tx, firmId: string, scope: Scope) {
  if (await archiveContentState(tx, { firmId, ...scope }) !== 'WRITABLE')
    throw PROTECTED('Tasks cannot be changed in a read-only engagement archive.');
}

const canWork = canWorkOnEngagement;
const canManage = canManageEngagement;

async function requireWork(client: Client, actor: WorkflowTaskActor, scope: Scope) {
  if (!await canWork(client, actor, scope)) throw denied();
}
async function requireManagement(client: Client, actor: WorkflowTaskActor, scope: Scope) {
  if (!await canManage(client, actor, scope)) throw denied();
}

async function engagementIn(client: Client, actor: WorkflowTaskActor, engagementId: string) {
  const engagement = await client.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId }, select: { id: true, clientId: true, state: true } });
  if (!engagement) throw denied();
  return engagement;
}

/** Source engagement-scoped work authorization: the engagement resolves its client, then the work roles must cover it. */
async function workOnEngagement(client: Client, actor: WorkflowTaskActor, engagementId: string) {
  const engagement = await engagementIn(client, actor, engagementId);
  await requireWork(client, actor, { clientId: engagement.clientId, engagementId });
  return engagement;
}

/** Source CoveringAssigneeGrants and ValidateAssignee: an active staff user holding the work authority over the scope. */
async function eligibleAssignee(client: Client, actor: WorkflowTaskActor, userId: string, scope: Scope): Promise<void> {
  const user = await client.user.findUnique({ where: { id: userId }, select: { active: true, role: true } });
  const inFirm = user && await client.roleGrant.count({ where: { userId, firmId: actor.firmId } }) > 0;
  if (!user || !user.active || !inFirm || !WORK_ROLES.includes(user.role))
    throw refusal('scope.denied', 'The assignee is not an active staff user in this firm.');
  if (!await canWork(client, { userId, firmId: actor.firmId }, scope))
    throw refusal('scope.denied', 'The assignee has no active grant for this scope.');
}

// ---------------------------------------------------------------- locks and activity

type TaskRow = Prisma.WorkTaskGetPayload<object>;
type BindingRow = Prisma.WorkflowTaskBindingGetPayload<object>;

async function lockedTask(tx: Tx, actor: WorkflowTaskActor, taskId: string): Promise<TaskRow> {
  await lockFirm(tx, actor.firmId);
  const snapshot = await tx.workTask.findFirst({ where: { id: taskId, firmId: actor.firmId }, select: { clientId: true, engagementId: true } });
  if (!snapshot) throw denied();
  if (snapshot.engagementId)
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${snapshot.engagementId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  if (snapshot.clientId) await lockClient(tx, actor.firmId, snapshot.clientId);
  await tx.$queryRaw`SELECT id FROM "WorkTask" WHERE id = ${taskId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  const task = await tx.workTask.findFirst({ where: { id: taskId, firmId: actor.firmId } });
  if (!task || task.clientId !== snapshot.clientId || task.engagementId !== snapshot.engagementId) throw denied();
  return task;
}

async function lockedBinding(tx: Tx, actor: WorkflowTaskActor, taskId: string): Promise<BindingRow | null> {
  await tx.$queryRaw`SELECT id FROM "WorkflowTaskBinding" WHERE "workTaskId" = ${taskId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  return tx.workflowTaskBinding.findFirst({ where: { workTaskId: taskId, firmId: actor.firmId } });
}

/** Every bound task in this repository is an engagement task; a task without a client or engagement has no binding. */
const scopeOf = (task: TaskRow): Scope => {
  if (!task.clientId || !task.engagementId) throw denied();
  return { clientId: task.clientId, engagementId: task.engagementId };
};

type ActivityInput = {
  kind: string; assigneeUserId?: string | null; previousDueDate?: Date | null; newDueDate?: Date | null; reason?: string | null; occurredAt: Date;
};

async function advance(tx: Tx, actor: WorkflowTaskActor, task: TaskRow, binding: BindingRow, changes: Prisma.WorkflowTaskBindingUpdateInput, activity: ActivityInput) {
  if (binding.revision >= MAX_REVISION) throw PROTECTED('The workflow task revision cannot advance further.');
  const revision = binding.revision + 1n;
  await tx.workflowTaskBinding.update({ where: { id: binding.id }, data: { ...changes, revision } });
  await addActivity(tx, actor, task.id, { ...binding, revision }, activity);
}

async function addActivity(tx: Tx, actor: WorkflowTaskActor, taskId: string, binding: Pick<BindingRow, 'id' | 'clientId' | 'engagementId' | 'revision'>, activity: ActivityInput) {
  await tx.workflowTaskActivity.create({ data: {
    id: uuidv7(), firmId: actor.firmId, clientId: binding.clientId, engagementId: binding.engagementId, workTaskId: taskId,
    workflowTaskBindingId: binding.id, kind: activity.kind, actorUserId: actor.userId, assigneeUserId: activity.assigneeUserId ?? null,
    taskRevision: binding.revision, previousDueDate: activity.previousDueDate ?? null, newDueDate: activity.newDueDate ?? null,
    occurredAt: activity.occurredAt, reason: activity.reason ?? null,
  } });
}

const dateText = (value: Date | null) => value === null ? null : isoDay(dayOf(value));
const sameDate = (left: Date | null, right: Date | null) => dateText(left) === dateText(right);

// ---------------------------------------------------------------- reads

export type WorkflowTaskRow = {
  id: string; title: string; phase: string; ordinal: number; status: string; assigneeUserId: string | null;
  assigneeDisplayName: string | null; assignedRole: string | null; dueDate: string | null; plannedEffortMinutes: number | null;
  mappingVersionId: string | null; fsliCode: string | null; templateRevisionId: string | null; generation: number; revision: number;
  createdAt: string; reminderRuleId: string | null; reminderRuleRevisionId: string | null; reminderOperationId: string | null;
  reminderSource: null; canOpenReminderRule: boolean; onHold: boolean; canComplete: boolean; canChangeDueDate: boolean;
  canAssign: boolean; canCancel: boolean; canReopen: boolean; canSuspend: boolean; canResume: boolean;
  unmetTaskDependencies: number; unmetEvidencePrerequisites: number; pendingPbc?: boolean;
  appliesWhen: string | null; notApplicable: boolean; canConfirmNotApplicable: boolean;
};

/**
 * Source EngagementWorkflowTaskService.GetAsync: the authorized engagement's bound tasks by phase, ordinal and id, at most
 * 500, or one exact task. Resolve required predecessors and live evidence on
 * the same scoped snapshot for both. The command always checks again.
 */
async function taskSnapshot(tx: Tx, actor: WorkflowTaskActor, engagementId: string, taskId: string | null) {
  const engagement = await workOnEngagement(tx, actor, engagementId);
  const bindings = await tx.workflowTaskBinding.findMany({
    where: { firmId: actor.firmId, engagementId, ...(taskId === null ? {} : { workTaskId: taskId }) },
    orderBy: [{ phase: 'asc' }, { ordinal: 'asc' }, { id: 'asc' }], take: MAX_TASKS + 1,
  });
  const truncated = bindings.length > MAX_TASKS;
  if (truncated) bindings.pop();
  const tasks = new Map((await tx.workTask.findMany({
    where: { firmId: actor.firmId, clientId: engagement.clientId, engagementId, id: { in: bindings.map(b => b.workTaskId) } },
  })).map(t => [t.id, t]));
  const planItems = new Map((await tx.workflowTaskPlanReceiptItem.findMany({
    where: { firmId: actor.firmId, clientId: engagement.clientId, engagementId, workflowTaskBindingId: { in: bindings.map(b => b.id) } },
    select: { workflowTaskBindingId: true, workTaskId: true, templateRevisionId: true, templateStepId: true },
  })).map(item => [item.workflowTaskBindingId, item]));
  const conditions = new Map((await tx.workflowTemplateStep.findMany({
    where: { firmId: actor.firmId, id: { in: [...planItems.values()].map(item => item.templateStepId) }, applicabilityCondition: { not: null } },
    select: { id: true, applicabilityCondition: true },
  })).map(step => [step.id, step.applicabilityCondition]));
  const closed = await closedTasks(tx, actor.firmId, engagementId);
  const assigneeIds = [...new Set(bindings.flatMap(b => b.assigneeUserIdSnapshot ? [b.assigneeUserIdSnapshot] : []))];
  const names = new Map((await tx.user.findMany({ where: { id: { in: assigneeIds } }, select: { id: true, displayName: true, email: true } }))
    .map(u => [u.id, u.displayName ?? u.email]));
  const scope = { clientId: engagement.clientId, engagementId };
  const writable = await archiveContentState(tx, { firmId: actor.firmId, ...scope }) === 'WRITABLE';
  const manage = writable && await canManage(tx, actor, scope);
  const prerequisites = await taskPrerequisites(tx, { firmId: actor.firmId, ...scope });
  const status = uiEngagementStatus(engagement.state);
  const rows: WorkflowTaskRow[] = bindings.map(binding => {
    const unmet = prerequisites(binding.id);
    const task = tasks.get(binding.workTaskId);
    const item = planItems.get(binding.id);
    if (!task || (item && item.workTaskId !== task.id) || (!item && binding.sourceKey.startsWith('TEMPLATE:')))
      throw GATE('The workflow task binding is incomplete. Review its retained source.');
    const active = task.status === OPEN || task.status === IN_PROGRESS;
    const onHold = binding.heldAt !== null;
    const canHold = active && binding.revision < MAX_REVISION && manage;
    return {
      id: task.id, title: task.title, phase: binding.phase, ordinal: binding.ordinal, status: task.status,
      assigneeUserId: binding.assigneeUserIdSnapshot,
      assigneeDisplayName: binding.assigneeUserIdSnapshot ? names.get(binding.assigneeUserIdSnapshot) ?? null : null,
      assignedRole: binding.assignedRole, dueDate: dateText(task.dueDate), plannedEffortMinutes: binding.plannedEffortMinutes,
      mappingVersionId: task.mappingVersionId, fsliCode: task.fsliCode, templateRevisionId: item?.templateRevisionId ?? null, generation: binding.generation,
      revision: Number(binding.revision), createdAt: binding.createdAt.toISOString(), reminderRuleId: null, reminderRuleRevisionId: null,
      reminderOperationId: null, reminderSource: null, canOpenReminderRule: false, onHold,
      ...(unmet.pendingPbc ? { pendingPbc: true } : {}),
      canComplete: writable && active && !onHold && !unmet.dependencies && !unmet.evidence && (binding.assigneeUserIdSnapshot === actor.userId || manage),
      canChangeDueDate: active && manage, canAssign: active && manage, canCancel: active && manage,
      canReopen: manage && binding.revision < MAX_REVISION && (
        (task.status === CANCELLED && task.completedAt === null) ||
        (task.status === COMPLETED && task.completedAt !== null && status !== null &&
          status !== 'Completed' && status !== 'Closed' && !unmet.hasCompletedDependent)),
      canSuspend: canHold && !onHold, canResume: canHold && onHold, unmetTaskDependencies: unmet.dependencies, unmetEvidencePrerequisites: unmet.evidence,
      appliesWhen: (item && conditions.get(item.templateStepId)) ?? null, notApplicable: closed.notApplicable.has(binding.id),
      canConfirmNotApplicable: manage && binding.revision < MAX_REVISION && !!item && conditions.has(item.templateStepId) &&
        closed.cancelledBy.has(binding.id) && closed.cancelledBy.get(binding.id) !== actor.userId,
    };
  });
  return { scope, manage, view: { engagementId, tasks: rows, truncated } };
}

export async function workflowTaskWorkspace(actor: WorkflowTaskActor, engagementId: string, taskId: string | null) {
  const { scope, manage, view } = await db.$transaction(tx => taskSnapshot(tx, actor, engagementId, taskId),
    { isolationLevel: 'RepeatableRead' });
  await db.$transaction(async tx => {
    await requireWork(tx, actor, scope);
    if (manage) await requireManagement(tx, actor, scope);
    if (taskId && view.tasks.length && !await tx.workflowTaskBinding.findFirst({
      where: { ...scope, firmId: actor.firmId, workTaskId: taskId, revision: BigInt(view.tasks[0].revision) }, select: { id: true },
    })) throw STALE();
  }, { isolationLevel: 'RepeatableRead' });
  return view;
}

/** The engagement's current approved mapping: the reviewed period mapping reviewed last, then the highest version. */
async function currentApprovedMapping(client: Client, actor: WorkflowTaskActor, clientId: string, engagementId: string) {
  const mapping = await client.periodMapping.findFirst({
    where: { firmId: actor.firmId, clientId, engagementId, review: { isNot: null } },
    orderBy: [{ review: { reviewedAt: 'desc' } }, { version: 'desc' }], select: { id: true },
  });
  return mapping?.id ?? null;
}

/** Source GetMappingOptionsAsync: bounded destination codes of the current approved mapping, rechecked after the read. */
export async function workflowTaskMappingOptions(actor: WorkflowTaskActor, engagementId: string) {
  const engagement = await workOnEngagement(db, actor, engagementId);
  const mappingVersionId = await currentApprovedMapping(db, actor, engagement.clientId, engagementId);
  let fsliCodes: string[] = [], truncated = false;
  if (mappingVersionId !== null) {
    const codes = (await db.periodMappingAllocation.findMany({
      where: { mappingId: mappingVersionId }, distinct: ['destinationCode'], select: { destinationCode: true },
      orderBy: { destinationCode: 'asc' }, take: MAX_ALLOCATIONS + 1,
    })).map(row => row.destinationCode);
    truncated = codes.length > MAX_ALLOCATIONS;
    if (!truncated) fsliCodes = codes;
  }
  if (await currentApprovedMapping(db, actor, engagement.clientId, engagementId) !== mappingVersionId)
    throw refusal('revision.stale', 'The approved mapping changed while its destinations were loading. Refresh and try again.');
  await requireWork(db, actor, { clientId: engagement.clientId, engagementId });
  return { engagementId, mappingVersionId, fsliCodes, truncated };
}

/** Source GetAssigneeOptionsAsync: the team members the assignment command would accept, for a manager, by name then id. */
export async function workflowTaskAssignees(actor: WorkflowTaskActor, engagementId: string) {
  const engagement = await engagementIn(db, actor, engagementId);
  const scope = { clientId: engagement.clientId, engagementId };
  await requireManagement(db, actor, scope);
  const at = new Date();
  const team = (await db.membership.findMany({
    where: { firmId: actor.firmId, ...scope, user: { active: true, role: { in: WORK_ROLES } } },
    select: { role: true, user: { select: { id: true, role: true, displayName: true, email: true } } },
  })).filter(m => roleCapabilityAllowed(m.role, 'FIELDWORK_WRITE', m.user.role)).map(m => m.user);
  const grants = await db.roleGrant.findMany({
    where: { firmId: actor.firmId, userId: { in: team.map(u => u.id) }, capability: 'FIELDWORK_WRITE', grantedAt: { lte: at }, revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
    select: { userId: true, firmId: true, clientId: true, engagementId: true, revokedAt: true, expiresAt: true },
  });
  const covered = new Set(grants.filter(g => isActive(g, at) && grantCoversScope(g, { firmId: actor.firmId, ...scope })).map(g => g.userId));
  const options = team.filter(u => covered.has(u.id)).map(u => ({ userId: u.id, displayName: u.displayName ?? u.email }))
    .sort((a, b) => a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0)
    .slice(0, MAX_ASSIGNEES);
  await requireManagement(db, actor, scope);
  return options;
}

/** Source EnsureTaskScopeAsync: the actor works on the engagement and the task is bound to it. */
export async function ensureWorkflowTaskScope(actor: WorkflowTaskActor, engagementId: string, taskId: string) {
  await workOnEngagement(db, actor, engagementId);
  const bound = await db.workflowTaskBinding.count({ where: { firmId: actor.firmId, engagementId, workTaskId: taskId } });
  if (bound === 0) throw denied();
}

export type WorkflowTaskActivityRequest = {
  from: number | null; to: number | null; afterOccurredAt: Date | null; afterActivityId: string | null; pageSize: number;
};

/** Source WorkflowTaskActivityQuery: a bounded UTC-day window of one bound task's activity, newest first, keyset paged. */
export async function workflowTaskActivity(actor: WorkflowTaskActor, engagementId: string, taskId: string, request: WorkflowTaskActivityRequest) {
  if (!Number.isInteger(request.pageSize) || request.pageSize < 1 || request.pageSize > 100 ||
      (request.from === null) !== (request.to === null) || (request.afterOccurredAt === null) !== (request.afterActivityId === null))
    throw refusal('workflow.activity-invalid', 'Choose a page size from 1 to 100 and complete both date and cursor values when supplied.');
  const today = dayOf(new Date());
  const from = request.from ?? today - (ACTIVITY_DAYS - 1), to = request.to ?? today;
  if (to < from || to > today || to - from >= ACTIVITY_DAYS)
    throw refusal('workflow.activity-invalid', 'Choose a UTC date range no longer than 90 days.');
  const engagement = await workOnEngagement(db, actor, engagementId);
  if (await db.workflowTaskBinding.count({ where: { firmId: actor.firmId, engagementId, workTaskId: taskId } }) === 0) throw denied();
  const after = request.afterOccurredAt === null ? {} : { OR: [
    { occurredAt: { lt: request.afterOccurredAt } }, { occurredAt: request.afterOccurredAt, id: { lt: request.afterActivityId! } },
  ] };
  const rows = await db.workflowTaskActivity.findMany({
    where: { firmId: actor.firmId, engagementId, workTaskId: taskId, occurredAt: { gte: dateOfDay(from), lt: dateOfDay(to + 1) }, ...after },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: request.pageSize + 1,
  });
  const hasMore = rows.length > request.pageSize;
  if (hasMore) rows.pop();
  const userIds = [...new Set(rows.flatMap(row => row.assigneeUserId ? [row.actorUserId, row.assigneeUserId] : [row.actorUserId]))];
  const names = new Map((await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, displayName: true, email: true } }))
    .map(u => [u.id, u.displayName ?? u.email]));
  const events = rows.map(row => ({
    id: row.id, kind: row.kind, sourceLabel: 'Operational Task', actorDisplayName: names.get(row.actorUserId) ?? '',
    assigneeDisplayName: row.assigneeUserId ? names.get(row.assigneeUserId) ?? null : null, taskRevision: Number(row.taskRevision),
    previousDueDate: dateText(row.previousDueDate), newDueDate: dateText(row.newDueDate), occurredAt: row.occurredAt.toISOString(), reason: row.reason,
  }));
  await requireWork(db, actor, { clientId: engagement.clientId, engagementId });
  const last = rows.at(-1);
  return {
    engagementId, taskId, from: isoDay(from), to: isoDay(to), events, hasMore,
    nextCursor: hasMore && last ? { occurredAt: last.occurredAt.toISOString(), activityId: last.id } : null,
  };
}

// ---------------------------------------------------------------- commands

export type WorkflowTaskCreateRequest = {
  title: string | null; phase: string | null; ordinal: number; dueDate: number | null; plannedEffortMinutes: number | null;
  assigneeUserId: string | null; mappingVersionId: string | null; fsliCode: string | null; assignedRole: string | null; idempotencyKey: string;
};

const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const blank = (value: string | null) => value === null || trimText(value) === '';

/** Source CreateRequestDigest: SHA-256 of the System.Text.Json form of the request core, lower-case hex. */
function creationDigest(engagementId: string, title: string, request: WorkflowTaskCreateRequest, assignedRole: string | null) {
  return dotnetJsonHash({
    engagementId, title, phase: request.phase, ordinal: request.ordinal,
    dueDate: request.dueDate === null ? null : isoDay(request.dueDate), plannedEffortMinutes: request.plannedEffortMinutes,
    assigneeUserId: request.assigneeUserId, mappingVersionId: request.mappingVersionId,
    fsliCode: blank(request.fsliCode) ? null : trimText(request.fsliCode!), assignedRole,
  });
}

/** Called only after locking the engagement's firm/client and checking work authority.
 * Both manual creation and an approved template plan use the same activity ledger. */
export async function insertBoundTask(tx: Tx, actor: WorkflowTaskActor, scope: Scope, request: {
  title: string; phase: string; ordinal: number; dueDate: number | null; plannedEffortMinutes: number | null;
  assigneeUserId: string | null; mappingVersionId: string | null; fsliCode: string | null; assignedRole: string | null;
  sourceKey: string; digest: string;
}, template?: { requiredTask: boolean }) {
  const { title, assignedRole, sourceKey, digest, fsliCode } = request;
  if (request.assigneeUserId !== null) await eligibleAssignee(tx, actor, request.assigneeUserId, scope);

  const { engagementId } = scope;
  const createdAt = new Date();
  const taskId = uuidv7(), bindingId = uuidv7();
  await tx.workTask.create({ data: {
    id: taskId, firmId: actor.firmId, clientId: scope.clientId, engagementId, title, assigneeUserId: request.assigneeUserId,
    dueDate: request.dueDate === null ? null : dateOfDay(request.dueDate), mappingVersionId: fsliCode === null ? null : request.mappingVersionId,
    fsliCode, createdAt, status: request.assigneeUserId !== null ? IN_PROGRESS : OPEN,
  } });
  const binding = { id: bindingId, clientId: scope.clientId, engagementId, revision: 1n };
  await tx.workflowTaskBinding.create({ data: {
    ...binding, firmId: actor.firmId, workTaskId: taskId, phase: request.phase, ordinal: request.ordinal, sourceKey,
    creationRequestDigest: digest, generation: 1, plannedEffortMinutes: request.plannedEffortMinutes, dueDatePolicy: template && request.dueDate !== null ? 'TEMPLATE_OFFSET' : 'MANUAL',
    assignedRole, assigneeUserIdSnapshot: request.assigneeUserId, assignmentSource: template ? 'TEMPLATE' : 'MANUAL', requiredTask: template?.requiredTask ?? null,
    createdAt, createdByUserId: actor.userId,
  } });
  await addActivity(tx, actor, taskId, binding, { kind: Kind.Created, occurredAt: createdAt });
  if (request.assigneeUserId !== null)
    await addActivity(tx, actor, taskId, binding, { kind: Kind.Assigned, assigneeUserId: request.assigneeUserId, occurredAt: new Date(createdAt.getTime() + 1) });
  return { taskId, bindingId };
}

/**
 * Source EngagementWorkflowTaskService.CreateAsync and PracticeTimeService.CreateTaskCoreAsync for a manual workflow task.
 * The request key makes a retry return the first task; the same key with different content conflicts.
 */
export async function createWorkflowTask(actor: WorkflowTaskActor, engagementId: string, request: WorkflowTaskCreateRequest): Promise<string> {
  const title = request.title === null ? '' : trimText(request.title);
  if (title === '' || title.length > 300) throw refusal(INVALID, 'Enter a task title of 1 to 300 characters.');
  if (request.phase === null || !WORKFLOW_TASK_PHASES.includes(request.phase) || request.ordinal < 1 || request.ordinal > 100000)
    throw refusal(INVALID, 'Choose a valid workflow phase and positive ordering number.');
  if (request.plannedEffortMinutes !== null && (request.plannedEffortMinutes < 1 || request.plannedEffortMinutes > 1_000_000))
    throw refusal(INVALID, 'Planned effort must be between 1 and 1,000,000 minutes.');
  if (request.idempotencyKey === EMPTY_GUID) throw refusal(INVALID, 'A stable task request key is required.');
  const assignedRole = blank(request.assignedRole) ? null : trimText(request.assignedRole!);
  if (assignedRole !== null && !STAFFING_LEVELS.includes(assignedRole))
    throw refusal(INVALID, 'Choose a supported staffing level for the optional role requirement.');
  const engagement = await workOnEngagement(db, actor, engagementId);
  if ((request.mappingVersionId !== null) !== !blank(request.fsliCode))
    throw refusal('time.invalid', 'An FSLI attribution requires an engagement, approved mapping version and destination code together.');
  const sourceKey = `MANUAL:${request.idempotencyKey.replaceAll('-', '')}`;
  const digest = creationDigest(engagementId, title, request, assignedRole);
  const scope = { clientId: engagement.clientId, engagementId };

  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    const current = await tx.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId }, select: { clientId: true } });
    if (!current || current.clientId !== engagement.clientId) throw denied();
    await lockClient(tx, actor.firmId, engagement.clientId);
    await requireWork(tx, actor, scope);
    const previous = await tx.workflowTaskBinding.findFirst({ where: { firmId: actor.firmId, engagementId, sourceKey, generation: 1 } });
    if (previous) {
      if (previous.creationRequestDigest === digest) return previous.workTaskId;
      throw refusal('idempotency.conflict', 'This task request key was already used for different content.');
    }
    await requireWritable(tx, actor.firmId, scope);
    let fsliCode: string | null = null;
    if (request.mappingVersionId !== null) {
      const approved = await currentApprovedMapping(tx, actor, engagement.clientId, engagementId);
      if (approved === null || approved !== request.mappingVersionId)
        throw GATE('Refresh the engagement and select its current approved FSLI mapping.');
      const requested = trimText(request.fsliCode!);
      const allocation = requested.length === 0 || requested.length > 100 ? null : await tx.periodMappingAllocation.findFirst({
        where: { mappingId: approved, destinationCode: requested }, select: { destinationCode: true },
      });
      if (!allocation) throw GATE('Choose a destination present in the current approved engagement mapping.');
      fsliCode = allocation.destinationCode;
    }
    const { taskId } = await insertBoundTask(tx, actor, scope, {
      ...request, title, phase: request.phase!, fsliCode, assignedRole, sourceKey, digest,
    });
    return taskId;
  });
}

/** Source SetAssigneeAsync with a reviewed revision: a manager assigns an unassigned task or reassigns an assigned one. */
export function setWorkflowTaskAssignee(actor: WorkflowTaskActor, taskId: string, assigneeUserId: string, reassign: boolean, expectedRevision: number) {
  return db.$transaction(async tx => {
    const task = await lockedTask(tx, actor, taskId);
    const scope = scopeOf(task);
    await requireManagement(tx, actor, scope);
    const binding = await lockedBinding(tx, actor, taskId);
    if (!binding || binding.revision !== BigInt(expectedRevision)) throw STALE();
    if (task.status === COMPLETED || task.status === CANCELLED) throw PROTECTED('A closed task cannot be assigned.');
    if (!reassign && task.assigneeUserId !== null) throw PROTECTED('The task is already assigned; use reassign.');
    await eligibleAssignee(tx, actor, assigneeUserId, scope);
    if (reassign && task.assigneeUserId === assigneeUserId) return true;
    await requireWritable(tx, actor.firmId, scope);
    await tx.workTask.update({ where: { id: task.id }, data: { assigneeUserId, ...(task.status === OPEN ? { status: IN_PROGRESS } : {}) } });
    await advance(tx, actor, task, binding, { assigneeUserIdSnapshot: assigneeUserId, assignmentSource: reassign ? 'MANUAL_REASSIGNMENT' : 'MANUAL' },
      { kind: reassign ? Kind.Reassigned : Kind.Assigned, assigneeUserId, occurredAt: new Date() });
    return true;
  });
}

/** Source CompleteTaskCoreAsync with a reviewed revision: the assignee or a manager completes an active task not on hold. */
export function completeWorkflowTask(actor: WorkflowTaskActor, taskId: string, expectedRevision: number) {
  return db.$transaction(async tx => {
    const task = await lockedTask(tx, actor, taskId);
    const scope = scopeOf(task);
    await requireWork(tx, actor, scope);
    const binding = await lockedBinding(tx, actor, taskId);
    if (!binding || binding.revision !== BigInt(expectedRevision)) throw STALE();
    if (task.status === COMPLETED) return true;
    if (task.status === CANCELLED) throw PROTECTED('A cancelled task cannot be completed.');
    if (binding.heldAt !== null) throw GATE('Resume the task before completing it.');
    const unmet = (await taskPrerequisites(tx, { firmId: actor.firmId, ...scope }))(binding.id);
    if (unmet.dependencies || unmet.evidence)
      throw GATE('A required prerequisite is not currently complete. Resolve its current evidence before completing this task.');
    await requireWork(tx, actor, scope);
    if (task.assigneeUserId !== actor.userId && !await canManage(tx, actor, scope))
      throw refusal('scope.denied', 'Only the assignee or an authorized manager can complete this task.');
    if (binding.revision >= MAX_REVISION) throw PROTECTED('The workflow task revision cannot advance further.');
    await requireWritable(tx, actor.firmId, scope);
    const completedAt = new Date();
    await tx.workTask.update({ where: { id: task.id }, data: { status: COMPLETED, completedAt } });
    await advance(tx, actor, task, binding, {}, { kind: Kind.Completed, occurredAt: completedAt });
    return true;
  });
}

/** Source ChangeWorkflowTaskDueDateCoreAsync: a manager changes or clears an active task's due date. */
export function changeWorkflowTaskDueDate(actor: WorkflowTaskActor, taskId: string, dueDay: number | null, expectedRevision: number) {
  return db.$transaction(async tx => {
    const task = await lockedTask(tx, actor, taskId);
    await requireManagement(tx, actor, scopeOf(task));
    const binding = await lockedBinding(tx, actor, taskId);
    if (!binding) throw PROTECTED('Only a bound workflow task has a revisioned due date.');
    if (binding.revision !== BigInt(expectedRevision)) throw STALE();
    if (task.status === COMPLETED || task.status === CANCELLED) throw PROTECTED("A closed task's due date cannot be changed.");
    const dueDate = dueDay === null ? null : dateOfDay(dueDay);
    if (sameDate(task.dueDate, dueDate)) return true;
    if (binding.revision >= MAX_REVISION) throw PROTECTED('The workflow task revision cannot advance further.');
    await requireWritable(tx, actor.firmId, scopeOf(task));
    await tx.workTask.update({ where: { id: task.id }, data: { dueDate } });
    await advance(tx, actor, task, binding, {}, { kind: Kind.DueDateChanged, previousDueDate: task.dueDate, newDueDate: dueDate, occurredAt: new Date() });
    return true;
  });
}

/** A reason of 1 to 2000 characters after the .NET trim. */
function reasonOf(reason: string | null, expectedRevision: number, message: string) {
  const normalized = reason === null ? '' : trimText(reason);
  if (expectedRevision < 1 || normalized === '' || normalized.length > 2000) throw refusal(INVALID, message);
  return normalized;
}

/**
 * Source recovery of an unknown committed response: when the binding already moved past the reviewed revision, the one
 * activity of this kind at the next revision answers the retry, but only for the same actor and reason.
 */
async function recovered(tx: Tx, actor: WorkflowTaskActor, task: TaskRow, binding: BindingRow, kind: string, expectedRevision: number,
  reason: string, noun: string): Promise<boolean> {
  if (binding.revision < BigInt(expectedRevision) + 1n) return false;
  const prior = await tx.workflowTaskActivity.findMany({
    where: { firmId: actor.firmId, clientId: task.clientId!, engagementId: task.engagementId!, workTaskId: task.id,
      workflowTaskBindingId: binding.id, kind, taskRevision: BigInt(expectedRevision) + 1n },
    select: { actorUserId: true, reason: true }, take: 2,
  });
  if (prior.length > 1) throw PROTECTED(`The workflow task has conflicting ${noun} history.`);
  if (prior.length === 0) return false;
  if (prior[0].actorUserId === actor.userId && prior[0].reason === reason) return true;
  throw refusal('idempotency.conflict', `This ${noun} revision was already used for different content.`);
}

/** Source CancelWorkflowTaskCoreAsync: a manager cancels an active task with a reason; a cancelled task is no longer held. */
export function cancelWorkflowTask(actor: WorkflowTaskActor, taskId: string, reason: string | null, expectedRevision: number) {
  const normalized = reasonOf(reason, expectedRevision, 'Enter a cancellation reason of 1 to 2000 characters.');
  return db.$transaction(async tx => {
    const task = await lockedTask(tx, actor, taskId);
    const scope = scopeOf(task);
    await requireManagement(tx, actor, scope);
    const binding = await lockedBinding(tx, actor, taskId);
    if (!binding) throw PROTECTED('Only a bound workflow task can be cancelled.');
    if (await recovered(tx, actor, task, binding, Kind.Cancelled, expectedRevision, normalized, 'cancellation')) return true;
    if (binding.revision !== BigInt(expectedRevision)) throw STALE();
    if (task.status !== OPEN && task.status !== IN_PROGRESS) throw PROTECTED('Only an open or in-progress task can be cancelled.');
    if (binding.revision >= MAX_REVISION) throw PROTECTED('The workflow task revision cannot advance further.');
    await requireManagement(tx, actor, scope);
    await requireWritable(tx, actor.firmId, scope);
    await tx.workTask.update({ where: { id: task.id }, data: { status: CANCELLED } });
    await advance(tx, actor, task, binding, { heldAt: null, holdReason: null }, { kind: Kind.Cancelled, reason: normalized, occurredAt: new Date() });
    return true;
  });
}

/**
 * A second manager confirms that a cancelled conditional task does not apply (docs/parity D-P109). It then no longer counts, and
 * the tasks after it may go on. Reopening the task ends the confirmation.
 */
export function confirmWorkflowTaskNotApplicable(actor: WorkflowTaskActor, taskId: string, reason: string | null, expectedRevision: number) {
  const normalized = reasonOf(reason, expectedRevision, 'Say in 1 to 2000 characters why the task does not apply.');
  return db.$transaction(async tx => {
    const task = await lockedTask(tx, actor, taskId);
    const scope = scopeOf(task);
    await requireManagement(tx, actor, scope);
    const binding = await lockedBinding(tx, actor, taskId);
    if (!binding) throw PROTECTED('Only a task from a template can be confirmed as not applicable.');
    if (await recovered(tx, actor, task, binding, Kind.NotApplicable, expectedRevision, normalized, 'confirmation')) return true;
    if (binding.revision !== BigInt(expectedRevision)) throw STALE();
    const item = await tx.workflowTaskPlanReceiptItem.findFirst({
      where: { firmId: actor.firmId, ...scope, workflowTaskBindingId: binding.id, workTaskId: task.id }, select: { templateStepId: true } });
    const conditional = item && await tx.workflowTemplateStep.count({
      where: { firmId: actor.firmId, id: item.templateStepId, requiredTask: true, applicabilityCondition: { not: null } } });
    if (!conditional) throw PROTECTED('Only a task with a condition can be confirmed as not applicable.');
    const { notApplicable, cancelledBy } = await closedTasks(tx, actor.firmId, scope.engagementId);
    if (notApplicable.has(binding.id)) throw PROTECTED('Somebody has already confirmed that this task does not apply.');
    const canceller = cancelledBy.get(binding.id);
    if (!canceller) throw PROTECTED('Cancel the task with a reason first. A second person then confirms it.');
    if (canceller === actor.userId) throw refusal('scope.denied', 'Somebody else confirms the task that you cancelled.');
    if (binding.revision >= MAX_REVISION) throw PROTECTED('The workflow task revision cannot advance further.');
    await requireManagement(tx, actor, scope);
    await requireWritable(tx, actor.firmId, scope);
    await advance(tx, actor, task, binding, {}, { kind: Kind.NotApplicable, reason: normalized, occurredAt: new Date() });
    return true;
  });
}

/** Source HoldWorkflowTaskCoreAsync: a manager puts an active task on hold, or resumes it, with a reason. */
export function holdWorkflowTask(actor: WorkflowTaskActor, taskId: string, hold: boolean, reason: string | null, expectedRevision: number) {
  const normalized = reasonOf(reason, expectedRevision, `Enter a reason for ${hold ? 'putting on hold' : 'resuming'} of 1 to 2000 characters.`);
  return db.$transaction(async tx => {
    const task = await lockedTask(tx, actor, taskId);
    const scope = scopeOf(task);
    await requireManagement(tx, actor, scope);
    const binding = await lockedBinding(tx, actor, taskId);
    if (!binding) throw PROTECTED('Only a bound workflow task can be put on hold or resumed.');
    const kind = hold ? Kind.Suspended : Kind.Resumed;
    if (await recovered(tx, actor, task, binding, kind, expectedRevision, normalized, 'hold')) return true;
    if (binding.revision !== BigInt(expectedRevision)) throw STALE();
    if (task.status !== OPEN && task.status !== IN_PROGRESS) throw PROTECTED('Only an open or in-progress task can be put on hold or resumed.');
    if (hold === (binding.heldAt !== null)) throw PROTECTED(hold ? 'The task is already on hold.' : 'The task is not on hold.');
    if (binding.revision >= MAX_REVISION) throw PROTECTED('The workflow task revision cannot advance further.');
    await requireManagement(tx, actor, scope);
    await requireWritable(tx, actor.firmId, scope);
    const now = new Date();
    await advance(tx, actor, task, binding, { heldAt: hold ? now : null, holdReason: hold ? normalized : null }, { kind, reason: normalized, occurredAt: now });
    return true;
  });
}

/**
 * Source ReopenWorkflowTaskCoreAsync: a manager reopens a cancelled task, or returns a completed task to active work for
 * correction unless its engagement is completed or closed or a completed task requires it (D-P48). The client lock
 * serializes this with dependent completion. The original completion stays in the activity.
 */
export function reopenWorkflowTask(actor: WorkflowTaskActor, taskId: string, reason: string | null, expectedRevision: number) {
  const normalized = reasonOf(reason, expectedRevision, 'Enter a reason for reopening of 1 to 2000 characters.');
  return db.$transaction(async tx => {
    const task = await lockedTask(tx, actor, taskId);
    const scope = scopeOf(task);
    await requireManagement(tx, actor, scope);
    const binding = await lockedBinding(tx, actor, taskId);
    if (!binding) throw PROTECTED('Only a bound workflow task can be reopened.');
    if (await recovered(tx, actor, task, binding, Kind.Reopened, expectedRevision, normalized, 'reopening')) return true;
    if (binding.revision !== BigInt(expectedRevision)) throw STALE();
    const correcting = task.status === COMPLETED && task.completedAt !== null;
    if (!correcting && (task.status !== CANCELLED || task.completedAt !== null))
      throw PROTECTED('Only a completed task, or a cancelled task without completed-work evidence, can be reopened.');
    if (binding.revision >= MAX_REVISION) throw PROTECTED('The workflow task revision cannot advance further.');
    if (correcting) {
      const engagement = await tx.engagement.findFirst({ where: { id: scope.engagementId, firmId: actor.firmId }, select: { state: true } });
      const status = engagement ? uiEngagementStatus(engagement.state) : null;
      if (status === null || status === 'Completed' || status === 'Closed')
        throw PROTECTED('Completed work in a completed or closed engagement cannot be reopened.');
      if (await hasCompletedDependent(tx, actor.firmId, scope.engagementId, binding.id))
        throw GATE('A task that depends on this one is already completed. Reopen the dependent task first.');
    }
    await requireManagement(tx, actor, scope);
    await requireWritable(tx, actor.firmId, scope);
    await tx.workTask.update({ where: { id: task.id }, data: { status: OPEN, completedAt: null } });
    await advance(tx, actor, task, binding, {}, { kind: Kind.Reopened, reason: normalized, occurredAt: new Date() });
    return true;
  });
}

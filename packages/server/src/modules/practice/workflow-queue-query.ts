import { createHash } from 'node:crypto';

/**
 * The bounded native queue rules from AuditSphere bf9f4413, WorkflowTaskQueueQuery. The caller owns
 * authorization, proof of complete source coverage, and all live capability/dependency/evidence fields.
 */
export type NativeWorkflowQueueView =
  'MY_TASKS' | 'TEAM' | 'DUE_TODAY' | 'UPCOMING' | 'OVERDUE' | 'COMPLETED' | 'CANCELLED' | 'ON_HOLD';
type UnsupportedWorkflowQueueView = 'WAITING_FOR_CLIENT' | 'CHANGES_REQUIRED' | 'UNDER_REVIEW';
export type WorkflowQueueView = NativeWorkflowQueueView | UnsupportedWorkflowQueueView;

export type WorkflowQueueRequest = {
  view: WorkflowQueueView;
  clientFilterId: string | null;
  engagementFilterId: string | null;
  assigneeUserId: string | null;
  unassignedOnly: boolean;
  pageSize: number;
  includeSummary: boolean;
  afterDueDate: string | null;
  afterTaskId: string | null;
  afterContextKey: string | null;
};
export type WorkflowQueueTask = {
  taskId: string;
  clientId: string;
  engagementId: string;
  assigneeUserId: string | null;
  dueDate: string | null;
  taskStatus: string;
  onHold: boolean;
};
type QueueFailure =
  | { ok: false; status: 400; code: 'workflow.queue-invalid'; message: string }
  | { ok: false; status: 409; code: 'workflow.queue-evidence-unsupported'; message: string };
export type WorkflowQueueResult<T> = { ok: true; value: T } | QueueFailure;
export type WorkflowQueuePage<T extends WorkflowQueueTask> = {
  view: NativeWorkflowQueueView;
  tasks: T[];
  hasMore: boolean;
  nextCursor: { dueDate: string | null; taskId: string; contextKey: string } | null;
  summary: null;
};

const nativeViews = new Set<string>(['MY_TASKS', 'TEAM', 'DUE_TODAY', 'UPCOMING', 'OVERDUE', 'COMPLETED', 'CANCELLED', 'ON_HOLD']);
const unavailableViews = new Set<string>(['WAITING_FOR_CLIENT', 'CHANGES_REQUIRED', 'UNDER_REVIEW']);
const taskStates = new Set(['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const emptyGuid = '00000000-0000-0000-0000-000000000000';
const context = /^[a-f0-9]{64}$/i;
const dayMs = 86_400_000;

const isGuid = (value: unknown): value is string => typeof value === 'string' && guid.test(value) && value !== emptyGuid;
const optionalGuid = (value: unknown): string | null | undefined =>
  value === undefined ? null : isGuid(value) ? value.toLowerCase() : undefined;
const optionalBoolean = (value: unknown): boolean | undefined => {
  if (value === undefined) return false;
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' ? true : normalized === 'false' ? false : undefined;
};
const isNativeView = (value: string): value is NativeWorkflowQueueView => nativeViews.has(value);
const isKnownView = (value: string): value is WorkflowQueueView => isNativeView(value) || unavailableViews.has(value);
const invalid = (message = 'Choose a supported queue view, page size from 1 to 100, and a valid task cursor.'): QueueFailure =>
  ({ ok: false, status: 400, code: 'workflow.queue-invalid', message });
const unsupported = (message: string): QueueFailure =>
  ({ ok: false, status: 409, code: 'workflow.queue-evidence-unsupported', message });

/** Convert exactly one Gregorian calendar day, independent of server or browser timezone. */
function calendarDay(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), date = Number(match[3]);
  if (!year || month < 1 || month > 12 || date < 1 || date > 31) return null;
  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, date);
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date ? utc.getTime() / dayMs : null;
}

export function parseWorkflowQueueRequest(raw: Record<string, unknown>, actorUserId: string): WorkflowQueueResult<WorkflowQueueRequest> {
  const view = raw['view'] === undefined ? 'MY_TASKS' :
    typeof raw['view'] === 'string' ? raw['view'].trim().toUpperCase() : '';
  const pageSize = raw['pageSize'] === undefined ? 50 :
    typeof raw['pageSize'] === 'string' && /^[+]?\d{1,9}$/.test(raw['pageSize'].trim()) ? Number(raw['pageSize']) : 0;
  const assigneeUserId = optionalGuid(raw['assigneeUserId']);
  const clientFilterId = optionalGuid(raw['clientFilterId']);
  const engagementFilterId = optionalGuid(raw['engagementFilterId']);
  const afterTaskId = optionalGuid(raw['afterTaskId']);
  const unassignedOnly = optionalBoolean(raw['unassignedOnly']);
  const includeSummary = optionalBoolean(raw['includeSummary']);
  const rawDate = raw['afterDueDate'];
  const afterDueDate = rawDate === undefined ? null :
    typeof rawDate === 'string' && calendarDay(rawDate) !== null ? rawDate : undefined;
  const rawKey = raw['afterContextKey'];
  const afterContextKey = rawKey === undefined ? null : typeof rawKey === 'string' && context.test(rawKey) ? rawKey.toUpperCase() : undefined;
  if (!isKnownView(view) || pageSize < 1 || pageSize > 100 || !isGuid(actorUserId) ||
      assigneeUserId === undefined || clientFilterId === undefined || engagementFilterId === undefined ||
      afterTaskId === undefined || afterDueDate === undefined || afterContextKey === undefined ||
      unassignedOnly === undefined || includeSummary === undefined ||
      (afterTaskId === null && afterDueDate !== null) || (afterTaskId === null) !== (afterContextKey === null) ||
      (unassignedOnly && assigneeUserId !== null) || (view === 'MY_TASKS' && (unassignedOnly ||
        (assigneeUserId !== null && assigneeUserId !== actorUserId.toLowerCase()))))
    return invalid();
  return { ok: true, value: { view, clientFilterId, engagementFilterId, assigneeUserId, unassignedOnly,
    pageSize, includeSummary, afterDueDate, afterTaskId, afterContextKey } };
}

/** Bind keyset continuation to a single actor, UTC day and complete current authority/filter context. */
export function workflowQueueContext(actorFirmId: string, actorUserId: string, request: WorkflowQueueRequest,
  today: string, authorityFingerprint: string): string {
  return createHash('sha256').update(JSON.stringify([
    'native-work-queue-v1', actorFirmId.toLowerCase(), actorUserId.toLowerCase(), request.view, today,
    request.clientFilterId, request.engagementFilterId, request.assigneeUserId, request.unassignedOnly, authorityFingerprint,
  ])).digest('hex').toUpperCase();
}

function includeIn(view: NativeWorkflowQueueView, task: WorkflowQueueTask, actorUserId: string, today: number): boolean {
  const active = task.taskStatus === 'OPEN' || task.taskStatus === 'IN_PROGRESS';
  switch (view) {
    case 'MY_TASKS': return active && !task.onHold && task.assigneeUserId?.toLowerCase() === actorUserId;
    case 'TEAM': return active;
    case 'ON_HOLD': return active && task.onHold;
    case 'COMPLETED': return task.taskStatus === 'COMPLETED';
    case 'CANCELLED': return task.taskStatus === 'CANCELLED';
    default: {
      const due = calendarDay(task.dueDate);
      if (!active || task.onHold || due === null) return false;
      if (view === 'DUE_TODAY') return due === today;
      if (view === 'OVERDUE') return due < today;
      return due > today && due <= today + 7;
    }
  }
}

function comparePosition(leftDate: string | null, leftId: string, rightDate: string | null, rightId: string): number {
  if (leftDate !== rightDate) {
    if (leftDate === null) return 1;
    if (rightDate === null) return -1;
    return leftDate < rightDate ? -1 : 1;
  }
  const left = leftId.toLowerCase(), right = rightId.toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The complete proven population must already be authorized, before pagination or this list-only selection. */
export function projectWorkflowQueue<T extends WorkflowQueueTask>(request: WorkflowQueueRequest, input: {
  actorUserId: string; today: string; contextKey: string; rows: readonly T[]; populationComplete: boolean;
}): WorkflowQueueResult<WorkflowQueuePage<T>> {
  const today = calendarDay(input.today);
  if (today === null || !context.test(input.contextKey) || !isGuid(input.actorUserId)) return invalid();
  if (request.afterTaskId !== null && request.afterContextKey?.toUpperCase() !== input.contextKey.toUpperCase())
    return invalid('The queue cursor does not match the current filters. Reset the queue filters and start again.');
  const { view } = request;
  if (!isNativeView(view))
    return unsupported('This view requires authoritative client-request or procedure review records. Open it in the original AuditSphere.');
  if (!input.populationComplete)
    return unsupported('The full authorized task population cannot be verified in this workspace. No partial page or counts were returned.');
  const scoped = input.rows.filter(task =>
    (request.clientFilterId === null || task.clientId.toLowerCase() === request.clientFilterId) &&
    (request.engagementFilterId === null || task.engagementId.toLowerCase() === request.engagementFilterId));
  const ids = new Set<string>();
  for (const task of scoped) {
    if (!isGuid(task.taskId) || ids.has(task.taskId.toLowerCase()) || !isGuid(task.clientId) || !isGuid(task.engagementId) ||
        (task.assigneeUserId !== null && !isGuid(task.assigneeUserId)) || !taskStates.has(task.taskStatus) ||
        (task.dueDate !== null && calendarDay(task.dueDate) === null) || typeof task.onHold !== 'boolean')
      return unsupported('The authorized workload contains unsupported or inconsistent task records.');
    ids.add(task.taskId.toLowerCase());
  }
  const matching = scoped.filter(task =>
    includeIn(view, task, input.actorUserId.toLowerCase(), today) &&
    (request.assigneeUserId === null || task.assigneeUserId?.toLowerCase() === request.assigneeUserId) &&
    (!request.unassignedOnly || task.assigneeUserId === null) &&
    (request.afterTaskId === null ||
      comparePosition(task.dueDate, task.taskId, request.afterDueDate, request.afterTaskId) > 0));
  matching.sort((a, b) => comparePosition(a.dueDate, a.taskId, b.dueDate, b.taskId));
  const hasMore = matching.length > request.pageSize;
  const tasks = matching.slice(0, request.pageSize);
  const last = tasks.at(-1);
  return { ok: true, value: { view, tasks, hasMore,
    nextCursor: hasMore && last ? { dueDate: last.dueDate, taskId: last.taskId, contextKey: input.contextKey.toUpperCase() } : null,
    // Angular only displays a summary when all seven authoritative counts are available.
    summary: null,
  } };
}

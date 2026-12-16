import { refusal } from './billing.js';
import { parseDay, trimText } from './resource-planning.js';
import { parseReminderInstant } from './workflow-reminder-rules-input.js';
import type { WorkflowDependencyChangeRequest } from './workflow-dependencies.js';
import type { WorkflowTaskActivityRequest, WorkflowTaskCreateRequest } from './workflow-tasks.js';

/**
 * Request decoding for the engagement workflow-task routes (source UiEndpoints.WorkflowTasks input records bound by
 * System.Text.Json web defaults). Field names match case-insensitively and a value of the wrong type refuses the request.
 * A missing member takes the record's default (null, 0 or the empty GUID); an explicit null for a non-nullable value
 * member is refused, as the binder does. A long revision must be a safe integer, which every stored revision is (D-P46).
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';

const invalid = () => refusal('request.invalid', 'The request is invalid.');
/** Source UiEndpoints.Invalid: request.invalid with the route's own message. */
const invalidInput = (message: string) => refusal('request.invalid', message);
type Fields = Map<string, unknown>;

function fieldsOf(body: unknown): Fields {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  return new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
}

function text(fields: Fields, name: string): string | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid();
  return value;
}

function int32(fields: Fields, name: string): number | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) throw invalid();
  return value;
}

function int64(fields: Fields, name: string): number | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw invalid();
  return value;
}

function guid(fields: Fields, name: string): string | null {
  const value = text(fields, name);
  if (value === null) return null;
  if (!GUID.test(value)) throw invalid();
  return value.toLowerCase();
}

function notNull<T>(fields: Fields, name: string, read: (fields: Fields, name: string) => T): T {
  if (fields.get(name) === null) throw invalid();
  return read(fields, name);
}

const revisionOf = (fields: Fields) => notNull(fields, 'expectedrevision', int64) ?? 0;
const blank = (value: string | null) => value === null || trimText(value) === '';

/** Source TryDate on an optional route date: blank means none; anything else must be exactly yyyy-MM-dd. */
function dueDateOf(fields: Fields): number | null {
  const value = text(fields, 'duedate');
  if (blank(value)) return null;
  const day = parseDay(value!);
  if (day === null) throw invalidInput('Enter the due date as a date.');
  return day;
}

/** Source WorkflowTaskCreateInput; the route parses the due date before the service sees the request. */
export function workflowTaskCreateInput(body: unknown): WorkflowTaskCreateRequest {
  const fields = fieldsOf(body);
  return {
    title: text(fields, 'title'), phase: text(fields, 'phase'), ordinal: notNull(fields, 'ordinal', int32) ?? 0,
    dueDate: dueDateOf(fields), plannedEffortMinutes: int32(fields, 'plannedeffortminutes'), assigneeUserId: guid(fields, 'assigneeuserid'),
    mappingVersionId: guid(fields, 'mappingversionid'), fsliCode: text(fields, 'fslicode'), assignedRole: text(fields, 'assignedrole'),
    idempotencyKey: notNull(fields, 'idempotencykey', guid) ?? EMPTY_GUID,
  };
}

/** Source WorkflowTaskAssignmentInput(AssigneeUserId, ExpectedRevision). */
export function workflowTaskAssignmentInput(body: unknown) {
  const fields = fieldsOf(body);
  return { assigneeUserId: notNull(fields, 'assigneeuserid', guid) ?? EMPTY_GUID, expectedRevision: revisionOf(fields) };
}

/** Source WorkflowTaskCompletionInput(ExpectedRevision). */
export function workflowTaskCompletionInput(body: unknown) {
  return { expectedRevision: revisionOf(fieldsOf(body)) };
}

/** Source WorkflowTaskDueDateInput(DueDate, ExpectedRevision). */
export function workflowTaskDueDateInput(body: unknown) {
  const fields = fieldsOf(body);
  return { dueDate: dueDateOf(fields), expectedRevision: revisionOf(fields) };
}

/**
 * Source WorkflowTaskCancellationInput and WorkflowTaskReopeningInput, with the route's own check: a reviewed revision and
 * a reason of 1 to 2000 characters after the trim, refused with the route's message.
 */
export function workflowTaskReasonInput(body: unknown, message: string) {
  const fields = fieldsOf(body);
  const reason = text(fields, 'reason'), expectedRevision = revisionOf(fields);
  if (expectedRevision < 1 || blank(reason) || trimText(reason!).length > 2000) throw invalidInput(message);
  return { reason: reason!, expectedRevision };
}

function bool(fields: Fields, name: string): boolean | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') throw invalid();
  return value;
}

/** A contextual rule cannot pin a client-selected assessment. Insist on an
 * explicit boolean decision: omission must never withdraw a requirement. */
export function workflowEvidenceChangeInput(body: unknown) {
  const fields = fieldsOf(body);
  const reason = trimText(text(fields, 'reason') ?? '');
  const kind = text(fields, 'kind');
  const required = bool(fields, 'required');
  const expectedRevision = revisionOf(fields);
  const idempotencyKey = guid(fields, 'idempotencykey');
  if (kind !== 'CURRENT_MATERIALITY_APPROVED' || guid(fields, 'sourceid') !== null || required === null ||
      !reason || reason.length > 1000 || expectedRevision < 1 || !idempotencyKey || idempotencyKey === EMPTY_GUID ||
      Object.keys(body as object).length !== fields.size) {
    throw invalidInput('Choose a supported evidence reference, provide its exact source when required, and review a reason and current task revision.');
  }
  return { kind, required, reason, expectedRevision, idempotencyKey };
}

/** Source WorkflowDependencyChangeInput(PredecessorTaskId, Required, ExpectedRevision, ExpectedPredecessorRevision, Reason, IdempotencyKey). */
export function workflowDependencyChangeInput(body: unknown): WorkflowDependencyChangeRequest {
  const fields = fieldsOf(body);
  return {
    predecessorTaskId: notNull(fields, 'predecessortaskid', guid) ?? EMPTY_GUID, required: notNull(fields, 'required', bool) ?? false,
    expectedRevision: revisionOf(fields), expectedPredecessorRevision: notNull(fields, 'expectedpredecessorrevision', int64) ?? 0,
    reason: text(fields, 'reason'), idempotencyKey: notNull(fields, 'idempotencykey', guid) ?? EMPTY_GUID,
  };
}

/** Optional query values bound like the source's nullable route parameters: malformed refuses the request. */
function queryInt(value: unknown): number | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^[+-]?\d{1,10}$/.test(value.trim())) throw invalid();
  const parsed = Number(value.trim());
  if (parsed < INT32_MIN || parsed > INT32_MAX) throw invalid();
  return parsed;
}

export function queryGuid(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !GUID.test(value)) throw invalid();
  return value.toLowerCase();
}

function queryDay(value: unknown): number | null {
  if (value === undefined) return null;
  const day = typeof value === 'string' ? parseDay(value) : null;
  if (day === null) throw invalid();
  return day;
}

function queryInstant(value: unknown): Date | null {
  if (value === undefined) return null;
  const parsed = typeof value === 'string' ? parseReminderInstant(value) : null;
  if (parsed === null) throw invalid();
  return parsed;
}

/** Source activity route parameters: from, to, afterOccurredAt, afterActivityId and pageSize (default 50). */
export function workflowTaskActivityQuery(query: Record<string, unknown>): WorkflowTaskActivityRequest {
  return {
    from: queryDay(query.from), to: queryDay(query.to), afterOccurredAt: queryInstant(query.afterOccurredAt),
    afterActivityId: queryGuid(query.afterActivityId), pageSize: queryInt(query.pageSize) ?? 50,
  };
}

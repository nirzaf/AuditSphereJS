import { refusal } from './billing.js';
import type {
  WorkflowReminderRuleDecisionRequest, WorkflowReminderRuleDefinitionRequest, WorkflowReminderRuleDraftRequest,
  WorkflowReminderRuleStateRequest,
} from './workflow-reminder-rules.js';

/**
 * Request decoding for the reminder-rule routes (source WorkflowReminderRuleContracts bound by System.Text.Json web
 * defaults). Field names match case-insensitively and a value of the wrong type refuses the request. A missing member
 * takes the record's default (null, 0, the empty GUID or the default instant); an explicit null for a non-nullable
 * member is refused, as the binder does. An instant must carry an explicit offset and at most millisecond precision,
 * because this server neither guesses a local offset nor keeps finer time (docs/parity D-P29).
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?(Z|[+-]\d{2}:\d{2})$/;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const MIN_UTC = Date.parse('0001-01-01T00:00:00.000Z');
const MAX_UTC = Date.parse('9999-12-31T23:59:59.999Z');

const invalid = () => refusal('request.invalid', 'The request is invalid.');

function fieldsOf(body: unknown): Map<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  return new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
}

function text(fields: Map<string, unknown>, name: string): string | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid();
  return value;
}

function int32(fields: Map<string, unknown>, name: string): number | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) throw invalid();
  return value;
}

function int64(fields: Map<string, unknown>, name: string): number | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw invalid();
  return value;
}

function guid(fields: Map<string, unknown>, name: string): string | null {
  const value = text(fields, name);
  if (value === null) return null;
  if (!GUID.test(value)) throw invalid();
  return value.toLowerCase();
}

/** A non-nullable source member: missing takes its default, but an explicit null is refused by the binder. */
function notNull<T>(fields: Map<string, unknown>, name: string, read: (fields: Map<string, unknown>, name: string) => T): T {
  if (fields.get(name) === null) throw invalid();
  return read(fields, name);
}

/** An ISO 8601 instant with an explicit offset, exact to the millisecond. */
export function parseReminderInstant(value: string): Date | null {
  const match = INSTANT.exec(value);
  if (match === null) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0', fraction = '', offset] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  if (year === 0 || hour > 23 || minute > 59 || second > 59 || /[1-9]/.test(fraction.slice(3))) return null;
  const millis = Number(fraction.slice(0, 3).padEnd(3, '0'));
  // Date.UTC treats years 0–99 as 1900–1999, which incorrectly rejects a valid day in year 0004.
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  probe.setUTCHours(hour, minute, second, millis);
  let offsetMinutes = 0;
  if (offset !== 'Z') {
    const hours = Number(offset!.slice(1, 3)), minutes = Number(offset!.slice(4, 6));
    if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0)) return null;
    offsetMinutes = (offset!.startsWith('-') ? -1 : 1) * (hours * 60 + minutes);
  }
  const utc = probe.getTime() - offsetMinutes * 60_000;
  return utc < MIN_UTC || utc > MAX_UTC ? null : new Date(utc);
}

function instant(fields: Map<string, unknown>, name: string): Date | null {
  const value = text(fields, name);
  if (value === null) return null;
  const parsed = parseReminderInstant(value);
  if (parsed === null) throw invalid();
  return parsed;
}

function definitionOf(value: unknown): WorkflowReminderRuleDefinitionRequest | null {
  if (value === undefined || value === null) return null;
  const fields = fieldsOf(value);
  return {
    name: text(fields, 'name'), sourceKind: text(fields, 'sourcekind'), recipientKind: text(fields, 'recipientkind'),
    offsetDays: notNull(fields, 'offsetdays', int32) ?? 0, repeatEveryDays: notNull(fields, 'repeateverydays', int32) ?? 0,
    timeZoneId: text(fields, 'timezoneid'), quietHoursStart: text(fields, 'quiethoursstart'), quietHoursEnd: text(fields, 'quiethoursend'),
    effectiveFromUtc: notNull(fields, 'effectivefromutc', instant), maxScheduledWindowCount: int32(fields, 'maxscheduledwindowcount'),
  };
}

/** Source WorkflowReminderRuleDraftRequest(RuleId, Definition, ExpectedRevision, RequestKey). A null body refuses. */
export function workflowReminderRuleDraftInput(body: unknown): WorkflowReminderRuleDraftRequest {
  const fields = fieldsOf(body);
  return {
    ruleId: guid(fields, 'ruleid'), definition: definitionOf(fields.get('definition')),
    expectedRevision: int64(fields, 'expectedrevision'), requestKey: guid(fields, 'requestkey'),
  };
}

/** Source WorkflowReminderRuleDecisionRequest(ExpectedRevision, ContentDigest, Rationale). */
export function workflowReminderRuleDecisionInput(body: unknown): WorkflowReminderRuleDecisionRequest {
  const fields = fieldsOf(body);
  return {
    expectedRevision: notNull(fields, 'expectedrevision', int64) ?? 0, contentDigest: text(fields, 'contentdigest'),
    rationale: text(fields, 'rationale'),
  };
}

/** Source WorkflowReminderRuleStateRequest(ExpectedRevision, PublishedRevisionId, ContentDigest, Rationale). */
export function workflowReminderRuleStateInput(body: unknown): WorkflowReminderRuleStateRequest {
  const fields = fieldsOf(body);
  return {
    expectedRevision: notNull(fields, 'expectedrevision', int64) ?? 0,
    publishedRevisionId: notNull(fields, 'publishedrevisionid', guid) ?? EMPTY_GUID,
    contentDigest: text(fields, 'contentdigest'), rationale: text(fields, 'rationale'),
  };
}

/** Optional query values bound like the source's nullable route parameters: malformed refuses the request. */
export function queryInt(value: unknown): number | null {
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

export function queryInstant(value: unknown): Date | null {
  if (value === undefined) return null;
  const parsed = typeof value === 'string' ? parseReminderInstant(value) : null;
  if (parsed === null) throw invalid();
  return parsed;
}

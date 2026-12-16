// 68b7367 UiEndpoints.TimeChanges / PracticeTimeService.TimeChanges: transport and source hash only.
import { createHash } from 'node:crypto';
import { jsonText } from '../../platform/dotnet-json.js';
import { NativeTimeInputError } from './native-time-input.js';

export type NativeTimeChangeInput = {
  requestId: string; expectedRevision: bigint; kind: 'EDIT_UNAPPROVED' | 'CORRECT_APPROVED';
  workDate: string; startMinute: number; durationMinutes: number; activity: string; narrative: string; reason: string;
};
export type NativeTimeChangeActor = { firmId: string; userId: string; generation: string };
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const zero = '00000000-0000-0000-0000-000000000000';
const maxInt64 = 9_223_372_036_854_775_807n;
const invalid = (message: string) => new NativeTimeInputError('request.invalid', message);
const timeInvalid = (message: string) => new NativeTimeInputError('time.invalid', message);
const requestMessage = 'Provide a request identity, exact retained revision, supported change and ISO work date.';
const names = new Set(['requestid','expectedrevision','kind','workdate','startminute','durationminutes','activity','narrative','reason']);
function uuid(value: unknown): string | null {
  return typeof value === 'string' && guid.test(value) && value !== zero ? value.toLowerCase() : null;
}
function positiveDecimal(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return null;
  const canonical = value.replace(/^0+/, '');
  if (!canonical || canonical.length > 19) return null;
  const parsed = BigInt(canonical);
  return parsed <= maxInt64 ? parsed : null;
}
function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function int32(value: unknown): number | null {
  const n = typeof value === 'string' && /^-?\d{1,10}$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= -2_147_483_648 && n <= 2_147_483_647 ? n : null;
}
export function decodeNativeTimeChange(body: unknown): NativeTimeChangeInput {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid(requestMessage);
  const values = new Map<string, unknown>();
  for (const [raw, value] of Object.entries(body)) {
    const key = raw.toLowerCase();
    if (!names.has(key) || values.has(key)) throw invalid(requestMessage);
    values.set(key, value);
  }
  const requestId = uuid(values.get('requestid'));
  const expectedRevision = positiveDecimal(values.get('expectedrevision'));
  const kind = values.get('kind'), workDate = values.get('workdate');
  if (requestId === null || expectedRevision === null || !isDate(workDate) ||
    (kind !== 'EDIT_UNAPPROVED' && kind !== 'CORRECT_APPROVED')) throw invalid(requestMessage);
  const startMinute = int32(values.get('startminute')), durationMinutes = int32(values.get('durationminutes'));
  if (startMinute === null || durationMinutes === null) throw invalid(requestMessage);
  const rawActivity = values.get('activity'), rawReason = values.get('reason'), rawNarrative = values.get('narrative') ?? '';
  if (typeof rawActivity !== 'string' || !rawActivity.trim() || typeof rawReason !== 'string' || !rawReason.trim())
    throw invalid('A time activity and an attributable change reason are required.');
  if (typeof rawNarrative !== 'string' || [rawNarrative, rawActivity, rawReason]
      .some(value => value.includes('\u0000') || /[\ud800-\udfff]/u.test(value))) throw invalid(requestMessage);
  const activity = rawActivity.trim(), reason = rawReason.trim();
  if (startMinute < 0 || startMinute > 1439 || durationMinutes < 1 || durationMinutes > 1440 || startMinute + durationMinutes > 1440)
    throw timeInvalid('Time must fit within one bounded 24-hour work date.');
  if (activity.length > 20_000) throw timeInvalid('Time activity is limited to 20,000 characters.');
  if (rawNarrative.length > 2_000) throw timeInvalid('Time narrative is limited to 2,000 characters.');
  if (reason.length > 2_000) throw timeInvalid('An attributable change reason from 1 to 2,000 characters is required.');
  return { requestId, expectedRevision, kind, workDate, startMinute, durationMinutes, activity, narrative: rawNarrative.trim(), reason };
}

/** Source uses numeric Int64 for both epoch and revision; never round via JS Number. */
export function nativeTimeChangeRequestDigest(actor: NativeTimeChangeActor, sourceEntryId: string, request: NativeTimeChangeInput): string {
  const firmId = uuid(actor.firmId), actorId = uuid(actor.userId), sourceId = uuid(sourceEntryId);
  const epoch = /^(0|[1-9]\d{0,18})$/.test(actor.generation) ? BigInt(actor.generation) : null;
  if (!firmId || !actorId || !sourceId || epoch === null || epoch > maxInt64) throw invalid(requestMessage);
  const fields = [
    ['Action', jsonText('PRACTICE_TIME_ENTRY_CHANGE')], ['FirmId', jsonText(firmId)], ['ActorId', jsonText(actorId)],
    ['ActorEpoch', epoch.toString()], ['RequestId', jsonText(request.requestId)], ['SourceId', jsonText(sourceId)],
    ['Kind', jsonText(request.kind)], ['ExpectedRevision', request.expectedRevision.toString()], ['WorkDate', jsonText(request.workDate)],
    ['StartMinute', String(request.startMinute)], ['DurationMinutes', String(request.durationMinutes)],
    ['Activity', jsonText(request.activity)], ['Narrative', jsonText(request.narrative)], ['Reason', jsonText(request.reason)],
    ['NarrativeVisibility', 'null'],
  ];
  const serialized = '{' + fields.map(([key, value]) => jsonText(key!) + ':' + value).join(',') + '}';
  return createHash('sha256').update(serialized).digest('hex');
}

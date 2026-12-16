// Source UiEndpoints.Time.cs and PracticeTimeService.ValidateTime, bf9f4413.
// Transport normalization only: task scope, authority, overlaps and transitions belong to the command.
export class NativeTimeInputError extends Error {
  readonly status = 400;
  constructor(readonly code: 'request.invalid' | 'time.invalid' | 'time.billable-unsupported' | 'time.task-scope-unsupported', message: string) {
    super(message);
  }
}
export type NativeTimeDraftInput = {
  taskId: string; workDate: string; startMinute: number; durationMinutes: number;
  role: string; activity: string; billable: false; narrative: string;
};
const requestInvalid = () => new NativeTimeInputError('request.invalid', 'The request is invalid.');
const timeInvalid = (message: string) => new NativeTimeInputError('time.invalid', message);
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const zero = '00000000-0000-0000-0000-000000000000';

function fields(body: unknown, allowed: readonly string[]) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw requestInvalid();
  const entries = new Map<string, unknown>();
  for (const [key, value] of Object.entries(body)) {
    const name = key.toLowerCase();
    if (!allowed.includes(name) || entries.has(name)) throw requestInvalid();
    entries.set(name, value);
  }
  return entries;
}

function isWorkDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const maxDay = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return day <= maxDay;
}

function stringField(value: unknown) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.includes('\u0000') || /[\ud800-\udfff]/u.test(value)) throw requestInvalid();
  // Match Angular's text decoder. An accepted oversized row must never make
  // the owner's history or the independent review queue unreadable.
  const text = value.trim();
  if (text.length > 20000) throw timeInvalid('Time fields are limited to 20,000 characters.');
  return text;
}

export type NativeTimeTaskInput = { engagementId: string; title: string; dueDate: string | null };

/** The first native task shape is engagement-only and unpriced. No fallback
 * from a missing selector to unrestricted firm scope. */
export function decodeTimeTask(body: unknown): NativeTimeTaskInput {
  const f = fields(body, ['title','reportingperiodid','duedate','engagementid','mappingversionid','fslicode']);
  const title = stringField(f.get('title'));
  const engagementId = f.get('engagementid'), dueDate = f.get('duedate') ?? null;
  if (!title || title.length > 300 || typeof engagementId !== 'string' ||
      !guid.test(engagementId) || engagementId === zero || (dueDate !== null && !isWorkDate(dueDate))) throw requestInvalid();
  if (['reportingperiodid','mappingversionid','fslicode'].some(name => f.get(name) != null))
    throw new NativeTimeInputError('time.task-scope-unsupported', 'Period and FSLI attribution are unavailable for this task.');
  return { title, engagementId: engagementId.toLowerCase(), dueDate };
}

export function decodeTimeDraft(body: unknown): NativeTimeDraftInput {
  const f = fields(body, ['taskid','workdate','startminute','durationminutes','role','activity','billable','narrative']);
  const taskId = f.get('taskid'), workDate = f.get('workdate'), billable = f.get('billable');
  const startMinute = f.get('startminute') ?? 540, durationMinutes = f.get('durationminutes');
  if (typeof taskId !== 'string' || !guid.test(taskId) || taskId === zero) throw requestInvalid();
  if (!isWorkDate(workDate)) throw new NativeTimeInputError('request.invalid', 'Enter the work date.');
  if (typeof startMinute !== 'number' || typeof durationMinutes !== 'number' ||
      !Number.isInteger(startMinute) || !Number.isInteger(durationMinutes)) throw requestInvalid();
  if (startMinute < 0 || startMinute > 1439 || durationMinutes < 1 || durationMinutes > 1440 ||
      startMinute + durationMinutes > 1440) throw timeInvalid('Time must fit within one bounded 24-hour work date.');
  if (f.has('billable') && typeof billable !== 'boolean') throw requestInvalid();
  if (billable === true)
    throw new NativeTimeInputError('time.billable-unsupported', 'Only nonbillable entries are available in this workspace.');
  const role = stringField(f.get('role')), activity = stringField(f.get('activity'));
  if (!role) throw timeInvalid('Time role is required.');
  if (!activity) throw timeInvalid('Time activity is required.');
  return { taskId: taskId.toLowerCase(), workDate, startMinute, durationMinutes, role, activity,
    billable: false, narrative: stringField(f.get('narrative')) };
}

export function decodeTimeReturn(body: unknown): string {
  const reason = stringField(fields(body, ['reason']).get('reason'));
  if (!reason || reason.length > 2000) throw timeInvalid('Enter a return reason of 1 to 2000 characters.');
  return reason;
}

export function decodeTimeEmpty(body: unknown): void {
  if (body !== undefined) fields(body, []);
}

export type NativeTimeQuery = {
  approvalPageSize: number; entriesPageSize: number;
  approvalAfterWorkDate: string | null; approvalAfterEntryId: string | null;
  entriesBeforeWorkDate: string | null; entriesBeforeCreatedAt: string | null; entriesBeforeEntryId: string | null;
};

const timeQueryNames = [
  'approvalPageSize', 'entriesPageSize', 'approvalAfterWorkDate', 'approvalAfterEntryId',
  'entriesBeforeWorkDate', 'entriesBeforeCreatedAt', 'entriesBeforeEntryId',
] as const;

function queryPageSize(value: unknown): number {
  if (value === undefined) return 50;
  const size = typeof value === 'string' && /^[0-9]{1,3}$/.test(value) ? Number(value) : value;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 100) throw requestInvalid();
  return size;
}

function queryDate(value: unknown): string | null {
  if (value === undefined) return null;
  if (!isWorkDate(value)) throw requestInvalid();
  return value;
}

function queryGuid(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !guid.test(value) || value === zero) throw requestInvalid();
  return value.toLowerCase();
}

function queryInstant(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw requestInvalid();
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match || !isWorkDate(match[1])) throw requestInvalid();
  const [hours, minutes, seconds] = [Number(match[2]), Number(match[3]), Number(match[4])];
  if (hours > 23 || minutes > 59 || seconds > 59) throw requestInvalid();
  if (match[5] !== 'Z') {
    const [offsetHours, offsetMinutes] = [Number(match[7]), Number(match[8])];
    if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0)) throw requestInvalid();
    const utcMinute = hours * 60 + minutes - (match[6] === '-' ? -1 : 1) * (offsetHours * 60 + offsetMinutes);
    if ((match[1] === '0001-01-01' && utcMinute < 0) || (match[1] === '9999-12-31' && utcMinute >= 1440))
      throw requestInvalid();
  }
  // Keep the exact timestamp token for PostgreSQL; a JS Date would discard microseconds.
  return value;
}

export function decodeTimeQuery(raw: unknown): NativeTimeQuery {
  if (raw === undefined) raw = {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw requestInvalid();
  const proto: unknown = Object.getPrototypeOf(raw);
  // fast-querystring constructs an object with an empty, null-rooted prototype.
  // Accept that transport shape but reject any inherited query inputs.
  if (proto !== Object.prototype && proto !== null &&
      (typeof proto !== 'object' || Object.getPrototypeOf(proto) !== null || Reflect.ownKeys(proto).length !== 0)) throw requestInvalid();
  const values = new Map<string, unknown>();
  for (const [key, value] of Object.entries(raw)) {
    if (!timeQueryNames.some(name => name === key) || value === undefined) throw requestInvalid();
    values.set(key, value);
  }
  const approvalAfterWorkDate = queryDate(values.get('approvalAfterWorkDate'));
  const approvalAfterEntryId = queryGuid(values.get('approvalAfterEntryId'));
  const entriesBeforeWorkDate = queryDate(values.get('entriesBeforeWorkDate'));
  const entriesBeforeCreatedAt = queryInstant(values.get('entriesBeforeCreatedAt'));
  const entriesBeforeEntryId = queryGuid(values.get('entriesBeforeEntryId'));
  if ((approvalAfterWorkDate === null) !== (approvalAfterEntryId === null) ||
      (entriesBeforeWorkDate === null) !== (entriesBeforeCreatedAt === null) ||
      (entriesBeforeWorkDate === null) !== (entriesBeforeEntryId === null)) throw requestInvalid();
  return {
    approvalPageSize: queryPageSize(values.get('approvalPageSize')),
    entriesPageSize: queryPageSize(values.get('entriesPageSize')),
    approvalAfterWorkDate, approvalAfterEntryId, entriesBeforeWorkDate, entriesBeforeCreatedAt, entriesBeforeEntryId,
  };
}

import { describe, expect, it } from 'bun:test';
import { decodeTimeDraft, decodeTimeEmpty, decodeTimeQuery, decodeTimeReturn } from '../src/modules/practice/native-time-input.js';

const taskId = 'abcdefab-1234-4321-abcd-0123456789ab';
const draft = { taskId, workDate: '2028-02-29', durationMinutes: 60, role: ' Staff ', activity: ' Review ' };

describe('bounded nonbillable native time transport', () => {
  it('keeps saved rows representable by the browser and PostgreSQL', () => {
    const text = '📆'.repeat(10000);
    expect(decodeTimeDraft({ ...draft, narrative: text }).narrative).toBe(text);
    for (const bad of [text + 'x', 'a\u0000b', '\ud800']) {
      expect(() => decodeTimeDraft({ ...draft, activity: bad })).toThrow();
      expect(() => decodeTimeDraft({ ...draft, narrative: bad })).toThrow();
      expect(() => decodeTimeReturn({ reason: bad })).toThrow();
    }
  });
  it('matches Angular and .NET defaults plus source trims', () => {
    expect(decodeTimeDraft(draft)).toEqual({ ...draft, startMinute: 540, role: 'Staff', activity: 'Review',
      billable: false, narrative: '' });
    expect(decodeTimeDraft({ ...draft, taskId: taskId.toUpperCase(), startMinute: null, billable: false, narrative: '  Ready.  ' }))
      .toMatchObject({ taskId, startMinute: 540, narrative: 'Ready.' });
  });
  it('does not silently turn billable into nonbillable or accept injected identity', () => {
    expect(() => decodeTimeDraft({ ...draft, billable: true })).toThrow('Only nonbillable');
    for (const bad of [{ ...draft, billable: 'false' }, { ...draft, billable: null }, { ...draft, userId: taskId },
      { ...draft, TaskId: taskId }, { ...draft, narrative: {} }, { ...draft, role: ' ' },
      { ...draft, taskId: '00000000-0000-0000-0000-000000000000' }])
      expect(() => decodeTimeDraft(bad)).toThrow();
  });
  it('requires a true Gregorian day and a whole in-day interval', () => {
    for (const bad of [{ workDate: '2027-02-29' }, { workDate: '2028-02-29T00:00:00Z' }, { workDate: '0000-01-01' },
      { durationMinutes: '60' }, { durationMinutes: 1.5 }, { durationMinutes: 0 }, { startMinute: -1 },
      { startMinute: 1439, durationMinutes: 2 }])
      expect(() => decodeTimeDraft({ ...draft, ...bad })).toThrow();
    expect(decodeTimeDraft({ ...draft, startMinute: 0, durationMinutes: 1440 }).durationMinutes).toBe(1440);
    expect(decodeTimeDraft({ ...draft, startMinute: 1439, durationMinutes: 1 }).startMinute).toBe(1439);
  });
  it('accepts only approved empty bodies or a bounded return reason', () => {
    expect(decodeTimeEmpty(undefined)).toBeUndefined();
    expect(decodeTimeEmpty({})).toBeUndefined();
    for (const body of [null, [], '', { expectedRevision: 1 }]) expect(() => decodeTimeEmpty(body)).toThrow();
    expect(decodeTimeReturn({ Reason: '  Review the allocation.  ' })).toBe('Review the allocation.');
    for (const body of [{}, { reason: ' ' }, { reason: 'x'.repeat(2001) }, { reason: 'ok', actorId: taskId }])
      expect(() => decodeTimeReturn(body)).toThrow();
  });
});

describe('dual native time keysets', () => {
  const approval = { approvalAfterWorkDate: '2028-02-29', approvalAfterEntryId: taskId.toUpperCase() };
  const history = { entriesBeforeWorkDate: '2028-02-29', entriesBeforeEntryId: taskId.toUpperCase() };
  it('defaults independently and preserves exact microseconds and offsets when both cursors are used', () => {
    expect(decodeTimeQuery({})).toEqual({ approvalPageSize: 50, entriesPageSize: 50, approvalAfterWorkDate: null,
      approvalAfterEntryId: null, entriesBeforeWorkDate: null, entriesBeforeCreatedAt: null, entriesBeforeEntryId: null });
    for (const entriesBeforeCreatedAt of ['2028-02-29T23:59:59.000001Z', '2028-02-29T00:00:00.999999+05:45'])
      expect(decodeTimeQuery({ ...approval, ...history, entriesBeforeCreatedAt, approvalPageSize: '1', entriesPageSize: 100 }))
        .toEqual({ ...approval, ...history, approvalAfterEntryId: taskId, entriesBeforeEntryId: taskId,
          entriesBeforeCreatedAt, approvalPageSize: 1, entriesPageSize: 100 });
  });
  it('accepts the Fastify empty prototype without reading inherited parameters', () => {
    const query = Object.assign(Object.create(Object.create(null)), { entriesPageSize: '1' });
    expect(decodeTimeQuery(query).entriesPageSize).toBe(1);
    expect(() => decodeTimeQuery(Object.create(Object.assign(Object.create(null), { entriesPageSize: '2' })))).toThrow();
  });
  it('rejects incomplete cursors, invalid calendar and timestamp tokens, and extra fields', () => {
    for (const bad of [null, [], approval.approvalAfterWorkDate, { ...history }, { approvalAfterEntryId: taskId },
      { ...approval, approvalAfterWorkDate: '1900-02-29' }, { ...approval, approvalAfterEntryId: '00000000-0000-0000-0000-000000000000' },
      { approvalPageSize: 0 }, { entriesPageSize: '101' }, { entriesPageSize: ['1', '1'] },
      { entriesPageSize: '2e0' }, { EntriesPageSize: '50' }, { entriesPageSize: undefined }, { userId: taskId }])
      expect(() => decodeTimeQuery(bad)).toThrow();
    for (const entriesBeforeCreatedAt of ['2028-02-29T12:00:00', '2028-02-29T12:00:00.0000001Z',
      '2028-02-29T12:00:00+14:01', '2028-02-29T12:00:00-13:60', '2028-02-29T12:00:60Z', '2028-02-29T24:00:00Z',
      '2027-02-29T12:00:00Z', '0001-01-01T00:00:00+00:01', '9999-12-31T23:59:59-00:01'])
      expect(() => decodeTimeQuery({ ...history, entriesBeforeCreatedAt })).toThrow();
  });
});

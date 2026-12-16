import { expect, test } from 'bun:test';
import { decodeNativeTimeChange, nativeTimeChangeRequestDigest } from '../src/modules/practice/native-time-change-input.js';

const actor = { firmId: 'aaaaaaaa-0000-4000-8000-000000000001', userId: 'aaaaaaaa-0000-4000-8000-000000000002', generation: '9007199254740993' };
const source = 'aaaaaaaa-0000-4000-8000-000000000004';
const body = { requestId: 'AAAAAAAA-0000-4000-8000-000000000003', expectedRevision: '0009223372036854775807',
  kind: 'EDIT_UNAPPROVED', workDate: '2028-02-29', startMinute: '1439', durationMinutes: 1,
  activity: ' Café <&> ', narrative: null, reason: ' Review 🙂 ' };

test('source-ordered digest vectors preserve both Int64 numbers and STJ escaping', () => {
  const edit = decodeNativeTimeChange(body);
  expect(edit.expectedRevision).toBe(9_223_372_036_854_775_807n);
  expect(edit.narrative).toBe('');
  expect(nativeTimeChangeRequestDigest(actor, source, edit)).toBe('44ffe22dc42e4b7e83e179710fc3891ee753956e8aae2779de2818c295dbb203');
  const correction = decodeNativeTimeChange({ ...body, kind: 'CORRECT_APPROVED' });
  expect(nativeTimeChangeRequestDigest({ ...actor, generation: '9007199254740994' }, source, correction)).toBe('bd5d66a013075d6161bb7ac556dd06cfa3f803cc4d76bc6bba7c87a3bb6c0269');
  expect(nativeTimeChangeRequestDigest(actor, source, correction)).not.toBe(nativeTimeChangeRequestDigest(actor, source, edit));
  expect(nativeTimeChangeRequestDigest({ ...actor, generation: '9007199254740994' }, source, edit)).not.toBe(nativeTimeChangeRequestDigest(actor, source, edit));
});

test('rejects rounded revisions, overflow, bad dates or intervals, non-exact kind, and caller-supplied authority', () => {
  for (const invalid of [
    { expectedRevision: 9007199254740992 }, { expectedRevision: '9223372036854775808' }, { expectedRevision: '0' },
    { workDate: '2027-02-29' }, { workDate: '0000-01-01' }, { durationMinutes: 2 }, { kind: 'edit_unapproved' },
    { narrative: ' '.repeat(2001) }, { reason: '' }, { billable: true }, { actorEpoch: '2' }, { narrativeVisibility: 'CLIENT_VISIBLE' },
  ]) expect(() => decodeNativeTimeChange({ ...body, ...invalid })).toThrow();
});

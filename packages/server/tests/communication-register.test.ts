import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { canonicalCommunication, communicationInput } from '../src/modules/practice/communication-register.js';

const today = 20_000;
const base = {
  requestId: '0190f5a4-1111-7000-8000-000000000001', kind: 'MEETING', occurredOn: today, subject: ' Subject ', notes: ' Notes ',
  correspondenceReference: null, commitment: null, followUpOn: null, responsibleUserId: null,
};

test('a communication note is trimmed, dated no later than today and complete when it has a follow-up', () => {
  assert.deepEqual(canonicalCommunication({ ...base, correspondenceReference: '  ', commitment: ' ' }, today),
    { ...base, subject: 'Subject', notes: 'Notes', correspondenceReference: null, commitment: null });
  assert.equal(canonicalCommunication({ ...base, occurredOn: today + 1 }, today), null);
  assert.equal(canonicalCommunication({ ...base, kind: 'CORRESPONDENCE' }, today), null);
  assert.equal(canonicalCommunication({ ...base, kind: 'CORRESPONDENCE', correspondenceReference: ' R-1 ' }, today)?.correspondenceReference, 'R-1');
  const responsible = '0190f5a4-1111-7000-8000-000000000002';
  assert.equal(canonicalCommunication({ ...base, followUpOn: today, responsibleUserId: responsible }, today), null);
  assert.equal(canonicalCommunication({ ...base, followUpOn: today - 1, responsibleUserId: responsible, commitment: 'Call' }, today), null);
  assert.equal(canonicalCommunication({ ...base, followUpOn: today + 3, responsibleUserId: responsible, commitment: ' Call ' }, today)?.commitment, 'Call');
  assert.equal(canonicalCommunication({ ...base, subject: 'a\u0085b' }, today), null);
  assert.equal(canonicalCommunication({ ...base, subject: ' x ' }, today)?.subject, 'x');
  assert.equal(canonicalCommunication({ ...base, notes: 'line\nbreak' }, today)?.notes, 'line\nbreak');
  assert.equal(canonicalCommunication({ ...base, requestId: '00000000-0000-0000-0000-000000000000' }, today), null);
});

test('the record request binds names case-insensitively and refuses wrong types and malformed values', () => {
  const decoded = communicationInput({ RequestId: base.requestId.toUpperCase(), KIND: 'MEETING', occurredOn: '1970-01-02', subject: 'S', notes: 'N' });
  assert.deepEqual(decoded, { ...base, occurredOn: 1, subject: 'S', notes: 'N' });
  assert.equal(communicationInput({ occurredOn: '0001-01-01' }).occurredOn, null);
  assert.equal(communicationInput({}).requestId, '00000000-0000-0000-0000-000000000000');
  for (const bad of [null, [], 'text', { requestId: null }, { occurredOn: null }, { occurredOn: '2026-2-1' }, { subject: 1 }, { responsibleUserId: 'abc' }])
    assert.throws(() => communicationInput(bad), (error: unknown) => (error as { code?: string }).code === 'request.invalid');
});

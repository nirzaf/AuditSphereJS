import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { matchesReviewHistory, reviewedEvidence } from '../src/modules/commercial/client-offboarding-evidence.js';

const clientId = randomUUID();
const readinessDigest = 'a'.repeat(64);
const task = { key: 'OPEN_TASKS', state: 'ACTION_REQUIRED', count: 2 };
const section = { state: 'ACTION_REQUIRED', items: [task, { key: 'UNPOSTED_INVOICES', state: 'UNKNOWN', count: null }] };
const readinessSnapshot = { clientId, readinessDigest, archiveRevision: '1', isArchived: true,
  overallState: 'ACTION_REQUIRED', sections: [section] };
const record = { clientId, readinessDigest, status: 'BLOCKED_DECISION', acknowledgedActionItems: [task.key], readinessSnapshot };

test('offboarding replay checks the retained actions and permits partial acknowledgement', () => {
  expect(reviewedEvidence(record)?.archiveRevision).toBe('1');
  expect(reviewedEvidence({ ...record, acknowledgedActionItems: [] })?.isArchived).toBe(true);
  for (const acknowledgedActionItems of [['UNPOSTED_INVOICES'], ['OPEN_ENGAGEMENTS'], [task.key, task.key]])
    expect(reviewedEvidence({ ...record, acknowledgedActionItems })).toBeNull();
});

test('offboarding replay rejects conflicting counts, findings, aggregates and identifiers', () => {
  for (const change of [
    { overallState: 'NO_FINDINGS' }, { archiveRevision: '01' }, { clientId: randomUUID() },
    { readinessDigest: 'b'.repeat(64) }, { sections: [{ ...section, state: 'UNKNOWN' }] },
    { sections: [{ ...section, items: [task, task] }] },
    { sections: [{ ...section, items: [{ ...task, count: 0 }] }] },
    { sections: [{ ...section, items: [{ ...task, count: null }] }] },
  ]) expect(reviewedEvidence({ ...record, readinessSnapshot: { ...readinessSnapshot, ...change } })).toBeNull();
});

test('offboarding history uses the first transition to resolve legacy archives and the exact event thereafter', () => {
  const legacy = { archiveRevision: '0', isArchived: true };
  expect(matchesReviewHistory(legacy, null, 'ARCHIVED')).toBe(true);
  expect(matchesReviewHistory(legacy, null, 'ACTIVE')).toBe(false);
  expect(matchesReviewHistory(legacy, { eventKind: 'RESTORED' }, 'ACTIVE')).toBe(true);
  expect(matchesReviewHistory(legacy, { eventKind: 'ARCHIVED' })).toBe(false);
  expect(matchesReviewHistory(readinessSnapshot, null, 'ARCHIVED')).toBe(false);
  expect(matchesReviewHistory(readinessSnapshot, { eventKind: 'ARCHIVED' }, 'ACTIVE')).toBe(true);
  expect(matchesReviewHistory(readinessSnapshot, { eventKind: 'RESTORED' })).toBe(false);
});

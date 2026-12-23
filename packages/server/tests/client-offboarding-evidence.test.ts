import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { matchesReviewHistory, reviewedEvidence } from '../src/modules/commercial/client-offboarding-evidence.js';

const clientId = randomUUID();
const readinessDigest = 'a'.repeat(64);
const task = { key: 'OPEN_TASKS', state: 'ACTION_REQUIRED', count: 2 };
const unknown = (key: string) => ({ key, state: 'UNKNOWN', count: null });
const section = { key: 'WORK', state: 'ACTION_REQUIRED', items: [task, unknown('OPEN_ENGAGEMENTS'), unknown('OPEN_PBC_REQUESTS')] };
const access = { key: 'ACCESS', state: 'UNKNOWN', items: [unknown('ACTIVE_GRANTS'), unknown('EXTERNAL_ACCESS')] };
const other = [
  { key: 'FINANCE', state: 'UNKNOWN', items: ['OUTSTANDING_INVOICES', 'UNPOSTED_INVOICES', 'UNAPPLIED_RECEIPTS', 'APPROVED_UNBILLED_TIME'].map(unknown) },
  { key: 'FEE_MILESTONES', state: 'UNKNOWN', items: [unknown('FEE_MILESTONES')] },
  { key: 'RETENTION', state: 'UNKNOWN', items: [unknown('UNVERIFIED_ARCHIVES'), unknown('UNRELEASED_LEGAL_HOLDS')] },
];
const readinessSnapshot = { clientId, readinessDigest, archiveRevision: '1', isArchived: true,
  overallState: 'ACTION_REQUIRED', sections: [section, access, ...other] };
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
    { readinessDigest: 'b'.repeat(64) }, { sections: [{ ...section, state: 'UNKNOWN' }, access, ...other] },
    { sections: [{ ...section, items: [...section.items, task] }, access, ...other] },
    { sections: [{ ...section, items: [{ ...task, count: 0 }, ...section.items.slice(1)] }, access, ...other] },
    { sections: [{ ...section, items: [{ ...task, count: null }, ...section.items.slice(1)] }, access, ...other] },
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

test('commercial offboarding cannot omit access or claim an administrator or external finding', () => {
  const check = (sections: typeof readinessSnapshot.sections) =>
    reviewedEvidence({ ...record, readinessSnapshot: { ...readinessSnapshot, sections } });
  expect(check([section, ...other])).toBeNull();
  for (const key of ['ACTIVE_GRANTS', 'EXTERNAL_ACCESS']) {
    const remaining = access.items.filter(item => item.key !== key);
    expect(check([section, { ...access, items: remaining }, ...other])).toBeNull();
    for (const count of [0, 1]) {
      const state = count ? 'ACTION_REQUIRED' : 'NO_FINDINGS';
      const items = [...remaining, { key, count, state }];
      expect(check([section, { ...access, state: count ? state : 'UNKNOWN', items }, ...other])).toBeNull();
    }
  }
});

test('retained reviews require each section and its own findings while allowing variable fee evidence', () => {
  const check = (sections: typeof readinessSnapshot.sections) =>
    reviewedEvidence({ ...record, readinessSnapshot: { ...readinessSnapshot, sections } });
  for (const removed of readinessSnapshot.sections)
    expect(check(readinessSnapshot.sections.filter(entry => entry !== removed))).toBeNull();
  const [finance, fees, retention] = other;
  const reconciliation = { key: 'FEE_RECONCILIATION', state: 'ACTION_REQUIRED', count: 1 };
  for (const items of [[reconciliation], [...fees.items, reconciliation]]) {
    expect(check([retention, access, finance, section, { ...fees, state: 'ACTION_REQUIRED', items }])).not.toBeNull();
  }
  expect(check([section, access, finance, fees, { ...retention, key: 'FINANCE' }])).toBeNull();
  expect(check([section, access, finance, fees, { ...retention, items: retention.items.slice(1) }])).toBeNull();
  expect(check([section, access, finance, fees, { ...retention, items: [unknown('OTHER'), ...retention.items.slice(1)] }])).toBeNull();
});

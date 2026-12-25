import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { archiveDeadline, retainedArchiveDueAt } from '../packages/server/src/modules/governance/compliance-archive-deadline.js';

test('[T051 AC1] the import benchmark holds measured times and promises no frame rate', () => {
  const text = readFileSync('docs/benchmarks-local.json', 'utf8');
  const { date, environment, metrics } = JSON.parse(text) as { date: string; environment: string; metrics: Record<string, number>[] };
  expect(Number.isNaN(Date.parse(date))).toBe(false);
  expect(environment.length).toBeGreaterThan(20);
  expect(metrics.map(row => row['rows'])).toEqual([5000, 25000, 50000]);
  for (const row of metrics) for (const key of ['uploadMs', 'stagedMs', 'mappedMs', 'finalizeMs']) expect(row[key]).toBeGreaterThan(0);
  expect(text).not.toMatch(/fps|frame/i);
});

test('[T130 AC3] the archive deadline counts from the report, whatever happens to the delivery', () => {
  const report = { reportDate: new Date('2026-03-01'), approvedAt: new Date('2026-03-03T09:00:00.000Z') };
  const due = archiveDeadline(report);
  const clock = { reportSignedAt: report.approvedAt.toISOString(), reportDate: '2026-03-01', archiveDueAt: due.toISOString() };
  // A late, a failed and a missing delivery leave the same day. A clock that was moved is not accepted at all.
  for (const delivery of [{}, { releasedAt: '2026-04-20T00:00:00.000Z' }, { deliveryFailedAt: '2026-04-20T00:00:00.000Z', releasedAt: null }])
    expect(retainedArchiveDueAt({ ...clock, ...delivery })?.toISOString()).toBe(due.toISOString());
  expect(retainedArchiveDueAt({ ...clock, archiveDueAt: '2026-06-30T00:00:00.000Z' })).toBeNull();
});

test('[T133 AC3] no code sets a permanent retention at the storage provider', () => {
  const files = ['packages/server/src', 'apps/api/src', 'apps/worker/src', 'scripts'].flatMap(root =>
    (readdirSync(root, { recursive: true }) as string[]).filter(name => name.endsWith('.ts') && !name.includes('generated')).map(name => join(root, name)));
  expect(files.length).toBeGreaterThan(300);
  // Microsoft 365: retention labels and record locks. S3: object lock, retention and legal hold.
  const forbidden = /retentionLabel|\/setRetention|lockOrUnlockRecord|x-amz-object-lock|PutObject(Retention|LegalHold|LockConfiguration)|ObjectLockMode/;
  expect(files.filter(name => forbidden.test(readFileSync(name, 'utf8')))).toEqual([]);
});

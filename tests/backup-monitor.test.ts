import { expect, test } from 'bun:test';
import { checkBackup } from '../scripts/check-backup.js';

const now = Date.parse('2026-12-20T04:00:00.000Z');
const env = { BACKUP_MAX_AGE_SECONDS: '60', BACKUP_VERIFIED_AT: '2026-12-20T03:59:00.000Z' };

test('[AC-48] backup age includes the exact limit and fails closed on unknown or future receipts', async () => {
  expect((await checkBackup(env, now)).issues).toEqual(['WAL_MONITOR_UNCONFIGURED']);
  expect((await checkBackup(env, now + 1)).issues).toContain('BACKUP_OVERDUE');
  for (const stamp of ['', 'invalid', '2026-12-20T04:00:00.001Z', '2026-02-31T00:00:00.000Z']) {
    expect((await checkBackup({ ...env, BACKUP_VERIFIED_AT: stamp }, now)).issues).toContain('BACKUP_RECEIPT_UNVERIFIED');
  }
  for (const limit of ['', '0', '-1', '1.5', 'Infinity', '1e6', '0x100', ' 60', '60 ', '+60', '60.0', '9007199254740992']) {
    expect((await checkBackup({ ...env, BACKUP_MAX_AGE_SECONDS: limit }, now)).issues).toContain('INVALID_BACKUP_INTERVAL');
  }
});

test('[AC-48] unavailable backup telemetry raises an actionable alert without exposing connection details', async () => {
  for (const url of ['invalid-monitor-secret', 'postgresql://observer:private-value@127.0.0.1:1/synthetic']) {
    const report = await checkBackup({ ...env, BACKUP_MONITOR_DATABASE_URL: url }, now);
    expect(report.status).toBe('alert');
    expect(report.issues).toEqual(['WAL_MONITOR_UNAVAILABLE']);
    expect(report.walBacklog).toBeNull();
    expect(report.owner).toBe('database-operations');
    expect(JSON.stringify(report)).not.toContain('private-value');
    expect(JSON.stringify(report)).not.toContain('invalid-monitor-secret');
  }
});

test('[AC-48] WAL pending checks require an explicit positive integer limit', async () => {
  expect((await checkBackup(env, now)).issues).toEqual(['WAL_MONITOR_UNCONFIGURED']);
  for (const limit of ['', '0', '-1', '1.5', '1e2', 'Infinity', '9007199254740992']) {
    expect((await checkBackup({ ...env, BACKUP_WAL_MAX_PENDING_SECONDS: limit }, now)).issues).toEqual([
      'INVALID_WAL_PENDING_INTERVAL', 'WAL_MONITOR_UNCONFIGURED',
    ]);
  }
  expect((await checkBackup({ ...env, BACKUP_WAL_MAX_PENDING_SECONDS: '1' }, now)).issues).toEqual(['WAL_MONITOR_UNCONFIGURED']);
});

test('[OPS-04] cluster identity requires both exact identifiers and a live match', async () => {
  const id = '7251234567890123456';
  const settings = { ...env, BACKUP_EXPECTED_SYSTEM_ID: id, BACKUP_RECEIPT_SYSTEM_ID: id };
  for (const key of ['BACKUP_EXPECTED_SYSTEM_ID', 'BACKUP_RECEIPT_SYSTEM_ID']) {
    for (const invalid of [undefined, '', '0', '-1', '01', '1e3', ' 1', '9223372036854775808']) {
      const report = await checkBackup({ ...settings, [key]: invalid }, now);
      expect(report.issues).toEqual(['INVALID_BACKUP_SYSTEM_ID', 'WAL_MONITOR_UNCONFIGURED']);
      expect(report.systemIdentity).toBe('unverified');
    }
  }
  const offline = await checkBackup(settings, now);
  expect(offline.systemIdentity).toBe('unverified');
  expect(offline.issues).toEqual(['WAL_MONITOR_UNCONFIGURED']);
  expect(JSON.stringify(offline)).not.toContain(id);
});

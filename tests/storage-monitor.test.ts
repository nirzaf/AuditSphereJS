import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkStorage } from '../scripts/check-storage.js';

const start = Date.parse('2026-12-21T01:00:00.000Z');
const env = { STORAGE_MONITOR_PATH: resolve('private-volume'), STORAGE_MIN_AVAILABLE_BYTES: '100',
  STORAGE_MAX_GROWTH_BYTES_PER_HOUR: '3600', STORAGE_MAX_SAMPLE_AGE_SECONDS: '60', STORAGE_MIN_FREE_INODES: '20' };
const disk = { target: 'a'.repeat(64), capacityBytes: 10n ** 19n, usedBytes: 2n ** 54n,
  availableBytes: 100n, freeInodes: 20n };
const first = checkStorage(env, start, () => disk);
const baseline = { ...env, STORAGE_PREVIOUS_REPORT: JSON.stringify(first) };
const now = start + 60_000;

test('[AC-48] exact storage limits are inclusive and one byte over the growth rate alerts', () => {
  expect(first.issues).toEqual(['STORAGE_BASELINE_MISSING']);
  expect(first.growth).toBeNull();
  const at = checkStorage(baseline, now, () => ({ ...disk, usedBytes: disk.usedBytes + 60n }));
  expect(at.status).toBe('ok');
  expect(at.growth).toEqual({ elapsedMs: 60000, deltaBytes: '60' });
  const above = checkStorage(baseline, now - 1, () => ({ ...disk, usedBytes: disk.usedBytes + 60n }));
  expect(above.issues).toEqual(['STORAGE_GROWTH_HIGH']);
  const combined = checkStorage(baseline, now, () => ({ ...disk, availableBytes: 99n, freeInodes: 19n, usedBytes: disk.usedBytes + 61n }));
  expect(combined.issues).toEqual(['STORAGE_SPACE_LOW', 'STORAGE_INODES_LOW', 'STORAGE_GROWTH_HIGH']);
  expect(combined.growth?.deltaBytes).toBe('61');
  expect(combined.owner).toBe('infrastructure-operations');
  expect(combined.runbook).toBe('docs/runbooks/storage-monitor.md');
});

test('[OPS-04] capacity is still checked without a comparable prior observation', () => {
  const read = () => ({ ...disk, availableBytes: 0n });
  for (const time of [start - 1, start])
    expect(checkStorage(baseline, time, read).issues).toEqual(['STORAGE_SPACE_LOW', 'STORAGE_BASELINE_INVALID']);
  const stale = checkStorage(baseline, now + 1, read);
  expect(stale.issues).toEqual(['STORAGE_SPACE_LOW', 'STORAGE_BASELINE_OVERDUE']);
  expect(stale.growth).toBeNull();
  const other = checkStorage(baseline, now, () => ({ ...disk, target: 'b'.repeat(64) }));
  expect(other.issues).toEqual(['STORAGE_TARGET_CHANGED']);
  expect(other.growth).toBeNull();
  const unavailable = () => ({ ...disk, freeInodes: null });
  expect(checkStorage(baseline, now, unavailable).issues).toEqual(['STORAGE_INODES_UNAVAILABLE']);
  const { STORAGE_MIN_FREE_INODES: _optional, ...bytesOnly } = baseline;
  expect(checkStorage(bytesOnly, now, unavailable).issues).toEqual([]);
});

test('[OPS-04] a capacity change on the same device invalidates only the growth comparison', () => {
  for (const capacityBytes of [disk.capacityBytes * 2n, disk.capacityBytes / 2n]) {
    const resized = { ...disk, capacityBytes, availableBytes: 99n, freeInodes: 19n, usedBytes: disk.usedBytes + 61n };
    const report = checkStorage(baseline, now, () => resized);
    expect(report.issues).toEqual(['STORAGE_SPACE_LOW', 'STORAGE_INODES_LOW', 'STORAGE_CAPACITY_CHANGED']);
    expect(report.growth).toBeNull();
    expect(report.sample?.target).toBe(first.sample?.target);
    expect(report.sample?.capacityBytes).toBe(capacityBytes.toString());
    const verified = { ...baseline, STORAGE_PREVIOUS_REPORT: JSON.stringify(report) };
    const next = checkStorage(verified, now + 30_000, () => ({ ...resized, availableBytes: 100n, freeInodes: 20n,
      usedBytes: resized.usedBytes + 31n }));
    expect(next.issues).toEqual(['STORAGE_GROWTH_HIGH']);
    expect(next.growth).toEqual({ elapsedMs: 30000, deltaBytes: '31' });
  }
});

test('[OPS-04] refuse malformed limits and impossible measurements without logging inputs', () => {
  for (const key of Object.keys(env).filter(k => k !== 'STORAGE_MONITOR_PATH')) {
    for (const value of ['0', '-1', '1e6', '0.5', '', '1'.repeat(41), ' 1']) {
      expect(checkStorage({ ...baseline, [key]: value }, now, () => disk).issues).toEqual(['STORAGE_INVALID_LIMITS']);
    }
  }
  for (const previous of ['private-text', 'x'.repeat(4097), '{}', ...[
    { target: '' }, { usedBytes: 100 }, { usedBytes: '-1' }, { capacityBytes: '2' }, { availableBytes: '001' },
    { checkedAt: '2026-02-30T00:00:00.000Z' },
  ].map(patch => JSON.stringify({ sample: { ...first.sample, ...patch } }))]) {
    const report = checkStorage({ ...env, STORAGE_PREVIOUS_REPORT: previous }, now, () => disk);
    expect(report.issues).toEqual(['STORAGE_BASELINE_INVALID']);
    expect(JSON.stringify(report)).not.toContain('private-text');
  }
  expect(checkStorage({ ...env, STORAGE_MONITOR_PATH: 'relative' }).issues).toEqual(['STORAGE_TARGET_UNCONFIGURED']);
  const error = checkStorage(env, now, () => { throw new Error('private-volume'); });
  expect(error.issues).toEqual(['STORAGE_UNAVAILABLE']);
  expect(error.sample).toBeNull();
  expect(JSON.stringify(error)).not.toContain('private-volume');
});

test('[OPS-04] filesystem samples are bound to a directory and never write local state', () => {
  const root = mkdtempSync(join(tmpdir(), 'storage-monitor-'));
  try {
    const one = checkStorage({ ...env, STORAGE_MONITOR_PATH: root }, start);
    expect(one.sample?.target).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(one)).not.toContain(root);
    const other = checkStorage({ ...env, STORAGE_MONITOR_PATH: tmpdir(), STORAGE_PREVIOUS_REPORT: JSON.stringify(one) }, now);
    expect(other.issues).toContain('STORAGE_TARGET_CHANGED');
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

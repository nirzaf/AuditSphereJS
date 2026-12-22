import { createHash } from 'node:crypto';
import { realpathSync, statfsSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute } from 'node:path';

type Reading = {
  target: string;
  capacityBytes: bigint;
  availableBytes: bigint;
  usedBytes: bigint;
  freeInodes: bigint | null;
};

// Use space available to an ordinary process for headroom and allocated blocks
// for growth. Reserved blocks are neither available to the worker nor new writes.
function readFilesystem(path: string): Reading {
  const root = realpathSync(path);
  const before = statSync(root, { bigint: true });
  const { blocks, bsize, bfree, bavail, files, ffree } = statfsSync(root, { bigint: true });
  if (!before.isDirectory() || before.dev !== statSync(root, { bigint: true }).dev ||
      blocks <= 0n || bsize <= 0n || bfree < 0n || bfree > blocks || bavail < 0n || bavail > bfree)
    throw new Error('Unusable capacity reading');
  const target = createHash('sha256').update(JSON.stringify([hostname(), root, before.dev.toString()])).digest('hex');
  return { target, capacityBytes: blocks * bsize, availableBytes: bavail * bsize,
    usedBytes: (blocks - bfree) * bsize, freeInodes: files > 0n && ffree >= 0n && ffree <= files ? ffree : null };
}

const limit = (value?: string) => value && /^[1-9]\d{0,39}$/.test(value) ? BigInt(value) : null;

function previousSample(raw: string) {
  if (raw.length > 4096) return null;
  try {
    const sample: unknown = JSON.parse(raw)?.sample;
    if (!sample || typeof sample !== 'object' || !('target' in sample) || !('checkedAt' in sample) ||
        !('capacityBytes' in sample) || !('usedBytes' in sample) || !('availableBytes' in sample)) return null;
    if (typeof sample.target !== 'string' || !/^[0-9a-f]{64}$/.test(sample.target) ||
        typeof sample.usedBytes !== 'string' || !/^(0|[1-9]\d{0,39})$/.test(sample.usedBytes) ||
        typeof sample.availableBytes !== 'string' || !/^(0|[1-9]\d{0,39})$/.test(sample.availableBytes) ||
        typeof sample.capacityBytes !== 'string' || !limit(sample.capacityBytes) ||
        BigInt(sample.usedBytes) + BigInt(sample.availableBytes) > BigInt(sample.capacityBytes) ||
        typeof sample.checkedAt !== 'string') return null;
    const time = Date.parse(sample.checkedAt);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== sample.checkedAt) return null;
    return { target: sample.target, time, capacity: BigInt(sample.capacityBytes), used: BigInt(sample.usedBytes) };
  } catch {
    return null;
  }
}

export function checkStorage(env: NodeJS.ProcessEnv, now = Date.now(), read = readFilesystem) {
  const issues: string[] = [];
  const checkedAt = new Date(now).toISOString();
  const minBytes = limit(env.STORAGE_MIN_AVAILABLE_BYTES);
  const minInodes = limit(env.STORAGE_MIN_FREE_INODES);
  const maxGrowth = limit(env.STORAGE_MAX_GROWTH_BYTES_PER_HOUR);
  const maxAge = limit(env.STORAGE_MAX_SAMPLE_AGE_SECONDS);
  if (!minBytes || !maxGrowth || !maxAge || (env.STORAGE_MIN_FREE_INODES !== undefined && !minInodes))
    issues.push('STORAGE_INVALID_LIMITS');

  let current: Reading | undefined;
  const path = env.STORAGE_MONITOR_PATH;
  if (!path || !isAbsolute(path)) issues.push('STORAGE_TARGET_UNCONFIGURED');
  else {
    try { current = read(path); }
    catch { issues.push('STORAGE_UNAVAILABLE'); }
  }

  let growth: { elapsedMs: number; deltaBytes: string } | null = null;
  if (current) {
    if (minBytes && current.availableBytes < minBytes) issues.push('STORAGE_SPACE_LOW');
    if (minInodes && current.freeInodes === null) issues.push('STORAGE_INODES_UNAVAILABLE');
    else if (minInodes && current.freeInodes !== null && current.freeInodes < minInodes) issues.push('STORAGE_INODES_LOW');

    const raw = env.STORAGE_PREVIOUS_REPORT;
    const prior = raw && previousSample(raw);
    if (!raw) issues.push('STORAGE_BASELINE_MISSING');
    else if (!prior || prior.time >= now) issues.push('STORAGE_BASELINE_INVALID');
    else if (prior.target !== current.target) issues.push('STORAGE_TARGET_CHANGED');
    else if (maxAge && BigInt(now - prior.time) > maxAge * 1000n) issues.push('STORAGE_BASELINE_OVERDUE');
    // A same-device resize can change allocated filesystem metadata without new application writes.
    else if (prior.capacity !== current.capacityBytes) issues.push('STORAGE_CAPACITY_CHANGED');
    else {
      const elapsedMs = now - prior.time;
      const delta = current.usedBytes - prior.used;
      growth = { elapsedMs, deltaBytes: delta.toString() };
      if (maxGrowth && delta * 3_600_000n > maxGrowth * BigInt(elapsedMs)) issues.push('STORAGE_GROWTH_HIGH');
    }
  }
  const sample = current ? { target: current.target, checkedAt, capacityBytes: current.capacityBytes.toString(),
    availableBytes: current.availableBytes.toString(), usedBytes: current.usedBytes.toString(),
    freeInodes: current.freeInodes?.toString() ?? null } : null;
  return { status: issues.length ? 'alert' : 'ok', owner: 'infrastructure-operations',
    runbook: 'docs/runbooks/storage-monitor.md', checkedAt, issues, sample, growth };
}

if (import.meta.main) {
  const report = checkStorage(process.env);
  console.log(JSON.stringify(report));
  if (report.issues.length) process.exitCode = 1;
}

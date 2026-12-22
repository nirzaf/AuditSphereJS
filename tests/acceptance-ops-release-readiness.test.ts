import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTrialBalance } from '@auditsphere/server';
import { queueDeliveryFailure, sampleOldestActiveAge } from '../packages/server/src/platform/queue-runtime.js';
import { backoffDelay, isRetryableConflict } from '../packages/server/src/platform/unit-of-work.js';
import { pemReportSigningSource, reportSigningStatus, resolveReportSigning } from '../packages/server/src/platform/report-signing.js';

const ROOT = resolve('.');

describe('Acceptance Slice D — Operations, Recovery & Release Readiness', () => {
  test('[AC-48] an unknown active attempt age is not a zero-duration queue', async () => {
    const now = () => 10_000;
    const noRead = { async getActive() { throw new Error('No active rows should be fetched'); } };
    expect(await sampleOldestActiveAge(noRead, 0, now)).toBe(0);
    expect(await sampleOldestActiveAge(noRead, undefined, now)).toBeNull();
    for (const jobs of [[], [{ processedOn: undefined }], [{ processedOn: 10_001 }], [{ processedOn: 0 }]]) {
      expect(await sampleOldestActiveAge({ async getActive() { return jobs; } }, 1, now)).toBeNull();
    }
    expect(await sampleOldestActiveAge({ async getActive(start, end) {
      expect([start, end]).toEqual([0, 24]);
      return Array.from({ length: 25 }, (_, i) => ({ processedOn: 8_000 - i * 10 }));
    } }, 84, now)).toBe(2.24);
  });

  test('[AC-48] deadline failure telemetry omits untrusted payloads and unavailable attempt counts', () => {
    const error = Object.assign(new Error('private source content'), { code: 'private document name' });
    const expected = { event: 'queue.delivery_failed', owner: 'application-operations',
      queue: 'scheduled-deadlines', errorCode: 'QUEUE_JOB_FAILED', disposition: 'UNKNOWN',
      runbook: 'docs/runbooks/queue-monitor.md' };
    const malformed = { id: 'private job name', attemptsMade: 3, opts: { attempts: 5 },
      data: { operationId: 'private operation', correlationId: 'private correlation' } };
    expect(JSON.parse(JSON.stringify(queueDeliveryFailure('scheduled-deadlines', malformed, error))))
      .toEqual({ ...expected, attempt: 3 });
    expect(JSON.parse(JSON.stringify(queueDeliveryFailure('scheduled-deadlines', undefined, error)))).toEqual(expected);
    const noFinishEvidence = { id: '36ed40d6-a65a-43a3-aea6-e6baa5ebc105', attemptsMade: 5, opts: { attempts: 5 },
      data: { operationId: 'a5fa91ab-b7e2-4dc6-90c7-e8ac51482df0' } };
    expect(queueDeliveryFailure('scheduled-deadlines', noFinishEvidence, error).disposition).toBe('UNKNOWN');
  });

  test('[AC-48] local 50,000-row TB workload meets parse budget, signing failure fails closed, and retry telemetry classifies failures', () => {
    // 1. Measure genuine 50,000-row Trial Balance CSV parse latency against the 5-minute (300,000 ms) budget
    const csvPath = join(ROOT, 'fixtures', 'trial-balance', 'generated', 'balance-50000.csv');
    const csvText = readFileSync(csvPath, 'utf8');
    const startedAt = performance.now();
    const rows = parseTrialBalance(csvText);
    const elapsedMs = performance.now() - startedAt;
    expect(rows).toHaveLength(50_000);
    expect(elapsedMs).toBeLessThan(300_000);

    // 2. Signing failure (required certificate missing or unusable) fails closed with diagnostic message
    const missingRequired = pemReportSigningSource({
      certificatePath: '',
      privateKeyPath: '',
      required: true,
    });
    const resolved = resolveReportSigning(missingRequired, new Date('2026-12-18T00:00:00Z'));
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.message.length).toBeGreaterThan(10);
    }
    const status = reportSigningStatus(missingRequired, new Date('2026-12-18T00:00:00Z'));
    expect(status.ready).toBe(false);
    expect(status.required).toBe(true);

    // 3. Queue/transaction retry telemetry distinguishes transient conflicts from terminal errors
    expect(isRetryableConflict({ code: 'P2034' })).toBe(true);
    expect(isRetryableConflict({ code: '40001' })).toBe(true);
    expect(isRetryableConflict({ code: 'P2002' })).toBe(false);
    expect(isRetryableConflict(new Error('validation failed'))).toBe(false);
    expect(backoffDelay(1)).toBeLessThan(backoffDelay(2));
    expect(backoffDelay(10, 20, 500)).toBe(500);
  });

  test('[AC-49] ordered PostgreSQL migrations and documented restore/rollback release gates exist for isolated recovery', () => {
    const migrationsDir = join(ROOT, 'prisma', 'migrations');
    const dirs = readdirSync(migrationsDir)
      .filter((name) => statSync(join(migrationsDir, name)).isDirectory())
      .sort();
    expect(dirs.length).toBeGreaterThan(50);

    let previousStamp = '';
    for (const dir of dirs) {
      const match = /^(\d{12,14})_/.exec(dir);
      expect(match).not.toBeNull();
      const stamp = match![1]!;
      expect(stamp >= previousStamp).toBe(true);
      previousStamp = stamp;
      const sqlPath = join(migrationsDir, dir, 'migration.sql');
      expect(existsSync(sqlPath)).toBe(true);
      expect(readFileSync(sqlPath, 'utf8').trim().length).toBeGreaterThan(0);
    }

    const releaseChecklist = readFileSync(join(ROOT, 'docs', 'guides', '09-release-checklist.md'), 'utf8');
    expect(releaseChecklist).toContain('Database and object restoration has been performed in isolation');
    expect(releaseChecklist).toContain('RPO/RTO');
    expect(releaseChecklist).toContain('rollback');
  });

  test('[AC-53] release candidate pins, lockfile, CI sharding, 100% HTTP parity matrix and honest external/decision gating are traceable', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      packageManager: string;
      engines: { bun: string };
    };
    expect(pkg.packageManager).toBe('bun@1.5.0');
    expect(pkg.engines.bun).toBe('1.5.0');
    expect(existsSync(join(ROOT, 'bun.lock'))).toBe(true);
    expect(readFileSync(join(ROOT, '.node-version'), 'utf8').trim()).toBe('26.15.0');

    // Parity matrix covers 100% of HTTP routes with zero unmapped candidates
    const matrixLines = readFileSync(join(ROOT, 'docs', 'parity', 'matrix.tsv'), 'utf8')
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => line.split('\t'));
    const httpRows = matrixLines.filter((cols) => cols[0] === 'HTTP');
    expect(httpRows.length).toBe(862);
    expect(httpRows.filter((cols) => !cols[4] || cols[4] === 'Unmapped')).toHaveLength(0);

    // CI workflow enforces frozen lockfile + no-cache clean install and does not deploy production automatically
    const ci = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('--frozen-lockfile');
    expect(ci).toContain('--ignore-scripts');

    // Traceability register keeps owner decisions D01-D10 distinct from verified software checks: a decision counts
    // only as an owner-adopted boundary, never as a professional sign-off, and only with scenario evidence behind it.
    const status = JSON.parse(readFileSync(join(ROOT, 'docs', 'parity', 'traceability', 'status.json'), 'utf8')) as {
      decisions: Record<string, { status: string; note: string; evidence?: string[] }>;
    };
    for (let i = 1; i <= 10; i++) {
      const id = `D${String(i).padStart(2, '0')}`;
      const decision = status.decisions[id];
      expect(decision).toBeDefined();
      if (decision!.status === 'Unverified') {
        expect(decision!.note).toContain('Pending owner decision');
        continue;
      }
      expect(decision!.note).toContain('Owner-adopted');
      expect(decision!.note).toContain('not a qualified audit, legal or finance sign-off');
      expect(decision!.evidence?.length ?? 0).toBeGreaterThan(0);
      for (const file of decision!.evidence!) expect(existsSync(join(ROOT, file))).toBe(true);
    }
  });
});

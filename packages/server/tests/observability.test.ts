import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { completionFailure } from '../src/platform/observability/completion.js';
import { currentCorrelationId, createCorrelationId, runWithCorrelationId, validCorrelationId } from '../src/platform/observability/correlation.js';
import { sampleRepositoryBindings } from '../src/platform/observability/repository-bindings.js';
import { sampleUncertainOutcomes } from '../src/platform/observability/uncertain-outcomes.js';
import { OperationalMetrics } from '../src/platform/observability/metrics.js';
import { metricsAuthorized } from '../src/platform/observability/metrics-http.js';
import { safeLogFields } from '../src/platform/observability/logging.js';
import { Readiness } from '../src/platform/runtime.js';
import { db } from '../src/platform/db.js';

describe('operational observability', () => {
  afterEach(() => mock.restore());

  it('preserves completion refusals and logs only bounded operational fields on failure', () => {
    const log = spyOn(console, 'error').mockImplementation(() => {});
    for (const error of [new ConflictException('private condition'), new ForbiddenException('private authority')]) {
      expect(() => completionFailure('manual-freeze', error)).toThrow(error);
    }
    expect(log).not.toHaveBeenCalled();
    const error = new ServiceUnavailableException('private provider detail');
    expect(() => runWithCorrelationId('request-42', () => completionFailure('post-lock', error))).toThrow(error);
    expect(() => completionFailure('scheduled-freeze', error, 'deadline-42')).toThrow(error);
    expect(() => completionFailure('scheduled-freeze', error, 'invalid fallback')).toThrow(error);
    const events = log.mock.calls.map(args => JSON.parse(args[0]));
    const common = { event: 'audit.completion_failed', owner: 'application-operations',
      runbook: 'docs/runbooks/queue-monitor.md#release-and-freeze-failures' };
    expect(events).toEqual([
      { ...common, stage: 'post-lock', correlationId: 'request-42' },
      { ...common, stage: 'scheduled-freeze', correlationId: 'deadline-42' },
      { ...common, stage: 'scheduled-freeze', correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/u) },
    ]);
  });

  it('publishes only complete binding observations and removes absent verification timestamps', async () => {
    const metrics = new OperationalMetrics(false);
    const sample = { total: 4n, failed: 1n, drifted: 2n, future: 1n, oldestVerified: 8.25 };
    try {
      expect(metrics.render()).not.toContain('auditsphere_binding_snapshot');
      metrics.setBindingSnapshot(10_000, sample);
      metrics.setBindingSnapshot(9_000, { ...sample, drifted: 0n });
      for (const patch of [{ drifted: 5n }, { failed: -1n }, { oldestVerified: null }, { oldestVerified: NaN }])
        expect(() => metrics.setBindingSnapshot(11_000, { ...sample, ...patch })).toThrow();
      const query = mock().mockRejectedValue(new Error('private provider detail'));
      await expect(sampleRepositoryBindings({ $queryRaw: query } as unknown as typeof db, metrics)).rejects.toThrow();
      const rendered = metrics.render();
      expect(rendered).not.toContain('private provider detail');
      expect(rendered).toContain('auditsphere_binding_snapshot_timestamp_seconds 10\n');
      expect(rendered).toContain('auditsphere_binding_oldest_verified_timestamp_seconds 8.25\n');
      expect(rendered).toContain('auditsphere_repository_bindings{condition="drifted"} 2\n');
      expect(rendered).toContain('auditsphere_repository_bindings{condition="future_test"} 1\n');
      metrics.setBindingSnapshot(12_000, { total: 1n, failed: 1n, drifted: 1n, future: 0n, oldestVerified: null });
      expect(metrics.render()).not.toContain('auditsphere_binding_oldest_verified');
    } finally { metrics.close(); }
  });

  it('rejects partial and stale archive observations and clears the oldest deadline on recovery', () => {
    const metrics = new OperationalMetrics(false);
    const counts = { completedUnfrozen: 1n, releaseConflict: 1n, pendingUnverified: 2n, pendingOverdue: 3n, missing: 1n, overdue: 2n, held: 1n, failed: 2n, oldestDue: 8.25 };
    try {
      expect(metrics.render()).not.toContain('auditsphere_archive_');
      metrics.setArchiveSnapshot(10_000, counts);
      metrics.setArchiveSnapshot(9_000, { ...counts, completedUnfrozen: 0n, releaseConflict: 0n, failed: 0n });
      for (const invalid of [{ completedUnfrozen: -1n }, { releaseConflict: -1n }, { pendingUnverified: -1n }, { pendingOverdue: -1n }, { missing: -1n }, { failed: 3n }, { held: 3n }, { oldestDue: null },
        { oldestDue: Number.NaN }, { oldestDue: 12 }, { overdue: 0n, failed: 0n, held: 0n }])
        expect(() => metrics.setArchiveSnapshot(11_000, { ...counts, ...invalid })).toThrow();
      const rendered = metrics.render();
      expect(rendered).toContain('auditsphere_archive_deadlines{condition="completed_unfrozen"} 1\n');
      expect(rendered).toContain('auditsphere_archive_deadlines{condition="release_conflict"} 1\n');
      expect(rendered).toContain('auditsphere_archive_snapshot_timestamp_seconds 10\n');
      expect(rendered).toContain('auditsphere_archive_deadlines{condition="failed"} 2\n');
      expect(rendered).toContain('auditsphere_archive_oldest_due_timestamp_seconds 8.25\n');
      expect(rendered).toContain('auditsphere_archive_pending_release{condition="unverified"} 2\n');
      expect(rendered).toContain('auditsphere_archive_pending_release{condition="overdue"} 3\n');
      metrics.setArchiveSnapshot(12_000, { completedUnfrozen: 0n, releaseConflict: 0n, pendingUnverified: 0n, pendingOverdue: 0n, missing: 0n, overdue: 0n, held: 0n, failed: 0n, oldestDue: null });
      expect(metrics.render()).toContain('auditsphere_archive_deadlines{condition="completed_unfrozen"} 0\n');
      expect(metrics.render()).toContain('auditsphere_archive_deadlines{condition="release_conflict"} 0\n');
      expect(metrics.render()).not.toContain('auditsphere_archive_oldest_due');
    } finally { metrics.close(); }
  });

  it('reports only the latest complete durable uncertainty sample without arbitrary labels', () => {
    const metrics = new OperationalMetrics(false);
    try {
      const sample = { operations: 1n, engagement: 2n, commercial: 3n, privateValue: 'private@example.test' };
      const timestamp = 'auditsphere_uncertain_snapshot_timestamp_seconds';
      expect(metrics.render()).not.toContain(timestamp);
      metrics.setUncertainSnapshot(10_000, sample);
      metrics.setUncertainSnapshot(9_000, { ...sample, operations: 0n });
      expect(() => metrics.setUncertainSnapshot(11_000, { ...sample, engagement: -1n })).toThrow();
      const rendered = metrics.render();
      expect(rendered).toContain(`${timestamp} 10\n`);
      expect(rendered).toContain('auditsphere_uncertain_outcomes{source="background_operation"} 1\n');
      expect(rendered).toContain('auditsphere_uncertain_outcomes{source="engagement_mail"} 2\n');
      expect(rendered).toContain('auditsphere_uncertain_outcomes{source="commercial_mail"} 3\n');
      expect(rendered).not.toContain('private');
      metrics.setUncertainSnapshot(12_000, { operations: 0n, engagement: 0n, commercial: 0n });
      expect(metrics.render()).toContain('auditsphere_uncertain_outcomes{source="commercial_mail"} 0\n');
    } finally { metrics.close(); }
  });

  it('leaves the last uncertainty count and timestamp intact when PostgreSQL cannot be sampled', async () => {
    const metrics = new OperationalMetrics(false);
    const query = mock().mockRejectedValue(new Error('private connection detail'));
    const database = { $queryRaw: query } as unknown as typeof db;
    try {
      metrics.setUncertainSnapshot(10_000, { operations: 1n, engagement: 0n, commercial: 0n });
      await expect(sampleUncertainOutcomes(database, metrics)).rejects.toThrow();
      const rendered = metrics.render();
      expect(rendered).toContain('auditsphere_uncertain_snapshot_timestamp_seconds 10\n');
      expect(rendered).toContain('auditsphere_uncertain_outcomes{source="background_operation"} 1\n');
      expect(rendered).not.toContain('private connection detail');
    } finally { metrics.close(); }
  });

  it('keeps correlation IDs validated and available through asynchronous work', async () => {
    expect(validCorrelationId('request_123')).toBe(true);
    expect(validCorrelationId('bad/request')).toBe(false);
    expect(createCorrelationId('bad/request')).toMatch(/^[0-9a-f-]{36}$/i);
    const observed = await runWithCorrelationId('request_123', async () => {
      await Promise.resolve();
      return currentCorrelationId();
    });
    expect(observed).toBe('request_123');
    expect(currentCorrelationId()).toBeUndefined();
  });

  it('bounds metric labels and records latency, queue, provider and pool health', () => {
    const metrics = new OperationalMetrics(false);
    try {
      const privateId = 'c2b2e369-87a4-4a9d-a9d9-09840e4838c7';
      metrics.recordHttp('get', `/api/v1/engagements/${privateId}/imports`, 200, 23);
      metrics.recordHttp('GET', '/api/v1/system/version?email=private@example.test', 200, 4);
      metrics.recordQueueOutcome('tb-import', 'failed');
      metrics.setQueueSnapshot('tb-import', { sampledAtMs: Date.now(), paused: false, waiting: 1, active: 2, delayed: 0, failed: 3,
        oldestWaitingAgeSeconds: 12, oldestActiveAgeSeconds: 4.125 });
      metrics.recordProvider('graph', 'download', false);
      const rendered = metrics.render({ total: 5, idle: 2, waiting: 1, max: 10 });
      expect(rendered).toContain('route="/api/v1/engagements/:id/imports"');
      expect(rendered).toContain('auditsphere_http_request_duration_seconds');
      expect(rendered).toContain('auditsphere_queue_is_paused{queue="tb-import"} 0');
      expect(rendered).toContain('auditsphere_queue_oldest_waiting_age_seconds');
      expect(rendered).toContain('auditsphere_queue_oldest_active_age_seconds{queue="tb-import"} 4.125');
      expect(rendered).toContain('auditsphere_queue_jobs_total{queue="tb-import",outcome="failed"} 1');
      expect(rendered).toContain('auditsphere_provider_requests_total{provider="graph",operation="download",outcome="failure"} 1');
      expect(rendered).toContain('auditsphere_database_pool_connections{state="waiting"} 1');
      expect(rendered).not.toContain(privateId);
      expect(rendered).not.toContain('private@example.test');
    } finally {
      metrics.close();
    }
  });

  it('keeps queue samples dated through failures and late responses until a newer sample succeeds', () => {
    const metrics = new OperationalMetrics(false);
    try {
      const sample = { sampledAtMs: 12_345, paused: true, waiting: 4, active: 1, delayed: 0, failed: 0,
        oldestWaitingAgeSeconds: 3, oldestActiveAgeSeconds: 7 };
      const timestamp = 'auditsphere_queue_snapshot_timestamp_seconds{queue="tb-import"}';
      const activeAge = 'auditsphere_queue_oldest_active_age_seconds{queue="tb-import"}';
      const paused = 'auditsphere_queue_is_paused{queue="tb-import"}';
      expect(metrics.render()).not.toContain(paused);
      expect(metrics.render()).not.toContain(timestamp);
      expect(metrics.render()).not.toContain(activeAge);
      metrics.setQueueSnapshot('tb-import', sample);
      metrics.recordQueueOutcome('tb-import', 'error');
      metrics.setQueueSnapshot('scheduled-deadlines', { ...sample, sampledAtMs: 24_000 });
      for (const sampledAtMs of [10_000, Number.NaN, Number.POSITIVE_INFINITY]) {
        metrics.setQueueSnapshot('tb-import', { ...sample, sampledAtMs, paused: false, waiting: 0 });
      }
      expect(() => metrics.setQueueSnapshot('tb-import', {
        ...sample, sampledAtMs: 25_000, paused: undefined as never,
      })).toThrow('Invalid queue pause sample');
      const stale = metrics.render();
      expect(stale).toContain(`${paused} 1\n`);
      expect(stale).toContain(`${timestamp} 12.345\n`);
      expect(stale).toContain('auditsphere_queue_jobs{queue="tb-import",state="waiting"} 4');
      expect(stale).toContain('auditsphere_queue_snapshot_timestamp_seconds{queue="scheduled-deadlines"} 24');
      expect(stale).toContain(`${activeAge} 7\n`);
      metrics.setQueueSnapshot('tb-import', { ...sample, sampledAtMs: 30_000, paused: false, waiting: 0, oldestActiveAgeSeconds: null });
      expect(metrics.render()).toContain(`${paused} 0\n`);
      expect(metrics.render()).toContain(`${timestamp} 30\n`);
      expect(metrics.render()).not.toContain(activeAge);
      expect(metrics.render()).toContain('auditsphere_queue_jobs{queue="tb-import",state="waiting"} 0');
      metrics.setQueueSnapshot('tb-import', { ...sample, sampledAtMs: 31_000, active: 0, oldestActiveAgeSeconds: 0 });
      expect(metrics.render()).toContain(`${activeAge} 0\n`);
    } finally {
      metrics.close();
    }
  });

  it('requires an exact bearer token and fails closed on missing or malformed authorization', () => {
    const token = 't041-observability-test-token-value-0123456789';
    expect(metricsAuthorized(`Bearer ${token}`, token)).toBe(true);
    expect(metricsAuthorized(`Bearer ${token}x`, token)).toBe(false);
    expect(metricsAuthorized(`bearer ${token}`, token)).toBe(false);
    expect(metricsAuthorized(undefined, token)).toBe(false);
    expect(metricsAuthorized(`Bearer ${token}`, undefined)).toBe(false);
  });

  it('redacts credentials and evidence recursively while retaining safe correlation and error codes', () => {
    const fields = safeLogFields({
      event: 'queue.job_failed',
      correlationId: 'request_123',
      errorCode: 'ECONNRESET',
      context: { accessToken: 'secret-token', password: 'secret-password', evidenceBody: 'client evidence bytes', retry: 2 },
    });
    expect(fields).toEqual({
      event: 'queue.job_failed', correlationId: 'request_123', errorCode: 'ECONNRESET',
      context: { accessToken: '[REDACTED]', password: '[REDACTED]', evidenceBody: '[REDACTED]', retry: 2 },
    });
    expect(JSON.stringify(fields)).not.toContain('secret-token');
    expect(JSON.stringify(fields)).not.toContain('client evidence bytes');
  });

  it('reports PostgreSQL outages as unready and optional Redis outages as degraded with recovery actions', async () => {
    const metrics = new OperationalMetrics(false);
    const queryRaw = mock().mockRejectedValue(Object.assign(new Error('private connection detail'), { code: 'ECONNREFUSED' }));
    const database = { $queryRaw: queryRaw } as unknown as typeof db;
    const redis = { ping: mock().mockResolvedValue(false), close: mock() };
    const readiness = new Readiness(database, metrics as never, redis);
    const result = await readiness.check();
    expect(result.status).toBe('unready');
    expect(result.dependencies).toEqual({ postgres: 'down', redis: 'down' });
    expect(result.alerts.map(item => item.code)).toEqual(['POSTGRES_UNAVAILABLE', 'REDIS_UNAVAILABLE']);
    expect(result.alerts.every(item => item.action.length > 20)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private connection detail');

    queryRaw.mockResolvedValue(1);
    const degraded = await readiness.check();
    expect(degraded.status).toBe('degraded');
    expect(degraded.alerts.map(item => item.code)).toEqual(['REDIS_UNAVAILABLE']);
    expect(degraded.alerts[0]?.action).toContain('durable');
    readiness.onModuleDestroy();
    metrics.close();
  });
});

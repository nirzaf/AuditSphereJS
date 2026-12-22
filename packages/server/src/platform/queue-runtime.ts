import type { Job } from 'bullmq';
import type { RedisOptions } from 'ioredis';
import { z } from 'zod';
import type { QueueName } from './observability/metrics.js';
import { validCorrelationId } from './observability/correlation.js';

export type QueueConnectionRole = 'producer' | 'worker';

/**
 * Producers fail a dispatch quickly while Redis is unavailable; their durable intent remains
 * in PostgreSQL for the next outbox pass. Worker connections keep reconnecting so Redis
 * maintenance does not require restarting the process.
 */
export function redisConnectionOptions(redisUrl: string, role: QueueConnectionRole): RedisOptions {
  const parsed = new URL(redisUrl);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new TypeError('Queue Redis URL must use redis or rediss');
  }
  const worker = role === 'worker';
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    ...(parsed.protocol === 'rediss:'
      ? { tls: { servername: parsed.hostname, rejectUnauthorized: true } }
      : {}),
    maxRetriesPerRequest: worker ? null : 1,
    enableOfflineQueue: worker,
    connectTimeout: worker ? 5_000 : 1_000,
    retryStrategy: (attempt: number) => Math.min(100 * 2 ** Math.min(attempt - 1, 5), 3_000),
  };
}

/** One-at-a-time parsing is the measured memory/CPU budget for the current worker image. */
export const trialBalanceWorkerOptions = {
  concurrency: 1,
  lockDuration: 60_000,
  stalledInterval: 30_000,
  maxStalledCount: 1,
} as const;

/** Failed jobs remain inspectable for a bounded period; PostgreSQL stays authoritative. */
export const durableQueueJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 2_000 },
  removeOnComplete: { age: 24 * 60 * 60, count: 5_000 },
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 1_000 },
} as const;

export function safeQueueErrorCode(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined;
  return typeof code === 'string' && /^[A-Z0-9_.:-]{1,120}$/.test(code)
    ? code
    : 'QUEUE_JOB_FAILED';
}

export const queueOwner = 'application-operations';

const activeSamplingLimit = 25;
type ActiveQueueReader = { getActive(start: number, end: number): Promise<Pick<Job, 'processedOn'>[]> };

/** Report the sampled current-attempt age, not the time since each job was originally enqueued. */
export async function sampleOldestActiveAge(queue: ActiveQueueReader, active: number | undefined, now = Date.now): Promise<number | null> {
  if (active === undefined || !Number.isSafeInteger(active) || active < 0) return null;
  if (active === 0) return 0;
  const jobs = await queue.getActive(0, activeSamplingLimit - 1);
  // Counts and jobs are sampled separately. Do not call a racing or incomplete read healthy.
  if (jobs.length !== Math.min(active, activeSamplingLimit)) return null;
  const measuredAt = now();
  if (!Number.isSafeInteger(measuredAt) || measuredAt <= 0) return null;
  let oldest = measuredAt;
  for (const { processedOn } of jobs) {
    if (processedOn === undefined || !Number.isSafeInteger(processedOn) || processedOn <= 0 || processedOn > measuredAt) return null;
    oldest = Math.min(oldest, processedOn);
  }
  return (measuredAt - oldest) / 1_000;
}

const deliveryId = z.uuid();
type Delivery = Pick<Job<{ operationId: string; correlationId?: string }>, 'id' | 'data' | 'attemptsMade' | 'opts' | 'finishedOn'>;

function failureDisposition(job: Delivery | undefined, jobId: string | undefined, attempt: number | undefined) {
  if (!job || !jobId || attempt === undefined) return 'UNKNOWN';
  // The pinned BullMQ worker emits failed after the state move. A terminal move sets finishedOn
  // even for an unrecoverable first attempt; automatic postponement/retry does not set it.
  const finished = job.finishedOn;
  if (typeof finished === 'number' && Number.isSafeInteger(finished) && finished > 0) return 'TERMINAL';
  const configuredAttempts = job.opts.attempts;
  return finished === undefined && typeof configuredAttempts === 'number' &&
    Number.isSafeInteger(configuredAttempts) && configuredAttempts > attempt
    ? 'RETRY_SCHEDULED' : 'UNKNOWN';
}

export function queueDeliveryFailure(queue: QueueName, job: Delivery | undefined, error: unknown) {
  // Inside a processor the attempt count is still the prior value; this builder is for the failed event.
  const jobId = deliveryId.safeParse(job?.id).data;
  const count = job?.attemptsMade;
  const attempt = typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : undefined;
  return {
    event: 'queue.delivery_failed', owner: queueOwner, queue,
    jobId, operationId: deliveryId.safeParse(job?.data?.operationId).data,
    correlationId: validCorrelationId(job?.data?.correlationId) ? job.data.correlationId : undefined,
    attempt, errorCode: safeQueueErrorCode(error),
    disposition: failureDisposition(job, jobId, attempt), runbook: 'docs/runbooks/queue-monitor.md',
  };
}

/**
 * BullMQ waits for its queue connection to become ready before Queue.add settles. Bound the
 * caller's wait so PostgreSQL dispatch claims are released promptly during Redis outages. A
 * timed-out Redis command may still be accepted later; stable job IDs make the next outbox pass
 * safe to repeat.
 */
export async function publishWithTimeout<T>(publish: () => Promise<T>, timeoutMs = 1_500): Promise<T> {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 30_000) {
    throw new TypeError('Queue publish timeout must be 50..30000 milliseconds');
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(publish),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('Queue publish timed out'), { code: 'QUEUE_PUBLISH_TIMEOUT' })), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Prevents duplicate cleanup paths when SIGINT/SIGTERM arrive close together. */
export function onceAsync(action: () => Promise<void>): () => Promise<void> {
  let closing: Promise<void> | undefined;
  return () => closing ??= action();
}

export function registerWorkerShutdown(
  register: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown,
  shutdown: () => Promise<void>,
  onError: () => void,
): void {
  const handle = () => { void shutdown().catch(onError); };
  register('SIGINT', handle);
  register('SIGTERM', handle);
}

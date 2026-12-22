import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Queue, Worker } from '../../packages/server/tests/bullmq-test-adapter.js';
import { assertUncertainOutcomes } from '../../packages/server/tests/uncertain-outcomes.js';
import type { TrialBalanceOutboxJob } from '../../packages/server/src/platform/outbox.js';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.AUDITSPHERE_RESTORED_LOCAL_IMPORT, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
const redis = new URL(process.env.REDIS_URL ?? '');
for (const url of [database, redis]) assert.ok(['localhost', '127.0.0.1'].includes(url.hostname));
assert.equal(database.pathname, '/auditsphere');
assert.equal(database.username, 'auditsphere_worker');
assert.equal(redis.protocol, 'redis:');
assert.equal(redis.pathname, '/0');
const storage = new URL(process.env.S3_ENDPOINT ?? '');
assert.equal(storage.protocol, 'http:');
assert.ok(['localhost', '127.0.0.1'].includes(storage.hostname));
assert.equal(process.env.STORAGE_PROVIDER, 'local-s3');
assert.match(process.env.S3_BUCKET ?? '', /^ac49-restore-[a-f0-9]{16}$/);
const [completedId, pendingId, expectedKey] = process.argv.slice(2);
for (const id of [completedId, pendingId]) assert.match(id ?? '', /^[0-9a-f-]{36}$/i);
assert.ok(completedId && pendingId && expectedKey);
assert.match(expectedKey, /^evidence\/[a-f0-9-]{36}\.csv$/);

const { db } = await import('../../packages/server/src/platform/db.js');
const { retrieveBytes } = await import('../../packages/server/src/platform/storage.js');
const { dispatchPendingOutbox, listUnknownBackgroundOperations, parseTrialBalanceOutbox } = await import('../../packages/server/src/platform/outbox.js');
const { createTrialBalanceImportProcessor } = await import('../../packages/server/src/modules/fieldwork/import-worker.js');
const connection = { host: redis.hostname, port: Number(redis.port), db: 0, maxRetriesPerRequest: null };
const name = 'restored-local-import-' + pendingId;
const queue = new Queue<TrialBalanceOutboxJob>(name, { connection });
let worker: Worker<TrialBalanceOutboxJob> | undefined;
try {
  const [role] = await db.$queryRaw<{ login: string; name: string }[]>`
    SELECT session_user::text AS login, current_database() AS name`;
  assert.deepEqual(role, { login: 'auditsphere_worker', name: 'auditsphere' });
  assert.equal(await queue.count(), 0);
  const pending = await db.outboxEvent.findUniqueOrThrow({ where: { operationId: pendingId } });
  const completed = await db.outboxEvent.findUniqueOrThrow({ where: { operationId: completedId } });
  assert.ok(pending.importId && completed.importId && completed.completedAt);
  assert.equal(pending.publishedAt, null);
  assert.equal(await db.tbRow.count({ where: { importId: pending.importId } }), 0);
  const rows = (importId: string) => db.tbRow.findMany({ where: { importId }, orderBy: { id: 'asc' },
    select: { id: true, code: true, current: true, prior: true } });
  const retained = await rows(completed.importId);
  assert.deepEqual(JSON.parse(JSON.stringify(retained)), JSON.parse(readFileSync('completed.json', 'utf8')));
  const beforeOperation = await db.backgroundOperation.findUniqueOrThrow({ where: { id: completedId } });
  type ExternalRecord = Record<string, unknown> & { id: string; state: string };
  const external = JSON.parse(readFileSync('external.json', 'utf8')) as {
    unknown: ExternalRecord; inherited: ExternalRecord; outbox: unknown[]; recoveryScanAt: string;
  };
  const compareJson = (value: unknown) => JSON.parse(JSON.stringify(value,
    (_key, field: unknown) => typeof field === 'bigint' ? field.toString() : field));
  const operationIds = [external.unknown.id, external.inherited.id];
  const externalOperation = (id: string) => db.backgroundOperation.findUniqueOrThrow({ where: { id } });
  const externalOutboxes = () => db.outboxEvent.findMany({ where: { operationId: { in: operationIds } }, orderBy: { id: 'asc' } });
  assert.equal(external.unknown.state, 'UNKNOWN');
  assert.equal(external.inherited.state, 'RUNNING');
  assert.deepEqual(compareJson(await externalOperation(external.unknown.id)), external.unknown);
  assert.deepEqual(compareJson(await externalOperation(external.inherited.id)), external.inherited);
  assert.deepEqual(compareJson(await externalOutboxes()), external.outbox);
  const publish = (data: TrialBalanceOutboxJob) => queue.add('parse', data, { jobId: data.operationId,
    attempts: 1, removeOnComplete: true, removeOnFail: true });
  const dispatched = await dispatchPendingOutbox(async job => {
    assert.equal(job.queue, 'tb-import');
    if (job.queue !== 'tb-import') throw new Error('Unexpected restored queue');
    assert.equal(job.jobId, pendingId);
    await publish(job.data);
  }, { now: new Date(external.recoveryScanAt) });
  assert.deepEqual(dispatched, { claimed: 1, published: 1, failed: 0 });
  assert.equal(await queue.getJob(completedId), undefined);
  let loads = 0;
  const processImport = createTrialBalanceImportProcessor(async (document, batch) => {
    assert.equal(batch.id, pending.importId);
    assert.equal(document.key, expectedKey);
    loads++;
    return retrieveBytes(document.key);
  });
  worker = new Worker<TrialBalanceOutboxJob>(name, processImport, { connection, autorun: false });
  const delivery = (id: string) => new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Restored local queue did not finish its delivery.')), 15_000);
    const onComplete = (job: { id?: string }) => { if (job.id === id) finish(); };
    const onFailure = (job: { id?: string } | undefined, error: Error) => { if (job?.id === id) finish(error); };
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      worker!.off('completed', onComplete).off('failed', onFailure).off('error', finish);
      if (error) reject(error); else resolve();
    };
    worker!.on('completed', onComplete).on('failed', onFailure).on('error', finish);
  });
  const first = delivery(pendingId);
  void worker.run().catch(error => worker?.emit('error', error));
  await first;
  const newlyRetained = await rows(pending.importId);
  assert.equal(newlyRetained.length, 2);
  assert.deepEqual(newlyRetained.map(row => [row.code, row.current.toFixed(6)]).sort(),
    [['3000', '75.123456'], ['4000', '-75.123456']]);
  assert.equal(loads, 1);
  const firstCompletion = await db.backgroundOperation.findUniqueOrThrow({ where: { id: pendingId } });
  assert.deepEqual(await dispatchPendingOutbox(async () => assert.fail('Completed local work must stay out of dispatch.')),
    { claimed: 0, published: 0, failed: 0 });
  // A queue acknowledgement can be lost during a restart. Redelivery cannot re-import either completed batch.
  for (const event of [completed, pending]) {
    const replay = delivery(event.operationId);
    await Promise.all([publish(parseTrialBalanceOutbox(event)), replay]);
  }
  assert.equal(loads, 1);
  assert.deepEqual(await rows(completed.importId), retained);
  assert.deepEqual(await db.backgroundOperation.findUniqueOrThrow({ where: { id: completedId } }), beforeOperation);
  assert.deepEqual(await rows(pending.importId), newlyRetained);
  const result = await db.backgroundOperation.findUniqueOrThrow({ where: { id: pendingId } });
  assert.deepEqual(result, firstCompletion);
  assert.deepEqual(result.result, { status: 'MAPPING_REQUIRED', rowCount: 2 });
  assert.equal(result.state, 'COMPLETED');
  assert.ok((await db.outboxEvent.findUniqueOrThrow({ where: { operationId: pendingId } })).completedAt);
  assert.deepEqual(compareJson(await externalOperation(external.unknown.id)), external.unknown);
  assert.deepEqual(compareJson(await externalOperation(external.inherited.id)), { ...external.inherited,
    state: 'UNKNOWN', unknownCode: 'OPERATION_LEASE_EXPIRED', updatedAt: external.recoveryScanAt });
  assert.deepEqual(compareJson(await externalOutboxes()), external.outbox, 'recovery must not claim, finish or redispatch either external outbox');
  assert.deepEqual((await listUnknownBackgroundOperations()).map(row => row.id).sort(), operationIds.sort());
  await assertUncertainOutcomes(db, { operations: 2, engagement: 0, commercial: 0 });
  for (const id of operationIds) assert.equal(await queue.getJob(id), undefined);
  console.log('AC-49 restored local queue completed once; retained import and retries unchanged');
  console.log('AC-49 restored worker read its separate object store once');
  console.log('AC-49 existing unknown retained; inherited external attempt isolated without redispatch');
} finally {
  try { await worker?.close(true); } finally {
    try { await queue.close(); } finally { await db.$disconnect(); }
  }
}

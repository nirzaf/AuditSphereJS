import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { Queue } from '../../packages/server/tests/bullmq-test-adapter.js';
import { redisConnectionOptions } from '../../packages/server/src/platform/queue-runtime.js';

const { Client } = createRequire(resolve('packages/server/package.json'))('pg') as typeof import('pg');
const prisma = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const host = '127.0.0.1';
const work = mkdtempSync(join(tmpdir(), 'auditsphere-monitor-'));
const services: StartedTestContainer[] = [];
const secret = () => randomBytes(24).toString('hex');
const isolated = { PATH: process.env.PATH, NODE_ENV: 'test', DOTENV_CONFIG_PATH: join(work, 'empty.env') };

async function portNumber() {
  const socket = createServer().listen(0, host);
  await once(socket, 'listening');
  const address = socket.address();
  assert.ok(address && typeof address === 'object');
  socket.close();
  await once(socket, 'close');
  return address.port;
}

async function until(check: () => Promise<boolean>, label: string, timeout = 90_000) {
  const end = performance.now() + timeout;
  do {
    if (await check()) return;
    await delay(500);
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${label}`);
}

async function rehearse() {
  const pg = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere')
    .withUsername('monitor_owner').withPassword(secret()).start();
  services.push(pg);
  const url = pg.getConnectionUri();
  assert.ok([host, 'localhost'].includes(new URL(url).hostname));
  const role = new URL(url);
  role.username = 'auditsphere_worker';
  role.password = secret();
  writeFileSync(join(work, '.env'), '', { mode: 0o600 });
  const env = { ...isolated, DATABASE_URL: url, MIGRATION_DATABASE_URL: url, WORKER_DATABASE_URL: role.href };
  for (const [label, cwd, args] of [
    ['Migration', process.cwd(), [prisma, 'migrate', 'deploy']],
    ['Role provisioning', work, [resolve('packages/server/scripts/provision-local-roles.ts')]],
  ] as const) {
    const result = spawnSync(process.execPath, ['--no-env-file', ...args], { cwd, env, timeout: 180_000, stdio: 'ignore' });
    assert.equal(result.status, 0, label + ' failed in isolated fixture');
  }
  const redis = await new GenericContainer('redis:8.10@sha256:6f81e8915c60b065a524e6967e0ad1c639ba6efa84d669f823683ea04d9150ee')
    .withExposedPorts(6379).withCommand(['redis-server', '--appendonly', 'yes', '--maxmemory-policy', 'noeviction'])
    .withWaitStrategy(Wait.forLogMessage('Ready to accept connections', 1)).start();
  services.push(redis);
  const access = randomBytes(10).toString('hex'), key = secret();
  const store = await new GenericContainer('rustfs/rustfs@sha256:8cc9801755448b71a786705ce76692c77e14936cccd87cf2fc31842e58f4d1ff')
    .withEnvironment({ RUSTFS_ACCESS_KEY: access, RUSTFS_SECRET_KEY: key, RUSTFS_ADDRESS: ':9000' })
    .withCommand(['/data']).withExposedPorts(9000).withWaitStrategy(Wait.forListeningPorts()).start();
  services.push(store);
  const db = new Client({ connectionString: url });
  await db.connect();
  const redisUrl = `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`;
  const controlQueue = new Queue('tb-import', { connection: redisConnectionOptions(redisUrl, 'producer') });
  try {
    await controlQueue.pause();
    const firm = randomUUID(), client = randomUUID(), engagement = randomUUID();
    const conflicting = randomUUID(), releases = [randomUUID(), randomUUID()];
    await db.query('INSERT INTO "Firm" (id,name) VALUES ($1, $2)', [firm, 'Synthetic firm']);
    await db.query('INSERT INTO "Client" (id,"firmId",name) VALUES ($1,$2,$3)', [client, firm, 'Synthetic client']);
    await db.query('INSERT INTO "Engagement" (id,"firmId","clientId",name) VALUES ($1,$2,$3,$4)', [engagement, firm, client, 'Synthetic engagement']);
    await db.query(`UPDATE "Engagement" SET state = 'DELIVERABLE_RELEASE' WHERE id = $1`, [engagement]);
    const restricted = new Client({ connectionString: role.href });
    await restricted.connect();
    try {
      const legacy = await restricted.query('SELECT * FROM public.ambiguous_commercial_mail_count');
      assert.deepEqual(legacy.rows, [{ unresolved: '0' }]);
      await assert.rejects(restricted.query('SELECT code FROM "CommercialMailDeliveryAttempt" LIMIT 0'), { code: '42501' });
      const days = await restricted.query('SELECT * FROM public.pending_release_approval_days');
      assert.deepEqual(days.rows, [{ approved_day: null, engagements: '1' }]);
      await assert.rejects(restricted.query('SELECT evidence FROM "EngagementTransition" LIMIT 0'), { code: '42501' });
      await assert.rejects(restricted.query('SELECT "signedReportBytes" FROM "AuditReportSignatureApproval" LIMIT 0'), { code: '42501' });
    } finally { await restricted.end(); }
    const addUnknown = () => db.query(`INSERT INTO background_operations
      (id,"firmId","clientId","engagementId",type,state,"unknownCode")
      VALUES (gen_random_uuid(),$1,$2,$3,'external.notification','UNKNOWN','OPERATION_LEASE_EXPIRED')`, [firm, client, engagement]);
    await addUnknown();
    const port = await portNumber(), token = secret();
    const worker = spawn(process.execPath, ['--no-env-file', resolve('apps/worker/dist/main.js')], {
      cwd: work, stdio: ['ignore', 'pipe', 'pipe'], env: {
        ...isolated, DATABASE_URL: role.href, WORKER_DATABASE_URL: role.href,
        REDIS_URL: redisUrl,
        STORAGE_PROVIDER: 'local-s3', S3_ENDPOINT: `http://${store.getHost()}:${store.getMappedPort(9000)}`,
        S3_ACCESS_KEY: access, S3_SECRET_KEY: key, S3_BUCKET: 'monitor-fixture', NOTIFICATION_PROVIDER: 'disabled',
        OBSERVABILITY_METRICS_HOST: host, OBSERVABILITY_METRICS_PORT: String(port), OBSERVABILITY_METRICS_TOKEN: token,
      },
    });
    const exited = once(worker, 'exit');
    let ready = false, failed = false, bindingFailed = false, archiveFailed = false, mailFailed = false;
    // Parse complete lines without forwarding process output or connection details.
    createInterface({ input: worker.stdout }).on('line', line => {
      if (line.includes('metrics.listener_ready')) ready = true;
    });
    createInterface({ input: worker.stderr }).on('line', line => {
      if (line.includes('Commercial mail delivery pass failed')) mailFailed = true;
      if (!line.includes('.sample_failed')) return;
      try {
        const event = JSON.parse(line);
        const safe = event.owner === 'application-operations'
          && typeof event.action === 'string' && event.action.includes('docs/runbooks/queue-monitor.md')
          && ![token, key, role.password, firm, client, engagement].some(value => line.includes(value));
        if (event.event === 'uncertain_outcomes.sample_failed') failed = safe;
        if (event.event === 'archive_deadlines.sample_failed') archiveFailed = safe;
        if (event.event === 'repository_bindings.sample_failed') bindingFailed = safe;
      } catch { failed = false; bindingFailed = false; archiveFailed = false; }
    });
    const scrape = (auth?: string) => fetch(`http://${host}:${port}/metrics`, {
      headers: auth ? { authorization: 'Bearer ' + auth } : {}, signal: AbortSignal.timeout(3000), redirect: 'error',
    });
    const sample = async () => {
      const response = await scrape(token);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const text = await response.text();
      for (const value of [token, role.password, key, firm, client, engagement, conflicting, ...releases]) assert.ok(!text.includes(value), 'Sensitive value in metrics');
      const time = Number(/^auditsphere_uncertain_snapshot_timestamp_seconds (\S+)$/m.exec(text)?.[1]);
      const count = Number(/^auditsphere_uncertain_outcomes\{source="background_operation"\} (\d+)$/m.exec(text)?.[1]);
      const bindingTime = Number(/^auditsphere_binding_snapshot_timestamp_seconds (\S+)$/m.exec(text)?.[1]);
      const bindings = Number(/^auditsphere_repository_bindings\{condition="total"\} (\d+)$/m.exec(text)?.[1]);
      const archiveTime = Number(/^auditsphere_archive_snapshot_timestamp_seconds (\S+)$/m.exec(text)?.[1]);
      const missing = Number(/^auditsphere_archive_deadlines\{condition="missing"\} (\d+)$/m.exec(text)?.[1]);
      const conflicts = Number(/^auditsphere_archive_deadlines\{condition="release_conflict"\} (\d+)$/m.exec(text)?.[1]);
      const unverified = Number(/^auditsphere_archive_pending_release\{condition="unverified"\} (\d+)$/m.exec(text)?.[1]);
      const idleQueues = ['tb-import', 'scheduled-deadlines'].every(queue =>
        text.split('\n').includes(`auditsphere_queue_oldest_active_age_seconds{queue="${queue}"} 0`));
      const importPaused = Number(/^auditsphere_queue_is_paused\{queue="tb-import"\} ([01])$/m.exec(text)?.[1]);
      const deadlinePaused = Number(/^auditsphere_queue_is_paused\{queue="scheduled-deadlines"\} ([01])$/m.exec(text)?.[1]);
      const importQueueTime = Number(/^auditsphere_queue_snapshot_timestamp_seconds\{queue="tb-import"\} (\S+)$/m.exec(text)?.[1]);
      return { time, count, bindingTime, bindings, archiveTime, missing, conflicts, unverified, idleQueues, importPaused, deadlinePaused, importQueueTime };
    };
    try {
      await until(async () => {
        assert.equal(worker.exitCode, null, 'Worker exited before the metrics listener was ready');
        return ready;
      }, 'listener', 30_000);
      for (const auth of [undefined, secret()]) {
        const denied = await scrape(auth);
        assert.equal(denied.status, 401);
        assert.equal(await denied.text(), '');
      }
      await until(async () => {
        const initial = await sample();
        return initial.count === 1 && initial.missing === 0 && initial.conflicts === 0 && initial.unverified === 1 && Number.isFinite(initial.archiveTime) &&
          initial.bindings === 0 && Number.isFinite(initial.bindingTime) && initial.idleQueues;
      }, 'first successful sample', 15_000);
      const first = await sample();
      assert.equal(first.importPaused, 1, 'A paused but empty queue must not look like an open and idle queue');
      assert.equal(first.deadlinePaused, 0, 'The other queue remains independently open');
      assert.ok(Number.isFinite(first.importQueueTime));
      const started = performance.now();
      assert.ok(Number.isFinite(first.time));
      console.log('Protected startup scrape passed. Waiting for a failed database observation.');
      await db.query('REVOKE SELECT ("deliveryState") ON "CommercialNotification" FROM auditsphere_worker');
      await db.query('REVOKE SELECT ("releasedAt") ON "EngagementHold" FROM auditsphere_worker');
      await db.query(`UPDATE "Engagement" SET state = 'COMPLIANCE_COUNTDOWN' WHERE id = $1`, [engagement]);
      // Retained cancelled jobs cannot enqueue work. Their release references still disagree.
      await db.query(`INSERT INTO "Engagement" (id,"firmId","clientId",name,state)
        VALUES ($1,$2,$3,'Conflicting archive references','COMPLIANCE_COUNTDOWN')`, [conflicting, firm, client]);
      for (const release of releases) {
        await db.query(`INSERT INTO scheduled_deadlines
          (id,"firmId","clientId","engagementId","idempotencyKey","eventType",classification,"dueAt",payload,state,"cancelledAt","updatedAt")
          VALUES (gen_random_uuid(),$1,$2,$3,$4,'compliance.archive_lock_60d','ENFORCEMENT',now() + interval '1 day',
            jsonb_build_object('finalReleaseTransitionId',$5::text),'CANCELLED',now(),now())`, [firm, client, conflicting, randomUUID(), release]);
      }
      await addUnknown();
      await until(async () => failed, 'worker sample failure event');
      const failureAfter = performance.now() - started;
      assert.ok(failureAfter >= 55_000, 'Failure must come from the next scheduled observation');
      await until(async () => (await sample()).bindingTime > first.bindingTime, 'independent binding sample', 10_000);
      await until(async () => archiveFailed, 'archive sample failure event', 10_000);
      const second = await sample();
      assert.deepEqual(second, { ...first, bindingTime: second.bindingTime, importQueueTime: second.importQueueTime });
      assert.ok(second.importQueueTime > first.importQueueTime, 'Redis queue sampling advances independently of failed database reads');
      await db.query('REVOKE SELECT ON "M365RepositoryBinding" FROM auditsphere_worker');
      console.log('Failed sample retained its count and timestamp. Waiting for recovery.');
      await db.query('GRANT SELECT ("releasedAt") ON "EngagementHold" TO auditsphere_worker');
      await db.query('GRANT SELECT ("deliveryState") ON "CommercialNotification" TO auditsphere_worker');
      await until(async () => (await sample()).count === 2, 'new sample after recovery');
      await until(async () => bindingFailed, 'binding sample failure event', 10_000);
      await until(async () => (await sample()).missing === 1, 'missing deadline after recovery', 10_000);
      const recovered = await sample();
      assert.ok(recovered.archiveTime > first.archiveTime);
      assert.equal(recovered.unverified, 0);
      assert.equal(recovered.conflicts, 1);
      console.log('Archive sampling retained its timestamp on failure and detected a missing deadline and conflicting releases on recovery.');
      assert.equal(recovered.bindingTime, second.bindingTime);
      assert.equal(recovered.bindings, 0);
      await db.query('GRANT SELECT ON "M365RepositoryBinding" TO auditsphere_worker');
      const interval = recovered.time - first.time;
      assert.ok(interval >= 119 && interval <= 150, 'Recovery must occur on the second minute tick');
      assert.ok(performance.now() - started - failureAfter >= 55_000, 'Recovery must wait for another interval');
      console.log(`Recovered from one to two unresolved operations in ${interval.toFixed(2)} seconds.`);
      await until(async () => (await sample()).bindingTime > recovered.bindingTime, 'binding sample recovery');
      assert.equal((await sample()).bindings, 0);
      console.log('Binding metrics retained the last observation during access loss and recovered independently.');
      const paused = await sample();
      assert.equal(paused.importPaused, 1, 'The monitor must not resume a queue');
      await controlQueue.resume();
      await until(async () => {
        const open = await sample();
        return open.importPaused === 0 && open.deadlinePaused === 0 && open.importQueueTime > paused.importQueueTime;
      }, 'new queue observation after resuming the synthetic import queue', 25_000);
      console.log('Queue sample distinguished paused idle and open idle, and reported resumption.');
      worker.kill('SIGTERM');
      await until(async () => worker.exitCode !== null || worker.signalCode !== null, 'graceful shutdown', 20_000);
      assert.equal(worker.exitCode, 0);
      assert.equal(mailFailed, false, 'Disabled commercial mail recovery failed under the worker login');
      console.log('Worker SIGTERM shutdown passed.');
    } finally {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
      await exited;
    }
  } finally { await Promise.all([controlQueue.close(), db.end()]); }
}

try { await rehearse(); }
finally {
  rmSync(work, { recursive: true, force: true });
  await Promise.all(services.map(service => service.stop()));
}

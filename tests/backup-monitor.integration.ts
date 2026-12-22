import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

test('[OPS-04] WAL monitoring reports a stuck archive before PostgreSQL counts a failure', { timeout: 90_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('backup_monitor')
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .withCommand(['postgres', '-c', 'archive_mode=on', '-c',
      'archive_command=while test -f /tmp/backup-monitor-hold; do sleep 0.25; done; mkdir -p /tmp/backup-monitor-wal && cp %p /tmp/backup-monitor-wal/%f'])
    .start();
  const run = async (args: string[]) => {
    const result = await container.exec(args, { user: 'postgres' });
    assert.equal(result.exitCode, 0, result.output);
    return result.output.trim();
  };
  const sql = (command: string) => run(['psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'test_owner', '-d', 'backup_monitor', '-c', command]);
  const rotate = async () => {
    const segment = await sql("SELECT pg_walfile_name(pg_create_restore_point('backup_monitor_fixture'))");
    assert.match(segment, /^[0-9A-F]{24}$/);
    await sql('SELECT pg_switch_wal()');
    return segment;
  };
  const waitForStatus = (segment: string, status: 'ready' | 'done') => run(['sh', '-ec', `
    for i in $(seq 1 60); do
      test -f "$PGDATA/pg_wal/archive_status/$1.$2" && exit 0
      sleep 0.25
    done
    exit 1
  `, 'backup-monitor', segment, status]);

  try {
    await waitForStatus(await rotate(), 'done');
    const password = randomBytes(24).toString('hex');
    await sql(`CREATE ROLE backup_observer LOGIN PASSWORD '${password}'`);
    const database = new URL(container.getConnectionUri());
    database.username = 'backup_observer';
    database.password = password;
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', BACKUP_MONITOR_DATABASE_URL: database.href,
      BACKUP_MAX_AGE_SECONDS: '600', BACKUP_VERIFIED_AT: new Date().toISOString() };
    const observe = (issues: string[], pendingSeconds?: string) => {
      const config = { ...env, BACKUP_WAL_MAX_PENDING_SECONDS: pendingSeconds };
      if (pendingSeconds === undefined) delete config.BACKUP_WAL_MAX_PENDING_SECONDS;
      const outcome = spawnSync(process.execPath, ['scripts/check-backup.ts'], { env: config, encoding: 'utf8', timeout: 15_000 });
      assert.equal(outcome.status, issues.length ? 1 : 0, outcome.stdout + outcome.stderr);
      const report = JSON.parse(outcome.stdout);
      assert.equal(report.owner, 'database-operations');
      assert.equal(report.status, issues.length ? 'alert' : 'ok');
      assert.deepEqual(report.issues, issues);
      assert.ok(!outcome.stdout.includes(password));
      return { report, output: outcome.stdout };
    };
    assert.equal(observe([]).report.walBacklog, null);
    assert.equal(observe(['WAL_BACKLOG_UNAVAILABLE'], '1').report.walBacklog, null);
    await sql('GRANT EXECUTE ON FUNCTION pg_catalog.pg_ls_archive_statusdir() TO backup_observer');
    await delay(1_200);
    assert.deepEqual(observe([], '1').report.walBacklog, { pendingFiles: '0', oldestPendingAt: null });

    await run(['touch', '/tmp/backup-monitor-hold']);
    const delayed = await rotate();
    await waitForStatus(delayed, 'ready');
    const firstWaiting = observe([], '60');
    assert.equal(firstWaiting.report.walBacklog.pendingFiles, '1');
    const oldest = firstWaiting.report.walBacklog.oldestPendingAt;
    assert.match(oldest, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const second = await rotate();
    assert.notEqual(second, delayed);
    await waitForStatus(second, 'ready');
    await delay(1_200);
    assert.equal(await sql('SELECT failed_count FROM pg_catalog.pg_stat_archiver'), '0');
    assert.equal(observe([]).report.walBacklog, null);
    assert.deepEqual(observe([], '60').report.walBacklog, { pendingFiles: '2', oldestPendingAt: oldest });
    const overdue = observe(['WAL_ARCHIVE_PENDING_OVERDUE'], '1');
    assert.deepEqual(overdue.report.walBacklog, { pendingFiles: '2', oldestPendingAt: oldest });
    for (const segment of [delayed, second]) assert.ok(!overdue.output.includes(segment));
    // Simulate a clock anomaly in the disposable test cluster without changing any clock.
    await run(['sh', '-ec', 'touch -t 209001010000 "$PGDATA/pg_wal/archive_status/$1.ready"', 'backup-monitor', second]);
    assert.equal(observe(['WAL_ARCHIVE_PENDING_OVERDUE', 'WAL_BACKLOG_UNAVAILABLE'], '1').report.walBacklog, null);
    await run(['rm', '-f', '/tmp/backup-monitor-hold']);
    await waitForStatus(delayed, 'done');
    await waitForStatus(second, 'done');
    assert.deepEqual(observe([], '1').report.walBacklog, { pendingFiles: '0', oldestPendingAt: null });
  } finally {
    try { await run(['rm', '-f', '/tmp/backup-monitor-hold']); } finally { await container.stop(); }
  }
});

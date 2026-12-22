import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Wait } from 'testcontainers';

// All paths, socket and identities belong exclusively to the release test's disposable container.
async function run(container: StartedPostgreSqlContainer, script: string) {
  const result = await container.exec(['sh', '-ec', script], { user: 'postgres' });
  assert.equal(result.exitCode, 0, result.output);
  return result.output.trim();
}

// The existing local role provisioner is restricted to this named, disposable database.
const sourceDatabase = 'auditsphere';
const recoveryPort = 5433;
const sql = 'psql -XqAt -v ON_ERROR_STOP=1 -U test_owner -d ' + sourceDatabase;

export class ArchiveRecoveryPostgreSql extends PostgreSqlContainer {
  constructor() {
    super('postgres:18.6');
    // The secondary port only starts after WAL replay; primary startup still waits for database health.
    this.withDatabase(sourceDatabase).withExposedPorts(recoveryPort).withWaitStrategy(Wait.forHealthCheck());
    // Keep both ephemeral mappings on IPv4 loopback. A wildcard primary can
    // collide with the loopback-only recovery listener on Linux Docker.
    this.hostConfig.PortBindings = {
      '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '0' }],
      [`${recoveryPort}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: '0' }],
    };
  }
}

export async function backupReviewedArchive(container: StartedPostgreSqlContainer) {
  await run(container, `
    mkdir -m 700 /tmp/dr
    pg_basebackup -U test_owner -D /tmp/dr/base -X stream -c fast
    pg_verifybackup /tmp/dr/base
  `);
}

export async function recoverFrozenArchive(container: StartedPostgreSqlContainer) {
  const snapshot = `
    SELECT a.status, e.state, m.digest, r."bundleManifestSha256",
      (SELECT count(*) FROM "EngagementInvoice" WHERE "engagementId" = e.id),
      (SELECT sum(amount) FROM "EngagementInvoice" WHERE "engagementId" = e.id),
      (SELECT count(*) FROM "PracticeJournalLine" WHERE "firmId" = a."firmId"),
      (SELECT sum(debit) FROM "PracticeJournalLine" WHERE "firmId" = a."firmId"),
      (SELECT sum(credit) FROM "PracticeJournalLine" WHERE "firmId" = a."firmId"),
      (SELECT json_agg(l ORDER BY l.id) FROM "PracticeJournalLine" l WHERE l."firmId" = a."firmId"),
      (SELECT json_agg(i ORDER BY i.id) FROM "EngagementInvoice" i WHERE i."engagementId" = e.id)
    FROM "RecordsArchive" a JOIN "Engagement" e ON a."engagementId" = e.id
    JOIN "RecordsArchiveManifest" m ON m."archiveId" = a.id
    JOIN "AuditDeliverableRelease" r ON r.id = a."releaseId";
  `;
  const expected = await run(container, `${sql} -c '${snapshot}'`);
  assert.match(expected, /^FROZEN\|ARCHIVED_READ_ONLY\|[a-f0-9]{64}\|[a-f0-9]{64}\|2\|50000\.00\|4\|50000\.000000\|50000\.000000\|\[/);
  const point = await run(container, `
    ${sql} -c "SELECT pg_create_restore_point('archive_locked')"
    ${sql} -c 'CREATE TABLE public.after_target (id int)'
    segment=$(${sql} -c 'SELECT pg_walfile_name(pg_current_wal_lsn())')
    ${sql} -c 'SELECT pg_switch_wal()' >/dev/null
    for i in $(seq 1 60); do
      [ -f "$PGDATA/pg_wal/archive_status/$segment.done" ] && exit 0
      sleep 1
    done
    exit 1
  `);
  assert.equal(await run(container, `${sql} -c "SELECT to_regclass('public.after_target') IS NOT NULL"`), 't');
  const start = performance.now();
  const actual = await run(container, `
    cd /tmp/dr
    cp -a base recovered
    cat >> recovered/postgresql.auto.conf <<'CONFIG'
restore_command = 'cp /tmp/wal/%f %p'
recovery_target_name = 'archive_locked'
recovery_target_action = 'promote'
listen_addresses = '*'
port = ${recoveryPort}
unix_socket_directories = '/tmp/dr'
archive_mode = off
CONFIG
    touch recovered/recovery.signal
    pg_ctl -D recovered -l recovery.log -w start >/dev/null || { tail recovery.log; exit 1; }
    # pg_ctl can report startup while the server still accepts only standby reads.
    for i in $(seq 1 60); do
      ready=$(${sql} -h /tmp/dr -p ${recoveryPort} -c 'SELECT NOT pg_is_in_recovery()')
      [ "$ready" = t ] && break
      sleep 1
    done
    [ "$ready" = t ] || { tail recovery.log; exit 1; }
    ${sql} -h /tmp/dr -p ${recoveryPort} -c '${snapshot}'
    ${sql} -h /tmp/dr -p ${recoveryPort} -c "SELECT NOT pg_is_in_recovery(), to_regclass('public.after_target') IS NULL"
  `);
  assert.equal(actual, expected + '\nt|t');
  const [, , manifest, release, invoices, amount, lines, debit, credit] = expected.split('|');
  assert.equal(debit, credit);
  const owner = new URL(container.getConnectionUri());
  assert.ok(['127.0.0.1', 'localhost'].includes(owner.hostname));
  const mappedRecoveryPort = container.getMappedPort(recoveryPort);
  assert.notEqual(mappedRecoveryPort, container.getPort(), 'the API must not connect to the primary mapped port');
  owner.port = String(mappedRecoveryPort);
  console.log('AC-49 physical recovery on the separate promoted PostgreSQL endpoint', {
    point, elapsedMs: Math.round(performance.now() - start), invoices, amount, lines, debit, credit,
  });
  return { manifest, release, owner, recoveryPort };
}

export async function stopRecoveredArchive(container: StartedPostgreSqlContainer) {
  await run(container, 'pg_ctl -D /tmp/dr/recovered -m fast -w stop');
}

// [AC-48] Exercise the operator command against a genuine archive_command failure.
export async function verifyArchiveAlert(container: StartedPostgreSqlContainer, verifiedAt: string) {
  function observe(expected: string[]) {
    const result = spawnSync(process.execPath, ['scripts/check-backup.ts'], {
      encoding: 'utf8', timeout: 15000,
      env: {
        ...process.env, BACKUP_MONITOR_DATABASE_URL: container.getConnectionUri(),
        BACKUP_MAX_AGE_SECONDS: '300', BACKUP_VERIFIED_AT: verifiedAt,
      },
    });
    assert.equal(result.status, expected.length ? 1 : 0);
    const report = JSON.parse(result.stdout);
    assert.equal(report.owner, 'database-operations');
    assert.deepEqual(report.issues, expected);
  }
  observe([]);
  await run(container, `
    touch /tmp/dr/interrupt
    ${sql} -c "SELECT pg_create_restore_point('backup_alert_test')" >/dev/null
    ${sql} -c 'SELECT pg_switch_wal()' >/dev/null
    for i in $(seq 1 30); do
      [ "$(${sql} -c 'SELECT last_failed_time > last_archived_time FROM pg_stat_archiver')" = t ] && exit 0
      sleep 1
    done
    exit 1
  `);
  observe(['WAL_ARCHIVE_FAILED']);
  await run(container, `
    rm /tmp/dr/interrupt
    ${sql} -c "SELECT pg_create_restore_point('backup_alert_retry')" >/dev/null
    ${sql} -c 'SELECT pg_switch_wal()' >/dev/null
    for i in $(seq 1 30); do
      [ "$(${sql} -c 'SELECT last_archived_time > last_failed_time FROM pg_stat_archiver')" = t ] && exit 0
      sleep 1
    done
    exit 1
  `);
  observe([]);
}

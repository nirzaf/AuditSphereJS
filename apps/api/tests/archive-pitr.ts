import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Readable } from 'node:stream';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

// All paths, socket and identities belong exclusively to the release test's disposable containers.
async function run(container: StartedTestContainer, script: string) {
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
    this.withDatabase(sourceDatabase).withWaitStrategy(Wait.forHealthCheck());
    this.hostConfig.PortBindings = { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '0' }] };
  }
}

// No primary data mount or initial database. Only copied backup material may supply this cluster.
export class ArchiveRestoreTarget extends GenericContainer {
  constructor() {
    super('postgres:18.6');
    this.withExposedPorts(recoveryPort).withCommand(['sh', '-ec', 'echo restore-ready; exec sleep infinity'])
      .withWaitStrategy(Wait.forLogMessage('restore-ready'));
    this.hostConfig.PortBindings = { [`${recoveryPort}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: '0' }] };
  }
}

async function backupSystemId(container: StartedTestContainer) {
  // The verified backup manifest stores a JSON number outside JavaScript's safe integer range.
  const header = await run(container, 'head -c 256 /tmp/dr/base/backup_manifest');
  const receiptId = /"System-Identifier"\s*:\s*(\d+)\s*,/.exec(header)?.[1];
  assert.ok(receiptId, 'The verified physical backup must identify its source cluster');
  return receiptId;
}

export async function backupReviewedArchive(container: StartedPostgreSqlContainer) {
  await run(container, `
    mkdir -m 700 /tmp/dr
    pg_basebackup -U test_owner -D /tmp/dr/base -X stream -c fast
    pg_verifybackup /tmp/dr/base
  `);
}

export async function recoverFrozenArchive(container: StartedPostgreSqlContainer, target: StartedTestContainer) {
  assert.notEqual(target.getId(), container.getId());
  const snapshot = `
    SELECT a.status, e.state, m.digest, r."bundleManifestSha256",
      (SELECT count(*) FROM "EngagementInvoice" WHERE "engagementId" = e.id),
      (SELECT sum(amount) FROM "EngagementInvoice" WHERE "engagementId" = e.id),
      (SELECT count(*) FROM "PracticeJournalLine" WHERE "firmId" = a."firmId"),
      (SELECT sum(debit) FROM "PracticeJournalLine" WHERE "firmId" = a."firmId"),
      (SELECT sum(credit) FROM "PracticeJournalLine" WHERE "firmId" = a."firmId"),
      (SELECT json_agg(l ORDER BY l.id) FROM "PracticeJournalLine" l WHERE l."firmId" = a."firmId"),
      (SELECT json_agg(i ORDER BY i.id) FROM "EngagementInvoice" i WHERE i."engagementId" = e.id),
      a.id, m.id, r.id, s.id, s."partnerUserId", s."approvedAt", s."signedReportSha256", o.id, o."reportDigest"
    FROM "RecordsArchive" a JOIN "Engagement" e ON a."engagementId" = e.id
    JOIN "RecordsArchiveManifest" m ON m."archiveId" = a.id
    JOIN "AuditDeliverableRelease" r ON r.id = a."releaseId"
    JOIN "AuditReportSignatureApproval" s ON s.id = r."signatureApprovalId"
    JOIN "AuditOpinionRecord" o ON o.id = s."opinionRecordId"
    WHERE o."reportDigest" = encode(sha256(o."reportBytes"), $$hex$$)
      AND s."reportSha256" = o."reportDigest"
      AND s."signedReportSha256" = encode(sha256(s."signedReportBytes"), $$hex$$);
  `;
  const expected = await run(container, `${sql} -c '${snapshot}'`);
  assert.match(expected, /^FROZEN\|ARCHIVED_READ_ONLY\|[a-f0-9]{64}\|[a-f0-9]{64}\|2\|50000\.00\|4\|50000\.000000\|50000\.000000\|\[/);
  // Force two post-backup segments before the target so a gap is distinct from an empty archive.
  const switchSegment = async (name: 'before_gap' | 'withheld') => {
    const segment = await run(container, `
      ${sql} -c "SELECT pg_walfile_name(pg_create_restore_point('${name}'))"
      ${sql} -c 'SELECT pg_switch_wal()' >/dev/null
    `);
    assert.match(segment, /^[0-9A-F]{24}$/);
    return segment;
  };
  const before = await switchSegment('before_gap');
  const withheld = await switchSegment('withheld');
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
  assert.match(point, /^[0-9A-F]+\/[0-9A-F]+$/);
  const after = await run(container, `${sql} -c "SELECT pg_walfile_name('${point}'::pg_lsn)"`);
  assert.match(after, /^[0-9A-F]{24}$/);
  assert.ok(before < withheld && withheld < after);
  async function transfer(path: string) {
    const stream = await container.copyArchiveFromContainer(path);
    assert.ok(stream instanceof Readable);
    await target.copyArchiveToContainer(stream, '/tmp/dr');
  }
  const identitySql = 'SELECT system_identifier::text FROM pg_catalog.pg_control_system()';
  const sourceId = await run(container, `${sql} -c '${identitySql}'`);
  const transferStart = performance.now();
  await run(target, 'mkdir -m 700 /tmp/dr');
  await transfer('/tmp/dr/base');
  await run(target, 'pg_verifybackup /tmp/dr/base');
  const verifiedBaseMs = Math.round(performance.now() - transferStart);
  assert.ok(await backupSystemId(target) === sourceId, 'Transferred backup must belong to the source cluster');
  // Change one byte on a separate copy. A size check alone cannot detect this corruption.
  await run(target, `
    cd /tmp/dr
    cp -a base damaged
    printf X | dd of=damaged/postgresql.conf bs=1 count=1 conv=notrunc status=none
    test "$(wc -c < damaged/postgresql.conf)" = "$(wc -c < base/postgresql.conf)"
    status=0
    LC_ALL=C pg_verifybackup damaged >damaged.log 2>&1 || status=$?
    if [ "$status" -ne 1 ] || ! grep -Fq 'checksum mismatch for file "postgresql.conf"' damaged.log; then
      echo "Unexpected damaged backup result (pg_verifybackup exit $status)"
      tail -n 10 damaged.log
      exit 1
    fi
    pg_verifybackup base
  `);
  const prepare = (directory: 'wal' | 'partial') => `
    cd /tmp/dr
    cp -a base recovered
    cat >> recovered/postgresql.auto.conf <<'CONFIG'
restore_command = 'cp /tmp/dr/${directory}/%f %p'
recovery_target_name = 'archive_locked'
recovery_target_action = 'promote'
listen_addresses = '*'
port = ${recoveryPort}
unix_socket_directories = '/tmp/dr'
archive_mode = off
CONFIG
    touch recovered/recovery.signal
  `;
  const requireFailure = (directory: 'wal' | 'partial') => run(target, `
    ${prepare(directory)}
    # Observe the postmaster's terminal result, independent of pg_ctl startup polling.
    status=0
    timeout --kill-after=5s 60s postgres -D recovered -c hot_standby=off >missing.log 2>&1 || status=$?
    if [ "$status" -ne 1 ] || [ -e recovered/postmaster.pid ] ||
       ! grep -q 'FATAL:.*recovery ended before configured recovery target was reached' missing.log ||
       grep -q 'database system is ready to accept connections' missing.log; then
      echo "Missing-WAL recovery did not fail safely (postgres exit $status)"
      tail -n 20 missing.log
      exit 1
    fi
    mv recovered incomplete-${directory}
  `);
  await requireFailure('wal');
  // Copy a separate archive view. The complete source and timed transfer remain untouched.
  await run(container, `
    cd /tmp/dr
    cp -al /tmp/wal partial
    test -s partial/${before}
    test -s partial/${withheld}
    test -s partial/${after}
    mv partial/${withheld} withheld-segment
  `);
  await transfer('/tmp/dr/partial');
  await requireFailure('partial');
  await run(target, `
    cd /tmp/dr
    test -s partial/${after}
    test ! -e partial/${withheld}
    grep -Fq 'restored log file "${before}" from archive' missing.log
    grep -Fq '/tmp/dr/partial/${withheld}' missing.log
    if grep -Fq 'restored log file "${after}" from archive' missing.log; then exit 1; fi
  `);
  console.log('AC-49 refused promotion after replay reached a gap before the available target segment');
  const start = performance.now();
  await transfer('/tmp/wal');
  const actual = await run(target, `
    ${prepare('wal')}
    pg_ctl -D recovered -l recovery.log -w start >/dev/null || { tail recovery.log; exit 1; }
    # pg_ctl can report startup while the server still accepts only standby reads.
    for i in $(seq 1 60); do
      ready=$(${sql} -h /tmp/dr -p ${recoveryPort} -c 'SELECT NOT pg_is_in_recovery()')
      [ "$ready" = t ] && break
      sleep 1
    done
    [ "$ready" = t ] || { tail recovery.log; exit 1; }
    grep -Fq 'restored log file "${withheld}" from archive' recovery.log
    grep -Fq 'restored log file "${after}" from archive' recovery.log
    ${sql} -h /tmp/dr -p ${recoveryPort} -c '${snapshot}'
    ${sql} -h /tmp/dr -p ${recoveryPort} -c "SELECT NOT pg_is_in_recovery(), to_regclass('public.after_target') IS NULL"
  `);
  assert.equal(actual, expected + '\nt|t');
  const promotedId = await run(target, `${sql} -h /tmp/dr -p ${recoveryPort} -c '${identitySql}'`);
  assert.ok(promotedId === sourceId, 'Promoted database must belong to the source cluster');
  const [, , manifest, release, invoices, amount, lines, debit, credit] = expected.split('|');
  assert.equal(debit, credit);
  const owner = new URL(container.getConnectionUri());
  assert.ok(['127.0.0.1', 'localhost'].includes(owner.hostname));
  assert.equal(target.getHost(), container.getHost());
  const mappedRecoveryPort = target.getMappedPort(recoveryPort);
  assert.notEqual(mappedRecoveryPort, container.getPort(), 'the API must not connect to the primary mapped port');
  owner.port = String(mappedRecoveryPort);
  console.log('AC-49 physical recovery on a fresh container after missing WAL blocked promotion', {
    point, verifiedBaseMs, walThroughSqlMs: Math.round(performance.now() - start), invoices, amount, lines, debit, credit,
  });
  return { manifest, release, owner, recoveryPort, walTransferStartedAt: start };
}

export async function stopRecoveredArchive(container: StartedTestContainer) {
  await run(container, 'pg_ctl -D /tmp/dr/recovered -m fast -w stop');
}

// [AC-48] Exercise the operator command against a genuine archive_command failure.
export async function verifyArchiveAlert(container: StartedPostgreSqlContainer, verifiedAt: string) {
  const receiptId = await backupSystemId(container);
  const expectedId = await run(container, `${sql} -c 'SELECT system_identifier::text FROM pg_catalog.pg_control_system()'`);
  function observe(expected: string[]) {
    const result = spawnSync(process.execPath, ['scripts/check-backup.ts'], {
      encoding: 'utf8', timeout: 15000,
      env: {
        ...process.env, BACKUP_MONITOR_DATABASE_URL: container.getConnectionUri(),
        BACKUP_MAX_AGE_SECONDS: '300', BACKUP_VERIFIED_AT: verifiedAt,
        BACKUP_EXPECTED_SYSTEM_ID: expectedId, BACKUP_RECEIPT_SYSTEM_ID: receiptId,
      },
    });
    assert.equal(result.status, expected.length ? 1 : 0);
    const report = JSON.parse(result.stdout);
    assert.equal(report.owner, 'database-operations');
    assert.deepEqual(report.issues, expected);
    assert.equal(report.systemIdentity, 'verified');
    assert.ok(!result.stdout.includes(expectedId));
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

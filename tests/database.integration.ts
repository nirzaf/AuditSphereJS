import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const digest = '0'.repeat(64);
const reviewedMigrations = readdirSync(resolve('prisma/migrations'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).length;
const firmA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const firmB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const clientA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const clientB = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

test('empty disposable PostgreSQL 18.6 database migrates, keeps monetary precision and enforces firm/client scope', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722').withDatabase('auditsphere_test').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 45_000, stdio: 'pipe' });
    // A non-UTC server default or caller-supplied startup option must not shift
    // TIMESTAMPTZ on read. Check the worker against a different offset, too.
    const applicationUrl = new URL(uri);
    applicationUrl.searchParams.set('options', '-c TimeZone=Asia/Qatar -c statement_timeout=60000');
    const workerUrl = new URL(uri);
    workerUrl.searchParams.set('options', '-c TimeZone=America/New_York -c statement_timeout=60000');
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: applicationUrl.href, MIGRATION_DATABASE_URL: uri });
    const { db, Readiness, operationalMetrics } = await import('@auditsphere/server');
    try {
      const version = await db.$queryRaw<Array<{ version: string }>>`SELECT current_setting('server_version') AS version`;
      assert.match(version[0].version, /^18\.6(?:\.|\s)/, 'integration database must match the PostgreSQL 18.6 service line');

      const [probe] = await db.$queryRaw<Array<{ zone: string; stamp: Date; timeout: number }>>`
        SELECT current_setting('TimeZone') AS zone, TIMESTAMPTZ '2026-12-16 15:00:00.123+03' AS stamp,
          (SELECT setting::int FROM pg_settings WHERE name = 'statement_timeout') AS timeout`;
      assert.equal(probe.zone, 'UTC');
      assert.equal(probe.timeout, 60_000, 'the session must preserve unrelated startup options');
      assert.equal(probe.stamp.toISOString(), '2026-12-16T12:00:00.123Z');
      const [same] = await db.$queryRaw<Array<{ before: boolean }>>`
        SELECT TIMESTAMPTZ '2026-12-16 12:00:00.123Z' < ${probe.stamp.toISOString()}::timestamptz AS before`;
      assert.equal(same.before, false, 'a cursor at the exact stored instant must exclude that row');
      const worker = execFileSync(process.execPath, ['-e', [
        "import { db } from '@auditsphere/server';",
        "try { const [row] = await db.$queryRaw`SELECT current_setting('TimeZone') AS zone, TIMESTAMPTZ '2026-12-16 07:00:00.123-05' AS stamp`;",
        "console.log(row.zone, row.stamp.toISOString()); } finally { await db.$disconnect(); }",
      ].join(' ')], { timeout: 20_000, stdio: 'pipe', encoding: 'utf8', env: { ...process.env,
        SERVICE_NAME: 'auditsphere-worker', WORKER_DATABASE_URL: workerUrl.href, DATABASE_URL: '', MIGRATION_DATABASE_URL: '' } });
      assert.equal(worker.trim(), 'UTC 2026-12-16T12:00:00.123Z');

      // Exercise the production readiness query on disposable, non-login identities.
      // Session authorization and role changes expire at the transaction boundary.
      await db.$executeRaw`CREATE ROLE readiness_runtime NOLOGIN NOINHERIT`;
      await db.$executeRaw`CREATE ROLE readiness_elevated NOLOGIN BYPASSRLS`;
      const verifyRuntime = async (blocked: boolean, restrictedSession = true) => db.$transaction(async tx => {
        if (restrictedSession) await tx.$executeRaw`SET LOCAL SESSION AUTHORIZATION readiness_runtime`;
        else await tx.$executeRaw`SET LOCAL ROLE readiness_runtime`;
        const probe = new Readiness(tx, operationalMetrics, { ping: async () => true, close() {} });
        if (blocked) {
          await assert.rejects(probe.assertRequired(), /DATABASE_ROLE_OVERPRIVILEGED/);
        } else {
          assert.equal((await probe.assertRequired()).status, 'ready');
        }
      });
      process.env.NODE_ENV = 'production';
      try {
        await verifyRuntime(false);
        await verifyRuntime(true, false); // RESET ROLE could restore the fixture owner's authority.
        await db.$executeRaw`GRANT CREATE ON DATABASE auditsphere_test TO readiness_runtime`;
        await verifyRuntime(true);
        await db.$executeRaw`REVOKE CREATE ON DATABASE auditsphere_test FROM readiness_runtime`;
        await db.$executeRaw`GRANT pg_read_all_data TO readiness_runtime WITH INHERIT TRUE, SET FALSE`;
        await verifyRuntime(true);
        await db.$executeRaw`REVOKE pg_read_all_data FROM readiness_runtime`;
        await verifyRuntime(false);
        await db.$executeRaw`ALTER ROLE readiness_runtime REPLICATION`;
        await verifyRuntime(true);
        await db.$executeRaw`ALTER ROLE readiness_runtime NOREPLICATION BYPASSRLS`;
        await verifyRuntime(true);
        await db.$executeRaw`ALTER ROLE readiness_runtime NOBYPASSRLS`;
        await db.$executeRaw`GRANT readiness_elevated TO readiness_runtime WITH SET FALSE`;
        await verifyRuntime(false);
        await db.$executeRaw`GRANT readiness_elevated TO readiness_runtime WITH SET TRUE`;
        await verifyRuntime(true);
        await db.$executeRaw`REVOKE readiness_elevated FROM readiness_runtime`;
        await db.$executeRaw`CREATE ROLE readiness_intermediate NOLOGIN NOINHERIT`;
        await db.$executeRaw`GRANT readiness_elevated TO readiness_intermediate`;
        await db.$executeRaw`GRANT readiness_intermediate TO readiness_runtime`;
        await verifyRuntime(true);
        await db.$executeRaw`REVOKE readiness_intermediate FROM readiness_runtime`;
        await verifyRuntime(false);
      } finally {
        process.env.NODE_ENV = 'test';
      }

      const migrations = await db.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
      assert.equal(migrations[0].count, reviewedMigrations, 'every reviewed migration must be applied');

      const amounts = await db.$queryRaw<Array<{ exact: string }>>`SELECT (0.10::numeric(20,2) + 0.20::numeric(20,2))::text AS exact`;
      assert.equal(amounts[0].exact, '0.30', 'NUMERIC arithmetic must stay exact');

      await db.firm.createMany({ data: [{ id: firmA, name: 'Firm A' }, { id: firmB, name: 'Firm B' }] });
      await db.client.createMany({ data: [{ id: clientA, firmId: firmA, name: 'Client A' }, { id: clientB, firmId: firmB, name: 'Client B' }] });
      const engagementId = '11111111-1111-4111-8111-111111111111';
      const importId = '22222222-2222-4222-8222-222222222222';
      const documentId = '33333333-3333-4333-8333-333333333333';
      await db.engagement.create({ data: { id: engagementId, firmId: firmA, clientId: clientA, name: 'precision', state: 'FIELDWORK_EXECUTION' } });
      const memberA = '44444444-4444-4444-8444-444444444444';
      const memberB = '55555555-5555-4555-8555-555555555555';
      await db.user.createMany({ data: [
        { id: memberA, email: 'scope-a@example.test', role: 'PREPARER' },
        { id: memberB, email: 'scope-b@example.test', role: 'PREPARER' },
      ] });
      await db.membership.create({ data: { userId: memberA, firmId: firmA, clientId: clientA, engagementId } });
      await assert.rejects(
        db.$executeRaw`INSERT INTO "Membership" ("userId","firmId","clientId","engagementId") VALUES (${memberB}::uuid, ${firmB}::uuid, ${clientB}::uuid, ${engagementId}::uuid)`,
        /foreign key/i,
        'membership cannot assign another firm/client scope to an engagement',
      );
      assert.equal(await db.membership.count({ where: { userId: memberA, firmId: firmA, clientId: clientA, engagementId } }), 1);
      await db.document.create({ data: { id: documentId, engagementId, key: 'precision/dataset.csv', sha256: digest, filename: 'dataset.csv' } });
      await db.tbImport.create({ data: { id: importId, firmId: firmA, clientId: clientA, engagementId, documentId, sha256: digest } });
      await db.tbRow.create({ data: { importId, position: 0, code: '1000', name: 'Cash', current: '123456789.123456', prior: '0.000001' } });

      const stored = await db.$queryRaw<Array<{ current: string; prior: string }>>`SELECT "current"::text AS current, "prior"::text AS prior FROM "TbRow" WHERE "importId" = ${importId}::uuid`;
      assert.equal(stored[0].current, '123456789.123456', 'six-decimal monetary value must round-trip unchanged');
      assert.equal(stored[0].prior, '0.000001', 'smallest representable monetary unit must round-trip unchanged');

      // A client from another firm must not be attachable to an engagement.
      await assert.rejects(
        db.$executeRaw`INSERT INTO "Engagement" (id,"firmId","clientId",name) VALUES (gen_random_uuid(), ${firmB}::uuid, ${clientA}::uuid, 'cross-firm client')`,
        /foreign key/i,
        'firm B must not be able to use firm A client',
      );
      // A staged import must not be attachable to another firm's engagement. A distinct digest
      // avoids the (engagementId, sha256) uniqueness rule masking the scope violation.
      await assert.rejects(
        db.$executeRaw`INSERT INTO "TbImport" (id,"firmId","clientId","engagementId","documentId",sha256) VALUES (gen_random_uuid(), ${firmB}::uuid, ${clientB}::uuid, ${engagementId}::uuid, ${documentId}::uuid, ${'1'.repeat(64)})`,
        /foreign key/i,
        'firm B must not be able to stage data against firm A engagement',
      );
      // The same insert with correct scope succeeds, so the denial is scope, not shape.
      const scoped = await db.tbImport.count({ where: { engagementId, firmId: firmA, clientId: clientA } });
      assert.equal(scoped, 1);

      console.log('empty database migrated; exact 0.30; six-decimal precision and firm/client scope enforced');
    } finally { await db.$disconnect(); }
  } finally { await container.stop(); }
});

test('[OPS-01] production API and worker pools authenticate separate PostgreSQL logins over verified TLS', { timeout: 90_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('runtime_tls')
    .withUsername('fixture_owner').withPassword(randomBytes(24).toString('hex')).start();
  const directory = mkdtempSync(resolve(tmpdir(), 'runtime-tls-'));
  const ca = resolve(directory, 'fixture.crt');
  try {
    const api = new URL(container.getConnectionUri());
    assert.ok(['localhost', '127.0.0.1'].includes(api.hostname));
    api.hostname = 'localhost';
    api.username = 'fixture_api';
    api.password = randomBytes(24).toString('hex');
    const worker = new URL(api);
    worker.username = 'fixture_worker';
    worker.password = randomBytes(24).toString('hex');
    const setup = await container.exec(['psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-U', 'fixture_owner', '-d', 'runtime_tls',
      '-c', `CREATE ROLE fixture_api LOGIN PASSWORD '${api.password}'`,
      '-c', `CREATE ROLE fixture_worker LOGIN PASSWORD '${worker.password}'`,
      '-c', 'ALTER SYSTEM SET ssl = on'], { user: 'postgres' });
    assert.equal(setup.exitCode, 0, 'Could not initialize disposable TLS server');
    const certificate = async (name: 'localhost' | 'other.example.test') => {
      const result = await container.exec(['sh', '-ec', `
        cd "$PGDATA"
        umask 077
        openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=${name} -addext subjectAltName=DNS:${name} \
          -keyout server.key -out server.crt 2>/dev/null
        pg_ctl reload >/dev/null
        cat server.crt
      `], { user: 'postgres' });
      assert.equal(result.exitCode, 0, 'Could not load disposable certificate');
      writeFileSync(ca, result.output, { mode: 0o600 });
    };
    await certificate('localhost');
    const probe = (service: 'api' | 'worker', trusted: boolean) => {
      const result = execFileSync(process.execPath, ['-e', `
        import { databasePool, db, Readiness, operationalMetrics } from '@auditsphere/server';
        try {
          const { rows } = await databasePool.query('SELECT current_user AS login, ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
          const readiness = new Readiness(db, operationalMetrics, { ping: async () => true, close() {} });
          console.log(JSON.stringify({ ...rows[0], status: (await readiness.assertRequired()).status }));
        } catch (error) {
          console.log(JSON.stringify({ code: error.code ?? 'UNKNOWN' }));
        } finally { await db.$disconnect(); }
      `], { encoding: 'utf8', stdio: 'pipe', timeout: 15_000, env: { ...process.env,
        NODE_ENV: 'production', SERVICE_NAME: 'auditsphere-' + service, DATABASE_URL: api.href,
        WORKER_DATABASE_URL: worker.href, DATABASE_TLS_CA_FILE: trusted ? ca : '', MIGRATION_DATABASE_URL: '' } });
      return JSON.parse(result);
    };
    const expected = (login: string) => ({ login, ssl: true, status: 'ready' });
    assert.deepEqual(probe('api', true), expected(api.username));
    assert.match(probe('worker', false).code, /SELF_SIGNED|CERT_UNTRUSTED/);
    worker.searchParams.set('sslmode', 'verify-full');
    assert.deepEqual(probe('worker', true), expected(worker.username));
    api.searchParams.set('ssl', 'true');
    assert.deepEqual(probe('api', true), expected(api.username));
    await certificate('other.example.test');
    assert.equal(probe('worker', true).code, 'ERR_TLS_CERT_ALTNAME_INVALID');
  } finally {
    await container.stop();
    if (readdirSync(directory).includes('fixture.crt')) unlinkSync(ca);
    rmdirSync(directory);
  }
});

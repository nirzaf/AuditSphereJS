import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

// Fresh process so the production Prisma singleton cannot address the source database.
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.AUDITSPHERE_RESTORED_ARCHIVE, '1');
assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
const database = new URL(process.env.DATABASE_URL ?? '');
assert.ok(['localhost', '127.0.0.1'].includes(database.hostname));
assert.equal(database.pathname, '/auditsphere');
assert.equal(database.username, 'auditsphere_api');
const [staffId, archiveId, manifestId, digest, recoveryPort] = process.argv.slice(2);
for (const id of [staffId, archiveId, manifestId]) assert.match(id ?? '', /^[a-f\d-]{36}$/i);
assert.ok(staffId && archiveId && manifestId && digest);
assert.match(digest, /^[a-f\d]{64}$/i);
assert.ok(recoveryPort && Number.isInteger(Number(recoveryPort)));

const { db, createStaffSession, STAFF_SESSION_COOKIE, StaffSessionGuard, RecordsArchiveUiController } =
  await import('@auditsphere/server');
let app: NestFastifyApplication | undefined;
try {
  const [identity] = await db.$queryRaw<{ login: string; name: string; serverPort: number; inRecovery: boolean; afterTarget: boolean }[]>`
    SELECT session_user::text AS login, current_database() AS name, inet_server_port() AS "serverPort",
      pg_is_in_recovery() AS "inRecovery", to_regclass('public.after_target') IS NOT NULL AS "afterTarget"`;
  assert.deepEqual(identity, {
    login: 'auditsphere_api', name: 'auditsphere', serverPort: Number(recoveryPort), inRecovery: false, afterTarget: false,
  });
  // Use a new session; no recovered sign-in tokens are accepted as evidence.
  const session = await createStaffSession(staffId);
  class RecoveredArchiveModule {}
  Module({ controllers: [RecordsArchiveUiController], providers: [StaffSessionGuard] })(RecoveredArchiveModule);
  app = await NestFactory.create<NestFastifyApplication>(
    RecoveredArchiveModule, createFastifyAdapter(), { logger: false },
  );
  await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address === 'object');
  const path = `http://127.0.0.1:${address.port}/api/ui/records/archives/${archiveId}`;
  const headers = { cookie: `${STAFF_SESSION_COOKIE}=${session.sessionToken}` };
  const detail = await fetch(path, { headers });
  assert.equal(detail.status, 200, await detail.clone().text());
  const archive = await detail.json();
  assert.equal(archive.id, archiveId);
  assert.equal(archive.status, 'FROZEN');
  assert.equal(archive.manifestId, manifestId);
  assert.equal(archive.manifestDigest, digest);
  assert.equal(archive.canBuild, false);
  assert.equal(archive.canReview, false);
  assert.equal(archive.canExport, true);

  const exported = await fetch(path + '/export', { headers });
  assert.equal(exported.status, 200, await exported.clone().text());
  const bytes = Buffer.from(await exported.arrayBuffer());
  assert.equal(exported.headers.get('x-content-sha256'), createHash('sha256').update(bytes).digest('hex'));
  writeFileSync('restored-archive.json', bytes, { flag: 'wx' });
  console.log('AC-49 archive detail and download verified directly on the promoted server by the restricted local API');
} finally {
  try { await app?.close(); } finally { await db.$disconnect(); }
}

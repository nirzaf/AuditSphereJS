import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const prismaPackage = resolve(repository, 'node_modules/prisma');
const cli = resolve(prismaPackage, JSON.parse(readFileSync(join(prismaPackage, 'package.json'), 'utf8')).bin.prisma);
const fixtureDatabase = 'auditsphere_ui_groups';

export async function startConsolidationFixtureHttp() {
  const { StaffSessionController, StaffSignInController, StaffSessionGuard, PortfolioUiController,
    PERIOD_UI_CONTROLLERS } = await import('@auditsphere/server');
  class TestModule {}
  Module({ controllers: [StaffSessionController, StaffSignInController, PortfolioUiController, ...PERIOD_UI_CONTROLLERS], providers: [StaffSessionGuard] })(TestModule);
  const app = await NestFactory.create<NestFastifyApplication>(TestModule, createFastifyAdapter(), { logger: false });
  try {
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    await app.listen(0, '127.0.0.1');
    return app;
  } catch (error) { await app.close(); throw error; }
}

export async function consolidationFixture(browserRole?: 'maker' | 'peer') {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase(fixtureDatabase).withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  const close = async () => {
    try { await app?.close(); } finally {
      try { await disconnect?.(); } finally { await container.stop(); }
    }
  };
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-pricing-policy-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, resolveStaffSession, createStaffSession, staffXsrfToken } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();
    const firmId = randomUUID(), other = randomUUID(), clientId = randomUUID();
    await db.firm.createMany({ data: [firmId, other].map(id => ({ id, name: 'Group fixture' })) });
    await db.client.create({ data: { id: clientId, firmId, name: 'Restricted client' } });
    app = await startConsolidationFixtureHttp();
    let origin = await app.getUrl();
    /** All requests share one local address, so a long suite continues on a new listener, which has its own request limit. */
    const continueOnNewListener = async () => {
      const next = await startConsolidationFixtureHttp();
      await app?.close();
      app = next;
      return origin = await next.getUrl();
    };
    async function member(role: string, firm = firmId, restricted = false, id: string = randomUUID()) {
      await db.user.create({ data: { id, email: id + '@example.test', role } });
      const grant = { userId: id, firmId: firm, grantedBy: id, reason: 'Group tests' };
      await db.roleGrant.create({ data: { ...grant, capability: 'ENGAGEMENT_READ' } });
      const permission = await db.roleGrant.create({ data: { ...grant, capability: 'CONSOLIDATION_CREATE',
        clientId: restricted ? clientId : null } });
      const { sessionToken } = await createStaffSession(id);
      const xsrf = staffXsrfToken(sessionToken);
      const request = (path: string, body?: object, valid = true) => fetch(origin + '/api/ui/consolidation' + path, {
        method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
        headers: { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + xsrf,
          ...(body && { 'content-type': 'application/json', 'x-xsrf-token': valid ? xsrf : 'wrong' }) },
      });
      const ok = async (path: string, body?: object) => {
        const response = await request(path, body);
        assert.equal(response.status, 200, path + ' ' + await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
      };
      const actor = await resolveStaffSession(sessionToken);
      assert.ok(actor);
      return { id, request, ok, permission, actor };
    }
    const maker = await member('REVIEWER', firmId, false, browserRole === 'maker' ? fixtureUser : undefined);
    const peer = await member('APPROVER', firmId, false, browserRole === 'peer' ? fixtureUser : undefined);
    const foreign = await member('REVIEWER', other);
    /** [R23-D08] A component's figures enter a group only through someone on that engagement's team. */
    const assign = (engagement: { id: string; clientId: string }, userId = maker.id) => db.membership.create({
      data: { firmId, clientId: engagement.clientId, engagementId: engagement.id, userId, role: 'REVIEWER' } });
    async function readRestoredCorrection(groupId: string, originalScopeId: string, correctionScopeId: string) {
      const restoredDatabase = 'auditsphere'; // The scoped local role provisioner only accepts this name.
      const dump = '/tmp/consolidation-correction.dump';
      for (const command of [
        ['createdb', '-U', 'test_owner', restoredDatabase],
        ['pg_dump', '-U', 'test_owner', '--format=custom', '--file=' + dump, fixtureDatabase],
        ['pg_restore', '-U', 'test_owner', '--exit-on-error', '--no-owner', '--no-acl', '--dbname=' + restoredDatabase, dump],
      ]) {
        const result = await container.exec(command);
        assert.equal(result.exitCode, 0, command[0] + ': ' + result.output);
      }
      const admin = new URL(uri);
      admin.pathname = '/' + restoredDatabase;
      const api = new URL(admin);
      api.username = 'auditsphere_api';
      api.password = randomBytes(32).toString('hex');
      const directory = mkdtempSync(join(tmpdir(), 'auditsphere-c15-correction-'));
      const isolatedEnv = { PATH: process.env.PATH ?? '', NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: api.href,
        AUDITSPHERE_C15_RESTORE_FIXTURE: '1' };
      try {
        writeFileSync(join(directory, '.env'), '', { mode: 0o600 });
        execFileSync(process.execPath, [resolve(repository, 'packages/server/scripts/provision-local-roles.ts')], {
          cwd: directory, env: { ...isolatedEnv, MIGRATION_DATABASE_URL: admin.href }, timeout: 45_000, stdio: 'pipe',
        });
        const result = execFileSync(process.execPath, [resolve(repository, 'apps/api/tests/consolidation-correction-restored-reader.ts'),
          maker.id, groupId, originalScopeId, correctionScopeId], {
          cwd: directory, env: isolatedEnv, timeout: 45_000, encoding: 'utf8',
        });
        const evidence = result.split('\n').filter(line => line.startsWith('C15_RESTORED_CORRECTION '));
        assert.equal(evidence.length, 1, 'restored reader must return one complete record');
        return JSON.parse(evidence[0]!.slice('C15_RESTORED_CORRECTION '.length));
      } finally { rmSync(directory, { recursive: true, force: true }); }
    }
    return { db, fixtureUser, firmId, other, clientId, member, maker, peer, foreign, assign, origin, continueOnNewListener, close, readRestoredCorrection };
  } catch (error) {
    await close();
    throw error;
  }
}

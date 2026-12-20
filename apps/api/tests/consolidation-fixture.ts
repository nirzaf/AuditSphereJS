import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

export async function consolidationFixture(browserRole?: 'maker' | 'peer') {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_groups').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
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
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, PortfolioUiController, PeriodIntakeController,
      resolveStaffSession, createStaffSession, staffXsrfToken } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();
    const firmId = randomUUID(), other = randomUUID(), clientId = randomUUID();
    await db.firm.createMany({ data: [firmId, other].map(id => ({ id, name: 'Group fixture' })) });
    await db.client.create({ data: { id: clientId, firmId, name: 'Restricted client' } });
    class TestModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, PortfolioUiController, PeriodIntakeController], providers: [StaffSessionGuard] })(TestModule);
    app = await NestFactory.create<NestFastifyApplication>(TestModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    await app.listen(0, '127.0.0.1');
    const origin = await app.getUrl();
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
    return { db, fixtureUser, firmId, other, clientId, member, maker, peer, foreign, origin, close };
  } catch (error) {
    await close();
    throw error;
  }
}

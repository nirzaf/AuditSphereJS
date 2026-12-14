import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('client archive state is fenced by revision, reversible and recorded as append-only history', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_archive').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-archive-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, updateClientProfile } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Creation firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const alpha = (await db.client.create({ data: { firmId, name: 'Alpha Trading' } })).id;
    const beta = (await db.client.create({ data: { firmId, name: 'Beta Engagement Only' } })).id;
    const foreign = (await db.client.create({ data: { firmId: otherFirm, name: 'Foreign client' } })).id;
    const existing = async (clientId: string, route: string, start: string, end: string) => {
      const id = (await db.engagement.create({ data: { firmId, clientId, name: route, serviceRoute: route, serviceProfileId: 'standard', periodStart: new Date(`${start}T00:00:00Z`), periodEnd: new Date(`${end}T00:00:00Z`) } })).id;
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: id, role: 'APPROVER' } });
      return id;
    };
    const alpha2025 = await existing(alpha, 'StatutoryAudit', '2025-01-01', '2025-12-31');
    const betaAudit = await existing(beta, 'StatutoryAudit', '2025-01-01', '2025-12-31');
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client-wide' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: beta, engagementId: betaAudit, grantedBy: fixtureUser, reason: 'one engagement' } });

    app = await NestFactory.create((() => {
      class ArchiveModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(ArchiveModule);
      return ArchiveModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const base = (clientId: string) => `${origin}/api/ui/clients/${clientId}/engagement-creation`;
    const get = (url: string) => fetch(url, { headers: { cookie } });
    const post = (url: string, body: unknown, xsrf = true) => fetch(url, {
      method: 'POST', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client read' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: beta, grantedBy: fixtureUser, reason: 'client read' } });
    const page = async (clientId: string) => (await get(`${origin}/api/ui/clients/${clientId}`)).json();
    const put = (clientId: string, body: unknown, xsrf = true) => fetch(`${origin}/api/ui/clients/${clientId}/archive-state`, {
      method: 'PUT', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });

    const before = await page(alpha);
    assert.equal(before.canManageArchive, true);
    assert.equal(before.isArchived, false);
    assert.equal(before.lifecycleRevision, '0');
    assert.equal(before.lastArchivedAt, null);
    assert.equal((await page(beta)).canManageArchive, false, 'an engagement-scoped preparation grant cannot archive the client');

    assert.equal((await put(alpha, { isArchived: true, expectedRevision: '0' }, false)).status, 403, 'archiving needs the XSRF token');
    for (const bad of [{ isArchived: 'yes', expectedRevision: '0' }, { isArchived: true, expectedRevision: 0 }, { isArchived: true, expectedRevision: '-1' }, { isArchived: true }]) {
      const response = await put(alpha, bad);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'request.invalid');
    }
    const forbidden = await put(beta, { isArchived: true, expectedRevision: '0' });
    assert.equal(forbidden.status, 403);
    assert.equal((await forbidden.json()).code, 'scope.denied');
    assert.equal((await put(foreign, { isArchived: true, expectedRevision: '0' })).status, 403);

    const archived = await put(alpha, { isArchived: true, expectedRevision: '0' });
    assert.equal(archived.status, 200);
    assert.equal(archived.headers.get('cache-control'), 'no-store');
    const state = await archived.json();
    assert.deepEqual(Object.keys(state), ['isArchived', 'lastArchivedAt', 'revision']);
    assert.equal(state.isArchived, true);
    assert.equal(state.revision, '1');
    assert.ok(Number.isFinite(Date.parse(state.lastArchivedAt)));
    const after = await page(alpha);
    assert.equal(after.isArchived, true);
    assert.equal(after.status, 'ARCHIVED');
    assert.equal(after.lifecycleRevision, '1');
    assert.equal(after.lastArchivedAt, state.lastArchivedAt);
    assert.equal(after.metrics.engagements, 1, 'archiving keeps the engagement history readable');

    const stale = await put(alpha, { isArchived: false, expectedRevision: '0' });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'generation.stale');
    const unchanged = await (await put(alpha, { isArchived: true, expectedRevision: '1' })).json();
    assert.deepEqual(unchanged, state, 'repeating the current state records nothing');

    const restored = await (await put(alpha, { isArchived: false, expectedRevision: '1' })).json();
    assert.deepEqual(restored, { isArchived: false, lastArchivedAt: state.lastArchivedAt, revision: '2' });
    assert.equal((await page(alpha)).status, 'ACTIVE');
    assert.deepEqual((await db.clientLifecycleEvent.findMany({ where: { clientId: alpha }, orderBy: { revision: 'asc' } })).map(e => [e.revision, e.eventKind, e.actorId]),
      [[1n, 'ARCHIVED', fixtureUser], [2n, 'RESTORED', fixtureUser]]);
    await assert.rejects(db.clientLifecycleEvent.deleteMany({ where: { clientId: alpha } }), 'lifecycle history is append-only');

    // Archiving through the client profile keeps the same history and revision.
    await updateClientProfile(fixtureUser, alpha2025, alpha, { idempotencyKey: randomUUID(), status: 'ARCHIVED' });
    const viaProfile = await page(alpha);
    assert.equal(viaProfile.isArchived, true);
    assert.equal(viaProfile.lifecycleRevision, '3');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

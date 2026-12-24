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

test('the ported UI client, engagement and context-choice reads stay inside the readable scope', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_workspace').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-workspace-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, PortfolioUiController, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Workspace firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'preparer@example.test', role: 'PREPARER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const clientId = (await db.client.create({ data: { firmId, name: 'Harbour Logistics' } })).id;
    const otherClientId = (await db.client.create({ data: { firmId, name: 'Unrelated Client' } })).id;
    const engagement = async (data: Record<string, unknown>, member = true, client = clientId) => {
      const id = (await db.engagement.create({ data: { firmId, clientId: client, name: 'Audit', ...data } })).id;
      if (member) await db.membership.create({ data: { userId: fixtureUser, firmId, clientId: client, engagementId: id, role: 'PREPARER' } });
      return id;
    };
    const active = await engagement({ name: 'Statutory audit 2026', serviceRoute: 'StatutoryAudit', serviceProfileId: 'statutory-audit', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), state: 'FIELDWORK_EXECUTION', createdAt: new Date('2026-02-01T00:00:00Z') });
    const draft = await engagement({ name: 'Review engagement', state: 'DUAL_KEY_PENDING', createdAt: new Date('2026-03-01T00:00:00Z') });
    const closed = await engagement({ name: 'Audit 2024', state: 'ARCHIVED_READ_ONLY', createdAt: new Date('2025-01-01T00:00:00Z') });
    const ungranted = await engagement({ name: 'Ungranted' });
    const otherClientEngagement = await engagement({ name: 'Other' }, true, otherClientId);
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId, engagementId: active, grantedBy: fixtureUser, reason: 'fixture' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId, engagementId: draft, grantedBy: fixtureUser, reason: 'fixture' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId, engagementId: closed, grantedBy: fixtureUser, reason: 'fixture' } });
    await db.clientContact.createMany({ data: [
      { firmId, clientId, name: 'Zara Finance', email: 'zara@harbour.example', role: 'CFO_FD', isPrimary: false, createdBy: fixtureUser },
      { firmId, clientId, name: 'Yusuf Owner', email: 'yusuf@harbour.example', role: 'MANAGING_DIRECTOR', isPrimary: true, clientPrimary: true, createdBy: fixtureUser },
      // A dispatch routing primary is not the client's primary contact (D-P6).
      { firmId, clientId, name: 'Adel Accounts', email: 'adel@harbour.example', role: 'AUDIT_LIAISON', isPrimary: true, createdBy: fixtureUser },
    ] });

    app = await NestFactory.create((() => {
      class WorkspaceModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, PortfolioUiController, WorkspaceUiController], providers: [StaffSessionGuard] })(WorkspaceModule);
      return WorkspaceModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const cookie = signIn.headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
    const get = (path: string) => fetch(`${origin}${path}`, { headers: { cookie } });

    const client = await get(`/api/ui/clients/${clientId}?engagementPage=0&engagementPageSize=10&contactPage=0&contactPageSize=10`);
    assert.equal(client.status, 200);
    assert.equal(client.headers.get('cache-control'), 'no-store');
    const view = await client.json();
    assert.deepEqual({ ...view, createdAt: 'x', contacts: view.contacts.map((c: { name: string; primary: boolean }) => [c.name, c.primary]) }, {
      id: clientId, name: 'Harbour Logistics', status: 'ACTIVE', commercialName: null, registrationNumber: null, jurisdiction: null, createdAt: 'x',
      isArchived: false, lastArchivedAt: null, lifecycleRevision: '0', safetyGeneration: '1',
      canManageContacts: false, canManageArchive: false, canCreateEngagement: false, withoutApprover: [],
      metrics: { engagements: 3, workBlocked: 2, contacts: 3 },
      paging: { engagementPage: 0, engagementPageSize: 10, contactPage: 0, contactPageSize: 10 },
      engagements: [
        { id: draft, serviceRoute: 'Review engagement', status: 'Draft', periodStart: '', periodEnd: '', professionalWorkBlocked: true },
        { id: active, serviceRoute: 'StatutoryAudit', status: 'Active', periodStart: '2026-01-01', periodEnd: '2026-12-31', professionalWorkBlocked: false },
        { id: closed, serviceRoute: 'Audit 2024', status: 'Closed', periodStart: '', periodEnd: '', professionalWorkBlocked: true },
      ],
      contacts: [['Yusuf Owner', true], ['Adel Accounts', false], ['Zara Finance', false]],
      portalIntent: null,
    });
    assert.ok(!view.engagements.some((e: { id: string }) => e.id === ungranted), 'a membership without a grant is not listed');
    // A client-wide preparation grant does not lift a preparer's role ceiling, so creation stays hidden.
    const preparation = await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId, grantedBy: fixtureUser, reason: 'client-wide preparation' } });
    assert.equal((await (await get(`/api/ui/clients/${clientId}`)).json()).canCreateEngagement, false);
    await db.roleGrant.update({ where: { id: preparation.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await get(`/api/ui/clients/${clientId}?contactPageSize=7`)).status, 400, 'page sizes are 10, 25 or 50');
    assert.equal((await get(`/api/ui/clients/${otherClientId}`)).status, 403, 'a client without a readable engagement is refused');
    assert.deepEqual(await (await get(`/api/ui/clients/${otherClientId}`)).json(), { code: 'scope.denied' });
    assert.equal((await get('/api/ui/clients/not-a-guid')).status, 404);
    const legacy = await (await get(`/api/ui/clients/${clientId}`)).json();
    assert.deepEqual(legacy.paging, { engagementPage: 0, engagementPageSize: 100, contactPage: 0, contactPageSize: 100 });

    const engagementView = await (await get(`/api/ui/engagements/${active}?holdPage=0&holdPageSize=10`)).json();
    assert.deepEqual({ ...engagementView, createdAt: 'x' }, {
      id: active, clientId, clientName: 'Harbour Logistics', serviceRoute: 'StatutoryAudit', serviceProfileId: 'statutory-audit', status: 'Active',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', createdAt: 'x', generation: '1', professionalWorkBlocked: false,
      financialAuditWorkflowApplies: false, standardsEdition: null, servicesToAuditClient: false, earlierFeesUnpaid: false,
      canActivate: false, canViewClientProfile: true, canPrepareAccounting: false,
      holdMetrics: { total: 0, active: 0, released: 0 }, paging: { holdPage: 0, holdPageSize: 10 }, holds: [],
    });
    assert.equal((await get(`/api/ui/engagements/${ungranted}`)).status, 403);
    assert.equal((await get(`/api/ui/engagements/${otherClientEngagement}`)).status, 403);
    assert.equal((await get(`/api/ui/engagements/${active}?holdPageSize=11`)).status, 400);

    // Context choices page through the readable engagements in id order with a session-bound continuation.
    const ordered = [active, draft, closed].sort();
    const first = await (await get(`/api/ui/portfolio/context-choices?clientId=${clientId}&pageSize=2`)).json();
    assert.equal(first.clientName, 'Harbour Logistics');
    assert.equal(first.canOpenClient, true);
    assert.deepEqual(first.items.map((i: { engagementId: string }) => i.engagementId), ordered.slice(0, 2));
    assert.equal(first.hasMore, true);
    assert.match(first.nextCursor, /^pc1\.[A-Za-z0-9_-]+$/);
    assert.ok(first.validForMs >= 1 && first.validForMs <= 30_000);
    const second = await (await get(`/api/ui/portfolio/context-choices?clientId=${clientId}&pageSize=2&cursor=${first.nextCursor}`)).json();
    assert.deepEqual({ ids: second.items.map((i: { engagementId: string }) => i.engagementId), hasMore: second.hasMore, next: second.nextCursor }, { ids: ordered.slice(2), hasMore: false, next: null });
    assert.equal((await get(`/api/ui/portfolio/context-choices?clientId=${clientId}&pageSize=3&cursor=${first.nextCursor}`)).status, 400, 'a continuation is bound to its page size');
    const tampered = first.nextCursor.slice(0, -2) + (first.nextCursor.endsWith('AA') ? 'BB' : 'AA');
    assert.equal((await get(`/api/ui/portfolio/context-choices?clientId=${clientId}&pageSize=2&cursor=${tampered}`)).status, 400);
    const otherSession = (await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' })).headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
    assert.equal((await fetch(`${origin}/api/ui/portfolio/context-choices?clientId=${clientId}&pageSize=2&cursor=${first.nextCursor}`, { headers: { cookie: otherSession } })).status, 400, 'a continuation is bound to its session');
    await db.roleGrant.updateMany({ where: { engagementId: draft }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const changed = await get(`/api/ui/portfolio/context-choices?clientId=${clientId}&pageSize=2&cursor=${first.nextCursor}`);
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).code, 'scope.changed');
    assert.equal((await get(`/api/ui/portfolio/context-choices?clientId=${otherClientId}`)).status, 403);
    assert.equal((await get('/api/ui/portfolio/context-choices?pageSize=2')).status, 400);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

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

test('the ported UI portfolio and workspace availability show only the current readable scope', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_portfolio').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-portfolio-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, PortfolioUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirmId = randomUUID();
    await db.firm.createMany({ data: [{ id: firmId, name: 'Portfolio firm' }, { id: otherFirmId, name: 'Other firm' }] });
    await db.user.create({ data: { id: fixtureUser, email: 'preparer@example.test', role: 'PREPARER' } });
    // The firm-scoped grant only establishes the session firm; it reads no engagement by itself.
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });

    const client = async (name: string, status = 'ACTIVE', firm = firmId) => (await db.client.create({ data: { firmId: firm, name, status } })).id;
    const engagement = async (clientId: string, member: boolean, firm = firmId) => {
      const id = (await db.engagement.create({ data: { firmId: firm, clientId, name: `Audit ${randomUUID().slice(0, 4)}` } })).id;
      if (member) await db.membership.create({ data: { userId: fixtureUser, firmId: firm, clientId, engagementId: id, role: 'PREPARER' } });
      return id;
    };
    const grant = (scope: { firmId: string; clientId?: string; engagementId?: string }, expiresAt?: Date) =>
      db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', grantedBy: fixtureUser, reason: 'portfolio fixture', ...scope, ...(expiresAt ? { expiresAt } : {}) } });

    const beta = await client('Beta Trading');
    const alpha = await client('=Alpha Holdings');
    const gamma = await client('Gamma Archive', 'ARCHIVED');
    const hidden = await client('Delta Hidden');
    const foreign = await client('Foreign Client', 'ACTIVE', otherFirmId);
    const beta1 = await engagement(beta, true);
    const beta2 = await engagement(beta, true); // member, but no covering grant
    const alpha1 = await engagement(alpha, true);
    await engagement(alpha, true);
    const gamma1 = await engagement(gamma, true);
    const hidden1 = await engagement(hidden, false); // covered by a client grant, but no membership
    const foreign1 = await engagement(foreign, true, otherFirmId);
    const now = new Date();
    const hold = (firmId: string, clientId: string, engagementId: string, releasedAt: Date | null = null) => ({
      id: randomUUID(), firmId, clientId, engagementId, kind: 'FIXTURE', reason: 'Restricted fixture reason',
      createdAt: now, releasedAt,
    });
    await db.engagementHold.createMany({ data: [
      hold(firmId, beta, beta1), hold(firmId, alpha, alpha1), hold(firmId, gamma, gamma1, now),
      hold(firmId, beta, beta2), hold(firmId, hidden, hidden1), hold(otherFirmId, foreign, foreign1),
    ] });

    app = await NestFactory.create((() => {
      class PortfolioModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, PortfolioUiController], providers: [StaffSessionGuard] })(PortfolioModule);
      return PortfolioModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    const anonymous = await fetch(`${origin}/api/ui/portfolio/workspace`);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).code, 'session.unavailable');

    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}${path}`, { headers: { cookie } });

    // No readable engagement yet: no destinations, and the portfolio read is refused.
    const empty = await get('/api/ui/workspace-availability');
    assert.equal(empty.status, 200);
    assert.deepEqual({ ...(await empty.json()), validForMs: 0 }, { userId: fixtureUser, firmId, generation: '0', staff: true, destinations: [], tasks: 'not_enabled', reviews: 'not_enabled', templates: 'not_enabled', validForMs: 0 });
    const denied = await get('/api/ui/portfolio/workspace');
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { code: 'scope.denied', message: 'Access unavailable.' });

    await grant({ firmId, clientId: beta, engagementId: beta1 });
    await grant({ firmId, clientId: alpha }); // client scope covers both Alpha engagements
    const gammaGrant = await grant({ firmId, clientId: gamma, engagementId: gamma1 }, new Date(Date.now() + 12_000));
    await grant({ firmId, clientId: hidden });
    await grant({ firmId: otherFirmId, clientId: foreign, engagementId: foreign1 });

    const availability = await get('/api/ui/workspace-availability');
    assert.equal(availability.headers.get('cache-control'), 'no-store');
    const view = await availability.json();
    assert.deepEqual(view.destinations, ['portfolio']);
    assert.ok(view.validForMs >= 1 && view.validForMs <= 12_000, 'availability never outlives the earliest expiring grant');

    const workspace = await get('/api/ui/portfolio/workspace');
    assert.equal(workspace.status, 200);
    assert.deepEqual(await workspace.json(), {
      search: '',
      clients: { items: [
        { id: alpha, name: '=Alpha Holdings', engagements: 2, isArchived: false },
        { id: beta, name: 'Beta Trading', engagements: 1, isArchived: false },
        { id: gamma, name: 'Gamma Archive', engagements: 1, isArchived: true },
      ], total: 3, page: 0, pageSize: 25 },
      metrics: { clients: 3, engagements: 4, openHolds: 2, pendingOperations: 0, readyCandidates: 0, issuedReleases: 0 },
      hasActiveMicrosoftConfiguration: false, recentLimit: 25, candidateTotal: 0, packageTotal: 0, candidates: [], packages: [],
    });
    const searched = await (await get('/api/ui/portfolio/workspace?search=BETA')).json();
    assert.deepEqual(searched.clients.items.map((row: { id: string }) => row.id), [beta]);
    assert.equal(searched.search, 'BETA');
    assert.equal(searched.metrics.openHolds, 2);
    assert.equal(searched.metrics.clients, 3, 'metrics describe the whole scope, not the search');
    const byId = await (await get(`/api/ui/portfolio/workspace?search=${gamma.slice(0, 8)}`)).json();
    assert.deepEqual(byId.clients.items.map((row: { id: string }) => row.id), [gamma]);
    const paged = await (await get('/api/ui/portfolio/workspace?page=1&pageSize=2')).json();
    assert.equal(paged.metrics.openHolds, 2);
    assert.deepEqual({ ids: paged.clients.items.map((row: { id: string }) => row.id), total: paged.clients.total, page: paged.clients.page }, { ids: [gamma], total: 3, page: 1 });
    for (const bad of ['pageSize=0', 'pageSize=101', 'page=-1', 'page=abc', `search=${'x'.repeat(101)}`]) {
      const refused = await get(`/api/ui/portfolio/workspace?${bad}`);
      assert.equal(refused.status, 400, bad);
      assert.equal((await refused.json()).code, 'request.invalid');
    }

    const noXsrf = await fetch(`${origin}/api/ui/portfolio/export`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ search: '' }) });
    assert.equal(noXsrf.status, 403);
    assert.equal((await noXsrf.json()).code, 'csrf.invalid');
    const exported = await fetch(`${origin}/api/ui/portfolio/export`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-xsrf-token': jar.get('XSRF-TOKEN')! }, body: JSON.stringify({ search: '' }) });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type') ?? '', /^text\/csv/);
    assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="auditsphere-portfolio.csv"');
    assert.equal(exported.headers.get('x-portfolio-clients'), '3');
    const csv = (await exported.text()).split('\n');
    assert.equal(csv[0], 'record_type,client,identifier,status,period,details');
    assert.equal(csv[1], `"CLIENT","'=Alpha Holdings","${alpha}","CURRENT","","Visible engagements: 2"`, 'a formula-like client name is neutralised');
    assert.equal(csv[3], `"CLIENT","Gamma Archive","${gamma}","ARCHIVED","","Visible engagements: 1"`);

    // Revoking the remaining grants removes the scope immediately.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', id: { not: gammaGrant.id } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const narrowed = await (await get('/api/ui/portfolio/workspace')).json();
    assert.equal(narrowed.metrics.openHolds, 0);
    assert.deepEqual(narrowed.clients.items.map((row: { id: string }) => row.id), [gamma]);
    await db.roleGrant.update({ where: { id: gammaGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await get('/api/ui/portfolio/workspace')).status, 403);
    assert.deepEqual((await (await get('/api/ui/workspace-availability')).json()).destinations, []);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('the ported UI portfolio and workspace availability show only the current readable scope', { timeout: process.env.RUN_NATIVE_PORTFOLIO_BROWSER === '1' ? 240_000 : 120_000 }, async () => {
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

    const anonymousPortfolio = await fetch(`${origin}/api/ui/portfolio`);
    assert.equal(anonymousPortfolio.status, 401);
    assert.equal((await anonymousPortfolio.json()).code, 'session.unavailable');

    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}${path}`, { headers: { cookie } });

    // This suite follows the entries of the portfolio itself. The whole-audit suite compares every other entry with its page.
    const OWN = ['portfolio', 'my-work', 'quality-reviews', 'settings'];
    const available = async (reply: Response) => { const view = await reply.json(); return { ...view, destinations: view.destinations.filter((entry: string) => OWN.includes(entry)) }; };
    // No readable engagement yet: no destinations, and the portfolio read is refused.
    const empty = await get('/api/ui/workspace-availability');
    assert.equal(empty.status, 200);
    assert.deepEqual({ ...(await available(empty)), validForMs: 0 }, { userId: fixtureUser, firmId, generation: '0', staff: true, nativeTasks: 'not_authorized', destinations: [], tasks: 'not_enabled', reviews: 'not_enabled', templates: 'not_enabled', validForMs: 0 });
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
    const view = await available(availability);
    assert.deepEqual(view.destinations, ['portfolio']);
    assert.ok(view.validForMs >= 1 && view.validForMs <= 12_000, 'availability never outlives the earliest expiring grant');

    const nativeOperation = (firmId: string, clientId: string, engagementId: string, state = 'QUEUED') => ({
      id: randomUUID(), firmId, clientId, engagementId, type: 'SYNTHETIC_PORTFOLIO', state,
      ...(state === 'COMPLETED' ? { completedAt: now } : {}),
      ...(state === 'FAILED' ? { failedAt: now, errorCode: 'SYNTHETIC' } : {}),
      ...(state === 'UNKNOWN' ? { unknownCode: 'SYNTHETIC' } : {}),
    });
    await db.backgroundOperation.createMany({ data: [
      nativeOperation(firmId, beta, beta1), nativeOperation(firmId, alpha, alpha1, 'RUNNING'),
      nativeOperation(firmId, gamma, gamma1), nativeOperation(firmId, beta, beta1, 'FAILED'),
      nativeOperation(firmId, beta, beta1, 'UNKNOWN'), nativeOperation(firmId, beta, beta1, 'COMPLETED'),
      nativeOperation(firmId, beta, beta2), nativeOperation(firmId, hidden, hidden1),
      nativeOperation(otherFirmId, foreign, foreign1),
    ] });
    const connection = (firmId: string, state: string, consentState: string) => ({
      id: randomUUID(), firmId, revision: 1n, tenantId: randomUUID(),
      // Opaque required schema placeholders, not connected credentials.
      loginClientIdReference: 'fixture:unused', runtimeCredentialReference: 'fixture:unused',
      state, consentState, createdAt: now, verifiedAt: consentState === 'VERIFIED' ? now : null,
      activatedAt: state === 'ACTIVE' ? now : null,
    });
    await db.m365ConnectionRevision.create({ data: connection(otherFirmId, 'ACTIVE', 'VERIFIED'), select: { id: true } });
    const local = await db.m365ConnectionRevision.create({ data: connection(firmId, 'DRAFT', 'REQUIRED'), select: { id: true } });

    const workspace = await get('/api/ui/portfolio/workspace');
    assert.equal(workspace.status, 200);
    assert.deepEqual(await workspace.json(), {
      search: '',
      clients: { items: [
        { id: alpha, name: '=Alpha Holdings', engagements: 2, isArchived: false },
        { id: beta, name: 'Beta Trading', engagements: 1, isArchived: false },
        { id: gamma, name: 'Gamma Archive', engagements: 1, isArchived: true },
      ], total: 3, page: 0, pageSize: 25 },
      nativePortfolioMetrics: true,
      metrics: { clients: 3, engagements: 4, openHolds: 2, pendingOperations: 3, readyCandidates: 0, issuedReleases: 0 },
      hasActiveMicrosoftConfiguration: false, recentLimit: 25, candidateTotal: 0, packageTotal: 0, candidates: [], packages: [],
    });
    await db.m365ConnectionRevision.update({ where: { id: local.id },
      data: { state: 'ACTIVE', consentState: 'VERIFIED', activatedAt: now, verifiedAt: now }, select: { id: true } });
    const searched = await (await get('/api/ui/portfolio/workspace?search=BETA')).json();
    assert.equal(searched.hasActiveMicrosoftConfiguration, true);
    assert.equal(searched.metrics.pendingOperations, 3, 'operation count uses the authorized scope, not the search');
    await db.m365ConnectionRevision.update({ where: { id: local.id }, data: { state: 'SUSPENDED' }, select: { id: true } });
    assert.equal((await (await get('/api/ui/portfolio/workspace')).json()).hasActiveMicrosoftConfiguration, false);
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

    // Root source wire is a standalone client page, not the dashboard object.
    const clientsPage = await get('/api/ui/portfolio');
    assert.equal(clientsPage.status, 200);
    assert.equal(clientsPage.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await clientsPage.json(), { items: [
      { id: alpha, name: '=Alpha Holdings', engagements: 2, isArchived: false },
      { id: beta, name: 'Beta Trading', engagements: 1, isArchived: false },
      { id: gamma, name: 'Gamma Archive', engagements: 1, isArchived: true },
    ], total: 3, page: 0, pageSize: 25 });
    const legacyPage = (query: string) => get('/api/ui/portfolio?' + query).then(async reply => {
      assert.equal(reply.status, 200);
      return reply.json();
    });
    assert.deepEqual(await legacyPage('page=1&pageSize=2'), { items: [
      { id: gamma, name: 'Gamma Archive', engagements: 1, isArchived: true },
    ], total: 3, page: 1, pageSize: 2 });
    assert.deepEqual(await legacyPage('search=%20BETA%20&pageSize=1'), { items: [
      { id: beta, name: 'Beta Trading', engagements: 1, isArchived: false },
    ], total: 1, page: 0, pageSize: 1 });
    assert.deepEqual(await legacyPage(`search=${gamma.slice(0, 10)}`), { items: [
      { id: gamma, name: 'Gamma Archive', engagements: 1, isArchived: true },
    ], total: 1, page: 0, pageSize: 25 });
    for (const search of [hidden, foreign, 'Other%20firm']) {
      assert.deepEqual(await legacyPage('search=' + search), { items: [], total: 0, page: 0, pageSize: 25 });
    }
    for (const bad of ['page=10001', 'page=-1', 'page=abc', 'pageSize=0', 'pageSize=101', `search=${'x'.repeat(101)}`]) {
      const result = await get('/api/ui/portfolio?' + bad);
      assert.equal(result.status, 400);
      assert.equal((await result.json()).code, 'request.invalid');
    }
    // A real future engagement grant cannot affect current client totals.
    const future = await db.roleGrant.create({ data: { userId: fixtureUser, firmId, clientId: beta, engagementId: beta2,
      capability: 'ENGAGEMENT_READ', grantedBy: fixtureUser, grantedAt: new Date(Date.now() + 3600_000) } });
    assert.equal((await legacyPage('search=beta')).items[0].engagements, 1);
    await db.roleGrant.update({ where: { id: future.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });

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

    // The directory supports a retained legal name different from the older display name.
    // Same-firm and foreign records with that legal name remain outside this actor's scope.
    const canonical = 'Legal Atlas Holdings';
    await db.client.updateMany({ where: { id: { in: [beta,hidden,foreign] } }, data: { legalName: canonical } });
    const canonicalRow = { id: beta, name: canonical, engagements: 1, isArchived: false };
    assert.deepEqual(await legacyPage('search=Atlas&pageSize=1'),{ items:[canonicalRow],total:1,page:0,pageSize:1 });
    assert.deepEqual(await legacyPage('page=1&pageSize=2'),{ items:[canonicalRow],total:3,page:1,pageSize:2 });
    assert.deepEqual(await legacyPage('search=Beta'),{ items:[],total:0,page:0,pageSize:25 });
    const canonicalWorkspace = await (await get('/api/ui/portfolio/workspace?search=Atlas')).json();
    assert.deepEqual(canonicalWorkspace.clients,{ items:[canonicalRow],total:1,page:0,pageSize:25 });
    assert.equal(canonicalWorkspace.metrics.clients,3);
    assert.deepEqual((await legacyPage('search='+beta)).items,[canonicalRow]);
    assert.deepEqual((await legacyPage('search=Gamma')).items,[{ id:gamma,name:'Gamma Archive',engagements:1,isArchived:true }]);

    const canonicalExport = await fetch(`${origin}/api/ui/portfolio/export`,{
      method:'POST',headers:{cookie,'content-type':'application/json','x-xsrf-token':jar.get('XSRF-TOKEN')!},
      body:JSON.stringify({ search:'Atlas' }),
    });
    assert.equal(canonicalExport.status,200);
    assert.equal(canonicalExport.headers.get('x-portfolio-clients'),'1');
    assert.deepEqual((await canonicalExport.text()).split('\n'),[
      'record_type,client,identifier,status,period,details',`"CLIENT","${canonical}","${beta}","CURRENT","","Visible engagements: 1"`,
    ]);

    const pickerReply = await get('/api/ui/portfolio/context-choices?clientId='+beta);
    assert.equal(pickerReply.status,200);
    const picker = await pickerReply.json();
    assert.equal(picker.clientName,canonical);
    assert.deepEqual(picker.items.map((row:{engagementId:string})=>row.engagementId),[beta1]);
    for (const unavailableId of [hidden,foreign]) {
      const reply = await get('/api/ui/portfolio/context-choices?clientId='+unavailableId);
      assert.equal(reply.status,403);
      assert.doesNotMatch(await reply.text(),/Legal Atlas Holdings/);
    }
    // Other existing regression/browser fixtures continue to demonstrate legacy fallback.
    await db.client.updateMany({ where: { id: { in: [beta,hidden,foreign] } }, data: { legalName:null } });

    // Revoking the remaining grants removes the scope immediately.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', id: { not: gammaGrant.id } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const narrowed = await (await get('/api/ui/portfolio/workspace')).json();
    assert.equal(narrowed.metrics.openHolds, 0);
    assert.equal(narrowed.metrics.pendingOperations, 1);
    assert.deepEqual(narrowed.clients.items.map((row: { id: string }) => row.id), [gamma]);
    await db.roleGrant.update({ where: { id: gammaGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await get('/api/ui/portfolio/workspace')).status, 403);
    const deniedClientPage = await get('/api/ui/portfolio');
    assert.equal(deniedClientPage.status, 403);
    assert.equal((await deniedClientPage.json()).code, 'scope.denied');
    assert.deepEqual((await available(await get('/api/ui/workspace-availability'))).destinations, []);
    // R23-D09: the quality partner has no engagement, so their page is a destination of its own while the grant lasts.
    const decide = await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'EQR_DECIDE', firmId, grantedBy: fixtureUser, reason: 'fixture', expiresAt: new Date(Date.now() + 9_000) } });
    assert.deepEqual((await available(await get('/api/ui/workspace-availability'))).destinations, [], 'the grant alone is not enough without partner grade');
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'APPROVER' } });
    const quality = await available(await get('/api/ui/workspace-availability'));
    assert.deepEqual([quality.destinations, quality.validForMs <= 9_000], [['quality-reviews', 'settings'], true]);
    await db.roleGrant.update({ where: { id: decide.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'PREPARER' } });
    assert.deepEqual((await available(await get('/api/ui/workspace-availability'))).destinations, []);

    if (process.env.RUN_NATIVE_PORTFOLIO_BROWSER === '1') {
      // All expiry and revocation assertions are finished. Restore only the three synthetic scopes used in the browser.
      await grant({ firmId, clientId: alpha });
      await grant({ firmId, clientId: beta, engagementId: beta1 });
      await grant({ firmId, clientId: gamma, engagementId: gamma1 });
      await db.m365ConnectionRevision.update({ where: { id: local.id }, data: { state: 'ACTIVE' }, select: { id: true } });
      const active = await get('/api/ui/portfolio/workspace');
      assert.equal(active.status, 200);
      const data = await active.json();
      assert.equal(data.hasActiveMicrosoftConfiguration, true);
      assert.equal(data.metrics.pendingOperations, 3);
      const staff = jar.get('auditsphere_session');
      assert.ok(staff);
      await promisify(execFile)(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
        timeout: 90_000, env: { ...process.env, NATIVE_PORTFOLIO_ORIGIN: origin,
          NATIVE_PORTFOLIO_STAFF_COOKIE: `auditsphere_session=${staff}` },
      });
    }
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

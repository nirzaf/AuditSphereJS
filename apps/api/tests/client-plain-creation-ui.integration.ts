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

test('the plain client contact and engagement routes create under the same authority and locks', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_plain_creation').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-plain-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Plain firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const alpha = (await db.client.create({ data: { firmId, name: 'Alpha Trading' } })).id;
    const beta = (await db.client.create({ data: { firmId, name: 'Beta Engagement Only' } })).id;
    const foreign = (await db.client.create({ data: { firmId: otherFirm, name: 'Foreign client' } })).id;
    const existing = async (clientId: string) => {
      const id = (await db.engagement.create({ data: { firmId, clientId, name: 'Audit', serviceRoute: 'StatutoryAudit', serviceProfileId: 'standard', periodStart: new Date('2025-01-01T00:00:00Z'), periodEnd: new Date('2025-12-31T00:00:00Z') } })).id;
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: id, role: 'APPROVER' } });
      return id;
    };
    const alpha2025 = await existing(alpha);
    const betaAudit = await existing(beta);
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client-wide' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: beta, engagementId: betaAudit, grantedBy: fixtureUser, reason: 'one engagement' } });
    const dispatch = (await db.clientContact.create({ data: { firmId, clientId: alpha, name: 'Dispatch CFO', email: 'cfo@alpha.example', role: 'CFO_FD', isPrimary: true, createdBy: fixtureUser } })).id;

    app = await NestFactory.create((() => {
      class PlainModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(PlainModule);
      return PlainModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const post = (url: string, body: unknown, xsrf = true) => fetch(url, {
      method: 'POST', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const refused = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status, code);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), { code });
    };

    // Contacts: the client's current generation is the basis; a hit advances it once.
    const contacts = (clientId: string) => `${origin}/api/ui/clients/${clientId}/contacts`;
    const contact = { Name: ' Rana Haddad ', Email: ' rana@alpha.example ', Role: ' Finance Director ', Primary: true, SafetyGeneration: '1' };
    assert.equal((await post(contacts(alpha), contact, false)).status, 403, 'a write needs the XSRF token');
    assert.equal((await post(`${origin}/api/ui/clients/not-a-guid/contacts`, contact)).status, 404);
    for (const bad of [
      { ...contact, Name: '   ' }, { ...contact, Email: 'x'.repeat(255) }, { ...contact, Role: null },
      { ...contact, SafetyGeneration: '0' }, { ...contact, SafetyGeneration: '+1' }, { ...contact, SafetyGeneration: ' 1' },
      { ...contact, SafetyGeneration: '9223372036854775808' }, { ...contact, Primary: 'yes' }, { ...contact, Name: 'Rana\u0007' }, [],
    ]) await refused(await post(contacts(alpha), bad), 400, 'request.invalid');
    for (const clientId of [beta, foreign, randomUUID()]) await refused(await post(contacts(clientId), contact), 403, 'scope.denied');
    for (const email of ['rana.alpha.example', '@alpha.example', 'rana@', 'ra@na@alpha.example', 'rana @alpha.example'])
      await refused(await post(contacts(alpha), { ...contact, Email: email }), 400, 'crm.invalid');
    await refused(await post(contacts(alpha), { ...contact, SafetyGeneration: '2' }), 409, 'generation.stale');
    const created = await post(contacts(alpha), contact);
    assert.equal(created.status, 200);
    assert.equal(created.headers.get('cache-control'), 'no-store');
    const { id: contactId } = await created.json();
    const row = await db.clientContact.findUniqueOrThrow({ where: { id: contactId } });
    assert.deepEqual([row.name, row.email, row.contactRole, row.role, row.clientPrimary, row.isPrimary], ['Rana Haddad', 'rana@alpha.example', 'Finance Director', null, true, false]);
    assert.equal((await db.client.findUniqueOrThrow({ where: { id: alpha } })).inputGeneration, 2n);
    const receipt = await db.clientContactCreation.findFirstOrThrow({ where: { contactId } });
    assert.deepEqual([receipt.previousGeneration, receipt.resultGeneration], [1n, 2n]);
    assert.equal((await db.clientContact.findUniqueOrThrow({ where: { id: dispatch } })).isPrimary, true, 'the routing primary is untouched');
    await refused(await post(contacts(alpha), contact), 409, 'generation.stale');
    const second = await post(contacts(alpha), { name: 'Omar Saleh', email: 'omar@alpha.example', role: 'Controller', primary: true, safetyGeneration: '2' });
    assert.equal(second.status, 200, 'names bind case-insensitively');
    assert.equal((await db.clientContact.findUniqueOrThrow({ where: { id: contactId } })).clientPrimary, false, 'a new primary replaces the client primary');
    const third = await post(contacts(alpha), { name: 'Lina', email: 'lina@alpha.example', role: 'Clerk', safetyGeneration: '3' });
    assert.equal(third.status, 200, 'primary defaults to false');
    assert.equal((await db.clientContact.findUniqueOrThrow({ where: { id: (await third.json()).id } })).clientPrimary, false);

    // Engagements: one blocked draft per service and period; a repeat answers the same draft.
    const engagements = (clientId: string) => `${origin}/api/ui/clients/${clientId}/engagements`;
    const intent = { ServiceRoute: ' StatutoryAudit ', ServiceProfile: ' standard ', PeriodStart: '2026-01-01', PeriodEnd: '2026-12-31' };
    for (const bad of [
      { ...intent, ServiceRoute: 'A' }, { ...intent, ServiceProfile: '   ' }, { ...intent, PeriodStart: '2026-02-30' },
      { ...intent, PeriodStart: '2027-01-01' }, { ...intent, ServiceRoute: null }, {}, { ...intent, ServiceRoute: 'Audit\u0007' },
    ]) await refused(await post(engagements(alpha), bad), 400, 'engagement.invalid');
    await refused(await post(engagements(alpha), { ...intent, ServiceRoute: 7 }), 400, 'request.invalid');
    for (const clientId of [beta, foreign, randomUUID()]) await refused(await post(engagements(clientId), intent), 403, 'scope.denied');
    await refused(await post(engagements(alpha), { ...intent, PeriodStart: '2025-07-01', PeriodEnd: '2026-06-30' }), 400, 'engagement.period-overlap');
    const draft = await post(engagements(alpha), intent);
    assert.equal(draft.status, 200);
    const { id: engagementId } = await draft.json();
    const engagement = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
    assert.deepEqual([engagement.clientId, engagement.serviceRoute, engagement.serviceProfileId, engagement.state], [alpha, 'StatutoryAudit', 'standard', 'LEAD_INGESTION'], 'a blocked draft');
    const audit = await db.auditEvent.findFirstOrThrow({ where: { engagementId, action: 'ENGAGEMENT_CREATED' } });
    assert.equal((audit.payload as { reviewed?: boolean }).reviewed, false);
    assert.equal(await db.engagementCreation.count({ where: { engagementId } }), 1);
    const repeat = await post(engagements(alpha), { serviceRoute: 'StatutoryAudit', serviceProfile: 'standard', periodStart: '2026-01-01', periodEnd: '2026-12-31' });
    assert.equal(repeat.status, 200);
    assert.deepEqual(await repeat.json(), { id: engagementId }, 'a repeat answers the existing draft');
    assert.equal(await db.engagement.count({ where: { clientId: alpha } }), 2);
    await refused(await post(engagements(alpha), { ...intent, ServiceProfile: 'group' }), 400, 'engagement.conflict');
    assert.notEqual(alpha2025, engagementId);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

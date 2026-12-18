import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
/**
 * Revision 2.3 AC-43 (SEC-01, ARCH-04): a signed-in Partner of one firm swaps in another firm's client, engagement and
 * lead identifiers on detail, preview, list, count, search and relationship paths. Every request is refused or returns
 * only the caller's own firm, with nothing of the other firm in the response, and a technical administrator with an
 * engagement assignment still cannot act as a Partner.
 */
test('[AC-43] swapped firm, client and engagement identifiers are refused without leaking data', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_acceptance_ac43')
    .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-ac43-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, WorkspaceUiController, PortfolioUiController, ManualConfirmationsUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      applyLifecycleCommand } = server;
    disconnect = () => db.$disconnect();

    // Firm Alpha is the caller's firm. Firm Bravo holds the same kinds of records under a marker that must never appear.
    const SECRET = 'Bravozulu';
    const alpha = randomUUID(), bravo = randomUUID(), admin = randomUUID(), bravoPartner = randomUUID();
    await db.firm.createMany({ data: [{ id: alpha, name: 'Alpha audit firm' }, { id: bravo, name: `${SECRET} audit firm` }] });
    await db.user.createMany({ data: [
      { id: fixtureUser, email: 'pia@alpha.test', displayName: 'Pia Partner', role: 'APPROVER' },
      { id: admin, email: 'tom@alpha.test', displayName: 'Tom Technical', role: 'ADMIN' },
      { id: bravoPartner, email: 'bea@bravo.test', displayName: `${SECRET} Partner`, role: 'APPROVER' },
    ] });
    const records = async (firmId: string, label: string, owner: string) => {
      const client = await db.client.create({ data: { firmId, name: `${label} Trading WLL` } as never });
      const engagement = await db.engagement.create({ data: {
        firmId, clientId: client.id, name: `${label} FY2026 audit`, serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
        periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'),
      } });
      const lead = await db.lead.create({ data: { firmId, source: 'EMAIL', legalName: `${label} Prospect WLL`, status: 'QUALIFIED', createdBy: owner } });
      await db.membership.create({ data: { firmId, clientId: client.id, engagementId: engagement.id, userId: owner, role: 'APPROVER' } });
      for (const capability of ['COMMERCIAL_MANAGE', 'ENGAGEMENT_READ', 'PRACTICE_READ', 'LIFECYCLE_COMMAND'])
        await db.roleGrant.create({ data: { userId: owner, capability, firmId, grantedBy: owner, reason: 'AC-43 firm-wide' } as never });
      return { client: client.id, engagement: engagement.id, version: engagement.version, lead: lead.id };
    };
    const a = await records(alpha, 'Alpha', fixtureUser);
    const b = await records(bravo, SECRET, bravoPartner);
    // The technical administrator is assigned to Alpha's engagement as if a Partner, with a lifecycle grant.
    await db.membership.create({ data: { firmId: alpha, clientId: a.client, engagementId: a.engagement, userId: admin, role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: admin, capability: 'LIFECYCLE_COMMAND', firmId: alpha, clientId: a.client, engagementId: a.engagement,
      grantedBy: fixtureUser, reason: 'AC-43 attempted elevation' } as never });

    class AcceptanceModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, PortfolioUiController, ManualConfirmationsUiController], providers: [StaffSessionGuard] })(AcceptanceModule);
    app = await NestFactory.create<NestFastifyApplication>(AcceptanceModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const xsrf = { 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, ...xsrf, 'content-type': 'application/json' },
    });
    const clean = (text: string, path: string) => {
      assert.ok(!text.includes(SECRET), `${path} leaked the other firm`);
      for (const id of [bravo, b.client, b.engagement, b.lead, bravoPartner]) assert.ok(!text.includes(id) || path.includes(id), `${path} echoed ${id}`);
    };
    const refusedQuietly = async (path: string, response: Response) => {
      const text = await response.text();
      assert.ok([400, 403, 404].includes(response.status), `${path} answered ${response.status}: ${text}`);
      assert.ok(!text.includes(SECRET), `${path} leaked the other firm`);
      const body = JSON.parse(text);
      assert.ok(!('items' in body) && !('total' in body) && !('summary' in body), `${path} disclosed counts`);
    };
    const visible = async (path: string) => {
      const response = await get(path);
      const text = await response.text();
      assert.equal(response.status, 200, `${path}: ${text}`);
      clean(text, path);
      return JSON.parse(text);
    };

    // The caller's own records are readable, so a refusal below is about the swapped identifier, not a broken session.
    assert.ok(JSON.stringify(await visible(`clients/${a.client}`)).includes('Alpha Trading WLL'));
    assert.ok(JSON.stringify(await visible(`engagements/${a.engagement}`)).includes(a.engagement));

    // Detail and preview paths with the other firm's identifiers.
    for (const path of [
      `clients/${b.client}`, `clients/${b.client}/progress`, `clients/${b.client}/hierarchy`, `clients/${b.client}/hierarchy-pages`,
      `clients/${b.client}/routings`, `clients/${b.client}/engagement-creation`, `clients/${b.client}/profile-maintenance`,
      `clients/${b.client}/relationship-candidates`, `portfolio/client-progress/${b.client}/engagements`,
      `engagements/${b.engagement}`, `engagements/${b.engagement}/progress`, `engagements/${b.engagement}/lifecycle`,
      `engagements/${b.engagement}/activity`, `engagements/${b.engagement}/communications`, `engagements/${b.engagement}/onboarding-readiness`,
      `engagements/${b.engagement}/activation-review`, `leads/${b.lead}`,
    ]) await refusedQuietly(path, await get(path));
    // Previews and commands with the other firm's identifiers.
    await refusedQuietly('engagement-creation/preview', await post(`clients/${b.client}/engagement-creation/preview`, {}));
    await refusedQuietly('activation-review/preview', await post(`engagements/${b.engagement}/activation-review/preview`, {}));
    await refusedQuietly('leads/qualify', await post(`leads/${b.lead}/qualify`, { requestId: randomUUID() }));

    // A relationship between the caller's client and the other firm's client is refused and never stored.
    await refusedQuietly('relationships', await post(`clients/${a.client}/relationships`, { relatedClientId: b.client, relationshipKind: 'PARENT' }));
    assert.equal(await db.clientRelationship.count(), 0);

    // Lists, counts and searches only ever see the caller's firm.
    const leads = await visible('leads');
    assert.deepEqual([leads.total, leads.items.length, leads.summary.matching], [1, 1, 1]);
    const searched = await visible(`leads?search=${SECRET}`);
    assert.deepEqual([searched.total, searched.items.length, searched.summary.matching], [0, 0, 0]);
    const candidates = await visible(`clients/${a.client}/relationship-candidates?search=${SECRET}`);
    assert.equal(JSON.stringify(candidates).includes(b.client), false);
    for (const path of ['pipeline', 'portfolio/renewals', 'portfolio/client-progress', 'portfolio/progress']) {
      const response = await get(path);
      const text = await response.text();
      assert.ok([200, 403, 409].includes(response.status), `${path}: ${text}`);
      clean(text, path);
    }

    // Exports carry only the caller's firm, also when asked to search for the other firm.
    for (const search of ['', SECRET]) {
      const response = await post('portfolio/export', { search });
      const text = await response.text();
      assert.equal(response.status, 200, `portfolio/export: ${text}`);
      clean(text, 'portfolio/export');
      if (search === SECRET) assert.equal(response.headers.get('x-portfolio-clients'), '0');
      if (search === '') assert.match(text, /Alpha Trading WLL/);
    }
    // A bulk confirmation request against the other firm's engagement is refused and stores nothing.
    const batch = { areaCode: 'RECEIVABLES', currency: 'QAR', confirmationDate: '2026-12-31', reviewToken: 'a'.repeat(64), reviewed: true,
      cases: [{ sourceRecordId: 'C-001', respondent: 'Customer One', contactValidationSource: 'Signed customer master', bookedAmount: '1000.00' },
        { sourceRecordId: 'C-002', respondent: 'Customer Two', contactValidationSource: 'Signed customer master', bookedAmount: '2000.00' }] };
    await refusedQuietly('confirmations/batch', await post(`engagements/${b.engagement}/confirmations/batch`, batch));
    await refusedQuietly('confirmations', await get(`engagements/${b.engagement}/confirmations`));
    assert.equal(await db.nativeManualConfirmationCase.count(), 0);

    // The other firm's records are unchanged by any of this.
    assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: b.engagement }, select: { state: true, version: true } }),
      { state: 'LEAD_INGESTION', version: b.version });
    assert.equal((await db.lead.findUniqueOrThrow({ where: { id: b.lead } })).status, 'QUALIFIED');

    // A technical administrator, even assigned as a Partner with a lifecycle grant, has no Partner authority.
    const command = () => ({ command: 'OPEN_PROPOSAL', expectedVersion: a.version, idempotencyKey: randomUUID() });
    await assert.rejects(applyLifecycleCommand(a.engagement, admin, command()), /LIFECYCLE_COMMAND is not granted for this engagement/);
    // The real Partner of the same engagement is judged on the professional gate, not refused as unauthorised.
    await assert.rejects(applyLifecycleCommand(a.engagement, fixtureUser, command()), /PROPOSAL_NOT_DRAFTED/);
    // A Partner of one firm cannot command the other firm's engagement either.
    await assert.rejects(applyLifecycleCommand(b.engagement, fixtureUser, { command: 'OPEN_PROPOSAL', expectedVersion: b.version, idempotencyKey: randomUUID() }),
      /LIFECYCLE_COMMAND is not granted for this engagement/);
    assert.equal(await db.engagementTransition.count(), 0);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

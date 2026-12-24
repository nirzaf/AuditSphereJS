import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { inventoryOf, startedApi } from './route-inventory.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const ORIGIN = 'http://127.0.0.1:4200';
/** No record has this id. */
const NOTHING = '00000000-0000-4000-8000-0000000000ff';

/**
 * Every registered staff route that names an engagement is called for two engagements the caller is not assigned to:
 * another year of a client they work for, and another client. The caller holds every right that can be given together,
 * first for their own engagement only and then for the whole firm. Every call must be refused, without naming the file.
 * An engagement without a team shows a firm-wide partner its onboarding readiness and the page where they choose its
 * Engagement Partner. A team that lost its approver shows them only that page.
 *
 * Calls that change something carry an empty body, so some are refused as invalid before the engagement is looked up.
 * The module suites send complete requests as an unassigned colleague.
 */
test('[R23-D08] no engagement route serves staff who are not assigned to the engagement', { timeout: 420_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_staff_assignment')
    .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let close: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri(), DEV_AUTH_TOKEN = randomUUID();
    const env = { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      AUTH_PROVIDER: 'development', DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN, WEB_ORIGIN: ORIGIN, NATIVE_PBC_PDF_STAGING_ENABLED: 'true' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, ...env }, timeout: 90_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const started = await startedApi();
    const { db, fixtureUser, createStaffSession, staffXsrfToken, STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE } = await import('@auditsphere/server');
    const { capabilities } = await import('@auditsphere/contracts');
    close = async () => { await started.app.close(); await db.$disconnect(); };
    const server = started.app.getHttpAdapter().getInstance();
    server.log.level = 'silent';

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Assignment boundary firm' } });
    const clients = await Promise.all(['Assigned client WLL', 'Other client WLL'].map(name => db.client.create({ data: { firmId, name } })));
    const engagement = (clientId: string, name: string) => db.engagement.create({ data: { firmId, clientId, name,
      serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', state: 'FIELDWORK_EXECUTION',
      periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } });
    const own = await engagement(clients[0]!.id, 'Assigned FY2026'), sibling = await engagement(clients[0]!.id, 'Sibling FY2025'),
      other = await engagement(clients[1]!.id, 'Other FY2026'), unstaffed = await engagement(clients[1]!.id, 'Unstaffed FY2027');
    await db.user.create({ data: { id: fixtureUser, email: 'member@assignment.test', displayName: 'Assigned Member', role: 'APPROVER' } });
    const [approver, preparer] = await Promise.all((['APPROVER', 'PREPARER'] as const).map(role =>
      db.user.create({ data: { email: `${role.toLowerCase()}@assignment.test`, displayName: 'Their Team', role } })));
    await db.membership.createMany({ data: [
      { firmId, clientId: own.clientId, engagementId: own.id, userId: fixtureUser, role: 'APPROVER' },
      { firmId, clientId: sibling.clientId, engagementId: sibling.id, userId: approver!.id, role: 'APPROVER' },
      { firmId, clientId: other.clientId, engagementId: other.id, userId: preparer!.id, role: 'PREPARER' },
    ] });
    const { sessionToken } = await createStaffSession(fixtureUser);
    const uiHeaders = { cookie: `${STAFF_SESSION_COOKIE}=${sessionToken}; ${STAFF_XSRF_COOKIE}=${staffXsrfToken(sessionToken)}`,
      origin: ORIGIN, 'x-xsrf-token': staffXsrfToken(sessionToken) };

    const routes = inventoryOf(started).routes.filter(route => /\/engagements\/:|:engagementId/.test(route.path)
      && route.access !== 'portal-session' && route.access !== 'public');
    assert.ok(routes.length >= 392, `only ${routes.length} engagement routes were found`);
    let calls = 0;
    const send = async (route: (typeof routes)[number], engagementId: string) => {
      calls += 1;
      const parameter = /:engagementId/.test(route.path) ? /:engagementId/ : /(?<=\/engagements\/):[A-Za-z]+/;
      const url = route.path.replace(parameter, engagementId).replaceAll(':chunkIndex', '0').replace(/:[A-Za-z]+/g, NOTHING);
      const versioned = route.access === 'internal-engagement' || route.access === 'internal-identity';
      const response = await server.inject({ method: route.method as 'GET', url,
        headers: { ...(versioned ? { authorization: `Bearer ${DEV_AUTH_TOKEN}`, origin: ORIGIN } : uiHeaders),
          ...(route.method === 'GET' ? {} : { 'content-type': 'application/json' }) },
        ...(route.method === 'GET' ? {} : { payload: '{}' }),
        remoteAddress: `10.${calls >> 16 & 255}.${calls >> 8 & 255}.${calls & 255}` });
      return { status: response.statusCode, body: response.body };
    };

    const opened: string[] = [], named: string[] = [], beforeTheTeam: string[] = [];
    for (const scope of ['the engagement', 'the firm'] as const) {
      await db.roleGrant.deleteMany({ where: { userId: fixtureUser } });
      // Quality review rights are given on their own and never with the others.
      await db.roleGrant.createMany({ data: capabilities.filter(capability => !capability.startsWith('EQR_')).map(capability => ({
        userId: fixtureUser, capability, firmId, grantedBy: fixtureUser, reason: 'Assignment boundary',
        ...(scope === 'the engagement' ? { clientId: own.clientId, engagementId: own.id } : {}) })) });
      for (const role of ['PREPARER', 'REVIEWER', 'APPROVER', 'BILLING'] as const) {
        await db.user.update({ where: { id: fixtureUser }, data: { role } });
        await db.membership.updateMany({ where: { userId: fixtureUser }, data: { role } });
        let served = 0;
        const waiting = [...routes];
        await Promise.all(Array.from({ length: 6 }, async () => {
          for (let route = waiting.shift(); route; route = waiting.shift()) {
            for (const target of [sibling, other]) {
              const answer = await send(route, target.id);
              const call = `${role} with rights on ${scope}: ${route.method} ${route.path} for ${target.name}: ${answer.status}`;
              if (answer.status < 400 || answer.status >= 500) opened.push(call);
              else if (/FY20|client WLL/.test(answer.body)) named.push(`${call} ${answer.body}`);
            }
            if (route.method !== 'GET') continue;
            if ((await send(route, own.id)).status === 200) served += 1;
            if ((await send(route, unstaffed.id)).status < 400) beforeTheTeam.push(`${role} with rights on ${scope}: ${route.path}`);
          }
        }));
        // The same person opens their own engagement on the same routes, so the refusals are about the assignment.
        assert.ok(served >= 30, `${role} with rights on ${scope} was served only ${served} screens of their own engagement`);
      }
    }
    assert.deepEqual(opened, ['APPROVER with rights on the firm: GET /api/ui/engagements/:id/partner for Other FY2026: 200']);
    assert.deepEqual(named, []);
    assert.deepEqual(beforeTheTeam.sort(), ['onboarding-readiness', 'partner'].map(page => `APPROVER with rights on the firm: /api/ui/engagements/:id/${page}`));
  } finally {
    await close?.();
    await container.stop();
  }
});

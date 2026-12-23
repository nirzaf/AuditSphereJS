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

type Lead = {
  id: string; name: string; source: string; primaryContactName: string | null; primaryContactEmail: string | null; status: string; createdAt: string;
  lifecycleStage: string | null; ownerUserId: string | null; ownerName: string | null; ownerState: string | null;
};

test('discovery opens opportunities on prospect clients and the lead workspace shows them', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_opportunities').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-opportunities-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, opportunityBasisSha256, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Lead firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const colleague = randomUUID(), retired = randomUUID(), outsider = randomUUID();
    await db.user.create({ data: { id: colleague, email: 'colleague@example.test', displayName: 'Casey Colleague', role: 'PREPARER' } });
    await db.user.create({ data: { id: retired, email: 'retired@example.test', role: 'PREPARER', active: false } });
    await db.user.create({ data: { id: outsider, email: 'outsider@example.test', displayName: 'Other Firm Staff', role: 'PREPARER' } });
    for (const [userId, firm] of [[colleague, firmId], [retired, firmId], [outsider, otherFirm]] as const) {
      await db.roleGrant.create({ data: { userId, capability: 'PRACTICE_READ', firmId: firm, grantedBy: fixtureUser, reason: 'staff' } });
    }

    app = await NestFactory.create((() => {
      class OpportunityModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(OpportunityModule);
      return OpportunityModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body?: unknown, xsrf = true) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const failure = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal((await response.json()).code, code);
    };

    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const createLead = async (body: Record<string, unknown>) => {
      const response = await post('leads', { requestId: randomUUID(), source: 'Email', ...body });
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).id as string;
    };
    const workspace = async (leadId: string, query = '') => {
      const response = await get(`leads/${leadId}${query ? `?${query}` : ''}`);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const discovery = (overrides: Record<string, unknown> = {}) => ({
      requestId: randomUUID(), serviceRoute: 'FinancialStatementAudit', entityScope: 'Audit of the standalone financial statements of Gulf Trading WLL.',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', prospectiveLegalName: 'Gulf Trading WLL', prospectiveRegistrationNumber: null,
      prospectiveJurisdiction: null, entityScopeConfirmed: true, ...overrides,
    });
    const open = (leadId: string, body: unknown, xsrf = true) => post(`leads/${leadId}/opportunities`, body, xsrf);

    // A new lead's workspace, in the wire shape the UI decodes.
    const gulf = await createLead({ name: 'Gulf Trading', contactName: 'Rana Haddad', contactEmail: 'rana@gulf.qa' });
    const fresh = await workspace(gulf);
    assert.deepEqual({ ...fresh, createdAt: undefined, history: undefined }, {
      id: gulf, name: 'Gulf Trading', status: 'NEW', source: 'Email', ownerUserId: fixtureUser, ownerName: 'Pat Partner', createdAt: undefined,
      opportunities: [], history: undefined, historyHasMore: false, hasLegacyHistoryGap: false, opportunitiesHasMore: false,
      serviceRoutes: [
        { id: 'EL-COMPILATION-ISRS4410-v1', serviceRoute: 'AccountsPreparation', heading: 'Accounts preparation engagement — ISRS 4410', entityScopeTemplate: 'Preparation of the financial statements of {clientName} from its own records.' },
        { id: 'EL-AUP-ISRS4400-v1', serviceRoute: 'AgreedUponProcedures', heading: 'Agreed-upon procedures engagement — ISRS 4400', entityScopeTemplate: 'Agreed-upon procedures for {clientName}.' },
        { id: 'EL-STATUTORY-AUDIT-ISA210-v1', serviceRoute: 'FinancialStatementAudit', heading: 'Statutory audit engagement — ISA 210', entityScopeTemplate: 'Audit of the standalone financial statements of {clientName}.' },
        { id: 'EL-INTERNAL-AUDIT-v1', serviceRoute: 'InternalAudit', heading: 'Internal audit engagement — agreed service terms', entityScopeTemplate: 'Internal audit services for {clientName}.' },
      ],
      unlistedServiceRequests: [], canReviewUnlistedServices: true,
    });
    assert.deepEqual(fresh.history.map((h: { action: string; actorName: string; sourceChannel: string; ownerName: string }) => [h.action, h.actorName, h.sourceChannel, h.ownerName]),
      [['LEAD_CREATED', 'Pat Partner', 'Email', 'Pat Partner']]);
    const legacy = (await db.lead.create({ data: { firmId, legalName: 'Legacy LLC', source: 'PHONE', status: 'PROFILED', createdBy: fixtureUser } })).id;
    const old = await workspace(legacy);
    assert.deepEqual([old.status, old.source, old.ownerName, old.history, old.hasLegacyHistoryGap], ['NEW', 'Phone', 'Not assigned', [], true]);
    await failure(await get(`leads/${randomUUID()}`), 403, 'scope.denied');
    assert.equal((await get('leads/not-a-guid')).status, 404);
    await failure(await get(`leads/${gulf}?historyBeforeId=${randomUUID()}`), 400, 'request.invalid');
    await failure(await get(`leads/${gulf}?opportunityBeforeCreatedAt=2026-01-01T00:00:00Z`), 400, 'request.invalid');
    await failure(await get(`leads/${gulf}?historyBeforeOccurredAt=2026-01-01T00:00:00Z&historyBeforeId=${randomUUID()}`), 403, 'crm.invalid');

    // Discovery: request shape, then the source's CRM rules.
    await failure(await open(gulf, discovery(), false), 403, 'csrf.invalid');
    for (const bad of [{ requestId: '00000000-0000-0000-0000-000000000000' }, { serviceRoute: ' ' }, { entityScope: 'x'.repeat(10_001) }, { periodStart: '2026-1-1' },
      { expectedFee: '1000.00' }, { currency: 'QAR' }, { prospectiveLegalName: '' }, { prospectiveRegistrationNumber: 'r'.repeat(65) }, { entityScopeConfirmed: false }]) {
      await failure(await open(gulf, discovery(bad)), 400, 'request.invalid');
    }
    await failure(await open(gulf, discovery({ serviceRoute: 'TaxAdvisory' })), 400, 'crm.invalid');
    await failure(await open(gulf, discovery({ periodStart: '2027-01-01' })), 400, 'crm.invalid');
    await failure(await open(gulf, discovery({ periodEnd: '2026-02-30' })), 400, 'crm.invalid');
    await failure(await open(gulf, discovery()), 400, 'gate.blocked');
    await failure(await open(randomUUID(), discovery()), 403, 'scope.denied');
    assert.equal((await post(`leads/${gulf}/qualify`)).status, 204);

    const invalidPeriod = discovery({ periodStart: '0000-01-01', periodEnd: '0000-12-31', prospectiveLegalName: 'Invalid Period Prospect' });
    await failure(await open(gulf, invalidPeriod), 400, 'crm.invalid');
    assert.equal(await db.opportunity.count({ where: { firmId, id: invalidPeriod.requestId } }), 0);
    assert.equal(await db.client.count({ where: { firmId, legalName: invalidPeriod.prospectiveLegalName } }), 0);
    assert.equal(await db.leadActivity.count({ where: { firmId, leadId: gulf, action: 'OPPORTUNITY_CREATED' } }), 0);

    // The first opportunity records a prospect client with the lead's contact as its primary contact.
    const first = discovery({ prospectiveLegalName: '  Gulf Trading WLL ', prospectiveRegistrationNumber: ' CR-100 ', prospectiveJurisdiction: 'Qatar' });
    const opened = await open(gulf, first);
    assert.equal(opened.status, 200, await opened.clone().text());
    assert.deepEqual(await opened.json(), { id: first.requestId });
    assert.deepEqual(await (await open(gulf, first)).json(), { id: first.requestId }, 'a retry returns the same opportunity');
    await failure(await open(gulf, { ...first, entityScope: 'Something else.' }), 403, 'scope.denied');
    const opportunity = await db.opportunity.findUniqueOrThrow({ where: { id: first.requestId } });
    const prospect = await db.client.findUniqueOrThrow({ where: { id: opportunity.acceptanceClientId! }, include: { contacts: true } });
    assert.deepEqual([prospect.name, prospect.legalName, prospect.registrationNumber, prospect.jurisdiction, prospect.commercialStatus, prospect.status],
      ['Gulf Trading WLL', 'Gulf Trading WLL', 'CR-100', 'Qatar', 'PROSPECT', 'ACTIVE']);
    assert.deepEqual(prospect.contacts.map(c => [c.name, c.email, c.contactRole, c.clientPrimary, c.role, c.isActive]), [['Rana Haddad', 'rana@gulf.qa', 'Primary contact', true, null, true]]);
    assert.deepEqual([opportunity.stage, opportunity.ownerUserId, opportunity.entityScopeConfirmedByUserId, opportunity.expectedFee, opportunity.currency],
      ['DISCOVERY', fixtureUser, fixtureUser, null, null]);

    // A second service for the same prospect reuses the client and adds no second primary contact.
    const second = discovery({ serviceRoute: 'InternalAudit', entityScope: 'Internal audit services for Gulf Trading WLL.', prospectiveLegalName: 'GULF TRADING WLL', prospectiveRegistrationNumber: 'cr-100' });
    assert.equal((await open(gulf, second)).status, 200);
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: second.requestId } })).acceptanceClientId, prospect.id);
    assert.equal(await db.clientContact.count({ where: { clientId: prospect.id } }), 1);
    await failure(await open(gulf, discovery({ prospectiveRegistrationNumber: 'CR-999' })), 400, 'crm.duplicate');
    await failure(await open(gulf, discovery({ prospectiveLegalName: 'Other Name', prospectiveRegistrationNumber: 'CR-100', prospectiveJurisdiction: 'Qatar' })), 400, 'crm.duplicate');
    // An existing client without a registration number conflicts with one supplied, as in the source.
    await db.client.create({ data: { firmId, name: 'Harbor Foods' } });
    await failure(await open(gulf, discovery({ prospectiveLegalName: 'Harbor Foods', prospectiveRegistrationNumber: 'CR-5' })), 400, 'crm.duplicate');
    const harbor = discovery({ prospectiveLegalName: 'harbor foods', serviceRoute: 'AgreedUponProcedures', entityScope: 'Agreed-upon procedures for Harbor Foods.' });
    assert.equal((await open(gulf, harbor)).status, 200, 'an existing accepted client is reused by name');
    assert.equal((await db.client.findFirstOrThrow({ where: { firmId, name: 'Harbor Foods' } })).commercialStatus, 'ACCEPTED');
    await db.client.create({ data: { firmId, name: 'Twin LLC' } });
    await db.client.create({ data: { firmId, name: 'Twin Holdings', legalName: 'TWIN LLC' } });
    await failure(await open(gulf, discovery({ prospectiveLegalName: 'Twin LLC' })), 400, 'crm.duplicate');

    // The workspace lists opportunities newest first, with their discovery history and acceptance standing.
    const updated = await workspace(gulf);
    assert.equal(updated.status, 'QUALIFIED');
    assert.deepEqual(updated.opportunities.map((o: { id: string }) => o.id), [harbor.requestId, second.requestId, first.requestId]);
    assert.deepEqual({ ...updated.opportunities[2], createdAt: undefined }, {
      id: first.requestId, serviceRoute: 'FinancialStatementAudit', entityScope: first.entityScope, stage: 'DISCOVERY', expectedFee: null, currency: null,
      periodStart: '2026-01-01', periodEnd: '2026-12-31', proposalId: null, revision: '0', createdAt: undefined, acceptanceClientId: prospect.id,
      acceptanceProcess: 'CLIENT_ACCEPTANCE', acceptanceStatus: 'PENDING_ACCEPTANCE', canPrepareCommercial: false,
    });
    assert.deepEqual(updated.history.map((h: { action: string }) => h.action), ['LEAD_CREATED', 'LEAD_QUALIFIED', 'OPPORTUNITY_CREATED', 'OPPORTUNITY_CREATED', 'OPPORTUNITY_CREATED']);
    const discovered = updated.history[2];
    assert.deepEqual([discovered.toState, discovered.opportunityId, discovered.serviceRoute, discovered.clientId, discovered.ownerName],
      ['DISCOVERY', first.requestId, 'FinancialStatementAudit', prospect.id, 'Pat Partner']);

    // Cursors page both lists.
    const [, , third] = updated.history;
    const older = await workspace(gulf, `historyBeforeOccurredAt=${encodeURIComponent(third.occurredAt)}&historyBeforeId=${third.id}`);
    assert.deepEqual(older.history.map((h: { action: string }) => h.action), ['LEAD_CREATED', 'LEAD_QUALIFIED']);
    const newest = updated.opportunities[0];
    const rest = await workspace(gulf, `opportunityBeforeCreatedAt=${encodeURIComponent(newest.createdAt)}&opportunityBeforeId=${newest.id}`);
    assert.deepEqual(rest.opportunities.map((o: { id: string }) => o.id), [second.requestId, first.requestId]);

    // Acceptance standing follows the client acceptance decisions on each exact opportunity.
    const standing = async () => Object.fromEntries((await workspace(gulf)).opportunities.map((o: Record<string, unknown>) =>
      [o.id, [o.acceptanceProcess, o.acceptanceStatus, o.canPrepareCommercial]]));
    const prospectRow = await db.client.findUniqueOrThrow({ where: { id: prospect.id } });
    const harborClient = (await db.opportunity.findUniqueOrThrow({ where: { id: harbor.requestId } })).acceptanceClientId!;
    const decided = { decidedByUserId: fixtureUser, decidedAt: new Date() };
    const record = (data: Record<string, unknown>) => db.clientAcceptanceDecision.create({
      data: { id: randomUUID(), firmId, path: 'NEW_CLIENT', generation: prospectRow.inputGeneration, ...data } as never });
    await record({ clientId: harborClient, opportunityId: harbor.requestId, serviceRoute: 'AgreedUponProcedures', decision: 'Pending',
      generation: (await db.client.findUniqueOrThrow({ where: { id: harborClient } })).inputGeneration });
    await record({ clientId: prospect.id, serviceRoute: 'FinancialStatementAudit', decision: 'Accepted', ...decided });
    const secondRow = await db.opportunity.findUniqueOrThrow({ where: { id: second.requestId } });
    await record({ clientId: prospect.id, opportunityId: second.requestId, serviceRoute: 'InternalAudit', decision: 'Accepted',
      opportunityBasisSha256: opportunityBasisSha256(secondRow, prospectRow), ...decided });
    assert.deepEqual(await standing(), {
      [harbor.requestId]: ['CLIENT_ACCEPTANCE', 'PENDING_ACCEPTANCE', false],
      [second.requestId]: ['CONTINUANCE', 'ACCEPTED', true],
      [first.requestId]: ['CONTINUANCE', 'CONTINUANCE_REQUIRED', false],
    });
    await record({ clientId: harborClient, opportunityId: harbor.requestId, serviceRoute: 'AgreedUponProcedures', decision: 'Declined',
      generation: (await db.client.findUniqueOrThrow({ where: { id: harborClient } })).inputGeneration, ...decided });
    await db.client.update({ where: { id: prospect.id }, data: { inputGeneration: prospectRow.inputGeneration + 1n } });
    assert.deepEqual(await standing(), {
      [harbor.requestId]: ['CLIENT_ACCEPTANCE', 'DECLINED', false],
      [second.requestId]: ['CONTINUANCE', 'STALE_ACCEPTANCE', false],
      [first.requestId]: ['CONTINUANCE', 'CONTINUANCE_REQUIRED', false],
    });

    // Unlisted service requests and their reviews appear on the lead.
    const unlisted = await post(`leads/${gulf}/unlisted-service-requests`, {
      requestId: randomUUID(), requestedServiceName: 'Valuation', serviceSummary: 'Share valuation.', prospectiveLegalName: 'Gulf Trading WLL',
      entityScope: 'Gulf only.', periodStart: '2026-01-01', periodEnd: '2026-12-31',
    });
    assert.equal(unlisted.status, 200);
    const [request] = (await workspace(gulf)).unlistedServiceRequests;
    assert.deepEqual([request.requestedServiceName, request.status, request.submittedBy, request.decidedBy, request.periodEnd], ['Valuation', 'SUBMITTED', 'Pat Partner', null, '2026-12-31']);

    // Retained activity can carry sub-millisecond timestamps and exact ties at the oldest visible row.
    const retained = await db.lead.create({ data: { firmId, legalName: 'Retained activity example', source: 'EMAIL', status: 'QUALIFIED', createdBy: fixtureUser } });
    const imported = Array.from({ length: 202 }, (_, n) => ({ id: randomUUID(), opportunity: randomUUID(),
      occurredAt: `2026-12-01T08:00:00.${n === 0 ? 123111 : n <= 2 ? 123222 : n === 102 ? 123323 : 123222 + n}Z`,
    }));
    await db.$executeRaw`
      WITH events AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(imported)}::jsonb) AS e(id uuid, opportunity uuid, "occurredAt" timestamptz)
      ), discovered AS (
        INSERT INTO "Opportunity" (id, "firmId", "leadId", "acceptanceClientId", "serviceRoute", "entityScope", "periodStart", "periodEnd", "createdAt")
        SELECT opportunity, ${firmId}::uuid, ${retained.id}::uuid, ${prospect.id}::uuid,
          'FinancialStatementAudit', 'Synthetic retained discovery', DATE '2026-01-01', DATE '2026-12-31', "occurredAt" FROM events
        RETURNING id
      )
      INSERT INTO "LeadActivity" (id, "firmId", "leadId", action, "occurredAt", "actorUserId", "toState", "opportunityId", "serviceRoute", "clientId")
      SELECT e.id, ${firmId}::uuid, ${retained.id}::uuid, 'OPPORTUNITY_CREATED', e."occurredAt", ${fixtureUser}::uuid,
        'DISCOVERY', d.id, 'FinancialStatementAudit', ${prospect.id}::uuid FROM events e JOIN discovered d ON d.id = e.opportunity`;
    imported.sort((a, b) => a.occurredAt === b.occurredAt ? (a.id < b.id ? -1 : 1) : (a.occurredAt < b.occurredAt ? -1 : 1));
    const currentHistory = await workspace(retained.id);
    const oldestVisible = currentHistory.history[0];
    const earlierHistory = await workspace(retained.id, `historyBeforeOccurredAt=${encodeURIComponent(oldestVisible.occurredAt)}&historyBeforeId=${oldestVisible.id}`);
    const eventKeys = (events: { id: string; occurredAt: string; opportunityId: string }[]) =>
      events.map(({ id, occurredAt, opportunityId }) => ({ id, occurredAt, opportunity: opportunityId }));
    assert.deepEqual(eventKeys(currentHistory.history), imported.slice(2));
    assert.deepEqual(eventKeys(earlierHistory.history), imported.slice(0, 2));
    const historyOffset = oldestVisible.occurredAt.replace('T08:', 'T11:').replace('Z', '+03:00');
    const offsetHistory = await workspace(retained.id, `historyBeforeOccurredAt=${encodeURIComponent(historyOffset)}&historyBeforeId=${oldestVisible.id}`);
    assert.deepEqual(eventKeys(offsetHistory.history), imported.slice(0, 2));
    assert.deepEqual([currentHistory.historyHasMore, earlierHistory.historyHasMore, currentHistory.hasLegacyHistoryGap], [true, false, true]);
    assert.equal(await db.leadActivity.count({ where: { firmId, leadId: retained.id } }), 202, 'reading keeps the audit trail unchanged');

    // The detail's other list has its own key and opposite UUID tie-breaker. There are three opportunity pages.
    const opportunityKeys = (items: { id: string; createdAt: string }[]) => items.map(({ id, createdAt }) => ({ id, createdAt }));
    const expectedOpportunities = imported.map(({ opportunity, occurredAt }) => ({ id: opportunity, createdAt: occurredAt }))
      .sort((a, b) => a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : (a.createdAt > b.createdAt ? -1 : 1));
    const nextOpportunities = async (last: { id: string; createdAt: string }) =>
      workspace(retained.id, `opportunityBeforeCreatedAt=${encodeURIComponent(last.createdAt)}&opportunityBeforeId=${last.id}`);
    const middle = await nextOpportunities(currentHistory.opportunities.at(-1));
    const oldest = await nextOpportunities(middle.opportunities.at(-1));
    assert.deepEqual(opportunityKeys(currentHistory.opportunities), expectedOpportunities.slice(0, 100));
    assert.deepEqual(opportunityKeys(middle.opportunities), expectedOpportunities.slice(100, 200));
    assert.deepEqual(opportunityKeys(oldest.opportunities), expectedOpportunities.slice(200));
    assert.deepEqual([currentHistory.opportunitiesHasMore, middle.opportunitiesHasMore, oldest.opportunitiesHasMore], [true, true, false]);
    assert.equal(currentHistory.opportunities[99].createdAt, middle.opportunities[0].createdAt, 'the first continuation splits an exact timestamp tie');

    // A real leap day is a valid single-day reporting period and survives refresh unchanged.
    const leapLead = await createLead({ name: 'Leap Day Services' });
    assert.equal((await post(`leads/${leapLead}/qualify`)).status, 204);
    const leap = discovery({ periodStart: '2028-02-29', periodEnd: '2028-02-29', prospectiveLegalName: 'Leap Day Services WLL' });
    const openedLeap = await open(leapLead, leap);
    assert.equal(openedLeap.status, 200, await openedLeap.clone().text());
    const leapView = await workspace(leapLead);
    assert.deepEqual(leapView.opportunities.map((o: { id: string; periodStart: string; periodEnd: string }) => [o.id, o.periodStart, o.periodEnd]),
      [[leap.requestId, '2028-02-29', '2028-02-29']]);

    // Opportunities are retained, and losing authority closes the workspace.
    await assert.rejects(db.opportunity.delete({ where: { id: first.requestId } }));
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get(`leads/${gulf}`), 403, 'scope.denied');
    await failure(await open(gulf, discovery()), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

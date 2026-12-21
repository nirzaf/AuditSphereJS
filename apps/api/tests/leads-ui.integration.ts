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
type Page = { items: Lead[]; total: number; page: number; pageSize: number; summary: { matching: number; awaitingQualification: number; qualified: number } };

test('lead workbench pages, records and qualifies firm leads with an append-only activity trail', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_leads').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-leads-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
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
      class LeadModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(LeadModule);
      return LeadModule;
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
    const page = async (query = ''): Promise<Page> => {
      const response = await get(`leads${query ? `?${query}` : ''}`);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json() as Promise<Page>;
    };

    // Without firm-wide commercial authority the workbench is closed.
    await failure(await get('leads'), 403, 'scope.denied');
    // The source answers every create refusal but an idempotency conflict with 400.
    await failure(await post('leads', { requestId: randomUUID(), name: 'Nope', source: 'Phone' }), 400, 'scope.denied');
    // A client-scoped grant is not firm-wide authority.
    const someClient = (await db.client.create({ data: { firmId, name: 'Scoped client' } })).id;
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: someClient, grantedBy: fixtureUser, reason: 'client only' } });
    await failure(await get('leads'), 403, 'scope.denied');
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });

    assert.deepEqual(await page(), { items: [], total: 0, page: 0, pageSize: 25, summary: { matching: 0, awaitingQualification: 0, qualified: 0 } });
    for (const query of ['page=-1', 'page=10001', 'page=x', 'status=OPEN', 'source=Fax', `search=${'x'.repeat(101)}`, 'owner=someone', 'owner=00000000-0000-0000-0000-000000000000']) {
      await failure(await get(`leads?${query}`), 400, 'request.invalid');
    }

    // Recording a lead: request validation, then the source's CRM rules.
    const create = async (body: Record<string, unknown>) => {
      const response = await post('leads', body);
      assert.equal(response.status, 200, await response.clone().text());
      const value = await response.json();
      assert.deepEqual(Object.keys(value), ['id']);
      return value.id as string;
    };
    await failure(await post('leads', { requestId: randomUUID(), name: 'Acme', source: 'Phone' }, false), 403, 'csrf.invalid');
    await failure(await post('leads', { requestId: '00000000-0000-0000-0000-000000000000', name: 'Acme', source: 'Phone' }), 400, 'request.invalid');
    await failure(await post('leads', { requestId: randomUUID(), name: 'A'.repeat(201), source: 'Phone' }), 400, 'request.invalid');
    await failure(await post('leads', { requestId: randomUUID(), name: 'Acme', source: 'Phone', contactEmail: `${'e'.repeat(250)}@x.qa` }), 400, 'request.invalid');
    await failure(await post('leads', { requestId: randomUUID(), name: '  ', source: 'Phone' }), 400, 'crm.invalid');
    await failure(await post('leads', { requestId: randomUUID(), name: 'Acme', source: 'Fax' }), 400, 'crm.invalid');
    await failure(await post('leads', { requestId: randomUUID(), name: 'Acme', source: 'Phone', contactEmail: 'a@@b' }), 400, 'crm.invalid');
    await failure(await post('leads', { requestId: randomUUID(), name: 'Acme', source: 'Phone', contactEmail: 'a b@c.qa' }), 400, 'crm.invalid');

    const acmeRequest = randomUUID();
    const acme = await create({ requestId: acmeRequest, name: '  Acme Trading  ', source: 'web form', contactName: ' Rana ', contactEmail: 'rana@acme.qa' });
    assert.equal(acme, acmeRequest);
    // A retry with the same intent returns the same lead; a different intent under the same request ID is a conflict.
    assert.equal(await create({ requestId: acmeRequest, name: 'Acme Trading', source: 'Web Form', contactName: 'Rana', contactEmail: 'rana@acme.qa' }), acme);
    await failure(await post('leads', { requestId: acmeRequest, name: 'Acme Trading', source: 'Phone', contactName: 'Rana', contactEmail: 'rana@acme.qa' }), 409, 'idempotency.conflict');
    // The same name with the same email (any case), or with neither email, is a duplicate.
    await failure(await post('leads', { requestId: randomUUID(), name: 'ACME TRADING', source: 'Email', contactEmail: 'RANA@acme.qa' }), 400, 'crm.duplicate');
    const acmeOther = await create({ requestId: randomUUID(), name: 'Acme Trading', source: 'Referral', contactEmail: 'ops@acme.qa' });
    const bare = await create({ requestId: randomUUID(), name: 'Bare Co', source: 'In-person' });
    await failure(await post('leads', { requestId: randomUUID(), name: 'bare co', source: 'Phone' }), 400, 'crm.duplicate');

    const listed = await page();
    assert.equal(listed.total, 3);
    assert.deepEqual(listed.summary, { matching: 3, awaitingQualification: 3, qualified: 0 });
    const first = listed.items.find(item => item.id === acme)!;
    assert.deepEqual({ ...first, createdAt: undefined }, {
      id: acme, name: 'Acme Trading', source: 'Web Form', primaryContactName: 'Rana', primaryContactEmail: 'rana@acme.qa', status: 'NEW',
      createdAt: undefined, lifecycleStage: 'LEAD_INGESTION', ownerUserId: fixtureUser, ownerName: 'Pat Partner', ownerState: 'ACTIVE',
    });
    assert.deepEqual(listed.items.map(item => item.id), [bare, acmeOther, acme], 'newest first');
    assert.equal((await db.lead.findUnique({ where: { id: acme } }))!.source, 'WEB', 'stored as the v1 channel code');
    const created = await db.leadActivity.findMany({ where: { leadId: acme } });
    assert.deepEqual(created.map(a => ({ action: a.action, toState: a.toState, sourceChannel: a.sourceChannel, ownerUserId: a.ownerUserId, actor: a.actorUserId })),
      [{ action: 'LEAD_CREATED', toState: 'NEW', sourceChannel: 'Web Form', ownerUserId: fixtureUser, actor: fixtureUser }], 'one activity, despite the retry');

    // Leads recorded elsewhere: a v1 profiled lead shows as NEW, a rejected one as UNQUALIFIED; owners outside the firm are not named.
    const legacy = async (legalName: string, status: string, ownerUserId: string | null, source = 'EMAIL') =>
      (await db.lead.create({ data: { firmId, legalName, source, status, ownerUserId, createdBy: fixtureUser } })).id;
    const profiled = await legacy('Profiled LLC', 'PROFILED', colleague);
    const rejected = await legacy('Rejected LLC', 'REJECTED', retired, 'PHONE');
    const foreignOwner = await legacy('Foreign Owner LLC', 'LOST', outsider);
    const unowned = await legacy('Unowned LLC', 'PROPOSAL_ENTRY', null, 'WHATSAPP');
    await db.lead.create({ data: { firmId: otherFirm, legalName: 'Other firm lead', source: 'EMAIL', createdBy: outsider } });

    const all = await page();
    assert.equal(all.total, 7);
    assert.deepEqual(all.summary, { matching: 7, awaitingQualification: 4, qualified: 1 });
    const byId = new Map(all.items.map(item => [item.id, item]));
    assert.deepEqual([byId.get(profiled)!.status, byId.get(profiled)!.ownerName, byId.get(profiled)!.ownerState], ['NEW', 'Casey Colleague', 'ACTIVE']);
    assert.deepEqual([byId.get(rejected)!.status, byId.get(rejected)!.ownerName, byId.get(rejected)!.ownerState, byId.get(rejected)!.source], ['UNQUALIFIED', 'retired@example.test', 'DISABLED', 'Phone']);
    assert.deepEqual([byId.get(foreignOwner)!.status, byId.get(foreignOwner)!.ownerName, byId.get(foreignOwner)!.ownerState], ['LOST', null, 'MISSING']);
    assert.deepEqual([byId.get(unowned)!.status, byId.get(unowned)!.ownerName, byId.get(unowned)!.ownerState, byId.get(unowned)!.source], ['QUALIFIED', null, 'UNASSIGNED', 'WhatsApp']);

    // Filters narrow both the rows and the counts.
    assert.deepEqual((await page('status=NEW')).items.map(i => i.id).sort(), [acme, acmeOther, bare, profiled].sort());
    assert.deepEqual((await page('status=NEW')).summary, { matching: 4, awaitingQualification: 4, qualified: 0 });
    assert.deepEqual((await page('source=WhatsApp')).items.map(i => i.id), [unowned]);
    assert.deepEqual((await page('owner=unassigned')).items.map(i => i.id), [unowned]);
    assert.deepEqual((await page(`owner=${colleague.toUpperCase()}`)).items.map(i => i.id), [profiled]);
    assert.equal((await page('owner=me')).total, 3);
    assert.deepEqual((await page('search=acme')).items.map(i => i.id), [acmeOther, acme]);
    assert.deepEqual(await page('page=1'), { items: [], total: 7, page: 1, pageSize: 25, summary: { matching: 7, awaitingQualification: 4, qualified: 1 } });

    // Qualification: a new or profiled lead becomes QUALIFIED; repeating it is harmless; other states are protected.
    assert.equal((await post(`leads/${acme}/qualify`, undefined, false)).status, 403);
    assert.equal((await post(`leads/${acme}/qualify`)).status, 204);
    assert.equal((await post(`leads/${acme}/qualify`)).status, 204);
    assert.equal((await post(`leads/${profiled}/qualify`)).status, 204);
    assert.equal((await post(`leads/${unowned}/qualify`)).status, 204, 'a lead already in proposal entry is already qualified');
    await failure(await post(`leads/${rejected}/qualify`), 400, 'protected-state.denied');
    await failure(await post(`leads/${foreignOwner}/qualify`), 400, 'protected-state.denied');
    await failure(await post(`leads/${randomUUID()}/qualify`), 403, 'scope.denied');
    assert.equal((await post('leads/not-a-guid/qualify')).status, 404);
    const otherFirmLead = (await db.lead.findFirst({ where: { firmId: otherFirm } }))!.id;
    await failure(await post(`leads/${otherFirmLead}/qualify`), 403, 'scope.denied');
    assert.deepEqual((await page()).summary, { matching: 7, awaitingQualification: 2, qualified: 3 });
    const qualified = await db.leadActivity.findMany({ where: { leadId: acme }, orderBy: { occurredAt: 'asc' } });
    assert.deepEqual(qualified.map(a => [a.action, a.fromState, a.toState]), [['LEAD_CREATED', null, 'NEW'], ['LEAD_QUALIFIED', 'NEW', 'QUALIFIED']]);
    assert.equal((await db.leadActivity.findMany({ where: { leadId: profiled } })).length, 1);

    // Qualification and discovery are not proposal evidence. The workbench changes only when the lead has a retained proposal.
    const periodStart = new Date('2026-01-01T00:00:00Z'), periodEnd = new Date('2026-12-31T00:00:00Z');
    const discovery = (leadId: string) => db.opportunity.create({ data: {
      id: randomUUID(), firmId, leadId, serviceRoute: 'FinancialStatementAudit', entityScope: 'One synthetic entity', periodStart, periodEnd,
    } });
    const proposedOpportunity = await discovery(acme);
    await discovery(acme);
    const stage = async (id: string) => (await page()).items.find(item => item.id === id)?.lifecycleStage;
    assert.equal(await stage(acme), 'LEAD_INGESTION');
    assert.equal(await stage(unowned), 'LEAD_INGESTION', 'a legacy proposal-entry status is not retained proposal evidence');
    const proposal = await db.opportunityProposal.create({ data: {
      id: randomUUID(), firmId, opportunityId: proposedOpportunity.id, revision: 1n, status: 'DRAFT', serviceProfileId: 'standard',
      scope: 'One synthetic entity', exclusions: '', deliverables: 'Draft audit proposal', dependencies: '', fee: '1000', currency: 'QAR',
      periodStart, periodEnd, createdAt: new Date(), preparedByUserId: fixtureUser,
    } });
    const commercialRows = await page('search=acme');
    assert.deepEqual(commercialRows.items.map(item => [item.id, item.status, item.lifecycleStage]), [
      [acmeOther, 'NEW', 'LEAD_INGESTION'], [acme, 'QUALIFIED', 'PROPOSAL_OR_LATER'],
    ]);
    assert.equal(await stage(unowned), 'LEAD_INGESTION');
    assert.equal((await db.opportunityProposal.findUniqueOrThrow({ where: { id: proposal.id } })).status, 'DRAFT');
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: proposedOpportunity.id } })).stage, 'DISCOVERY');
    assert.equal(await db.leadActivity.count({ where: { firmId, leadId: acme } }), 2, 'displaying a stage does not write workflow history');

    // The activity trail cannot be changed or erased.
    await assert.rejects(db.leadActivity.updateMany({ where: { leadId: acme }, data: { toState: 'LOST' } }));
    await assert.rejects(db.leadActivity.deleteMany({ where: { leadId: acme } }));
    await assert.rejects(db.leadActivity.create({ data: { firmId, leadId: acme, action: 'LEAD_INVENTED', actorUserId: fixtureUser } }));
    await assert.rejects(db.leadActivity.create({ data: { firmId: otherFirm, leadId: acme, action: 'LEAD_QUALIFIED', actorUserId: fixtureUser } }), 'an activity stays in its lead\'s firm');

    // Losing firm-wide authority closes the workbench again.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', clientId: null }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get('leads'), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

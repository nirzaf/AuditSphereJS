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

test('the opportunity pipeline counts, totals and pages each stage from one filtered cohort', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_pipeline').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-pipeline-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Pipeline firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const colleague = randomUUID(), retired = randomUUID(), outsider = randomUUID();
    await db.user.create({ data: { id: colleague, email: 'colleague@example.test', displayName: 'Casey Colleague', role: 'PREPARER' } });
    await db.user.create({ data: { id: retired, email: 'retired@example.test', displayName: 'Rory Retired', role: 'PREPARER', active: false } });
    await db.user.create({ data: { id: outsider, email: 'outsider@example.test', displayName: 'Other Firm Staff', role: 'PREPARER' } });
    for (const [userId, firm] of [[colleague, firmId], [retired, firmId], [outsider, otherFirm]] as const) {
      await db.roleGrant.create({ data: { userId, capability: 'PRACTICE_READ', firmId: firm, grantedBy: fixtureUser, reason: 'staff' } });
    }

    app = await NestFactory.create((() => {
      class PipelineModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(PipelineModule);
      return PipelineModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (query = '') => fetch(`${origin}/api/ui/pipeline${query ? `?${query}` : ''}`, { headers: { cookie } });
    const failure = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal((await response.json()).code, code);
    };
    const board = async (query = '') => {
      const response = await get(query);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };

    // Without a firm-wide commercial grant the board is refused, before anything is read.
    await failure(await get(), 403, 'scope.denied');
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });

    const empty = await board();
    assert.deepEqual(empty, {
      stages: ['DISCOVERY', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST'].map(stage => ({ stage, count: 0, totals: [], unavailableCurrencyCount: 0, items: [], hasMore: false })),
      pageSize: 10, clients: [], clientsHaveMore: false,
    });

    // Leads, clients and opportunities across stages, owners, services and currencies.
    const lead = async (legalName: string, firm = firmId) => (await db.lead.create({ data: { firmId: firm, legalName, source: 'PHONE', status: 'PROFILED', createdBy: fixtureUser } })).id;
    const gulfLead = await lead('Gulf Trading'), doha = await lead('Doha Logistics'), foreign = await lead('Foreign Lead', otherFirm);
    const gulf = (await db.client.create({ data: { firmId, name: 'Gulf Trading WLL', legalName: 'Gulf Trading WLL' } })).id;
    const branded = (await db.client.create({ data: { firmId, name: 'DL Holdings', legalName: 'Doha Logistics Holdings', commercialName: 'Al Bidda Logistics' } })).id;
    const converted = (await db.client.create({ data: { firmId, name: 'Converted Co', legalName: 'Converted Company WLL' } })).id;
    const foreignClient = (await db.client.create({ data: { firmId: otherFirm, name: 'Foreign Client' } })).id;
    let clock = Date.parse('2026-12-01T08:00:00.000Z');
    const opportunity = async (data: Record<string, unknown>) => {
      clock += 60_000;
      const row = await db.opportunity.create({ data: {
        id: randomUUID(), firmId, leadId: gulfLead, acceptanceClientId: gulf, serviceRoute: 'FinancialStatementAudit', entityScope: 'Audit of the financial statements.',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), ownerUserId: fixtureUser, stage: 'DISCOVERY', createdAt: new Date(clock), ...data,
      } });
      return row;
    };
    // Twelve discovery items, so the column pages; one is unpriced and two share a creation instant.
    const discovery: Awaited<ReturnType<typeof opportunity>>[] = [];
    for (let i = 0; i < 11; i++) discovery.push(await opportunity({ expectedFee: '1000.50', currency: 'QAR' }));
    discovery.push(await opportunity({ expectedFee: null, currency: null, ownerUserId: null, nextAction: 'Call the finance director' }));
    const twin = await opportunity({ createdAt: discovery[11].createdAt, expectedFee: '20', currency: 'USD', ownerUserId: colleague });
    const proposal = await opportunity({ stage: 'PROPOSAL', leadId: doha, acceptanceClientId: branded, serviceRoute: 'InternalAudit', expectedFee: '25000', currency: 'QAR', probability: '62.5', ownerUserId: retired });
    const negotiation = await opportunity({ stage: 'NEGOTIATION', expectedFee: '3000', currency: 'EUR', ownerUserId: outsider });
    const won = await opportunity({ stage: 'WON', acceptanceClientId: null, practiceClientId: converted, expectedFee: '999999.999999', currency: 'USD' });
    const lost = await opportunity({ stage: 'LOST', ownerUserId: colleague, expectedFee: '1', currency: 'AED' });
    await db.opportunity.create({ data: {
      id: randomUUID(), firmId: otherFirm, leadId: foreign, acceptanceClientId: foreignClient, serviceRoute: 'FinancialStatementAudit', entityScope: 'Other firm.',
      periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), stage: 'DISCOVERY', expectedFee: '5', currency: 'QAR',
    } });
    const draft = (revision: number, status: string, id = randomUUID()) => db.opportunityProposal.create({ data: {
      id, firmId, opportunityId: proposal.id, revision, status, serviceProfileId: 'internal-audit', scope: 'Scope', exclusions: '', deliverables: 'Report',
      dependencies: '', fee: '25000', currency: 'QAR', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), createdAt: new Date(clock + revision),
    } });
    await draft(1, 'SUPERSEDED');
    const latest = await draft(2, 'DRAFT');

    const full = await board();
    assert.deepEqual(full.stages.map((s: { stage: string; count: number; totals: unknown; unavailableCurrencyCount: number; hasMore: boolean; items: unknown[] }) =>
      [s.stage, s.count, s.totals, s.unavailableCurrencyCount, s.hasMore, s.items.length]), [
      ['DISCOVERY', 13, [{ currency: 'QAR', count: 11, expectedFee: '11005.500000' }, { currency: 'USD', count: 1, expectedFee: '20.000000' }], 1, true, 10],
      ['PROPOSAL', 1, [{ currency: 'QAR', count: 1, expectedFee: '25000.000000' }], 0, false, 1],
      ['NEGOTIATION', 1, [{ currency: 'EUR', count: 1, expectedFee: '3000.000000' }], 0, false, 1],
      ['WON', 1, [{ currency: 'USD', count: 1, expectedFee: '999999.999999' }], 0, false, 1],
      ['LOST', 1, [{ currency: 'AED', count: 1, expectedFee: '1.000000' }], 0, false, 1],
    ]);
    // Client options name the commercial name first, in name order, and only this firm's clients.
    assert.deepEqual([full.clients, full.clientsHaveMore], [[
      { id: branded, name: 'Al Bidda Logistics' }, { id: converted, name: 'Converted Company WLL' }, { id: gulf, name: 'Gulf Trading WLL' },
    ], false]);
    // Newest first; the twin shares its creation instant and is ordered by id.
    const newest = [...discovery, twin].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : 1));
    assert.deepEqual(full.stages[0].items.map((c: { id: string }) => c.id), newest.slice(0, 10).map(o => o.id));
    const unpriced = full.stages[0].items.find((c: { id: string }) => c.id === discovery[11].id);
    assert.deepEqual(unpriced, {
      id: discovery[11].id, leadId: gulfLead, leadName: 'Gulf Trading', clientId: gulf, clientName: 'Gulf Trading WLL', serviceRoute: 'FinancialStatementAudit',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', expectedFee: null, currency: null, probability: null, ownerUserId: null, ownerName: null,
      ownerState: 'UNASSIGNED', nextAction: 'Call the finance director', createdAt: discovery[11].createdAt.toISOString(), proposalId: null, proposalRevision: null,
      proposalStatus: null, proposalRevisions: 0, acceptanceProcess: 'CLIENT_ACCEPTANCE', acceptanceStatus: 'PENDING_ACCEPTANCE', canPrepareCommercial: false,
    });
    assert.equal(full.stages[0].items.find((c: { id: string }) => c.id === twin.id).ownerName, 'Casey Colleague');
    assert.deepEqual(full.stages[1].items[0], {
      id: proposal.id, leadId: doha, leadName: 'Doha Logistics', clientId: branded, clientName: 'Al Bidda Logistics', serviceRoute: 'InternalAudit',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', expectedFee: '25000.000000', currency: 'QAR', probability: '62.500000', ownerUserId: retired,
      ownerName: 'Rory Retired', ownerState: 'DISABLED', nextAction: null, createdAt: proposal.createdAt.toISOString(), proposalId: latest.id, proposalRevision: '2',
      proposalStatus: 'DRAFT', proposalRevisions: 2, acceptanceProcess: 'CLIENT_ACCEPTANCE', acceptanceStatus: 'PENDING_ACCEPTANCE', canPrepareCommercial: false,
    });
    // Another firm's user is never named; the converted client stands in for the prospect.
    assert.deepEqual([full.stages[2].items[0].ownerState, full.stages[2].items[0].ownerName], ['MISSING', null]);
    assert.deepEqual([full.stages[3].items[0].clientId, full.stages[3].items[0].clientName, full.stages[3].items[0].ownerState], [converted, 'Converted Company WLL', 'ACTIVE']);
    assert.equal(full.stages[4].items[0].id, lost.id);

    // A continuation returns only that stage's next page, without repeating a card.
    const last = full.stages[0].items[9];
    const next = await board(`stage=DISCOVERY&beforeCreatedAt=${encodeURIComponent(last.createdAt)}&beforeId=${last.id}`);
    assert.deepEqual(next.stages.map((s: { stage: string }) => s.stage), ['DISCOVERY']);
    assert.deepEqual([next.stages[0].count, next.stages[0].hasMore], [13, false]);
    assert.deepEqual(next.stages[0].items.map((c: { id: string }) => c.id), newest.slice(10).map(o => o.id));
    // A continuation that no longer belongs to the filtered stage is refused.
    await failure(await get(`stage=PROPOSAL&beforeCreatedAt=${encodeURIComponent(last.createdAt)}&beforeId=${last.id}`), 400, 'request.invalid');
    await failure(await get(`owner=unassigned&stage=DISCOVERY&beforeCreatedAt=${encodeURIComponent(last.createdAt)}&beforeId=${last.id}`), 400, 'request.invalid');

    // Filters narrow the cohort; none grants access.
    const mine = await board('owner=me');
    assert.deepEqual(mine.stages.map((s: { count: number }) => s.count), [11, 0, 0, 1, 0]);
    const unassigned = await board('owner=unassigned');
    assert.deepEqual([unassigned.stages.map((s: { count: number }) => s.count), unassigned.stages[0].unavailableCurrencyCount], [[1, 0, 0, 0, 0], 1]);
    assert.deepEqual((await board(`owner=${colleague.toUpperCase()}`)).stages.map((s: { count: number }) => s.count), [1, 0, 0, 0, 1]);
    const internal = await board('service=%20InternalAudit%20');
    assert.deepEqual([internal.stages.map((s: { count: number }) => s.count), internal.clients], [[0, 1, 0, 0, 0], [{ id: branded, name: 'Al Bidda Logistics' }]]);
    const usd = await board('currency=usd');
    assert.deepEqual([usd.stages.map((s: { count: number }) => s.count), usd.clients.map((c: { id: string }) => c.id)], [[1, 0, 0, 1, 0], [converted, gulf]]);
    // The client filter keeps the options of the other filters, so another client can still be picked.
    const byClient = await board(`clientId=${converted}`);
    assert.deepEqual([byClient.stages.map((s: { count: number }) => s.count), byClient.clients.length], [[0, 0, 0, 1, 0], 3]);
    assert.deepEqual((await board(`clientId=${foreignClient}`)).stages.map((s: { count: number }) => s.count), [0, 0, 0, 0, 0]);
    assert.deepEqual((await board('owner=&service=%20&currency=')).stages.map((s: { count: number }) => s.count), [13, 1, 1, 1, 1]);

    for (const bad of ['owner=someone', 'owner=00000000-0000-0000-0000-000000000000', `service=${'s'.repeat(101)}`, 'currency=QA', 'currency=Q1R', 'currency=QARS',
      'clientId=00000000-0000-0000-0000-000000000000', 'clientId=not-a-guid', 'owner=me&owner=unassigned', 'stage=DISCOVERY',
      `stage=DISCOVERY&beforeCreatedAt=${encodeURIComponent(last.createdAt)}`, `beforeCreatedAt=${encodeURIComponent(last.createdAt)}&beforeId=${last.id}`,
      `stage=OPEN&beforeCreatedAt=${encodeURIComponent(last.createdAt)}&beforeId=${last.id}`, `stage=DISCOVERY&beforeCreatedAt=yesterday&beforeId=${last.id}`,
      `stage=DISCOVERY&beforeCreatedAt=${encodeURIComponent(last.createdAt)}&beforeId=00000000-0000-0000-0000-000000000000`]) {
      await failure(await get(bad), 400, 'request.invalid');
    }

    // The board reads only; it never moves a stage.
    assert.deepEqual((await db.opportunity.findMany({ where: { firmId }, select: { stage: true } })).map(o => o.stage).sort(),
      [...Array(13).fill('DISCOVERY'), 'LOST', 'NEGOTIATION', 'PROPOSAL', 'WON'].sort());
    assert.equal(won.stage, 'WON');
    assert.equal(negotiation.stage, 'NEGOTIATION');

    // Imported timestamps retain PostgreSQL's six digits. Two opportunities tie exactly at the page boundary.
    const preciseLead = await lead('Precise timestamp pipeline');
    const preciseClient = (await db.client.create({ data: { firmId, name: 'Precise timestamp company' } })).id;
    const fractions = ['123999', '123998', '123997', '123996', '123995', '123994', '123993', '123992', '123991', '123456', '123456', '123111'];
    const precise = [];
    for (const fraction of fractions) {
      const id = randomUUID();
      const instant = `2026-12-03T08:00:00.${fraction}Z`;
      await db.$executeRaw`
        INSERT INTO "Opportunity" (id, "firmId", "leadId", "acceptanceClientId", "serviceRoute", "entityScope", "periodStart", "periodEnd", "createdAt")
        VALUES (${id}::uuid, ${firmId}::uuid, ${preciseLead}::uuid, ${preciseClient}::uuid, 'FinancialStatementAudit',
          'One synthetic entity', DATE '2026-01-01', DATE '2026-12-31', ${instant}::timestamptz)`;
      precise.push({ id, createdAt: instant });
    }
    precise.sort((a, b) => a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : (a.createdAt > b.createdAt ? -1 : 1));
    const firstPrecise = (await board(`clientId=${preciseClient}`)).stages[0];
    const anchor = firstPrecise.items[9];
    const preciseNext = (await board(`clientId=${preciseClient}&stage=DISCOVERY&beforeCreatedAt=${encodeURIComponent(anchor.createdAt)}&beforeId=${anchor.id}`)).stages[0];
    const keys = (rows: { id: string; createdAt: string }[]) => rows.map(({ id, createdAt }) => ({ id, createdAt }));
    assert.deepEqual(keys(firstPrecise.items), precise.slice(0, 10));
    assert.deepEqual(keys(preciseNext.items), precise.slice(10));
    assert.deepEqual([firstPrecise.hasMore, preciseNext.count, preciseNext.hasMore], [true, 12, false]);
    const offsetAnchor = anchor.createdAt.replace('T08:', 'T11:').replace('Z', '+03:00');
    const offsetNext = (await board(`clientId=${preciseClient}&stage=DISCOVERY&beforeCreatedAt=${encodeURIComponent(offsetAnchor)}&beforeId=${anchor.id}`)).stages[0];
    assert.deepEqual(keys(offsetNext.items), precise.slice(10), 'the same instant with an offset keeps all digits');
    await failure(await get(`clientId=${preciseClient}&stage=DISCOVERY&beforeCreatedAt=${encodeURIComponent(anchor.createdAt.replace('123456', '123455'))}&beforeId=${anchor.id}`), 400, 'request.invalid');

    // A revoked grant closes the board again.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get(), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

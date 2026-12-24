import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('engagement creation previews, creates one blocked draft and recovers its receipt', { timeout: process.env['RUN_PROGRESS_BROWSER'] === '1' ? 240_000 : 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_creation').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-creation-token', AUTH_PROVIDER: 'development', WORKFLOW_EXPERIENCE_ENABLED: 'true' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, PortfolioUiController, WorkflowTasksUiController, opportunityBasisSha256, updateClientProfile } = await import('@auditsphere/server');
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
      class CreationModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, PortfolioUiController, WorkflowTasksUiController], providers: [StaffSessionGuard] })(CreationModule);
      return CreationModule;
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
    // The client page advertises creation and the client's generation.
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client read' } });
    const page = await (await get(`${origin}/api/ui/clients/${alpha}`)).json();
    assert.equal(page.canCreateEngagement, true);
    assert.equal(page.safetyGeneration, '1');
    const lifecycle = (id: string) => `${origin}/api/ui/engagements/${id}/lifecycle`;
    const early = await get(lifecycle(alpha2025));
    assert.equal(early.status, 200, await early.clone().text());
    assert.equal(early.headers.get('cache-control'), 'no-store');
    const earlyReport = await early.json();
    assert.deepEqual([earlyReport.engagementId, earlyReport.clientId, earlyReport.clientName, earlyReport.serviceRoute],
      [alpha2025, alpha, 'Alpha Trading', 'StatutoryAudit']);
    assert.deepEqual([earlyReport.summary.canonicalStage, earlyReport.summary.stageIndex, earlyReport.summary.isArchived,
      earlyReport.summary.blockedReasons, earlyReport.summary.deepLink],
      ['LEAD_INGESTION', 1, false, ['Some engagement readiness details are restricted to firm-wide management.'], '']);
    assert.equal((await get(lifecycle(betaAudit))).status, 403);
    assert.equal((await get(lifecycle(randomUUID()))).status, 403);
    assert.equal((await get(lifecycle('not-an-id'))).status, 404);
    {
      const progressClient = (await db.client.create({ data: { firmId, name: 'Progress client' } })).id;
      const progressId = await existing(progressClient, 'FinancialStatementAudit', '2025-01-01', '2025-12-31');
      const advisoryId = await existing(progressClient, 'TaxAdvisory', '2025-01-01', '2025-12-31');
      const foreignId = (await db.engagement.create({ data: {
        firmId: otherFirm, clientId: foreign, name: 'Excluded firm audit', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
        periodStart: new Date('2025-01-01'), periodEnd: new Date('2025-12-31'),
      } })).id;
      const progressUrl = (id: string) => `${origin}/api/ui/engagements/${id}/progress`;
      const workflowUrl = `${origin}/api/ui/engagements/${progressId}/workflow/tasks`;
      const scopeGrant = (capability: string) => db.roleGrant.create({ data: {
        userId: fixtureUser, capability, firmId, clientId: progressClient, grantedBy: fixtureUser, reason: 'progress authority test',
      } });
      const refuseProgress = async (id: string, status: number, code: string) => {
        const response = await get(progressUrl(id));
        assert.equal(response.status, status, await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const refusal = await response.json();
        assert.equal(refusal.code, code);
        assert.ok(!('steps' in refusal), 'refusal never returns partial progress');
      };
      const readProgress = async () => {
        const response = await get(progressUrl(progressId));
        assert.equal(response.status, 200, await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
      };
      const taskCommand = async (suffix: string, payload: unknown) => {
        const response = await post(workflowUrl + suffix, payload);
        assert.equal(response.status, 200, await response.clone().text());
        return (await response.json()).value;
      };
      const readGrant = await scopeGrant('ENGAGEMENT_READ');
      await refuseProgress(progressId, 403, 'scope.denied');
      const workGrant = await scopeGrant('FIELDWORK_WRITE');
      await scopeGrant('REVIEW_RESOLVE');
      await refuseProgress(betaAudit, 403, 'scope.denied');
      await refuseProgress(foreignId, 403, 'scope.denied');
      // A service without audit stages shows its task plan. No audit stage and no percentage is invented for it.
      const advisory = await (await get(progressUrl(advisoryId))).json();
      assert.deepEqual([advisory.engagementId, advisory.serviceRoute, advisory.lifecycleRoute, advisory.stageIndex, advisory.canonicalStage, advisory.phase,
        advisory.percentComplete, advisory.gateOpen, advisory.gates],
      [advisoryId, 'TaxAdvisory', false, null, null, 'No task plan adopted', null, true, ['The engagement is still open.']]);

      const restrictedGates = ['Some engagement readiness details are restricted to firm-wide management.'];
      const empty = await readProgress();
      assert.deepEqual([empty.engagementId, empty.clientId, empty.serviceRoute, empty.lifecycleRoute, empty.stageIndex, empty.canonicalStage,
        empty.phase, empty.gateOpen, empty.gates, empty.percentComplete, empty.applicableRequired, empty.steps],
      [progressId, progressClient, 'FinancialStatementAudit', true, 1, 'LEAD_INGESTION', 'Client onboarding',
        true, restrictedGates, null, 0, []]);
      assert.deepEqual([empty.nextAction, empty.nextActionLink], [restrictedGates[0], `/app/engagements/${progressId}`]);

      const title = 'Verify signed commercial scope';
      const taskId = await taskCommand('', { title, phase: 'AUDIT_FIELDWORK', ordinal: 10, idempotencyKey: randomUUID() });
      const open = await readProgress();
      assert.deepEqual([open.percentComplete, open.applicableRequired, open.completedRequired, open.pendingRequired, open.blockedRequired,
        open.steps[0].taskId, open.steps[0].state, open.nextActionLink],
      [0, 1, 0, 1, 0, taskId, 'PENDING', `/app/work?engagementId=${progressId}&taskId=${taskId}`]);
      assert.equal(await taskCommand(`/${taskId}/suspend`, { reason: 'Waiting for clarification', expectedRevision: 1 }), true);
      const held = await readProgress();
      assert.deepEqual([held.percentComplete, held.pendingRequired, held.blockedRequired, held.steps[0].state, held.nextAction, held.nextActionLink],
        [0, 0, 1, 'BLOCKED', 'Review the hold with a Manager, Partner or Administrator: ' + title, null]);
      assert.equal(await taskCommand(`/${taskId}/resume`, { reason: 'Clarification received', expectedRevision: 2 }), true);
      assert.equal(await taskCommand(`/${taskId}/complete`, { expectedRevision: 3 }), true);

      const browseProgress = async (clientId?: string, grouped = false) => {
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
            env: { ...process.env, PROGRESS_FIXTURE_ORIGIN: origin, PROGRESS_FIXTURE_ID: progressId, PROGRESS_CLIENT_ID: clientId ?? '',
              PROGRESS_GROUPED: grouped ? '1' : '' }, stdio: 'inherit',
          });
          child.once('error', reject);
          child.once('exit', code => code === 0 ? done() : reject(new Error('Progress browser verification failed')));
        });
      };
      if (process.env['RUN_PROGRESS_BROWSER'] === '1') await browseProgress();

      // Legacy time tasks have no workflow binding. An unrelated new task must not affect the total.
      const timeId = randomUUID();
      const timeTask = { firmId, clientId: progressClient, engagementId: progressId, title: 'Review time notes',
        status: 'OPEN', phase: 'UNASSIGNED', createdAt: new Date() };
      await db.workTask.createMany({ data: [
        { ...timeTask, id: timeId },
        { ...timeTask, id: randomUUID(), clientId: beta, engagementId: betaAudit, title: 'Excluded other-client task' },
        { ...timeTask, id: randomUUID(), firmId: otherFirm, clientId: foreign, engagementId: foreignId, title: 'Excluded other-firm task' },
      ] });
      const withTime = await readProgress();
      assert.deepEqual([withTime.applicableRequired, withTime.completedRequired, withTime.pendingRequired, withTime.percentComplete,
        withTime.steps.map((step: { taskId: string }) => step.taskId), withTime.nextActionLink],
        [2, 1, 1, 50, [taskId, timeId], `/app/practice/time?taskId=${timeId}`]);
      await db.workTask.update({ where: { id: timeId }, data: { status: 'COMPLETED', completedAt: new Date() } });
      const complete = await readProgress();
      assert.deepEqual([complete.percentComplete, complete.applicableRequired, complete.completedRequired, complete.pendingRequired,
        complete.gateOpen, complete.gates], [99, 2, 2, 0, true, restrictedGates]);

      const clientProgress = `${origin}/api/ui/clients/${progressClient}/progress`;
      const portfolioProgress = `${origin}/api/ui/portfolio/progress`;
      const listRefused = async (url: string, status: number, code: string) => {
        const response = await get(url);
        assert.equal(response.status, status, await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const body = await response.json();
        assert.equal(body.code, code);
        assert.ok(!('total' in body) && !('items' in body), 'a refused page discloses no counts or summaries');
      };
      const listView = async (url: string) => {
        const response = await get(url);
        assert.equal(response.status, 200, await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
      };
      for (const url of [clientProgress, portfolioProgress]) {
        // The advisory engagement neither hides the audit nor gets an audit stage.
        const list = await listView(url);
        assert.deepEqual([list.total, list.items.map((item: { engagementId: string; lifecycleRoute: boolean }) => [item.engagementId, item.lifecycleRoute]).sort()],
          [2, [[progressId, true], [advisoryId, false]].sort()]);
        assert.deepEqual((await listView(url + '?page=1')).items, []);
      }
      await db.roleGrant.update({ where: { id: readGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await refuseProgress(progressId, 403, 'scope.denied');
      await scopeGrant('ENGAGEMENT_READ');
      assert.equal((await readProgress()).percentComplete, 99);
      await db.roleGrant.update({ where: { id: workGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await refuseProgress(progressId, 403, 'scope.denied');

      const grantWorkFor = (clientId: string, engagementId: string) => db.roleGrant.create({ data: {
        userId: fixtureUser, capability: 'FIELDWORK_WRITE', firmId, clientId, engagementId,
        grantedBy: fixtureUser, reason: 'progress list exact audit work',
      } });
      const exactWork = await grantWorkFor(progressClient, progressId);
      for (const [url, pageSize] of [[clientProgress, 50], [portfolioProgress, 10]] as const) {
        const page = await listView(url);
        assert.equal(typeof page.items[0]?.evaluatedAtUtc, 'string');
        assert.deepEqual(page, { items: [{ ...complete, steps: [], evaluatedAtUtc: page.items[0].evaluatedAtUtc }],
          total: 1, page: 0, pageSize });
        assert.deepEqual(await listView(url + '?page=1'), { items: [], total: 1, page: 1, pageSize });
      }
      await listRefused(`${origin}/api/ui/clients/${foreign}/progress`, 403, 'scope.denied');
      await listRefused(clientProgress + '?page=-1', 400, 'request.invalid');
      await listRefused(portfolioProgress + '?page=10001', 400, 'request.invalid');
      await listRefused(clientProgress + '?page=abc', 400, 'request.invalid');

      const otherAudit = await existing(beta, 'FinancialStatementAudit', '2026-01-01', '2026-12-31');
      await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: beta,
        engagementId: otherAudit, grantedBy: fixtureUser, reason: 'progress list other client read' } });
      const otherWork = await grantWorkFor(beta, otherAudit);
      const exactClient = await listView(clientProgress);
      assert.deepEqual([exactClient.total, exactClient.items.map((item: { engagementId: string }) => item.engagementId)],
        [1, [progressId]]);
      {
        const groupedUrl = `${origin}/api/ui/portfolio/client-progress`;
        const groupedDetail = (id: string) => `${groupedUrl}/${id}/engagements`;
        const extraAuditIds: string[] = [];
        const extraWorkIds: string[] = [];
        for (const year of [2026, 2027, 2028]) {
          const id = await existing(progressClient, 'FinancialStatementAudit', `${year}-01-01`, `${year}-12-31`);
          extraAuditIds.unshift(id);
          extraWorkIds.push((await grantWorkFor(progressClient, id)).id);
        }
        const grouped = await listView(groupedUrl);
        assert.deepEqual([grouped.filter, grouped.page, grouped.pageSize, grouped.totalClients, grouped.totalVisibleEngagements,
          grouped.zeroVisibleEngagementClients, grouped.serviceOptions], [
          { search: '', clientState: 'current', service: null, periodFrom: null, periodTo: null },
          0, 10, 2, 5, 0, ['FinancialStatementAudit'],
        ]);
        assert.deepEqual(grouped.items.map((item: { clientId: string }) => item.clientId), [beta, progressClient]);
        const clientRow = grouped.items[1];
        assert.deepEqual([clientRow.clientId, clientRow.clientName, clientRow.isArchived, clientRow.visibleEngagementCount,
          clientRow.canOpenClient, clientRow.hasMoreEngagements], [progressClient, 'Progress client', false, 4, true, true]);
        assert.deepEqual(clientRow.engagementPreview.map((item: { engagementId: string }) => item.engagementId), extraAuditIds);
        for (const preview of clientRow.engagementPreview) {
          assert.equal(preview.clientId, progressClient);
          assert.deepEqual(preview.steps, []);
          assert.deepEqual(preview.gates, restrictedGates);
        }

        const detail = await listView(groupedDetail(progressClient));
        assert.deepEqual([detail.clientId, detail.page, detail.pageSize, detail.totalVisibleEngagements], [progressClient, 0, 10, 4]);
        assert.deepEqual(detail.items.map((item: { engagementId: string }) => item.engagementId), [...extraAuditIds, progressId]);
        assert.deepEqual(detail.items[3], { ...complete, steps: [], evaluatedAtUtc: detail.items[3].evaluatedAtUtc });
        const pageTwo = await listView(groupedDetail(progressClient) + '?page=1');
        assert.deepEqual([pageTwo.page, pageTwo.pageSize, pageTwo.totalVisibleEngagements, pageTwo.items], [1, 10, 4, []]);

        const query = '?search=%20pRoGrEsS%20&service=FinancialStatementAudit&periodFrom=2026-12-31&periodTo=2027-01-01&pageSize=10';
        const expectedFilter = { search: 'pRoGrEsS', clientState: 'current', service: 'FinancialStatementAudit',
          periodFrom: '2026-12-31', periodTo: '2027-01-01' };
        const filtered = await listView(groupedUrl + query);
        assert.deepEqual([filtered.filter, filtered.totalClients, filtered.totalVisibleEngagements, filtered.zeroVisibleEngagementClients,
          filtered.items[0]?.visibleEngagementCount, filtered.items[0]?.hasMoreEngagements],
          [expectedFilter, 1, 2, null, 2, false]);
        assert.deepEqual(filtered.items[0].engagementPreview.map((item: { engagementId: string }) => item.engagementId), extraAuditIds.slice(1));
        const detailFilteredOut = await listView(groupedDetail(beta) + query);
        assert.deepEqual([detailFilteredOut.clientId, detailFilteredOut.filter, detailFilteredOut.totalVisibleEngagements, detailFilteredOut.items],
          [beta, expectedFilter, 0, []]);
        const archivedOnly = await listView(groupedUrl + '?clientState=archived');
        assert.deepEqual([archivedOnly.totalClients, archivedOnly.totalVisibleEngagements, archivedOnly.items], [0, 0, []]);

        // Retained years can have only one endpoint. Neither incomplete period
        // establishes overlap, even against a filter using only the known end.
        const incompleteWorkIds: string[] = [];
        for (const [periodStart, periodEnd] of [[null, new Date('2027-12-31')], [new Date('2026-01-01'), null]] as const) {
          const { id } = await db.engagement.create({ data: { firmId, clientId: progressClient, name: 'Imported audit period',
            serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart, periodEnd } });
          await db.membership.create({ data: { userId: fixtureUser, firmId, clientId: progressClient, engagementId: id, role: 'APPROVER' } });
          incompleteWorkIds.push((await grantWorkFor(progressClient, id)).id);
        }
        for (const [filter, expectedIds] of [
          ['periodFrom=2027-01-01', extraAuditIds.slice(0, 2)],
          ['periodTo=2026-12-31', [extraAuditIds[2]!, progressId]],
        ] as const) {
          const filterQuery = '?search=progress&' + filter;
          const [list, drilldown] = await Promise.all([listView(groupedUrl + filterQuery), listView(groupedDetail(progressClient) + filterQuery)]);
          assert.deepEqual([list.totalClients, list.totalVisibleEngagements, list.zeroVisibleEngagementClients,
            list.items[0]?.engagementPreview.map((entry: { engagementId: string }) => entry.engagementId)],
          [1, 2, null, expectedIds]);
          assert.deepEqual([drilldown.totalVisibleEngagements, drilldown.items.map((entry: { engagementId: string }) => entry.engagementId)],
            [2, expectedIds]);
        }
        // Records without a complete period stay in the list and say that there is no figure for them.
        const incomplete = (await listView(groupedDetail(progressClient))).items.filter((entry: { evaluationComplete: boolean }) => !entry.evaluationComplete);
        assert.deepEqual(incomplete.map((entry: { periodStart: string; periodEnd: string; phase: string; percentComplete: number | null; gateOpen: boolean }) =>
          [entry.periodStart, entry.periodEnd, entry.phase, entry.percentComplete, entry.gateOpen]).sort(),
        [['', '2027-12-31', 'Stage unavailable', null, true], ['2026-01-01', '', 'Stage unavailable', null, true]]);
        assert.equal((await listView(groupedUrl + '?search=progress')).totalVisibleEngagements, 6);
        await db.roleGrant.updateMany({ where: { id: { in: incompleteWorkIds } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });

        await listRefused(groupedDetail(foreign), 403, 'scope.denied');
        await listRefused(groupedDetail(randomUUID()), 403, 'scope.denied');
        for (const invalid of ['?search=' + 'a'.repeat(101), '?pageSize=50', '?periodFrom=2025-02-29', '?service=TaxAdvisory', '?page=10001'])
          await listRefused(groupedUrl + invalid, 400, 'request.invalid');
        if (process.env['RUN_PROGRESS_BROWSER'] === '1') await browseProgress(progressClient, true);
        await db.roleGrant.updateMany({ where: { id: { in: extraWorkIds } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      }
      const bothClients = await listView(portfolioProgress);
      assert.deepEqual([bothClients.total, bothClients.items.map((item: { engagementId: string }) => item.engagementId)],
        [2, [otherAudit, progressId]], 'latest period ends sort first across the authorized portfolio');
      if (process.env['RUN_PROGRESS_BROWSER'] === '1') await browseProgress(progressClient);
      await db.roleGrant.update({ where: { id: otherWork.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      const remaining = await listView(portfolioProgress);
      assert.deepEqual([remaining.total, remaining.items.map((item: { engagementId: string }) => item.engagementId)],
        [1, [progressId]]);
      await db.roleGrant.update({ where: { id: exactWork.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await listRefused(clientProgress, 403, 'scope.denied');
      await listRefused(portfolioProgress, 403, 'scope.denied');
    }
    // Separate fixture: the persisted commercial status is not evidence of current acceptance.
    const lifecycleClient = await db.client.create({ data: { firmId, name: 'Exact lifecycle client' } });
    const serviceRoute = 'StatutoryAudit';
    const periodStart = new Date('2025-01-01T00:00:00Z');
    const periodEnd = new Date('2025-12-31T00:00:00Z');
    const target = await existing(lifecycleClient.id, serviceRoute, '2025-01-01', '2025-12-31');
    const detailed = await db.roleGrant.create({
      data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason: 'lifecycle detail fixture' },
    });
    const lifecycleSummary = async () => {
      const response = await get(lifecycle(target));
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return (await response.json()).summary;
    };
    const leadId = randomUUID();
    await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: lifecycleClient.name, status: 'QUALIFIED', createdBy: fixtureUser } });
    const opportunityInput = {
      firmId, leadId, acceptanceClientId: lifecycleClient.id, discoveryIdentitySha256: 'a'.repeat(64),
      entityScope: 'Exact audited entity', entityScopeConfirmedByUserId: fixtureUser,
      entityScopeConfirmedAt: new Date('2025-01-01T00:00:00Z'), serviceRoute, periodStart, periodEnd,
    };
    const exact = await db.opportunity.create({ data: { id: randomUUID(), ...opportunityInput } });
    const otherPeriodStart = new Date('2024-01-01T00:00:00Z');
    const otherPeriodEnd = new Date('2024-12-31T00:00:00Z');
    const otherPeriod = await db.opportunity.create({ data: {
      id: randomUUID(), ...opportunityInput, periodStart: otherPeriodStart, periodEnd: otherPeriodEnd,
    } });
    const foreignRoute = await db.opportunity.create({ data: { id: randomUUID(), ...opportunityInput, serviceRoute: 'TaxAdvisory' } });
    const risk = (opportunity: typeof exact, decidedAt: string, basis: string, conditions: string | null = null) =>
      db.clientAcceptanceDecision.create({ data: {
        id: randomUUID(), firmId, clientId: lifecycleClient.id, opportunityId: opportunity.id,
        serviceRoute: opportunity.serviceRoute, decision: conditions ? 'AcceptedWithConditions' : 'Accepted', conditions,
        path: 'NEW_CLIENT', generation: lifecycleClient.inputGeneration, decidedAt: new Date(decidedAt), decidedByUserId: fixtureUser,
        opportunityBasisSha256: basis,
      } });
    const exactBasis = opportunityBasisSha256(exact, lifecycleClient);
    await risk(otherPeriod, '2025-01-02T00:00:00Z', opportunityBasisSha256(otherPeriod, lifecycleClient));
    await risk(foreignRoute, '2025-01-02T00:00:00Z', opportunityBasisSha256(foreignRoute, lifecycleClient));
    await risk(exact, '2025-01-02T00:00:00Z', 'c'.repeat(64));
    const staleBasis = await lifecycleSummary();
    assert.equal(staleBasis.stageIndex, 1, 'same-generation acceptance with the wrong opportunity basis does not advance');
    assert.equal(staleBasis.deepLink, `/app/clients/${lifecycleClient.id}/assessment?opportunityId=${exact.id}`);
    await risk(exact, '2025-01-03T00:00:00Z', exactBasis);
    const proposalReady = await lifecycleSummary();
    assert.deepEqual([proposalReady.stageIndex, proposalReady.canonicalStage, proposalReady.blockedReasons],
      [2, 'PROPOSAL_GENERATION', ['Commercial proposal preparation and dispatch required']]);
    const duplicateOpportunity = await db.opportunity.create({ data: { id: randomUUID(), ...opportunityInput } });
    const ambiguous = await lifecycleSummary();
    assert.equal(ambiguous.stageIndex, 1);
    assert.equal(ambiguous.deepLink, '/app/practice/leads');
    assert.match(ambiguous.blockedReasons[0], /More than one discovery opportunity/);
    await db.opportunity.update({ where: { id: duplicateOpportunity.id }, data: { stage: 'LOST' } });

    // Seed plausible historical proposal projections without a retained dispatch or response.
    // A real signed-off fee flow is covered separately; this fixture deliberately lacks its evidence.
    const offer = {
      firmId, practiceClientId: lifecycleClient.id, revision: 1n, serviceProfileId: 'standard', scope: 'Exact audited entity',
      exclusions: '', deliverables: 'Report', dependencies: '', fee: '500', currency: 'QAR',
      status: 'SENT', createdAt: new Date('2025-01-04T00:00:00Z'), sentAt: new Date('2025-01-04T00:00:00Z'),
      sentOfferSha256: 'b'.repeat(64), periodStart, periodEnd,
    };
    await db.opportunityProposal.create({ data: {
      ...offer, id: randomUUID(), opportunityId: otherPeriod.id, periodStart: otherPeriodStart, periodEnd: otherPeriodEnd,
    } });
    await db.opportunityProposal.create({ data: { ...offer, id: randomUUID(), opportunityId: foreignRoute.id } });
    assert.equal((await lifecycleSummary()).stageIndex, 2, 'newer sent proposals on the wrong service or period do not qualify');
    await db.opportunityProposal.create({ data: { ...offer, id: randomUUID(), opportunityId: exact.id } });
    const awaiting = await lifecycleSummary();
    assert.deepEqual([awaiting.stageIndex, awaiting.canonicalStage, awaiting.blockedReasons],
      [3, 'DUAL_KEY_PENDING', ['Client commercial acceptance of proposal required']]);
    await db.opportunityProposal.create({ data: {
      ...offer, id: randomUUID(), opportunityId: exact.id, revision: 2n, status: 'ACCEPTED',
      createdAt: new Date('2025-01-05T00:00:00Z'), responseAt: new Date('2025-01-06T00:00:00Z'),
      responseOfferSha256: offer.sentOfferSha256, respondentName: 'Synthetic contact', respondentEmail: 'synthetic@example.test',
    } });
    await risk(exact, '2025-01-07T00:00:00Z', exactBasis, 'Independent review outstanding');
    const staleOffer = await lifecycleSummary();
    assert.deepEqual([staleOffer.stageIndex, staleOffer.canonicalStage, staleOffer.blockedReasons],
      [3, 'DUAL_KEY_PENDING', [
        'Unconditional Partner risk acceptance decision required',
        'Client acceptance does not cite the current dispatched offer or quotation revision; re-record acceptance against the exact current offer.',
      ]]);
    await db.roleGrant.update({ where: { id: detailed.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });

    const denied = { code: 'scope.denied', message: 'This engagement creation workspace is unavailable.' };

    // State: a review basis for a client with client-wide preparation authority only.
    const stateResponse = await get(base(alpha));
    assert.equal(stateResponse.status, 200);
    assert.equal(stateResponse.headers.get('cache-control'), 'no-store');
    const state = await stateResponse.json();
    assert.deepEqual(Object.keys(state), ['clientId', 'clientName', 'clientGeneration', 'reviewBasis']);
    assert.equal(state.clientId, alpha);
    assert.equal(state.clientName, 'Alpha Trading');
    assert.equal(state.clientGeneration, '1');
    assert.match(state.reviewBasis, /^[0-9a-f]{64}$/);
    for (const clientId of [beta, foreign, randomUUID()]) {
      const response = await get(base(clientId));
      assert.equal(response.status, 403, 'an engagement-scoped grant, a foreign client or an unknown client stays unavailable');
      assert.deepEqual(await response.json(), denied);
    }

    // Preview: canonical trimmed fields and a request hash, without creating anything.
    const requestId = randomUUID();
    const fields = { serviceRoute: ' StatutoryAudit ', serviceProfile: ' standard ', periodStart: '2026-01-01', periodEnd: '2026-12-31' };
    const canonical = { serviceRoute: 'StatutoryAudit', serviceProfile: 'standard', periodStart: '2026-01-01', periodEnd: '2026-12-31' };
    const request = { requestId, reviewBasis: state.reviewBasis, fields, reviewed: false };
    assert.equal((await post(`${base(alpha)}/preview`, request, false)).status, 403, 'a preview needs the XSRF token');
    const previewResponse = await post(`${base(alpha)}/preview`, request);
    assert.equal(previewResponse.status, 200);
    const { value: preview } = await previewResponse.json();
    assert.deepEqual(preview, { clientId: alpha, requestId, reviewBasis: state.reviewBasis, requestHash: preview.requestHash, fields: canonical, existingEngagementId: null });
    assert.match(preview.requestHash, /^[0-9a-f]{64}$/);
    assert.equal(await db.engagement.count({ where: { clientId: alpha } }), 1, 'a preview creates nothing');

    // Invalid intent, a stale basis, an overlap and an annual source on another client are refused.
    for (const bad of [
      { ...fields, serviceRoute: 'A' },
      { ...fields, serviceProfile: '   ' },
      { ...fields, periodStart: '2026-02-30' },
      { ...fields, periodStart: '2027-01-01' },
      { ...fields, serviceRoute: 'Audit\u0007' },
      { ...fields, extra: 'x' },
    ]) {
      const response = await post(`${base(alpha)}/preview`, { ...request, fields: bad });
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { code: 'request.invalid', message: 'Enter a service route, profile and valid period before review.' });
    }
    const stale = await post(`${base(alpha)}/preview`, { ...request, reviewBasis: 'a'.repeat(64) });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'generation.stale');
    const overlap = await post(`${base(alpha)}/preview`, { ...request, fields: { ...fields, periodStart: '2025-07-01', periodEnd: '2026-06-30' } });
    assert.equal(overlap.status, 409);
    assert.equal((await overlap.json()).code, 'engagement.period-overlap');
    const annual = await post(`${base(alpha)}/preview`, { ...request, fields: { ...fields, annualSourceEngagementId: betaAudit } });
    assert.equal(annual.status, 403);
    assert.deepEqual(await annual.json(), { code: 'scope.denied', message: 'Annual preparation unavailable.' });
    const matching = await post(`${base(alpha)}/preview`, { ...request, fields: { ...fields, periodStart: '2025-01-01', periodEnd: '2025-12-31' } });
    assert.equal((await matching.json()).value.existingEngagementId, alpha2025, 'an exact service-period match is shown, not created again');

    // Execute: needs explicit review and the previewed hash, then creates one blocked draft.
    const execute = { ...request, reviewed: true, expectedRequestHash: preview.requestHash };
    for (const bad of [{ ...execute, reviewed: false }, { ...execute, expectedRequestHash: 'b'.repeat(64) }, { ...execute, fields: { ...fields, periodEnd: '2026-11-30' } }]) {
      const response = await post(base(alpha), bad);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { code: 'request.invalid', message: 'Preview and explicitly confirm the exact blocked engagement intent.' });
    }
    const created = await post(base(alpha), execute);
    assert.equal(created.status, 200);
    const { value: receipt } = await created.json();
    assert.deepEqual(Object.keys(receipt), ['id', 'clientId', 'engagementId', 'actorId', 'requestId', 'requestHash', 'reviewBasis', 'clientGeneration', 'engagementGeneration', 'fields', 'createdAt']);
    assert.equal(receipt.clientId, alpha);
    assert.equal(receipt.actorId, fixtureUser);
    assert.equal(receipt.requestId, requestId);
    assert.equal(receipt.requestHash, preview.requestHash);
    assert.equal(receipt.reviewBasis, state.reviewBasis);
    assert.equal(receipt.clientGeneration, '1');
    assert.equal(receipt.engagementGeneration, '1');
    assert.deepEqual(receipt.fields, canonical);
    const engagement = await db.engagement.findUniqueOrThrow({ where: { id: receipt.engagementId } });
    assert.equal(engagement.state, 'LEAD_INGESTION', 'the new engagement is a blocked draft');
    assert.equal(engagement.serviceRoute, 'StatutoryAudit');
    assert.equal(engagement.serviceProfileId, 'standard');
    assert.equal(engagement.periodStart?.toISOString().slice(0, 10), '2026-01-01');
    assert.equal(engagement.createdAt.toISOString(), receipt.createdAt);
    assert.equal(await db.membership.count({ where: { engagementId: engagement.id } }), 0, 'creation grants no membership');
    assert.equal(await db.roleGrant.count({ where: { engagementId: engagement.id } }), 0, 'creation grants no authority');
    const audit = await db.auditEvent.findFirstOrThrow({ where: { engagementId: engagement.id } });
    assert.equal(audit.action, 'ENGAGEMENT_CREATED');
    assert.equal(audit.correlationId, requestId);

    // A retry returns the same receipt; a changed intent cannot reuse the request.
    const retry = await post(base(alpha), execute);
    assert.equal(retry.status, 200);
    assert.deepEqual((await retry.json()).value, receipt);
    assert.equal(await db.engagement.count({ where: { clientId: alpha } }), 2);
    const lookup = await get(`${base(alpha)}/receipts/${requestId}?requestHash=${preview.requestHash}`);
    assert.equal(lookup.status, 200);
    assert.deepEqual(await lookup.json(), { found: true, receipt });
    const conflict = await get(`${base(alpha)}/receipts/${requestId}?requestHash=${'c'.repeat(64)}`);
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'idempotency.conflict');
    assert.deepEqual(await (await get(`${base(alpha)}/receipts/${randomUUID()}?requestHash=${'c'.repeat(64)}`)).json(), { found: false, receipt: null });
    assert.equal((await get(`${base(alpha)}/receipts/${requestId}?requestHash=short`)).status, 403);

    // A second request for the same service period now meets the created engagement.
    const secondId = randomUUID();
    const second = await (await post(`${base(alpha)}/preview`, { ...request, requestId: secondId })).json();
    assert.equal(second.value.existingEngagementId, receipt.engagementId);
    const duplicate = await post(base(alpha), { ...request, requestId: secondId, reviewed: true, expectedRequestHash: second.value.requestHash });
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).code, 'engagement.conflict');

    // Receipts are immutable.
    await assert.rejects(db.engagementCreation.updateMany({ where: { requestId }, data: { reviewBasis: 'd'.repeat(64) } }));

    // Changing the client's maintained details stales the reviewed basis.
    await updateClientProfile(fixtureUser, alpha2025, alpha, { idempotencyKey: randomUUID(), legalName: 'Alpha Trading W.L.L.' });
    const after = await (await get(base(alpha))).json();
    assert.equal(after.clientGeneration, '2');
    assert.notEqual(after.reviewBasis, state.reviewBasis);
    const outdated = await post(`${base(alpha)}/preview`, { ...request, requestId: randomUUID() });
    assert.equal(outdated.status, 409);
    assert.equal((await outdated.json()).code, 'generation.stale');

    // Revoking the client-wide grant closes the workspace.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const revoked = await get(base(alpha));
    assert.equal(revoked.status, 403);
    assert.deepEqual(await revoked.json(), denied);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

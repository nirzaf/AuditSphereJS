import { overdueArchive } from '../../../tests/integration/overdue-archive.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('engagement workflow tasks are created, assigned, held, completed, cancelled and reopened with revisioned activity', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_wft').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-wft-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'false';
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, NativeTimeUiController, PortfolioUiController, WorkflowTaskQueueUiController, WorkflowTasksUiController, WorkflowEvidenceSourcesController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      createWorkflowTask, completeWorkflowTask, setWorkflowTaskAssignee, workflowTaskWorkspace, cancelWorkflowTask,
    } = server;
    disconnect = () => db.$disconnect();

    // The signed-in user is a firm-wide REVIEWER with work and review grants: the source Manager (D-P46). Sam is a
    // PREPARER on this client only (source Staff); Ada is the operational ADMIN, who holds no business authority (D-P10).
    // Uma has Mia's firm-wide rights and is on no team, so no engagement opens to her (R23-D08).
    const firmId = randomUUID(), otherFirm = randomUUID(), clientId = randomUUID(), otherClient = randomUUID();
    const staff = randomUUID(), admin = randomUUID(), outsider = randomUUID(), readOnly = randomUUID(), unassigned = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Task firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    await db.client.create({ data: { id: otherClient, firmId, name: 'Client two' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'mia@example.test', displayName: 'Mia Manager', role: 'REVIEWER' } });
    await db.user.create({ data: { id: staff, email: 'sam@example.test', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: admin, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: outsider, email: 'oli@example.test', displayName: 'Oli Other', role: 'PREPARER' } });
    await db.user.create({ data: { id: readOnly, email: 'rae@example.test', displayName: null, role: 'PREPARER' } });
    await db.user.create({ data: { id: unassigned, email: 'uma@example.test', displayName: 'Uma Unassigned', role: 'REVIEWER' } });
    const grant = (userId: string, capability: string, scope: Record<string, string> = {}, firm = firmId) =>
      db.roleGrant.create({ data: { userId, capability, firmId: firm, grantedBy: fixtureUser, reason: 'staffing', ...scope } as never });
    for (const user of [fixtureUser, unassigned]) for (const capability of ['FIELDWORK_WRITE', 'REVIEW_RESOLVE']) await grant(user, capability);
    await grant(staff, 'FIELDWORK_WRITE', { clientId });
    await grant(admin, 'FIELDWORK_WRITE');
    await grant(outsider, 'FIELDWORK_WRITE', { clientId: otherClient });
    await db.roleGrant.create({ data: { userId: readOnly, capability: 'FIELDWORK_WRITE', firmId, clientId,
      grantedBy: fixtureUser, grantedAt: new Date(Date.now() + 3_600_000), reason: 'Next shift' } });
    await grant(readOnly, 'ENGAGEMENT_READ', { clientId });
    const engagementId = (await db.engagement.create({ data: { firmId, clientId, name: 'FY26 audit', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } })).id;
    const otherEngagement = (await db.engagement.create({ data: { firmId, clientId: otherClient, name: 'Other audit', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } })).id;
    const join = (userId: string, engagement: string, role: string) => db.membership.create({ data: { userId, firmId,
      clientId: engagement === otherEngagement ? otherClient : clientId, engagementId: engagement, role } });
    for (const engagement of [engagementId, otherEngagement]) await join(fixtureUser, engagement, 'REVIEWER');
    for (const user of [staff, readOnly]) await join(user, engagementId, 'PREPARER');
    await join(admin, engagementId, 'ADMIN');
    await join(outsider, otherEngagement, 'PREPARER');
    const actor = (userId: string, firm = firmId) => ({ sessionId: randomUUID(), userId, firmId: firm, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class TasksModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkflowTaskQueueUiController, WorkflowTasksUiController, WorkflowEvidenceSourcesController], providers: [StaffSessionGuard] })(TasksModule);
      return TasksModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const xsrf = { 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const base = `engagements/${engagementId}/workflow/tasks`;
    const get = (path: string, root = base) => fetch(`${origin}/api/ui/${root}${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown, withXsrf = true, root = base) => fetch(`${origin}/api/ui/${root}${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', ...(withXsrf ? xsrf : {}) },
    });
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const body = await response.json();
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const value = async (response: Response) => (await ok(response)).value;
    const task = async (id: string) => (await ok(await get(`?taskId=${id}`))).tasks[0];

    const request = (overrides: Record<string, unknown> = {}) => ({
      title: '  Confirm bank balances  ', phase: 'AUDIT_FIELDWORK', ordinal: 10, dueDate: '2027-01-15', plannedEffortMinutes: 90,
      assignedRole: ' SENIOR_AUDITOR ', idempotencyKey: randomUUID(), ...overrides,
    });

    const sourceKind = 'PBC_ACCEPTED_OR_CLOSED';
    const reviewedKind = 'CURRENT_PROCEDURE_REVIEWED';
    const evidence = (query: string, file = engagementId) =>
      get('?' + query, `engagements/${file}/workflow-evidence-sources`);
    // The experience is off by default, as in the source: every route answers 404.
    await failure(await get(''), 404, 'not.found');
    await failure(await post('', request()), 404, 'not.found');
    await failure(await evidence('kind=' + sourceKind), 404, 'not.found');
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'true';

    {
      await failure(await evidence('kind=' + sourceKind), 403, 'scope.denied');
      const readGrant = await grant(fixtureUser, 'ENGAGEMENT_READ', { clientId, engagementId });
      const pbc = { firmId, clientId, engagementId, objective: '  Quarterly bank confirmation  ', area: ' BANK ',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), clientOwnerUserId: randomUUID(),
        firmOwnerUserId: fixtureUser, reviewerUserId: fixtureUser, dueDate: '2027-01-10', state: 'SENT',
        revision: 3n, updatedAt: new Date() };
      const ids = Array.from({ length: 12 }, () => randomUUID()).sort();
      const foreignSource = randomUUID(), literal = randomUUID();
      await db.retainedPbcRequest.createMany({ data: [
        ...ids.map(id => ({ ...pbc, id })),
        { ...pbc, id: literal, objective: '100% reconciliation', revision: 1n, state: 'CLOSED' },
        { ...pbc, id: foreignSource, clientId: otherClient, engagementId: otherEngagement },
      ] });
      const q = 'kind=' + sourceKind + '&query=quarterly&pageSize=10';
      const first = await ok(await evidence(q + '&selectedId=' + foreignSource));
      assert.deepEqual(first.items.map((item: { id: string }) => item.id), ids.slice(0, 10));
      assert.equal(first.hasMore, true);
      assert.equal(first.selected, null);
      assert.deepEqual(first.items[0], { id: ids[0], label: 'BANK — Quarterly bank confirmation', state: 'SENT', revision: '3' });
      const rest = await ok(await evidence(q + '&page=1&selectedId=' + ids[0]));
      assert.deepEqual(rest.items.map((item: { id: string }) => item.id), ids.slice(10));
      assert.equal(rest.hasMore, false);
      assert.equal(rest.selected.id, ids[0]);
      const literalMatch = await ok(await evidence('kind=' + sourceKind + '&query=%25'));
      assert.deepEqual(literalMatch.items.map((item: { id: string }) => item.id), [literal]);
      await failure(await evidence('kind=' + sourceKind, otherEngagement), 403, 'scope.denied');
      await failure(await evidence('kind=' + sourceKind + '&pageSize=51'), 400, 'request.invalid');
      await failure(await evidence('kind=' + sourceKind + '&page=10001'), 400, 'request.invalid');
      await failure(await evidence('kind=' + sourceKind + '&selectedId=invalid'), 400, 'request.invalid');

      const procedure = await db.retainedAuditProcedure.create({ data: {
        id: randomUUID(), firmId, clientId, engagementId, procedureCode: 'BANK-1', status: 'PLANNED', currentResultRevision: 0,
      } });
      await db.retainedProcedureDefinition.create({ data: {
        procedureId: procedure.id, title: 'Cash testing', effectiveTitle: 'Cash testing', effectiveWording: 'Review balances',
        applicabilityStatus: 'APPLICABLE', definitionRevision: 1, policyGeneration: 1n,
      } });
      const procedurePage = await ok(await evidence('kind=' + reviewedKind + '&query=cash&selectedId=' + procedure.id));
      assert.deepEqual(procedurePage.items, [{ id: procedure.id, label: 'BANK-1 — Cash testing', state: 'PLANNED', revision: null }]);
      assert.deepEqual(procedurePage.selected, procedurePage.items[0]);
      assert.equal(await db.retainedPbcRequest.count({ where: { firmId } }), 14, 'the picker does not create or modify evidence');
      await db.roleGrant.update({ where: { id: readGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await failure(await evidence('kind=' + sourceKind), 403, 'scope.denied');
    }

    assert.deepEqual(await ok(await get('')), { engagementId, tasks: [], truncated: false });
    await failure(await get('', 'engagements/not-a-guid/workflow/tasks'), 404, 'not.found');
    await failure(await get('?taskId=nope'), 400, 'request.invalid');
    await failure(await get('', `engagements/${randomUUID()}/workflow/tasks`), 403, 'scope.denied');
    for (const user of [admin, readOnly, unassigned])
      await assert.rejects(workflowTaskWorkspace(actor(user), engagementId, null), refused('scope.denied'));
    await assert.rejects(workflowTaskWorkspace(actor(fixtureUser, otherFirm), engagementId, null), refused('scope.denied'));
    assert.deepEqual(await ok(await get('/mapping-options')), { engagementId, mappingVersionId: null, fsliCodes: [], truncated: false });
    assert.deepEqual(await ok(await get('/assignees')), [
      { userId: fixtureUser, displayName: 'Mia Manager' }, { userId: staff, displayName: 'Sam Staff' },
    ]);

    // Creation: the source's validation, the CSRF check, the route's due-date check and a stable request key.
    await failure(await post('', request(), false), 403, 'csrf.invalid');
    await failure(await post('', request({ title: '   ' })), 400, 'workflow.task-invalid', 'Enter a task title of 1 to 300 characters.');
    await failure(await post('', request({ phase: 'LUNCH' })), 400, 'workflow.task-invalid', 'Choose a valid workflow phase and positive ordering number.');
    await failure(await post('', request({ ordinal: 0 })), 400, 'workflow.task-invalid', 'Choose a valid workflow phase and positive ordering number.');
    await failure(await post('', request({ plannedEffortMinutes: 0 })), 400, 'workflow.task-invalid', 'Planned effort must be between 1 and 1,000,000 minutes.');
    await failure(await post('', request({ idempotencyKey: undefined })), 400, 'workflow.task-invalid', 'A stable task request key is required.');
    await failure(await post('', request({ assignedRole: 'INTERN' })), 400, 'workflow.task-invalid', 'Choose a supported staffing level for the optional role requirement.');
    await failure(await post('', request({ dueDate: '15/01/2027' })), 400, 'request.invalid', 'Enter the due date as a date.');
    await failure(await post('', request({ ordinal: null })), 400, 'request.invalid');
    await failure(await post('', request({ fsliCode: 'CASH' })), 400, 'time.invalid',
      'An FSLI attribution requires an engagement, approved mapping version and destination code together.');
    await failure(await post('', request({ fsliCode: 'CASH', mappingVersionId: randomUUID() })), 400, 'gate.blocked',
      'Refresh the engagement and select its current approved FSLI mapping.');
    await failure(await post('', request({ assigneeUserId: readOnly })), 403, 'scope.denied', 'The assignee has no active grant for this scope.');
    await failure(await post('', request({ assigneeUserId: outsider })), 403, 'scope.denied', 'The assignee has no active grant for this scope.');
    await failure(await post('', request({ assigneeUserId: admin })), 403, 'scope.denied', 'The assignee is not an active staff user in this firm.');
    await failure(await post('', request({ assigneeUserId: unassigned })), 403, 'scope.denied', 'The assignee has no active grant for this scope.');
    for (const user of [admin, unassigned]) await assert.rejects(createWorkflowTask(actor(user), engagementId, { ...request(), title: 'x', fsliCode: null, mappingVersionId: null, assigneeUserId: null, dueDate: null, assignedRole: null } as never),
      refused('scope.denied'));

    const key = randomUUID();
    const first = await value(await post('', request({ idempotencyKey: key })));
    assert.equal(await value(await post('', request({ idempotencyKey: key }))), first, 'a retry returns the first task');
    await failure(await post('', request({ idempotencyKey: key, title: 'Something else' })), 409, 'idempotency.conflict',
      'This task request key was already used for different content.');
    let row = await task(first);
    assert.deepEqual({ ...row, createdAt: undefined }, {
      id: first, title: 'Confirm bank balances', phase: 'AUDIT_FIELDWORK', ordinal: 10, status: 'OPEN', assigneeUserId: null,
      assigneeDisplayName: null, assignedRole: 'SENIOR_AUDITOR', dueDate: '2027-01-15', plannedEffortMinutes: 90, mappingVersionId: null,
      fsliCode: null, templateRevisionId: null, generation: 1, revision: 1, createdAt: undefined, reminderRuleId: null,
      reminderRuleRevisionId: null, reminderOperationId: null, reminderSource: null, canOpenReminderRule: false, onHold: false,
      canComplete: true, canChangeDueDate: true, canAssign: true, canCancel: true, canReopen: false, canSuspend: true, canResume: false,
      unmetTaskDependencies: 0, unmetEvidencePrerequisites: 0, appliesWhen: null, notApplicable: false, canConfirmNotApplicable: false,
    });
    // An assigned creation starts in progress and records the assignment a millisecond after the creation.
    const assigned = await value(await post('', request({ title: 'Count petty cash', ordinal: 5, assigneeUserId: staff, dueDate: null })));
    row = await task(assigned);
    assert.equal(row.status, 'IN_PROGRESS');
    assert.equal(row.assigneeDisplayName, 'Sam Staff');
    const workspace = await ok(await get(''));
    assert.deepEqual(workspace.tasks.map((item: { id: string }) => item.id), [assigned, first], 'ordered by phase, then ordinal');
    // A separate secured listener keeps queue checks independent of the task command rate budget.
    {
      class QueueModule {}
      Module({ controllers: [WorkflowTaskQueueUiController, PortfolioUiController, WorkflowTasksUiController, StaffSessionController], providers: [StaffSessionGuard] })(QueueModule);
      const queueApp = await NestFactory.create<NestFastifyApplication>(QueueModule, createFastifyAdapter(), { logger: false });
      try {
        await configureHttpSecurity(queueApp, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
        queueApp.setGlobalPrefix('api/v1', { exclude: ['api/ui/{*splat}'] });
        await queueApp.listen(0, '127.0.0.1');
        const address = queueApp.getHttpServer().address();
        assert.ok(address && typeof address === 'object');
        const q = (params: string, auth: string | null = cookie) => fetch(
          `http://127.0.0.1:${address.port}/api/ui/work/tasks?${params}`, { headers: auth === null ? {} : { cookie: auth } });
        const token = async (userId: string) => 'auditsphere_session=' + (await server.createStaffSession(userId)).sessionToken;
        const staffCookie = await token(staff);
        const otherCookie = await token(outsider);
        const readerCookie = await token(readOnly);
        const unassignedCookie = await token(unassigned);
        const hidden = await value(await post('', request({ title: 'Other client queue task' }), true,
          `engagements/${otherEngagement}/workflow/tasks`));
        const filter = '&engagementFilterId=' + engagementId;
        const availability = async (auth: string) => ok(await fetch(
          `http://127.0.0.1:${address.port}/api/ui/workspace-availability`, { headers: { cookie: auth } }));
        // Seeding an engagement is not a prerequisite for using a currently authorized work queue.
        const unstartedFirm = randomUUID(), unstartedClient = randomUUID();
        const newFirmStaff = randomUUID(), newClientStaff = randomUUID(), unstartedOtherClient = randomUUID();
        await db.firm.create({ data: { id: unstartedFirm, name: 'Unstarted practice' } });
        await db.client.createMany({ data: [
          { id: unstartedClient, firmId, name: 'Unstarted engagement client' },
          { id: unstartedOtherClient, firmId: unstartedFirm, name: 'Separate client' },
        ] });
        await db.user.createMany({ data: [
          { id: newFirmStaff, email: 'start-firm@example.test', role: 'PREPARER' },
          { id: newClientStaff, email: 'start-client@example.test', role: 'PREPARER' },
        ] });
        await grant(newFirmStaff, 'FIELDWORK_WRITE', {}, unstartedFirm);
        await grant(newClientStaff, 'FIELDWORK_WRITE', { clientId: unstartedClient });
        const firmStarterCookie = await token(newFirmStaff), clientStarterCookie = await token(newClientStaff);
        const emptyTeam = { view: 'TEAM', tasks: [], hasMore: false, nextCursor: null, summary: null };
        assert.deepEqual(await ok(await q('view=TEAM&includeSummary=true', firmStarterCookie)), emptyTeam);
        assert.deepEqual(await ok(await q('view=TEAM', clientStarterCookie)), emptyTeam);
        assert.deepEqual(await ok(await q('view=TEAM&clientFilterId=' + unstartedClient, clientStarterCookie)), emptyTeam);
        assert.deepEqual(await ok(await q('view=TEAM&clientFilterId=' + unstartedClient, cookie)), emptyTeam);
        assert.deepEqual(await ok(await q('view=TEAM&clientFilterId=' + unstartedOtherClient, firmStarterCookie)), emptyTeam);
        for (const session of [firmStarterCookie, clientStarterCookie]) {
          const hint = await availability(session);
          assert.equal(hint.nativeTasks, 'available');
          assert.ok(hint.destinations.includes('my-work'));
          assert.equal(hint.tasks, 'not_enabled');
          await failure(await q('view=WAITING_FOR_CLIENT', session), 409, 'workflow.queue-evidence-unsupported');
        }
        await failure(await q('view=TEAM&clientFilterId=' + clientId, clientStarterCookie), 403, 'scope.denied');
        await failure(await q('view=TEAM&clientFilterId=' + unstartedClient, firmStarterCookie), 403, 'scope.denied');
        await failure(await q('view=TEAM&engagementFilterId=' + engagementId, clientStarterCookie), 403, 'scope.denied');
        const hinted = await availability(staffCookie);
        assert.equal(hinted.nativeTasks, 'available');
        assert.ok(hinted.destinations.includes('my-work'));
        assert.equal((await availability(readerCookie)).destinations.includes('my-work'), false);
        assert.equal((await availability(staffCookie)).tasks, 'not_enabled');
        assert.equal((await availability(readerCookie)).nativeTasks, 'not_authorized');
        const team = 'view=TEAM&pageSize=1&includeSummary=true' + filter;
        const page = await ok(await q(team));
        assert.equal(page.view, 'TEAM');
        assert.deepEqual(page.tasks.map((r: { taskId: string }) => r.taskId), [first]);
        assert.equal(page.hasMore, true);
        assert.equal(page.summary, null);
        assert.equal(page.nextCursor.dueDate, '2027-01-15');
        assert.equal(page.nextCursor.taskId, first);
        assert.match(page.nextCursor.contextKey, /^[0-9a-f]{64}$/i);
        const next = '&' + new URLSearchParams({ afterDueDate: page.nextCursor.dueDate,
          afterTaskId: page.nextCursor.taskId, afterContextKey: page.nextCursor.contextKey });
        const second = await ok(await q(team + next));
        assert.deepEqual(second.tasks.map((r: { taskId: string }) => r.taskId), [assigned]);
        assert.equal(second.hasMore, false);
        assert.equal(second.nextCursor, null);
        await failure(await q(team + next + '&unassignedOnly=true'), 400, 'workflow.queue-invalid');
        await failure(await q('view=TEAM&pageSize=101'), 400, 'workflow.queue-invalid');
        await failure(await q('view=TEAM&afterTaskId=' + first), 400, 'workflow.queue-invalid');
        assert.equal((await q('view=TEAM', null)).status, 401);
        await failure(await q('view=TEAM' + filter, otherCookie), 403, 'scope.denied');
        // Firm-wide rights without an assignment: an empty queue, and a refusal for a named engagement or its client.
        assert.deepEqual(await ok(await q('view=TEAM&includeSummary=true', unassignedCookie)), emptyTeam);
        for (const named of [filter, '&engagementFilterId=' + otherEngagement, '&clientFilterId=' + clientId])
          await failure(await q('view=TEAM' + named, unassignedCookie), 403, 'scope.denied');
        const mine = await ok(await q('view=MY_TASKS' + filter, staffCookie));
        assert.deepEqual(mine.tasks.map((r: { taskId: string }) => r.taskId), [assigned]);
        await failure(await q('view=TEAM', readerCookie), 403, 'scope.denied'); // read-only plus a future work grant
        const reader = await ok(await q('view=TEAM', staffCookie));
        assert.deepEqual(new Set(reader.tasks.map((r: { taskId: string }) => r.taskId)), new Set([first, assigned]));
        assert.equal(reader.tasks.some((r: { taskId: string }) => r.taskId === hidden), false);
        assert.ok(reader.tasks.every((r: { canAssign: boolean }) => !r.canAssign));
        assert.equal(reader.tasks.find((r: { taskId: string }) => r.taskId === first).canComplete, false);
        assert.equal(reader.tasks.find((r: { taskId: string }) => r.taskId === assigned).canComplete, true);
        assert.equal(page.tasks[0].canAssign, true);
        assert.equal(page.tasks[0].canComplete, true);
        await failure(await q('view=TEAM&engagementFilterId=' + otherEngagement, staffCookie), 403, 'scope.denied');
        const extra = await grant(fixtureUser, 'FIELDWORK_WRITE', { clientId, engagementId });
        const changed = await ok(await q(team));
        assert.notEqual(changed.nextCursor.contextKey, page.nextCursor.contextKey);
        await failure(await q(team + next), 400, 'workflow.queue-invalid');
        await db.roleGrant.update({ where: { id: extra.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        await failure(await q(team + next.replace(page.nextCursor.contextKey, changed.nextCursor.contextKey)), 400, 'workflow.queue-invalid');
        const single = await grant(readOnly, 'FIELDWORK_WRITE', { clientId, engagementId });
        assert.equal((await ok(await q('view=TEAM', readerCookie))).tasks.length, 2);
        await db.roleGrant.update({ where: { id: single.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        await failure(await q('view=TEAM', readerCookie), 403, 'scope.denied');
        assert.equal((await availability(readerCookie)).nativeTasks, 'not_authorized');
        const held = await post('/' + hidden + '/suspend', { reason: 'Await supporting records', expectedRevision: 1 }, true,
          `engagements/${otherEngagement}/workflow/tasks`);
        assert.equal(await value(held), true);
        const heldPage = await ok(await q('view=ON_HOLD', otherCookie));
        assert.equal(heldPage.tasks.length, 1);
        assert.equal(heldPage.tasks[0].taskId, hidden);
        assert.equal(heldPage.tasks[0].onHold, true);
        assert.equal(heldPage.tasks[0].holdReason, 'Await supporting records');
        assert.equal(heldPage.tasks[0].canComplete, false);
        assert.equal(heldPage.tasks[0].canResume, false);
        assert.equal((await ok(await q('view=ON_HOLD', staffCookie))).tasks.length, 0);
        assert.equal((await ok(await q('view=TEAM', otherCookie))).tasks[0].taskId, hidden);
        for (const view of ['WAITING_FOR_CLIENT', 'CHANGES_REQUIRED', 'UNDER_REVIEW'])
          await failure(await q('view=' + view + filter), 409, 'workflow.queue-evidence-unsupported');
        if (process.env.RUN_NATIVE_QUEUE_BROWSER === '1') {
          await new Promise<void>((done, reject) => {
            const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
              'scripts/parity/visual.config.ts'], { env: { ...process.env, NATIVE_QUEUE_ORIGIN: `http://127.0.0.1:${address.port}`,
              NATIVE_QUEUE_STAFF: staffCookie, NATIVE_QUEUE_OTHER_STAFF: otherCookie, NATIVE_QUEUE_UNSTARTED_STAFF: firmStarterCookie,
              NATIVE_QUEUE_ENGAGEMENT: engagementId,
              NATIVE_QUEUE_ASSIGNED: assigned, NATIVE_QUEUE_HELD: hidden }, stdio: 'inherit' });
            child.once('error', reject);
            child.once('exit', code => code === 0 ? done() : reject(new Error('Operational task browser verification failed')));
          });
        }
      } finally {
        await queueApp.close();
      }
    }
    // Migration 108: exercise storage independently of the native time HTTP controller.
    {
      const timeOwner = randomUUID();
      await db.user.create({ data: { id: timeOwner, email: 'time-owner@example.test', role: 'PREPARER' } });
      const binding = await db.workflowTaskBinding.findFirstOrThrow({ where: { firmId, workTaskId: first } });
      const original = await db.workTask.findFirstOrThrow({ where: { firmId, id: first } });
      const baseDraft = {
        firmId, clientId, engagementId, workflowTaskBindingId: binding.id, workTaskId: first, ownerUserId: timeOwner,
        workDate: new Date('2027-02-04T00:00:00Z'), startMinute: 540, durationMinutes: 60, role: 'Staff',
        activity: 'Fieldwork', phase: original.phase, riskArea: original.riskArea, assigneeUserIdSnapshot: original.assigneeUserId,
        mappingVersionId: original.mappingVersionId, fsliCode: original.fsliCode, narrative: 'Synthetic storage check', narrativeVisibility: 'INTERNAL',
      };
      const draft = (overrides: Partial<typeof baseDraft> & { billable?: boolean } = {}) => db.$transaction(async tx => {
        const entry = await tx.nativePracticeTimeEntry.create({ data: { id: randomUUID(), ...baseDraft, ...overrides } });
        await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId: entry.id,
          sequence: 1, submissionRound: 0, action: 'DRAFT_CREATED', actorUserId: timeOwner } });
        return entry;
      });
      const entry = await draft();
      const adjacent = await draft({ startMinute: 600 });
      assert.notEqual(adjacent.id, entry.id);
      await assert.rejects(draft({ startMinute: 599 }), /owner_interval_excl|exclusion constraint/i);
      const concurrentDay = new Date('2027-02-05T00:00:00Z');
      const overlapping = await Promise.allSettled([draft({ workDate: concurrentDay }),
        draft({ workDate: concurrentDay, startMinute: 541 })]);
      assert.equal(overlapping.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(overlapping.filter(r => r.status === 'rejected').length, 1);
      assert.match(String(overlapping.find(r => r.status === 'rejected')?.reason), /owner_interval_excl|exclusion constraint/i);
      await assert.rejects(draft({ workTaskId: assigned, startMinute: 660 }), /foreign key|constraint/i);
      await assert.rejects(draft({ clientId: otherClient, startMinute: 660 }), /foreign key|constraint/i);
      await assert.rejects(draft({ billable: true, startMinute: 660 }), /check constraint/i);
      await assert.rejects(draft({ phase: 'NOT_RECORDED', startMinute: 660 }), /exact open task snapshot/i);
      await assert.rejects(draft({ assigneeUserIdSnapshot: timeOwner, startMinute: 660 }), /exact open task snapshot/i);
      const missingOriginId = randomUUID();
      await assert.rejects(db.$transaction(tx => tx.nativePracticeTimeEntry.create({
        data: { id: missingOriginId, ...baseDraft, startMinute: 660 },
      })), /immutable draft origin/i);
      assert.equal(await db.nativePracticeTimeEntry.count({ where: { id: missingOriginId } }), 0);
      const event = (sequence: number, submissionRound: number, action: string, actorUserId: string, reason?: string) =>
        db.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId: entry.id, sequence, submissionRound,
          action, actorUserId, ...(reason === undefined ? {} : { reason }) } });
      const current = () => db.nativePracticeTimeEvent.findFirstOrThrow({
        where: { firmId, entryId: entry.id }, orderBy: { sequence: 'desc' },
      });
      await assert.rejects(event(2, 1, 'APPROVED', fixtureUser), /invalid native time lifecycle transition/i);
      await assert.rejects(event(3, 1, 'SUBMITTED', timeOwner), /invalid native time lifecycle transition/i);
      await event(2, 1, 'SUBMITTED', timeOwner);
      await assert.rejects(event(3, 1, 'RETURNED', timeOwner, 'Self return prohibited.'), /invalid native time lifecycle transition/i);
      await assert.rejects(event(3, 1, 'APPROVED', timeOwner), /invalid native time lifecycle transition/i);
      await assert.rejects(event(3, 1, 'RETURNED', fixtureUser, ' '), /check constraint/i);
      await event(3, 1, 'RETURNED', fixtureUser, 'Please review timing.');
      assert.equal((await current()).action, 'RETURNED');
      await assert.rejects(event(4, 1, 'SUBMITTED', timeOwner), /invalid native time lifecycle transition/i);
      await event(4, 2, 'SUBMITTED', timeOwner);
      const decisions = await Promise.allSettled([event(5, 2, 'RETURNED', fixtureUser, 'Needs another review.'),
        event(5, 2, 'APPROVED', fixtureUser)]);
      assert.equal(decisions.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(decisions.filter(r => r.status === 'rejected').length, 1);
      assert.equal((await current()).submissionRound, 2);
      if ((await current()).action === 'RETURNED') {
        await event(6, 3, 'SUBMITTED', timeOwner);
        await event(7, 3, 'APPROVED', fixtureUser);
      }
      const approved = await current();
      assert.equal(approved.action, 'APPROVED');
      await assert.rejects(event(approved.sequence + 1, approved.submissionRound + 1, 'SUBMITTED', timeOwner),
        /invalid native time lifecycle transition/i);
      await assert.rejects(db.nativePracticeTimeEntry.update({ where: { id: entry.id }, data: { narrative: 'Rewritten' } }), /append-only/i);
      await assert.rejects(db.nativePracticeTimeEntry.delete({ where: { id: entry.id } }), /append-only/i);
      await assert.rejects(db.nativePracticeTimeEvent.update({ where: { id: approved.id }, data: { action: 'RETURNED' } }), /append-only/i);
      await assert.rejects(db.nativePracticeTimeEvent.delete({ where: { id: approved.id } }), /append-only/i);
      await assert.rejects(db.$executeRaw`TRUNCATE TABLE "NativePracticeTimeEvent"`, /append-only/i);
      assert.equal((await current()).id, approved.id);
    }
    // Native time lifecycle exercises staff-session authority and exact scoped work tasks.
    {
      class NativeTimeTestModule {}
      Module({ controllers: [NativeTimeUiController, StaffSessionController, PortfolioUiController], providers: [StaffSessionGuard] })(NativeTimeTestModule);
      const timeListener = () => NestFactory.create<NestFastifyApplication>(NativeTimeTestModule, createFastifyAdapter(), { logger: false });
      let timeApp = await timeListener();
      const listenTime = async () => {
        await configureHttpSecurity(timeApp, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
        timeApp.setGlobalPrefix('api/v1', { exclude: ['api/ui/{*splat}'] });
        await timeApp.listen(0, '127.0.0.1');
        const address = timeApp.getHttpServer().address();
        assert.ok(address && typeof address === 'object');
        return address;
      };
      try {
        let address = await listenTime();
        const issue = async (userId: string) => {
          const { sessionToken } = await server.createStaffSession(userId);
          const token = server.staffXsrfToken(sessionToken);
          return { cookie: `auditsphere_session=${sessionToken}; XSRF-TOKEN=${token}`, 'x-xsrf-token': token };
        };
        const staffAuth = await issue(staff);
        const outsiderAuth = await issue(outsider);
        const readOnlyAuth = await issue(readOnly);
        const unassignedAuth = await issue(unassigned);
        const managerAuth = { cookie, ...xsrf };
        // This time is no-charge, so a Partner of the engagement approves it (R23-D07).
        const timePartner = randomUUID();
        await db.user.create({ data: { id: timePartner, email: 'pat@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
        await join(timePartner, engagementId, 'APPROVER');
        for (const capability of ['FIELDWORK_WRITE', 'REVIEW_RESOLVE']) await grant(timePartner, capability, { clientId, engagementId });
        const partnerAuth = await issue(timePartner);
        const api = (suffix: string, body: object, auth: Record<string, string> = staffAuth) =>
          fetch(`http://127.0.0.1:${address.port}/api/ui/practice/time/entries${suffix}`, {
            method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body),
          });
        const draft = { taskId: assigned, workDate: '2026-07-15', startMinute: 540, durationMinutes: 60,
          role: 'Staff', activity: 'Fieldwork', billable: false, narrative: 'Synthetic work for HTTP lifecycle.' };
        await failure(await api('', draft, { cookie: staffAuth.cookie }), 403, 'csrf.invalid');
        await failure(await api('', draft, outsiderAuth), 403, 'scope.denied');
        await failure(await api('', draft, readOnlyAuth), 403, 'scope.denied');
        await failure(await api('', { ...draft, taskId: first }), 403, 'scope.denied');
        await failure(await api('', { ...draft, taskId: randomUUID() }), 403, 'scope.denied');
        await failure(await api('', { ...draft, billable: true }), 400, 'time.billable-unsupported');
        await failure(await api('', { ...draft, narrative: 'x'.repeat(20001) }), 400, 'time.invalid');
        const id = await value(await api('', draft));
        assert.match(id, /^[0-9a-f-]{36}$/i);
        const stored = await db.nativePracticeTimeEntry.findUniqueOrThrow({ where: { id } });
        assert.deepEqual([stored.ownerUserId, stored.firmId, stored.engagementId, stored.workTaskId, stored.billable],
          [staff, firmId, engagementId, assigned, false]);
        const events = () => db.nativePracticeTimeEvent.findMany({ where: { firmId, entryId: id }, orderBy: { sequence: 'asc' } });
        const action = (name: string, auth = staffAuth, body = {}) => api('/' + id + '/' + name, body, auth);
        await failure(await api('', { ...draft, startMinute: 599 }), 400, 'time.overlap');
        await failure(await action('submit', outsiderAuth), 403, 'scope.denied');
        await failure(await action('approve', managerAuth), 400, 'protected-state.denied');
        assert.equal(await value(await action('submit')), true);
        assert.equal(await value(await action('submit')), true);
        await failure(await action('approve'), 403, 'scope.denied');
        await failure(await action('return', outsiderAuth, { reason: 'No access' }), 403, 'scope.denied');
        await failure(await action('approve', unassignedAuth), 403, 'scope.denied');
        const lateManager = randomUUID();
        await db.user.create({ data: { id: lateManager, email: 'revoked-time-reviewer@example.test', role: 'REVIEWER' } });
        await join(lateManager, engagementId, 'REVIEWER');
        await grant(lateManager, 'ENGAGEMENT_READ', { clientId });
        const lateWork = await grant(lateManager, 'FIELDWORK_WRITE', { clientId, engagementId });
        const lateReview = await grant(lateManager, 'REVIEW_RESOLVE', { clientId, engagementId });
        const lateAuth = await issue(lateManager);
        await db.roleGrant.updateMany({ where: { id: { in: [lateWork.id, lateReview.id] } },
          data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        await failure(await action('approve', lateAuth), 403, 'scope.denied');
        assert.equal(await value(await action('return', managerAuth, { reason: 'Recheck the recorded time.' })), true);
        assert.equal(await value(await action('submit')), true);
        await failure(await action('approve', managerAuth), 400, 'protected-state.denied');
        assert.equal(await value(await action('approve', partnerAuth)), true);
        assert.equal(await value(await action('approve', partnerAuth)), true);
        await failure(await action('return', managerAuth, { reason: 'Already approved.' }), 400, 'protected-state.denied');
        assert.deepEqual((await events()).map(e => [e.action, e.submissionRound, e.actorUserId, e.reason]), [
          ['DRAFT_CREATED', 0, staff, null], ['SUBMITTED', 1, staff, null],
          ['RETURNED', 1, fixtureUser, 'Recheck the recorded time.'], ['SUBMITTED', 2, staff, null],
          ['APPROVED', 2, timePartner, null],
        ]);
        const otherTasks = `engagements/${otherEngagement}/workflow/tasks`;
        const heldId = await value(await post('', request({ title: 'Time hold scope', assigneeUserId: outsider, ordinal: 70 }), true, otherTasks));
        assert.equal(await value(await post('/' + heldId + '/suspend', { reason: 'Awaiting files', expectedRevision: 1 }, true, otherTasks)), true);
        await failure(await api('', { ...draft, taskId: heldId }, outsiderAuth), 400, 'gate.blocked');
        assert.equal(await value(await post('/' + heldId + '/cancel', { reason: 'No longer needed', expectedRevision: 2 }, true, otherTasks)), true);
        await failure(await api('', { ...draft, taskId: heldId }, outsiderAuth), 400, 'gate.blocked');
        const managerId = await value(await api('', { ...draft, taskId: first, startMinute: 660 }, managerAuth));
        assert.equal(await value(await api('/' + managerId + '/submit', {}, managerAuth)), true);
        await failure(await api('/' + managerId + '/approve', {}, managerAuth), 400, 'protected-state.denied');
        await failure(await api('/' + managerId + '/return', { reason: 'Self return' }, managerAuth), 400, 'protected-state.denied');
        const timeGet = (auth: Record<string, string>, query: Record<string, string> = {}) =>
          fetch(`http://127.0.0.1:${address.port}/api/ui/practice/time?${new URLSearchParams(query)}`, {
            headers: { cookie: auth.cookie! },
          });
        const pendingA = await value(await api('', { ...draft, startMinute: 600 }));
        const pendingB = await value(await api('', { ...draft, startMinute: 660 }));
        for (const pending of [pendingA, pendingB]) assert.equal(await value(await api('/' + pending + '/submit', {})), true);
        const otherOpen = await value(await post('', request({ title: 'Other private time task', assigneeUserId: outsider, ordinal: 71 }), true, otherTasks));
        const otherDraft = await value(await api('', { ...draft, taskId: otherOpen }, outsiderAuth));
        const otherHeld = await value(await post('', request({ title: 'Still held time task', assigneeUserId: outsider, ordinal: 72 }), true, otherTasks));
        assert.equal(await value(await post('/' + otherHeld + '/suspend', { reason: 'Still awaiting files', expectedRevision: 1 }, true, otherTasks)), true);

        const staffTime = await ok(await timeGet(staffAuth, { entriesPageSize: '1' }));
        assert.equal(staffTime.nativeNonbillableOnly, true);
        assert.equal(staffTime.isApprover, false);
        assert.equal(staffTime.nativeEngagementTasks, true);
        assert.deepEqual([staffTime.periods, staffTime.awaitingApproval], [[], []]);
        assert.deepEqual(staffTime.engagements, [{ id: engagementId, clientId, label: 'FY26 audit', mappingVersionId: null, fsliCodes: [] }]);
        const taskFacts = await db.workTask.findFirstOrThrow({ where: { id: assigned, firmId } });
        assert.deepEqual(staffTime.openTasks.find((opt: { id: string }) => opt.id === assigned), {
          id: assigned, title: 'Count petty cash', phase: taskFacts.phase, status: 'IN_PROGRESS', mappingVersionId: null, fsliCode: null,
        });
        for (const hidden of [first, heldId, otherOpen])
          assert.equal(staffTime.openTasks.some((opt: { id: string }) => opt.id === hidden), false);
        assert.equal(staffTime.myEntries.length, 1);
        const ownFirst = staffTime.myEntries[0];
        assert.equal(ownFirst.userId, staff);
        assert.equal(ownFirst.taskId, assigned);
        assert.equal(ownFirst.canCorrect, false);
        const ownCursor = staffTime.entriesPage.nextCursor;
        assert.deepEqual(staffTime.entriesPage, { pageSize: 1, hasMore: true,
          nextCursor: { workDate: ownFirst.workDate, entryId: ownFirst.id, createdAt: ownFirst.createdAt } });
        const staffNext = await ok(await timeGet(staffAuth, { entriesPageSize: '1', entriesBeforeWorkDate: ownCursor.workDate,
          entriesBeforeCreatedAt: ownCursor.createdAt, entriesBeforeEntryId: ownCursor.entryId }));
        assert.equal(staffNext.myEntries.length, 1);
        assert.notEqual(staffNext.myEntries[0].id, ownFirst.id);
        assert.equal(staffNext.myEntries[0].userId, staff);
        const staffAll = await ok(await timeGet(staffAuth));
        assert.deepEqual(new Set(staffAll.myEntries.map((row: { id: string }) => row.id)), new Set([id, pendingA, pendingB]));

        const managerTime = await ok(await timeGet(managerAuth, { approvalPageSize: '1' }));
        assert.equal(managerTime.isApprover, true);
        assert.deepEqual(managerTime.myEntries.map((row: { id: string }) => row.id), [managerId]);
        const expectedReview = [pendingA, pendingB].sort();
        assert.deepEqual(managerTime.awaitingApproval.map((row: { id: string }) => row.id), expectedReview.slice(0, 1));
        assert.equal(managerTime.awaitingApproval[0].canApprove, false);
        assert.ok((await ok(await timeGet(partnerAuth))).awaitingApproval.every((row: { canApprove: boolean }) => row.canApprove));
        const reviewCursor = managerTime.approvalPage.nextCursor;
        assert.deepEqual(managerTime.approvalPage, { pageSize: 1, hasMore: true,
          nextCursor: { workDate: draft.workDate, entryId: expectedReview[0] } });
        const managerNext = await ok(await timeGet(managerAuth, { approvalPageSize: '1', approvalAfterWorkDate: reviewCursor.workDate,
          approvalAfterEntryId: reviewCursor.entryId }));
        assert.deepEqual(managerNext.awaitingApproval.map((row: { id: string }) => row.id), expectedReview.slice(1));
        assert.deepEqual(managerNext.approvalPage, { pageSize: 1, hasMore: false, nextCursor: null });
        const outsiderTime = await ok(await timeGet(outsiderAuth));
        assert.deepEqual(outsiderTime.myEntries.map((row: { id: string }) => row.id), [otherDraft]);
        assert.deepEqual(outsiderTime.awaitingApproval, []);
        assert.ok(outsiderTime.openTasks.some((row: { id: string }) => row.id === otherOpen));
        assert.equal(outsiderTime.openTasks.some((row: { id: string }) => [assigned, otherHeld, heldId].includes(row.id)), false);
        assert.equal(await db.practiceTimeEntry.count({ where: { firmId } }), 0);
        await failure(await timeGet(staffAuth, { entriesBeforeCreatedAt: '2026-07-15T00:00:00Z' }), 400, 'request.invalid');
        await failure(await timeGet(readOnlyAuth), 403, 'scope.denied');
        await failure(await timeGet(lateAuth), 403, 'scope.denied');
        await failure(await timeGet(unassignedAuth), 403, 'scope.denied');

        const setup = { title: '  Reconcile supplier statement  ', dueDate: '2027-02-05', engagementId,
          reportingPeriodId: null, fsliCode: null, mappingVersionId: null };
        const taskCommand = (body: object, auth: Record<string, string> = staffAuth) =>
          fetch(`http://127.0.0.1:${address.port}/api/ui/practice/time/tasks`, {
            method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body),
          });
        await failure(await taskCommand(setup, { cookie: staffAuth.cookie }), 403, 'csrf.invalid');
        for (const auth of [outsiderAuth, lateAuth, readOnlyAuth, unassignedAuth]) await failure(await taskCommand(setup, auth), 403, 'scope.denied');
        for (const scope of [otherEngagement, randomUUID()]) await failure(await taskCommand({ ...setup, engagementId: scope }), 403, 'scope.denied');
        for (const change of [{ title: ' ' }, { title: 'x'.repeat(301) }, { dueDate: '2027-02-29' }, { phase: 'PLANNING' },
          { assigneeUserId: fixtureUser }, { engagementId: null }])
          await failure(await taskCommand({ ...setup, ...change }), 400, 'request.invalid');
        for (const change of [{ mappingVersionId: randomUUID(), fsliCode: 'CASH' }, { reportingPeriodId: randomUUID() }])
          await failure(await taskCommand({ ...setup, ...change }), 400, 'time.task-scope-unsupported');
        assert.equal(await db.nativePracticeTimeTask.count({ where: { firmId } }), 0);
        const timeTaskId = await value(await taskCommand(setup));
        const source = await db.nativePracticeTimeTask.findUniqueOrThrow({ where: { workTaskId: timeTaskId } });
        const native = await db.workTask.findUniqueOrThrow({ where: { id: timeTaskId } });
        assert.deepEqual([native.firmId, native.clientId, native.engagementId, native.assigneeUserId, native.phase, native.status,
          native.title, native.dueDate?.toISOString(), native.mappingVersionId, native.fsliCode],
          [firmId, clientId, engagementId, staff, 'UNASSIGNED', 'IN_PROGRESS', setup.title.trim(), '2027-02-05T00:00:00.000Z', null, null]);
        assert.deepEqual([source.createdByUserId, source.createdAt], [staff, native.createdAt]);
        assert.equal(await db.workflowTaskBinding.count({ where: { workTaskId: timeTaskId } }), 0);
        assert.ok((await ok(await timeGet(staffAuth))).openTasks.some((opt: { id: string }) => opt.id === timeTaskId));
        assert.equal((await ok(await timeGet(outsiderAuth))).openTasks.some((opt: { id: string }) => opt.id === timeTaskId), false);
        const ownTime = { ...draft, taskId: timeTaskId, workDate: '2026-07-17' };
        await failure(await api('', ownTime, outsiderAuth), 403, 'scope.denied');
        const standaloneId = await value(await api('', ownTime));
        const booked = await db.nativePracticeTimeEntry.findUniqueOrThrow({ where: { id: standaloneId } });
        assert.deepEqual([booked.workTaskId, booked.workflowTaskBindingId, booked.nativeTimeTaskId, booked.ownerUserId],
          [timeTaskId, null, timeTaskId, staff]);
        await failure(await api('', { ...ownTime, taskId: assigned }), 400, 'time.overlap');
        assert.equal(await value(await api('/' + standaloneId + '/submit', {})), true);
        assert.equal(await value(await api('/' + standaloneId + '/approve', {}, partnerAuth)), true);
        const bound = await db.workflowTaskBinding.findFirstOrThrow({ where: { firmId, workTaskId: assigned } });
        await assert.rejects(db.workflowTaskBinding.create({ data: { ...bound, workTaskId: timeTaskId, id: randomUUID(),
          sourceKey: 'MANUAL:' + randomUUID(), ordinal: 74, revision: 1n } }), /cannot gain a workflow binding/i);
        await assert.rejects(db.workTask.update({ where: { id: timeTaskId }, data: { status: 'OPEN', assigneeUserId: null } }),
          /standalone native practice time task is immutable/i);
        await assert.rejects(db.nativePracticeTimeTask.delete({ where: { workTaskId: timeTaskId } }), /append-only/i);
        await assert.rejects(db.nativePracticeTimeTask.create({ data: { ...source, workTaskId: assigned } }), /exact standalone/i);
        for (const invalid of [{ nativeTimeTaskId: null }, { nativeTimeTaskId: assigned }, { workflowTaskBindingId: bound.id }])
          await assert.rejects(db.nativePracticeTimeEntry.create({ data: { ...booked, ...invalid, id: randomUUID(), startMinute: 720 } }),
            /exact standalone|foreign key|constraint/i);
        assert.equal(await db.nativePracticeTimeEntry.count({ where: { nativeTimeTaskId: timeTaskId } }), 1);

        // Direct SQL storage regressions use an independent synthetic owner so the
        // existing staff and browser journeys retain their exact pre-change fixtures.
        {
          const owner = randomUUID();
          await db.user.create({ data: { id: owner, email: 'native-time-change-owner@example.test', role: 'PREPARER' } });
          const date = (day: number) => new Date('2026-08-' + String(day).padStart(2, '0') + 'T00:00:00.000Z');
          const at = (date: Date) => date.toISOString().replace(/\.(\d{3})Z$/, (_match, milliseconds: string) => '.' + milliseconds + '000Z');
          const addDraft = (day: number, startMinute: number) => db.$transaction(async tx => {
            const entryId = randomUUID(), createdAt = new Date(1_779_000_000_000);
            await tx.nativePracticeTimeEntry.create({ data: { ...booked, id: entryId, ownerUserId: owner, workDate: date(day),
              startMinute, durationMinutes: 60, activity: 'Original activity', narrative: 'Original narrative', createdAt } });
            await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId, sequence: 1, submissionRound: 0,
              action: 'DRAFT_CREATED', actorUserId: owner, occurredAt: createdAt } });
            return entryId;
          });
          const approveDirect = (entryId: string) => db.$transaction(async tx => {
            for (const [sequence, action, actorUserId] of [[2, 'SUBMITTED', owner], [3, 'APPROVED', fixtureUser]] as const)
              await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId, sequence,
                submissionRound: 1, action, actorUserId, occurredAt: new Date(1_779_000_000_000 + sequence) } });
          });
          const sourceEntryId = await addDraft(4, 540);
          const otherEntry = await addDraft(4, 600); // half-open intervals touch without overlap
          const current = (entryId: string) => db.nativePracticeTimeCurrent.findUniqueOrThrow({ where: { entryId } });
          const actionData = () => ({
            id: randomUUID(), firmId, clientId, engagementId, sourceEntryId, resultEntryId: sourceEntryId,
            requestId: randomUUID(), actorUserId: fixtureUser, actorEpoch: 1n, requestHash: 'a'.repeat(64),
            kind: 'EDIT_UNAPPROVED', sourceRevision: 1n, reason: 'Documented time change',
            workDate: date(5), startMinute: 541, durationMinutes: 59, activity: 'Edited activity', narrative: 'Edited narrative',
          });
          const edit = await db.nativePracticeTimeChangeReceipt.create({ data: { ...actionData(),
            beforeJson: 'injected before', sourceAfterJson: 'injected after', resultJson: 'injected result' } });
          const beforeEdit = JSON.parse(edit.beforeJson), afterEdit = JSON.parse(edit.resultJson);
          assert.equal(edit.sourceAfterJson, edit.resultJson);
          assert.deepEqual([beforeEdit.id, beforeEdit.workDate, beforeEdit.startMinute, beforeEdit.revision, beforeEdit.status,
            beforeEdit.nativeTimeTaskId, beforeEdit.workflowTaskBindingId, beforeEdit.ownerUserId, beforeEdit.assigneeUserIdSnapshot,
            beforeEdit.createdAt, beforeEdit.billable],
          [sourceEntryId, '2026-08-04', 540, '1', 'DRAFT', timeTaskId, null, owner, staff,
            at(new Date(1_779_000_000_000)), false]);
          assert.deepEqual([afterEdit.id, afterEdit.workDate, afterEdit.startMinute, afterEdit.durationMinutes,
            afterEdit.activity, afterEdit.narrative, afterEdit.revision, afterEdit.supersedesId],
          [sourceEntryId, '2026-08-05', 541, 59, 'Edited activity', 'Edited narrative', '2', null]);
          assert.equal((await db.nativePracticeTimeEntry.findUniqueOrThrow({ where: { id: sourceEntryId } })).activity, 'Original activity');
          assert.equal((await db.nativePracticeTimeEvent.count({ where: { entryId: sourceEntryId } })), 1);
          // BEFORE triggers also run on skipped INSERTs. Neither an unrelated
          // receipt ID nor an unrelated event ID may mutate the target projection.
          const beforeSkip = await current(otherEntry);
          const skippedReceipt = actionData();
          assert.equal(await db.$executeRaw`
            INSERT INTO "NativePracticeTimeChangeReceipt"
              (id,"firmId","clientId","engagementId","sourceEntryId","resultEntryId","requestId","actorUserId","actorEpoch",
               "requestHash",kind,"sourceRevision",reason,"workDate","startMinute","durationMinutes",activity,narrative)
            VALUES (${edit.id}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,
              ${otherEntry}::uuid,${otherEntry}::uuid,${skippedReceipt.requestId}::uuid,${fixtureUser}::uuid,1,
              ${skippedReceipt.requestHash},'EDIT_UNAPPROVED',1,${skippedReceipt.reason},DATE '2026-08-06',600,60,
              ${skippedReceipt.activity},${skippedReceipt.narrative})
            ON CONFLICT (id) DO NOTHING`, 0);
          assert.deepEqual(await current(otherEntry), beforeSkip);
          assert.equal(await db.nativePracticeTimeChangeReceipt.count({ where: { requestId: skippedReceipt.requestId } }), 0);
          const unrelatedOrigin = await db.nativePracticeTimeEvent.findFirstOrThrow({
            where: { firmId, entryId: sourceEntryId, sequence: 1 },
          });
          assert.equal(await db.$executeRaw`
            INSERT INTO "NativePracticeTimeEvent" (id,"firmId","entryId",sequence,"submissionRound",action,"actorUserId")
            VALUES (${unrelatedOrigin.id}::uuid,${firmId}::uuid,${otherEntry}::uuid,2,1,'SUBMITTED',${owner}::uuid)
            ON CONFLICT (id) DO NOTHING`, 0);
          assert.deepEqual(await current(otherEntry), beforeSkip);
          assert.equal(await db.nativePracticeTimeEvent.count({ where: { firmId, entryId: otherEntry } }), 1);
          await assert.rejects(db.nativePracticeTimeChangeReceipt.create({ data: actionData() }), /source revision is stale/i);
          await assert.rejects(db.nativePracticeTimeChangeReceipt.create({ data: { ...actionData(), requestId: edit.requestId } }),
            /duplicate native time-change request|unique constraint/i);
          await assert.rejects(db.nativePracticeTimeChangeReceipt.create({ data: { ...actionData(), clientId: otherClient,
            engagementId: otherEngagement, sourceRevision: 2n } }), /source scope mismatch/i);
          await assert.rejects(db.nativePracticeTimeChangeReceipt.create({ data: { ...actionData(), sourceRevision: 2n,
            resultEntryId: randomUUID() } }), /invalid native time-change source state/i);
          await assert.rejects(db.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId: sourceEntryId,
            sequence: 2, submissionRound: 0, action: 'CORRECTION_DRAFT_CREATED', actorUserId: fixtureUser } }), /invalid native time lifecycle transition/i);
          await approveDirect(sourceEntryId);
          const originalEvents = await db.nativePracticeTimeEvent.findMany({ where: { firmId, entryId: sourceEntryId }, orderBy: { sequence: 'asc' } });
          const correction = { ...actionData(), kind: 'CORRECT_APPROVED', sourceRevision: 2n, resultEntryId: randomUUID(),
            workDate: date(4), startMinute: 650, durationMinutes: 60 };
          await assert.rejects(db.nativePracticeTimeChangeReceipt.create({ data: correction }),
            /active_interval_excl|exclusion constraint|23P01/i);
          assert.deepEqual([(await current(sourceEntryId)).status, (await current(sourceEntryId)).revision, (await current(otherEntry)).status],
            ['APPROVED', 2n, 'DRAFT']);
          assert.equal(await db.nativePracticeTimeChangeReceipt.count({ where: { id: correction.id } }), 0);
          assert.equal(await db.nativePracticeTimeEntry.count({ where: { id: correction.resultEntryId } }), 0);
          // Identical interval to source succeeds only after freeing the superseded source's active reservation.
          const corrected = await db.nativePracticeTimeChangeReceipt.create({ data: {
            ...correction, workDate: date(5), startMinute: 541, durationMinutes: 59,
          } });
          const [afterSource, afterResult] = await Promise.all([current(sourceEntryId), current(corrected.resultEntryId)]);
          assert.deepEqual([afterSource.status, afterSource.revision, afterResult.status, afterResult.revision,
            afterResult.supersedesEntryId, afterResult.ownerUserId, afterResult.correctionReason],
          ['SUPERSEDED', 2n, 'DRAFT', 3n, sourceEntryId, owner, correction.reason]);
          const original = JSON.parse(corrected.beforeJson), superseded = JSON.parse(corrected.sourceAfterJson);
          const successor = JSON.parse(corrected.resultJson);
          assert.deepEqual(superseded, { ...original, status: 'SUPERSEDED' });
          assert.deepEqual([original.status, original.approvedByUserId, original.submissionRound,
            successor.id, successor.status, successor.revision, successor.supersedesId, successor.submissionRound,
            successor.approvedAt, successor.approvedByUserId, successor.submittedAt, successor.nativeTimeTaskId,
            successor.assigneeUserIdSnapshot, successor.ownerUserId, successor.narrativeVisibility, successor.billable],
          ['APPROVED', fixtureUser, 1, corrected.resultEntryId, 'DRAFT', '3', sourceEntryId, 0, null, null, null,
            timeTaskId, staff, owner, 'INTERNAL', false]);
          assert.deepEqual(await db.nativePracticeTimeEvent.findMany({ where: { firmId, entryId: sourceEntryId }, orderBy: { sequence: 'asc' } }),
            originalEvents);
          const replacementEvents = await db.nativePracticeTimeEvent.findMany({ where: { firmId, entryId: corrected.resultEntryId } });
          assert.deepEqual(replacementEvents.map(event => [event.action, event.actorUserId, event.sequence, event.submissionRound]),
            [['CORRECTION_DRAFT_CREATED', fixtureUser, 1, 0]]);
          await assert.rejects(db.nativePracticeTimeChangeReceipt.update({ where: { id: corrected.id }, data: { reason: 'Override' } }), /append-only/i);
          await assert.rejects(db.nativePracticeTimeChangeReceipt.delete({ where: { id: corrected.id } }), /append-only/i);
          await assert.rejects(db.$executeRaw`TRUNCATE TABLE "NativePracticeTimeChangeReceipt"`, /append-only/i);
        }

        // 110: exact owner / manager lifecycle, immutable receipts, and active interval replacement.
        {
          const getChange = (entryId: string, suffix = '', auth: Record<string, string> = staffAuth) =>
            fetch(`http://127.0.0.1:${address.port}/api/ui/practice/time/entries/${entryId}/changes${suffix}`,
              { headers: { cookie: auth.cookie! } });
          const doChange = (entryId: string, body: object, auth: Record<string, string> = staffAuth) =>
            api('/' + entryId + '/changes', body, auth);
          const original = await value(await api('', { ...draft, workDate: '2026-08-10' }));
          const currentChange = (entryId: string) => db.nativePracticeTimeCurrent.findUniqueOrThrow({ where: { entryId } });
          const baseRevision = (await currentChange(original)).revision;
          const edit = { requestId: randomUUID(), expectedRevision: baseRevision.toString(), kind: 'EDIT_UNAPPROVED',
            workDate: '2026-08-10', startMinute: 660, durationMinutes: 60, activity: 'Revised synthetic fieldwork',
            narrative: 'Private synthetic narrative', reason: 'Correct the initial time slot.' };
          await failure(await doChange(original, edit, outsiderAuth), 403, 'scope.denied');
          await failure(await getChange(original, '', outsiderAuth), 403, 'scope.denied');
          await failure(await getChange(original, '/requests/' + edit.requestId, readOnlyAuth), 403, 'scope.denied');
          assert.deepEqual(await ok(await getChange(original, '/requests/' + edit.requestId)), { found: false, receipt: null });
          assert.equal(await value(await doChange(original, edit)), original);
          assert.equal(await value(await doChange(original, edit)), original);
          await failure(await doChange(original, { ...edit, reason: 'Changed command bytes' }), 409, 'idempotency.conflict');
          await failure(await doChange(original, { ...edit, requestId: randomUUID() }), 409, 'revision.stale');
          const recovered = await ok(await getChange(original, '/requests/' + edit.requestId));
          assert.equal(recovered.found, true);
          const edited = recovered.receipt;
          assert.deepEqual([edited.actorId, edited.kind, edited.timeEntryId, edited.resultTimeEntryId,
            edited.sourceRevision, edited.resultRevision, edited.sourceStatusBefore, edited.sourceStatusAfter, edited.resultStatus],
          [staff, 'EDIT_UNAPPROVED', original, original, baseRevision.toString(), (baseRevision + 1n).toString(),
            'DRAFT', 'DRAFT', 'DRAFT']);
          assert.equal(edited.before.startMinute, draft.startMinute);
          assert.equal(edited.after.startMinute, edit.startMinute);
          assert.deepEqual(Object.keys(edited.after).sort(), ['activity','durationMinutes','narrative','startMinute','workDate']);
          assert.equal(Object.hasOwn(edited, 'beforeJson'), false);
          assert.deepEqual(await ok(await getChange(original, '/requests/' + edit.requestId, managerAuth)),
            { found: false, receipt: null });
          const historyAfterEdit = await ok(await getChange(original, '', managerAuth));
          assert.deepEqual(historyAfterEdit, { items: [edited], pageSize: 20, hasMore: false, nextCursor: null });
          assert.deepEqual(await ok(await getChange(original, '?beforeReceiptId=' + edited.id)),
            { items: [], pageSize: 20, hasMore: false, nextCursor: null });
          // After moving a draft in place, the old interval is free but the projected interval remains reserved.
          await value(await api('', { ...draft, workDate: edit.workDate }));
          await failure(await api('', { ...draft, workDate: edit.workDate, startMinute: 690 }), 400, 'time.overlap');
          assert.equal(await value(await api('/' + original + '/submit', {})), true);
          assert.equal(await value(await api('/' + original + '/approve', {}, partnerAuth)), true);
          const approvedRevision = (await currentChange(original)).revision;
          const correct = { ...edit, requestId: randomUUID(), expectedRevision: approvedRevision.toString(),
            kind: 'CORRECT_APPROVED', startMinute: 780, reason: 'Correct approved time without billing.' };
          const successor = await value(await doChange(original, correct, managerAuth));
          assert.notEqual(successor, original);
          assert.equal(await value(await doChange(original, correct, managerAuth)), successor);
          const immutableSource = await currentChange(original);
          const activeSuccessor = await currentChange(successor);
          assert.deepEqual([immutableSource.status, immutableSource.revision, activeSuccessor.status,
            activeSuccessor.revision, activeSuccessor.ownerUserId, activeSuccessor.startMinute],
          ['SUPERSEDED', approvedRevision, 'DRAFT', approvedRevision + 1n, staff, correct.startMinute]);
          const sponsorRecovery = await ok(await getChange(successor, '/requests/' + correct.requestId, managerAuth));
          assert.deepEqual([sponsorRecovery.found, sponsorRecovery.receipt.timeEntryId, sponsorRecovery.receipt.resultTimeEntryId,
            sponsorRecovery.receipt.sourceStatusBefore, sponsorRecovery.receipt.sourceStatusAfter, sponsorRecovery.receipt.resultStatus],
          [true, original, successor, 'APPROVED', 'SUPERSEDED', 'DRAFT']);
          assert.deepEqual((await ok(await getChange(successor))).items, [sponsorRecovery.receipt]);
          assert.deepEqual((await ok(await getChange(original))).items.map((item: { id: string }) => item.id),
            [sponsorRecovery.receipt.id, edited.id]);
          assert.deepEqual(await ok(await getChange(successor, '/requests/' + correct.requestId)), { found: false, receipt: null });
          await failure(await getChange(successor, '', outsiderAuth), 403, 'scope.denied');
          await failure(await getChange(otherDraft, '?beforeReceiptId=' + edited.id, outsiderAuth), 400, 'time.invalid');
          await value(await api('', { ...draft, workDate: edit.workDate, startMinute: edit.startMinute }));
          await failure(await api('', { ...draft, workDate: edit.workDate, startMinute: 810 }), 400, 'time.overlap');
          await failure(await doChange(successor, { ...edit, requestId: randomUUID(), expectedRevision: activeSuccessor.revision.toString(),
            startMinute: edit.startMinute }), 409, 'time.overlap');
          assert.equal(await db.nativePracticeTimeChangeReceipt.count({ where: { firmId, sourceEntryId: original } }), 2);
          // A corrected draft can re-enter review without reviving an old approval.
          await failure(await api('/' + original + '/approve', {}, partnerAuth), 400, 'protected-state.denied');
          assert.equal(await value(await api('/' + successor + '/submit', {})), true);
          assert.equal(await value(await api('/' + successor + '/return', { reason: 'Supply more detail.' }, managerAuth)), true);
          const amend = { ...edit, requestId: randomUUID(), expectedRevision: activeSuccessor.revision.toString(),
            startMinute: correct.startMinute, activity: 'Corrected detail' };
          await failure(await doChange(successor, amend, { cookie: staffAuth.cookie }), 403, 'csrf.invalid');
          assert.equal(await value(await doChange(successor, amend)), successor);
          assert.equal((await currentChange(successor)).status, 'RETURNED');
          assert.equal(await value(await api('/' + successor + '/submit', {})), true);
          assert.equal(await value(await api('/' + successor + '/approve', {}, partnerAuth)), true);
          assert.equal((await currentChange(successor)).status, 'APPROVED');
          // Resolve a replay through a later status without repeating the mutation.
          assert.equal(await value(await doChange(original, correct, managerAuth)), successor);
          assert.equal(await value(await doChange(successor, amend)), successor);

          const paged = await value(await api('', { ...draft, workDate: '2026-08-12', narrative: 'x'.repeat(2_100) }));
          const currentDraft = { ...edit, requestId: randomUUID(), workDate: '2026-08-12' };
          const simultaneous = await Promise.all([doChange(paged, currentDraft), doChange(paged, currentDraft)]);
          for (const response of simultaneous) assert.equal(await value(response), paged);
          assert.equal((await currentChange(paged)).revision, 2n);
          const firstEdit = await ok(await getChange(paged, '/requests/' + currentDraft.requestId));
          assert.equal(firstEdit.receipt.before.narrative, 'x'.repeat(2_100));
          for (let revision = 2; revision <= 21; revision++) {
            const change = { ...currentDraft, requestId: randomUUID(), expectedRevision: String(revision),
              activity: 'Recorded revision ' + revision };
            assert.equal(await value(await doChange(paged, change)), paged);
          }
          const headPage = await ok(await getChange(paged));
          assert.equal(headPage.items.length, 20);
          assert.equal(headPage.hasMore, true);
          assert.equal(headPage.nextCursor, headPage.items[19].id);
          const tailPage = await ok(await getChange(paged, '?beforeReceiptId=' + headPage.nextCursor));
          assert.deepEqual(tailPage, { items: [firstEdit.receipt], pageSize: 20, hasMore: false, nextCursor: null });
          assert.equal(new Set([...headPage.items, ...tailPage.items].map(row => row.id)).size, 21);
          // Reject a large original whose complete UTF-8 history cannot fit.
          const oversize = await value(await api('', { ...draft, workDate: '2026-08-13',
            activity: '井'.repeat(12_000), narrative: '井'.repeat(12_000) }));
          await failure(await doChange(oversize, { ...edit, requestId: randomUUID(), workDate: '2026-08-13' }), 400, 'time.invalid');
          assert.equal((await currentChange(oversize)).revision, 1n);
          assert.equal(await db.nativePracticeTimeChangeReceipt.count({ where: { sourceEntryId: oversize } }), 0);
        }


        // Give the archive and browser scenarios their own secured listener and full rate-limit window.
        await timeApp.close();
        timeApp = await timeListener();
        address = await listenTime();
        // A time-only task is still a new engagement WorkTask, even without a workflow binding.
        const otherScope = { firmId, clientId: otherClient, engagementId: otherEngagement };
        const createOther = () => taskCommand({ ...setup, engagementId: otherEngagement }, outsiderAuth);
        // A release label alone cannot prove the signed approval date.
        await db.engagement.update({ where: { id: otherEngagement }, data: { state: 'DELIVERABLE_RELEASE' } });
        await failure(await createOther(), 400, 'protected-state.denied');
        assert.deepEqual((await ok(await timeGet(outsiderAuth))).engagements, []);
        await db.engagement.update({ where: { id: otherEngagement }, data: { state: 'COMPLIANCE_COUNTDOWN' } });
        await failure(await createOther(), 400, 'protected-state.denied');
        assert.deepEqual((await ok(await timeGet(outsiderAuth))).engagements, []);
        // A deadline explicitly linked to another release cannot open the time workspace.
        await db.scheduledDeadline.create({ data: { ...otherScope, eventType: 'compliance.archive_lock_60d',
          classification: 'ENFORCEMENT', dueAt: new Date(Date.now() + 86_400_000), idempotencyKey: randomUUID(),
          payload: { finalReleaseTransitionId: randomUUID() } } });
        const unrelated = await timeGet(outsiderAuth);
        const refusedTask = await createOther();
        assert.deepEqual([(await ok(unrelated)).engagements.length, refusedTask.status], [0, 400]);
        await failure(refusedTask, 400, 'protected-state.denied');
        await db.scheduledDeadline.create({ data: { ...otherScope, eventType: 'compliance.archive_lock_60d',
          classification: 'ENFORCEMENT', dueAt: new Date(Date.now() + 86_400_000), idempotencyKey: randomUUID(), payload: {} } });
        assert.deepEqual((await ok(await timeGet(outsiderAuth))).engagements.map((e: { id: string }) => e.id), [otherEngagement]);
        assert.ok(await value(await createOther()));
        const beforeTasks = await db.workTask.count({ where: otherScope });
        const beforeOrigins = await db.nativePracticeTimeTask.count({ where: otherScope });
        await overdueArchive(db, otherScope);
        await failure(await createOther(), 400, 'protected-state.denied');
        const expiredTime = await ok(await timeGet(outsiderAuth));
        assert.deepEqual(expiredTime.engagements, []);
        assert.deepEqual(expiredTime.myEntries.map((row: { id: string }) => row.id), [otherDraft]);
        await failure(await taskCommand({ ...setup, engagementId: otherEngagement }), 403, 'scope.denied');
        assert.equal(await db.workTask.count({ where: otherScope }), beforeTasks);
        assert.equal(await db.nativePracticeTimeTask.count({ where: otherScope }), beforeOrigins);
        assert.deepEqual((await ok(await timeGet(staffAuth))).engagements, staffTime.engagements);

        if (process.env.RUN_NATIVE_TIME_BROWSER === '1') {
          await new Promise<void>((done, reject) => {
            const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
              'scripts/parity/visual.config.ts'], { env: { ...process.env, NATIVE_TIME_ORIGIN: `http://127.0.0.1:${address.port}`,
              NATIVE_TIME_STAFF_COOKIE: staffAuth.cookie.split(';')[0], NATIVE_TIME_MANAGER_COOKIE: cookie.split(';')[0],
              NATIVE_TIME_ENGAGEMENT_ID: engagementId, NATIVE_TIME_OVERDUE_ID: otherEngagement }, stdio: 'inherit' });
            child.once('error', reject);
            child.once('exit', code => code === 0 ? done() : reject(new Error('Native time browser verification failed')));
          });
          const live = await db.nativePracticeTimeEntry.findFirstOrThrow({ where: {
            firmId, engagementId, ownerUserId: staff, workDate: new Date('2026-07-16T00:00:00Z'),
            nativeTimeTaskId: { not: null },
          } });
          const browserTask = await db.workTask.findUniqueOrThrow({ where: { id: live.workTaskId } });
          assert.equal(browserTask.title, 'Standalone reconciliation');
          assert.equal(live.workflowTaskBindingId, null);
          const retained = await db.nativePracticeTimeEvent.findMany({ where: { firmId, entryId: live.id }, orderBy: { sequence: 'asc' } });
          assert.deepEqual(retained.map(item => [item.action, item.actorUserId]), [
            ['DRAFT_CREATED', staff], ['SUBMITTED', staff], ['RETURNED', fixtureUser], ['SUBMITTED', staff], ['APPROVED', fixtureUser],
          ]);
        }
        await db.engagement.update({ where: { id: otherEngagement }, data: { state: 'ARCHIVED_READ_ONLY' } });
        await failure(await createOther(), 400, 'protected-state.denied');
        assert.deepEqual((await ok(await timeGet(outsiderAuth))).engagements, []);
      } finally {
        await timeApp.close();
      }
    }

    // Staff see only the actions their authority allows.
    const staffView = (await workflowTaskWorkspace(actor(staff), engagementId, null)).tasks;
    assert.deepEqual(staffView.map(item => [item.canComplete, item.canAssign, item.canCancel]), [[true, false, false], [false, false, false]]);

    // Tasks belong to their engagement: another engagement's route never reaches them.
    await failure(await post(`/${first}/complete`, { expectedRevision: 1 }, true, `engagements/${otherEngagement}/workflow/tasks`), 403, 'scope.denied');
    await failure(await post(`/${randomUUID()}/complete`, { expectedRevision: 1 }), 403, 'scope.denied');
    await failure(await post(`/not-a-guid/complete`, { expectedRevision: 1 }), 404, 'not.found');

    // Assignment: management authority, the reviewed revision, then reassignment.
    await assert.rejects(setWorkflowTaskAssignee(actor(staff), first, staff, false, 1), refused('scope.denied'));
    await failure(await post(`/${first}/assign`, { assigneeUserId: staff, expectedRevision: 2 }), 409, 'revision.stale',
      'The workflow task changed. Refresh it and try again.');
    assert.equal(await value(await post(`/${first}/assign`, { assigneeUserId: staff, expectedRevision: 1 })), true);
    await failure(await post(`/${first}/assign`, { assigneeUserId: fixtureUser, expectedRevision: 2 }), 400, 'protected-state.denied',
      'The task is already assigned; use reassign.');
    assert.equal(await value(await post(`/${first}/reassign`, { assigneeUserId: staff, expectedRevision: 2 })), true, 'the same assignee is a no-op');
    assert.equal(await value(await post(`/${first}/reassign`, { assigneeUserId: fixtureUser, expectedRevision: 2 })), true);
    row = await task(first);
    assert.deepEqual([row.status, row.assigneeUserId, row.revision], ['IN_PROGRESS', fixtureUser, 3]);

    // Due dates: a change advances the revision; the same date is a no-op; a blank date clears it.
    await failure(await post(`/${first}/due-date`, { dueDate: 'soon', expectedRevision: 3 }), 400, 'request.invalid', 'Enter the due date as a date.');
    assert.equal(await value(await post(`/${first}/due-date`, { dueDate: '2027-01-15', expectedRevision: 3 })), true);
    assert.equal((await task(first)).revision, 3);
    assert.equal(await value(await post(`/${first}/due-date`, { dueDate: '2027-02-01', expectedRevision: 3 })), true);
    assert.equal(await value(await post(`/${first}/due-date`, { dueDate: ' ', expectedRevision: 4 })), true);
    row = await task(first);
    assert.deepEqual([row.dueDate, row.revision], [null, 5]);

    // Hold: a held task cannot be completed until it is resumed; a retry of the same hold is recovered.
    const reasonMessage = 'Review the current task revision and enter a reason of 1 to 2000 characters.';
    await failure(await post(`/${first}/suspend`, { reason: ' ', expectedRevision: 5 }), 400, 'request.invalid', reasonMessage);
    await failure(await post(`/${first}/suspend`, { reason: 'x'.repeat(2001), expectedRevision: 5 }), 400, 'request.invalid', reasonMessage);
    await failure(await post(`/${first}/resume`, { reason: 'Back', expectedRevision: 5 }), 400, 'protected-state.denied', 'The task is not on hold.');
    assert.equal(await value(await post(`/${first}/suspend`, { reason: 'Waiting for the client', expectedRevision: 5 })), true);
    assert.equal(await value(await post(`/${first}/suspend`, { reason: 'Waiting for the client', expectedRevision: 5 })), true, 'a retry is recovered');
    await failure(await post(`/${first}/suspend`, { reason: 'Different', expectedRevision: 5 }), 409, 'idempotency.conflict',
      'This hold revision was already used for different content.');
    row = await task(first);
    assert.deepEqual([row.onHold, row.canComplete, row.canSuspend, row.canResume, row.revision], [true, false, false, true, 6]);
    await failure(await post(`/${first}/complete`, { expectedRevision: 6 }), 400, 'gate.blocked', 'Resume the task before completing it.');
    assert.equal(await value(await post(`/${first}/resume`, { reason: 'Client replied', expectedRevision: 6 })), true);

    // Completion: the assignee or a manager; Staff cannot complete someone else's task.
    await assert.rejects(completeWorkflowTask(actor(staff), first, 7), refused('scope.denied', 'Only the assignee or an authorized manager can complete this task.'));
    assert.equal(await completeWorkflowTask(actor(staff), assigned, 1), true);
    assert.equal(await value(await post(`/${first}/complete`, { expectedRevision: 7 })), true);
    row = await task(first);
    assert.deepEqual([row.status, row.canReopen, row.canComplete, row.revision], ['COMPLETED', true, false, 8]);
    await failure(await post(`/${first}/assign`, { assigneeUserId: staff, expectedRevision: 8 }), 400, 'protected-state.denied', 'A closed task cannot be assigned.');
    await failure(await post(`/${first}/due-date`, { dueDate: '2027-03-01', expectedRevision: 8 }), 400, 'protected-state.denied',
      "A closed task's due date cannot be changed.");
    await failure(await post(`/${first}/cancel`, { reason: 'Not needed', expectedRevision: 8 }), 400, 'protected-state.denied',
      'Only an open or in-progress task can be cancelled.');

    // Reopening returns completed work to active work for correction, with a reason.
    await failure(await post(`/${first}/reopen`, { reason: '', expectedRevision: 8 }), 400, 'request.invalid',
      'Review the current task revision and enter a reopening reason of 1 to 2000 characters.');
    assert.equal(await value(await post(`/${first}/reopen`, { reason: 'Balance confirmation was wrong', expectedRevision: 8 })), true);
    row = await task(first);
    assert.deepEqual([row.status, row.revision], ['OPEN', 9]);

    // Cancellation clears a hold, is recovered on retry and can itself be reopened.
    await failure(await post(`/${first}/cancel`, { reason: '  ', expectedRevision: 9 }), 400, 'request.invalid',
      'Review the current task revision and enter a cancellation reason of 1 to 2000 characters.');
    await assert.rejects(cancelWorkflowTask(actor(staff), first, 'Mine', 9), refused('scope.denied'));
    assert.equal(await value(await post(`/${first}/suspend`, { reason: 'Paused', expectedRevision: 9 })), true);
    assert.equal(await value(await post(`/${first}/cancel`, { reason: 'Covered by another task', expectedRevision: 10 })), true);
    assert.equal(await value(await post(`/${first}/cancel`, { reason: 'Covered by another task', expectedRevision: 10 })), true);
    await failure(await post(`/${first}/cancel`, { reason: 'Other words', expectedRevision: 10 }), 409, 'idempotency.conflict',
      'This cancellation revision was already used for different content.');
    row = await task(first);
    assert.deepEqual([row.status, row.onHold, row.canReopen, row.revision], ['CANCELLED', false, true, 11]);
    await failure(await post(`/${first}/complete`, { expectedRevision: 11 }), 400, 'protected-state.denied', 'A cancelled task cannot be completed.');
    assert.equal(await value(await post(`/${first}/reopen`, { reason: 'Still needed after all', expectedRevision: 11 })), true);

    const lastRequest = request();
    const pendingId = await value(await post('', lastRequest));
    const pending = await task(pendingId);
    assert.equal(pending.canChangeDueDate, true);
    const dependencies = () => get(`/${pendingId}/dependencies`).then(ok);
    assert.equal((await dependencies()).canManage, true);
    const checkQueue = async (writable: boolean) => {
      const page = await ok(await get(`?view=TEAM&pageSize=100&engagementFilterId=${engagementId}`, 'work/tasks'));
      const item = page.tasks.find((row: { taskId: string }) => row.taskId === pendingId);
      assert.ok(item);
      assert.equal(item.revision, pending.revision);
      assert.equal(item.canChangeDueDate, writable);
      if (!writable) {
        for (const row of page.tasks) {
          for (const action of ['canAssign', 'canCancel', 'canChangeDueDate', 'canComplete', 'canReopen', 'canResume', 'canSuspend']) {
            assert.equal(row[action], false, action);
          }
        }
      }
    };
    await checkQueue(true);
    await db.engagement.update({ where: { id: engagementId }, data: { state: 'DELIVERABLE_RELEASE' } });
    await checkQueue(false);
    assert.equal((await task(pendingId)).canChangeDueDate, false);
    await failure(await post(`/${pendingId}/due-date`, { dueDate: '2027-03-01', expectedRevision: pending.revision }), 400, 'protected-state.denied');
    // Completed work in a completed engagement stays completed.
    await db.$executeRawUnsafe('UPDATE "Engagement" SET state = $1 WHERE id = $2::uuid', 'COMPLIANCE_COUNTDOWN', engagementId)
      .catch(() => db.engagement.update({ where: { id: engagementId }, data: { state: 'COMPLIANCE_COUNTDOWN' } as never }));
    await failure(await post(`/${assigned}/reopen`, { reason: 'Recount', expectedRevision: 2 }), 400, 'protected-state.denied',
      'Completed work in a completed or closed engagement cannot be reopened.');

    // The activity timeline: newest first, keyset paged, with each event at its revision.
    await failure(await get(`/${first}/activity?pageSize=0`), 400, 'workflow.activity-invalid',
      'Choose a page size from 1 to 100 and complete both date and cursor values when supplied.');
    await failure(await get(`/${first}/activity?from=2026-01-01&to=2026-12-31`), 400, 'workflow.activity-invalid',
      'Choose a UTC date range no longer than 90 days.');
    await failure(await get(`/${first}/activity?from=2026-12-01`), 400, 'workflow.activity-invalid');
    await failure(await get(`/${first}/activity?pageSize=x`), 400, 'request.invalid');
    const page = await ok(await get(`/${first}/activity?pageSize=5`));
    assert.equal(page.hasMore, true);
    assert.deepEqual(page.events.map((event: { kind: string; taskRevision: number }) => [event.kind, event.taskRevision]), [
      ['TASK_REOPENED', 12], ['TASK_CANCELLED', 11], ['TASK_SUSPENDED', 10], ['TASK_REOPENED', 9], ['TASK_COMPLETED', 8],
    ]);
    assert.equal(page.events[1].reason, 'Covered by another task');
    assert.equal(page.events[1].sourceLabel, 'Operational Task');
    assert.equal(page.events[1].actorDisplayName, 'Mia Manager');
    const rest = await ok(await get(`/${first}/activity?pageSize=100&afterOccurredAt=${encodeURIComponent(page.nextCursor.occurredAt)}&afterActivityId=${page.nextCursor.activityId}`));
    assert.equal(rest.hasMore, false);
    assert.equal(rest.nextCursor, null);
    assert.deepEqual(rest.events.map((event: { kind: string; taskRevision: number }) => [event.kind, event.taskRevision]), [
      ['TASK_RESUMED', 7], ['TASK_SUSPENDED', 6], ['TASK_DUE_DATE_CHANGED', 5], ['TASK_DUE_DATE_CHANGED', 4], ['TASK_REASSIGNED', 3],
      ['TASK_ASSIGNED', 2], ['TASK_CREATED', 1],
    ]);
    assert.deepEqual([rest.events[2].previousDueDate, rest.events[2].newDueDate], ['2027-02-01', null]);
    assert.equal(rest.events[4].assigneeDisplayName, 'Mia Manager');
    const assignedHistory = await ok(await get(`/${assigned}/activity`));
    const creation = assignedHistory.events.slice(-2);
    assert.deepEqual(creation.map((event: { kind: string }) => event.kind), ['TASK_ASSIGNED', 'TASK_CREATED']);
    assert.equal(Date.parse(creation[0].occurredAt) - Date.parse(creation[1].occurredAt), 1);

    assert.equal((await task(pendingId)).canChangeDueDate, false, 'missing countdown evidence blocks editing');
    await checkQueue(false);
    await db.scheduledDeadline.create({ data: { firmId, clientId, engagementId, eventType: 'compliance.archive_lock_60d',
      classification: 'ENFORCEMENT', dueAt: new Date(Date.now() + 86_400_000), idempotencyKey: randomUUID(),
      payload: { finalReleaseTransitionId: randomUUID() } } });
    assert.equal((await task(pendingId)).canChangeDueDate, false, 'an unrelated release cannot open editing');
    await checkQueue(false);
    await failure(await post(`/${pendingId}/due-date`, { dueDate: '2027-03-01', expectedRevision: pending.revision }), 400, 'protected-state.denied');
    await db.scheduledDeadline.create({ data: { firmId, clientId, engagementId, eventType: 'compliance.archive_lock_60d',
      classification: 'ENFORCEMENT', dueAt: new Date(Date.now() + 86_400_000), idempotencyKey: randomUUID(), payload: {} } });
    await checkQueue(true);
    await overdueArchive(db, { firmId, clientId, engagementId });
    await checkQueue(false);
    const protectedTask = await task(pendingId);
    assert.equal(protectedTask.canChangeDueDate, false);
    assert.equal(protectedTask.canAssign || protectedTask.canComplete || protectedTask.canCancel || protectedTask.canSuspend, false);
    assert.equal(await value(await post('', lastRequest)), pendingId);
    await failure(await post('', request()), 400, 'protected-state.denied');
    await failure(await post(`/${pendingId}/due-date`, { dueDate: '2027-03-01', expectedRevision: pending.revision }), 400, 'protected-state.denied');
    await failure(await post(`/${pendingId}/complete`, { expectedRevision: pending.revision }), 400, 'protected-state.denied');
    await failure(await post(`/${pendingId}/suspend`, { expectedRevision: pending.revision, reason: 'Pending files' }), 400, 'protected-state.denied');
    assert.equal((await dependencies()).canManage, false);
    await failure(await post(`/${pendingId}/dependencies`, {
      predecessorTaskId: first, required: true, reason: 'Overdue dependency change', idempotencyKey: randomUUID(),
      expectedRevision: pending.revision, expectedPredecessorRevision: (await task(first)).revision,
    }), 400, 'protected-state.denied');
    assert.equal((await task(pendingId)).revision, pending.revision);

    await db.engagement.update({ where: { id: engagementId }, data: { state: 'ARCHIVED_READ_ONLY' } });
    await checkQueue(false);

    // The database keeps tasks, bindings and activity: no delete, no rewrite and no skipped revision.
    await assert.rejects(db.$executeRawUnsafe('DELETE FROM "WorkTask" WHERE id = $1::uuid', first));
    await assert.rejects(db.$executeRawUnsafe('DELETE FROM "WorkflowTaskActivity" WHERE "workTaskId" = $1::uuid', first));
    await assert.rejects(db.$executeRawUnsafe('UPDATE "WorkflowTaskActivity" SET reason = $1 WHERE "workTaskId" = $2::uuid', 'x', first));
    await assert.rejects(db.$executeRawUnsafe('UPDATE "WorkflowTaskBinding" SET revision = revision + 2 WHERE "workTaskId" = $1::uuid', first));
    await assert.rejects(db.$executeRawUnsafe('UPDATE "WorkTask" SET "engagementId" = $1::uuid WHERE id = $2::uuid', otherEngagement, first));
  } finally {
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'false';
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

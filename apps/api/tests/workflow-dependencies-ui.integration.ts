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

test('workflow task dependencies are amended append-only, stay acyclic and gate completion and reopening', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_wfd').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-wfd-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'false';
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, WorkflowTasksUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      createWorkflowTask, cancelWorkflowTask, workflowDependencyWorkspace, workflowDependencyReceipt, changeWorkflowDependency,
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
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkflowTasksUiController], providers: [StaffSessionGuard] })(TasksModule);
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


    const create = (title: string, ordinal: number) => createWorkflowTask(actor(fixtureUser), engagementId, {
      title, phase: 'AUDIT_FIELDWORK', ordinal, dueDate: null, plannedEffortMinutes: null, assigneeUserId: null, mappingVersionId: null,
      fsliCode: null, assignedRole: null, idempotencyKey: randomUUID(),
    });
    const change = (predecessorTaskId: string, required: boolean, expectedRevision: number, expectedPredecessorRevision: number,
      overrides: Record<string, unknown> = {}) => ({
      predecessorTaskId, required, expectedRevision, expectedPredecessorRevision, reason: ' Confirm bank first ', idempotencyKey: randomUUID(), ...overrides,
    });

    const a = await create('Request bank confirmations', 10);
    const b = await create('Agree bank confirmations', 20);
    const c = await create('Conclude on cash', 30);
    const other = await createWorkflowTask(actor(fixtureUser), otherEngagement, {
      title: 'Other', phase: 'AUDIT_FIELDWORK', ordinal: 10, dueDate: null, plannedEffortMinutes: null, assigneeUserId: null,
      mappingVersionId: null, fsliCode: null, assignedRole: null, idempotencyKey: randomUUID(),
    });

    // The experience is off by default: every dependency route answers 404.
    await failure(await get(`/${b}/dependencies`), 404, 'not.found');
    await failure(await post(`/${b}/dependencies`, change(a, true, 1, 1)), 404, 'not.found');
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'true';

    const empty = await ok(await get(`/${b}/dependencies`));
    assert.deepEqual(empty.references, []);
    assert.equal(empty.canManage, true);
    assert.equal(empty.taskRevision, 1);
    assert.deepEqual(empty.tasks.map((t: { taskId: string }) => t.taskId), [a, b, c]);
    assert.deepEqual(Object.keys(empty.tasks[0]).sort(), ['bindingId', 'revision', 'status', 'taskId', 'title']);
    await failure(await get(`/${other}/dependencies`), 403, 'scope.denied', 'Access denied.');
    await failure(await get('/nope/dependencies'), 404, 'not.found');
    const staffView = await workflowDependencyWorkspace(actor(staff), engagementId, b);
    assert.equal(staffView.canManage, false);
    for (const user of [admin, readOnly, outsider, unassigned])
      await assert.rejects(workflowDependencyWorkspace(actor(user), engagementId, b), refused('scope.denied'));

    // Validation, CSRF, authority, revisions and the source's refusals.
    const invalid = 'Choose a different predecessor and review both task revisions and a reason.';
    await failure(await post(`/${b}/dependencies`, change(a, true, 1, 1), false), 403, 'csrf.invalid');
    await failure(await post(`/${b}/dependencies`, change(b, true, 1, 1)), 400, 'request.invalid', invalid);
    await failure(await post(`/${b}/dependencies`, change(a, true, 1, 1, { reason: '   ' })), 400, 'request.invalid', invalid);
    await failure(await post(`/${b}/dependencies`, change(a, true, 1, 1, { reason: 'x'.repeat(1001) })), 400, 'request.invalid', invalid);
    await failure(await post(`/${b}/dependencies`, change(a, true, 0, 1)), 400, 'request.invalid', invalid);
    await failure(await post(`/${b}/dependencies`, change(a, true, 1, 1, { idempotencyKey: undefined })), 400, 'request.invalid', invalid);
    await failure(await post(`/${b}/dependencies`, change(a, true, 1, 1, { required: 'yes' })), 400, 'request.invalid');
    await failure(await post(`/${b}/dependencies`, change(other, true, 1, 1)), 403, 'scope.denied');
    await assert.rejects(changeWorkflowDependency(actor(staff), engagementId, b, change(a, true, 1, 1)), refused('scope.denied'));
    for (const user of [admin, unassigned])
      await assert.rejects(changeWorkflowDependency(actor(user), engagementId, b, change(a, true, 1, 1)), refused('scope.denied'));
    await failure(await post(`/${b}/dependencies`, change(a, true, 2, 1)), 409, 'revision.stale', 'A task changed. Refresh and review both references again.');
    await failure(await post(`/${b}/dependencies`, change(a, false, 1, 1)), 400, 'protected-state.denied', 'This dependency already has the requested state.');

    // Require A before B; a retry with the same key answers the first change and different content conflicts.
    const first = change(a, true, 1, 1);
    const receipt = await value(await post(`/${b}/dependencies`, first));
    assert.equal(receipt.taskRevision, 2);
    assert.equal(receipt.idempotencyKey, first.idempotencyKey);
    assert.deepEqual(await value(await post(`/${b}/dependencies`, first)), receipt);
    await failure(await post(`/${b}/dependencies`, { ...first, reason: 'Different' }), 409, 'idempotency.conflict', 'This dependency key was used for different reviewed content.');
    assert.deepEqual(await ok(await get(`/${b}/dependencies/receipts/${first.idempotencyKey}`)), receipt);
    await failure(await get(`/${b}/dependencies/receipts/${randomUUID()}`), 400, 'gate.blocked', 'No saved dependency change was found. Keep its recovery key; no change was resent.');
    await assert.rejects(workflowDependencyReceipt(actor(staff), engagementId, b, first.idempotencyKey), refused('scope.denied'));
    const required = await ok(await get(`/${b}/dependencies`));
    assert.equal(required.taskRevision, 2);
    assert.deepEqual(required.references, [{ predecessorTaskId: a, required: true, version: 1, reason: 'Confirm bank first' }]);

    // C requires B, so C -> A would close a cycle.
    await value(await post(`/${c}/dependencies`, change(b, true, 1, 2)));
    await failure(await post(`/${a}/dependencies`, change(c, true, 1, 2)), 400, 'gate.blocked', 'The reviewed dependency would create a cycle or exceed the complete-graph bound.');

    // List and exact detail share the same live evaluator. Assert each row, not just
    // the first returned task, and ensure the adjacent engagement stays outside this list.
    const assertChain = async (expected: readonly [number, boolean][]) => {
      const { tasks } = await ok(await get(''));
      assert.deepEqual(tasks.map((t: { id: string; unmetTaskDependencies: number; canComplete: boolean }) =>
        [t.id, t.unmetTaskDependencies, t.canComplete]), [a, b, c].map((id, i) => [id, ...expected[i]]));
    };
    const blocked = await task(b);
    assert.equal(blocked.unmetTaskDependencies, 1);
    assert.equal(blocked.canComplete, false);
    await assertChain([[0, true], [1, false], [1, false]]);
    const notCurrent = 'A required prerequisite is not currently complete. Resolve its current evidence before completing this task.';
    await failure(await post(`/${b}/complete`, { expectedRevision: 2 }), 400, 'gate.blocked', notCurrent);
    await value(await post(`/${a}/complete`, { expectedRevision: 1 }));
    assert.equal((await task(a)).canReopen, true, 'An open dependent does not prevent reopening');
    assert.equal((await task(b)).unmetTaskDependencies, 0);
    assert.equal((await task(b)).canComplete, true);
    await assertChain([[0, false], [0, true], [1, false]]);
    await value(await post(`/${b}/complete`, { expectedRevision: 2 }));
    assert.equal((await task(c)).unmetTaskDependencies, 0);
    await assertChain([[0, false], [0, false], [0, true]]);

    // Exact-task and whole-engagement reads must show the same actionable correction order.
    assert.equal((await task(a)).canReopen, false, 'A completed dependent must be reopened first');
    assert.equal((await task(b)).canReopen, true);
    assert.deepEqual((await ok(await get(''))).tasks.map((row: {id: string; canReopen: boolean}) => [row.id, row.canReopen]),
      [[a, false], [b, true], [c, false]]);
    if (process.env.RUN_NATIVE_TASK_REOPEN_READ_BROWSER === '1') {
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
          '--grep', 'Exact task reads preserve dependency reopening order'], {
          env: { ...process.env, RUN_NATIVE_QUEUE_BROWSER: '1', NATIVE_QUEUE_ORIGIN: origin,
            NATIVE_QUEUE_REOPEN_COOKIE: 'auditsphere_session=' + jar.get('auditsphere_session'),
            NATIVE_QUEUE_REOPEN_ENGAGEMENT: engagementId, NATIVE_QUEUE_REOPEN_BLOCKED: a, NATIVE_QUEUE_REOPEN_ELIGIBLE: b },
          stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Exact task reopen-read browser verification failed')));
      });
    }

    // A closed successor's ordering is protected, and A cannot be reopened while B, which requires it, is completed.
    await failure(await post(`/${b}/dependencies`, change(a, false, 3, 2)), 400, 'protected-state.denied', 'Closed successors and cancelled required predecessors cannot be changed.');
    assert.equal((await ok(await get(`/${b}/dependencies`))).canManage, false);
    await failure(await post(`/${a}/reopen`, { reason: 'Recheck', expectedRevision: 2 }), 400, 'gate.blocked', 'A task that depends on this one is already completed. Reopen the dependent task first.');
    await value(await post(`/${b}/reopen`, { reason: 'Recheck', expectedRevision: 3 }));
    assert.equal((await task(a)).canReopen, true, 'Reopening the dependent restores the predecessor action');
    await value(await post(`/${a}/reopen`, { reason: 'Recheck', expectedRevision: 2 }));
    // With A open again, B is no longer completable.
    assert.equal((await task(b)).unmetTaskDependencies, 1);

    // Withdrawing the edge keeps the history; a cancelled task cannot become a required predecessor.
    await value(await post(`/${b}/dependencies`, change(a, false, 4, 3, { reason: 'Not needed' })));
    const withdrawn = await ok(await get(`/${b}/dependencies`));
    assert.deepEqual(withdrawn.references, [{ predecessorTaskId: a, required: false, version: 2, reason: 'Not needed' }]);
    assert.equal((await task(b)).unmetTaskDependencies, 0);
    await cancelWorkflowTask(actor(fixtureUser), a, 'Covered elsewhere', 3);
    assert.equal((await task(a)).canReopen, true, 'An ordinary cancelled task remains eligible to reopen');
    await failure(await post(`/${b}/dependencies`, change(a, true, 5, 4)), 400, 'protected-state.denied', 'Closed successors and cancelled required predecessors cannot be changed.');
    const history = await ok(await get(`/${b}/activity`));
    assert.equal(history.events.filter((event: { kind: string }) => event.kind === 'TASK_DEPENDENCIES_CHANGED').length, 2);

    // The database keeps amendments append-only, toggling, revision-bound and acyclic.
    await assert.rejects(db.$executeRawUnsafe('UPDATE "WorkflowTaskDependencyRevision" SET reason = $1', 'x'));
    await assert.rejects(db.$executeRawUnsafe('DELETE FROM "WorkflowTaskDependencyRevision"'));
    const bindingOf = async (taskId: string) => (await db.workflowTaskBinding.findFirst({ where: { workTaskId: taskId } }))!;
    const [bb, cb] = [await bindingOf(b), await bindingOf(c)];
    const insert = (predecessor: { id: string; revision: bigint }, successor: { id: string; revision: bigint }, version: number, requiredFlag: boolean) =>
      db.$executeRawUnsafe(`INSERT INTO "WorkflowTaskDependencyRevision" ("id", "firmId", "clientId", "engagementId", "predecessorBindingId",
        "successorBindingId", "version", "required", "taskRevision", "predecessorRevision", "reason", "actorUserId", "idempotencyKey", "requestDigest", "occurredAt")
        VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9, $10, 'x', $11::uuid, $12::uuid, $13, now())`,
        randomUUID(), firmId, clientId, engagementId, predecessor.id, successor.id, version, requiredFlag, successor.revision, predecessor.revision,
        fixtureUser, randomUUID(), 'a'.repeat(64));
    await assert.rejects(insert(cb, bb, 1, false));
    await assert.rejects(insert(bb, cb, 2, true));
    await assert.rejects(insert(cb, bb, 1, true));
  } finally {
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'false';
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

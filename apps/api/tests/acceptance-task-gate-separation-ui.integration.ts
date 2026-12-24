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
 * Revision 2.3 AC-51 (CTRL-02, UX-01): every ordinary task can be finished while a professional, risk or payment gate
 * is still blocked. The engagement dashboard reports task progress and gate readiness as separate facts, never shows
 * 100% while a gate is open, and finishing the tasks never advances, or lets anyone directly advance, the lifecycle.
 */
test('[AC-51] finishing every ordinary task leaves the blocked gate visible and the lifecycle where it was', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_acceptance_ac51')
    .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-ac51-token', AUTH_PROVIDER: 'development', WORKFLOW_EXPERIENCE_ENABLED: 'true' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, WorkspaceUiController, WorkflowTasksUiController, StaffSessionController, StaffSignInController,
      StaffSessionGuard, applyLifecycleCommand, lifecycleGates } = server;
    disconnect = () => db.$disconnect();

    // The signed-in user is a firm-wide Manager (REVIEWER) who may work, manage tasks and read engagement detail.
    // The engagement is a real Financial Statement Audit for an exact period, still at lead intake: no discovery
    // opportunity and no Partner acceptance decision exist, so the professional acceptance gate is blocked.
    const firmId = randomUUID(), clientId = randomUUID(), staff = randomUUID(), partner = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Gate separation firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Gate separation client WLL' } as never });
    await db.user.createMany({ data: [
      { id: fixtureUser, email: 'mia@ac51.test', displayName: 'Mia Manager', role: 'REVIEWER' },
      { id: staff, email: 'sam@ac51.test', displayName: 'Sam Staff', role: 'PREPARER' },
      { id: partner, email: 'pia@ac51.test', displayName: 'Pia Partner', role: 'APPROVER' },
    ] });
    const engagement = await db.engagement.create({ data: {
      firmId, clientId, name: 'FY2026 audit', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
      periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'),
    } });
    const engagementId = engagement.id;
    const scope = { firmId, clientId, engagementId };
    assert.equal(engagement.state, 'LEAD_INGESTION');
    const grant = (userId: string, capability: string, extra: Record<string, string> = {}) =>
      db.roleGrant.create({ data: { userId, capability, firmId, grantedBy: fixtureUser, reason: 'AC-51 staffing', ...extra } as never });
    await grant(fixtureUser, 'FIELDWORK_WRITE');
    await grant(fixtureUser, 'REVIEW_RESOLVE');
    await grant(fixtureUser, 'ENGAGEMENT_READ');
    await grant(staff, 'FIELDWORK_WRITE', { clientId });
    await db.membership.createMany({ data: [
      { ...scope, userId: partner, role: 'APPROVER' },
      { ...scope, userId: fixtureUser, role: 'REVIEWER' },
      { ...scope, userId: staff, role: 'PREPARER' },
    ] });
    await grant(partner, 'LIFECYCLE_COMMAND', { clientId, engagementId });

    class AcceptanceModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, WorkflowTasksUiController],
      providers: [StaffSessionGuard] })(AcceptanceModule);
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
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const get = (path: string) => fetch(`${origin}/api/ui/engagements/${engagementId}/${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown) => fetch(`${origin}/api/ui/engagements/${engagementId}/${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, ...xsrf, 'content-type': 'application/json' },
    });

    // Ordinary operational tasks for the onboarding and planning phases, one of them optional work assigned to staff.
    const create = async (title: string, phase: string, ordinal: number, assigneeUserId: string | null = null) =>
      (await ok(await post('workflow/tasks', {
        title, phase, ordinal, dueDate: '2027-01-15', plannedEffortMinutes: 60, assignedRole: null,
        assigneeUserId, fsliCode: null, mappingVersionId: null, idempotencyKey: randomUUID(),
      }))).value as string;
    const taskIds = [
      await create('Collect the signed client information form', 'CLIENT_ONBOARDING', 10),
      await create('Book the planning meeting with the client', 'CLIENT_ONBOARDING', 20, staff),
      await create('Prepare the draft timetable', 'AUDIT_PLANNING', 10),
    ];

    const lifecycle = await ok(await get('lifecycle'));
    assert.equal(lifecycle.summary.canonicalStage, 'LEAD_INGESTION');
    assert.equal(lifecycle.summary.stageIndex, 1);
    const gate = 'A confirmed discovery opportunity for this client, service route, and reporting period is required before professional acceptance or commercial work.';
    assert.deepEqual(lifecycle.summary.blockedReasons, [gate]);

    const before = await ok(await get('progress'));
    assert.deepEqual([before.canonicalStage, before.stageIndex, before.applicableRequired, before.completedRequired,
      before.percentComplete, before.gateOpen, before.gates], ['LEAD_INGESTION', 1, 3, 0, 0, true, [gate]]);
    assert.equal(before.nextAction, 'Collect the signed client information form', 'with work outstanding the next action is the next task');

    // Finish every ordinary task through the ordinary task command.
    const tasks = async () => (await ok(await get('workflow/tasks'))).tasks as { id: string; revision: number; status: string }[];
    for (const id of taskIds) {
      const row = (await tasks()).find(task => task.id === id)!;
      assert.deepEqual(await ok(await post(`workflow/tasks/${id}/complete`, { expectedRevision: row.revision })), { value: true });
    }
    assert.deepEqual((await tasks()).map(task => task.status), ['COMPLETED', 'COMPLETED', 'COMPLETED']);

    // Task progress is complete, but the dashboard still reports the blocked gate as a separate fact: the percentage is
    // capped below 100 while a gate is open, the gate list is unchanged, and the next action is the gate, not a task.
    const after = await ok(await get('progress'));
    assert.deepEqual([after.applicableRequired, after.completedRequired, after.pendingRequired, after.blockedRequired],
      [3, 3, 0, 0]);
    assert.equal(after.percentComplete, 99);
    assert.equal(after.gateOpen, true);
    assert.deepEqual(after.gates, [gate]);
    assert.equal(after.nextAction, gate);
    assert.deepEqual([after.canonicalStage, after.stageIndex, after.evaluationComplete], ['LEAD_INGESTION', 1, true]);
    assert.ok(after.steps.every((step: { state: string }) => step.state === 'COMPLETED'));

    // Finishing tasks wrote no lifecycle transition and did not touch the engagement state or version.
    const unchanged = await db.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { state: true, version: true } });
    assert.deepEqual(unchanged, { state: 'LEAD_INGESTION', version: engagement.version });
    assert.equal(await db.engagementTransition.count({ where: { engagementId } }), 0);
    assert.deepEqual((await ok(await get('lifecycle'))).summary.blockedReasons, [gate]);

    // A payment-style hold placed on top shows as one more gate, and the task figures stay exactly as they were.
    const hold = await db.engagementHold.create({ data: {
      id: randomUUID(), ...scope, kind: 'PAYMENT', reason: 'Advance payment query', createdAt: new Date(),
    } });
    const held = await ok(await get('progress'));
    assert.deepEqual(held.gates, [gate, 'An engagement hold remains open.']);
    assert.deepEqual([held.completedRequired, held.percentComplete, held.gateOpen], [3, 99, true]);
    await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });

    // Direct lifecycle advancement is refused. The only command offered from lead intake still reports its unmet
    // evidence, and asking for it anyway, or for a later stage, is rejected without changing the engagement.
    const gates = await lifecycleGates(engagementId, partner);
    assert.deepEqual(gates.commands.map(command => [command.command, command.ready]), [['OPEN_PROPOSAL', false]]);
    assert.ok(gates.commands[0].unmet.length > 0);
    await assert.rejects(applyLifecycleCommand(engagementId, partner, {
      command: 'OPEN_PROPOSAL', expectedVersion: engagement.version, idempotencyKey: randomUUID(),
    }), (error: Error) => error.message.startsWith(`${gates.commands[0].unmet[0].code}:`));
    await assert.rejects(applyLifecycleCommand(engagementId, partner, {
      command: 'START_FIELDWORK', expectedVersion: engagement.version, idempotencyKey: randomUUID(),
    }), /Command START_FIELDWORK is not valid from LEAD_INGESTION/);
    assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { state: true, version: true } }),
      { state: 'LEAD_INGESTION', version: engagement.version });
    assert.equal(await db.engagementTransition.count({ where: { engagementId } }), 0);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

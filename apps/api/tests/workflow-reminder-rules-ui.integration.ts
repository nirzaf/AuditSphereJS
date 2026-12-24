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

test('workflow reminder rules move from a Partner draft through independent review to a published, suspendable policy', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_wrr').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-wrr-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'false';
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, WorkflowReminderRulesUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      listWorkflowReminderRules, publishWorkflowReminderRule, reviewWorkflowReminderRule, saveWorkflowReminderRuleDraft,
      suspendWorkflowReminderRule, workflowReminderRuleDraftInput, workflowReminderRuleReceipt, workflowReminderRuleRevision,
    } = server;
    disconnect = () => db.$disconnect();

    // A firm-wide APPROVER is the source Partner (D-P14) and configures rules; any staff member with a current firm-wide
    // read grant reads them, the operational ADMIN included (source ReadRoles); ADMIN never configures (D-P10).
    const firmId = randomUUID(), otherFirm = randomUUID();
    const partner2 = randomUUID(), preparer = randomUUID(), admin = randomUUID(), scopedOnly = randomUUID(), clientId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Reminder firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'pia@example.test', displayName: 'Pia Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: partner2, email: 'pax@example.test', displayName: 'Pax Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: preparer, email: 'sam@example.test', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: admin, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: scopedOnly, email: 'cal@example.test', displayName: 'Cal Client', role: 'APPROVER' } });
    const grant = (userId: string, reason: string, scope: Record<string, string> = {}) =>
      db.roleGrant.create({ data: { userId, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason, ...scope } as never });
    await grant(fixtureUser, 'firm partner');
    await grant(partner2, 'firm partner');
    await grant(preparer, 'firm staff');
    await grant(admin, 'operations');
    await grant(scopedOnly, 'one client', { clientId });
    const actor = (userId: string, firm = firmId) => ({ sessionId: randomUUID(), userId, firmId: firm, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class RulesModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkflowReminderRulesUiController], providers: [StaffSessionGuard] })(RulesModule);
      return RulesModule;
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
    const base = 'practice/reminder-rules';
    const get = (path: string) => fetch(`${origin}/api/ui/${base}${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown, withXsrf = true) => fetch(`${origin}/api/ui/${base}${path}`, {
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

    const definition = (overrides: Record<string, unknown> = {}) => ({
      name: 'Task due reminder', sourceKind: 'task_due', recipientKind: ' responsible_staff ', offsetDays: -2, repeatEveryDays: 1,
      maxScheduledWindowCount: 3, timeZoneId: 'Asia/Qatar', quietHoursStart: '20:00', quietHoursEnd: '07:00',
      effectiveFromUtc: '2026-12-20T09:30:00+03:00', ...overrides,
    });
    const requestKey = randomUUID();

    // The experience is off by default, as in the source: every route answers 404.
    await failure(await get(''), 404, 'not.found');
    await failure(await post('/drafts', { definition: definition(), requestKey }), 404, 'not.found');
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'true';

    // Reads: firm-wide staff and Partners; a client-scoped grant reads nothing. Execution is not served (D-P29).
    assert.deepEqual(await ok(await get('')), { executionEnabled: false, canManage: true, items: [], hasMore: false, nextCursor: null });
    assert.equal((await listWorkflowReminderRules(actor(admin), null, 25)).canManage, false);
    assert.equal((await listWorkflowReminderRules(actor(preparer), null, 25)).canManage, false);
    await assert.rejects(listWorkflowReminderRules(actor(scopedOnly), null, 25), refused('scope.denied', 'Access denied.'));
    await failure(await get('?pageSize=0'), 400, 'request.invalid', 'Provide the complete rule cursor and a page size from 1 to 100.');
    await failure(await get(`?afterRuleId=${randomUUID()}`), 400, 'request.invalid', 'Provide the complete rule cursor and a page size from 1 to 100.');
    await failure(await get('?pageSize=ten'), 400, 'request.invalid');
    await failure(await get(`/${randomUUID()}/revisions/not-a-guid`), 404, 'not.found');
    assert.equal((await get(`/${randomUUID()}/executions`)).status, 404);

    // Drafting: Partners only, the source's validation, the CSRF check and a request key.
    await failure(await post('/drafts', { definition: definition(), requestKey }, false), 403, 'csrf.invalid');
    await assert.rejects(saveWorkflowReminderRuleDraft(actor(admin), workflowReminderRuleDraftInput({ definition: definition(), requestKey })),
      refused('scope.denied'));
    await failure(await post('/drafts', { requestKey }), 400, 'workflow.reminder.invalid', 'Provide every required reminder rule field.');
    await failure(await post('/drafts', { definition: definition({ maxScheduledWindowCount: null }), requestKey }), 400, 'workflow.reminder.invalid',
      'A repeating reminder rule requires an explicit maximum scheduled-window count from 1 to 100.');
    await failure(await post('/drafts', { definition: definition({ offsetDays: 400 }), requestKey }), 400, 'workflow.reminder.invalid',
      'Enter a name, supported source and recipient, bounded thresholds, timezone, quiet hours, and effective date.');
    await failure(await post('/drafts', { definition: definition({ timeZoneId: 'Mars/Olympus' }), requestKey }), 400, 'workflow.reminder.invalid',
      'Choose a supported timezone.');
    await failure(await post('/drafts', { definition: definition({ offsetDays: null }), requestKey }), 400, 'request.invalid');
    await failure(await post('/drafts', { definition: definition({ effectiveFromUtc: '2026-12-20T09:30:00' }), requestKey }), 400, 'request.invalid');
    for (const effectiveFromUtc of ['2026-12-20T09:60:00Z', '2026-12-20T09:15:00+14:01', '0001-01-01T00:01:00+01:00']) {
      await failure(await post('/drafts', { definition: definition({ effectiveFromUtc }), requestKey }), 400, 'request.invalid');
      const cursor = new URLSearchParams({ afterCreatedAt: effectiveFromUtc, afterRuleId: randomUUID() });
      await failure(await get(`?${cursor}`), 400, 'request.invalid');
    }
    assert.equal(await db.workflowReminderRule.count({ where: { firmId } }), 0);
    await failure(await post('/drafts', { definition: definition() }), 400, 'workflow.reminder.invalid', 'A request key is required to create a reminder rule.');
    await failure(await post('/drafts', { definition: definition(), requestKey, expectedRevision: 1 }), 409, 'revision.stale',
      'A new reminder rule must not include an existing revision.');
    const draft = await value(await post('/drafts', { definition: definition(), requestKey }));
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.version, 1);
    assert.deepEqual(draft.definition, {
      name: 'Task due reminder', sourceKind: 'TASK_DUE', recipientKind: 'RESPONSIBLE_STAFF', offsetDays: -2, repeatEveryDays: 1,
      timeZoneId: 'Asia/Qatar', quietHoursStart: '20:00', quietHoursEnd: '07:00', effectiveFromUtc: '2026-12-20T06:30:00.000Z',
      maxScheduledWindowCount: 3,
    });
    assert.equal(draft.blocker, 'Only a published rule can create reminder intents.');
    assert.equal(draft.canEdit, true);
    assert.equal(draft.canReview, false);
    const { ruleId, revisionId } = draft as { ruleId: string; revisionId: string };

    // The same key and intent replays the retained revision; another intent under that key conflicts.
    assert.equal((await value(await post('/drafts', { definition: definition(), requestKey }))).revisionId, revisionId);
    await failure(await post('/drafts', { definition: definition({ name: 'Another' }), requestKey }), 409, 'idempotency.conflict',
      'This reminder request key is already bound to different creation intent.');
    assert.equal((await ok(await get(`/drafts/${requestKey}/receipt`))).revisionId, revisionId);
    await assert.rejects(workflowReminderRuleReceipt(actor(partner2), requestKey), refused('scope.denied'));
    await failure(await get(`/drafts/${randomUUID()}/receipt`), 403, 'scope.denied');

    // Editing the open draft needs the rule's current revision.
    await failure(await post('/drafts', { ruleId, definition: definition({ offsetDays: -3 }), expectedRevision: 9 }), 409, 'revision.stale',
      'The reminder rule changed; reload it before saving.');
    const edited = await value(await post('/drafts', { ruleId, definition: definition({ offsetDays: -3 }), expectedRevision: 1 }));
    assert.equal(edited.revisionId, revisionId);
    assert.equal(edited.revision, 2);
    assert.equal(edited.ruleRevision, 2);
    assert.notEqual(edited.contentDigest, draft.contentDigest);

    // Review: an independent Partner, the exact revision and its saved digest.
    const decide = (rationale: string, revision: number, digest = edited.contentDigest) => ({ expectedRevision: revision, contentDigest: digest, rationale });
    await failure(await post(`/${ruleId}/revisions/${revisionId}/review`, decide('ok', 2)), 400, 'workflow.reminder.invalid',
      'Review rationale must contain 5 to 1,000 characters.');
    await failure(await post(`/${ruleId}/revisions/${revisionId}/review`, decide('Checked the policy.', 2)), 400, 'protected-state.denied',
      'A reminder rule author or last editor cannot review that revision.');
    await assert.rejects(reviewWorkflowReminderRule(actor(partner2), ruleId, revisionId, decide('Checked the policy.', 1)),
      refused('revision.stale', 'The reminder draft changed; review the current revision.'));
    await assert.rejects(reviewWorkflowReminderRule(actor(partner2), ruleId, revisionId, decide('Checked the policy.', 2, draft.contentDigest)),
      refused('workflow.reminder.invalid', 'The saved reminder definition or review digest is invalid.'));
    await assert.rejects(reviewWorkflowReminderRule(actor(admin), ruleId, revisionId, decide('Checked the policy.', 2)), refused('scope.denied'));
    assert.equal((await workflowReminderRuleRevision(actor(partner2), ruleId, revisionId)).canReview, true);
    await reviewWorkflowReminderRule(actor(partner2), ruleId, revisionId, decide('Checked the policy.', 2));
    await failure(await post('/drafts', { ruleId, definition: definition(), expectedRevision: 3 }), 400, 'protected-state.denied',
      'A reviewed reminder revision is immutable. Publish it or create a later revision after publication.');

    // The reviewed content is sealed in the database.
    await assert.rejects(db.workflowReminderRuleRevision.update({ where: { id: revisionId }, data: { offsetDays: 9 } }), /review must bind|publication must retain|invalid workflow reminder revision state transition/);
    await assert.rejects(db.workflowReminderRuleRevision.delete({ where: { id: revisionId } }), /cannot be deleted/);
    await assert.rejects(db.workflowReminderRuleDecision.deleteMany({ where: { ruleId } }), /append-only/);
    await assert.rejects(db.workflowReminderRule.delete({ where: { id: ruleId } }), /retained/);

    // Publication: the exact independently reviewed revision.
    await failure(await post(`/${ruleId}/revisions/${revisionId}/publish`, decide('Ready for the firm.', 2)), 409, 'revision.stale',
      'Publish requires the exact independently reviewed reminder revision.');
    assert.equal(await value(await post(`/${ruleId}/revisions/${revisionId}/publish`, decide('Ready for the firm.', 3))), true);
    const published = await ok(await get(`/${ruleId}/revisions/${revisionId}`));
    assert.equal(published.status, 'PUBLISHED');
    assert.equal(published.blocker, null);
    assert.equal(published.canSuspend, true);
    assert.match((await db.workflowReminderRuleRevision.findUniqueOrThrow({ where: { id: revisionId } })).publishedSessionGeneration ?? '', /^\d+$/);

    // Suspension and resumption name the exact published revision and digest.
    const ruleRevision = published.ruleRevision as number;
    const state = (rationale: string, expected = ruleRevision) => ({ expectedRevision: expected, publishedRevisionId: revisionId, contentDigest: published.contentDigest, rationale });
    await failure(await post(`/${ruleId}/suspend`, { ...state('Pause for audit season.'), publishedRevisionId: null }), 400, 'request.invalid');
    await failure(await post(`/${ruleId}/suspend`, { ...state('Pause for audit season.'), contentDigest: 'x' }), 400, 'workflow.reminder.invalid',
      'Reference the exact published revision and its content digest.');
    await failure(await post(`/${ruleId}/suspend`, state('Pause for audit season.', 1)), 409, 'revision.stale',
      'The reminder rule state changed; reload before changing it.');
    assert.equal(await value(await post(`/${ruleId}/suspend`, state('Pause for audit season.'))), true);
    await assert.rejects(suspendWorkflowReminderRule(actor(partner2), ruleId, state('Pause again please.', ruleRevision + 1)),
      refused('protected-state.denied', 'The reminder rule is already suspended.'));
    assert.equal((await ok(await get(`/${ruleId}/revisions/${revisionId}`))).blocker, 'This rule is suspended.');
    assert.equal(await value(await post(`/${ruleId}/resume`, state('Audit season is over.', ruleRevision + 1))), true);

    // A later revision supersedes the published one once it is reviewed and published.
    const nextKey = randomUUID();
    const next = await value(await post('/drafts', { ruleId, definition: definition({ name: 'Task due reminder v2', repeatEveryDays: 0, maxScheduledWindowCount: null }),
      expectedRevision: ruleRevision + 2, requestKey: nextKey }));
    assert.equal(next.version, 2);
    await reviewWorkflowReminderRule(actor(partner2), ruleId, next.revisionId, { expectedRevision: 1, contentDigest: next.contentDigest, rationale: 'Second look done.' });
    await publishWorkflowReminderRule(actor(partner2), ruleId, next.revisionId, { expectedRevision: 2, contentDigest: next.contentDigest, rationale: 'Replaces version one.' });
    assert.equal((await ok(await get(`/${ruleId}/revisions/${revisionId}`))).blocker, 'Only a published rule can create reminder intents.');
    assert.equal((await ok(await get(`/${ruleId}/revisions/${revisionId}`))).status, 'SUPERSEDED');
    const catalog = await ok(await get(''));
    assert.equal(catalog.items.length, 1);
    assert.equal(catalog.items[0].version, 2);
    assert.equal(catalog.items[0].status, 'PUBLISHED');

    // History: newest first, in keyset pages scoped to the rule.
    const firstPage = await ok(await get(`/${ruleId}/history?pageSize=3`));
    assert.deepEqual(firstPage.items.map((d: { kind: string }) => d.kind), ['PUBLISHED', 'SUPERSEDED', 'REVIEWED']);
    assert.equal(firstPage.hasMore, true);
    const rest = await ok(await get(`/${ruleId}/history?afterId=${firstPage.nextAfterId}&pageSize=100`));
    assert.deepEqual(rest.items.map((d: { kind: string }) => d.kind), ['DRAFT_CREATED', 'RESUMED', 'SUSPENDED', 'PUBLISHED', 'REVIEWED', 'DRAFT_EDITED', 'DRAFT_CREATED']);
    assert.equal(rest.hasMore, false);
    assert.equal(firstPage.items[1].rationale, 'Superseded by revision 2.');
    await failure(await get(`/${ruleId}/history?pageSize=101`), 400, 'request.invalid', 'Page size must be from 1 to 100.');
    await failure(await get(`/${ruleId}/history?afterId=${randomUUID()}`), 400, 'workflow.reminder.invalid', 'The history cursor is not part of this reminder rule.');
    await assert.rejects(workflowReminderRuleRevision(actor(fixtureUser, otherFirm), ruleId, revisionId), refused('scope.denied'));
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

import { overdueArchive } from '../../../tests/integration/overdue-archive.js';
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
const DAY_MS = 86_400_000;

test('[AC-11] statutory milestones are calculated, saved as retained revisions and listed in the deadline calendar and reminders', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_milestones').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-milestone-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'false';
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, StatutoryMilestonesUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      createWorkflowTask, completeWorkflowTask, holdWorkflowTask, engagementMilestones, saveMilestones, previewMilestones, deadlineCalendar,
      engagementDeadlineReminders, calendarNotes,
    } = server;
    disconnect = () => db.$disconnect();

    // Dates are relative to today in UTC, as the source calendar and reminders are.
    const now = new Date();
    const todayDay = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / DAY_MS);
    const iso = (offset: number) => new Date((todayDay + offset) * DAY_MS).toISOString().slice(0, 10);
    const date = (offset: number) => new Date((todayDay + offset) * DAY_MS);

    // Mia is a firm-wide REVIEWER with work, review and read grants (source Manager); Sam is a PREPARER on client one
    // (source Staff); Rae only reads client one; Ada is the operational ADMIN, who reads but configures nothing (D-P10).
    // Uma has Mia's firm-wide rights and no assignment, so she opens no engagement (R23-D08).
    const firmId = randomUUID(), clientId = randomUUID(), otherClient = randomUUID();
    const staff = randomUUID(), admin = randomUUID(), outsider = randomUUID(), readOnly = randomUUID(), unassigned = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Milestone firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one', legalName: 'Client One LLC' } as never });
    await db.client.create({ data: { id: otherClient, firmId, name: 'Client two' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'mia@example.test', displayName: 'Mia Manager', role: 'REVIEWER' } });
    await db.user.create({ data: { id: staff, email: 'sam@example.test', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: admin, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: outsider, email: 'oli@example.test', displayName: 'Oli Other', role: 'PREPARER' } });
    await db.user.create({ data: { id: readOnly, email: 'rae@example.test', displayName: null, role: 'PREPARER' } });
    await db.user.create({ data: { id: unassigned, email: 'uma@example.test', displayName: 'Uma Unassigned', role: 'REVIEWER' } });
    const grant = (userId: string, capability: string, scope: Record<string, string> = {}) =>
      db.roleGrant.create({ data: { userId, capability, firmId, grantedBy: fixtureUser, reason: 'staffing', ...scope } as never });
    for (const capability of ['FIELDWORK_WRITE', 'REVIEW_RESOLVE', 'ENGAGEMENT_READ'])
      for (const user of [fixtureUser, unassigned]) await grant(user, capability);
    await grant(staff, 'FIELDWORK_WRITE', { clientId });
    await grant(staff, 'ENGAGEMENT_READ', { clientId });
    await grant(admin, 'ENGAGEMENT_READ');
    await grant(admin, 'FIELDWORK_WRITE');
    await grant(outsider, 'ENGAGEMENT_READ', { clientId: otherClient });
    await grant(outsider, 'FIELDWORK_WRITE', { clientId: otherClient });
    await grant(readOnly, 'ENGAGEMENT_READ', { clientId });
    const engagement = (client: string, name: string, periodEnd: Date | null) => db.engagement.create({ data: {
      firmId, clientId: client, name, serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
      periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd,
    } }).then(row => row.id);
    const engagementId = await engagement(clientId, 'FY audit', date(-10));
    const otherEngagement = await engagement(otherClient, 'Other audit', date(-10));
    const undated = await engagement(clientId, 'Undated audit', null);
    await db.membership.createMany({ data: [
      ...[engagementId, undated].map(id => ({ userId: fixtureUser, firmId, clientId, engagementId: id, role: 'REVIEWER' })),
      { userId: fixtureUser, firmId, clientId: otherClient, engagementId: otherEngagement, role: 'REVIEWER' },
      { userId: outsider, firmId, clientId: otherClient, engagementId: otherEngagement, role: 'PREPARER' },
      ...[[staff, 'PREPARER'], [readOnly, 'PREPARER'], [admin, 'ADMIN']].map(([userId, role]) => ({ userId: userId!, firmId, clientId, engagementId, role: role! })),
    ] });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class MilestonesModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, StatutoryMilestonesUiController], providers: [StaffSessionGuard] })(MilestonesModule);
      return MilestonesModule;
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
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown, withXsrf = true) => fetch(`${origin}/api/ui/${path}`, {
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
    const milestones = `engagements/${engagementId}/milestones`;

    // No plan yet: the read answers a JSON null body, with no workflow experience switch, as in the source.
    const empty = await get(milestones);
    assert.equal(empty.status, 200);
    assert.match(empty.headers.get('content-type') ?? '', /^application\/json/);
    assert.equal(await empty.text(), 'null');
    await failure(await get('engagements/not-a-guid/milestones'), 404, 'not.found');
    await failure(await get(`engagements/${randomUUID()}/milestones`), 403, 'scope.denied', 'Access denied.');
    assert.equal(await engagementMilestones(actor(admin), engagementId), null);
    assert.equal(await engagementMilestones(actor(readOnly), engagementId), null);
    for (const user of [outsider, unassigned]) await assert.rejects(engagementMilestones(actor(user), engagementId), refused('scope.denied'));

    // The route checks and the service's chronology, period and adjustment checks.
    const calculate = `${milestones}/calculate`;
    await failure(await post(calculate, {}), 400, 'request.invalid', 'Enter the statutory filing cutoff date in YYYY-MM-DD format.');
    await failure(await post(calculate, { statutoryFilingCutoff: iso(80), finalReportDate: 'soon' }), 400, 'request.invalid',
      'Enter each supplied milestone date in YYYY-MM-DD format, or leave it blank to use the calculated default.');
    await failure(await post(calculate, { statutoryFilingCutoff: iso(-10) }), 400, 'milestone.chronology-error',
      'Statutory filing cutoff must be strictly after the accounting period end date.');
    await failure(await post(calculate, { statutoryFilingCutoff: iso(80), draftReportDate: iso(-5) }), 400, 'milestone.chronology-error',
      'Draft report delivery target cannot precede fieldwork commencement.');
    await failure(await post(calculate, { statutoryFilingCutoff: iso(80), finalReportDate: iso(60) }), 400, 'milestone.invalid',
      'An adjustment reason is mandatory when altering calculated statutory milestones.');
    await failure(await post(`engagements/${undated}/milestones/calculate`, { statutoryFilingCutoff: iso(80) }), 400, 'milestone.invalid-period',
      'The engagement period end is missing or malformed.');
    await failure(await post(calculate, { statutoryFilingCutoff: iso(80) }, false), 403, 'csrf.invalid');

    // Period end today - 10 and cutoff today + 80: fieldwork + 7 days, final 11 days before the cutoff, draft two thirds on.
    const standardDays = { cutoff: todayDay + 80, fieldwork: todayDay - 3, draft: todayDay + 45, final: todayDay + 69, archive: todayDay + 129 };
    const standard = {
      periodEnd: iso(-10), statutoryFilingCutoff: iso(80), fieldworkStartDate: iso(-3), draftReportDate: iso(45), finalReportDate: iso(69),
      archiveDeadlineDate: iso(129), hasAdjustments: false, warnings: [], warningOverrideRequired: false, notes: calendarNotes(standardDays),
    };
    assert.deepEqual(await value(await post(calculate, { statutoryFilingCutoff: iso(80), adjustmentReason: 'unused' })), standard);
    assert.deepEqual(await previewMilestones(actor(readOnly), engagementId, {
      statutoryFilingCutoff: todayDay + 80, fieldworkStartDate: null, draftReportDate: null, finalReportDate: null, adjustmentReason: null, warningOverrideReason: null,
    }), standard);

    // Saving needs the management authority; reading alone, the ADMIN and a preparer cannot configure.
    const request = (overrides: Record<string, unknown> = {}) => ({
      statutoryFilingCutoff: todayDay + 80, fieldworkStartDate: null, draftReportDate: null, finalReportDate: null,
      adjustmentReason: null, warningOverrideReason: null, ...overrides,
    });
    for (const user of [readOnly, admin, staff, unassigned])
      await assert.rejects(saveMilestones(actor(user), engagementId, request()), refused('scope.denied'));
    const first = await value(await post(milestones, { statutoryFilingCutoff: iso(80), adjustmentReason: '  not needed  ', warningOverrideReason: 'none' }));
    assert.deepEqual({ ...first, id: undefined, scheduledAt: undefined }, {
      id: undefined, engagementId, periodEnd: iso(-10), statutoryFilingCutoff: iso(80), fieldworkStartDate: iso(-3), draftReportDate: iso(45),
      finalReportDate: iso(69), archiveDeadlineDate: iso(129), adjustmentReason: null, warningOverrideReason: null, warnings: [], revision: 1,
      scheduledByUserId: fixtureUser, scheduledAt: undefined, canConfigure: true, notes: null,
    });
    const read = await ok(await get(milestones));
    assert.deepEqual(read, { ...first, notes: calendarNotes(standardDays) });
    assert.equal((await engagementMilestones(actor(staff), engagementId))!.canConfigure, false);

    // A compressed fieldwork window needs a documented override; an amendment preview lists changes and late open tasks.
    const amended = { statutoryFilingCutoff: iso(80), draftReportDate: iso(2), finalReportDate: iso(60), adjustmentReason: '  Client board meets early  ' };
    await failure(await post(milestones, amended), 400, 'milestone.override-required',
      'Scheduling warnings require a documented manager or partner override reason before saving.');
    const task = (title: string, due: number | null, assigneeUserId: string | null = null, engagement = engagementId) =>
      createWorkflowTask(actor(fixtureUser), engagement, {
        title, phase: 'AUDIT_FIELDWORK', ordinal: 10, dueDate: due === null ? null : todayDay + due, plannedEffortMinutes: null,
        assigneeUserId, mappingVersionId: null, fsliCode: null, assignedRole: null, idempotencyKey: randomUUID(),
      });
    const dueToday = await task('Confirm bank balances', 0, staff);
    const dueSoon = await task('Count inventory', 5);
    const dueLater = await task('Draft letter', 30);
    const late = await task('Archive index', 65);
    const held = await task('Held review', -1);
    await holdWorkflowTask(actor(fixtureUser), held, true, 'Waiting for the client', 1);
    await task('Unscheduled', null);
    const amendmentNotes = (await value(await post(calculate, amended))).notes;
    const amendedDays = { cutoff: todayDay + 80, fieldwork: todayDay - 3, draft: todayDay + 2, final: todayDay + 60, archive: todayDay + 120 };
    assert.deepEqual(amendmentNotes, [
      ...calendarNotes(amendedDays),
      `The draft report target changes from ${iso(45)} to ${iso(2)} (plan revision 1).`,
      `The final signed report changes from ${iso(69)} to ${iso(60)} (plan revision 1).`,
      '1 open task(s) are due after the proposed final report date. Their due dates are not moved; reschedule them if needed.',
    ]);
    assert.ok(late);
    const unchanged = (await value(await post(calculate, { statutoryFilingCutoff: iso(80) }))).notes;
    assert.deepEqual(unchanged, calendarNotes(standardDays), 'an unchanged schedule adds no amendment notes');

    const second = await value(await post(milestones, { ...amended, warningOverrideReason: '  Partner accepted the short fieldwork  ' }));
    assert.equal(second.revision, 2);
    assert.equal(second.adjustmentReason, 'Client board meets early');
    assert.equal(second.warningOverrideReason, 'Partner accepted the short fieldwork');
    assert.deepEqual(second.warnings, ['Compressed fieldwork window: planned fieldwork is 5 days (recommended minimum 14 days).']);
    assert.equal((await ok(await get(milestones))).revision, 2);

    // Plan revisions are retained and each one follows the latest.
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "EngagementMilestonePlan" SET "adjustmentReason" = 'x' WHERE id = '${first.id}'`), /retained/);
    await assert.rejects(db.$executeRawUnsafe(`DELETE FROM "EngagementMilestonePlan" WHERE id = '${first.id}'`), /retained/);
    await assert.rejects(db.engagementMilestonePlan.create({ data: {
      id: randomUUID(), firmId, clientId, engagementId, periodEnd: date(-10), statutoryFilingCutoff: date(80), fieldworkStartDate: date(-3),
      draftReportDate: date(45), finalReportDate: date(69), archiveDeadlineDate: date(129), warnings: [], revision: 5n,
      scheduledByUserId: fixtureUser, scheduledAt: new Date(),
    } }), /follow the latest/);
    await assert.rejects(db.engagementMilestonePlan.create({ data: {
      id: randomUUID(), firmId, clientId, engagementId, periodEnd: date(-10), statutoryFilingCutoff: date(80), fieldworkStartDate: date(-3),
      draftReportDate: date(45), finalReportDate: date(69), archiveDeadlineDate: date(130), warnings: [], revision: 3n,
      scheduledByUserId: fixtureUser, scheduledAt: new Date(),
    } }), /check/i);

    // Reminders and the calendar answer scope.denied while the workflow experience is off, as in the source.
    const disabled = 'Workflow task experience is not enabled on this server.';
    await failure(await get(`engagements/${engagementId}/deadline-reminders`), 403, 'scope.denied', disabled);
    await failure(await get('portfolio/deadlines'), 403, 'scope.denied', disabled);
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'true';

    // Reminders: open, unheld tasks and recorded milestones due within seven days, overdue first.
    const plan = second.id;
    const audit = `/app/engagements/${engagementId}/audit-plan`;
    const work = (taskId: string) => `/app/work?engagementId=${engagementId}&taskId=${taskId}`;
    assert.deepEqual(await ok(await get(`engagements/${engagementId}/deadline-reminders`)), {
      engagementId, asOfDateUtc: iso(0), truncated: false, items: [
        { sourceId: plan, kind: 'FIELDWORK_START', title: 'Fieldwork start', dueDate: iso(-3), tone: 'OVERDUE',
          message: 'Recorded milestone date has passed; review its current completion status.', sourceHref: audit },
        { sourceId: dueToday, kind: 'TASK_DUE', title: 'Confirm bank balances', dueDate: iso(0), tone: 'DUE_TODAY', message: 'Task is due today.', sourceHref: work(dueToday) },
        { sourceId: plan, kind: 'DRAFT_REPORT', title: 'Draft report target', dueDate: iso(2), tone: 'UPCOMING',
          message: 'Recorded milestone falls within 7 days.', sourceHref: audit },
        { sourceId: dueSoon, kind: 'TASK_DUE', title: 'Count inventory', dueDate: iso(5), tone: 'UPCOMING', message: 'Task is due within 7 days.', sourceHref: work(dueSoon) },
      ],
    });
    await failure(await get('engagements/nope/deadline-reminders'), 404, 'not.found');
    await assert.rejects(engagementDeadlineReminders(actor(readOnly), engagementId), refused('scope.denied'));
    for (const user of [admin, unassigned]) await assert.rejects(engagementDeadlineReminders(actor(user), engagementId), refused('scope.denied'));
    assert.equal((await engagementDeadlineReminders(actor(staff), engagementId)).items.length, 4);

    // The calendar: current plan dates and open, unheld task due dates in the visible engagements, by date, kind and source.
    const row = (sourceId: string, kind: string, title: string, offset: number, staffName: string | null) => ({
      sourceId, engagementId, clientId, clientName: 'Client One LLC', serviceRoute: 'FinancialStatementAudit', periodStart: '2026-01-01',
      periodEnd: iso(-10), kind, title, date: iso(offset), staffName,
    });
    const week = [
      row(plan, 'FIELDWORK_START', 'Fieldwork start', -3, 'Mia Manager'),
      row(dueToday, 'TASK_DUE', 'Confirm bank balances', 0, 'Sam Staff'),
      row(plan, 'DRAFT_REPORT', 'Draft report target', 2, 'Mia Manager'),
      row(dueSoon, 'TASK_DUE', 'Count inventory', 5, null),
    ];
    assert.deepEqual(await ok(await get('portfolio/deadlines?days=7')), {
      asOfDateUtc: iso(0), throughDateUtc: iso(7), days: 7, timing: 'all', page: 0, hasMore: false, items: week,
    });
    assert.deepEqual((await ok(await get('portfolio/deadlines?days=7&timing=overdue'))).items, week.slice(0, 1));
    assert.deepEqual((await ok(await get('portfolio/deadlines?days=7&timing=upcoming'))).items, week.slice(1));
    assert.deepEqual((await ok(await get('portfolio/deadlines?days=90'))).items, [
      ...week, row(dueLater, 'TASK_DUE', 'Draft letter', 30, null), row(plan, 'FINAL_REPORT', 'Final report target', 60, 'Mia Manager'),
      row(late, 'TASK_DUE', 'Archive index', 65, null), row(plan, 'STATUTORY_CUTOFF', 'Recorded statutory cutoff', 80, 'Mia Manager'),
    ]);
    for (const query of ['days=14', 'timing=soon', 'page=-1', 'page=1001', 'days=seven'])
      await failure(await get(`portfolio/deadlines?${query}`), 400, 'request.invalid', 'Choose a valid deadline window and page.');

    // Paging: 25 rows a page, and a client-scoped preparer sees only that client's engagements.
    for (let index = 0; index < 22; index++) await task(`Other task ${index}`, 1, null, otherEngagement);
    const page0 = await ok(await get('portfolio/deadlines?days=7'));
    assert.equal(page0.items.length, 25);
    assert.equal(page0.hasMore, true);
    const page1 = await ok(await get('portfolio/deadlines?days=7&page=1'));
    assert.deepEqual(page1.items.map((item: { sourceId: string }) => item.sourceId), [dueSoon]);
    assert.equal(page1.hasMore, false);
    assert.deepEqual((await deadlineCalendar(actor(staff), { days: 7, timing: 'all', page: 0 })).items, week);
    assert.equal((await deadlineCalendar(actor(outsider), { days: 7, timing: 'all', page: 0 })).items.length, 22);
    assert.deepEqual((await deadlineCalendar(actor(unassigned), { days: 90, timing: 'all', page: 0 })).items, []);
    const denied = 'The deadline calendar is unavailable in your current engagement scope.';
    await assert.rejects(deadlineCalendar(actor(readOnly), { days: 7, timing: 'all', page: 0 }), refused('scope.denied', denied));
    await assert.rejects(deadlineCalendar(actor(admin), { days: 7, timing: 'all', page: 0 }), refused('scope.denied', denied));

    // Keep ancient unresolved work ahead of recent tasks, with a deterministic date/ID tie at the display limit.
    const oldest = await task('Oldest unresolved task', -400);
    const boundary: string[] = [];
    for (let index = 0; index < 53; index++) boundary.push(await task(`Same-day queue ${index}`, -40));
    const completed = await task('Completed overdue task', -410);
    await completeWorkflowTask(actor(fixtureUser), completed, 1);
    const olderHeld = await task('Held historic task', -420);
    await holdWorkflowTask(actor(fixtureUser), olderHeld, true, 'Waiting on an agreed follow-up', 1);
    await task('Different engagement historic task', -430, null, otherEngagement);
    const unbound = randomUUID();
    await db.workTask.create({ data: { id: unbound, firmId, clientId, engagementId, title: 'Unscheduled workflow source',
      status: 'OPEN', dueDate: date(-440), createdAt: now } });
    const bounded = await ok(await get(`engagements/${engagementId}/deadline-reminders`));
    const expected = [oldest, ...boundary.sort().slice(0, 49)];
    assert.equal(bounded.truncated, true);
    assert.deepEqual(bounded.items.map((item: { sourceId: string }) => item.sourceId), expected);
    assert.ok(bounded.items.every((item: { tone: string; kind: string }) => item.tone === 'OVERDUE' && item.kind === 'TASK_DUE'));
    assert.equal(bounded.items[0].dueDate, iso(-400));
    assert.equal(bounded.items[49].dueDate, iso(-40));
    const retained = await db.workTask.findMany({ where: { id: { in: [oldest, olderHeld, completed, unbound] } }, select: { id: true, status: true } });
    assert.equal(retained.length, 4);
    assert.deepEqual(Object.fromEntries(retained.map(entry => [entry.id, entry.status])),
      { [oldest]: 'OPEN', [olderHeld]: 'OPEN', [completed]: 'COMPLETED', [unbound]: 'OPEN' });

    await overdueArchive(db, { firmId, clientId, engagementId });
    const overdue = await ok(await get(milestones));
    assert.equal(overdue.canConfigure, false);
    await failure(await post(milestones, { statutoryFilingCutoff: iso(80) }), 400, 'protected-state.denied');
    assert.equal((await ok(await get(milestones))).revision, overdue.revision);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

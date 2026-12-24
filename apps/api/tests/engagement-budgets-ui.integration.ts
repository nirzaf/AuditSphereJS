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

test('engagement budgets are priced from approved rates, prepared and independently approved with retained receipts, and planning projects them', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_budgets').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-budget-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, BudgetUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      saveEngagementBudget, approveEngagementBudget, canPrepareBudget, previewBudgetPreparation, executeBudgetPreparation,
      previewBudgetApproval, executeBudgetApproval, engagementPlanning,
    } = server;
    disconnect = () => db.$disconnect();

    // The signed-in Mia and Rita are firm-wide REVIEWERs with review authority: the source Manager (D-P50). Sam is a
    // PREPARER with work grants only; Ada is the operational ADMIN, who holds no business authority (D-P10).
    // Uma has the Managers' firm-wide rights and is on no team, so she reaches no budget (R23-D08).
    const firmId = randomUUID(), clientId = randomUUID(), otherClient = randomUUID();
    const rita = randomUUID(), staff = randomUUID(), admin = randomUUID(), colleague = randomUUID(), unassigned = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Budget firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    const otherFirm = randomUUID();
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.client.create({ data: { id: otherClient, firmId: otherFirm, name: 'Client two' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'mia@example.test', displayName: 'Mia Manager', role: 'REVIEWER' } });
    await db.user.create({ data: { id: rita, email: 'rita@example.test', displayName: 'Rita Reviewer', role: 'REVIEWER' } });
    await db.user.create({ data: { id: staff, email: 'sam@example.test', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: admin, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: colleague, email: 'cal@example.test', displayName: 'Cal Colleague', role: 'APPROVER' } });
    await db.user.create({ data: { id: unassigned, email: 'uma@example.test', displayName: 'Uma Unassigned', role: 'REVIEWER' } });
    const grant = (userId: string, capability: string, scope: Record<string, string> = {}) =>
      db.roleGrant.create({ data: { userId, capability, firmId, grantedBy: fixtureUser, reason: 'staffing', ...scope } as never });
    for (const user of [fixtureUser, rita, unassigned]) {
      await grant(user, 'FIELDWORK_WRITE');
      await grant(user, 'REVIEW_RESOLVE');
    }
    await grant(staff, 'FIELDWORK_WRITE', { clientId });
    for (const user of [fixtureUser, rita, unassigned]) await grant(user, 'ENGAGEMENT_READ');
    await grant(staff, 'ENGAGEMENT_READ', { clientId });
    await grant(admin, 'FIELDWORK_WRITE');
    await grant(admin, 'REVIEW_RESOLVE');
    const engagement = (client: string, name: string, firm = firmId) => db.engagement.create({ data: { firmId: firm, clientId: client, name, serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } });
    const engagementId = (await engagement(clientId, 'FY26 audit')).id;
    const otherEngagement = (await engagement(otherClient, 'Other audit', otherFirm)).id;
    for (const [userId, role] of [[fixtureUser, 'REVIEWER'], [rita, 'REVIEWER'], [staff, 'PREPARER']] as const)
      await db.membership.create({ data: { userId, firmId, clientId, engagementId, role } });
    const card = (role: string, ratePerHour: string, version = 1n, status = 'APPROVED', activity = 'General') => db.rateCardVersion.create({ data: {
      id: randomUUID(), firmId, version, role, activity, currency: 'QAR', ratePerHour, status, createdByUserId: colleague,
      createdAt: new Date(), approvedByUserId: status === 'DRAFT' ? null : fixtureUser, approvedAt: status === 'DRAFT' ? null : new Date(),
    } });
    const manager = await card('Audit Manager', '750');
    await card('Audit Supervisor', '500');
    await card('Audit Partner', '1500', 1n, 'DRAFT');
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class BudgetsModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, BudgetUiController], providers: [StaffSessionGuard] })(BudgetsModule);
      return BudgetsModule;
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
    const base = `engagements/${engagementId}`;
    const get = (path: string, root = base) => fetch(`${origin}/api/ui/${root}${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown, withXsrf = true, root = base) => fetch(`${origin}/api/ui/${root}${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', ...(withXsrf ? xsrf : {}) },
    });
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.json();
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
      return body;
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const value = async (response: Response) => (await ok(response)).value;

    const lines = [
      { role: 'Senior', activity: 'General', forecastMinutes: 90, phase: 'Fieldwork', riskArea: ' Revenue ' },
      { role: 'Audit Manager', activity: 'General', forecastMinutes: 30, phase: null, riskArea: null },
    ];
    const fields = (expectedVersion: string, budgetLines: unknown[] = lines) => ({ currency: 'qar', expectedVersion, lines: budgetLines });

    // Authority: the reviewers prepare; staff, the ADMIN and another firm's view cannot.
    assert.equal(await canPrepareBudget(actor(fixtureUser), engagementId), true);
    for (const user of [staff, admin, unassigned]) assert.equal(await canPrepareBudget(actor(user), engagementId), false);
    await assert.rejects(previewBudgetPreparation(actor(staff), engagementId, { requestId: randomUUID(), fields: fields('0') }), refused('scope.denied', 'Budget preparation is unavailable.'));
    for (const user of [admin, unassigned]) {
      await assert.rejects(previewBudgetPreparation(actor(user), engagementId, { requestId: randomUUID(), fields: fields('0') }), refused('scope.denied'));
      await assert.rejects(saveEngagementBudget(actor(user), engagementId, fields('0')), (e: unknown) => (e as { status?: number }).status === 403);
    }

    // Preview validation, revisions and rates.
    await failure(await post('/budget-preparation/preview', { requestId: randomUUID(), fields: fields('0', []) }), 400, 'request.invalid', 'Enter bounded budget lines and a current revision.');
    await failure(await post('/budget-preparation/preview', { requestId: 'nope', fields: fields('0') }), 400, 'request.invalid');
    await failure(await post('/budget-preparation/preview', { requestId: randomUUID(), fields: fields('1') }), 409, 'revision.stale', 'Budget changed. Refresh before review.');
    await failure(await post('/budget-preparation/preview', { requestId: randomUUID(), fields: fields('0', [{ role: 'Audit Partner', activity: 'General', forecastMinutes: 60 }]) }), 400, 'time.rate-missing', 'An approved rate card is required for every line.');
    await failure(await post('/budget-preparation/preview', { requestId: randomUUID(), fields: fields('0', [{ role: 'Senior', activity: 'general', forecastMinutes: 60 }]) }), 400, 'time.rate-missing');
    await failure(await post('/budget-preparation/preview', { requestId: randomUUID(), fields: fields('0') }, false), 403, 'csrf.invalid');
    await failure(await post('/budget-preparation/preview', { requestId: randomUUID(), fields: fields('0') }, true, `engagements/${otherEngagement}`), 403, 'scope.denied');
    await failure(await post('/budget-preparation/preview', { requestId: randomUUID(), fields: fields('0') }, true, 'engagements/nope'), 404, 'not.found');

    // Preview prices the Senior alias at the Audit Supervisor rate and the total at six decimal places.
    const requestId = randomUUID();
    const preview = await value(await post('/budget-preparation/preview', { requestId, fields: fields('0') }));
    assert.equal(preview.forecastCost, '1125.000000');
    assert.deepEqual(preview.fields, { currency: 'QAR', expectedVersion: '0', lines: [
      { role: 'Senior', activity: 'General', forecastMinutes: 90, phase: 'FIELDWORK', riskArea: 'Revenue' },
      { role: 'Audit Manager', activity: 'General', forecastMinutes: 30, phase: null, riskArea: null },
    ] });
    assert.deepEqual(preview.lines.map((l: { phase: string; ratePerHour: string; forecastCost: string }) => [l.phase, l.ratePerHour, l.forecastCost]),
      [['FIELDWORK', '500.000000', '750.000000'], ['UNASSIGNED', '750.000000', '375.000000']]);
    assert.equal(preview.lines[1].rateCardId, manager.id);
    assert.match(preview.requestHash, /^[0-9a-f]{64}$/);

    // Execute only the exact reviewed request; replay answers the same receipt and a changed intent conflicts.
    const confirm = { requestId, fields: preview.fields, requestHash: preview.requestHash, reviewBasis: preview.reviewBasis, reviewed: true };
    await failure(await post('/budget-preparation', { ...confirm, reviewed: false }), 400, 'request.invalid', 'Preview and confirm the exact budget preparation.');
    await failure(await post('/budget-preparation', { ...confirm, requestHash: 'a'.repeat(64) }), 400, 'request.invalid');
    const prepared = await value(await post('/budget-preparation', confirm));
    assert.equal(JSON.stringify(prepared.preview), JSON.stringify(preview));
    assert.equal(prepared.actorId, fixtureUser);
    assert.deepEqual(await value(await post('/budget-preparation', confirm)), prepared);
    const lookup = await ok(await get(`/budget-preparation/receipts/${requestId}?requestHash=${preview.requestHash}`));
    assert.deepEqual(lookup, { found: true, receipt: prepared });
    assert.deepEqual(await ok(await get(`/budget-preparation/receipts/${randomUUID()}?requestHash=${preview.requestHash}`)), { found: false, receipt: null });
    await failure(await get(`/budget-preparation/receipts/${requestId}`), 400, 'request.invalid');
    await failure(await get(`/budget-preparation/receipts/${requestId}?requestHash=${'b'.repeat(64)}`), 409, 'idempotency.conflict', 'This reference belongs to another budget intent.');
    await failure(await get('/budget-preparation/receipts/nope?requestHash=x'), 404, 'not.found');
    const changed = await value(await post('/budget-preparation/preview', { requestId, fields: fields('1', [lines[0]]) }));
    await failure(await post('/budget-preparation', { requestId, fields: changed.fields, requestHash: changed.requestHash, reviewBasis: changed.reviewBasis, reviewed: true }), 409, 'idempotency.conflict', 'A changed budget intent cannot reuse the request.');
    const budget = await db.engagementBudget.findUniqueOrThrow({ where: { id: prepared.budgetId } });
    assert.equal(budget.version, 1n);
    assert.equal(budget.status, 'DRAFT');
    assert.equal(budget.currency, 'QAR');
    const stored = await db.budgetLine.findMany({ where: { budgetId: budget.id }, orderBy: { forecastMinutes: 'asc' } });
    assert.deepEqual(stored.map(l => [l.role, l.phase, l.riskArea, l.forecastCost.toFixed(6)]), [['Audit Manager', 'UNASSIGNED', null, '375.000000'], ['Senior', 'FIELDWORK', 'Revenue', '750.000000']]);

    // A changed approved rate between preview and execute invalidates the review.
    const second = randomUUID();
    const before = await value(await post('/budget-preparation/preview', { requestId: second, fields: fields('1') }));
    await db.rateCardVersion.update({ where: { id: manager.id }, data: { status: 'SUPERSEDED' } });
    await card('Audit Manager', '800', 2n);
    await failure(await post('/budget-preparation', { requestId: second, fields: before.fields, requestHash: before.requestHash, reviewBasis: before.reviewBasis, reviewed: true }),
      409, 'revision.stale', 'Budget context or approved rates changed. Review again.');

    // Approval needs a different authorized practitioner on the exact current draft.
    const approval = { budgetId: prepared.budgetId, expectedVersion: '1' };
    await failure(await post('/budget-approval/preview', { requestId: randomUUID(), fields: approval }), 400, 'protected-state.denied', 'A different authorized practitioner must approve this draft.');
    await failure(await post('/budget-approval/preview', { requestId: randomUUID(), fields: { ...approval, expectedVersion: '2' } }), 409, 'revision.stale', 'The draft changed. Refresh and review again.');
    await failure(await post('/budget-approval/preview', { requestId: randomUUID(), fields: { ...approval, expectedVersion: '0' } }), 400, 'request.invalid', 'Select the exact current draft budget.');
    for (const user of [staff, unassigned])
      await assert.rejects(previewBudgetApproval(actor(user), engagementId, { requestId: randomUUID(), fields: approval }), refused('scope.denied', 'Budget approval is unavailable.'));
    const approvalId = randomUUID();
    const approvalPreview = await previewBudgetApproval(actor(rita), engagementId, { requestId: approvalId, fields: approval });
    assert.equal(approvalPreview.forecastCost, '1125.000000');
    assert.equal(approvalPreview.currency, 'QAR');
    assert.deepEqual(approvalPreview.lines.map(l => [l.phase, l.role, l.minutes, l.cost]), [['FIELDWORK', 'Senior', 90, '750.000000'], ['UNASSIGNED', 'Audit Manager', 30, '375.000000']]);
    const approvalConfirm = { requestId: approvalId, fields: approvalPreview.fields, requestHash: approvalPreview.requestHash, reviewBasis: approvalPreview.reviewBasis, reviewed: true };
    const approved = await executeBudgetApproval(actor(rita), engagementId, approvalConfirm);
    assert.equal(JSON.stringify(approved.preview), JSON.stringify(approvalPreview));
    assert.deepEqual(await executeBudgetApproval(actor(rita), engagementId, approvalConfirm), approved);
    const approvedRow = await db.engagementBudget.findUniqueOrThrow({ where: { id: prepared.budgetId } });
    assert.equal(approvedRow.status, 'APPROVED');
    assert.equal(approvedRow.approvedByUserId, rita);
    assert.equal(approvedRow.approvedAt?.toISOString(), approved.createdAt);

    // The plain routes answer { id } and { code } and 204; a new draft supersedes nothing until approved.
    const plainLines = [{ role: 'Audit Manager', activity: 'General', forecastMinutes: 60 }];
    assert.deepEqual(await failure(await post('/budgets', { currency: 'QAR', expectedVersion: '0', lines: plainLines }), 400, 'revision.stale'), { code: 'revision.stale' });
    assert.deepEqual(await failure(await post('/budgets', { currency: 'QAR', expectedVersion: '1', lines: [] }), 400, 'request.invalid'), { code: 'request.invalid' });
    assert.deepEqual(await failure(await post('/budgets', { currency: 'QAR', expectedVersion: '1', lines: [{ ...plainLines[0], forecastMinutes: 0 }] }), 400, 'time.invalid'), { code: 'time.invalid' });
    assert.deepEqual(await failure(await post('/budgets', { currency: 'QAR', expectedVersion: '1', lines: [{ ...plainLines[0], role: 'Audit Partner' }] }), 400, 'time.rate-missing'), { code: 'time.rate-missing' });
    await failure(await post('/budgets', { currency: 'QAR', expectedVersion: '0', lines: plainLines }, true, `engagements/${otherEngagement}`), 403, 'scope.denied');
    const draft = await ok(await post('/budgets', { currency: 'QAR', expectedVersion: '1', lines: plainLines }));
    assert.deepEqual(Object.keys(draft), ['id']);
    const draftLine = await db.budgetLine.findFirstOrThrow({ where: { budgetId: draft.id } });
    assert.equal(draftLine.ratePerHour.toFixed(6), '800.000000');
    assert.equal(draftLine.forecastCost.toFixed(6), '800.000000');
    assert.deepEqual(await failure(await post(`/budgets/${draft.id}/approve`, {}), 400, 'protected-state.denied'), { code: 'protected-state.denied' });
    await failure(await post(`/budgets/${randomUUID()}/approve`, {}), 403, 'scope.denied');
    // Rita revises the draft; the earlier draft is superseded and Mia approves Rita's version.
    const ritaDraft = await saveEngagementBudget(actor(rita), engagementId, { currency: 'QAR', expectedVersion: '2', lines: plainLines });
    assert.equal((await db.engagementBudget.findUniqueOrThrow({ where: { id: draft.id } })).status, 'SUPERSEDED');
    const approvedPlain = await post(`/budgets/${ritaDraft.id}/approve`, {});
    assert.equal(approvedPlain.status, 204, await approvedPlain.clone().text());
    assert.equal((await post(`/budgets/${ritaDraft.id}/approve`, {})).status, 204);
    assert.equal((await db.engagementBudget.findUniqueOrThrow({ where: { id: prepared.budgetId } })).status, 'SUPERSEDED');
    assert.deepEqual(await failure(await post(`/budgets/${draft.id}/approve`, {}), 400, 'protected-state.denied'), { code: 'protected-state.denied' });
    for (const user of [staff, unassigned])
      await assert.rejects(approveEngagementBudget(actor(user), engagementId, ritaDraft.id), (e: unknown) => (e as { status?: number }).status === 403);
    const statuses = await db.engagementBudget.findMany({ where: { engagementId }, orderBy: { version: 'asc' }, select: { version: true, status: true } });
    assert.deepEqual(statuses.map(s => `${s.version}:${s.status}`), ['1:SUPERSEDED', '2:SUPERSEDED', '3:APPROVED']);

    // The database keeps versions, lines and receipts append-only and the priced cost exact.
    await assert.rejects(db.$executeRawUnsafe('UPDATE "BudgetLine" SET "forecastMinutes" = 1'));
    await assert.rejects(db.$executeRawUnsafe('DELETE FROM "BudgetLine"'));
    await assert.rejects(db.$executeRawUnsafe('DELETE FROM "EngagementBudget"'));
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "EngagementBudget" SET status = 'DRAFT' WHERE id = $1::uuid`, ritaDraft.id));
    await assert.rejects(db.$executeRawUnsafe('UPDATE "BudgetPreparation" SET "reviewBasis" = $1', 'c'.repeat(64)));
    await assert.rejects(db.$executeRawUnsafe('DELETE FROM "BudgetApproval"'));
    const insertLine = (budgetId: string, cost: string) => db.$executeRawUnsafe(`INSERT INTO "BudgetLine" ("id", "firmId", "budgetId", "rateCardVersionId", "role", "activity", "phase", "riskArea", "forecastMinutes", "ratePerHour", "forecastCost")
      SELECT $1::uuid, $2::uuid, $3::uuid, id, 'Audit Supervisor', 'General', 'PLANNING', NULL, 1, "ratePerHour", $4::numeric FROM "RateCardVersion" WHERE "firmId" = $2::uuid AND role = 'Audit Supervisor'`,
      randomUUID(), firmId, budgetId, cost);
    await assert.rejects(insertLine(ritaDraft.id, '8.333333'));
    const open = await saveEngagementBudget(actor(rita), engagementId, { currency: 'QAR', expectedVersion: '3', lines: plainLines });
    await assert.rejects(insertLine(open.id, '8.333334'));
    assert.equal(await insertLine(open.id, '8.333333'), 1);

    // Planning: the graded members by level, the latest approved budget with retained uncorrected time as actuals,
    // the open draft and candidates for managers, and the latest version.
    const gradeOf = (userId: string, grade: string) => db.practiceStaffGradeAssignment.create({ data: { firmId, userId, grade, effectiveFrom: new Date('2026-01-01T00:00:00Z'), assignedBy: colleague } });
    const miaGrade = await gradeOf(fixtureUser, 'AUDIT_MANAGER');
    const samGrade = await gradeOf(staff, 'AUDIT_SENIOR');
    const rateCard = (await db.practiceRateCard.create({ data: { firmId, grade: 'AUDIT_MANAGER', currency: 'QAR', hourlyRate: '300', effectiveFrom: new Date('2026-01-01T00:00:00Z'), createdBy: fixtureUser } })).id;
    const timeEntry = async (minutes: number, phase: string | null) => (await db.practiceTimeEntry.create({ data: {
      firmId, clientId, engagementId, staffUserId: fixtureUser, gradeAssignmentId: miaGrade.id, rateCardId: rateCard, workDate: new Date('2026-11-02T00:00:00Z'),
      minutes, grade: 'AUDIT_MANAGER', currency: 'QAR', hourlyRateSnapshot: '300', chargeOutValueSnapshot: String(minutes * 5), phase,
    } })).id;
    await timeEntry(90, 'FIELDWORK');
    await timeEntry(30, null);
    const replaced = await timeEntry(600, 'FIELDWORK');
    const replacement = await timeEntry(1, 'PLANNING');
    await db.practiceTimeEntryCorrection.create({ data: { firmId, engagementId, staffUserId: fixtureUser, originalEntryId: replaced, replacementEntryId: replacement, reason: 'Wrong duration', correctedBy: fixtureUser } });
    // The newer ledger carries no-charge effort; only an independently approved current entry counts.
    const noChargeTaskCreatedAt = new Date('2026-11-01T07:00:00Z');
    const noChargeTask = await db.workTask.create({ data: {
      id: randomUUID(), firmId, clientId, engagementId, title: 'Non-chargeable engagement work', status: 'IN_PROGRESS',
      assigneeUserId: staff, phase: 'UNASSIGNED', createdAt: noChargeTaskCreatedAt,
    } });
    await db.nativePracticeTimeTask.create({ data: { workTaskId: noChargeTask.id, firmId, clientId, engagementId, createdByUserId: staff, createdAt: noChargeTaskCreatedAt } });
    const noCharge = (durationMinutes: number, startMinute: number, approved: boolean) => db.$transaction(async tx => {
      const entry = await tx.nativePracticeTimeEntry.create({ data: {
        id: randomUUID(), firmId, clientId, engagementId, nativeTimeTaskId: noChargeTask.id, workTaskId: noChargeTask.id,
        workflowTaskBindingId: null, ownerUserId: staff, assigneeUserIdSnapshot: staff,
        workDate: new Date('2026-11-03T00:00:00Z'), startMinute, durationMinutes, role: 'Audit Senior',
        activity: 'Internal review', phase: 'UNASSIGNED', narrative: 'Synthetic planning evidence', narrativeVisibility: 'INTERNAL', billable: false,
      } });
      await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId: entry.id, sequence: 1, submissionRound: 0,
        action: 'DRAFT_CREATED', actorUserId: staff } });
      if (approved) {
        await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId: entry.id, sequence: 2,
          submissionRound: 1, action: 'SUBMITTED', actorUserId: staff } });
        await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId: entry.id, sequence: 3,
          submissionRound: 1, action: 'APPROVED', actorUserId: fixtureUser } });
      }
      return entry.id;
    });
    const approvedNoCharge = await noCharge(45, 480, true);
    const draftNoCharge = await noCharge(60, 600, false);
    const nativeStatuses = new Map((await db.nativePracticeTimeCurrent.findMany({
      where: { entryId: { in: [approvedNoCharge, draftNoCharge] } }, select: { entryId: true, status: true },
    })).map(entry => [entry.entryId, entry.status]));
    assert.equal(nativeStatuses.get(approvedNoCharge), 'APPROVED');
    assert.equal(nativeStatuses.get(draftNoCharge), 'DRAFT');
    const planning = await ok(await get('/planning'));
    assert.deepEqual(planning.team, [
      { assignmentId: miaGrade.id, userId: fixtureUser, name: 'Mia Manager', levelLabel: 'Audit Manager', authorizationRole: 'REVIEWER', certified: false },
      { assignmentId: samGrade.id, userId: staff, name: 'Sam Staff', levelLabel: 'Audit Senior', authorizationRole: 'PREPARER', certified: false },
    ]);
    assert.equal(planning.budgetState, 'APPROVED');
    assert.deepEqual(planning.budget, {
      id: ritaDraft.id, version: '3', currency: 'QAR', forecastMinutes: 60, forecastCost: '800.000000', actualMinutes: 166, actualCost: '605.000000',
      rows: [
        { phase: 'PLANNING', riskArea: '—', forecastMinutes: 0, forecastCost: '0', actualMinutes: 1, actualCost: '5.000000' },
        { phase: 'FIELDWORK', riskArea: '—', forecastMinutes: 0, forecastCost: '0', actualMinutes: 90, actualCost: '450.000000' },
        { phase: 'UNASSIGNED', riskArea: '—', forecastMinutes: 60, forecastCost: '800.000000', actualMinutes: 75, actualCost: '150.000000' },
      ],
    });
    assert.equal(planning.latestBudgetVersion, '4');
    assert.deepEqual(planning.draft, { id: open.id, version: '4', currency: 'QAR', canApprove: true, lines: [
      { role: 'Audit Supervisor', activity: 'General', phase: 'PLANNING', riskArea: null, minutes: 1, cost: '8.333333' },
      { role: 'Audit Manager', activity: 'General', phase: 'UNASSIGNED', riskArea: null, minutes: 60, cost: '800.000000' },
    ] });
    assert.equal(planning.canManageStaffing, true);
    assert.equal(planning.canPrepareBudget, true);
    assert.deepEqual(planning.candidates, [
      { userId: admin, name: 'Ada Admin', department: null, certified: false },
      { userId: rita, name: 'Rita Reviewer', department: null, certified: false },
      { userId: unassigned, name: 'Uma Unassigned', department: null, certified: false },
    ]);
    const ritaView = await engagementPlanning(actor(rita), engagementId);
    assert.equal(ritaView.draft?.canApprove, false);
    const staffView = await engagementPlanning(actor(staff), engagementId);
    assert.deepEqual([staffView.canManageStaffing, staffView.canPrepareBudget, staffView.draft, staffView.candidates], [false, false, null, []]);
    assert.equal(staffView.budget?.actualMinutes, 166);
    assert.equal(staffView.budget?.actualCost, '605.000000');
    for (const user of [admin, unassigned]) await assert.rejects(engagementPlanning(actor(user), engagementId), refused('scope.denied', 'Planning unavailable.'));
    assert.deepEqual(await failure(await get('/planning', `engagements/${otherEngagement}`), 403, 'scope.denied'), { code: 'scope.denied' });
    await failure(await get('/planning', 'engagements/nope'), 404, 'not.found');

    // An exact Senior rate for one activity must win over its canonical fallback, while another activity still uses
    // the explicit alias and the latest approved card wins independently for a third slot. Exercise the full line limit.
    const bulkEngagement = (await engagement(clientId, 'Budget rate cohort')).id, bulkRoot = `engagements/${bulkEngagement}`;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: bulkEngagement, role: 'REVIEWER' } });
    const fallback = await db.rateCardVersion.findFirstOrThrow({ where: { firmId, role: 'Audit Supervisor', activity: 'General', status: 'APPROVED' }, orderBy: { version: 'desc' } });
    const latestManager = await db.rateCardVersion.findFirstOrThrow({ where: { firmId, role: 'Audit Manager', activity: 'General', status: 'APPROVED' }, orderBy: { version: 'desc' } });
    await card('Audit Supervisor', '600', 1n, 'APPROVED', 'Research');
    const exactAlias = await card('Senior', '900', 1n, 'APPROVED', 'Research');
    const bulkSlots = [{ role: 'Senior', activity: 'General', approved: fallback },
      { role: 'Senior', activity: 'Research', approved: exactAlias }, { role: 'Audit Manager', activity: 'General', approved: latestManager }];
    const bulkLines = Array.from({ length: 200 }, (_unused, index) => {
      const { role, activity } = bulkSlots[index % bulkSlots.length];
      return { role, activity, forecastMinutes: 60, phase: 'FIELDWORK', riskArea: `Area ${index}` };
    });
    const bulkRequest = randomUUID();
    const start = performance.now();
    const bulkPreview = await value(await post('/budget-preparation/preview', { requestId: bulkRequest, fields: fields('0', bulkLines) }, true, bulkRoot));
    const bulkResult = await value(await post('/budget-preparation', {
      requestId: bulkRequest, fields: bulkPreview.fields, requestHash: bulkPreview.requestHash, reviewBasis: bulkPreview.reviewBasis, reviewed: true,
    }, true, bulkRoot));
    console.log('Synthetic budget rate cohort', { lines: bulkLines.length, previewAndExecuteMs: Math.round(performance.now() - start) });
    const expectedRates = bulkLines.map((line, index) => [line.riskArea, bulkSlots[index % bulkSlots.length].approved.id,
      bulkSlots[index % bulkSlots.length].approved.ratePerHour.toFixed(6)]);
    assert.deepEqual(bulkPreview.lines.map((line: { riskArea: string; rateCardId: string; forecastCost: string }) => [line.riskArea, line.rateCardId, line.forecastCost]), expectedRates);
    assert.deepEqual(bulkResult.preview, bulkPreview);
    const savedBulk = await db.budgetLine.findMany({ where: { firmId, budgetId: bulkResult.budgetId },
      select: { riskArea: true, rateCardVersionId: true, forecastCost: true } });
    assert.deepEqual(savedBulk.map(row => [row.riskArea, row.rateCardVersionId, row.forecastCost.toFixed(6)]).sort(), expectedRates.sort());
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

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
import { practiceAnalyticsPageBilling } from '../../../packages/server/src/typed-sql/generated/sql.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('practice analytics pages engagement economics and reports utilization, task performance, review turnaround and client wait for firm-wide readers', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_analytics').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-analytics-token', AUTH_PROVIDER: 'development', WEB_ORIGIN: 'http://localhost:4200' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, PracticeAnalyticsUiController, StaffSessionController, StaffSignInController, StaffSessionGuard, practiceAnalytics,
      PRACTICE_ANALYTICS_DEFINITIONS, adoptAuditWorkprogram, submitProcedureWork, reviewProcedureWork } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    // Pat is a firm-wide Partner; Sam prepares on one client; Cleo holds no grant in the firm, so her assignment is unavailable.
    const firmId = randomUUID(), clientId = randomUUID(), sam = randomUUID(), cleo = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Analytics firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Gulf Trading WLL', commercialName: 'Gulf' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'pat@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: sam, email: 'sam@example.test', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: cleo, email: 'cleo@example.test', displayName: 'Cleo Outside', role: 'PREPARER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: sam, reason: 'firm partner' } });
    await db.roleGrant.create({ data: { userId: sam, capability: 'ENGAGEMENT_READ', firmId, clientId, grantedBy: fixtureUser, reason: 'client work' } as never });

    const engagement = async (periodEnd: string) => (await db.engagement.create({ data: { firmId, clientId, name: `Audit ${periodEnd}`, serviceRoute: 'FinancialStatementAudit',
      serviceProfileId: 'standard', periodStart: new Date(`${periodEnd.slice(0, 4)}-01-01T00:00:00Z`), periodEnd: new Date(`${periodEnd}T00:00:00Z`) } })).id;
    const [first, second] = [await engagement('2026-12-31'), await engagement('2025-12-31')].sort();
    for (const engagementId of [first, second])
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId, role: 'APPROVER' } });
    const rateCard = (await db.practiceRateCard.create({ data: { firmId, grade: 'AUDIT_SENIOR', currency: 'QAR', hourlyRate: '300', effectiveFrom: new Date('2026-01-01T00:00:00Z'), createdBy: fixtureUser } })).id;
    const gradeAssignment = (await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: fixtureUser, grade: 'AUDIT_SENIOR', effectiveFrom: new Date('2026-01-01T00:00:00Z'), assignedBy: sam } })).id;
    const timeEntry = async (engagementId: string, workDate: string, minutes: number) => (await db.practiceTimeEntry.create({ data: {
      firmId, clientId, engagementId, staffUserId: fixtureUser, gradeAssignmentId: gradeAssignment, rateCardId: rateCard, workDate: new Date(`${workDate}T00:00:00Z`),
      minutes, grade: 'AUDIT_SENIOR', currency: 'QAR', hourlyRateSnapshot: '300', chargeOutValueSnapshot: String(minutes * 5),
    } })).id;
    const billedEntry = await timeEntry(first, '2026-11-02', 90);
    await timeEntry(first, '2026-11-03', 30);
    const replaced = await timeEntry(first, '2026-11-04', 600);
    const replacement = await timeEntry(first, '2026-11-04', 60);
    const secondEntry = await timeEntry(second, '2026-11-05', 60);
    await db.practiceTimeEntryCorrection.create({ data: { firmId, engagementId: first, staffUserId: fixtureUser, originalEntryId: replaced,
      replacementEntryId: replacement, reason: 'Wrong duration', correctedBy: fixtureUser } as never });
    await timeEntry(second, '2026-10-30', 45);

    // One posted invoice bills the first engagement's 90 minutes; an approved budget of three hours covers it.
    const account = randomUUID(), invoice = randomUUID();
    await db.billingAccount.create({ data: { id: account, firmId, clientId, currency: 'QAR', createdAt: new Date() } });
    await db.billingInvoice.create({ data: { id: invoice, firmId, billingAccountId: account, invoiceNumber: 'TIME-0001', currency: 'QAR', subtotal: '450', tax: '0', total: '450',
      createdByUserId: fixtureUser, createdAt: new Date(), status: 'POSTED', approvedByUserId: sam, approvedAt: new Date(), postedAt: new Date() } });
    await db.billingInvoiceLine.create({ data: { id: randomUUID(), firmId, invoiceId: invoice, description: 'Fieldwork time', quantity: '1.5', unitPrice: '300', lineTotal: '450',
      sourceKind: 'TIME', sourceId: billedEntry, sourceRevision: 1n } });
    const rateVersion = randomUUID(), budget = randomUUID();
    await db.rateCardVersion.create({ data: { id: rateVersion, firmId, version: 1n, role: 'Audit Senior', activity: 'General', currency: 'QAR', ratePerHour: '300',
      status: 'APPROVED', createdByUserId: sam, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date() } });
    await db.engagementBudget.create({ data: { id: budget, firmId, clientId, engagementId: first, version: 1n, currency: 'QAR', status: 'DRAFT', createdByUserId: sam, createdAt: new Date() } });
    await db.budgetLine.create({ data: { id: randomUUID(), firmId, budgetId: budget, rateCardVersionId: rateVersion, role: 'Audit Senior', activity: 'General', phase: 'FIELDWORK',
      forecastMinutes: 180, ratePerHour: '300', forecastCost: '900' } });

    // Capacity: 22 Sunday-to-Thursday days of 480 minutes in November 2026, less one day of leave.
    await db.staffProfile.create({ data: { id: randomUUID(), firmId, userId: fixtureUser, department: 'Audit', skills: '', weeklyCapacityMinutes: 2400,
      targetUtilizationPercent: '75', updatedAt: new Date(), updatedByUserId: fixtureUser } });
    await db.staffAvailability.create({ data: { id: randomUUID(), firmId, userId: fixtureUser, startDate: new Date('2026-11-10T00:00:00Z'), endDate: new Date('2026-11-10T00:00:00Z'),
      kind: 'LEAVE', minutesPerDay: 480, recordedAt: new Date(), recordedByUserId: fixtureUser } });

    const task = (title: string, dueDate: string, status: string, assigneeUserId: string | null, completedAt: string | null) => ({ id: randomUUID(), firmId, clientId,
      engagementId: first, title, status, phase: 'UNASSIGNED', assigneeUserId, dueDate: new Date(`${dueDate}T00:00:00Z`), createdAt: new Date('2026-10-01T00:00:00Z'),
      completedAt: completedAt ? new Date(completedAt) : null });
    await db.workTask.createMany({ data: [
      task('On time', '2026-11-05', 'COMPLETED', fixtureUser, '2026-11-03T09:00:00Z'),
      task('Overdue', '2026-11-06', 'OPEN', fixtureUser, null),
      task('Late', '2026-11-10', 'COMPLETED', null, '2026-11-20T09:00:00Z'),
      task('Cancelled', '2026-11-11', 'CANCELLED', fixtureUser, null),
      task('Outside assignee', '2026-11-25', 'OPEN', cleo, null),
      task('Outside the period', '2026-12-05', 'OPEN', fixtureUser, null),
    ] });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class AnalyticsModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, PracticeAnalyticsUiController], providers: [StaffSessionGuard] })(AnalyticsModule);
      return AnalyticsModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (query: string) => fetch(`${origin}/api/ui/practice/analytics?${query}`, { headers: { cookie } });
    const failure = async (response: Response, status: number, code: string, message: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const body = await response.json();
      assert.deepEqual([body.code, body.message], [code, message]);
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };

    // Dates are bound first, then the page, then the period.
    const pageMessage = 'Choose an engagement page size from 1 to 100 and a valid cursor.';
    await failure(await get('from=2026-11-01'), 400, 'request.invalid', 'Choose a from and to date.');
    await failure(await get('from=2026-02-30&to=2026-11-30'), 400, 'request.invalid', 'Choose a from and to date.');
    await failure(await get('from=2026-11-01&to=2026-11-30&engagementPageSize=0'), 400, 'analytics.invalid-page', pageMessage);
    await failure(await get('from=2026-11-01&to=2026-11-30&engagementPageSize=101'), 400, 'analytics.invalid-page', pageMessage);
    await failure(await get('from=2026-11-01&to=2026-11-30&afterEngagementId=00000000-0000-0000-0000-000000000000'), 400, 'analytics.invalid-page', pageMessage);
    await failure(await get('from=2026-11-30&to=2026-11-01'), 400, 'analytics.invalid', 'Choose a period of up to about two years.');
    await failure(await get('from=2024-01-01&to=2026-03-12'), 400, 'analytics.invalid', 'Choose a period of up to about two years.');
    assert.equal((await ok(await get('from=2024-01-01&to=2026-03-11'))).to, '2026-03-11');

    // A draft budget is not the current approved budget.
    const draft = await ok(await get('from=2026-11-01&to=2026-11-30'));
    assert.deepEqual([draft.engagements[0].budgetMinutes, draft.engagements[0].budgetValue], [0, null]);
    await db.engagementBudget.update({ where: { id: budget }, data: { status: 'APPROVED', approvedByUserId: fixtureUser, approvedAt: new Date() } });

    const view = await ok(await get('from=2026-11-01&to=2026-11-30'));
    assert.deepEqual([view.from, view.to, view.engagementPageSize, view.hasMoreEngagements, view.nextEngagementId], ['2026-11-01', '2026-11-30', 50, false, null]);
    assert.deepEqual(view.definitions, PRACTICE_ANALYTICS_DEFINITIONS);
    assert.deepEqual(view.engagements.map((row: { engagementId: string }) => row.engagementId), [first, second]);
    const firstRow = view.engagements[0], secondRow = view.engagements[1];
    const firstEnd = (await db.engagement.findUniqueOrThrow({ where: { id: first } })).periodEnd!.toISOString().slice(0, 10);
    assert.deepEqual(firstRow, {
      engagementId: first, label: `Gulf · FinancialStatementAudit ${firstEnd}`, currency: 'QAR', budgetMinutes: 180, budgetValue: '900.000000', actualMinutes: 180,
      standardValue: '900.000000', actualCost: null, billed: '450.000000', collected: '0.000000', realizationPercent: '50', billingRealizationToDatePreviewPercent: null, contractRealizationPercent: null, collectionPercent: '0', profit: null,
      marginPercent: null, budgetVarianceMinutes: 0, costComplete: false, contractedFee: null, contractCurrency: null, lifetimeStandardValue: null,
      contractedFeeLessStandardValue: null, nonChargeableMinutes: 0, lifetimeNonChargeableMinutes: 0,
    });
    // The corrected-away entry drops out and its replacement counts; time outside the period does not.
    assert.deepEqual([secondRow.actualMinutes, secondRow.standardValue, secondRow.billed, secondRow.collected, secondRow.realizationPercent, secondRow.collectionPercent,
      secondRow.budgetMinutes, secondRow.budgetValue, secondRow.budgetVarianceMinutes], [60, '300.000000', '0.000000', '0.000000', '0', null, 0, null, -60]);

    assert.deepEqual(view.departments, [{ department: 'Audit', capacityMinutes: 10_080, chargeableMinutes: 240, utilizationPercent: '2.4', targetPercent: '75' }]);
    assert.deepEqual(view.milestones, { due: 4, completed: 2, completedOnTime: 1, completedLate: 1, overdue: 2, completionPercent: '50', onTimePercent: '25' });
    assert.deepEqual(view.workload, [
      { assigneeKey: fixtureUser.replaceAll('-', ''), assigneeName: 'Pat Partner', due: 2, completed: 1, open: 1, overdue: 1 },
      { assigneeKey: 'unassigned', assigneeName: 'Unassigned', due: 1, completed: 1, open: 0, overdue: 0 },
      { assigneeKey: 'unavailable', assigneeName: 'Unavailable staff assignment', due: 1, completed: 0, open: 1, overdue: 1 },
    ]);
    assert.equal(view.phaseWorkload.length, 8);
    assert.deepEqual(view.phaseWorkload.at(-1), { phase: 'UNASSIGNED_PHASE', label: 'Unassigned phase', due: 4, completed: 2, open: 2, overdue: 2, completionPercent: '50' });
    assert.deepEqual(view.phaseWorkload[0], { phase: 'CLIENT_ONBOARDING', label: 'Client Onboarding', due: 0, completed: 0, open: 0, overdue: 0, completionPercent: null });
    assert.deepEqual(view.reviewTurnaround, { decisions: 0, reviewed: 0, changesRequired: 0, measured: 0, excluded: 0, averageHours: null });
    assert.equal(view.clientWait.available, false);
    assert.deepEqual([view.clientWait.intervals, view.clientWait.averageCompletedHours], [0, null]);
    assert.ok(view.clientWait.unavailableReason.length > 0);

    // Engagement pages follow identity order; period-wide summaries never change with the cursor.
    const pageOne = await ok(await get('from=2026-11-01&to=2026-11-30&engagementPageSize=1'));
    assert.deepEqual([pageOne.engagements.map((row: { engagementId: string }) => row.engagementId), pageOne.hasMoreEngagements, pageOne.nextEngagementId], [[first], true, first]);
    const pageTwo = await ok(await get(`from=2026-11-01&to=2026-11-30&engagementPageSize=1&afterEngagementId=${first.toUpperCase()}`));
    assert.deepEqual([pageTwo.engagements.map((row: { engagementId: string }) => row.engagementId), pageTwo.hasMoreEngagements, pageTwo.nextEngagementId], [[second], false, null]);
    assert.deepEqual(pageTwo.milestones, view.milestones);

    // Exercise the normal work-program commands and read their actual independent decisions through the signed-in API.
    // A return remains a historical decision after corrected work is submitted and accepted.
    await db.engagement.update({ where: { id: first }, data: { state: 'FIELDWORK_EXECUTION' } });
    await db.membership.create({ data: { userId: sam, firmId, clientId, engagementId: first, role: 'PREPARER' } });
    await db.roleGrant.createMany({ data: [fixtureUser, sam].flatMap(userId => ['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND'].map(capability => ({
      userId, capability, firmId, clientId, engagementId: first, grantedBy: fixtureUser, reason: 'Work-program analytics fixture',
    }))) });
    await adoptAuditWorkprogram(fixtureUser, first);
    const procedureCode = 'WF-02-03';
    const submitWork = (evidence: string) => submitProcedureWork(sam, first, procedureCode, {
      workPerformed: 'Reconcile the test ledger to its supporting schedule',
      evidenceReferences: [evidence], conclusion: 'Investigate any remaining discrepancy',
    });
    const reportFrom = new Date().toISOString().slice(0, 10);
    await submitWork('analytics-first-test-schedule');
    await reviewProcedureWork(fixtureUser, first, procedureCode, { decision: 'RETURN', rationale: 'Identify the outstanding synthetic adjustment.' });
    await submitWork('analytics-corrected-test-schedule');
    await reviewProcedureWork(fixtureUser, first, procedureCode, { decision: 'ACCEPT', rationale: 'The corrected schedule agrees to the test ledger.' });
    const reportTo = new Date().toISOString().slice(0, 10);
    const actual = await ok(await get(`from=${reportFrom}&to=${reportTo}`));
    assert.deepEqual(actual.reviewTurnaround, { decisions: 2, reviewed: 1, changesRequired: 1, measured: 2, excluded: 0, averageHours: '0' });

    // Fixed historic timestamps exercise the UTC range, exact preceding submission and half-even mean.
    // Seed timestamps in the disposable database, not by changing the application clock or a stored event.
    const events = await db.auditWorkprogramProcedure.findMany({
      where: { engagementId: first, procedureCode: { in: ['WF-02-04', 'WF-02-05', 'WF-02-06', 'WF-02-07'] } },
      select: { id: true, procedureCode: true }, orderBy: { procedureCode: 'asc' },
    });
    assert.equal(events.length, 4);
    type EventKind = 'SUBMIT_WORK' | 'REVIEW_ACCEPT' | 'REVIEW_RETURN' | 'SET_APPLICABILITY';
    const datedEvent = (index: number, revision: number, eventKind: EventKind, time: string) => ({
      id: randomUUID(), firmId, clientId, engagementId: first, procedureId: events[index]!.id, revision, eventKind,
      status: eventKind === 'SUBMIT_WORK' ? 'SUBMITTED' : eventKind === 'REVIEW_ACCEPT' ? 'REVIEWED' : eventKind === 'REVIEW_RETURN' ? 'RETURNED' : 'OPEN',
      actorUserId: eventKind === 'SUBMIT_WORK' ? sam : fixtureUser, applicability: 'APPLICABLE',
      workPerformed: 'Historical synthetic schedule', evidenceReferences: ['test-schedule'], conclusion: 'Fixture only',
      rationale: '', occurredAt: new Date(time),
    });
    await db.auditWorkprogramProcedureEvent.createMany({ data: [
      datedEvent(0, 1, 'SUBMIT_WORK', '2026-10-31T20:00:00Z'),
      datedEvent(0, 2, 'REVIEW_RETURN', '2026-11-01T02:15:00Z'), // 6.25 h
      datedEvent(0, 3, 'SUBMIT_WORK', '2026-11-01T02:45:00Z'),
      datedEvent(0, 4, 'REVIEW_ACCEPT', '2026-11-01T07:00:00Z'), // 4.25 h, average 5.25 => 5.2
      datedEvent(1, 1, 'SUBMIT_WORK', '2026-11-03T09:00:00Z'),
      datedEvent(1, 2, 'REVIEW_ACCEPT', '2026-11-03T08:00:00Z'), // chronology is excluded from the mean
      datedEvent(2, 1, 'SUBMIT_WORK', '2026-11-30T23:00:00Z'),
      datedEvent(2, 2, 'REVIEW_ACCEPT', '2026-12-01T00:00:00Z'), // exclusive end of November
      datedEvent(3, 1, 'SUBMIT_WORK', '2026-11-03T06:00:00Z'),
      datedEvent(3, 2, 'SET_APPLICABILITY', '2026-11-03T07:00:00Z'),
      datedEvent(3, 3, 'REVIEW_ACCEPT', '2026-11-03T08:00:00Z'), // no exact preceding submission
    ] });
    const november = await ok(await get('from=2026-11-01&to=2026-11-30'));
    assert.deepEqual(november.reviewTurnaround, { decisions: 4, reviewed: 3, changesRequired: 1, measured: 2, excluded: 2, averageHours: '5.2' });
    const novemberPageTwo = await ok(await get(`from=2026-11-01&to=2026-11-30&engagementPageSize=1&afterEngagementId=${first}`));
    assert.deepEqual(novemberPageTwo.reviewTurnaround, november.reviewTurnaround);

    // Mixed currencies make the engagement's money unavailable rather than converted.
    // A posted USD invoice for the second engagement's time makes its money unavailable rather than converted.
    const usdInvoice = randomUUID();
    await db.billingInvoice.create({ data: { id: usdInvoice, firmId, billingAccountId: account, invoiceNumber: 'USD-0001', currency: 'USD', subtotal: '80', tax: '0', total: '80',
      createdByUserId: fixtureUser, createdAt: new Date(), status: 'POSTED', approvedByUserId: sam, approvedAt: new Date(), postedAt: new Date() } });
    await db.billingInvoiceLine.create({ data: { id: randomUUID(), firmId, invoiceId: usdInvoice, description: 'Fieldwork time', quantity: '1', unitPrice: '80', lineTotal: '80',
      sourceKind: 'TIME', sourceId: secondEntry, sourceRevision: 1n } });
    const mixed = (await ok(await get('from=2026-11-01&to=2026-11-30'))).engagements[1];
    assert.deepEqual([mixed.currency, mixed.actualMinutes, mixed.standardValue, mixed.billed, mixed.collected, mixed.realizationPercent, mixed.costComplete],
      ['MIXED', 60, null, null, null, null, false]);

    // A second month's work ledger is not the boundary for previously posted billing. Keep a billing-only
    // engagement on the page, but don't fetch its 128 lines to answer an unrelated engagement's page.
    const historic = await engagement('2024-12-31');
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: historic, role: 'APPROVER' } });
    const historicSourceIds = Array.from({ length: 128 }, () => randomUUID());
    await db.practiceTimeEntry.createMany({ data: historicSourceIds.map(id => ({
      id, firmId, clientId, engagementId: historic, staffUserId: fixtureUser, gradeAssignmentId: gradeAssignment,
      rateCardId: rateCard, workDate: new Date('2026-05-10T00:00:00Z'), minutes: 1, grade: 'AUDIT_SENIOR', currency: 'QAR',
      hourlyRateSnapshot: '300', chargeOutValueSnapshot: '5',
    })) });
    const historicInvoice = randomUUID(), draftInvoice = randomUUID();
    await db.billingInvoice.createMany({ data: [
      { id: historicInvoice, firmId, billingAccountId: account, invoiceNumber: 'HISTORIC-POSTED', currency: 'QAR',
        subtotal: '640', tax: '0', total: '640', status: 'POSTED', createdByUserId: fixtureUser, createdAt: new Date(),
        approvedByUserId: sam, approvedAt: new Date(), postedAt: new Date() },
      { id: draftInvoice, firmId, billingAccountId: account, invoiceNumber: 'HISTORIC-DRAFT', currency: 'QAR',
        subtotal: '5', tax: '0', total: '5', status: 'DRAFT', createdByUserId: fixtureUser, createdAt: new Date() },
    ] });
    await db.billingInvoiceLine.createMany({ data: [...historicSourceIds.map(sourceId => ({
      id: randomUUID(), firmId, invoiceId: historicInvoice, description: 'Historical period audit time', quantity: '1', unitPrice: '5', lineTotal: '5',
      sourceKind: 'TIME', sourceId, sourceRevision: 1n,
    })), { id: randomUUID(), firmId, invoiceId: draftInvoice, description: 'Unposted fee proposal', quantity: '1', unitPrice: '5',
      lineTotal: '5', sourceKind: 'TIME', sourceId: historicSourceIds[0], sourceRevision: 1n }] });

    const eligibility = [first, second, historic].sort();
    const month = 'from=2026-06-01&to=2026-06-30&engagementPageSize=1';
    let cursor: string | null = null;
    const orderedPages = [];
    for (const expected of eligibility) {
      const result = await ok(await get(month + (cursor === null ? '' : `&afterEngagementId=${cursor}`)));
      assert.deepEqual(result.engagements.map((row: { engagementId: string }) => row.engagementId), [expected]);
      cursor = result.nextEngagementId as string | null;
      orderedPages.push(result);
    }
    assert.equal(cursor, null);
    const historicRow = orderedPages[eligibility.indexOf(historic)].engagements[0];
    assert.deepEqual([historicRow.actualMinutes, historicRow.standardValue, historicRow.currency, historicRow.billed, historicRow.collected],
      [0, '0.000000', 'QAR', '640.000000', '0.000000']);
    for (const p of orderedPages) assert.deepEqual(p.departments, orderedPages[0].departments);
    const unrelatedBilling = await db.$queryRawTyped(practiceAnalyticsPageBilling(firmId, first));
    const historicBilling = await db.$queryRawTyped(practiceAnalyticsPageBilling(firmId, historic));
    assert.deepEqual(unrelatedBilling.map(r => r.invoiceId), [invoice]);
    assert.equal(historicBilling.length, 128);
    assert.ok(historicBilling.every(r => r.invoiceId === historicInvoice));

    // A shared invoice is apportioned by posted line share even when the two engagements are on different pages.
    const sharedInvoice = randomUUID();
    const [firstShared, historicShared] = [await timeEntry(first, '2026-05-12', 90), await timeEntry(historic, '2026-05-13', 30)];
    const postedAt = new Date('2026-08-01T08:00:00Z'); // work-date filter stays June, even as billing continues later
    await db.billingInvoice.create({ data: { id: sharedInvoice, firmId, billingAccountId: account, invoiceNumber: 'SHARED-SETTLEMENT',
      currency: 'QAR', subtotal: '600', tax: '0', total: '600', status: 'POSTED', createdByUserId: fixtureUser, createdAt: postedAt,
      approvedByUserId: sam, approvedAt: postedAt, postedAt } });
    await db.billingInvoiceLine.createMany({ data: [
      { id: randomUUID(), firmId, invoiceId: sharedInvoice, description: 'First engagement time', quantity: '1.5', unitPrice: '300',
        lineTotal: '450', sourceKind: 'TIME', sourceId: firstShared, sourceRevision: 1n },
      { id: randomUUID(), firmId, invoiceId: sharedInvoice, description: 'Historic engagement time', quantity: '0.5', unitPrice: '300',
        lineTotal: '150', sourceKind: 'TIME', sourceId: historicShared, sourceRevision: 1n },
    ] });
    const movementAt = new Date('2026-08-02T08:00:00Z');
    const receive = async (invoiceId: string, amount: string) => {
      const receiptId = randomUUID(), allocationId = randomUUID();
      await db.billingReceipt.create({ data: { id: receiptId, firmId, billingAccountId: account,
        amount, currency: 'QAR', reference: 'Synthetic payment', recordedByUserId: fixtureUser, receivedAt: movementAt } });
      await db.billingReceiptAllocation.create({ data: { id: allocationId, firmId, receiptId, invoiceId, amount, createdAt: movementAt } });
      return allocationId;
    };
    const adjustedReceipt = await receive(sharedInvoice, '10.000007');
    await receive(sharedInvoice, '6.000005');
    await receive(historicInvoice, '4.000000');
    await db.billingReceiptAllocationReversal.createMany({ data: ['1.000001', '2.000003', '0.100000'].map((amount, index) => ({
      id: randomUUID(), firmId, receiptAllocationId: adjustedReceipt, revision: BigInt(index + 1), amount,
      reference: 'Synthetic return', reason: 'Part of payment returned', submittedByUserId: fixtureUser, submittedAt: movementAt,
      ...(index < 2 ? { status: 'APPROVED', reviewedByUserId: sam, reviewedAt: new Date('2026-08-03T08:00:00Z'), reviewReason: 'Independently reviewed' }
        : { status: 'PENDING_REVIEW' }),
    })) });
    await db.billingCreditNote.create({ data: { id: randomUUID(), firmId, billingAccountId: account, invoiceId: sharedInvoice,
      noteNumber: 'SHARED-CREDIT', currency: 'QAR', amount: '8.000008', reason: 'Synthetic fee adjustment', createdByUserId: fixtureUser, createdAt: movementAt } });
    const moneyFor = (row: { actualMinutes: number; billed: string | null; collected: string | null }) => [row.actualMinutes, row.billed, row.collected];
    const whole = await ok(await get('from=2026-06-01&to=2026-06-30'));
    const firstMoney = [0, '893.999994', '9.750006'];
    const historicMoney = [0, '787.999998', '7.250002'];
    assert.deepEqual(moneyFor(whole.engagements.find((item: { engagementId: string }) => item.engagementId === first)), firstMoney);
    assert.deepEqual(moneyFor(whole.engagements.find((item: { engagementId: string }) => item.engagementId === historic)), historicMoney);
    for (const [target, expected] of [[first, firstMoney], [historic, historicMoney]] as const) {
      const predecessor = eligibility[eligibility.indexOf(target) - 1];
      const result = await ok(await get(month + (predecessor === undefined ? '' : `&afterEngagementId=${predecessor}`)));
      assert.deepEqual(result.engagements.map((item: { engagementId: string }) => item.engagementId), [target]);
      assert.deepEqual(moneyFor(result.engagements[0]), expected);
    }

    // A client-scoped preparer is refused; a firm-wide finance manager may read.
    await assert.rejects(practiceAnalytics({ userId: sam, firmId } as never, { from: '2026-11-01', to: '2026-11-30' }),
      (error: { code?: string }) => error.code === 'scope.denied');
    await db.user.update({ where: { id: sam }, data: { role: 'BILLING' } });
    await db.roleGrant.create({ data: { userId: sam, capability: 'PRACTICE_MANAGE', firmId, grantedBy: fixtureUser, reason: 'finance manager' } });
    // Staff cost and margin are for Partners and finance; an administrator reads the rest (R23-D07).
    const readAgain = () => practiceAnalytics({ userId: sam, firmId } as never, { from: '2026-11-01', to: '2026-11-30' });
    const asFinance = await readAgain();
    assert.deepEqual([asFinance.engagements.length, asFinance.staffCostVisible], [3, true]);
    await db.user.update({ where: { id: sam }, data: { role: 'ADMIN' } });
    const asAdministrator = await readAgain();
    assert.deepEqual([asAdministrator.engagements.length, asAdministrator.staffCostVisible], [3, false]);
    assert.ok(asAdministrator.engagements.every(row => row.actualCost === null && row.profit === null && row.marginPercent === null && !row.costComplete));

    // Keep the selected-period measure exact across large, individually valid snapshots. Two half-hour rows
    // together earn a micro-unit that neither stored (individually half-even rounded) row contains.
    const exactEngagement = await engagement('2026-10-31'), staffUserId = randomUUID();
    const effectiveFrom = new Date('2026-01-01T00:00:00Z'), grade = 'AUDIT_MANAGER';
    const capturedRate = '900000000000.000001';
    await db.user.create({ data: { id: staffUserId, email: 'exact-rate@example.test', displayName: 'Synthetic Rate Staff', role: 'PREPARER' } });
    await db.membership.create({ data: { userId: staffUserId, firmId, clientId, engagementId: exactEngagement, role: 'PREPARER' } });
    const precisionRate = await db.practiceRateCard.create({ data: { firmId, grade, currency: 'QAR', hourlyRate: capturedRate, effectiveFrom, createdBy: fixtureUser } });
    const precisionGrade = await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: staffUserId, grade, effectiveFrom, assignedBy: fixtureUser } });
    const snapshot = (offset: number, minutes: number) => ({
      firmId, clientId, engagementId: exactEngagement, staffUserId, gradeAssignmentId: precisionGrade.id, rateCardId: precisionRate.id,
      workDate: new Date(Date.UTC(2026, 0, 1 + offset)), grade, currency: 'QAR', minutes, hourlyRateSnapshot: capturedRate,
      chargeOutValueSnapshot: minutes === 60 ? capturedRate : '450000000000.000000',
    });
    await db.practiceTimeEntry.createMany({ data: [...Array.from({ length: 120 }, (_unused, index) => snapshot(index, 60)), snapshot(120, 30), snapshot(121, 30)] });
    const [expected] = await db.$queryRaw<{ weighted: string; snapshots: string }[]>`
      SELECT round(SUM("hourlyRateSnapshot" * minutes) / 60, 6)::text AS weighted,
        SUM("chargeOutValueSnapshot")::text AS snapshots
      FROM "PracticeTimeEntry" WHERE "firmId" = ${firmId}::uuid AND "engagementId" = ${exactEngagement}::uuid`;
    assert.deepEqual(expected, { weighted: '108900000000000.000121', snapshots: '108900000000000.000120' });
    const precisionView = await ok(await get('from=2026-01-01&to=2026-05-03'));
    const precisionRow = precisionView.engagements.find((item: { engagementId: string }) => item.engagementId === exactEngagement);
    assert.deepEqual([precisionRow.actualMinutes, precisionRow.currency, precisionRow.standardValue, precisionRow.realizationPercent],
      [7260, 'QAR', expected!.weighted, '0']);
    await db.practiceTimeEntry.create({ data: { ...snapshot(123, 60), rateCardId: null, hourlyRateSnapshot: null, chargeOutValueSnapshot: null } });
    const missingRateView = await ok(await get('from=2026-01-01&to=2026-05-04'));
    const missingRateRow = missingRateView.engagements.find((item: { engagementId: string }) => item.engagementId === exactEngagement);
    assert.deepEqual([missingRateRow.actualMinutes, missingRateRow.standardValue, missingRateRow.realizationPercent], [7320, null, null]);

    await db.user.update({ where: { id: fixtureUser }, data: { active: false } });
    assert.notEqual((await get('from=2026-11-01&to=2026-11-30')).status, 200);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

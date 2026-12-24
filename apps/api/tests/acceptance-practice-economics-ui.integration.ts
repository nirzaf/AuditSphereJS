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

/**
 * Revision 2.3 AC-40 (M5-02) and the measurable part of AC-39 (M5-01, M5-02), read through the real practice analytics
 * route on PostgreSQL. AC-40: a QAR 20,000 contracted fee against QAR 25,000 of billable standard value gives a standard-fee
 * contribution of -QAR 5,000 that is never presented as accounting profit, and actual cost stays unavailable because no
 * internal cost rate exists. AC-39: 80 billable hours against 100 available hours is 80% utilization, 20 independently
 * approved no-charge hours take approved actual hours to 100 without a standard value, and a zero capacity denominator
 * gives no figure rather than a fabricated one. An approved billable entry without a captured charge-out rate leaves
 * the standard value unavailable.
 */
test('[AC-39] [AC-40] practice economics show utilization and fee contribution from their stated bases without inventing figures', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_acceptance_economics')
    .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-economics-token', AUTH_PROVIDER: 'development', WEB_ORIGIN: 'http://localhost:4200' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, PracticeAnalyticsUiController, PracticePreviewPolicyUiController, PracticeTimeEntryController, ResourcePlanningUiController, StaffSessionController, StaffSignInController,
      StaffSessionGuard, InternalGuard, PRACTICE_ANALYTICS_DEFINITIONS, createStaffSession, staffXsrfToken, UiAccountController, PortfolioUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    // Pat is a firm-wide Partner who reads practice analytics. Sam records the audit time; Ava sits in a department whose
    // whole period is recorded leave, so that department has no available hours at all.
    const firmId = randomUUID(), clientId = randomUUID(), sam = randomUUID(), ava = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Economics firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Doha Logistics WLL', commercialName: 'Doha Logistics' } as never });
    await db.user.createMany({ data: [
      { id: fixtureUser, email: 'pat@economics.test', displayName: 'Pat Partner', role: 'APPROVER' },
      { id: sam, email: 'sam@economics.test', displayName: 'Sam Senior', role: 'PREPARER' },
      { id: ava, email: 'ava@economics.test', displayName: 'Ava Advisory', role: 'PREPARER' },
    ] });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: sam, reason: 'firm partner' } });
    await db.roleGrant.createMany({ data: [sam, ava].map(userId => ({
      userId, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason: 'Synthetic capacity calendar staff',
    })) });
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'FY2026 audit', serviceRoute: 'FinancialStatementAudit',
      serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } });
    const engagementId = engagement.id;
    await db.membership.create({ data: { userId: sam, firmId, clientId, engagementId, role: 'PREPARER' } });

    // The contracted fee is QAR 20,000, carried by a retained accepted proposal and its approved quotation.
    const leadId = randomUUID(), opportunityId = randomUUID(), proposalId = randomUUID(), quotationVersionId = randomUUID();
    const now = new Date(), offer = 'a'.repeat(64);
    await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: 'Doha Logistics WLL', status: 'QUALIFIED', createdBy: fixtureUser } });
    await db.opportunity.create({ data: { id: opportunityId, firmId, leadId, serviceRoute: 'FinancialStatementAudit',
      periodStart: engagement.periodStart!, periodEnd: engagement.periodEnd!, practiceClientId: clientId, entityScope: 'Single entity audit' } });
    await db.opportunityProposal.create({ data: {
      id: proposalId, firmId, opportunityId, practiceClientId: clientId, revision: 1n, status: 'ACCEPTED',
      serviceProfileId: 'standard', scope: 'Statutory audit of the FY2026 financial statements', deliverables: 'Audit report',
      exclusions: '', dependencies: '', fee: '20000', currency: 'QAR', periodStart: engagement.periodStart!, periodEnd: engagement.periodEnd!,
      createdAt: now, sentAt: now, sentOfferSha256: offer, responseAt: now, responseOfferSha256: offer, respondentName: 'Finance director',
      respondentEmail: 'finance@doha-logistics.test', responseChannel: 'EMAIL', responseEvidenceReference: 'Signed acceptance on file',
    } });
    await db.quotationVersion.create({ data: {
      id: quotationVersionId, firmId, proposalId, revision: 1n, currency: 'QAR', lines: [{ description: 'Statutory audit' }],
      complexityFactor: '1', riskPremiumPercent: '0', discountPercent: '0', nonStandardTerms: false, baseAmount: '20000',
      complexityAmount: '0', riskPremiumAmount: '0', discountAmount: '0', fee: '20000', inputHash: 'b'.repeat(64),
      status: 'APPROVED', requiredApprovals: [], createdByUserId: fixtureUser, createdAt: now, approvedAt: now,
    } });
    await db.engagementFeeAgreement.create({ data: {
      id: randomUUID(), firmId, proposalId, quotationVersionId, practiceClientId: clientId, engagementId,
      currency: 'QAR', agreedFee: '20000', advancePercent: '50', createdByUserId: fixtureUser, createdAt: now,
    } });

    const runCapacityBrowser = process.env['RUN_RESOURCE_CAPACITY_BROWSER'] === '1';
    class EconomicsModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, PracticeAnalyticsUiController, PracticePreviewPolicyUiController,
      PracticeTimeEntryController, ResourcePlanningUiController, ...(runCapacityBrowser ? [UiAccountController, PortfolioUiController] : [])],
      providers: [StaffSessionGuard, InternalGuard] })(EconomicsModule);
    app = await NestFactory.create<NestFastifyApplication>(EconomicsModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const analyticsUrl = `${origin}/api/ui/practice/analytics?from=2026-11-01&to=2026-11-17`;
    const unworked = await fetch(analyticsUrl, { headers: { cookie } });
    assert.equal(unworked.status, 200);
    const beforeTime = (await unworked.json()).engagements[0];
    assert.equal(beforeTime.engagementId, engagementId);
    assert.equal(beforeTime.contractRealizationPercent, null, 'no approved billable time gives no denominator');

    // Sam's charge-out rate is QAR 250 an hour. 80 hours fall inside the reporting period and 20 earlier hours on the same
    // engagement complete 100 lifetime billable hours, a standard value of QAR 25,000. No staff cost rate is recorded.
    const rateCard = (await db.practiceRateCard.create({ data: { firmId, grade: 'AUDIT_SENIOR', currency: 'QAR', hourlyRate: '250',
      effectiveFrom: new Date('2026-01-01T00:00:00Z'), createdBy: fixtureUser } })).id;
    const gradeAssignment = (await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: sam, grade: 'AUDIT_SENIOR',
      effectiveFrom: new Date('2026-01-01T00:00:00Z'), assignedBy: fixtureUser } })).id;
    const time = (workDate: string, minutes: number) => ({
      firmId, clientId, engagementId, staffUserId: sam, gradeAssignmentId: gradeAssignment, rateCardId: rateCard,
      workDate: new Date(`${workDate}T00:00:00Z`), minutes, grade: 'AUDIT_SENIOR', currency: 'QAR', hourlyRateSnapshot: '250',
      chargeOutValueSnapshot: String(minutes * 250 / 60),
    });
    const periodDays = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05',
      '2026-11-08', '2026-11-09', '2026-11-11', '2026-11-12', '2026-11-15'];
    await db.practiceTimeEntry.createMany({ data: [
      ...periodDays.map(day => time(day, 480)),
      time('2026-10-20', 600), time('2026-10-21', 600),
    ] });
    // A posted QAR 4,500 invoice ties back to work in both periods, so the existing mixed-date ratio and
    // the D07 same-cohort preview must differ. No receipt is recorded and collection is a separate measure.
    const billedTimes = await db.practiceTimeEntry.findMany({
      where: { firmId, engagementId, workDate: { in: [new Date('2026-10-20T00:00:00Z'), new Date('2026-11-01T00:00:00Z')] } },
      select: { id: true, minutes: true, chargeOutValueSnapshot: true },
    });
    assert.equal(billedTimes.length, 2);
    const account = randomUUID(), invoice = randomUUID();
    await db.billingAccount.create({ data: { id: account, firmId, clientId, currency: 'QAR', createdAt: now } });
    await db.billingInvoice.create({ data: { id: invoice, firmId, billingAccountId: account, invoiceNumber: 'D07-0001',
      currency: 'QAR', subtotal: '4500', tax: '0', total: '4500', createdByUserId: sam, createdAt: now,
      status: 'POSTED', approvedByUserId: fixtureUser, approvedAt: now, postedAt: now } });
    for (const priced of billedTimes) {
      assert.ok(priced.chargeOutValueSnapshot);
      await db.billingInvoiceLine.create({ data: { id: randomUUID(), firmId, invoiceId: invoice, description: 'Retained billable time',
        quantity: String(priced.minutes / 60), unitPrice: '250', lineTotal: priced.chargeOutValueSnapshot,
        sourceKind: 'TIME', sourceId: priced.id, sourceRevision: 1n } });
    }
    // AC-39: independently approved non-billable (no-charge) time lives in the native time ledger. It counts in
    // approved actual/total hours but has no captured charge-out rate and no standard value. The append-only event
    // stream moves a draft through submission to an approval by someone other than its owner.
    const registerNativeTimeTask = async (engagementId: string) => {
      const nativeTaskId = randomUUID();
      const nativeCreatedAt = new Date('2026-11-01T07:00:00Z');
      await db.workTask.create({ data: {
        id: nativeTaskId, firmId, clientId, engagementId, title: 'Non-chargeable practice time', status: 'IN_PROGRESS',
        assigneeUserId: sam, phase: 'UNASSIGNED', createdAt: nativeCreatedAt,
      } });
      await db.nativePracticeTimeTask.create({ data: {
        workTaskId: nativeTaskId, firmId, clientId, engagementId, createdByUserId: sam, createdAt: nativeCreatedAt,
      } });
      return { nativeTaskId, engagementId };
    };
    const nativeScope = await registerNativeTimeTask(engagementId);
    const nativeEntry = async (workDate: string, startMinute: number, durationMinutes: number, approve: boolean, scope = nativeScope) => {
      const { nativeTaskId, engagementId } = scope;
      const entryId = randomUUID();
      await db.$transaction(async tx => {
        await tx.nativePracticeTimeEntry.create({ data: {
          id: entryId, firmId, clientId, engagementId, workflowTaskBindingId: null, nativeTimeTaskId: nativeTaskId, workTaskId: nativeTaskId,
          ownerUserId: sam, assigneeUserIdSnapshot: sam, workDate: new Date(`${workDate}T00:00:00Z`), startMinute, durationMinutes,
          role: 'Audit Senior', activity: 'Non-chargeable training', phase: 'UNASSIGNED',
          narrative: 'Approved non-chargeable training time', narrativeVisibility: 'INTERNAL', billable: false,
        } });
        await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId, sequence: 1, submissionRound: 0,
          action: 'DRAFT_CREATED', actorUserId: sam } });
        if (approve) {
          await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId, sequence: 2, submissionRound: 1,
            action: 'SUBMITTED', actorUserId: sam } });
          await tx.nativePracticeTimeEvent.create({ data: { id: randomUUID(), firmId, entryId, sequence: 3, submissionRound: 1,
            action: 'APPROVED', actorUserId: fixtureUser } });
        }
      });
      return entryId;
    };
    // 20 no-charge hours (1,200 minutes) are approved; a 300-minute draft stays out of approved actual hours.
    await nativeEntry('2026-11-16', 540, 600, true);
    await nativeEntry('2026-11-17', 540, 600, true);
    await nativeEntry('2026-11-15', 0, 300, false);

    // Capacity: 13 Sunday-to-Thursday days of 480 minutes from 1 to 17 November 2026, less 240 minutes of recorded leave,
    // is exactly 6,000 minutes (100 hours) for Sam. Ava's leave covers every working day, so Advisory has zero capacity.
    await db.staffProfile.createMany({ data: [
      { id: randomUUID(), firmId, userId: sam, department: 'Audit', skills: '', weeklyCapacityMinutes: 2400,
        targetUtilizationPercent: '75', updatedAt: now, updatedByUserId: fixtureUser },
      { id: randomUUID(), firmId, userId: ava, department: 'Advisory', skills: '', weeklyCapacityMinutes: 2400,
        targetUtilizationPercent: '60', updatedAt: now, updatedByUserId: fixtureUser },
    ] });
    await db.staffAvailability.createMany({ data: [
      { id: randomUUID(), firmId, userId: sam, startDate: new Date('2026-11-10T00:00:00Z'), endDate: new Date('2026-11-10T00:00:00Z'),
        kind: 'LEAVE', minutesPerDay: 240, recordedAt: now, recordedByUserId: fixtureUser },
      { id: randomUUID(), firmId, userId: ava, startDate: new Date('2026-11-01T00:00:00Z'), endDate: new Date('2026-11-17T00:00:00Z'),
        kind: 'LEAVE', minutesPerDay: 480, recordedAt: now, recordedByUserId: fixtureUser },
    ] });

    const response = await fetch(analyticsUrl, { headers: { cookie } });
    assert.equal(response.status, 200, await response.clone().text());
    const view = await response.json();

    // AC-39: utilization is billable hours over available hours, 4,800 / 6,000 = 80%: the 20 no-charge hours do not
    // enter the numerator. The period's approved actual hours are 80 billable + 20 no-charge = 100 hours.
    assert.deepEqual(view.departments, [
      { department: 'Advisory', capacityMinutes: 0, chargeableMinutes: 0, utilizationPercent: null, targetPercent: '60' },
      { department: 'Audit', capacityMinutes: 6000, chargeableMinutes: 4800, utilizationPercent: '80', targetPercent: '75' },
    ]);

    // The actual Capacity calendar must report the same approved work, but its utilization remains billable-only.
    const resources = await fetch(`${origin}/api/ui/practice/resources?start=2026-11-01&weeks=3`, { headers: { cookie } });
    assert.equal(resources.status, 200, await resources.clone().text());
    const { grid } = await resources.json() as { grid: { rows: { userId: string; weeks: unknown[] }[] } };
    assert.deepEqual(grid.rows.find(row => row.userId === sam)?.weeks[2], {
      weekStart: '2026-11-15', capacityMinutes: 2400, unavailableMinutes: 0, plannedMinutes: 0,
      approvedActualMinutes: 1680, plannedUtilizationPercent: '0', actualUtilizationPercent: '20',
      overAllocated: false, approvedBillableMinutes: 480,
    }, '480 billable and 1,200 approved no-charge minutes count as work; the 300-minute draft is excluded');
    assert.deepEqual(grid.rows.find(row => row.userId === ava)?.weeks[0], {
      weekStart: '2026-11-01', capacityMinutes: 0, unavailableMinutes: 2400, plannedMinutes: 0,
      approvedActualMinutes: 0, plannedUtilizationPercent: null, actualUtilizationPercent: null,
      overAllocated: false, approvedBillableMinutes: 0,
    }, 'no-charge work from another staff member does not enter this row');

    if (runCapacityBrowser) {
      const syntheticToken = jar.get('auditsphere_session');
      assert.ok(syntheticToken);
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/resource-capacity.config.ts'], { env: { ...process.env, RESOURCE_CAPACITY_ORIGIN: origin,
            RESOURCE_CAPACITY_STAFF_TOKEN: syntheticToken }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Capacity calendar Chromium verification failed.')));
      });
    }

    // AC-40: the lifetime standard value is QAR 25,000 against the QAR 20,000 contracted fee, a contribution of
    // -QAR 5,000. Without an internal cost rate, actual cost, profit and margin stay unavailable rather than derived.
    assert.equal(view.engagements.length, 1);
    const row = view.engagements[0];
    assert.equal(row.engagementId, engagementId);
    assert.equal(row.contractRealizationPercent, '80', 'agreed fee over lifetime standard value, independent of invoicing');
    assert.deepEqual([row.currency, row.actualMinutes, row.standardValue, row.nonChargeableMinutes],
      ['QAR', 6000, '20000.000000', 1200], '100 actual hours: 80 billable, 20 no-charge with no standard value');
    assert.deepEqual([row.contractedFee, row.contractCurrency, row.lifetimeStandardValue, row.contractedFeeLessStandardValue],
      ['20000.000000', 'QAR', '25000.000000', '-5000.000000']);
    assert.deepEqual([row.actualCost, row.costComplete, row.profit, row.marginPercent], [null, false, null, null]);
    assert.deepEqual([row.billed, row.collected, row.realizationPercent, row.billingRealizationToDatePreviewPercent, row.collectionPercent],
      ['4500.000000', '0.000000', '22.5', '18', '0']);
    // Admin-only Finance preview visibility: the default holds until a separate reviewer approves the exact proposal.
    const path = `${origin}/api/ui/administration/practice-reporting`;
    const otherFirm = randomUUID();
    await db.firm.create({ data: { id: otherFirm, name: 'Other practice' } });
    const financeSession = async (email: string, scope: string, capabilities: string[]) => {
      const id = randomUUID();
      await db.user.create({ data: { id, email, displayName: 'Synthetic Finance user', role: 'BILLING' } });
      for (const capability of capabilities) await db.roleGrant.create({ data: {
        userId: id, firmId: scope, capability, grantedBy: fixtureUser, reason: 'Synthetic Finance assignment',
      } });
      const { sessionToken } = await createStaffSession(id);
      return { cookie: `auditsphere_session=${sessionToken}`, 'x-xsrf-token': staffXsrfToken(sessionToken) };
    };
    const maker = await financeSession('maker@economics.test', firmId, ['PRACTICE_MANAGE', 'PRACTICE_POST']);
    const reviewer = await financeSession('reviewer@economics.test', firmId, ['PRACTICE_POST']);
    const outside = await financeSession('other@economics.test', otherFirm, ['PRACTICE_POST']);
    const post = (suffix: string, headers: Record<string, string>, body: object) =>
      fetch(path + suffix, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ok = async (result: Response) => {
      assert.equal(result.status, 200, await result.clone().text());
      return result.json();
    };
    const denied = async (result: Response, status: number, code: string) => {
      assert.equal(result.status, status, await result.clone().text());
      assert.equal((await result.json()).code, code);
    };
    const revision = (version: string, headers = reviewer) => fetch(path + '/revisions/' + version, { headers });
    assert.deepEqual(await ok(await revision('0')), { version: '0', mode: 'SHOW_PREVIEW', currentlyEffective: true,
      effectiveAt: null, decision: null });
    await denied(await revision('01'), 400, 'policy.version-invalid');
    await denied(await revision('9223372036854775808'), 400, 'policy.version-invalid');
    const proposalInput = { mode: 'HIDE_PREVIEW', expectedEffectiveVersion: '0', reviewed: true, reason: 'Use the existing reporting figures only' };
    const approvalInput = { expectedProposalVersion: '1', reviewed: true, reason: 'Reviewed the exact visibility setting' };
    assert.deepEqual(view.reportingPreviewPolicy, { mode: 'SHOW_PREVIEW', version: '0', effectiveAt: null });
    await denied(await fetch(path, { headers: { cookie } }), 403, 'scope.denied');
    await denied(await post('/proposals', reviewer, proposalInput), 403, 'scope.denied');
    await denied(await post('/proposals', maker, { ...proposalInput, mode: 'BYPASS' }), 400, 'request.invalid');
    const a = await ok(await post('/proposals', maker, proposalInput));
    const before = await ok(await fetch(path, { headers: reviewer }));
    assert.equal(before.effective.version, '0');
    assert.equal(before.proposals[0].canApprove, true);
    await denied(await revision('1'), 404, 'policy.not-found');
    await denied(await post(`/proposals/${a.id}/approve`, outside, approvalInput), 404, 'policy.not-found');
    await denied(await post(`/proposals/${a.id}/approve`, maker, approvalInput), 403, 'policy.independent-review');
    await denied(await post(`/proposals/${a.id}/approve`, reviewer, { ...approvalInput, expectedProposalVersion: '2' }), 409, 'revision.stale');
    assert.deepEqual(await ok(await post(`/proposals/${a.id}/approve`, reviewer, approvalInput)), { version: '1' });
    const hidden = await ok(await fetch(analyticsUrl, { headers: { cookie } }));
    assert.equal(hidden.reportingPreviewPolicy.version, '1');
    assert.equal(hidden.reportingPreviewPolicy.mode, 'HIDE_PREVIEW');
    assert.deepEqual([hidden.engagements[0].billingRealizationToDatePreviewPercent, hidden.engagements[0].realizationPercent,
      hidden.engagements[0].collectionPercent, hidden.engagements[0].contractRealizationPercent], [null, '22.5', '0', '80']);
    await denied(await post('/proposals', maker, proposalInput), 409, 'revision.stale');
    const b = await ok(await post('/proposals', maker, { ...proposalInput, mode: 'SHOW_PREVIEW', expectedEffectiveVersion: '1' }));
    const otherReport = await ok(await fetch(path, { headers: outside }));
    assert.deepEqual(otherReport.effective, { mode: 'SHOW_PREVIEW', version: '0', effectiveAt: null });
    assert.deepEqual(otherReport.proposals, []);
    assert.deepEqual(await ok(await post(`/proposals/${b.id}/approve`, reviewer, { ...approvalInput, expectedProposalVersion: '2' })), { version: '2' });
    const restored = await ok(await fetch(analyticsUrl, { headers: { cookie } }));
    assert.deepEqual([restored.reportingPreviewPolicy.version, restored.engagements[0].billingRealizationToDatePreviewPercent], ['2', '18']);
    const history = await ok(await fetch(path, { headers: reviewer }));
    assert.deepEqual(history.proposals.map((p: { version: string; mode: string; status: string }) => [p.version, p.mode, p.status]),
      [['2', 'SHOW_PREVIEW', 'APPROVED'], ['1', 'HIDE_PREVIEW', 'APPROVED']]);
    assert.deepEqual(hidden.reportingPreviewPolicy.version, '1');
    await assert.rejects(db.practiceReportingPreviewApproval.update({ where: { proposalId: a.id }, data: { mode: 'SHOW_PREVIEW' } }));

    // The independently approved revision remains interpretable after it leaves the recent proposal window.
    const proposal = await db.practiceReportingPreviewProposal.findUniqueOrThrow({ where: { id: a.id } });
    const approval = await db.practiceReportingPreviewApproval.findUniqueOrThrow({ where: { proposalId: a.id } });
    await db.practiceReportingPreviewProposal.createMany({ data: Array.from({ length: 50 }, (_, i) => ({
      id: randomUUID(), firmId, version: BigInt(i + 3), baseApprovedVersion: 2n, mode: 'HIDE_PREVIEW',
      proposedByUserId: proposal.proposedByUserId, proposedAt: new Date(), reason: 'Synthetic later presentation proposal ' + (i + 3),
    })) });
    const recent = await ok(await fetch(path, { headers: reviewer }));
    assert.equal(recent.proposals.length, 50);
    assert.ok(recent.proposals.every((row: { version: string }) => row.version !== '1'));
    const exactResponse = await revision(hidden.reportingPreviewPolicy.version);
    assert.equal(exactResponse.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await ok(exactResponse), { version: '1', mode: 'HIDE_PREVIEW', currentlyEffective: false,
      effectiveAt: hidden.reportingPreviewPolicy.effectiveAt, decision: { proposalId: a.id, proposedByUserId: proposal.proposedByUserId,
        proposedAt: proposal.proposedAt.toISOString(), proposalReason: proposalInput.reason, approvedByUserId: approval.approvedByUserId,
        approvalReason: approvalInput.reason } });
    const currentProof = await ok(await revision(restored.reportingPreviewPolicy.version, maker));
    assert.deepEqual([currentProof.version, currentProof.currentlyEffective, currentProof.mode], ['2', true, 'SHOW_PREVIEW']);
    assert.deepEqual(await ok(await revision('0')), { version: '0', mode: 'SHOW_PREVIEW', currentlyEffective: false,
      effectiveAt: null, decision: null });
    await denied(await revision('52'), 404, 'policy.not-found');
    await denied(await revision('1', outside), 404, 'policy.not-found');
    assert.equal(await db.practiceReportingPreviewApproval.count({ where: { firmId } }), 2, 'looking up historical proof must not record a decision');

    // A missing rate before the displayed work dates cannot change period metrics, but makes the lifetime comparison unavailable.
    await db.practiceTimeEntry.create({ data: { ...time('2026-10-22', 60), rateCardId: null,
      hourlyRateSnapshot: null, chargeOutValueSnapshot: null } });
    const incompleteResponse = await fetch(`${origin}/api/ui/practice/analytics?from=2026-11-01&to=2026-11-17`, { headers: { cookie } });
    assert.equal(incompleteResponse.status, 200, await incompleteResponse.clone().text());
    const incomplete = (await incompleteResponse.json()).engagements[0];
    assert.equal(incomplete.contractRealizationPercent, null);
    assert.deepEqual([incomplete.standardValue, incomplete.realizationPercent, incomplete.billingRealizationToDatePreviewPercent, incomplete.collectionPercent],
      ['20000.000000', '22.5', null, '0']);


    // The contribution is defined as fee less standard value, explicitly not firm ledger profit, and cost is not invented.
    assert.deepEqual(view.definitions, PRACTICE_ANALYTICS_DEFINITIONS);
    const contribution = PRACTICE_ANALYTICS_DEFINITIONS.find((text: string) => text.startsWith('Contract contribution'));
    assert.ok(contribution && /separate from .*firm ledger profit/.test(contribution));
    assert.ok(PRACTICE_ANALYTICS_DEFINITIONS.some((text: string) => /no charge-out value/.test(text)));

    // AC-39: an approved billable entry with no captured charge-out rate leaves the standard value unavailable rather
    // than zero. Its approved minutes still count; only the money metric is unavailable.
    const unpricedEngagement = await db.engagement.create({ data: {
      firmId, clientId, name: 'FY2026 missing-rate engagement', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
      periodStart: new Date('2026-12-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'),
    } });
    await db.membership.create({ data: { userId: sam, firmId, clientId, engagementId: unpricedEngagement.id, role: 'PREPARER' } });
    await db.practiceTimeEntry.create({ data: {
      firmId, clientId, engagementId: unpricedEngagement.id, staffUserId: sam, gradeAssignmentId: gradeAssignment,
      rateCardId: null, workDate: new Date('2026-12-01T00:00:00Z'), minutes: 60, grade: 'AUDIT_SENIOR', currency: 'QAR',
      hourlyRateSnapshot: null, chargeOutValueSnapshot: null,
    } });
    const unpricedResponse = await fetch(`${origin}/api/ui/practice/analytics?from=2026-12-01&to=2026-12-01`, { headers: { cookie } });
    assert.equal(unpricedResponse.status, 200, await unpricedResponse.clone().text());
    const unpriced = await unpricedResponse.json();
    const missingRate = unpriced.engagements.find((item: { engagementId: string }) => item.engagementId === unpricedEngagement.id);
    assert.ok(missingRate, 'the engagement with the missing-rate time is on the page');
    assert.deepEqual([missingRate.actualMinutes, missingRate.standardValue, missingRate.realizationPercent, missingRate.nonChargeableMinutes],
      [60, null, null, 0], 'missing captured rate: approved billable minutes stay, standard value is unavailable');
    assert.deepEqual([missingRate.actualCost, missingRate.costComplete], [null, false]);
    assert.equal(unpriced.departments.find((department: { department: string }) => department.department === 'Audit').chargeableMinutes, 60);
    // The database admits only the coherent unpriced state: an unpriced snapshot carries no rate card, and a
    // captured snapshot still requires its effective rate card.
    const unpricedRow = { firmId, clientId, engagementId: unpricedEngagement.id, staffUserId: sam, gradeAssignmentId: gradeAssignment,
      workDate: new Date('2026-12-02T00:00:00Z'), minutes: 60, grade: 'AUDIT_SENIOR', currency: 'QAR' };
    await assert.rejects(db.practiceTimeEntry.create({ data: { ...unpricedRow, rateCardId: rateCard,
      hourlyRateSnapshot: null, chargeOutValueSnapshot: null } }), /An unpriced time entry cannot carry a rate card/);
    await assert.rejects(db.practiceTimeEntry.create({ data: { ...unpricedRow, rateCardId: null,
      hourlyRateSnapshot: '250', chargeOutValueSnapshot: '250' } }), /No matching effective charge-out rate|rate_snapshot_pair_check/);
    // AC-39 follow-up: the transport contract and serializer accept the missing-money values over HTTP. The
    // development internal principal (fixtureUser) owns its own unpriced entry and requires a current read grant.
    const patGrade = await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: fixtureUser, grade: 'AUDIT_SENIOR',
      effectiveFrom: new Date('2026-01-01T00:00:00Z'), assignedBy: fixtureUser } });
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: unpricedEngagement.id, role: 'PREPARER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId, engagementId: unpricedEngagement.id,
      grantedBy: fixtureUser, reason: 'AC-39 unpriced list read' } });
    await db.practiceTimeEntry.create({ data: { firmId, clientId, engagementId: unpricedEngagement.id, staffUserId: fixtureUser,
      gradeAssignmentId: patGrade.id, rateCardId: null, workDate: new Date('2026-12-03T00:00:00Z'), minutes: 60, grade: 'AUDIT_SENIOR',
      currency: 'QAR', hourlyRateSnapshot: null, chargeOutValueSnapshot: null } });
    const listResponse = await fetch(`${origin}/api/v1/engagements/${unpricedEngagement.id}/practice/time-entries`, {
      headers: { authorization: 'Bearer ui-economics-token' } });
    assert.equal(listResponse.status, 200, await listResponse.clone().text());
    const unpricedList = await listResponse.json();
    assert.equal(unpricedList.entries.length, 1);
    assert.deepEqual([unpricedList.entries[0].hourlyRate, unpricedList.entries[0].chargeOutValue], [null, null]);
    assert.deepEqual(unpricedList.days, [{ workDate: '2026-12-03', minutes: 60, chargeOutValue: null }]);
    assert.deepEqual(unpricedList.weeks, [{ weekStart: '2026-11-30', minutes: 60, chargeOutValue: null }]);
    assert.deepEqual(unpricedList.totals, { minutes: 60, chargeOutValue: null });

    // A no-charge-only engagement still becomes eligible. Page size 1 must neither drop its approved
    // minutes nor include another engagement, a draft, or a UTC day outside the selected period.
    const nativeOnly = await db.engagement.create({ data: {
      firmId, clientId, name: 'FY2026 no-charge-only engagement', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
      periodStart: new Date('2026-12-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'),
    } });
    const nativeOnlyScope = await registerNativeTimeTask(nativeOnly.id);
    for (let slot = 0; slot < 12; slot += 1) await nativeEntry('2026-12-01', slot * 30, 21, true, nativeOnlyScope);
    await nativeEntry('2026-12-01', 480, 90, false, nativeOnlyScope);
    await nativeEntry('2026-12-02', 480, 60, true, nativeOnlyScope);
    await nativeEntry('2026-12-01', 600, 37, true, nativeScope);
    const totalsUrl = `${origin}/api/ui/practice/analytics?from=2026-12-01&to=2026-12-01`;
    const full = await ok(await fetch(totalsUrl, { headers: { cookie } }));
    const paged = await ok(await fetch(totalsUrl + '&engagementPageSize=1', { headers: { cookie } }));
    const next = await ok(await fetch(totalsUrl + '&engagementPageSize=1&afterEngagementId=' + paged.nextEngagementId, { headers: { cookie } }));
    const last = await ok(await fetch(totalsUrl + '&engagementPageSize=1&afterEngagementId=' + next.nextEngagementId, { headers: { cookie } }));
    assert.deepEqual([paged.hasMoreEngagements, next.hasMoreEngagements, last.hasMoreEngagements], [true, true, false]);
    assert.deepEqual([...paged.engagements, ...next.engagements, ...last.engagements], full.engagements);
    assert.equal(full.engagements.length, 3);
    const nativeOnlyRow = full.engagements.find((item: { engagementId: string }) => item.engagementId === nativeOnly.id);
    assert.deepEqual([nativeOnlyRow.actualMinutes, nativeOnlyRow.nonChargeableMinutes, nativeOnlyRow.currency, nativeOnlyRow.standardValue,
      nativeOnlyRow.actualCost, nativeOnlyRow.costComplete], [252, 252, 'UNAVAILABLE', null, null, false]);
    const contractRow = full.engagements.find((item: { engagementId: string }) => item.engagementId === engagementId);
    assert.deepEqual([contractRow.actualMinutes, contractRow.nonChargeableMinutes, contractRow.currency, contractRow.standardValue,
      contractRow.actualCost, contractRow.costComplete, contractRow.lifetimeNonChargeableMinutes], [37, 37, 'QAR', '0.000000', null, false, 1200 + 37],
      'known currency does not make the cost of approved no-charge time available');
    const end = await ok(await fetch(totalsUrl + '&engagementPageSize=1&afterEngagementId=' + last.engagements[0].engagementId, { headers: { cookie } }));
    assert.deepEqual([end.engagements, end.hasMoreEngagements, end.nextEngagementId], [[], false, null]);
    assert.deepEqual(paged.departments, full.departments);
    assert.deepEqual(next.departments, full.departments);
    assert.deepEqual(last.departments, full.departments);
    assert.equal(full.departments.find((department: { department: string }) => department.department === 'Audit').chargeableMinutes, 60);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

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
 * Revision 2.3 AC-40 (M5-02) and the measurable part of AC-39 (M5-01, M5-02), read through the real practice analytics
 * route on PostgreSQL. AC-40: a QAR 20,000 contracted fee against QAR 25,000 of billable standard value gives a standard-fee
 * contribution of -QAR 5,000 that is never presented as accounting profit, and actual cost stays unavailable because no
 * internal cost rate exists. AC-39: 80 billable hours against 100 available hours is 80% utilization, and a zero capacity
 * denominator gives no figure rather than a fabricated one. No-charge time is not representable here (docs/parity D-P23).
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
    const { db, fixtureUser, PracticeAnalyticsUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      PRACTICE_ANALYTICS_DEFINITIONS } = await import('@auditsphere/server');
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

    class EconomicsModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, PracticeAnalyticsUiController], providers: [StaffSessionGuard] })(EconomicsModule);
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
    const response = await fetch(`${origin}/api/ui/practice/analytics?from=2026-11-01&to=2026-11-17`, { headers: { cookie } });
    assert.equal(response.status, 200, await response.clone().text());
    const view = await response.json();

    // AC-39: utilization is billable hours over available hours, 4,800 / 6,000 = 80%, and the period's total hours are
    // the 80 recorded in it. Zero available hours give no utilization figure at all.
    assert.deepEqual(view.departments, [
      { department: 'Advisory', capacityMinutes: 0, chargeableMinutes: 0, utilizationPercent: null, targetPercent: '60' },
      { department: 'Audit', capacityMinutes: 6000, chargeableMinutes: 4800, utilizationPercent: '80', targetPercent: '75' },
    ]);

    // AC-40: the lifetime standard value is QAR 25,000 against the QAR 20,000 contracted fee, a contribution of
    // -QAR 5,000. Without an internal cost rate, actual cost, profit and margin stay unavailable rather than derived.
    assert.equal(view.engagements.length, 1);
    const row = view.engagements[0];
    assert.equal(row.engagementId, engagementId);
    assert.deepEqual([row.currency, row.actualMinutes, row.standardValue, row.nonChargeableMinutes],
      ['QAR', 4800, '20000.000000', 0], 'the period shows only its own 80 hours');
    assert.deepEqual([row.contractedFee, row.contractCurrency, row.lifetimeStandardValue, row.contractedFeeLessStandardValue],
      ['20000.000000', 'QAR', '25000.000000', '-5000.000000']);
    assert.deepEqual([row.actualCost, row.costComplete, row.profit, row.marginPercent], [null, false, null, null]);

    // The contribution is defined as fee less standard value, explicitly not firm ledger profit, and cost is not invented.
    assert.deepEqual(view.definitions, PRACTICE_ANALYTICS_DEFINITIONS);
    const contribution = PRACTICE_ANALYTICS_DEFINITIONS.find((text: string) => text.startsWith('Contract contribution'));
    assert.ok(contribution && /separate from .*firm ledger profit/.test(contribution));
    assert.ok(PRACTICE_ANALYTICS_DEFINITIONS.some((text: string) => /no charge-out value/.test(text)));
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

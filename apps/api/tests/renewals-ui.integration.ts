import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const DAY = 86_400_000;
const iso = (value: Date) => value.toISOString().slice(0, 10);
const nextYearLess1 = (start: Date) => {
  const year = start.getUTCFullYear() + 1, month = start.getUTCMonth();
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(start.getUTCDate(), last)) - DAY);
};

test('annual renewals propose next periods only for clients with client-wide preparation authority', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_renewals').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-renewals-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const today = new Date(`${iso(new Date())}T00:00:00Z`);
    const at = (days: number) => new Date(today.getTime() + days * DAY);
    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Renewals firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const client = async (name: string, status = 'ACTIVE', legalName?: string) =>
      (await db.client.create({ data: { firmId, name, status, legalName } })).id;
    const alpha = await client('Trading desk alias', 'ACTIVE', 'Alpha Trading and Services LLC');
    const beta = await client('Beta Holdings'), gamma = await client('Gamma Engagement Only');
    const delta = await client('Delta Preparer Role'), archived = await client('Archived Retail', 'ARCHIVED');
    const engagement = async (clientId: string, route: string | null, start: Date, end: Date, role = 'APPROVER', profile = route?.toLowerCase() ?? null) => {
      const id = (await db.engagement.create({ data: { firmId, clientId, name: route ?? 'Legacy audit', serviceRoute: route, serviceProfileId: profile, periodStart: start, periodEnd: end } })).id;
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: id, role } });
      return id;
    };
    const annual = (clientId: string, route: string, end: Date, role?: string) => engagement(clientId, route, new Date(end.getTime() - 364 * DAY), end, role);
    const alphaAudit = await annual(alpha, 'StatutoryAudit', at(-10));
    const olderAlphaAudit = await annual(alpha, 'StatutoryAudit', at(-375));
    const alphaTax = await engagement(alpha, 'TaxReview', new Date(at(20).getTime() - 365 * DAY), at(20));
    const alphaReview = await annual(alpha, 'ReviewEngagement', at(-1));
    await engagement(alpha, null, at(-365), at(-1));
    const betaAudit = await annual(beta, 'StatutoryAudit', at(-30));
    await engagement(beta, 'StatutoryAudit', at(-29), nextYearLess1(at(-29)));
    const betaCompilation = await annual(beta, 'Compilation', at(-40));
    await engagement(beta, 'Compilation', at(-20), at(100));
    const gammaAudit = await annual(gamma, 'StatutoryAudit', at(-5));
    await annual(delta, 'StatutoryAudit', at(-5), 'PREPARER');
    await annual(archived, 'StatutoryAudit', at(-5));
    const grant = (data: Record<string, unknown>) => db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'fixture', ...data } });
    for (const clientId of [alpha, beta, delta, archived]) await grant({ clientId });
    await grant({ clientId: gamma, engagementId: gammaAudit });
    await db.commercialProposal.create({ data: { firmId, clientId: alpha, engagementId: alphaAudit, service: 'StatutoryAudit', periodStart: at(-374), periodEnd: at(-10), totalAmount: '12500.00', currency: 'QAR', status: 'ACCEPTED', createdBy: fixtureUser } });
    for (const amount of ['4000.00', '4100.00'])
      await db.commercialProposal.create({ data: { firmId, clientId: beta, engagementId: betaCompilation, service: 'Compilation', periodStart: at(-404), periodEnd: at(-40), totalAmount: amount, currency: 'QAR', status: 'ACCEPTED', createdBy: fixtureUser } });

    // Retained history, not a reconstruction of consent. Keep the real uniqueness,
    // scope and approved-quotation triggers installed in this disposable fixture.
    async function retainedFee(clientId: string, engagementId: string, amount: string) {
      const leadId = randomUUID(), opportunityId = randomUUID(), proposalId = randomUUID(), quotationVersionId = randomUUID();
      const now = new Date(), offer = 'a'.repeat(64);
      const { periodStart, periodEnd, serviceRoute } = await db.engagement.findUniqueOrThrow({
        where: { id: engagementId }, select: { periodStart: true, periodEnd: true, serviceRoute: true },
      });
      assert.ok(periodStart && periodEnd && serviceRoute);
      await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: 'Synthetic renewal history',
        status: 'QUALIFIED', createdBy: fixtureUser } });
      await db.opportunity.create({ data: { id: opportunityId, firmId, leadId, serviceRoute, periodStart, periodEnd,
        practiceClientId: clientId, entityScope: 'Synthetic retained renewal history' } });
      await db.opportunityProposal.create({ data: {
        id: proposalId, firmId, opportunityId, practiceClientId: clientId, revision: 1n, status: 'ACCEPTED',
        serviceProfileId: 'standard', scope: 'Synthetic renewal scope', deliverables: 'Synthetic renewal output', exclusions: '', dependencies: '',
        fee: amount, currency: 'QAR', periodStart, periodEnd, createdAt: now, sentAt: now, sentOfferSha256: offer,
        responseAt: now, responseOfferSha256: offer, respondentName: 'Fixture respondent', respondentEmail: 'fixture@example.test',
        responseChannel: 'EMAIL', responseEvidenceReference: 'Synthetic retained terms',
      } });
      await db.quotationVersion.create({ data: {
        id: quotationVersionId, firmId, proposalId, revision: 1n, currency: 'QAR', lines: [{ description: 'Synthetic history' }],
        complexityFactor: '1', riskPremiumPercent: '0', discountPercent: '0', nonStandardTerms: false, baseAmount: amount,
        complexityAmount: '0', riskPremiumAmount: '0', discountAmount: '0', fee: amount, inputHash: 'b'.repeat(64),
        status: 'APPROVED', requiredApprovals: [], createdByUserId: fixtureUser, createdAt: now, approvedAt: now,
      } });
      return db.engagementFeeAgreement.create({ data: {
        id: randomUUID(), firmId, proposalId, quotationVersionId, practiceClientId: clientId, engagementId,
        currency: 'QAR', agreedFee: amount, advancePercent: '50', createdByUserId: fixtureUser, createdAt: now,
      } });
    }
    await retainedFee(alpha, alphaAudit, '13001.234567');
    await retainedFee(alpha, olderAlphaAudit, '15500.654321');

    app = await NestFactory.create((() => {
      class RenewalsModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(RenewalsModule);
      return RenewalsModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const cookie = signIn.headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
    const get = (query = '') => fetch(`${origin}/api/ui/portfolio/renewals${query}`, { headers: { cookie } });

    const row = (clientId: string, clientName: string, source: string, route: string, end: Date, status: string, priorFee: unknown = null) => {
      const start = new Date(end.getTime() - (route === 'TaxReview' ? 365 : 364) * DAY), next = new Date(end.getTime() + DAY);
      return { clientId, clientName, sourceEngagementId: source, serviceRoute: route, sourcePeriodStart: iso(start), sourcePeriodEnd: iso(end),
        nextPeriodStart: iso(next), nextPeriodEnd: iso(nextYearLess1(next)), status, priorFee };
    };
    const response = await get();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      search: '', status: 'all', page: 0, pageSize: 25, total: 5, asOfDate: iso(today), throughDate: iso(at(90)), canReadPriorFees: false,
      counts: { overdue: 1, dueToday: 1, upcoming: 1, exists: 1, overlap: 1 },
      items: [
        row(beta, 'Beta Holdings', betaCompilation, 'Compilation', at(-40), 'OVERLAP'),
        row(beta, 'Beta Holdings', betaAudit, 'StatutoryAudit', at(-30), 'EXISTS'),
        row(alpha, 'Alpha Trading and Services LLC', alphaAudit, 'StatutoryAudit', at(-10), 'OVERDUE'),
        row(alpha, 'Alpha Trading and Services LLC', alphaReview, 'ReviewEngagement', at(-1), 'DUE_TODAY'),
        row(alpha, 'Alpha Trading and Services LLC', alphaTax, 'TaxReview', at(20), 'UPCOMING'),
      ],
    }, 'engagement-only grants, a role without preparation authority and archived clients add no rows; preparation scope does not expose fees');

    const overdue = await (await get('?status=OVERDUE')).json();
    assert.deepEqual([overdue.total, overdue.items.map((i: { sourceEngagementId: string }) => i.sourceEngagementId)], [1, [alphaAudit]]);
    const searched = await (await get('?search=%20beta%20')).json();
    assert.deepEqual([searched.search, searched.total, searched.counts.exists], ['beta', 2, 1]);
    const byLegalName = await (await get('?search=alpha%20trading%20and%20services')).json();
    assert.equal(byLegalName.total, 3);
    assert.ok(byLegalName.items.every((item: { clientName: string }) => item.clientName === 'Alpha Trading and Services LLC'));
    assert.equal((await (await get('?search=trading%20desk%20alias')).json()).total, 0);
    assert.equal((await (await get(`?search=${alpha}`)).json()).total, 3, 'a client id finds its rows');
    for (const bad of ['?status=LATE', '?page=-1', '?page=10001', `?search=${'x'.repeat(101)}`, '?search=a%01b'])
      assert.deepEqual([bad, (await get(bad)).status], [bad, 400]);
    assert.deepEqual((await (await get('?page=1')).json()).items, []);

    // A firm-wide grant covers every client where the membership role permits preparation.
    const firmWide = await grant({});
    const feePage = await (await get()).json();
    assert.equal(feePage.canReadPriorFees, true);
    assert.deepEqual(feePage.items.map((i: { clientName: string }) => i.clientName).filter((n: string) => n.startsWith('Gamma')), ['Gamma Engagement Only']);
    assert.deepEqual(feePage.items.filter((i: { priorFee: unknown }) => i.priorFee).map((i: { sourceEngagementId: string; priorFee: unknown }) =>
      [i.sourceEngagementId, i.priorFee]), [[alphaAudit, { amount: '13001.234567', currency: 'QAR' }]],
    'use the exact prior agreement, not the accepted proposal, older agreement, or other proposals');
    assert.equal((await (await get('?page=1')).json()).canReadPriorFees, true);

    await db.roleGrant.update({ where: { id: firmWide.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const remaining = await (await get()).json();
    assert.equal(remaining.total, 5, 'client preparation remains available after firm fee access is withdrawn');
    assert.equal(remaining.canReadPriorFees, false);
    assert.ok(remaining.items.every((i: { priorFee: unknown }) => i.priorFee === null));

    // Open the same retained source in the calendar and the actual next-period
    // preparation workspace, including the DateOnly leap-day boundary.
    const leapClient = await client('Leap renewal display', 'ACTIVE', 'Leap Renewal Company');
    const leapSource = await engagement(leapClient, 'FinancialStatementAudit', new Date('2023-03-01'), new Date('2024-02-28'));
    await grant({ clientId: leapClient });
    const leapRenewal = await get('?search=leap%20renewal%20company');
    assert.equal(leapRenewal.status, 200, await leapRenewal.clone().text());
    const leapItems = (await leapRenewal.json()) as { items: Array<{ sourceEngagementId: string; clientName: string;
      nextPeriodStart: string; nextPeriodEnd: string; serviceRoute: string; priorFee: unknown }> };
    assert.equal(leapItems.items.length, 1);
    const leapRow = leapItems.items[0]!;
    assert.deepEqual([leapRow.sourceEngagementId, leapRow.clientName, leapRow.nextPeriodStart, leapRow.nextPeriodEnd, leapRow.priorFee],
      [leapSource, 'Leap Renewal Company', '2024-02-29', '2025-02-27', null]);
    const prepare = await fetch(`${origin}/api/ui/clients/${leapClient}/annual-engagement/${leapSource}`, { headers: { cookie } });
    assert.equal(prepare.status, 200, await prepare.clone().text());
    const annualFields = (await prepare.json()).fields as { serviceRoute: string; periodStart: string; periodEnd: string; annualSourceEngagementId: string };
    assert.deepEqual([annualFields.annualSourceEngagementId, annualFields.serviceRoute, annualFields.periodStart, annualFields.periodEnd],
      [leapRow.sourceEngagementId, leapRow.serviceRoute, leapRow.nextPeriodStart, leapRow.nextPeriodEnd]);
    assert.equal(await db.engagement.count({ where: { firmId, clientId: leapClient } }), 1, 'previewing the renewal does not create a new engagement');

    // Exercise an ordinary two-page retained portfolio, with a same-date, same-legal-name tie at the boundary.
    const caseRows: ReturnType<typeof row>[] = [];
    const cohort = 'Renewal March Group';
    for (let index = 0; index < 28; index++) {
      const legal = `${cohort} ${String(index === 25 ? 24 : index).padStart(2, '0')}`;
      const scopedClient = await client(`Fixture alias ${index}`, 'ACTIVE', legal);
      const source = await annual(scopedClient, 'StatutoryAudit', at(-15));
      await annual(scopedClient, 'StatutoryAudit', at(-380));
      await grant({ clientId: scopedClient });
      if (index === 1 || index === 3) await engagement(scopedClient, 'StatutoryAudit', at(-10), at(10), 'APPROVER', null);
      if (index === 2) await engagement(scopedClient, 'Compilation', at(-10), at(10));
      if (index === 0 || index === 3) await engagement(scopedClient, 'StatutoryAudit', at(-14), nextYearLess1(at(-14)));
      caseRows.push(row(scopedClient, legal, source, 'StatutoryAudit', at(-15),
        index === 0 || index === 3 ? 'EXISTS' : index === 1 ? 'OVERLAP' : 'OVERDUE'));
    }
    caseRows.sort((left, right) => left.clientName.localeCompare(right.clientName, 'en-US') ||
      (left.sourceEngagementId < right.sourceEngagementId ? -1 : left.sourceEngagementId > right.sourceEngagementId ? 1 : 0));
    const cohortQuery = `?search=${encodeURIComponent(cohort)}`;
    const cohortRead = async (filter = '') => {
      const result = await get(`${cohortQuery}${filter}`);
      assert.equal(result.status, 200, await result.clone().text());
      return result.json();
    };
    const pageZero = await cohortRead(), pageOne = await cohortRead('&page=1');
    const cohortCounts = { overdue: 25, dueToday: 0, upcoming: 0, exists: 2, overlap: 1 };
    assert.deepEqual([pageZero.total, pageOne.total, pageZero.counts, pageOne.counts], [28, 28, cohortCounts, cohortCounts]);
    assert.deepEqual(pageZero.items, caseRows.slice(0, 25));
    assert.deepEqual(pageOne.items, caseRows.slice(25));
    assert.equal(pageZero.items[24].clientName, pageOne.items[0].clientName);
    const overlapping = await cohortRead('&status=OVERLAP');
    assert.equal(overlapping.total, 1);
    assert.deepEqual(overlapping.items, caseRows.filter(item => item.status === 'OVERLAP'));
    assert.deepEqual(overlapping.counts, cohortCounts);

    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.ok(firmWide.id);
    const denied = await get();
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { code: 'scope.denied', message: 'Annual renewals require current client-wide or firm-wide engagement preparation access.' });
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

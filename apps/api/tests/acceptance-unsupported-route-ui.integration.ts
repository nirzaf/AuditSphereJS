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
 * Revision 2.3 AC-52 (M1-04, M2-07, M4-04): a bookkeeping, agreed-upon procedures or internal audit service without an
 * approved applicable profile is clearly unavailable on the audit route. Open-ended bookkeeping is not a catalogue route
 * and can only be recorded as an unlisted service request; the other services of R23-D03 (accounts preparation,
 * agreed-upon procedures and internal audit) can be discovered and contracted, but every financial-statement audit planning, completion, opinion and release gate refuses
 * them, so no statutory opinion, signature or release exists and no gate is bypassed.
 */
test('[AC-52] unsupported service routes stay unavailable and never reach a statutory audit opinion', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_acceptance_ac52')
    .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-ac52-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, WorkspaceUiController, AuditCompletionUiController, WorkprogramUiController, StaffSessionController,
      StaffSignInController, StaffSessionGuard, PlanningUiController, applyLifecycleCommand, lifecycleGates, decideUnlistedServiceRequest,
      resolveEngagementLetterTemplate } = server;
    disconnect = () => db.$disconnect();

    // The signed-in user is a firm-wide Partner with commercial, lifecycle, fieldwork and read authority.
    const firmId = randomUUID(), clientId = randomUUID(), reviewer = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Unsupported route firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Unsupported route client WLL' } as never });
    await db.user.createMany({ data: [
      { id: fixtureUser, email: 'pia@ac52.test', displayName: 'Pia Partner', role: 'APPROVER' },
      { id: reviewer, email: 'cai@ac52.test', displayName: 'Cai Commercial', role: 'APPROVER' },
    ] });
    for (const [userId, capability] of [[fixtureUser, 'COMMERCIAL_MANAGE'], [fixtureUser, 'LIFECYCLE_COMMAND'], [fixtureUser, 'FIELDWORK_WRITE'],
      [fixtureUser, 'REVIEW_RESOLVE'], [fixtureUser, 'ENGAGEMENT_READ'], [reviewer, 'COMMERCIAL_MANAGE']] as const)
      await db.roleGrant.create({ data: { userId, capability, firmId, grantedBy: fixtureUser, reason: 'AC-52 staffing' } as never });
    const routes = ['AgreedUponProcedures', 'InternalAudit', 'AccountsPreparation'] as const;
    const engagements = new Map<string, { id: string; version: number }>();
    for (const serviceRoute of routes) {
      const created = await db.engagement.create({ data: {
        firmId, clientId, name: `FY2026 ${serviceRoute}`, serviceRoute, state: 'PORTAL_ACTIVE_PLANNING',
        periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'),
      } });
      await db.membership.create({ data: { firmId, clientId, engagementId: created.id, userId: fixtureUser, role: 'APPROVER' } });
      engagements.set(serviceRoute, { id: created.id, version: created.version });
    }
    const lead = await db.lead.create({ data: { firmId, source: 'REFERRAL', legalName: 'Prospect Trading WLL', status: 'QUALIFIED', createdBy: fixtureUser } });

    class AcceptanceModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, AuditCompletionUiController, WorkprogramUiController, PlanningUiController],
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
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, ...xsrf, 'content-type': 'application/json' },
    });
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const refused = async (response: Response, status: number, code: string) => {
      const text = await response.text();
      assert.equal(response.status, status, text);
      assert.match(text, new RegExp(code));
    };

    // Bookkeeping is not offered: the lead workspace lists only the approved routes and discovery refuses it.
    const workspace = await ok(await get(`leads/${lead.id}`));
    assert.deepEqual(workspace.serviceRoutes.map((r: { serviceRoute: string }) => r.serviceRoute),
      ['AccountsPreparation', 'AgreedUponProcedures', 'FinancialStatementAudit', 'InternalAudit']);
    const discovery = (serviceRoute: string) => ({
      requestId: randomUUID(), serviceRoute, entityScope: 'Prospect Trading WLL standalone records.', periodStart: '2026-01-01', periodEnd: '2026-12-31',
      prospectiveLegalName: 'Prospect Trading WLL', prospectiveRegistrationNumber: null, prospectiveJurisdiction: 'Qatar', entityScopeConfirmed: true,
    });
    await refused(await post(`leads/${lead.id}/opportunities`, discovery('Bookkeeping')), 400, 'crm.invalid');
    assert.equal(await db.opportunity.count({ where: { firmId } }), 0);
    assert.equal(resolveEngagementLetterTemplate('Bookkeeping'), null);

    // It can only be recorded for review as an unlisted service. A supported route's own name is not "unlisted".
    const unlisted = (requestedServiceName: string) => ({
      requestId: randomUUID(), requestedServiceName, serviceSummary: 'Monthly bookkeeping for the trading company.',
      prospectiveLegalName: 'Prospect Trading WLL', prospectiveRegistrationNumber: null, prospectiveJurisdiction: 'Qatar',
      entityScope: 'Prospect Trading WLL standalone records.', periodStart: '2026-01-01', periodEnd: '2026-12-31',
    });
    await refused(await post(`leads/${lead.id}/unlisted-service-requests`, unlisted('AgreedUponProcedures')), 400, 'crm.service-request-invalid');
    const request = await ok(await post(`leads/${lead.id}/unlisted-service-requests`, unlisted('Bookkeeping')));
    // Even an approval for profile work records a decision only: no route, letter template, opportunity or engagement appears.
    const reviewerActor = { sessionId: randomUUID(), userId: reviewer, firmId, generation: '1', staff: true, displayName: null, email: 'cai@ac52.test' };
    await decideUnlistedServiceRequest(reviewerActor as never, request.id, {
      requestId: randomUUID(), decision: 'APPROVE_FOR_PROFILE', rationale: 'Worth building an approved bookkeeping profile.' });
    assert.equal(resolveEngagementLetterTemplate('Bookkeeping'), null);
    await refused(await post(`leads/${lead.id}/opportunities`, discovery('Bookkeeping')), 400, 'crm.invalid');
    assert.equal(await db.opportunity.count({ where: { firmId } }), 0);
    assert.equal(await db.engagement.count({ where: { firmId } }), routes.length);

    // The services other than the audit can be discovered commercially. Services outside the launch scope cannot.
    for (const outside of ['ReviewEngagement', 'Compilation']) await refused(await post(`leads/${lead.id}/opportunities`, discovery(outside)), 400, 'crm.invalid');
    await ok(await post(`leads/${lead.id}/opportunities`, discovery('AccountsPreparation')));
    await ok(await post(`leads/${lead.id}/opportunities`, discovery('AgreedUponProcedures')));
    assert.equal(await db.opportunity.count({ where: { firmId, serviceRoute: 'AgreedUponProcedures' } }), 1);

    // The ordinary linked planning read covers only the applicable service profile.
    const eligible = await db.engagement.create({ data: { firmId, clientId, name: 'FY2026 Financial audit',
      serviceRoute: 'FinancialStatementAudit', state: 'PORTAL_ACTIVE_PLANNING',
      periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } });
    await db.membership.create({ data: { firmId, clientId, engagementId: eligible.id, userId: fixtureUser, role: 'APPROVER' } });
    const { decodeAuditPlanRead } = await import('../../ui/src/app/features/audit/plan-contracts.js');
    const eligiblePlan = decodeAuditPlanRead(await ok(await get(`engagements/${eligible.id}/audit-plan`)), '');
    assert.equal(eligiblePlan.kind, 'PLAN');
    assert.equal(eligiblePlan.plan.engagementId, eligible.id);
    const detail = (id: string) => get(`engagements/${id}?holdPage=0&holdPageSize=10`).then(ok);
    const auditDetail = await detail(eligible.id);
    assert.deepEqual([auditDetail.serviceRoute, auditDetail.financialAuditWorkflowApplies], ['FinancialStatementAudit', true]);
    const legacy = await db.engagement.create({ data: { firmId, clientId, name: 'Legacy display name without route' } });
    await db.membership.create({ data: { firmId, clientId, engagementId: legacy.id, userId: fixtureUser, role: 'APPROVER' } });
    const legacyDetail = await detail(legacy.id);
    assert.deepEqual([legacyDetail.serviceRoute, legacyDetail.financialAuditWorkflowApplies], [legacy.name, null]);

    // Neither can use a financial-statement audit gate, page or command.
    const auditCommands = ['START_FIELDWORK', 'SUBMIT_FOR_REVIEW', 'APPROVE_MANAGER_REVIEW', 'AUTHORIZE_FINAL_REPORT', 'RELEASE_FINAL_PACKAGE'];
    for (const serviceRoute of routes) {
      const { id, version } = engagements.get(serviceRoute)!;
      const gates = await lifecycleGates(id, fixtureUser);
      for (const command of auditCommands) {
        const gate = gates.commands.find((g: { command: string }) => g.command === command);
        if (gate) assert.ok(gate.unmet.some((u: { code: string }) => u.code === 'AUDIT_SERVICE_ROUTE_REQUIRED'), `${serviceRoute} ${command}`);
      }
      await assert.rejects(applyLifecycleCommand(id, fixtureUser, { command: 'START_FIELDWORK', expectedVersion: version, idempotencyKey: randomUUID() }),
        /AUDIT_SERVICE_ROUTE_REQUIRED/);
      const scopedDetail = await detail(id);
      assert.deepEqual([scopedDetail.serviceRoute, scopedDetail.financialAuditWorkflowApplies], [serviceRoute, false]);
      const unavailable = await ok(await get(`engagements/${id}/audit-plan`));
      assert.deepEqual(unavailable, { engagementId: id, auditPlanningAvailability: 'UNAVAILABLE_FOR_SERVICE', serviceRoute });
      assert.equal(decodeAuditPlanRead(unavailable, '').kind, 'UNAVAILABLE');
      // The firm catalogue is readable, but nothing is adopted for this engagement and adoption is refused.
      const program = await ok(await get(`engagements/${id}/workprogram`));
      assert.deepEqual([program.adoption, program.procedures.length, program.phaseReadiness.releaseReady], [null, 0, false]);
      await refused(await post(`engagements/${id}/workprogram/adopt`, {}), 409, 'AUDIT_SERVICE_ROUTE_REQUIRED');
      // AC-52: the completion read view reports the unsupported service route as unavailable, not
      // as financial-statement audit gates that are merely pending. No signing or release is offered.
      const completion = await ok(await get(`engagements/${id}/completion`));
      assert.deepEqual([completion.opinion, completion.clearance, completion.release, completion.releaseCandidateId, completion.canPrepareRelease,
        completion.partnerApproved, completion.reportSigning.ready, completion.deliverables.length],
      [null, null, null, null, false, false, false, 0]);
      assert.deepEqual(completion.serviceRouteAvailability, {
        serviceRoute,
        requiredServiceRoute: 'FinancialStatementAudit',
        supported: false,
        status: 'UNAVAILABLE',
        code: 'AUDIT_SERVICE_ROUTE_REQUIRED',
        message: completion.serviceRouteAvailability.message,
      });
      assert.match(completion.serviceRouteAvailability.message, new RegExp(serviceRoute));
      assert.match(completion.serviceRouteAvailability.message, /unavailable/i);
      assert.deepEqual(completion.gates.map((g: { name: string; status: string }) => [g.name, g.status]),
        [['Financial-statement audit completion', 'UNAVAILABLE']]);
      assert.ok(!completion.gates.some((g: { status: string }) => ['PENDING', 'COMPLETED', 'NOT_STARTED'].includes(g.status)));
      assert.match(completion.gates[0].detail, /unavailable/i);
      assert.deepEqual([completion.summaryReviewMemorandum.state, completion.summaryReviewMemorandum.current], ['NOT_COMPILED', false]);
      assert.deepEqual([completion.workprogramApproval.isCurrent, completion.workprogramApproval.canApprove], [false, false]);
      assert.deepEqual(completion.opinionTypes, []);
      assert.match(completion.reportSigning.message, /unavailable/i);
      await refused(await post(`engagements/${id}/completion/clearance`, { srmId: randomUUID(), keyRiskAreasComment: 'Attempted clearance.', notesComment: 'Attempted clearance.' }),
        409, 'AUDIT_SERVICE_ROUTE_REQUIRED');
      await refused(await post(`engagements/${id}/completion/eqr-applicability`, { required: false, criteria: [], rationale: 'Not a public-interest entity.', reviewerUserId: null, reviewerBasis: null, requestKey: randomUUID(), expectedVersion: 0 }),
        409, 'AUDIT_SERVICE_ROUTE_REQUIRED');
      // No progress percentage is invented for a route without supported evidence.
      const progress = await (await get(`engagements/${id}/progress`)).json();
      assert.deepEqual([progress.lifecycleRoute, progress.stageIndex, progress.canonicalStage, progress.percentComplete, progress.gateOpen], [false, null, null, null, true]);
      assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id }, select: { state: true, version: true } }),
        { state: 'PORTAL_ACTIVE_PLANNING', version });
    }
    // No opinion, clearance, signature, release candidate or transition exists for either engagement.
    const ids = [...engagements.values()].map(e => e.id);
    assert.deepEqual(await Promise.all([
      db.auditOpinionRecord.count({ where: { engagementId: { in: ids } } }),
      db.auditPartnerClearance.count({ where: { engagementId: { in: ids } } }),
      db.auditReportSignatureApproval.count({ where: { engagementId: { in: ids } } }),
      db.auditReleaseCandidate.count({ where: { engagementId: { in: ids } } }),
      db.engagementTransition.count({ where: { engagementId: { in: ids } } }),
    ]), [0, 0, 0, 0, 0]);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

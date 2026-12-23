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

test('[AC-52] [R23-D03] an audit client buys no internal audit, and accounts preparation only from a separate team after the partner approves independence', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, assignEngagementStaff, createStaffSession, staffXsrfToken, STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE, StaffSessionGuard,
      AuditCompletionUiController, GovernanceServicesModule, PublicInterestUiController, ServiceIndependenceUiController, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const day = 86_400_000, past = new Date(Date.now() - 60_000);
    const firmId = (await db.firm.create({ data: { name: 'Four Services Firm' } })).id;
    const clientId = (await db.client.create({ data: { firmId, name: 'Gulf Trading WLL' } })).id;
    const draft = 'LEAD_INGESTION', active = 'PARTNER_APPROVAL';
    const engagement = async (name: string, serviceRoute: string, state: string, start = '2027-01-01', end = '2027-12-31', client = clientId) =>
      (await db.engagement.create({ data: { firmId, clientId: client, name, state, serviceRoute, periodStart: new Date(start), periodEnd: new Date(end) } })).id;
    const audit = await engagement('Audit 2027', 'FinancialStatementAudit', active);
    const accounts = await engagement('Accounts 2027', 'AccountsPreparation', draft);
    const internal = await engagement('Internal audit 2027', 'InternalAudit', draft);
    const agreed = await engagement('Agreed procedures 2027', 'AgreedUponProcedures', draft);
    const plainClient = (await db.client.create({ data: { firmId, name: 'No Audit WLL' } })).id;
    const plainInternal = await engagement('Internal audit for another client', 'InternalAudit', draft, '2027-01-01', '2027-12-31', plainClient);

    // Each engagement records the edition it follows. The database decides it from the service and period, not the caller.
    const edition = async (id: string) => (await db.engagement.findUniqueOrThrow({ where: { id }, select: { standardsEdition: true } })).standardsEdition;
    assert.deepEqual([await edition(audit), await edition(accounts), await edition(internal), await edition(agreed)],
      ['ISA_2024_REVISIONS', 'ISRS_4410_REVISED', 'IIA_GLOBAL_2024', 'ISRS_4400_REVISED']);
    const earlier = await engagement('Audit 2025', 'FinancialStatementAudit', 'ARCHIVED_READ_ONLY', '2025-12-15', '2026-12-14');
    assert.equal(await edition(earlier), 'ISA_BEFORE_2024_REVISIONS');
    const boundary = await engagement('Audit from 15 December 2026', 'FinancialStatementAudit', draft, '2026-12-15', '2027-12-14',
      (await db.client.create({ data: { firmId, name: 'December Year WLL' } })).id);
    assert.equal(await edition(boundary), 'ISA_2024_REVISIONS');
    await db.engagement.update({ where: { id: boundary }, data: { standardsEdition: 'ISRS_4400_REVISED' } });
    assert.equal(await edition(boundary), 'ISA_2024_REVISIONS', 'no caller chooses another edition');
    await db.engagement.update({ where: { id: boundary }, data: { periodStart: new Date('2026-12-14') } });
    assert.equal(await edition(boundary), 'ISA_BEFORE_2024_REVISIONS');

    const user = async (name: string, role = 'APPROVER', grade?: string) => {
      const { id } = await db.user.create({ data: { email: name.toLowerCase().replaceAll(' ', '.') + '@services.test', displayName: name, role } });
      await db.roleGrant.create({ data: { userId: id, capability: 'PRACTICE_READ', firmId, grantedBy: id, grantedAt: past, reason: 'session' } });
      if (grade) await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: id, grade, effectiveFrom: new Date('2018-01-01'), assignedBy: id } });
      return id;
    };
    const auditPartner = await user('Audit Partner', 'APPROVER', 'ENGAGEMENT_PARTNER'), accountsPartner = await user('Accounts Partner', 'APPROVER', 'ENGAGEMENT_PARTNER');
    const quality = await user('Quality Partner', 'APPROVER', 'ENGAGEMENT_PARTNER');
    const auditor = await user('Audit Senior', 'PREPARER'), bookkeeper = await user('Accounts Senior', 'PREPARER'), both = await user('Shared Senior', 'PREPARER');
    const grant = (userId: string, capability: string, engagementId?: string, client = clientId) => db.roleGrant.create({ data: { userId, capability, firmId,
      ...(engagementId ? { clientId: client, engagementId } : {}), grantedBy: quality, grantedAt: past, reason: 'fixture' } });
    const join = async (userId: string, engagementId: string, role: string, client = clientId) => {
      await db.membership.create({ data: { firmId, clientId: client, engagementId, userId, role } });
      await grant(userId, 'ENGAGEMENT_READ', engagementId, client);
    };
    for (const [userId, id] of [[auditPartner, audit], [accountsPartner, accounts]] as const) {
      await join(userId, id, 'APPROVER');
      for (const capability of ['LIFECYCLE_COMMAND', 'TEAM_ASSIGNMENT_MANAGE', 'RISK_PARTNER_CLEAR']) await grant(userId, capability, id);
      await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId: id, userId, staffingLevel: 'ENGAGEMENT_PARTNER',
        membershipRole: 'APPROVER', assignedAt: past, assignedByUserId: quality } });
    }
    for (const [id, client] of [[internal, clientId], [agreed, clientId], [plainInternal, plainClient]] as const) {
      await join(accountsPartner, id, 'APPROVER', client);
      for (const capability of ['LIFECYCLE_COMMAND', 'RISK_PARTNER_CLEAR']) await grant(accountsPartner, capability, id, client);
    }
    await grant(quality, 'EQR_DECIDE');
    await join(auditor, audit, 'PREPARER');

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class ServicesModule {}
      Module({ imports: [GovernanceServicesModule], controllers: [AuditCompletionUiController, PublicInterestUiController, ServiceIndependenceUiController, WorkspaceUiController],
        providers: [StaffSessionGuard] })(ServicesModule);
      return ServicesModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const signIn = async (userId: string) => {
      const { sessionToken } = await createStaffSession(userId), xsrf = staffXsrfToken(sessionToken);
      return { cookie: `${STAFF_SESSION_COOKIE}=${sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`, 'x-xsrf-token': xsrf };
    };
    type Json = Record<string, unknown>;
    const call = async (headers: Record<string, string>, path: string, body?: unknown) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ui/${path}`, body === undefined ? { headers }
        : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = await response.json() as Json;
      return { status: response.status, cache: response.headers.get('cache-control'), code: json['code'] as string, message: json['message'] as string, body: json };
    };
    const refused = (reply: Awaited<ReturnType<typeof call>>, status: number, code: string, message?: RegExp) => {
      assert.deepEqual([reply.status, reply.code], [status, code], reply.message);
      if (message) assert.match(reply.message ?? '', message);
    };
    const asAuditPartner = await signIn(auditPartner), asAccountsPartner = await signIn(accountsPartner), asQuality = await signIn(quality), asAuditor = await signIn(auditor);
    const path = `engagements/${audit}/service-independence`;
    const activation = async (id: string) => {
      const reply = await call(asAccountsPartner, `engagements/${id}/activation-review`);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      return (reply.body['blockers'] as { code: string }[]).map(row => row.code).filter(code => code.startsWith('independence.'));
    };
    const marker = (category: string | null, expectedVersion: number) => call(asQuality, `quality-reviews/clients/${clientId}/public-interest`, {
      publicInterest: category !== null, category, rationale: 'Checked against the commercial registration.', requestKey: randomUUID(), expectedVersion });
    const decision = (approved: boolean, expectedVersion: number, more: Json = {}) => ({ serviceEngagementId: accounts, approved, routineOnly: approved,
      rationale: 'Routine bookkeeping from the client records, no management decisions.', requestKey: randomUUID(), expectedVersion, ...more });
    type View = { publicInterest: unknown; canDecide: boolean; services: { engagementId: string; status: string; approval: { version: number; approved: boolean; current: boolean } | null; blockers: { code: string }[] }[] };
    const view = async (headers = asAuditPartner) => (await call(headers, path)).body as unknown as View;
    const codes = async (id: string) => (await view()).services.find(row => row.engagementId === id)?.blockers.map(row => row.code);

    // Activation refuses internal audit for an audit client, whatever else is recorded. Other services and clients are unaffected.
    assert.deepEqual(await activation(internal), ['independence.internal-audit']);
    assert.deepEqual(await activation(agreed), []);
    assert.deepEqual(await activation(plainInternal), []);
    assert.deepEqual(await activation(accounts), ['independence.public-interest-unknown']);

    // The audit page shows the restricted services only, and the engagement page says there is something to show.
    const first = await call(asAuditPartner, path);
    assert.deepEqual([first.status, first.cache], [200, 'no-store']);
    assert.deepEqual((await view()).services.map(row => row.engagementId).sort(), [accounts, internal].sort());
    assert.deepEqual([(await view()).publicInterest, (await view()).canDecide, (await view(asAuditor)).canDecide], [null, true, false]);
    const page = async (id: string, headers: Record<string, string>) => (await call(headers, `engagements/${id}`)).body;
    assert.deepEqual([(await page(audit, asAuditPartner))['servicesToAuditClient'], (await page(audit, asAuditPartner))['standardsEdition']], [true, 'ISA_2024_REVISIONS']);
    assert.deepEqual([(await page(accounts, asAccountsPartner))['servicesToAuditClient'], (await page(accounts, asAccountsPartner))['standardsEdition']], [false, 'ISRS_4410_REVISED']);

    // Only the audit's own Engagement Partner decides, and only after the quality partner has marked the client.
    refused(await call(asAccountsPartner, path), 403, 'access.denied');
    refused(await call(asQuality, path, decision(true, 0)), 403, 'access.denied', /Only the Engagement Partner/);
    refused(await call(asAuditor, path, decision(true, 0)), 403, 'access.denied');
    refused(await call(asAccountsPartner, `engagements/${accounts}/service-independence`, decision(true, 0)), 409, 'AUDIT_SERVICE_ROUTE_REQUIRED');
    refused(await call(asAuditPartner, `engagements/${randomUUID()}/service-independence`, decision(true, 0)), 404, 'not.found');
    refused(await call(asAuditPartner, path, decision(true, 0)), 409, 'PUBLIC_INTEREST_UNCLASSIFIED');
    assert.equal((await marker(null, 0)).status, 200);
    assert.deepEqual(await activation(accounts), ['independence.approval-missing']);
    refused(await call(asAuditPartner, path, decision(true, 0, { routineOnly: false })), 400, 'request.invalid', /routine/);
    refused(await call(asAuditPartner, path, decision(true, 0, { rationale: 'short' })), 400, 'request.invalid');
    for (const other of [internal, agreed, plainInternal]) refused(await call(asAuditPartner, path, decision(true, 0, { serviceEngagementId: other })), 404, 'not.found');

    // The decision is versioned, replays exactly, and a refusal withdraws an approval.
    const request = decision(true, 0), recorded = await call(asAuditPartner, path, request);
    assert.deepEqual([recorded.status, recorded.body['version'], recorded.body['approved'], recorded.body['serviceEngagementId']], [200, 1, true, accounts]);
    assert.deepEqual((await call(asAuditPartner, path, request)).body, recorded.body);
    refused(await call(asAuditPartner, path, { ...request, approved: false }), 409, 'idempotency.conflict');
    refused(await call(asAuditPartner, path, decision(false, 0)), 409, 'SERVICE_INDEPENDENCE_STALE');
    assert.deepEqual(await activation(accounts), []);
    assert.equal((await call(asAuditPartner, path, decision(false, 1))).status, 200);
    assert.deepEqual(await activation(accounts), ['independence.approval-missing']);
    assert.equal((await call(asAuditPartner, path, decision(true, 2))).status, 200);
    assert.deepEqual([await activation(accounts), await codes(accounts), await codes(internal)], [[], [], ['independence.internal-audit']]);
    await assert.rejects(db.serviceIndependenceApproval.updateMany({ data: { approved: false } }), /append-only|immutable|not permitted|cannot/i);
    assert.equal(await db.auditEvent.count({ where: { engagementId: audit, actorId: auditPartner, action: 'SERVICE_INDEPENDENCE_DECIDED' } }), 3);

    // A separate team prepares the accounts. Staffing refuses a person from the audit; one who is there already stops activation.
    const staff = (partner: string, engagementId: string, userId: string) => assignEngagementStaff(partner, engagementId, { userId, role: 'PREPARER', capabilities: ['ENGAGEMENT_READ'],
      expiresAt: new Date(Date.now() + 30 * day).toISOString(), reason: 'Team for the year', expectedVersion: 1, idempotencyKey: randomUUID() });
    await assert.rejects(staff(accountsPartner, accounts, auditor), /separate teams/);
    await staff(accountsPartner, accounts, bookkeeper);
    assert.deepEqual(await activation(accounts), []);
    await join(both, audit, 'PREPARER');
    await join(both, accounts, 'PREPARER');
    assert.deepEqual(await activation(accounts), ['independence.shared-team']);
    await db.roleGrant.updateMany({ where: { userId: both, engagementId: accounts }, data: { revokedAt: new Date(), revokedBy: quality } });
    assert.deepEqual(await activation(accounts), [], 'someone who left before the accounts work started is not on both teams');

    // Once the accounts work has started, its people cannot join the audit, and cannot review its quality.
    await db.engagement.update({ where: { id: accounts }, data: { state: active } });
    await assert.rejects(staff(auditPartner, audit, bookkeeper), /separate teams/);
    refused(await call(asQuality, `engagements/${audit}/completion/eqr-applicability`, { required: true, criteria: ['HIGH_RISK_FIRST_YEAR'], rationale: 'Assessed against every firm criterion.',
      reviewerUserId: accountsPartner, reviewerBasis: 'FIRM_PARTNER', requestKey: randomUUID(), expectedVersion: 0 }), 409, 'EQR_REVIEWER_INELIGIBLE', /prepares or prepared this client's accounts/);

    // A public-interest client buys no accounts preparation, and the changed marker ends the earlier approval.
    assert.equal((await marker('BANK', 1)).status, 200);
    assert.deepEqual(await codes(accounts), ['independence.public-interest']);
    refused(await call(asAuditPartner, path, decision(true, 3)), 409, 'PUBLIC_INTEREST_CLIENT');
    assert.equal((await marker(null, 2)).status, 200);
    assert.deepEqual([await codes(accounts), (await view()).services.find(row => row.engagementId === accounts)?.approval?.current], [['independence.approval-missing'], false]);

    // Services for different years do not overlap once one of them is finished.
    const lastYear = await engagement('Accounts 2025', 'AccountsPreparation', 'ARCHIVED_READ_ONLY', '2025-01-01', '2025-12-31');
    assert.equal(await codes(lastYear), undefined);
    const declined = await engagement('Declined internal audit', 'InternalAudit', draft);
    assert.deepEqual(await codes(declined), ['independence.internal-audit']);
    await db.engagementTransition.create({ data: { engagementId: declined, command: 'REJECT_PROSPECT', fromState: draft, toState: draft, actorId: accountsPartner, evidence: {}, version: 2 } });
    assert.equal(await codes(declined), undefined, 'work the firm turned down is not listed');
    await db.engagement.update({ where: { id: audit }, data: { state: 'ARCHIVED_READ_ONLY' } });
    refused(await call(asAuditPartner, path, decision(true, 3)), 409, 'state.conflict', /closed/);
    assert.equal((await view()).canDecide, false);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

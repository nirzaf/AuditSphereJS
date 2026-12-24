import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { explicitWorkflowCapabilities } from '@auditsphere/contracts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('engagement staffing assigns and revokes reviewed source levels with retained receipts, grants and session cutoffs', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_staffing').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-staffing-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, BudgetUiController, StaffSessionController, StaffSignInController, StaffSessionGuard, certificationSourceDigest,
      previewStaffingChange, assignStaffing, engagementPartnerChoice, revokeStaffing, canWorkOnEngagement, engagementPlanning, listNotificationInbox,
    } = server;
    disconnect = () => db.$disconnect();

    // The signed-in Paula is a firm-wide APPROVER with review authority: the source Partner. Rita is a firm-wide REVIEWER,
    // the source Manager. Pam and Pete are certified APPROVERs, Mo an uncertified REVIEWER and Sam a PREPARER.
    const firmId = randomUUID(), clientId = randomUUID(), otherFirm = randomUUID(), otherClient = randomUUID();
    const rita = randomUUID(), pam = randomUUID(), pete = randomUUID(), mo = randomUUID(), sam = randomUUID(), cleo = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Staffing firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    await db.client.create({ data: { id: otherClient, firmId: otherFirm, name: 'Client two' } as never });
    const user = (id: string, name: string, role: string) => db.user.create({ data: { id, email: `${name.split(' ')[0]!.toLowerCase()}@example.test`, displayName: name, role } });
    await user(fixtureUser, 'Paula Partner', 'APPROVER');
    await user(rita, 'Rita Reviewer', 'REVIEWER');
    await user(pam, 'Pam Partner', 'APPROVER');
    await user(pete, 'Pete Partner', 'APPROVER');
    await user(mo, 'Mo Manager', 'REVIEWER');
    await user(sam, 'Sam Senior', 'PREPARER');
    await user(cleo, 'Cleo Certifier', 'ADMIN');
    const grant = (userId: string, capability: string, scope: Record<string, string> = {}) =>
      db.roleGrant.create({ data: { userId, capability, firmId, grantedBy: cleo, reason: 'firm access', ...scope } as never });
    for (const u of [fixtureUser, rita]) for (const c of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'REVIEW_RESOLVE']) await grant(u, c);
    for (const u of [pam, pete, mo, sam]) await grant(u, 'ENGAGEMENT_READ', { clientId });
    await grant(cleo, 'ENGAGEMENT_READ');
    await grant(sam, 'FIELDWORK_WRITE');
    const engagement = (client: string, name: string, firm = firmId) => db.engagement.create({ data: { firmId: firm, clientId: client, name, serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } });
    const engagementId = (await engagement(clientId, 'FY26 audit')).id;
    const otherEngagement = (await engagement(otherClient, 'Other audit', otherFirm)).id;
    // Independently reviewed current certifications for Pam and Pete.
    for (const subject of [pam, pete]) {
      const source = { id: randomUUID(), firmId, userId: subject, name: 'ACCA', issuer: 'ACCA', expiresOn: null, recordedAt: new Date('2026-01-02T00:00:00Z'), recordedByUserId: fixtureUser };
      await db.staffCertification.create({ data: source });
      await db.staffCertificationReview.create({ data: {
        id: randomUUID(), firmId, certificationId: source.id, revision: 1n, requestId: randomUUID(), requestDigest: 'a'.repeat(64), subjectUserId: subject,
        sourceName: source.name, sourceIssuer: source.issuer, sourceExpiresOn: null, sourceRecordedAt: source.recordedAt, sourceRecordedByUserId: fixtureUser,
        sourceDigest: certificationSourceDigest(source), decision: 'VERIFIED', reviewedByUserId: cleo, reviewedAt: new Date('2026-01-03T00:00:00Z'),
        evidenceReference: 'Register extract', reason: 'Checked against the register',
      } });
    }
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class StaffingModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, BudgetUiController], providers: [StaffSessionGuard] })(StaffingModule);
      return StaffingModule;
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
    const assign = (userId: string, level: string) => ({ action: 'ASSIGN', userId, level, assignmentId: null });
    const scope = { clientId, engagementId };

    // R23-D08: Paula's and Rita's rights cover the whole firm, but a file opens only to the people on its team.
    await failure(await get('/planning'), 403, 'scope.denied');
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(sam, 'SENIOR_AUDITOR') }), 403, 'scope.denied', 'Staffing change is unavailable.');
    await failure(await post('/staffing', { userId: sam, level: 'SENIOR_AUDITOR', reviewedClientSiteAccess: true }), 403, 'scope.denied');
    await assert.rejects(previewStaffingChange(actor(rita), engagementId, { requestId: randomUUID(), fields: assign(sam, 'STAFF_ASSOCIATE') }), refused('scope.denied'));
    assert.equal(await db.membership.count({ where: { engagementId } }), 0);
    for (const [userId, role] of [[fixtureUser, 'APPROVER'], [rita, 'REVIEWER']] as const)
      await db.membership.create({ data: { userId, firmId, clientId, engagementId, role } });

    // Preview refusals: bad shapes, other firms, self-staffing, rank, identity ceiling and certification.
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: { ...assign(sam, 'SENIOR_AUDITOR'), assignmentId: randomUUID() } }), 400, 'request.invalid', 'Select the exact staffing change.');
    await failure(await post('/staffing-change/preview', { requestId: 'nope', fields: assign(sam, 'SENIOR_AUDITOR') }), 400, 'request.invalid');
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(sam, 'PARTNER') }), 400, 'request.invalid');
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(sam, 'SENIOR_AUDITOR') }, false), 403, 'csrf.invalid');
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(sam, 'SENIOR_AUDITOR') }, true, `engagements/${otherEngagement}`), 403, 'scope.denied');
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(fixtureUser, 'ENGAGEMENT_PARTNER') }), 403, 'scope.denied', 'Staffing change is unavailable.');
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(sam, 'ENGAGEMENT_PARTNER') }), 400, 'staffing.ineligible');
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(mo, 'AUDIT_MANAGER') }), 400, 'staffing.certification', 'Partner and Manager levels need current certification.');
    await assert.rejects(previewStaffingChange(actor(rita), engagementId, { requestId: randomUUID(), fields: assign(pam, 'ENGAGEMENT_PARTNER') }), refused('scope.denied'));
    await assert.rejects(previewStaffingChange(actor(sam), engagementId, { requestId: randomUUID(), fields: assign(mo, 'STAFF_ASSOCIATE') }), refused('scope.denied'));
    await assert.rejects(previewStaffingChange(actor(cleo), engagementId, { requestId: randomUUID(), fields: assign(mo, 'STAFF_ASSOCIATE') }), refused('scope.denied'));

    // Assign Sam as Senior Auditor through the reviewed workspace.
    const requestId = randomUUID();
    const preview = await value(await post('/staffing-change/preview', { requestId, fields: assign(sam, 'senior_auditor') }));
    assert.deepEqual({ ...preview, requestHash: undefined, reviewBasis: undefined }, {
      engagementId, requestId, requestHash: undefined, reviewBasis: undefined, fields: assign(sam, 'SENIOR_AUDITOR'), userName: 'Sam Senior',
      authorizationRole: 'Senior', certified: false, removesLocalGrant: false,
      sharePointEffect: 'No client SharePoint site change: client sites are not provisioned in this deployment.',
      targetEpoch: '1', engagementGeneration: '1', clientGeneration: '1',
    });
    assert.match(preview.requestHash, /^[0-9a-f]{64}$/);
    // Somebody placed below their role in the firm is told what they cannot do there.
    assert.match((await value(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(mo, 'SENIOR_AUDITOR') }))).limitation, /below the person's role in the firm/);
    assert.equal(await canWorkOnEngagement(db, actor(sam), scope), false);
    const confirm = { requestId, fields: preview.fields, requestHash: preview.requestHash, reviewBasis: preview.reviewBasis, reviewed: true };
    await failure(await post('/staffing-change', { ...confirm, reviewed: false }), 400, 'request.invalid', 'Preview and confirm the exact staffing change.');
    await failure(await post('/staffing-change', { ...confirm, fields: assign(sam, 'STAFF_ASSOCIATE') }), 400, 'request.invalid');
    const receipt = await value(await post('/staffing-change', confirm));
    assert.deepEqual([receipt.engagementId, receipt.actorId, receipt.requestId, receipt.requestHash, receipt.reviewBasis], [engagementId, fixtureUser, requestId, preview.requestHash, preview.reviewBasis]);
    assert.deepEqual(receipt.preview, preview);
    assert.deepEqual(await value(await post('/staffing-change', confirm)), receipt);
    assert.deepEqual(await ok(await get(`/staffing-change/receipts/${requestId}?requestHash=${preview.requestHash}`)), { found: true, receipt });
    await failure(await get(`/staffing-change/receipts/${requestId}?requestHash=${'b'.repeat(64)}`), 409, 'idempotency.conflict');
    assert.deepEqual(await ok(await get(`/staffing-change/receipts/${randomUUID()}?requestHash=${preview.requestHash}`)), { found: false, receipt: null });
    const membership = await db.membership.findUnique({ where: { userId_engagementId: { userId: sam, engagementId } } });
    assert.equal(membership?.role, 'PREPARER');
    const samGrants = await db.roleGrant.findMany({ where: { userId: sam, engagementId, revokedAt: null } });
    assert.ok(samGrants.length > 3 && samGrants.every(g => g.reason === 'Engagement staffing: Senior Auditor' && g.grantedBy === fixtureUser));
    assert.ok(!samGrants.some(g => ['REVIEW_RESOLVE', 'COMMERCIAL_MANAGE'].includes(g.capability)));
    assert.equal(await canWorkOnEngagement(db, actor(sam), scope), true);
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(sam, 'STAFF_ASSOCIATE') }), 400, 'staffing.conflict');

    // A change to the reviewed state is stale at confirmation.
    const pamRequest = randomUUID();
    const pamPreview = await value(await post('/staffing-change/preview', { requestId: pamRequest, fields: assign(pam, 'ENGAGEMENT_PARTNER') }));
    assert.deepEqual([pamPreview.authorizationRole, pamPreview.certified], ['Partner', true]);
    await db.client.update({ where: { id: clientId }, data: { inputGeneration: 2n } });
    await failure(await post('/staffing-change', { requestId: pamRequest, fields: pamPreview.fields, requestHash: pamPreview.requestHash, reviewBasis: pamPreview.reviewBasis, reviewed: true }), 409, 'revision.stale', 'Staffing context changed. Review again.');

    // The source plain route: the client-site review is required, one Engagement Partner, a same-level repeat is the same assignment.
    await failure(await post('/staffing', { userId: pam, level: 'ENGAGEMENT_PARTNER' }), 400, 'staffing.review-required');
    const pamAssignment = (await ok(await post('/staffing', { userId: pam, level: 'ENGAGEMENT_PARTNER', reviewedClientSiteAccess: true }))).id;
    // D-P88: the seat brings the rights of its work, and never both sides of a review.
    const special = async (userId: string) => (await db.roleGrant.findMany({ where: { engagementId, clientId, userId, capability: { in: [...explicitWorkflowCapabilities] }, revokedAt: null },
      orderBy: { capability: 'asc' }, select: { capability: true } })).map(row => row.capability);
    const prepares = ['NATIVE_BANK_SCHEDULE_PREPARE', 'NATIVE_DIFFERENCE_PREPARE', 'NATIVE_GL_CUTOFF_PREPARE', 'NATIVE_MANAGEMENT_LETTER_PREPARE', 'NATIVE_TB_ITEM_LIMITATION_PREPARE', 'NATIVE_TB_SCHEDULE_PREPARE'];
    const pamHolds = await special(pam);
    assert.deepEqual(await special(sam), prepares);
    assert.equal(pamHolds.some(capability => prepares.includes(capability)), false);
    for (const decision of ['NATIVE_DIFFERENCE_PARTNER', 'NATIVE_DIFFERENCE_REVIEW', 'NATIVE_REPRESENTATION_DISCLOSE', 'NATIVE_REPRESENTATION_SCAN_VERIFY']) assert.ok(pamHolds.includes(decision), decision);
    assert.deepEqual(await ok(await post('/staffing', { userId: pam, level: 'ENGAGEMENT_PARTNER', reviewedClientSiteAccess: true })), { id: pamAssignment });
    assert.deepEqual(await failure(await post('/staffing', { userId: pam, level: 'AUDIT_MANAGER', reviewedClientSiteAccess: true }), 400, 'staffing.conflict'), { code: 'staffing.conflict' });
    await failure(await post('/staffing', { userId: pete, level: 'ENGAGEMENT_PARTNER', reviewedClientSiteAccess: true }), 400, 'staffing.conflict');
    await failure(await post('/staffing', { userId: fixtureUser, level: 'STAFF_ASSOCIATE', reviewedClientSiteAccess: true }), 403, 'scope.denied');
    assert.equal((await db.membership.findUnique({ where: { userId_engagementId: { userId: pam, engagementId } } }))?.role, 'APPROVER');

    // Planning lists the staffed team by source level and role.
    const planning = await engagementPlanning(actor(fixtureUser), engagementId);
    assert.deepEqual(planning.team, [
      { assignmentId: pamAssignment, userId: pam, name: 'Pam Partner', levelLabel: 'Engagement Partner', authorizationRole: 'Partner', certified: true },
      { assignmentId: receipt.assignmentId, userId: sam, name: 'Sam Senior', levelLabel: 'Senior Auditor', authorizationRole: 'Senior', certified: false },
    ]);
    assert.ok(!planning.candidates.some(c => c.userId === sam || c.userId === pam));

    // Revoke Sam through the reviewed workspace: the staffing grants, the membership and Sam's sessions end. Sam was
    // notified on this engagement and still holds a firm-wide work right; neither keeps the file open (R23-D08).
    await db.notification.create({ data: { engagementId, recipientUserId: sam, eventKey: 'staffing-test', kind: 'LIFECYCLE', title: 'Planning started', body: 'Planning started.' } });
    assert.equal((await listNotificationInbox(sam, engagementId)).length, 1);
    const revokeFields = { action: 'REVOKE', userId: sam, level: 'SENIOR_AUDITOR', assignmentId: receipt.assignmentId };
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: { ...revokeFields, level: 'STAFF_ASSOCIATE' } }), 409, 'revision.stale');
    const revokeRequest = randomUUID();
    const revokePreview = await value(await post('/staffing-change/preview', { requestId: revokeRequest, fields: revokeFields }));
    assert.equal(revokePreview.removesLocalGrant, true);
    const revoked = await value(await post('/staffing-change', { requestId: revokeRequest, fields: revokePreview.fields, requestHash: revokePreview.requestHash, reviewBasis: revokePreview.reviewBasis, reviewed: true }));
    assert.equal(revoked.assignmentId, receipt.assignmentId);
    assert.ok((await db.engagementStaffAssignment.findUnique({ where: { id: receipt.assignmentId } }))?.revokedAt);
    assert.equal(await db.roleGrant.count({ where: { userId: sam, engagementId, revokedAt: null } }), 0);
    assert.equal(await db.membership.count({ where: { userId: sam, engagementId } }), 0);
    assert.equal(await db.identitySessionRevocation.count({ where: { userId: sam } }), 1);
    assert.equal(await canWorkOnEngagement(db, actor(sam), scope), false);
    assert.equal(await db.notification.count({ where: { engagementId, recipientUserId: sam } }), 1);
    await assert.rejects(listNotificationInbox(sam, engagementId), /not found/i);
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: revokeFields }), 409, 'revision.stale');
    // Sam can be staffed again, and the session cutoff moves the reviewed epoch.
    const again = await value(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(sam, 'STAFF_ASSOCIATE') }));
    assert.equal(again.targetEpoch, '2');

    // R23-D03: once Sam prepares this client's accounts, Sam cannot be staffed on its audit.
    const accountsId = (await db.engagement.create({ data: { firmId, clientId, name: 'FY26 accounts', serviceRoute: 'AccountsPreparation', state: 'PARTNER_APPROVAL',
      periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } })).id;
    await db.membership.create({ data: { firmId, clientId, engagementId: accountsId, userId: sam, role: 'PREPARER' } });
    await grant(sam, 'ENGAGEMENT_READ', { clientId, engagementId: accountsId });
    await failure(await post('/staffing-change/preview', { requestId: randomUUID(), fields: assign(sam, 'STAFF_ASSOCIATE') }), 400, 'staffing.independence',
      'The audit and the accounts preparation of one client need separate teams. This person works or worked on the other one.');

    // docs/parity D-P5: the accounts engagement has Sam but no approver. A commercial right that names the client or covers
    // the firm lets a colleague choose its first Engagement Partner, and nothing else.
    const cora = randomUUID(), carl = randomUUID(), accounts = `engagements/${accountsId}`, partner = 'ENGAGEMENT_PARTNER';
    await user(cora, 'Cora Commercial', 'APPROVER');
    await user(carl, 'Carl Colleague', 'APPROVER');
    await failure(await get('/partner', accounts), 403, 'scope.denied', 'The Engagement Partner of this engagement is not yours to choose.');
    await failure(await post('/staffing', { userId: pete, level: partner, reviewedClientSiteAccess: true }, true, accounts), 403, 'scope.denied');
    await grant(cora, 'COMMERCIAL_MANAGE', { clientId });
    for (const u of [carl, fixtureUser]) await grant(u, 'COMMERCIAL_MANAGE');
    const accountsChoice = { engagementId: accountsId, clientId, clientName: 'Client one', serviceRoute: 'AccountsPreparation', periodStart: '2026-01-01', periodEnd: '2026-12-31' };
    // The audit started with Pam on its team, so she cannot lead the accounts work.
    await db.engagement.update({ where: { id: engagementId }, data: { state: 'PARTNER_APPROVAL' } });
    const uncertified = (userId: string, name: string) => ({ userId, name, problem: 'CERTIFICATION' });
    const auditPartner = { userId: pam, name: 'Pam Partner', problem: 'SEPARATE_TEAM' }, free = { userId: pete, name: 'Pete Partner', problem: null };
    assert.deepEqual(await ok(await get('/partner', accounts)), { ...accountsChoice, canOpenClient: true, partner: null,
      candidates: [uncertified(carl, 'Carl Colleague'), uncertified(cora, 'Cora Commercial'), auditPartner, free] });
    assert.deepEqual(await engagementPartnerChoice(actor(cora), accountsId), { ...accountsChoice, canOpenClient: false, partner: null,
      candidates: [uncertified(carl, 'Carl Colleague'), auditPartner, uncertified(fixtureUser, 'Paula Partner'), free] });
    await assert.rejects(assignStaffing(actor(cora), accountsId, pam, partner), refused('staffing.independence'));
    await assert.rejects(assignStaffing(actor(cora), accountsId, carl, partner), refused('staffing.certification'));
    for (const [who, whom, level] of [[cora, cora, partner], [cora, mo, 'STAFF_ASSOCIATE'], [pete, pam, partner], [cleo, pete, partner]] as const)
      await assert.rejects(assignStaffing(actor(who), accountsId, whom, level), refused('scope.denied'));
    await assert.rejects(engagementPartnerChoice(actor(cora), otherEngagement), refused('scope.denied'));
    const chosen = await assignStaffing(actor(cora), accountsId, pete, partner);
    assert.equal(await assignStaffing(actor(cora), accountsId, pete, partner), chosen);
    assert.deepEqual(await engagementPartnerChoice(actor(cora), accountsId), { ...accountsChoice, canOpenClient: false, partner: 'Pete Partner', candidates: [] });
    // From here on the Engagement Partner manages the team.
    await assert.rejects(engagementPartnerChoice(actor(carl), accountsId), refused('scope.denied', 'This engagement already has an approver, who manages its team.'));
    for (const who of [cora, carl]) await assert.rejects(assignStaffing(actor(who), accountsId, pam, partner), refused('scope.denied'));
    assert.equal(await canWorkOnEngagement(db, actor(cora), { clientId, engagementId: accountsId }), false);
    assert.ok(await assignStaffing(actor(pete), accountsId, mo, 'STAFF_ASSOCIATE'));

    // The plain revoke: a Manager cannot revoke the Engagement Partner; the Partner can, and a repeat is quiet.
    await assert.rejects(revokeStaffing(actor(rita), engagementId, pamAssignment), refused('scope.denied'));
    const unstaff = await post(`/staffing/${pamAssignment}/revoke`, {});
    assert.equal(unstaff.status, 204, await unstaff.clone().text());
    assert.equal((await post(`/staffing/${pamAssignment}/revoke`, {})).status, 204);
    await failure(await post(`/staffing/${randomUUID()}/revoke`, {}), 403, 'scope.denied');
    assert.deepEqual((await engagementPlanning(actor(fixtureUser), engagementId)).team, []);

    // Retained history: assignments change only by revocation, receipts never change, and nothing is deleted.
    await assert.rejects(db.engagementStaffAssignment.delete({ where: { id: pamAssignment } }));
    await assert.rejects(db.engagementStaffAssignment.update({ where: { id: pamAssignment }, data: { staffingLevel: 'AUDIT_MANAGER' } }));
    await assert.rejects(db.engagementStaffingChange.update({ where: { id: receipt.id }, data: { action: 'REVOKE' } }));
    await assert.rejects(db.engagementStaffingChange.delete({ where: { id: receipt.id } }));
    const events = await db.auditEvent.findMany({ where: { engagementId, action: { startsWith: 'ENGAGEMENT_STAFFING_' } }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(events.map(e => e.action), ['ENGAGEMENT_STAFFING_ASSIGNED', 'ENGAGEMENT_STAFFING_ASSIGNED', 'ENGAGEMENT_STAFFING_REVOKED', 'ENGAGEMENT_STAFFING_REVOKED']);
    await failure(await get('/staffing-change/receipts/nope?requestHash=x'), 404, 'not.found');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

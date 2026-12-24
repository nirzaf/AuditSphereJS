import { test } from 'node:test';
import { settingRevision } from '../../../tests/factories/firm-settings.js';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { runAsApiLogin } from './restricted-api-login.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('[AC-10] [R23-D09] the quality partner classifies the client, decides on the quality review and appoints an independent partner-level reviewer', { timeout: 240_000 }, async () => {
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
      AuditCompletionUiController, GovernanceServicesModule, PublicInterestUiController, QualityReviewsUiController, getEqrApplicability } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const day = 86_400_000, past = new Date(Date.now() - 60_000);
    const yearsAgo = (years: number, days: number) => {
      const date = new Date(); date.setUTCFullYear(date.getUTCFullYear() - years); return new Date(date.getTime() + days * day);
    };
    const firm = await db.firm.create({ data: { name: 'Quality Firm' } }), firmId = firm.id;
    const otherFirmId = (await db.firm.create({ data: { name: 'Other Firm' } })).id;
    const audit = async (name: string, state = 'PARTNER_APPROVAL') => {
      const client = await db.client.create({ data: { firmId, name } });
      const engagement = await db.engagement.create({ data: { firmId, clientId: client.id, name: name + ' FY2026', state,
        serviceRoute: 'FinancialStatementAudit', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31') } });
      return { firmId, clientId: client.id, engagementId: engagement.id };
    };
    const scope = await audit('Gulf Trading WLL'), second = await audit('Harbour Services WLL');
    const older = await db.engagement.create({ data: { firmId, clientId: scope.clientId, name: 'Gulf Trading FY2023', state: 'PARTNER_APPROVAL',
      serviceRoute: 'FinancialStatementAudit' } });
    const user = async (name: string, options: { role?: string; grade?: string; firm?: string } = {}) => {
      const { id } = await db.user.create({ data: { email: name.toLowerCase().replaceAll(' ', '.') + '@quality.test', displayName: name, role: options.role ?? 'APPROVER' } });
      await db.roleGrant.create({ data: { userId: id, capability: 'PRACTICE_READ', firmId: options.firm ?? firmId, grantedBy: id, grantedAt: past, reason: 'session' } });
      if (options.grade) await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: id, grade: options.grade, effectiveFrom: new Date('2018-01-01'), assignedBy: id } });
      return id;
    };
    const partner = await user('Engagement Partner', { grade: 'ENGAGEMENT_PARTNER' });
    const quality = await user('Quality Partner', { grade: 'ENGAGEMENT_PARTNER' });
    const free = await user('Free Partner', { grade: 'ENGAGEMENT_PARTNER' });
    const spare = await user('Spare Partner', { grade: 'ENGAGEMENT_PARTNER' });
    const recent = await user('Recent Partner', { grade: 'ENGAGEMENT_PARTNER' });
    const former = await user('Former Partner', { grade: 'ENGAGEMENT_PARTNER' });
    const manager = await user('Senior Manager', { role: 'REVIEWER', grade: 'AUDIT_MANAGER' });
    const external = await user('External Auditor');
    const outsider = await user('Other Firm Partner', { firm: otherFirmId });
    const staffed = (userId: string, engagementId: string, assignedAt: Date, revokedAt: Date | null = null) =>
      db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId: scope.clientId, engagementId, userId, staffingLevel: 'ENGAGEMENT_PARTNER',
        membershipRole: 'APPROVER', assignedAt, assignedByUserId: manager, revokedAt, revokedByUserId: revokedAt && manager } });
    await staffed(partner, scope.engagementId, past);
    // The two-year wait is counted from the day the former Partner left the client.
    await staffed(recent, older.id, yearsAgo(4, 0), yearsAgo(2, 1));
    await staffed(former, older.id, yearsAgo(6, 0), yearsAgo(2, -1));
    await db.membership.create({ data: { ...scope, userId: partner, role: 'APPROVER' } });
    const grant = (userId: string, capability: string, at: { firmId: string; clientId?: string; engagementId?: string } = { firmId }) =>
      db.roleGrant.create({ data: { userId, capability, ...at, grantedBy: quality, grantedAt: past, reason: 'fixture' } });
    for (const capability of ['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND', 'TEAM_ASSIGNMENT_MANAGE']) await grant(partner, capability, scope);

    // The authority itself: firm-wide for the quality partner, one engagement for a reviewer, and never from team staffing.
    await assert.rejects(grant(quality, 'EQR_DECIDE', scope), /role_grant_quality_scope_check/);
    await assert.rejects(grant(free, 'EQR_REVIEW'), /role_grant_quality_scope_check/);
    const staffing = (capability: 'EQR_DECIDE' | 'EQR_REVIEW') => assignEngagementStaff(partner, scope.engagementId, { userId: free, role: 'APPROVER',
      capabilities: ['ENGAGEMENT_READ', capability], expiresAt: new Date(Date.now() + 30 * day).toISOString(), reason: 'Team staffing attempt', expectedVersion: 1, idempotencyKey: randomUUID() });
    for (const capability of ['EQR_DECIDE', 'EQR_REVIEW'] as const) await assert.rejects(staffing(capability), /is not given by engagement staffing/);
    await grant(quality, 'EQR_DECIDE');

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class QualityModule {}
      Module({ imports: [GovernanceServicesModule], controllers: [AuditCompletionUiController, PublicInterestUiController, QualityReviewsUiController], providers: [StaffSessionGuard] })(QualityModule);
      return QualityModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const signIn = async (userId: string) => {
      const { sessionToken } = await createStaffSession(userId), xsrf = staffXsrfToken(sessionToken);
      return { cookie: `${STAFF_SESSION_COOKIE}=${sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`, 'x-xsrf-token': xsrf };
    };
    type Reply = { status: number; code?: string; message?: string; body: Record<string, unknown> };
    const call = async (headers: Record<string, string>, path: string, body?: unknown): Promise<Reply> => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ui/${path}`, body === undefined ? { headers }
        : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = await response.json() as Record<string, unknown>;
      return { status: response.status, code: json['code'] as string, message: json['message'] as string, body: json };
    };
    const refused = (reply: Reply, status: number, code: string, message?: RegExp) => {
      assert.deepEqual([reply.status, reply.code], [status, code], reply.message);
      if (message) assert.match(reply.message ?? '', message);
    };
    const asQuality = await signIn(quality), asPartner = await signIn(partner), asFree = await signIn(free), asOutsider = await signIn(outsider);
    const path = `engagements/${scope.engagementId}/completion/eqr-applicability`;
    const markerPath = `quality-reviews/clients/${scope.clientId}/public-interest`;
    const marker = (category: string | null, expectedVersion: number) => ({ publicInterest: category !== null, category,
      rationale: 'Checked against the commercial registration.', requestKey: randomUUID(), expectedVersion });
    const decision = (expectedVersion: number, reviewerUserId: string | null = null, criteria: string[] = [], reviewerBasis = 'FIRM_PARTNER') => ({
      required: reviewerUserId !== null, criteria, rationale: 'Assessed against every firm criterion.', reviewerUserId,
      reviewerBasis: reviewerUserId === null ? null : reviewerBasis, requestKey: randomUUID(), expectedVersion });

    // Only the quality partner sees the list, marks the client and decides.
    for (const headers of [asPartner, asOutsider]) {
      refused(await call(headers, 'quality-reviews'), 403, 'access.denied');
      refused(await call(headers, markerPath, marker(null, 0)), 403, 'access.denied');
      refused(await call(headers, path, decision(0)), 403, 'access.denied', /Only the quality partner/);
    }
    refused(await call(asOutsider, path), 403, 'access.denied');
    refused(await call(asFree, path), 403, 'access.denied');
    const list = async () => (await call(asQuality, 'quality-reviews')).body as { total: number; items: { engagementId: string; status: string; publicInterest: unknown }[] };
    assert.equal((await list()).total, 3);
    const status = async () => (await list()).items.find(item => item.engagementId === scope.engagementId)?.status;
    assert.equal(await status(), 'MARKER_NEEDED');
    refused(await call(asQuality, path, decision(0)), 409, 'PUBLIC_INTEREST_UNCLASSIFIED');

    // The client marker is versioned, replays exactly and forces a review for a public-interest client.
    refused(await call(asQuality, markerPath, { ...marker(null, 0), publicInterest: true }), 400, 'request.invalid');
    refused(await call(asQuality, `quality-reviews/clients/${randomUUID()}/public-interest`, marker(null, 0)), 404, 'not.found');
    const bank = marker('BANK', 0), recorded = await call(asQuality, markerPath, bank);
    assert.deepEqual([recorded.status, recorded.body['version'], recorded.body['category']], [200, 1, 'BANK']);
    assert.deepEqual((await call(asQuality, markerPath, bank)).body, recorded.body);
    refused(await call(asQuality, markerPath, { ...bank, category: 'INSURER' }), 409, 'idempotency.conflict');
    refused(await call(asQuality, markerPath, marker(null, 0)), 409, 'PUBLIC_INTEREST_STALE');
    await assert.rejects(db.clientPublicInterestClassification.updateMany({ where: { clientId: scope.clientId }, data: { publicInterest: false, category: null } }), /append-only|immutable|not permitted|cannot/i);
    assert.equal(await db.securityEvent.count({ where: { action: 'CLIENT_PUBLIC_INTEREST_RECORDED', actorId: quality } }), 1);
    refused(await call(asQuality, path, decision(0)), 409, 'EQR_REVIEW_MANDATORY', /public-interest entity/);
    refused(await call(asQuality, path, { ...decision(0), criteria: ['PUBLIC_INTEREST_CLIENT'] }), 400, 'request.invalid', /mandatory/);
    refused(await call(asQuality, path, decision(0, free, ['HIGH_RISK_FIRST_YEAR'])), 409, 'EQR_REVIEW_MANDATORY', /include this in the decision/);

    // Reviewer choices: outside the team, partner-level, past the two-year wait, or an external registered auditor.
    type View = { canRecord: boolean; recordedCriteria: string[]; publicInterest: unknown; reviewers: { userId: string; basis: string }[];
      current: { version: number; criteria: string[]; reviewerBasis: string | null; byQualityPartner: boolean } | null; signingGate: { ready: boolean; code: string | null; message: string | null } };
    const view = async (headers = asQuality) => (await call(headers, path)).body as unknown as View;
    const options = await view();
    assert.deepEqual([options.canRecord, options.recordedCriteria, options.publicInterest], [true, ['PUBLIC_INTEREST_CLIENT'], { publicInterest: true, category: 'BANK' }]);
    assert.deepEqual(new Map(options.reviewers.map(item => [item.userId, item.basis])), new Map([[free, 'FIRM_PARTNER'], [spare, 'FIRM_PARTNER'],
      [former, 'FIRM_PARTNER'], [external, 'EXTERNAL_REGISTERED_AUDITOR']].sort(([a], [b]) => a!.localeCompare(b!)) as [string, string][]));
    // A firm that wants a longer wait gets it. The standard two years count again after the next approval.
    await db.firmSettingRevision.create({ data: settingRevision(firmId, 'QUALITY', 1, partner, { reviewerBreakYears: '3', feeSharePercent: '10' }) });
    const longer = await view() as View & { feeSharePercent: number };
    assert.deepEqual([longer.reviewers.some(item => item.userId === former), longer.reviewers.some(item => item.userId === free), longer.feeSharePercent], [false, true, 10]);
    await db.firmSettingRevision.create({ data: settingRevision(firmId, 'QUALITY', 2, partner) });
    const choose = (reviewer: string, basis?: string) => call(asQuality, path, decision(0, reviewer, ['PUBLIC_INTEREST_CLIENT'], basis));
    refused(await choose(partner), 409, 'EQR_REVIEWER_INELIGIBLE', /is the engagement Partner/);
    refused(await choose(quality), 409, 'EQR_REVIEWER_INELIGIBLE', /cannot appoint themselves/);
    refused(await choose(recent), 409, 'EQR_REVIEWER_INELIGIBLE', /was an engagement Partner for this client and may review it from \d{4}-/);
    refused(await choose(manager), 409, 'EQR_REVIEWER_INELIGIBLE', /partner-level experience/);
    refused(await choose(outsider), 409, 'EQR_REVIEWER_INELIGIBLE', /partner-level experience/);
    refused(await choose(external), 409, 'EQR_REVIEWER_INELIGIBLE', /external registered auditor/);
    refused(await choose(free, 'EXTERNAL_REGISTERED_AUDITOR'), 409, 'EQR_REVIEWER_INELIGIBLE', /is a partner of the firm/);

    // The appointment opens this one file to the reviewer, and ending it closes the file again.
    const access = (userId: string) => db.roleGrant.findMany({ where: { userId, engagementId: scope.engagementId, revokedAt: null }, orderBy: { capability: 'asc' }, select: { capability: true } });
    const first = decision(0, free, ['PUBLIC_INTEREST_CLIENT']);
    const appointed = await call(asQuality, path, first);
    assert.equal(appointed.status, 200, appointed.message);
    assert.deepEqual((await call(asQuality, path, first)).body, appointed.body);
    refused(await call(asQuality, path, { ...first, criteria: ['PUBLIC_INTEREST_CLIENT', 'REQUIRED_BY_LAW'] }), 409, 'idempotency.conflict');
    assert.equal(await status(), 'REVIEW_REQUIRED');
    assert.deepEqual((await access(free)).map(row => row.capability), ['ENGAGEMENT_READ', 'EQR_REVIEW']);
    const reviewerView = await view(asFree);
    assert.deepEqual([reviewerView.canRecord, reviewerView.reviewers, reviewerView.current?.byQualityPartner, reviewerView.signingGate.code], [false, [], true, 'EQR_INCOMPLETE']);
    const basisPath = `engagements/${scope.engagementId}/completion/eqr-review-basis`;
    assert.equal((await call(asFree, basisPath)).status, 200);
    assert.equal((await call(asQuality, path, decision(1, external, ['PUBLIC_INTEREST_CLIENT'], 'EXTERNAL_REGISTERED_AUDITOR'))).status, 200);
    assert.deepEqual([await access(free), await db.membership.count({ where: { userId: free } })], [[], 0]);
    refused(await call(asFree, path), 403, 'access.denied');
    refused(await call(asFree, basisPath), 403, 'access.denied');
    assert.deepEqual((await access(external)).map(row => row.capability), ['ENGAGEMENT_READ', 'EQR_REVIEW']);
    assert.equal((await view()).current?.reviewerBasis, 'EXTERNAL_REGISTERED_AUDITOR');
    // Work on the engagement ends the reviewer's independence.
    await grant(external, 'FIELDWORK_WRITE', scope);
    assert.match((await view()).signingGate.message ?? '', /no longer independent \(the user is or was on the engagement team\)/);

    // "Not required" is overtaken when the file later meets a criterion.
    assert.equal((await call(asQuality, markerPath, marker(null, 1))).status, 200);
    assert.equal((await call(asQuality, path, decision(2))).status, 200);
    assert.deepEqual([(await view()).signingGate.ready, await status()], [true, 'NOT_REQUIRED']);
    const reportBytes = Buffer.from('Qualified report');
    await db.auditOpinionRecord.create({ data: { id: randomUUID(), ...scope, serviceRoute: 'FinancialStatementAudit', opinionType: 'QUALIFIED',
      basisOfOpinion: 'Inventory could not be observed.', materialityAssessmentId: randomUUID(), reportDigest: createHash('sha256').update(reportBytes).digest('hex'),
      reportBytes, recordedByUserId: partner, recordedAt: new Date(), version: 1 } });
    const overtaken = await view();
    assert.deepEqual([overtaken.signingGate.code, overtaken.recordedCriteria, await status()], ['EQR_REVIEW_MANDATORY', ['MODIFIED_OPINION'], 'DECISION_NEEDED']);
    assert.match(overtaken.signingGate.message ?? '', /the opinion is modified; the quality partner must decide again/);
    refused(await call(asQuality, path, decision(3)), 409, 'EQR_REVIEW_MANDATORY', /the opinion is modified/);

    // A quality partner who leads the engagement may not decide on it, and their earlier decision stops counting.
    assert.equal((await call(asQuality, path, decision(3, spare, ['MODIFIED_OPINION']))).status, 200);
    await staffed(quality, scope.engagementId, past, new Date());
    refused(await call(asQuality, path, decision(4, spare, ['MODIFIED_OPINION'])), 403, 'access.denied', /their own engagement/);
    const own = await view();
    assert.deepEqual([own.canRecord, own.signingGate.code], [false, 'EQR_APPLICABILITY_MISSING']);

    // A decision recorded by the engagement Partner before this rule stays in the history but cannot support signing.
    await db.$executeRawUnsafe('ALTER TABLE "AuditEqrApplicability" DROP CONSTRAINT "AuditEqrApplicability_quality_partner_recorded"');
    await db.$executeRaw`INSERT INTO "AuditEqrApplicability" (id, "firmId", "clientId", "engagementId", version, "requestKey", required, rationale, "decidedByUserId")
      VALUES (${randomUUID()}::uuid, ${firmId}::uuid, ${second.clientId}::uuid, ${second.engagementId}::uuid, 1, ${randomUUID()}::uuid, false, 'Recorded by the engagement Partner.', ${partner}::uuid)`;
    const earlier = await getEqrApplicability(quality, second.engagementId);
    assert.deepEqual([earlier.current?.byQualityPartner, earlier.current?.criteria, earlier.signingGate.code], [false, [], 'EQR_APPLICABILITY_MISSING']);

    // Revoking the grant ends the authority at once.
    await db.roleGrant.updateMany({ where: { userId: quality, capability: 'EQR_DECIDE' }, data: { revokedAt: new Date(), revokedBy: partner } });
    refused(await call(asQuality, 'quality-reviews'), 403, 'access.denied');

    // The same commands work with only the rights of the deployed API login.
    const third = await audit('Coastal Foods WLL'), successor = await user('Second Quality Partner');
    await grant(successor, 'EQR_DECIDE');
    assert.deepEqual(await runAsApiLogin(uri, 'apps/api/tests/quality-partner-role.ts',
      [firmId, third.clientId, third.engagementId, successor, free, former]), { ok: true });
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

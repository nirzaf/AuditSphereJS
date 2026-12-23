import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { qualityPartner } from '../../../tests/integration/eqr.js';
import { driveWorkprogram } from '../../../tests/integration/workprogram.js';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

function png(width: number, height: number, shade = 0x4c): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'ascii');
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4), shade);
  for (let r = 0; r < height; r++) raw[r * (1 + width * 4)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('[AC-10] [AC-23] [AC-24] audit workprogram completion, manager approval, SRM, critical confirmations, EQR concurrence, and full lifecycle completion', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_completion_gates')
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;

  try {
    const uri = container.getConnectionUri();
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      SERVICE_NAME: 'integration',
      DATABASE_URL: uri,
      MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true',
      DEV_AUTH_TOKEN: 'completion-gates-token',
      AUTH_PROVIDER: 'development',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const {
      approveFirmPostingPolicy,
      issueInvoice,
      db,
      Decimal6,
      materialityInputHash,
      materialityPolicyVersion,
      applyLifecycleCommand,
      lifecycleGates,
      raiseReviewNote,
      resolveReviewNote,
      approveReportSignature,
      issueAuditRelease,
      createStaffSession,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      StaffSessionController,
      StaffSignInController,
      StaffSessionGuard,
      WorkspaceUiController,
      AuditCompletionUiController,
      AuditDeliverablesAndAmendmentsUiController,
      GovernanceServicesModule,
      PublicInterestUiController,
      QualityReviewsUiController,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const otherFirmId = randomUUID();
    const clientId = randomUUID();
    const otherClientId = randomUUID();
    const engagementId = randomUUID();
    const preparerId = randomUUID();
    const managerId = randomUUID();
    const partnerId = randomUUID();
    const eqrId = randomUUID();
    const billingId = randomUUID();
    const adminId = randomUUID();
    const outsiderId = randomUUID();

    await db.firm.createMany({ data: [{ id: firmId, name: 'Completion Firm' }, { id: otherFirmId, name: 'Other Firm' }] });
    await db.client.createMany({ data: [{ id: clientId, firmId, name: 'Completion Client WLL' }, { id: otherClientId, firmId: otherFirmId, name: 'Other Client' }] });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Full Completion Audit',
        serviceRoute: 'FinancialStatementAudit',
        state: 'FIELDWORK_EXECUTION',
        version: 1,
      },
    });
    await db.user.createMany({
      data: [
        { id: preparerId, email: 'preparer@completion.test', displayName: 'Fieldwork Preparer', role: 'PREPARER' },
        { id: managerId, email: 'manager@completion.test', displayName: 'Audit Manager', role: 'REVIEWER' },
        { id: partnerId, email: 'partner@completion.test', displayName: 'Engagement Partner', role: 'APPROVER' },
        { id: eqrId, email: 'eqr@completion.test', displayName: 'Independent EQR Reviewer', role: 'APPROVER' },
        { id: billingId, email: 'billing@completion.test', displayName: 'Billing Officer', role: 'BILLING' },
        { id: adminId, email: 'admin@completion.test', displayName: 'Firm Admin', role: 'ADMIN' },
        { id: outsiderId, email: 'outsider@other.test', displayName: 'Other Firm Partner', role: 'APPROVER' },
      ],
    });
    await db.membership.createMany({
      data: [
        { userId: preparerId, firmId, clientId, engagementId, role: 'PREPARER' },
        { userId: managerId, firmId, clientId, engagementId, role: 'REVIEWER' },
        { userId: partnerId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: eqrId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: billingId, firmId, clientId, engagementId, role: 'BILLING' },
      ],
    });

    const scope = { firmId, clientId, engagementId };
    const pastGrant = new Date(Date.now() - 60_000);
    await db.roleGrant.createMany({
      data: [
        { userId: preparerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: preparerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: preparerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'submit' },
        { userId: managerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: managerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: managerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'review' },
        { userId: managerId, capability: 'REVIEW_RAISE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'raise' },
        { userId: partnerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: partnerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: partnerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'approve' },
        { userId: partnerId, capability: 'MATERIALITY_APPROVE', ...scope, grantedBy: managerId, grantedAt: pastGrant, reason: 'materiality' },
        { userId: partnerId, capability: 'REVIEW_RESOLVE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'resolve' },
        { userId: eqrId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        // A firm partner with firm-wide authority; working authority on this engagement would put them on its team.
        { userId: eqrId, capability: 'ENGAGEMENT_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: eqrId, capability: 'LIFECYCLE_COMMAND', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'eqr' },
        { userId: billingId, capability: 'PRACTICE_MANAGE', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'billing manage' },
        { userId: billingId, capability: 'PRACTICE_POST', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'billing post' },
        { userId: outsiderId, capability: 'PRACTICE_READ', firmId: otherFirmId, grantedBy: outsiderId, grantedAt: pastGrant, reason: 'outsider' },
        { userId: outsiderId, capability: 'LIFECYCLE_COMMAND', firmId: otherFirmId, grantedBy: outsiderId, grantedAt: pastGrant, reason: 'outsider' },
      ],
    });

    const partnerAssignmentId = randomUUID();
    await db.practiceStaffGradeAssignment.createMany({ data: [partnerId, eqrId].map(userId => (
      { firmId, userId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: partnerId })) });
    const qualityId = await qualityPartner({ db }, firmId, adminId);
    await db.engagementStaffAssignment.create({
      data: {
        id: partnerAssignmentId,
        firmId,
        clientId,
        engagementId,
        userId: partnerId,
        staffingLevel: 'ENGAGEMENT_PARTNER',
        membershipRole: 'APPROVER',
        assignedAt: pastGrant,
        assignedByUserId: managerId,
      },
    });

    // Finalized TB + approved materiality
    const tbDoc = await db.document.create({
      data: { engagementId, key: 'completion/tb.csv', sha256: 'a'.repeat(64), filename: 'tb.csv' },
    });
    const tbImport = await db.tbImport.create({
      data: { firmId, clientId, engagementId, documentId: tbDoc.id, sha256: 'a'.repeat(64), status: 'FINALIZED', rowCount: 2 },
    });
    const taxonomy = await db.taxonomyVersion.create({
      data: { firmId, name: 'STE', version: 1, status: 'APPROVED', createdBy: managerId, approvedBy: partnerId, approvedAt: pastGrant },
    });
    const mappingApproval = await db.mappingApproval.create({
      data: { firmId, clientId, engagementId, importId: tbImport.id, taxonomyVersionId: taxonomy.id, digest: 'b'.repeat(64), rowCount: 2, approvedBy: managerId },
    });
    const publication = await db.balancePublication.create({
      data: {
        firmId,
        clientId,
        engagementId,
        importId: tbImport.id,
        sequence: 1,
        currency: 'QAR',
        rowCount: 2,
        digest: 'b'.repeat(64),
        publishedBy: preparerId,
        mappingApprovalId: mappingApproval.id,
        rows: {
          create: [
            { position: 0, code: '100', name: 'Cash', fsli: 'Cash', current: '2000000', prior: '0' },
            { position: 1, code: '400', name: 'Revenue', fsli: 'Revenue', current: '-2000000', prior: '0' },
          ],
        },
      },
    });
    await db.materialityAssessment.create({
      data: {
        firmId,
        clientId,
        engagementId,
        publicationId: publication.id,
        taxonomyVersionId: taxonomy.id,
        benchmarkKind: 'REVENUE',
        sourceLineCount: 1,
        currency: 'QAR',
        benchmarkAmount: '2000000.000000',
        planningMateriality: '20000.000000',
        tolerableError: '15000.000000',
        sadThreshold: '1000.000000',
        ratePercent: '1.000000',
        performancePercent: '75.000000',
        trivialPercent: '5.000000',
        calculatedAt: new Date(Date.now() - 10_000),
        rawPlanningMateriality: '20000',
        policyVersion: materialityPolicyVersion,
        inputHash: materialityInputHash({
          mappingVersionId: taxonomy.id,
          datasetDigest: 'b'.repeat(64),
          kind: 'REVENUE',
          benchmarkAmount: Decimal6.from('2000000'),
          normalization: [],
          rawPlanningMateriality: Decimal6.from('20000'),
          planningMateriality: Decimal6.from('20000'),
          ratePercent: Decimal6.from('1'),
          performancePercent: Decimal6.from('75'),
          trivialPercent: Decimal6.from('5'),
        }),
        status: 'APPROVED',
        calculatedBy: preparerId,
        approvedBy: partnerId,
        approvedAt: new Date(Date.now() - 5_000),
      },
    });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class CompletionGatesModule {}
      Module({
        imports: [GovernanceServicesModule],
        controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, AuditCompletionUiController, AuditDeliverablesAndAmendmentsUiController, PublicInterestUiController, QualityReviewsUiController],
        providers: [StaffSessionGuard],
      })(CompletionGatesModule);
      return CompletionGatesModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    const sessionHeadersFor = async (userId: string) => {
      const { sessionToken } = await createStaffSession(userId);
      const xsrf = staffXsrfToken(sessionToken);
      return {
        cookie: `${STAFF_SESSION_COOKIE}=${sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
        'x-xsrf-token': xsrf,
      };
    };
    const preparerHeaders = await sessionHeadersFor(preparerId);
    const managerHeaders = await sessionHeadersFor(managerId);
    const partnerHeaders = await sessionHeadersFor(partnerId);
    const eqrHeaders = await sessionHeadersFor(eqrId);
    const outsiderHeaders = await sessionHeadersFor(outsiderId);
    const qualityHeaders = await sessionHeadersFor(qualityId);

    const req = (path: string, headers: Record<string, string>, body?: unknown) =>
      fetch(`${origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined || body instanceof FormData ? headers : { ...headers, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
      });
    const base = `/api/ui/engagements/${engagementId}/completion`;

    // 1. Cross-firm outsider refused
    assert.equal((await req(`${base}/eqr-review-basis`, outsiderHeaders)).status, 403);
    assert.equal(
      (await req(`${base}/workprogram-submission`, outsiderHeaders, { programCode: 'STE', programVersion: 1, totalApplicableCount: 2, submittedProcedureCount: 2 })).status,
      403,
    );

    // 2. SUBMIT_FOR_REVIEW blocked until complete workprogram submitted
    await assert.rejects(
      applyLifecycleCommand(engagementId, preparerId, { command: 'SUBMIT_FOR_REVIEW', expectedVersion: 1, idempotencyKey: randomUUID() }),
      /WORKPROGRAM_SUBMISSIONS_MISSING/,
    );
    const server = await import('@auditsphere/server');
    // Nothing adopted yet: browser-supplied counts are never trusted.
    const unadopted = await req(`${base}/workprogram-submission`, preparerHeaders, {
      programCode: 'REV23-STD-AUDIT',
      programVersion: 1,
      totalApplicableCount: 5,
      submittedProcedureCount: 5,
    });
    assert.equal(unadopted.status, 409);
    assert.equal((await unadopted.json()).code, 'WORKPROGRAM_NOT_ADOPTED');

    // Planning and fieldwork procedures submitted by the preparer, except one left open.
    const wp = await driveWorkprogram(server, {
      engagementId, preparerId, reviewerId: managerId, through: 'FIELDWORK_SUBMISSION', mode: 'submit',
      notApplicable: ['WF-04-05'], skip: ['WF-02-03'],
    });
    assert.equal(wp.applicableCount, 121);
    const programme = { programCode: wp.catalogCode, programVersion: wp.catalogVersion };
    const openProcedure = await req(`${base}/workprogram-submission`, preparerHeaders, {
      ...programme, totalApplicableCount: 121, submittedProcedureCount: 121,
    });
    assert.equal(openProcedure.status, 409);
    const openBody = (await openProcedure.json()) as { code: string; message: string };
    assert.equal(openBody.code, 'WORKPROGRAM_SUBMISSIONS_MISSING');
    assert.match(openBody.message, /WF-02-03/);
    await server.submitProcedureWork(preparerId, engagementId, 'WF-02-03', {
      workPerformed: 'Performed WF-02-03 against the finalized trial balance',
      evidenceReferences: ['WP-WF-02-03'],
      conclusion: 'WF-02-03 satisfactory',
    });

    // Counts that differ from the procedure evidence are refused as stale.
    const staleCounts = await req(`${base}/workprogram-submission`, preparerHeaders, {
      ...programme, totalApplicableCount: 5, submittedProcedureCount: 5,
    });
    assert.equal(staleCounts.status, 409);
    assert.equal((await staleCounts.json()).code, 'WORKPROGRAM_SUBMISSION_STALE');
    const wrongCatalogue = await req(`${base}/workprogram-submission`, preparerHeaders, {
      programCode: 'STE-FSA', programVersion: 1, totalApplicableCount: 121, submittedProcedureCount: 121,
    });
    assert.equal(wrongCatalogue.status, 409);
    assert.equal((await wrongCatalogue.json()).code, 'WORKPROGRAM_SUBMISSION_STALE');

    const fullSubmissionRes = await req(`${base}/workprogram-submission`, preparerHeaders, {
      ...programme,
      totalApplicableCount: 121,
      submittedProcedureCount: 121,
    });
    assert.equal(fullSubmissionRes.status, 200, await fullSubmissionRes.clone().text());
    const fullSubmission = (await fullSubmissionRes.json()) as { id: string; version: number };
    assert.equal(fullSubmission.version, 1);

    // All remaining procedures are still submitted, but the saved total no longer matches.
    const tailor = (applicability: 'APPLICABLE' | 'NOT_APPLICABLE') =>
      server.setProcedureApplicability(managerId, engagementId, 'WF-02-03', {
        applicability, rationale: 'Reassessed cash testing after a change to the engagement scope',
      });
    const restore = async () => {
      await tailor('APPLICABLE');
      await server.submitProcedureWork(preparerId, engagementId, 'WF-02-03', {
        workPerformed: 'Reperformed cash testing after restoring the original scope',
        evidenceReferences: ['WP-WF-02-03'], conclusion: 'Cash agrees to the approved balance',
      });
    };
    await tailor('NOT_APPLICABLE');
    await assert.rejects(applyLifecycleCommand(engagementId, preparerId, {
      command: 'SUBMIT_FOR_REVIEW', expectedVersion: 1, idempotencyKey: randomUUID(),
    }), /WORKPROGRAM_SUBMISSIONS_MISSING/);
    // Swap one due procedure for another and complete it. The total is 121 again.
    await server.setProcedureApplicability(managerId, engagementId, 'WF-04-05', {
      applicability: 'APPLICABLE', rationale: 'Include the replacement procedure for the revised scope',
    });
    await server.submitProcedureWork(preparerId, engagementId, 'WF-04-05', {
      workPerformed: 'Performed replacement procedure', evidenceReferences: ['WP-WF-04-05'], conclusion: 'Agreed to source',
    });
    await assert.rejects(applyLifecycleCommand(engagementId, preparerId, {
      command: 'SUBMIT_FOR_REVIEW', expectedVersion: 1, idempotencyKey: randomUUID(),
    }), /WORKPROGRAM_SUBMISSIONS_MISSING/);
    await server.setProcedureApplicability(managerId, engagementId, 'WF-04-05', {
      applicability: 'NOT_APPLICABLE', rationale: 'Restore the original approved scope after reassessment',
    });
    await restore();
    const submitted = await applyLifecycleCommand(engagementId, preparerId, {
      command: 'SUBMIT_FOR_REVIEW',
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
    });
    assert.deepEqual(submitted, { state: 'MANAGERIAL_REVIEW', version: 2 });

    // 3. APPROVE_MANAGER_REVIEW blocked by approval, SRM, and confirmation clearance
    const initialMgrGates = (await lifecycleGates(engagementId, managerId)).commands.find((c) => c.command === 'APPROVE_MANAGER_REVIEW');
    assert.deepEqual(initialMgrGates?.unmet.map((u) => u.code), ['WORKPROGRAM_SUBMISSIONS_MISSING', 'SRM_NOT_COMPILED', 'CRITICAL_CONFIRMATIONS_PENDING']);

    // Self-approval by preparer is forbidden (role + independence)
    assert.equal((await req(`${base}/workprogram-approval`, preparerHeaders, { rationale: 'Self check' })).status, 403);
    // Suppose manager submitted? Verify workprogram approval by manager succeeds
    // Manager approval waits for independent review of every submitted procedure.
    const unreviewed = await req(`${base}/workprogram-approval`, managerHeaders, { rationale: 'Approve before review' });
    assert.equal(unreviewed.status, 409);
    assert.equal((await unreviewed.json()).code, 'WORKPROGRAM_REVIEW_INCOMPLETE');
    await driveWorkprogram(server, {
      engagementId, preparerId, reviewerId: managerId, through: 'FIELDWORK_SUBMISSION', mode: 'review', notApplicable: ['WF-04-05'],
    });
    const mgrApprovalRes = await req(`${base}/workprogram-approval`, managerHeaders, {
      rationale: 'All 121 applicable workprogram procedures independently reviewed with tie-out to finalized TB.',
    });
    assert.equal(mgrApprovalRes.status, 200, await mgrApprovalRes.clone().text());
    const mgrApproval = (await mgrApprovalRes.json()) as { id: string };
    assert.ok(mgrApproval.id);

    await tailor('NOT_APPLICABLE');
    const staleApproval = await req(`${base}/workprogram-approval`, managerHeaders, { rationale: 'Attempt stale approval' });
    assert.equal(staleApproval.status, 409);
    assert.equal((await staleApproval.json()).code, 'WORKPROGRAM_SUBMISSIONS_MISSING');
    const staleMemo = await req(`${base}/srm`, managerHeaders, { recommendations: 'Attempt stale compilation' });
    assert.equal(staleMemo.status, 409);
    assert.equal((await staleMemo.json()).code, 'WORKPROGRAM_SUBMISSIONS_MISSING');
    const staleGate = (await lifecycleGates(engagementId, managerId)).commands.find(c => c.command === 'APPROVE_MANAGER_REVIEW');
    assert.ok(staleGate?.unmet.some(item => item.code === 'WORKPROGRAM_SUBMISSIONS_MISSING'));
    await restore();
    await server.reviewProcedureWork(managerId, engagementId, 'WF-02-03', {
      decision: 'ACCEPT', rationale: 'Checked restored scope, evidence and conclusion',
    });

    // A newer submission cannot inherit approval, even when all counts still match.
    const { auditManagerReviewEvidence, auditWorkprogramSubmissionEvidence } =
      await import('../../../packages/server/src/modules/reporting/public.js');
    const original = await db.auditWorkprogramSubmission.findUniqueOrThrow({ where: { id: fullSubmission.id } });
    assert.match(original.membershipDigest ?? '', /^[a-f0-9]{64}$/);
    const legacy = new Error('discard pre-upgrade submission');
    await assert.rejects(db.$transaction(async tx => {
      const olderFormat = await tx.auditWorkprogramSubmission.create({
        data: { ...original, membershipDigest: null, version: 2, id: randomUUID() },
      });
      const next = await auditWorkprogramSubmissionEvidence(tx, scope, original.materialityAssessmentId);
      assert.equal(next.submission?.id, olderFormat.id);
      throw legacy;
    }), error => error === legacy);
    for (const patch of [{}, { membershipDigest: '0'.repeat(64) }, { programCode: 'OLD-PROGRAM' }, { programVersion: original.programVersion + 1 },
      { materialityAssessmentId: randomUUID() }]) {
      const discard = new Error('discard alternate submission');
      await assert.rejects(db.$transaction(async tx => {
        const newer = await tx.auditWorkprogramSubmission.create({ data: { ...original, ...patch, version: 2, id: randomUUID() } });
        const next = await auditWorkprogramSubmissionEvidence(tx, scope, original.materialityAssessmentId);
        assert.equal(next.submission?.id ?? null, Object.keys(patch).length ? null : newer.id);
        const review = await auditManagerReviewEvidence(tx, scope, original.materialityAssessmentId);
        assert.equal(review.workprogramApproval, null);
        throw discard;
      }), error => error === discard);
    }

    // 4. Open review note blocks SRM compilation until independently resolved
    const note = await raiseReviewNote(managerId, engagementId, { workpackage: 'Completion', body: 'Resolve cash cut-off tie-out' });
    const blockedSrm = await req(`${base}/srm`, managerHeaders, { recommendations: 'Unmodified once resolved' });
    assert.equal(blockedSrm.status, 409);
    assert.equal((await blockedSrm.json()).code, 'OPEN_REVIEW_NOTES');
    await resolveReviewNote(partnerId, engagementId, note.id, { resolution: 'Verified bank cut-off schedule.' });

    const srmRes = await req(`${base}/srm`, managerHeaders, {
      recommendations: 'No uncorrected misstatements above SAD threshold. Recommend UNMODIFIED opinion.',
    });
    assert.equal(srmRes.status, 200, await srmRes.clone().text());
    const srm = (await srmRes.json()) as { id: string; version: number; contentSha256: string };
    assert.equal(srm.version, 1);

    // 5. Partner clearance refused if critical confirmations marked false
    const unclearedRes = await req(`${base}/clearance`, partnerHeaders, {
      srmId: srm.id,
      keyRiskAreasComment: 'Revenue cutoff tested',
      notesComment: 'Disclosures checked',
      criticalConfirmationsCleared: false,
    });
    assert.equal(unclearedRes.status, 409);
    assert.equal((await unclearedRes.json()).code, 'CRITICAL_CONFIRMATIONS_PENDING');

    // Non-partner (manager) cannot record Partner clearance
    assert.equal((await req(`${base}/clearance`, managerHeaders, { srmId: srm.id })).status, 403);

    // [AC-23] Real stored confirmation cases drive Partner clearance regardless of the request flag.
    const { recordConfirmationResponseReview } = server;
    const checkResponseActor = async (reviewId: string, actorId: string) => {
      const events = await db.auditEvent.findMany({
        where: { engagementId, action: 'CONFIRMATION_RESPONSE_REVIEWED', payload: { path: ['reviewId'], equals: reviewId } },
        select: { actorId: true },
      });
      assert.deepEqual(events, [{ actorId }]);
    };
    const confirmationScope = { firmId, clientId, engagementId };
    await db.engagement.update({
      where: { id: engagementId },
      data: { periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), currency: 'QAR' },
    });
    const confAcceptanceId = randomUUID();
    const confActivationId = randomUUID();
    await db.clientAcceptanceDecision.create({
      data: {
        id: confAcceptanceId, ...confirmationScope, decision: 'Accepted', serviceRoute: 'FinancialStatementAudit',
        generation: BigInt(1), path: 'NEW_CLIENT', rationale: 'AC-23 confirmation fixture acceptance',
        evaluationTemplateVersion: 'CE-1.1', evaluationSnapshotDigest: 'c'.repeat(64),
        decidedByUserId: partnerId, decidedAt: pastGrant,
      },
    });
    await db.engagementActivation.create({
      data: {
        id: confActivationId, ...confirmationScope, actorId: partnerId, actorGeneration: '1',
        requestId: randomUUID(), requestHash: 'd'.repeat(64), reviewBasis: 'e'.repeat(64),
        acceptanceDecisionId: confAcceptanceId, acceptancePath: 'NEW_CLIENT',
        clientGeneration: BigInt(1), engagementGeneration: 1, resultGeneration: 2,
        activatedAt: pastGrant, evidence: {},
      },
    });
    const confContactId = randomUUID();
    const confLeadId = randomUUID();
    const confOppId = randomUUID();
    const confPropId = randomUUID();
    await db.clientContact.create({
      data: { id: confContactId, firmId, clientId, name: 'CFO Contact', email: 'cfo@completion.test', role: 'CFO_FD', isPrimary: true, clientPrimary: true, createdBy: partnerId },
    });
    await db.lead.create({
      data: { id: confLeadId, firmId, source: 'REFERRAL', legalName: 'Completion Client WLL', createdBy: partnerId },
    });
    await db.opportunity.create({
      data: {
        id: confOppId, firmId, leadId: confLeadId, acceptanceClientId: clientId, practiceClientId: clientId,
        serviceRoute: 'FinancialStatementAudit', entityScope: 'Completion Client WLL',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
      },
    });
    await db.opportunityProposal.create({
      data: {
        id: confPropId, firmId, opportunityId: confOppId, practiceClientId: clientId,
        revision: 1n, status: 'ACCEPTED', serviceProfileId: 'FinancialStatementAudit',
        scope: 'Statutory Audit', exclusions: 'None', deliverables: 'Audit Report',
        dependencies: 'Trial Balance', fee: '50000.000000', currency: 'QAR',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), createdAt: pastGrant,
        preparedByUserId: managerId, approvedByUserId: partnerId, approvedAt: pastGrant,
        sentAt: pastGrant, sentOfferSha256: 'a'.repeat(64),
        responseAt: pastGrant, responseOfferSha256: 'a'.repeat(64),
        respondentName: 'CFO Contact', respondentEmail: 'cfo@completion.test', responseChannel: 'EMAIL',
      },
    });
    await db.clientPortalIntent.create({
      data: {
        id: randomUUID(), firmId, clientId, clientContactId: confContactId, recipientEmail: 'cfo@completion.test',
        sourceProposalId: confPropId, state: 'READY_TO_INVITE', activatedEngagementId: engagementId,
        createdAt: pastGrant, updatedAt: pastGrant,
      },
    });
    await db.roleGrant.createMany({
      data: [
        { userId: preparerId, capability: 'FIELDWORK_WRITE', ...confirmationScope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'ac23' },
        { userId: preparerId, capability: 'NATIVE_CONFIRMATION_PREPARE', ...confirmationScope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'ac23' },
        { userId: partnerId, capability: 'FIELDWORK_WRITE', ...confirmationScope, grantedBy: managerId, grantedAt: pastGrant, reason: 'ac23' },
        { userId: partnerId, capability: 'NATIVE_CONFIRMATION_APPROVE', ...confirmationScope, grantedBy: managerId, grantedAt: pastGrant, reason: 'ac23' },
        { userId: partnerId, capability: 'NATIVE_CONFIRMATION_CRITICALITY', ...confirmationScope, grantedBy: managerId, grantedAt: pastGrant, reason: 'ac23' },
      ],
      skipDuplicates: true,
    });
    const [{ ctx: regCtx }] = await db.$queryRaw<{
      ctx: { createReviewToken: string; activationId: string; engagementVersion: number; inputGeneration: string };
    }[]>`SELECT public.native_confirmation_register_context(${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${preparerId}::uuid, 0::bigint) AS ctx`;
    await db.nativeManualConfirmationRegistration.create({
      data: {
        id: randomUUID(),
        ...confirmationScope,
        activationId: regCtx.activationId,
        engagementVersion: Number(regCtx.engagementVersion),
        inputGeneration: BigInt(regCtx.inputGeneration),
        actorId: preparerId,
        actorEpoch: 0n,
        areaCode: 'RECEIVABLES',
        currency: 'QAR',
        confirmationDate: new Date('2026-12-31'),
        reviewToken: regCtx.createReviewToken,
        reviewed: true,
        items: [
          {
            sourceRecordId: 'AR-CRIT-01',
            bookedAmount: '125000.000000',
            respondent: 'Major Customer WLL',
            contactValidationSource: 'Commercial Registry',
          },
          {
            sourceRecordId: 'AR-NONCRIT-02',
            bookedAmount: '3500.000000',
            respondent: 'Minor Customer LLC',
            contactValidationSource: 'Verified Invoice Header',
          },
        ],
      },
    });
    const criticalCase = await db.nativeManualConfirmationCase.findFirstOrThrow({
      where: { ...confirmationScope, sourceRecordId: 'AR-CRIT-01' },
    });
    const nonCriticalCase = await db.nativeManualConfirmationCase.findFirstOrThrow({
      where: { ...confirmationScope, sourceRecordId: 'AR-NONCRIT-02' },
    });
    const caseActionCtx = async (caseId: string, actorId: string) => {
      const [{ ctx }] = await db.$queryRaw<{
        ctx: { reviewToken: string; activationId: string; engagementVersion: number; inputGeneration: string };
      }[]>`SELECT public.native_confirmation_case_context(${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${caseId}::uuid, ${actorId}::uuid, 0::bigint) AS ctx`;
      return ctx;
    };
    // Mark AR-CRIT-01 as critical.
    const critCtx1 = await caseActionCtx(criticalCase.id, partnerId);
    await db.nativeManualConfirmationAction.create({
      data: {
        id: randomUUID(), ...confirmationScope, caseId: criticalCase.id,
        activationId: critCtx1.activationId, engagementVersion: Number(critCtx1.engagementVersion),
        inputGeneration: BigInt(critCtx1.inputGeneration), actorId: partnerId, actorEpoch: 0n,
        reviewToken: critCtx1.reviewToken, reviewed: true, action: 'CRITICALITY',
        critical: true, rationale: 'Material year-end receivable balance requiring direct confirmation',
      },
    });

    const projectedCriticalBlock = await req(base, partnerHeaders);
    assert.equal(projectedCriticalBlock.status, 200, await projectedCriticalBlock.clone().text());
    assert.deepEqual((await projectedCriticalBlock.json()).partnerClearanceBasis, {
      currentSrmId: srm.id, criticalCount: 1, unresolvedCriticalCount: 1, status: 'UNRESOLVED_CRITICAL',
    });

    // Even when request claims criticalConfirmationsCleared: true, stored DRAFT critical case blocks clearance.
    const blockedByDraft = await req(`${base}/clearance`, partnerHeaders, {
      srmId: srm.id, keyRiskAreasComment: 'Revenue cutoff tested', notesComment: 'Disclosures checked',
      criticalConfirmationsCleared: true,
    });
    assert.equal(blockedByDraft.status, 409);
    assert.equal((await blockedByDraft.json()).code, 'CRITICAL_CONFIRMATIONS_PENDING');

    // Ordinary engagement read access does not confer either response grant.
    const missingGrant = { outcome: 'NO_RESPONSE', reliable: false, rationale: 'Check response authority.' };
    await assert.rejects(recordConfirmationResponseReview(preparerId, managerId, engagementId, criticalCase.id,
      missingGrant), { status: 403 });
    await assert.rejects(recordConfirmationResponseReview(managerId, partnerId, engagementId, criticalCase.id,
      missingGrant), { status: 403 });
    await db.roleGrant.create({ data: { ...confirmationScope, userId: managerId, capability: 'NATIVE_CONFIRMATION_APPROVE',
      grantedBy: partnerId, grantedAt: pastGrant, reason: 'Independent response assessment' } });

    // Internal approval readies the request; it does not establish a returned response.
    const premature = { outcome: 'RETURNED_RELIABLE', reliable: true,
      rationale: 'Review recorded before the critical request was approved' } as const;
    for (const outcome of ['RETURNED_RELIABLE', 'DIFFERENCE_REVIEWED']) {
      await assert.rejects(recordConfirmationResponseReview(preparerId, managerId, engagementId, criticalCase.id,
        { ...premature, outcome }), /Approve the critical confirmation request/);
    }
    assert.equal(await db.nativeConfirmationResponseReview.count({ where: { ...confirmationScope, caseId: criticalCase.id } }), 0);
    const beforeApproval = await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
    const critCtx2 = await caseActionCtx(criticalCase.id, partnerId);
    await db.nativeManualConfirmationAction.create({
      data: {
        id: randomUUID(), ...confirmationScope, caseId: criticalCase.id,
        activationId: critCtx2.activationId, engagementVersion: Number(critCtx2.engagementVersion),
        inputGeneration: BigInt(critCtx2.inputGeneration), actorId: partnerId, actorEpoch: 0n,
        reviewToken: critCtx2.reviewToken, reviewed: true, action: 'APPROVE',
        critical: null, rationale: null,
      },
    });
    const approvedWithoutResponse = await req(base, partnerHeaders);
    assert.equal(approvedWithoutResponse.status, 200, await approvedWithoutResponse.clone().text());
    const awaitingResponse = await approvedWithoutResponse.json();
    assert.deepEqual(awaitingResponse.partnerClearanceBasis, {
      currentSrmId: srm.id, criticalCount: 1, unresolvedCriticalCount: 1, status: 'UNRESOLVED_CRITICAL',
    });
    const awaitingCase = awaitingResponse.confirmations.find((item: { caseId: string }) => item.caseId === criticalCase.id);
    assert.equal(awaitingCase?.status, 'APPROVED');
    assert.equal(awaitingCase?.monitoring, 'AWAITING_RESPONSE');
    assert.equal(awaitingCase?.daysSinceDispatch, null);
    const withoutResponse = await req(`${base}/clearance`, partnerHeaders, {
      srmId: srm.id, keyRiskAreasComment: 'Prepared clearance', notesComment: 'Awaiting critical response',
      criticalConfirmationsCleared: true,
    });
    assert.equal(withoutResponse.status, 409);
    assert.equal((await withoutResponse.json()).code, 'CRITICAL_CONFIRMATIONS_PENDING');
    assert.equal(await db.auditPartnerClearance.count({ where: confirmationScope }), 0);

    // A retained review from before approval cannot become current when the request is approved.
    await db.nativeConfirmationResponseReview.create({ data: { ...confirmationScope, ...premature, id: randomUUID(),
      caseId: criticalCase.id, revision: 1, preparerId, reviewerId: managerId, recordedAt: beforeApproval[0]!.at } });
    const historical = await req(base, partnerHeaders);
    assert.equal(historical.status, 200);
    assert.equal((await historical.json()).partnerClearanceBasis.status, 'UNRESOLVED_CRITICAL');
    assert.equal((await req(`${base}/clearance`, partnerHeaders, {
      srmId: srm.id, keyRiskAreasComment: 'Review predates approval', notesComment: 'Pending reply',
      criticalConfirmationsCleared: true,
    })).status, 409);
    assert.equal(await db.auditPartnerClearance.count({ where: confirmationScope }), 0);

    const assessCurrent = () => recordConfirmationResponseReview(preparerId, managerId, engagementId, criticalCase.id, premature);
    const hold = await db.engagementHold.create({ data: {
      ...confirmationScope, id: randomUUID(), kind: 'PROFESSIONAL', reason: 'Pending independent review', createdAt: new Date(),
    } });
    try {
      await assert.rejects(assessCurrent(), { status: 409, response: { code: 'ENGAGEMENT_HELD',
        message: 'Resolve active engagement holds before recording a confirmation assessment' } });
    } finally {
      await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
    }
    const originalClient = await db.client.findUniqueOrThrow({ where: { id: clientId }, select: { status: true } });
    await db.client.update({ where: { id: clientId }, data: { status: 'ARCHIVED' } });
    try {
      await assert.rejects(assessCurrent(), { status: 409, response: { code: 'CLIENT_ARCHIVED',
        message: 'An active client record is required' } });
    } finally {
      await db.client.update({ where: { id: clientId }, data: originalClient });
    }
    assert.equal(await db.nativeConfirmationResponseReview.count({ where: { ...confirmationScope, caseId: criticalCase.id } }), 1);
    assert.equal((await (await req(base, partnerHeaders)).json()).partnerClearanceBasis.status, 'UNRESOLVED_CRITICAL');

    const unanswered = await recordConfirmationResponseReview(preparerId, managerId, engagementId, criticalCase.id, {
      outcome: 'NO_RESPONSE', reliable: false, rationale: 'No reply received from Major Customer WLL by cutoff',
    });
    assert.equal(unanswered.reviewerId, null);
    await checkResponseActor(unanswered.id, preparerId);
    assert.equal((await (await req(base, partnerHeaders)).json()).partnerClearanceBasis.status, 'OPINION_EFFECT_REQUIRED');
    assert.equal((await req(`${base}/clearance`, partnerHeaders, {
      srmId: srm.id, keyRiskAreasComment: 'Attempt past nonresponse', notesComment: 'Blocked',
      criticalConfirmationsCleared: true,
    })).status, 409);

    // Critical confirmation returned unreliable -> still blocked; alternative procedures forbidden under D05.
    const unreliable = await recordConfirmationResponseReview(preparerId, managerId, engagementId, criticalCase.id, {
      outcome: 'RETURNED_UNRELIABLE', reliable: false, confirmedAmount: '110000.000000', differenceAmount: '15000.000000',
      rationale: 'Reply arrived from unverified personal email address with 15,000 difference',
    });
    assert.equal(unreliable.reviewerId, null);
    await checkResponseActor(unreliable.id, preparerId);
    assert.equal((await req(`${base}/clearance`, partnerHeaders, {
      srmId: srm.id, keyRiskAreasComment: 'Attempt past unreliable', notesComment: 'Blocked',
      criticalConfirmationsCleared: true,
    })).status, 409);
    await assert.rejects(
      recordConfirmationResponseReview(preparerId, managerId, engagementId, criticalCase.id, {
        outcome: 'ALTERNATIVE_PROCEDURES_REVIEWED', reliable: true, alternativeEvidenceRef: 'CASH-POST-2027-01',
        rationale: 'Attempt to substitute alternative procedures on a critical confirmation',
      }),
      (err: unknown) => {
        const res = (err as { getResponse?: () => unknown }).getResponse?.();
        return typeof res === 'object' && res !== null && (res as { code?: string }).code === 'CRITICAL_ALTERNATIVE_FORBIDDEN';
      },
    );
    for (const [preparer, reviewer] of [[preparerId, 'invalid'], ['invalid', managerId]] as const) {
      await assert.rejects(recordConfirmationResponseReview(preparer, reviewer, engagementId, criticalCase.id, premature),
        { status: 400, message: 'Invalid confirmation identifier' });
    }
    // PostgreSQL UUID identity is independent of letter case.
    for (const reviewer of [managerId, managerId.toUpperCase()]) {
      await assert.rejects(
        recordConfirmationResponseReview(managerId, reviewer, engagementId, criticalCase.id, {
          outcome: 'DIFFERENCE_REVIEWED', reliable: true, confirmedAmount: '125000.000000', differenceAmount: '0.000000',
          rationale: 'Self-review attempt must fail',
        }),
        { status: 403, message: /independent|own/i },
      );
    }

    // Reviewing a discrepancy does not establish reliable third-party evidence on its own.
    await recordConfirmationResponseReview(preparerId, managerId, engagementId, criticalCase.id, {
      outcome: 'DIFFERENCE_REVIEWED', reliable: false, confirmedAmount: '110000.000000', differenceAmount: '15000.000000',
      rationale: 'Reviewer assessed the difference; the correspondence remains independently unverifiable',
    });
    const unreliableDifference = await req(base, partnerHeaders);
    assert.equal(unreliableDifference.status, 200, await unreliableDifference.clone().text());
    // R23-D05: the outcome is settled, so the Partner may only clear by recording the effect on the opinion.
    assert.deepEqual((await unreliableDifference.json()).partnerClearanceBasis, {
      currentSrmId: srm.id, criticalCount: 1, unresolvedCriticalCount: 1, status: 'OPINION_EFFECT_REQUIRED',
    });
    assert.equal((await req(`${base}/clearance`, partnerHeaders, {
      srmId: srm.id, keyRiskAreasComment: 'Difference reviewed', notesComment: 'Reliable evidence pending',
      criticalConfirmationsCleared: true,
    })).status, 409);

    // Independently reviewed resolution of critical difference unblocks Partner clearance.
    const resolvedDifference = await recordConfirmationResponseReview(preparerId.toUpperCase(), managerId.toUpperCase(), engagementId, criticalCase.id, {
      outcome: 'DIFFERENCE_REVIEWED', reliable: true, confirmedAmount: '125000.000000', differenceAmount: '0.000000',
      rationale: 'Re-sent via verified registry contact; confirmed balance agreed 125,000.000000 with zero difference',
    });
    assert.equal(resolvedDifference.reviewerId, managerId);
    await checkResponseActor(resolvedDifference.id, managerId);
    // Non-critical nonresponse resolved via independently reviewed alternative procedures does not block clearance.
    await recordConfirmationResponseReview(preparerId, null, engagementId, nonCriticalCase.id, {
      outcome: 'NO_RESPONSE', reliable: false, rationale: 'No reply received from minor customer',
    });
    await recordConfirmationResponseReview(preparerId, managerId, engagementId, nonCriticalCase.id, {
      outcome: 'ALTERNATIVE_PROCEDURES_REVIEWED', reliable: true, alternativeEvidenceRef: 'SUBS-RECEIPT-AR-NONCRIT-02',
      rationale: 'Agreed full balance to January bank receipt and signed delivery note',
    });

    const projectedCriticalResolved = await req(base, partnerHeaders);
    assert.equal(projectedCriticalResolved.status, 200, await projectedCriticalResolved.clone().text());
    const readyData = await projectedCriticalResolved.json();
    assert.deepEqual(readyData.partnerClearanceBasis, {
      currentSrmId: srm.id, criticalCount: 1, unresolvedCriticalCount: 0, status: 'READY_TO_REQUEST',
    });
    const resolvedCase = readyData.confirmations.find((item: { caseId: string }) => item.caseId === criticalCase.id);
    assert.equal(resolvedCase?.monitoring, 'CLEARED');
    assert.equal(resolvedCase?.daysSinceDispatch, null);

    const clearanceRes = await req(`${base}/clearance`, partnerHeaders, {
      srmId: srm.id,
      keyRiskAreasComment: 'Revenue recognition and cash cut-off reviewed and cleared.',
      notesComment: 'IFRS/statutory disclosures reconciled.',
    });
    assert.equal(clearanceRes.status, 200, await clearanceRes.clone().text());
    const clearance = (await clearanceRes.json()) as { id: string; criticalConfirmationsCleared: boolean };
    assert.equal(clearance.criticalConfirmationsCleared, true);

    // AC-24 baseline: the completion read view exposes the current SRM, its current flag and the
    // deliverable row the Angular completion screen reads for the Memorandum.
    const currentView = await (await req(base, managerHeaders)).json() as {
      summaryReviewMemorandum: { state: string; current: boolean; id: string | null; version: number | null; contentSha256: string | null; reasons: { code: string; message: string }[] };
      gates: { name: string; status: string; detail: string | null }[];
      deliverables: { id: string; kind: string; version: number; current: boolean; contentSha256: string }[];
      serviceRouteAvailability: { supported: boolean; status: string };
      partnerApproved: boolean;
    };
    assert.deepEqual(currentView.serviceRouteAvailability, { serviceRoute: 'FinancialStatementAudit', requiredServiceRoute: 'FinancialStatementAudit', supported: true, status: 'AVAILABLE', code: null, message: null });
    assert.deepEqual([currentView.summaryReviewMemorandum.state, currentView.summaryReviewMemorandum.current], ['CURRENT', true]);
    assert.deepEqual([currentView.summaryReviewMemorandum.id, currentView.summaryReviewMemorandum.version,
      currentView.summaryReviewMemorandum.contentSha256], [srm.id, 1, srm.contentSha256]);
    assert.deepEqual(currentView.summaryReviewMemorandum.reasons, []);
    const currentSrmDeliverable = currentView.deliverables.find((d) => d.kind === 'SUMMARY_REVIEW_MEMORANDUM');
    assert.deepEqual(currentSrmDeliverable && [currentSrmDeliverable.id, currentSrmDeliverable.current, currentSrmDeliverable.version],
      [srm.id, true, 1]);
    assert.equal(currentView.gates.find((g) => g.name === 'Summary Review Memorandum')?.status, 'COMPLETED');
    assert.equal(currentView.gates.find((g) => g.name === 'Partner Review')?.status, 'COMPLETED');
    assert.equal(currentView.partnerApproved, true);

    // AC-24: alter the accepted source dataset and mapping after SRM, Manager approval and Partner
    // clearance. The append-only SRM record is not rewritten: the read view marks it STALE with the
    // affected dependency, and the approval/signing basis no longer passes the Manager review gate.
    const remapDocument = await db.document.create({
      data: { engagementId, key: 'completion/tb-v2.csv', sha256: 'f'.repeat(64), filename: 'tb-v2.csv' },
    });
    // D18: one active finalized version per engagement; the accepted predecessor is superseded explicitly.
    await db.tbImport.update({ where: { id: tbImport.id }, data: { status: 'SUPERSEDED', version: { increment: 1 } } });
    const remapImport = await db.tbImport.create({
      data: { firmId, clientId, engagementId, documentId: remapDocument.id, sha256: 'f'.repeat(64), status: 'FINALIZED', rowCount: 2, version: 2 },
    });
    const remapTaxonomy = await db.taxonomyVersion.create({
      data: { firmId, name: 'STE-REMAPPED', version: 2, status: 'APPROVED', createdBy: managerId, approvedBy: partnerId, approvedAt: pastGrant },
    });
    const remapMapping = await db.mappingApproval.create({
      data: { firmId, clientId, engagementId, importId: remapImport.id, taxonomyVersionId: remapTaxonomy.id, digest: 'c'.repeat(64), rowCount: 2, approvedBy: managerId },
    });
    const remapPublication = await db.balancePublication.create({
      data: {
        firmId, clientId, engagementId, importId: remapImport.id, sequence: 2, currency: 'QAR', rowCount: 2, digest: 'd'.repeat(64),
        publishedBy: preparerId, mappingApprovalId: remapMapping.id,
        rows: { create: [
          { position: 0, code: '100', name: 'Cash', fsli: 'Cash', current: '3000000', prior: '0' },
          { position: 1, code: '400', name: 'Revenue', fsli: 'Revenue', current: '-3000000', prior: '0' },
        ] },
      },
    });
    assert.equal(remapPublication.sequence, 2);
    const sourceStaleView = await (await req(base, managerHeaders)).json() as typeof currentView;
    assert.equal(sourceStaleView.summaryReviewMemorandum.state, 'STALE');
    assert.equal(sourceStaleView.summaryReviewMemorandum.current, false);
    assert.deepEqual([sourceStaleView.summaryReviewMemorandum.id, sourceStaleView.summaryReviewMemorandum.version,
      sourceStaleView.summaryReviewMemorandum.contentSha256], [srm.id, 1, srm.contentSha256]);
    const sourceStaleReasons = sourceStaleView.summaryReviewMemorandum.reasons;
    assert.ok(sourceStaleReasons.some((r) => r.code === 'MATERIALITY_STALE' && /source dataset|mapping/i.test(r.message)));
    const staleManagerSummary = await server.getManagerReviewSummary(managerId, engagementId);
    assert.equal(staleManagerSummary.summaryReviewMemorandumState, 'STALE');
    assert.ok(staleManagerSummary.blockers.some((b) => b.code === 'summary-review-memorandum-stale' && /source dataset|mapping/i.test(b.label)));
    assert.equal(sourceStaleView.partnerApproved, false);
    assert.equal(sourceStaleView.gates.find((g) => g.name === 'Summary Review Memorandum')?.status, 'STALE');
    assert.match(sourceStaleView.gates.find((g) => g.name === 'Summary Review Memorandum')?.detail ?? '', /source dataset|mapping/i);
    assert.equal(sourceStaleView.gates.find((g) => g.name === 'Workprogram Approval')?.status, 'STALE');
    assert.equal(sourceStaleView.gates.find((g) => g.name === 'Partner Review')?.status, 'STALE');
    assert.equal(sourceStaleView.deliverables.find((d) => d.kind === 'SUMMARY_REVIEW_MEMORANDUM' && d.id === srm.id)?.current, false);
    const gateAfterSourceChange = (await lifecycleGates(engagementId, managerId)).commands
      .find((c) => c.command === 'APPROVE_MANAGER_REVIEW');
    assert.equal(gateAfterSourceChange?.ready, false);
    assert.ok(gateAfterSourceChange?.unmet.some((u) => u.code === 'MATERIALITY_STALE'));

    // A later approved materiality assessment supersedes the old basis: the SRM is explicitly stale
    // rather than silently treated as current, and neither the old approval nor its SRM satisfies the gate.
    const remapInputHash = materialityInputHash({
      mappingVersionId: remapTaxonomy.id, datasetDigest: remapPublication.digest, kind: 'REVENUE',
      benchmarkAmount: Decimal6.from('3000000'), normalization: [], rawPlanningMateriality: Decimal6.from('30000'),
      planningMateriality: Decimal6.from('30000'), ratePercent: Decimal6.from('1'), performancePercent: Decimal6.from('75'),
      trivialPercent: Decimal6.from('5'),
    });
    await db.materialityAssessment.create({
      data: {
        firmId, clientId, engagementId, publicationId: remapPublication.id, taxonomyVersionId: remapTaxonomy.id,
        benchmarkKind: 'REVENUE', sourceLineCount: 1, currency: 'QAR', benchmarkAmount: '3000000.000000',
        planningMateriality: '30000.000000', tolerableError: '22500.000000', sadThreshold: '1500.000000',
        ratePercent: '1.000000', performancePercent: '75.000000', trivialPercent: '5.000000',
        calculatedAt: new Date(), rawPlanningMateriality: '30000', policyVersion: materialityPolicyVersion,
        inputHash: remapInputHash, status: 'APPROVED', calculatedBy: preparerId, approvedBy: partnerId, approvedAt: new Date(),
      },
    });
    const supersededView = await (await req(base, managerHeaders)).json() as typeof currentView;
    assert.equal(supersededView.summaryReviewMemorandum.state, 'STALE');
    assert.ok(supersededView.summaryReviewMemorandum.reasons.some((r) => r.code === 'MATERIALITY_SUPERSEDED'));
    assert.ok(supersededView.summaryReviewMemorandum.reasons.some((r) => r.code === 'WORKPROGRAM_APPROVAL_BASIS_STALE'));
    const gateAfterSupersede = (await lifecycleGates(engagementId, managerId)).commands
      .find((c) => c.command === 'APPROVE_MANAGER_REVIEW');
    assert.equal(gateAfterSupersede?.ready, false);
    assert.deepEqual(gateAfterSupersede?.unmet.map((u) => u.code),
      ['WORKPROGRAM_SUBMISSIONS_MISSING', 'SRM_NOT_COMPILED', 'CRITICAL_CONFIRMATIONS_PENDING']);
    // Prior records and reviewed procedure evidence remain intact as history.
    assert.equal(await db.summaryReviewMemorandum.count({ where: { engagementId } }), 1);
    assert.equal(await db.auditPartnerClearance.count({ where: { engagementId } }), 1);
    assert.equal(await db.auditWorkprogramProcedureEvent.count({ where: { engagementId, procedure: { procedureCode: 'WF-01-01' } } }), 2);

    // Rebuild the current basis from the new source: return for rework, resubmit and reapprove the
    // workprogram, compile SRM v2 and record clearance v2. The earlier SRM/clearance stay in history.
    assert.deepEqual(await applyLifecycleCommand(engagementId, managerId, {
      command: 'RETURN_FOR_REWORK', expectedVersion: 2, idempotencyKey: randomUUID(),
      reason: 'Accepted source dataset and mapping changed after Manager review; rebuild the completion basis',
    }), { state: 'FIELDWORK_EXECUTION', version: 3 });
    const resubmissionRes = await req(`${base}/workprogram-submission`, preparerHeaders, {
      ...programme, totalApplicableCount: wp.applicableCount, submittedProcedureCount: wp.applicableCount,
    });
    assert.equal(resubmissionRes.status, 200, await resubmissionRes.clone().text());
    assert.equal(((await resubmissionRes.json()) as { version: number }).version, 2);
    assert.deepEqual(await applyLifecycleCommand(engagementId, preparerId, {
      command: 'SUBMIT_FOR_REVIEW', expectedVersion: 3, idempotencyKey: randomUUID(),
    }), { state: 'MANAGERIAL_REVIEW', version: 4 });
    const rebuiltApprovalRes = await req(`${base}/workprogram-approval`, managerHeaders, {
      rationale: 'Rebuilt against the approved materiality for the current accepted dataset and mapping.',
    });
    assert.equal(rebuiltApprovalRes.status, 200, await rebuiltApprovalRes.clone().text());
    assert.equal(((await rebuiltApprovalRes.json()) as { version: number }).version, 2);
    const rebuiltSrmRes = await req(`${base}/srm`, managerHeaders, {
      recommendations: 'Rebuilt from the current approved materiality, workprogram and review evidence.',
    });
    assert.equal(rebuiltSrmRes.status, 200, await rebuiltSrmRes.clone().text());
    const rebuiltSrm = (await rebuiltSrmRes.json()) as { id: string; version: number; contentSha256: string };
    assert.equal(rebuiltSrm.version, 2);
    assert.notEqual(rebuiltSrm.id, srm.id);
    assert.equal((await req(`${base}/clearance`, partnerHeaders, {
      srmId: rebuiltSrm.id,
      keyRiskAreasComment: 'Revenue recognition re-reviewed against the remapped current dataset.',
      notesComment: 'Disclosures re-checked against the current accepted mapping.',
    })).status, 200);
    const rebuiltView = await (await req(base, managerHeaders)).json() as typeof currentView;
    assert.deepEqual([rebuiltView.summaryReviewMemorandum.state, rebuiltView.summaryReviewMemorandum.current], ['CURRENT', true]);
    assert.deepEqual([rebuiltView.summaryReviewMemorandum.id, rebuiltView.summaryReviewMemorandum.version], [rebuiltSrm.id, 2]);
    assert.deepEqual(rebuiltView.summaryReviewMemorandum.reasons, []);
    assert.deepEqual(rebuiltView.deliverables.filter((d) => d.kind === 'SUMMARY_REVIEW_MEMORANDUM').map((d) => [d.version, d.current]),
      [[1, false], [2, true]]);
    assert.equal(rebuiltView.partnerApproved, true);
    const rebuiltManagerSummary = await server.getManagerReviewSummary(managerId, engagementId);
    assert.equal(rebuiltManagerSummary.summaryReviewMemorandumState, 'CLEARED');
    assert.equal(await db.summaryReviewMemorandum.count({ where: { engagementId } }), 2);
    assert.equal(await db.auditPartnerClearance.count({ where: { engagementId } }), 2);

    // 6. APPROVE_MANAGER_REVIEW now succeeds -> PARTNER_APPROVAL
    const afterMgr = await applyLifecycleCommand(engagementId, managerId, {
      command: 'APPROVE_MANAGER_REVIEW',
      expectedVersion: 4,
      idempotencyKey: randomUUID(),
    });
    assert.deepEqual(afterMgr, { state: 'PARTNER_APPROVAL', version: 5 });

    // 7. Partner records audit opinion using exact UI payload from completion.ts
    const opinionRes = await req(`${base}/opinion`, partnerHeaders, {
      opinionType: 'UNMODIFIED',
      focusArea: null,
      basis: null,
    });
    assert.equal(opinionRes.status, 200, await opinionRes.clone().text());
    let opinion = (await opinionRes.json()) as { id: string; reportDigest: string };
    // An opinion can be recorded before a report is approved and before a freeze is ever scheduled.
    const unsignedWorkspace = await req(base, partnerHeaders);
    assert.equal(unsignedWorkspace.status, 200, await unsignedWorkspace.clone().text());
    const unsignedRead = await unsignedWorkspace.json() as { opinion: { id: string }; freeze: unknown };
    assert.equal(unsignedRead.opinion.id, opinion.id);
    assert.equal(unsignedRead.freeze, null);

    // 8. EQR basis + independence + idempotency + concurrency checks
    const basisRes = await req(`${base}/eqr-review-basis`, eqrHeaders);
    assert.equal(basisRes.status, 200, await basisRes.clone().text());
    let basis = (await basisRes.json()) as {
      caseRevision: number;
      factsDigest: string;
      reportDeliverableId: string | null;
      reportSha256: string | null;
    };
    assert.equal(basis.caseRevision, 0);
    assert.equal(basis.reportDeliverableId, opinion.id);
    assert.equal(basis.reportSha256, opinion.reportDigest);

    // Partner cannot perform EQR (self-review)
    const partnerEqr = await req(`${base}/eqr-decision`, partnerHeaders, {
      status: 'CONCURRED',
      notes: 'Partner trying to concur on own file',
      findingsDiscussed: true,
      requestKey: randomUUID(),
      expectedCaseRevision: basis.caseRevision,
      expectedFactsDigest: basis.factsDigest,
      expectedReportDeliverableId: basis.reportDeliverableId,
      expectedReportSha256: basis.reportSha256,
    });
    assert.equal(partnerEqr.status, 409);
    assert.equal((await partnerEqr.json()).code, 'EQR_INDEPENDENCE_REQUIRED');

    // Manager cannot perform EQR (compiled SRM / approved workprogram)
    const mgrEqr = await req(`${base}/eqr-decision`, managerHeaders, {
      status: 'CONCURRED',
      notes: 'Manager trying EQR',
      findingsDiscussed: true,
      requestKey: randomUUID(),
      expectedCaseRevision: basis.caseRevision,
      expectedFactsDigest: basis.factsDigest,
      expectedReportDeliverableId: basis.reportDeliverableId,
      expectedReportSha256: basis.reportSha256,
    });
    assert.equal(mgrEqr.status, 409);
    assert.equal((await mgrEqr.json()).code, 'EQR_INDEPENDENCE_REQUIRED');

    const completionEqrState = async (state: string, detail: RegExp) => {
      const response = await req(base, eqrHeaders);
      assert.equal(response.status, 200, await response.clone().text());
      const completion = (await response.json()) as { eqrStatus: string; eqrStatusDetail: string;
        gates: Array<{ name: string; status: string; detail: string | null; tone: string; date: string | null }> };
      const gate = completion.gates.find(item => item.name === 'Engagement Quality Review');
      assert.equal(completion.eqrStatus, state);
      assert.equal(gate?.status, state);
      assert.match(completion.eqrStatusDetail, detail);
      assert.equal(gate?.detail, completion.eqrStatusDetail);
      assert.equal(gate?.tone === 'positive', state === 'CONCURRED');
      assert.equal(Boolean(gate?.date), state === 'CONCURRED');
    };
    await completionEqrState('NOT_ASSIGNED', /Record whether an engagement quality review is required/);

    // AC-10: an EQR decision needs the quality partner's applicability decision naming an eligible reviewer.
    const eqrBody = (status: string, findingsDiscussed: boolean) => ({
      status,
      notes: 'Independent EQR review in progress.',
      findingsDiscussed,
      requestKey: randomUUID(),
      expectedCaseRevision: basis.caseRevision,
      expectedFactsDigest: basis.factsDigest,
      expectedReportDeliverableId: basis.reportDeliverableId,
      expectedReportSha256: basis.reportSha256,
    });
    const noApplicability = await req(`${base}/eqr-decision`, eqrHeaders, eqrBody('IN_PROGRESS', false));
    assert.equal(noApplicability.status, 409);
    assert.equal((await noApplicability.json()).code, 'EQR_APPLICABILITY_MISSING');
    const initialApplicabilityRationale = 'Public-interest entity under firm EQR policy criteria.';
    const applicabilityBody = (reviewerUserId: string | null, expectedVersion = 0) => ({
      required: reviewerUserId !== null,
      criteria: reviewerUserId === null ? [] : ['PUBLIC_INTEREST_CLIENT'],
      rationale: initialApplicabilityRationale,
      reviewerUserId,
      reviewerBasis: reviewerUserId === null ? null : 'FIRM_PARTNER',
      requestKey: randomUUID(),
      expectedVersion,
    });
    const reviewerSetsOwn = await req(`${base}/eqr-applicability`, eqrHeaders, applicabilityBody(eqrId));
    assert.equal(reviewerSetsOwn.status, 403);
    // R23-D09: the engagement Partner no longer decides; the quality partner does, after classifying the client.
    const partnerDecides = await req(`${base}/eqr-applicability`, partnerHeaders, applicabilityBody(eqrId));
    assert.equal(partnerDecides.status, 403);
    assert.match((await partnerDecides.json() as { message: string }).message, /Only the quality partner/);
    const unclassified = await req(`${base}/eqr-applicability`, qualityHeaders, applicabilityBody(eqrId));
    assert.deepEqual([unclassified.status, (await unclassified.json() as { code: string }).code], [409, 'PUBLIC_INTEREST_UNCLASSIFIED']);
    const marked = await req(`/api/ui/quality-reviews/clients/${clientId}/public-interest`, qualityHeaders, { publicInterest: true, category: 'BANK',
      rationale: 'Licensed bank under firm EQR policy.', requestKey: randomUUID(), expectedVersion: 0 });
    assert.equal(marked.status, 200, await marked.clone().text());
    const ineligible = await req(`${base}/eqr-applicability`, qualityHeaders, applicabilityBody(managerId));
    assert.equal(ineligible.status, 409);
    const ineligibleBody = (await ineligible.json()) as { code: string; message: string };
    assert.equal(ineligibleBody.code, 'EQR_REVIEWER_INELIGIBLE');
    assert.match(ineligibleBody.message, /approved the workprogram as Manager reviewer/);
    const partnerCompletion = await req(base, partnerHeaders);
    assert.equal(partnerCompletion.status, 200, await partnerCompletion.clone().text());
    assert.equal((await partnerCompletion.json()).canRecordEqrApplicability, false);
    // The quality partner is not on the engagement, so they work from the decision, not the audit file.
    assert.equal((await req(base, qualityHeaders)).status, 403);
    const partnerOptions = await req(`${base}/eqr-applicability`, qualityHeaders);
    assert.equal(partnerOptions.status, 200, await partnerOptions.clone().text());
    const edit = await partnerOptions.json() as { current: unknown; canRecord: boolean; reviewersAvailable: boolean; reviewers: Array<{ userId: string; name: string }> };
    assert.deepEqual([edit.current, edit.canRecord, edit.reviewersAvailable], [null, true, true]);
    assert.ok(edit.reviewers.some((option) => option.userId === eqrId && option.name.trim()));
    assert.ok(!edit.reviewers.some((option) => (option.userId === managerId || option.userId === partnerId)));
    const reviewerCompletion = await req(base, eqrHeaders);
    assert.equal(reviewerCompletion.status, 200, await reviewerCompletion.clone().text());
    assert.equal((await reviewerCompletion.json()).canRecordEqrApplicability, false);
    const required = await req(`${base}/eqr-applicability`, qualityHeaders, applicabilityBody(eqrId));
    assert.equal(required.status, 200, await required.clone().text());
    assert.equal(((await required.json()) as { version: number }).version, 1);
    const firstRevisionBasis = await req(`${base}/eqr-review-basis`, eqrHeaders);
    assert.equal(firstRevisionBasis.status, 200, await firstRevisionBasis.clone().text());
    basis = await firstRevisionBasis.json() as typeof basis;
    const staleApplicability = await req(`${base}/eqr-applicability`, qualityHeaders, applicabilityBody(null));
    assert.equal(staleApplicability.status, 409);
    assert.equal((await staleApplicability.json()).code, 'EQR_APPLICABILITY_STALE');
    const applicabilityView = await req(`${base}/eqr-applicability`, eqrHeaders);
    assert.equal(applicabilityView.status, 200);
    const view = (await applicabilityView.json()) as { current: { version: number; reviewerUserId: string; required: boolean }; canRecord: boolean; reviewersAvailable: boolean; reviewers: unknown[]; signingGate: { ready: boolean; code: string } };
    assert.deepEqual([view.current.version, view.current.required, view.current.reviewerUserId], [1, true, eqrId]);
    assert.deepEqual([view.canRecord, view.reviewersAvailable, view.reviewers], [false, false, []]);
    assert.deepEqual([view.signingGate.ready, view.signingGate.code], [false, 'EQR_INCOMPLETE']);
    const rereviewRationale = 'Revision two records the same quality review requirement after the quality partner reviewed the current policy.';
    const revised = await req(`${base}/eqr-applicability`, qualityHeaders, { ...applicabilityBody(eqrId, 1), rationale: rereviewRationale });
    assert.equal(revised.status, 200, await revised.clone().text());
    const retainedApplicability = await req(`${base}/eqr-applicability`, eqrHeaders);
    assert.equal(retainedApplicability.status, 200, await retainedApplicability.clone().text());
    const revisionHistory = await retainedApplicability.json() as { current: { id: string; version: number };
      history: Array<{ id: string; version: number; rationale: string; reviewerUserId: string }> };
    assert.deepEqual(revisionHistory.history.map((r) => [r.version, r.rationale, r.reviewerUserId]),
      [[2, rereviewRationale, eqrId], [1, initialApplicabilityRationale, eqrId]]);
    assert.equal(revisionHistory.current.id, revisionHistory.history[0]?.id);
    assert.equal(revisionHistory.current.version, 2);
    assert.notEqual(revisionHistory.history[0]?.id, revisionHistory.history[1]?.id);
    const previousReviewBasis = basis;
    const staleReview = await req(`${base}/eqr-decision`, eqrHeaders, eqrBody('IN_PROGRESS', false));
    assert.equal(staleReview.status, 409);
    assert.equal((await staleReview.json()).code, 'EQR_BASIS_CHANGED');
    const currentRevisionBasis = await req(`${base}/eqr-review-basis`, eqrHeaders);
    assert.equal(currentRevisionBasis.status, 200, await currentRevisionBasis.clone().text());
    basis = await currentRevisionBasis.json() as typeof basis;
    assert.equal(basis.caseRevision, previousReviewBasis.caseRevision);
    assert.equal(basis.reportDeliverableId, previousReviewBasis.reportDeliverableId);
    assert.equal(basis.reportSha256, previousReviewBasis.reportSha256);
    assert.notEqual(basis.factsDigest, previousReviewBasis.factsDigest);
    await completionEqrState('REVIEW_PENDING', /has no decision from the assigned reviewer/);
    await assert.rejects(
      approveReportSignature(partnerId, engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, requestKey: randomUUID() }),
      /EQR_INCOMPLETE: The required engagement quality review has no decision from the assigned reviewer/,
    );

    // Independent EQR reviewer cannot CONCUR without findingsDiscussed=true
    const unDiscussEqr = await req(`${base}/eqr-decision`, eqrHeaders, {
      status: 'CONCURRED',
      notes: 'Not discussed yet',
      findingsDiscussed: false,
      requestKey: randomUUID(),
      expectedCaseRevision: basis.caseRevision,
      expectedFactsDigest: basis.factsDigest,
      expectedReportDeliverableId: basis.reportDeliverableId,
      expectedReportSha256: basis.reportSha256,
    });
    assert.equal(unDiscussEqr.status, 409);

    // AC-10: requested changes keep signing blocked.
    const changes = await req(`${base}/eqr-decision`, eqrHeaders, { ...eqrBody('CHANGES_REQUESTED', true), notes: 'Expand the going concern disclosure.' });
    assert.equal(changes.status, 200, await changes.clone().text());
    await completionEqrState('REVIEW_PENDING', /CHANGES_REQUESTED/);
    await assert.rejects(
      approveReportSignature(partnerId, engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, requestKey: randomUUID() }),
      /EQR_INCOMPLETE: The required engagement quality review is CHANGES_REQUESTED/,
    );
    const reviewedBasis = (await (await req(`${base}/eqr-review-basis`, eqrHeaders)).json()) as typeof basis;
    assert.equal(reviewedBasis.caseRevision, 1);

    const eqrKey = randomUUID();
    const eqrRes = await req(`${base}/eqr-decision`, eqrHeaders, {
      status: 'CONCURRED',
      notes: 'Independent EQR review completed and discussed with Engagement Partner.',
      findingsDiscussed: true,
      requestKey: eqrKey,
      expectedCaseRevision: reviewedBasis.caseRevision,
      expectedFactsDigest: reviewedBasis.factsDigest,
      expectedReportDeliverableId: reviewedBasis.reportDeliverableId,
      expectedReportSha256: reviewedBasis.reportSha256,
    });
    assert.equal(eqrRes.status, 200, await eqrRes.clone().text());
    const eqrDecisionId = ((await eqrRes.json()) as { value: string }).value;
    assert.match(eqrDecisionId, /^[0-9a-f-]{36}$/);
    const recorded = await db.auditEvent.findFirstOrThrow({
      where: { engagementId, action: 'AUDIT_EQR_DECISION_RECORDED', payload: { path: ['decisionId'], equals: eqrDecisionId } },
      select: { payload: true },
    });
    assert.equal((recorded.payload as { applicabilityId: string }).applicabilityId, revisionHistory.current.id);
    await completionEqrState('CONCURRED', /concurrence covers the current report/);

    // Exact replay is idempotent
    const eqrReplay = await req(`${base}/eqr-decision`, eqrHeaders, {
      status: 'CONCURRED',
      notes: 'Independent EQR review completed and discussed with Engagement Partner.',
      findingsDiscussed: true,
      requestKey: eqrKey,
      expectedCaseRevision: reviewedBasis.caseRevision,
      expectedFactsDigest: reviewedBasis.factsDigest,
      expectedReportDeliverableId: reviewedBasis.reportDeliverableId,
      expectedReportSha256: reviewedBasis.reportSha256,
    });
    assert.equal(eqrReplay.status, 200);
    assert.equal(((await eqrReplay.json()) as { value: string }).value, eqrDecisionId);

    // Stale expectedCaseRevision is rejected
    const staleEqr = await req(`${base}/eqr-decision`, eqrHeaders, {
      status: 'IN_PROGRESS',
      notes: 'Stale revision retry',
      findingsDiscussed: false,
      requestKey: randomUUID(),
      expectedCaseRevision: basis.caseRevision,
      expectedFactsDigest: basis.factsDigest,
      expectedReportDeliverableId: basis.reportDeliverableId,
      expectedReportSha256: basis.reportSha256,
    });
    assert.equal(staleEqr.status, 409);
    assert.equal((await staleEqr.json()).code, 'EQR_BASIS_CHANGED');

    // 9. Continue full lifecycle through AUTHORIZE_FINAL_REPORT -> RELEASE_FINAL_PACKAGE -> LOCK_ARCHIVE
    const uploadPng = async (path: string, bytes: Buffer) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'specimen.png');
      const res = await req(path, partnerHeaders, form);
      assert.equal(res.status, 200, await res.clone().text());
      return (await res.json()) as { value: string };
    };
    await uploadPng('/api/ui/signatures', png(220, 64));
    await uploadPng('/api/ui/firm-seal', png(120, 120));

    // AC-10: the concurrence binds the exact report; a re-issued opinion needs a fresh concurrence.
    const reissuedRes = await req(`${base}/opinion`, partnerHeaders, {
      opinionType: 'UNMODIFIED',
      focusArea: null,
      basis: 'Unmodified opinion re-issued after the going concern disclosure was expanded.',
    });
    assert.equal(reissuedRes.status, 200, await reissuedRes.clone().text());
    const reissued = (await reissuedRes.json()) as { id: string; reportDigest: string };
    assert.notEqual(reissued.reportDigest, opinion.reportDigest);
    opinion = reissued;
    await completionEqrState('RECORDED_CONCURRENCE_NOT_CURRENT', /different report version/);
    await assert.rejects(
      approveReportSignature(partnerId, engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, requestKey: randomUUID() }),
      /EQR_INCOMPLETE: The quality reviewer concurred with a different report version/,
    );
    const reissuedBasis = (await (await req(`${base}/eqr-review-basis`, eqrHeaders)).json()) as typeof basis;
    assert.equal(reissuedBasis.reportSha256, opinion.reportDigest);
    const reconcur = await req(`${base}/eqr-decision`, eqrHeaders, {
      status: 'CONCURRED',
      notes: 'Re-issued report reviewed; concurrence renewed.',
      findingsDiscussed: true,
      requestKey: randomUUID(),
      expectedCaseRevision: reissuedBasis.caseRevision,
      expectedFactsDigest: reissuedBasis.factsDigest,
      expectedReportDeliverableId: reissuedBasis.reportDeliverableId,
      expectedReportSha256: reissuedBasis.reportSha256,
    });
    assert.equal(reconcur.status, 200, await reconcur.clone().text());
    await completionEqrState('CONCURRED', /concurrence covers the current report/);

    // R23-D02 / R23-D09: the report is dated no earlier than the quality review and no later than signing, in Doha.
    const dohaDay = (offset: number) => new Date(Date.now() + 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
    const signPath = `/api/ui/deliverables/${opinion.id}/sign`;
    for (const [reportDate, message] of [[dohaDay(-1), /before the engagement quality review was completed/], [dohaDay(1), /later than the signing day in Doha/]] as const) {
      const refused = await req(signPath, partnerHeaders, { reportDate });
      assert.equal(refused.status, 409);
      const { message: reason } = await refused.json() as { message: string };
      assert.match(reason, /^REPORT_DATE_INVALID: /);
      assert.match(reason, message);
    }
    assert.equal((await req(signPath, partnerHeaders, { reportDate: '2026-02-30' })).status, 400);
    assert.equal((await req(signPath, partnerHeaders, { reportDate: dohaDay(0), other: true })).status, 400);
    assert.equal(await db.auditReportSignatureApproval.count({ where: { engagementId } }), 0);
    const signatureApproval = await approveReportSignature(partnerId, engagementId, {
      opinionRecordId: opinion.id,
      expectedReportSha256: opinion.reportDigest,
      requestKey: randomUUID(),
    });
    const dated = await db.auditReportSignatureApproval.findUniqueOrThrow({ where: { id: signatureApproval.id } });
    assert.equal(dated.reportDate?.toISOString().slice(0, 10), new Date(dated.approvedAt.getTime() + 3 * 3_600_000).toISOString().slice(0, 10));
    const printed = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(dated.reportDate!);
    assert.ok(Buffer.from(dated.signedReportBytes).includes(`Report date: ${printed}`));
    const undated = await db.auditOpinionRecord.findUniqueOrThrow({ where: { id: opinion.id } });
    assert.ok(!Buffer.from(undated.reportBytes).includes('Report date:'));
    // AC-24: amending a reviewed procedure after manager approval and SRM reopens signing eligibility
    // for that procedure only; earlier revisions remain and an independent re-review restores it.
    await server.submitProcedureWork(preparerId, engagementId, 'WF-02-03', {
      workPerformed: 'Amended the reconciliation for a late-identified uncleared deposit',
      evidenceReferences: ['WP-WF-02-03', 'BANK-REC-QNB-2026-R2'],
      conclusion: 'Reconciliation agreed after amendment',
    });
    // AC-24: the completion read view names the amended procedure and marks the compiled SRM record
    // STALE instead of merely absent, while both SRM versions and all approved history remain.
    const amendedView = await (await req(base, managerHeaders)).json() as typeof currentView;
    assert.deepEqual([amendedView.summaryReviewMemorandum.state, amendedView.summaryReviewMemorandum.current], ['STALE', false]);
    assert.deepEqual([amendedView.summaryReviewMemorandum.id, amendedView.summaryReviewMemorandum.version,
      amendedView.summaryReviewMemorandum.contentSha256], [rebuiltSrm.id, 2, rebuiltSrm.contentSha256]);
    assert.ok(amendedView.summaryReviewMemorandum.reasons.some((r) =>
      r.code === 'WORKPROGRAM_REVIEW_INCOMPLETE' && r.message.includes('WF-02-03')));
    assert.equal(amendedView.partnerApproved, false);
    assert.equal((await server.getManagerReviewSummary(managerId, engagementId)).summaryReviewMemorandumState, 'STALE');
    assert.equal(amendedView.gates.find((g) => g.name === 'Summary Review Memorandum')?.status, 'STALE');
    assert.match(amendedView.gates.find((g) => g.name === 'Summary Review Memorandum')?.detail ?? '', /WF-02-03/);
    assert.equal(amendedView.gates.find((g) => g.name === 'Workprogram Approval')?.status, 'STALE');
    assert.equal(amendedView.gates.find((g) => g.name === 'Partner Review')?.status, 'STALE');
    assert.equal(amendedView.deliverables.find((d) => d.id === rebuiltSrm.id)?.current, false);
    assert.deepEqual(amendedView.deliverables.filter((d) => d.kind === 'SUMMARY_REVIEW_MEMORANDUM').map((d) => [d.version, d.current]),
      [[1, false], [2, false]]);
    assert.equal(await db.summaryReviewMemorandum.count({ where: { engagementId } }), 2);
    assert.equal(await db.auditPartnerClearance.count({ where: { engagementId } }), 2);
    assert.equal(await db.auditWorkprogramProcedureEvent.count({ where: { engagementId, procedure: { procedureCode: 'WF-01-01' } } }), 2);
    const reopened = (await lifecycleGates(engagementId, partnerId)).commands
      .find((c) => c.command === 'AUTHORIZE_FINAL_REPORT')?.unmet.find((u) => u.code === 'WORKPROGRAM_PRE_SIGNING_REVIEW_INCOMPLETE');
    assert.match(reopened?.message ?? '', /^43 applicable procedures are not yet independently reviewed: WF-02-03, /);
    assert.equal((await lifecycleGates(engagementId, partnerId)).commands.find((c) => c.command === 'AUTHORIZE_FINAL_REPORT')?.ready, false);
    await server.reviewProcedureWork(managerId, engagementId, 'WF-02-03', { decision: 'ACCEPT', rationale: 'Re-reviewed the amended reconciliation' });
    assert.deepEqual(
      (await db.auditWorkprogramProcedureEvent.findMany({
        where: { engagementId, procedure: { procedureCode: 'WF-02-03' } }, orderBy: { revision: 'asc' }, select: { eventKind: true },
      })).map((e) => e.eventKind),
      ['SUBMIT_WORK', 'SET_APPLICABILITY', 'SET_APPLICABILITY', 'SUBMIT_WORK', 'REVIEW_ACCEPT',
        'SET_APPLICABILITY', 'SET_APPLICABILITY', 'SUBMIT_WORK', 'REVIEW_ACCEPT', 'SUBMIT_WORK', 'REVIEW_ACCEPT'],
    );
    // An independent re-review restores the SRM and Partner clearance to current without deleting history.
    const restoredView = await (await req(base, managerHeaders)).json() as typeof currentView;
    assert.deepEqual([restoredView.summaryReviewMemorandum.state, restoredView.summaryReviewMemorandum.current], ['CURRENT', true]);
    assert.deepEqual(restoredView.summaryReviewMemorandum.reasons, []);
    assert.equal(restoredView.partnerApproved, true);

    // Report signing waits for the 42 pre-signing review procedures.
    assert.ok(
      (await lifecycleGates(engagementId, partnerId)).commands
        .find((c) => c.command === 'AUTHORIZE_FINAL_REPORT')?.unmet.some((u) => u.code === 'WORKPROGRAM_PRE_SIGNING_REVIEW_INCOMPLETE'),
    );
    await driveWorkprogram(server, {
      engagementId, preparerId, reviewerId: managerId, from: 'PRE_SIGNING_REVIEW', through: 'PRE_SIGNING_REVIEW',
    });
    // The last pre-signing procedure review restores the current SRM against the Manager handoff summary.
    assert.equal((await server.getManagerReviewSummary(managerId, engagementId)).summaryReviewMemorandumState, 'CLEARED');
    assert.deepEqual(
      await applyLifecycleCommand(engagementId, partnerId, { command: 'AUTHORIZE_FINAL_REPORT', expectedVersion: 5, idempotencyKey: randomUUID() }),
      { state: 'DELIVERABLE_RELEASE', version: 6 },
    );

    // Seed verified LOR + FINAL_50 invoice
    const portalUserId = randomUUID();
    const portalMembershipId = randomUUID();
    const firstSignInId = randomUUID();
    const portalSessionId = randomUUID();
    const oldPortalSessionId = randomUUID();
    const acceptanceDecisionId = confAcceptanceId;
    const activationId = confActivationId;
    const repPolicyId = randomUUID();
    const mandateId = randomUUID();
    const draftId = randomUUID();
    const disclosureId = randomUUID();
    const ackId = randomUUID();
    const certId = randomUUID();
    const certReviewId = randomUUID();
    const staffChangeId = randomUUID();
    const scanPolicyId = randomUUID();
    const scanId = randomUUID();
    const scanVerificationId = randomUUID();

    await db.$transaction(async (tx) => {
      await tx.portalUser.create({
        data: { id: portalUserId, email: 'client@completion.test', passwordHash: 'synthetic-hash', mustChangePassword: false, active: true },
      });
      await tx.portalMembership.create({
        data: { id: portalMembershipId, portalUserId, firmId, clientId, engagementId, version: 1, advanceClearedAt: pastGrant },
      });
      await tx.portalSession.createMany({
        data: [
          { id: oldPortalSessionId, portalUserId, tokenHash: sha256('old-sess'), csrfHash: sha256('old-csrf'), mustChangePassword: true, revokedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) },
          { id: portalSessionId, portalUserId, tokenHash: sha256('new-sess'), csrfHash: sha256('new-csrf'), mustChangePassword: false, expiresAt: new Date(Date.now() + 3_600_000) },
        ],
      });
      await tx.nativePortalPasswordRotation.create({ data: { portalUserId, oldSessionId: oldPortalSessionId, newSessionId: portalSessionId } });
      await tx.portalFirstSignInReceipt.create({ data: { id: firstSignInId, firmId, clientId, engagementId, portalUserId, membershipId: portalMembershipId, termsVersion: 'v1' } });
      await tx.nativePortalTermsConsent.create({ data: { receiptId: firstSignInId, portalUserId, portalSessionId, membershipVersion: 1, termsDigest: '1'.repeat(64) } });
    });

    const proposalId = randomUUID();
    const proposalTokenId = randomUUID();
    const presentedSnapshot = { revision: 1, service: 'FinancialStatementAudit', periodStart: '2026-01-01', periodEnd: '2026-12-31', totalAmount: '50000.00', currency: 'QAR' };
    const termsDigest = sha256(JSON.stringify(presentedSnapshot));
    await db.commercialProposal.create({
      data: {
        id: proposalId, firmId, clientId, engagementId, service: 'FinancialStatementAudit',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), totalAmount: '50000.00', currency: 'QAR', status: 'ACCEPTED', revision: 1,
        presentedSnapshot, clientResponse: { acceptedByPortalUserId: portalUserId, tokenId: proposalTokenId, acceptedAt: pastGrant.toISOString(), revision: 1, termsDigest },
        createdBy: partnerId,
      },
    });
    await db.portalCredentialToken.create({
      data: {
        id: proposalTokenId, portalUserId, portalMembershipId, tokenHash: sha256('prop-tok'), purpose: 'PROPOSAL_ACCEPTANCE',
        expiresAt: new Date(Date.now() + 86400_000), consumedAt: pastGrant, proposalId, proposalRevision: 1, termsDigest,
      },
    });
    await db.engagementLetterRecord.create({
      data: { firmId, clientId, engagementId, proposalId, letterText: 'ISA 210 engagement letter', issuedBy: partnerId },
    });
    await db.practiceAccount.createMany({
      data: [
        { firmId, code: '100', name: 'Cash', kind: 'ASSET' },
        { firmId, code: '120', name: 'Receivables', kind: 'ASSET' },
        { firmId, code: '200', name: 'Deferred revenue', kind: 'LIABILITY' },
      ],
    });
    await db.practicePeriod.create({ data: { firmId, startsOn: new Date('2000-01-01T00:00:00.000Z'), endsOn: new Date('2100-12-31T00:00:00.000Z') } });
    await approveFirmPostingPolicy(billingId, engagementId, { policyVersion: 'TEST-COMPLETION-V1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID() });
    await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'ADVANCE_50', dueOn: '2026-12-31' });
    await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'FINAL_50', dueOn: '2027-01-15' });

    // ClientAcceptanceDecision and EngagementActivation were already created in the [AC-23] block above.
    const templateText = 'Management representation letter template for synthetic audit engagement completion gate verification test.';
    const templateSha256 = sha256(templateText);
    const draftContent = Buffer.alloc(240, 0x42);
    const draftSha256 = sha256(draftContent);
    const scanPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nSigned\n%%EOF\n', 'utf8');
    const scanSha256 = sha256(scanPdf);
    await db.nativeRepresentationPolicy.create({
      data: {
        id: repPolicyId, firmId, clientId, engagementId, activationId, templateText, templateSha256, templateVersion: 'LOCAL-REPRESENTATION-V1',
        approvalReference: 'REP-POLICY-001', approvalEvidenceSha256: '2'.repeat(64), authoredByUserId: managerId, approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3600_000), validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationMandate.create({
      data: {
        id: mandateId, firmId, clientId, engagementId, policyId: repPolicyId, membershipId: portalMembershipId, membershipVersion: 1,
        portalUserId, termsReceiptId: firstSignInId, termsDigest: '1'.repeat(64), authorityReference: 'BOARD-MANDATE-001', authorityEvidenceSha256: '3'.repeat(64),
        approvedByUserId: partnerId, validFrom: new Date(Date.now() - 3600_000), validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationDraft.create({
      data: {
        id: draftId, firmId, clientId, engagementId, policyId: repPolicyId, activationId, version: 1, artifactDate: new Date('2026-12-18'),
        templateSha256, sourceDigest: '4'.repeat(64), sourceModel: { synthetic: true }, artifactSha256: draftSha256, content: draftContent,
        fileName: `representation-letter-${draftId}-v1.docx`, actorUserId: managerId, actorSessionId: randomUUID(), actorEpoch: BigInt(1), requestId: draftId,
        reviewBasis: '5'.repeat(64), requestHash: '6'.repeat(64), receipt: { draftId }, createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationDisclosure.create({
      data: {
        id: disclosureId, firmId, clientId, engagementId, draftId, mandateId, membershipId: portalMembershipId, membershipVersion: 1,
        portalUserId, termsReceiptId: firstSignInId, artifactSha256: draftSha256, sourceDigest: '4'.repeat(64),
        actorUserId: managerId, actorSessionId: randomUUID(), actorEpoch: BigInt(1), requestId: disclosureId,
        reviewBasis: '7'.repeat(64), requestHash: '8'.repeat(64), receipt: { disclosureId }, createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationAcknowledgement.create({
      data: { id: ackId, firmId, clientId, engagementId, reviewId: disclosureId, portalUserId, portalSessionId, artifactSha256: draftSha256, reviewed: true, createdAt: pastGrant },
    });
    await db.staffCertification.create({
      data: { id: certId, firmId, userId: partnerId, name: 'CPA License', issuer: 'QFCRA', recordedAt: pastGrant, recordedByUserId: managerId },
    });
    await db.staffCertificationReview.create({
      data: {
        id: certReviewId, firmId, certificationId: certId, revision: BigInt(1), requestId: randomUUID(), requestDigest: '9'.repeat(64),
        subjectUserId: partnerId, sourceName: 'CPA License', sourceIssuer: 'QFCRA', sourceRecordedAt: pastGrant, sourceRecordedByUserId: managerId,
        sourceDigest: 'a'.repeat(64), decision: 'VERIFIED', reviewedByUserId: adminId, reviewedAt: pastGrant, evidenceReference: 'CERT-1', reason: 'Verified',
      },
    });
    await db.engagementStaffingChange.create({
      data: {
        id: staffChangeId, firmId, engagementId, assignmentId: partnerAssignmentId, targetUserId: partnerId, actorId: managerId,
        actorGeneration: '1', requestId: randomUUID(), action: 'ASSIGN', requestHash: 'b'.repeat(64), reviewBasis: 'c'.repeat(64), previewJson: '{}', createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationScanPolicy.create({
      data: {
        id: scanPolicyId, firmId, clientId, engagementId, representationPolicyId: repPolicyId, mandateId, assignmentId: partnerAssignmentId,
        assignmentReceiptId: staffChangeId, certificationId: certId, certificationReviewId: certReviewId, certificationSourceDigest: 'a'.repeat(64),
        authorizedSignatory: 'Authorized Client Signatory', signatoryAuthorityDigest: '3'.repeat(64), approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3600_000), validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationScan.create({
      data: {
        id: scanId, firmId, clientId, engagementId, policyId: scanPolicyId, deliverableId: draftId, reviewId: disclosureId,
        acknowledgementId: ackId, mandateId, membershipId: portalMembershipId, membershipVersion: 1, consentReceiptId: firstSignInId,
        actorPortalUserId: portalUserId, actorPortalSessionId: portalSessionId, letterSha256: draftSha256, sourceDigest: '4'.repeat(64),
        scanSha256, signatory: 'Authorized Client Signatory', content: scanPdf, uploadedAt: pastGrant,
      },
    });
    await db.nativeRepresentationScanVerification.create({
      data: {
        id: scanVerificationId, firmId, clientId, engagementId, scanId, policyId: scanPolicyId, assignmentId: partnerAssignmentId,
        assignmentReceiptId: staffChangeId, certificationId: certId, certificationReviewId: certReviewId, actorUserId: partnerId,
        actorSessionId: randomUUID(), actorEpoch: BigInt(0), letterSha256: draftSha256, scanSha256, signatoryAuthorityDigest: '3'.repeat(64),
        reason: 'Verified LOR scan', reviewed: true, verifiedAt: new Date(), receipt: { verificationId: scanVerificationId },
      },
    });

    await issueAuditRelease(partnerId, engagementId, {
      signatureApprovalId: signatureApproval.id,
      expectedSignedReportSha256: signatureApproval.signedReportSha256,
      requestKey: randomUUID(),
    });
    // Release waits for the post-signing procedure to be reviewed.
    assert.ok(
      (await lifecycleGates(engagementId, partnerId)).commands
        .find((c) => c.command === 'RELEASE_FINAL_PACKAGE')?.unmet.some((u) => u.code === 'WORKPROGRAM_NOT_ACCOUNTED'),
    );
    await driveWorkprogram(server, {
      engagementId, preparerId, reviewerId: managerId, from: 'POST_SIGNING_BEFORE_RELEASE', through: 'POST_SIGNING_BEFORE_RELEASE',
    });
    assert.deepEqual(
      await applyLifecycleCommand(engagementId, partnerId, { command: 'RELEASE_FINAL_PACKAGE', expectedVersion: 6, idempotencyKey: randomUUID() }),
      { state: 'COMPLIANCE_COUNTDOWN', version: 7 },
    );
    assert.deepEqual(
      await applyLifecycleCommand(engagementId, partnerId, {
        command: 'LOCK_ARCHIVE',
        expectedVersion: 7,
        idempotencyKey: randomUUID(),
        reason: 'Partner early compliance lock after complete file assembly',
      }),
      { state: 'ARCHIVED_READ_ONLY', version: 8 },
    );

    // Procedure records are frozen after final release.
    await assert.rejects(
      server.submitProcedureWork(preparerId, engagementId, 'WF-01-01', {
        workPerformed: 'Late change after release', evidenceReferences: ['WP-LATE'], conclusion: 'Changed',
      }),
      /read-only after final release/,
    );

    // 10. Append-only DB immutability triggers on all 5 new completion tables
    await assert.rejects(
      db.$executeRaw`UPDATE "AuditWorkprogramSubmission" SET "programCode" = 'TAMPERED' WHERE id = ${fullSubmission.id}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "AuditWorkprogramApproval" WHERE id = ${mgrApproval.id}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`UPDATE "SummaryReviewMemorandum" SET recommendations = 'TAMPERED' WHERE id = ${srm.id}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "AuditPartnerClearance" WHERE id = ${clearance.id}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`UPDATE "AuditEqrDecision" SET status = 'CHANGES_REQUESTED' WHERE id = ${eqrDecisionId}::uuid`,
      /append-only/,
    );
  } finally {
    await disconnect?.();
    await app?.close();
    await container.stop();
  }
});

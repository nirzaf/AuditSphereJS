import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { seedManagementEvidence } from './management-evidence.js';
import { ArchiveRecoveryPostgreSql, ArchiveRestoreTarget, backupReviewedArchive, recoverFrozenArchive, stopRecoveredArchive, verifyArchiveAlert } from './archive-pitr.js';
import { driveWorkprogram } from '../../../tests/integration/workprogram.js';
import { recordEqrApplicability } from '../../../tests/integration/eqr.js';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

function png(width: number, height: number, shade = 0x5a): Buffer {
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

test('[AC-25] [AC-35] [AC-48] [AC-49] audit opinion, D08 signature approval, release, records archive build/review/export and isolated restore', { timeout: 240_000 }, async () => {
  const container = await new ArchiveRecoveryPostgreSql()
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .withCommand(['postgres', '-c', 'archive_mode=on', '-c', 'archive_command=test ! -f /tmp/dr/interrupt && mkdir -p /tmp/wal && cp %p /tmp/wal/%f'])
    .start();
  let target: Awaited<ReturnType<ArchiveRestoreTarget['start']>> | undefined;
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  const tempDirs: string[] = [];

  try {
    const uri = container.getConnectionUri();
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      SERVICE_NAME: 'integration',
      DATABASE_URL: uri,
      MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true',
      DEV_AUTH_TOKEN: 'release-archive-token',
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
      recordAuditOpinion,
      approveReportSignature,
      issueAuditRelease,
      auditFinalReleaseEvidence,
      verifyAndRestoreArchiveExport,
      createStaffSession,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      StaffSessionController,
      StaffSignInController,
      StaffSessionGuard,
      WorkspaceUiController,
      RecordsArchiveUiController,
      CommunicationRegisterUiController,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const otherFirmId = randomUUID();
    const clientId = randomUUID();
    const otherClientId = randomUUID();
    const engagementId = randomUUID();
    const partnerId = randomUUID();
    const reviewerId = randomUUID();
    const billingId = randomUUID();
    const adminId = randomUUID();
    const outsiderId = randomUUID();

    await db.firm.createMany({ data: [{ id: firmId, name: 'Release Firm' }, { id: otherFirmId, name: 'Other Firm' }] });
    await db.client.createMany({ data: [{ id: clientId, firmId, name: 'Release Client WLL' }, { id: otherClientId, firmId: otherFirmId, name: 'Other Client' }] });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Audit',
        serviceRoute: 'FinancialStatementAudit',
        state: 'PARTNER_APPROVAL',
        version: 1,
        periodStart: new Date('2026-01-01'),
        periodEnd: new Date('2026-12-31'),
      },
    });
    await db.user.createMany({
      data: [
        { id: partnerId, email: 'partner@release.test', displayName: 'Partner User', role: 'APPROVER' },
        { id: reviewerId, email: 'reviewer@release.test', displayName: 'Reviewer User', role: 'REVIEWER' },
        { id: billingId, email: 'billing@release.test', displayName: 'Billing User', role: 'BILLING' },
        { id: adminId, email: 'admin@release.test', displayName: 'Admin User', role: 'ADMIN' },
        { id: outsiderId, email: 'outsider@other.test', displayName: 'Outsider User', role: 'APPROVER' },
      ],
    });
    await db.membership.createMany({
      data: [
        { userId: partnerId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: reviewerId, firmId, clientId, engagementId, role: 'REVIEWER' },
        { userId: billingId, firmId, clientId, engagementId, role: 'BILLING' },
      ],
    });

    const scope = { firmId, clientId, engagementId };
    const pastGrant = new Date(Date.now() - 60_000);
    await db.roleGrant.createMany({
      data: [
        { userId: partnerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'firm session' },
        { userId: partnerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: partnerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'lifecycle' },
        { userId: partnerId, capability: 'MATERIALITY_APPROVE', ...scope, grantedBy: reviewerId, grantedAt: pastGrant, reason: 'materiality' },
        { userId: partnerId, capability: 'REVIEW_RESOLVE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'resolve notes' },
        { userId: reviewerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'firm session' },
        { userId: reviewerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: reviewerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'lifecycle' },
        { userId: reviewerId, capability: 'REVIEW_RAISE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'raise notes' },
        { userId: billingId, capability: 'PRACTICE_MANAGE', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'billing manage' },
        { userId: billingId, capability: 'PRACTICE_POST', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'billing post' },
        { userId: outsiderId, capability: 'PRACTICE_READ', firmId: otherFirmId, grantedBy: outsiderId, grantedAt: pastGrant, reason: 'other firm' },
        { userId: outsiderId, capability: 'ENGAGEMENT_READ', firmId: otherFirmId, grantedBy: outsiderId, grantedAt: pastGrant, reason: 'other firm' },
      ],
    });

    const partnerAssignmentId = randomUUID();
    await db.practiceStaffGradeAssignment.create({
      data: { firmId, userId: partnerId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: partnerId },
    });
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
        assignedByUserId: reviewerId,
      },
    });

    // Finalized TB, balance publication & approved materiality
    const tbDoc = await db.document.create({
      data: { engagementId, key: 'release/tb.csv', sha256: 'a'.repeat(64), filename: 'tb.csv' },
    });
    const tbImport = await db.tbImport.create({
      data: { firmId, clientId, engagementId, documentId: tbDoc.id, sha256: 'a'.repeat(64), status: 'FINALIZED', rowCount: 2 },
    });
    const taxonomy = await db.taxonomyVersion.create({
      data: { firmId, name: 'STE', version: 1, status: 'APPROVED', createdBy: reviewerId, approvedBy: partnerId, approvedAt: pastGrant },
    });
    const mappingApproval = await db.mappingApproval.create({
      data: { firmId, clientId, engagementId, importId: tbImport.id, taxonomyVersionId: taxonomy.id, digest: 'b'.repeat(64), rowCount: 2, approvedBy: reviewerId },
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
        publishedBy: reviewerId,
        mappingApprovalId: mappingApproval.id,
        rows: {
          create: [
            { position: 0, code: '100', name: 'Cash', fsli: 'Cash', current: '2000000', prior: '0' },
            { position: 1, code: '400', name: 'Revenue', fsli: 'Revenue', current: '-2000000', prior: '0' },
          ],
        },
      },
    });
    const materiality = await db.materialityAssessment.create({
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
        calculatedBy: reviewerId,
        approvedBy: partnerId,
        approvedAt: new Date(Date.now() - 5_000),
      },
    });

    // Boot NestJS HTTP server with real StaffSessionGuard + WorkspaceUiController + RecordsArchiveUiController
    app = await NestFactory.create<NestFastifyApplication>((() => {
      class ReleaseArchiveModule {}
      Module({
        controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, RecordsArchiveUiController, CommunicationRegisterUiController],
        providers: [StaffSessionGuard],
      })(ReleaseArchiveModule);
      return ReleaseArchiveModule;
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
    const partnerHeaders = await sessionHeadersFor(partnerId);
    const reviewerHeaders = await sessionHeadersFor(reviewerId);
    const outsiderHeaders = await sessionHeadersFor(outsiderId);

    const req = (path: string, headers: Record<string, string>, body?: unknown) =>
      fetch(`${origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined || body instanceof FormData ? headers : { ...headers, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
      });

    // Pre-release handoff is blocked
    const preHandoff = await req(`/api/ui/engagements/${engagementId}/archive`, partnerHeaders);
    assert.equal(preHandoff.status, 200);
    const preHandoffJson = await preHandoff.json();
    assert.equal(preHandoffJson.canCreate, false);
    assert.deepEqual(preHandoffJson.profiles, []);
    assert.match(preHandoffJson.blockedReason, /final deliverable release/i);

    const preCreate = await req('/api/ui/records/archives', partnerHeaders, {
      clientId,
      engagementId,
      profileId: 'FSA_STATUTORY_ARCHIVE',
      profileVersion: 1,
    });
    assert.equal(preCreate.status, 409);

    // Every adopted procedure is submitted by the reviewer and independently reviewed by the partner.
    await driveWorkprogram(await import('@auditsphere/server'), {
      engagementId, preparerId: reviewerId, reviewerId: partnerId, through: 'POST_SIGNING_BEFORE_RELEASE',
    });

    // Gate check before opinion
    const beforeOpinionGates = (await lifecycleGates(engagementId, partnerId)).commands.find((c) => c.command === 'AUTHORIZE_FINAL_REPORT');
    assert.deepEqual(beforeOpinionGates?.unmet.map((u) => u.code), ['REPORT_OPINION_MISSING', 'PARTNER_IMAGE_APPROVAL_MISSING', 'STATEMENTS_MISSING', 'SIGNED_LOR_MISSING', 'EQR_APPLICABILITY_MISSING']);
    await assert.rejects(
      applyLifecycleCommand(engagementId, partnerId, { command: 'AUTHORIZE_FINAL_REPORT', expectedVersion: 1, idempotencyKey: randomUUID() }),
      /REPORT_OPINION_MISSING/,
    );

    // Record opinion -> the signature and what it rests on still block authorization
    const opinion = await recordAuditOpinion(partnerId, engagementId, {
      opinionType: 'UNMODIFIED',
      basisOfOpinion: 'Financial statements present fairly in all material respects under the approved materiality basis.',
    });
    assert.equal(opinion.materialityAssessmentId, materiality.id);
    const afterOpinionGates = (await lifecycleGates(engagementId, partnerId)).commands.find((c) => c.command === 'AUTHORIZE_FINAL_REPORT');
    assert.deepEqual(afterOpinionGates?.unmet.map((u) => u.code), ['PARTNER_IMAGE_APPROVAL_MISSING', 'STATEMENTS_MISSING', 'SIGNED_LOR_MISSING', 'EQR_APPLICABILITY_MISSING']);

    // Register Partner PNG signature specimen & firm seal via UI endpoints
    const uploadPng = async (path: string, bytes: Buffer) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'specimen.png');
      const res = await req(path, partnerHeaders, form);
      assert.equal(res.status, 200, await res.clone().text());
      return (await res.json()) as { value: string };
    };
    const sigRes = await uploadPng('/api/ui/signatures', png(220, 64));
    const sealRes = await uploadPng('/api/ui/firm-seal', png(120, 120));

    // Revision 2.3 M2-03: signing waits for the Partner's EQR applicability decision.
    await assert.rejects(
      approveReportSignature(partnerId, engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, requestKey: randomUUID() }),
      /EQR_APPLICABILITY_MISSING/,
    );
    await recordEqrApplicability(await import('@auditsphere/server'), { engagementId, partnerId });

    // R23-D03: the report is neither signed nor authorized while the firm is also this client's internal auditor.
    const internalAudit = await db.engagement.create({ data: { firmId, clientId, name: 'Internal audit', serviceRoute: 'InternalAudit', state: 'PARTNER_APPROVAL' } });
    await db.membership.create({ data: { firmId, clientId, engagementId: internalAudit.id, userId: partnerId, role: 'APPROVER' } });
    const independenceGate = async () => (await lifecycleGates(engagementId, partnerId)).commands.find((c) => c.command === 'AUTHORIZE_FINAL_REPORT')?.unmet.map((u) => u.code).includes('SERVICE_INDEPENDENCE_UNRESOLVED');
    assert.equal(await independenceGate(), true);
    await assert.rejects(
      approveReportSignature(partnerId, engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, requestKey: randomUUID() }),
      /SERVICE_INDEPENDENCE_UNRESOLVED: The firm cannot audit a client's financial statements and also provide its internal audit/,
    );
    await db.engagement.update({ where: { id: internalAudit.id }, data: { state: 'LEAD_INGESTION' } });
    assert.equal(await independenceGate(), false);

    // D-P90: nothing is signed before management approved the statements and signed its representations.
    const refusedAs = (code: string) => (error: unknown) => (error as { getResponse(): { code: string } }).getResponse().code === code;
    const signNow = () => approveReportSignature(partnerId, engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, requestKey: randomUUID() });
    await assert.rejects(signNow(), refusedAs('STATEMENTS_MISSING'));
    await seedManagementEvidence(db, { firmId, clientId, engagementId }, { partnerId, reviewerId, preparerId: reviewerId }, { letter: false });
    await assert.rejects(signNow(), refusedAs('SIGNED_LOR_MISSING'));

    // Seed verified NativeRepresentationScanVerification chain + FINAL_50 invoice
    const portalUserId = randomUUID();
    const portalMembershipId = randomUUID();
    const firstSignInId = randomUUID();
    const portalSessionId = randomUUID();
    const oldPortalSessionId = randomUUID();
    const acceptanceDecisionId = randomUUID();
    const activationId = randomUUID();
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
        data: { id: portalUserId, email: 'client@release.test', passwordHash: 'synthetic-hash', mustChangePassword: false, active: true },
      });
      await tx.portalMembership.create({
        data: { id: portalMembershipId, portalUserId, firmId, clientId, engagementId, version: 1, advanceClearedAt: pastGrant },
      });
      await tx.portalSession.createMany({
        data: [
          {
            id: oldPortalSessionId,
            portalUserId,
            tokenHash: sha256('old-portal-session'),
            csrfHash: sha256('old-portal-csrf'),
            mustChangePassword: true,
            revokedAt: new Date(),
            expiresAt: new Date(Date.now() + 3_600_000),
          },
          {
            id: portalSessionId,
            portalUserId,
            tokenHash: sha256('new-portal-session'),
            csrfHash: sha256('new-portal-csrf'),
            mustChangePassword: false,
            expiresAt: new Date(Date.now() + 3_600_000),
          },
        ],
      });
      await tx.nativePortalPasswordRotation.create({
        data: { portalUserId, oldSessionId: oldPortalSessionId, newSessionId: portalSessionId },
      });
      await tx.portalFirstSignInReceipt.create({
        data: { id: firstSignInId, firmId, clientId, engagementId, portalUserId, membershipId: portalMembershipId, termsVersion: 'v1' },
      });
      await tx.nativePortalTermsConsent.create({
        data: { receiptId: firstSignInId, portalUserId, portalSessionId, membershipVersion: 1, termsDigest: '1'.repeat(64) },
      });
    });

    const proposalId = randomUUID();
    const proposalTokenId = randomUUID();
    const presentedSnapshot = {
      revision: 1,
      service: 'FinancialStatementAudit',
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      totalAmount: '50000.00',
      currency: 'QAR',
    };
    const termsDigest = sha256(JSON.stringify(presentedSnapshot));
    await db.commercialProposal.create({
      data: {
        id: proposalId,
        firmId,
        clientId,
        engagementId,
        service: 'FinancialStatementAudit',
        periodStart: new Date('2026-01-01'),
        periodEnd: new Date('2026-12-31'),
        totalAmount: '50000.00',
        currency: 'QAR',
        status: 'ACCEPTED',
        revision: 1,
        presentedSnapshot,
        clientResponse: {
          acceptedByPortalUserId: portalUserId,
          tokenId: proposalTokenId,
          acceptedAt: pastGrant.toISOString(),
          revision: 1,
          termsDigest,
        },
        createdBy: partnerId,
      },
    });
    await db.portalCredentialToken.create({
      data: {
        id: proposalTokenId,
        portalUserId,
        portalMembershipId,
        tokenHash: sha256('proposal-acceptance-token'),
        purpose: 'PROPOSAL_ACCEPTANCE',
        expiresAt: new Date(Date.now() + 86400_000),
        consumedAt: pastGrant,
        proposalId,
        proposalRevision: 1,
        termsDigest,
      },
    });
    await db.engagementLetterRecord.create({
      data: {
        firmId,
        clientId,
        engagementId,
        proposalId,
        letterText: 'ISA 210 engagement letter for FY2026 Financial Statement Audit',
        issuedBy: partnerId,
      },
    });
    await db.practiceAccount.createMany({
      data: [
        { firmId, code: '100', name: 'Cash and bank', kind: 'ASSET' },
        { firmId, code: '120', name: 'Client receivables', kind: 'ASSET' },
        { firmId, code: '200', name: 'Deferred engagement fees', kind: 'LIABILITY' },
      ],
    });
    await db.practicePeriod.create({
      data: { firmId, startsOn: new Date('2000-01-01T00:00:00.000Z'), endsOn: new Date('2100-12-31T00:00:00.000Z') },
    });
    await approveFirmPostingPolicy(billingId, engagementId, {
      policyVersion: 'TEST-RELEASE-V1',
      revenueTreatment: 'DEFERRED_UNTIL_RELEASE',
      taxTreatment: 'NO_TAX',
      idempotencyKey: randomUUID(),
    });
    await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'ADVANCE_50', dueOn: '2026-12-31' });
    const finalInvoice = (await issueInvoice(billingId, engagementId, {
      idempotencyKey: randomUUID(),
      kind: 'FINAL_50',
      dueOn: '2027-01-15',
    })) as { id: string };

    await db.clientAcceptanceDecision.create({
      data: {
        id: acceptanceDecisionId,
        firmId,
        clientId,
        engagementId,
        decision: 'Accepted',
        serviceRoute: 'FinancialStatementAudit',
        generation: BigInt(1),
        path: 'NEW_CLIENT',
        rationale: 'Synthetic acceptance for release witness',
        evaluationTemplateVersion: 'CE-1.1',
        evaluationSnapshotDigest: 'c'.repeat(64),
        decidedByUserId: partnerId,
        decidedAt: pastGrant,
      },
    });
    await db.engagementActivation.create({
      data: {
        id: activationId,
        firmId,
        clientId,
        engagementId,
        actorId: partnerId,
        actorGeneration: '1',
        requestId: randomUUID(),
        requestHash: 'd'.repeat(64),
        reviewBasis: 'e'.repeat(64),
        acceptanceDecisionId,
        acceptancePath: 'NEW_CLIENT',
        clientGeneration: BigInt(1),
        engagementGeneration: 1,
        resultGeneration: 2,
        activatedAt: pastGrant,
        evidence: {},
      },
    });
    const templateText = 'Management representation letter template for synthetic audit engagement verification and archival witness test.';
    const templateSha256 = sha256(templateText);
    const draftContent = Buffer.alloc(240, 0x41);
    const draftSha256 = sha256(draftContent);
    const scanPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nSigned by Client Representative\n%%EOF\n', 'utf8');
    const scanSha256 = sha256(scanPdf);

    await db.nativeRepresentationPolicy.create({
      data: {
        id: repPolicyId,
        firmId,
        clientId,
        engagementId,
        activationId,
        templateText,
        templateSha256,
        templateVersion: 'LOCAL-REPRESENTATION-V1',
        approvalReference: 'REP-POLICY-001',
        approvalEvidenceSha256: '2'.repeat(64),
        authoredByUserId: reviewerId,
        approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3600_000),
        validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationMandate.create({
      data: {
        id: mandateId,
        firmId,
        clientId,
        engagementId,
        policyId: repPolicyId,
        membershipId: portalMembershipId,
        membershipVersion: 1,
        portalUserId,
        termsReceiptId: firstSignInId,
        termsDigest: '1'.repeat(64),
        authorityReference: 'BOARD-MANDATE-001',
        authorityEvidenceSha256: '3'.repeat(64),
        approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3600_000),
        validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationDraft.create({
      data: {
        id: draftId,
        firmId,
        clientId,
        engagementId,
        policyId: repPolicyId,
        activationId,
        version: 1,
        artifactDate: new Date('2026-12-18'),
        templateSha256,
        sourceDigest: '4'.repeat(64),
        sourceModel: { synthetic: true },
        artifactSha256: draftSha256,
        content: draftContent,
        fileName: `representation-letter-${draftId}-v1.docx`,
        actorUserId: reviewerId,
        actorSessionId: randomUUID(),
        actorEpoch: BigInt(1),
        requestId: draftId,
        reviewBasis: '5'.repeat(64),
        requestHash: '6'.repeat(64),
        receipt: { draftId },
        createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationDisclosure.create({
      data: {
        id: disclosureId,
        firmId,
        clientId,
        engagementId,
        draftId,
        mandateId,
        membershipId: portalMembershipId,
        membershipVersion: 1,
        portalUserId,
        termsReceiptId: firstSignInId,
        artifactSha256: draftSha256,
        sourceDigest: '4'.repeat(64),
        actorUserId: reviewerId,
        actorSessionId: randomUUID(),
        actorEpoch: BigInt(1),
        requestId: disclosureId,
        reviewBasis: '7'.repeat(64),
        requestHash: '8'.repeat(64),
        receipt: { disclosureId },
        createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationAcknowledgement.create({
      data: {
        id: ackId,
        firmId,
        clientId,
        engagementId,
        reviewId: disclosureId,
        portalUserId,
        portalSessionId,
        artifactSha256: draftSha256,
        reviewed: true,
        createdAt: pastGrant,
      },
    });
    await db.staffCertification.create({
      data: {
        id: certId,
        firmId,
        userId: partnerId,
        name: 'Audit Partner License',
        issuer: 'QFCRA',
        recordedAt: pastGrant,
        recordedByUserId: reviewerId,
      },
    });
    await db.staffCertificationReview.create({
      data: {
        id: certReviewId,
        firmId,
        certificationId: certId,
        revision: BigInt(1),
        requestId: randomUUID(),
        requestDigest: '9'.repeat(64),
        subjectUserId: partnerId,
        sourceName: 'Audit Partner License',
        sourceIssuer: 'QFCRA',
        sourceRecordedAt: pastGrant,
        sourceRecordedByUserId: reviewerId,
        sourceDigest: 'a'.repeat(64),
        decision: 'VERIFIED',
        reviewedByUserId: adminId,
        reviewedAt: pastGrant,
        evidenceReference: 'CERT-REF-1',
        reason: 'Verified active partner qualification for archival witness',
      },
    });
    await db.engagementStaffingChange.create({
      data: {
        id: staffChangeId,
        firmId,
        engagementId,
        assignmentId: partnerAssignmentId,
        targetUserId: partnerId,
        actorId: reviewerId,
        actorGeneration: '1',
        requestId: randomUUID(),
        action: 'ASSIGN',
        requestHash: 'b'.repeat(64),
        reviewBasis: 'c'.repeat(64),
        previewJson: '{}',
        createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationScanPolicy.create({
      data: {
        id: scanPolicyId,
        firmId,
        clientId,
        engagementId,
        representationPolicyId: repPolicyId,
        mandateId,
        assignmentId: partnerAssignmentId,
        assignmentReceiptId: staffChangeId,
        certificationId: certId,
        certificationReviewId: certReviewId,
        certificationSourceDigest: 'a'.repeat(64),
        authorizedSignatory: 'Authorized Client Signatory',
        signatoryAuthorityDigest: '3'.repeat(64),
        approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3600_000),
        validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationScan.create({
      data: {
        id: scanId,
        firmId,
        clientId,
        engagementId,
        policyId: scanPolicyId,
        deliverableId: draftId,
        reviewId: disclosureId,
        acknowledgementId: ackId,
        mandateId,
        membershipId: portalMembershipId,
        membershipVersion: 1,
        consentReceiptId: firstSignInId,
        actorPortalUserId: portalUserId,
        actorPortalSessionId: portalSessionId,
        letterSha256: draftSha256,
        sourceDigest: '4'.repeat(64),
        scanSha256,
        signatory: 'Authorized Client Signatory',
        content: scanPdf,
        uploadedAt: pastGrant,
      },
    });
    await db.nativeRepresentationScanVerification.create({
      data: {
        id: scanVerificationId,
        firmId,
        clientId,
        engagementId,
        scanId,
        policyId: scanPolicyId,
        assignmentId: partnerAssignmentId,
        assignmentReceiptId: staffChangeId,
        certificationId: certId,
        certificationReviewId: certReviewId,
        actorUserId: partnerId,
        actorSessionId: randomUUID(),
        actorEpoch: BigInt(0),
        letterSha256: draftSha256,
        scanSha256,
        signatoryAuthorityDigest: '3'.repeat(64),
        reason: 'Partner verified signed management representation scan against letter hash',
        reviewed: true,
        verifiedAt: new Date(),
        receipt: { verificationId: scanVerificationId, scanSha256 },
      },
    });

    // D08 image-signature + seal approval bound to exact report bytes
    const sigRequestKey = randomUUID();
    const signatureApproval = await approveReportSignature(partnerId, engagementId, {
      opinionRecordId: opinion.id,
      expectedReportSha256: opinion.reportDigest,
      requestKey: sigRequestKey,
    });
    assert.equal(signatureApproval.signatureSpecimenId, sigRes.value);
    assert.equal(signatureApproval.firmSealSpecimenId, sealRes.value);
    const sigReplay = await approveReportSignature(partnerId, engagementId, {
      opinionRecordId: opinion.id,
      expectedReportSha256: opinion.reportDigest,
      requestKey: sigRequestKey,
    });
    assert.equal(sigReplay.id, signatureApproval.id);

    // Open review note blocks AUTHORIZE_FINAL_REPORT until independently resolved
    const note = await raiseReviewNote(reviewerId, engagementId, { workpackage: 'Completion', body: 'Verify footnote disclosure' });
    await assert.rejects(
      applyLifecycleCommand(engagementId, partnerId, { command: 'AUTHORIZE_FINAL_REPORT', expectedVersion: 1, idempotencyKey: randomUUID() }),
      /OPEN_REVIEW_NOTES/,
    );
    await resolveReviewNote(partnerId, engagementId, note.id, { resolution: 'Verified against approved presentation.' });

    // AUTHORIZE_FINAL_REPORT -> DELIVERABLE_RELEASE
    const authRes = await applyLifecycleCommand(engagementId, partnerId, {
      command: 'AUTHORIZE_FINAL_REPORT',
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
    });
    assert.deepEqual(authRes, { state: 'DELIVERABLE_RELEASE', version: 2 });

    // RELEASE_FINAL_PACKAGE is still blocked until the release bundle exists.
    await assert.rejects(
      applyLifecycleCommand(engagementId, partnerId, { command: 'RELEASE_FINAL_PACKAGE', expectedVersion: 2, idempotencyKey: randomUUID() }),
      /FINAL_BUNDLE_MISSING/,
    );


    // [AC-25] A newer representation letter replaces the verified one: its earlier signed scan no longer allows
    // release (source AuditDeliverableService.Bundle). Probed in a transaction that is rolled back.
    const { validateRepresentationAlignment, requestArchiveAmendment, approveArchiveAmendment, recordSupplementaryArchiveDocument, retrieveVerifiedBytes } = await import('@auditsphere/server');
    assert.equal((await auditFinalReleaseEvidence(db, scope)).hasVerifiedRepresentation, true);
    const rollbackProbe = new Error('rollback');
    const inRollback = async (fn: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<void>) => {
      await db.$transaction(async (tx) => {
        await fn(tx);
        throw rollbackProbe;
      }).catch((error: unknown) => { if (error !== rollbackProbe) throw error; });
    };
    await inRollback(async (tx) => {
      const first = await tx.nativeRepresentationDraft.findUniqueOrThrow({ where: { id: draftId } });
      const replacementContent = Buffer.alloc(240, 0x42);
      const replacementId = randomUUID();
      await tx.nativeRepresentationDraft.create({ data: { ...first, id: replacementId, version: 2, requestId: replacementId,
        artifactSha256: sha256(replacementContent), content: replacementContent, fileName: `representation-letter-${replacementId}-v2.docx`,
        receipt: { draftId: replacementId }, sourceModel: first.sourceModel ?? {}, sourceDigest: '7'.repeat(64) } });
      assert.equal((await auditFinalReleaseEvidence(tx, scope)).hasVerifiedRepresentation, false);
    });
    // [AC-25] Late-dated letter (artifactDate > reportDate) is blocked.
    await inRollback(async (tx) => {
      const futureReportCheck = await validateRepresentationAlignment(tx, scope, { reportDate: new Date('2026-12-10T00:00:00Z') });
      assert.equal(futureReportCheck.ok, false);
      if (!futureReportCheck.ok) assert.equal(futureReportCheck.code, 'REPRESENTATION_DATE_INVALID');
    });
    // [AC-25] Wrong-period letter (sourceModel periodStart/periodEnd mismatch) is blocked.
    await inRollback(async (tx) => {
      await tx.engagement.update({ where: { id: engagementId }, data: { periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31') } });
      const first = await tx.nativeRepresentationDraft.findUniqueOrThrow({ where: { id: draftId } });
      const wrongPeriodId = randomUUID();
      const wrongContent = Buffer.alloc(240, 0x43);
      const wrongDiscId = randomUUID();
      const wrongScanId = randomUUID();
      const wrongAckId = randomUUID();
      const wrongVerifId = randomUUID();
      const wrongSha = sha256(wrongContent);
      await tx.nativeRepresentationDraft.create({ data: { ...first, id: wrongPeriodId, version: 2, requestId: wrongPeriodId,
        artifactSha256: wrongSha, content: wrongContent, fileName: `representation-letter-${wrongPeriodId}-v2.docx`,
        receipt: { draftId: wrongPeriodId }, sourceModel: { periodStart: '2025-01-01', periodEnd: '2025-12-31' }, sourceDigest: '8'.repeat(64) } });
      const origDisc = await tx.nativeRepresentationDisclosure.findUniqueOrThrow({ where: { id: disclosureId } });
      await tx.nativeRepresentationDisclosure.create({ data: { ...origDisc, id: wrongDiscId, draftId: wrongPeriodId, artifactSha256: wrongSha, requestId: wrongDiscId, receipt: { id: wrongDiscId } } });
      const origAck = await tx.nativeRepresentationAcknowledgement.findUniqueOrThrow({ where: { id: ackId } });
      await tx.nativeRepresentationAcknowledgement.create({ data: { ...origAck, id: wrongAckId, reviewId: wrongDiscId, artifactSha256: wrongSha } });
      const origScan = await tx.nativeRepresentationScan.findUniqueOrThrow({ where: { id: scanId } });
      await tx.nativeRepresentationScan.create({ data: { ...origScan, id: wrongScanId, deliverableId: wrongPeriodId, reviewId: wrongDiscId, acknowledgementId: wrongAckId, letterSha256: wrongSha, sourceDigest: '8'.repeat(64) } });
      const origVer = await tx.nativeRepresentationScanVerification.findUniqueOrThrow({ where: { id: scanVerificationId } });
      await tx.nativeRepresentationScanVerification.create({ data: { ...origVer, id: wrongVerifId, scanId: wrongScanId, letterSha256: wrongSha, verifiedAt: new Date(Date.now() + 5000), receipt: { verificationId: wrongVerifId } } });
      const periodCheck = await validateRepresentationAlignment(tx, scope, { reportDate: new Date('2026-12-20T00:00:00Z') });
      assert.equal(periodCheck.ok, false);
      if (!periodCheck.ok) assert.equal(periodCheck.code, 'REPRESENTATION_PERIOD_MISMATCH');
    });
    assert.equal((await auditFinalReleaseEvidence(db, scope)).hasVerifiedRepresentation, true);

    // Issue deliverable release bundle + freeze portal uploads
    const releaseReqKey = randomUUID();
    const release = await issueAuditRelease(partnerId, engagementId, {
      signatureApprovalId: signatureApproval.id,
      expectedSignedReportSha256: signatureApproval.signedReportSha256,
      requestKey: releaseReqKey,
    });
    assert.equal(release.finalInvoiceId, finalInvoice.id);
    assert.equal(release.representationScanVerificationId, scanVerificationId);
    const releaseReplay = await issueAuditRelease(partnerId, engagementId, {
      signatureApprovalId: signatureApproval.id,
      expectedSignedReportSha256: signatureApproval.signedReportSha256,
      requestKey: releaseReqKey,
    });
    assert.equal(releaseReplay.id, release.id);

    // RELEASE_FINAL_PACKAGE -> COMPLIANCE_COUNTDOWN
    const releasedTransition = await applyLifecycleCommand(engagementId, partnerId, {
      command: 'RELEASE_FINAL_PACKAGE',
      expectedVersion: 2,
      idempotencyKey: randomUUID(),
    });
    assert.deepEqual(releasedTransition, { state: 'COMPLIANCE_COUNTDOWN', version: 3 });

    // Archive handoff now allows preparation
    const handoff = await req(`/api/ui/engagements/${engagementId}/archive`, partnerHeaders);
    assert.equal(handoff.status, 200);
    const handoffJson = await handoff.json();
    assert.equal(handoffJson.canCreate, true);
    assert.deepEqual(handoffJson.profiles, [{ profileId: 'FSA_STATUTORY_ARCHIVE', profileVersion: 1 }]);

    // Cross-firm outsider denied on archive routes
    const outsiderHandoff = await req(`/api/ui/engagements/${engagementId}/archive`, outsiderHeaders);
    assert.equal(outsiderHandoff.status, 403);

    // Create archive + idempotent replay
    const createRes = await req('/api/ui/records/archives', partnerHeaders, {
      clientId,
      engagementId,
      profileId: 'FSA_STATUTORY_ARCHIVE',
      profileVersion: 1,
    });
    assert.equal(createRes.status, 200, await createRes.clone().text());
    const createdArchive = (await createRes.json()) as { archiveId: string; created: boolean };
    assert.equal(createdArchive.created, true);

    const createReplay = await req('/api/ui/records/archives', partnerHeaders, {
      clientId,
      engagementId,
      profileId: 'FSA_STATUTORY_ARCHIVE',
      profileVersion: 1,
    });
    assert.equal(createReplay.status, 200);
    assert.deepEqual(await createReplay.json(), { archiveId: createdArchive.archiveId, created: false });

    const archiveId = createdArchive.archiveId;
    await db.roleGrant.createMany({ data: [
      { userId: partnerId, capability: 'COMMERCIAL_MANAGE', firmId, clientId, grantedBy: partnerId, reason: 'assess exit' },
      { userId: partnerId, capability: 'ENGAGEMENT_READ', firmId, grantedBy: partnerId, reason: 'management' },
    ] });
    const archiveFinding = async (count: number, message: string) => {
      const result = await req(`/api/ui/clients/${clientId}/offboarding-readiness`, partnerHeaders);
      assert.equal(result.status, 200);
      const view = await result.json();
      const finding = view.sections[4].items[0];
      assert.equal(finding.key, 'UNVERIFIED_ARCHIVES');
      assert.doesNotMatch(JSON.stringify(finding), new RegExp(archiveId));
      assert.equal(finding.count, count, message);
      assert.match(view.readinessDigest, /^[0-9a-f]{64}$/);
      return view.readinessDigest;
    };
    await archiveFinding(1, 'an empty archive is not verified');
    const bundleList = await req(`/api/ui/records/archives/${archiveId}/commercial-bundles?page=0`, partnerHeaders);
    assert.equal(bundleList.status, 200);
    assert.deepEqual(await bundleList.json(), { archiveId, engagementId, page: 0, hasMore: false, bundles: [] });

    // Invalid build payload returns records-manifest.request.invalid
    const badBuild = await req(`/api/ui/records/archives/${archiveId}/build`, partnerHeaders, { bad: true });
    assert.equal(badBuild.status, 400);
    assert.equal((await badBuild.json()).code, 'records-manifest.request.invalid');

    // Build manifest + idempotent replay
    const buildReqKey = randomUUID();
    // Nobody can change one byte of what goes into the archive. The database compares the digest even with its triggers off.
    for (const [table, column] of [['AuditOpinionRecord', 'reportBytes'], ['AuditReportSignatureApproval', 'signedReportBytes'], ['NativeRepresentationScan', 'content']])
      await assert.rejects(db.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await tx.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = set_byte("${column}", 40, get_byte("${column}", 40) # 1) WHERE "engagementId" = $1::uuid`, engagementId);
      }), new RegExp(`violates check constraint .*${table}_check`), table);

    const buildRes = await req(`/api/ui/records/archives/${archiveId}/build`, partnerHeaders, {
      commercialBundleId: null,
      requestKey: buildReqKey,
    });
    assert.equal(buildRes.status, 200, await buildRes.clone().text());
    const built = (await buildRes.json()).value as {
      archiveId: string;
      manifestId: string;
      manifestVersion: number;
      status: string;
      digest: string;
      entryCount: number;
      completenessStatus: string;
    };
    assert.equal(built.archiveId, archiveId);
    assert.equal(built.manifestVersion, 1);
    assert.equal(built.status, 'BUILT');
    // The archive holds the released files and the working papers behind them.
    const archived = await db.recordsArchiveManifestEntry.findMany({ where: { manifestId: built.manifestId }, orderBy: { ordinal: 'asc' }, select: { entryKind: true, relativeName: true } });
    assert.equal(built.entryCount, archived.length);
    assert.deepEqual(archived.slice(0, 4).map(entry => entry.entryKind), ['AUDIT_OPINION', 'SIGNED_REPORT', 'REPRESENTATION_SCAN', 'RELEASE_BUNDLE_MANIFEST']);
    assert.deepEqual(archived.filter(entry => entry.entryKind === 'WORKING_PAPER').map(entry => entry.relativeName.slice('working-papers/'.length)),
      ['procedures.csv', 'samples.csv', 'sample-reviews.csv', 'review-notes.csv', 'confirmations.csv', 'trial-balances.csv', 'adjustments.csv', 'review-memorandum.csv', 'findings.csv', 'evidence-documents.csv', 'audit-trail.csv']);
    assert.equal(built.completenessStatus, 'COMPLETE');

    const buildReplay = await req(`/api/ui/records/archives/${archiveId}/build`, partnerHeaders, {
      commercialBundleId: null,
      requestKey: buildReqKey,
    });
    assert.equal(buildReplay.status, 200);
    assert.deepEqual((await buildReplay.json()).value, built);

    // Builder cannot self-review
    const partnerDetail = await (await req(`/api/ui/records/archives/${archiveId}`, partnerHeaders)).json();
    assert.equal(partnerDetail.status, 'MANIFEST_BUILT');
    assert.equal(partnerDetail.canReview, false);
    const selfReview = await req(`/api/ui/records/archives/${archiveId}/review`, partnerHeaders, {
      manifestId: built.manifestId,
      manifestVersion: built.manifestVersion,
      manifestDigest: built.digest,
      requestKey: randomUUID(),
    });
    assert.equal(selfReview.status, 409);

    // Independent reviewer sees canReview: true and completes review
    await archiveFinding(1, 'a build alone does not prove independent review');
    const reviewerDetail = await (await req(`/api/ui/records/archives/${archiveId}`, reviewerHeaders)).json();
    assert.equal(reviewerDetail.status, 'MANIFEST_BUILT');
    assert.equal(reviewerDetail.canReview, true);
    assert.equal(reviewerDetail.canExport, false);

    const reviewReqKey = randomUUID();
    const reviewRes = await req(`/api/ui/records/archives/${archiveId}/review`, reviewerHeaders, {
      manifestId: built.manifestId,
      manifestVersion: built.manifestVersion,
      manifestDigest: built.digest,
      requestKey: reviewReqKey,
    });
    assert.equal(reviewRes.status, 200, await reviewRes.clone().text());
    const reviewed = (await reviewRes.json()).value;
    assert.equal(reviewed.status, 'REVIEWED');

    const reviewReplay = await req(`/api/ui/records/archives/${archiveId}/review`, reviewerHeaders, {
      manifestId: built.manifestId,
      manifestVersion: built.manifestVersion,
      manifestDigest: built.digest,
      requestKey: reviewReqKey,
    });
    assert.equal(reviewReplay.status, 200);
    assert.deepEqual((await reviewReplay.json()).value, reviewed);

    // Export and isolated restore verification
    await archiveFinding(0, 'the independent review matches the latest complete manifest');
    const exportRes = await req(`/api/ui/records/archives/${archiveId}/export`, partnerHeaders);
    assert.equal(exportRes.status, 200);
    const exportBytes = new Uint8Array(await exportRes.arrayBuffer());
    assert.equal(exportRes.headers.get('x-content-sha256'), sha256(exportBytes));

    const restoreDir = mkdtempSync(join(tmpdir(), 'auditsphere-restore-ok-'));
    tempDirs.push(restoreDir);
    const restored = verifyAndRestoreArchiveExport(exportBytes, { firmId, archiveId }, restoreDir);
    assert.equal(restored.manifestDigest, built.digest);
    assert.equal(restored.restoredFiles.length, built.entryCount);
    for (const file of restored.restoredFiles) {
      const diskBytes = readFileSync(join(restoreDir, file.relativeName));
      assert.equal(sha256(diskBytes), file.contentHash);
      assert.equal(diskBytes.byteLength, file.byteCount);
    }

    // Tampered export bytes and wrong firm fail closed BEFORE writing any file
    const badRestoreDir = mkdtempSync(join(tmpdir(), 'auditsphere-restore-bad-'));
    tempDirs.push(badRestoreDir);
    assert.throws(
      () => verifyAndRestoreArchiveExport(exportBytes, { firmId: otherFirmId, archiveId }, badRestoreDir),
      /firm or archive identity mismatch/,
    );
    const parsedExport = JSON.parse(Buffer.from(exportBytes).toString('utf8'));
    parsedExport.entries[0].payloadBase64 = Buffer.from('tampered').toString('base64');
    assert.throws(
      () => verifyAndRestoreArchiveExport(Buffer.from(JSON.stringify(parsedExport)), { firmId, archiveId }, badRestoreDir),
      /hash or byte count mismatch/,
    );
    assert.equal(readdirSync(badRestoreDir).length, 0);

    const communications = `/api/ui/engagements/${engagementId}/communication-register`;
    const activeRegister = await req(communications, partnerHeaders);
    assert.equal(activeRegister.status, 200);
    const activeView = await activeRegister.json();
    assert.equal(activeView.canRecord, true, 'release countdown is not a committed engagement freeze');
    assert.ok(activeView.eligibleStaff.some((entry: { userId: string }) => entry.userId === partnerId));
    const priorNote = { requestId: randomUUID(), kind: 'MEETING', occurredOn: new Date().toISOString().slice(0, 10),
      subject: 'Synthetic final handoff', notes: 'Recorded before the actual archive lock.' };
    const priorNoteResponse = await req(communications, partnerHeaders, priorNote);
    assert.equal(priorNoteResponse.status, 200);
    const priorNoteReceipt = (await priorNoteResponse.json()).value;

    await backupReviewedArchive(container);
    const backupVerifiedAt = new Date().toISOString();

    // Lock archive lifecycle -> ARCHIVED_READ_ONLY
    const lockRes = await applyLifecycleCommand(engagementId, partnerId, {
      command: 'LOCK_ARCHIVE',
      expectedVersion: 3,
      idempotencyKey: randomUUID(),
      reason: 'Statutory engagement archive reviewed and retained',
    });
    assert.deepEqual(lockRes, { state: 'ARCHIVED_READ_ONLY', version: 4 });

    const frozenRegister = await req(communications, partnerHeaders);
    assert.equal(frozenRegister.status, 200);
    const frozenView = await frozenRegister.json();
    assert.equal(frozenView.canRecord, false, 'a committed archive lock makes the register read-only');
    assert.deepEqual(frozenView.eligibleStaff, []);
    assert.deepEqual(frozenView.entries.map(({ id }: { id: string }) => id), [priorNoteReceipt.noteId]);
    const priorLookup = await req(`${communications}/receipts/${priorNote.requestId}`, partnerHeaders);
    assert.equal(priorLookup.status, 200);
    assert.deepEqual(await priorLookup.json(), priorNoteReceipt);
    const priorReplay = await req(communications, partnerHeaders, priorNote);
    assert.equal(priorReplay.status, 200);
    assert.deepEqual((await priorReplay.json()).value, priorNoteReceipt);
    const changedReplay = await req(communications, partnerHeaders, { ...priorNote, notes: 'Changed historical content.' });
    assert.equal(changedReplay.status, 409);
    assert.equal((await changedReplay.json()).code, 'idempotency.conflict');
    const refusedNote = await req(communications, partnerHeaders, { ...priorNote, requestId: randomUUID(), notes: 'Do not retain this new text.' });
    assert.equal(refusedNote.status, 400);
    assert.equal((await refusedNote.json()).code, 'protected-state.denied');
    assert.equal(await db.engagementCommunicationNote.count({ where: scope }), 1);
    const attempts = await db.auditEvent.findMany({ where: { engagementId, action: 'FROZEN_ENGAGEMENT_WRITE_REFUSED' },
      select: { actorId: true, payload: true } });
    assert.deepEqual(attempts, [{ actorId: partnerId, payload: { writeType: 'ENGAGEMENT_COMMUNICATION_NOTE' } }]);

    target = await new ArchiveRestoreTarget().start();
    const recovered = await recoverFrozenArchive(container, target);
    assert.equal(recovered.manifest, restored.manifestDigest);
    assert.equal(recovered.release, release.bundleManifestSha256);
    const recoveredDir = mkdtempSync(join(tmpdir(), 'auditsphere-pitr-'));
    tempDirs.push(recoveredDir);
    const readbackDir = mkdtempSync(join(tmpdir(), 'auditsphere-restored-archive-api-'));
    tempDirs.push(readbackDir);
    const roleSetupDir = mkdtempSync(join(readbackDir, 'roles-'));
    writeFileSync(join(roleSetupDir, '.env'), '', { mode: 0o600, flag: 'wx' });
    const restoreOwner = recovered.owner;
    assert.notEqual(restoreOwner.port, new URL(uri).port);
    const restoreApi = new URL(restoreOwner);
    restoreApi.username = 'auditsphere_api';
    restoreApi.password = randomBytes(32).toString('hex');
    const readbackEnv = {
      PATH: process.env.PATH ?? '',
      NODE_ENV: 'test',
      SERVICE_NAME: 'archive-recovery-integration',
      AUDITSPHERE_RESTORED_ARCHIVE: '1',
      DATABASE_URL: restoreApi.href,
    };
    execFileSync(process.execPath, [resolve('packages/server/scripts/provision-local-roles.ts')], {
      cwd: roleSetupDir, env: { ...readbackEnv, MIGRATION_DATABASE_URL: restoreOwner.href },
      timeout: 45_000, stdio: 'pipe',
    });
    execFileSync(process.execPath, [resolve('apps/api/tests/restored-archive-readback.ts'), partnerId,
      archiveId, built.manifestId, recovered.manifest, String(recovered.recoveryPort)], {
      cwd: readbackDir, env: readbackEnv, timeout: 45_000, stdio: ['ignore', 'inherit', 'inherit'],
    });
    const recoveredExport = readFileSync(join(readbackDir, 'restored-archive.json'));
    assert.deepEqual(recoveredExport, Buffer.from(exportBytes), 'fresh API returned the exact primary archive bytes');
    const recoveredFiles = verifyAndRestoreArchiveExport(recoveredExport, { firmId, archiveId }, recoveredDir);
    assert.equal(recoveredFiles.manifestDigest, recovered.manifest);
    assert.deepEqual(recoveredFiles.restoredFiles, restored.restoredFiles);
    const [primary] = await db.$queryRaw<{ laterTable: boolean }[]>`
      SELECT to_regclass('public.after_target') IS NOT NULL AS "laterTable"`;
    assert.equal(primary?.laterTable, true, 'the primary is still distinct after reading the promoted database');
    console.log('AC-49 verified WAL transfer through restricted API export and restored files', {
      walThroughReadbackMs: Math.round(performance.now() - recovered.walTransferStartedAt),
    });
    await stopRecoveredArchive(target);

    await verifyArchiveAlert(container, backupVerifiedAt);

    // Append-only triggers reject updates and deletes
    await assert.rejects(
      db.$executeRaw`UPDATE "AuditOpinionRecord" SET "opinionType" = 'ADVERSE' WHERE id = ${opinion.id}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "AuditReportSignatureApproval" WHERE id = ${signatureApproval.id}::uuid`,
      /append-only/,
    );
    // R23-D02: files are kept; not even the table owner can delete the engagement or its documents.
    await assert.rejects(db.$executeRaw`DELETE FROM "Engagement" WHERE id = ${engagementId}::uuid`, /Engagement files are retained/);
    await assert.rejects(db.$executeRaw`DELETE FROM "Document" WHERE "engagementId" = ${engagementId}::uuid`, /Engagement files are retained/);
    await assert.rejects(
      db.$executeRaw`UPDATE "AuditDeliverableRelease" SET "issuedByUserId" = ${reviewerId}::uuid WHERE id = ${release.id}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`UPDATE "RecordsArchive" SET status = 'OPEN' WHERE id = ${archiveId}::uuid`,
      /Invalid RecordsArchive monotonic status transition/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "RecordsArchiveManifestEntry" WHERE "manifestId" = ${built.manifestId}::uuid`,
      /append-only/,
    );

    // [AC-35] Tampering bytes held in the local S3 object-storage provider fails immutable SHA-256
    // verification closed; restoring the exact provider bytes passes again.
    const { createServer } = await import('node:http');
    const originalBytes = Buffer.from('AC-35 provider stored immutable audit evidence bytes', 'utf8');
    let storedBytes = Buffer.from(originalBytes);
    const s3Server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(storedBytes.byteLength) });
      res.end(storedBytes);
    });
    await new Promise<void>((resolve) => s3Server.listen(0, '127.0.0.1', () => resolve()));
    const s3Port = (s3Server.address() as { port: number }).port;
    const prevS3 = { endpoint: process.env['S3_ENDPOINT'], key: process.env['S3_ACCESS_KEY'], secret: process.env['S3_SECRET_KEY'], bucket: process.env['S3_BUCKET'], provider: process.env['STORAGE_PROVIDER'] };
    process.env['STORAGE_PROVIDER'] = 'local-s3';
    process.env['S3_ENDPOINT'] = `http://127.0.0.1:${s3Port}`;
    process.env['S3_ACCESS_KEY'] = 'ac35-key';
    process.env['S3_SECRET_KEY'] = 'ac35-secret';
    process.env['S3_BUCKET'] = 'evidence';
    try {
      const expectedMeta = { sha256: sha256(originalBytes), sizeBytes: originalBytes.byteLength };
      const goodRead = await retrieveVerifiedBytes('ac35/report.bin', expectedMeta);
      assert.ok(goodRead.equals(originalBytes));
      storedBytes = Buffer.from('AC-35 provider stored TAMPERED! audit evidence bytes', 'utf8');
      await assert.rejects(retrieveVerifiedBytes('ac35/report.bin', expectedMeta), /failed immutable version verification/);
      storedBytes = Buffer.from(originalBytes);
      assert.ok((await retrieveVerifiedBytes('ac35/report.bin', expectedMeta)).equals(originalBytes));
    } finally {
      s3Server.close();
      if (prevS3.endpoint === undefined) delete process.env['S3_ENDPOINT']; else process.env['S3_ENDPOINT'] = prevS3.endpoint;
      if (prevS3.key === undefined) delete process.env['S3_ACCESS_KEY']; else process.env['S3_ACCESS_KEY'] = prevS3.key;
      if (prevS3.secret === undefined) delete process.env['S3_SECRET_KEY']; else process.env['S3_SECRET_KEY'] = prevS3.secret;
      if (prevS3.bucket === undefined) delete process.env['S3_BUCKET']; else process.env['S3_BUCKET'] = prevS3.bucket;
      if (prevS3.provider === undefined) delete process.env['STORAGE_PROVIDER']; else process.env['STORAGE_PROVIDER'] = prevS3.provider;
    }

    // [AC-35] Issue a linked supplementary/reissued document against an independently approved
    // post-archive amendment while preserving the original frozen archive and release untouched.
    const amendmentReq = await requestArchiveAmendment(reviewerId, engagementId, {
      reason: 'Supplementary regulatory disclosure schedule issued after archival freeze',
    });
    await assert.rejects(
      recordSupplementaryArchiveDocument(partnerId, amendmentReq.id, {
        kind: 'SUPPLEMENTARY', title: 'Premature supplement', originalArtifactId: release.id,
        originalArtifactSha256: release.bundleManifestSha256, documentSha256: sha256(originalBytes),
        byteSize: originalBytes.byteLength, note: 'Must wait for independent approval',
      }),
      /Approve the archive amendment/,
    );
    await approveArchiveAmendment(partnerId, amendmentReq.id);
    const issued = () => db.auditEvent.count({ where: { engagementId, action: 'AUDIT_ARCHIVE_SUPPLEMENTARY_ISSUED' } });
    const initialCount = await issued();
    for (const wrong of [{ originalArtifactId: randomUUID() }, { originalArtifactSha256: sha256('wrong release') }]) {
      await assert.rejects(recordSupplementaryArchiveDocument(partnerId, amendmentReq.id, {
        kind: 'SUPPLEMENTARY', title: 'Mismatched original', originalArtifactId: release.id,
        originalArtifactSha256: release.bundleManifestSha256, documentSha256: sha256(originalBytes),
        byteSize: originalBytes.byteLength, note: 'A different original must be rejected.', ...wrong,
      }), /verified frozen release/);
    }
    assert.equal(await issued(), initialCount);
    const supplement = await recordSupplementaryArchiveDocument(partnerId, amendmentReq.id, {
      kind: 'REISSUED', title: 'Reissued Note 14 Disclosure Supplement',
      originalArtifactId: release.id, originalArtifactSha256: release.bundleManifestSha256,
      documentSha256: sha256(originalBytes), byteSize: originalBytes.byteLength,
      note: 'Linked correction referencing frozen original release manifest without altering archived bytes',
    });
    assert.equal(await issued(), initialCount + 1);
    assert.equal(supplement.originalArtifactId, release.id);
    assert.equal(supplement.originalArtifactSha256, release.bundleManifestSha256);
    assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'FROZEN');
    assert.equal((await db.auditDeliverableRelease.findUniqueOrThrow({ where: { id: release.id } })).bundleManifestSha256, release.bundleManifestSha256);

    // Isolated historical import fixture after the release, freeze and restore checks.
    // The reviewed frozen archive stays verified alongside 10,001 unresolved archives.
    const lastArchive = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    await db.$executeRaw`INSERT INTO "RecordsArchive"
      (id, "firmId", "clientId", "engagementId", "releaseId", "profileId", "profileVersion", status, "createdByUserId")
      SELECT CASE WHEN n = 10001 THEN ${lastArchive}::uuid ELSE gen_random_uuid() END,
        ${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${release.id}::uuid, 'historical', n, 'OPEN', ${partnerId}::uuid
      FROM generate_series(1, 10001) n`;
    const largeReview = () => archiveFinding(10001, 'exclude only the independently verified archive');
    const reviewedDigest = await largeReview();
    assert.equal(await largeReview(), reviewedDigest);
    await db.recordsArchive.update({ where: { id: lastArchive }, data: { status: 'BUILT' } });
    assert.notEqual(await largeReview(), reviewedDigest, 'a later-page build changes evidence without verifying the archive');
  } finally {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    await app?.close();
    await disconnect?.();
    await Promise.all([target?.stop(), container.stop()]);
  }
});

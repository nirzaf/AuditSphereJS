import { checkCompletionEvent } from '../../../tests/integration/completion-telemetry.js';
import { test } from 'node:test';
import { spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { driveWorkprogram } from '../../../tests/integration/workprogram.js';
import { recordEqrApplicability } from '../../../tests/integration/eqr.js';
import { changeClosedFile } from '../../../tests/factories/closed-file.js';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

function png(width: number, height: number, shade = 0x5c): Buffer {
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

test('[AC-48] [AC-30] [AC-35] deliverables sign/signature, bundle assembly, early compliance lock, linked post-archive amendments, and fieldwork program routes', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_deliverables_early_lock')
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
      DEV_AUTH_TOKEN: 'deliverables-lock-token',
      AUTH_PROVIDER: 'development',
      WORKFLOW_EXPERIENCE_ENABLED: 'true',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const {
      approveFirmPostingPolicy,
      applyLifecycleCommand,
      db,
      Decimal6,
      issueInvoice,
      materialityInputHash,
      materialityPolicyVersion,
      recordAuditOpinion,
      getAuditCompletionWorkspace,
      downloadDeliverableBundleForStaff,
      reportSigningDer: der,
      createStaffSession,
      createWorkflowTask,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      CorrelationContextInterceptor,
      StaffSessionController,
      StaffSignInController,
      StaffSessionGuard,
      WorkspaceUiController, PortfolioUiController, AuditCompletionUiController, PERIOD_UI_CONTROLLERS,
      FieldworkProgramUiController,
      EarlyLockUiController,
      GovernanceServicesModule,
      PlanningUiController,
      StatutoryMilestonesUiController,
      AuditDeliverablesAndAmendmentsUiController,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const partnerId = randomUUID();
    const reviewerId = randomUUID();
    const preparerId = randomUUID();
    const billingId = randomUUID();
    const adminId = randomUUID();
    const pastGrant = new Date(Date.now() - 60_000);

    await db.firm.create({ data: { id: firmId, name: 'Release Lock Firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Release Lock Client WLL' } });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Early Lock Audit',
        serviceRoute: 'FinancialStatementAudit',
        state: 'PARTNER_APPROVAL',
        periodStart: new Date('2026-01-01'),
        periodEnd: new Date('2026-12-31'),
        currency: 'QAR',
        version: 1,
      },
    });
    await db.user.createMany({
      data: [
        { id: partnerId, email: 'partner@lock.test', displayName: 'Partner User', role: 'APPROVER' },
        { id: reviewerId, email: 'reviewer@lock.test', displayName: 'Reviewer User', role: 'REVIEWER' },
        { id: preparerId, email: 'preparer@lock.test', displayName: 'Preparer User', role: 'PREPARER' },
        { id: billingId, email: 'billing@lock.test', displayName: 'Billing User', role: 'BILLING' },
        { id: adminId, email: 'admin@lock.test', displayName: 'Admin User', role: 'ADMIN' },
      ],
    });
    const scope = { firmId, clientId, engagementId };
    await db.membership.createMany({
      data: [
        { userId: partnerId, ...scope, role: 'APPROVER' },
        { userId: reviewerId, ...scope, role: 'REVIEWER' },
        { userId: preparerId, ...scope, role: 'PREPARER' },
        { userId: billingId, ...scope, role: 'BILLING' },
      ],
    });
    await db.roleGrant.createMany({
      data: [
        { userId: partnerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: partnerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: partnerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'write' },
        { userId: partnerId, capability: 'REVIEW_RESOLVE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'review' },
        { userId: partnerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'lifecycle' },
        { userId: partnerId, capability: 'MATERIALITY_APPROVE', ...scope, grantedBy: reviewerId, grantedAt: pastGrant, reason: 'materiality' },
        { userId: reviewerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: reviewerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: reviewerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'write' },
        { userId: reviewerId, capability: 'REVIEW_RESOLVE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'review' },
        { userId: reviewerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'work' },
        { userId: preparerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: preparerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: preparerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'write' },
        { userId: billingId, capability: 'PRACTICE_MANAGE', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'billing' },
        { userId: billingId, capability: 'PRACTICE_POST', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'post' },
      ],
    });

    const partnerAssignmentId = randomUUID();
    await db.practiceStaffGradeAssignment.create({
      data: { firmId, userId: partnerId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: partnerId },
    });
    await db.engagementStaffAssignment.create({
      data: {
        id: partnerAssignmentId,
        ...scope,
        userId: partnerId,
        staffingLevel: 'ENGAGEMENT_PARTNER',
        membershipRole: 'APPROVER',
        assignedAt: pastGrant,
        assignedByUserId: reviewerId,
      },
    });

    // TB + Materiality
    const tbDoc = await db.document.create({
      data: { engagementId, key: 'lock/tb.csv', sha256: 'a'.repeat(64), filename: 'tb.csv' },
    });
    const tbImport = await db.tbImport.create({
      data: { ...scope, documentId: tbDoc.id, sha256: 'a'.repeat(64), status: 'FINALIZED', rowCount: 2 },
    });
    const taxonomy = await db.taxonomyVersion.create({
      data: { firmId, name: 'STE', version: 1, status: 'APPROVED', createdBy: reviewerId, approvedBy: partnerId, approvedAt: pastGrant },
    });
    const mappingApproval = await db.mappingApproval.create({
      data: { ...scope, importId: tbImport.id, taxonomyVersionId: taxonomy.id, digest: 'b'.repeat(64), rowCount: 2, approvedBy: reviewerId },
    });
    const publication = await db.balancePublication.create({
      data: {
        ...scope,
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
    await db.materialityAssessment.create({
      data: {
        ...scope,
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

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class DeliverablesLockModule {}
      Module({
        imports: [GovernanceServicesModule],
        controllers: [
          StaffSessionController,
          StaffSignInController,
          WorkspaceUiController, PortfolioUiController, AuditCompletionUiController, ...PERIOD_UI_CONTROLLERS,
          FieldworkProgramUiController,
          EarlyLockUiController,
          PlanningUiController,
          StatutoryMilestonesUiController,
          AuditDeliverablesAndAmendmentsUiController,
        ],
        providers: [StaffSessionGuard],
      })(DeliverablesLockModule);
      return DeliverablesLockModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    app.useGlobalInterceptors(new CorrelationContextInterceptor());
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
    const preparerHeaders = await sessionHeadersFor(preparerId);

    const req = (path: string, headers: Record<string, string>, body?: unknown) =>
      fetch(`${origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined || body instanceof FormData ? headers : { ...headers, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
      });

    // 1. Fieldwork program-options, program adoption, and ad-hoc insertion routes
    const optsRes = await req(`/api/ui/engagements/${engagementId}/fieldwork/program-options`, reviewerHeaders);
    assert.equal(optsRes.status, 200);
    const optsBody = (await optsRes.json()) as { options: { programCode: string; procedureCount: number }[] };
    assert.equal(optsBody.options[0]?.programCode, 'REV23-STD-AUDIT');
    assert.equal(optsBody.options[0]?.procedureCount, 165);

    const adoptRes = await req(`/api/ui/engagements/${engagementId}/fieldwork/program`, reviewerHeaders, {});
    assert.equal(adoptRes.status, 200);
    assert.equal(((await adoptRes.json()) as { procedureCount: number }).procedureCount, 165);

    for (const duePhase of ['PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION', 'PRE_SIGNING_REVIEW']) {
      const late = await req(`/api/ui/engagements/${engagementId}/fieldwork/ad-hoc`, reviewerHeaders, {
        areaCode: 'WF-20', procedureCode: 'ADHOC-REL-01', title: 'Confirm early lock checklist item.', duePhase,
      });
      assert.equal(late.status, 409);
    }
    const adhocRes = await req(`/api/ui/engagements/${engagementId}/fieldwork/ad-hoc`, reviewerHeaders, {
      areaCode: 'WF-20',
      procedureCode: 'ADHOC-REL-01',
      title: 'Confirm early lock checklist item.',
      duePhase: 'POST_SIGNING_BEFORE_RELEASE',
    });
    assert.equal(adhocRes.status, 200);

    // 2. Opinion + PNG specimens + HTTP deliverable sign & signature verification
    const uploadPng = async (path: string, bytes: Buffer) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'specimen.png');
      const res = await req(path, partnerHeaders, form);
      assert.equal(res.status, 200, await res.clone().text());
      return (await res.json()) as { value: string };
    };
    await uploadPng('/api/ui/signatures', png(220, 64));
    await uploadPng('/api/ui/firm-seal', png(120, 120));

    const opinion = await recordAuditOpinion(partnerId, engagementId, {
      opinionType: 'UNMODIFIED',
      basisOfOpinion: 'Financial statements present fairly under the approved materiality basis.',
    });

    await recordEqrApplicability(await import('@auditsphere/server'), { engagementId, partnerId });
    const signRes = await req(`/api/ui/deliverables/${opinion.id}/sign`, partnerHeaders, {});
    assert.equal(signRes.status, 200, await signRes.clone().text());
    const sigCheckRes = await req(`/api/ui/deliverables/${opinion.id}/signature`, reviewerHeaders);
    assert.equal(sigCheckRes.status, 200, await sigCheckRes.clone().text());
    const sigCheck = (await sigCheckRes.json()) as { signatureKind: string; state: string; thumbprintSha256: string };
    assert.equal(sigCheck.signatureKind, 'VISUAL');
    assert.equal(sigCheck.state, 'NOT_CERTIFICATE_SIGNED');
    assert.match(sigCheck.thumbprintSha256, /^[a-f0-9]{64}$/);

    // AC-35: corrupt the stored report bytes, then prove the verification route surfaces ALTERED
    // to staff instead of reporting a valid signature. Restore the exact bytes for later steps.
    const storedReport = await db.auditOpinionRecord.findUniqueOrThrow({
      where: { id: opinion.id },
      select: { reportBytes: true, reportDigest: true },
    });
    const originalReport = Buffer.from(storedReport.reportBytes);
    const corruptedReport = Buffer.from(originalReport);
    corruptedReport[0] = corruptedReport[0]! ^ 0xff;
    const corruptedDigest = sha256(corruptedReport);
    await db.$executeRawUnsafe('ALTER TABLE "AuditOpinionRecord" DISABLE TRIGGER USER');
    try {
      await db.auditOpinionRecord.update({
        where: { id: opinion.id },
        data: { reportBytes: corruptedReport, reportDigest: corruptedDigest },
      });
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "AuditOpinionRecord" ENABLE TRIGGER USER');
    }
    const alteredCheckRes = await req(`/api/ui/deliverables/${opinion.id}/signature`, reviewerHeaders);
    assert.equal(alteredCheckRes.status, 200, await alteredCheckRes.clone().text());
    const alteredCheck = (await alteredCheckRes.json()) as { state: string; message: string };
    assert.equal(alteredCheck.state, 'ALTERED');
    assert.match(alteredCheck.message, /no longer match/i);
    await db.$executeRawUnsafe('ALTER TABLE "AuditOpinionRecord" DISABLE TRIGGER USER');
    try {
      await db.auditOpinionRecord.update({
        where: { id: opinion.id },
        data: { reportBytes: originalReport, reportDigest: storedReport.reportDigest },
      });
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "AuditOpinionRecord" ENABLE TRIGGER USER');
    }
    const restoredCheckRes = await req(`/api/ui/deliverables/${opinion.id}/signature`, reviewerHeaders);
    assert.equal(restoredCheckRes.status, 200);
    assert.equal(((await restoredCheckRes.json()) as { state: string }).state, 'NOT_CERTIFICATE_SIGNED');

    // AC-30: the recorded report is a rendered PDF, and optional-unconfigured signing stays visual.
    assert.equal(originalReport.subarray(0, 5).toString('ascii'), '%PDF-');
    let completion = await getAuditCompletionWorkspace(reviewerId, engagementId);
    assert.deepEqual([completion.reportSigning.mode, completion.reportSigning.required, completion.reportSigning.ready], ['VISUAL', false, true]);
    assert.equal(completion.deliverables.find((d) => d.id === opinion.id)?.signatureKind, 'VISUAL');

    // AC-30: required-missing and configured-unusable certificates fail closed; a usable certificate signs
    // the report PDF, completion reports the certificate identity, and altered signed bytes fail validation.
    const signingDir = mkdtempSync(join(tmpdir(), 'audit-report-signing-'));
    const signingKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const dn = (common: string) => der.seq(
      der.set(der.seq(der.oid('2.5.4.6'), der.tlv(0x13, Buffer.from('QA')))),
      der.set(der.seq(der.oid('2.5.4.10'), der.tlv(0x0c, Buffer.from('QA Audit Firm')))),
      der.set(der.seq(der.oid('2.5.4.3'), der.tlv(0x0c, Buffer.from(common)))),
    );
    const algorithm = der.seq(der.oid('1.2.840.113549.1.1.11'), der.null());
    const tbs = der.seq(der.tlv(0xa0, der.int(2)), der.tlv(0x02, Buffer.from([0x00, 0x9a, 0x17])), algorithm,
      dn('Report Signing Partner'), der.seq(der.time(new Date('2026-01-01T00:00:00Z')), der.time(new Date('2027-12-31T23:59:59Z'))),
      dn('Report Signing Partner'), signingKeys.publicKey.export({ type: 'spki', format: 'der' }));
    const certificate = new X509Certificate(der.seq(tbs, algorithm, der.tlv(0x03, Buffer.concat([Buffer.from([0]), cryptoSign('sha256', tbs, signingKeys.privateKey)]))));
    const certificatePath = join(signingDir, 'report-signing.crt'), privateKeyPath = join(signingDir, 'report-signing.key'), otherKeyPath = join(signingDir, 'other.key');
    writeFileSync(certificatePath, certificate.toString());
    writeFileSync(privateKeyPath, signingKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(otherKeyPath, otherKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));

    process.env.REPORT_SIGNING_REQUIRED = 'true';
    delete process.env.REPORT_SIGNING_CERTIFICATE_PATH;
    delete process.env.REPORT_SIGNING_PRIVATE_KEY_PATH;
    const certifiedOpinion = await recordAuditOpinion(partnerId, engagementId, {
      opinionType: 'UNMODIFIED', basisOfOpinion: 'Certificate-signing acceptance report for the recorded audit opinion.',
    });
    const signWithTelemetry = async (stage: 'configuration' | 'signing' | 'verification' | null) => {
      const events: unknown[] = [];
      const original = console.error;
      console.error = (...args: unknown[]) => {
        if (typeof args[0] === 'string' && args[0].includes('report.signing_failed')) events.push(JSON.parse(args[0]));
        else original(...args);
      };
      try {
        const correlationId = randomUUID();
        const response = await req(`/api/ui/deliverables/${certifiedOpinion.id}/sign`,
          { ...partnerHeaders, 'x-correlation-id': correlationId }, {});
        assert.equal(response.headers.get('x-correlation-id'), correlationId);
        assert.deepEqual(events, stage ? [{ event: 'report.signing_failed', owner: 'application-operations',
          stage, correlationId }] : []);
        const expectedApprovals = stage ? 0 : 1;
        assert.equal(await db.auditReportSignatureApproval.count({ where: { opinionRecordId: certifiedOpinion.id } }), expectedApprovals);
        assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_REPORT_SIGNATURE_APPROVED',
          payload: { path: ['opinionRecordId'], equals: certifiedOpinion.id } } }), expectedApprovals);
        return response;
      } finally {
        console.error = original;
      }
    };
    const missingCertificate = await signWithTelemetry('configuration');
    assert.equal(missingCertificate.status, 409, await missingCertificate.clone().text());
    assert.match(await missingCertificate.text(), /REPORT_SIGNING_CERTIFICATE_INVALID: Certificate signing is required/);

    process.env.REPORT_SIGNING_REQUIRED = 'false';
    process.env.REPORT_SIGNING_CERTIFICATE_PATH = certificatePath;
    process.env.REPORT_SIGNING_PRIVATE_KEY_PATH = otherKeyPath;
    const unusableCertificate = await signWithTelemetry('configuration');
    assert.equal(unusableCertificate.status, 409, await unusableCertificate.clone().text());
    assert.match(await unusableCertificate.text(), /REPORT_SIGNING_CERTIFICATE_INVALID: The configured report-signing certificate could not be loaded/);

    process.env.REPORT_SIGNING_PRIVATE_KEY_PATH = privateKeyPath;
    // Target the compiled modules loaded by the isolated Nest fixture. Restore each before retrying.
    const signer = await import('../../../packages/server/dist/platform/pdf-signature-field.js');
    const verifier = await import('../../../packages/server/dist/platform/report-signing.js');
    for (const stage of ['signing', 'verification'] as const) {
      const fault = () => { throw new Error('Synthetic private provider detail'); };
      const probe = stage === 'signing' ? spyOn(signer, 'signPdf').mockImplementation(fault)
        : spyOn(verifier, 'verifyReportSignature').mockImplementation(fault);
      try {
        const rejected = await signWithTelemetry(stage);
        assert.equal(probe.mock.calls.length, 1);
        assert.equal(rejected.status, 500);
        assert.doesNotMatch(await rejected.text(), /Synthetic private provider detail/);
      } finally {
        probe.mockRestore();
      }
    }
    const unreadable = spyOn(verifier, 'verifyReportSignature').mockReturnValue({
      state: 'UNREADABLE', subject: null, thumbprintSha256: null, message: 'Synthetic private provider detail',
    });
    try {
      const rejected = await signWithTelemetry('verification');
      assert.equal(rejected.status, 409);
      const message = await rejected.text();
      assert.match(message, /REPORT_SIGNING_VALIDATION_FAILED/);
      assert.doesNotMatch(message, /Synthetic private provider detail/);
    } finally {
      unreadable.mockRestore();
    }
    const certifiedSign = await signWithTelemetry(null);
    assert.equal(certifiedSign.status, 200, await certifiedSign.clone().text());
    const certifiedCheck = await (await req(`/api/ui/deliverables/${certifiedOpinion.id}/signature`, reviewerHeaders)).json() as {
      signatureKind: string; state: string; subject: string | null; thumbprintSha256: string | null; message: string;
    };
    assert.equal(certifiedCheck.signatureKind, 'CERTIFICATE');
    assert.equal(certifiedCheck.state, 'VALID');
    assert.match(certifiedCheck.subject ?? '', /CN=Report Signing Partner/);
    assert.match(certifiedCheck.thumbprintSha256 ?? '', /^[a-f0-9]{64}$/);

    const certifiedReport = await db.auditOpinionRecord.findUniqueOrThrow({ where: { id: certifiedOpinion.id }, select: { reportBytes: true, reportDigest: true } });
    const certifiedApproval = await db.auditReportSignatureApproval.findFirstOrThrow({ where: { opinionRecordId: certifiedOpinion.id },
      select: { id: true, approvedAt: true, signedReportBytes: true, signedReportSha256: true } });
    assert.equal(Buffer.from(certifiedReport.reportBytes).subarray(0, 5).toString('ascii'), '%PDF-');
    assert.equal(Buffer.from(certifiedApproval.signedReportBytes).subarray(0, 5).toString('ascii'), '%PDF-');
    assert.notEqual(certifiedApproval.signedReportSha256, certifiedReport.reportDigest);
    assert.equal(sha256(Buffer.from(certifiedApproval.signedReportBytes)), certifiedApproval.signedReportSha256);

    completion = await getAuditCompletionWorkspace(reviewerId, engagementId);
    assert.deepEqual([completion.reportSigning.mode, completion.reportSigning.required, completion.reportSigning.ready], ['CERTIFICATE', false, true]);
    assert.match(completion.reportSigning.subject ?? '', /CN=Report Signing Partner/);
    assert.ok(completion.reportSigning.notAfter);
    const certifiedDeliverable = completion.deliverables.find((d) => d.id === certifiedOpinion.id);
    assert.equal(certifiedDeliverable?.signatureKind, 'CERTIFICATE');
    assert.match(certifiedDeliverable?.certificateSubject ?? '', /CN=Report Signing Partner/);

    await db.$executeRawUnsafe('ALTER TABLE "AuditReportSignatureApproval" DISABLE TRIGGER USER');
    try {
      const tampered = Buffer.from(certifiedApproval.signedReportBytes);
      const at = tampered.indexOf(Buffer.from('Certificate-signing acceptance report', 'latin1'));
      assert.ok(at > 0, 'the report basis text must be inside the signed PDF');
      tampered[at] = tampered[at]! ^ 0x01;
      await db.auditReportSignatureApproval.update({ where: { id: certifiedApproval.id },
        data: { signedReportBytes: tampered, signedReportSha256: sha256(tampered) } });
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "AuditReportSignatureApproval" ENABLE TRIGGER USER');
    }
    const alteredSigned = await (await req(`/api/ui/deliverables/${certifiedOpinion.id}/signature`, reviewerHeaders)).json() as { signatureKind: string; state: string; message: string };
    assert.equal(alteredSigned.signatureKind, 'CERTIFICATE');
    assert.equal(alteredSigned.state, 'ALTERED');
    assert.match(alteredSigned.message, /failed validation/i);
    await db.$executeRawUnsafe('ALTER TABLE "AuditReportSignatureApproval" DISABLE TRIGGER USER');
    try {
      await db.auditReportSignatureApproval.update({ where: { id: certifiedApproval.id },
        data: { signedReportBytes: certifiedApproval.signedReportBytes, signedReportSha256: certifiedApproval.signedReportSha256 } });
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "AuditReportSignatureApproval" ENABLE TRIGGER USER');
    }
    const restoredCertified = await (await req(`/api/ui/deliverables/${certifiedOpinion.id}/signature`, reviewerHeaders)).json() as { state: string };
    assert.equal(restoredCertified.state, 'VALID');
    delete process.env.REPORT_SIGNING_CERTIFICATE_PATH;
    delete process.env.REPORT_SIGNING_PRIVATE_KEY_PATH;
    delete process.env.REPORT_SIGNING_REQUIRED;

    // Every adopted procedure is submitted by the reviewer and independently reviewed by the partner.
    await driveWorkprogram(await import('@auditsphere/server'), {
      engagementId, preparerId: reviewerId, reviewerId: partnerId, through: 'POST_SIGNING_BEFORE_RELEASE',
    });

    // Authorize final report -> DELIVERABLE_RELEASE
    await applyLifecycleCommand(engagementId, partnerId, {
      command: 'AUTHORIZE_FINAL_REPORT',
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
    });

    // Seed verified LOR + FINAL_50 invoice for bundle assembly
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
      await tx.portalUser.create({ data: { id: portalUserId, email: 'client@lock.test', passwordHash: 'synthetic', mustChangePassword: false, active: true } });
      await tx.portalMembership.create({ data: { id: portalMembershipId, portalUserId, ...scope, version: 1, advanceClearedAt: pastGrant } });
      await tx.portalSession.createMany({
        data: [
          { id: oldPortalSessionId, portalUserId, tokenHash: sha256('old-s-lk'), csrfHash: sha256('old-c-lk'), mustChangePassword: true, revokedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) },
          { id: portalSessionId, portalUserId, tokenHash: sha256('new-s-lk'), csrfHash: sha256('new-c-lk'), mustChangePassword: false, expiresAt: new Date(Date.now() + 3_600_000) },
        ],
      });
      await tx.nativePortalPasswordRotation.create({ data: { portalUserId, oldSessionId: oldPortalSessionId, newSessionId: portalSessionId } });
      await tx.portalFirstSignInReceipt.create({ data: { id: firstSignInId, ...scope, portalUserId, membershipId: portalMembershipId, termsVersion: 'v1' } });
      await tx.nativePortalTermsConsent.create({ data: { receiptId: firstSignInId, portalUserId, portalSessionId, membershipVersion: 1, termsDigest: '1'.repeat(64) } });
    });

    const proposalId = randomUUID();
    const proposalTokenId = randomUUID();
    const presentedSnapshot = { revision: 1, service: 'FinancialStatementAudit', periodStart: '2026-01-01', periodEnd: '2026-12-31', totalAmount: '50000.00', currency: 'QAR' };
    const termsDigest = sha256(JSON.stringify(presentedSnapshot));
    await db.commercialProposal.create({
      data: {
        id: proposalId, ...scope, service: 'FinancialStatementAudit', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
        totalAmount: '50000.00', currency: 'QAR', status: 'ACCEPTED', revision: 1, presentedSnapshot,
        clientResponse: { acceptedByPortalUserId: portalUserId, tokenId: proposalTokenId, acceptedAt: pastGrant.toISOString(), revision: 1, termsDigest },
        createdBy: partnerId,
      },
    });
    await db.portalCredentialToken.create({
      data: {
        id: proposalTokenId, portalUserId, portalMembershipId, tokenHash: sha256('prop-tok-lk'), purpose: 'PROPOSAL_ACCEPTANCE',
        expiresAt: new Date(Date.now() + 86400_000), consumedAt: pastGrant, proposalId, proposalRevision: 1, termsDigest,
      },
    });
    await db.engagementLetterRecord.create({
      data: { ...scope, proposalId, letterText: 'ISA 210 engagement letter', issuedBy: partnerId },
    });
    await db.practiceAccount.createMany({
      data: [
        { firmId, code: '100', name: 'Cash', kind: 'ASSET' },
        { firmId, code: '120', name: 'Receivables', kind: 'ASSET' },
        { firmId, code: '200', name: 'Deferred revenue', kind: 'LIABILITY' },
      ],
    });
    await db.practicePeriod.create({ data: { firmId, startsOn: new Date('2000-01-01T00:00:00.000Z'), endsOn: new Date('2100-12-31T00:00:00.000Z') } });
    await approveFirmPostingPolicy(billingId, engagementId, { policyVersion: 'TEST-LOCK-V1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID() });
    await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'ADVANCE_50', dueOn: '2026-12-31' });
    await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'FINAL_50', dueOn: '2027-01-15' });

    await db.clientAcceptanceDecision.create({
      data: {
        id: acceptanceDecisionId, ...scope, decision: 'Accepted', serviceRoute: 'FinancialStatementAudit',
        generation: BigInt(1), path: 'NEW_CLIENT', rationale: 'Accepted', evaluationTemplateVersion: 'CE-1.1',
        evaluationSnapshotDigest: 'c'.repeat(64), decidedByUserId: partnerId, decidedAt: pastGrant,
      },
    });
    await db.engagementActivation.create({
      data: {
        id: activationId, ...scope, actorId: partnerId, actorGeneration: '1', requestId: randomUUID(),
        requestHash: 'd'.repeat(64), reviewBasis: 'e'.repeat(64), acceptanceDecisionId, acceptancePath: 'NEW_CLIENT',
        clientGeneration: BigInt(1), engagementGeneration: 1, resultGeneration: 2, activatedAt: pastGrant, evidence: {},
      },
    });
    const templateText = 'Management representation letter template for deliverables, early lock, and archive amendments integration test.';
    const templateSha256 = sha256(templateText);
    const draftContent = Buffer.alloc(240, 0x44);
    const draftSha256 = sha256(draftContent);
    const scanPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nSigned\n%%EOF\n', 'utf8');
    const scanSha256 = sha256(scanPdf);
    await db.nativeRepresentationPolicy.create({
      data: {
        id: repPolicyId, ...scope, activationId, templateText, templateSha256, templateVersion: 'LOCAL-REPRESENTATION-V1',
        approvalReference: 'REP-POLICY-001', approvalEvidenceSha256: '2'.repeat(64), authoredByUserId: reviewerId, approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3600_000), validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationMandate.create({
      data: {
        id: mandateId, ...scope, policyId: repPolicyId, membershipId: portalMembershipId, membershipVersion: 1,
        portalUserId, termsReceiptId: firstSignInId, termsDigest: '1'.repeat(64), authorityReference: 'BOARD-MANDATE-001',
        authorityEvidenceSha256: '3'.repeat(64), approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3600_000), validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationDraft.create({
      data: {
        id: draftId, ...scope, policyId: repPolicyId, activationId, version: 1, artifactDate: new Date('2026-12-18'),
        templateSha256, sourceDigest: '4'.repeat(64), sourceModel: { synthetic: true }, artifactSha256: draftSha256, content: draftContent,
        fileName: `representation-letter-${draftId}-v1.docx`, actorUserId: reviewerId, actorSessionId: randomUUID(), actorEpoch: BigInt(1),
        requestId: draftId, reviewBasis: '5'.repeat(64), requestHash: '6'.repeat(64), receipt: { draftId }, createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationDisclosure.create({
      data: {
        id: disclosureId, ...scope, draftId, mandateId, membershipId: portalMembershipId, membershipVersion: 1,
        portalUserId, termsReceiptId: firstSignInId, artifactSha256: draftSha256, sourceDigest: '4'.repeat(64),
        actorUserId: reviewerId, actorSessionId: randomUUID(), actorEpoch: BigInt(1), requestId: disclosureId,
        reviewBasis: '7'.repeat(64), requestHash: '8'.repeat(64), receipt: { disclosureId }, createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationAcknowledgement.create({
      data: { id: ackId, ...scope, reviewId: disclosureId, portalUserId, portalSessionId, artifactSha256: draftSha256, reviewed: true, createdAt: pastGrant },
    });
    await db.staffCertification.create({
      data: { id: certId, firmId, userId: partnerId, name: 'CPA', issuer: 'QFCRA', recordedAt: pastGrant, recordedByUserId: reviewerId },
    });
    await db.staffCertificationReview.create({
      data: {
        id: certReviewId, firmId, certificationId: certId, revision: BigInt(1), requestId: randomUUID(), requestDigest: '9'.repeat(64),
        subjectUserId: partnerId, sourceName: 'CPA', sourceIssuer: 'QFCRA', sourceRecordedAt: pastGrant, sourceRecordedByUserId: reviewerId,
        sourceDigest: 'a'.repeat(64), decision: 'VERIFIED', reviewedByUserId: adminId, reviewedAt: pastGrant, evidenceReference: 'CERT-1', reason: 'Verified',
      },
    });
    await db.engagementStaffingChange.create({
      data: {
        id: staffChangeId, firmId, engagementId, assignmentId: partnerAssignmentId, targetUserId: partnerId, actorId: reviewerId,
        actorGeneration: '1', requestId: randomUUID(), action: 'ASSIGN', requestHash: 'b'.repeat(64), reviewBasis: 'c'.repeat(64), previewJson: '{}', createdAt: pastGrant,
      },
    });
    await db.nativeRepresentationScanPolicy.create({
      data: {
        id: scanPolicyId, ...scope, representationPolicyId: repPolicyId, mandateId, assignmentId: partnerAssignmentId,
        assignmentReceiptId: staffChangeId, certificationId: certId, certificationReviewId: certReviewId, certificationSourceDigest: 'a'.repeat(64),
        authorizedSignatory: 'Authorized Client Signatory', signatoryAuthorityDigest: '3'.repeat(64), approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3600_000), validUntil: new Date(Date.now() + 86400_000),
      },
    });
    await db.nativeRepresentationScan.create({
      data: {
        id: scanId, ...scope, policyId: scanPolicyId, deliverableId: draftId, reviewId: disclosureId, acknowledgementId: ackId,
        mandateId, membershipId: portalMembershipId, membershipVersion: 1, consentReceiptId: firstSignInId,
        actorPortalUserId: portalUserId, actorPortalSessionId: portalSessionId, letterSha256: draftSha256, sourceDigest: '4'.repeat(64),
        scanSha256, signatory: 'Authorized Client Signatory', content: scanPdf, uploadedAt: pastGrant,
      },
    });
    await db.nativeRepresentationScanVerification.create({
      data: {
        id: scanVerificationId, ...scope, scanId, policyId: scanPolicyId, assignmentId: partnerAssignmentId, assignmentReceiptId: staffChangeId,
        certificationId: certId, certificationReviewId: certReviewId, actorUserId: partnerId, actorSessionId: randomUUID(), actorEpoch: BigInt(0),
        letterSha256: draftSha256, scanSha256, signatoryAuthorityDigest: '3'.repeat(64),
        reason: 'Partner verified signed management representation scan against letter hash', reviewed: true,
        verifiedAt: new Date(), receipt: { verificationId: scanVerificationId },
      },
    });

    // A later retained signature for another opinion cannot replace the authorized report.
    const otherApproval = await db.auditReportSignatureApproval.findFirstOrThrow({
      where: { ...scope, opinionRecordId: opinion.id },
    });
    assert.notEqual(otherApproval.signedReportSha256, certifiedApproval.signedReportSha256);
    await db.auditReportSignatureApproval.create({ data: {
      ...otherApproval, certificateEvidence: undefined, id: randomUUID(), requestKey: randomUUID(),
      approvedAt: new Date(certifiedApproval.approvedAt.getTime() + 86_400_000),
    } });

    // 3. Assemble 5-part bundle via HTTP
    const completionRequest = async (stage: string | null, path: string, body: unknown) => {
      const correlationId = randomUUID();
      const response = await checkCompletionEvent(stage, correlationId, () =>
        req(`/api/ui/engagements/${engagementId}/${path}`, { ...partnerHeaders, 'x-correlation-id': correlationId }, body));
      assert.equal(response.headers.get('x-correlation-id'), correlationId);
      return response;
    };
    assert.equal((await completionRequest(null, 'completion/bundle', { statementsReviewed: false })).status, 400);
    const bundle = { statementsReviewed: true };
    await db.$executeRaw`ALTER TABLE "AuditDeliverableRelease" ADD CONSTRAINT fixture_refuse_bundle CHECK (false) NOT VALID`;
    const failedBundle = await completionRequest('bundle', 'completion/bundle', bundle);
    assert.equal(failedBundle.status, 500);
    assert.equal((await failedBundle.json()).code, 'outcome.unknown');
    assert.equal(await db.auditDeliverableRelease.count({ where: { engagementId } }), 0);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_DELIVERABLE_RELEASED' } }), 0);
    await db.$executeRaw`ALTER TABLE "AuditDeliverableRelease" DROP CONSTRAINT fixture_refuse_bundle`;
    const bundleRes = await completionRequest(null, 'completion/bundle', bundle);
    assert.equal(bundleRes.status, 200, await bundleRes.clone().text());
    const release = (await bundleRes.json()) as { id: string };

    const checkSignedReport = (workspace: typeof completion) => {
      assert.equal(workspace.freeze?.reportSignedAt, certifiedApproval.approvedAt.toISOString());
      const report = workspace.deliverables.find(d => d.id === certifiedOpinion.id);
      assert.equal(report?.signatureKind, 'CERTIFICATE');
      assert.equal(report?.contentSha256, certifiedApproval.signedReportSha256);
    };
    checkSignedReport(await getAuditCompletionWorkspace(partnerId, engagementId));

    // Seed REVIEWED RecordsArchive to confirm early-lock freezes it too
    const archiveId = randomUUID();
    await db.recordsArchive.create({
      data: {
        id: archiveId, ...scope, releaseId: release.id, profileId: 'FSA_STATUTORY_ARCHIVE',
        profileVersion: 1, status: 'REVIEWED', createdByUserId: partnerId, createdAt: new Date(),
      },
    });

    // Native 7-phase workflow check at DELIVERABLE_RELEASE
    assert.equal((await req(`/api/ui/engagements/${engagementId}/workflow`, preparerHeaders)).status, 403);
    const releaseWorkflowRes = await req(`/api/ui/engagements/${engagementId}/workflow`, partnerHeaders);
    assert.equal(releaseWorkflowRes.status, 200, await releaseWorkflowRes.clone().text());
    const releaseWorkflow = (await releaseWorkflowRes.json()) as {
      canonicalStage: string; currentPhase: string; canonicalLabel: string;
      auditContext: { staffing: { role: string; name: string }[] };
      evidenceGate: { command: string; unmet: string[] } | null;
      postRelease: {
        signedReportSha256: string | null; releaseId: string | null; bundleManifestSha256: string | null;
        archiveDeadline: { deadlineId: string | null; deadlineState: string | null; overdue: boolean } | null;
        localArchiveStatus: string | null; localManifestSha256: string | null;
        secondarySharePointStatus: string; amendmentCount: number; latestAmendmentStatus: string | null; readOnly: boolean;
      } | null;
    };
    assert.equal(releaseWorkflow.canonicalStage, 'DELIVERABLE_RELEASE');
    assert.equal(releaseWorkflow.currentPhase, 'REPORT_DELIVERY');
    assert.equal(releaseWorkflow.canonicalLabel, 'Report & delivery');
    assert.equal(releaseWorkflow.evidenceGate?.command, 'RELEASE_FINAL_PACKAGE');
    assert.equal(releaseWorkflow.postRelease?.signedReportSha256, certifiedApproval.signedReportSha256);
    assert.equal(releaseWorkflow.postRelease?.readOnly, false);
    assert.ok(releaseWorkflow.auditContext.staffing.some((m) => m.name === 'Partner User'));

    const checkArchiveScreen = async (stage: 'pending' | 'countdown' | 'frozen', lockedAt?: Date) => {
      if (process.env['RUN_ARCHIVE_CLOCK_BROWSER'] !== '1') return;
      const { sessionToken } = await createStaffSession(partnerId);
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/admin-project-progress.config.ts', '--grep', 'Partner sees the signature deadline',
          '--output', 'dist/parity-archive-clock-' + stage], {
          stdio: 'inherit', env: { ...process.env, ADMIN_PROJECT_PROGRESS_ORIGIN: origin,
            ADMIN_PROJECT_PROGRESS_STAFF_COOKIE: `${STAFF_SESSION_COOKIE}=${sessionToken}`,
            ARCHIVE_CLOCK_STAGE: stage, ARCHIVE_CLOCK_LOCKED_AT: lockedAt?.toISOString(),
            ARCHIVE_CLOCK_ENGAGEMENT: engagementId, ARCHIVE_CLOCK_APPROVAL: certifiedApproval.approvedAt.toISOString() },
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Archive clock Chromium check failed.')));
      });
    };
    await checkArchiveScreen('pending');

    const operationalDay = Math.floor(Date.now() / 86_400_000);
    const dueTaskId = await createWorkflowTask({ firmId, userId: partnerId }, engagementId, {
      title: 'Review the operational archive index', phase: 'ARCHIVE_CLOSE', ordinal: 1,
      dueDate: operationalDay - 2, plannedEffortMinutes: null, assigneeUserId: null,
      mappingVersionId: null, fsliCode: null, assignedRole: null, idempotencyKey: randomUUID(),
    });
    const neighbour = await db.engagement.create({ data: {
      firmId, clientId, name: 'Separate active engagement for calendar paging', serviceRoute: 'FinancialStatementAudit',
      periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
    }, select: { id: true } });
    await db.membership.create({ data: { firmId, clientId, engagementId: neighbour.id, userId: reviewerId, role: 'REVIEWER' } });
    await db.roleGrant.create({ data: { firmId, clientId, engagementId: neighbour.id, userId: reviewerId,
      capability: 'FIELDWORK_WRITE', grantedBy: partnerId, grantedAt: pastGrant, reason: 'Calendar fixture' } });
    const nextPageTasks: string[] = [];
    for (let i = 1; i <= 26; i++) {
      nextPageTasks.push(await createWorkflowTask({ firmId, userId: reviewerId }, neighbour.id, {
        title: `Active engagement calendar task ${i}`, phase: 'AUDIT_PLANNING', ordinal: i,
        dueDate: operationalDay - 1, plannedEffortMinutes: null, assigneeUserId: null,
        mappingVersionId: null, fsliCode: null, assignedRole: null, idempotencyKey: randomUUID(),
      }));
    }
    nextPageTasks.sort();
    const calendarPage = async (page: number) => {
      const response = await req(`/api/ui/portfolio/deadlines?days=7&timing=overdue&page=${page}`, reviewerHeaders);
      assert.equal(response.status, 200, await response.clone().text());
      const body = await response.json() as { page: number; hasMore: boolean; items: Array<{ sourceId: string }> };
      assert.equal(body.page, page);
      return { ids: body.items.map(item => item.sourceId), hasMore: body.hasMore };
    };
    await applyLifecycleCommand(engagementId, partnerId, {
      command: 'RELEASE_FINAL_PACKAGE',
      expectedVersion: 2,
      idempotencyKey: randomUUID(),
    });

    // Native 7-phase workflow check at COMPLIANCE_COUNTDOWN
    const countdownWorkflowRes = await req(`/api/ui/engagements/${engagementId}/workflow`, reviewerHeaders);
    assert.equal(countdownWorkflowRes.status, 200, await countdownWorkflowRes.clone().text());
    const countdownWorkflow = (await countdownWorkflowRes.json()) as typeof releaseWorkflow;
    assert.equal(countdownWorkflow.canonicalStage, 'COMPLIANCE_COUNTDOWN');
    assert.equal(countdownWorkflow.currentPhase, 'ARCHIVE_CLOSE');
    assert.equal(countdownWorkflow.canonicalLabel, 'Compliance countdown');
    assert.equal(countdownWorkflow.evidenceGate?.command, 'LOCK_ARCHIVE');
    assert.equal(countdownWorkflow.postRelease?.releaseId, release.id);
    assert.equal(countdownWorkflow.postRelease?.signedReportSha256, certifiedApproval.signedReportSha256);
    assert.ok(countdownWorkflow.postRelease?.bundleManifestSha256);
    assert.equal(countdownWorkflow.postRelease?.archiveDeadline?.deadlineState, 'SCHEDULED');
    assert.equal(countdownWorkflow.postRelease?.secondarySharePointStatus, 'NOT_CONFIGURED');
    assert.equal(countdownWorkflow.postRelease?.readOnly, false);
    const deadlineId = countdownWorkflow.postRelease?.archiveDeadline?.deadlineId;
    assert.ok(deadlineId);
    const deadline = await db.scheduledDeadline.findUniqueOrThrow({ where: { id: deadlineId } });
    // A newer informational row must not replace the enforcement clock on reload.
    await db.scheduledDeadline.create({ data: {
      ...scope, eventType: deadline.eventType, classification: 'INFORMATIONAL', idempotencyKey: randomUUID(),
      dueAt: new Date(deadline.dueAt.getTime() + 86_400_000), payload: { fixture: 'archive reminder' },
    } });
    // A sealed records profile is not a successful engagement lock.
    await db.recordsArchive.create({ data: {
      ...scope, id: randomUUID(), releaseId: release.id, profileId: 'FSA_STATUTORY_ARCHIVE',
      profileVersion: 3, status: 'FROZEN', createdByUserId: partnerId, createdAt: new Date(),
    } });
    const countdownCompletion = await getAuditCompletionWorkspace(partnerId, engagementId);
    checkSignedReport(countdownCompletion);
    assert.equal(countdownCompletion.freeze?.state, 'SCHEDULED');
    assert.equal(countdownCompletion.freeze?.frozenAt, null);
    assert.equal(countdownCompletion.freeze?.signaturePolicyDueAt, deadline.dueAt.toISOString());
    await checkArchiveScreen('countdown');
    const deadlineReminders = `/api/ui/engagements/${engagementId}/deadline-reminders`;
    const beforeFreeze = await req(deadlineReminders, reviewerHeaders);
    assert.equal(beforeFreeze.status, 200, await beforeFreeze.clone().text());
    const activeReminders = await beforeFreeze.json() as { items: Array<{ sourceId: string; tone: string }> };
    assert.ok(activeReminders.items.some(item => item.sourceId === dueTaskId && item.tone === 'OVERDUE'));
    assert.deepEqual(await calendarPage(0), { ids: [dueTaskId, ...nextPageTasks.slice(0, 24)], hasMore: true });
    assert.deepEqual(await calendarPage(1), { ids: nextPageTasks.slice(24), hasMore: false });

    const checkUnverifiedFreeze = async () => {
      const readiness = await req(`/api/ui/engagements/${engagementId}/early-lock/readiness`, partnerHeaders);
      const completion = await req(`/api/ui/engagements/${engagementId}/completion`, partnerHeaders);
      const workflow = await req(`/api/ui/engagements/${engagementId}/workflow`, partnerHeaders);
      const before = await db.auditArchiveAmendment.count({ where: scope });
      const request = await req(`/api/ui/engagements/${engagementId}/amendments`, reviewerHeaders, {
        reason: 'Supplementary record without a verified freeze.',
      });
      assert.deepEqual([readiness.status, completion.status, workflow.status, request.status], [409, 409, 400, 409]);
      for (const response of [readiness, completion, request]) assert.equal((await response.json()).code, 'archive.freeze-unverified');
      assert.equal((await workflow.json()).code, 'gate.blocked');
      assert.equal(await db.auditArchiveAmendment.count({ where: scope }), before);
      assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'ARCHIVED_READ_ONLY');
    };
    // A state-only import cannot establish a freeze receipt.
    await db.engagement.update({ where: { id: engagementId }, data: { state: 'ARCHIVED_READ_ONLY' } });
    try { await checkUnverifiedFreeze(); }
    finally { await changeClosedFile(db, tx => tx.engagement.update({ where: { id: engagementId }, data: { state: 'COMPLIANCE_COUNTDOWN' } })); }

    // 4. Early lock readiness & execution
    assert.equal((await req(`/api/ui/engagements/${engagementId}/early-lock/readiness`, reviewerHeaders)).status, 403);
    const readinessRes = await req(`/api/ui/engagements/${engagementId}/early-lock/readiness`, partnerHeaders);
    assert.equal(readinessRes.status, 200);
    const readiness = (await readinessRes.json()) as {
      freezeId: string; revision: number; state: string; archiveReadinessDigest: string | null; blockers: string[];
    };
    assert.equal(readiness.state, 'SCHEDULED');
    assert.equal(readiness.freezeId, deadline.id);
    assert.equal(readiness.revision, 3);
    assert.deepEqual(readiness.blockers, []);
    assert.ok(readiness.archiveReadinessDigest);

    // Stale digest refused
    const staleLockRes = await completionRequest(null, 'early-lock', {
      expectedRevision: String(readiness.revision),
      partnerConfirmed: true,
      rationale: 'Lock early',
      archiveReadinessDigest: '0'.repeat(64),
    });
    assert.equal(staleLockRes.status, 409);
    assert.equal((await staleLockRes.json()).code, 'generation.stale');

    const lockRequest = {
      expectedRevision: String(readiness.revision),
      partnerConfirmed: true,
      rationale: 'Partner early compliance lock after complete file assembly',
      archiveReadinessDigest: readiness.archiveReadinessDigest,
    };
    await db.$executeRaw`ALTER TABLE "RecordsArchive" ADD CONSTRAINT fixture_refuse_freeze CHECK (status <> 'FROZEN') NOT VALID`;
    const failedLock = await completionRequest('manual-freeze', 'early-lock', lockRequest);
    assert.equal(failedLock.status, 500);
    assert.equal((await failedLock.json()).code, 'outcome.unknown');
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'COMPLIANCE_COUNTDOWN');
    assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'REVIEWED');
    assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'LOCK_ARCHIVE' } }), 0);
    await db.$executeRaw`ALTER TABLE "RecordsArchive" DROP CONSTRAINT fixture_refuse_freeze`;
    const lockRes = await completionRequest(null, 'early-lock', lockRequest);
    assert.equal(lockRes.status, 200, await lockRes.clone().text());
    const lockBody = (await lockRes.json()) as { state: string; version: number; frozenArchives: number };
    assert.equal(lockBody.state, 'ARCHIVED_READ_ONLY');
    assert.equal(lockBody.frozenArchives, 1);
    const lockTransition = await db.engagementTransition.findFirstOrThrow({
      where: { engagementId, command: 'LOCK_ARCHIVE', version: readiness.revision },
      select: { evidence: true, createdAt: true },
    });
    const lockAudit = await db.auditEvent.findFirstOrThrow({
      where: { engagementId, action: 'LIFECYCLE_LOCK_ARCHIVE' },
      select: { payload: true },
    });
    for (const record of [lockTransition.evidence, lockAudit.payload]) {
      assert.ok(record && typeof record === 'object' && !Array.isArray(record));
      assert.equal(record['frozenArchives'], lockBody.frozenArchives);
    }
    assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'FROZEN');
    await checkArchiveScreen('frozen', lockTransition.createdAt);
    const afterFreeze = await req(deadlineReminders, reviewerHeaders);
    assert.equal(afterFreeze.status, 200, await afterFreeze.clone().text());
    const { asOfDateUtc, ...frozenReminders } = await afterFreeze.json() as { asOfDateUtc: string; engagementId: string; items: unknown[]; truncated: boolean };
    assert.match(asOfDateUtc, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(frozenReminders, { engagementId, items: [], truncated: false });
    assert.equal((await db.workTask.findUniqueOrThrow({ where: { id: dueTaskId } })).status, 'OPEN');
    assert.deepEqual(await calendarPage(0), { ids: nextPageTasks.slice(0, 25), hasMore: true });
    assert.deepEqual(await calendarPage(1), { ids: nextPageTasks.slice(25), hasMore: false });

    // 5. Post-archive linked amendments (request -> independent approve -> close)
    const reqAmendRes = await req(`/api/ui/engagements/${engagementId}/amendments`, reviewerHeaders, {
      reason: 'Supplementary regulatory cover note cross-reference.',
    });
    assert.equal(reqAmendRes.status, 200, await reqAmendRes.clone().text());
    const amendment = (await reqAmendRes.json()) as { id: string };

    // Reviewer cannot approve; Partner self-requested amendment cannot be self-approved
    assert.equal((await req(`/api/ui/amendments/${amendment.id}/approve`, reviewerHeaders, {})).status, 403);
    const partnerSelfAmend = (await (await req(`/api/ui/engagements/${engagementId}/amendments`, partnerHeaders, {
      reason: 'Partner supplementary filing request.',
    })).json()) as { id: string };
    const selfApproveRes = await req(`/api/ui/amendments/${partnerSelfAmend.id}/approve`, partnerHeaders, {});
    assert.equal(selfApproveRes.status, 409);
    assert.equal((await selfApproveRes.json()).code, 'AMENDMENT_SELF_APPROVAL_FORBIDDEN');

    // Cannot close before approval
    assert.equal((await req(`/api/ui/amendments/${amendment.id}/close`, partnerHeaders, {})).status, 409);

    const approveRes = await req(`/api/ui/amendments/${amendment.id}/approve`, partnerHeaders, {});
    assert.equal(approveRes.status, 200, await approveRes.clone().text());
    const approvedEv = (await approveRes.json()) as { id: string; kind: string };
    assert.equal(approvedEv.kind, 'APPROVED');

    const closeRes = await req(`/api/ui/amendments/${amendment.id}/close`, partnerHeaders, {});
    assert.equal(closeRes.status, 200, await closeRes.clone().text());
    const closedEv = (await closeRes.json()) as { id: string; kind: string };
    assert.equal(closedEv.kind, 'CLOSED');

    // Duplicate close refused
    assert.equal((await req(`/api/ui/amendments/${amendment.id}/close`, partnerHeaders, {})).status, 409);
    // Original archive stays FROZEN
    assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'FROZEN');

    // This disposable fixture holds another bundle/records set, but no final-release or
    // lock transition refers to it. Timestamps alone must never replace the retained evidence.
    const originalBundle = await db.auditDeliverableRelease.findUniqueOrThrow({ where: { id: release.id } });
    const otherReleaseId = randomUUID();
    const otherManifest = { fixture: 'not selected by the final-release transition' };
    const later = new Date(Date.now() + 1_000);
    await changeClosedFile(db, tx => tx.auditDeliverableRelease.create({ data: {
      ...scope, id: otherReleaseId, signatureApprovalId: otherApproval.id,
      representationScanVerificationId: originalBundle.representationScanVerificationId,
      finalInvoiceId: originalBundle.finalInvoiceId, bundleManifestJson: otherManifest,
      bundleManifestSha256: sha256(JSON.stringify(otherManifest)), portalUploadsFrozenAt: later,
      issuedByUserId: partnerId, issuedAt: later, requestKey: randomUUID(),
    } }));
    await db.recordsArchive.create({ data: {
      ...scope, id: randomUUID(), releaseId: otherReleaseId, profileId: 'FSA_STATUTORY_ARCHIVE',
      profileVersion: 2, status: 'OPEN', createdByUserId: partnerId, createdAt: later,
    } });
    await db.scheduledDeadline.create({ data: {
      ...scope, eventType: deadline.eventType, classification: deadline.classification,
      idempotencyKey: randomUUID(), dueAt: deadline.dueAt, createdAt: later,
      correlationId: randomUUID(), payload: { engagementId, finalReleaseTransitionId: randomUUID() },
    } });

    // Each displayed digest must identify the exact ZIP the partner can download.
    const archivedCompletion = await getAuditCompletionWorkspace(partnerId, engagementId);
    checkSignedReport(archivedCompletion);
    assert.equal(archivedCompletion.freeze?.state, 'FROZEN');
    assert.equal(archivedCompletion.freeze?.deadlineId, deadlineId);
    assert.equal(archivedCompletion.freeze?.frozenAt, lockTransition.createdAt.toISOString());
    for (const id of [release.id, otherReleaseId]) {
      const download = await downloadDeliverableBundleForStaff(partnerId, id);
      assert.equal(archivedCompletion.bundles.bundles.find(bundle => bundle.id === id)?.sha256, sha256(download.bytes));
    }

    // Native 7-phase workflow check at ARCHIVED_READ_ONLY
    const archivedWorkflowRes = await req(`/api/ui/engagements/${engagementId}/workflow`, partnerHeaders);
    assert.equal(archivedWorkflowRes.status, 200, await archivedWorkflowRes.clone().text());
    const archivedWorkflow = (await archivedWorkflowRes.json()) as typeof releaseWorkflow;
    assert.equal(archivedWorkflow.canonicalStage, 'ARCHIVED_READ_ONLY');
    assert.equal(archivedWorkflow.currentPhase, 'ARCHIVE_CLOSE');
    assert.equal(archivedWorkflow.canonicalLabel, 'Archived (read-only)');
    assert.equal(archivedWorkflow.evidenceGate, null);
    assert.equal(archivedWorkflow.postRelease?.readOnly, true);
    assert.equal(archivedWorkflow.postRelease?.signedReportSha256, certifiedApproval.signedReportSha256);
    assert.equal(archivedWorkflow.postRelease?.releaseId, release.id);
    assert.equal(archivedWorkflow.postRelease?.bundleManifestSha256, originalBundle.bundleManifestSha256);
    assert.equal(archivedWorkflow.postRelease?.archiveDeadline?.deadlineId, deadlineId);
    assert.equal(archivedWorkflow.postRelease?.localArchiveStatus, 'FROZEN');
    assert.equal(archivedWorkflow.postRelease?.secondarySharePointStatus, 'NOT_CONFIGURED');
    assert.equal(archivedWorkflow.postRelease?.amendmentCount, 2);
    // partnerSelfAmend is the most recently requested amendment (self-approval rejected).
    assert.equal(archivedWorkflow.postRelease?.latestAmendmentStatus, 'REQUESTED');

    const pending = [];
    for (const reason of ['Supplementary report appendix.', 'Supplementary evidence reference.']) {
      const response = await req(`/api/ui/engagements/${engagementId}/amendments`, reviewerHeaders, { reason });
      assert.equal(response.status, 200);
      pending.push((await response.json()).id as string);
    }
    assert.equal((await req(`/api/ui/amendments/${pending[1]}/approve`, partnerHeaders, {})).status, 200);
    const currentRelease = await db.engagementTransition.findFirstOrThrow({
      where: { engagementId, command: 'RELEASE_FINAL_PACKAGE' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    // An inconsistent latest receipt must not fall back to the older valid lock.
    await db.engagementTransition.create({ data: { engagementId, actorId: partnerId, command: 'LOCK_ARCHIVE',
      fromState: 'COMPLIANCE_COUNTDOWN', toState: 'ARCHIVED_READ_ONLY', version: currentRelease.version,
      evidence: { finalReleaseTransitionId: currentRelease.id }, createdAt: new Date(lockTransition.createdAt.getTime() + 1000) } });
    await checkUnverifiedFreeze();

    for (const [index, action] of ['approve', 'close'].entries()) {
      const response = await req(`/api/ui/amendments/${pending[index]}/${action}`, partnerHeaders, {});
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, 'archive.freeze-unverified');
    }
    assert.equal(await db.auditArchiveAmendmentEvent.count({ where: { amendmentId: { in: pending } } }), 1);

    // 6. Append-only DB immutability triggers
    await assert.rejects(
      db.$executeRaw`UPDATE "AuditArchiveAmendment" SET reason = 'TAMPERED' WHERE id = ${amendment.id}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "AuditArchiveAmendmentEvent" WHERE id = ${closedEv.id}::uuid`,
      /append-only/,
    );
  } finally {
    await disconnect?.();
    await app?.close();
    await container.stop();
  }
});

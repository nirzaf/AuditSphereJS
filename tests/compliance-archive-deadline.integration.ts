import { setSystemTime } from 'bun:test';
import { sampleArchiveDeadlines } from '../packages/server/src/platform/observability/archive-deadlines.js';
import { OperationalMetrics } from '../packages/server/src/platform/observability/metrics.js';
import { checkCompletionEvent } from './integration/completion-telemetry.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { driveWorkprogram } from './integration/workprogram.js';
import { recordEqrApplicability } from './integration/eqr.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

test('[AC-48] [AC-34] 60-day compliance archive deadline schedules on RELEASE_FINAL_PACKAGE, defers on hold, locks to ARCHIVED_READ_ONLY, and freezes reviewed archives', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere')
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .start();
  let disconnect: (() => Promise<void>) | undefined;
  let httpApp: { close(): Promise<void> } | undefined;

  try {
    const uri = container.getConnectionUri();
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      SERVICE_NAME: 'integration',
      DATABASE_URL: uri,
      MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true',
      DEV_AUTH_TOKEN: 'compliance-deadline-token',
      AUTH_PROVIDER: 'development',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    const roleDir = mkdtempSync(resolve(tmpdir(), 'archive-worker-'));
    try {
      writeFileSync(resolve(roleDir, '.env'), '', { mode: 0o600 });
      execFileSync(process.execPath, ['--no-env-file', resolve('packages/server/scripts/provision-local-roles.ts')], {
        cwd: roleDir, timeout: 45_000, stdio: 'ignore',
        env: { PATH: process.env.PATH, MIGRATION_DATABASE_URL: uri },
      });
    } finally {
      rmSync(roleDir, { recursive: true, force: true });
    }
    Object.assign(process.env, env);

    const [
      {
        approveFirmPostingPolicy,
        applyLifecycleCommand, runWithCorrelationId,
        approveReportSignature,
        auditFinalReleaseEvidence,
        COMPLIANCE_ARCHIVE_LOCK_DAYS,
        COMPLIANCE_ARCHIVE_LOCK_EVENT,
        db,
        Decimal6,
        enforceComplianceArchiveDeadline,
        getAuditCompletionWorkspace,
        EarlyLockService,
        SystemClock,
        issueAuditRelease,
        issueInvoice,
        materialityInputHash,
        materialityPolicyVersion,
        recordAuditOpinion,
        reviewProcedureWork,
        setProcedureApplicability,
        submitProcedureWork,
        createStaffSession,
        staffXsrfToken,
        STAFF_SESSION_COOKIE,
        STAFF_XSRF_COOKIE,
      },
      { createScheduledDeadlineProcessor, enqueueDueDeadlines },
      { dispatchPendingOutbox },
    ] = await Promise.all([
      import('@auditsphere/server'),
      import('../packages/server/src/platform/scheduler.js'),
      import('../packages/server/src/platform/outbox.js'),
    ]);
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const partnerId = randomUUID();
    const reviewerId = randomUUID();
    const billingId = randomUUID();
    const adminId = randomUUID();
    const pastGrant = new Date(Date.now() - 60_000);

    await db.firm.create({ data: { id: firmId, name: 'Deadline Firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Deadline Client WLL' } });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Compliance Countdown Engagement',
        serviceRoute: 'FinancialStatementAudit',
        periodStart: new Date('2026-01-01'),
        periodEnd: new Date('2026-12-31'),
        state: 'PARTNER_APPROVAL',
        version: 1,
      },
    });
    await db.user.createMany({
      data: [
        { id: partnerId, email: 'partner@deadline.test', displayName: 'Partner User', role: 'APPROVER' },
        { id: reviewerId, email: 'reviewer@deadline.test', displayName: 'Reviewer User', role: 'REVIEWER' },
        { id: billingId, email: 'billing@deadline.test', displayName: 'Billing User', role: 'BILLING' },
        { id: adminId, email: 'admin@deadline.test', displayName: 'Admin User', role: 'ADMIN' },
      ],
    });
    const scope = { firmId, clientId, engagementId };
    await db.membership.createMany({
      data: [
        { userId: partnerId, ...scope, role: 'APPROVER' },
        { userId: reviewerId, ...scope, role: 'REVIEWER' },
        { userId: billingId, ...scope, role: 'BILLING' },
      ],
    });
    await db.roleGrant.createMany({
      data: [
        { userId: partnerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: partnerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'lifecycle' },
        { userId: partnerId, capability: 'MATERIALITY_APPROVE', ...scope, grantedBy: reviewerId, grantedAt: pastGrant, reason: 'materiality' },
        { userId: reviewerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'workprogram' },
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

    // TB + Materiality + Opinion + D08 Specimen
    const tbDoc = await db.document.create({
      data: { engagementId, key: 'deadline/tb.csv', sha256: 'a'.repeat(64), filename: 'tb.csv' },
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

    const sigBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    await db.signatureSpecimen.create({
      data: {
        id: randomUUID(),
        firmId,
        userId: partnerId,
        pngContent: sigBytes,
        sha256: sha256(sigBytes),
        widthPixels: 220,
        heightPixels: 64,
        registeredAt: pastGrant,
      },
    });
    await db.firmSealSpecimen.create({
      data: {
        id: randomUUID(),
        firmId,
        version: BigInt(1),
        pngContent: sigBytes,
        sha256: sha256(sigBytes),
        registeredByUserId: partnerId,
        registeredAt: pastGrant,
      },
    });

    const opinion = await recordAuditOpinion(partnerId, engagementId, {
      opinionType: 'UNMODIFIED',
      basisOfOpinion: 'Financial statements present fairly under the approved materiality basis.',
    });
    await recordEqrApplicability(await import('@auditsphere/server'), { engagementId, partnerId });
    const previousApproval = await approveReportSignature(partnerId, engagementId, {
      opinionRecordId: opinion.id,
      expectedReportSha256: opinion.reportDigest,
      requestKey: randomUUID(),
    });
    // The report date and the signature date are separate; the file closes 60 days after the earlier one.
    const { AccountingDate } = await import('../packages/server/src/platform/clock.js');
    const dohaToday = AccountingDate.fromDohaInstant(new Date());
    const reportDate = dohaToday.addDays(-1);
    const request = { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, requestKey: randomUUID(), reportDate: reportDate.toISO() };
    await assert.rejects(approveReportSignature(partnerId, engagementId, { ...request, reportDate: dohaToday.addDays(1).toISO() }),
      /REPORT_DATE_INVALID: The report date cannot be later/);
    const signatureApproval = await approveReportSignature(partnerId, engagementId, request);
    assert.equal(signatureApproval.reportDate?.toISOString().slice(0, 10), reportDate.toISO());
    assert.equal((await approveReportSignature(partnerId, engagementId, request)).id, signatureApproval.id);
    await assert.rejects(approveReportSignature(partnerId, engagementId, { ...request, reportDate: dohaToday.toISO() }), { status: 409 });
    await assert.rejects(db.$executeRaw`INSERT INTO "AuditReportSignatureApproval"
      SELECT (jsonb_populate_record(a, jsonb_build_object('id', gen_random_uuid(), 'requestKey', gen_random_uuid(), 'reportDate', NULL))).*
        FROM "AuditReportSignatureApproval" a WHERE a.id = ${signatureApproval.id}::uuid`, /report_date_recorded/);
    // Every adopted procedure is submitted by the reviewer and independently reviewed by the partner.
    await driveWorkprogram(await import('@auditsphere/server'), {
      engagementId, preparerId: reviewerId, reviewerId: partnerId, through: 'PRE_SIGNING_REVIEW',
    });
    await applyLifecycleCommand(engagementId, partnerId, {
      command: 'AUTHORIZE_FINAL_REPORT',
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
    });

    // With no release or worker, day 60 still closes content edits on the authorized report.
    const { archiveContentState } = await import('../packages/server/src/modules/governance/public.js');
    const { communicationInput, communicationRegister, recordCommunication } = await import('@auditsphere/server');
    const signedAt = signatureApproval.approvedAt;
    const expectedDue = reportDate.addDays(60).startOfDohaDay();
    const manager = { firmId, userId: reviewerId };
    await db.roleGrant.create({ data: { ...scope, userId: reviewerId, capability: 'REVIEW_RESOLVE',
      grantedBy: partnerId, grantedAt: pastGrant, reason: 'Review internal register' } });
    const note = communicationInput({ requestId: randomUUID(), kind: 'MEETING',
      occurredOn: signedAt.toISOString().slice(0, 10), subject: 'Assembly', notes: 'Pending release' });
    const beforeCutoff = new Date(expectedDue.getTime() - 1);
    assert.equal(await archiveContentState(db, scope, beforeCutoff), 'WRITABLE');
    assert.equal(await archiveContentState(db, { ...scope, clientId: randomUUID() }, beforeCutoff), 'UNVERIFIED');
    const checkPendingRelease = async (at: Date, overdue: number, unverified = 0) => {
      const metrics = new OperationalMetrics(false);
      try {
        await sampleArchiveDeadlines(db, metrics, COMPLIANCE_ARCHIVE_LOCK_EVENT, COMPLIANCE_ARCHIVE_LOCK_DAYS, at);
        const scrape = metrics.render();
        assert.ok(scrape.includes(`auditsphere_archive_pending_release{condition="overdue"} ${overdue}\n`));
        assert.ok(scrape.includes(`auditsphere_archive_pending_release{condition="unverified"} ${unverified}\n`));
        assert.ok(scrape.includes('auditsphere_archive_deadlines{condition="missing"} 0\n'));
        for (const value of [signatureApproval.id, signatureApproval.signedReportSha256, engagementId, signedAt.toISOString()])
          assert.ok(!scrape.includes(value));
      } finally { metrics.close(); }
    };
    const beforeRelease = await getAuditCompletionWorkspace(partnerId, engagementId, beforeCutoff);
    assert.deepEqual(beforeRelease.pendingReleaseAssembly, { status: 'PENDING', dueAt: expectedDue.toISOString() });
    const atCutoff = await getAuditCompletionWorkspace(partnerId, engagementId, expectedDue);
    assert.deepEqual(atCutoff.pendingReleaseAssembly, { status: 'OVERDUE', dueAt: expectedDue.toISOString() });
    assert.equal(atCutoff.freeze?.state, 'NOT_SCHEDULED');
    assert.equal(atCutoff.freeze?.deadlineId, null);
    await checkPendingRelease(beforeCutoff, 0);
    await checkPendingRelease(expectedDue, 1);
    // Leave the post-signing paper open until after the partner authorizes the report.
    const { procedurePaper } = await import('../packages/server/src/modules/fieldwork/workprogram-service.js');
    const { db: paperDb } = await import('../packages/server/src/platform/db.js');
    disconnect = async () => { await paperDb.$disconnect(); await db.$disconnect(); };
    const closedPaper = { status: 409, response: {
      code: 'protected-state.denied', message: 'The signed report assembly window is closed or cannot be verified.',
    } };
    const paperCode = 'WF-20-10';
    const paper = () => procedurePaper(partnerId, engagementId, paperCode);
    const work = { workPerformed: 'Checked signed release evidence', evidenceReferences: ['WP-20'], conclusion: 'Ready for review' };
    const review = { decision: 'ACCEPT', rationale: 'Independently checked the release evidence' };
    const open = await paper();
    assert.equal(open.canSubmit, true);
    try {
      setSystemTime(expectedDue);
      await assert.rejects(submitProcedureWork(billingId, engagementId, paperCode, work), { status: 403 });
      await assert.rejects(submitProcedureWork(reviewerId, engagementId, paperCode, work), closedPaper);
      await assert.rejects(setProcedureApplicability(partnerId, engagementId, paperCode, {
        applicability: 'NOT_APPLICABLE', rationale: 'The release step is outside scope.',
      }), closedPaper);
      const overdue = await paper();
      assert.equal(overdue.canSubmit, false);
      assert.equal(overdue.canTailor, false);
      assert.equal(overdue.revision, open.revision);
    } finally { setSystemTime(); }
    await submitProcedureWork(reviewerId, engagementId, paperCode, work);
    const submitted = await paper();
    assert.equal(submitted.canReview, true);
    try {
      setSystemTime(expectedDue);
      await assert.rejects(reviewProcedureWork(partnerId, engagementId, paperCode, {
        ...review, expected: { procedureId: submitted.procedureId, revision: submitted.revision },
      }), closedPaper);
      const overdue = await paper();
      assert.equal(overdue.canReview, false);
      assert.equal(overdue.workPerformed, work.workPerformed);
      assert.equal(overdue.revision, submitted.revision);
    } finally { setSystemTime(); }
    await reviewProcedureWork(partnerId, engagementId, paperCode, review);
    const receipt = await recordCommunication(manager, engagementId, note);
    try {
      setSystemTime(expectedDue);
      assert.equal((await communicationRegister(manager, engagementId, 0)).canRecord, false);
      await assert.rejects(recordCommunication(manager, engagementId, { ...note, requestId: randomUUID() }),
        { code: 'protected-state.denied' });
      assert.deepEqual(await recordCommunication(manager, engagementId, note), receipt);
    } finally { setSystemTime(); }
    assert.equal(await archiveContentState(db, scope, expectedDue), 'OVERDUE');
    assert.equal(await db.engagementCommunicationNote.count({ where: scope }), 1);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'OVERDUE_ENGAGEMENT_WRITE_REFUSED' } }), 1);
    assert.equal(await db.scheduledDeadline.count({ where: scope }), 0);
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'DELIVERABLE_RELEASE');

    // LOR verification + FINAL_50 invoice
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
      await tx.portalUser.create({ data: { id: portalUserId, email: 'client@deadline.test', passwordHash: 'synthetic', mustChangePassword: false, active: true } });
      await tx.portalMembership.create({ data: { id: portalMembershipId, portalUserId, ...scope, version: 1, advanceClearedAt: pastGrant } });
      await tx.portalSession.createMany({
        data: [
          { id: oldPortalSessionId, portalUserId, tokenHash: sha256('old-s'), csrfHash: sha256('old-c'), mustChangePassword: true, revokedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) },
          { id: portalSessionId, portalUserId, tokenHash: sha256('new-s'), csrfHash: sha256('new-c'), mustChangePassword: false, expiresAt: new Date(Date.now() + 3_600_000) },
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
        id: proposalTokenId, portalUserId, portalMembershipId, tokenHash: sha256('prop-tok-dl'), purpose: 'PROPOSAL_ACCEPTANCE',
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
    await approveFirmPostingPolicy(billingId, engagementId, { policyVersion: 'TEST-DEADLINE-V1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID() });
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
    const templateText = 'Management representation letter template for synthetic 60-day compliance archive scheduler integration test.';
    const templateSha256 = sha256(templateText);
    const draftContent = Buffer.alloc(240, 0x43);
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
        letterSha256: draftSha256, scanSha256, signatoryAuthorityDigest: '3'.repeat(64), reason: 'Partner verified signed management representation scan against letter hash', reviewed: true,
        verifiedAt: new Date(), receipt: { verificationId: scanVerificationId },
      },
    });

    // A second signature on the same opinion does not authorize both approvals.
    await assert.rejects(issueAuditRelease(partnerId, engagementId, {
      signatureApprovalId: previousApproval.id,
      expectedSignedReportSha256: previousApproval.signedReportSha256,
      requestKey: randomUUID(),
    }), /FINAL_BUNDLE_MISSING/);
    assert.equal(await db.auditDeliverableRelease.count({ where: scope }), 0);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_DELIVERABLE_RELEASED' } }), 0);

    const release = await issueAuditRelease(partnerId, engagementId, {
      signatureApprovalId: signatureApproval.id,
      expectedSignedReportSha256: signatureApproval.signedReportSha256,
      requestKey: randomUUID(),
    });

    // A pre-existing mismatched bundle cannot supply the lifecycle clock either.
    const rollback = new Error('discard historical bundle fixture');
    await assert.rejects(db.$transaction(async tx => {
      const issued = await tx.auditDeliverableRelease.findUniqueOrThrow({ where: { id: release.id } });
      await tx.auditDeliverableRelease.create({ data: {
        ...issued, id: randomUUID(), requestKey: randomUUID(), signatureApprovalId: previousApproval.id,
        issuedAt: new Date(issued.issuedAt.getTime() + 1000), bundleManifestJson: issued.bundleManifestJson!,
      } });
      assert.equal((await auditFinalReleaseEvidence(tx, scope)).release, null);
      throw rollback;
    }), error => error === rollback);
    assert.equal((await auditFinalReleaseEvidence(db, scope)).release?.signatureApproval.id, signatureApproval.id);

    // Seed a REVIEWED RecordsArchive container to verify automatic FROZEN transition when the 60-day timer enforces
    const archiveId = randomUUID();
    await db.recordsArchive.create({
      data: {
        id: archiveId,
        ...scope,
        releaseId: release.id,
        profileId: 'FSA_STATUTORY_ARCHIVE',
        profileVersion: 1,
        status: 'REVIEWED',
        createdByUserId: partnerId,
        createdAt: new Date(),
      },
    });

    // 1. RELEASE_FINAL_PACKAGE schedules 60-day enforcement deadline atomically
    const releaseCommand = {
      command: 'RELEASE_FINAL_PACKAGE',
      expectedVersion: 2,
      idempotencyKey: randomUUID(),
    };
    const releaseCorrelation = randomUUID();
    const attemptRelease = () => runWithCorrelationId(releaseCorrelation, () =>
      applyLifecycleCommand(engagementId, partnerId, releaseCommand));
    await db.$executeRaw`ALTER TABLE "scheduled_deadlines" ADD CONSTRAINT fixture_refuse_deadline CHECK (false) NOT VALID`;
    await checkCompletionEvent('release', releaseCorrelation, () => assert.rejects(attemptRelease(), /fixture_refuse_deadline/));
    assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'RELEASE_FINAL_PACKAGE' } }), 0);
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'DELIVERABLE_RELEASE');
    await db.$executeRaw`ALTER TABLE "scheduled_deadlines" DROP CONSTRAINT fixture_refuse_deadline`;
    // Only the disposable transition clock advances. A later release must not restart assembly.
    await db.$executeRaw`CREATE FUNCTION fixture_later_release() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW."createdAt" := NEW."createdAt" + interval '7 days'; RETURN NEW; END $$`;
    await db.$executeRaw`CREATE TRIGGER fixture_delay BEFORE INSERT ON "EngagementTransition"
      FOR EACH ROW WHEN (NEW.command = 'RELEASE_FINAL_PACKAGE') EXECUTE FUNCTION fixture_later_release()`;
    const released = await checkCompletionEvent(null, releaseCorrelation, attemptRelease);
    await db.$executeRaw`DROP TRIGGER fixture_delay ON "EngagementTransition"`;
    await db.$executeRaw`DROP FUNCTION fixture_later_release()`;
    assert.deepEqual(released, { state: 'COMPLIANCE_COUNTDOWN', version: 3 });

    const releaseTransition = await db.engagementTransition.findFirstOrThrow({
      where: { engagementId, command: 'RELEASE_FINAL_PACKAGE' },
    });
    const scheduled = await db.scheduledDeadline.findFirstOrThrow({
      where: { ...scope, eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT },
    });
    assert.equal(scheduled.classification, 'ENFORCEMENT');
    assert.equal(scheduled.state, 'SCHEDULED');
    assert.ok(releaseTransition.createdAt.getTime() >= signedAt.getTime() + 7 * 86_400_000);
    assert.equal(COMPLIANCE_ARCHIVE_LOCK_DAYS, 60);
    assert.equal(scheduled.dueAt.toISOString(), expectedDue.toISOString());
    const basis = { signatureApprovalId: signatureApproval.id, reportDate: reportDate.toISO(), reportSignedAt: signedAt.toISOString(), archiveDueAt: expectedDue.toISOString() };
    for (const record of [releaseTransition.evidence, scheduled.payload]) {
      assert.ok(record && typeof record === 'object' && !Array.isArray(record));
      assert.equal(record['signatureApprovalId'], basis.signatureApprovalId);
      assert.equal(record['reportDate'], basis.reportDate);
      assert.equal(record['reportSignedAt'], basis.reportSignedAt);
      assert.equal(record['archiveDueAt'], basis.archiveDueAt);
    }
    assert.deepEqual(await attemptRelease(), released);
    assert.equal(await db.scheduledDeadline.count({ where: { ...scope, eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT } }), 1);

    // AC-34: the completion and early-lock reads accept the same deadline instant so the overdue
    // boundary can be observed without mutating the database clock.
    const readCompletion = (at: Date) => getAuditCompletionWorkspace(partnerId, engagementId, at);
    const readReadiness = (at: Date) => new EarlyLockService(db, new SystemClock()).readiness(partnerId, engagementId, at);

    const unrelatedPayload = { engagementId, finalReleaseTransitionId: randomUUID() };
    const checkArchiveSample = async (at: Date, overdue: number, held = 0, failed = 0, releaseConflict = 0) => {
      const metrics = new OperationalMetrics(false);
      try {
        await sampleArchiveDeadlines(db, metrics, COMPLIANCE_ARCHIVE_LOCK_EVENT, COMPLIANCE_ARCHIVE_LOCK_DAYS, at);
        const text = metrics.render();
        for (const [condition, count] of Object.entries({ missing: 0, overdue, held, failed, completed_unfrozen: 0, release_conflict: releaseConflict }))
          assert.ok(text.includes(`auditsphere_archive_deadlines{condition="${condition}"} ${count}\n`), condition);
        const oldest = 'auditsphere_archive_oldest_due_timestamp_seconds';
        if (overdue) assert.ok(text.includes(`${oldest} ${expectedDue.getTime() / 1000}\n`));
        else assert.ok(!text.includes(oldest));
        for (const id of [engagementId, partnerId, scheduled.id, releaseTransition.id, unrelatedPayload.finalReleaseTransitionId]) assert.ok(!text.includes(id));
      } finally { metrics.close(); }
    };
    await checkArchiveSample(new Date(expectedDue.getTime() - 1), 0);
    await checkArchiveSample(expectedDue, 1);
    await checkPendingRelease(expectedDue, 0);
    // An unrelated engagement cannot borrow this report's approval to start its clock.
    const sibling = await db.engagement.create({ data: {
      firmId, clientId, name: 'Pending release without matching approval', state: 'DELIVERABLE_RELEASE', version: 2,
    } });
    await db.engagementTransition.create({ data: {
      engagementId: sibling.id, command: 'AUTHORIZE_FINAL_REPORT', fromState: 'PARTNER_APPROVAL',
      toState: 'DELIVERABLE_RELEASE', actorId: partnerId, version: 1, evidence: {
        signatureApprovalId: signatureApproval.id, opinionRecordId: opinion.id,
        reportDigest: opinion.reportDigest, signedReportSha256: signatureApproval.signedReportSha256,
      },
    } });
    assert.equal(await archiveContentState(db, { ...scope, engagementId: sibling.id }, expectedDue), 'UNVERIFIED');
    await assert.rejects(getAuditCompletionWorkspace(partnerId, sibling.id, expectedDue), { status: 403 });
    const siblingScope = { ...scope, engagementId: sibling.id };
    await db.membership.create({ data: { ...siblingScope, userId: partnerId, role: 'APPROVER' } });
    await db.roleGrant.create({ data: { ...siblingScope, userId: partnerId, capability: 'ENGAGEMENT_READ',
      grantedBy: reviewerId, grantedAt: pastGrant, reason: 'Inspect incomplete authorization' } });
    const unverified = await getAuditCompletionWorkspace(partnerId, sibling.id, expectedDue);
    assert.deepEqual(unverified.pendingReleaseAssembly, { status: 'UNVERIFIED', dueAt: null });
    await checkPendingRelease(expectedDue, 0, 1);

    // 2. Day 59: not due yet -> zero scanned, reads remain SCHEDULED, state stays COMPLIANCE_COUNTDOWN
    // R23-D02: after release, assembly is administrative only. New risks, materiality and review notes are refused.
    const { createRisk, raiseReviewNote, calculateMaterialityAssessment } = await import('@auditsphere/server');
    await db.roleGrant.createMany({ data: ['RISK_MANAGE', 'MATERIALITY_MANAGE', 'REVIEW_RAISE'].map(capability => ({ ...scope,
      userId: reviewerId, capability, grantedBy: partnerId, grantedAt: pastGrant, reason: 'Assembly boundary' })), skipDuplicates: true });
    await assert.rejects(createRisk(reviewerId, engagementId, { title: 'Late risk' }), /AUDIT_WORK_CLOSED/);
    await assert.rejects(calculateMaterialityAssessment(reviewerId, engagementId, { idempotencyKey: randomUUID(), benchmarkKind: 'REVENUE',
      ratePercent: '1', performancePercent: '60', trivialPercent: '4' }), /AUDIT_WORK_CLOSED/);
    await assert.rejects(raiseReviewNote(reviewerId, engagementId, { workpackage: 'Completion', body: 'Late note' }), /Review notes cannot change/);
    assert.equal(await db.riskItem.count({ where: { ...scope, title: 'Late risk' } }), 0);
    const day59 = new Date(scheduled.dueAt.getTime() - 24 * 60 * 60 * 1000);
    const beforeDueScan = await enqueueDueDeadlines({ now: day59, batchSize: 10 });
    assert.equal(beforeDueScan.scanned, 0);
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'COMPLIANCE_COUNTDOWN');
    const beforeDueView = await readCompletion(day59);
    assert.equal(beforeDueView.pendingReleaseAssembly, null);
    assert.equal(beforeDueView.freeze?.state, 'SCHEDULED');
    assert.deepEqual(
      [beforeDueView.freeze?.overdue, beforeDueView.freeze?.daysRemaining, beforeDueView.freeze?.deadlineState, beforeDueView.freeze?.deadlineId],
      [false, 1, 'SCHEDULED', scheduled.id],
    );
    assert.equal(beforeDueView.freeze?.signaturePolicyDueAt, expectedDue.toISOString());
    assert.equal(beforeDueView.freeze?.policyDueBeforeScheduled, false);
    // The firm's own target, day 45 unless its Partner says otherwise, comes 15 days before the deadline.
    assert.deepEqual([beforeDueView.freeze?.targetAt, beforeDueView.freeze?.targetPassed, beforeDueView.freeze?.keepYears],
      [new Date(expectedDue.getTime() - 15 * 86_400_000).toISOString(), true, 10]);
    assert.equal((await readReadiness(new Date(expectedDue.getTime() - 1))).overdue, false);
    assert.equal((await readReadiness(expectedDue)).overdue, true);
    assert.equal((await readCompletion(expectedDue)).freeze?.state, 'OVERDUE');
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'COMPLIANCE_COUNTDOWN');
    const beforeDueReadiness = await readReadiness(day59);
    assert.equal(beforeDueReadiness.state, 'SCHEDULED');
    assert.equal(beforeDueReadiness.overdue, false);
    assert.equal(beforeDueReadiness.deadlineState, 'SCHEDULED');
    assert.ok(beforeDueReadiness.archiveReadinessDigest);

    // 3. Active legal hold defers automatic lock even past day 60; overdue stays visible and the
    // hold deferral is explicit, not a fabricated SCHEDULED state or a lifecycle state change.
    const day61 = new Date(scheduled.dueAt.getTime() + 24 * 60 * 60 * 1000);
    // A job cannot advance the freeze by moving dueAt ahead of its retained signature clock.
    await assert.rejects(db.$transaction(tx => enforceComplianceArchiveDeadline({
      client: tx, deadline: { ...scheduled, dueAt: day59 }, now: day59,
    })), /ARCHIVE_RELEASE_MISMATCH/);
    const signedPayload = { ...basis, engagementId, finalReleaseTransitionId: releaseTransition.id };
    // A scheduled job must not apply another release's deadline to this engagement.
    for (const invalid of [
      { payload: { ...signedPayload, engagementId: randomUUID() } },
      { payload: { ...signedPayload, archiveDueAt: day59.toISOString() } },
      { payload: { ...signedPayload, reportSignedAt: 'invalid' } },
      { payload: { ...signedPayload, reportDate: dohaToday.toISO() } },
      { payload: { ...signedPayload, signatureApprovalId: null } },
      { payload: { ...signedPayload, finalReleaseTransitionId: null } },
      // A signature before the report date would bring the deadline forward.
      { payload: { ...signedPayload, reportSignedAt: new Date(signedAt.getTime() - 3 * 86_400_000).toISOString() } },
      // Without its report date the clock reads as the older UTC signature rule and no longer matches.
      { payload: Object.fromEntries(Object.entries(signedPayload).filter(([key]) => key !== 'reportDate')) },
      { payload: unrelatedPayload }, { firmId: randomUUID() }, { clientId: randomUUID() },
      { classification: 'INFORMATIONAL' }, { eventType: 'archive.reminder' },
    ]) {
      await assert.rejects(db.$transaction(tx => enforceComplianceArchiveDeadline({
        client: tx, deadline: { ...scheduled, ...invalid }, now: day61,
      })), /ARCHIVE_RELEASE_MISMATCH/);
    }
    assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'LOCK_ARCHIVE' } }), 0);
    const holdId = randomUUID();
    await db.engagementHold.create({
      data: { id: holdId, ...scope, kind: 'LEGAL', reason: 'Regulatory hold during countdown', createdAt: new Date() },
    });
    const deferredOutcome = await db.$transaction((tx) =>
      enforceComplianceArchiveDeadline({ client: tx, deadline: scheduled, now: day61 }),
    );
    assert.deepEqual(deferredOutcome, { outcome: 'DEFERRED_ENGAGEMENT_HOLD', state: 'COMPLIANCE_COUNTDOWN', version: 3, deferred: true });
    const enforceAsWorker: typeof enforceComplianceArchiveDeadline = async context => {
      const tx = context.client;
      await tx.$executeRaw`SET LOCAL ROLE auditsphere_worker`;
      const [role] = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT current_user::text AS account,
               has_column_privilege(current_user, 'public."EngagementHold"', 'reason', 'SELECT') AS "holdReason",
               has_column_privilege(current_user, 'public."EngagementTransition"', 'evidence', 'SELECT') AS "releaseEvidence",
               has_column_privilege(current_user, 'public."EngagementTransition"', 'reason', 'SELECT') AS "releaseReason",
               has_table_privilege(current_user, 'public."EngagementTransition"', 'UPDATE,DELETE') AS "rewriteTransition"`;
      assert.deepEqual(role, { account: 'auditsphere_worker', holdReason: false,
        releaseEvidence: false, releaseReason: false, rewriteTransition: false });
      return enforceComplianceArchiveDeadline(context);
    };
    const asWorker = (deadline: typeof scheduled) => db.$transaction(tx =>
      enforceAsWorker({ client: tx, deadline, now: day61 }));
    await assert.rejects(asWorker({ ...scheduled, firmId: randomUUID() }), /ARCHIVE_RELEASE_MISMATCH/);
    await assert.rejects(asWorker({ ...scheduled, clientId: randomUUID() }), /ARCHIVE_RELEASE_MISMATCH/);
    await assert.rejects(asWorker({ ...scheduled, dueAt: day59 }), /ARCHIVE_RELEASE_MISMATCH/);
    await assert.rejects(asWorker({ ...scheduled, payload: { ...signedPayload, engagementId: randomUUID() } }), /ARCHIVE_RELEASE_MISMATCH/);
    assert.deepEqual(await asWorker(scheduled), deferredOutcome);
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'COMPLIANCE_COUNTDOWN');
    assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'REVIEWED');
    await checkArchiveSample(day61, 1, 1);
    const heldView = await readCompletion(day61);
    assert.equal(heldView.freeze?.state, 'OVERDUE');
    assert.equal(heldView.freeze?.overdue, true);
    assert.ok((heldView.freeze?.daysOverdue ?? 0) >= 1);
    assert.equal(heldView.freeze?.holdDeferred, true);
    assert.equal(heldView.freeze?.deadlineState, 'SCHEDULED');
    assert.equal(heldView.freeze?.deadlineId, scheduled.id);
    assert.match(heldView.freeze?.escalation ?? '', /hold/i);
    const heldReadiness = await readReadiness(day61);
    assert.equal(heldReadiness.state, 'OVERDUE');
    assert.equal(heldReadiness.overdue, true);
    assert.equal(heldReadiness.holdDeferred, true);
    assert.equal(heldReadiness.deadlineState, 'SCHEDULED');
    assert.equal(heldReadiness.archiveReadinessDigest, null);
    assert.ok(heldReadiness.blockers.some((blocker: string) => /holds/i.test(blocker)));

    // 3b. The real scheduler path sees the same non-throwing deferral. It must NOT mark the deadline
    // COMPLETED or write ARCHIVED_READ_ONLY; it supersedes the deferred attempt (CANCELLED) without a
    // false committed freeze and schedules a SCHEDULED successor at the same elapsed dueAt.
    const holdScan = await enqueueDueDeadlines({ now: day61, batchSize: 10 });
    assert.equal(holdScan.scanned, 1);
    assert.deepEqual(holdScan.operationIds, [scheduled.id]);
    const heldProcessor = createScheduledDeadlineProcessor(
      { [COMPLIANCE_ARCHIVE_LOCK_EVENT]: enforceAsWorker },
      () => day61,
    );
    const deferredDispatch = await dispatchPendingOutbox(async (dispatch) => {
      assert.equal(dispatch.queue, 'scheduled-deadlines');
      await heldProcessor({ id: dispatch.jobId, data: dispatch.data, attemptsMade: 0, opts: { attempts: 1 } });
    });
    assert.deepEqual(deferredDispatch, { claimed: 1, published: 1, failed: 0 });
    assert.equal((await db.scheduledDeadline.findUniqueOrThrow({ where: { id: scheduled.id } })).state, 'CANCELLED');
    const deferredAttempt = await db.backgroundOperation.findUniqueOrThrow({ where: { id: scheduled.id } });
    assert.equal(deferredAttempt.state, 'COMPLETED');
    assert.equal((deferredAttempt.result as { outcome?: string }).outcome, 'DEFERRED_ENGAGEMENT_HOLD');
    const deferredSuccessor = await db.scheduledDeadline.findFirstOrThrow({
      where: { ...scope, eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    assert.notEqual(deferredSuccessor.id, scheduled.id);
    assert.equal(deferredSuccessor.state, 'SCHEDULED');
    assert.equal(deferredSuccessor.dueAt.getTime(), scheduled.dueAt.getTime());
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'COMPLIANCE_COUNTDOWN');
    assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'LOCK_ARCHIVE' } }), 0);
    await checkArchiveSample(day61, 1, 1);
    const deferredView = await readCompletion(day61);
    assert.equal(deferredView.freeze?.state, 'OVERDUE');
    assert.equal(deferredView.freeze?.overdue, true);
    assert.equal(deferredView.freeze?.holdDeferred, true);
    assert.equal(deferredView.freeze?.deadlineState, 'SCHEDULED');
    assert.equal(deferredView.freeze?.deadlineId, deferredSuccessor.id);
    const deferredReadiness = await readReadiness(day61);
    assert.equal(deferredReadiness.state, 'OVERDUE');
    assert.equal(deferredReadiness.deadlineState, 'SCHEDULED');
    assert.equal(deferredReadiness.holdDeferred, true);
    assert.equal(deferredReadiness.deadlineId, deferredSuccessor.id);
    assert.equal(deferredReadiness.archiveReadinessDigest, null);

    // 4. Release the hold. The held deferral left the deadline overdue and retriable without any
    // manual rearm: the successor is picked up by the next scan, then fails terminally. The elapsed deadline remains OVERDUE (never SCHEDULED / merely daysRemaining 0)
    // until a committed local freeze exists; the Partner's early lock remains available.
    await db.engagementHold.update({ where: { id: holdId }, data: { releasedAt: new Date() } });
    await checkArchiveSample(day61, 1);
    const overdueView = await readCompletion(day61);
    assert.equal(overdueView.freeze?.state, 'OVERDUE');
    assert.equal(overdueView.freeze?.overdue, true);
    assert.equal(overdueView.freeze?.holdDeferred, false);
    assert.equal(overdueView.freeze?.deadlineState, 'SCHEDULED');
    assert.equal(overdueView.freeze?.deadlineId, deferredSuccessor.id);
    const overdueReadiness = await readReadiness(day61);
    assert.equal(overdueReadiness.state, 'OVERDUE');
    assert.equal(overdueReadiness.deadlineState, 'SCHEDULED');
    assert.equal(overdueReadiness.holdDeferred, false);
    assert.deepEqual(overdueReadiness.blockers, []);
    assert.ok(overdueReadiness.archiveReadinessDigest);

    // The first scheduled attempt fails terminally through the real queue + processor path.
    const dueScan = await enqueueDueDeadlines({ now: day61, batchSize: 10 });
    assert.equal(dueScan.scanned, 1);
    assert.deepEqual(dueScan.operationIds, [deferredSuccessor.id]);
    const queuedView = await readCompletion(day61);
    assert.equal(queuedView.freeze?.state, 'OVERDUE');
    assert.equal(queuedView.freeze?.deadlineState, 'QUEUED');
    await db.$executeRaw`ALTER TABLE "RecordsArchive" ADD CONSTRAINT fixture_refuse_freeze CHECK (status <> 'FROZEN') NOT VALID`;
    assert.ok(deferredSuccessor.correlationId);
    const deadlineProcessor = createScheduledDeadlineProcessor(
      { [COMPLIANCE_ARCHIVE_LOCK_EVENT]: enforceComplianceArchiveDeadline },
      () => day61,
    );
    const failedDispatch = await checkCompletionEvent('scheduled-freeze', deferredSuccessor.correlationId, () =>
      dispatchPendingOutbox(async (dispatch) => {
        assert.equal(dispatch.queue, 'scheduled-deadlines');
        await runWithCorrelationId(dispatch.data.correlationId, () =>
          deadlineProcessor({ id: dispatch.jobId, data: dispatch.data, attemptsMade: 0, opts: { attempts: 1 } }));
      }));
    assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'REVIEWED');
    assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'LOCK_ARCHIVE' } }), 0);
    await db.$executeRaw`ALTER TABLE "RecordsArchive" DROP CONSTRAINT fixture_refuse_freeze`;
    assert.deepEqual(failedDispatch, { claimed: 1, published: 0, failed: 1 });
    assert.equal((await db.scheduledDeadline.findUniqueOrThrow({ where: { id: deferredSuccessor.id } })).state, 'FAILED');
    assert.equal((await db.backgroundOperation.findUniqueOrThrow({ where: { id: deferredSuccessor.id } })).state, 'FAILED');
    assert.equal((await db.scheduledDeadline.findUniqueOrThrow({ where: { id: scheduled.id } })).state, 'CANCELLED');
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'COMPLIANCE_COUNTDOWN');

    // AC-34: the terminal FAILED deadline is still visible as overdue and explicitly rearmable; the
    // canonical engagement state did not silently become ARCHIVED_READ_ONLY or a fabricated lock state.
    await checkArchiveSample(day61, 1, 0, 1);
    const failedView = await readCompletion(day61);
    assert.equal(failedView.freeze?.state, 'OVERDUE');
    assert.equal(failedView.freeze?.overdue, true);
    assert.equal(failedView.freeze?.deadlineState, 'FAILED');
    assert.equal(failedView.freeze?.rearmable, true);
    assert.ok(failedView.freeze?.deadlineFailedAt);
    assert.match(failedView.freeze?.escalation ?? '', /FAILED/);
    assert.equal(failedView.freeze?.externalReadOnly, 'SCHEDULED');
    const failedReadiness = await readReadiness(day61);
    assert.equal(failedReadiness.state, 'OVERDUE');
    assert.equal(failedReadiness.overdue, true);
    assert.equal(failedReadiness.deadlineState, 'FAILED');
    assert.equal(failedReadiness.deadlineId, deferredSuccessor.id);
    assert.equal(failedReadiness.rearmable, true);

    // AC-34: only the assigned Engagement Partner may rearm the terminal FAILED deadline. The old
    // FAILED row stays as append-only history; a new ENFORCEMENT deadline becomes immediately due.
    const { createAc54HttpApp } = await import('../apps/api/tests/ac54-http-fixture.js');
    const ac54app = await createAc54HttpApp();
    httpApp = ac54app.app;
    const sessionFor = async (userId: string) => {
      const { sessionToken } = await createStaffSession(userId);
      const xsrf = staffXsrfToken(sessionToken);
      return { cookie: STAFF_SESSION_COOKIE + '=' + sessionToken + '; ' + STAFF_XSRF_COOKIE + '=' + xsrf, 'x-xsrf-token': xsrf };
    };
    const rearmUrl = ac54app.origin + '/api/ui/engagements/' + engagementId + '/early-lock/deadline/rearm';
    const postRearm = (headers: Record<string, string>, body: unknown) => fetch(rearmUrl, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const reviewerRearm = await postRearm(await sessionFor(reviewerId), {
      expectedRevision: 3, rationale: 'Reviewer attempts to rearm a failed compliance archive deadline.', requestKey: randomUUID(),
    });
    assert.equal(reviewerRearm.status, 403, await reviewerRearm.clone().text());
    assert.equal(((await reviewerRearm.json()) as { code: string }).code, 'access.denied');
    assert.equal((await db.scheduledDeadline.count({ where: { ...scope, eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT } })), 2);
    // A later failed attempt cannot extend the original cutoff. An informational
    // row with the same event name must neither supply a due date nor mask failure.
    const attempt = { ...scope, eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT, payload: { finalReleaseTransitionId: releaseTransition.id } };
    const later = await db.scheduledDeadline.create({ data: {
      ...attempt, classification: 'ENFORCEMENT', idempotencyKey: randomUUID(), state: 'FAILED',
      queuedAt: day61, failedAt: day61, dueAt: day61,
    } });
    await db.scheduledDeadline.create({ data: {
      ...attempt, payload: unrelatedPayload, classification: 'INFORMATIONAL', idempotencyKey: randomUUID(), state: 'CANCELLED',
      cancelledAt: day59, dueAt: day59,
    } });
    await checkArchiveSample(expectedDue, 1, 0, 1);
    // A later cancelled attempt for another release cannot hide this release's failure.
    await db.scheduledDeadline.create({ data: {
      ...attempt, payload: unrelatedPayload, classification: 'ENFORCEMENT', state: 'CANCELLED',
      idempotencyKey: randomUUID(), dueAt: day61, cancelledAt: day61,
    } });
    // The engagement-wide latest job is now cancelled. Flag its conflicting release
    // even before expiry and while the Partner still sees the current release as failed.
    await checkArchiveSample(day59, 0, 0, 0, 1);
    await checkArchiveSample(expectedDue, 1, 0, 0, 1);
    // Isolate the earlier unrelated attempt from the engagement-wide oldest-deadline metric.
    const discardEarlier = new Error('discard earlier unrelated enforcement attempt');
    await assert.rejects(db.$transaction(async tx => {
      await tx.scheduledDeadline.create({ data: {
        ...attempt, payload: unrelatedPayload, classification: 'ENFORCEMENT', state: 'CANCELLED',
        idempotencyKey: randomUUID(), dueAt: day59, cancelledAt: day61,
      } });
      assert.equal(await archiveContentState(tx, scope, day59), 'WRITABLE');
      assert.equal(await archiveContentState(tx, scope, expectedDue), 'OVERDUE');
      throw discardEarlier;
    }), error => error === discardEarlier);
    const { evaluateCanonicalStateDerivation } = await import('../packages/server/src/modules/governance/public.js');
    const state = await evaluateCanonicalStateDerivation(db, engagementId, partnerId, expectedDue);
    const readiness = await readReadiness(expectedDue);
    const completion = await readCompletion(expectedDue);
    for (const view of [readiness, completion.freeze, state.archiveLock.deadline]) {
      assert.equal(view?.deadlineId, later.id);
      assert.equal(view?.deadlineState, 'FAILED');
      assert.equal(view?.overdue, true);
      assert.equal(view?.rearmable, true);
    }
    assert.equal(readiness.dueAt, expectedDue.toISOString());
    assert.equal(completion.freeze?.dueAt, expectedDue.toISOString());
    assert.equal((await readReadiness(day59)).overdue, false);
    assert.equal(state.archiveLock.locked, false);

    const rearmKey = randomUUID();
    const rearmBody = {
      expectedRevision: 3,
      rationale: 'Partner authorizes a new archive freeze attempt after the failed deadline.',
      requestKey: rearmKey,
    };
    const rearmRes = await postRearm(await sessionFor(partnerId), rearmBody);
    assert.equal(rearmRes.status, 200, await rearmRes.clone().text());
    const rearmed = await rearmRes.json() as {
      deadlineId: string; state: string; dueAt: string; previousDeadlineId: string; previousState: string; replayed: boolean;
    };
    assert.equal(rearmed.state, 'SCHEDULED');
    assert.equal(rearmed.previousDeadlineId, later.id);
    assert.equal(rearmed.previousState, 'FAILED');
    assert.equal(rearmed.replayed, false);
    assert.notEqual(rearmed.deadlineId, scheduled.id);
    assert.equal(rearmed.dueAt, expectedDue.toISOString());
    const retry = await db.scheduledDeadline.findUniqueOrThrow({ where: { id: rearmed.deadlineId } });
    assert.ok(retry.payload && typeof retry.payload === 'object' && !Array.isArray(retry.payload));
    for (const [key, value] of Object.entries(signedPayload)) assert.equal(retry.payload[key], value, key);
    await assert.rejects(db.$transaction(tx => enforceComplianceArchiveDeadline({
      client: tx, deadline: { ...retry, dueAt: day59 }, now: day59,
    })), /ARCHIVE_RELEASE_MISMATCH/);
    const replayRes = await postRearm(await sessionFor(partnerId), rearmBody);
    assert.equal(replayRes.status, 200, await replayRes.clone().text());
    assert.deepEqual(await replayRes.json(), { ...rearmed, replayed: true });
    assert.equal(await db.scheduledDeadline.count({ where: { ...scope, eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT } }), 6);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'COMPLIANCE_ARCHIVE_DEADLINE_REARMED' } }), 1);
    const duplicateRearm = await postRearm(await sessionFor(partnerId), { ...rearmBody, requestKey: randomUUID() });
    assert.equal(duplicateRearm.status, 409, await duplicateRearm.clone().text());
    assert.equal(((await duplicateRearm.json()) as { code: string }).code, 'COMPLIANCE_DEADLINE_NOT_FAILED');
    await checkArchiveSample(day61, 1, 0, 0, 1);
    const rearmedView = await readCompletion(day61);
    assert.equal(rearmedView.freeze?.state, 'OVERDUE');
    assert.equal(rearmedView.freeze?.deadlineId, rearmed.deadlineId);
    assert.equal(rearmedView.freeze?.deadlineState, 'SCHEDULED');
    assert.equal(rearmedView.freeze?.rearmable, false);
    assert.equal(rearmedView.freeze?.overdue, true);

    // 5. The next bounded scan picks up the rearmed deadline; its successful handler commits the
    // local freeze (ARCHIVED_READ_ONLY + FROZEN archive) and only then clears OVERDUE.
    const retryScan = await enqueueDueDeadlines({ now: day61, batchSize: 10 });
    assert.equal(retryScan.scanned, 1);
    assert.deepEqual(retryScan.operationIds, [rearmed.deadlineId]);
    const processor = createScheduledDeadlineProcessor(
      { [COMPLIANCE_ARCHIVE_LOCK_EVENT]: enforceAsWorker },
      () => day61,
    );
    let freezeError: unknown;
    const dispatched = await dispatchPendingOutbox(async (dispatch) => {
      assert.equal(dispatch.queue, 'scheduled-deadlines');
      await processor({
        id: dispatch.jobId,
        data: dispatch.data,
        attemptsMade: 0,
        opts: { attempts: 1 },
      }).catch(error => {
        freezeError = error;
        throw error;
      });
    });
    if (freezeError) {
      // The outbox summarizes dispatch failures. Keep the original error visible after checking rollback.
      assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'COMPLIANCE_COUNTDOWN');
      assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'REVIEWED');
      assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'LOCK_ARCHIVE' } }), 0);
      throw freezeError;
    }
    assert.deepEqual(dispatched, { claimed: 1, published: 1, failed: 0 });

    const finalEng = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
    assert.equal(finalEng.state, 'ARCHIVED_READ_ONLY');
    assert.equal(finalEng.version, 4);
    assert.equal((await db.scheduledDeadline.findUniqueOrThrow({ where: { id: scheduled.id } })).state, 'CANCELLED');
    assert.equal((await db.scheduledDeadline.findUniqueOrThrow({ where: { id: deferredSuccessor.id } })).state, 'FAILED');
    assert.equal((await db.scheduledDeadline.findUniqueOrThrow({ where: { id: rearmed.deadlineId } })).state, 'COMPLETED');
    assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'FROZEN');
    await checkArchiveSample(day61, 0);
    const frozenState = await evaluateCanonicalStateDerivation(db, engagementId, partnerId, day61);
    assert.equal(frozenState.archiveLock.locked, true);
    assert.equal(frozenState.archiveLock.deadline?.overdue, false);
    const frozenView = await readCompletion(day61);
    assert.equal(frozenView.freeze?.state, 'FROZEN');
    assert.equal(frozenView.freeze?.overdue, false);
    assert.equal(frozenView.freeze?.deadlineState, 'COMPLETED');
    assert.equal(frozenView.freeze?.rearmable, false);
    assert.equal(frozenView.freeze?.holdDeferred, false);
    assert.equal(frozenView.freeze?.externalReadOnly, 'BLOCKED_EXTERNAL');
    assert.ok(frozenView.freeze?.frozenAt);
    const frozenReadiness = await readReadiness(day61);
    assert.equal(frozenReadiness.state, 'FROZEN');
    assert.equal(frozenReadiness.overdue, false);
    assert.equal(frozenReadiness.deadlineState, 'COMPLETED');

    const lockTransitions = await db.engagementTransition.findMany({
      where: { engagementId, command: 'LOCK_ARCHIVE' },
    });
    assert.equal(lockTransitions.length, 1);
    assert.equal(lockTransitions[0]?.fromState, 'COMPLIANCE_COUNTDOWN');
    assert.equal(lockTransitions[0]?.toState, 'ARCHIVED_READ_ONLY');
    assert.equal(frozenView.freeze?.frozenAt, lockTransitions[0]!.createdAt.toISOString());

    // 6. Replaying handler on already-archived engagement is a safe idempotent no-op
    const replayOutcome = await db.$transaction((tx) =>
      enforceComplianceArchiveDeadline({ client: tx, deadline: scheduled, now: day61 }),
    );
    assert.deepEqual(replayOutcome, { outcome: 'ALREADY_ARCHIVED', state: 'ARCHIVED_READ_ONLY', version: 4 });
    assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'LOCK_ARCHIVE' } }), 1);
  } finally {
    await httpApp?.close();
    await disconnect?.();
    await container.stop();
  }
});

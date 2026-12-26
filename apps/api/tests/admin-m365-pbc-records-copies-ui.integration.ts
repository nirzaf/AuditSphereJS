import { withReadOnlyUi } from './read-only-ui.js';
import { test } from 'node:test';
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

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

test('[AC-34] Slice 9 administration directory, managed groups, M365 operations, PBC storage & records archive copies', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_slice9')
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;

  try {
    const uri = container.getConnectionUri();
    const tenantId = randomUUID();
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      SERVICE_NAME: 'integration',
      DATABASE_URL: uri,
      MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true',
      DEV_AUTH_TOKEN: 'slice9-token',
      AUTH_PROVIDER: 'development',
      M365_TENANT_ID: tenantId,
      M365_CLIENT_SITES_ENABLED: 'true',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const {
      db,
      approveFirmPostingPolicy,
      issueInvoice,
      createStaffSession,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      StaffSessionController,
      PortfolioUiController,
      WorkspaceUiController,
      StaffSignInController,
      StaffSessionGuard,
      AdministrationController,
      AdminDirectoryGroupsM365UiController,
      SelectedResourcesUiController,
      RecordsArchiveUiController,
      RecordsArchiveCopiesUiController,
      computeMailAttestationDigest,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    @Module({
      controllers: [
        StaffSessionController,
        PortfolioUiController,
        WorkspaceUiController,
        StaffSignInController,
        AdministrationController,
        AdminDirectoryGroupsM365UiController,
        SelectedResourcesUiController,
        RecordsArchiveUiController,
        RecordsArchiveCopiesUiController,
      ],
      providers: [StaffSessionGuard],
    })
    class Slice9TestModule {}

    async function listener() {
      const server = await NestFactory.create<NestFastifyApplication>(Slice9TestModule, createFastifyAdapter(), { logger: false });
      await configureHttpSecurity(server, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
      await server.listen(0, '127.0.0.1');
      return server;
    }
    app = await listener();
    const origin = await app.getUrl();
    process.env.WEB_ORIGIN = origin;

    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const adminId = randomUUID();
    const partnerId = randomUUID();
    const reviewerId = randomUUID();
    const billingId = randomUUID();
    const boundStaffId = randomUUID();
    const boundStaffObjId = randomUUID();
    const newBindObjId = randomUUID();
    const groupObjId = randomUUID();
    const now = new Date();
    const past = new Date(now.getTime() - 120_000);

    await db.firm.create({ data: { id: firmId, name: 'Slice 9 Advisory LLP' } });
    await db.user.createMany({
      data: [
        { id: adminId, email: 'admin9@firm.test', displayName: 'Admin Nine', role: 'ADMIN', active: true, tenantId, entraObjectId: randomUUID() },
        { id: partnerId, email: 'partner9@firm.test', displayName: 'Partner Nine', role: 'APPROVER', active: true, tenantId, entraObjectId: randomUUID() },
        { id: reviewerId, email: 'rev9@firm.test', displayName: 'Reviewer Nine', role: 'REVIEWER', active: true, tenantId, entraObjectId: randomUUID() },
        { id: billingId, email: 'billing9@firm.test', displayName: 'Billing Nine', role: 'BILLING', active: true, tenantId, entraObjectId: randomUUID() },
        { id: boundStaffId, email: 'alice.staff@firm.test', displayName: 'Alice Staff', role: 'PREPARER', active: true, tenantId, entraObjectId: boundStaffObjId },
      ],
    });
    await db.client.create({
      data: { id: clientId, firmId, name: 'Gulf Energy Holdings Q.S.C.', status: 'ACTIVE' },
    });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Statutory Audit',
        serviceRoute: 'FinancialStatementAudit',
        state: 'DELIVERABLE_RELEASE',
        version: 1,
      },
    });
    await db.membership.createMany({
      data: [
        { userId: partnerId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: reviewerId, firmId, clientId, engagementId, role: 'REVIEWER' },
        { userId: billingId, firmId, clientId, engagementId, role: 'BILLING' },
        { userId: boundStaffId, firmId, clientId, engagementId, role: 'PREPARER' },
      ],
    });
    const scope = { firmId, clientId, engagementId };
    await db.roleGrant.createMany({
      data: [
        { userId: adminId, firmId, capability: 'PRACTICE_MANAGE', grantedBy: adminId, grantedAt: past, reason: 'firm admin manage' },
        { userId: adminId, firmId, capability: 'PRACTICE_POST', grantedBy: adminId, grantedAt: past, reason: 'firm admin post' },
        { userId: adminId, firmId, capability: 'PRACTICE_READ', grantedBy: adminId, grantedAt: past, reason: 'read' },
        { userId: adminId, ...scope, capability: 'ENGAGEMENT_READ', grantedBy: adminId, grantedAt: past, reason: 'read' },
        { userId: adminId, ...scope, capability: 'LIFECYCLE_COMMAND', grantedBy: adminId, grantedAt: past, reason: 'lifecycle' },
        { userId: reviewerId, firmId, capability: 'PRACTICE_READ', grantedBy: adminId, grantedAt: past, reason: 'read' },
        { userId: reviewerId, ...scope, capability: 'ENGAGEMENT_READ', grantedBy: adminId, grantedAt: past, reason: 'read' },
        { userId: reviewerId, ...scope, capability: 'LIFECYCLE_COMMAND', grantedBy: adminId, grantedAt: past, reason: 'lifecycle' },
        { userId: billingId, firmId, capability: 'PRACTICE_MANAGE', grantedBy: adminId, grantedAt: past, reason: 'billing manage' },
        { userId: billingId, firmId, capability: 'PRACTICE_POST', grantedBy: adminId, grantedAt: past, reason: 'billing post' },
        { userId: boundStaffId, firmId, capability: 'PRACTICE_READ', grantedBy: adminId, grantedAt: past, reason: 'read' },
      ],
    });
    await db.firmIdentityBinding.create({
      data: {
        id: randomUUID(),
        firmId,
        userId: boundStaffId,
        tenantId,
        objectId: boundStaffObjId,
        email: 'alice.staff@firm.test',
        displayName: 'Alice Staff',
        source: 'VERIFIED_SIGN_IN',
        created: true,
        boundByUserId: adminId,
        boundAt: past,
      },
    });

    // M365 connection, setup session/draft, and verified capability for activate-archive
    const connRevId = randomUUID();
    const setupSessionId = randomUUID();
    const draftId = randomUUID();
    const capVerifId = randomUUID();
    const consentTime = new Date(past.getTime() - 26 * 3_600_000);
    await db.m365SetupSession.create({
      data: {
        id: setupSessionId,
        firmId,
        installationId: `slice9-install-${firmId.slice(0, 8)}`,
        bootstrapProofHash: sha256('bootstrap-proof'),
        capabilityHash: sha256('capability-hash'),
        state: 'CLAIMED',
        revision: 1n,
        claimedByUserId: adminId,
        claimedAt: past,
        consumedAt: past,
        expiresAt: new Date(now.getTime() + 3600_000),
      },
    });
    await db.m365ConnectionRevision.create({
      data: {
        id: connRevId,
        firmId,
        revision: 1n,
        tenantId,
        loginClientIdReference: 'env:ENTRA_CLIENT_ID',
        runtimeCredentialReference: 'env:ENTRA_CLIENT_SECRET',
        state: 'VERIFIED',
        consentState: 'VERIFIED',
        createdByUserId: adminId,
        createdAt: past,
        verifiedAt: past,
      },
    });
    await db.m365SetupDraft.create({
      data: {
        id: draftId,
        firmId,
        setupSessionId,
        revision: 3n,
        state: 'VERIFIED',
        expectedTenantId: tenantId,
        siteUrl: 'https://contoso.sharepoint.com/sites/auditsphere-archive',
        siteId: 'contoso.sharepoint.com,site-1,web-1',
        driveId: 'b!drive-archive-1',
        rootFolderId: '01ARCHIVEFOLDERROOT',
        connectionRevisionId: connRevId,
        accessProfile: 'APP_MEDIATED',
        createdAt: past,
        updatedAt: past,
      },
    });
    await db.m365TenantCapabilityVerification.create({
      data: {
        id: capVerifId,
        firmId,
        connectionRevisionId: connRevId,
        tenantId,
        capability: 'SELECTED_SITE',
        permission: 'Sites.Selected',
        state: 'VERIFIED',
        diagnosticCode: 'exact-resource-and-control-denial',
        observedByUserId: adminId,
        observedAt: consentTime,
      },
    });

    // PBC storage backfill candidate (StoredObject) & expired upload session (DocumentUploadSession)
    const storedObjId = randomUUID();
    await db.storedObject.create({
      data: {
        id: storedObjId,
        engagementId,
        key: `pbc/${engagementId}/bank-statement.pdf`,
        reference: null,
        sha256: sha256('bank-statement-bytes'),
        status: 'PENDING',
        createdAt: past,
      },
    });
    const expiredUploadId = randomUUID();
    await db.documentUploadSession.create({
      data: {
        id: expiredUploadId,
        firmId,
        clientId,
        engagementId,
        actorId: boundStaffId,
        category: '03_Fieldwork & Testing',
        originalFilename: 'stale-upload.pdf',
        declaredContentType: 'application/pdf',
        declaredSizeBytes: 1024,
        maxSizeBytes: 1024,
        status: 'INITIATED',
        storageKey: `uploads/${expiredUploadId}/stale-upload.pdf`,
        expiresAt: new Date(now.getTime() - 30_000),
      },
    });

    // Records archive fixture (specimens -> opinion -> signature approval -> deliverable release -> archive -> manifest -> review)
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const sigSpecimenId = randomUUID();
    const sealSpecimenId = randomUUID();
    await db.signatureSpecimen.create({
      data: {
        id: sigSpecimenId,
        firmId,
        userId: partnerId,
        pngContent: pngBytes,
        sha256: sha256(pngBytes),
        widthPixels: 200,
        heightPixels: 80,
        registeredAt: past,
      },
    });
    await db.firmSealSpecimen.create({
      data: {
        id: sealSpecimenId,
        firmId,
        version: 1n,
        pngContent: pngBytes,
        sha256: sha256(pngBytes),
        registeredByUserId: adminId,
        registeredAt: past,
      },
    });
    const reportBytes = Buffer.from('%PDF-1.4 unsigned audit report');
    const signedReportBytes = Buffer.from('%PDF-1.4 signed audit report');
    const opinionId = randomUUID();
    await db.auditOpinionRecord.create({
      data: {
        id: opinionId,
        firmId,
        clientId,
        engagementId,
        serviceRoute: 'FinancialStatementAudit',
        opinionType: 'UNMODIFIED',
        basisOfOpinion: 'Unmodified opinion for Slice 9 archive copy verification.',
        materialityAssessmentId: randomUUID(),
        reportDigest: sha256(reportBytes),
        reportBytes,
        recordedByUserId: adminId,
        recordedAt: past,
        version: 1,
      },
    });
    const partnerAssignmentId = randomUUID();
    await db.engagementStaffAssignment.create({
      data: {
        id: partnerAssignmentId,
        firmId,
        clientId,
        engagementId,
        userId: partnerId,
        staffingLevel: 'ENGAGEMENT_PARTNER',
        membershipRole: 'APPROVER',
        assignedAt: past,
        assignedByUserId: reviewerId,
      },
    });
    const sigApprovalId = randomUUID();
    await db.auditReportSignatureApproval.create({
      data: {
        id: sigApprovalId,
        firmId,
        clientId,
        engagementId,
        opinionRecordId: opinionId,
        reportSha256: sha256(reportBytes),
        partnerUserId: partnerId,
        partnerStaffAssignmentId: partnerAssignmentId,
        signatureSpecimenId: sigSpecimenId,
        signatureSpecimenSha256: sha256(pngBytes),
        firmSealSpecimenId: sealSpecimenId,
        firmSealSha256: sha256(pngBytes),
        signedReportBytes,
        signedReportSha256: sha256(signedReportBytes),
        reportDate: new Date(past.toISOString().slice(0, 10)),
        approvedAt: past,
        requestKey: randomUUID(),
      },
    });
    // Seed verified LOR scan & final invoice for AuditDeliverableRelease FK
    const portalUserId = randomUUID();
    const portalMembershipId = randomUUID();
    const firstSignInId = randomUUID();
    const oldPortalSessionId = randomUUID();
    const portalSessionId = randomUUID();
    const acceptanceDecisionId = randomUUID();
    const activationId = randomUUID();
    const repPolicyId = randomUUID();
    const mandateId = randomUUID();
    const repDraftId = randomUUID();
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
        data: { id: portalUserId, email: 'client9@firm.test', passwordHash: 'synthetic-hash', mustChangePassword: false, active: true },
      });
      await tx.portalMembership.create({
        data: { id: portalMembershipId, portalUserId, ...scope, version: 1, advanceClearedAt: past },
      });
      await tx.portalSession.createMany({
        data: [
          { id: oldPortalSessionId, portalUserId, tokenHash: sha256('old-ps9'), csrfHash: sha256('old-pc9'), mustChangePassword: true, revokedAt: now, expiresAt: new Date(now.getTime() + 3_600_000) },
          { id: portalSessionId, portalUserId, tokenHash: sha256('new-ps9'), csrfHash: sha256('new-pc9'), mustChangePassword: false, expiresAt: new Date(now.getTime() + 3_600_000) },
        ],
      });
      await tx.nativePortalPasswordRotation.create({
        data: { portalUserId, oldSessionId: oldPortalSessionId, newSessionId: portalSessionId },
      });
      await tx.portalFirstSignInReceipt.create({
        data: { id: firstSignInId, ...scope, portalUserId, membershipId: portalMembershipId, termsVersion: 'v1' },
      });
      await tx.nativePortalTermsConsent.create({
        data: { receiptId: firstSignInId, portalUserId, portalSessionId, membershipVersion: 1, termsDigest: '1'.repeat(64) },
      });
    });

    const proposalId = randomUUID();
    const proposalTokenId = randomUUID();
    const presentedSnapshot = { revision: 1, service: 'FinancialStatementAudit', periodStart: '2026-01-01', periodEnd: '2026-12-31', totalAmount: '50000.00', currency: 'QAR' };
    const termsDigest = sha256(JSON.stringify(presentedSnapshot));
    await db.commercialProposal.create({
      data: {
        id: proposalId, ...scope, service: 'FinancialStatementAudit', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
        totalAmount: '50000.00', currency: 'QAR', status: 'ACCEPTED', revision: 1, presentedSnapshot,
        clientResponse: { acceptedByPortalUserId: portalUserId, tokenId: proposalTokenId, acceptedAt: past.toISOString(), revision: 1, termsDigest },
        createdBy: adminId,
      },
    });
    await db.portalCredentialToken.create({
      data: {
        id: proposalTokenId, portalUserId, portalMembershipId, tokenHash: sha256('prop-tok9'), purpose: 'PROPOSAL_ACCEPTANCE',
        expiresAt: new Date(now.getTime() + 86400_000), consumedAt: past, proposalId, proposalRevision: 1, termsDigest,
      },
    });
    await db.engagementLetterRecord.create({
      data: { ...scope, proposalId, letterText: 'ISA 210 engagement letter for Slice 9', issuedBy: adminId },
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
      policyVersion: 'SLICE9-V1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID(),
    });
    await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'ADVANCE_50', dueOn: '2026-12-31' });
    const finalInvoice = (await issueInvoice(billingId, engagementId, {
      idempotencyKey: randomUUID(), kind: 'FINAL_50', dueOn: '2027-01-15',
    })) as { id: string };

    await db.clientAcceptanceDecision.create({
      data: {
        id: acceptanceDecisionId, ...scope, decision: 'Accepted', serviceRoute: 'FinancialStatementAudit', generation: BigInt(1),
        path: 'NEW_CLIENT', rationale: 'Slice 9 acceptance', evaluationTemplateVersion: 'CE-1.1', evaluationSnapshotDigest: 'c'.repeat(64),
        decidedByUserId: adminId, decidedAt: past,
      },
    });
    await db.engagementActivation.create({
      data: {
        id: activationId, ...scope, actorId: adminId, actorGeneration: '1', requestId: randomUUID(), requestHash: 'd'.repeat(64),
        reviewBasis: 'e'.repeat(64), acceptanceDecisionId, acceptancePath: 'NEW_CLIENT', clientGeneration: BigInt(1),
        engagementGeneration: 1, resultGeneration: 2, activatedAt: past, evidence: {},
      },
    });
    const repTemplateText = 'Management representation letter template for Slice 9 archive copy verification and statutory archival witness test.';
    const repTemplateSha = sha256(repTemplateText);
    const repDraftBytes = Buffer.alloc(240, 0x45);
    const repDraftSha = sha256(repDraftBytes);
    const scanPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nSigned\n%%EOF\n', 'utf8');
    const scanSha = sha256(scanPdf);
    await db.nativeRepresentationPolicy.create({
      data: {
        id: repPolicyId, ...scope, activationId, templateText: repTemplateText, templateSha256: repTemplateSha,
        templateVersion: 'LOCAL-REPRESENTATION-V1', approvalReference: 'REP-POLICY-001', approvalEvidenceSha256: '2'.repeat(64),
        authoredByUserId: reviewerId, approvedByUserId: adminId, validFrom: new Date(now.getTime() - 3600_000), validUntil: new Date(now.getTime() + 86400_000),
      },
    });
    await db.nativeRepresentationMandate.create({
      data: {
        id: mandateId, ...scope, policyId: repPolicyId, membershipId: portalMembershipId, membershipVersion: 1, portalUserId,
        termsReceiptId: firstSignInId, termsDigest: '1'.repeat(64), authorityReference: 'BOARD-MANDATE-001', authorityEvidenceSha256: '3'.repeat(64),
        approvedByUserId: adminId, validFrom: new Date(now.getTime() - 3600_000), validUntil: new Date(now.getTime() + 86400_000),
      },
    });
    await db.nativeRepresentationDraft.create({
      data: {
        id: repDraftId, ...scope, policyId: repPolicyId, activationId, version: 1, artifactDate: new Date('2026-12-18'),
        templateSha256: repTemplateSha, sourceDigest: '4'.repeat(64), sourceModel: { title: 'FY2026 LOR' }, artifactSha256: repDraftSha,
        content: repDraftBytes, fileName: `representation-letter-${repDraftId}-v1.docx`, actorUserId: reviewerId, actorSessionId: randomUUID(), actorEpoch: BigInt(1),
        requestId: repDraftId, reviewBasis: '5'.repeat(64), requestHash: '6'.repeat(64), receipt: { draftId: repDraftId }, createdAt: past,
      },
    });
    await db.nativeRepresentationDisclosure.create({
      data: {
        id: disclosureId, ...scope, draftId: repDraftId, mandateId, membershipId: portalMembershipId, membershipVersion: 1, portalUserId,
        termsReceiptId: firstSignInId, artifactSha256: repDraftSha, sourceDigest: '4'.repeat(64), actorUserId: reviewerId,
        actorSessionId: randomUUID(), actorEpoch: BigInt(1), requestId: disclosureId, reviewBasis: '7'.repeat(64),
        requestHash: '8'.repeat(64), receipt: { disclosureId }, createdAt: past,
      },
    });
    await db.nativeRepresentationAcknowledgement.create({
      data: { id: ackId, ...scope, reviewId: disclosureId, portalUserId, portalSessionId, artifactSha256: repDraftSha, reviewed: true, createdAt: past },
    });
    await db.staffCertification.create({
      data: { id: certId, firmId, userId: partnerId, name: 'CPA', issuer: 'QFCRA', recordedAt: past, recordedByUserId: reviewerId },
    });
    await db.staffCertificationReview.create({
      data: {
        id: certReviewId, firmId, certificationId: certId, revision: BigInt(1), requestId: randomUUID(), requestDigest: '9'.repeat(64),
        subjectUserId: partnerId, sourceName: 'CPA', sourceIssuer: 'QFCRA', sourceRecordedAt: past, sourceRecordedByUserId: reviewerId,
        sourceDigest: 'a'.repeat(64), decision: 'VERIFIED', reviewedByUserId: adminId, reviewedAt: past, evidenceReference: 'CERT-9', reason: 'Verified',
      },
    });
    await db.engagementStaffingChange.create({
      data: {
        id: staffChangeId, firmId, engagementId, assignmentId: partnerAssignmentId, targetUserId: partnerId, actorId: reviewerId,
        actorGeneration: '1', requestId: randomUUID(), action: 'ASSIGN', requestHash: 'b'.repeat(64), reviewBasis: 'c'.repeat(64), previewJson: '{}', createdAt: past,
      },
    });
    await db.nativeRepresentationScanPolicy.create({
      data: {
        id: scanPolicyId, ...scope, representationPolicyId: repPolicyId, mandateId, assignmentId: partnerAssignmentId,
        assignmentReceiptId: staffChangeId, certificationId: certId, certificationReviewId: certReviewId, certificationSourceDigest: 'a'.repeat(64),
        authorizedSignatory: 'Authorized Client Signatory', signatoryAuthorityDigest: '3'.repeat(64), approvedByUserId: partnerId,
        validFrom: new Date(now.getTime() - 3600_000), validUntil: new Date(now.getTime() + 86400_000),
      },
    });
    await db.nativeRepresentationScan.create({
      data: {
        id: scanId, ...scope, policyId: scanPolicyId, deliverableId: repDraftId, reviewId: disclosureId, acknowledgementId: ackId,
        mandateId, membershipId: portalMembershipId, membershipVersion: 1, consentReceiptId: firstSignInId,
        actorPortalUserId: portalUserId, actorPortalSessionId: portalSessionId, letterSha256: repDraftSha, sourceDigest: '4'.repeat(64),
        scanSha256: scanSha, signatory: 'Authorized Client Signatory', content: scanPdf, uploadedAt: past,
      },
    });
    await db.nativeRepresentationScanVerification.create({
      data: {
        id: scanVerificationId, ...scope, scanId, policyId: scanPolicyId, assignmentId: partnerAssignmentId, assignmentReceiptId: staffChangeId,
        certificationId: certId, certificationReviewId: certReviewId, actorUserId: partnerId, actorSessionId: randomUUID(), actorEpoch: BigInt(0),
        letterSha256: repDraftSha, scanSha256: scanSha, signatoryAuthorityDigest: '3'.repeat(64),
        reason: 'Verified signed LOR scan', reviewed: true, verifiedAt: now, receipt: { verificationId: scanVerificationId },
      },
    });

    const releaseId = randomUUID();
    await db.auditDeliverableRelease.create({
      data: {
        id: releaseId,
        firmId,
        clientId,
        engagementId,
        signatureApprovalId: sigApprovalId,
        representationScanVerificationId: scanVerificationId,
        finalInvoiceId: finalInvoice.id,
        bundleManifestJson: { files: ['report.pdf'] },
        bundleManifestSha256: sha256('bundle-manifest'),
        portalUploadsFrozenAt: past,
        issuedByUserId: adminId,
        issuedAt: past,
        requestKey: randomUUID(),
      },
    });
    const archiveId = randomUUID();
    await db.recordsArchive.create({
      data: {
        id: archiveId,
        firmId,
        clientId,
        engagementId,
        releaseId,
        profileId: 'FSA_STATUTORY_ARCHIVE',
        profileVersion: 1,
        status: 'BUILT',
        createdByUserId: adminId,
        createdAt: past,
      },
    });
    async function seedManifest(manifestVersion: number, fault?: 'digest' | 'review' | 'self' | 'count' | 'version' | 'scope', entryCount = 2) {
      const manifestId = randomUUID();
      const entries = Array.from({ length: entryCount }, (_, index) => {
        const payloadBytes = Buffer.from(index === 0 ? '%PDF-1.4 signed report' : '{"manifest":"audit-trail"}');
        return {
          ordinal: index + 1,
          entryKind: index === 0 ? 'DELIVERABLE_REPORT' : 'CORRESPONDENCE_LOG',
          relativeName: '05_Final_Archive/' + (index === 0 ? 'signed-report.pdf' : `correspondence-${index}.json`),
          contentHash: sha256(payloadBytes),
          byteCount: payloadBytes.byteLength,
          payloadBytes,
        };
      });
      const digest = fault === 'digest' ? sha256('incorrect') : sha256(JSON.stringify({
        schemaVersion: 'records-manifest.v1', archiveId, ...scope, manifestVersion, releaseId, commercialBundleId: null,
        entries: entries.map(({ ordinal, entryKind, relativeName, contentHash, byteCount }) =>
          ({ ordinal, entryKind, relativeName, contentHash, byteCount })),
      }));
      await db.recordsArchiveManifest.create({ data: {
        id: manifestId, ...scope, archiveId, manifestVersion, status: 'BUILT', completenessStatus: 'COMPLETE',
        digest, entryCount: fault === 'count' ? 3 : entries.length, builtByUserId: adminId, builtAt: past, requestKey: randomUUID(),
      } });
      await db.recordsArchiveManifestEntry.createMany({
        data: entries.map(entry => ({ id: randomUUID(), manifestId, ...entry })),
      });
      await db.recordsArchiveManifestReview.create({ data: {
        id: randomUUID(), ...scope, archiveId, manifestId, manifestVersion,
        ...(fault === 'version' ? { manifestVersion: manifestVersion + 1 } : {}),
        ...(fault === 'scope' ? { clientId: randomUUID() } : {}),
        manifestDigest: fault === 'review' ? sha256('wrong review') : digest,
        reviewedByUserId: fault === 'self' ? adminId : reviewerId, reviewedAt: past, requestKey: randomUUID(),
      } });
      return digest;
    }

    const adminSession = await createStaffSession(adminId, now);
    const revSession = await createStaffSession(reviewerId, now);

    const req = async (
      session: { sessionToken: string },
      method: 'GET' | 'POST',
      path: string,
      body?: unknown,
      requestOrigin = origin,
    ) => {
      const xsrf = staffXsrfToken(session.sessionToken);
      const headers: Record<string, string> = {
        cookie: `${STAFF_SESSION_COOKIE}=${session.sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
        origin: requestOrigin,
        'x-xsrf-token': xsrf,
      };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${requestOrigin}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await response.text();
      return { status: response.status, json: text ? JSON.parse(text) : null };
    };

    // 0. Non-admin denial across administration routes
    const deniedSearch = await req(revSession, 'POST', '/api/ui/administration/directory/search', {
      prefix: 'Al',
      domain: '',
      browse: false,
      pageToken: null,
    });
    assert.equal(deniedSearch.status, 403);

    // 1–5. Directory routes (search, binding, bind, create, invite)
    const searchRes = await req(adminSession, 'POST', '/api/ui/administration/directory/search', {
      prefix: 'Al',
      domain: 'firm.test',
      browse: false,
      pageToken: null,
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.json.value.users.length, 1);
    assert.equal(searchRes.json.value.users[0].objectId, boundStaffObjId);

    // Matching identities after the first hundred and duplicate display names must remain reachable.
    const directoryPeople = Array.from({ length: 127 }, (_, i) => ({
      id: randomUUID(), tenantId, entraObjectId: randomUUID(), role: 'PREPARER' as const,
      email: `person${i}@pages.test`, active: i !== 125,
      displayName: i < 100 ? 'A Directory' : i === 126 ? 'Z%_Literal' : 'Zulu Staff',
    }));
    const foreignIdentity = { ...directoryPeople[100], id: randomUUID(), tenantId: randomUUID(),
      entraObjectId: randomUUID(), email: 'foreign@pages.test' };
    await db.user.createMany({ data: [...directoryPeople, foreignIdentity,
      { ...directoryPeople[100], id: randomUUID(), entraObjectId: randomUUID(), email: 'unassigned@pages.test' }] });
    await db.roleGrant.createMany({ data: [...directoryPeople, foreignIdentity].map(person => ({ userId: person.id, firmId,
      capability: 'PRACTICE_READ' as const, grantedBy: adminId, grantedAt: past, reason: 'directory page fixture' })) });
    // Keep the pagination workload separate from archive-copy requests under the same rate policy.
    const paging = await listener();
    try {
      const directoryOrigin = await paging.getUrl();
      const directory = (prefix: string, pageToken: string | null = null, session = adminSession, browse = false) =>
        req(session, 'POST', '/api/ui/administration/directory/search', { prefix, domain: 'pages.test', browse, pageToken }, directoryOrigin);
      const firstPage = await directory('zu');
      assert.equal(firstPage.status, 200);
      assert.equal(firstPage.json.value.users.length, 25);
      const token = firstPage.json.value.nextPageToken;
      assert.ok(typeof token === 'string' && token.length > 0);
      const lastPage = await directory('zu', token);
      assert.equal(lastPage.status, 200);
      assert.equal(lastPage.json.value.nextPageToken, null);
      const ids = [...firstPage.json.value.users, ...lastPage.json.value.users].map(u => u.objectId).sort();
      assert.deepEqual(ids, directoryPeople.slice(100, 126).map(u => u.entraObjectId).sort());
      assert.equal((await directory('zu', token + 'x')).status, 400);
      const tampered = token.slice(0, -1) + (token.endsWith('x') ? 'y' : 'x');
      assert.equal((await directory('zu', tampered)).status, 400);
      assert.equal((await directory('zu', token, adminSession, true)).status, 400);
      assert.equal((await directory('ze', token)).status, 400);
      assert.equal((await directory('zu', token, await createStaffSession(adminId, now))).status, 400);
      assert.equal((await directory('zu', token, revSession)).status, 403);
      assert.deepEqual((await directory('Z%_')).json.value.users.map((u: { objectId: string }) => u.objectId), [directoryPeople[126].entraObjectId]);
      assert.equal((await directory('person125@')).json.value.users[0].accountEnabled, false);
      let browsePage = await directory('', null, adminSession, true);
      const browsed: string[] = [];
      for (let i = 0; i < 6; i++) {
        assert.equal(browsePage.status, 200);
        browsed.push(...browsePage.json.value.users.map((u: { objectId: string }) => u.objectId));
        const next = browsePage.json.value.nextPageToken;
        if (!next) break;
        browsePage = await directory('', next, adminSession, true);
      }
      assert.equal(browsePage.json.value.nextPageToken, null);
      assert.deepEqual(browsed.sort(), directoryPeople.filter(p => p.active).map(p => p.entraObjectId).sort());

      const boundary = firstPage.json.value.users[24].objectId;
      await db.user.update({ where: { tenantId_entraObjectId: { tenantId, entraObjectId: boundary } },
        data: { displayName: 'Moved outside the search' } });
      assert.equal((await directory('zu', token)).status, 409);

      const bindingStatus = (objectId: string) => req(adminSession, 'GET',
        `/api/ui/administration/directory/binding?tenantId=${tenantId}&objectId=${objectId}`, undefined, directoryOrigin);
      const unboundCheck = await bindingStatus(newBindObjId);
      assert.equal(unboundCheck.status, 200);
      assert.equal(unboundCheck.json.bound, false);
      assert.equal(unboundCheck.json.userId, null);

      // An object ID and a review checkbox do not establish a sign-in.
      const bindPath = '/api/ui/administration/directory/bind';
      const candidate = { objectId: newBindObjId, guest: false, reviewed: true };
      const bind = (input: typeof candidate, session = adminSession) => req(session, 'POST', bindPath, input, directoryOrigin);
      const bindingCount = await db.firmIdentityBinding.count({ where: { firmId } });
      const beforeUsers = await db.user.count();
      assert.equal((await bind(candidate, revSession)).status, 403);
      assert.equal((await bind({ ...candidate, reviewed: false })).status, 400);
      for (const input of [candidate, { ...candidate, guest: true }, { ...candidate, objectId: boundStaffObjId }]) {
        const blocked = await bind(input);
        assert.equal(blocked.status, 409);
        assert.equal(blocked.json.code, 'external.unconfigured');
      }
      assert.equal(await db.user.count(), beforeUsers);
      assert.equal(await db.firmIdentityBinding.count({ where: { firmId } }), bindingCount);
      assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, operation: 'DIRECTORY_IDENTITY_BOUND' } }), 0);
      assert.equal(await db.securityEvent.count({ where: { actorId: adminId, action: 'DIRECTORY_IDENTITY_BOUND' } }), 0);

      const bindRes = await req(adminSession, 'POST', '/api/ui/administration/access/bind-manual', {
        tenantId, subject: newBindObjId, email: 'roster@firm.test', displayName: 'Roster Staff',
        userKind: 'Staff', source: 'APPROVED_ROSTER',
      }, directoryOrigin);
      assert.equal(bindRes.status, 200);
      const rosterId = bindRes.json.value.userId;
      assert.match(rosterId, /^[0-9a-f-]{36}$/);
      assert.equal(await db.roleGrant.count({ where: { userId: rosterId } }), 0);
      assert.equal((await db.firmIdentityBinding.findFirstOrThrow({ where: { firmId, userId: rosterId } })).source, 'APPROVED_ROSTER');
      for (const [objectId, userId, disabled] of [[newBindObjId, rosterId, false], [directoryPeople[125].entraObjectId,
        directoryPeople[125].id, true], [boundStaffObjId, boundStaffId, false]] as const) {
        const local = await bindingStatus(objectId);
        assert.equal(local.status, 200);
        assert.equal(local.json.bound, true);
        assert.equal(local.json.userId, userId);
        assert.equal(local.json.userKind, 'Staff');
        assert.equal(local.json.localDisabled, disabled);
        assert.equal(local.json.verificationStartedAt, null);
        assert.equal(local.json.directoryEnabledState, null);
        assert.equal(local.json.directoryUserType, null);
      }
    } finally {
      await paging.close();
    }

    const createKey = `slice9-create-${randomUUID()}`;
    const createBody = {
      request: {
        idempotencyKey: createKey,
        displayName: 'New Auditor',
        userPrincipalName: 'new.auditor@firm.test',
        mailNickname: 'newauditor',
        accountEnabled: true,
        role: 'Staff',
        scopeKind: 'CLIENT',
        clientId,
        engagementId: null,
        reason: 'Onboard new engagement auditor',
      },
      reviewed: true,
      reviewedPasswordHandling: true,
    };
    const createRes = await req(adminSession, 'POST', '/api/ui/administration/directory/create', createBody);
    assert.equal(createRes.status, 200);
    assert.equal(createRes.json.value.state, 'BLOCKED_EXTERNAL');
    assert.equal(createRes.json.value.temporaryPassword, null);
    const createOpId = createRes.json.value.operationId;

    // Idempotent replay + conflict check
    const createReplay = await req(adminSession, 'POST', '/api/ui/administration/directory/create', createBody);
    assert.equal(createReplay.status, 200);
    assert.equal(createReplay.json.value.operationId, createOpId);

    const createConflict = await req(adminSession, 'POST', '/api/ui/administration/directory/create', {
      ...createBody,
      request: { ...createBody.request, userPrincipalName: 'other.auditor@firm.test' },
    });
    assert.equal(createConflict.status, 409);

    const inviteRes = await req(adminSession, 'POST', '/api/ui/administration/directory/invite', {
      request: {
        idempotencyKey: `slice9-invite-${randomUUID()}`,
        email: 'cfo@gulfenergy.test',
        clientId,
        engagementId,
        reason: 'Invite client CFO to PBC portal',
      },
      reviewed: true,
      reviewedPasswordHandling: false,
    });
    assert.equal(inviteRes.status, 200);
    assert.equal(inviteRes.json.value.state, 'BLOCKED_EXTERNAL');
    assert.equal(inviteRes.json.value.temporaryPassword, null);

    // 6–10. Managed Groups routes (approve, members, preview, change, retire)
    const approveGroupRes = await req(adminSession, 'POST', '/api/ui/administration/groups/approve', {
      groupObjectId: groupObjId,
      purpose: 'Audit Engagement Collaboration',
      reason: 'Approve managed SharePoint collaboration group',
      reviewed: true,
    });
    assert.equal(approveGroupRes.status, 200);
    const managedGroupId = approveGroupRes.json.value.id;

    const accessPath = '/api/ui/administration/access';
    assert.equal((await req(revSession, 'GET', accessPath)).status, 403);
    const foreignGroup = await db.m365ManagedGroup.create({ data: {
      id: randomUUID(), firmId, tenantId: randomUUID(), groupObjectId: randomUUID(), displayName: 'Other tenant',
      purpose: 'Other collaboration group', reason: 'Different tenant scope', approvedByUserId: adminId,
    } });
    const listed = await req(adminSession, 'GET', accessPath);
    assert.equal(listed.status, 200);
    assert.equal(listed.json.groups.length, 1);
    assert.equal(listed.json.groups[0].id, managedGroupId);
    assert.equal(listed.json.groups[0].groupObjectId, groupObjId);
    assert.equal(listed.json.groups[0].approvedBy, 'Admin Nine');
    assert.equal(listed.json.groups[0].reason, undefined);

    const membersRes = await req(adminSession, 'POST', `/api/ui/administration/groups/${managedGroupId}/members`, {
      pageToken: null,
    });
    assert.equal(membersRes.status, 409);
    assert.equal(membersRes.json.code, 'external.unconfigured');
    assert.equal(membersRes.json.value, undefined);
    const groupPath = `/api/ui/administration/groups/${managedGroupId}`;
    assert.equal((await req(revSession, 'POST', groupPath + '/members', {})).status, 403);
    assert.equal((await req(adminSession, 'POST', `/api/ui/administration/groups/${randomUUID()}/members`, {})).status, 404);

    const previewGroupRes = await req(adminSession, 'POST', `/api/ui/administration/groups/${managedGroupId}/preview`, {
      userId: boundStaffId,
    });
    assert.equal(previewGroupRes.status, 409);
    assert.equal(previewGroupRes.json.code, 'external.unconfigured');
    assert.equal(previewGroupRes.json.value, undefined);
    assert.equal((await req(revSession, 'POST', groupPath + '/preview', { userId: boundStaffId })).status, 403);
    const foreignPreview = await req(adminSession, 'POST', groupPath + '/preview', { userId: foreignIdentity.id });
    assert.equal(foreignPreview.json.code, 'user.unbound');

    const groupRequest = {
      idempotencyKey: `slice9-grp-${randomUUID()}`, managedGroupId, userId: boundStaffId, add: true,
      reason: 'Grant collaboration membership for fieldwork', expectedExistingMembership: false,
    };
    const changeGroup = (request: typeof groupRequest) =>
      req(adminSession, 'POST', '/api/ui/administration/groups/change', { request, reviewed: true });
    assert.equal((await changeGroup({ ...groupRequest, managedGroupId: foreignGroup.id })).status, 404);
    assert.equal((await req(adminSession, 'POST', `/api/ui/administration/groups/${foreignGroup.id}/members`, {})).status, 404);
    assert.equal((await changeGroup({ ...groupRequest, userId: foreignIdentity.id })).json.code, 'user.unbound');
    for (const add of [true, false]) {
      const request = add ? groupRequest : { ...groupRequest, idempotencyKey: randomUUID(), add, expectedExistingMembership: true };
      const result = await changeGroup(request);
      assert.equal(result.status, 200);
      assert.equal(result.json.value.state, 'BLOCKED_EXTERNAL');
      assert.deepEqual((await changeGroup(request)).json.value, result.json.value);
      assert.equal((await changeGroup({ ...request, expectedExistingMembership: add })).json.code, 'idempotency.conflict');
      assert.equal((await changeGroup({ ...request, reason: 'Different change reason' })).json.code, 'idempotency.conflict');
      const events = await db.m365AdministrationEvent.findMany({
        where: { firmId, providerCorrelationId: result.json.value.correlationId },
        select: { oldState: true, newState: true, operation: true },
      });
      assert.deepEqual(events, [{ oldState: add ? 'UNVERIFIED_EXPECTED_NOT_MEMBER' : 'UNVERIFIED_EXPECTED_MEMBER',
        newState: 'BLOCKED_EXTERNAL', operation: add ? 'ADD_GROUP_MEMBER' : 'REMOVE_GROUP_MEMBER' }]);
    }

    const retireGroupRes = await req(adminSession, 'POST', `/api/ui/administration/groups/${managedGroupId}/retire`, {
      reason: 'Retire allowlist entry after engagement completion',
      reviewed: true,
    });
    assert.equal(retireGroupRes.status, 200);
    const foreignFirmId = randomUUID(), foreignOperationId = randomUUID();
    await db.firm.create({ data: { id: foreignFirmId, name: 'Independent administration' } });
    const operation = await db.m365ExternalOperation.findUniqueOrThrow({ where: { id: createOpId } });
    await db.m365ExternalOperation.createMany({ data: [
      { ...operation, id: foreignOperationId, firmId: foreignFirmId, target: 'other-firm@fixture.test' },
      { ...operation, id: randomUUID(), tenantId: foreignIdentity.tenantId, idempotencyKey: randomUUID(), target: 'other-tenant@fixture.test' },
    ] });
    const workspace = await req(adminSession, 'GET', accessPath);
    assert.equal(workspace.status, 200);
    assert.deepEqual(workspace.json.groups, []);
    const { operations: adminOperations, history } = workspace.json;
    assert.equal(adminOperations.length, 4);
    assert.equal(adminOperations[0].kind, 'REMOVE_GROUP_MEMBER');
    assert.equal(adminOperations[0].resultObjectId, null, 'input object IDs are not provider results');
    assert.equal(adminOperations[0].requestedBy, 'Admin Nine');
    assert.equal(adminOperations[0].state, 'BLOCKED_EXTERNAL');
    assert.equal(adminOperations.at(-1).id, createOpId);
    assert.ok(history.some((row: { operation: string; target: string }) =>
      row.operation === 'ROLE_GRANTED' && row.target === 'Alice Staff'));
    for (const op of adminOperations) {
      assert.equal(history.filter((row: { microsoftOperation: string }) => row.microsoftOperation === op.id).length, 1);
    }
    assert.doesNotMatch(JSON.stringify({ adminOperations, history }), /other-(firm|tenant)@fixture|idempotencyKey|temporaryPassword/);
    assert.ok(!JSON.stringify(workspace.json).includes(createKey));

    // Retired group refuses further member reads
    const membersAfterRetire = await req(adminSession, 'POST', `/api/ui/administration/groups/${managedGroupId}/members`, {
      pageToken: null,
    });
    assert.equal(membersAfterRetire.status, 409);
    assert.equal(membersAfterRetire.json.code, 'group.retired');
    assert.equal((await req(adminSession, 'POST', groupPath + '/preview', { userId: boundStaffId })).json.code, 'group.retired');

    // 11–17. M365 Client Sites, Operations Recovery, Mail Auth Evidence, Secondary Archive Resource
    const siteReviewRes = await req(adminSession, 'GET', `/api/ui/administration/microsoft365/client-sites/${clientId}/review`);
    assert.equal(siteReviewRes.status, 200);
    assert.equal(siteReviewRes.json.clientId, clientId);
    assert.equal(siteReviewRes.json.eligible, true);

    const staffReviewRes = await req(adminSession, 'GET', `/api/ui/administration/microsoft365/client-sites/${clientId}/staff-review`);
    assert.equal(staffReviewRes.status, 200);
    assert.equal(staffReviewRes.json.clientId, clientId);
    assert.equal(staffReviewRes.json.eligible, false); // site is NOT_PROVISIONED yet

    // Stale reviewToken rejected
    const staleSiteReq = await req(adminSession, 'POST', `/api/ui/administration/microsoft365/client-sites/${clientId}/request`, {
      reviewToken: '0'.repeat(64),
      reconcileOnly: false,
      reason: 'Provision dedicated client site',
      reviewed: true,
    });
    assert.equal(staleSiteReq.status, 409);

    const sitePath = `/api/ui/administration/microsoft365/client-sites/${clientId}`;
    assert.equal((await req(revSession, 'GET', sitePath + '/review')).status, 403);
    const requestSite = () => req(adminSession, 'POST', sitePath + '/request', {
      reviewToken: siteReviewRes.json.reviewToken,
      reconcileOnly: false,
      reason: 'Provision dedicated client site',
      reviewed: true,
    });
    const attempts = await Promise.all([requestSite(), requestSite()]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
    assert.equal(attempts.find(r => r.status === 409)!.json.code, 'revision.stale');
    const siteReqRes = attempts.find(r => r.status === 200)!;
    assert.equal(await db.m365ExternalOperation.count({ where: { firmId, clientId, kind: 'PROVISION_CLIENT_SITE' } }), 1);
    assert.equal(siteReqRes.json.value.clientId, clientId);
    assert.equal(siteReqRes.json.value.state, 'BLOCKED_EXTERNAL');

    // A previous tenant's receipt cannot be inspected, reconciled or reused in the current tenant.
    const priorId = randomUUID(), priorKey = randomUUID(), priorInviteKey = randomUUID();
    const invitation = await db.m365ExternalOperation.findUniqueOrThrow({ where: { id: inviteRes.json.value.operationId } });
    await db.m365ExternalOperation.createMany({ data: [
      { ...operation, id: priorId, tenantId: foreignIdentity.tenantId, idempotencyKey: priorKey },
      { ...invitation, id: randomUUID(), tenantId: foreignIdentity.tenantId, idempotencyKey: priorInviteKey },
    ] });
    const recovery = await listener();
    try {
      const recoveryOrigin = await recovery.getUrl();
      const operationPath = '/api/ui/administration/microsoft365/operations/';
      const reviews = () => db.m365AdministrationEvent.count({ where: { firmId, operation: 'EXTERNAL_OPERATION_RECONCILE_REVIEWED' } });
      const before = await reviews();
      for (const id of [priorId, foreignOperationId, randomUUID()]) {
        const detail = await req(adminSession, 'GET', operationPath + id, undefined, recoveryOrigin);
        assert.equal(detail.status, 404);
        assert.equal(detail.json.code, 'operation.not-found');
        const reconcile = await req(adminSession, 'POST', operationPath + id + '/resume', { reviewed: true }, recoveryOrigin);
        assert.equal(reconcile.status, 404);
        assert.equal(reconcile.json.code, 'operation.not-found');
      }
      assert.equal((await req(revSession, 'POST', operationPath + createOpId + '/resume', { reviewed: true }, recoveryOrigin)).status, 403);
      assert.equal(await reviews(), before);
      const wrongDirectory = { tenantId: foreignIdentity.tenantId, objectId: foreignIdentity.entraObjectId };
      const binding = await req(adminSession, 'GET', '/api/ui/administration/directory/binding?' +
        new URLSearchParams(wrongDirectory), undefined, recoveryOrigin);
      assert.equal(binding.json.code, 'directory.tenant-mismatch');
      const bind = await req(adminSession, 'POST', '/api/ui/administration/directory/bind',
        { ...wrongDirectory, guest: false, reviewed: true }, recoveryOrigin);
      assert.equal(bind.json.code, 'directory.tenant-mismatch');
      assert.equal(await db.firmIdentityBinding.count({ where: { firmId, ...wrongDirectory } }), 0);
      const changedReason = await req(adminSession, 'POST', '/api/ui/administration/directory/create', {
        ...createBody, request: { ...createBody.request, reason: 'A different purpose for the same account' },
      }, recoveryOrigin);
      assert.equal(changedReason.json.code, 'idempotency.conflict');
      const priorCreate = await req(adminSession, 'POST', '/api/ui/administration/directory/create', {
        ...createBody, request: { ...createBody.request, idempotencyKey: priorKey },
      }, recoveryOrigin);
      assert.equal(priorCreate.status, 409);
      assert.equal(priorCreate.json.code, 'idempotency.conflict');
      const priorInvite = await req(adminSession, 'POST', '/api/ui/administration/directory/invite', {
        request: { idempotencyKey: priorInviteKey, email: invitation.target, clientId, engagementId, reason: invitation.reason },
        reviewed: true, reviewedPasswordHandling: false,
      }, recoveryOrigin);
      assert.equal(priorInvite.status, 409);
      assert.equal(priorInvite.json.code, 'idempotency.conflict');

      const site = await db.m365ExternalOperation.findUniqueOrThrow({ where: { id: siteReqRes.json.value.operationId } });
      const sitePath = `/api/ui/administration/microsoft365/client-sites/${clientId}/review`;
      const review = await req(adminSession, 'GET', sitePath, undefined, recoveryOrigin);
      assert.equal(review.json.operationId, site.id);
      await db.m365ExternalOperation.create({ data: { ...site, id: randomUUID(), tenantId: foreignIdentity.tenantId,
        createdAt: new Date(site.createdAt.getTime() + 1000) } });
      const refreshed = await req(adminSession, 'GET', sitePath, undefined, recoveryOrigin);
      assert.equal(refreshed.json.operationId, site.id);
      assert.equal(refreshed.json.reviewToken, review.json.reviewToken);
    } finally {
      await recovery.close();
    }

    const getOpRes = await req(adminSession, 'GET', `/api/ui/administration/microsoft365/operations/${createOpId}`);
    assert.equal(getOpRes.status, 200);
    assert.equal(getOpRes.json.operationId, createOpId);
    assert.equal(getOpRes.json.kind, 'CREATE_TENANT_USER');

    const resumeOpRes = await req(adminSession, 'POST', `/api/ui/administration/microsoft365/operations/${createOpId}/resume`, {
      reviewed: true,
    });
    assert.equal(resumeOpRes.status, 200);
    assert.equal(resumeOpRes.json.value.operationId, createOpId);
    assert.equal(resumeOpRes.json.value.temporaryPassword, null);

    const mailPayload = Buffer.from('{"policy":"LEGACY_APPLICATION_ACCESS_POLICY","sender":"noreply@firm.test"}');
    const mailCms = Buffer.from('DETACHED-CMS-SIGNATURE-BYTES');
    const enrollRes = await req(adminSession, 'POST', '/api/ui/administration/microsoft365/mail-authorization-evidence/enroll', {
      canonicalPayloadBase64: mailPayload.toString('base64'),
      detachedCmsBase64: mailCms.toString('base64'),
      reviewed: true,
    });
    assert.equal(enrollRes.status, 200);
    assert.match(enrollRes.json.value, /^[0-9a-f-]{36}$/);
    const enrolledRow = await db.m365MailAuthorizationEvidence.findUnique({ where: { id: enrollRes.json.value } });
    assert.ok(enrolledRow);
    assert.equal(enrolledRow.attestationSha256, computeMailAttestationDigest(mailPayload, mailCms));

    // Stale draft revision rejected on activate-archive
    const staleActivate = await req(adminSession, 'POST', '/api/ui/administration/microsoft365/resources/activate-archive', {
      draftId,
      expectedRevision: '2',
      connectionRevisionId: connRevId,
      capabilityVerificationId: capVerifId,
      tenantId,
      siteId: 'contoso.sharepoint.com,site-1,web-1',
      driveId: 'b!drive-archive-1',
      rootFolderId: '01ARCHIVEFOLDERROOT',
      displayUrl: 'https://contoso.sharepoint.com/sites/auditsphere-archive',
      accessProfile: 'APP_MEDIATED',
      reviewed: true,
    });
    assert.equal(staleActivate.status, 409);

    let archiveDrive = 'b!drive-archive-1';
    let archiveRevision = '3';
    const activate = (capabilityVerificationId: string) => req(adminSession, 'POST',
      '/api/ui/administration/microsoft365/resources/activate-archive', {
        draftId, expectedRevision: archiveRevision, connectionRevisionId: connRevId, capabilityVerificationId, tenantId,
        siteId: 'contoso.sharepoint.com,site-1,web-1', driveId: archiveDrive, rootFolderId: '01ARCHIVEFOLDERROOT',
        displayUrl: 'https://contoso.sharepoint.com/sites/auditsphere-archive', accessProfile: 'APP_MEDIATED', reviewed: true,
      });
    const refusedProof = async (id: string) => {
      const response = await activate(id);
      assert.equal(response.status, 409);
      assert.equal(response.json.code, 'verification.required');
    };
    await refusedProof(capVerifId);
    const consentId = randomUUID();
    const consentActor = randomUUID();
    const expires = new Date(consentTime.getTime() + 60_000);
    await db.m365TenantConsentAttempt.create({ data: {
      id: consentId, firmId, setupDraftId: draftId, initiatedByUserId: adminId, initiatingSessionGeneration: '0',
      initiatorObjectId: consentActor, expectedTenantId: tenantId, applicationClientId: randomUUID(), stateHash: sha256('consent'),
      state: 'CONSENT_VERIFIED', createdAt: new Date(consentTime.getTime() - 1000), expiresAt: expires, identityStateHash: sha256('identity'),
      nonceHash: sha256('nonce'), identityExpiresAt: expires, consentingTenantId: tenantId, consentingObjectId: consentActor,
      consentVerifiedAt: consentTime,
    } });
    const evidenceBase = { firmId, setupDraftId: draftId, connectionRevisionId: connRevId, result: 'PASS', evidenceReference: 'synthetic' };
    await db.m365IntegrationVerificationEvidence.create({ data: {
      ...evidenceBase, id: randomUUID(), resourceKind: 'TENANT', resourceId: tenantId, operation: 'CONSENT',
      identityReference: consentActor, observedAt: consentTime,
    } });
    const recordProof = async (offset: number, fault?: 'identity' | 'root' | 'permission' | 'failed') => {
      const observedAt = new Date(past.getTime() + offset);
      const id = randomUUID();
      await db.m365TenantCapabilityVerification.create({ data: {
        id, firmId, connectionRevisionId: connRevId, tenantId, consentAttemptId: consentId, capability: 'SELECTED_SITE',
        permission: fault === 'permission' ? 'Other' : 'Sites.Selected', state: 'VERIFIED',
        diagnosticCode: 'exact-resource-and-control-denial', observedByUserId: adminId, observedAt,
      } });
      await db.m365IntegrationVerificationEvidence.createMany({ data: Object.entries({
        SITE: 'contoso.sharepoint.com,site-1,web-1', DRIVE: archiveDrive, ROOT: fault === 'root' ? 'other' : '01ARCHIVEFOLDERROOT',
      }).map(([resourceKind, resourceId]) => ({
        ...evidenceBase, id: randomUUID(), resourceKind, resourceId, operation: 'GRAPH_BOUNDARY_READ', observedAt,
        identityReference: fault === 'identity' ? 'other' : 'env:ENTRA_CLIENT_SECRET',
        result: fault === 'failed' && resourceKind === 'SITE' ? 'FAIL' : 'PASS',
      })) });
      return id;
    };
    await refusedProof(await recordProof(-25 * 3_600_000));
    await refusedProof(await recordProof(1, 'identity'));
    await refusedProof(await recordProof(2, 'root'));
    await refusedProof(await recordProof(3, 'permission'));
    const previousProof = await recordProof(4);
    // An otherwise identical read from another instant must not be combined with this proof.
    await db.$executeRaw`INSERT INTO "M365IntegrationVerificationEvidence"
      (id, "firmId", "setupDraftId", "connectionRevisionId", "resourceKind", "resourceId", operation,
       "identityReference", result, "evidenceReference", "observedAt")
      SELECT ${randomUUID()}::uuid, "firmId", "setupDraftId", "connectionRevisionId", "resourceKind", "resourceId", operation,
       "identityReference", result, "evidenceReference", "observedAt" + interval '1 microsecond'
      FROM "M365IntegrationVerificationEvidence" WHERE "setupDraftId" = ${draftId}::uuid AND "resourceKind" = 'ROOT'
      ORDER BY "observedAt" DESC LIMIT 1`;
    await refusedProof(previousProof);
    await refusedProof(await recordProof(5, 'failed'));
    await refusedProof(previousProof);
    assert.equal(await db.m365SecondaryArchiveResource.count({ where: { firmId } }), 0);
    assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, operation: 'SECONDARY_ARCHIVE_RESOURCE_ACTIVATED' } }), 0);
    const verifiedProof = await recordProof(6);
    const activateRes = await activate(verifiedProof);
    assert.equal(activateRes.status, 200);
    assert.equal(activateRes.json.value.draftId, draftId);

    // 18–23. PBC Storage routes (backfill/plan, cleanup/plan, commands/state, preview, actions, receipts/:requestId)
    const backfillPlan = await req(adminSession, 'GET', '/api/ui/administration/pbc-storage/backfill/plan');
    assert.equal(backfillPlan.status, 200);
    assert.equal(backfillPlan.json.candidateCount, 1);

    const cleanupPlan = await req(adminSession, 'GET', '/api/ui/administration/pbc-storage/cleanup/plan');
    assert.equal(cleanupPlan.status, 200);
    assert.equal(cleanupPlan.json.candidateCount, 1);

    const pbcState = await req(adminSession, 'GET', '/api/ui/administration/pbc-storage/commands/state');
    assert.equal(pbcState.status, 200);
    assert.equal(pbcState.json.cleanup.candidateCount, 1);
    assert.equal(pbcState.json.storageProvider, 'local-s3');
    assert.ok(Array.isArray(pbcState.json.places));

    const cleanupReqId = randomUUID();
    const cleanupPreview = await req(adminSession, 'POST', '/api/ui/administration/pbc-storage/commands/preview', {
      requestId: cleanupReqId,
      action: 'CLEANUP',
      reason: 'Expire stale unfinalized PBC upload sessions',
    });
    assert.equal(cleanupPreview.status, 200);
    assert.equal(cleanupPreview.json.value.candidateCount, 1);

    const cleanupExec = await req(adminSession, 'POST', '/api/ui/administration/pbc-storage/commands/actions', {
      requestId: cleanupReqId,
      action: 'CLEANUP',
      reason: 'Expire stale unfinalized PBC upload sessions',
      reviewBasis: cleanupPreview.json.value.reviewBasis,
      requestHash: cleanupPreview.json.value.requestHash,
      reviewed: true,
    });
    assert.equal(cleanupExec.status, 200);
    assert.equal(cleanupExec.json.value.status, 'COMPLETED');
    assert.equal(cleanupExec.json.value.replayed, false);

    // Idempotent replay returns exact same receipt
    const cleanupReplay = await req(adminSession, 'POST', '/api/ui/administration/pbc-storage/commands/actions', {
      requestId: cleanupReqId,
      action: 'CLEANUP',
      reason: 'Expire stale unfinalized PBC upload sessions',
      reviewBasis: cleanupPreview.json.value.reviewBasis,
      requestHash: cleanupPreview.json.value.requestHash,
      reviewed: true,
    });
    assert.equal(cleanupReplay.status, 200);
    assert.equal(cleanupReplay.json.value.replayed, true);
    assert.equal(cleanupReplay.json.value.receiptId, cleanupExec.json.value.receiptId);

    const cleanupReceipt = await req(
      adminSession,
      'GET',
      `/api/ui/administration/pbc-storage/commands/receipts/${cleanupReqId}?requestHash=${cleanupPreview.json.value.requestHash}`,
    );
    assert.equal(cleanupReceipt.status, 200);
    assert.equal(cleanupReceipt.json.status, 'COMPLETED');

    // Confirm expired session actually transitioned to EXPIRED
    const cleanupPlanAfter = await req(adminSession, 'GET', '/api/ui/administration/pbc-storage/cleanup/plan');
    assert.equal(cleanupPlanAfter.status, 200);
    assert.equal(cleanupPlanAfter.json.candidateCount, 0);

    // 24–27. Records Archive Copy routes (targets, copies, evidence, verification-plan)
    const deniedTarget = await req(revSession, 'POST', '/api/ui/records/archive-copy-targets', {
      clientId, tenantId,
      siteId: 'contoso.sharepoint.com,site-1,web-1',
      driveId: 'b!drive-archive-1',
      libraryRootItemId: '01ARCHIVEFOLDERROOT',
      staffGroupId: groupObjId,
      reviewed: true,
    });
    assert.equal(deniedTarget.status, 403);

    const destination = {
      tenantId, siteId: 'contoso.sharepoint.com,site-1,web-1', driveId: 'b!drive-archive-1',
      libraryRootItemId: '01ARCHIVEFOLDERROOT', staffGroupId: groupObjId, reviewed: true,
    };
    const registerFor = (id: string, driveId = destination.driveId) =>
      req(adminSession, 'POST', '/api/ui/records/archive-copy-targets', { ...destination, driveId, clientId: id });
    const anotherClient = await db.client.create({ data: { firmId, name: 'Other archive client' } });
    const outsideFirm = await db.firm.create({ data: { name: 'Other archive firm' } });
    const outsideClient = await db.client.create({ data: { firmId: outsideFirm.id, name: 'Unrelated archive client' } });
    assert.equal((await req(adminSession, 'POST', '/api/ui/records/archive-copy-targets', destination)).status, 400);
    assert.equal((await registerFor(outsideClient.id)).status, 403);
    for (const mismatch of [{ tenantId: randomUUID() }, { siteId: 'other-site' }, { driveId: 'other-drive' },
      { libraryRootItemId: 'other-root' }]) {
      const rejected = await req(adminSession, 'POST', '/api/ui/records/archive-copy-targets', { ...destination, clientId, ...mismatch });
      assert.equal(rejected.status, 409);
      assert.equal(rejected.json.code, 'archive.copy-resource-unverified');
    }
    // The screen offers the activated library, the allowed groups and the clients of this firm only.
    const destinations = () => req(adminSession, 'GET', '/api/ui/records/archive-copy-targets');
    assert.equal((await req(revSession, 'GET', '/api/ui/records/archive-copy-targets')).status, 403);
    const offered = await destinations();
    assert.equal(offered.status, 200);
    assert.deepEqual(offered.json.resources.map((row: { driveId: string; rootFolderId: string; blocker: string | null }) => [row.driveId, row.rootFolderId, row.blocker]),
      [[destination.driveId, destination.libraryRootItemId, null]]);
    assert.ok(offered.json.clients.some((row: { id: string }) => row.id === clientId));
    assert.ok(!offered.json.clients.some((row: { id: string }) => row.id === outsideClient.id));
    assert.deepEqual(offered.json.targets, []);
    const targetRes = await registerFor(clientId);
    assert.equal(targetRes.status, 200);
    assert.equal(targetRes.json.value.clientId, clientId);
    assert.equal(targetRes.json.value.targetRevision, 1);
    const secondTarget = await registerFor(anotherClient.id);
    assert.equal(secondTarget.status, 200);
    assert.equal(secondTarget.json.value.targetRevision, 1);
    assert.notEqual(secondTarget.json.value.targetConfigurationSha256, targetRes.json.value.targetConfigurationSha256);
    const concurrent = await Promise.all([registerFor(anotherClient.id), registerFor(anotherClient.id)]);
    assert.deepEqual(concurrent.map(r => r.json.value.targetRevision).sort(), [2, 3]);

    const chosen = (await destinations()).json.targets as { clientId: string; revision: number; blocker: string | null; staffGroupId: string }[];
    assert.deepEqual(chosen.map(row => [row.clientId, row.revision, row.blocker, row.staffGroupId]).sort(), [[clientId, 1, null, groupObjId], [anotherClient.id, 3, null, groupObjId]].sort());
    const requestCopy = () => req(revSession, 'POST', '/api/ui/records/archive-copies', {
      archiveId,
      targetRevisionId: targetRes.json.value.targetRevisionId,
      reviewed: true,
    });
    await seedManifest(1);
    assert.equal((await requestCopy()).status, 409, 'archive still BUILT');
    await db.recordsArchive.update({ where: { id: archiveId }, data: { status: 'REVIEWED' } });
    let version = 1;
    for (const fault of ['digest', 'review', 'self', 'count', 'version', 'scope'] as const) {
      await seedManifest(++version, fault);
      assert.equal((await requestCopy()).status, 409, fault);
      assert.equal((await req(revSession, 'GET', `/api/ui/records/archives/${archiveId}/export`)).status, 409, fault);
    }
    await seedManifest(++version, undefined, 1001);
    assert.equal((await requestCopy()).status, 409, 'never truncate an oversized plan');
    assert.equal(await db.recordsArchiveCopyOperation.count({ where: { archiveId } }), 0);
    const manifestDigest = await seedManifest(++version);
    const wrongTarget = await req(revSession, 'POST', '/api/ui/records/archive-copies', {
      archiveId, targetRevisionId: secondTarget.json.value.targetRevisionId, reviewed: true,
    });
    assert.equal(wrongTarget.status, 409);
    assert.equal(wrongTarget.json.code, 'archive.copy-target-stale');
    assert.equal(await db.recordsArchiveCopyOperation.count({ where: { archiveId } }), 0);
    const copyRes = await requestCopy();
    assert.equal(copyRes.status, 200);
    assert.equal(copyRes.json.value.operationStatus, 'BLOCKED_EXTERNAL');
    assert.equal(copyRes.json.value.fileCount, 2);
    const copyOpId = copyRes.json.value.operationId;

    const evidenceRes = await req(revSession, 'GET', `/api/ui/records/archive-copies/${copyOpId}/evidence`);
    assert.equal(evidenceRes.status, 200);
    assert.equal(evidenceRes.json.operationId, copyOpId);
    assert.equal(evidenceRes.json.operationStatus, 'BLOCKED_EXTERNAL');
    assert.deepEqual(evidenceRes.json.fileReceipts, []);
    assert.deepEqual(evidenceRes.json.permissionObservations, []);

    // The historical plan stays bound to its original manifest after a rebuild.
    const latestDigest = await seedManifest(++version);
    const planRes = await req(revSession, 'GET', `/api/ui/records/archive-copies/${copyOpId}/verification-plan`);
    assert.equal(planRes.status, 200);
    assert.equal(planRes.json.schemaVersion, 1);
    assert.equal(planRes.json.operationId, copyOpId);
    assert.equal(planRes.json.manifestSha256, manifestDigest);
    assert.equal(planRes.json.files.length, 2);
    assert.equal(planRes.json.files[0].relativePath, '05_Final_Archive/signed-report.pdf');

    // Verify GET /api/ui/records/archives/:id now surfaces secondarySharePointCopy
    const archiveDetail = await req(revSession, 'GET', `/api/ui/records/archives/${archiveId}`);
    assert.equal(archiveDetail.status, 200);
    assert.equal(archiveDetail.json.secondarySharePointCopy?.operationId, copyOpId);
    assert.equal(archiveDetail.json.secondarySharePointCopy?.state, 'BLOCKED_EXTERNAL');

    if (process.env.RUN_ARCHIVE_COPY_BROWSER === '1') {
      await withReadOnlyUi(origin, [
        { name: STAFF_SESSION_COOKIE, value: revSession.sessionToken, url: origin, httpOnly: true },
        { name: STAFF_XSRF_COOKIE, value: staffXsrfToken(revSession.sessionToken), url: origin },
      ], async (page, expect) => {
        await page.goto(origin + '/ui/app/records/archives/' + archiveId);
        const region = (name: string) => page.getByRole('region', { name, exact: true });
        await expect(region('Archive manifest')).toContainText(latestDigest);
        const copy = region('SharePoint secondary access copy');
        await expect(copy).toContainText('BLOCKED_EXTERNAL');
        await expect(copy).toContainText(manifestDigest);
        await copy.getByRole('button', { name: 'Read exact operation evidence' }).click();
        const evidence = region('Secondary-copy operation evidence');
        await expect(evidence).toContainText(copyOpId);
        await expect(evidence).toContainText('No provider success is inferred.');
        await page.setViewportSize({ width: 390, height: 844 });
        await copy.getByRole('button', { name: 'Read verification plan for this copy' }).click();
        const plan = region('Secondary-copy verification plan');
        await expect(plan).toContainText(copyOpId);
        await expect(plan).toContainText(manifestDigest);
        await expect(plan).not.toContainText(latestDigest);
        await expect(plan).toContainText('2 exact source files');
        await expect(plan.getByRole('note')).toContainText('different manifest');
        await expect(plan.getByText(planRes.json.expectedPermissionsSha256, { exact: true })).toBeVisible();
        await expect(evidence).toHaveCount(0);
        const overflow = await page.evaluate(() => [...document.querySelectorAll('audit-archive *')]
          .filter(el => (el.getBoundingClientRect().right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1) && !el.closest('.table-scroll'))
          .map(el => [el.tagName, el.className, el.parentElement?.getAttribute('aria-label'), el.clientWidth, el.scrollWidth].join(' ')));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, overflow.join(', '));
      });
    }

    const original = await db.recordsArchiveCopyOperation.findUniqueOrThrow({ where: { id: copyOpId } });
    const reviewer = await db.user.findUniqueOrThrow({ where: { id: reviewerId } });
    assert.equal(original.authorizedStaffSha256, sha256(JSON.stringify({ firmId, engagementId,
      staffIdentities: [reviewer.entraObjectId] })), 'membership without a current engagement grant is insufficient');
    const readPlan = (id: string) => req(revSession, 'GET', `/api/ui/records/archive-copies/${id}/verification-plan`);
    assert.ok(Array.isArray(original.filesJson));
    const firstTarget = await db.recordsArchiveCopyTarget.findUniqueOrThrow({ where: { id: original.targetRevisionId } });
    assert.equal(firstTarget.archiveResourceId, activateRes.json.value.id);
    const unbound = await db.recordsArchiveCopyTarget.create({ data: {
      ...firstTarget, id: randomUUID(), archiveResourceId: null, clientId: anotherClient.id, targetRevision: 4,
    } });
    await assert.rejects(db.recordsArchiveCopyOperation.create({ data: {
      ...original, id: randomUUID(), targetRevisionId: unbound.id, filesJson: original.filesJson,
    } }), /foreign key|archive copy target must belong/i);
    const legacy = await db.recordsArchiveCopyTarget.create({ data: {
      ...firstTarget, id: randomUUID(), clientId: null, archiveResourceId: null, targetRevision: 99,
    } });
    await assert.rejects(db.recordsArchiveCopyTarget.create({ data: {
      ...firstTarget, id: randomUUID(), clientId: outsideClient.id,
    } }), /foreign key/i);
    for (const targetRevisionId of [legacy.id, secondTarget.json.value.targetRevisionId]) {
      await assert.rejects(db.recordsArchiveCopyOperation.create({ data: {
        ...original, id: randomUUID(), filesJson: original.filesJson, targetRevisionId,
      } }), /foreign key|archive copy target must belong/i);
    }
    const implicit = await req(revSession, 'POST', '/api/ui/records/archive-copies', { archiveId, reviewed: true });
    assert.equal(implicit.status, 200);
    assert.equal(implicit.json.value.targetRevisionId, firstTarget.id);
    assert.equal((await readPlan(copyOpId)).status, 200);
    for (const changed of [{ destinationDriveId: 'another-drive' }, { staffGroupId: randomUUID() },
      { expectedPermissionsSha256: 'a'.repeat(64) }, { targetConfigurationSha256: 'b'.repeat(64) },
      { targetRevision: original.targetRevision + 1 }]) {
      const different = await db.recordsArchiveCopyOperation.create({ data: { ...original, filesJson: original.filesJson, ...changed, id: randomUUID() } });
      const rejected = await readPlan(different.id);
      assert.equal(rejected.status, 409);
      assert.equal(rejected.json.code, 'archive.copy-permissions-stale');
    }
    // AC-34: local status text or a digest alone cannot prove secondary file and permission read-back.
    const current = await db.recordsArchiveCopyOperation.findUniqueOrThrow({ where: { id: implicit.json.value.operationId } });
    assert.ok(Array.isArray(current.filesJson));
    const { nativeWorkflowPostReleaseSummary } = await import('../../../packages/server/src/modules/reporting/public.js');
    const unproven = await db.recordsArchiveCopyOperation.create({ data: {
      ...current, id: randomUUID(), filesJson: current.filesJson, createdAt: new Date(Date.now() + 1000),
      operationStatus: 'OBSERVED', operationResultDigest: sha256('unverified observation'),
    } });
    const detail = await req(revSession, 'GET', `/api/ui/records/archives/${archiveId}`);
    assert.equal(detail.json.secondarySharePointCopy.operationId, unproven.id);
    const summary = await db.$transaction(tx => nativeWorkflowPostReleaseSummary(tx, scope, 'DELIVERABLE_RELEASE'));
    const evidence = await req(revSession, 'GET', `/api/ui/records/archive-copies/${unproven.id}/evidence`);
    const invalidPlan = await readPlan(unproven.id);
    assert.deepEqual([detail.json.secondarySharePointCopy.state, summary?.secondarySharePointStatus,
      evidence.status, evidence.json.code, invalidPlan.status, invalidPlan.json.code],
      ['BLOCKED_EXTERNAL', 'BLOCKED_EXTERNAL', 409, 'archive.copy-result-unverified', 409, 'archive.copy-result-unverified']);
    assert.equal((await db.recordsArchiveCopyOperation.findUniqueOrThrow({ where: { id: unproven.id } })).operationStatus, 'OBSERVED');

    const { canonicalStateDerivation } = await import('@auditsphere/server');
    const canonical = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(canonical.secondarySharePointObservation.status, 'BLOCKED_EXTERNAL');
    assert.equal(canonical.archiveLock.locked, false);

    assert.equal(summary?.releaseId, releaseId);
    assert.equal(summary?.signedReportSha256, sha256(signedReportBytes));
    assert.equal(summary?.archiveDeadline, null);
    // No write authorization is inferred. Invalid or ambiguous history cannot select a bundle.
    for (const scenario of ['invalid transition', 'ambiguous receipts']) {
      const rollback = new Error('discard historical release fixture');
      await assert.rejects(db.$transaction(async tx => {
        if (scenario === 'invalid transition') {
          await tx.engagementTransition.create({ data: {
            engagementId, command: 'AUTHORIZE_FINAL_REPORT', fromState: 'PARTNER_APPROVAL',
            toState: 'DELIVERABLE_RELEASE', actorId: partnerId, version: 1, evidence: {},
          } });
        } else {
          const retained = await tx.auditDeliverableRelease.findUniqueOrThrow({ where: { id: releaseId } });
          await tx.auditDeliverableRelease.create({ data: {
            ...retained, id: randomUUID(), requestKey: randomUUID(), bundleManifestJson: retained.bundleManifestJson!,
          } });
        }
        assert.equal(await nativeWorkflowPostReleaseSummary(tx, scope, 'DELIVERABLE_RELEASE'), null);
        throw rollback;
      }), error => error === rollback);
    }

    if (process.env.RUN_ARCHIVE_COPY_BROWSER === '1') {
      await withReadOnlyUi(origin, [
        { name: STAFF_SESSION_COOKIE, value: revSession.sessionToken, url: origin, httpOnly: true },
        { name: STAFF_XSRF_COOKIE, value: staffXsrfToken(revSession.sessionToken), url: origin },
      ], async (page, expect) => {
        await page.goto(origin + '/ui/app/records/archives/' + archiveId);
        const copy = page.getByRole('region', { name: 'SharePoint secondary access copy', exact: true });
        await expect(copy).toContainText(unproven.id);
        await expect(copy).toContainText('BLOCKED_EXTERNAL');
        await expect(copy).toContainText('lacks verified file and permission receipts');
        await expect(copy).not.toContainText('OBSERVED');
      });
    }
    for (const [index, changed] of [{ operationStatus: 'OBSERVED' }, { operationResultDigest: sha256('digest alone') },
      { operationStatus: 'REQUESTED', operationResultDigest: sha256('unsupported result') }].entries()) {
      const unsupported: { id: string } = await db.recordsArchiveCopyOperation.create({ data: {
        ...current, filesJson: current.filesJson, ...changed, id: randomUUID(), createdAt: new Date(unproven.createdAt.getTime() + index + 1),
      } });
      assert.equal((await readPlan(unsupported.id)).json.code, 'archive.copy-result-unverified');
      assert.equal((await canonicalStateDerivation(engagementId, partnerId)).secondarySharePointObservation.status,
        'BLOCKED_EXTERNAL');
    }

    for (const changed of [{ recordsProfileId: randomUUID() }, { recordsProfileVersion: original.recordsProfileVersion + 1 },
      { releasedArtifactId: randomUUID() }, { checkpointId: randomUUID() }, { clientSharePointSiteId: randomUUID() }]) {
      const altered = await db.recordsArchiveCopyOperation.create({ data: { ...original, filesJson: original.filesJson, ...changed, id: randomUUID() } });
      const rejected = await readPlan(altered.id);
      assert.deepEqual([rejected.status, rejected.json.code], [409, 'archive.copy-plan-invalid']);
    }
    const truncated = await db.recordsArchiveCopyOperation.create({
      data: { ...original, id: randomUUID(), filesJson: [] },
    });
    assert.equal((await req(revSession, 'GET', `/api/ui/records/archive-copies/${truncated.id}/verification-plan`)).status, 409);

    await seedManifest(++version, undefined, 1000);
    const full = await requestCopy();
    assert.equal(full.status, 200);
    assert.equal(full.json.value.fileCount, 1000);
    const fullPlan = await req(revSession, 'GET', `/api/ui/records/archive-copies/${full.json.value.operationId}/verification-plan`);
    assert.equal(fullPlan.status, 200);
    assert.equal(fullPlan.json.files.length, 1000);

    // Record working destinations in the disposable fixture. The first target was
    // recorded earlier and becomes ineligible when the same drive is known to be working.
    const workingSiteId = 'contoso.sharepoint.com,working-site,web-1';
    const configuredDriveId = 'b!drive-archive-1';
    const clientWorkingDriveId = 'b!drive-working-client';
    const retainedIntakeDriveId = 'b!drive-working-intake';
    const clientTemplateId = randomUUID();
    const template = '{"nodes":[]}';
    await db.m365FolderTemplateVersion.create({ data: { id: clientTemplateId, firmId, purpose: 'CLIENT_WORKSPACE',
      version: 1n, manifestJson: template, manifestDigest: sha256(template), createdByUserId: adminId, createdAt: past,
      approvedByUserId: reviewerId, approvedAt: past } });
    const workingActivation = await req(adminSession, 'POST', '/api/ui/administration/microsoft365/resources/activate', {
      draftId, expectedRevision: '3', templateId: clientTemplateId, reviewed: true,
    });
    assert.equal(workingActivation.status, 400);
    assert.equal(workingActivation.json.code, 'gate.blocked');
    assert.equal(await db.m365FirmWorkspaceConfiguration.count({ where: { firmId } }), 0);
    await db.m365FirmWorkspaceConfiguration.create({ data: { id: randomUUID(), firmId, connectionRevisionId: connRevId,
      tenantId, siteId: workingSiteId, driveId: configuredDriveId, rootFolderId: '01WORKINGFIRM',
      displayUrl: 'https://contoso.sharepoint.com/sites/working', accessProfile: 'APP_MEDIATED', folderTemplateVersionId: clientTemplateId,
      defaultForFutureClients: true, createdAt: past } });
    assert.equal((await activate(verifiedProof)).json.code, 'archive.copy-target-working-library');
    assert.equal(await db.m365SecondaryArchiveResource.count({ where: { firmId } }), 1);
    const activeWorkspace = await db.clientWorkspace.create({ data: { id: randomUUID(), firmId, clientId, acceptanceDecisionId,
      purpose: 'PRIMARY', logicalKey: 'synthetic-working-client', state: 'READY', connectionRevisionId: connRevId,
      folderTemplateVersionId: clientTemplateId, tenantId, siteId: workingSiteId, driveId: clientWorkingDriveId,
      rootFolderId: '01WORKINGCLIENTROOT', remoteItemId: '01WORKINGCLIENT', lastVerifiedAt: past, createdAt: past } });
    await db.m365RepositoryBinding.create({ data: { ...scope, id: randomUUID(), clientWorkspaceId: activeWorkspace.id,
      connectionRevisionId: connRevId, tenantId, siteId: workingSiteId, driveId: retainedIntakeDriveId, rootFolderId: '01WORKINGINTAKEROOT',
      engagementFolderId: '01WORKINGENGAGEMENT', classification: 'working', desiredAccess: 'read-write', observedAccess: 'none',
      capabilityProfile: 'selected-site', healthStatus: 'FAILED', testedAt: past, testedPermissions: {}, createdAt: past } });
    const registerTarget = (driveId: string) => req(adminSession, 'POST', '/api/ui/records/archive-copy-targets', {
      clientId, tenantId, siteId: workingSiteId, driveId, libraryRootItemId: '01SEPARATEARCHIVEROOT', staffGroupId: groupObjId, reviewed: true,
    });
    const targetCount = await db.recordsArchiveCopyTarget.count({ where: { firmId } });
    for (const driveId of [configuredDriveId, clientWorkingDriveId, retainedIntakeDriveId]) {
      const blocked = await registerTarget(driveId);
      assert.equal(blocked.status, 409, 'a configured or retained working drive is not a secondary archive destination');
      assert.equal(blocked.json.code, 'archive.copy-target-working-library');
    }
    assert.equal(await db.recordsArchiveCopyTarget.count({ where: { firmId } }), targetCount);
    const operations = await db.recordsArchiveCopyOperation.count({ where: { archiveId } });
    const auditCount = await db.auditEvent.count({ where: { engagementId, action: 'RECORDS_ARCHIVE_COPY_REQUESTED' } });
    const blockedRequest = await requestCopy();
    assert.equal(blockedRequest.status, 409);
    assert.equal(blockedRequest.json.code, 'archive.copy-target-working-library');
    // A library that is no longer proven or is in daily use can be seen but not chosen.
    assert.ok((await destinations()).json.resources.every((row: { blocker: string | null }) => row.blocker));
    assert.equal(await db.recordsArchiveCopyOperation.count({ where: { archiveId } }), operations);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'RECORDS_ARCHIVE_COPY_REQUESTED' } }), auditCount);
    const blockedPlan = await req(revSession, 'GET', `/api/ui/records/archive-copies/${copyOpId}/verification-plan`);
    assert.equal(blockedPlan.status, 409);
    assert.equal(blockedPlan.json.code, 'archive.copy-target-working-library');
    const historical = await req(revSession, 'GET', `/api/ui/records/archive-copies/${copyOpId}/evidence`);
    assert.equal(historical.status, 200);
    assert.deepEqual(historical.json, evidenceRes.json);

    // A genuinely different library can still record a local plan, never a provider success.
    archiveDrive = 'b!drive-distinct-archive';
    archiveRevision = '4';
    await db.m365SetupDraft.update({ where: { id: draftId },
      data: { driveId: archiveDrive, revision: { increment: 1 }, updatedAt: new Date() } });
    assert.equal((await registerFor(clientId, archiveDrive)).json.code, 'archive.copy-resource-unverified');
    assert.equal((await activate(await recordProof(7))).status, 200);
    const distinct = await registerFor(clientId, archiveDrive);
    assert.equal(distinct.status, 200);
    await seedManifest(++version);
    const distinctCopy = await req(revSession, 'POST', '/api/ui/records/archive-copies', {
      archiveId, targetRevisionId: distinct.json.value.targetRevisionId, reviewed: true,
    });
    assert.equal(distinctCopy.status, 200);
    assert.equal(distinctCopy.json.value.operationStatus, 'BLOCKED_EXTERNAL');
    const distinctPlan = await req(revSession, 'GET', `/api/ui/records/archive-copies/${distinctCopy.json.value.operationId}/verification-plan`);
    assert.equal(distinctPlan.status, 200);
    assert.equal(distinctPlan.json.destinationDriveId, 'b!drive-distinct-archive');
    assert.equal(distinctPlan.json.clientSharePointSiteId, activeWorkspace.id);
    const distinctId = distinctCopy.json.value.operationId;
    const bound = await db.recordsArchiveCopyOperation.findUniqueOrThrow({ where: { id: distinctId } });
    assert.ok(Array.isArray(bound.filesJson));
    const missingWorkspace = await db.recordsArchiveCopyOperation.create({ data: {
      ...bound, filesJson: bound.filesJson, id: randomUUID(), clientSharePointSiteId: null,
    } });
    assert.equal((await readPlan(missingWorkspace.id)).json.code, 'archive.copy-plan-invalid');
    const partnerGrant = { ...scope, userId: partnerId, capability: 'ENGAGEMENT_READ', grantedBy: adminId };
    await db.roleGrant.createMany({ data: [
      { ...partnerGrant, grantedAt: new Date(Date.now() + 3_600_000) },
      { ...partnerGrant, grantedAt: past, expiresAt: new Date() },
    ] });
    assert.equal((await readPlan(distinctId)).status, 200);
    const additional = await db.roleGrant.create({ data: { ...partnerGrant, grantedAt: past } });
    assert.equal((await readPlan(distinctId)).json.code, 'archive.copy-permissions-stale');
    const freshRequest = () => req(revSession, 'POST', '/api/ui/records/archive-copies', {
      archiveId, targetRevisionId: distinct.json.value.targetRevisionId, reviewed: true,
    });
    const updated = await freshRequest();
    assert.equal(updated.status, 200);
    const changedPlan = await readPlan(updated.json.value.operationId);
    assert.equal(changedPlan.status, 200);
    assert.notEqual(changedPlan.json.expectedPermissionsSha256, distinctPlan.json.expectedPermissionsSha256);
    const staffPreview = () => req(adminSession, 'GET', sitePath + '/staff-review');
    const boundary = await listener();
    try {
      const changeArchiveState = (revision: bigint, archived: boolean) => db.client.update({
        where: { id: clientId },
        data: { status: archived ? 'ARCHIVED' : 'ACTIVE', lifecycleEvents: { create: {
          revision, actorId: adminId, eventKind: archived ? 'ARCHIVED' : 'RESTORED', occurredAt: new Date(),
        } } },
      });
      const boundaryOrigin = await boundary.getUrl();
      const staffPreview = () => req(adminSession, 'GET', sitePath + '/staff-review', undefined, boundaryOrigin);
      const sitePreview = () => req(adminSession, 'GET', sitePath + '/review', undefined, boundaryOrigin);
      const activeReviews = [await sitePreview(), await staffPreview()];
      const operationCount = await db.m365ExternalOperation.count({ where: { firmId, clientId } });
      await changeArchiveState(1n, true);
      const confirmSite = (reviewToken: string, reconcileOnly: boolean) => req(adminSession, 'POST', sitePath + '/request', {
        reviewToken, reconcileOnly, reviewed: true, reason: 'Verify offboarding boundary',
      }, boundaryOrigin);
      for (const [index, review] of activeReviews.entries()) {
        assert.equal(review.json.eligible, true);
        const archived = await (index ? staffPreview() : sitePreview());
        assert.equal(archived.status, 200);
        assert.equal(archived.json.eligible, false);
        assert.match(archived.json.requiredAction, /archived/i);
        assert.equal((await confirmSite(review.json.reviewToken, index === 1)).json.code, 'revision.stale');
        assert.equal((await confirmSite(archived.json.reviewToken, index === 1)).json.code, 'client-site.ineligible');
      }
      await changeArchiveState(2n, false);
      for (const [index, review] of activeReviews.entries()) {
        assert.equal((await confirmSite(review.json.reviewToken, index === 1)).json.code, 'revision.stale');
      }
      assert.equal(await db.m365ExternalOperation.count({ where: { firmId, clientId } }), operationCount);
    } finally {
      await boundary.close();
    }
    const preview = await staffPreview();
    assert.equal(preview.json.eligible, true);
    const submitStaff = () => req(adminSession, 'POST', sitePath + '/request', {
      reviewToken: preview.json.reviewToken, reconcileOnly: true, reviewed: true, reason: 'Review staff',
    });
    await db.clientWorkspace.update({ where: { id: activeWorkspace.id }, data: { remoteItemId: '01CHANGED' } });
    assert.equal((await submitStaff()).json.code, 'revision.stale');
    await db.clientWorkspace.update({ where: { id: activeWorkspace.id }, data: { remoteItemId: activeWorkspace.remoteItemId } });
    await db.clientWorkspace.update({ where: { id: activeWorkspace.id }, data: { tenantId: randomUUID() } });
    assert.equal((await staffPreview()).json.code, 'client-site.tenant-mismatch');
    assert.equal((await submitStaff()).json.code, 'client-site.tenant-mismatch');
    await db.clientWorkspace.update({ where: { id: activeWorkspace.id }, data: { tenantId } });
    const partner = await db.user.findUniqueOrThrow({ where: { id: partnerId } });
    const beforeRefusal = await db.recordsArchiveCopyOperation.count({ where: { archiveId } });
    for (const identity of [{ tenantId: randomUUID() }, { tenantId: null, entraObjectId: null }]) {
      await db.user.update({ where: { id: partnerId }, data: identity });
      for (const result of [await staffPreview(), await submitStaff()]) {
        assert.equal(result.status, 409);
        assert.equal(result.json.code, 'client-site.staff-unverified');
        assert.equal(JSON.stringify(result.json).includes(partner.entraObjectId!), false);
      }
      assert.equal((await freshRequest()).json.code, 'archive.copy-staff-unverified');
      assert.equal((await readPlan(updated.json.value.operationId)).json.code, 'archive.copy-staff-unverified');
    }
    await db.user.update({ where: { id: partnerId }, data: { tenantId, entraObjectId: partner.entraObjectId } });
    await db.roleGrant.update({ where: { id: additional.id }, data: { revokedAt: new Date(), revokedBy: adminId } });
    assert.equal((await readPlan(updated.json.value.operationId)).status, 409);
    assert.equal((await readPlan(distinctId)).status, 200);
    const refreshedProof = await recordProof(8);
    assert.equal((await freshRequest()).json.code, 'archive.copy-resource-unverified');
    assert.equal((await readPlan(distinctId)).json.code, 'archive.copy-resource-unverified');
    assert.equal((await registerFor(clientId, archiveDrive)).json.code, 'archive.copy-resource-unverified');
    assert.equal((await activate(refreshedProof)).status, 200);
    // A replacement activation cannot silently reauthorize a pinned revision.
    assert.equal((await readPlan(distinctId)).json.code, 'archive.copy-resource-unverified');
    assert.equal((await registerFor(clientId, archiveDrive)).status, 200);
    assert.equal((await freshRequest()).json.code, 'archive.copy-target-stale');
    assert.equal((await readPlan(distinctId)).json.code, 'archive.copy-target-stale');
    assert.equal(await db.recordsArchiveCopyOperation.count({ where: { archiveId } }), beforeRefusal);
    const retained = await req(revSession, 'GET', `/api/ui/records/archive-copies/${distinctId}/evidence`);
    assert.equal(retained.status, 200);
    assert.equal(retained.json.operationStatus, 'BLOCKED_EXTERNAL');
    assert.deepEqual(retained.json.permissionObservations, []);

    // The existing reviewer plus 199 staff is exactly the source limit.
    const staff = Array.from({ length: 200 }, (_, index) => ({
      id: randomUUID(), tenantId, entraObjectId: randomUUID(), email: `copy-staff-${index}@example.test`,
      active: true, role: 'PREPARER' as const,
    }));
    await db.user.createMany({ data: staff });
    await db.membership.createMany({ data: staff.map(user => ({ ...scope, role: 'PREPARER', userId: user.id })) });
    await db.roleGrant.createMany({ data: staff.slice(0, 199).map(user => ({ ...partnerGrant, userId: user.id, grantedAt: past })) });
    const currentRequest = () => req(revSession, 'POST', '/api/ui/records/archive-copies', { archiveId, reviewed: true });
    const atLimit = await currentRequest();
    assert.equal(atLimit.status, 200);
    assert.equal((await readPlan(atLimit.json.value.operationId)).status, 200);
    const overLimit = await db.roleGrant.create({ data: { ...partnerGrant, userId: staff[199]!.id, grantedAt: past } });
    assert.equal((await currentRequest()).json.code, 'archive.copy-staff-unverified');
    assert.equal((await readPlan(atLimit.json.value.operationId)).json.code, 'archive.copy-staff-unverified');

    await refusedProof(await recordProof(3_600_000));
    assert.equal(await db.m365SecondaryArchiveResource.count({ where: { firmId } }), 3);

    // The archive's own setup record gives a file list beside an active daily library (D-P119).
    await db.roleGrant.update({ where: { id: overLimit.id }, data: { revokedAt: new Date(), revokedBy: adminId } });
    await db.m365ConnectionRevision.update({ where: { id: connRevId }, data: { state: 'ACTIVE', approvedByUserId: adminId, activatedAt: new Date() } });
    await db.m365SetupDraft.update({ where: { id: draftId }, data: { state: 'ACTIVE', driveId: 'b!drive-daily', revision: { increment: 1 }, updatedAt: new Date() } });
    const laterConsent = randomUUID(), laterTime = new Date(past.getTime() + 1000), later = new Date(laterTime.getTime() + 60_000);
    await db.m365TenantConsentAttempt.create({ data: { id: laterConsent, firmId, setupDraftId: draftId, initiatedByUserId: adminId, initiatingSessionGeneration: '0',
      initiatorObjectId: consentActor, expectedTenantId: tenantId, applicationClientId: randomUUID(), stateHash: sha256('later consent'), state: 'CONSENT_VERIFIED', createdAt: past, expiresAt: later,
      identityStateHash: sha256('later identity'), nonceHash: sha256('later nonce'), identityExpiresAt: later, consentingTenantId: tenantId, consentingObjectId: consentActor, consentVerifiedAt: laterTime } });
    const own = { siteId: 'contoso.sharepoint.com,site-2,web-2', driveId: 'b!drive-own-archive', rootFolderId: '01OWNARCHIVEROOT' }, siteUrl = 'https://contoso.sharepoint.com/sites/own-archive';
    const library = await db.m365ArchiveLibrary.create({ data: { id: randomUUID(), firmId, revision: 1n, tenantId, siteUrl, ...own, savedByUserId: adminId, savedAt: past } });
    const recordCheck = (state: 'STARTED' | 'VERIFIED' | 'REFUSED', observedAt = new Date()) => db.m365ArchiveLibraryCheck.create({ data: { id: randomUUID(), firmId, libraryId: library.id,
      connectionRevisionId: connRevId, consentAttemptId: laterConsent, state, diagnosticCode: state === 'VERIFIED' ? 'exact-resource-and-control-denial' : 'other', observedByUserId: adminId, observedAt } });
    const oldCheck = await recordCheck('VERIFIED', new Date(Date.now() - 25 * 3_600_000));
    await db.m365SecondaryArchiveResource.create({ data: { id: randomUUID(), firmId, draftId: library.id, draftRevision: 1n, connectionRevisionId: connRevId, capabilityVerificationId: oldCheck.id,
      tenantId, ...own, displayUrl: siteUrl, accessProfile: 'APP_MEDIATED', activatedByUserId: adminId } });
    const chooseOwn = () => req(adminSession, 'POST', '/api/ui/records/archive-copy-targets', { ...destination, clientId, siteId: own.siteId, driveId: own.driveId, libraryRootItemId: own.rootFolderId });
    assert.equal((await chooseOwn()).json.code, 'archive.copy-resource-unverified', 'a check from yesterday does not count');
    await recordCheck('VERIFIED');
    assert.equal((await chooseOwn()).json.code, 'archive.copy-resource-unverified', 'the consent of the connection has no evidence yet');
    await db.m365IntegrationVerificationEvidence.create({ data: { ...evidenceBase, id: randomUUID(), resourceKind: 'TENANT', resourceId: tenantId, operation: 'CONSENT', identityReference: consentActor, observedAt: laterTime } });
    assert.equal((await chooseOwn()).status, 200);
    const ownCopy = await currentRequest();
    assert.equal(ownCopy.status, 200);
    assert.equal(ownCopy.json.value.operationStatus, 'BLOCKED_EXTERNAL', 'the list is ready, and somebody still copies the files');
    const ownPlan = () => readPlan(ownCopy.json.value.operationId);
    assert.equal((await ownPlan()).json.destinationDriveId, own.driveId);
    for (const state of ['STARTED', 'REFUSED'] as const) {
      await recordCheck(state);
      assert.equal((await ownPlan()).json.code, 'archive.copy-resource-unverified');
      assert.equal((await currentRequest()).json.code, 'archive.copy-resource-unverified');
      // A new pass of the same location is enough.
      await recordCheck('VERIFIED');
      assert.equal((await ownPlan()).status, 200);
    }
    await recordCheck('VERIFIED', new Date(Date.now() + 3_600_000));
    assert.equal((await ownPlan()).json.code, 'archive.copy-resource-unverified', 'a check from the future does not count');

    assert.equal(await db.m365ExternalOperation.count({ where: { firmId, clientId, kind: 'RECONCILE_CLIENT_SITE_STAFF' } }), 0);
    // Count people once across engagements. Never present a truncated authorization roster.
    const largeClient = randomUUID();
    const engagements = [randomUUID(), randomUUID()];
    await db.client.create({ data: { id: largeClient, firmId, name: 'Large roster', status: 'ACTIVE' } });
    await db.engagement.createMany({ data: engagements.map(id => ({
      id, firmId, clientId: largeClient, name: id, serviceRoute: 'FinancialStatementAudit', state: 'DELIVERABLE_RELEASE', version: 1,
    })) });
    const people = Array.from({ length: 501 }, (_, i) => ({
      id: randomUUID(), email: `staff-${i}@example.test`, role: 'PREPARER' as const, active: true, tenantId, entraObjectId: randomUUID(),
    }));
    await db.user.createMany({ data: people });
    const membership = (index: number, engagement = engagements[0]!) => ({
      firmId, clientId: largeClient, engagementId: engagement, userId: people[index]!.id, role: 'PREPARER' as const,
    });
    await db.membership.createMany({ data: [...people.slice(0, 500).map((_, i) => membership(i)), membership(0, engagements[1]!)] });
    const largePath = `/api/ui/administration/microsoft365/client-sites/${largeClient}`;
    const largeReview = await req(adminSession, 'GET', largePath + '/review');
    assert.equal(largeReview.status, 200);
    assert.deepEqual(largeReview.json.staffObjectIds, people.slice(0, 500).map(p => p.entraObjectId).sort());
    await db.membership.create({ data: membership(500) });
    for (const result of [
      await req(adminSession, 'GET', largePath + '/review'),
      await req(adminSession, 'GET', largePath + '/staff-review'),
      await req(adminSession, 'POST', largePath + '/request', {
        reviewToken: largeReview.json.reviewToken, reconcileOnly: false, reviewed: true, reason: 'Large client',
      }),
    ]) {
      assert.equal(result.status, 409);
      assert.equal(result.json.code, 'client-site.staff-limit');
    }
    assert.equal(await db.m365ExternalOperation.count({ where: { firmId, clientId: largeClient } }), 0);

    // Scoped access and a future firm grant cannot register a new destination.
    await db.roleGrant.updateMany({ where: { userId: adminId, firmId, clientId: null, engagementId: null, revokedAt: null },
      data: { revokedAt: new Date(), revokedBy: adminId } });
    await db.roleGrant.create({ data: { firmId, userId: adminId, capability: 'PRACTICE_READ',
      grantedBy: adminId, grantedAt: new Date(Date.now() + 3_600_000) } });
    assert.equal((await registerTarget('b!drive-future-admin')).status, 403);
  } finally {
    if (app) await app.close();
    if (disconnect) await disconnect();
    await container.stop();
  }
});

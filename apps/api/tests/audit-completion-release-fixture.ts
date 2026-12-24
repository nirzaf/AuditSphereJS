import { setSystemTime } from 'bun:test';
import { withReadOnlyUi, withSinglePostUi } from './read-only-ui.js';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { driveWorkprogram } from '../../../tests/integration/workprogram.js';
import { completeModifiedOpinionReview, recordEqrApplicability } from '../../../tests/integration/eqr.js';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { checkClientFinalDocuments } from './client-final-documents.js';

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

// Each entry point gets a separate Bun process and disposable PostgreSQL database.
export async function exerciseCompletion(scenario: 'release' | 'confirmation-limit' | 'missing-critical-reply') {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_completion_releases_bundles')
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
      DEV_AUTH_TOKEN: 'completion-bundles-token',
      AUTH_PROVIDER: 'development',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const {
      approveFirmPostingPolicy,
      applyLifecycleCommand,
      db,
      Decimal6,
      issueInvoice,
      lifecycleGates,
      materialityInputHash,
      materialityPolicyVersion,
      recordAuditOpinion,
      recordConfirmationResponseReview,
      dispatchHoldingLetter,
      createStaffSession,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      StaffSessionController,
      StaffSignInController,
      StaffSessionGuard,
      PortfolioUiController,
      WorkspaceUiController,
      FieldworkProgramUiController,
      PERIOD_UI_CONTROLLERS,
      AuditCompletionUiController,
      AuditDeliverablesAndAmendmentsUiController,
      DeliverableBundlesDownloadController,
      ManualConfirmationsUiController,
      PortalPackageController,
      PORTAL_SESSION_COOKIE,
      GraphMailProvider,
      dispatchPendingNotifications,
      retryFailedOutbound,
      reconcileUnknownOutbound,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const otherEngagementId = randomUUID();
    const preparerId = randomUUID();
    const partnerId = randomUUID();
    const reviewerId = randomUUID();
    const billingId = randomUUID();
    const adminId = randomUUID();
    const pastGrant = new Date(Date.now() - 60_000);
    const scope = { firmId, clientId, engagementId };

    await db.firm.create({ data: { id: firmId, name: 'Completion Releases Firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Completion Client WLL' } });
    await db.engagement.createMany({
      data: [
        {
          id: engagementId,
          firmId,
          clientId,
          name: 'FY2026 Completion & Releases Audit',
          serviceRoute: 'FinancialStatementAudit',
          state: 'FIELDWORK_EXECUTION',
          version: 1,
          periodStart: new Date('2026-01-01'),
          periodEnd: new Date('2026-12-31'),
          currency: 'QAR',
        },
        {
          id: otherEngagementId,
          firmId,
          clientId,
          name: 'Isolated Engagement',
          serviceRoute: 'FinancialStatementAudit',
          state: 'FIELDWORK_EXECUTION',
          version: 1,
        },
      ],
    });
    await db.user.createMany({
      data: [
        { id: preparerId, email: 'prep@comp.test', displayName: 'Preparer User', role: 'PREPARER' },
        { id: reviewerId, email: 'reviewer@comp.test', displayName: 'Reviewer User', role: 'REVIEWER' },
        { id: partnerId, email: 'partner@comp.test', displayName: 'Partner User', role: 'APPROVER' },
        { id: billingId, email: 'billing@comp.test', displayName: 'Billing User', role: 'BILLING' },
        { id: adminId, email: 'admin@comp.test', displayName: 'Admin User', role: 'ADMIN' },
      ],
    });
    await db.membership.createMany({
      data: [
        { userId: preparerId, ...scope, role: 'PREPARER' },
        { userId: reviewerId, ...scope, role: 'REVIEWER' },
        { userId: partnerId, ...scope, role: 'APPROVER' },
        { userId: billingId, ...scope, role: 'BILLING' },
      ],
    });
    await db.roleGrant.createMany({
      data: [
        { userId: preparerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: preparerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: preparerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'work' },
        { userId: preparerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'fw' },
        { userId: preparerId, capability: 'NATIVE_CONFIRMATION_PREPARE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'conf-prep' },
        { userId: reviewerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: reviewerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: reviewerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'work' },
        { userId: reviewerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'fw' },
        { userId: reviewerId, capability: 'NATIVE_CONFIRMATION_APPROVE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'conf-app' },
        { userId: partnerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: partnerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: partnerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'lifecycle' },
        { userId: partnerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'fw' },
        { userId: partnerId, capability: 'NATIVE_CONFIRMATION_APPROVE', ...scope, grantedBy: reviewerId, grantedAt: pastGrant, reason: 'conf-app' },
        { userId: partnerId, capability: 'NATIVE_CONFIRMATION_CRITICALITY', ...scope, grantedBy: reviewerId, grantedAt: pastGrant, reason: 'conf-crit' },
        { userId: partnerId, capability: 'MATERIALITY_APPROVE', ...scope, grantedBy: reviewerId, grantedAt: pastGrant, reason: 'materiality' },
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

    // TB + Materiality + FinancialPackage
    const tbDoc = await db.document.create({
      data: { engagementId, key: 'comp/tb.csv', sha256: 'a'.repeat(64), filename: 'tb.csv' },
    });
    const tbImport = await db.tbImport.create({
      data: { ...scope, documentId: tbDoc.id, sha256: 'a'.repeat(64), status: 'FINALIZED', rowCount: 2 },
    });
    const taxonomy = await db.taxonomyVersion.create({
      data: {
        firmId, name: 'STE', version: 1, status: 'DRAFT', createdBy: reviewerId,
        lines: {
          create: [
            { code: '100', label: 'Cash', statementSection: 'ASSETS', sortOrder: 1 },
            { code: '400', label: 'Revenue', statementSection: 'INCOME', sortOrder: 2 },
          ],
        },
      },
    });
    await db.taxonomyVersion.update({
      where: { id: taxonomy.id },
      data: { status: 'APPROVED', approvedBy: partnerId, approvedAt: pastGrant },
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

    // Portal users, acceptance, billing, activation, verified LOR
    const portalUserId = randomUUID();
    const otherPortalUserId = randomUUID();
    const portalMembershipId = randomUUID();
    const otherMembershipId = randomUUID();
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

    const portalSessionSecret = 'portal-session-secret-6';
    const portalCsrfSecret = 'a'.repeat(64);
    const otherPortalSecret = 'other-portal-secret-6';

    await db.$transaction(async (tx) => {
      await tx.portalUser.createMany({
        data: [
          { id: portalUserId, email: 'client@comp.test', passwordHash: 'synthetic', mustChangePassword: false, active: true },
          { id: otherPortalUserId, email: 'other@comp.test', passwordHash: 'synthetic', mustChangePassword: false, active: true },
        ],
      });
      await tx.portalMembership.createMany({
        data: [
          { id: portalMembershipId, portalUserId, ...scope, version: 1, advanceClearedAt: pastGrant },
          { id: otherMembershipId, portalUserId: otherPortalUserId, firmId, clientId, engagementId: otherEngagementId, version: 1, advanceClearedAt: pastGrant },
        ],
      });
      await tx.portalSession.createMany({
        data: [
          { id: oldPortalSessionId, portalUserId, tokenHash: sha256('old-s-comp'), csrfHash: sha256('old-c-comp'), mustChangePassword: true, revokedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) },
          { id: portalSessionId, portalUserId, tokenHash: sha256(portalSessionSecret), csrfHash: sha256(portalCsrfSecret), mustChangePassword: false, expiresAt: new Date(Date.now() + 3_600_000) },
          { id: randomUUID(), portalUserId: otherPortalUserId, tokenHash: sha256(otherPortalSecret), csrfHash: sha256('other-c-comp'), mustChangePassword: false, expiresAt: new Date(Date.now() + 3_600_000) },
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
        id: proposalTokenId, portalUserId, portalMembershipId, tokenHash: sha256('prop-tok-comp'), purpose: 'PROPOSAL_ACCEPTANCE',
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
    await approveFirmPostingPolicy(billingId, engagementId, { policyVersion: 'TEST-COMP-V1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID() });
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

    // Seed validated FinancialPackage with real PeriodDataset -> PeriodMapping -> AdjustedSnapshot lineage
    const repPeriodId = randomUUID();
    const chartId = randomUUID();
    const dsOpId = randomUUID();
    const datasetId = randomUUID();
    const decisionId = randomUUID();
    const mappingId = randomUUID();
    const planId = randomUUID();
    const snapId = randomUUID();
    const pkgOpId = randomUUID();
    const packageId = randomUUID();
    await db.clientReportingPeriod.create({
      data: {
        id: repPeriodId, firmId, clientId, periodCode: 'FY2026', startDate: new Date('2026-01-01'), endDate: new Date('2026-12-31'),
        currency: 'QAR', basis: 'ACCRUAL', status: 'DRAFT', createdByUserId: partnerId, createdAt: pastGrant,
      },
    });
    await db.clientLedgerChart.create({
      data: {
        id: chartId, firmId, clientId, version: 1, sourceScope: 'STATUTORY',
        effectiveFrom: new Date('2026-01-01'), status: 'DRAFT', createdByUserId: preparerId, createdAt: pastGrant,
      },
    });
    await db.clientLedgerAccount.create({
      data: {
        id: randomUUID(), firmId, clientId, chartId, stableIdentity: '100', accountCode: '100',
        accountName: 'Cash', accountType: 'ASSET', normalBalance: 'DEBIT', isPosting: true,
        status: 'ACTIVE', createdByUserId: preparerId, createdAt: pastGrant,
      },
    });
    await db.clientLedgerChart.update({
      where: { id: chartId },
      data: { status: 'APPROVED', publishedAt: pastGrant, publishedByUserId: partnerId, publicationDigest: sha256('pub-chart') },
    });
    await db.backgroundOperation.createMany({
      data: [
        { id: dsOpId, ...scope, type: 'ValidateTrialBalance.v1', state: 'QUEUED' },
        { id: pkgOpId, ...scope, type: 'BuildFinancialPackage.v1', state: 'QUEUED' },
      ],
    });
    await db.$transaction(async (tx) => {
      const canonicalCsv = 'code,name,amount\n100,Cash,100000\n400,Revenue,-100000\n';
      const rawFileSha256Hex = sha256(canonicalCsv);
      await tx.periodDataset.create({
        data: {
          id: datasetId, ...scope, periodId: repPeriodId, operationId: dsOpId,
          sourceFileSha256: rawFileSha256Hex, rawFileSha256Hex,
          normalizedDatasetDigest: 'b'.repeat(64), digestVersion: 'tb-csv-normalized.v3',
          sourceLayout: 'SIGNED_NET', importProfileVersion: 'tb-signed-net.v1',
          reviewRevision: 'c'.repeat(64), periodRevision: 'd'.repeat(64),
          importState: 'LOADING', canonicalCsv,
          formulaEvidence: [], currency: 'QAR', rowCount: 2, importedAt: pastGrant, importedByUserId: preparerId,
        },
      });
      await tx.periodDatasetRow.createMany({
        data: [
          { id: randomUUID(), datasetId, sourceLine: 2, entity: 'MAIN', accountCode: '100', accountName: 'Cash', amount: '100000.000000', currency: 'QAR' },
          { id: randomUUID(), datasetId, sourceLine: 3, entity: 'MAIN', accountCode: '400', accountName: 'Revenue', amount: '-100000.000000', currency: 'QAR' },
        ],
      });
      await tx.periodDataset.update({ where: { id: datasetId }, data: { importState: 'SEALED' } });
    });
    await db.backgroundOperation.update({
      where: { id: dsOpId },
      data: {
        state: 'COMPLETED',
        completedAt: pastGrant,
        result: { datasetId, revision: '1', digest: 'b'.repeat(64), validationStatus: 'Accepted', balanced: true },
      },
    });
    await db.periodSourceDecision.create({
      data: {
        id: decisionId, ...scope, datasetId, periodId: repPeriodId, currency: 'QAR', entity: 'MAIN',
        sourceIdentityHash: 'b'.repeat(64), reviewRevision: 'c'.repeat(64), evidenceReference: 'TB-2026',
        acceptedByUserId: partnerId, generation: 1n, createdAt: pastGrant,
      },
    });
    await db.$transaction(async (tx) => {
      await tx.periodMapping.create({
        data: {
          id: mappingId, ...scope, decisionId, allocationCount: 2, chartId, taxonomyId: taxonomy.id, version: 1, generation: 1n,
          requestId: randomUUID(), requestHash: sha256('map-req'), reviewRevision: 'c'.repeat(64),
          createdByUserId: preparerId, createdAt: pastGrant,
        },
      });
      await tx.periodMappingAllocation.createMany({
        data: [
          { mappingId, sourceAccountCode: '100', destinationCode: '100', statementSection: 'ASSETS', fraction: '1.000000', rationale: 'Cash', residualPolicy: 'LAST_DESTINATION' },
          { mappingId, sourceAccountCode: '400', destinationCode: '400', statementSection: 'INCOME', fraction: '1.000000', rationale: 'Revenue', residualPolicy: 'LAST_DESTINATION' },
        ],
      });
    });
    await db.periodMappingReview.create({
      data: { mappingId, reviewedByUserId: reviewerId, reviewedAt: pastGrant, reviewRevision: 'c'.repeat(64) },
    });
    await db.adjustmentPlan.create({
      data: {
        id: planId, ...scope, actorId: preparerId, actorEpoch: '1', requestId: randomUUID(),
        requestHash: sha256('plan-req'), reviewBasis: 'c'.repeat(64), reason: 'Final plan',
        evidenceReference: 'PLAN-1', createdAt: pastGrant, decisionId, members: [],
      },
    });
    const balances = [
      { accountCode: '100', amount: '100000.000000' },
      { accountCode: '400', amount: '-100000.000000' },
    ];
    await db.adjustedSnapshot.create({
      data: {
        id: snapId, ...scope, actorId: preparerId, actorEpoch: '1', requestId: randomUUID(),
        requestHash: sha256('snap-req'), reviewBasis: 'c'.repeat(64), reason: 'Snapshot',
        evidenceReference: 'SNAP-1', createdAt: pastGrant, planId,
        membershipDigest: 'f'.repeat(64),
        resultHash: sha256('100|100000.000000\n400|-100000.000000'),
        debits: '100000.000000', credits: '100000.000000', appliedCount: 0, balances,
      },
    });
    await db.financialPackageBuild.create({
      data: {
        operationId: pkgOpId, ...scope, actorId: preparerId, mappingId, planId, generation: 1n,
        requestHash: sha256('pkg-req'),
        request: {
          mappingVersionId: mappingId, adjustmentPlanId: planId,
          framework: 'IFRS', periodStart: '2026-01-01', periodEnd: '2026-12-31', templateVersion: 1,
        },
      },
    });
    const calcHash = sha256('pkg-calc-2026');
    await db.$transaction(async (tx) => {
      await tx.financialPackage.create({
        data: {
          id: packageId, operationId: pkgOpId, calculationHash: calcHash, currency: 'QAR',
          lines: [{ lineCode: '100', amount: '100000.000000' }],
          statementTotals: [{ section: 'ASSETS', amount: '100000.000000' }],
          validations: [{ code: 'TRIAL_BALANCE', status: 'PASSED' }],
          cashFlow: [],
        },
      });
      await tx.backgroundOperation.update({
        where: { id: pkgOpId },
        data: { state: 'COMPLETED', completedAt: pastGrant, result: { id: packageId, calculationHash: calcHash } },
      });
    });

    // Seed verified signed LOR
    const templateText = 'Management representation letter template for completion, release candidates, and final deliverable bundles.';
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
        templateSha256, sourceDigest: '4'.repeat(64), sourceModel: { title: 'FY2026 Letter of Representation' }, artifactSha256: draftSha256, content: draftContent,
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
        reason: 'Verified signed management representation scan', reviewed: true,
        verifiedAt: new Date(), receipt: { verificationId: scanVerificationId },
      },
    });

    // Seed ClientPortalIntent for manual confirmation HTTP routes
    const leadId = randomUUID();
    const oppId = randomUUID();
    const oppPropId = randomUUID();
    const contactId = randomUUID();
    await db.clientContact.create({
      data: { id: contactId, firmId, clientId, name: 'CFO Contact', email: 'cfo@comp.test', role: 'CFO_FD', isPrimary: true, clientPrimary: true, createdBy: partnerId },
    });
    // AC-32: a current MANAGING_DIRECTOR on the COMMERCIAL route is the DELIVERABLES mail recipient.
    const directorContactId = randomUUID();
    await db.clientContact.create({ data: { id: directorContactId, firmId, clientId, name: 'Managing Director Contact', email: 'md@comp.test',
      role: 'MANAGING_DIRECTOR', isPrimary: true, createdBy: partnerId } });
    await db.clientContactRouting.create({ data: { id: randomUUID(), firmId, clientId, clientContactId: directorContactId,
      purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: partnerId } });
    await db.roleGrant.createMany({ data: [
      { userId: partnerId, capability: 'EXTERNAL_COMMUNICATION_SEND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'release delivery' },
      { userId: partnerId, capability: 'EXTERNAL_COMMUNICATION_RECONCILE', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'release delivery' },
      { userId: partnerId, capability: 'EXTERNAL_COMMUNICATION_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'release delivery' },
    ] });
    await db.lead.create({
      data: { id: leadId, firmId, source: 'REFERRAL', legalName: 'Completion Client WLL', createdBy: partnerId },
    });
    await db.opportunity.create({
      data: {
        id: oppId, firmId, leadId, acceptanceClientId: clientId, practiceClientId: clientId,
        serviceRoute: 'FinancialStatementAudit', entityScope: 'Completion Client WLL',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
      },
    });
    await db.opportunityProposal.create({
      data: {
        id: oppPropId, firmId, opportunityId: oppId, practiceClientId: clientId,
        revision: 1n, status: 'ACCEPTED', serviceProfileId: 'FinancialStatementAudit',
        scope: 'Statutory Audit', exclusions: 'None', deliverables: 'Audit Report',
        dependencies: 'Trial Balance', fee: '50000.000000', currency: 'QAR',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), createdAt: pastGrant,
        preparedByUserId: reviewerId, approvedByUserId: partnerId, approvedAt: pastGrant,
        sentAt: pastGrant, sentOfferSha256: sha256('offer'),
        responseAt: pastGrant, responseOfferSha256: sha256('offer'),
        respondentName: 'CFO Contact', respondentEmail: 'cfo@comp.test', responseChannel: 'EMAIL',
      },
    });
    await db.clientPortalIntent.create({
      data: {
        id: randomUUID(), firmId, clientId, clientContactId: contactId, recipientEmail: 'cfo@comp.test',
        sourceProposalId: oppPropId, state: 'READY_TO_INVITE', activatedEngagementId: engagementId,
        createdAt: pastGrant, updatedAt: pastGrant,
      },
    });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class CompletionBundleTestModule {}
      Module({
        controllers: [
          StaffSessionController,
          StaffSignInController,
          PortfolioUiController,
          WorkspaceUiController,
          FieldworkProgramUiController,
          ...PERIOD_UI_CONTROLLERS,
          AuditCompletionUiController,
          AuditDeliverablesAndAmendmentsUiController,
          DeliverableBundlesDownloadController,
          ManualConfirmationsUiController,
          PortalPackageController,
        ],
        providers: [StaffSessionGuard],
      })(CompletionBundleTestModule);
      return CompletionBundleTestModule;
    })(), createFastifyAdapter(), { logger: false });
    const originPort = { value: '' };
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    originPort.value = origin;
    process.env.WEB_ORIGIN = origin;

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

    // 0. Register 1 open confirmation case via real PostgreSQL context + materialization trigger
    const registerCases = async (items: { sourceRecordId: string; bookedAmount: string; respondent: string; contactValidationSource: string }[],
      areaCode = 'RECEIVABLES') => {
      const [{ ctx: confRegCtx }] = await db.$queryRaw<{
        ctx: { createReviewToken: string; activationId: string; engagementVersion: number; inputGeneration: string };
      }[]>`SELECT public.native_confirmation_register_context(${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${preparerId}::uuid, 0::bigint) AS ctx`;
      await db.nativeManualConfirmationRegistration.create({
        data: {
          id: randomUUID(),
          ...scope,
          activationId: confRegCtx.activationId,
          engagementVersion: Number(confRegCtx.engagementVersion),
          inputGeneration: BigInt(confRegCtx.inputGeneration),
          actorId: preparerId,
          actorEpoch: 0n,
          areaCode,
          currency: 'QAR',
          confirmationDate: new Date('2026-12-31'),
          reviewToken: confRegCtx.createReviewToken,
          reviewed: true,
          items,
        },
      });
    };
    await registerCases([{
      sourceRecordId: 'AR-001', bookedAmount: '25000.000000',
      respondent: 'Gulf Trading Co.', contactValidationSource: 'Commercial Registry',
    }]);
    const { id: caseId } = await db.nativeManualConfirmationCase.findFirstOrThrow({ where: scope });

    // 1. Manager Review read
    const mrBefore = await req(`/api/ui/engagements/${engagementId}/manager-review`, reviewerHeaders);
    assert.equal(mrBefore.status, 200, await mrBefore.clone().text());
    const mrBody = await mrBefore.json() as {
      engagementId: string; completionReady: boolean; openConfirmations: number; blockers: { code: string; count: number }[];
    };
    assert.equal(mrBody.engagementId, engagementId);
    assert.equal(mrBody.openConfirmations, 1);
    assert.equal(mrBody.completionReady, false);
    assert.ok(mrBody.blockers.some((b) => b.code === 'open-confirmations' && b.count === 1));

    // 2. Recording a holding letter never establishes delivery.
    const letterUrl = `/api/ui/engagements/${engagementId}/holding-letter/dispatch`;
    const completionUrl = `/api/ui/engagements/${engagementId}/completion`;
    const letterView = async (headers: typeof reviewerHeaders) => {
      const response = await req(completionUrl, headers);
      assert.equal(response.status, 200);
      return (await response.json() as { holdingLetter: { canRecord: boolean; message: string; deliverableId: string | null; canDownload: boolean } }).holdingLetter;
    };
    assert.equal((await letterView(reviewerHeaders)).canRecord, true);
    assert.equal((await letterView(preparerHeaders)).canRecord, false);
    assert.equal((await req(letterUrl, preparerHeaders, {})).status, 403);
    const confirmationContext = async () => (await db.$queryRaw<{
      ctx: { reviewToken: string; activationId: string; engagementVersion: number; inputGeneration: string };
    }[]>`SELECT public.native_confirmation_case_context(${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${caseId}::uuid, ${partnerId}::uuid, 0::bigint) AS ctx`)[0]!.ctx;
    const approveCase = async () => {
      const caseCtx = await confirmationContext();
      await db.nativeManualConfirmationAction.create({
        data: {
          id: randomUUID(),
          ...scope,
          caseId,
          activationId: caseCtx.activationId,
          engagementVersion: Number(caseCtx.engagementVersion),
          inputGeneration: BigInt(caseCtx.inputGeneration),
          actorId: partnerId,
          actorEpoch: 0n,
          reviewToken: caseCtx.reviewToken,
          reviewed: true,
          action: 'APPROVE',
          critical: null,
          rationale: null,
        },
      });
    };
    // Signature specimens, every reviewed procedure, the Manager's approval and the current memorandum.
    const readyForClearance = async () => {
      const uploadPng = async (path: string, bytes: Buffer) => {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'specimen.png');
        const res = await req(path, partnerHeaders, form);
        assert.equal(res.status, 200, await res.clone().text());
      };
      await uploadPng('/api/ui/signatures', png(220, 64));
      await uploadPng('/api/ui/firm-seal', png(120, 120));

      assert.equal((await req(`/api/ui/engagements/${engagementId}/fieldwork/program`, reviewerHeaders, {})).status, 200);
      // Every adopted procedure is submitted and independently reviewed through the real services.
      await driveWorkprogram(await import('@auditsphere/server'), {
        engagementId, preparerId, reviewerId, through: 'POST_SIGNING_BEFORE_RELEASE',
      });
      assert.equal((await req(`/api/ui/engagements/${engagementId}/completion/workprogram-submission`, preparerHeaders, {
        programCode: 'REV23-STD-AUDIT', programVersion: 1, totalApplicableCount: 122, submittedProcedureCount: 122,
      })).status, 200);
      await applyLifecycleCommand(engagementId, preparerId, { command: 'SUBMIT_FOR_REVIEW', expectedVersion: 1, idempotencyKey: randomUUID() });
      assert.equal((await req(`/api/ui/engagements/${engagementId}/completion/workprogram-approval`, reviewerHeaders, {
        rationale: '165 of 165 procedures reviewed independently',
      })).status, 200);
      const srmRes = await req(`/api/ui/engagements/${engagementId}/completion/srm`, reviewerHeaders, { recommendations: 'Clean FY2026.' });
      assert.equal(srmRes.status, 200, await srmRes.clone().text());
      const srm = await srmRes.json() as { id: string };
      return srm;
    };
    const approveStatements = async (decision = 'APPROVED') => {
      const latestDecision = () => db.packageDecision.findFirst({ where: { packageId }, orderBy: { sequence: 'desc' } });
      const textRenderId = (await latestDecision())?.textRenderId ?? randomUUID();
      const textBytes = Buffer.from('FY2026 Final Financial Statements', 'utf8');
      if (!await latestDecision()) {
      await db.packageTextRender.create({
        data: {
          id: textRenderId,
          packageId,
          actorId: partnerId,
          version: 'financial-package-text.v1',
          state: 'QUEUED',
        },
      });
      await db.packageTextRender.update({
        where: { id: textRenderId },
        data: {
          state: 'COMPLETED',
          bytes: textBytes,
          digest: sha256(textBytes),
          finishedAt: new Date(),
        },
      });
      }
      await db.packageDecision.create({
        data: {
          id: randomUUID(),
          packageId,
          textRenderId,
          portalUserId,
          portalMembershipId,
          requestId: randomUUID(),
          requestHash: sha256(randomUUID()),
          previousId: (await latestDecision())?.id ?? null,
          sequence: ((await latestDecision())?.sequence ?? 0) + 1,
          stage: 'MANAGEMENT_APPROVAL',
          decision,
          evidenceMode: 'SIGNED_IN',
          evidenceReference: 'BOARD-APPROVAL-2026',
          comment: 'Management approved final financial statements',
        },
      });
    };
    if (scenario === 'confirmation-limit') {
      const addBatch = (start: number, length: number) => registerCases(Array.from({ length }, (_, index) => ({
        sourceRecordId: 'LIMIT-' + (start + index), bookedAmount: '1.000000',
        respondent: 'Limit respondent ' + (start + index), contactValidationSource: 'Synthetic register',
      })));
      for (let i = 2; i <= 2000; i += 100) await addBatch(i, Math.min(100, 2001 - i));
      assert.equal(await db.nativeManualConfirmationCase.count({ where: scope }), 2000);
      assert.equal((await req(letterUrl, reviewerHeaders, {})).status, 200);
      const atLimit = await letterView(reviewerHeaders);
      assert.equal(atLimit.canDownload, true);
      const url = `${completionUrl}/holding-letter/${atLimit.deliverableId}`;
      const copy = await req(url, reviewerHeaders);
      assert.equal(copy.status, 200);
      assert.equal((await copy.text()).match(/^\d+[.] RECEIVABLES — /gm)?.length, 2000);
      await addBatch(2001, 1);
      assert.equal(await db.nativeManualConfirmationCase.count({ where: scope }), 2001);
      const overLimit = await letterView(reviewerHeaders);
      assert.equal(overLimit.canRecord, false);
      assert.equal(overLimit.canDownload, false);
      assert.match(overLimit.message, /incomplete/);
      assert.equal((await req(url, reviewerHeaders)).status, 409);
      const refused = await req(letterUrl, reviewerHeaders, {});
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).code, 'HOLDING_LETTER_INCOMPLETE');
      assert.equal(await db.auditHoldingLetter.count({ where: scope }), 1);
      const summary = await req(`/api/ui/engagements/${engagementId}/manager-review`, reviewerHeaders);
      assert.equal(summary.status, 200);
      const review = await summary.json() as typeof mrBody;
      assert.equal(review.openConfirmations, 2001);
      assert.ok(review.blockers.some(b => b.code === 'open-confirmations' && b.count === 2001));
      assert.equal(review.completionReady, false);
      await approveCase();
      const updated = await req(`/api/ui/engagements/${engagementId}/manager-review`, reviewerHeaders);
      assert.equal(updated.status, 200);
      const afterApproval = await updated.json() as typeof mrBody;
      assert.equal(afterApproval.openConfirmations, 2000);
      assert.ok(afterApproval.blockers.some(b => b.code === 'open-confirmations' && b.count === 2000));
      return;
    }
    if (scenario === 'missing-critical-reply') {
      // The default Critical types, including a closed account with a nil balance.
      const contact = { contactValidationSource: 'Independent register' };
      await registerCases([
        { sourceRecordId: 'BANK-OPEN', bookedAmount: '910000.000000', respondent: 'Open Bank', ...contact },
        { sourceRecordId: 'BANK-CLOSED', bookedAmount: '0.000000', respondent: 'Closed Account Bank', ...contact },
      ], 'CASH_BANK');
      await registerCases([{ sourceRecordId: 'CUSTODY-1', bookedAmount: '400000.000000', respondent: 'Custodian', ...contact }], 'INVESTMENTS');
      await registerCases([{ sourceRecordId: 'CLAIM-1', bookedAmount: '100.000000', respondent: 'Law Firm', ...contact }], 'LEGAL');
      const cases = new Map((await db.nativeManualConfirmationCase.findMany({ where: scope })).map(item => [item.sourceRecordId, item]));
      const idOf = (source: string) => cases.get(source)!.id;
      assert.deepEqual([...cases.values()].filter(item => item.criticalByDefault).map(item => item.sourceRecordId).sort(),
        ['BANK-CLOSED', 'BANK-OPEN', 'CLAIM-1', 'CUSTODY-1']);
      const act = async (source: string, action: 'APPROVE' | 'CRITICALITY', critical: boolean | null = null, rationale: string | null = null) => {
        const [{ ctx }] = await db.$queryRaw<{ ctx: { reviewToken: string; activationId: string; engagementVersion: number; inputGeneration: string } }[]>`
          SELECT public.native_confirmation_case_context(${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${idOf(source)}::uuid, ${partnerId}::uuid, 0::bigint) AS ctx`;
        return db.nativeManualConfirmationAction.create({ data: { id: randomUUID(), ...scope, caseId: idOf(source), activationId: ctx.activationId,
          engagementVersion: Number(ctx.engagementVersion), inputGeneration: BigInt(ctx.inputGeneration), actorId: partnerId, actorEpoch: 0n,
          reviewToken: ctx.reviewToken, reviewed: true, action, critical, rationale } });
      };
      const registerView = await (await req(`/api/ui/engagements/${engagementId}/confirmations?filter=CRITICAL`, partnerHeaders)).json() as {
        outstandingCritical: number; areaCodes: string[]; items: { sourceRecordId: string; critical: boolean; criticalityRationale: string }[] };
      assert.equal(registerView.outstandingCritical, 4);
      assert.deepEqual(registerView.areaCodes, ['CASH_BANK', 'INVENTORY', 'INVESTMENTS', 'LEGAL', 'PAYABLES', 'RECEIVABLES']);
      assert.ok(registerView.items.every(item => item.critical && item.criticalityRationale === 'Critical by default under firm policy.'));

      // The Partner may lower a default before the request is approved for sending, never afterwards.
      await act('CLAIM-1', 'CRITICALITY', false, 'The claim is trivial.');
      for (const source of ['AR-001', ...cases.keys()].filter((item, index, all) => all.indexOf(item) === index)) await act(source, 'APPROVE');
      await assert.rejects(act('BANK-OPEN', 'CRITICALITY', false, 'The bank is slow to reply.'), /approved for sending stays Critical/);
      const fixed = await (await req(`/api/ui/engagements/${engagementId}/confirmations/${idOf('BANK-OPEN')}`, partnerHeaders)).json() as {
        canSetCriticality: boolean; case: { critical: boolean; status: string } };
      assert.deepEqual([fixed.canSetCriticality, fixed.case.critical, fixed.case.status], [false, true, 'APPROVED']);

      const reply = (source: string, outcome: string) => recordConfirmationResponseReview(preparerId, reviewerId, engagementId, idOf(source), {
        outcome, reliable: outcome === 'RETURNED_RELIABLE', rationale: 'Synthetic outcome recorded for ' + source,
      });
      await reply('BANK-CLOSED', 'RETURNED_RELIABLE');
      await reply('CUSTODY-1', 'RETURNED_RELIABLE');
      const srm = await readyForClearance();
      const clear = (extra: object = {}) => req(`${completionUrl}/clearance`, partnerHeaders, { srmId: srm.id, ...extra });
      const effect = (opinion: string, rationale = 'The bank did not reply. The balance is material but not pervasive.') => ({ confirmationEffect: { opinion, rationale } });
      const refused = async (response: Response, code = 'CRITICAL_CONFIRMATIONS_PENDING', status = 409) => {
        const body = await response.text();
        assert.equal(response.status, status, body);
        assert.ok(body.includes(code), body);
      };
      const completion = async () => (await (await req(completionUrl, partnerHeaders)).json()) as {
        partnerApproved: boolean; opinionTypes: string[]; bundles: { blockers: string[] };
        partnerClearanceBasis: { criticalCount: number; unresolvedCriticalCount: number; status: string };
        clearance: { missingReplies: number; opinionEffect: string | null; opinionEffectRationale: string | null } | null };
      const gate = async (command: string) => (await lifecycleGates(engagementId, partnerId)).commands.find(item => item.command === command)!.unmet.map(item => item.code);

      // No outcome recorded yet: the effect on the opinion cannot be decided.
      assert.deepEqual((await completion()).partnerClearanceBasis, { currentSrmId: srm.id, criticalCount: 3, unresolvedCriticalCount: 1, status: 'UNRESOLVED_CRITICAL' });
      await refused(await clear(effect('QUALIFIED')));
      await reply('BANK-OPEN', 'NO_RESPONSE');
      assert.equal((await completion()).partnerClearanceBasis.status, 'OPINION_EFFECT_REQUIRED');
      await refused(await clear());
      for (const invalid of [effect('UNMODIFIED'), effect('ADVERSE'), effect('QUALIFIED', 'Short'), { confirmationEffect: { opinion: 'QUALIFIED' } }])
        await refused(await clear(invalid), 'request.invalid', 400);
      assert.equal(await db.auditPartnerClearance.count({ where: scope }), 0);
      await assert.rejects(db.auditPartnerClearance.create({ data: { id: randomUUID(), ...scope, summaryReviewMemorandumId: srm.id, keyRiskAreasComment: '',
        notesComment: '', criticalConfirmationsCleared: false, partnerUserId: partnerId, version: 1 } }), /opinion_effect_check/);
      if (process.env.RUN_RELEASE_BROWSER === '1') {
        const { sessionToken } = await createStaffSession(partnerId);
        const cookies = [
          { name: STAFF_SESSION_COOKIE, value: sessionToken, url: origin, httpOnly: true },
          { name: STAFF_XSRF_COOKIE, value: staffXsrfToken(sessionToken), url: origin },
        ];
        const shot = (name: string) => ({ path: resolve('dist/parity-screens', `critical-reply-${name}.png`) });
        await withReadOnlyUi(origin, cookies, async (page, expect) => {
          await page.goto(origin + '/ui/app/engagements/' + engagementId + '/confirmations');
          await expect(page.getByText('Banks and facilities, investments held by custodians and lawyers are critical by default.')).toBeVisible();
          await page.getByRole('button', { name: 'Review confirmation for Open Bank' }).click();
          const detail = page.getByRole('region', { name: 'Open Bank · current case review' });
          await expect(detail).toContainText('Source Banks and facilities · BANK-OPEN');
          await expect(detail).toContainText('Criticality reason: Critical by default under firm policy.');
          await expect(detail).toContainText('This request is approved for sending, so it stays critical.');
          await expect(detail.locator('option[value="CRITICALITY"]')).toHaveCount(0);
          await detail.screenshot(shot('case'));
        });
        await withSinglePostUi(origin, cookies, completionUrl + '/clearance', async (page, expect) => {
          await page.setViewportSize({ width: 390, height: 844 });
          await page.goto(origin + '/ui/app/engagements/' + engagementId + '/completion');
          const record = page.getByRole('button', { name: 'Record Partner clearance' });
          const decision = page.getByRole('group', { name: 'Effect of the missing replies on the opinion' });
          await expect(page.getByText('1 of 3 registered critical confirmations remain unresolved.')).toBeVisible();
          assert.deepEqual(await decision.locator('select[name=effect]').locator('option').allInnerTexts(), ['Choose an opinion', 'Qualified', 'Disclaimer of opinion']);
          await expect(record).toBeDisabled();
          await decision.locator('select[name=effect]').selectOption('QUALIFIED');
          await decision.getByLabel('Reason for this effect').fill('Too short');
          await expect(record).toBeDisabled();
          await decision.getByLabel('Reason for this effect').fill(effect('QUALIFIED').confirmationEffect.rationale);
          await expect(record).toBeEnabled();
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'The page must fit a phone');
          await page.locator('#partner-clearance-basis').screenshot(shot('decision-390'));
          await record.click();
          await expect(page.getByText('Partner clearance recorded.')).toBeVisible();
          await expect(decision).toHaveCount(0);
          const recordedClearance = page.locator('[data-partner-clearance]');
          await expect(recordedClearance).toContainText('Qualified · 1 critical confirmation(s) without a usable reply');
          await expect(recordedClearance).toContainText('The balance is material but not pervasive.');
          assert.deepEqual(await page.locator('select[name=op] option').allInnerTexts(), ['Choose an opinion', 'Qualified']);
          await page.setViewportSize({ width: 1440, height: 1000 });
          await recordedClearance.screenshot(shot('recorded-1440'));
        });
      } else {
        const recorded = await clear(effect('QUALIFIED'));
        assert.equal(recorded.status, 200, await recorded.clone().text());
      }
      const clearance = await db.auditPartnerClearance.findFirstOrThrow({ where: scope });
      assert.deepEqual([clearance.criticalConfirmationsCleared, clearance.unresolvedCriticalCaseIds, clearance.opinionEffect, clearance.clearedConfirmationCount],
        [false, [idOf('BANK-OPEN')], 'QUALIFIED', 4]);
      const afterClearance = await completion();
      assert.deepEqual([afterClearance.partnerApproved, afterClearance.opinionTypes, afterClearance.clearance?.missingReplies, afterClearance.clearance?.opinionEffect],
        [true, ['QUALIFIED'], 1, 'QUALIFIED']);

      // A reply that arrives afterwards removes the basis for the decision until the Partner looks again.
      assert.ok(!(await gate('APPROVE_MANAGER_REVIEW')).includes('CRITICAL_CONFIRMATIONS_PENDING'));
      await reply('BANK-OPEN', 'RETURNED_RELIABLE');
      assert.ok((await gate('APPROVE_MANAGER_REVIEW')).includes('CRITICAL_CONFIRMATIONS_PENDING'));
      await refused(await clear(effect('QUALIFIED')));
      await reply('BANK-OPEN', 'NO_RESPONSE');
      await applyLifecycleCommand(engagementId, partnerId, { command: 'APPROVE_MANAGER_REVIEW', expectedVersion: 2, idempotencyKey: randomUUID() });

      const opinionOf = (opinionType: string) => req(`${completionUrl}/opinion`, partnerHeaders, { opinionType,
        basisOfOpinion: '[FSLI Cash and bank] The bank did not confirm the balance held at the reporting date.' });
      for (const other of ['UNMODIFIED', 'ADVERSE', 'DISCLAIMER']) await refused(await opinionOf(other));
      assert.equal(await db.auditOpinionRecord.count({ where: scope }), 0);
      const opinionResponse = await opinionOf('QUALIFIED');
      assert.equal(opinionResponse.status, 200, await opinionResponse.clone().text());
      const opinion = await opinionResponse.json() as { id: string; reportDigest: string };

      await approveStatements();
      // R23-D09: the modified opinion cannot be signed before the quality review concurs.
      const sign = () => req(`/api/ui/deliverables/${opinion.id}/sign`, partnerHeaders, {});
      await refused(await sign(), 'EQR_');
      const server = await import('@auditsphere/server');
      await assert.rejects(recordEqrApplicability(server, { engagementId, partnerId }), /MODIFIED_OPINION|modified/i);
      await completeModifiedOpinionReview(server, { engagementId, partnerId });
      await reply('BANK-OPEN', 'RETURNED_RELIABLE');
      await refused(await sign());
      assert.ok((await completion()).bundles.blockers.some(item => /changed after the Partner recorded/.test(item)));
      await reply('BANK-OPEN', 'NO_RESPONSE');
      const signed = await sign();
      assert.equal(signed.status, 200, await signed.clone().text());
      await db.nativeConfirmationResponseReview.create({ data: { id: randomUUID(), ...scope, caseId: idOf('BANK-OPEN'), revision: 6, outcome: 'PENDING_REVIEW',
        reliable: false, preparerId, rationale: 'A reply arrived and waits for review.', responseEvidence: { origin: 'DIRECT', channel: 'Secure mail', reference: 'Reply 1',
          dispatchReference: 'Request 1', assessment: 'A reply arrived and waits for review.', caseRevision: '2' } } });
      assert.deepEqual(await gate('AUTHORIZE_FINAL_REPORT'), ['CRITICAL_CONFIRMATIONS_PENDING']);
      await reply('BANK-OPEN', 'RETURNED_UNRELIABLE');
      assert.deepEqual(await gate('AUTHORIZE_FINAL_REPORT'), []);
      await applyLifecycleCommand(engagementId, partnerId, { command: 'AUTHORIZE_FINAL_REPORT', expectedVersion: 3, idempotencyKey: randomUUID() });

      const created = await req(`${completionUrl}/release-candidate`, partnerHeaders, { packageId });
      assert.equal(created.status, 200, await created.clone().text());
      const { value: candidateId } = await created.json() as { value: string };
      const candidate = async () => await (await req(`/api/ui/releases/${candidateId}`, partnerHeaders)).json() as { revision: number; manifestDigest: string; preflightReady: boolean };
      const { manifestDigest, revision, preflightReady } = await candidate();
      assert.equal(preflightReady, true);
      const signature = await db.auditReportSignatureApproval.findFirstOrThrow({ where: scope });
      const manifest = Buffer.from(JSON.stringify({ schemaVersion: 'release-candidate-manifest.v1', firmId, clientId, engagementId, packageId, targetRevision: 1,
        calculationHash: sha256('pkg-calc-2026'), opinionId: opinion.id, reportDigest: opinion.reportDigest,
        signatureApprovalId: signature.id, signedReportSha256: signature.signedReportSha256, scanVerificationId }), 'utf8');
      const checkpoint = await req(`/api/ui/releases/${candidateId}/checkpoint`, partnerHeaders, { expectedCandidateRevision: revision,
        authorizedReleaseKey: 'REL-2026', manifestDigest, manifestBytesBase64: manifest.toString('base64') });
      assert.equal(checkpoint.status, 200, await checkpoint.clone().text());
      const issue = async () => req(`/api/ui/releases/${candidateId}/issue`, partnerHeaders, { expectedRevision: (await candidate()).revision, manifestDigest, releaseKey: 'REL-2026' });
      await reply('BANK-OPEN', 'RETURNED_RELIABLE');
      assert.equal((await candidate()).preflightReady, false);
      await refused(await issue());
      await reply('BANK-OPEN', 'NO_RESPONSE');
      // R23-D01: an engagement with a fee agreement ships with the balance invoice that finance posted, not with the invoice of
      // the earlier service. The records behind the agreement have their own suite, so their links are not checked here.
      const agreementId = randomUUID(), balanceInvoiceId = randomUUID();
      await db.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await tx.engagementFeeAgreement.create({ data: { id: agreementId, firmId, proposalId: randomUUID(), quotationVersionId: randomUUID(), practiceClientId: clientId, engagementId,
          currency: 'QAR', agreedFee: '50000', advancePercent: '50', createdByUserId: partnerId, createdAt: new Date() } });
        await tx.billingInvoice.create({ data: { id: balanceInvoiceId, firmId, billingAccountId: randomUUID(), invoiceNumber: 'AGR-1-BAL', currency: 'QAR', subtotal: '25000', tax: '0',
          total: '25000', status: 'APPROVED', approvedByUserId: reviewerId, approvedAt: new Date(), createdByUserId: partnerId, createdAt: new Date() } });
        await tx.feeMilestone.create({ data: { id: randomUUID(), firmId, agreementId, kind: 'BALANCE', amount: '25000', state: 'INVOICED', invoiceId: balanceInvoiceId, createdAt: new Date() } });
      });
      await refused(await issue(), 'FINAL_INVOICE_MISSING');
      await db.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await tx.billingInvoice.update({ where: { id: balanceInvoiceId }, data: { status: 'POSTED', postedAt: new Date() } });
      });
      const issued = await issue();
      assert.equal(issued.status, 200, await issued.clone().text());
      const release = await db.auditDeliverableRelease.findFirstOrThrow({ where: scope });
      assert.deepEqual([release.finalInvoiceId, release.balanceInvoiceId, release.balanceTriggerId], [null, balanceInvoiceId, null]);
      const bundle = await req(`/api/deliverable-bundles/${release.id}/download`, reviewerHeaders);
      assert.equal(bundle.status, 200, await bundle.clone().text());
      const { unzip } = await import('../../../packages/server/dist/platform/docx.js');
      const parts = unzip(Buffer.from(await bundle.arrayBuffer()))!, note = unzip(parts.get('5-fee-note.docx')!)!.get('word/document.xml')!.toString('utf8');
      assert.match(note, /AGR-1-BAL/);
      assert.deepEqual([...parts.keys()].filter(name => name.endsWith('.json')), []);
      const events = await db.auditEvent.findMany({ where: { engagementId, action: 'AUDIT_PARTNER_CLEARANCE_RECORDED' }, select: { payload: true } });
      assert.deepEqual(events.map(event => (event.payload as { opinionEffect?: string }).opinionEffect), ['QUALIFIED']);
      return;
    }
    // A stale completion page must not create a new notice after a move into
    // pending release without verifiable signed-report evidence.
    const pendingWithoutApproval = async (check: () => Promise<void>) => {
      const original = await db.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { state: true } });
      await db.engagement.update({ where: { id: engagementId }, data: { state: 'DELIVERABLE_RELEASE' } });
      try { await check(); }
      finally { await db.engagement.update({ where: { id: engagementId }, data: original }); }
    };
    await pendingWithoutApproval(async () => {
      const view = await letterView(reviewerHeaders);
      const stale = await req(letterUrl, reviewerHeaders, { requestKey: randomUUID() });
      assert.deepEqual([view.canRecord, stale.status], [false, 409]);
      assert.equal((await stale.json()).code, 'protected-state.denied');
      assert.match(view.message, /assembly window is closed or cannot be verified/);
      if (process.env.RUN_RELEASE_BROWSER === '1') {
        const { sessionToken } = await createStaffSession(reviewerId);
        await withReadOnlyUi(origin, [
          { name: STAFF_SESSION_COOKIE, value: sessionToken, url: origin, httpOnly: true },
          { name: STAFF_XSRF_COOKIE, value: staffXsrfToken(sessionToken), url: origin },
        ], async (page, expect) => {
          await page.goto(origin + '/ui/app/engagements/' + engagementId + '/completion');
          const panel = page.getByRole('region', { name: 'Holding letter' });
          await expect(panel).toContainText('assembly window is closed or cannot be verified');
          await expect(panel.getByRole('button', { name: 'Record holding letter' })).toHaveCount(0);
        });
      }
      assert.equal(await db.auditHoldingLetter.count({ where: scope }), 0);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_HOLDING_LETTER_RECORDED' } }), 0);
    });
    if (process.env.RUN_RELEASE_BROWSER === '1') {
      const { sessionToken } = await createStaffSession(reviewerId);
      await withSinglePostUi(origin, [
        { name: STAFF_SESSION_COOKIE, value: sessionToken, url: origin, httpOnly: true },
        { name: STAFF_XSRF_COOKIE, value: staffXsrfToken(sessionToken), url: origin },
      ], letterUrl, async (page, expect) => {
        await page.goto(origin + '/ui/app/engagements/' + engagementId + '/completion');
        const panel = page.getByRole('region', { name: 'Holding letter' });
        const record = panel.getByRole('button', { name: 'Record holding letter' });
        await expect(panel).toContainText('Recording a notice does not send it');
        await expect(record).toBeEnabled();
        await page.setViewportSize({ width: 390, height: 844 });
        await record.click();
        await expect(page.getByText('Holding letter recorded. No email was sent.')).toBeVisible();
        await expect(panel).toContainText('Sending and receipt are unverified');
        await expect(record).toHaveCount(0);
        await page.reload();
        await expect(panel).toContainText('Latest notice recorded');
        const downloaded = page.waitForEvent('download', { timeout: 10000 });
        await panel.getByRole('link', { name: 'Download management review copy' }).click();
        const letter = await downloaded;
        assert.equal(letter.suggestedFilename(), 'pending-confirmations.txt');
        assert.match(readFileSync(await letter.path(), 'utf8'), /Gulf Trading Co[.]/);
        await expect(panel).not.toContainText(/dispatched|queued/i);
        await expect(record).toHaveCount(0);
      });
    }
    const [hlRes, repeat] = await Promise.all([
      req(letterUrl, reviewerHeaders, {}),
      req(letterUrl, reviewerHeaders, {}),
    ]);
    assert.equal(hlRes.status, 200, await hlRes.clone().text());
    const hlPayload = await hlRes.json() as { value: string };
    assert.match(hlPayload.value, /^[0-9a-f-]{36}$/);

    assert.equal(repeat.status, 200);
    assert.deepEqual(await repeat.json(), hlPayload);
    assert.equal(await db.auditHoldingLetter.count({ where: scope }), 1);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_HOLDING_LETTER_RECORDED' } }), 1);
    const recorded = await letterView(reviewerHeaders);
    assert.equal(recorded.canRecord, false);
    assert.equal(recorded.canDownload, true);
    assert.equal((await letterView(preparerHeaders)).canDownload, false);
    const copyUrl = `${completionUrl}/holding-letter/${recorded.deliverableId}`;
    await pendingWithoutApproval(async () => {
      const original = await db.auditHoldingLetter.findUniqueOrThrow({ where: { id: hlPayload.value } });
      const replay = await req(letterUrl, reviewerHeaders, { requestKey: original.requestKey });
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), hlPayload);
      const unkeyed = await req(letterUrl, reviewerHeaders, {});
      assert.equal(unkeyed.status, 200);
      assert.deepEqual(await unkeyed.json(), hlPayload);
      assert.equal((await req(letterUrl, reviewerHeaders, { requestKey: randomUUID() })).status, 409);
      assert.equal((await req(copyUrl, reviewerHeaders)).status, 200);
      assert.equal(await db.auditHoldingLetter.count({ where: scope }), 1);
    });
    assert.equal((await req(copyUrl, {})).status, 401);
    assert.equal((await req(copyUrl.replace(engagementId, otherEngagementId), reviewerHeaders)).status, 403);
    const deniedCopy = await req(copyUrl, preparerHeaders);
    assert.equal(deniedCopy.status, 403);
    assert.equal(deniedCopy.headers.get('content-disposition'), null);
    assert.equal((await deniedCopy.json() as { code: string }).code, 'access.denied');
    assert.equal((await req(`${completionUrl}/holding-letter/${randomUUID()}`, reviewerHeaders)).status, 404);
    const copy = await req(copyUrl, reviewerHeaders);
    assert.equal(copy.status, 200);
    assert.match(copy.headers.get('content-type') ?? '', /^text\/plain/);
    assert.match(copy.headers.get('cache-control') ?? '', /no-store/);
    const letterText = await copy.text();
    assert.match(letterText, /To the management of Completion Client WLL/);
    assert.match(letterText, /2026-01-01 to 2026-12-31/);
    assert.match(letterText, /1[.] RECEIVABLES — Gulf Trading Co[.]/);
    assert.doesNotMatch(letterText, /Commercial Registry|AR-001|25000/);
    for (const id of [clientId, engagementId, reviewerId, caseId]) assert.ok(!letterText.includes(id));
    assert.match(recorded.message, /Sending and receipt are unverified/);

    const registerUrl = `/api/ui/engagements/${engagementId}/confirmations`;
    const register = async (filter: string, page = 0) => {
      const response = await req(`${registerUrl}?filter=${filter}&page=${page}`, preparerHeaders);
      assert.equal(response.status, 200);
      return await response.json() as { outstandingCritical: number; items: { id: string; outstanding: boolean }[] };
    };
    const criticality = await confirmationContext();
    await db.nativeManualConfirmationAction.create({ data: {
      id: randomUUID(), ...scope, caseId, activationId: criticality.activationId,
      engagementVersion: Number(criticality.engagementVersion), inputGeneration: BigInt(criticality.inputGeneration),
      actorId: partnerId, actorEpoch: 0n, reviewToken: criticality.reviewToken, reviewed: true,
      action: 'CRITICALITY', critical: true, rationale: 'Independent return required before final audit release.',
    } });
    await approveCase();
    assert.equal((await register('OUTSTANDING')).outstandingCritical, 1);
    assert.equal((await register('ALL', 1)).outstandingCritical, 1);
    const caseUrl = `${registerUrl}/${caseId}`;
    const evidenceUrl = caseUrl + '/response-assessments';
    const readCase = async (headers: typeof preparerHeaders) => {
      const result = await req(caseUrl, headers);
      assert.equal(result.status, 200);
      return result.json() as Promise<{ reviewToken: string; assessment: { revision: number; canReview: boolean;
        canPrepare: boolean; outcome: string | null; differenceAmount: string | null } }>;
    };
    const maker = await readCase(preparerHeaders);
    const observation = {
      action: 'OBSERVE', reviewToken: maker.reviewToken, revision: 0, reviewed: true,
      origin: 'DIRECT', channel: 'Secure mail', reference: 'Synthetic original 1',
      dispatchReference: 'Synthetic dispatch 1', assessment: 'Checked direct sender against the confirmed address.',
      confirmedAmount: '25000.000000',
    };
    assert.equal((await req(evidenceUrl, preparerHeaders, { ...observation, reviewerId })).status, 400);
    assert.equal((await req(evidenceUrl, reviewerHeaders, observation)).status, 403);
    assert.equal((await req(evidenceUrl, preparerHeaders, { ...observation, confirmedAmount: '0.0000001' })).status, 400);
    // The synthetic release fixture has no cleared commercial onboarding.
    assert.equal(maker.assessment.canPrepare, false);
    const blockedObservation = await req(evidenceUrl, preparerHeaders, observation);
    assert.equal(blockedObservation.status, 409);
    assert.equal((await blockedObservation.json()).code, 'gate.blocked');
    await recordConfirmationResponseReview(preparerId, reviewerId, engagementId, caseId, {
      outcome: 'RETURNED_RELIABLE', reliable: true, confirmedAmount: '25000.000000',
      rationale: 'Independent reviewer verified the original synthetic confirmation.',
    });
    assert.equal((await req(`/api/ui/engagements/${engagementId}/holding-letter/dispatch`, reviewerHeaders, {})).status, 409);

    const resolved = await register('CRITICAL');
    assert.equal(resolved.outstandingCritical, 0);
    assert.equal(resolved.items[0]?.id, caseId);
    assert.equal(resolved.items[0]?.outstanding, false);
    assert.equal((await register('OUTSTANDING')).items.length, 0);
    if (process.env.RUN_RELEASE_BROWSER === '1') {
      const { sessionToken } = await createStaffSession(preparerId);
      await withReadOnlyUi(origin, [
        { name: STAFF_SESSION_COOKIE, value: sessionToken, url: origin, httpOnly: true },
        { name: STAFF_XSRF_COOKIE, value: staffXsrfToken(sessionToken), url: origin },
      ], async (page, expect) => {
        await page.goto(origin + '/ui/app/engagements/' + engagementId + '/confirmations');
        const row = page.getByRole('row').filter({ hasText: 'Gulf Trading Co.' });
        await expect(row).toContainText('Response independently reviewed');
        await expect(row).toContainText('Dispatch unverified');
        await expect(page.getByText(/critical confirmation\(s\) remain outstanding/)).toHaveCount(0);
        const filter = page.getByLabel('Confirmation filter');
        await filter.selectOption('OUTSTANDING');
        await expect(page.getByText('No confirmation cases match this authorized filter.')).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await filter.selectOption('CRITICAL');
        await expect(row).toContainText('Response independently reviewed');
        await row.getByRole('button', { name: 'Review confirmation for Gulf Trading Co.' }).click();
        await expect(page.getByRole('heading', { name: /Gulf Trading Co.*current case review/ })).toBeVisible();
      });
    }
    assert.equal((await letterView(reviewerHeaders)).canDownload, false);
    const staleCopy = await req(copyUrl, reviewerHeaders);
    assert.equal(staleCopy.status, 409);
    assert.equal((await staleCopy.json() as { code: string }).code, 'HOLDING_LETTER_STALE');
    // 3. Advance workflow to DELIVERABLE_RELEASE with signed opinion
    const srm = await readyForClearance();
    assert.equal((await req(`/api/ui/engagements/${engagementId}/completion/clearance`, partnerHeaders, {
      srmId: srm.id, keyRiskAreasComment: 'Clear', notesComment: 'Clear', criticalConfirmationsCleared: true,
    })).status, 200);

    await applyLifecycleCommand(engagementId, partnerId, { command: 'APPROVE_MANAGER_REVIEW', expectedVersion: 2, idempotencyKey: randomUUID() });

    const opinion = await recordAuditOpinion(partnerId, engagementId, {
      opinionType: 'UNMODIFIED',
      basisOfOpinion: 'Financial statements present fairly under the approved materiality basis.',
    });
    await recordEqrApplicability(await import('@auditsphere/server'), { engagementId, partnerId });
    // D-P90: the report is signed on statements that management approved.
    const early = await req(`/api/ui/deliverables/${opinion.id}/sign`, partnerHeaders, {});
    assert.deepEqual([early.status, (await early.json() as { code: string }).code], [400, 'STATEMENTS_NOT_MANAGEMENT_APPROVED']);
    await approveStatements();
    assert.equal((await req(`/api/ui/deliverables/${opinion.id}/sign`, partnerHeaders, {})).status, 200);
    await applyLifecycleCommand(engagementId, partnerId, { command: 'AUTHORIZE_FINAL_REPORT', expectedVersion: 3, idempotencyKey: randomUUID() });

    const sigRow = await db.auditReportSignatureApproval.findFirstOrThrow({ where: { engagementId }, orderBy: { approvedAt: 'desc' } });
    // Another retained approval of the same bytes must not replace the authorized identity.
    await db.auditReportSignatureApproval.create({ data: {
      ...sigRow, certificateEvidence: undefined, id: randomUUID(), requestKey: randomUUID(), approvedAt: new Date(sigRow.approvedAt.getTime() + 86_400_000),
    } });

    // [AC-25] Final release is blocked while the engagement's FinancialPackage lacks management approval: here management
    // asks for a change after the report was signed, and approves again.
    await approveStatements('CHANGES_REQUIRED');
    const { issueAuditRelease } = await import('@auditsphere/server');
    await assert.rejects(issueAuditRelease(partnerId, engagementId, { signatureApprovalId: sigRow.id, expectedSignedReportSha256: sigRow.signedReportSha256, requestKey: randomUUID() }),
      /STATEMENTS_NOT_MANAGEMENT_APPROVED/);
    await approveStatements();

    // 4. Prepare Release Candidate -> Read /releases/:id -> Checkpoint (bad 409, good 200) -> Issue Release
    const rcCreate = await req(`/api/ui/engagements/${engagementId}/completion/release-candidate`, partnerHeaders, { packageId });
    assert.equal(rcCreate.status, 200, await rcCreate.clone().text());
    const { value: candidateId } = await rcCreate.json() as { value: string };

    const rcDetailRes = await req(`/api/ui/releases/${candidateId}`, reviewerHeaders);
    assert.equal(rcDetailRes.status, 200);
    const rcDetail = await rcDetailRes.json() as {
      id: string; status: string; revision: number; manifestDigest: string; checkpoint: { state: string }; preflightReady: boolean;
    };
    assert.equal(rcDetail.id, candidateId);
    assert.equal(rcDetail.status, 'READY');
    assert.equal(rcDetail.preflightReady, true);

    const badCkpt = await req(`/api/ui/releases/${candidateId}/checkpoint`, partnerHeaders, {
      expectedCandidateRevision: rcDetail.revision,
      authorizedReleaseKey: 'REL-2026',
      manifestDigest: rcDetail.manifestDigest,
      manifestBytesBase64: Buffer.from('tampered', 'utf8').toString('base64'),
    });
    assert.equal(badCkpt.status, 409);

    const manifestBytes = Buffer.from(JSON.stringify({
      schemaVersion: 'release-candidate-manifest.v1',
      firmId, clientId, engagementId, packageId, targetRevision: 3,
      calculationHash: sha256('pkg-calc-2026'),
      opinionId: opinion.id, reportDigest: opinion.reportDigest,
      signatureApprovalId: sigRow.id, signedReportSha256: sigRow.signedReportSha256,
      scanVerificationId,
    }), 'utf8');
    assert.equal(sha256(manifestBytes), rcDetail.manifestDigest);

    const invalidKey = await req(`/api/ui/releases/${candidateId}/checkpoint`, partnerHeaders, {
      expectedCandidateRevision: rcDetail.revision,
      authorizedReleaseKey: 'invalid\u0085key',
      manifestDigest: rcDetail.manifestDigest,
      manifestBytesBase64: manifestBytes.toString('base64'),
    });
    assert.equal(invalidKey.status, 400);
    assert.equal(await db.auditReleaseCheckpoint.count({ where: { candidateId } }), 0);

    const recordCheckpoint = async () => {
      const goodCkpt = await req(`/api/ui/releases/${candidateId}/checkpoint`, partnerHeaders, {
        expectedCandidateRevision: rcDetail.revision,
        authorizedReleaseKey: 'REL-2026',
        manifestDigest: rcDetail.manifestDigest,
        manifestBytesBase64: manifestBytes.toString('base64'),
      });
      assert.equal(goodCkpt.status, 200, await goodCkpt.clone().text());
    };
    if (process.env.RUN_RELEASE_BROWSER === '1') {
      const { sessionToken } = await createStaffSession(partnerId);
      await withReadOnlyUi(origin, [
        { name: STAFF_SESSION_COOKIE, value: sessionToken, url: origin, httpOnly: true },
        { name: STAFF_XSRF_COOKIE, value: staffXsrfToken(sessionToken), url: origin },
      ], async (page, expect) => {
        await page.goto(origin + '/ui/app/releases/' + candidateId);
        const checkpoint = page.getByRole('region', { name: 'Record manifest checkpoint' });
        const issue = page.getByRole('region', { name: 'Issue exact package' });
        const issueButton = issue.getByRole('button', { name: 'Issue release' });
        const file = checkpoint.getByLabel('Or check a saved copy of the manifest file');
        const select = (buffer: Buffer) => file.setInputFiles({ name: 'manifest.json', mimeType: 'application/json', buffer });
        await issue.getByLabel('Authorized release key').fill('synthetic-reference');
        await expect(issueButton).toBeDisabled();
        await select(Buffer.from('different'));
        await expect(checkpoint.getByRole('alert')).toContainText('does not match');
        await select(manifestBytes);
        await expect(checkpoint.getByRole('status')).toContainText('verified locally');
        await expect(checkpoint).toContainText(rcDetail.manifestDigest);
        await checkpoint.getByLabel('Authorized release key').fill('synthetic-reference');
        const record = checkpoint.getByRole('button', { name: 'Record checkpoint' });
        await expect(record).toBeDisabled();
        await checkpoint.getByRole('checkbox').check();
        await expect(record).toBeEnabled();
        await page.setViewportSize({ width: 390, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'release page overflows');
        await recordCheckpoint();
        await page.getByRole('button', { name: 'Refresh candidate' }).click();
        await expect(page.getByText(/verified — Checkpoint verified/)).toBeVisible();
        await expect(record).toBeDisabled();
        await expect(checkpoint.getByRole('checkbox')).not.toBeChecked();
        await expect(checkpoint.getByLabel('Authorized release key')).toHaveValue('');
        await expect(issue.getByLabel('Authorized release key')).toHaveValue('');
        await expect(issueButton).toBeDisabled();
        await issue.getByLabel('Authorized release key').fill('synthetic-reference');
        await expect(issueButton).toBeEnabled();
      });
    } else await recordCheckpoint();

    const rcVerified = await (await req(`/api/ui/releases/${candidateId}`, reviewerHeaders)).json() as { revision: number; checkpoint: { state: string } };
    assert.equal(rcVerified.checkpoint.state, 'VERIFIED');
    assert.equal(rcVerified.revision, 2);

    const issueBody = { expectedRevision: rcVerified.revision, manifestDigest: rcDetail.manifestDigest, releaseKey: 'REL-2026' };
    const issue = (changes: object = {}) => req(`/api/ui/releases/${candidateId}/issue`, partnerHeaders, { ...issueBody, ...changes });
    const challenge = () => recordConfirmationResponseReview(preparerId, null, engagementId, caseId, {
      outcome: 'RETURNED_UNRELIABLE', reliable: false,
      rationale: 'Subsequent verification could no longer establish respondent authority.',
    }).then(() => null, (error: unknown) => error);

    // Hold the engagement until both real transactions queue in the requested order.
    // A second waiter may be blocked on the first waiter's tuple lock.
    const race = async (first: 'review' | 'issue') => {
      const queued = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid FOR UPDATE`;
        const waitFor = async (count: number) => {
          for (let attempt = 0; attempt < 200; attempt++) {
            const [row] = await tx.$queryRaw<{ waiting: number }[]>`
              WITH RECURSIVE waiting(pid) AS (
                SELECT pg_backend_pid()
                UNION
                SELECT l.pid FROM pg_locks l JOIN waiting w ON w.pid = ANY(pg_blocking_pids(l.pid))
                WHERE NOT l.granted
              ) SELECT count(*)::int - 1 AS waiting FROM waiting`;
            if (row?.waiting === count) return;
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          throw new Error(`Expected ${count} waiting transactions, ${first} first`);
        };
        const review = first === 'review' ? challenge() : null;
        const release = first === 'issue' ? issue() : null;
        await waitFor(1);
        const pair = { review: review ?? challenge(), release: release ?? issue() };
        await waitFor(2);
        const retry = first === 'issue' ? issue({ releaseKey: ' REL-2026 ' }) : null;
        if (retry) await waitFor(3);
        return { ...pair, retry };
      });
      return queued;
    };
    const reviewFirst = await race('review');
    assert.equal(await reviewFirst.review, null);
    const reopenedCandidate = await req(`/api/ui/releases/${candidateId}`, reviewerHeaders);
    assert.equal(reopenedCandidate.status, 200, await reopenedCandidate.clone().text());
    const openDetail = await reopenedCandidate.json();
    assert.equal(openDetail.checkpoint.state, 'VERIFIED');
    assert.equal(openDetail.preflightReady, false);
    const reopenedRegister = await register('OUTSTANDING');
    assert.equal(reopenedRegister.outstandingCritical, 1);
    assert.equal(reopenedRegister.items[0]?.outstanding, true);
    const blockedIssue = await reviewFirst.release;
    assert.equal(blockedIssue.status, 409, await blockedIssue.clone().text());
    assert.equal((await blockedIssue.json()).code, 'CRITICAL_CONFIRMATIONS_PENDING');
    assert.equal(await db.auditDeliverableRelease.count({ where: scope }), 0);
    assert.equal(await db.outboundMessage.count({ where: { engagementId } }), 0);

    // The review reopened a critical item before issue. Neither a new notice
    // nor a revised assessment may enter the file at the signed-report cutoff.
    const { archiveDeadline } = await import('../../../packages/server/src/modules/governance/public.js');
    const atCutoff = archiveDeadline(sigRow);
    const priorReviews = await db.nativeConfirmationResponseReview.count({ where: { ...scope, caseId } });
    try {
      setSystemTime(atCutoff);
      const closed = { status: 409, response: { code: 'protected-state.denied',
        message: 'The signed report assembly window is closed or cannot be verified.' } };
      await assert.rejects(dispatchHoldingLetter(reviewerId, engagementId, { requestKey: randomUUID() }), closed);
      await assert.rejects(recordConfirmationResponseReview(preparerId, reviewerId, engagementId, caseId, {
        outcome: 'RETURNED_RELIABLE', reliable: true, confirmedAmount: '25000.000000',
        rationale: 'A late assessment must not clear the critical release blocker.',
      }), closed);
    } finally { setSystemTime(); }
    assert.equal(await db.nativeConfirmationResponseReview.count({ where: { ...scope, caseId } }), priorReviews);
    assert.equal(await db.auditHoldingLetter.count({ where: scope }), 1);
    assert.equal((await register('OUTSTANDING')).outstandingCritical, 1);

    await recordConfirmationResponseReview(preparerId, reviewerId, engagementId, caseId, {
      outcome: 'RETURNED_RELIABLE', reliable: true, confirmedAmount: '25000.000000',
      rationale: 'Independent reviewer checked direct re-confirmation and exact amount.',
    });
    const readyAgain = await req(`/api/ui/releases/${candidateId}`, reviewerHeaders);
    assert.equal(readyAgain.status, 200);
    assert.equal((await readyAgain.json()).preflightReady, true);
    assert.equal((await issue({ releaseKey: 'rel-2026' })).status, 409);
    assert.equal((await issue({ releaseKey: 'REL-\u00072026' })).status, 400);
    assert.equal(await db.auditDeliverableRelease.count({ where: scope }), 0);
    assert.equal(await db.outboundMessage.count({ where: { engagementId } }), 0);

    // Fail the last candidate write after delivery preparation. No freeze or notice may escape.
    await db.$executeRaw`ALTER TABLE "AuditReleaseCandidate" ADD CONSTRAINT test_stop_issue CHECK (status <> 'ISSUED')`;
    try {
      assert.equal((await issue()).status, 500);
      assert.equal(await db.auditDeliverableRelease.count({ where: scope }), 0);
      assert.equal(await db.outboundMessage.count({ where: { engagementId } }), 0);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_DELIVERABLE_RELEASED' } }), 0);
    } finally {
      await db.$executeRaw`ALTER TABLE "AuditReleaseCandidate" DROP CONSTRAINT test_stop_issue`;
    }
    const reviewCount = await db.nativeConfirmationResponseReview.count({ where: { ...scope, caseId } });
    const reviewEvents = { engagementId, action: 'CONFIRMATION_RESPONSE_REVIEWED' };
    const beforeEvents = await db.auditEvent.count({ where: reviewEvents });
    const issueFirst = await race('issue');
    assert.ok(issueFirst.retry);
    const [issueRes, concurrent] = await Promise.all([issueFirst.release, issueFirst.retry]);
    assert.equal(issueRes.status, 200, await issueRes.clone().text());
    const { value: bundleId } = await issueRes.json() as { value: string };

    const refusal = await issueFirst.review;
    assert.ok(refusal instanceof HttpException);
    assert.equal(refusal.getStatus(), 409);
    assert.deepEqual(refusal.getResponse(), { code: 'CONFIRMATION_REVIEW_FROZEN' });
    assert.equal(await db.nativeConfirmationResponseReview.count({ where: { ...scope, caseId } }), reviewCount);
    assert.equal(await db.auditEvent.count({ where: reviewEvents }), beforeEvents);
    assert.equal(concurrent.status, 200);
    assert.equal((await concurrent.json()).value, bundleId);
    assert.equal((await issue({ releaseKey: 'other' })).status, 409);
    assert.equal((await issue({ manifestDigest: 'a'.repeat(64) })).status, 409);
    assert.equal((await issue({ expectedRevision: 1 })).status, 409);
    assert.equal(await db.auditDeliverableRelease.count({ where: scope }), 1);
    const decisions = await db.auditEvent.findMany({ where: { engagementId,
      action: { in: ['AUDIT_RELEASE_CHECKPOINT_VERIFIED', 'AUDIT_RELEASE_CANDIDATE_ISSUED'] } } });
    assert.equal(decisions.length, 2);
    assert.equal(JSON.stringify(decisions).includes('REL-2026'), false);

    // AC-32: issuing the bundle queues a portal-link delivery notice; recipient authority is re-read at
    // dispatch and an ambiguous send becomes UNKNOWN, is never resent blind and is reconciled with evidence.
    const issuedRelease = await db.auditDeliverableRelease.findUniqueOrThrow({ where: { id: bundleId } });
    assert.equal(issuedRelease.signatureApprovalId, sigRow.id);
    const queuedDelivery = await db.outboundMessage.findMany({ where: { engagementId } });
    assert.equal(queuedDelivery.length, 1);
    const delivery = queuedDelivery[0]!;
    assert.deepEqual([delivery.eventType, delivery.recipientRole, delivery.status, delivery.attemptCount, delivery.provider],
      ['DELIVERABLES', 'MD_GM', 'QUEUED', 0, 'GRAPH']);
    assert.equal(delivery.eventKey, `release-bundle-delivery:${bundleId}`);
    const deliverySnapshot = delivery.recipientSnapshot as unknown as { contactId: string; role: string; email: string }[];
    assert.deepEqual(deliverySnapshot.map((r) => [r.contactId, r.role, r.email]), [[directorContactId, 'MD_GM', 'md@comp.test']]);
    assert.ok(delivery.textBody.includes(`${origin}/portal`));
    assert.ok(delivery.textBody.includes(bundleId));
    assert.ok(delivery.textBody.length < 2000, 'the release notice carries a portal link, not the ZIP');
    assert.equal(await db.outboundMessageAction.count({ where: { outboundMessageId: delivery.id, action: 'CREATED' } }), 1);

    const mailConfig = { tenantId: randomUUID(), clientId: randomUUID(), clientSecret: 'private-test-secret', sender: 'notifications@example.test' };
    const mailToken = `e30.${Buffer.from(JSON.stringify({ tid: mailConfig.tenantId, appid: mailConfig.clientId, aud: 'https://graph.microsoft.com', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.sig`;
    let mailSends = 0; let mailAmbiguous = false;
    const mailFetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes('/oauth2/v2.0/token')) return new Response(JSON.stringify({ access_token: mailToken, expires_in: 3600 }), { status: 200 });
      if (url.includes('/sendMail')) {
        mailSends++;
        if (mailAmbiguous) throw new Error('connection reset after sendMail began');
        return new Response(null, { status: 202, headers: { 'request-id': 'mail-accepted-fixture' } });
      }
      throw new Error(`unexpected mail request ${url}`);
    }) as unknown as typeof fetch;
    const mail = new GraphMailProvider(mailConfig, mailFetch);

    await db.clientContact.update({ where: { id: directorContactId }, data: { isActive: false } });
    const blockedDispatch = await dispatchPendingNotifications(mail);
    assert.deepEqual([blockedDispatch.claimed, blockedDispatch.accepted, blockedDispatch.failed, blockedDispatch.unknown], [1, 0, 1, 0]);
    assert.equal(mailSends, 0, 'a changed recipient blocks before any provider call');
    let deliveryRow = await db.outboundMessage.findUniqueOrThrow({ where: { id: delivery.id } });
    assert.deepEqual([deliveryRow.status, deliveryRow.failureCode], ['FAILED', 'MAIL_RECIPIENT_AUTHORITY_CHANGED']);

    await db.clientContact.update({ where: { id: directorContactId }, data: { isActive: true } });
    const retried = await retryFailedOutbound(partnerId, engagementId, delivery.id, deliveryRow.version, 'Recipient authority restored after fixture change');
    assert.deepEqual([retried.status, retried.version], ['QUEUED', deliveryRow.version + 1]);
    mailAmbiguous = true;
    const ambiguousDispatch = await dispatchPendingNotifications(mail);
    assert.deepEqual([ambiguousDispatch.claimed, ambiguousDispatch.accepted, ambiguousDispatch.failed, ambiguousDispatch.unknown], [1, 0, 0, 1]);
    assert.equal(mailSends, 1);
    deliveryRow = await db.outboundMessage.findUniqueOrThrow({ where: { id: delivery.id } });
    assert.deepEqual([deliveryRow.status, deliveryRow.failureCode], ['UNKNOWN', 'GRAPH_NETWORK_UNKNOWN']);
    assert.ok(deliveryRow.unknownAt);
    assert.equal((await db.deliveryAttempt.findFirstOrThrow({ where: { outboundMessageId: delivery.id }, orderBy: { sequence: 'desc' } })).state, 'UNKNOWN');

    const afterUnknown = await dispatchPendingNotifications(mail);
    assert.equal(afterUnknown.claimed, 0, 'an ambiguous send is never resent automatically');
    assert.equal(mailSends, 1);
    await assert.rejects(retryFailedOutbound(partnerId, engagementId, delivery.id, deliveryRow.version, 'Blind retry after UNKNOWN'),
      /Only a current, definitively failed message/);
    const reconciled = await reconcileUnknownOutbound(partnerId, engagementId, delivery.id, deliveryRow.version, 'SENT',
      'mail-trace:fixture-accepted-after-ambiguity', 'Provider trace confirms the exact released notice was accepted');
    assert.deepEqual([reconciled.status, reconciled.version], ['RECONCILED_SENT', deliveryRow.version + 1]);
    deliveryRow = await db.outboundMessage.findUniqueOrThrow({ where: { id: delivery.id } });
    assert.equal(deliveryRow.status, 'RECONCILED_SENT');
    assert.ok(deliveryRow.deliveredAt);
    assert.equal(await db.outboundMessageAction.count({ where: { outboundMessageId: delivery.id, action: 'RECONCILE' } }), 1);
    assert.equal((await db.deliveryAttempt.findFirstOrThrow({ where: { outboundMessageId: delivery.id }, orderBy: { sequence: 'desc' } })).state, 'RECONCILED_SENT');
    assert.equal((await dispatchPendingNotifications(mail)).claimed, 0);
    assert.equal(mailSends, 1);
    const releasedAfterNotification = await db.auditDeliverableRelease.findUniqueOrThrow({ where: { id: bundleId } });
    assert.deepEqual(releasedAfterNotification, issuedRelease, 'the released bundle record is unchanged by delivery outcomes');

    const frozenCopy = await req(copyUrl, reviewerHeaders);
    assert.equal(frozenCopy.status, 409);
    assert.equal((await frozenCopy.json() as { code: string }).code, 'HOLDING_LETTER_UNAVAILABLE');
    const frozenLetter = await req(letterUrl, reviewerHeaders, {});
    assert.equal(frozenLetter.status, 409);
    assert.equal((await frozenLetter.json() as { code: string }).code, 'HOLDING_LETTER_FROZEN');
    // 5. Inspect Full Completion Workspace (`GET /api/ui/engagements/:id/completion`)
    const completionRes = await req(`/api/ui/engagements/${engagementId}/completion`, reviewerHeaders);
    assert.equal(completionRes.status, 200, await completionRes.clone().text());
    const comp = await completionRes.json() as {
      engagementId: string;
      partnerApproved: boolean;
      holdingLetter: { state: string; outstandingCount: number } | null;
      release: { candidateStatus: string; issueState: string; releaseId: string | null } | null;
      bundles: { blockers: string[]; bundles: { id: string; sha256: string }[] } | null;
      freeze: { state: string } | null;
    };
    assert.equal(comp.engagementId, engagementId);
    assert.equal(comp.partnerApproved, true);
    assert.equal(comp.holdingLetter?.state, 'DISPATCHED');
    assert.equal(comp.release?.candidateStatus, 'ISSUED');
    assert.equal(comp.release?.issueState, 'ISSUED');
    assert.equal(comp.release?.releaseId, bundleId);
    assert.equal(comp.bundles?.bundles.length, 1);
    const bundleSha256 = comp.bundles!.bundles[0]!.sha256;

    // 6. Staff + Portal Download of Five-Part ZIP Bundle & Portal Receipt Acknowledgment
    const staffDl = await req(`/api/deliverable-bundles/${bundleId}/download`, reviewerHeaders);
    assert.equal(staffDl.status, 200, await staffDl.clone().text());
    assert.equal(staffDl.headers.get('content-type'), 'application/zip');
    assert.equal(staffDl.headers.get('x-content-sha256'), bundleSha256);
    const dlBytes = new Uint8Array(await staffDl.arrayBuffer());
    assert.equal(dlBytes[0], 0x50); // 'P'
    assert.equal(dlBytes[1], 0x4b); // 'K'
    assert.equal(sha256(dlBytes), bundleSha256);

    // [AC-43] Cross-firm Partner with ENGAGEMENT_READ in another firm is refused on this real bundle, completion, and manager-review.
    const otherFirmId = randomUUID();
    const otherFirmPartnerId = randomUUID();
    await db.firm.create({ data: { id: otherFirmId, name: 'AC-43 Outsider Firm' } });
    await db.user.create({ data: { id: otherFirmPartnerId, email: `ac43-${otherFirmPartnerId}@outsider.test`, displayName: 'Outsider Partner', role: 'APPROVER' } });
    await db.roleGrant.create({
      data: { userId: otherFirmPartnerId, capability: 'ENGAGEMENT_READ', firmId: otherFirmId, grantedBy: otherFirmPartnerId, grantedAt: pastGrant, reason: 'ac43-other-firm' },
    });
    const otherFirmHeaders = await sessionHeadersFor(otherFirmPartnerId);
    assert.equal((await req(copyUrl, otherFirmHeaders)).status, 403);
    const crossFirmDl = await req(`/api/deliverable-bundles/${bundleId}/download`, otherFirmHeaders);
    const crossFirmDlBytes = Buffer.from(await crossFirmDl.arrayBuffer());
    assert.equal(crossFirmDl.status, 403);
    assert.equal(crossFirmDl.headers.get('content-disposition'), null);
    assert.equal(crossFirmDl.headers.get('x-content-sha256'), null);
    assert.ok(!crossFirmDlBytes.includes(Buffer.from(dlBytes).subarray(0, 64)));
    assert.equal((await req(`/api/ui/engagements/${engagementId}/completion`, otherFirmHeaders)).status, 403);
    assert.equal((await req(`/api/ui/engagements/${engagementId}/manager-review`, otherFirmHeaders)).status, 403);

    const portalHeaders = {
      origin,
      cookie: `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(portalSessionSecret)}; auditsphere_portal_csrf=${portalCsrfSecret}`,
      'x-csrf-token': portalCsrfSecret,
    };
    await db.portalMembership.update({ where: { id: portalMembershipId }, data: { advanceClearedAt: new Date(Date.now() + 60_000) } });
    const premature = await req(`/api/deliverable-bundles/${bundleId}/download`, portalHeaders);
    assert.equal(premature.status, 403);
    assert.equal(premature.headers.get('content-disposition'), null);
    await db.portalMembership.update({ where: { id: portalMembershipId }, data: { advanceClearedAt: pastGrant } });
    const portalDl = await req(`/api/deliverable-bundles/${bundleId}/download`, portalHeaders);
    assert.equal(portalDl.status, 200);
    assert.equal(sha256(new Uint8Array(await portalDl.arrayBuffer())), bundleSha256);

    const otherPortalDl = await req(`/api/deliverable-bundles/${bundleId}/download`, {
      cookie: `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(otherPortalSecret)}`,
    });
    assert.equal(otherPortalDl.status, 403);

    const releaseRow = await db.auditDeliverableRelease.findUniqueOrThrow({ where: { id: bundleId } });
    const badAck = await req(`/api/ui/portal/bundles/${bundleId}/acknowledge`, portalHeaders, {
      contentSha256: '0'.repeat(64),
      manifestSha256: releaseRow.bundleManifestSha256,
      received: true,
    });
    assert.equal(badAck.status, 409);

    const goodAck = await req(`/api/ui/portal/bundles/${bundleId}/acknowledge`, portalHeaders, {
      contentSha256: bundleSha256,
      manifestSha256: releaseRow.bundleManifestSha256,
      received: true,
    });
    assert.equal(goodAck.status, 200, await goodAck.clone().text());
    const ackPayload = await goodAck.json() as { value: string };
    assert.match(ackPayload.value, /^[0-9a-f-]{36}$/);

    // Idempotent replay with same hashes returns same acknowledgment ID
    const replayAck = await req(`/api/ui/portal/bundles/${bundleId}/acknowledge`, portalHeaders, {
      contentSha256: bundleSha256,
      manifestSha256: releaseRow.bundleManifestSha256,
      received: true,
    });
    assert.equal(replayAck.status, 200);
    assert.equal(((await replayAck.json()) as { value: string }).value, ackPayload.value);

    // Legacy candidates have only append-only audit evidence for their keys.
    const legacyId = randomUUID();
    const checkpointId = randomUUID();
    const legacyKey = 'synthetic-legacy-reference';
    const manifestDigest = rcDetail.manifestDigest;
    await db.auditReleaseCandidate.create({ data: {
      ...scope, id: legacyId, financialPackageId: packageId, targetKind: 'FINANCIAL_PACKAGE',
      targetRevision: 3, revision: 3, status: 'ISSUED', manifestDigest, releaseId: bundleId,
      issuedAt: issuedRelease.issuedAt, createdByUserId: partnerId, preflightReady: true,
    } });
    await db.auditReleaseCheckpoint.create({ data: {
      ...scope, id: checkpointId, candidateId: legacyId, candidateRevision: 1, manifestDigest,
      manifestByteCount: manifestBytes.length, state: 'VERIFIED', authorizedByUserId: partnerId, requestKey: randomUUID(),
    } });
    const replayLegacy = (releaseKey: string) => req(`/api/ui/releases/${legacyId}/issue`, partnerHeaders, { ...issueBody, releaseKey });
    assert.equal((await replayLegacy(legacyKey)).status, 409);
    await db.auditEvent.create({ data: {
      engagementId, actorId: partnerId, action: 'AUDIT_RELEASE_CHECKPOINT_VERIFIED',
      payload: { candidateId: legacyId, checkpointId, manifestDigest, authorizedReleaseKey: legacyKey },
    } });
    assert.equal((await replayLegacy(legacyKey)).status, 409);
    await db.auditEvent.create({ data: {
      engagementId, actorId: partnerId, action: 'AUDIT_RELEASE_CANDIDATE_ISSUED',
      payload: { candidateId: legacyId, releaseId: bundleId, releaseKey: legacyKey },
    } });
    assert.equal((await replayLegacy(legacyKey.toUpperCase())).status, 409);
    const historical = await replayLegacy(legacyKey);
    assert.equal(historical.status, 200);
    assert.equal((await historical.json()).value, bundleId);
    assert.equal(await db.auditDeliverableRelease.count({ where: scope }), 1);

    const client = await checkClientFinalDocuments({ server: await import('@auditsphere/server'), origin, scope, administratorId: adminId,
      first: { loginId: portalUserId, email: 'client@comp.test', headers: portalHeaders },
      elsewhere: { cookie: `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(otherPortalSecret)}` }, bundle: { id: bundleId, sha256: bundleSha256 } });

    // [R23-D08] [M4-08] When the file closes, the client's download ends. Staff can still read the bundle, and nobody can change the file.
    await db.engagement.update({ where: { id: engagementId }, data: { state: 'ARCHIVED_READ_ONLY', version: { increment: 1 } } });
    assert.equal((await req(`/api/deliverable-bundles/${bundleId}/download`, client.headers)).status, 403);
    assert.equal((await req(`/api/ui/portal/bundles/${bundleId}/acknowledge`, client.headers, {
      contentSha256: bundleSha256, manifestSha256: releaseRow.bundleManifestSha256, received: true,
    })).status, 403);
    assert.equal((await req(`/api/deliverable-bundles/${bundleId}/download`, reviewerHeaders)).status, 200);
    await client.closed();
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
}

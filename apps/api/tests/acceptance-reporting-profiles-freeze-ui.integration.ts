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
import { driveWorkprogram } from '../../../tests/integration/workprogram.js';
import { completeModifiedOpinionReview, recordEqrApplicability } from '../../../tests/integration/eqr.js';
import { primaryStatements } from '../../../packages/server/src/modules/reporting/primary-statements.js';
import { layoutLines } from '../../../packages/server/src/modules/reporting/statement-layout.js';
import primaryFixture from '../../../packages/server/tests/fixtures/primary-statements.json' with { type: 'json' };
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

test(
  '[AC-26] [AC-29] [AC-31] [AC-33] modified opinion & non-numeric notes, 2026/2027 reporting profiles & template upgrades, final invoice release gate, and engagement-specific portal upload freeze',
  { timeout: 240_000 },
  async () => {
    const container = await new PostgreSqlContainer('postgres:18.6')
      .withDatabase('auditsphere_reporting_profiles_freeze')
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
        DEV_AUTH_TOKEN: 'reporting-profiles-freeze-token',
        AUTH_PROVIDER: 'development',
      };
      execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
      Object.assign(process.env, env);

      const server = await import('@auditsphere/server');
      const {
        acceptGroupProfile,
        appendDocumentTemplateVersion,
        applyLifecycleCommand,
        approveFirmPostingPolicy,
        approveReportSignature,
        assertPortalUploadAllowed,
        changeDocumentTemplateActivation,
        createDocumentTemplate,
        createGroupProfile,
        createStaffSession,
        db,
        Decimal6,
        decideDocumentTemplateVersion,
        DeliverableBundlesDownloadController,
        issueAuditRelease,
        issueInvoice,
        listDocumentTemplateCatalog,
        materialityInputHash,
        materialityPolicyVersion,
        PORTAL_SESSION_COOKIE,
        previewDocumentTemplate,
        recordAuditOpinion,
        resolveStaffSession,
        StaffSessionGuard,
      } = server;
      disconnect = () => db.$disconnect();

      const firmId = randomUUID();
      const clientId = randomUUID();
      const engagementId = randomUUID();
      const siblingEngagementId = randomUUID();
      const partnerId = randomUUID();
      const reviewerId = randomUUID();
      const billingId = randomUUID();
      const adminId = randomUUID();
      const pastGrant = new Date(Date.now() - 60_000);
      const scope = { firmId, clientId, engagementId };
      const siblingScope = { firmId, clientId, engagementId: siblingEngagementId };

      await db.firm.create({ data: { id: firmId, name: 'Reporting Profiles & Freeze Firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Doha Trading Holdings WLL' } });
      await db.engagement.createMany({
        data: [
          {
            id: engagementId,
            firmId,
            clientId,
            name: 'FY2026 Financial Statement Audit',
            serviceRoute: 'FinancialStatementAudit',
            state: 'PARTNER_APPROVAL',
            version: 1,
            periodStart: new Date('2026-01-01'),
            periodEnd: new Date('2026-12-31'),
            currency: 'QAR',
          },
          {
            id: siblingEngagementId,
            firmId,
            clientId,
            name: 'FY2027 Active PBC & Audit Planning',
            serviceRoute: 'FinancialStatementAudit',
            state: 'PORTAL_ACTIVE_PLANNING',
            version: 1,
            periodStart: new Date('2027-01-01'),
            periodEnd: new Date('2027-12-31'),
            currency: 'QAR',
          },
        ],
      });
      await db.user.createMany({
        data: [
          { id: partnerId, email: 'partner@rep.test', displayName: 'Engagement Partner', role: 'APPROVER' },
          { id: reviewerId, email: 'reviewer@rep.test', displayName: 'Audit Manager', role: 'REVIEWER' },
          { id: billingId, email: 'billing@rep.test', displayName: 'Practice Billing', role: 'BILLING' },
          { id: adminId, email: 'admin@rep.test', displayName: 'Firm Admin', role: 'ADMIN' },
        ],
      });
      await db.membership.createMany({
        data: [
          { userId: partnerId, ...scope, role: 'APPROVER' },
          { userId: reviewerId, ...scope, role: 'REVIEWER' },
          { userId: billingId, ...scope, role: 'BILLING' },
          { userId: partnerId, ...siblingScope, role: 'APPROVER' },
        ],
      });
      await db.roleGrant.createMany({
        data: [
          { userId: partnerId, capability: 'PRACTICE_READ', firmId, grantedBy: adminId, grantedAt: pastGrant, reason: 'session' },
          { userId: partnerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: adminId, grantedAt: pastGrant, reason: 'read' },
          { userId: partnerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: adminId, grantedAt: pastGrant, reason: 'lifecycle' },
          { userId: partnerId, capability: 'MATERIALITY_APPROVE', ...scope, grantedBy: reviewerId, grantedAt: pastGrant, reason: 'materiality' },
          { userId: partnerId, capability: 'DOCUMENT_TEMPLATE_MANAGE', ...scope, grantedBy: adminId, grantedAt: pastGrant, reason: 'templates' },
          { userId: reviewerId, capability: 'PRACTICE_READ', firmId, grantedBy: adminId, grantedAt: pastGrant, reason: 'session' },
          { userId: reviewerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: adminId, grantedAt: pastGrant, reason: 'read' },
          { userId: reviewerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: adminId, grantedAt: pastGrant, reason: 'workprogram' },
          { userId: reviewerId, capability: 'DOCUMENT_TEMPLATE_MANAGE', ...scope, grantedBy: adminId, grantedAt: pastGrant, reason: 'templates' },
          { userId: billingId, capability: 'PRACTICE_MANAGE', firmId, grantedBy: adminId, grantedAt: pastGrant, reason: 'billing' },
          { userId: billingId, capability: 'PRACTICE_POST', firmId, grantedBy: adminId, grantedAt: pastGrant, reason: 'post' },
        ],
      });

      const partnerAssignmentId = randomUUID();
      await db.practiceStaffGradeAssignment.create({
        data: { firmId, userId: partnerId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: adminId },
      });
      await db.engagementStaffAssignment.create({
        data: {
          id: partnerAssignmentId,
          ...scope,
          userId: partnerId,
          membershipRole: 'APPROVER',
          staffingLevel: 'ENGAGEMENT_PARTNER',
          assignedByUserId: reviewerId,
          assignedAt: pastGrant,
        },
      });

      // Seed current accepted TB + balance publication + independently approved materiality + workprogram
      const tbDoc = await db.document.create({
        data: { engagementId, key: 'ac26/tb.csv', sha256: 'a'.repeat(64), filename: 'fy2026-tb.csv' },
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
      await driveWorkprogram(server, {
        engagementId,
        preparerId: reviewerId,
        reviewerId: partnerId,
        through: 'POST_SIGNING_BEFORE_RELEASE',
      });

      // ────────────────────────────────────────────────────────────────────────
      // [AC-26] Complete primary statements cross-cast + modified QUALIFIED opinion
      // with non-numeric basis stored without fabricating fictitious FSLI rows.
      // ────────────────────────────────────────────────────────────────────────
      const computed = primaryStatements(
        layoutLines.parse(primaryFixture.layout),
        {
          balances: primaryFixture.current,
          notes: primaryFixture.notes,
          currency: 'QAR',
        },
        {
          balances: primaryFixture.prior,
          notes: [],
          currency: 'QAR',
        },
      );
      assert.equal(computed.statements.length, 2);
      assert.equal(computed.statements[0]?.code, 'FINANCIAL_POSITION');
      assert.equal(computed.statements[1]?.code, 'PROFIT_OR_LOSS');
      assert.deepEqual(computed.statements, primaryFixture.statements);
      assert.ok(computed.notes.length > 0, 'Non-numeric and amount notes are constructed');
      assert.equal(computed.checks.find((c) => c.code === 'ACCOUNTING_EQUATION')?.passed, true);
      assert.equal(computed.checks.find((c) => c.code === 'NOTE_CROSS_CAST')?.passed, true);
      assert.equal(computed.checks.find((c) => c.code === 'DISPLAY_FOOTING')?.passed, true);
      assert.equal(
        computed.checks.find((c) => c.code === 'NOTE_CONTENT')?.passed,
        false,
        'Unreviewed disclosure notes remain flagged until applicability policy and independent review are bound',
      );

      // Non-partner (REVIEWER) is refused from recording an audit opinion
      await assert.rejects(
        recordAuditOpinion(reviewerId, engagementId, {
          opinionType: 'QUALIFIED',
          basisOfOpinion: 'Attempt by non-partner reviewer must be refused.',
        }),
        /APPROVER|PARTNER|Authorization|denied|Forbidden/i,
      );

      const pubRowsBefore = (await db.balancePublication.findUniqueOrThrow({ where: { id: publication.id }, select: { rowCount: true, rows: { select: { id: true } } } })).rows.length;
      const adjustmentsBefore = await db.adjustmentJournal.count({ where: { engagementId } });

      const qualifiedBasis =
        'Except for the possible effects of the limitation of scope over physical inventory count observation at the Doha warehouse, the financial statements present fairly in all material respects.';
      const opinion = await recordAuditOpinion(partnerId, engagementId, {
        opinionType: 'QUALIFIED',
        basisOfOpinion: qualifiedBasis,
      });
      assert.equal(opinion.opinionType, 'QUALIFIED');
      assert.match(opinion.reportDigest, /^[a-f0-9]{64}$/);
      // R23-D09: a modified opinion makes the quality review mandatory, so it cannot be waived and must finish before signing.
      await assert.rejects(recordEqrApplicability(server, { engagementId, partnerId }), /modified/);
      await completeModifiedOpinionReview(server, { engagementId, partnerId });
      const storedOpinion = await db.auditOpinionRecord.findUniqueOrThrow({ where: { id: opinion.id } });
      assert.equal(storedOpinion.basisOfOpinion, qualifiedBasis);
      // Zero fictitious FSLI/balance or adjustment rows created for the non-numeric qualification matter
      assert.equal(
        (await db.balancePublication.findUniqueOrThrow({ where: { id: publication.id }, select: { rows: { select: { id: true } } } })).rows.length,
        pubRowsBefore,
      );
      assert.equal(await db.adjustmentJournal.count({ where: { engagementId } }), adjustmentsBefore);

      // ────────────────────────────────────────────────────────────────────────
      // [AC-29] Distinct approved 2026 & 2027 reporting profiles + versioned
      // document template upgrade preserving v1 history and blocking disallowed variables.
      // ────────────────────────────────────────────────────────────────────────
      const group = await db.consolidationGroup.create({
        data: { firmId, code: 'DOHAGRP', name: 'Doha Reporting Group', createdByUserId: reviewerId },
      });
      await db.consolidationGrant.createMany({
        data: [
          { firmId, groupId: group.id, userId: reviewerId, role: 'MANAGE', grantedByUserId: adminId },
          { firmId, groupId: group.id, userId: partnerId, role: 'MANAGE', grantedByUserId: adminId },
        ],
      });
      const reviewerSession = await createStaffSession(reviewerId);
      const partnerSession = await createStaffSession(partnerId);
      const reviewerActor = await resolveStaffSession(reviewerSession.sessionToken);
      const partnerActor = await resolveStaffSession(partnerSession.sessionToken);
      assert.ok(reviewerActor && partnerActor);

      const profile2026Id = await createGroupProfile(reviewerActor, {
        groupId: group.id,
        method: 'FULLY_OWNED_SAME_CURRENCY',
        currency: 'QAR',
        framework: 'IFRS',
        edition: '2026',
        periodRule: 'ANNUAL_CALENDAR',
        accountingMethod: 'STATUTORY',
        reviewHierarchy: 'PARTNER',
        templateFamily: 'QATAR_IFRS_2026',
      });
      const profile2027Id = await createGroupProfile(reviewerActor, {
        groupId: group.id,
        method: 'FULLY_OWNED_SAME_CURRENCY',
        currency: 'QAR',
        framework: 'IFRS',
        edition: '2027',
        periodRule: 'ANNUAL_CALENDAR',
        accountingMethod: 'STATUTORY',
        reviewHierarchy: 'PARTNER',
        templateFamily: 'QATAR_IFRS_2027',
      });
      // Unsupported method/currency combination is refused
      await assert.rejects(
        createGroupProfile(reviewerActor, {
          groupId: group.id,
          method: 'UNSUPPORTED_CONSOLIDATION_METHOD',
          currency: 'QAR',
          framework: 'IFRS',
          edition: '2027',
          periodRule: 'ANNUAL_CALENDAR',
          accountingMethod: 'STATUTORY',
          reviewHierarchy: 'PARTNER',
          templateFamily: 'QATAR_IFRS_2027',
        }),
      );
      // Preparer cannot self-approve a reporting profile
      await assert.rejects(
        acceptGroupProfile(reviewerActor, {
          profileId: profile2026Id,
          stage: 'METHOD_OWNER_APPROVAL',
          evidence: 'Self approval must fail',
        }),
      );
      await acceptGroupProfile(partnerActor, {
        profileId: profile2026Id,
        stage: 'METHOD_OWNER_APPROVAL',
        evidence: 'Approved 2026 IFRS reporting profile',
      });
      await acceptGroupProfile(partnerActor, {
        profileId: profile2027Id,
        stage: 'METHOD_OWNER_APPROVAL',
        evidence: 'Approved 2027 IFRS reporting profile (IFRS 18 edition)',
      });
      const storedProfiles = await db.groupProfile.findMany({
        where: { id: { in: [profile2026Id, profile2027Id] } },
        include: { acceptances: true },
      });
      assert.equal(storedProfiles.length, 2);
      assert.ok(storedProfiles.every((p) => p.acceptances.some((a) => a.stage === 'METHOD_OWNER_APPROVAL')));

      // Document template v1 -> approve & activate -> preview -> upgrade to v2 -> v1 remains immutable
      // Non-approver reviewer cannot create document templates; disallowed variable placeholder refused
      await assert.rejects(
        createDocumentTemplate(reviewerId, engagementId, {
          kind: 'D1_AUDITOR_REPORT',
          engagementType: 'EXTERNAL_STATUTORY_AUDIT',
          name: 'Unauthorized Reviewer Template',
          blocks: [{ id: 'b1', kind: 'PARAGRAPH', text: 'Client {{clientLegalName}}' }],
          allowedVariables: ['clientLegalName'],
        }),
        /DOCUMENT_TEMPLATE_MANAGE/i,
      );
      await assert.rejects(
        createDocumentTemplate(partnerId, engagementId, {
          kind: 'D1_AUDITOR_REPORT',
          engagementType: 'EXTERNAL_STATUTORY_AUDIT',
          name: 'Invalid Variable Template',
          blocks: [{ id: 'b1', kind: 'PARAGRAPH', text: 'Client {{nonExistentSecretVar}}' }],
          allowedVariables: ['clientLegalName'],
        }),
      );

      const tplV1 = await createDocumentTemplate(partnerId, engagementId, {
        kind: 'D1_AUDITOR_REPORT',
        engagementType: 'EXTERNAL_STATUTORY_AUDIT',
        name: 'IFRS Auditor Report Template',
        blocks: [
          { id: 't1', kind: 'TITLE', text: 'Independent Auditor Report (2026 Edition)' },
          { id: 'p1', kind: 'PARAGRAPH', text: 'Client: {{clientLegalName}} — Opinion: {{opinion}}' },
        ],
        allowedVariables: ['clientLegalName', 'opinion'],
      });
      await decideDocumentTemplateVersion(partnerId, engagementId, tplV1.id, tplV1.versionId, {
        expectedVersion: 1,
        action: 'APPROVED',
        reason: 'Approved 2026 edition template',
      });
      await changeDocumentTemplateActivation(partnerId, engagementId, tplV1.id, {
        versionId: tplV1.versionId,
        expectedVersion: 2,
        reason: 'Activate 2026 edition template',
      });
      const previewV1 = await previewDocumentTemplate(partnerId, engagementId, tplV1.id, tplV1.versionId, {
        data: { clientLegalName: 'Doha Trading Holdings WLL', opinion: 'Qualified' },
      });
      assert.ok(JSON.stringify(previewV1.blocks).includes('2026 Edition'));

      const tplV2 = await appendDocumentTemplateVersion(partnerId, engagementId, tplV1.id, {
        expectedVersion: 3,
        blocks: [
          { id: 't1', kind: 'TITLE', text: 'Independent Auditor Report (2027 Edition)' },
          { id: 'p1', kind: 'PARAGRAPH', text: 'Client: {{clientLegalName}} — Opinion: {{opinion}}' },
        ],
        allowedVariables: ['clientLegalName', 'opinion'],
      });
      await decideDocumentTemplateVersion(partnerId, engagementId, tplV1.id, tplV2.versionId, {
        expectedVersion: 4,
        action: 'APPROVED',
        reason: 'Approved 2027 edition template',
      });
      await changeDocumentTemplateActivation(partnerId, engagementId, tplV1.id, {
        versionId: tplV2.versionId,
        expectedVersion: 5,
        reason: 'Upgrade active template to 2027 edition',
      });

      const catalog = await listDocumentTemplateCatalog(partnerId, engagementId);
      const entry = catalog.templates.find((t) => t.id === tplV1.id);
      assert.ok(entry);
      assert.equal(entry.activeVersionId, tplV2.versionId);
      const historicalV1 = entry.versions.find((v) => v.id === tplV1.versionId);
      assert.ok(historicalV1);
      assert.equal(historicalV1.contentSha256, tplV1.contentSha256, 'Upgrading template must leave historical v1 digest unchanged');
      const previewV1AfterUpgrade = await previewDocumentTemplate(partnerId, engagementId, tplV1.id, tplV1.versionId, {
        data: { clientLegalName: 'Doha Trading Holdings WLL', opinion: 'Qualified' },
      });
      assert.deepEqual(previewV1AfterUpgrade.blocks, previewV1.blocks);

      // ────────────────────────────────────────────────────────────────────────
      // [AC-31] & [AC-33] Sign report, verify missing FINAL_50 blocks release,
      // test idempotent FINAL_50 issuance, then release FY2026 engagement and
      // prove FY2026 portal uploads freeze while FY2026 bundle download & FY2027
      // sibling portal uploads remain open.
      // ────────────────────────────────────────────────────────────────────────
      const sigPng = png(220, 64);
      const sealPng = png(120, 120, 0x33);
      await db.signatureSpecimen.create({
        data: {
          id: randomUUID(),
          firmId,
          userId: partnerId,
          pngContent: new Uint8Array(sigPng),
          sha256: sha256(sigPng),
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
          pngContent: new Uint8Array(sealPng),
          sha256: sha256(sealPng),
          registeredByUserId: partnerId,
          registeredAt: pastGrant,
        },
      });

      const signatureApproval = await approveReportSignature(partnerId, engagementId, {
        opinionRecordId: opinion.id,
        expectedReportSha256: opinion.reportDigest,
        requestKey: randomUUID(),
      });
      await applyLifecycleCommand(engagementId, partnerId, {
        command: 'AUTHORIZE_FINAL_REPORT',
        expectedVersion: 1,
        idempotencyKey: randomUUID(),
      });

      // Seed portal user with TWO memberships: FY2026 (to be released) and FY2027 (sibling active period)
      const portalUserId = randomUUID();
      const portalMembership1Id = randomUUID();
      const portalMembership2Id = randomUUID();
      const portalSessionToken = 'portal-freeze-session-' + randomUUID();
      const portalSessionId = randomUUID();
      const oldPortalSessionId = randomUUID();
      const firstSignInId = randomUUID();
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
          data: { id: portalUserId, email: 'cfo@dohatrading.test', passwordHash: 'synthetic-hash', mustChangePassword: false, active: true },
        });
        await tx.portalMembership.createMany({
          data: [
            { id: portalMembership1Id, portalUserId, ...scope, version: 1, advanceClearedAt: pastGrant },
            { id: portalMembership2Id, portalUserId, ...siblingScope, version: 1, advanceClearedAt: pastGrant },
          ],
        });
        await tx.portalSession.createMany({
          data: [
            {
              id: oldPortalSessionId,
              portalUserId,
              tokenHash: sha256('old-portal-tok'),
              csrfHash: sha256('old-csrf'),
              mustChangePassword: true,
              revokedAt: new Date(),
              expiresAt: new Date(Date.now() + 3_600_000),
            },
            {
              id: portalSessionId,
              portalUserId,
              tokenHash: sha256(portalSessionToken),
              csrfHash: sha256('portal-csrf'),
              mustChangePassword: false,
              expiresAt: new Date(Date.now() + 3_600_000),
            },
          ],
        });
        await tx.nativePortalPasswordRotation.create({
          data: { portalUserId, oldSessionId: oldPortalSessionId, newSessionId: portalSessionId },
        });
        await tx.portalFirstSignInReceipt.create({
          data: { id: firstSignInId, ...scope, portalUserId, membershipId: portalMembership1Id, termsVersion: 'v1' },
        });
        await tx.nativePortalTermsConsent.create({
          data: { receiptId: firstSignInId, portalUserId, portalSessionId, membershipVersion: 1, termsDigest: '1'.repeat(64) },
        });
      });

      // Before release, BOTH engagements allow portal uploads
      await assertPortalUploadAllowed(portalUserId, engagementId);
      await assertPortalUploadAllowed(portalUserId, siblingEngagementId);

      // Seed accepted commercial proposal, EL, practice accounts/period, ADVANCE_50 invoice, and verified LOR —
      // deliberately omitting FINAL_50 invoice first to prove [AC-31]!
      const proposalId = randomUUID();
      const proposalTokenId = randomUUID();
      const presentedSnapshot = {
        revision: 1,
        service: 'FinancialStatementAudit',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        totalAmount: '40000.00',
        currency: 'QAR',
      };
      const termsDigest = sha256(JSON.stringify(presentedSnapshot));
      await db.commercialProposal.create({
        data: {
          id: proposalId,
          ...scope,
          service: 'FinancialStatementAudit',
          periodStart: new Date('2026-01-01'),
          periodEnd: new Date('2026-12-31'),
          totalAmount: '40000.00',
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
          portalMembershipId: portalMembership1Id,
          tokenHash: sha256('proposal-tok-ac31'),
          purpose: 'PROPOSAL_ACCEPTANCE',
          expiresAt: new Date(Date.now() + 86_400_000),
          consumedAt: pastGrant,
          proposalId,
          proposalRevision: 1,
          termsDigest,
        },
      });
      await db.engagementLetterRecord.create({
        data: {
          ...scope,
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
        policyVersion: 'TEST-AC31-V1',
        revenueTreatment: 'DEFERRED_UNTIL_RELEASE',
        taxTreatment: 'NO_TAX',
        idempotencyKey: randomUUID(),
      });
      await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'ADVANCE_50', dueOn: '2026-12-31' });

      // Seed verified LOR chain
      await db.clientAcceptanceDecision.create({
        data: {
          id: acceptanceDecisionId,
          ...scope,
          decision: 'Accepted',
          serviceRoute: 'FinancialStatementAudit',
          generation: BigInt(1),
          path: 'NEW_CLIENT',
          rationale: 'Synthetic acceptance for AC-31/AC-33 test',
          evaluationTemplateVersion: 'CE-1.1',
          evaluationSnapshotDigest: 'c'.repeat(64),
          decidedByUserId: partnerId,
          decidedAt: pastGrant,
        },
      });
      await db.engagementActivation.create({
        data: {
          id: activationId,
          ...scope,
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
      const templateText = 'Management representation letter template for FY2026 Doha Trading Holdings audit engagement verification.';
      const templateSha256 = sha256(templateText);
      const draftContent = Buffer.alloc(240, 0x41);
      const draftSha256 = sha256(draftContent);
      const scanPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nSigned by CFO\n%%EOF\n', 'utf8');
      const scanSha256 = sha256(scanPdf);
      await db.nativeRepresentationPolicy.create({
        data: {
          id: repPolicyId,
          ...scope,
          activationId,
          templateText,
          templateSha256,
          templateVersion: 'LOCAL-REPRESENTATION-V1',
          approvalReference: 'REP-POLICY-AC31',
          approvalEvidenceSha256: '2'.repeat(64),
          authoredByUserId: reviewerId,
          approvedByUserId: partnerId,
          validFrom: new Date(Date.now() - 3_600_000),
          validUntil: new Date(Date.now() + 86_400_000),
        },
      });
      await db.nativeRepresentationMandate.create({
        data: {
          id: mandateId,
          ...scope,
          policyId: repPolicyId,
          membershipId: portalMembership1Id,
          membershipVersion: 1,
          portalUserId,
          termsReceiptId: firstSignInId,
          termsDigest: '1'.repeat(64),
          authorityReference: 'BOARD-MANDATE-AC31',
          authorityEvidenceSha256: '3'.repeat(64),
          approvedByUserId: partnerId,
          validFrom: new Date(Date.now() - 3_600_000),
          validUntil: new Date(Date.now() + 86_400_000),
        },
      });
      await db.nativeRepresentationDraft.create({
        data: {
          id: draftId,
          ...scope,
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
          ...scope,
          draftId,
          mandateId,
          membershipId: portalMembership1Id,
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
          ...scope,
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
          evidenceReference: 'CERT-REF-AC31',
          reason: 'Verified active partner qualification',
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
          ...scope,
          representationPolicyId: repPolicyId,
          mandateId,
          assignmentId: partnerAssignmentId,
          assignmentReceiptId: staffChangeId,
          certificationId: certId,
          certificationReviewId: certReviewId,
          certificationSourceDigest: 'a'.repeat(64),
          authorizedSignatory: 'CFO Doha Trading',
          signatoryAuthorityDigest: '3'.repeat(64),
          approvedByUserId: partnerId,
          validFrom: new Date(Date.now() - 3_600_000),
          validUntil: new Date(Date.now() + 86_400_000),
        },
      });
      await db.nativeRepresentationScan.create({
        data: {
          id: scanId,
          ...scope,
          policyId: scanPolicyId,
          deliverableId: draftId,
          reviewId: disclosureId,
          acknowledgementId: ackId,
          mandateId,
          membershipId: portalMembership1Id,
          membershipVersion: 1,
          consentReceiptId: firstSignInId,
          actorPortalUserId: portalUserId,
          actorPortalSessionId: portalSessionId,
          letterSha256: draftSha256,
          sourceDigest: '4'.repeat(64),
          scanSha256,
          signatory: 'CFO Doha Trading',
          content: scanPdf,
          uploadedAt: pastGrant,
        },
      });
      await db.nativeRepresentationScanVerification.create({
        data: {
          id: scanVerificationId,
          ...scope,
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
          reason: 'Partner verified signed LOR scan',
          reviewed: true,
          verifiedAt: new Date(),
          receipt: { verificationId: scanVerificationId, scanSha256 },
        },
      });

      // [AC-31] Without FINAL_50 invoice, release bundle is BLOCKED
      await assert.rejects(
        issueAuditRelease(partnerId, engagementId, {
          signatureApprovalId: signatureApproval.id,
          expectedSignedReportSha256: signatureApproval.signedReportSha256,
          requestKey: randomUUID(),
        }),
        /FINAL_INVOICE_MISSING/,
      );

      // [AC-31] Idempotent balance invoice issuance creates exactly ONE FINAL_50 invoice
      const finalKey = randomUUID();
      const inv1 = (await issueInvoice(billingId, engagementId, {
        idempotencyKey: finalKey,
        kind: 'FINAL_50',
        dueOn: '2027-01-15',
      })) as { id: string };
      const inv2 = (await issueInvoice(billingId, engagementId, {
        idempotencyKey: finalKey,
        kind: 'FINAL_50',
        dueOn: '2027-01-15',
      })) as { id: string };
      assert.equal(inv1.id, inv2.id);
      assert.equal(await db.engagementInvoice.count({ where: { engagementId, kind: 'FINAL_50' } }), 1);

      // Issue release bundle & transition FY2026 engagement to COMPLIANCE_COUNTDOWN
      const release = await issueAuditRelease(partnerId, engagementId, {
        signatureApprovalId: signatureApproval.id,
        expectedSignedReportSha256: signatureApproval.signedReportSha256,
        requestKey: randomUUID(),
      });
      // The immutable release freezes this engagement immediately, even before countdown.
      await assert.rejects(assertPortalUploadAllowed(portalUserId, engagementId), /Portal uploads are not available/i);
      await assertPortalUploadAllowed(portalUserId, siblingEngagementId);
      await applyLifecycleCommand(engagementId, partnerId, {
        command: 'RELEASE_FINAL_PACKAGE',
        expectedVersion: 2,
        idempotencyKey: randomUUID(),
      });

      // [AC-33] Released engagement freezes portal uploads, while sibling engagement stays open!
      await assert.rejects(
        assertPortalUploadAllowed(portalUserId, engagementId),
        /Portal uploads are not available/i,
      );
      await assertPortalUploadAllowed(portalUserId, siblingEngagementId);

      // [AC-33] Permitted portal download of the released final bundle still succeeds over HTTP!
      @Module({
        controllers: [DeliverableBundlesDownloadController],
        providers: [StaffSessionGuard],
      })
      class BundleDownloadModule {}
      app = await NestFactory.create<NestFastifyApplication>(BundleDownloadModule, createFastifyAdapter(), { logger: false });
      await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
      await app.listen(0, '127.0.0.1');
      const addr = app.getHttpServer().address();
      assert.ok(addr && typeof addr === 'object');
      const origin = `http://127.0.0.1:${addr.port}`;

      const dlRes = await fetch(`${origin}/api/deliverable-bundles/${release.id}/download`, {
        headers: { cookie: `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(portalSessionToken)}` },
      });
      assert.equal(dlRes.status, 200, await dlRes.clone().text());
      assert.equal(dlRes.headers.get('content-type'), 'application/zip');
      const zipBytes = new Uint8Array(await dlRes.arrayBuffer());
      assert.equal(zipBytes[0], 0x50); // 'P'
      assert.equal(zipBytes[1], 0x4b); // 'K'
    } finally {
      await app?.close();
      await disconnect?.();
      await container.stop();
    }
  },
);

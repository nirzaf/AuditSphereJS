import { test } from 'node:test';
import { settingRevision } from './factories/firm-settings.js';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const firmId = 'a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a7a7';
const clientId = 'b8b8b8b8-b8b8-48b8-88b8-b8b8b8b8b8b8';
const engagementId = 'c9c9c9c9-c9c9-49c9-89c9-c9c9c9c9c9c9';
const documentId = 'd1d1d1d1-d1d1-41d1-81d1-d1d1d1d1d1d1';
const preparerId = 'e2e2e2e2-e2e2-42e2-82e2-e2e2e2e2e2e2';
const partnerId = 'f3f3f3f3-f3f3-43f3-83f3-f3f3f3f3f3f3';

test('[AC-08] materiality assessments bind a published version, enforce segregation of duties and go stale', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_materiality').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri });
    const { db, createTaxonomyVersion, approveTaxonomyVersion, approveImportMapping, publishBalances, supersede, roundMaterialityAssessment, calculateMaterialityAssessment, approveMaterialityAssessment, latestMaterialityAssessment, listMaterialityAssessments,
      createWorkflowTemplateDraft, reviewWorkflowTemplate, publishWorkflowTemplate, workflowTemplateDraftInput, previewEngagementWorkflowPlan } = await import('@auditsphere/server');
    try {
      await db.firm.create({ data: { id: firmId, name: 'Materiality firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Materiality client' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Materiality engagement', state: 'FIELDWORK_EXECUTION', serviceRoute: 'FinancialStatementAudit' } });
      await db.user.createMany({ data: [{ id: preparerId, email: 'approver-calculator@example.test', role: 'APPROVER' }, { id: partnerId, email: 'independent-partner@example.test', role: 'APPROVER' }] });
      await db.membership.createMany({ data: [
        { userId: preparerId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: partnerId, firmId, clientId, engagementId, role: 'APPROVER' },
      ] });
      for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'FIELDWORK_FINALIZE', 'TB_PUBLISH', 'MAPPING_APPROVE', 'TAXONOMY_MANAGE', 'MATERIALITY_MANAGE', 'MATERIALITY_APPROVE'] as const) {
        await db.roleGrant.create({ data: { userId: preparerId, capability, firmId, clientId, engagementId, grantedBy: preparerId } });
      }
      for (const capability of ['ENGAGEMENT_READ', 'MATERIALITY_APPROVE'] as const) {
        await db.roleGrant.create({ data: { userId: partnerId, capability, firmId, clientId, engagementId, grantedBy: partnerId } });
      }
      const preparer = { userId: preparerId, firmId }, partner = { userId: partnerId, firmId };
      await db.roleGrant.createMany({ data: [preparerId, partnerId].map(userId => ({
        userId, capability: 'ENGAGEMENT_READ', firmId, grantedBy: partnerId,
      })) });
      const previewRevisionId = await createWorkflowTemplateDraft(preparer, workflowTemplateDraftInput({
        name: 'Audit planning', serviceRoute: 'FinancialStatementAudit', steps: [{
          stableKey: 'verify-materiality', phase: 'AUDIT_PLANNING', title: 'Verify current materiality', sortOrder: 1,
          evidenceRequirements: [{ requirementKey: 'approved-thresholds', kind: 'CURRENT_MATERIALITY_APPROVED' }],
        }],
      }));
      const revision = await db.workflowTemplateRevision.findFirstOrThrow({ where: { firmId, id: previewRevisionId } });
      await reviewWorkflowTemplate(partner, revision.templateId, previewRevisionId, 1, 'Review the approved thresholds requirement.');
      await publishWorkflowTemplate(partner, revision.templateId, previewRevisionId, 2, 'Publish the current materiality requirement.');
      const previewMateriality = async () => {
        const preview = await previewEngagementWorkflowPlan(partner, engagementId, { templateRevisionId: previewRevisionId });
        assert.equal(preview.canExecute, false);
        return { evidence: preview.steps[0].evidenceRequirements![0], digest: preview.previewDigest };
      };
      await db.document.create({ data: { id: documentId, engagementId, key: 'materiality/dataset.csv', sha256: 'e'.repeat(64), filename: 'dataset.csv' } });

      const taxonomy = await createTaxonomyVersion(preparerId, engagementId, { name: 'STE-STATUTORY', lines: [
        { code: 'Revenue', label: 'Revenue', statementSection: 'INCOME', sortOrder: 1 },
        { code: 'Operating expenses', label: 'Operating expenses', statementSection: 'EXPENSE', sortOrder: 2 },
        { code: 'Corporate tax', label: 'Corporate tax', statementSection: 'EXPENSE', sortOrder: 3 },
        { code: 'Cash and equivalents', label: 'Cash and equivalents', statementSection: 'ASSETS', sortOrder: 4 },
        { code: 'Trade payables', label: 'Trade payables', statementSection: 'LIABILITIES', sortOrder: 5 },
      ] }) as { id: string; version: number };
      await approveTaxonomyVersion(preparerId, engagementId, taxonomy.id, { expectedVersion: taxonomy.version });

      const importIdFor = (sequence: number) => `20000000-0000-4000-8000-0000000000${String(sequence).padStart(2, '0')}`;
      const makePublished = async (sequence: number, revenue: string, expenses: string, cash: string, payables: string, taxFsli = 'Corporate tax') => {
        const importId = importIdFor(sequence);
        await db.tbImport.create({ data: { id: importId, firmId, clientId, engagementId, documentId, sha256: String(sequence + 4).repeat(64).slice(0, 64), status: 'MAPPING_REQUIRED' } });
        await db.tbRow.createMany({ data: [
          { importId, position: 0, code: '4000', name: 'Revenue', fsli: 'Revenue', current: revenue, prior: '0.000000' },
          { importId, position: 1, code: '5000', name: 'Operating expenses', fsli: 'Operating expenses', current: expenses, prior: '0.000000' },
          { importId, position: 2, code: '5100', name: 'Corporate tax', fsli: taxFsli, current: '50000.000000', prior: '0.000000' },
          { importId, position: 3, code: '1000', name: 'Cash', fsli: 'Cash and equivalents', current: cash, prior: '0.000000' },
          { importId, position: 4, code: '2000', name: 'Payables', fsli: 'Trade payables', current: payables, prior: '0.000000' },
        ] });
        const batch = await db.tbImport.findUniqueOrThrow({ where: { id: importId } });
        await approveImportMapping(preparerId, engagementId, importId, { expectedVersion: batch.version, idempotencyKey: randomUUID() });
        // D18: one active finalized version; the earlier version is superseded explicitly before the next one is finalized.
        if (sequence > 1) await supersede(engagementId, importIdFor(sequence - 1), preparerId, { expectedVersion: 2, reason: 'Superseded by the next accepted trial balance (DN-06)' });
        await db.tbImport.update({ where: { id: importId }, data: { status: 'FINALIZED', version: 2 } });
        const publication = await publishBalances(engagementId, preparerId, { importId, expectedVersion: 2, idempotencyKey: randomUUID() }) as { publicationId: string; sequence: number };
        return publication;
      };

      // No published version means no materiality.
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }), /Publish an accepted balance version/);

      const first = await makePublished(1, '-2000000.000000', '1450000.000000', '1000000.000000', '-500000.000000');
      assert.equal(first.sequence, 1);

      // Materiality lineage cannot cross to a publication in another engagement or a taxonomy from another firm.
      const otherEngagementId = randomUUID();
      const otherDocumentId = randomUUID();
      await db.engagement.create({ data: { id: otherEngagementId, firmId, clientId, name: 'Other materiality engagement', state: 'FIELDWORK_EXECUTION' } });
      await db.document.create({ data: { id: otherDocumentId, engagementId: otherEngagementId, key: `materiality/${otherDocumentId}.csv`, sha256: '8'.repeat(64), filename: 'other.csv' } });
      const otherImportId = randomUUID();
      await db.tbImport.create({ data: { id: otherImportId, firmId, clientId, engagementId: otherEngagementId, documentId: otherDocumentId, sha256: 'f'.repeat(64), status: 'FINALIZED' } });
      const otherPublication = await db.balancePublication.create({ data: { firmId, clientId, engagementId: otherEngagementId, importId: otherImportId, sequence: 1, currency: 'QAR', rowCount: 1, digest: 'a'.repeat(64), publishedBy: preparerId } });
      const otherFirmId = randomUUID();
      await db.firm.create({ data: { id: otherFirmId, name: 'Other taxonomy firm' } });
      const otherTaxonomy = await db.taxonomyVersion.create({ data: { firmId: otherFirmId, name: 'OTHER', version: 1, createdBy: preparerId } });
      const invalidLineageInsert = (publicationId: string, taxonomyVersionId: string) => db.$executeRaw`INSERT INTO "MaterialityAssessment" (id,"firmId","clientId","engagementId","publicationId","taxonomyVersionId","benchmarkKind","sourceLineCount",currency,"benchmarkAmount","planningMateriality","tolerableError","sadThreshold","ratePercent","performancePercent","trivialPercent","policyVersion","inputHash","calculatedBy") VALUES (gen_random_uuid(), ${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${publicationId}::uuid, ${taxonomyVersionId}::uuid, 'REVENUE', 1, 'QAR', 1, 1, 1, 1, 1, 75, 5, 'test-v1', ${'b'.repeat(64)}, ${preparerId}::uuid)`;
      await assert.rejects(invalidLineageInsert(otherPublication.id, taxonomy.id), /MaterialityAssessment_publication_scope_fkey/);
      await assert.rejects(invalidLineageInsert(first.publicationId, otherTaxonomy.id), /MaterialityAssessment_taxonomy_scope_fkey/);

      const calculated = await calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }) as { assessmentId: string; planningMateriality: string; tolerableError: string; sadThreshold: string; benchmarkAmount: string; inputHash: string };
      assert.equal(calculated.benchmarkAmount, '2000000.000000');
      assert.equal(calculated.planningMateriality, '20000.000000');
      assert.equal(calculated.tolerableError, '15000.000000');
      assert.equal(calculated.sadThreshold, '1000.000000');
      assert.match(calculated.inputHash, /^[0-9a-f]{64}$/);
      const draftPreview = await previewMateriality();
      assert.equal(draftPreview.evidence.sourceId, calculated.assessmentId);
      assert.equal(draftPreview.evidence.sourceState, 'DRAFT');
      assert.equal(draftPreview.evidence.satisfied, false);

      // A user without the capability cannot calculate.
      await assert.rejects(calculateMaterialityAssessment(partnerId, engagementId, { benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }), /not granted/i);
      // Out-of-policy rates are rejected.
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'REVENUE', ratePercent: '5', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }), /must be between/);
      // The calculator cannot approve their own assessment.
      await assert.rejects(approveMaterialityAssessment(preparerId, engagementId, calculated.assessmentId, { idempotencyKey: randomUUID() }), /cannot approve their own/);

      // A newer accepted balance version makes the pending assessment stale.
      const second = await makePublished(2, '-3000000.000000', '2000000.000000', '1200000.000000', '-250000.000000');
      assert.equal(second.sequence, 2);
      assert.equal((await latestMaterialityAssessment(engagementId)).stale, true);
      const stalePreview = await previewMateriality();
      assert.equal(stalePreview.evidence.sourceState, 'STALE');
      assert.equal(stalePreview.evidence.satisfied, false);
      assert.notEqual(stalePreview.digest, draftPreview.digest);
      await assert.rejects(approveMaterialityAssessment(partnerId, engagementId, calculated.assessmentId, { idempotencyKey: randomUUID() }), /newer accepted balance version/);

      const recalculated = await calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }) as { assessmentId: string; planningMateriality: string };
      assert.equal(recalculated.planningMateriality, '30000.000000');
      // A future grant plus a currently valid grant in a sibling engagement cannot be combined.
      const pendingPartner = randomUUID();
      await db.user.create({ data: { id: pendingPartner, email: 'pending-partner@example.test', role: 'APPROVER' } });
      await db.membership.create({ data: { userId: pendingPartner, firmId, clientId, engagementId, role: 'APPROVER' } });
      const permission = { userId: pendingPartner, capability: 'MATERIALITY_APPROVE', firmId, clientId, grantedBy: partnerId };
      await db.roleGrant.createMany({ data: [
        { ...permission, engagementId, grantedAt: new Date(Date.now() + 86_400_000) },
        { ...permission, engagementId: otherEngagementId },
      ] });
      const refusedKey = randomUUID();
      await assert.rejects(approveMaterialityAssessment(pendingPartner, engagementId, recalculated.assessmentId,
        { idempotencyKey: refusedKey }), /not valid at the decision time|not granted/i);
      assert.equal(await db.commandReceipt.count({ where: { key: refusedKey } }), 0);
      const approved = await approveMaterialityAssessment(partnerId, engagementId, recalculated.assessmentId, { idempotencyKey: randomUUID() }) as { status: string };
      assert.equal(approved.status, 'APPROVED');
      // Stricter rules of the firm bind new calculations. The approved one keeps the rules of its day.
      const { planningBasis } = await import('../packages/server/dist/modules/governance/planning-basis.js');
      const ready = () => db.$transaction(async tx => (await planningBasis(tx, engagementId)).ready);
      const readyBefore = await ready();
      await db.firmSettingRevision.create({ data: settingRevision(firmId, 'MATERIALITY', 1, partnerId, { performanceMax: '70' }) });
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }),
        /Performance materiality must be 50.000000%–70.000000%/);
      assert.deepEqual([readyBefore, await ready()], [true, true]);
      // The engagement can have its own value, within the requirements.
      const own = settingRevision(firmId, 'MATERIALITY', 1, partnerId, { performanceMax: '75' }, `ENGAGEMENT:${engagementId}`);
      await db.firmSettingRevision.create({ data: own });
      const { materialityRangesAt } = await import('../packages/server/dist/modules/governance/audit-rules.js');
      const highest = async (at: Date) => (await materialityRangesAt(db, firmId, engagementId, at)).performance.max.toFixed(2);
      assert.deepEqual([await highest(new Date()), await highest(new Date(own.approvedAt.getTime() - 1))], ['75.00', '70.00']);
      const latest = await latestMaterialityAssessment(engagementId);
      assert.equal(latest.stale, false);
      assert.equal(latest.status, 'APPROVED');
      assert.equal(latest.currentPublicationId, second.publicationId);
      const approvedPreview = await previewMateriality();
      assert.equal(approvedPreview.evidence.sourceId, recalculated.assessmentId);
      assert.equal(approvedPreview.evidence.sourceState, 'APPROVED');
      assert.equal(approvedPreview.evidence.satisfied, true);

      // D19: profit before tax is normalized only through a recorded adjustment approved by someone else,
      // and manager rounding stays within plus or minus 5 %. Profit before tax on the second version is 1,000,000.
      const noAuthorityId = randomUUID();
      await db.user.create({ data: { id: noAuthorityId, email: 'no-authority@example.test', role: 'APPROVER' } });
      const adjustment = { description: 'One-off legal settlement', amount: '100000', reason: 'Settled dispute, not expected to recur', approvedBy: partnerId };
      const normalized = await calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'PROFIT_BEFORE_TAX', ratePercent: '5', performancePercent: '75', trivialPercent: '3', roundedPlanningMateriality: '57500', normalizationAdjustments: [adjustment], idempotencyKey: randomUUID() }) as { assessmentId: string; benchmarkAmount: string; rawPlanningMateriality: string; planningMateriality: string; tolerableError: string; sadThreshold: string };
      const replacementPreview = await previewMateriality();
      assert.equal(replacementPreview.evidence.sourceId, normalized.assessmentId);
      assert.equal(replacementPreview.evidence.satisfied, false);
      assert.notEqual(replacementPreview.digest, approvedPreview.digest);
      assert.equal(normalized.benchmarkAmount, '1100000.000000');
      assert.equal(normalized.rawPlanningMateriality, '55000.000000');
      assert.equal(normalized.planningMateriality, '57500.000000');
      assert.equal(normalized.tolerableError, '43125.000000');
      assert.equal(normalized.sadThreshold, '1725.000000');
      const storedNormalized = await db.materialityAssessment.findUniqueOrThrow({ where: { id: normalized.assessmentId } });
      assert.equal((storedNormalized.normalizationAdjustments as Array<{ approvedBy: string }>)[0].approvedBy, partnerId);
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'PROFIT_BEFORE_TAX', ratePercent: '5', performancePercent: '75', trivialPercent: '3', normalizationAdjustments: [{ ...adjustment, approvedBy: preparerId }], idempotencyKey: randomUUID() }), /cannot approve the adjustment/);
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'PROFIT_BEFORE_TAX', ratePercent: '5', performancePercent: '75', trivialPercent: '3', normalizationAdjustments: [{ ...adjustment, approvedBy: preparerId.toUpperCase() }], idempotencyKey: randomUUID() }), /cannot approve the adjustment/);
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'PROFIT_BEFORE_TAX', ratePercent: '5', performancePercent: '75', trivialPercent: '3', normalizationAdjustments: [{ ...adjustment, approvedBy: noAuthorityId }], idempotencyKey: randomUUID() }), /does not hold materiality approval authority/);
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '75', trivialPercent: '5', normalizationAdjustments: [adjustment], idempotencyKey: randomUUID() }), /Only profit before tax/);
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'PROFIT_BEFORE_TAX', ratePercent: '5', performancePercent: '75', trivialPercent: '3', roundedPlanningMateriality: '60000', idempotencyKey: randomUUID() }), /at most 5.000000%/);
      await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'TOTAL_EXPENSES', ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }));
      // [AC-08] A normalization that brings profit before tax to zero or below fails closed: no zero or
      // negative materiality is recorded and the adjustment is not silently kept.
      const countBeforeLoss = await db.materialityAssessment.count({ where: { engagementId } });
      for (const amount of ['-1000000', '-1500000']) {
        await assert.rejects(calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'PROFIT_BEFORE_TAX', ratePercent: '5', performancePercent: '75', trivialPercent: '3', normalizationAdjustments: [{ ...adjustment, amount }], idempotencyKey: randomUUID() }), /not positive after normalization/);
      }
      assert.equal(await db.materialityAssessment.count({ where: { engagementId } }), countBeforeLoss);
      assert.equal(await db.materialityAssessment.count({ where: { engagementId, planningMateriality: { lte: '0' } } }), 0);
      // The database enforces the same rules for any writer, not only this service.
      const constrained = { firmId, clientId, engagementId, publicationId: second.publicationId, taxonomyVersionId: taxonomy.id, benchmarkKind: 'REVENUE', sourceLineCount: 1, currency: 'QAR', benchmarkAmount: '2000000.000000', planningMateriality: '30000.000000', tolerableError: '15000.000000', sadThreshold: '1000.000000', ratePercent: '1.000000', performancePercent: '75.000000', trivialPercent: '5.000000', policyVersion: 'STE-MATERIALITY-2026.2', inputHash: 'b'.repeat(64), calculatedBy: preparerId };
      await assert.rejects(db.materialityAssessment.create({ data: { ...constrained, rawPlanningMateriality: '20000.000000' } }), /materiality_rounding_check/);
      await assert.rejects(db.materialityAssessment.create({ data: { ...constrained, rawPlanningMateriality: null, normalizationAdjustments: [adjustment] } }), /materiality_normalization_check/);

      // The effective thresholds include independently authorized normalization and practical rounding.
      const approvalKey = randomUUID();
      const approveNormalized = () => approveMaterialityAssessment(partnerId, engagementId, normalized.assessmentId, { idempotencyKey: approvalKey });
      // R23-D04: naming an approver in the calculator input cannot authorize the decision.
      await assert.rejects(approveNormalized(), /Partner assignment/);
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: partnerId,
        grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: preparerId } });
      await assert.rejects(approveNormalized(), /Partner assignment/);
      const staffing = { firmId, clientId, engagementId,
        userId: partnerId, staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER',
        assignedByUserId: preparerId };
      await db.engagementStaffAssignment.create({ data: { ...staffing, id: randomUUID(),
        assignedAt: new Date(Date.now() - 60_000), revokedAt: new Date(), revokedByUserId: preparerId } });
      await assert.rejects(approveNormalized(), /Partner assignment/);
      assert.equal(await db.commandReceipt.count({ where: { key: approvalKey } }), 0);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'MATERIALITY_APPROVED' } }), 1);
      assert.equal((await db.materialityAssessment.findUniqueOrThrow({ where: { id: normalized.assessmentId } })).status, 'DRAFT');
      const assignment = await db.engagementStaffAssignment.create({ data: { ...staffing, id: randomUUID(), assignedAt: new Date() } });
      const normalizationHold = await db.engagementHold.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        kind: 'LEGAL', reason: 'Hold during normalisation review', createdAt: new Date() } });
      await assert.rejects(approveNormalized(), /not open for planning/);
      await db.engagementHold.update({ where: { id: normalizationHold.id }, data: { releasedAt: new Date() } });
      await db.client.update({ where: { id: clientId }, data: { status: 'ARCHIVED' } });
      await assert.rejects(approveNormalized(), /not open for planning/);
      await db.client.update({ where: { id: clientId }, data: { status: 'ACTIVE' } });
      const accepted = await approveNormalized();
      const signoff = await db.auditEvent.findFirstOrThrow({ where: { engagementId, actorId: partnerId, action: 'MATERIALITY_APPROVED',
        payload: { path: ['assessmentId'], equals: normalized.assessmentId } } });
      assert.equal((signoff.payload as { partnerAssignmentId: string }).partnerAssignmentId, assignment.id);
      assert.match((signoff.payload as { normalizationDigest: string }).normalizationDigest, /^[a-f0-9]{64}$/);
      assert.equal(JSON.stringify(signoff.payload).includes(adjustment.reason), false);
      assert.equal((accepted as { status: string }).status, 'APPROVED');
      assert.equal((await latestMaterialityAssessment(engagementId)).stale, false);
      const [older] = await listMaterialityAssessments(engagementId, { offset: 1, limit: 1 });
      assert.equal(older?.id, recalculated.assessmentId);
      assert.equal(older?.stale, true);
      let timestamp = Date.now();
      for (const invalid of [
        { policyVersion: 'STE-MATERIALITY-2026.1' }, { inputHash: '0'.repeat(64) },
        { tolerableError: '43124.999999' }, { sadThreshold: '1725.000001' },
        { normalizationAdjustments: [{ ...adjustment, amount: '99999' }] },
        { normalizationAdjustments: [{ ...adjustment, approvedBy: preparerId }] },
      ]) {
        const draft = await db.materialityAssessment.create({ data: {
          ...storedNormalized, periodAdjustments: undefined, id: randomUUID(), calculatedAt: new Date(++timestamp), normalizationAdjustments: [adjustment], ...invalid,
        } });
        const idempotencyKey = randomUUID();
        await assert.rejects(approveMaterialityAssessment(partnerId, engagementId, draft.id, { idempotencyKey }), /current policy/);
        assert.equal((await db.materialityAssessment.findUniqueOrThrow({ where: { id: draft.id } })).status, 'DRAFT');
        assert.equal((await latestMaterialityAssessment(engagementId)).stale, true);
        assert.equal(await db.commandReceipt.count({ where: { key: idempotencyKey } }), 0);
      }
      assert.deepEqual(await approveNormalized(), accepted);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'MATERIALITY_APPROVED' } }), 2);

      // An independent manager rounds the original computation. A second decision cannot compound the first.
      const { fixtureUser: managerId } = await import('@auditsphere/server');
      const devToken = randomBytes(32).toString('hex');
      Object.assign(process.env, { DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: devToken, AUTH_PROVIDER: 'development' });
      await db.user.create({ data: { id: managerId, email: 'rounding-manager@example.test', role: 'APPROVER' } });
      await db.membership.create({ data: { userId: managerId, firmId, clientId, engagementId, role: 'APPROVER' } });
      const source = await calculateMaterialityAssessment(preparerId, engagementId, {
        benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '70', trivialPercent: '4', idempotencyKey: randomUUID(),
      }) as { assessmentId: string };
      const proposal = { planningMateriality: '31500', tolerableError: '21500', sadThreshold: '1190',
        rationale: '  Practical thresholds for audit testing  ', idempotencyKey: randomUUID() };
      const round = (id: string, body = proposal) => roundMaterialityAssessment(managerId, engagementId, id, body);
      await assert.rejects(round(source.assessmentId), /not granted/i);
      for (const capability of ['ENGAGEMENT_READ', 'MATERIALITY_MANAGE', 'MATERIALITY_APPROVE']) {
        await db.roleGrant.create({ data: { firmId, clientId, engagementId, userId: managerId, capability, grantedBy: partnerId } });
      }
      await assert.rejects(round(source.assessmentId), /manager grade/);
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: managerId, grade: 'AUDIT_MANAGER',
        effectiveFrom: new Date('2020-01-01'), assignedBy: partnerId } });
      await assert.rejects(round(source.assessmentId, { ...proposal, rationale: '  ' }), /Bad Request/i);
      await assert.rejects(round(source.assessmentId, { ...proposal, sadThreshold: '1260.01' }), /Clearly trivial threshold/);
      const hold = await db.engagementHold.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        kind: 'LEGAL', reason: 'Test freeze', createdAt: new Date() } });
      await assert.rejects(round(source.assessmentId), /not open/);
      await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
      const original = await db.materialityAssessment.findUniqueOrThrow({ where: { id: source.assessmentId } });
      const direct = { ...original, id: randomUUID(), periodAdjustments: undefined, normalizationAdjustments: undefined, roundedFromId: original.id,
        calculatedAt: new Date(original.calculatedAt.getTime() + 1), roundedBy: managerId, roundingRationale: 'Invalid direct insert' };
      await assert.rejects(db.materialityAssessment.create({ data: { ...direct, tolerableError: '22050.01' } }), /materiality_decision_bounds/);
      await assert.rejects(db.materialityAssessment.create({ data: { ...direct, sadThreshold: '1139.99' } }), /materiality_decision_bounds/);
      await assert.rejects(db.materialityAssessment.create({ data: { ...direct, currency: 'USD' } }), /preserve the scoped calculation/);
      const attempts = await Promise.allSettled([round(source.assessmentId), round(source.assessmentId, { ...proposal, idempotencyKey: randomUUID() })]);
      assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1);
      const refused = attempts.find(a => a.status === 'rejected');
      assert.match(String(refused?.reason), /current materiality/);
      const firstDecision = await latestMaterialityAssessment(engagementId);
      assert.equal(firstDecision.stale, false);
      assert.equal(firstDecision.roundedFromId, source.assessmentId);
      assert.equal(firstDecision.roundingRationale, proposal.rationale.trim());
      assert.equal(firstDecision.roundedBy, managerId);
      assert.equal(firstDecision.calculatedBy, preparerId);
      assert.equal(firstDecision.tolerableError, '21500.000000');
      await assert.rejects(db.materialityAssessment.update({ where: { id: source.assessmentId }, data: { sourceLineCount: 2 } }), /immutable/);
      await assert.rejects(db.materialityAssessment.update({ where: { id: firstDecision.id }, data: { roundingRationale: 'replacement' } }), /immutable/);
      await assert.rejects(approveMaterialityAssessment(partnerId, engagementId, source.assessmentId, { idempotencyKey: randomUUID() }), /newer materiality/);
      await assert.rejects(round(firstDecision.id, { ...proposal, planningMateriality: '32000', idempotencyKey: randomUUID() }), /Overall materiality/);
      const next = { ...proposal, planningMateriality: '31000', idempotencyKey: randomUUID() };
      const { materialityHttpFixture } = await import('../apps/api/tests/materiality-http-fixture.js');
      const app = await materialityHttpFixture();
      let decision: { assessmentId: string };
      try {
        const url = '/api/v1/engagements/' + engagementId + '/materiality';
        const path = url + '/' + firstDecision.id + '/rounding';
        const headers = { authorization: 'Bearer ' + devToken };
        assert.equal((await app.inject({ method: 'POST', url: path, payload: next })).statusCode, 401);
        assert.equal((await app.inject({ method: 'POST', url: path.replace(engagementId, otherEngagementId), headers, payload: next })).statusCode, 403);
        assert.equal((await app.inject({ method: 'POST', url: path, headers, payload: { ...next, roundedBy: partnerId } })).statusCode, 400);
        const response = await app.inject({ method: 'POST', url: path, headers, payload: next });
        assert.equal(response.statusCode, 201);
        decision = response.json();
        const latestResponse = await app.inject({ method: 'GET', url: url + '/latest', headers });
        assert.equal(latestResponse.statusCode, 200);
        assert.deepEqual(latestResponse.json().rounding, { roundedFromId: firstDecision.id, roundedBy: managerId, roundingRationale: next.rationale.trim() });
      } finally { await app.close(); }
      assert.deepEqual(await round(firstDecision.id, next), decision);
      await assert.rejects(round(firstDecision.id, { ...next, rationale: 'Changed context' }), /Idempotency key reused/);
      await assert.rejects(approveMaterialityAssessment(managerId, engagementId, decision.assessmentId, { idempotencyKey: randomUUID() }), /own rounding/);
      await assert.rejects(approveMaterialityAssessment(preparerId, engagementId, decision.assessmentId, { idempotencyKey: randomUUID() }), /own materiality/);
      await approveMaterialityAssessment(partnerId, engagementId, decision.assessmentId, { idempotencyKey: randomUUID() });
      await assert.rejects(round(decision.assessmentId, { ...proposal, idempotencyKey: randomUUID() }), /Only a draft/);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'MATERIALITY_ROUNDED' } }), 2);
      assert.equal((await latestMaterialityAssessment(engagementId)).status, 'APPROVED');
      const ui = await materialityHttpFixture();
      const { createStaffSession, staffXsrfToken } = await import('@auditsphere/server');
      const client = await import('../apps/ui/src/app/features/audit/planning-command-contracts.js');
      const signed = async (userId: string) => {
        const { sessionToken } = await createStaffSession(userId);
        const token = staffXsrfToken(sessionToken);
        return { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + token, 'x-xsrf-token': token };
      };
      const base = '/api/ui/engagements/' + engagementId + '/audit-plan/commands/';
      try {
        const { decodePlan } = await import('../apps/ui/src/app/features/audit/plan-contracts.js');
        const plan = async (headers: Awaited<ReturnType<typeof signed>>) => {
          const result = await ui.inject({ method: 'GET', url: base.replace('/commands/', ''), headers });
          assert.equal(result.statusCode, 200, result.body);
          return decodePlan(result.json(), 'plan');
        };
        await db.roleGrant.create({ data: { ...permission, engagementId, capability: 'ENGAGEMENT_READ',
          grantedAt: new Date(Date.now() + 86_400_000) } });
        assert.equal((await ui.inject({ method: 'GET', url: base.replace('/commands/', ''), headers: await signed(pendingPartner) })).statusCode, 403);
        const manager = await signed(managerId), partner = await signed(partnerId);
        const draft = await calculateMaterialityAssessment(preparerId, engagementId, {
          benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '70', trivialPercent: '4', idempotencyKey: randomUUID(),
        }) as { assessmentId: string };
        async function read(headers: typeof manager, action: string, assessmentId: string) {
          const response = await ui.inject({ method: 'GET', url: base + 'state?action=' + action + '&assessmentId=' + assessmentId, headers });
          assert.equal(response.statusCode, 200, response.body);
          assert.equal(response.headers['cache-control'], 'no-store');
          return client.decodePlanningState(response.json(), 'state');
        }
        async function submit(headers: typeof manager, assessmentId: string, raw: unknown) {
          const fields = client.decodePlanningFields(raw, 'fields');
          const state = await read(headers, fields.action, assessmentId);
          assert.equal(state.canProceed, true, state.blockers.join(' '));
          const input = { fields, requestId: randomUUID(), reviewBasis: state.reviewBasis, reviewed: false, expectedRequestHash: null };
          const response = await ui.inject({ method: 'POST', url: base + 'preview', headers, payload: input });
          assert.equal(response.statusCode, 200, response.body);
          const preview = client.decodePlanningPreview(response.json().value, 'preview');
          assert.equal(client.samePlanningFields(preview.canonicalInput, fields), true);
          const payload = { ...input, reviewed: true, expectedRequestHash: preview.requestHash, fields: preview.canonicalInput };
          const url = base + 'actions';
          assert.equal((await ui.inject({ method: 'POST', url, headers: { cookie: headers.cookie }, payload })).statusCode, 403);
          assert.equal((await ui.inject({ method: 'POST', url, headers, payload: { ...payload, requestId: randomUUID() } })).statusCode, 409);
          const send = () => ui.inject({ method: 'POST', url, headers, payload });
          const freeze = await db.engagementHold.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
            kind: 'LEGAL', reason: 'Freeze after exact preview', createdAt: new Date() } });
          assert.equal((await send()).statusCode, 409);
          assert.equal(await db.planningReceipt.count({ where: { requestId: input.requestId } }), 0);
          await db.engagementHold.update({ where: { id: freeze.id }, data: { releasedAt: new Date() } });
          const [first, replay] = await Promise.all([send(), send()]);
          assert.equal(first.statusCode, 200, first.body);
          assert.equal(replay.statusCode, 200, replay.body);
          assert.deepEqual(first.json(), replay.json());
          return client.decodePlanningReceipt(first.json().value, 'receipt');
        }
        assert.equal((await plan(manager)).canApplyPracticalRounding, true);
        assert.equal((await plan(partner)).canApplyPracticalRounding, false);
        const rounded = await submit(manager, draft.assessmentId, { action: 'ROUND_MATERIALITY',
          round: { assessmentId: draft.assessmentId, planningMateriality: '31000', tolerableError: '21500', sadThreshold: '1190', rationale: 'Practical rounding' } });
        assert.equal(rounded.result.materiality?.planningMateriality, '31000.000000');
        assert.equal(rounded.result.materiality?.datasetDigest, '6'.repeat(64));
        assert.equal(rounded.result.materiality?.mappingVersion, null);
        const assessmentId = rounded.result.resultId;
        assert.equal((await read(manager, 'APPROVE_MATERIALITY', assessmentId)).canProceed, false);
        const ready = await plan(partner);
        assert.equal(ready.latestCalculation?.rounding?.adjustedPlanningMateriality, '31000.000000');
        assert.equal(ready.canApproveMateriality, true);
        assert.equal((await plan(manager)).canApproveMateriality, false);
        const approval = await submit(partner, assessmentId, { action: 'APPROVE_MATERIALITY', approve: { assessmentId } });
        assert.equal(approval.result.materiality?.approvedByUserId, partnerId);
        assert.equal((await plan(manager)).materiality?.approvedByUserId, partnerId);
        assert.equal((await plan(partner)).canApproveMateriality, false);
        const lookup = (headers: typeof manager, hash = rounded.requestHash) => ui.inject({ method: 'GET', headers,
          url: base + 'receipts/' + rounded.requestId + '?requestHash=' + hash });
        assert.equal((await lookup(manager, '0'.repeat(64))).statusCode, 409);
        assert.equal(client.decodePlanningLookup((await lookup(partner)).json(), 'lookup').found, false);
        assert.deepEqual(client.decodePlanningLookup((await lookup(manager)).json(), 'lookup').receipt, rounded);
        assert.equal(await db.planningReceipt.count({ where: { engagementId } }), 2);
        await assert.rejects(db.$executeRaw`DELETE FROM "PlanningReceipt" WHERE "engagementId" = ${engagementId}::uuid`);
        const oneOff = await calculateMaterialityAssessment(preparerId, engagementId, {
          benchmarkKind: 'PROFIT_BEFORE_TAX', ratePercent: '5', performancePercent: '75', trivialPercent: '3',
          normalizationAdjustments: [adjustment], idempotencyKey: randomUUID(),
        }) as { assessmentId: string };
        const expected = [{ ...adjustment, amount: '100000.000000' }];
        const partnerView = await read(partner, 'APPROVE_MATERIALITY', oneOff.assessmentId);
        assert.deepEqual(partnerView.normalizationAdjustments, expected);
        assert.equal(partnerView.canProceed, true);
        const managerView = await read(manager, 'APPROVE_MATERIALITY', oneOff.assessmentId);
        assert.equal(managerView.canProceed, false);
        assert.equal(managerView.normalizationAdjustments, undefined);
        assert.equal((await plan(manager)).canApproveMateriality, false);
        if (process.env.RUN_NORMALIZATION_BROWSER === '1') {
          const { withSinglePostUi } = await import('../apps/api/tests/read-only-ui.js');
          const { STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE } = await import('@auditsphere/server');
          const { sessionToken } = await createStaffSession(partnerId);
          await ui.listen(0, '127.0.0.1');
          const origin = await ui.getUrl();
          await withSinglePostUi(origin, [
            { name: STAFF_SESSION_COOKIE, value: sessionToken, url: origin, httpOnly: true },
            { name: STAFF_XSRF_COOKIE, value: staffXsrfToken(sessionToken), url: origin },
          ], base + 'preview', async (page, expect) => {
            await page.goto(origin + '/ui/app/engagements/' + engagementId + '/audit-plan');
            await page.getByRole('button', { name: 'Preview materiality approval' }).first().click({ timeout: 8000 });
            const preview = page.getByRole('region', { name: 'Exact planning preview' });
            for (const value of [adjustment.description, adjustment.reason, '100000.000000 QAR', partnerId])
              await expect(preview).toContainText(value);
            const confirm = preview.getByRole('button', { name: 'Confirm reviewed planning action' });
            await expect(confirm).toBeDisabled();
            await preview.getByRole('checkbox').check();
            await expect(confirm).toBeEnabled();
          });
        }
        await db.engagementStaffAssignment.update({ where: { id: assignment.id },
          data: { revokedAt: new Date(), revokedByUserId: preparerId } });
        const withdrawn = await read(partner, 'APPROVE_MATERIALITY', oneOff.assessmentId);
        assert.equal(withdrawn.canProceed, false);
        assert.equal(withdrawn.normalizationAdjustments, undefined);
        await db.engagementStaffAssignment.create({ data: { ...staffing, id: randomUUID(), assignedAt: new Date() } });
        const reassigned = await read(partner, 'APPROVE_MATERIALITY', oneOff.assessmentId);
        assert.equal(reassigned.canProceed, true);
        assert.notEqual(reassigned.reviewBasis, partnerView.reviewBasis);
        const reviewed = await submit(partner, oneOff.assessmentId, { action: 'APPROVE_MATERIALITY', approve: { assessmentId: oneOff.assessmentId } });
        assert.deepEqual(reviewed.preview.state.normalizationAdjustments, expected);
        assert.equal(reviewed.result.materiality?.approvedByUserId, partnerId);
        await db.roleGrant.updateMany({ where: { userId: managerId, capability: 'MATERIALITY_MANAGE' },
          data: { revokedAt: new Date(), revokedBy: partnerId } });
        assert.equal((await lookup(manager)).statusCode, 403);
      } finally { await ui.close(); }
      await assert.rejects(round(firstDecision.id, next), /not granted/i);

      // An approved assessment is frozen; assessments are never deleted.
      await assert.rejects(db.$executeRaw`UPDATE "MaterialityAssessment" SET "planningMateriality" = 1 WHERE id = ${recalculated.assessmentId}::uuid`, /immutable/);
      await assert.rejects(db.$executeRaw`DELETE FROM "MaterialityAssessment" WHERE id = ${recalculated.assessmentId}::uuid`, /append-only/);

      // [AC-08] The same balances under a changed mapping are a new accepted version: the approved
      // assessment goes stale and the planning evidence is no longer satisfied until it is recalculated.
      assert.equal((await latestMaterialityAssessment(engagementId)).stale, false);
      const remapped = await makePublished(3, '-3000000.000000', '2000000.000000', '1200000.000000', '-250000.000000', 'Operating expenses');
      assert.equal(remapped.sequence, 3);
      const afterRemap = await latestMaterialityAssessment(engagementId);
      assert.equal(afterRemap.stale, true);
      assert.equal(afterRemap.status, 'APPROVED');
      assert.equal(afterRemap.currentPublicationId, remapped.publicationId);
      assert.equal((await previewMateriality()).evidence.satisfied, false);

      console.log('materiality bound to a published version, SoD enforced and staleness detected');
    } finally { await db.$disconnect(); }
  } finally { await container.stop(); }
});

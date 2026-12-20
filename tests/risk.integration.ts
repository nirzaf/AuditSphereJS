import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const firmId = 'a4a4a4a4-a4a4-44a4-84a4-a4a4a4a4a4a4';
const clientId = 'b5b5b5b5-b5b5-45b5-85b5-b5b5b5b5b5b5';
const engagementId = 'c6c6c6c6-c6c6-46c6-86c6-c6c6c6c6c6c6';
const managerId = 'd7d7d7d7-d7d7-47d7-87d7-d7d7d7d7d7d7';
const partnerId = 'e8e8e8e8-e8e8-48e8-88e8-e8e8e8e8e8e8';
const preparerId = '9a9a9a9a-9a9a-49a9-89a9-9a9a9a9a9a9a';
const ownerId = 'abababab-abab-4bab-8bab-abababababab';
const documentId = 'ab0b0b0b-ab0b-40b0-80b0-b0b0b0b0b0b0';

test('[AC-08] [AC-09] risk colours follow the published balance against approved TE and PM, are append-only, and a red band needs current Partner clearance', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_risk').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri });
    const { db, createRisk, assessRiskBand, clearRiskBand, assignRiskOwner, currentRisks, createTaxonomyVersion, approveTaxonomyVersion, approveImportMapping, publishBalances, supersede, calculateMaterialityAssessment, approveMaterialityAssessment } = await import('@auditsphere/server');
    try {
      await db.firm.create({ data: { id: firmId, name: 'Risk firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Risk client' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Risk engagement', serviceRoute: 'FinancialStatementAudit', state: 'FIELDWORK_EXECUTION' } });
      await db.user.createMany({ data: [
        { id: managerId, email: 'manager@example.test', role: 'REVIEWER' },
        { id: partnerId, email: 'partner@example.test', role: 'APPROVER' },
        { id: preparerId, email: 'calculator@example.test', role: 'APPROVER' },
        { id: ownerId, email: 'owner@example.test', role: 'REVIEWER' },
      ] });
      await db.membership.createMany({ data: [
        { userId: managerId, firmId, clientId, engagementId, role: 'REVIEWER' },
        { userId: partnerId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: preparerId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: ownerId, firmId, clientId, engagementId, role: 'REVIEWER' },
      ] });
      for (const capability of ['ENGAGEMENT_READ', 'RISK_MANAGE'] as const) {
        await db.roleGrant.create({ data: { userId: managerId, capability, firmId, clientId, engagementId, grantedBy: managerId } });
      }
      for (const capability of ['ENGAGEMENT_READ', 'RISK_PARTNER_CLEAR', 'MATERIALITY_APPROVE'] as const) {
        await db.roleGrant.create({ data: { userId: partnerId, capability, firmId, clientId, engagementId, grantedBy: partnerId } });
      }
      // The preparer builds the balance chain and calculates materiality (the same grants as the materiality test).
      for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'FIELDWORK_FINALIZE', 'TB_PUBLISH', 'MAPPING_APPROVE', 'TAXONOMY_MANAGE', 'MATERIALITY_MANAGE'] as const) {
        await db.roleGrant.create({ data: { userId: preparerId, capability, firmId, clientId, engagementId, grantedBy: preparerId } });
      }
      await db.document.create({ data: { id: documentId, engagementId, key: 'risk/balances.csv', sha256: 'f'.repeat(64), filename: 'balances.csv' } });

      // Capability is required to create and assess.
      await assert.rejects(createRisk(partnerId, engagementId, { title: 'Revenue recognition' }), /not granted/i);
      const risk = await createRisk(managerId, engagementId, { title: 'Revenue recognition', description: 'Cut-off risk around year end' }) as { riskId: string; currentBand: string | null };
      assert.equal(risk.currentBand, null);

      // Without an approved materiality there is no tolerable error to stratify against.
      await assert.rejects(assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '1000', significant: false, fraudRisk: false }), /Approve materiality/);

      const taxonomy = await createTaxonomyVersion(preparerId, engagementId, { name: 'RISK-STATUTORY', lines: [
        { code: 'Revenue', label: 'Revenue', statementSection: 'INCOME', sortOrder: 1 },
        { code: 'Operating expenses', label: 'Operating expenses', statementSection: 'EXPENSE', sortOrder: 2 },
        { code: 'Corporate tax', label: 'Corporate tax', statementSection: 'EXPENSE', sortOrder: 3 },
        { code: 'Cash and equivalents', label: 'Cash and equivalents', statementSection: 'ASSETS', sortOrder: 4 },
        { code: 'Trade payables', label: 'Trade payables', statementSection: 'LIABILITIES', sortOrder: 5 },
      ] }) as { id: string; version: number };
      await approveTaxonomyVersion(preparerId, engagementId, taxonomy.id, { expectedVersion: taxonomy.version });

      const importIdFor = (sequence: number) => `20000000-0000-4000-8000-0000000000${String(sequence).padStart(2, '0')}`;
      const publishBalanceVersion = async (sequence: number, rows: Array<{ code: string; name: string; fsli: string; current: string }>) => {
        const importId = importIdFor(sequence);
        await db.tbImport.create({ data: { id: importId, firmId, clientId, engagementId, documentId, sha256: String(sequence + 4).repeat(64).slice(0, 64), status: 'MAPPING_REQUIRED' } });
        await db.tbRow.createMany({ data: rows.map((row, position) => ({ importId, position, code: row.code, name: row.name, fsli: row.fsli, current: row.current, prior: '0.000000' })) });
        const batch = await db.tbImport.findUniqueOrThrow({ where: { id: importId } });
        await approveImportMapping(preparerId, engagementId, importId, { expectedVersion: batch.version, idempotencyKey: randomUUID() });
        // D18: one active finalized version; the earlier version is superseded explicitly before the next is finalized.
        if (sequence > 1) await supersede(engagementId, importIdFor(sequence - 1), preparerId, { expectedVersion: 2, reason: 'Superseded by the next accepted trial balance (DN-06)' });
        await db.tbImport.update({ where: { id: importId }, data: { status: 'FINALIZED', version: 2 } });
        return await publishBalances(engagementId, preparerId, { importId, expectedVersion: 2, idempotencyKey: randomUUID() }) as { publicationId: string; sequence: number };
      };

      // Revenue of 2,000,000 at 1 % gives PM 20,000 and TE 15,000 (75 % of PM). The balances sit on the boundaries:
      // cash is just below TE, payables equal TE, and corporate tax equals PM. The rows sum to zero.
      const published = await publishBalanceVersion(1, [
        { code: '4000', name: 'Revenue', fsli: 'Revenue', current: '-2000000.000000' },
        { code: '5000', name: 'Operating expenses', fsli: 'Operating expenses', current: '1980000.000001' },
        { code: '5100', name: 'Corporate tax', fsli: 'Corporate tax', current: '20000.000000' },
        { code: '1000', name: 'Cash', fsli: 'Cash and equivalents', current: '14999.999999' },
        { code: '2000', name: 'Payables', fsli: 'Trade payables', current: '-15000.000000' },
      ]);
      assert.equal(published.sequence, 1);

      const calculated = await calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }) as { assessmentId: string; planningMateriality: string; tolerableError: string };
      assert.equal(calculated.planningMateriality, '20000.000000');
      assert.equal(calculated.tolerableError, '15000.000000');
      await approveMaterialityAssessment(partnerId, engagementId, calculated.assessmentId, { idempotencyKey: randomUUID() });

      const { lifecycleGates, engagementIdentity } = await import('@auditsphere/server');
      const routingBlocks = async () => {
        const gate = (await lifecycleGates(engagementId)).commands.find(item => item.command === 'SUBMIT_FOR_REVIEW');
        assert.ok(gate);
        const blocks = gate.unmet.map(item => item.code).filter(code => code === 'RISK_OWNERS_MISSING' || code === 'RED_RISK_CLEARANCE_MISSING');
        const { planning } = (await engagementIdentity(engagementId)).readiness;
        assert.equal(planning.approvedMateriality, true);
        assert.equal(planning.ready, blocks.length === 0);
        return blocks;
      };
      assert.deepEqual(await routingBlocks(), ['RED_RISK_CLEARANCE_MISSING'], 'unassessed risk needs review');

      // The colour is validated before anything is stored, and the account must exist in the published balances.
      await assert.rejects(assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '', significant: false, fraudRisk: false }));
      await assert.rejects(assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '1000', significant: false }));
      await assert.rejects(assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '9999', significant: false, fraudRisk: false }), /not in the published trial balance/);

      // CURRENT section 4 on the absolute balance: GREEN below TE, AMBER from TE, RED from PM (D05 boundaries).
      const green = await assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '1000', significant: false, fraudRisk: false }) as { assessmentId: string; band: string; absoluteBalance: string; tolerableError: string; planningMateriality: string; ruleVersion: string; requiresPartnerClearance: boolean };
      assert.equal(green.band, 'GREEN');
      assert.deepEqual(await routingBlocks(), []);
      assert.equal(green.absoluteBalance, '14999.999999');
      assert.equal(green.tolerableError, '15000.000000');
      assert.equal(green.planningMateriality, '20000.000000');
      assert.equal(green.ruleVersion, 'STE-RISK-BAND-2026.2');
      assert.equal(green.requiresPartnerClearance, false);
      const amber = await assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '2000', significant: false, fraudRisk: false }) as { band: string; absoluteBalance: string };
      assert.equal(amber.band, 'AMBER', 'a credit balance equal to TE is amber');
      assert.deepEqual(await routingBlocks(), ['RISK_OWNERS_MISSING']);
      assert.equal(amber.absoluteBalance, '15000.000000', 'the sign is ignored');
      const significant = await assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '1000', significant: true, fraudRisk: false }) as { band: string };
      const { lifecycleRiskEvidence } = await import('../packages/server/src/modules/governance/lifecycle-risk-evidence.js');
      const scope = { firmId, clientId, engagementId };
      const evidence = () => db.$transaction(tx => lifecycleRiskEvidence(tx, scope));
      assert.deepEqual((await evidence()).incompleteResponseIds, [risk.riskId]);
      assert.equal((await engagementIdentity(engagementId)).readiness.planning.ready, false);
      assert.equal(significant.band, 'RED', 'a significant estimate is red regardless of amount');
      const red = await assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '5100', significant: false, fraudRisk: false }) as { assessmentId: string; band: string; requiresPartnerClearance: boolean };
      assert.equal(red.band, 'RED', 'a balance equal to PM is red');
      assert.equal(red.requiresPartnerClearance, true);
      assert.deepEqual(await routingBlocks(), ['RED_RISK_CLEARANCE_MISSING', 'RISK_OWNERS_MISSING']);

      // The database independently rejects a band that does not follow from the stored balances, and a row without its inputs.
      await assert.rejects(db.$executeRaw`INSERT INTO "RiskBandAssessment" (id,"riskId","accountCode","absoluteBalance","tolerableError","planningMateriality","materialityAssessmentId",significant,"fraudRisk",band,"ruleVersion","assessedBy") VALUES (gen_random_uuid(), ${risk.riskId}::uuid, '1000', '14999.999999'::numeric, '15000.000000'::numeric, '20000.000000'::numeric, ${calculated.assessmentId}::uuid, false, false, 'RED', 'STE-RISK-BAND-2026.2', ${managerId}::uuid)`, /risk_band_derivation_check/);
      await assert.rejects(db.$executeRaw`INSERT INTO "RiskBandAssessment" (id,"riskId",significant,"fraudRisk",band,"ruleVersion","assessedBy") VALUES (gen_random_uuid(), ${risk.riskId}::uuid, false, false, 'GREEN', 'STE-RISK-BAND-2026.2', ${managerId}::uuid)`, /risk_band_colour_inputs_check/);

      // Clearance needs the Partner capability and a red, current assessment.
      await assert.rejects(clearRiskBand(managerId, engagementId, red.assessmentId, { note: 'Reviewed' }), /not granted/i);
      await assert.rejects(clearRiskBand(partnerId, engagementId, red.assessmentId, { note: 'Reviewed' }), /Partner assignment/);
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: partnerId,
        grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: managerId } });
      await assert.rejects(clearRiskBand(partnerId, engagementId, red.assessmentId, { note: 'Reviewed' }), /Partner assignment/);
      const partnerStaffing = await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        userId: partnerId, staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER', assignedAt: new Date(), assignedByUserId: managerId } });
      await assert.rejects(clearRiskBand(partnerId, engagementId, green.assessmentId, { note: 'Reviewed' }), /only to a red band/);
      const clearance = await clearRiskBand(partnerId, engagementId, red.assessmentId, { note: 'Reviewed with the engagement partner' }) as { clearanceId: string };
      assert.ok(clearance.clearanceId);
      assert.deepEqual(await routingBlocks(), ['RISK_OWNERS_MISSING']);
      await assert.rejects(clearRiskBand(partnerId, engagementId, red.assessmentId, { note: 'Again' }), /already cleared/);

      // Owner assignment is constrained by the band's minimum rank and by segregation of duties.
      await assert.rejects(assignRiskOwner(managerId, engagementId, risk.riskId, { ownerUserId: preparerId, ownerStaffingLevel: 'AuditManager' }), /staffing level changed/);
      await assert.rejects(assignRiskOwner(managerId, engagementId, risk.riskId, { ownerUserId: partnerId, ownerStaffingLevel: 'StaffAssociate' }), /staffing level changed/);
      await assert.rejects(assignRiskOwner(managerId, engagementId, risk.riskId, { ownerUserId: managerId, ownerStaffingLevel: 'AuditManager' }), /cannot assign a risk to themselves/);
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: ownerId,
        grade: 'AUDIT_MANAGER', effectiveFrom: new Date('2020-01-01'), assignedBy: managerId } });
      await assert.rejects(assignRiskOwner(managerId, engagementId, risk.riskId, { ownerUserId: ownerId, ownerStaffingLevel: 'AuditManager' }), /staffing level changed/);
      await db.roleGrant.create({ data: { userId: ownerId, capability: 'ENGAGEMENT_READ', firmId, clientId, engagementId, grantedBy: managerId } });
      const ownerStaffing = await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        userId: ownerId, staffingLevel: 'AUDIT_MANAGER', membershipRole: 'REVIEWER', assignedAt: new Date(), assignedByUserId: managerId } });
      const clearanceGrant = await db.roleGrant.findFirstOrThrow({ where: { userId: partnerId, capability: 'RISK_PARTNER_CLEAR', engagementId } });
      await db.roleGrant.update({ where: { id: clearanceGrant.id }, data: { grantedAt: new Date(Date.now() + 60_000) } });
      await assert.rejects(assignRiskOwner(managerId, engagementId, risk.riskId, { ownerUserId: ownerId, ownerStaffingLevel: 'AuditManager' }), /cleared by a Partner/);
      await db.roleGrant.update({ where: { id: clearanceGrant.id }, data: { grantedAt: clearanceGrant.grantedAt } });
      const assignment = await assignRiskOwner(managerId, engagementId, risk.riskId, { ownerUserId: ownerId, ownerStaffingLevel: 'AuditManager' }) as { assignmentId: string; band: string };
      assert.equal(assignment.band, 'RED');
      const evidenceAfterAssignment = () => db.$transaction(tx => lifecycleRiskEvidence(tx, scope));
      assert.deepEqual((await evidenceAfterAssignment()).unownedRiskIds, [], 'current manager grade qualifies for red');

      // The database independently enforces the minimum rank.
      await assert.rejects(db.$executeRaw`INSERT INTO "RiskOwnerAssignment" (id,"riskId","assessmentId","ownerUserId","ownerStaffingLevel","assignedBy") VALUES (gen_random_uuid(), ${risk.riskId}::uuid, ${red.assessmentId}::uuid, ${partnerId}::uuid, 'StaffAssociate', ${managerId}::uuid)`, /needs an owner at rank/);

      const { createStaffSession } = await import('@auditsphere/server');
      const { materialityHttpFixture } = await import('../apps/api/tests/materiality-http-fixture.js');
      const { decodePlan } = await import('../apps/ui/src/app/features/audit/plan-contracts.js');
      const { sessionToken } = await createStaffSession(managerId);
      const routing = async () => {
        const ui = await materialityHttpFixture();
        try {
          const response = await ui.inject({ method: 'GET', url: '/api/ui/engagements/' + engagementId + '/audit-plan',
            headers: { cookie: 'auditsphere_session=' + sessionToken } });
          assert.equal(response.statusCode, 200, response.body);
          return decodePlan(response.json(), 'plan').routing.find(r => r.riskId === risk.riskId);
        } finally { await ui.close(); }
      };
      const routed = await routing();
      assert.equal(routed?.assessmentId, red.assessmentId);
      assert.equal(routed?.partnerCleared, true);
      assert.equal(routed?.ownerLevel, 'AuditManager');
      let risks = await currentRisks(engagementId);
      assert.equal(risks.length, 1);
      assert.equal(risks[0].currentBand, 'RED');
      assert.equal(risks[0].cleared, true);
      assert.equal(risks[0].assessmentCount, 4);
      assert.deepEqual(await routingBlocks(), []);
      assert.deepEqual(await evidence(), { missingReviewerIds: [], incompleteResponseIds: [], blockedRiskIds: [], clearanceIds: [clearance.clearanceId], unownedRiskIds: [],
        routing: [{ riskId: risk.riskId, assessmentId: red.assessmentId, ownerAssignmentId: assignment.assignmentId, clearanceId: clearance.clearanceId }] });
      await db.engagementStaffAssignment.update({ where: { id: ownerStaffing.id }, data: { revokedAt: new Date(), revokedByUserId: managerId } });
      assert.deepEqual((await evidence()).unownedRiskIds, [risk.riskId], 'revoked staffing cannot satisfy handover');
      assert.deepEqual(await routingBlocks(), ['RISK_OWNERS_MISSING']);
      assert.equal((await routing())?.ownerName, null, 'revoked staffing is not displayed as a current owner');
      // A grant which begins after the clearance cannot authorize it retrospectively.
      const grant = await db.roleGrant.findFirstOrThrow({ where: { userId: partnerId, capability: 'RISK_PARTNER_CLEAR', engagementId } });
      await db.roleGrant.update({ where: { id: grant.id }, data: { grantedAt: new Date(Date.now() + 60_000) } });
      assert.deepEqual((await evidence()).blockedRiskIds, [risk.riskId]);
      assert.equal((await routing())?.partnerCleared, false, 'the plan cannot display an unauthorized clearance');
      assert.equal((await currentRisks(engagementId))[0]?.cleared, false, 'legacy reads cannot display an unauthorized clearance');
      await db.roleGrant.update({ where: { id: grant.id }, data: { grantedAt: grant.grantedAt } });
      const { partnerAssignmentAt } = await import('../packages/server/src/modules/governance/partner-authority.js');
      assert.equal(await db.$transaction(tx => partnerAssignmentAt(tx, scope, partnerId, new Date(partnerStaffing.assignedAt.getTime() - 1))), null);


      // A valid assessment from another risk cannot be attached to this risk's assignment.
      const unrelatedRisk = await createRisk(managerId, engagementId, { title: 'Inventory valuation' }) as { riskId: string };
      const unrelatedBand = await assessRiskBand(managerId, engagementId, unrelatedRisk.riskId, { accountCode: '1000', significant: false, fraudRisk: false }) as { assessmentId: string };
      await assert.rejects(db.$executeRaw`INSERT INTO "RiskOwnerAssignment" (id,"riskId","assessmentId","ownerUserId","ownerStaffingLevel","assignedBy") VALUES (gen_random_uuid(), ${risk.riskId}::uuid, ${unrelatedBand.assessmentId}::uuid, ${partnerId}::uuid, 'StaffAssociate', ${managerId}::uuid)`, /RiskOwnerAssignment_assessmentId_riskId_fkey/);

      // [AC-09] High inherent risk (fraudRisk: true) on a balance below TE (14,999.999999 < 15,000.000000)
      // still forces RED, requires Partner clearance, and rejects owner assignment below AuditManager rank.
      const highInherentRisk = await createRisk(managerId, engagementId, { title: 'High inherent risk cash override', description: 'Management override / fraud indicator below TE' }) as { riskId: string };
      const highInherentBand = await assessRiskBand(managerId, engagementId, highInherentRisk.riskId, { accountCode: '1000', significant: false, fraudRisk: true }) as { assessmentId: string; band: string; absoluteBalance: string; requiresPartnerClearance: boolean };
      assert.equal(highInherentBand.band, 'RED', 'high inherent risk forces RED regardless of balance below TE');
      assert.equal(highInherentBand.absoluteBalance, '14999.999999');
      assert.equal(highInherentBand.requiresPartnerClearance, true);
      await assert.rejects(clearRiskBand(managerId, engagementId, highInherentBand.assessmentId, { note: 'Unauthorized' }), /not granted/i);
      const highInherentClearance = await clearRiskBand(partnerId, engagementId, highInherentBand.assessmentId, { note: 'Partner reviewed high inherent risk below TE' }) as { clearanceId: string };
      assert.ok(highInherentClearance.clearanceId);
      await assert.rejects(
        db.$executeRaw`INSERT INTO "RiskOwnerAssignment" (id,"riskId","assessmentId","ownerUserId","ownerStaffingLevel","assignedBy") VALUES (gen_random_uuid(), ${highInherentRisk.riskId}::uuid, ${highInherentBand.assessmentId}::uuid, ${partnerId}::uuid, 'SeniorAuditor', ${managerId}::uuid)`,
        /needs an owner at rank/,
      );
      const highInherentStaffing = await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        userId: ownerId, staffingLevel: 'AUDIT_MANAGER', membershipRole: 'REVIEWER', assignedAt: new Date(), assignedByUserId: managerId } });
      const highInherentAssigned = await assignRiskOwner(managerId, engagementId, highInherentRisk.riskId, { ownerUserId: ownerId, ownerStaffingLevel: 'AuditManager' }) as { band: string };
      assert.equal(highInherentAssigned.band, 'RED');
      await db.engagementStaffAssignment.update({ where: { id: highInherentStaffing.id }, data: { revokedAt: new Date(), revokedByUserId: managerId } });

      // A newer assessment supersedes the cleared one; the old clearance cannot clear the new band.
      const latest = await assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '1000', significant: false, fraudRisk: false }) as { assessmentId: string; band: string };
      assert.equal(latest.band, 'GREEN');
      risks = await currentRisks(engagementId);
      const currentMainRisk = risks.find((r) => r.riskId === risk.riskId)!;
      assert.equal(currentMainRisk.currentBand, 'GREEN');
      assert.equal(currentMainRisk.cleared, false, 'the superseded clearance does not clear the current band');
      assert.equal(currentMainRisk.owner, null, 'the assignment bound the superseded assessment, not the current one');
      await assert.rejects(clearRiskBand(partnerId, engagementId, red.assessmentId, { note: 'Stale' }), /supersedes/);

      const critical = await assessRiskBand(managerId, engagementId, risk.riskId, {
        accountCode: '5100', significant: false, fraudRisk: false }) as { assessmentId: string };
      const recalculate = () => calculateMaterialityAssessment(preparerId, engagementId, { benchmarkKind: 'REVENUE',
        ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID() }) as Promise<{ assessmentId: string }>;
      const draft = await recalculate();
      const suspended = await routing();
      assert.equal(suspended?.band, null);
      assert.equal(suspended?.partnerCleared, false);
      assert.ok((await evidence()).blockedRiskIds.includes(risk.riskId), 'a replacement materiality draft suspends historical clearance');
      assert.equal(suspended?.ownerLevel, null);
      assert.equal((await currentRisks(engagementId)).find(r => r.riskId === risk.riskId)?.currentBand, null);
      await assert.rejects(assessRiskBand(managerId, engagementId, risk.riskId, {
        accountCode: '1000', significant: false, fraudRisk: false }), /Approve materiality/);
      await assert.rejects(clearRiskBand(partnerId, engagementId, critical.assessmentId, { note: 'Stale plan' }), /Reassess/);
      const replacement = await recalculate();
      await assert.rejects(approveMaterialityAssessment(partnerId, engagementId, draft.assessmentId,
        { idempotencyKey: randomUUID() }), /newer materiality/);
      await approveMaterialityAssessment(partnerId, engagementId, replacement.assessmentId, { idempotencyKey: randomUUID() });
      await assert.rejects(clearRiskBand(partnerId, engagementId, critical.assessmentId, { note: 'Old approval' }), /Reassess/);
      const revokedAt = new Date();
      await db.engagementStaffAssignment.update({ where: { id: partnerStaffing.id }, data: { revokedAt, revokedByUserId: managerId } });
      // Earlier decisions retain their historical authority after revocation.
      assert.ok(await db.$transaction(tx => partnerAssignmentAt(tx, scope, partnerId, partnerStaffing.assignedAt)));
      assert.equal(await db.$transaction(tx => partnerAssignmentAt(tx, scope, partnerId, revokedAt)), null);
      await assert.rejects(assignRiskOwner(managerId, engagementId, risk.riskId, {
        ownerUserId: partnerId, ownerStaffingLevel: 'AuditManager' }), /Reassess/);
      const refreshed = await assessRiskBand(managerId, engagementId, risk.riskId, {
        accountCode: '1000', significant: false, fraudRisk: false }) as { band: string };
      assert.equal(refreshed.band, 'GREEN');

      // The staff command retains the source scores but applies D05 to the exact published account.
      const { staffXsrfToken } = await import('@auditsphere/server');
      const { decodePlanningFields, decodePlanningState, decodePlanningPreview, decodePlanningReceipt } =
        await import('../apps/ui/src/app/features/audit/planning-command-contracts.js');
      const token = staffXsrfToken(sessionToken);
      const headers = { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + token, 'x-xsrf-token': token };
      const ui = await materialityHttpFixture();
      try {
        const base = '/api/ui/engagements/' + engagementId + '/audit-plan/commands/';
        const submit = async (intent: object, query: string, expected: string | null) => {
          const fields = decodePlanningFields(intent, 'input');
          const stateResponse = await ui.inject({ method: 'GET', url: base + 'state?action=' + fields.action + query, headers });
          assert.equal(stateResponse.statusCode, 200, stateResponse.body);
          const state = decodePlanningState(stateResponse.json(), 'state');
          assert.equal(state.canProceed, true);
          const request = { fields, requestId: randomUUID(), reviewBasis: state.reviewBasis, reviewed: false, expectedRequestHash: null };
          const proposed = await ui.inject({ method: 'POST', url: base + 'preview', headers, payload: request });
          assert.equal(proposed.statusCode, 200, proposed.body);
          const preview = decodePlanningPreview(proposed.json().value, 'preview');
          assert.equal(preview.riskBandOutcome, expected);
          const payload = { ...request, fields: preview.canonicalInput, reviewed: true, expectedRequestHash: preview.requestHash };
          const response = await ui.inject({ method: 'POST', url: base + 'actions', headers, payload });
          assert.equal(response.statusCode, 200, response.body);
          const result = decodePlanningReceipt(response.json().value, 'receipt').result;
          assert.equal(result.risk?.band, expected);
          return result;
        };
        const identified = await submit({ action: 'CREATE_RISK', createRisk: { area: 'Cash', assertion: 'Existence',
          description: 'Unverified cash', drivers: 'Manual reconciliations', significanceDecision: 'NORMAL',
          response: 'Confirm bank balances', controlsConsidered: null } }, '', null);
        const riskId = identified.resultId;
        const assess = (accountCode: string, criticalEstimate: boolean, expected: string) => submit({ action: 'ASSESS_RISK',
          assessRisk: { riskId, accountCode, likelihood: 3, magnitude: 3, fraud: false, criticalEstimate,
            rationale: 'Confirmed account exposure' } }, '&riskId=' + riskId, expected);
        await assess('1000', false, 'GREEN');
        await assess('2000', false, 'AMBER');
        await assess('5100', false, 'RED');
        const override = await assess('1000', true, 'RED');
        const stored = await db.riskBandAssessment.findUniqueOrThrow({ where: { id: override.resultId } });
        assert.equal(stored.absoluteBalance?.toFixed(6), '14999.999999');
        assert.equal(stored.criticalEstimate, true);
        assert.equal(stored.significant, false);
        await assert.rejects(db.riskBandAssessment.create({ data: { ...stored, id: randomUUID(), band: 'GREEN' } }), /risk_band_derivation_check/);
      } finally { await ui.close(); }

      // Superseding the cited balance writes a materiality invalidation, which is the specific refusal expected here.
      await publishBalanceVersion(2, [
        { code: '4000', name: 'Revenue', fsli: 'Revenue', current: '-2000000.000000' },
        { code: '5000', name: 'Operating expenses', fsli: 'Operating expenses', current: '1980000.000001' },
        { code: '5100', name: 'Corporate tax', fsli: 'Corporate tax', current: '20000.000000' },
        { code: '1000', name: 'Cash', fsli: 'Cash and equivalents', current: '14999.999999' },
        { code: '2000', name: 'Payables', fsli: 'Trade payables', current: '-15000.000000' },
      ]);
      await assert.rejects(assessRiskBand(managerId, engagementId, risk.riskId, { accountCode: '1000', significant: false, fraudRisk: false }), /The approved materiality is invalidated; recalculate and approve it first/);

      // Assessments and clearances are append-only.
      await assert.rejects(db.$executeRaw`UPDATE "RiskBandAssessment" SET band = 'GREEN' WHERE id = ${red.assessmentId}::uuid`, /append-only/);
      await assert.rejects(db.$executeRaw`DELETE FROM "RiskBandAssessment" WHERE id = ${red.assessmentId}::uuid`, /append-only/);
      await assert.rejects(db.$executeRaw`UPDATE "RiskPartnerClearance" SET note = 'changed' WHERE id = ${clearance.clearanceId}::uuid`, /append-only/);
      await assert.rejects(db.$executeRaw`UPDATE "RiskOwnerAssignment" SET "ownerStaffingLevel" = 'EngagementPartner' WHERE id = ${assignment.assignmentId}::uuid`, /append-only/);

      console.log('risk colours follow the published balance against approved TE and PM, are append-only, and red bands require current Partner clearance');
    } finally { await db.$disconnect(); }
  } finally { await container.stop(); }
});

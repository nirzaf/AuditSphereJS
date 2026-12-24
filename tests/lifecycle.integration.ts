import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { Prisma } from '../packages/server/src/generated/prisma/client.js';
import { driveWorkprogram } from './integration/workprogram.js';
import { recordEqrApplicability } from './integration/eqr.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const firmId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const clientId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const engagementId = '12121212-1212-4212-8212-121212121212';
const documentId = '34343434-3434-4434-8434-343434343434';
const importId = '56565656-5656-4656-8656-565656565656';
const secondImportId = '67676767-6767-4767-8767-676767676767';
const actorId = '78787878-7878-4787-8787-787878787878';
const reviewerId = '89898989-8989-4898-8898-898989898989';
const approverId = '14141414-1414-4414-8414-141414141414';
const key = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`;

// The workflow suite runs many guarded commands on one container; 120 s was within 20 s of the limit on an idle machine.
test('guarded lifecycle commands reject invalid paths, enforce evidence and stay idempotent', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_lifecycle').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: { close(): Promise<void> } | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, engagementIdentity, applyLifecycleCommand, lifecycleGates, lifecycleHistory, permittedCommands, canApply, transitions, raiseReviewNote, resolveReviewNote } = await import('@auditsphere/server');
    try {
      const lifecycleStates = ['LEAD_INGESTION','PROPOSAL_GENERATION','DUAL_KEY_PENDING','ADVANCE_BILLING','PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW','PARTNER_APPROVAL','DELIVERABLE_RELEASE','COMPLIANCE_COUNTDOWN','ARCHIVED_READ_ONLY'];
      for (const [command, definition] of Object.entries(transitions)) {
        for (const state of lifecycleStates) assert.equal(canApply(command, state), definition.from.includes(state), `${command} from ${state}`);
      }
      assert.equal(canApply('ISSUE_ENGAGEMENT_LETTER', 'DUAL_KEY_PENDING', 'PROSPECT_REJECTED'), false);
      await db.firm.create({ data: { id: firmId, name: 'Lifecycle firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Lifecycle client' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Lifecycle engagement',
        serviceRoute: 'FinancialStatementAudit', state: 'PORTAL_ACTIVE_PLANNING',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31') } });
      // Membership and a legacy role string are not authorization: without a grant, no command runs.
      await assert.rejects(
        applyLifecycleCommand(engagementId, actorId, { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('09') }),
        /not granted/i,
      );
      await db.user.createMany({ data: [
        { id: actorId, email: 'lifecycle-preparer@example.test', role: 'PREPARER' },
        { id: reviewerId, email: 'lifecycle-reviewer@example.test', role: 'REVIEWER' },
        { id: approverId, email: 'lifecycle-approver@example.test', role: 'APPROVER' },
      ] });
      await db.membership.createMany({ data: [
        { userId: actorId, firmId, clientId, engagementId, role: 'PREPARER' },
        { userId: reviewerId, firmId, clientId, engagementId, role: 'REVIEWER' },
        { userId: approverId, firmId, clientId, engagementId, role: 'APPROVER' },
      ] });
      await db.roleGrant.createMany({ data: [actorId, reviewerId, approverId].map((userId) => ({ userId, capability: 'LIFECYCLE_COMMAND', firmId, clientId, engagementId, grantedBy: userId, reason: 'test grant' })) });
      assert.deepEqual(permittedCommands('PORTAL_ACTIVE_PLANNING'), ['START_FIELDWORK']);
      assert.deepEqual(permittedCommands('ARCHIVED_READ_ONLY'), []);

      // A preparer and a reviewer can submit/review work, but only an assigned Partner (APPROVER) may approve the planning gate and start fieldwork.
      await assert.rejects(
        applyLifecycleCommand(engagementId, actorId, { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('08') }),
        /authorized staff role/i,
      );
      await assert.rejects(
        applyLifecycleCommand(engagementId, reviewerId, { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('07') }),
        /authorized staff role/i,
      );

      // Evidence predicate: fieldwork cannot start from an unaccepted balance.
      await assert.rejects(
        applyLifecycleCommand(engagementId, approverId, { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('01') }),
        /finalized trial balance/i,
      );

      await db.document.create({ data: { id: documentId, engagementId, key: 'lifecycle/dataset.csv', sha256: 'a'.repeat(64), filename: 'dataset.csv' } });
      await db.tbImport.createMany({ data: [
        { id: importId, firmId, clientId, engagementId, documentId, sha256: 'a'.repeat(64), status: 'SUPERSEDED', rowCount: 2 }, // D18: the older version is superseded
        { id: secondImportId, firmId, clientId, engagementId, documentId, sha256: 'b'.repeat(64), status: 'FINALIZED', rowCount: 2 },
      ] });

      // Fieldwork also needs a current approved plan, not only an accepted balance.
      await assert.rejects(
        applyLifecycleCommand(engagementId, approverId, { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('01') }),
        /approved materiality assessment is required/i,
      );

      // Direct fixture rows for the accepted versions and approved assessments. The full
      // publication/approval path is exercised in tests/materiality-persistence.integration.ts.
      const taxonomy = await db.taxonomyVersion.create({ data: { firmId, name: 'STE', version: 1,
        status: 'APPROVED', createdBy: actorId, approvedBy: reviewerId, approvedAt: new Date() } });
      const seedPublication = async (sequence: number, importRef: string, digestChar: string, targetId = engagementId) => {
        const approval = await db.mappingApproval.create({ data: { firmId, clientId, engagementId: targetId, importId: importRef,
          taxonomyVersionId: taxonomy.id, digest: digestChar.repeat(64), rowCount: 2, approvedBy: reviewerId } });
        return db.balancePublication.create({ data: { firmId, clientId, engagementId: targetId, importId: importRef, sequence,
          currency: 'QAR', rowCount: 2, digest: digestChar.repeat(64), publishedBy: actorId, mappingApprovalId: approval.id,
          rows: { create: [{ position: 0, code: '100', name: 'Cash', fsli: 'Cash', current: '2000000', prior: '0' },
            { position: 1, code: '400', name: 'Sales', fsli: 'Revenue', current: '-2000000', prior: '0' }] } } });
      };
      const { materialityInputHash, materialityPolicyVersion, Decimal6 } = await import('@auditsphere/server');
      const approvalTime = new Date(Date.now() - 1000);
      const grant = { userId: approverId, firmId, clientId, engagementId, capability: 'MATERIALITY_APPROVE', grantedBy: reviewerId };
      let calculatedAt = approvalTime.getTime() - 100;
      const seedAssessment = async (publicationId: string, digestChar: string, approvedBy: string | null = approverId, currency = 'QAR', targetId = engagementId) => {
        return db.materialityAssessment.create({ data: {
          firmId, clientId, engagementId: targetId, publicationId, taxonomyVersionId: taxonomy.id,
          benchmarkKind: 'REVENUE', sourceLineCount: 1, currency,
          benchmarkAmount: '2000000.000000', planningMateriality: '20000.000000', tolerableError: '15000.000000', sadThreshold: '1000.000000',
          ratePercent: '1.000000', performancePercent: '75.000000', trivialPercent: '5.000000',
          calculatedAt: new Date(++calculatedAt), rawPlanningMateriality: '20000', policyVersion: materialityPolicyVersion,
          inputHash: materialityInputHash({ mappingVersionId: taxonomy.id, datasetDigest: digestChar.repeat(64), kind: 'REVENUE',
            benchmarkAmount: Decimal6.from('2000000'), normalization: [], rawPlanningMateriality: Decimal6.from('20000'),
            planningMateriality: Decimal6.from('20000'), ratePercent: Decimal6.from('1'), performancePercent: Decimal6.from('75'), trivialPercent: Decimal6.from('5') }),
          status: approvedBy ? 'APPROVED' : 'DRAFT', calculatedBy: actorId, approvedBy, approvedAt: approvedBy ? approvalTime : null,
        } });
      };
      const publication1 = await seedPublication(1, importId, 'c');
      await seedAssessment(publication1.id, 'c');
      const independent = async () => (await engagementIdentity(engagementId)).readiness.planning.approvedMateriality;
      const ready = async () => (await engagementIdentity(engagementId)).readiness.planning.ready;
      assert.equal(await independent(), false, 'Membership alone cannot support a historical approval');
      const before = new Date(approvalTime.getTime() - 1);
      const after = new Date(approvalTime.getTime() + 1);
      await db.roleGrant.createMany({ data: [
        { ...grant, grantedAt: after },
        { ...grant, grantedAt: before, expiresAt: approvalTime },
        { ...grant, grantedAt: before, revokedAt: before, revokedBy: reviewerId },
      ] });
      assert.equal(await independent(), false, 'Future, expired and already revoked grants must not count');
      await db.roleGrant.create({ data: { ...grant, grantedAt: approvalTime, revokedAt: after, revokedBy: reviewerId } });
      assert.equal(await independent(), true, 'Authority at approval survives subsequent revocation');
      // A newer accepted version with no approved plan for it makes the plan stale and blocks fieldwork.
      const publication2 = await seedPublication(2, secondImportId, 'd');
      await assert.rejects(
        applyLifecycleCommand(engagementId, approverId, { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('01') }),
        /stale/i,
      );
      await seedAssessment(publication2.id, 'd');
      assert.equal(await ready(), true);
      await seedAssessment(publication2.id, 'd', null);
      assert.equal(await ready(), false);
      await assert.rejects(applyLifecycleCommand(engagementId, approverId, {
        command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('01') }), /latest calculation/);
      await seedAssessment(publication2.id, 'd', actorId);
      assert.equal(await ready(), false);
      await seedAssessment(publication2.id, 'd', approverId, 'USD');
      assert.equal(await ready(), false);
      await seedAssessment(publication2.id, 'b');
      assert.equal(await ready(), false, 'An approval hashed against another dataset cannot authorize fieldwork');
      await assert.rejects(applyLifecycleCommand(engagementId, approverId, {
        command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('01') }), /stale/i);
      const approvedBasis = await seedAssessment(publication2.id, 'd');
      assert.equal(await ready(), true);

      // Revision 2.3: the nine procedures due at planning approval are independently reviewed first.
      const planningGate = async () => (await lifecycleGates(engagementId)).commands.find(g => g.command === 'START_FIELDWORK')?.unmet.map(u => u.code);
      assert.deepEqual(await planningGate(), ['WORKPROGRAM_PLANNING_INCOMPLETE']);
      const server = await import('@auditsphere/server');
      await driveWorkprogram(server, { engagementId, preparerId: actorId, reviewerId, through: 'PLANNING_APPROVAL', skip: ['WF-01-09'] });
      await assert.rejects(applyLifecycleCommand(engagementId, approverId, {
        command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: randomUUID() }), /WORKPROGRAM_PLANNING_INCOMPLETE: 1 applicable procedures are not yet independently reviewed: WF-01-09/);
      await server.submitProcedureWork(actorId, engagementId, 'WF-01-09', {
        workPerformed: 'Planning memorandum prepared', evidenceReferences: ['WP-WF-01-09'], conclusion: 'Plan documented' });
      assert.deepEqual(await planningGate(), ['WORKPROGRAM_PLANNING_INCOMPLETE'], 'submitted is not reviewed');
      await assert.rejects(server.reviewProcedureWork(actorId, engagementId, 'WF-01-09', { decision: 'ACCEPT', rationale: 'Self review attempt' }),
        /cannot be performed by the preparer|authorized staff role/);
      await server.reviewProcedureWork(reviewerId, engagementId, 'WF-01-09', { decision: 'ACCEPT', rationale: 'Planning memorandum reviewed' });
      assert.deepEqual(await planningGate(), []);

      const hold = await db.engagementHold.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        kind: 'LEGAL', reason: 'Synthetic hold', createdAt: new Date() } });
      const heldGate = (await lifecycleGates(engagementId)).commands.find(g => g.command === 'START_FIELDWORK');
      assert.ok(heldGate?.unmet.some(reason => reason.code === 'ENGAGEMENT_HELD'));
      await assert.rejects(applyLifecycleCommand(engagementId, approverId, {
        command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('11'),
      }), /ENGAGEMENT_HELD/);
      assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'PORTAL_ACTIVE_PLANNING');
      await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
      await db.client.update({ where: { id: clientId }, data: { status: 'ARCHIVED' } });
      await assert.rejects(applyLifecycleCommand(engagementId, approverId, {
        command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('11'),
      }), /CLIENT_ARCHIVED/);
      await db.client.update({ where: { id: clientId }, data: { status: 'ACTIVE' } });

      const otherService = await db.engagement.create({ data: { firmId, clientId, name: 'Other service', serviceRoute: 'InternalAudit', state: 'PORTAL_ACTIVE_PLANNING' } });
      await db.membership.create({ data: { userId: approverId, firmId, clientId, engagementId: otherService.id, role: 'APPROVER' } });
      await db.roleGrant.create({ data: { userId: approverId, capability: 'LIFECYCLE_COMMAND', firmId, clientId, engagementId: otherService.id, grantedBy: approverId, reason: 'Service route fixture' } });
      assert.equal((await lifecycleGates(otherService.id)).commands[0]?.unmet[0]?.code, 'AUDIT_SERVICE_ROUTE_REQUIRED');
      await assert.rejects(applyLifecycleCommand(otherService.id, approverId, {
        command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: randomUUID(),
      }), /AUDIT_SERVICE_ROUTE_REQUIRED/);

      // The plan is otherwise ready. A risk added since the last read must block the locked command too.
      const { UnitOfWork, assessRiskBand, clearRiskBand, assignRiskOwner } = server;
      const { workflowEvidenceGate } = await import('../packages/server/src/modules/governance/public.js');
      const { procedurePlanDigest } = await import('../packages/server/src/modules/fieldwork/public.js');
      const rollback = new Error('Discard synthetic planning risk');
      await assert.rejects(db.$transaction(async tx => {
        const scope = { firmId, clientId, engagementId };
        const work = new UnitOfWork(tx);
        const risk = await tx.riskItem.create({ data: { ...scope, title: 'New risk before sign-off', createdBy: reviewerId,
          assertion: 'Existence', significanceDecision: 'SIGNIFICANT', drivers: 'New deposits', description: 'Unconfirmed cash', response: 'Confirm deposits' } });
        const preview = await workflowEvidenceGate(tx, scope, approverId);
        assert.equal(preview?.command, 'START_FIELDWORK');
        assert.ok(preview?.unmet.some(message => message.includes('risk assessments')));
        const idempotencyKey = randomUUID();
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, {
          command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey,
        }, work), /RED_RISK_CLEARANCE_MISSING/);
        assert.equal(await tx.commandReceipt.count({ where: { key: idempotencyKey } }), 0);
        assert.equal(await tx.engagementTransition.count({ where: { engagementId } }), 0);
        assert.equal((await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'PORTAL_ACTIVE_PLANNING');
        const schedule = { ...scope, periodEnd: new Date('2025-12-31'), statutoryFilingCutoff: new Date('2026-04-30'),
          fieldworkStartDate: new Date('2026-01-12'), draftReportDate: new Date('2026-02-10'), finalReportDate: new Date('2026-03-01'),
          archiveDeadlineDate: new Date('2026-04-30'), warnings: [], scheduledByUserId: approverId, scheduledAt: new Date() };
        const milestoneId = randomUUID();
        await tx.engagementMilestonePlan.create({ data: { ...schedule, id: randomUUID(), revision: 1n } });
        await tx.engagementMilestonePlan.create({ data: { ...schedule, id: milestoneId, revision: 2n } });
        const ownerId = randomUUID();
        await tx.user.create({ data: { id: ownerId, email: 'planning-owner@example.test', role: 'REVIEWER' } });
        await tx.membership.create({ data: { ...scope, userId: ownerId, role: 'REVIEWER' } });
        for (const [userId, grade, membershipRole] of [
          [ownerId, 'AUDIT_MANAGER', 'REVIEWER'], [approverId, 'ENGAGEMENT_PARTNER', 'APPROVER'],
        ] as const) {
          await tx.practiceStaffGradeAssignment.create({ data: { firmId, userId, grade, effectiveFrom: new Date('2020-01-01'), assignedBy: reviewerId } });
          await tx.engagementStaffAssignment.create({ data: { ...scope, id: randomUUID(), userId, staffingLevel: grade,
            membershipRole, assignedAt: new Date('2020-01-01'), assignedByUserId: reviewerId } });
        }
        for (const [userId, capability] of [
          [reviewerId, 'RISK_MANAGE'], [approverId, 'RISK_PARTNER_CLEAR'], [approverId, 'ENGAGEMENT_READ'], [ownerId, 'ENGAGEMENT_READ'],
        ] as const) {
          await tx.roleGrant.create({ data: { ...scope, userId, capability, grantedBy: reviewerId } });
        }
        const assessment = await assessRiskBand(reviewerId, engagementId, risk.id, { accountCode: '100', significant: true, fraudRisk: false }, work);
        const clearance = await clearRiskBand(approverId, engagementId, assessment.assessmentId, { note: 'Reviewed cash exposure' }, work);
        const start = { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey };
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, start, work), /RISK_OWNERS_MISSING/);
        const procedureId = randomUUID();
        await tx.retainedAuditProcedure.create({ data: { ...scope, id: procedureId, procedureCode: 'BANK-71',
          status: 'PLANNED', currentResultRevision: 0 } });
        await tx.retainedProcedureDefinition.create({ data: { procedureId, title: 'Bank deposits', effectiveTitle: 'Confirm deposits',
          effectiveWording: 'Trace bank confirmation', definitionRevision: 1, policyGeneration: 1n, applicabilityStatus: 'APPLICABLE' } });
        const owner = await assignRiskOwner(reviewerId, engagementId, risk.id, { ownerUserId: ownerId, ownerStaffingLevel: 'AuditManager' }, work);
        const excluded = randomUUID();
        await tx.retainedAuditProcedure.create({ data: { ...scope, id: excluded, procedureCode: 'BANK-72',
          status: 'PLANNED', currentResultRevision: 0 } });
        await tx.retainedProcedureDefinition.create({ data: { procedureId: excluded, title: 'Excluded test', effectiveTitle: 'Excluded test',
          effectiveWording: 'Excluded test', definitionRevision: 1, policyGeneration: 1n, applicabilityStatus: 'NA_APPROVED' } });
        await tx.procedureRiskLink.create({ data: { procedureId: excluded, riskId: risk.id, actorId: reviewerId, revision: 1n } });
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, start, work), /WORKPROGRAM_PLANNING_INCOMPLETE/);
        assert.equal(await tx.commandReceipt.count({ where: { key: idempotencyKey } }), 0);
        assert.equal(await tx.engagementTransition.count({ where: { engagementId } }), 0);
        await tx.procedureRiskLink.create({ data: { procedureId, riskId: risk.id, actorId: reviewerId, revision: 1n } });
        await applyLifecycleCommand(engagementId, approverId, start, work);
        const transition = await tx.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'START_FIELDWORK' } });
        const reviewerAssignment = await tx.engagementStaffAssignment.findFirstOrThrow({ where: { ...scope, userId: approverId } });
        assert.deepEqual((transition.evidence as { riskRouting: unknown }).riskRouting, [
          { riskId: risk.id, assessmentId: assessment.assessmentId, ownerAssignmentId: owner.assignmentId, clearanceId: clearance.clearanceId,
            reviewerUserId: approverId, reviewerAssignmentId: reviewerAssignment.id },
        ]);
        const snapshot = (transition.evidence as { planningApproval: Record<string, unknown> }).planningApproval;
        assert.deepEqual(snapshot.milestones, { id: milestoneId, revision: '2' });
        assert.deepEqual(snapshot.riskRouting, (transition.evidence as { riskRouting: unknown }).riskRouting);
        const assignments = await tx.engagementStaffAssignment.findMany({ where: scope, orderBy: { userId: 'asc' } });
        const grades = await tx.practiceStaffGradeAssignment.findMany({ where: { firmId } });
        assert.deepEqual(snapshot.staffing, assignments.map(a => ({ engagementAssignmentId: a.id,
          gradeAssignmentId: grades.find(g => g.userId === a.userId)!.id })));
        assert.equal(snapshot.procedurePlanDigest, await procedurePlanDigest(tx, scope));
        await tx.procedureRiskLink.create({ data: { procedureId, riskId: null, actorId: reviewerId, revision: 2n } });
        const { lifecycleRiskEvidence } = await import('../packages/server/src/modules/governance/lifecycle-risk-evidence.js');
        assert.deepEqual((await lifecycleRiskEvidence(tx, scope)).incompleteResponseIds, [risk.id]);
        const { evaluateEvidence } = await import('../packages/server/src/modules/governance/lifecycle.js');
        const current = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
        for (const command of ['REAPPROVE_PLAN', 'SUBMIT_FOR_REVIEW'] as const) {
          const gate = await evaluateEvidence(tx, current, command, approverId);
          assert.ok(gate.unmet.some(item => item.code === 'WORKPROGRAM_PLANNING_INCOMPLETE' && item.message.includes('significant risk')));
          assert.equal(gate.planDigest, undefined);
        }
        assert.notEqual(snapshot.procedurePlanDigest, await procedurePlanDigest(tx, scope));
        const native = await tx.auditWorkprogramProcedure.findFirstOrThrow({ where: { ...scope, procedureCode: 'WF-02-01' } });
        await tx.workprogramRiskLink.create({ data: { procedureId: native.id, riskId: risk.id, actorId: reviewerId, revision: 1n } });
        const nativeReview = await evaluateEvidence(tx, current, 'REAPPROVE_PLAN', approverId);
        assert.deepEqual(nativeReview.unmet, []);
        assert.ok(nativeReview.planDigest);
        const submission = await evaluateEvidence(tx, current, 'SUBMIT_FOR_REVIEW', approverId);
        assert.ok(submission.unmet.some(item => item.code === 'PLANNING_IMPACT_REVIEW_REQUIRED'));
        await tx.workprogramRiskLink.create({ data: { procedureId: native.id, riskId: null, actorId: reviewerId, revision: 2n } });
        assert.deepEqual((await lifecycleRiskEvidence(tx, scope)).incompleteResponseIds, [risk.id]);
        await tx.procedureRiskLink.create({ data: { procedureId, riskId: risk.id, actorId: reviewerId, revision: 3n } });
        const relinked = await procedurePlanDigest(tx, scope);
        assert.deepEqual((await lifecycleRiskEvidence(tx, scope)).incompleteResponseIds, []);
        assert.notEqual(snapshot.procedurePlanDigest, relinked, 'relinking the same risk is a new decision');
        await tx.auditProcedureTailoring.create({ data: { ...scope, id: randomUUID(), procedureId, sourceType: 'RETAINED',
          commandId: randomUUID(), definitionRevision: 2, title: 'Confirm deposits', previousWording: 'Trace bank confirmation',
          customWording: 'Trace every bank confirmation', rationale: 'Additional deposits identified', actorUserId: reviewerId } });
        assert.notEqual(relinked, await procedurePlanDigest(tx, scope));
        await tx.roleGrant.updateMany({ where: { ...scope, userId: approverId, capability: 'RISK_PARTNER_CLEAR' },
          data: { revokedAt: new Date(), revokedBy: reviewerId } });
        const revoked = await lifecycleRiskEvidence(tx, scope);
        assert.deepEqual(revoked.clearanceIds, [clearance.clearanceId], 'historical clearance is preserved');
        assert.deepEqual(revoked.missingReviewerIds, [risk.id]);
        const blockedReview = await evaluateEvidence(tx, current, 'REAPPROVE_PLAN', approverId);
        assert.equal(blockedReview.planDigest, undefined);
        assert.ok(blockedReview.unmet.some(item => item.message.includes('independent of its assessor')));
        throw rollback;
      }), error => error === rollback);

      const startGate = (await lifecycleGates(engagementId, approverId)).commands.find(g => g.command === 'START_FIELDWORK');
      assert.ok(startGate?.planDigest);
      const reviewedStart = { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('01'), expectedPlanDigest: startGate.planDigest };
      await assert.rejects(applyLifecycleCommand(engagementId, approverId, { ...reviewedStart, expectedPlanDigest: '0'.repeat(64) }),
        /Planning inputs changed/);
      const started = await applyLifecycleCommand(engagementId, approverId, reviewedStart);
      assert.deepEqual(started, { state: 'FIELDWORK_EXECUTION', version: 2 });

      const approval = await db.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'START_FIELDWORK' } });
      const manifest = (approval.evidence as { planningApproval: Record<string, unknown> }).planningApproval;
      assert.equal(approval.actorId, approverId);
      assert.equal(approval.version, 1);
      assert.equal(manifest.schemaVersion, 1);
      assert.equal(manifest.engagementId, engagementId);
      assert.equal(manifest.acceptedLetter, null);
      assert.equal(manifest.milestones, null);
      assert.deepEqual(manifest.staffing, []);
      assert.deepEqual(manifest.riskRouting, []);
      assert.equal(manifest.qualitativeRiskDigest, null);
      assert.deepEqual(manifest.source, { publicationId: publication2.id, importId: secondImportId, sequence: 2,
        taxonomyVersionId: taxonomy.id, mappingApprovalId: publication2.mappingApprovalId, digest: 'd'.repeat(64) });
      assert.deepEqual(manifest.materiality, { assessmentId: approvedBasis.id, inputHash: approvedBasis.inputHash, policyVersion: materialityPolicyVersion });
      const { loadWorkprogramReadiness } = await import('../packages/server/src/modules/fieldwork/public.js');
      const program = await loadWorkprogramReadiness(db, { firmId, clientId, engagementId });
      assert.deepEqual(manifest.workprogram, { ...program.adoption, stateDigest: program.stateDigest, reviewed: 9 });
      const audit = await db.auditEvent.findFirstOrThrow({ where: { engagementId, action: 'LIFECYCLE_START_FIELDWORK' } });
      assert.deepEqual((audit.payload as { planningApproval: unknown }).planningApproval, manifest);

      // Simulate an earlier approval with a different qualitative register.
      // Compare only that digest and keep the actual committed start unchanged.
      const discardRisk = new Error('discard qualitative risk snapshot');
      await assert.rejects(db.$transaction(async tx => {
        const { evaluateEvidence } = await import('../packages/server/src/modules/governance/lifecycle.js');
        const current = await tx.engagement.update({ where: { id: engagementId }, data: { version: 3 } });
        await tx.engagementTransition.create({ data: { engagementId, actorId: approverId, version: 2,
          command: 'REAPPROVE_PLAN', fromState: current.state, toState: current.state,
          evidence: { planningApproval: { ...manifest, qualitativeRiskDigest: 'a'.repeat(64) } as Prisma.InputJsonObject },
        } });
        const review = await evaluateEvidence(tx, current, 'REAPPROVE_PLAN', approverId);
        assert.deepEqual(review.changedPlanSections, ['risks']);
        const submission = await evaluateEvidence(tx, current, 'SUBMIT_FOR_REVIEW', actorId);
        assert.equal(submission.unmet[0]?.code, 'PLANNING_IMPACT_REVIEW_REQUIRED');
        throw discardRisk;
      }, { timeout: 20000 }), error => error === discardRisk);

      // Read the real committed start through the signed-in staff progress entry
      // point. The reader does not receive command authority or change any rows.
      const progressViewerId = randomUUID();
      await db.user.create({ data: { id: progressViewerId, email: 'lifecycle-progress@example.test', role: 'APPROVER' } });
      await db.membership.create({ data: { userId: progressViewerId, firmId, clientId, engagementId, role: 'APPROVER' } });
      await db.roleGrant.createMany({ data: ['PRACTICE_READ', 'ENGAGEMENT_READ', 'FIELDWORK_WRITE'].map(capability => ({
        userId: progressViewerId, capability, firmId, grantedBy: approverId, reason: 'Lifecycle progress fixture',
      })) });
      const { createProgressHttpApp } = await import('../apps/api/tests/progress-http-fixture.js');
      const http = await createProgressHttpApp();
      app = http.app;
      const { origin } = http;
      const { sessionToken } = await server.createStaffSession(progressViewerId);
      const cookie = `auditsphere_session=${sessionToken}`;
      const progress = () => fetch(`${origin}/api/ui/engagements/${engagementId}/progress`, { headers: { cookie } });
      const progressResponse = await progress();
      assert.equal(progressResponse.status, 200, await progressResponse.clone().text());
      assert.equal(progressResponse.headers.get('cache-control'), 'no-store');
      const readback = await progressResponse.json();
      const submission = (await lifecycleGates(engagementId, progressViewerId)).commands.find(gate => gate.command === 'SUBMIT_FOR_REVIEW');
      assert.ok(submission);
      assert.ok(submission.unmet.some(item => item.code === 'WORKPROGRAM_SUBMISSIONS_MISSING'));
      assert.deepEqual([readback.canonicalStage, readback.stageLabel, readback.stageIndex, readback.phase,
        readback.gateOpen, readback.percentComplete, readback.steps, readback.gates, readback.nextActionLink],
      ['FIELDWORK_EXECUTION', 'Fieldwork Execution', 6, 'Audit fieldwork', true, null, [],
        submission.unmet.map(item => item.message), `/app/engagements/${engagementId}/audit-fieldwork`]);
      assert.equal(await db.engagementTransition.count({ where: { engagementId } }), 1, 'reading progress never writes a transition');

      // Changing just one scope field must not relabel an earlier start as approved for that scope.
      const renewal = (sections: string) => 'Partner impact review is required for changes to ' + sections;
      const approvedScope = { periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), serviceProfileId: null };
      for (const change of [{ periodStart: new Date('2026-02-01') }, { periodEnd: new Date('2026-11-30') }, { serviceProfileId: 'alternative' }]) {
        await db.engagement.update({ where: { id: engagementId }, data: { ...approvedScope, ...change } });
        const gate = (await lifecycleGates(engagementId, approverId)).commands.find(g => g.command === 'REAPPROVE_PLAN');
        assert.deepEqual(gate?.changedPlanSections, ['scope']);
        assert.match(gate?.planDigest ?? '', /^[a-f0-9]{64}$/);
        const changed = await progress();
        assert.equal(changed.status, 200);
        assert.ok((await changed.json()).gates.includes(renewal('scope')), 'changed ' + Object.keys(change)[0] + ' must ask for a renewed plan before fieldwork goes on');
      }
      await db.engagement.update({ where: { id: engagementId }, data: approvedScope });
      assert.equal((await progress()).status, 200, 'the original approved scope remains readable');
      assert.deepEqual((await db.engagementTransition.findUniqueOrThrow({ where: { id: approval.id } })).evidence, approval.evidence);

      // Exercise the production projection in an isolated transaction so the
      // materiality replacement below still tests an otherwise unchanged plan.
      const { progressSnapshot } = await import('../packages/server/src/modules/commercial/engagement-lifecycle-ui.js');
      const viewer = await server.resolveStaffSession(sessionToken);
      assert.ok(viewer);
      const discardTailoring = new Error('Discard changed procedure wording');
      await assert.rejects(db.$transaction(async tx => {
        assert.ok((await progressSnapshot(tx, viewer, engagementId)).result);
        const procedure = await tx.auditWorkprogramProcedure.findFirstOrThrow({ where: { engagementId, procedureCode: 'WF-02-03' } });
        await tx.auditProcedureTailoring.create({ data: { firmId, clientId, engagementId, id: randomUUID(), procedureId: procedure.id,
          sourceType: 'WORKPROGRAM', commandId: randomUUID(), definitionRevision: 2, title: procedure.title,
          previousWording: procedure.title, customWording: 'Obtain confirmations for every account',
          rationale: 'Changed account population', actorUserId: reviewerId } });
        assert.ok((await progressSnapshot(tx, viewer, engagementId)).result?.gates.includes(renewal('procedures')), 'a wording change suspends reliance on the plan');
        const { evaluateEvidence } = await import('../packages/server/src/modules/governance/lifecycle.js');
        const review = async () => evaluateEvidence(tx, await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } }), 'REAPPROVE_PLAN', approverId);
        const changed = await review();
        assert.deepEqual(changed.changedPlanSections, ['procedures']);
        assert.ok(changed.planDigest);
        const work = new UnitOfWork(tx);
        const renew = { command: 'REAPPROVE_PLAN', expectedVersion: 2, idempotencyKey: randomUUID(),
          reason: 'Reviewed revised confirmations and scope', expectedPlanDigest: changed.planDigest };
        await assert.rejects(applyLifecycleCommand(engagementId, reviewerId, renew, work), /authorized staff role/);
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, renew, work), /effective engagement Partner/);
        await tx.practiceStaffGradeAssignment.create({ data: { firmId, userId: approverId, grade: 'ENGAGEMENT_PARTNER',
          effectiveFrom: new Date('2020-01-01'), assignedBy: reviewerId } });
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, renew, work), /effective engagement Partner/);
        const renewalAssignment = randomUUID();
        await tx.engagementStaffAssignment.create({ data: { id: renewalAssignment, firmId, clientId, engagementId,
          userId: approverId, staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER',
          assignedAt: new Date('2020-01-01'), assignedByUserId: reviewerId } });
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, { ...renew, reason: undefined }, work), /reason is required/);
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, { ...renew, expectedPlanDigest: undefined }, work), /Planning inputs changed/);
        await assert.rejects(applyLifecycleCommand(engagementId, actorId, {
          command: 'SUBMIT_FOR_REVIEW', expectedVersion: 2, idempotencyKey: randomUUID(),
        }, work), /PLANNING_IMPACT_REVIEW_REQUIRED/);
        await tx.engagement.update({ where: { id: engagementId }, data: { periodStart: new Date('2026-01-02') } });
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, renew, work), /Planning inputs changed/);
        assert.equal(await tx.commandReceipt.count({ where: { key: renew.idempotencyKey } }), 0);
        const updated = await review();
        assert.deepEqual(updated.changedPlanSections, ['scope', 'procedures']);
        const approvedChange = { ...renew, expectedPlanDigest: updated.planDigest };
        const result = await applyLifecycleCommand(engagementId, approverId, approvedChange, work);
        assert.deepEqual(result, { state: 'FIELDWORK_EXECUTION', version: 3 });
        assert.deepEqual(await applyLifecycleCommand(engagementId, approverId, approvedChange, work), result);
        assert.equal((await review()).unmet[0]?.code, 'PLANNING_UNCHANGED');
        const history = await tx.engagementTransition.findMany({ where: { engagementId }, orderBy: { version: 'asc' } });
        assert.equal(history.length, 2);
        assert.deepEqual(history[0]!.evidence, approval.evidence);
        assert.equal((history[1]!.evidence as { previousApprovalId: string }).previousApprovalId, approval.id);
        assert.ok((await progressSnapshot(tx, viewer, engagementId)).result, 'new Partner decision restores progress');
        assert.equal((history[1]!.evidence as { renewalAssignmentId: string }).renewalAssignmentId, renewalAssignment);
        const renewals = await tx.auditEvent.findMany({ where: { engagementId, action: 'LIFECYCLE_REAPPROVE_PLAN' } });
        assert.equal(renewals.length, 1);
        assert.equal((renewals[0]!.payload as { renewalAssignmentId: string }).renewalAssignmentId, renewalAssignment);
        await tx.engagementStaffAssignment.update({ where: { id: renewalAssignment },
          data: { revokedAt: new Date(), revokedByUserId: reviewerId } });
        await assert.rejects(applyLifecycleCommand(engagementId, approverId, approvedChange, work), /effective engagement Partner/);
        throw discardTailoring;
      }, { timeout: 20000 }), error => error === discardTailoring);

      // Replaying the same authorized command returns the stored outcome and writes nothing new.
      const replayed = await applyLifecycleCommand(engagementId, approverId, reviewedStart);
      assert.deepEqual(replayed, started);

      // Same key, different content is a conflict, not a silent second transition.
      await assert.rejects(
        applyLifecycleCommand(engagementId, actorId, { command: 'SUBMIT_FOR_REVIEW', expectedVersion: 2, idempotencyKey: key('01') }),
        /idempotency/i,
      );

      // nextState() order is not authorization: submitting from fieldwork is allowed, restarting is not.
      await assert.rejects(
        applyLifecycleCommand(engagementId, approverId, { command: 'START_FIELDWORK', expectedVersion: 2, idempotencyKey: key('02') }),
        /not valid from FIELDWORK_EXECUTION/,
      );

      await assert.rejects(
        applyLifecycleCommand(engagementId, actorId, { command: 'SUBMIT_FOR_REVIEW', expectedVersion: 2, idempotencyKey: key('03') }),
        /WORKPROGRAM_SUBMISSIONS_MISSING/,
      );
      await seedAssessment(publication2.id, 'd', null);
      const submissionGate = (await lifecycleGates(engagementId)).commands.find(g => g.command === 'SUBMIT_FOR_REVIEW');
      const staleProgress = await progress();
      assert.equal(staleProgress.status, 200);
      const missing = submissionGate?.unmet.find(reason => reason.code === 'APPROVED_MATERIALITY_MISSING');
      assert.ok(missing);
      assert.ok((await staleProgress.json()).gates.includes(missing.message));
      await assert.rejects(applyLifecycleCommand(engagementId, actorId, {
        command: 'SUBMIT_FOR_REVIEW', expectedVersion: 2, idempotencyKey: key('03'),
      }), /APPROVED_MATERIALITY_MISSING/);
      assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'FIELDWORK_EXECUTION');

      // Seed the review state as a database fixture so the rework edge is tested while its
      // assigned-procedure submission workflow remains owned by T091.
      await db.engagement.update({ where: { id: engagementId }, data: { state: 'MANAGERIAL_REVIEW', version: 3 } });
      const approveManager = { command: 'APPROVE_MANAGER_REVIEW', expectedVersion: 3, idempotencyKey: randomUUID() };
      const managerReasons = async () => {
        const gate = (await lifecycleGates(engagementId, reviewerId)).commands.find(x => x.command === approveManager.command);
        assert.ok(gate);
        assert.equal(gate.ready, false);
        return gate.unmet.map(x => x.code);
      };
      assert.ok((await managerReasons()).includes('APPROVED_MATERIALITY_MISSING'), 'A newer draft cannot borrow the earlier approval at manager review');
      await assert.rejects(applyLifecycleCommand(engagementId, reviewerId, approveManager), /APPROVED_MATERIALITY_MISSING/);
      await seedAssessment(publication2.id, 'd');
      // The replacement is independently approved, but the Partner approved the previous assessment.
      assert.deepEqual(await managerReasons(), ['PLANNING_IMPACT_REVIEW_REQUIRED', 'WORKPROGRAM_SUBMISSIONS_MISSING',
        'SRM_NOT_COMPILED', 'CRITICAL_CONFIRMATIONS_PENDING']);
      await assert.rejects(applyLifecycleCommand(engagementId, reviewerId, approveManager), /PLANNING_IMPACT_REVIEW_REQUIRED.*materiality/);

      // Replace the fixture's one finalized import atomically. Leave the historical
      // approval in place so the gate must detect stale provenance, not only invalidation.
      const replacementImport = await db.$transaction(async (tx) => {
        await tx.tbImport.update({ where: { id: secondImportId }, data: { status: 'SUPERSEDED', version: { increment: 1 } } });
        return tx.tbImport.create({ data: { firmId, clientId, engagementId, documentId,
          sha256: 'e'.repeat(64), status: 'FINALIZED', rowCount: 2 } });
      });
      await seedPublication(3, replacementImport.id, 'e');
      assert.ok((await managerReasons()).includes('MATERIALITY_STALE'), 'A subsequent accepted balance invalidates the manager review basis');
      await assert.rejects(applyLifecycleCommand(engagementId, reviewerId, approveManager), /MATERIALITY_STALE/);
      assert.equal(await db.commandReceipt.count({ where: { key: approveManager.idempotencyKey } }), 0);
      assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'APPROVE_MANAGER_REVIEW' } }), 0);
      assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { state: true, version: true } }),
        { state: 'MANAGERIAL_REVIEW', version: 3 });

      await assert.rejects(
        applyLifecycleCommand(engagementId, reviewerId, { command: 'RETURN_FOR_REWORK', expectedVersion: 3, idempotencyKey: key('04') }),
        /reason is required/i,
      );
      const returned = await applyLifecycleCommand(engagementId, reviewerId, { command: 'RETURN_FOR_REWORK', expectedVersion: 3, idempotencyKey: key('05'), reason: 'Bank confirmation still outstanding' });
      assert.deepEqual(returned, { state: 'FIELDWORK_EXECUTION', version: 4 });

      // A stale aggregate version cannot overwrite a newer decision.
      await assert.rejects(
        applyLifecycleCommand(engagementId, actorId, { command: 'SUBMIT_FOR_REVIEW', expectedVersion: 3, idempotencyKey: key('06') }),
        /changed; reload/,
      );

      const managerEngagementId = '13131313-1313-4313-8313-131313131313';
      await db.engagement.create({ data: { id: managerEngagementId, firmId, clientId, name: 'Manager review gates', serviceRoute: 'FinancialStatementAudit', state: 'MANAGERIAL_REVIEW' } });
      await db.membership.create({ data: { userId: reviewerId, firmId, clientId, engagementId: managerEngagementId, role: 'REVIEWER' } });
      await db.roleGrant.create({ data: { userId: reviewerId, capability: 'LIFECYCLE_COMMAND', firmId, clientId, engagementId: managerEngagementId, grantedBy: reviewerId, reason: 'review gate test' } });
      await db.reviewNote.create({ data: { firmId, clientId, engagementId: managerEngagementId, workpackage: 'Planning', body: 'Resolve before manager approval', raisedBy: actorId } });
      const gateResponse = await lifecycleGates(managerEngagementId);
      const managerApprovalGate = gateResponse.commands.find((gate) => gate.command === 'APPROVE_MANAGER_REVIEW');
      assert.ok(managerApprovalGate);
      assert.equal(managerApprovalGate.ready, false);
      assert.deepEqual(managerApprovalGate.unmet.map((gate) => gate.code), ['OPEN_REVIEW_NOTES', 'APPROVED_MATERIALITY_MISSING', 'WORKPROGRAM_SUBMISSIONS_MISSING', 'SRM_NOT_COMPILED', 'CRITICAL_CONFIRMATIONS_PENDING']);
      await assert.rejects(
        applyLifecycleCommand(managerEngagementId, reviewerId, { command: 'APPROVE_MANAGER_REVIEW', expectedVersion: 1, idempotencyKey: key('10') }),
        /OPEN_REVIEW_NOTES/,
      );

      await db.roleGrant.create({ data: { userId: approverId, capability: 'LIFECYCLE_COMMAND', firmId, clientId, engagementId, grantedBy: approverId, reason: 'rejection outcome test' } });

      // Exercise the real command service against every state/command pair. Invalid jumps are
      // denied after authorization; each declared edge reaches its own evidence or reason guard.
      const renewalPartner = randomUUID();
      await db.user.create({ data: { id: renewalPartner, email: 'renewal-matrix@example.test', role: 'APPROVER' } });
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: renewalPartner, grade: 'ENGAGEMENT_PARTNER',
        effectiveFrom: new Date('2020-01-01'), assignedBy: reviewerId } });
      // Renewing the plan and sending back work that is with the Partner need the assigned Partner.
      const partnerOnly = (command: string, state: string) => command === 'REAPPROVE_PLAN' ||
        (command === 'RETURN_FOR_REWORK' && ['PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'].includes(state));
      async function matrixActor(command: string, target: string, state: string) {
        if (!partnerOnly(command, state)) return approverId;
        const scope = { firmId, clientId, engagementId: target, userId: renewalPartner };
        await db.membership.create({ data: { ...scope, role: 'APPROVER' } });
        await db.roleGrant.create({ data: { ...scope, capability: 'LIFECYCLE_COMMAND', grantedBy: reviewerId } });
        await db.engagementStaffAssignment.create({ data: { ...scope, id: randomUUID(), staffingLevel: 'ENGAGEMENT_PARTNER',
          membershipRole: 'APPROVER', assignedAt: new Date('2020-01-01'), assignedByUserId: reviewerId } });
        return renewalPartner;
      }
      const commandNames = Object.keys(transitions) as Array<keyof typeof transitions>;
      const expectedMissingEvidence: Partial<Record<keyof typeof transitions, string>> = {
        OPEN_PROPOSAL: 'PROPOSAL_NOT_DRAFTED',
        DISPATCH_PROPOSAL: 'PROPOSAL_NOT_PRESENTED',
        ISSUE_ENGAGEMENT_LETTER: 'CLIENT_ACCEPTANCE_MISSING',
        ACTIVATE_PORTAL: 'ADVANCE_INVOICE_MISSING',
        START_FIELDWORK: 'FINALIZED_TRIAL_BALANCE_MISSING',
        REAPPROVE_PLAN: 'PLANNING_APPROVAL_MISSING',
        SUBMIT_FOR_REVIEW: 'FINALIZED_TRIAL_BALANCE_MISSING',
        APPROVE_MANAGER_REVIEW: 'APPROVED_MATERIALITY_MISSING',
        AUTHORIZE_FINAL_REPORT: 'REPORT_PARTNER_AUTHORITY_REQUIRED',
        RELEASE_FINAL_PACKAGE: 'SIGNED_LOR_MISSING',
        LOCK_ARCHIVE: 'ARCHIVE_DEADLINE_OR_PARTNER_LOCK_REQUIRED',
      };
      for (const [stateIndex, state] of lifecycleStates.entries()) {
        const matrixEngagementId = randomUUID();
        await db.engagement.create({ data: {
          id: matrixEngagementId,
          firmId,
          clientId,
          name: `Transition guard matrix ${state}`, serviceRoute: 'FinancialStatementAudit',
          state,
        } });
        await db.membership.create({ data: {
          userId: approverId,
          firmId,
          clientId,
          engagementId: matrixEngagementId,
          role: 'APPROVER',
        } });
        await db.roleGrant.create({ data: {
          userId: approverId,
          capability: 'LIFECYCLE_COMMAND',
          firmId,
          clientId,
          engagementId: matrixEngagementId,
          grantedBy: approverId,
          reason: 'Exhaustive lifecycle source-state guard test',
        } });

        const allowed = commandNames.filter(command => transitions[command].from.includes(state));
        assert.deepEqual(permittedCommands(state), allowed, `permitted commands from ${state}`);
        for (const command of commandNames.filter(candidate => !allowed.includes(candidate))) {
          await assert.rejects(
            applyLifecycleCommand(matrixEngagementId, await matrixActor(command, matrixEngagementId, state), {
              command,
              expectedVersion: 1,
              idempotencyKey: randomUUID(),
              ...(transitions[command].requiresReason ? { reason: 'Guard matrix denied-jump case' } : {}),
            }),
            (error: { message?: string }) => Boolean(error.message?.includes(`not valid from ${state}`)),
            `${command} must be denied from ${state}`,
          );
        }

        const preview = await lifecycleGates(matrixEngagementId);
        const previewByCommand = new Map(preview.commands.map(gate => [gate.command, gate]));
        for (const command of allowed) {
          const gate = previewByCommand.get(command);
          assert.ok(gate, `missing ${command} gate from ${state}`);
          const expectedCode = expectedMissingEvidence[command];
          if (expectedCode) {
            assert.equal(gate.ready, false, `${command} cannot advance without its required evidence`);
            assert.ok(gate.unmet.some(reason => reason.code === expectedCode), `${command} gate must identify ${expectedCode}`);
          } else {
            assert.equal(gate.ready, true, `${command} has no outstanding lifecycle evidence in this fixture`);
          }
        }

        // Each permitted command needs its own aggregate: a successful edge changes the
        // source state, so subsequent edge checks must not share this engagement.
        for (const command of allowed) {
          const commandEngagementId = randomUUID();
          await db.engagement.create({ data: {
            id: commandEngagementId,
            firmId,
            clientId,
            name: `Transition command ${command} from ${state}`, serviceRoute: 'FinancialStatementAudit',
            state,
          } });
          await db.membership.create({ data: {
            userId: approverId,
            firmId,
            clientId,
            engagementId: commandEngagementId,
            role: 'APPROVER',
          } });
          await db.roleGrant.create({ data: {
            userId: approverId,
            capability: 'LIFECYCLE_COMMAND',
            firmId,
            clientId,
            engagementId: commandEngagementId,
            grantedBy: approverId,
            reason: 'Isolated lifecycle edge fixture',
          } });
          const definition = transitions[command];
          const expectedCode = expectedMissingEvidence[command];
          const input = {
            command,
            expectedVersion: 1,
            idempotencyKey: randomUUID(),
            ...(definition.requiresReason ? { reason: `Transition guard matrix ${stateIndex}/${state}` } : {}),
          };
          if (expectedCode) {
            await assert.rejects(
              applyLifecycleCommand(commandEngagementId, await matrixActor(command, commandEngagementId, state), input),
              (error: { message?: string }) => Boolean(error.message?.includes(expectedCode)),
              `${command} from ${state} must be evidence-gated by ${expectedCode}`,
            );
            if (command === 'RELEASE_FINAL_PACKAGE') {
              const unchanged = await db.engagement.findUniqueOrThrow({
                where: { id: commandEngagementId },
                select: { state: true, version: true },
              });
              assert.deepEqual(unchanged, { state, version: 1 }, 'blocked package release must not advance lifecycle state or version');
              assert.equal(
                await db.engagementTransition.count({ where: { engagementId: commandEngagementId } }),
                0,
                'blocked package release must not append transition history',
              );
            }
          } else {
            if (command === 'RETURN_FOR_REWORK' && partnerOnly(command, state))
              await assert.rejects(applyLifecycleCommand(commandEngagementId, approverId, input), /engagement Partner assignment/);
            const result = await applyLifecycleCommand(commandEngagementId, await matrixActor(command, commandEngagementId, state), input);
            assert.ok(result && typeof result === 'object' && !Array.isArray(result), `${command} returns an object outcome`);
            const outcome = result as { state: string; version: number };
            assert.equal(outcome.state, definition.to, `${command} target from ${state}`);
            assert.equal(outcome.version, 2, `${command} increments the engagement version from ${state}`);
          }
        }
      }

      // A synthetic historical release lets the manual-lock authority boundary be tested
      // independently of the still-blocked final-package workflow.
      const archiveId = randomUUID();
      await db.engagement.create({ data: { id: archiveId, firmId, clientId, name: 'Archive lock fixture', state: 'COMPLIANCE_COUNTDOWN' } });
      await db.membership.create({ data: { userId: approverId, firmId, clientId, engagementId: archiveId, role: 'APPROVER' } });
      await db.roleGrant.create({ data: { userId: approverId, capability: 'LIFECYCLE_COMMAND', firmId, clientId, engagementId: archiveId, grantedBy: approverId, reason: 'Archive fixture' } });
      await db.engagementTransition.create({ data: { engagementId: archiveId, command: 'RELEASE_FINAL_PACKAGE', fromState: 'DELIVERABLE_RELEASE', toState: 'COMPLIANCE_COUNTDOWN', actorId: approverId, evidence: {}, version: 1 } });
      const lock = { command: 'LOCK_ARCHIVE', expectedVersion: 1, idempotencyKey: randomUUID(), reason: 'Synthetic early lock' };
      assert.equal((await lifecycleGates(archiveId, approverId)).commands[0]?.ready, false);
      await assert.rejects(applyLifecycleCommand(archiveId, approverId, lock), /effective engagement Partner/);
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: approverId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2000-01-01'), assignedBy: approverId } });
      assert.equal((await lifecycleGates(archiveId, approverId)).commands[0]?.ready, false, 'a firm grade alone does not assign an engagement Partner');
      await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId: archiveId,
        userId: approverId, staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER', assignedAt: new Date(), assignedByUserId: reviewerId } });
      assert.equal((await lifecycleGates(archiveId, approverId)).commands[0]?.ready, true);
      assert.deepEqual(await applyLifecycleCommand(archiveId, approverId, lock), { state: 'ARCHIVED_READ_ONLY', version: 2 });
      assert.deepEqual(await applyLifecycleCommand(archiveId, approverId, lock), { state: 'ARCHIVED_READ_ONLY', version: 2 });
      const locked = await db.engagementTransition.findFirstOrThrow({ where: { engagementId: archiveId, command: 'LOCK_ARCHIVE' } });
      assert.ok((locked.evidence as { finalReleaseTransitionId?: string }).finalReleaseTransitionId);

      // The existing fixture Partner is staffed on the archive engagement, not this one.
      // A firm grade, live command grant and APPROVER membership still cannot authorize this report.
      const reportId = randomUUID(), assignmentId = randomUUID();
      await db.engagement.create({ data: { id: reportId, firmId, clientId, serviceRoute: 'FinancialStatementAudit',
        name: 'Independent report authority fixture only', state: 'PARTNER_APPROVAL' } });
      await db.membership.create({ data: { userId: approverId, firmId, clientId, engagementId: reportId, role: 'APPROVER' } });
      await db.roleGrant.create({ data: { userId: approverId, capability: 'LIFECYCLE_COMMAND', firmId, clientId,
        engagementId: reportId, grantedBy: reviewerId, reason: 'Report authority fixture' } });
      // Procedure evidence is complete, so the gates below isolate Partner authority and report evidence.
      await db.membership.create({ data: { userId: reviewerId, firmId, clientId, engagementId: reportId, role: 'REVIEWER' } });
      await db.roleGrant.create({ data: { userId: reviewerId, capability: 'LIFECYCLE_COMMAND', firmId, clientId,
        engagementId: reportId, grantedBy: approverId, reason: 'Report workprogram fixture' } });
      await driveWorkprogram(await import('@auditsphere/server'), {
        engagementId: reportId, preparerId: reviewerId, reviewerId: approverId, through: 'PRE_SIGNING_REVIEW',
      });
      const authorizeReport = { command: 'AUTHORIZE_FINAL_REPORT', expectedVersion: 1, idempotencyKey: randomUUID() };
      const reportGate = async (asUser?: string) => {
        const gate = (await lifecycleGates(reportId, asUser)).commands.find((c) => c.command === 'AUTHORIZE_FINAL_REPORT');
        assert.ok(gate);
        assert.equal(gate.ready, false);
        return gate.unmet.map((reason) => reason.code);
      };
      assert.deepEqual(await reportGate(), ['REPORT_PARTNER_AUTHORITY_REQUIRED']);
      assert.deepEqual(await reportGate(approverId), ['REPORT_PARTNER_AUTHORITY_REQUIRED']);
      await assert.rejects(applyLifecycleCommand(reportId, approverId, authorizeReport), /REPORT_PARTNER_AUTHORITY_REQUIRED/);

      await db.engagementStaffAssignment.create({ data: { id: assignmentId, firmId, clientId, engagementId: reportId,
        userId: approverId, staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER',
        assignedAt: new Date(), assignedByUserId: reviewerId } });
      // The Partner's EQR applicability decision (no review required) isolates report evidence below.
      await recordEqrApplicability(await import('@auditsphere/server'), { engagementId: reportId, partnerId: approverId });
      // R23-D03: the internal audit opened above for the same client also blocks the report. It is returned to draft here.
      assert.deepEqual(await reportGate(approverId), ['APPROVED_MATERIALITY_MISSING', 'REPORT_OPINION_MISSING', 'PARTNER_IMAGE_APPROVAL_MISSING', 'STATEMENTS_MISSING', 'SIGNED_LOR_MISSING', 'SERVICE_INDEPENDENCE_UNRESOLVED']);
      await db.engagement.update({ where: { id: otherService.id }, data: { state: 'LEAD_INGESTION' } });
      assert.deepEqual(await reportGate(approverId), ['APPROVED_MATERIALITY_MISSING', 'REPORT_OPINION_MISSING', 'PARTNER_IMAGE_APPROVAL_MISSING', 'STATEMENTS_MISSING', 'SIGNED_LOR_MISSING'],
        'the assigned Partner cannot use the other engagement’s materiality approval');
      await assert.rejects(applyLifecycleCommand(reportId, approverId, authorizeReport), /APPROVED_MATERIALITY_MISSING/);

      const reportDocument = await db.document.create({ data: { engagementId: reportId, key: 'lifecycle/report-balance.csv',
        sha256: 'f'.repeat(64), filename: 'report-balance.csv' } });
      const reportImport = await db.tbImport.create({ data: { firmId, clientId, engagementId: reportId,
        documentId: reportDocument.id, sha256: 'f'.repeat(64), status: 'FINALIZED', rowCount: 2 } });
      await db.roleGrant.create({ data: { ...grant, engagementId: reportId, grantedAt: before, reason: 'Scoped historical report materiality approval' } });
      const reportPublication = await seedPublication(1, reportImport.id, 'f', reportId);
      await seedAssessment(reportPublication.id, 'f', approverId, 'QAR', reportId);
      assert.deepEqual(await reportGate(approverId), ['REPORT_OPINION_MISSING', 'PARTNER_IMAGE_APPROVAL_MISSING', 'STATEMENTS_MISSING', 'SIGNED_LOR_MISSING'],
        'current materiality satisfies only its own prerequisite; the manager engagement’s open note does not leak');
      // The reviewer's REVIEWER membership on this engagement was created for the workprogram fixture above.
      for (const [userId, capability] of [
        [reviewerId, 'REVIEW_RAISE'], [reviewerId, 'REVIEW_RESOLVE'], [approverId, 'REVIEW_RESOLVE'],
      ] as const) {
        await db.roleGrant.create({ data: { userId, capability, firmId, clientId, engagementId: reportId,
          grantedBy: approverId, reason: 'Scoped review-note fixture' } });
      }
      const noteBody = 'A late evidence question, not part of the gate response';
      const reportNote = await raiseReviewNote(reviewerId, reportId, { workpackage: 'Report review', body: noteBody });
      assert.deepEqual(await reportGate(approverId), ['OPEN_REVIEW_NOTES', 'REPORT_OPINION_MISSING', 'PARTNER_IMAGE_APPROVAL_MISSING', 'STATEMENTS_MISSING', 'SIGNED_LOR_MISSING']);
      const serializedGate = JSON.stringify(await lifecycleGates(reportId, approverId));
      assert.ok(!serializedGate.includes(reportNote.id) && !serializedGate.includes(noteBody), 'gate reports only the general blocker');
      assert.deepEqual(await reportGate(reviewerId), ['REPORT_PARTNER_AUTHORITY_REQUIRED']);
      await assert.rejects(applyLifecycleCommand(reportId, approverId, authorizeReport), /OPEN_REVIEW_NOTES/);
      await assert.rejects(resolveReviewNote(reviewerId, reportId, reportNote.id, { resolution: 'Not an independent decision' }),
        /cannot resolve their own/);
      assert.ok((await reportGate(approverId)).includes('OPEN_REVIEW_NOTES'));
      await resolveReviewNote(approverId, reportId, reportNote.id, { resolution: 'Independent reviewer verified the retained evidence' });
      assert.deepEqual(await reportGate(approverId), ['REPORT_OPINION_MISSING', 'PARTNER_IMAGE_APPROVAL_MISSING', 'STATEMENTS_MISSING', 'SIGNED_LOR_MISSING']);
      await assert.rejects(applyLifecycleCommand(reportId, approverId, authorizeReport), /REPORT_OPINION_MISSING/);
      await seedAssessment(reportPublication.id, 'f', null, 'QAR', reportId);
      assert.deepEqual(await reportGate(approverId), ['APPROVED_MATERIALITY_MISSING', 'REPORT_OPINION_MISSING', 'PARTNER_IMAGE_APPROVAL_MISSING', 'STATEMENTS_MISSING', 'SIGNED_LOR_MISSING']);
      await assert.rejects(applyLifecycleCommand(reportId, approverId, authorizeReport), /APPROVED_MATERIALITY_MISSING/);

      await db.engagementStaffAssignment.update({ where: { id: assignmentId }, data: { revokedAt: new Date(), revokedByUserId: reviewerId } });
      assert.deepEqual(await reportGate(approverId), ['REPORT_PARTNER_AUTHORITY_REQUIRED']);
      await assert.rejects(applyLifecycleCommand(reportId, approverId, authorizeReport), /REPORT_PARTNER_AUTHORITY_REQUIRED/);
      assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: reportId }, select: { state: true, version: true } }),
        { state: 'PARTNER_APPROVAL', version: 1 });
      assert.equal(await db.engagementTransition.count({ where: { engagementId: reportId } }), 0);
      assert.equal(await db.auditEvent.count({ where: { engagementId: reportId, action: 'LIFECYCLE_AUTHORIZE_FINAL_REPORT' } }), 0);
      assert.equal(await db.commandReceipt.count({ where: { key: authorizeReport.idempotencyKey } }), 0);

      await db.engagement.update({ where: { id: engagementId }, data: { state: 'DUAL_KEY_PENDING', version: 5 } });
      const rejected = await applyLifecycleCommand(engagementId, approverId, { command: 'REJECT_PROSPECT', expectedVersion: 5, idempotencyKey: key('11'), reason: 'Client declined the engagement terms' });
      assert.deepEqual(rejected, { state: 'DUAL_KEY_PENDING', version: 6, terminalOutcome: 'PROSPECT_REJECTED' });
      const terminalHistory = await lifecycleHistory(engagementId);
      assert.equal(terminalHistory.terminalOutcome, 'PROSPECT_REJECTED');
      assert.deepEqual(terminalHistory.permittedCommands, []);
      assert.equal((await lifecycleGates(engagementId)).commands.length, 0);
      await assert.rejects(
        applyLifecycleCommand(engagementId, approverId, { command: 'ISSUE_ENGAGEMENT_LETTER', expectedVersion: 6, idempotencyKey: key('12') }),
        /terminal rejection/,
      );

      const history = await db.engagementTransition.findMany({ where: { engagementId }, orderBy: { createdAt: 'asc' } });
      assert.deepEqual(history.map((row) => row.command), ['START_FIELDWORK', 'RETURN_FOR_REWORK', 'REJECT_PROSPECT']);
      // The 19 planning workprogram events (adoption, submissions, reviews) are counted separately.
      assert.equal(await db.auditEvent.count({ where: { engagementId, NOT: { action: { startsWith: 'AUDIT_WORKPROGRAM_' } } } }), 3);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: { startsWith: 'AUDIT_WORKPROGRAM_' } } }), 19);
      await db.roleGrant.updateMany({ where: { userId: actorId, capability: 'LIFECYCLE_COMMAND' }, data: { revokedAt: new Date(), revokedBy: actorId } });
      await assert.rejects(applyLifecycleCommand(engagementId, actorId, { command: 'START_FIELDWORK', expectedVersion: 1, idempotencyKey: key('01') }), /not granted/i, 'revoked authority cannot replay an old receipt');

      // History and audit are append-only at the database level.
      await assert.rejects(db.$executeRaw`UPDATE "EngagementTransition" SET "toState" = 'ARCHIVED_READ_ONLY' WHERE "engagementId" = ${engagementId}::uuid`, /append-only/);
      await assert.rejects(db.$executeRaw`DELETE FROM "AuditEvent" WHERE "engagementId" = ${engagementId}::uuid`, /append-only/);

      console.log('lifecycle commands guarded, idempotent and append-only');
    } finally { await app?.close(); await db.$disconnect(); }
  } finally { await container.stop(); }
});

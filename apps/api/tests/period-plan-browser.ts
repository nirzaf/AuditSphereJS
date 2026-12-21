import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { driveWorkprogram } from '../../../tests/integration/workprogram.js';
import { assignPeriodTeam } from './native-planning-basis-fixture.js';
import { createProgressHttpApp } from './progress-http-fixture.js';

// Only the dedicated, disposable copy made by fee-payments-ui.integration.ts.
const target = new URL(process.env.DATABASE_URL ?? 'about:blank');
assert.ok(process.env.NODE_ENV === 'test' && process.env.RUN_PERIOD_PLAN_BROWSER === '1' &&
  ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) && target.pathname === '/period_plan_browser');
const [engagementId, preparer, reviewer, period, dataset, mapping, assigner] = process.argv.slice(2);
assert.ok(engagementId && preparer && reviewer && period && dataset && mapping && assigner);
const { db, fixtureUser, createStaffSession, staffXsrfToken, assessRiskBand, clearRiskBand, assignRiskOwner } = await import('@auditsphere/server');
try {
  const { firmId, clientId, version } = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
  await db.$transaction(tx => assignPeriodTeam(tx, { firmId, clientId, engagementId }, fixtureUser, preparer, reviewer, assigner));
  const scope = { firmId, clientId, engagementId };
  for (const [userId, capability] of [[reviewer, 'RISK_MANAGE'], [fixtureUser, 'RISK_MANAGE'], [fixtureUser, 'RISK_PARTNER_CLEAR']] as const)
    await db.roleGrant.create({ data: { ...scope, userId, capability, grantedBy: assigner } });
  const risk = await db.riskItem.create({ data: { ...scope, title: 'Cash deposits', assertion: 'Existence',
    significanceDecision: 'SIGNIFICANT', drivers: 'New bank account', response: 'Inspect independent confirmations',
    description: 'Unconfirmed deposits', createdBy: preparer } });
  const assessment = await assessRiskBand(reviewer, engagementId, risk.id, { accountCode: '001', significant: true, fraudRisk: false });
  await clearRiskBand(fixtureUser, engagementId, assessment.assessmentId, { note: 'Reviewed the bank confirmation procedure' });
  await assignRiskOwner(fixtureUser, engagementId, risk.id, { ownerUserId: reviewer, ownerStaffingLevel: 'AuditManager' });
  const procedure = await db.auditWorkprogramProcedure.findFirstOrThrow({ where: { ...scope, procedureCode: 'WF-02-01' } });
  await db.workprogramRiskLink.create({ data: { procedureId: procedure.id, actorId: preparer, riskId: risk.id, revision: 1n } });
  const milestone = await db.engagementMilestonePlan.findFirstOrThrow({ where: { engagementId }, orderBy: { revision: 'desc' } });
  const http = await createProgressHttpApp(true);
  try {
    const review = (action: 'period' | 'amendment' | 'scope' | 'deliverables', proposalId = '', sourceId = '') => new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
        env: { ...process.env, RUN_PLAN_RENEWAL_BROWSER: '1', PLAN_ACTION: action, PLAN_RENEWAL_ORIGIN: http.origin,
          PLAN_RENEWAL_ID: engagementId, PLAN_PROPOSAL: proposalId, PLAN_LETTER: sourceId, PLAN_CUTOFF: milestone.statutoryFilingCutoff.toISOString().slice(0, 10) }, stdio: 'inherit',
      });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? done() : reject(new Error('Period approval browser verification failed')));
    });
    await review('period');
    const saved = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
    assert.equal(saved.state, 'FIELDWORK_EXECUTION');
    assert.equal(saved.version, version + 1);
    const rows = await db.engagementTransition.findMany({ where: { engagementId, command: 'START_FIELDWORK' } });
    assert.equal(rows.length, 1);
    const { acceptedLetter } = (rows[0]!.evidence as { planningApproval: {
      acceptedLetter: { acceptanceId: string; signedPdf: unknown; proposalId: string; documentId: string; letterSha256: string } } }).planningApproval;
    const proof = await db.engagementLetterSignedPdfVerification.findFirstOrThrow({
      where: { firmId, clientId, acceptanceId: acceptedLetter.acceptanceId },
    });
    assert.deepEqual(acceptedLetter.signedPdf, { verificationId: proof.id, signedPdfId: proof.signedPdfId,
      sha256: proof.signedPdfSha256, verifiedAt: proof.verifiedAt.toISOString() });
    const source = (rows[0]!.evidence as { planningApproval: { source: Record<string, unknown> } }).planningApproval.source;
    const selected = await db.clientReportingPeriod.findFirstOrThrow({ where: { id: period, firmId, clientId }, select: { basis: true } });
    assert.equal(source.basis, selected.basis);
    assert.deepEqual([source.periodId, source.datasetId, source.mappingId, source.publicationId], [period, dataset, mapping, undefined]);
    const { sessionToken } = await createStaffSession(fixtureUser);
    const token = staffXsrfToken(sessionToken);
    const headers = { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + token,
      'x-xsrf-token': token, 'content-type': 'application/json' };
    const post = async (doc: string, operation: string, body: object) => {
      const path = '/api/ui/proposals/' + acceptedLetter.proposalId + '/documents/' + doc + '/' + operation;
      const res = await fetch(http.origin + path, { headers, method: 'POST', body: JSON.stringify(body) });
      assert.equal(res.status, 200, operation + ' returned ' + res.status);
      return (await res.json() as { id: string }).id;
    };
    let { documentId, letterSha256 } = acceptedLetter;
    for (const field of ['scope', 'deliverables'] as const) {
      await review(field, acceptedLetter.proposalId, documentId);
      const document = await db.commercialDocument.findFirstOrThrow({ where: { firmId, proposalId: acceptedLetter.proposalId,
        supersedesDocumentId: documentId } });
      documentId = document.id;
      letterSha256 = document.sha256Hex;
      await post(documentId, 'authorization', { letterSha256, reviewed: true });
      const dispatchRecordId = await post(documentId, 'dispatch', { letterSha256, reviewed: true, channel: 'EMAIL',
        evidenceReference: 'Synthetic dispatch' });
      await post(documentId, 'acceptance', { letterSha256, reviewed: true, dispatchRecordId, channel: 'EMAIL',
        evidenceReference: 'Synthetic response', acceptedAt: new Date().toISOString() });
    }
    const server = await import('@auditsphere/server');
    assert.equal(await db.tbImport.count({ where: { ...scope, status: 'FINALIZED' } }), 0);
    for (const userId of [preparer, reviewer])
      await db.roleGrant.create({ data: { ...scope, userId, capability: 'LIFECYCLE_COMMAND', grantedBy: assigner } });
    const work = await driveWorkprogram(server, { engagementId, preparerId: preparer, reviewerId: reviewer, through: 'FIELDWORK_SUBMISSION' });
    const body = { programCode: work.catalogCode, programVersion: work.catalogVersion,
      totalApplicableCount: work.applicableCount, submittedProcedureCount: work.drivenCount };
    await assert.rejects(server.submitAuditWorkprogram(preparer, engagementId, body), /verified reporting-period balance/);
    assert.equal(await db.auditWorkprogramSubmission.count({ where: scope }), 0);
    await review('amendment');
    const renewed = await db.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'REAPPROVE_PLAN' },
      orderBy: { createdAt: 'desc' } });
    const current = (renewed.evidence as { planningApproval: { acceptedLetter: typeof acceptedLetter } }).planningApproval.acceptedLetter;
    assert.equal(current.documentId, documentId);
    assert.equal(current.letterSha256, letterSha256);
    assert.notEqual(current.documentId, acceptedLetter.documentId);
    await assert.rejects(server.submitAuditWorkprogram(preparer, engagementId, { ...body, programVersion: work.catalogVersion + 1 }),
      /current adopted workprogram/);
    const submission = await server.submitAuditWorkprogram(preparer, engagementId, body);
    assert.equal(submission.version, 1);
    const { evaluateEvidence } = await import('../../../packages/server/src/modules/governance/lifecycle.js');
    const fieldwork = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
    const gate = await evaluateEvidence(db, fieldwork, 'SUBMIT_FOR_REVIEW', preparer);
    assert.deepEqual(gate.unmet, []);
    assert.equal(gate.values.workprogramSubmissionId, submission.id);
    assert.equal(gate.values.approvedMaterialityAssessmentId, submission.materialityAssessmentId);
    assert.equal(gate.values.acceptedPeriodDatasetId, dataset);
    assert.equal(gate.values.materialityPeriodMappingId, mapping);
    assert.equal(gate.values.planningApprovalId, renewed.id);
  } finally { await http.app.close(); }
} finally { await db.$disconnect(); }

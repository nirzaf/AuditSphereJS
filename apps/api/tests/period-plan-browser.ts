import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { assignPeriodTeam } from './native-planning-basis-fixture.js';
import { createProgressHttpApp } from './progress-http-fixture.js';

// Only the dedicated, disposable copy made by fee-payments-ui.integration.ts.
const target = new URL(process.env.DATABASE_URL ?? 'about:blank');
assert.ok(process.env.NODE_ENV === 'test' && process.env.RUN_PERIOD_PLAN_BROWSER === '1' &&
  ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) && target.pathname === '/period_plan_browser');
const [engagementId, preparer, reviewer, period, dataset, mapping, assigner] = process.argv.slice(2);
assert.ok(engagementId && preparer && reviewer && period && dataset && mapping && assigner);
const { db, fixtureUser, assessRiskBand, clearRiskBand, assignRiskOwner } = await import('@auditsphere/server');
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
    await new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
        env: { ...process.env, RUN_PLAN_RENEWAL_BROWSER: '1', PLAN_ACTION: 'period', PLAN_RENEWAL_ORIGIN: http.origin,
          PLAN_RENEWAL_ID: engagementId, PLAN_CUTOFF: milestone.statutoryFilingCutoff.toISOString().slice(0, 10) }, stdio: 'inherit',
      });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? done() : reject(new Error('Period approval browser verification failed')));
    });
    const saved = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
    assert.equal(saved.state, 'FIELDWORK_EXECUTION');
    assert.equal(saved.version, version + 1);
    const rows = await db.engagementTransition.findMany({ where: { engagementId, command: 'START_FIELDWORK' } });
    assert.equal(rows.length, 1);
    const { acceptedLetter } = (rows[0]!.evidence as { planningApproval: {
      acceptedLetter: { acceptanceId: string; signedPdf: unknown } } }).planningApproval;
    const proof = await db.engagementLetterSignedPdfVerification.findFirstOrThrow({
      where: { firmId, clientId, acceptanceId: acceptedLetter.acceptanceId },
    });
    assert.deepEqual(acceptedLetter.signedPdf, { verificationId: proof.id, signedPdfId: proof.signedPdfId,
      sha256: proof.signedPdfSha256, verifiedAt: proof.verifiedAt.toISOString() });
    const source = (rows[0]!.evidence as { planningApproval: { source: Record<string, unknown> } }).planningApproval.source;
    const selected = await db.clientReportingPeriod.findFirstOrThrow({ where: { id: period, firmId, clientId }, select: { basis: true } });
    assert.equal(source.basis, selected.basis);
    assert.deepEqual([source.periodId, source.datasetId, source.mappingId, source.publicationId], [period, dataset, mapping, undefined]);
  } finally { await http.app.close(); }
} finally { await db.$disconnect(); }

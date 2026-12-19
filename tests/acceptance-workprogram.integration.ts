import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

/**
 * Revision 2.3 acceptance scenarios for the audit workprogramme, exercised through the real
 * fieldwork services on PostgreSQL. Source identifiers come from the pinned specification
 * extract (docs/parity/traceability/rev23.json), not from the code under test.
 */
const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const rev23 = JSON.parse(readFileSync('docs/parity/traceability/rev23.json', 'utf8')) as {
  procedures: { id: string; area: string }[];
};

test('[AC-12] [AC-22] workprogramme adoption keeps every source procedure and review closes only on independent acceptance', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_acceptance_workprogram')
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .start();
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, ...env }, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, adoptAuditWorkprogram, getEngagementWorkprogram, setProcedureApplicability, submitProcedureWork, reviewProcedureWork, addAdHocProcedure } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const otherEngagementId = randomUUID();
    const preparerId = randomUUID();
    const seniorId = randomUUID();
    const managerId = randomUUID();
    const outsideReviewerId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Acceptance firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Acceptance client WLL' } });
    await db.engagement.createMany({ data: [
      { id: engagementId, firmId, clientId, name: 'FY2026 audit', serviceRoute: 'FinancialStatementAudit', state: 'FIELDWORK_EXECUTION', version: 1 },
      { id: otherEngagementId, firmId, clientId, name: 'FY2025 audit', serviceRoute: 'FinancialStatementAudit', state: 'FIELDWORK_EXECUTION', version: 1 },
    ] });
    await db.user.createMany({ data: [
      { id: preparerId, email: 'preparer@acceptance.test', displayName: 'Preparer', role: 'PREPARER' },
      { id: seniorId, email: 'senior@acceptance.test', displayName: 'Senior reviewer', role: 'REVIEWER' },
      { id: managerId, email: 'manager@acceptance.test', displayName: 'Audit manager', role: 'REVIEWER' },
      { id: outsideReviewerId, email: 'outside@acceptance.test', displayName: 'Reviewer on another engagement', role: 'REVIEWER' },
    ] });
    await db.membership.createMany({ data: [
      { userId: preparerId, firmId, clientId, engagementId, role: 'PREPARER' },
      { userId: seniorId, firmId, clientId, engagementId, role: 'REVIEWER' },
      { userId: managerId, firmId, clientId, engagementId, role: 'REVIEWER' },
      { userId: outsideReviewerId, firmId, clientId, engagementId: otherEngagementId, role: 'REVIEWER' },
    ] });
    const pastGrant = new Date(Date.now() - 60_000);
    await db.roleGrant.createMany({ data: [
      ...[preparerId, seniorId, managerId].flatMap((userId) => ['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND'].map((capability) => ({
        userId, capability, firmId, clientId, engagementId, grantedBy: managerId, grantedAt: pastGrant, reason: 'acceptance fixture',
      }))),
      { userId: outsideReviewerId, capability: 'LIFECYCLE_COMMAND', firmId, clientId, engagementId: otherEngagementId,
        grantedBy: managerId, grantedAt: pastGrant, reason: 'other engagement only' },
    ] });

    // AC-12: adoption by an authorized reviewer only; every source workflow ID retained in order.
    await assert.rejects(adoptAuditWorkprogram(preparerId, engagementId), /authorized staff role/);
    const adoption = await adoptAuditWorkprogram(managerId, engagementId);
    assert.equal(adoption.procedureCount, 165);
    const view = await getEngagementWorkprogram(preparerId, engagementId) as { procedures: { procedureCode: string; areaCode: string }[] };
    assert.deepEqual(view.procedures.map((p) => p.procedureCode), rev23.procedures.map((p) => p.id));
    assert.deepEqual(view.procedures.map((p) => p.areaCode), rev23.procedures.map((p) => p.area));

    // Adding an engagement-specific step keeps all 165 and leaves the adoption unchanged.
    await addAdHocProcedure(preparerId, engagementId, {
      areaCode: 'WF-05', procedureCode: 'ADHOC-RE-01', title: 'Inspect title deeds for investment property held in trust.', duePhase: 'FIELDWORK_SUBMISSION',
    });
    const readopted = await adoptAuditWorkprogram(managerId, engagementId);
    assert.equal(readopted.adoptionId, adoption.adoptionId);
    assert.equal(readopted.version, 1);
    const afterAdHoc = await getEngagementWorkprogram(managerId, engagementId) as { procedures: { procedureCode: string }[] };
    assert.equal(afterAdHoc.procedures.length, 166);
    assert.deepEqual(afterAdHoc.procedures.map((p) => p.procedureCode).filter((c) => c.startsWith('WF-')), rev23.procedures.map((p) => p.id));
    assert.equal(await db.auditWorkprogramAdoption.count({ where: { engagementId } }), 1);

    // N/A decisions are authorized and versioned, never deletions.
    await assert.rejects(
      setProcedureApplicability(preparerId, engagementId, 'WF-08-04', { applicability: 'NOT_APPLICABLE', rationale: 'Preparer attempting to tailor out a step' }),
      /authorized staff role/,
    );
    await assert.rejects(
      setProcedureApplicability(managerId, engagementId, 'WF-08-04', { applicability: 'NOT_APPLICABLE', rationale: 'short' }),
      /Too small/,
    );
    await setProcedureApplicability(managerId, engagementId, 'WF-08-04', {
      applicability: 'NOT_APPLICABLE', rationale: 'No borrowings exist at the reporting date per confirmed bank letters',
    });
    await setProcedureApplicability(managerId, engagementId, 'WF-08-04', {
      applicability: 'APPLICABLE', rationale: 'A late overdraft facility was identified, so the step applies again',
    });
    const tailored = await db.auditWorkprogramProcedureEvent.findMany({
      where: { engagementId, procedure: { procedureCode: 'WF-08-04' } }, orderBy: { revision: 'asc' },
      select: { revision: true, eventKind: true, applicability: true, status: true, rationale: true, actorUserId: true },
    });
    assert.deepEqual(tailored.map((e) => [e.revision, e.applicability, e.status, e.actorUserId]), [
      [1, 'NOT_APPLICABLE', 'NOT_APPLICABLE', managerId],
      [2, 'APPLICABLE', 'OPEN', managerId],
    ]);
    assert.equal(await db.auditWorkprogramProcedure.count({ where: { engagementId, procedureCode: 'WF-08-04' } }), 1);

    // AC-22: submission needs work, evidence and a conclusion.
    await assert.rejects(
      submitProcedureWork(preparerId, engagementId, 'WF-02-03', { workPerformed: 'Agreed balances', evidenceReferences: [], conclusion: 'Fine' }),
      /Too small/,
    );
    const first = await submitProcedureWork(preparerId, engagementId, 'WF-02-03', {
      workPerformed: 'Agreed the QNB reconciliation balance to the year-end statement',
      evidenceReferences: ['BANK-REC-QNB-2026'],
      conclusion: 'Balance agreed',
    });
    assert.equal(first.revision, 1);
    // A return needs the reviewer's comment.
    await assert.rejects(reviewProcedureWork(seniorId, engagementId, 'WF-02-03', { decision: 'RETURN', rationale: '' }), /Too small/);
    const returned = await reviewProcedureWork(seniorId, engagementId, 'WF-02-03', {
      decision: 'RETURN', rationale: 'Attach the bank confirmation for the second account',
    });
    assert.deepEqual([returned.revision, returned.status], [2, 'RETURNED']);
    // The preparer responds with versioned rework.
    const reworked = await submitProcedureWork(preparerId, engagementId, 'WF-02-03', {
      workPerformed: 'Agreed both accounts; attached the Doha Bank confirmation as requested',
      evidenceReferences: ['BANK-REC-QNB-2026', 'BANK-CONF-DB-2026'],
      conclusion: 'Both balances agreed to confirmations',
    });
    assert.equal(reworked.revision, 3);
    // The same preparer cannot close the point, nor can a reviewer from another engagement.
    await assert.rejects(reviewProcedureWork(preparerId, engagementId, 'WF-02-03', { decision: 'ACCEPT', rationale: 'Approving my own rework' }), /authorized staff role/);
    await assert.rejects(reviewProcedureWork(outsideReviewerId, engagementId, 'WF-02-03', { decision: 'ACCEPT', rationale: 'Not on this engagement' }), /access|not granted|authorized/i);
    // A reviewer who prepared the work is not independent of it either.
    await submitProcedureWork(seniorId, engagementId, 'WF-02-04', {
      workPerformed: 'Reviewed outstanding cheques after year end', evidenceReferences: ['CHQ-2027-01'], conclusion: 'Cleared after year end',
    });
    await assert.rejects(reviewProcedureWork(seniorId, engagementId, 'WF-02-04', { decision: 'ACCEPT', rationale: 'Closing my own work' }), /independent procedure review/i);
    // Only an eligible independent reviewer closes the point.
    const closed = await reviewProcedureWork(seniorId, engagementId, 'WF-02-03', { decision: 'ACCEPT', rationale: 'Both confirmations agree to the reconciliation' });
    assert.deepEqual([closed.revision, closed.status], [4, 'REVIEWED']);
    // Every revision, comment and actor is preserved.
    const history = await db.auditWorkprogramProcedureEvent.findMany({
      where: { engagementId, procedure: { procedureCode: 'WF-02-03' } }, orderBy: { revision: 'asc' },
      select: { revision: true, eventKind: true, status: true, rationale: true, workPerformed: true, actorUserId: true },
    });
    assert.deepEqual(history.map((e) => [e.revision, e.eventKind, e.status, e.actorUserId]), [
      [1, 'SUBMIT_WORK', 'SUBMITTED', preparerId],
      [2, 'REVIEW_RETURN', 'RETURNED', seniorId],
      [3, 'SUBMIT_WORK', 'SUBMITTED', preparerId],
      [4, 'REVIEW_ACCEPT', 'REVIEWED', seniorId],
    ]);
    assert.equal(history[1]?.rationale, 'Attach the bank confirmation for the second account');
    assert.equal(history[0]?.workPerformed, 'Agreed the QNB reconciliation balance to the year-end statement');
    await assert.rejects(
      db.$executeRaw`UPDATE "AuditWorkprogramProcedureEvent" SET rationale = 'rewritten' WHERE "engagementId" = ${engagementId}::uuid AND revision = 2`,
      /append-only/,
    );

    // [AC-12] Publishing an updated library version (v2) leaves Engagement A's v1 adoption unchanged.
    const { WORKPROGRAM_CATALOG_CODE, WORKPROGRAM_PROCEDURES, workprogramCatalogDigest } = await import(
      '../packages/server/src/modules/fieldwork/workprogram-catalog.js'
    );
    await db.membership.create({ data: { userId: managerId, firmId, clientId, engagementId: otherEngagementId, role: 'REVIEWER' } });
    await db.roleGrant.createMany({ data: ['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND'].map((capability) => ({
      userId: managerId, capability, firmId, clientId, engagementId: otherEngagementId, grantedBy: managerId, grantedAt: pastGrant, reason: 'v2 adoption fixture',
    })) });
    const v1ProcedureTitle = WORKPROGRAM_PROCEDURES.find((p) => p.code === 'WF-02-01')!.title;
    const v2Procedures = WORKPROGRAM_PROCEDURES.map((p) =>
      p.code === 'WF-02-01' ? { ...p, title: `${p.title} (Library v2 updated guidance)` } : p,
    );
    const v2Catalog = { code: WORKPROGRAM_CATALOG_CODE, version: 2, procedures: v2Procedures };
    const v2Adoption = await adoptAuditWorkprogram(managerId, otherEngagementId, v2Catalog);
    assert.equal(v2Adoption.catalogVersion, 2);
    assert.equal(v2Adoption.catalogSha256, workprogramCatalogDigest(v2Catalog));
    assert.notEqual(v2Adoption.catalogSha256, adoption.catalogSha256);

    const engAAdoption = await db.auditWorkprogramAdoption.findUniqueOrThrow({ where: { id: adoption.adoptionId } });
    assert.equal(engAAdoption.catalogVersion, 1);
    assert.equal(engAAdoption.catalogSha256, workprogramCatalogDigest());
    const engAProc = await db.auditWorkprogramProcedure.findFirstOrThrow({ where: { engagementId, procedureCode: 'WF-02-01' } });
    assert.equal(engAProc.title, v1ProcedureTitle);
    const engBProc = await db.auditWorkprogramProcedure.findFirstOrThrow({ where: { engagementId: otherEngagementId, procedureCode: 'WF-02-01' } });
    assert.equal(engBProc.title, `${v1ProcedureTitle} (Library v2 updated guidance)`);
  } finally {
    await disconnect?.();
    await container.stop();
  }
});

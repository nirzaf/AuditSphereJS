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

    const { procedurePlanDigest, applicableProcedureRiskIds } = await import('../packages/server/src/modules/fieldwork/public.js');
    const planDigest = () => procedurePlanDigest(db, { firmId, clientId, engagementId });
    const originalPlan = await planDigest();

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

    const scope = { firmId, clientId, engagementId };
    const risk = await db.riskItem.create({ data: { ...scope, createdBy: managerId, title: 'Debt completeness',
      description: 'Unrecorded borrowing', drivers: 'New lender', assertion: 'Completeness', significanceDecision: 'SIGNIFICANT',
      response: 'Inspect external bank letters' } });
    const debt = await db.auditWorkprogramProcedure.findFirstOrThrow({ where: { ...scope, procedureCode: 'WF-08-04' } });
    const link = { procedureId: debt.id, revision: 1n, riskId: risk.id, actorId: managerId };
    await assert.rejects(db.workprogramRiskLink.create({ data: { ...link, revision: 2n } }), /Unexpected workprogram risk revision/);
    await db.workprogramRiskLink.create({ data: link });
    const covered = async () => (await applicableProcedureRiskIds(db, scope)).has(risk.id);
    assert.equal(await covered(), true);
    const expandedPlan = await planDigest();
    assert.notEqual(expandedPlan, originalPlan);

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
    assert.equal(await covered(), false, 'excluded procedures cannot cover a risk');
    await setProcedureApplicability(managerId, engagementId, 'WF-08-04', {
      applicability: 'APPLICABLE', rationale: 'A late overdraft facility was identified, so the step applies again',
    });
    assert.equal(await covered(), true);
    const reinstatedPlan = await planDigest();
    assert.notEqual(reinstatedPlan, expandedPlan, 'reinstating applicability must not revive earlier approval');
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
    assert.equal(await planDigest(), reinstatedPlan, 'submission, return, rework and review are execution, not changes to the plan');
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
    // Even a self-consistent new digest cannot move required work out of planning.
    const deferred = v2Procedures.map(p => p.code === 'WF-01-01' ? { ...p, duePhase: 'FIELDWORK_SUBMISSION' as const } : p);
    await assert.rejects(adoptAuditWorkprogram(managerId, otherEngagementId, { ...v2Catalog, procedures: deferred }), /copied procedures/);
    assert.equal(await db.auditWorkprogramAdoption.count({ where: { engagementId: otherEngagementId } }), 0);
    assert.equal(await db.auditWorkprogramProcedure.count({ where: { engagementId: otherEngagementId } }), 0);
    const v2Adoption = await adoptAuditWorkprogram(managerId, otherEngagementId, v2Catalog);
    assert.equal(v2Adoption.catalogVersion, 2);
    assert.equal(v2Adoption.catalogSha256, workprogramCatalogDigest(v2Catalog));
    assert.notEqual(v2Adoption.catalogSha256, adoption.catalogSha256);

    // A default retry, downgrade or changed content under the same version must never supersede v2.
    for (const attempted of [undefined, { ...v2Catalog, version: 1 }, { ...v2Catalog, procedures: WORKPROGRAM_PROCEDURES }])
      await assert.rejects(adoptAuditWorkprogram(managerId, otherEngagementId, attempted), /already pinned/);
    assert.equal(await db.auditWorkprogramAdoption.count({ where: { engagementId: otherEngagementId } }), 1);
    assert.equal((await adoptAuditWorkprogram(managerId, otherEngagementId, v2Catalog)).adoptionId, v2Adoption.adoptionId);
    const engAAdoption = await db.auditWorkprogramAdoption.findUniqueOrThrow({ where: { id: adoption.adoptionId } });
    assert.equal(engAAdoption.catalogVersion, 1);
    assert.equal(engAAdoption.catalogSha256, workprogramCatalogDigest());
    const engAProc = await db.auditWorkprogramProcedure.findFirstOrThrow({ where: { engagementId, procedureCode: 'WF-02-01' } });
    assert.equal(engAProc.title, v1ProcedureTitle);
    const engBProc = await db.auditWorkprogramProcedure.findFirstOrThrow({ where: { engagementId: otherEngagementId, procedureCode: 'WF-02-01' } });
    assert.equal(engBProc.title, `${v1ProcedureTitle} (Library v2 updated guidance)`);

    await assert.rejects(db.workprogramRiskLink.create({ data: { ...link, procedureId: engBProc.id } }), /identified risk in its engagement/);
    await adoptAuditWorkprogram(managerId, engagementId, v2Catalog);
    assert.equal(await covered(), false, 'links do not carry over to a new adoption');
    await assert.rejects(db.workprogramRiskLink.create({ data: { ...link, revision: 2n } }), /current workprogram/);

    // [AC-12] Full 20-area / 165-procedure 4-phase lifecycle gate proof (9 + 113 + 42 + 1).
    const { loadWorkprogramReadiness, evaluateWorkprogramGate } = await import(
      '../packages/server/src/modules/fieldwork/workprogram-readiness.js'
    );
    const gateEngagementId = randomUUID();
    await db.engagement.create({
      data: { id: gateEngagementId, firmId, clientId, name: 'FY2026 gate proof audit', serviceRoute: 'FinancialStatementAudit', state: 'FIELDWORK_EXECUTION', version: 1 },
    });
    await db.membership.createMany({ data: [
      { userId: preparerId, firmId, clientId, engagementId: gateEngagementId, role: 'PREPARER' },
      { userId: seniorId, firmId, clientId, engagementId: gateEngagementId, role: 'REVIEWER' },
      { userId: managerId, firmId, clientId, engagementId: gateEngagementId, role: 'REVIEWER' },
    ] });
    await db.roleGrant.createMany({ data: [preparerId, seniorId, managerId].flatMap((userId) =>
      ['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND'].map((capability) => ({
        userId, capability, firmId, clientId, engagementId: gateEngagementId, grantedBy: managerId, grantedAt: pastGrant, reason: 'gate proof fixture',
      })),
    ) });
    const gateScope = { firmId, clientId, engagementId: gateEngagementId };
    const gateAdoption = await adoptAuditWorkprogram(managerId, gateEngagementId);
    assert.equal(gateAdoption.procedureCount, 165);

    const allGateProcs = await db.auditWorkprogramProcedure.findMany({
      where: { engagementId: gateEngagementId, adoptionId: gateAdoption.adoptionId },
      orderBy: { ordinal: 'asc' },
      select: { id: true, procedureCode: true, areaCode: true, duePhase: true },
    });
    // Verify all 20 areas WF-01..WF-20 and exact duePhase totals (9 + 113 + 42 + 1 = 165).
    const areaCounts = new Map<string, number>();
    const phaseProcs = new Map<string, typeof allGateProcs>();
    for (const proc of allGateProcs) {
      areaCounts.set(proc.areaCode, (areaCounts.get(proc.areaCode) ?? 0) + 1);
      const list = phaseProcs.get(proc.duePhase) ?? [];
      list.push(proc);
      phaseProcs.set(proc.duePhase, list);
    }
    assert.equal(areaCounts.size, 20);
    for (let i = 1; i <= 20; i++) {
      assert.ok((areaCounts.get(`WF-${String(i).padStart(2, '0')}`) ?? 0) > 0, `area WF-${String(i).padStart(2, '0')} present`);
    }
    assert.equal(phaseProcs.get('PLANNING_APPROVAL')?.length, 9);
    assert.equal(phaseProcs.get('FIELDWORK_SUBMISSION')?.length, 113);
    assert.equal(phaseProcs.get('PRE_SIGNING_REVIEW')?.length, 42);
    assert.equal(phaseProcs.get('POST_SIGNING_BEFORE_RELEASE')?.length, 1);
    assert.equal(phaseProcs.get('POST_SIGNING_BEFORE_RELEASE')?.[0]?.procedureCode, 'WF-20-10');

    const bulkEvent = (procedureId: string, revision: number, eventKind: string, status: string, actorUserId: string) => ({
      id: randomUUID(), firmId, clientId, engagementId: gateEngagementId, procedureId, revision,
      eventKind, applicability: 'APPLICABLE', status,
      workPerformed: eventKind === 'SUBMIT_WORK' ? 'Performed procedure and reconciled supporting schedules' : '',
      evidenceReferences: eventKind === 'SUBMIT_WORK' ? ['WP-REF-GATE'] : [],
      conclusion: eventKind === 'SUBMIT_WORK' ? 'Satisfactory' : '',
      rationale: eventKind === 'REVIEW_ACCEPT' ? 'Independently reviewed and accepted' : '',
      actorUserId,
    });

    // Gate 0: Before any work, PLANNING_APPROVAL blocks with all 9 procedures.
    let readiness = await loadWorkprogramReadiness(db, gateScope);
    let gate = evaluateWorkprogramGate(readiness, 'PLANNING_APPROVAL');
    assert.equal(gate.ready, false);
    assert.equal(gate.outstanding.length, 9);

    // Gate 1: PLANNING_APPROVAL (9): review first 8, leave 9th unreviewed -> blocked (1); review 9th -> ready.
    const planningProcs = phaseProcs.get('PLANNING_APPROVAL')!;
    await db.auditWorkprogramProcedureEvent.createMany({ data: planningProcs.slice(1, 8).flatMap((p) => [
      bulkEvent(p.id, 1, 'SUBMIT_WORK', 'SUBMITTED', preparerId),
      bulkEvent(p.id, 2, 'REVIEW_ACCEPT', 'REVIEWED', managerId),
    ]) });
    await submitProcedureWork(preparerId, gateEngagementId, planningProcs[0]!.procedureCode, {
      workPerformed: 'Obtained registration documents and verified legal entity profile', evidenceReferences: ['CR-2026'], conclusion: 'Verified',
    });
    await reviewProcedureWork(seniorId, gateEngagementId, planningProcs[0]!.procedureCode, {
      decision: 'ACCEPT', rationale: 'Independently verified registration documents',
    });
    await submitProcedureWork(preparerId, gateEngagementId, planningProcs[8]!.procedureCode, {
      workPerformed: 'Prepared audit strategy and linked risks to procedures', evidenceReferences: ['STRAT-2026'], conclusion: 'Ready for review',
    });
    readiness = await loadWorkprogramReadiness(db, gateScope);
    gate = evaluateWorkprogramGate(readiness, 'PLANNING_APPROVAL');
    assert.equal(gate.ready, false);
    assert.deepEqual(gate.outstanding, [planningProcs[8]!.procedureCode]);
    await reviewProcedureWork(managerId, gateEngagementId, planningProcs[8]!.procedureCode, {
      decision: 'ACCEPT', rationale: 'Strategy and program cover all significant risks',
    });
    readiness = await loadWorkprogramReadiness(db, gateScope);
    assert.equal(evaluateWorkprogramGate(readiness, 'PLANNING_APPROVAL').ready, true);

    // Gate 2: FIELDWORK_SUBMISSION (113): submit 112 -> blocked (1); submit 113th -> FIELDWORK_SUBMISSION ready, MANAGER_REVIEW blocked.
    const fieldworkProcs = phaseProcs.get('FIELDWORK_SUBMISSION')!;
    await db.auditWorkprogramProcedureEvent.createMany({ data: fieldworkProcs.slice(1, 111).map((p) =>
      bulkEvent(p.id, 1, 'SUBMIT_WORK', 'SUBMITTED', preparerId),
    ) });
    await submitProcedureWork(preparerId, gateEngagementId, fieldworkProcs[0]!.procedureCode, {
      workPerformed: 'Completed fieldwork boundary procedure with full reconciliation', evidenceReferences: ['FW-FIRST'], conclusion: 'Agreed',
    });
    await submitProcedureWork(preparerId, gateEngagementId, fieldworkProcs[111]!.procedureCode, {
      workPerformed: 'Completed second-to-last fieldwork procedure', evidenceReferences: ['FW-112'], conclusion: 'Agreed',
    });
    readiness = await loadWorkprogramReadiness(db, gateScope);
    gate = evaluateWorkprogramGate(readiness, 'FIELDWORK_SUBMISSION');
    assert.equal(gate.ready, false);
    assert.deepEqual(gate.outstanding, [fieldworkProcs[112]!.procedureCode]);
    await submitProcedureWork(preparerId, gateEngagementId, fieldworkProcs[112]!.procedureCode, {
      workPerformed: 'Completed final fieldwork procedure', evidenceReferences: ['FW-113'], conclusion: 'Agreed',
    });
    readiness = await loadWorkprogramReadiness(db, gateScope);
    assert.equal(evaluateWorkprogramGate(readiness, 'FIELDWORK_SUBMISSION').ready, true);
    assert.equal(evaluateWorkprogramGate(readiness, 'MANAGER_REVIEW').ready, false);

    // Gate 3: MANAGER_REVIEW: review 112 and authorize 1 NOT_APPLICABLE exclusion -> MANAGER_REVIEW ready, REPORT_SIGNING blocked (42).
    await db.auditWorkprogramProcedureEvent.createMany({ data: fieldworkProcs.slice(0, 112).map((p) =>
      bulkEvent(p.id, 2, 'REVIEW_ACCEPT', 'REVIEWED', managerId),
    ) });
    await setProcedureApplicability(managerId, gateEngagementId, fieldworkProcs[112]!.procedureCode, {
      applicability: 'NOT_APPLICABLE', rationale: 'No applicable balance or event in the reporting period per reviewed evidence',
    });
    readiness = await loadWorkprogramReadiness(db, gateScope);
    assert.equal(evaluateWorkprogramGate(readiness, 'MANAGER_REVIEW').ready, true);
    gate = evaluateWorkprogramGate(readiness, 'REPORT_SIGNING');
    assert.equal(gate.ready, false);
    assert.equal(gate.outstanding.length, 42);

    // Gate 4: REPORT_SIGNING (42): review all 42 pre-signing procedures -> REPORT_SIGNING ready, FINAL_RELEASE blocked (WF-20-10).
    const preSigningProcs = phaseProcs.get('PRE_SIGNING_REVIEW')!;
    await db.auditWorkprogramProcedureEvent.createMany({ data: preSigningProcs.slice(0, 41).flatMap((p) => [
      bulkEvent(p.id, 1, 'SUBMIT_WORK', 'SUBMITTED', preparerId),
      bulkEvent(p.id, 2, 'REVIEW_ACCEPT', 'REVIEWED', managerId),
    ]) });
    await submitProcedureWork(preparerId, gateEngagementId, preSigningProcs[41]!.procedureCode, {
      workPerformed: 'Completed final pre-signing review summary', evidenceReferences: ['SRM-FINAL'], conclusion: 'Ready to sign',
    });
    await reviewProcedureWork(managerId, gateEngagementId, preSigningProcs[41]!.procedureCode, {
      decision: 'ACCEPT', rationale: 'Pre-signing completion procedures satisfied',
    });
    readiness = await loadWorkprogramReadiness(db, gateScope);
    assert.equal(evaluateWorkprogramGate(readiness, 'REPORT_SIGNING').ready, true);
    gate = evaluateWorkprogramGate(readiness, 'FINAL_RELEASE');
    assert.equal(gate.ready, false);
    assert.deepEqual(gate.outstanding, ['WF-20-10']);

    // Gate 5: FINAL_RELEASE (1 post-signing procedure WF-20-10): review -> FINAL_RELEASE ready (0 outstanding).
    await submitProcedureWork(preparerId, gateEngagementId, 'WF-20-10', {
      workPerformed: 'Finalized signed auditor report and bound financial statements', evidenceReferences: ['SIGNED-FS-2026'], conclusion: 'Finalized',
    });
    await reviewProcedureWork(managerId, gateEngagementId, 'WF-20-10', {
      decision: 'ACCEPT', rationale: 'Signed report and final statements verified for release',
    });
    readiness = await loadWorkprogramReadiness(db, gateScope);
    gate = evaluateWorkprogramGate(readiness, 'FINAL_RELEASE');
    assert.equal(gate.ready, true);
    assert.equal(gate.outstanding.length, 0);

    // Simulate an inconsistent retained copy by appending an unrelated standard row.
    // All original reviews still exist and even the extra row is reviewed.
    const unexpected = await db.auditWorkprogramProcedure.create({ data: {
      ...gateScope, id: randomUUID(), adoptionId: gateAdoption.adoptionId, procedureCode: 'WF-20-11',
      ordinal: 166, areaCode: 'WF-20', title: 'Unexpected template procedure', duePhase: 'POST_SIGNING_BEFORE_RELEASE',
      createdByUserId: managerId, isAdHoc: false,
    } });
    await db.auditWorkprogramProcedureEvent.createMany({ data: [
      bulkEvent(unexpected.id, 1, 'SUBMIT_WORK', 'SUBMITTED', preparerId),
      bulkEvent(unexpected.id, 2, 'REVIEW_ACCEPT', 'REVIEWED', managerId),
    ] });
    await assert.rejects(adoptAuditWorkprogram(managerId, gateEngagementId), /copied procedures/);
    await assert.rejects(addAdHocProcedure(preparerId, gateEngagementId, {
      areaCode: 'WF-01', procedureCode: 'ADHOC-X', title: 'Inspect the changed baseline', duePhase: 'FIELDWORK_SUBMISSION',
    }), /copied procedures/);
    readiness = await loadWorkprogramReadiness(db, gateScope);
    for (const stage of ['PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION', 'MANAGER_REVIEW', 'REPORT_SIGNING', 'FINAL_RELEASE'] as const) {
      const result = evaluateWorkprogramGate(readiness, stage);
      assert.equal(result.outstanding.length, 0);
      assert.equal(result.ready, false);
      assert.equal(result.catalogueMismatch, true);
    }
    const retained = await getEngagementWorkprogram(managerId, gateEngagementId);
    assert.equal(retained.canAddProcedure, false);
    assert.equal(retained.procedures.length, 166);
    assert.equal(retained.phaseReadiness.releaseReady, false);
    assert.equal(retained.phaseReadiness.phases.PLANNING_APPROVAL.reviewReady, false);
    assert.equal(await db.auditWorkprogramAdoption.count({ where: gateScope }), 1);
    assert.equal(await db.auditEvent.count({ where: { engagementId: gateEngagementId, action: 'AUDIT_WORKPROGRAM_ADOPTED' } }), 1);
  } finally {
    await disconnect?.();
    await container.stop();
  }
});

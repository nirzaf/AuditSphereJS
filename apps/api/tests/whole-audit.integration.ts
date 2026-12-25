import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Page } from '@playwright/test';
import { evidenceStorage, TEST_VIRUS, virusScanner } from './evidence-storage-fixture.js';
import { finishPortalSignIn } from './portal-sign-in.js';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient, type YearlyClient } from './yearly-engagement-fixture.js';

type Person = Pick<YearlyClient['partner'], 'id' | 'get' | 'post'>;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** A one-page PDF, as a scanner makes it. */
function scannedPage(text: string) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, at: number[] = [];
  let file = '%PDF-1.4\n';
  for (const body of ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']) {
    at.push(file.length);
    file += `${at.length} 0 obj\n${body}\nendobj\n`;
  }
  const start = file.length;
  file += `xref\n0 6\n0000000000 65535 f \n${at.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return { name: 'signed letter.pdf', mimeType: 'application/pdf', buffer: Buffer.from(file, 'latin1') };
}

const accounts = [
  ['1000', 'Cash at bank', 'ASSET', 'CASH', 'ASSETS', 40000, 55000], ['1100', 'Trade receivables', 'ASSET', 'RECEIVABLES', 'ASSETS', 60000, 80000],
  ['1200', 'Inventory', 'ASSET', 'INVENTORY', 'ASSETS', 50000, 60000], ['1500', 'Property and equipment', 'ASSET', 'PPE', 'ASSETS', 100000, 95000],
  ['2000', 'Trade payables', 'LIABILITY', 'PAYABLES', 'LIABILITIES', -30000, -45000], ['2500', 'Bank loan', 'LIABILITY', 'LOANS', 'LIABILITIES', -50000, -40000],
  ['3000', 'Share capital', 'EQUITY', 'CAPITAL', 'EQUITY', -100000, -100000], ['3100', 'Retained earnings', 'EQUITY', 'RETAINED', 'EQUITY', -40000, -70000],
  ['4000', 'Revenue', 'INCOME', 'REVENUE', 'INCOME', -300000, -380000], ['5000', 'Cost of sales', 'EXPENSE', 'COST_OF_SALES', 'EXPENSE', 180000, 230000],
  ['6000', 'Operating expenses', 'EXPENSE', 'EXPENSES', 'EXPENSE', 90000, 115000],
] as const;
/** The entries of the year: number, day, debit account, credit account, amount. */
const journals = [['J1', '2026-03-31', '1100', '4000', 380000], ['J2', '2026-06-30', '1000', '1100', 360000], ['J3', '2026-04-30', '1200', '2000', 240000],
  ['J4', '2026-12-31', '5000', '1200', 230000], ['J5', '2026-07-31', '2000', '1000', 225000], ['J6', '2026-09-30', '6000', '1000', 110000],
  ['J7', '2026-12-31', '6000', '1500', 5000], ['J8', '2026-06-30', '2500', '1000', 10000]] as const;

/**
 * One audit from the first enquiry to the closed file, through the routes and screens people use, with the rights the
 * application gave them. Chromium also renders the statements, so this suite needs it.
 */
test('[D33] a small firm takes one audit from the enquiry to the closed file', { timeout: 900_000 }, () => withYearlyClient(async firm => {
  const { db, server, origin, ok, failure, partner, administrator, finance, checker } = firm;
  Object.assign(process.env, { WEB_ORIGIN: origin });
  const { engagementId } = await firm.year('2026-01-01', '2026-12-31'), clientId = firm.clientId();
  const e = `engagements/${engagementId}`, client = `accounting/clients/${clientId}`;
  const read = async (who: Person, path: string) => ok(await who.get(path));
  // Some commands answer without content.
  const send = async (who: Person, path: string, body: object = {}) => { const answer = await who.post(path, body); return ok(answer, answer.status === 204 ? 204 : 200); };

  // The team. A Partner records the manager's certification and an administrator checks it.
  const manager = await firm.hire('Mia Manager', 'Manager'), senior = await firm.hire('Sam Senior', 'Senior'), associate = await firm.hire('Ali Associate', 'Staff');
  const certificationId = (await send(partner, 'practice/resources/certifications', { userId: manager.id, name: 'ACCA', expiresOn: null })).value;
  const { sourceDigest } = await read(administrator, `practice/resources/certifications/${certificationId}/review`);
  await send(administrator, 'practice/resources/certifications/reviews', { certificationId, requestId: randomUUID(), sourceDigest, decision: 'VERIFIED',
    evidenceReference: 'Register extract', reason: 'Checked against the register', expectedRevision: '0', reviewed: true });
  for (const [who, level] of [[manager, 'AUDIT_MANAGER'], [senior, 'SENIOR_AUDITOR'], [associate, 'STAFF_ASSOCIATE']] as const)
    await send(partner, `${e}/staffing`, { userId: who.id, level, reviewedClientSiteAccess: true });
  const { today } = await read(administrator, 'administration/staff-grades');
  const grade = (who: Person, value: string) => send(administrator, 'administration/staff-grades', { userId: who.id, grade: value, from: today, version: 0, reviewed: true });
  await grade(partner, 'ENGAGEMENT_PARTNER');
  await grade(manager, 'AUDIT_MANAGER');
  await grade(senior, 'AUDIT_SENIOR');

  // The books of the client: profile, two periods, trial balances, chart and general ledger.
  await send(manager, `${client}/profile`, { profileId: null, revision: '0', jurisdiction: 'QA', currency: 'QAR', fiscalMonth: 1, fiscalDay: 1,
    sourceSystem: 'Client ERP', sourceIdentifier: 'HQ', sourceMode: 'EXTERNAL_SOURCE', reviewed: true });
  const period = (code: string, priorPeriodId?: string) => send(manager, `${client}/periods`, { code, start: `${code}-01-01`, end: `${code}-12-31`, basis: 'Accrual',
    currency: 'QAR', reviewed: true, ...(priorPeriodId && { priorPeriodId }) });
  const { id: periodId } = await period('2026', (await period('2025')).id);
  const intake = async (path: string, name: string, lines: string[], action: string, review?: { revision: string; fileSha256: string }) => {
    const form = new FormData();
    form.set('file', new Blob([lines.join('\n')], { type: 'text/csv' }), name);
    if (review) { form.set('reviewed', 'true'); form.set('revision', review.revision); form.set('fileSha256', review.fileSha256); }
    return (await ok(await senior.post(`${e}/${path}/${action}`, form))).value;
  };
  const accept = async (url: string, evidenceReference: string) => send(manager, url, { revision: (await read(manager, url)).revision, evidenceReference, reviewed: true });
  const trialBalance = async (name: string, years: number[], wrong = 0) => {
    const amount = (code: string, value: number) => value + (code === '5000' ? wrong : code === '6000' ? -wrong : 0);
    const balances = ['PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode',
      ...years.flatMap(year => accounts.map(row => `${year},HQ,${row[0]},${row[1]},${year === 2026 ? amount(row[0], row[6]) : row[5]},QAR,`))];
    await intake('tb-intake', name, balances, 'import', await intake('tb-intake', name, balances, 'preview'));
    await server.validatePendingPeriods();
    const { periods } = await intake('tb-intake', name, balances, 'reconcile');
    for (const { datasetId } of periods) await accept(`datasets/${datasetId}/source/acceptance`, 'Client trial balance of 10 January 2027');
    return periods as { datasetId: string }[];
  };
  await trialBalance('TB 2026.csv', [2025, 2026], 1500);
  // A comparison made on the first trial balance is out of date as soon as the client sends a corrected one.
  const { periods: comparable } = await read(senior, `${e}/analytical-preparation`), earlier = comparable.find((row: { id: string }) => row.id !== periodId).id;
  const comparison = { requestId: randomUUID(), reviewBasis: (await read(senior, `${e}/analytical-preparation/state?periodId=${periodId}&comparisonPeriodId=${earlier}`)).reviewBasis,
    fields: { periodId, comparisonPeriodId: earlier, area: 'EXPENSES', measure: 'Operating expenses', currentAmount: '113500', priorAmount: '90000', budgetAmount: '', denominatorBasis: 'Absolute prior balance',
      formulaVersion: 'v1', explanation: 'More staff than last year', seasonalityExplanation: '' }, reason: 'Expected growth was 10 percent', evidenceReference: 'WP-AR-1' };
  const { value: { evidenceId } } = await send(senior, `${e}/analytical-preparation`, { ...comparison, reviewed: true });
  const analysis = () => read(senior, `accounting/evidence/ANALYTICAL/${evidenceId}`);
  assert.equal((await analysis()).inputsCurrent, true);
  const periods = await trialBalance('TB 2026 corrected.csv', [2026]);
  const outdated = await analysis();
  assert.equal(outdated.inputsCurrent, false);
  assert.match(outdated.blockers.join(' '), /differs from the current client generation/);
  const { datasetId } = periods.at(-1)!;
  // The manager activates the period, so the whole audit runs on an active period.
  const periodPath = `accounting/periods/${periodId}`, lifecycle = async (who: Person) => (await read(who, periodPath)).lifecycle;
  assert.deepEqual(await lifecycle(manager), { canActivate: true, canClose: false, canReopen: false, events: [] });
  await send(manager, `${client}/periods/${periodId}/activate`, { expectedRevision: (await read(manager, periodPath)).revision, reason: 'The trial balance is accepted.', requestKey: randomUUID() });
  assert.equal((await lifecycle(manager)).canClose, false);
  await send(senior, `${client}/charts`, { latestVersion: '0', sourceScope: 'HQ', effectiveFrom: '2025-01-01', reviewed: true });
  const { items: [chart] } = await read(manager, `${client}/charts`);
  // The accounts come from the trial balance. The numbering tells their type, and the balances agree with it.
  const taken = await read(senior, `${client}/charts/${chart.id}/suggested-accounts`);
  assert.deepEqual(taken, { trialBalances: 3, accounts: accounts.map(([accountCode, accountName, accountType]) => ({ accountCode, accountName, accountType, sure: true })) });
  await send(senior, `${client}/charts/${chart.id}/accounts`, { version: String(chart.version), reviewed: true, accounts: accounts.map(([accountCode, accountName, accountType]) => ({
    stableIdentity: accountCode, accountCode, accountName, accountType, normalBalance: ['ASSET', 'EXPENSE'].includes(accountType) ? 'DEBIT' : 'CREDIT', isPosting: true, parentStableIdentity: null })) });
  assert.deepEqual((await read(senior, `${client}/charts/${chart.id}/suggested-accounts`)).accounts, []);
  const publication = await read(manager, `${client}/charts/${chart.id}/publication`);
  await send(manager, `${client}/charts/${chart.id}/publish`, { version: String(publication.version ?? chart.version), reviewed: true, digest: publication.digest });
  const entries = ['PeriodCode,Entity,Currency,JournalId,LineId,DocumentNumber,PostingDate,SourceSystem,SourceUser,AccountCode,Debit,Credit,OriginalCurrency,OriginalAmount,FunctionalAmount',
    ...journals.flatMap(([id, day, debit, credit, amount]) => [`2026,HQ,QAR,${id},${id}-1,DOC-${id},${day},ERP,Clerk,${debit},${amount},0,QAR,${amount},${amount}`,
      `2026,HQ,QAR,${id},${id}-2,DOC-${id},${day},ERP,Clerk,${credit},0,${amount},QAR,-${amount},-${amount}`])];
  const { importBatchId } = await intake('general-ledger', 'general ledger 2026.csv', entries, 'import', await intake('general-ledger', 'general ledger 2026.csv', entries, 'preview'));
  await accept(`gl-sources/${importBatchId}/acceptance`, 'Ledger export of 10 January 2027');

  // The firm's list of statement lines, then the mapping to them. The Partner approves both.
  const linesPath = 'accounting/statement-lines', { suggested } = await read(manager, linesPath);
  await failure(await associate.post(linesPath, { expectedVersion: 0, lines: suggested, reviewed: true }), 403, 'scope.denied');
  await failure(await manager.post(linesPath, { expectedVersion: 0, lines: [...suggested, suggested[0]], reviewed: true }), 400, 'request.invalid');
  await send(manager, linesPath, { expectedVersion: 0, lines: suggested, reviewed: true });
  await failure(await manager.post(`${linesPath}/approval`, { version: 1, reviewed: true }), 400, 'gate.blocked');
  await send(partner, `${linesPath}/approval`, { version: 1, reviewed: true });
  const { lists: [approved] } = await read(associate, linesPath);
  assert.deepEqual([approved.name, approved.status, approved.preparedBy, approved.lines], ['Statement lines 1', 'APPROVED', 'Mia Manager', suggested]);
  const mappingId = (await send(senior, `datasets/${datasetId}/draft-mapping`, { taxonomyVersion: approved.name,
    allocations: accounts.map(([accountCode, , , destination, section]) => ({ accountCode, destination, section })) })).value;
  const mapping = `accounting/mappings/${mappingId}/approval`;
  await send(partner, mapping, { revision: (await read(partner, mapping)).revision, reviewed: true });

  // The plan: materiality, a significant risk with its work, the programme, the calendar, and the Partner's approval.
  const empty = { calculate: null, round: null, approve: null, createRisk: null, assessRisk: null, assignRiskOwner: null, clearRisk: null, linkProcedureRisk: null };
  const planning = async (who: Person, action: string, query: Record<string, string>, fields: object) => {
    const url = `${e}/audit-plan/commands`, { reviewBasis } = await read(who, `${url}/state?${new URLSearchParams({ action, ...query })}`);
    const draft = { requestId: randomUUID(), reviewBasis, reviewed: false, expectedRequestHash: null, fields: { action, ...empty, ...fields } };
    const { value } = await send(who, `${url}/preview`, draft);
    assert.deepEqual(value.state.blockers, []);
    return (await send(who, `${url}/actions`, { ...draft, fields: value.canonicalInput, reviewed: true, expectedRequestHash: value.requestHash })).value.result.resultId as string;
  };
  const source = (await read(partner, `${e}/audit-plan?mappingId=${mappingId}`)).materialitySource;
  const pins = { mappingId, expectedDatasetId: source.datasetId, expectedMappingVersion: String(source.mappingVersion), expectedDatasetDigest: source.datasetDigest };
  const assessmentId = await planning(manager, 'CALCULATE_MATERIALITY', pins, { calculate: { ...pins, benchmarkKind: 'REVENUE', destinationCode: null, ratePercent: '1', performancePercent: '75',
    trivialPercent: '5', rationale: 'Revenue is the stable measure of this trading company', qualitativeConsiderations: 'The bank reads the statements' } });
  await planning(partner, 'APPROVE_MATERIALITY', { assessmentId }, { approve: { assessmentId } });
  const riskId = await planning(manager, 'CREATE_RISK', {}, { createRisk: { area: 'Revenue', assertion: 'Occurrence', description: 'Revenue recognised before delivery', drivers: 'Sales bonus',
    significanceDecision: 'SIGNIFICANT', response: 'Cut-off and confirmation work', controlsConsidered: 'Delivery notes' } });
  const { preview: { procedures: _, ...programme } } = await read(manager, `${e}/workprogram`);
  await send(manager, `${e}/workprogram/adopt`, { ...programme, reviewed: true });
  /** The senior does every open procedure that is due in a phase, the manager reads and accepts it. */
  const work = async (phase: string) => {
    const { procedures } = await read(senior, `${e}/workprogram`), due = procedures.filter((p: { duePhase: string; status: string }) => p.duePhase === phase && p.status === 'OPEN');
    assert.ok(due.length, `No open procedure is due in ${phase}`);
    for (const { id, procedureCode } of due) {
      const path = `${e}/workprogram/procedures/${procedureCode}`;
      await send(senior, `${path}/submit`, { expected: { procedureId: id, revision: 0 }, workPerformed: `Work on ${procedureCode} performed and documented.`,
        evidenceReferences: [`WP-${procedureCode}`], conclusion: 'No exception was found.' });
    }
    // The manager's list names exactly the submitted papers, page by page, with the count of the database. Nobody waits for their own review.
    const waiting: { procedureCode: string; revision: number }[] = [];
    let page = 1, totalCount = 0;
    do {
      const list = await read(manager, `work/procedure-reviews?page=${page++}`);
      totalCount = list.totalCount;
      waiting.push(...list.items);
    } while ((page - 1) * 25 < totalCount);
    const [{ submitted }] = await db.$queryRaw<[{ submitted: number }]>`SELECT count(*)::int AS submitted FROM (SELECT DISTINCT ON ("procedureId") status
      FROM "AuditWorkprogramProcedureEvent" WHERE "engagementId" = ${engagementId}::uuid ORDER BY "procedureId", revision DESC) latest WHERE status = 'SUBMITTED'`;
    assert.deepEqual([totalCount, waiting.length, new Set(waiting.map(row => row.procedureCode)).size], [submitted, submitted, submitted]);
    assert.ok(due.every((row: { procedureCode: string }) => waiting.some(item => item.procedureCode === row.procedureCode && item.revision === 1)));
    assert.equal((await read(senior, 'work/procedure-reviews')).totalCount, 0);
    assert.equal((await read(finance, 'work/procedure-reviews')).totalCount, 0);
    for (const { id, procedureCode } of due) {
      const path = `${e}/workprogram/procedures/${procedureCode}`;
      await send(manager, `${path}/review`, { expected: { procedureId: id, revision: 1 }, decision: 'ACCEPT', rationale: 'Read with the evidence. Agreed.' });
    }
  };
  await work('PLANNING_APPROVAL');
  assert.equal((await read(manager, 'work/procedure-reviews')).totalCount, 0);
  await planning(manager, 'ASSESS_RISK', { riskId }, { assessRisk: { riskId, accountCode: '4000', likelihood: 2, magnitude: 3, fraud: false, criticalEstimate: false, rationale: 'High volume near the year end' } });
  const procedureId = (await read(senior, `${e}/workprogram`)).procedures.find((p: { duePhase: string }) => p.duePhase === 'FIELDWORK_SUBMISSION' && /revenue/i.test(JSON.stringify(p))).id;
  await planning(manager, 'LINK_PROCEDURE_RISK', { procedureId, riskId }, { linkProcedureRisk: { procedureId, riskId, expectedRiskId: null } });
  const expectedAssessmentId = (await read(partner, `${e}/audit-plan`)).routing[0].assessmentId;
  await planning(partner, 'CLEAR_RISK', { riskId }, { clearRisk: { riskId, expectedAssessmentId, note: 'The planned response answers the risk' } });
  await planning(partner, 'ASSIGN_RISK_OWNER', { riskId }, { assignRiskOwner: { riskId, expectedAssessmentId, ownerUserId: manager.id } });
  // The page says what is still open, also that a person's grade is missing.
  const { openItems } = await read(partner, `${e}/audit-plan`);
  assert.ok(openItems.includes('Ali Associate is on the team as staff associate, but has no staff grade. An administrator records it under Staff grades.'), JSON.stringify(openItems));
  await grade(associate, 'AUDIT_ASSOCIATE');
  await send(manager, `${e}/milestones`, { statutoryFilingCutoff: '2027-04-30' });
  const { initialApproval } = await read(partner, `${e}/audit-plan`);
  await send(partner, `${e}/audit-plan/approval`, { expectedPlanDigest: initialApproval.expectedPlanDigest, expectedVersion: initialApproval.expectedVersion,
    idempotencyKey: randomUUID(), reason: 'The plan answers the risks', reviewed: true });

  // The statements: adjustments, cash flow, equity, layout, the reviewed version and its files.
  const plans = `datasets/${datasetId}/adjustment-plans`, drafts = `datasets/${datasetId}/journal-drafts`;
  // One correction: a cost of 1,000 belongs to operating expenses. A second one stays a draft and must not reach the statements.
  const proposal = async (journalNumber: string, amount: string, accountCode = '6000') => ({ requestId: randomUUID(), reviewBasis: (await read(senior, drafts)).reviewBasis, journalNumber,
    purpose: 'REPORTING_ADJUSTMENT', origin: 'AUDIT_PROPOSED', reason: 'Transport of goods sold to staff', evidenceReference: 'WP-ADJ', reviewed: true,
    lines: [{ accountCode, debit: amount, credit: '0' }, { accountCode: '5000', debit: '0', credit: amount }] });
  const propose = async (journalNumber: string, amount: string) => (await send(senior, drafts, await proposal(journalNumber, amount))).value.journalId as string;
  // Only accounts of the client's own trial balance can be adjusted.
  assert.equal((await senior.post(drafts, await proposal('AJ-0', '5', '9100'))).status, 400);
  const journalId = await propose('AJ-1', '1000'), journal = `accounting/journals/${journalId}`;
  await propose('AJ-2', '777');
  const step = async (who: Person, action: string) => send(who, `${journal}/actions`, { requestId: randomUUID(), action, reviewBasis: (await read(who, `${journal}/workspace`)).reviewBasis, reason: 'Read and agreed',
    evidenceReference: 'WP-ADJ', reversalNumber: '', lines: [], reviewed: true });
  await step(senior, 'SUBMIT');
  await step(manager, 'POST');
  await send(manager, `${journal}/source-reflection`, { requestId: randomUUID(), reviewBasis: (await read(manager, `${journal}/workspace`)).reviewBasis, state: 'NOT_REFLECTED', evidence: 'Not in the trial balance', reviewed: true });
  const draftPlan = { requestId: randomUUID(), action: 'CREATE', reviewBasis: (await read(senior, plans)).reviewBasis, reason: 'Include the correction', evidenceReference: 'WP-ADJ',
    journals: [{ journalId, revision: (await read(senior, `${journal}/workspace`)).revision }] };
  const { planId } = (await send(senior, plans, { ...draftPlan, reviewed: true })).value, plan = `accounting/adjustment-plans/${planId}`;
  await send(senior, `${plan}/finalization`, { ...draftPlan, journals: [], requestId: randomUUID(), action: 'FINALIZE', reviewBasis: (await read(senior, plan)).reviewBasis, reviewed: true });
  const sources = await read(senior, `${e}/specialist-preparation/source-lines?periodId=${periodId}&mappingVersionId=${mappingId}`);
  const from = (journal: string, account: string) => {
    const line = sources.lines.find((item: { journal: string; accountCode: string }) => item.journal === journal && item.accountCode === account);
    return { generalLedgerLineId: line.lineId, signedAmount: line.signedAmount };
  };
  const flow = (section: string, description: string, amount: string, sourceAllocations: object[]) => ({ section, description, amount, isNonCash: false, movementDate: '2026-12-31',
    activityCode: section, sourceReferences: ['WP-CF'], classificationRationale: 'Read with the bank statements', ...(sourceAllocations.length && { sourceAllocations }) });
  const equity = (lineCode: string, description: string, openingAmount: string, profitOrLossAmount: string, closingAmount: string) => ({ lineCode, description, openingAmount, profitOrLossAmount,
    ociAmount: '0', capitalMovementAmount: '0', dividendsAmount: '0', closingAmount, evidenceReference: 'WP-EQ' });
  const buildId = (await send(senior, 'accounting/packages/builds', { adjustmentPlanId: planId, mappingVersionId: mappingId, framework: 'IFRS', periodStart: '2026-01-01', periodEnd: '2026-12-31',
    templateVersion: 'v1', supplementaryInformation: { cashBeginning: '40000', cashEnding: '55000', cashAccountCodes: ['1000'], openingCashEvidenceReferences: ['WP-CASH-1'],
      closingCashEvidenceReferences: ['WP-CASH-2'], fxCashAssessment: { state: 'ASSESSED_ZERO', evidenceReference: 'WP-FX', rationale: 'All cash is held in riyals' },
      // This company neither invested nor has other comprehensive income. Both are stated with zero.
      cashFlowLines: [flow('OPERATING', 'Cash from operations', '25000', [from('J2', '1100'), from('J5', '2000'), from('J6', '6000')]),
        flow('INVESTING', 'No investing activities', '0', []), flow('FINANCING', 'Loan repaid', '-10000', [from('J8', '2500')])],
      equityLines: [equity('CAPITAL', 'Share capital', '100000', '0', '100000'), equity('RETAINED', 'Retained earnings', '70000', '35000', '105000')],
      disclosures: [{ code: 'N1', response: 'Basis of preparation: IFRS', notApplicable: false }] } })).value;
  await server.calculatePendingPackages();
  const { packageId } = await read(senior, `${e}/financial-package-builds/${buildId}`), pkg = `accounting/packages/${packageId}`;
  // Every statement line is the accepted trial balance plus the posted correction. The draft correction is nowhere.
  const expected = new Map<string, number>(), sections = new Map<string, number>();
  for (const [code, , , line, section, , balance] of accounts) {
    const amount = balance + (code === '6000' ? 1000 : code === '5000' ? -1000 : 0);
    expected.set(line, (expected.get(line) ?? 0) + amount);
    sections.set(section, (sections.get(section) ?? 0) + amount);
  }
  const { statementTotals } = await read(senior, pkg);
  assert.deepEqual(statementTotals.map((row: { section: string; amount: string }) => [row.section, Number(row.amount)]), [...sections].sort(([a], [b]) => a.localeCompare(b)));
  const { lines: stated } = await db.financialPackage.findUniqueOrThrow({ where: { id: packageId }, select: { lines: true } });
  assert.deepEqual((stated as { destinationCode: string; amount: string }[]).map(row => [row.destinationCode, Number(row.amount)] as const).sort(([a], [b]) => a.localeCompare(b)), [...expected].sort(([a], [b]) => a.localeCompare(b)));
  // The layout comes ready made from the lines that the accounts are mapped to.
  const { lines } = await read(senior, `${client}/statement-layouts/standard`);
  const layout = (await send(senior, `${client}/statement-layouts/drafts`, { requestId: randomUUID(), layoutVersionId: null, expectedLayoutHash: null, reviewed: true,
    draft: { clientId, frameworkPolicy: 'IFRS', name: 'Annual statements', lines, supersedesLayoutId: null } })).value;
  await send(manager, `${client}/statement-layouts/${layout.layoutVersionId}/publish`, { requestId: randomUUID(), expectedLayoutHash: layout.resultLayoutHash, reason: 'Read and agreed', reviewed: true });
  const { linkDigest } = await read(manager, `${pkg}/cash-flow-source-review`);
  await send(manager, `${pkg}/cash-flow-source-review`, { requestId: randomUUID(), decision: 'APPROVED', reason: null, expectedPreviousReviewId: null, expectedLinkDigest: linkDigest });
  const renderer = new server.StatementRenderService(db, server.renderStatementDraftPdf);
  const rendered = async () => { while (await renderer.renderNext()); };
  const { manifest } = await read(senior, `${pkg}/presentation`), pinned = await send(senior, `${pkg}/presentation/pins`, { layoutVersionId: manifest.layoutVersionId });
  const pin = `${pkg}/presentation/pins/${pinned.revisionId}`;
  await send(manager, `${pin}/content-review`, { requestId: randomUUID(), decision: 'APPROVED', reason: null, expectedPreviousReviewId: null, expectedSnapshotSha256Hex: pinned.snapshotSha256Hex });
  await send(senior, `${pin}/artifacts/prepare`, { format: 'pdf' });
  await rendered();
  assert.equal((await senior.post(`${pin}/artifacts`, { format: 'pdf' })).headers.get('content-type'), 'application/pdf');
  await send(senior, `${pin}/candidate/prepare`);
  await rendered();
  const { revisionId } = await send(senior, `${pin}/candidate`);
  let composed = false;
  const composing = send(senior, `${pkg}/presentation/pins/${revisionId}/composition`).finally(() => { composed = true; });
  while (!composed) { await rendered(); await new Promise(done => setTimeout(done, 100)); }
  const { value: composition } = await composing;

  // The client contact signs in to the portal and accepts its terms.
  const { recommended } = await read(partner, 'commercial-settings/portal-terms');
  await send(partner, 'commercial-settings/portal-terms', { version: 0, text: recommended, reason: 'Read by our lawyer', approved: true });
  const { memberships: [place] } = await db.portalUser.findUniqueOrThrow({ where: { email: 'noor@gulf.example' }, include: { memberships: true } });
  const { token } = await server.issuePortalInvitation(place!.id);
  const portal = await finishPortalSignIn(server, await server.redeemPortalInvitation(token), 'A long and private phrase 2027');
  const portalCookies = { auditsphere_portal_session: portal.sessionToken, auditsphere_portal_csrf: portal.csrfToken };
  const cookie = Object.entries(portalCookies).map(pair => pair.join('=')).join('; ');
  const contact = { get: (path: string) => fetch(`${origin}/api/ui/portal${path}`, { headers: { cookie } }),
    post: (path: string, body: object) => fetch(`${origin}/api/ui/portal${path}`, { method: 'POST', headers: { cookie, origin, 'x-csrf-token': portal.csrfToken, 'content-type': 'application/json' }, body: JSON.stringify(body) }) };
  await ok(await contact.post('/first-sign-in', { acknowledged: true, termsDigest: sha256(recommended), engagementId }));

  const browser = await uiBrowser(origin);
  assert.ok(browser, 'This suite needs Chromium: the application renders the statements with it');
  let scanner: Awaited<ReturnType<typeof virusScanner>> | undefined;
  try {
    const cookies = (values: Record<string, string>) => Object.entries(values).map(([name, value]) => ({ name, value, url: origin, sameSite: 'Lax' as const }));
    const open = async (who: Person) => {
      const { sessionToken } = await server.createStaffSession(who.id);
      return browser.open(cookies({ auditsphere_session: sessionToken, 'XSRF-TOKEN': server.staffXsrfToken(sessionToken) }));
    };
    const desk = { senior: await open(senior), manager: await open(manager), partner: await open(partner), client: await browser.open(cookies(portalCookies)) };
    const visit = (page: Page, path: string) => page.goto(`${origin}/ui/${path}`);
    const wide = (page: Page) => page.setViewportSize({ width: 1440, height: 900 });
    /** The next step of the audit, recorded in the Workflow panel of the engagement. */
    const decide = async (who: 'manager' | 'partner', button: string, stage: string) => {
      const { page } = desk[who];
      await visit(page, `app/${e}`);
      const panel = page.locator('audit-engagement-workflow');
      await panel.getByRole('checkbox').check();
      await panel.getByRole('button', { name: button }).click();
      await panel.getByText('The decision is recorded.').waitFor();
      assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, stage);
      return panel;
    };

    // A document of the client becomes evidence: the senior asks, the manager publishes, the client sends it, the manager decides.
    const checked = async (who: Person, preview: string, path: string, body: object): Promise<string> => {
      const draft = { ...body, requestId: randomUUID(), reviewed: false }, { value } = await send(who, preview, draft);
      return (await send(who, path, { ...draft, reviewed: true, reviewBasis: value.reviewBasis, expectedRequestHash: value.requestHash })).value;
    };
    const asked = { description: 'Bank statement of December 2026', clientOwnerId: place!.portalUserId, membershipId: place!.id, reviewerId: manager.id, dueDate: '2027-02-15', requestedFormat: 'PDF' };
    const proposalId = await checked(senior, `${e}/native-shared-pbc-proposals/preview`, `${e}/native-shared-pbc-proposals`, asked);
    const requested = await checked(manager, `${e}/native-shared-pbc-publication/preview`, `${e}/pbc`, { ...asked, proposalId });
    const evidence = await evidenceStorage();
    try {
      const { page: contactPage, problems } = desk.client, { page: office, problems: officeProblems } = desk.manager;
      const deliver = async (name: string, text: string) => {
        await visit(contactPage, `portal/text-requests/${requested}`);
        await contactPage.getByLabel('PDF document').setInputFiles({ ...scannedPage(text), name });
        await contactPage.getByRole('checkbox', { name: 'This is the document I want to send for this request.' }).check();
        await contactPage.getByRole('button', { name: 'Send document' }).click();
        await contactPage.getByText('Received completely. Your audit team will check it.').waitFor();
        await visit(office, `app/${e}/pbc/portal-text`);
        await office.getByRole('checkbox', { name: 'The file is complete and belongs to this request.' }).check();
        await office.getByRole('button', { name: 'Check the file' }).click();
        await office.getByRole('button', { name: 'Accept as evidence' }).waitFor();
      };
      // A file with a virus is neither opened nor filed. The manager sends it back and the client reads why.
      await deliver('bank december.pdf', TEST_VIRUS);
      await office.getByRole('button', { name: 'Download the PDF' }).click();
      await office.getByText('The virus scan refused this file. Do not open it.').waitFor();
      await office.getByRole('button', { name: 'Accept as evidence' }).click();
      await office.getByText('Uploaded file was rejected by security scanning.').waitFor();
      assert.deepEqual([evidence.stored.size, await db.pbcDocumentDecision.count()], [0, 0]);
      const blocked = (await read(manager, `${e}/pbc`)).requests[0].localPdfUpload;
      const back = { decision: 'RETURNED', contentSha256: blocked.sha256, reviewed: true, reason: 'The virus scanner refused this file.' };
      await failure(await senior.post(`pbc-uploads/${blocked.uploadIntentId}/decision`, back), 403, 'scope.denied');
      await failure(await manager.post(`pbc-uploads/${blocked.uploadIntentId}/decision`, { ...back, contentSha256: 'a'.repeat(64) }), 409, 'revision.stale');
      await office.getByLabel('What must the client correct?').fill(back.reason);
      await photograph(office, 'client-document-decision', officeProblems);
      await wide(office);
      await office.getByRole('button', { name: 'Send back to the client' }).click();
      await office.getByText(`${back.reason} The client can send another document.`).waitFor();
      await visit(contactPage, `portal/text-requests/${requested}`);
      await contactPage.getByText(`${back.reason} Please send a corrected document.`).waitFor();
      await photograph(contactPage, 'client-document-returned', problems);
      await wide(contactPage);
      await deliver('bank december clean.pdf', 'Bank statement December 2026');
      await office.getByRole('button', { name: 'Accept as evidence' }).click();
      await office.getByText('and filed with the documents of this engagement.').waitFor();
      await visit(contactPage, `portal/text-requests/${requested}`);
      await contactPage.getByText('Accepted by your audit team').waitFor();
      const decisions = await db.pbcDocumentDecision.findMany({ orderBy: { decidedAt: 'asc' }, include: { document: { include: { versions: true } } } });
      assert.deepEqual(decisions.map(row => [row.decision, row.actorUserId, row.document?.filename, row.document?.versions.length, row.document?.sha256 === row.contentSha256]),
        [['RETURNED', manager.id, undefined, undefined, false], ['ACCEPTED', manager.id, 'bank december clean.pdf', 1, true]]);
      assert.equal(evidence.stored.size, 1);
      // The same answer again changes nothing, the opposite one is refused, and nobody rewrites a decision.
      const again = { decision: 'ACCEPTED', contentSha256: decisions[1]!.contentSha256, reviewed: true }, decided = `pbc-uploads/${decisions[1]!.uploadId}/decision`;
      assert.deepEqual(await send(manager, decided, again), { value: decisions[1]!.documentId });
      await failure(await manager.post(decided, { ...again, decision: 'RETURNED', reason: 'Changed my mind.' }), 400, 'gate.blocked');
      await assert.rejects(db.pbcDocumentDecision.updateMany({ data: { reason: 'Something else' } }));
      assert.equal(await db.document.count({ where: { engagementId } }), 1);
    } finally { await evidence.close(); }
    // The signed letter goes through the virus scan too.
    scanner = await virusScanner();

    // The menu names a page exactly when it opens for that person. The library and the group accounts open for everybody and have an entry once they hold something.
    const pages: Record<string, string> = { portfolio: 'portfolio', 'my-work': 'work/tasks?view=MY_TASKS', leads: 'leads', pipeline: 'pipeline', resources: 'practice/resources',
      accounting: 'accounting/clients', mappings: 'accounting/mappings', adjustments: 'accounting/journals', differences: 'accounting/differences', evidence: 'accounting/evidence',
      'fx-policies': 'accounting/currency-configuration', 'fx-remeasurement': 'accounting/remeasurement', reviews: 'accounting/reviews/page',
      'quality-reviews': 'quality-reviews', 'roll-forward': 'accounting/period-maintenance', restatements: 'accounting/period-maintenance', time: 'practice/time', 'firm-ledger': 'finance',
      'firm-books': 'finance/books', 'firm-invoices': 'finance/invoices', 'fee-settlements': 'finance/fee-agreements', analytics: 'practice/analytics?from=2027-01-01&to=2027-01-31', 'program-library': 'audit/library?view=library',
      settings: 'settings', administration: 'administration/overview', 'users-access': 'administration/access', microsoft365: 'administration/microsoft365', operations: 'operations' };
    const menus: Record<string, string[]> = {}, wrong: string[] = [];
    for (const [name, person] of Object.entries({ partner, manager, senior, associate, administrator, finance })) {
      const { destinations } = await read(person, 'workspace-availability'), opens: string[] = [];
      for (const [entry, path] of Object.entries(pages)) if ((await person.get(path)).status === 200) opens.push(entry);
      menus[name] = destinations.filter((entry: string) => !['technical-library', 'consolidation'].includes(entry)).sort();
      wrong.push(...menus[name]!.filter(entry => !opens.includes(entry)).map(entry => `${name}: ${entry} is in the menu and does not open`),
        ...opens.filter(entry => !menus[name]!.includes(entry)).map(entry => `${name}: ${entry} opens and is not in the menu`));
    }
    assert.deepEqual(wrong, []);
    assert.ok(['leads', 'pipeline', 'resources', 'settings'].every(entry => menus.partner!.includes(entry)), String(menus.partner));
    assert.ok(['accounting', 'my-work', 'portfolio', 'time'].every(entry => menus.senior!.includes(entry)), String(menus.senior));

    // The engagement page offers the preparation of the accounts exactly to the people for whom those pages open.
    const preparation = ['financial-package-inputs', 'reconciliation-preparation', 'specialist-preparation', 'analytical-preparation'], preparers: string[] = [];
    for (const [name, person] of Object.entries({ partner, manager, senior, associate })) {
      const { canPrepareAccounting } = await read(person, e);
      if (canPrepareAccounting) preparers.push(name);
      const answers = await Promise.all(preparation.map(async page => (await person.get(`${e}/${page}`)).status));
      assert.deepEqual(answers, preparation.map(() => canPrepareAccounting ? 200 : 403), name);
    }
    assert.ok(preparers.includes('senior'), String(preparers));
    { const { page } = desk.senior;
      await visit(page, `app/${e}`);
      await page.getByRole('link', { name: 'Build financial package' }).click();
      await page.getByRole('heading', { level: 1, name: /package/i }).waitFor(); }

    // The manager adds a task on the engagement page and gives it to the senior, who finds it under My work and completes it.
    { const { page, problems } = desk.manager, title = 'Agree the closing meeting';
      await visit(page, `app/${e}`);
      await page.getByRole('button', { name: 'Add a task' }).click();
      await page.getByLabel('Task title').fill(title);
      await page.getByRole('button', { name: 'Create the task' }).click();
      await page.getByRole('link', { name: title }).click();
      await page.getByRole('button', { name: 'Assign', exact: true }).click();
      await page.getByLabel('New owner').selectOption({ label: 'Sam Senior' });
      await page.getByRole('button', { name: 'Assign the task' }).click();
      await page.getByText('The task has a new owner.').waitFor();
      await photograph(page, 'task-actions', problems);
      await wide(page);
      const { page: own, problems: ownProblems } = desk.senior;
      await visit(own, 'app/work');
      await own.getByRole('link', { name: title }).waitFor();
      await photograph(own, 'my-work', ownProblems);
      await wide(own);
      await own.getByRole('link', { name: title }).click();
      await own.getByRole('button', { name: 'Complete task' }).click();
      await own.getByText('The task is completed.').waitFor();
      await own.getByRole('button', { name: 'Show history' }).click();
      await own.getByText('Completed by Sam Senior').waitFor();
      assert.equal((await db.workTask.findFirstOrThrow({ where: { engagementId, title } })).status, 'COMPLETED');
    }

    // A sample of the payments from the bank. Nobody chooses the entries, and an exception stays.
    const samples = `${e}/samples`, submitSampled = async () => senior.post(`${e}/workprogram/procedures/${sampledCode}/submit`, { expected: { procedureId, revision: 0 },
      workPerformed: 'Payments compared with the bank statements.', evidenceReferences: ['WP-BANK'], conclusion: 'One payment is too high.' });
    const sampledCode = (await read(senior, `${e}/workprogram`)).procedures.find((p: { id: string }) => p.id === procedureId).procedureCode;
    { const { page, problems } = desk.senior;
      await visit(page, `app/${e}/audit-fieldwork/samples`);
      await page.getByRole('button', { name: 'Draw a sample' }).click();
      await page.getByLabel(/^Procedure/).selectOption(procedureId);
      await page.getByLabel('Ledger account').selectOption('1000');
      await page.getByLabel('Entries to test').selectOption('CREDIT');
      await page.getByText('3 entries, 345,000.00 QAR.').waitFor();
      await page.getByLabel('Interval in QAR').fill('100000');
      await page.getByLabel('Tolerable misstatement in QAR').fill('2850');
      await page.getByLabel('What the sample shall show').fill('Payments are booked with the right amount.');
      await page.getByLabel('Why this method and size').fill('Large payments carry the risk of this account.');
      await page.getByRole('button', { name: 'Show the sample' }).click();
      await page.getByText('2 of 3 entries, 335,000.00 of 345,000.00 QAR.').waitFor();
      await photograph(page, 'sample-plan', problems);
      await wide(page);
      await page.getByRole('checkbox', { name: 'The plan fits the procedure.' }).check();
      await page.getByRole('button', { name: 'Keep this sample' }).click();
      await page.getByText('0 of 2, 0 exceptions').waitFor(); }
    const { samples: [drawn], accounts: ledgerAccounts } = await read(senior, samples);
    assert.deepEqual(ledgerAccounts.map((row: { code: string }) => row.code), [...new Set(journals.flatMap(([, , debit, credit]) => [debit, credit]))].sort());
    assert.deepEqual([drawn.status, drawn.untested, drawn.selection.oppositeCount, drawn.evaluation.projected], ['TESTING', 2, 1, null]);
    await failure(await submitSampled(), 400, 'gate.blocked', '2 selected ledger entries of this procedure are not tested yet.');
    // The same plan gives the same sample, so a second try changes nothing. A size that the ledger does not have is refused.
    const asPlanned = { procedureId, accountCode: '1000', side: 'CREDIT', plan: { method: 'MONETARY_UNIT', interval: '100000' }, tolerable: '2850', objective: 'Payments are booked with the right amount.',
      rationale: 'Large payments carry the risk of this account.' };
    const repeated = await send(senior, `${samples}/preview`, asPlanned);
    await failure(await senior.post(samples, { ...asPlanned, digest: repeated.digest, reviewed: true }), 400, 'gate.blocked');
    await failure(await senior.post(samples, { ...asPlanned, digest: 'a'.repeat(64), reviewed: true }), 400, 'revision.stale');
    await failure(await senior.post(`${samples}/preview`, { ...asPlanned, plan: { method: 'SYSTEMATIC', size: 4 } }), 400, 'gate.blocked');
    const overlap = [{ name: 'Small', from: '0', below: '200000', size: 1 }, { name: 'Large', from: '150000', below: null, size: null }];
    await failure(await senior.post(`${samples}/preview`, { ...asPlanned, plan: { method: 'STRATIFIED', strata: overlap } }), 400, 'gate.blocked', 'Groups "Small" and "Large" overlap.');
    await failure(await finance.get(samples), 403, 'scope.denied');
    { const { page, problems } = desk.senior;
      await page.getByRole('checkbox', { name: 'Choose entry 1' }).check();
      await page.getByLabel('Work performed').fill('Agreed to the bank statement and the invoice.');
      await page.getByLabel('Evidence').fill('WP-BANK-1');
      await page.getByRole('button', { name: 'Save the result' }).click();
      await page.getByText('1 of 2, 0 exceptions').waitFor();
      await page.getByRole('checkbox', { name: 'Choose entry 2' }).check();
      await page.getByRole('checkbox', { name: 'Exception: the entry is wrong or something is missing.' }).check();
      await page.getByLabel('Correct amount, if the amount is wrong').fill('109000');
      await page.getByLabel('Work performed').fill('The bank statement shows 109,000.');
      await page.getByLabel('Evidence').fill('WP-BANK-2');
      await page.getByRole('button', { name: 'Save the result' }).click();
      await page.getByText('2 of 2, 1 exceptions').waitFor();
      await page.getByText('1,000.00 QAR, tolerable 2,850.00 QAR.').waitFor();
      await photograph(page, 'sample-tested', problems);
      await wide(page); }
    const tested = await read(senior, `${samples}/${drawn.id}`), verdict = { basis: tested.basis, comment: 'Read with the bank statement.', reviewed: true };
    assert.deepEqual([tested.status, tested.canDecide, tested.canTest, tested.evaluation.known], ['TO_REVIEW', false, true, '1000']);
    await failure(await senior.post(`${samples}/${drawn.id}/decision`, { ...verdict, decision: 'ACCEPTED' }), 403, 'scope.denied');
    await failure(await manager.post(`${samples}/${drawn.id}/decision`, { ...verdict, decision: 'WITHDRAWN' }), 400, 'gate.blocked');
    await failure(await manager.post(`${samples}/${drawn.id}/decision`, { ...verdict, basis: 'b'.repeat(64), decision: 'ACCEPTED' }), 400, 'revision.stale');
    await assert.rejects(db.auditSampleResult.updateMany({ data: { deviation: false } }));
    await assert.rejects(db.auditSampleItem.create({ data: { firmId: senior.actor.firmId, clientId, engagementId, sampleId: drawn.id, id: randomUUID(), ordinal: 3,
      ledgerLineId: (await db.clientLedgerLine.findFirstOrThrow({ where: { accountCode: '4000' } })).id, amount: '1', reason: 'Another account' } }), /not an entry of this population/);
    await send(senior, `${e}/workprogram/procedures/${sampledCode}/submit`, { expected: { procedureId, revision: 0 }, workPerformed: 'Payments compared with the bank statements.', evidenceReferences: ['WP-BANK'],
      conclusion: 'One payment is too high.' });
    // Submitted work is not written over, also not without naming the version.
    await failure(await senior.post(`${e}/workprogram/procedures/${sampledCode}/submit`, { workPerformed: 'Something else entirely.', evidenceReferences: ['WP-X'], conclusion: 'Nothing found.' }), 409, 'state.conflict');
    const acceptWork = { expected: { procedureId, revision: 1 }, decision: 'ACCEPT', rationale: 'Read with the evidence. Agreed.' };
    await failure(await manager.post(`${e}/workprogram/procedures/${sampledCode}/review`, acceptWork), 400, 'gate.blocked', 'Review the sample of this procedure first.');
    { const { page } = desk.manager;
      await visit(page, `app/${e}/audit-fieldwork/samples`);
      await page.getByRole('button', { name: /^Open sample of/ }).click();
      await page.getByLabel('Your conclusion or reason').fill('The difference is below the tolerable amount and is recorded.');
      await page.getByRole('button', { name: 'Accept the sample' }).click();
      await page.getByText(/Accepted by Mia Manager/).waitFor(); }
    await send(manager, `${e}/workprogram/procedures/${sampledCode}/review`, acceptWork);

    // The links of a statement line stay inside this engagement and keep the line.
    { const { page } = desk.senior;
      for (const [link, target] of [['Analytical review for REVENUE', 'analysis/new'], ['Fieldwork for REVENUE', 'audit-fieldwork']] as const) {
        await visit(page, `app/${e}/statements`);
        await page.getByRole('link', { name: link }).click();
        await page.waitForURL(new RegExp(`/ui/app/${e}/${target}\\?.*line=REVENUE`));
        await page.getByRole('heading', { level: 1 }).first().waitFor();
      } }

    // Nobody edits the ledger under a sample. Other source data can only come as a new import with its own entries.
    await assert.rejects(db.clientLedgerLine.updateMany({ where: { accountCode: '1000' }, data: { functionalAmount: '1' } }));
    await assert.rejects(db.clientLedgerLine.deleteMany({ where: { accountCode: '1000' } }));

    // A finding names the exact version of the working paper behind it.
    const { value: { findingId } } = await send(senior, `${e}/audit-plan/findings`, { findingType: 'Payment control', impactDescription: 'One payment was booked with a wrong amount.', monetaryAmount: '1000' });
    { const { page } = desk.senior;
      await visit(page, `app/findings/${findingId}`);
      await page.getByText('No working paper is named yet.').waitFor();
      await page.getByLabel('Working paper', { exact: true }).selectOption(sampledCode);
      await page.getByRole('button', { name: 'Add working paper' }).click();
      const { revision } = await db.auditWorkprogramProcedureEvent.findFirstOrThrow({ where: { procedureId }, orderBy: { revision: 'desc' } });
      await page.getByText(new RegExp(`^${sampledCode} .*, version ${revision}, added by Sam Senior`)).waitFor();
      await failure(await senior.post(`findings/${findingId}/papers`, { procedureCode: sampledCode, revision: revision + 1, reviewed: true }), 409, 'revision.stale');
      await failure(await finance.get(`findings/${findingId}/papers`), 403, 'scope.denied');
      await assert.rejects(db.auditFindingPaper.updateMany({ data: { revision: 1 } }));
      assert.deepEqual((await db.auditFindingPaper.findMany()).map(row => [row.findingId, row.procedureId, row.revision, row.linkedBy]), [[findingId, procedureId, revision, senior.id]]); }

    // Fieldwork goes to the manager, then to the Partner.
    await work('FIELDWORK_SUBMISSION');
    const { expectedPlanDigest, expectedVersion } = (await read(senior, `${e}/audit-plan`)).fieldwork.submission;
    await send(senior, `${e}/audit-plan/submission`, { expectedPlanDigest, expectedVersion, idempotencyKey: randomUUID(), reviewed: true });
    await send(manager, `${e}/completion/workprogram-approval`, { rationale: 'All fieldwork read and agreed' });
    await send(manager, `${e}/completion/srm`, { recommendations: 'The work supports an unmodified opinion.' });
    // The memorandum collects the facts of the audit by itself, each with the page of its evidence.
    const { partnerClearanceBasis, memorandum } = await read(partner, `${e}/completion`), part = (key: string) => memorandum.sections.find((row: { key: string }) => row.key === key);
    assert.deepEqual([memorandum.version, memorandum.recommendations, part('MATERIALITY').lines[0], part('ADJUSTMENTS').lines], [1, 'The work supports an unmodified opinion.', { label: 'Overall', detail: '3800 QAR' }, [
      { label: 'AJ-1 Transport of goods sold to staff', detail: '1000 QAR, posted' }, { label: 'AJ-2 Transport of goods sold to staff', detail: '777 QAR, draft' }]]);
    assert.deepEqual([part('SAMPLES').path, part('SAMPLES').lines], ['audit-fieldwork/samples', [{ label: `${sampledCode}, account 1000`, detail: '1 exceptions, known 1000 QAR, projected 1000 QAR, tolerable 2850 QAR' }]]);
    // A new adjustment makes it out of date.
    const { memorandumSummary } = await import('../../../packages/server/dist/modules/fieldwork/memorandum-summary.js');
    const { sourceDigest, materialityAssessmentId } = await db.summaryReviewMemorandum.findFirstOrThrow({ where: { engagementId } }), auditFile = { firmId: senior.actor.firmId, clientId, engagementId };
    assert.equal((await db.$transaction(tx => memorandumSummary(tx, auditFile, materialityAssessmentId))).sourceDigest, sourceDigest);
    await assert.rejects(db.$transaction(async tx => {
      await tx.adjustmentJournal.create({ data: { ...auditFile, reference: 'AJ-3', memo: 'Payment corrected', createdBy: senior.id } });
      const changed = await memorandumSummary(tx, auditFile, materialityAssessmentId);
      throw new Error(changed.sourceDigest === sourceDigest ? 'unchanged' : 'out of date');
    }), /out of date/);
    await send(partner, `${e}/completion/clearance`, { srmId: partnerClearanceBasis.currentSrmId, keyRiskAreasComment: 'Revenue answered', notesComment: 'No open notes', criticalConfirmationsCleared: true });

    // The senior sees what is still open, but only the staffed manager or Partner decides.
    const early = { command: 'APPROVE_MANAGER_REVIEW', expectedVersion: 4, idempotencyKey: randomUUID(), reviewed: true };
    await failure(await senior.post(`${e}/workflow/decision`, early), 403, 'scope.denied');
    { const { page, problems } = desk.manager;
      await visit(page, 'app/accounting/statement-lines');
      await page.getByText('Statement lines 1, approved by Pat Partner').waitFor();
      await photograph(page, 'statement-lines', problems);
      await wide(page);
      await page.getByRole('button', { name: 'Change the list' }).click();
      await page.getByLabel('Code').first().waitFor();
      // From the fieldwork page to the procedures, and to the pages that nothing linked to before.
      await visit(page, `app/${e}/audit-fieldwork`);
      await page.getByRole('link', { name: 'Open the workprogram' }).click();
      await page.getByRole('heading', { name: 'Audit workprogram' }).waitFor();
      for (const place of ['uncorrected-differences', 'tb-account-sampling', 'bank-booked-sources', 'bank-closing-controls', 'gl-transaction-cutoff']) {
        await visit(page, `app/${e}/audit-fieldwork`);
        await page.locator(`a[href$="/audit-fieldwork/${place}"]`).click();
        await page.waitForURL(url => url.pathname.endsWith(place));
        await page.waitForLoadState('networkidle');
        assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1, place);
      } }
    await decide('manager', 'Pass the audit to the Partner', 'PARTNER_APPROVAL');
    const { summary } = await read(senior, `${e}/lifecycle`);
    assert.deepEqual([summary.stageIndex, summary.stageLabel, summary.responsibleRole], [8, 'Partner Approval & Signing', 'EngagementPartner']);
    assert.ok(summary.blockedReasons.includes('The signed representation letter is missing, or the Partner has not checked it yet.'));
    assert.deepEqual([(await read(senior, `${e}/progress`)).phase, (await read(senior, 'portfolio/progress')).total], ['Partner sign-off', 1]);
    await failure(await partner.post(`${e}/workflow/decision`, { ...early, command: 'AUTHORIZE_FINAL_REPORT', expectedVersion: 5 }), 400, 'gate.blocked');
    await work('PRE_SIGNING_REVIEW');

    // The report waits for the client's approval of the statements and for the signed letter.
    const quality = await firm.hire('Quinn Quality', 'QualityPartner');
    await send(quality, `quality-reviews/clients/${clientId}/public-interest`, { publicInterest: false, category: null, rationale: 'Private trading company without public accountability', requestKey: randomUUID(), expectedVersion: 0 });
    await send(quality, `${e}/completion/eqr-applicability`, { required: false, criteria: [], rationale: 'No criterion applies to this private trading company', reviewerUserId: null,
      reviewerBasis: null, requestKey: randomUUID(), expectedVersion: 0 });
    // A modified opinion names the area and the reason, whoever sends it.
    for (const wrong of [{ opinionType: 'QUALIFIED', basis: 'The stock count was not observed.' }, { opinionType: 'QUALIFIED', focusArea: 'Inventory', basis: '' }, { opinionType: 'ADVERSE', basisOfOpinion: 'Something is wrong here.' }])
      await failure(await partner.post(`${e}/completion/opinion`, wrong), 400, 'request.invalid');
    const opinion = await send(partner, `${e}/completion/opinion`, { opinionType: 'UNMODIFIED', basisOfOpinion: 'The financial statements present fairly in all material respects.' });
    const sign = () => partner.post(`deliverables/${opinion.id}/sign`, {});
    await failure(await sign(), 400, 'STATEMENTS_NOT_MANAGEMENT_APPROVED');
    const seen = await ok(await contact.get(`/accounting/packages/${packageId}`));
    await ok(await contact.post(`/accounting/packages/${packageId}/decision`, { decision: 'APPROVED', reviewed: true, expectedHash: seen.packageHash, requestId: randomUUID(), expectedLatestDecisionId: seen.latestDecisionId,
      presentationRevisionId: seen.composition.presentationRevisionId, presentationCompositionId: seen.composition.compositionId, compositionManifestDigest: seen.composition.compositionManifestDigest,
      comment: '', evidenceReference: 'Board resolution of 20 March 2027' }));
    for (const [who, stage] of [[manager, 'ACCOUNTING_REVIEW'], [partner, 'PARTNER_APPROVAL']] as const)
      await send(who, `${pkg}/reviews`, { requestId: randomUUID(), expectedLatestDecisionId: (await read(who, pkg)).reviews.at(-1).id, stage, decision: 'APPROVED', evidenceMode: 'SIGNED_IN',
        evidenceReference: 'Read in full', comment: null, presentationRevisionId: revisionId, presentationCompositionId: composition.id, compositionManifestDigest: composition.manifestDigest });
    await failure(await sign(), 400, 'SIGNED_LOR_MISSING');

    // The manager prepares the letter, the Partner approves and shares it.
    const letter = `app/${e}/completion/representation-letter`;
    await failure(await senior.post(`${e}/representation-letter`, {}), 400, 'request.invalid');
    { const { page, problems } = desk.manager;
      await visit(page, letter);
      await page.getByLabel('Client contact who gets the letter').selectOption({ label: 'noor@gulf.example' });
      await page.getByLabel('Name of the person who signs').fill('Salma Al Kuwari');
      await page.getByLabel('Position in the company').fill('General manager');
      await page.getByLabel('Why this person may sign for the company').fill('General manager according to the commercial registration on file.');
      await page.getByRole('checkbox', { name: 'I checked the text against the audit file, and who signs it.' }).check();
      await photograph(page, 'representation-letter-text', problems);
      await wide(page);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.getByRole('button', { name: 'Create the letter' }).click();
      await page.getByRole('button', { name: 'Create this version' }).click();
      await page.getByRole('heading', { name: 'Version 1' }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Approve and share with the client' }).count(), 0); }
    { const { page } = desk.partner;
      await visit(page, letter);
      await page.getByRole('button', { name: 'Approve and share with the client' }).click();
      await page.getByRole('button', { name: 'Approve and share', exact: true }).click();
      await page.getByText('noor@gulf.example').first().waitFor();
      await page.getByRole('button', { name: 'Approve and share with the client' }).waitFor({ state: 'detached' }); }

    // The client reads it, signs it and sends it. The first scan misses a page, so the Partner sends it back.
    const upload = async (text: string) => {
      const { page } = desk.client;
      await page.getByLabel('Signed letter as PDF').setInputFiles(scannedPage(text));
      await page.getByRole('checkbox', { name: /has all pages of the letter, signed by Salma Al Kuwari/ }).check();
      await page.getByRole('button', { name: 'Send the signed letter' }).click();
      await page.getByText(/Your signed letter arrived on/).waitFor();
    };
    { const { page } = desk.client;
      await visit(page, 'portal');
      await page.getByRole('link', { name: 'Open the letter' }).click();
      await page.getByRole('checkbox', { name: /I received this letter/ }).check();
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      await upload('Signed letter, first page only'); }
    const check = async (text: string, button: string) => {
      const { page } = desk.partner;
      await visit(page, `app/${e}/completion`);
      const open = page.locator('[data-signed-letter]', { has: page.getByRole('button', { name: button }) });
      await open.getByRole('textbox').fill(text);
      await open.getByRole('checkbox').check();
      await open.getByRole('button', { name: button }).click();
      await open.waitFor({ state: 'detached' });
    };
    // The client confirmed that the letter arrived, but nobody has checked a signed copy yet.
    const obtained = async () => (await read(partner, `${e}/completion`)).representations.map((row: { obtained: boolean; signatoryName: string | null }) => [row.obtained, row.signatoryName]);
    assert.deepEqual(await obtained(), [[false, null]]);
    await check('The second page is missing.', 'Send it back to the client');
    { const { page, problems } = desk.client;
      await page.reload();
      await page.getByText(/sent the copy of .* back: The second page is missing\. Please send a new one\./).waitFor();
      await photograph(page, 'representation-letter-client', problems);
      await wide(page);
      await upload('Signed letter, all pages');
      // This window is closed for now. It would ask for the letter again after the release, when the portal no longer has it.
      await page.goto('about:blank'); }
    const { scan } = await read(partner, `deliverables/${(await db.nativeRepresentationScan.findFirstOrThrow({ orderBy: { uploadedAt: 'desc' } })).deliverableId}/native-representation-scan`);
    await failure(await manager.post(`representation-scans/${scan.scanId}/verify`, { expectedSha256: scan.scanSha256, reason: 'Signature checked', reviewed: true }), 403, 'scope.denied');
    await check('Signature, person and all pages checked', 'The letter is in order');
    assert.deepEqual(await obtained(), [[true, 'Salma Al Kuwari']]);
    { const { page, problems } = desk.partner;
      await visit(page, letter);
      await page.getByRole('heading', { name: 'Version 1' }).waitFor();
      await photograph(page, 'representation-letter-checked', problems);
      await wide(page); }

    // The Partner signs and authorizes the report. Finance posts the balance invoice that this drafted.
    await ok(await sign());
    await decide('partner', 'Authorize the final report', 'DELIVERABLE_RELEASE');
    const { items } = await read(finance, 'finance/invoices'), balance = items.find((item: { invoiceNumber: string }) => item.invoiceNumber.endsWith('-BAL'));
    assert.equal(balance.status, 'DRAFT');
    await send(finance, `finance/invoices/${balance.id}/submit`);
    await send(checker, `finance/invoices/${balance.id}/approve`, { reviewed: true });
    await failure(await finance.get(`finance/invoices/${balance.id}/document`), 400, 'gate.blocked');
    await send(finance, `finance/invoices/${balance.id}/post`);
    // Finance prints the invoice on the firm's letterhead.
    const printed = await finance.get(`finance/invoices/${balance.id}/document`);
    assert.match(printed.headers.get('content-disposition')!, /Invoice-.*-BAL\.docx/);
    const { unzip } = await import('../../../packages/server/dist/platform/docx.js');
    assert.match(unzip(Buffer.from(await printed.arrayBuffer()))!.get('word/document.xml')!.toString('utf8').replace(/<[^>]+>/g, ' '), new RegExp(`${balance.invoiceNumber}.*Gulf Trading.*Total`, 's'));
    await failure(await senior.get(`finance/invoices/${balance.id}/document`), 403, 'scope.denied');

    // The Partner reads what leaves the firm together, and issues it.
    const { value: candidateId } = await send(partner, `${e}/completion/release-candidate`, { packageId });
    { const { page, problems } = desk.partner;
      await visit(page, `app/releases/${candidateId}`);
      const checkpoint = page.getByRole('region', { name: 'Record manifest checkpoint' });
      await checkpoint.getByRole('button', { name: 'Read the manifest of this candidate' }).click();
      await checkpoint.getByText(packageId, { exact: true }).waitFor();
      assert.equal(await checkpoint.getByText('Missing', { exact: true }).count(), 0);
      await photograph(page, 'release-candidate', problems);
      await wide(page);
      await checkpoint.getByLabel('Authorized release key').fill('REL-2026-GULF');
      await checkpoint.getByRole('checkbox').check();
      await checkpoint.getByRole('button', { name: 'Record checkpoint' }).click();
      const issue = page.getByRole('region', { name: 'Issue exact package' });
      await page.getByText(/^verified — Checkpoint verified/).waitFor();
      await issue.getByLabel('Authorized release key').fill('REL-2026-GULF');
      await issue.getByRole('button', { name: 'Issue release' }).click();
      await page.getByText('This candidate already has an immutable release event.').waitFor(); }
    // The last procedure is due after the signature. The senior does it and the manager accepts it, both on the screen.
    const last = async (who: 'senior' | 'manager') => {
      const { page } = desk[who];
      await visit(page, `app/${e}/audit-plan?workprogram=open`);
      await page.locator('audit-workprogram-editor select').selectOption('WF-20-10');
      return page;
    };
    { const page = await last('senior');
      await page.getByLabel('Work performed').fill('The signed report and the statements were put together.');
      await page.getByLabel('Evidence references').fill('Signed report of today');
      await page.getByRole('textbox', { name: 'Conclusion' }).fill('Complete and ready for the client.');
      await page.getByRole('button', { name: 'Submit procedure for review' }).click();
      await page.getByText('Submitted · Revision 1').waitFor(); }
    { const page = await last('manager');
      await page.getByLabel('Review comments').fill('Compared with the signed files.');
      await page.getByRole('button', { name: 'Accept procedure' }).click();
      await page.getByText('Reviewed · Revision 2').waitFor(); }
    const released = await decide('partner', 'Release the final package', 'COMPLIANCE_COUNTDOWN');
    await photograph(desk.partner.page, 'workflow-released', desk.partner.problems);
    await released.getByText('Lock compliance archive').waitFor();
    assert.deepEqual((({ stageIndex, complianceCountdownDays, localArchiveState }) => [stageIndex, complianceCountdownDays, localArchiveState])((await read(senior, `${e}/lifecycle`)).summary), [10, 60, 'SCHEDULED']);

    // After the release nobody sends or decides on documents any more, and staff change no working paper.
    const late = scannedPage('Too late').buffer;
    assert.notEqual((await contact.post(`/requests/${requested}/uploads`, { requestId: randomUUID(), fileName: 'late.pdf', contentType: 'application/pdf', byteCount: String(late.length), sha256: createHash('sha256').update(late).digest('hex') })).status, 200);
    assert.notEqual((await senior.post(samples, { ...asPlanned, digest: repeated.digest, reviewed: true })).status, 200);
    assert.equal(await db.nativePbcPdfUpload.count(), 2);

    // The activity trail of the file names people and never shows an internal number.
    const { trail } = await read(partner, `${e}/completion`);
    assert.ok(trail.some((row: { actor: string }) => row.actor === 'Pat Partner'), JSON.stringify(trail[0]));
    assert.ok(trail.every((row: { actor: string }) => !/^[0-9a-f-]{36}$/.test(row.actor)));

    // The client collects the final documents. After the file is closed they are gone from the portal.
    { const { page } = desk.client;
      await visit(page, 'portal');
      const documents = page.getByRole('region', { name: 'Final documents' });
      const download = page.waitForEvent('download');
      await documents.getByRole('link', { name: /Download the final documents/ }).click();
      const file = await download;
      assert.match(file.suggestedFilename(), /\.zip$/);
      // Five parts that the client can read. Nothing in them is technical data.
      const parts = unzip(readFileSync(await file.path()))!, words = (name: string) => unzip(parts.get(name)!)!.get('word/document.xml')!.toString('utf8').replace(/<[^>]+>/g, ' ');
      assert.deepEqual([...parts.keys()], ['1-auditors-report.pdf', '1-financial-statements.pdf', '2-management-letter.docx', '3-representation-letter.pdf', '4-correspondence.docx', '5-fee-note.docx']);
      for (const name of [...parts.keys()].filter(key => key.endsWith('.pdf'))) assert.equal(parts.get(name)!.subarray(0, 5).toString(), '%PDF-', name);
      assert.deepEqual(parts.get('3-representation-letter.pdf'), scannedPage('Signed letter, all pages').buffer);
      assert.match(words('2-management-letter.docx'), /We have no points about internal control to report/);
      assert.match(words('4-correspondence.docx'), /Bank statement of December 2026.*Document accepted/s);
      assert.match(words('5-fee-note.docx'), new RegExp(`${balance.invoiceNumber}.*Total`, 's')); }
    // The archive takes the working papers with it: work, evidence, samples and reviews.
    const { archiveId } = await send(partner, 'records/archives', { clientId, engagementId, profileId: 'FSA_STATUTORY_ARCHIVE', profileVersion: 1 });
    const { value: built } = await send(partner, `records/archives/${archiveId}/build`, { commercialBundleId: null, requestKey: randomUUID() });
    const archived = new Map((await db.recordsArchiveManifestEntry.findMany({ where: { manifestId: built.manifestId } })).map(entry => [entry.relativeName, Buffer.from(entry.payloadBytes).toString('utf8')]));
    const inPaper = (name: string, pattern: RegExp) => assert.match(archived.get(`working-papers/${name}.csv`)!, pattern);
    inPaper('procedures', /WF-20-10,.*Signed report of today.*Sam Senior/);
    inPaper('samples', /1000,CREDIT,MONETARY_UNIT,2,J6,.*true,109000,"The bank statement shows 109,000\.",WP-BANK-2,Sam Senior/);
    inPaper('sample-reviews', /ACCEPTED,The difference is below the tolerable amount and is recorded\.,Mia Manager/);
    inPaper('evidence-documents', /bank december clean\.pdf,03_Fieldwork & Testing,1,[a-f0-9]{64}/);
    inPaper('findings', new RegExp(`RAISED,Payment control,One payment was booked with a wrong amount\\.,1000,OPEN,,,${sampledCode} version \\d+,Sam Senior`));
    inPaper('trial-balances', /HQ,1000,Cash at bank,55000,QAR/);
    inPaper('audit-trail', /Pat Partner,AUDIT_DELIVERABLE_RELEASED/);
    assert.ok(archived.has('client-bundle/4-correspondence.docx'));
    const ready = await read(partner, `${e}/early-lock/readiness`);
    assert.deepEqual(ready.blockers, []);
    await send(partner, `${e}/early-lock`, { expectedRevision: String(ready.revision), partnerConfirmed: true, rationale: 'All papers are complete and filed.', archiveReadinessDigest: ready.archiveReadinessDigest });
    const closed = await read(senior, `${e}/progress`);
    assert.deepEqual([closed.canonicalStage, closed.gateOpen, closed.gates], ['ARCHIVED_READ_ONLY', false, []]);
    assert.deepEqual(await ok(await contact.get('/bundles')), { bundles: [] });
    // The Partner closes the period on its page, reopens it, closes it again and opens the next year from it.
    { const { page } = desk.partner;
      await visit(page, `app/${periodPath}`);
      for (const [button, done] of [['Close period', 'The period is closed.'], ['Reopen period', 'The period is active again.'], ['Close period', 'The period is closed.']] as const) {
        await page.getByLabel('Reason (at least 10 characters)').fill(`${button}: the audit file is complete.`);
        await page.getByRole('button', { name: button }).click();
        await page.getByText(done, { exact: true }).waitFor();
      }
      await page.getByRole('list', { name: 'Status history' }).getByText(/Activated by Mia Manager/).waitFor();
      // The statements stay readable for a closed period.
      assert.equal((await read(partner, `${e}/statements/workspace?section=split`)).lines.length > 0, true);
      await page.getByRole('link', { name: 'Roll forward' }).click();
      await page.getByLabel('Client').selectOption(clientId);
      await page.getByLabel('Closed prior period').selectOption(periodId);
      for (const [label, value] of [['New period code', '2027'], ['Start date', '2027-01-01'], ['End date', '2027-12-31'], ['Prior closing amount', '55000'], ['Current opening amount', '55000'],] as const) await page.getByLabel(label).fill(value);
      await page.getByLabel('Closing evidence file').setInputFiles({ name: 'signed statements 2026.pdf', mimeType: 'application/pdf', buffer: Buffer.from('signed statements') });
      await page.getByRole('button', { name: 'Preview roll-forward' }).click();
      await page.getByRole('checkbox', { name: /I reviewed this exact preview/ }).check();
      await page.getByRole('button', { name: 'Create draft period' }).click();
      await page.getByRole('heading', { name: 'Verified command receipt' }).waitFor();
      const next = await db.clientReportingPeriod.findFirstOrThrow({ where: { clientId, periodCode: '2027' } });
      assert.deepEqual([next.status, next.priorPeriodId], ['DRAFT', periodId]); }
    // The readiness panel tells the manager that commercial evidence is for other roles. The senior sees tasks instead of the stage decision, and no client messages.
    assert.deepEqual(Object.values(desk).flatMap(place => place.problems).filter(problem => !/\/(onboarding-readiness|workflow|communications) answered 403$/.test(problem)), []);
  } finally { await scanner?.close(); await browser.close(); }
}));

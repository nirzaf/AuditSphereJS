import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { driveWorkprogram } from '../../../tests/integration/workprogram.js';
import { recordEqrApplicability } from '../../../tests/integration/eqr.js';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient, type YearlyClient } from './yearly-engagement-fixture.js';

/** Puts an audit before the Partner's authorization of the report, with everything that comes earlier in place. */
async function readyForReport({ server, db, firmId, clientId: client, partner, colleague }: YearlyClient, engagementId: string) {
  const clientId = client(), scope = { firmId, clientId, engagementId }, { Decimal6 } = server;
  await db.user.create({ data: { id: randomUUID(), email: 'riley@pat.example', displayName: 'Riley Reviewer', role: 'REVIEWER' } });
  const { id: reviewerId } = await db.user.findUniqueOrThrow({ where: { email: 'riley@pat.example' } });
  await db.membership.create({ data: { userId: reviewerId, ...scope, role: 'REVIEWER' } });
  await db.roleGrant.createMany({ data: [...['LIFECYCLE_COMMAND', 'MATERIALITY_APPROVE', 'REVIEW_RESOLVE'].map(capability => [partner.id, capability] as const),
    ...['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND', 'REVIEW_RAISE'].map(capability => [reviewerId, capability] as const)]
    .map(([userId, capability]) => ({ userId, capability, ...scope, grantedBy: colleague.id, grantedAt: new Date(Date.now() - 60_000), reason: 'audit team' })) });
  await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: partner.id, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: colleague.id } });
  const document = await db.document.create({ data: { engagementId, key: 'balance/tb.csv', sha256: 'a'.repeat(64), filename: 'tb.csv' } });
  const imported = await db.tbImport.create({ data: { ...scope, documentId: document.id, sha256: 'a'.repeat(64), status: 'FINALIZED', rowCount: 2 } });
  const taxonomy = await db.taxonomyVersion.create({ data: { firmId, name: 'STE', version: 1, status: 'APPROVED', createdBy: reviewerId, approvedBy: partner.id, approvedAt: new Date() } });
  const mapping = await db.mappingApproval.create({ data: { ...scope, importId: imported.id, taxonomyVersionId: taxonomy.id, digest: 'b'.repeat(64), rowCount: 2, approvedBy: reviewerId } });
  const publication = await db.balancePublication.create({ data: { ...scope, importId: imported.id, sequence: 1, currency: 'QAR', rowCount: 2, digest: 'b'.repeat(64), publishedBy: reviewerId, mappingApprovalId: mapping.id,
    rows: { create: [{ position: 0, code: '100', name: 'Cash', fsli: 'Cash', current: '2000000', prior: '0' }, { position: 1, code: '400', name: 'Revenue', fsli: 'Revenue', current: '-2000000', prior: '0' }] } } });
  const amount = (value: string) => Decimal6.from(value);
  await db.materialityAssessment.create({ data: { ...scope, publicationId: publication.id, taxonomyVersionId: taxonomy.id, benchmarkKind: 'REVENUE', sourceLineCount: 1, currency: 'QAR',
    benchmarkAmount: '2000000', planningMateriality: '20000', tolerableError: '15000', sadThreshold: '1000', ratePercent: '1', performancePercent: '75', trivialPercent: '5',
    calculatedAt: new Date(Date.now() - 10_000), rawPlanningMateriality: '20000', policyVersion: server.materialityPolicyVersion, status: 'APPROVED',
    inputHash: server.materialityInputHash({ mappingVersionId: taxonomy.id, datasetDigest: 'b'.repeat(64), kind: 'REVENUE', benchmarkAmount: amount('2000000'), normalization: [],
      rawPlanningMateriality: amount('20000'), planningMateriality: amount('20000'), ratePercent: amount('1'), performancePercent: amount('75'), trivialPercent: amount('5') }),
    calculatedBy: reviewerId, approvedBy: partner.id, approvedAt: new Date(Date.now() - 5_000) } });
  await db.engagement.update({ where: { id: engagementId }, data: { state: 'PARTNER_APPROVAL' } });
  await driveWorkprogram(server, { engagementId, preparerId: reviewerId, reviewerId: partner.id, through: 'POST_SIGNING_BEFORE_RELEASE' });
  const opinion = await server.recordAuditOpinion(partner.id, engagementId, { opinionType: 'UNMODIFIED', basisOfOpinion: 'The financial statements present fairly in all material respects.' });
  await recordEqrApplicability(server, { engagementId, partnerId: partner.id });
  await server.approveReportSignature(partner.id, engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, requestKey: randomUUID() });
}

test('[R23-D01] the released report drafts the balance invoice, the bundle ships with it, and overdue fees wait for the Partner', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, partner, colleague, finance, checker, administrator, origin } = firm;
  const { evaluateEvidence } = await import('../../../packages/server/dist/modules/governance/lifecycle.js');
  const { agreementId, engagementId } = await firm.year('2026-01-01', '2026-12-31');
  const agreement = async () => ok(await finance.get(`finance/fee-agreements/${agreementId}`));
  const gate = async (id: string, command: 'AUTHORIZE_FINAL_REPORT' | 'RELEASE_FINAL_PACKAGE') =>
    (await evaluateEvidence(db, await db.engagement.findUniqueOrThrow({ where: { id } }), command, partner.id)).unmet.map(item => item.code);
  const trigger = `fee-agreements/${agreementId}/balance-trigger`;

  // The advance is paid, but the report is not released.
  const before = await agreement();
  assert.deepEqual([before.balanceDraftBlocker, before.releaseRecorded, before.balanceTrigger], ['VERIFY_INTERNAL_PACKAGE_PUBLICATION', false, null]);
  await failure(await finance.post(`fee-agreements/${agreementId}/balance-invoice`, { reviewed: true }), 400, 'gate.blocked');

  // The signed letter may name another day. Only finance records that, and it can be withdrawn.
  const clause = { version: 0, clause: 'Section 5: the balance falls due on 1 March.', reviewed: true };
  for (const person of [partner, administrator]) await failure(await person.post(trigger, clause), 403, 'scope.denied');
  for (const wrong of [{ clause: 'short' }, { reviewed: false }, { clause: null }]) await failure(await finance.post(trigger, { ...clause, ...wrong }), 400, 'request.invalid');
  await failure(await finance.post(`fee-agreements/${randomUUID()}/balance-trigger`, clause), 403, 'scope.denied');
  assert.deepEqual(await ok(await finance.post(trigger, clause)), { value: { version: 1 } });
  await failure(await finance.post(trigger, clause), 400, 'revision.stale');
  const named = await agreement();
  assert.deepEqual([named.balanceDraftBlocker, named.balanceTrigger.clause, named.balanceTrigger.recordedBy], [null, clause.clause, 'Fay Finance']);
  await readyForReport(firm, engagementId);
  assert.ok(!(await gate(engagementId, 'RELEASE_FINAL_PACKAGE')).includes('FINAL_INVOICE_MISSING'));
  assert.deepEqual(await ok(await finance.post(trigger, { ...clause, version: 1, clause: null })), { value: { version: 2 } });
  await assert.rejects(db.feeBalanceTrigger.updateMany({ data: { clause: 'Another clause' } }), /append-only|never changed|immutable/i);
  assert.ok((await gate(engagementId, 'RELEASE_FINAL_PACKAGE')).includes('FINAL_INVOICE_MISSING'));

  // The Partner's release drafts the balance once, under the Partner's name. The Partner has no finance right.
  assert.deepEqual(await gate(engagementId, 'AUTHORIZE_FINAL_REPORT'), []);
  const { version } = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
  const command = { command: 'AUTHORIZE_FINAL_REPORT' as const, expectedVersion: version, idempotencyKey: randomUUID() };
  assert.deepEqual(await server.applyLifecycleCommand(engagementId, partner.id, command), { state: 'DELIVERABLE_RELEASE', version: version + 1 });
  await server.applyLifecycleCommand(engagementId, partner.id, command);
  const milestone = await db.feeMilestone.findFirstOrThrow({ where: { agreementId, kind: 'BALANCE' } });
  const invoices = await db.billingInvoice.findMany({ where: { invoiceNumber: { endsWith: '-BAL' } } });
  assert.deepEqual(invoices.map(item => [item.id, item.status, item.total.toFixed(2), item.createdByUserId]), [[milestone.invoiceId, 'DRAFT', '10000.00', partner.id]]);
  assert.equal((await agreement()).releaseRecorded, true);
  await failure(await finance.post(trigger, { ...clause, version: 2 }), 400, 'gate.blocked');

  // A draft is not a fee note. The bundle ships with the invoice that finance posted, paid or not.
  assert.ok((await gate(engagementId, 'RELEASE_FINAL_PACKAGE')).includes('FINAL_INVOICE_MISSING'));
  await ok(await finance.post(`finance/invoices/${milestone.invoiceId}/submit`));
  await server.approveInvoice(checker.actor, milestone.invoiceId!);
  await ok(await finance.post(`finance/invoices/${milestone.invoiceId}/post`));
  assert.ok(!(await gate(engagementId, 'RELEASE_FINAL_PACKAGE')).includes('FINAL_INVOICE_MISSING'));

  // Next year the unpaid balance is an overdue fee of earlier work. An invoice without an approved due date counts.
  await db.user.updateMany({ where: { displayName: 'Quality Partner' }, data: { active: false } });
  const next = await firm.year('2027-01-01', '2027-12-31');
  const fees = `engagements/${next.engagementId}/overdue-fees`;
  assert.ok((await gate(next.engagementId, 'AUTHORIZE_FINAL_REPORT')).includes('PRIOR_FEES_OVERDUE'));
  assert.ok(!(await gate(engagementId, 'AUTHORIZE_FINAL_REPORT')).includes('PRIOR_FEES_OVERDUE'));
  const seen = await ok(await partner.get(fees));
  assert.deepEqual([seen.fees.map((fee: { invoiceId: string; outstanding: string }) => [fee.invoiceId, fee.outstanding]), seen.resolved, seen.canDecide, seen.assessment],
    [[[milestone.invoiceId, '10000.000000']], false, true, null]);
  const decision = { accepted: false, rationale: 'The client disputes the invoice.', requestKey: randomUUID(), expectedVersion: 0, invoiceIds: [milestone.invoiceId] };
  for (const person of [colleague, finance, administrator]) await failure(await person.post(fees, decision), 403, 'access.denied');
  await failure(await finance.get(fees), 403, 'access.denied');
  await failure(await partner.post(fees, { ...decision, invoiceIds: [randomUUID()] }), 400, 'revision.stale');
  await failure(await partner.post(fees, { ...decision, rationale: 'short' }), 400, 'request.invalid');
  const recorded = await ok(await partner.post(fees, decision));
  assert.deepEqual(await ok(await partner.post(fees, decision)), recorded);
  await failure(await partner.post(fees, { ...decision, accepted: true }), 400, 'idempotency.conflict');
  assert.ok((await gate(next.engagementId, 'AUTHORIZE_FINAL_REPORT')).includes('PRIOR_FEES_OVERDUE'));

  const browser = process.env.NO_UI ? null : await uiBrowser(origin);
  if (browser) try {
    const open = async (person: string, path: string) => {
      const { sessionToken } = await server.createStaffSession(person);
      const view = await browser.open([{ name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' }, { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' }]);
      await view.page.goto(origin + path);
      return view;
    };
    const decider = await open(partner.id, `/ui/app/engagements/${next.engagementId}`);
    const panel = decider.page.getByRole('region', { name: 'Unpaid fees for earlier work' });
    await panel.getByLabel('Reason').fill('The client agreed to pay in two parts and the amount is small.');
    await panel.getByLabel('The threat to independence is at an acceptable level').check();
    await photograph(decider.page, 'overdue-fees', decider.problems);
    await panel.getByRole('button', { name: 'Record assessment' }).click();
    await panel.getByText('The Engagement Partner accepted these fees').waitFor();
    const money = await open(finance.id, `/ui/app/finance/fee-agreements/${next.agreementId}`);
    await money.page.getByLabel('Clause of the signed letter').fill('Section 5: the balance falls due on 1 March.');
    await money.page.getByLabel('I read this clause in the signed letter').check();
    await photograph(money.page, 'balance-trigger', money.problems);
    await money.page.getByRole('button', { name: 'Record the letter’s own trigger' }).click();
    await money.page.getByRole('button', { name: 'Use the standard trigger again' }).waitFor();
    assert.deepEqual([decider.problems, money.problems], [[], []]);
  } finally { await browser.close(); } else {
    await ok(await partner.post(fees, { ...decision, accepted: true, expectedVersion: 1, requestKey: randomUUID() }));
    await ok(await finance.post(`fee-agreements/${next.agreementId}/balance-trigger`, clause));
  }
  assert.ok(!(await gate(next.engagementId, 'AUTHORIZE_FINAL_REPORT')).includes('PRIOR_FEES_OVERDUE'));
  assert.equal((await ok(await partner.get(fees))).resolved, true);
  await assert.rejects(db.overdueFeeAssessment.deleteMany({}), /append-only|never changed|immutable/i);

  // With the letter's own trigger finance drafts the balance itself, before any release.
  const { id: early } = await ok(await finance.post(`fee-agreements/${next.agreementId}/balance-invoice`, { reviewed: true }));
  assert.equal((await db.billingInvoice.findUniqueOrThrow({ where: { id: early } })).createdByUserId, finance.id);
}));

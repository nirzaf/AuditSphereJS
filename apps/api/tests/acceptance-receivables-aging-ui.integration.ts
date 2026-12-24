import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

/**
 * Revision 2.3 AC-41 (M5-03, M5-05): firm receivables are aged at a prior UTC date from the immutable posting, receipt,
 * allocation and credit dates, so receipts and credits recorded later never reduce an earlier as-of balance. Every firm
 * invoice type (advance, final, time and other) is aged against its last approved due date, and the report reads firm
 * billing invoices only. Fixture rows are written directly with back-dated event times; the billing history tables are
 * append-only, so nothing is rewritten after insertion.
 */
test('[AC-41] firm receivables age every invoice type at a prior date before later receipts and credits', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_acceptance_aging')
    .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-payment-terms-test', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, receivablesAging, submitInvoicePaymentTerms, FinanceUiController,
      StaffSessionController, StaffSignInController, StaffSessionGuard } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), clientId = randomUUID(), finance = randomUUID(), reviewer = fixtureUser;
    await db.firm.create({ data: { id: firmId, name: 'Ageing firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Qatar Fabrics WLL' } });
    await db.user.createMany({ data: [
      { id: finance, email: 'finance@aging.test', displayName: 'Fatima Finance', role: 'BILLING' },
      { id: reviewer, email: 'reviewer@aging.test', displayName: 'Rami Reviewer', role: 'BILLING' },
    ] });
    for (const capability of ['PRACTICE_MANAGE', 'PRACTICE_POST'] as const)
      await db.roleGrant.create({ data: { userId: finance, capability, firmId, grantedBy: reviewer, reason: 'firm finance manager' } });
    const actor = { sessionId: randomUUID(), userId: finance, firmId, generation: '1', staff: true, displayName: null, email: 'finance@aging.test' };
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'FY2025 audit', serviceRoute: 'FinancialStatementAudit',
      serviceProfileId: 'standard', periodStart: new Date('2025-01-01T00:00:00Z'), periodEnd: new Date('2025-12-31T00:00:00Z') } });

    // A retained accepted proposal and approved quotation carry the fee agreement with advance and balance milestones.
    const leadId = randomUUID(), opportunityId = randomUUID(), proposalId = randomUUID(), quotationVersionId = randomUUID(), agreementId = randomUUID();
    const setUp = new Date('2026-01-02T08:00:00Z'), offer = 'c'.repeat(64);
    await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: 'Qatar Fabrics WLL', status: 'QUALIFIED', createdBy: finance } });
    await db.opportunity.create({ data: { id: opportunityId, firmId, leadId, serviceRoute: 'FinancialStatementAudit',
      periodStart: engagement.periodStart!, periodEnd: engagement.periodEnd!, practiceClientId: clientId, entityScope: 'Single entity audit' } });
    await db.opportunityProposal.create({ data: {
      id: proposalId, firmId, opportunityId, practiceClientId: clientId, revision: 1n, status: 'ACCEPTED', serviceProfileId: 'standard',
      scope: 'Statutory audit of the FY2025 financial statements', deliverables: 'Audit report', exclusions: '', dependencies: '',
      fee: '20000', currency: 'QAR', periodStart: engagement.periodStart!, periodEnd: engagement.periodEnd!, createdAt: setUp, sentAt: setUp,
      sentOfferSha256: offer, responseAt: setUp, responseOfferSha256: offer, respondentName: 'Finance director',
      respondentEmail: 'finance@qatar-fabrics.test', responseChannel: 'EMAIL', responseEvidenceReference: 'Signed acceptance on file',
    } });
    await db.quotationVersion.create({ data: {
      id: quotationVersionId, firmId, proposalId, revision: 1n, currency: 'QAR', lines: [{ description: 'Statutory audit' }],
      complexityFactor: '1', riskPremiumPercent: '0', discountPercent: '0', nonStandardTerms: false, baseAmount: '20000',
      complexityAmount: '0', riskPremiumAmount: '0', discountAmount: '0', fee: '20000', inputHash: 'd'.repeat(64),
      status: 'APPROVED', requiredApprovals: [], createdByUserId: finance, createdAt: setUp, approvedAt: setUp,
    } });
    await db.engagementFeeAgreement.create({ data: { id: agreementId, firmId, proposalId, quotationVersionId, practiceClientId: clientId,
      engagementId: engagement.id, currency: 'QAR', agreedFee: '20000', advancePercent: '50', createdByUserId: finance, createdAt: setUp } });
    const advanceMilestone = randomUUID(), balanceMilestone = randomUUID();
    await db.feeMilestone.createMany({ data: [
      { id: advanceMilestone, firmId, agreementId, kind: 'ADVANCE', amount: '10000', createdAt: setUp },
      { id: balanceMilestone, firmId, agreementId, kind: 'BALANCE', amount: '10000', createdAt: setUp },
    ] });
    const rateCard = (await db.practiceRateCard.create({ data: { firmId, grade: 'AUDIT_SENIOR', currency: 'QAR', hourlyRate: '250',
      effectiveFrom: new Date('2025-01-01T00:00:00Z'), createdBy: finance } })).id;
    const gradeAssignment = (await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: finance, grade: 'AUDIT_SENIOR',
      effectiveFrom: new Date('2025-01-01T00:00:00Z'), assignedBy: reviewer } })).id;
    await db.membership.create({ data: { userId: finance, firmId, clientId, engagementId: engagement.id, role: 'PREPARER' } });
    const timeEntry = (await db.practiceTimeEntry.create({ data: { firmId, clientId, engagementId: engagement.id, staffUserId: finance,
      gradeAssignmentId: gradeAssignment, rateCardId: rateCard, workDate: new Date('2026-01-20T00:00:00Z'), minutes: 120, grade: 'AUDIT_SENIOR',
      currency: 'QAR', hourlyRateSnapshot: '250', chargeOutValueSnapshot: '500' } })).id;

    const qar = randomUUID(), usd = randomUUID(), dollarClient = randomUUID();
    // One billing account per client: dollar billing is a second client of the same firm.
    await db.client.create({ data: { id: dollarClient, firmId, name: 'Doha Exports WLL' } });
    await db.billingAccount.createMany({ data: [
      { id: qar, firmId, clientId, currency: 'QAR', createdAt: setUp },
      { id: usd, firmId, clientId: dollarClient, currency: 'USD', createdAt: setUp },
    ] });
    const at = (value: string) => new Date(value);
    const invoice = async (number: string, account: string, currency: string, total: string, postedAt: string | null,
      line: { sourceKind?: string; sourceId?: string } = {}, status = 'POSTED') => {
      const id = randomUUID();
      await db.billingInvoice.create({ data: { id, firmId, billingAccountId: account, invoiceNumber: number, currency, subtotal: total, tax: '0', total,
        status, createdByUserId: finance, createdAt: at('2026-01-05T08:00:00Z'), approvedByUserId: postedAt ? reviewer : null,
        approvedAt: postedAt ? at(postedAt) : null, postedAt: postedAt ? at(postedAt) : null } });
      await db.billingInvoiceLine.create({ data: { id: randomUUID(), firmId, invoiceId: id, description: `${number} line`, quantity: '1', unitPrice: total,
        lineTotal: total, sourceKind: line.sourceKind ?? '', sourceId: line.sourceId ?? null, sourceRevision: line.sourceId ? 1n : null } });
      return id;
    };
    const terms = (invoiceId: string, dueDate: string, reviewedAt: string, status = 'APPROVED', revision = 1n) =>
      db.billingInvoicePaymentTermsRevision.create({ data: { id: randomUUID(), firmId, invoiceId, revision, dueDate: at(`${dueDate}T00:00:00Z`),
        basis: 'CONTRACTUAL_DUE_DATE', termsDescription: 'Net 30', evidenceReference: 'Engagement letter clause 7', status, submittedByUserId: finance,
        submittedAt: at(reviewedAt), reviewedByUserId: reviewer, reviewedAt: at(reviewedAt), reviewReason: 'Matches the signed terms' } });

    const advance = await invoice('ADV-0001', qar, 'QAR', '10000', '2026-01-10T09:00:00Z', { sourceKind: 'FEE_MILESTONE', sourceId: advanceMilestone });
    await terms(advance, '2026-02-09', '2026-01-11T09:00:00Z');
    const time = await invoice('TIME-0001', qar, 'QAR', '500', '2026-02-01T09:00:00Z', { sourceKind: 'TIME', sourceId: timeEntry });
    const other = await invoice('OTH-0001', qar, 'QAR', '300', '2026-02-15T09:00:00Z');
    await terms(other, '2026-02-20', '2026-02-15T10:00:00Z');
    const final = await invoice('FIN-0001', qar, 'QAR', '10000', '2026-03-20T09:00:00Z', { sourceKind: 'FEE_MILESTONE', sourceId: balanceMilestone });
    // A changed due date applies only from its own review: the later revision moves the final invoice from 19 to 30 April.
    await terms(final, '2026-04-19', '2026-03-20T10:00:00Z');
    await terms(final, '2026-04-30', '2026-05-25T10:00:00Z', 'APPROVED', 2n);
    const dollar = await invoice('USD-0001', usd, 'USD', '800', '2026-02-02T09:00:00Z');
    await terms(dollar, '2026-03-04', '2026-02-02T10:00:00Z');
    // A draft is never part of firm receivables.
    await invoice('DRAFT-0001', qar, 'QAR', '999', null, {}, 'DRAFT');

    // The advance is paid on 15 March and the other invoice is credited in full on 2 April.
    const receipt = randomUUID();
    await db.billingReceipt.create({ data: { id: receipt, firmId, billingAccountId: qar, amount: '10000', currency: 'QAR', reference: 'Bank transfer 7781',
      recordedByUserId: finance, receivedAt: at('2026-03-15T07:00:00Z') } });
    await db.billingReceiptAllocation.create({ data: { id: randomUUID(), firmId, receiptId: receipt, invoiceId: advance, amount: '10000', createdAt: at('2026-03-15T08:00:00Z') } });
    await db.billingCreditNote.create({ data: { id: randomUUID(), firmId, billingAccountId: qar, invoiceId: other, noteNumber: 'CN-0001', currency: 'QAR',
      amount: '300', reason: 'Fee waived after review', createdByUserId: finance, createdAt: at('2026-04-02T08:00:00Z') } });

    type Report = Awaited<ReturnType<typeof receivablesAging>>;
    const row = (report: Report, invoiceId: string) => report.rows.find(item => item.invoiceId === invoiceId);
    const view = (report: Report) => Object.fromEntries(report.rows.map(item => [item.invoiceNumber,
      [item.invoiceType, item.dueDate, String(item.outstanding), item.daysOverdue, item.bucket]]));
    const totals = (report: Report) => Object.fromEntries(report.currencySubtotals.map(item => [item.currency,
      [item.invoiceCount, String(item.originalAmount), String(item.appliedReceipts), String(item.appliedCredits), String(item.outstanding)]]));
    // Exact reconciliation in micro-units: each row is original less receipts plus reversals less credits, and each
    // currency subtotal is the sum of its rows.
    const micros = (value: unknown) => BigInt((value as { toFixed: (n: number) => string }).toFixed(6).replace('.', ''));
    const reconciles = (report: Report) => {
      assert.ok(report.currencySubtotals.length > 0);
      for (const subtotal of report.currencySubtotals) {
        const rows = report.rows.filter(item => item.currency === subtotal.currency);
        for (const item of rows)
          assert.equal(micros(item.originalAmount) - micros(item.appliedReceipts) + micros(item.reversedReceipts) - micros(item.appliedCredits),
            micros(item.outstanding), item.invoiceNumber);
        assert.equal(rows.reduce((sum, item) => sum + micros(item.outstanding), 0n), micros(subtotal.outstanding), `${subtotal.currency} outstanding`);
        assert.equal(rows.reduce((sum, item) => sum + micros(item.originalAmount), 0n), micros(subtotal.originalAmount), `${subtotal.currency} original`);
        assert.equal(rows.length, subtotal.invoiceCount);
      }
    };

    // 10 March: before the receipt, the credit and the final invoice. The advance and the other invoice are overdue, the
    // time invoice has no approved terms, and dollars are totalled apart from riyals.
    const march = await receivablesAging(actor, '2026-03-10');
    assert.deepEqual(view(march), {
      'ADV-0001': ['ADVANCE', '2026-02-09', '10000', 29, 'OVERDUE_1_30'],
      'TIME-0001': ['TIME', null, '500', null, 'UNDATED_REVIEW_REQUIRED'],
      'USD-0001': ['OTHER', '2026-03-04', '800', 6, 'OVERDUE_1_30'],
      'OTH-0001': ['OTHER', '2026-02-20', '300', 18, 'OVERDUE_1_30'],
    });
    assert.deepEqual(totals(march), { QAR: [3, '10800', '0', '0', '10800'], USD: [1, '800', '0', '0', '800'] });
    assert.equal(row(march, advance)?.engagementId, engagement.id);
    assert.equal(row(march, time)?.engagementId, engagement.id);
    reconciles(march);

    // Reading later never rewrites the earlier date: the same as-of report is identical after the later events exist.
    assert.deepEqual(await receivablesAging(actor, '2026-03-10'), march);

    // 20 May: the receipt settles the advance and the credit settles the other invoice. The final invoice is aged against
    // the due date approved before the cutoff (19 April), because the 30 April revision was reviewed on 25 May.
    const may = await receivablesAging(actor, '2026-05-20');
    assert.deepEqual(view(may), {
      'ADV-0001': ['ADVANCE', '2026-02-09', '0', 100, 'SETTLED'],
      'TIME-0001': ['TIME', null, '500', null, 'UNDATED_REVIEW_REQUIRED'],
      'USD-0001': ['OTHER', '2026-03-04', '800', 77, 'OVERDUE_61_90'],
      'OTH-0001': ['OTHER', '2026-02-20', '0', 89, 'SETTLED'],
      'FIN-0001': ['FINAL', '2026-04-19', '10000', 31, 'OVERDUE_31_60'],
    });
    assert.deepEqual(totals(may), { QAR: [4, '20800', '10000', '300', '10500'], USD: [1, '800', '0', '0', '800'] });
    assert.equal(row(may, final)?.paymentTermsStatus, 'APPROVED');
    reconciles(may);

    // 1 August: the approved revision now applies, and the final and dollar invoices are more than 90 days overdue.
    const august = await receivablesAging(actor, '2026-08-01');
    assert.deepEqual([row(august, final)?.dueDate, row(august, final)?.daysOverdue, row(august, final)?.bucket], ['2026-04-30', 93, 'OVERDUE_OVER_90']);
    assert.equal(row(august, dollar)?.bucket, 'OVERDUE_OVER_90');
    reconciles(august);

    // The client pays 700 for the time invoice of 500. The rest is not hidden in another invoice: 200 stay unallocated and every other row stands.
    const over = randomUUID();
    await db.billingReceipt.create({ data: { id: over, firmId, billingAccountId: qar, amount: '700', currency: 'QAR', reference: 'Bank transfer 7999', recordedByUserId: finance, receivedAt: at('2026-08-10T07:00:00Z') } });
    await db.billingReceiptAllocation.create({ data: { id: randomUUID(), firmId, receiptId: over, invoiceId: time, amount: '500', createdAt: at('2026-08-10T08:00:00Z') } });
    const september = await receivablesAging(actor, '2026-09-01');
    assert.deepEqual([String(row(september, time)?.outstanding), row(september, time)?.bucket, String(row(september, final)?.outstanding)], ['0', 'SETTLED', '10000']);
    assert.deepEqual(totals(september), { QAR: [4, '20800', '10500', '300', '10000'], USD: [1, '800', '0', '0', '800'] });
    reconciles(september);
    assert.deepEqual(await receivablesAging(actor, '2026-08-01'), august);

    // Nothing is aged before the first posting, and the draft never appears.
    assert.deepEqual((await receivablesAging(actor, '2026-01-09')).rows, []);
    assert.equal(august.rows.some(item => item.invoiceNumber === 'DRAFT-0001'), false);

    // The report is the firm's own: it reads only firm billing invoices, so no other firm's receivable is included.
    const otherFirm = randomUUID(), otherClient = randomUUID(), otherAccount = randomUUID();
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.client.create({ data: { id: otherClient, firmId: otherFirm, name: 'Other client' } });
    await db.billingAccount.create({ data: { id: otherAccount, firmId: otherFirm, clientId: otherClient, currency: 'QAR', createdAt: setUp } });
    await db.billingInvoice.create({ data: { id: randomUUID(), firmId: otherFirm, billingAccountId: otherAccount, invoiceNumber: 'X-0001', currency: 'QAR',
      subtotal: '5', tax: '0', total: '5', status: 'POSTED', createdByUserId: reviewer, createdAt: setUp, approvedByUserId: finance,
      approvedAt: at('2026-02-01T00:00:00Z'), postedAt: at('2026-02-01T00:00:00Z') } });
    assert.deepEqual(await receivablesAging(actor, '2026-03-10'), march);

    // [AC-41] Firm receivables aging reconciles to the firm practice ledger AR control balance (QAR)
    // at both 2026-03-10 (10,800.000000) and 2026-05-20 (10,500.000000); client bookkeeping invoices
    // live outside BillingInvoice (NativeOperationalInvoiceOpenItem) and are strictly excluded.
    const { approveFirmPostingPolicy, createPracticeAccount, createPracticePeriod, createPracticeJournal, postPracticeJournal, practiceLedger } = await import('@auditsphere/server');
    const practiceUser = randomUUID();
    await db.user.create({ data: { id: practiceUser, email: 'practice-ledger@aging.test', displayName: 'Practice Finance', role: 'BILLING' } });
    await db.membership.create({ data: { userId: practiceUser, firmId, clientId, engagementId: engagement.id, role: 'BILLING' } });
    for (const capability of ['PRACTICE_MANAGE', 'PRACTICE_POST', 'PRACTICE_READ'] as const) {
      await db.roleGrant.create({ data: { userId: practiceUser, capability, firmId, grantedBy: reviewer, reason: 'ar tie-out' } });
    }
    await approveFirmPostingPolicy(practiceUser, engagement.id, { policyVersion: 'TEST-AC41-V1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID() });
    const arAcc = await createPracticeAccount(practiceUser, engagement.id, { code: '120', name: 'Firm Accounts Receivable', kind: 'ASSET' });
    const cashAcc = await createPracticeAccount(practiceUser, engagement.id, { code: '100', name: 'Firm Cash', kind: 'ASSET' });
    const revAcc = await createPracticeAccount(practiceUser, engagement.id, { code: '400', name: 'Firm Audit Revenue', kind: 'INCOME' });
    const pPeriod = await createPracticePeriod(practiceUser, engagement.id, { startsOn: '2026-01-01', endsOn: '2026-12-31' });
    const postEntry = async (date: string, ref: string, drId: string, crId: string, amt: string) => {
      const j = await createPracticeJournal(practiceUser, engagement.id, {
        periodId: pPeriod.id, accountingDate: date, reference: ref, memo: `AC-41 ${ref}`, idempotencyKey: randomUUID(),
        lines: [{ accountId: drId, debit: amt, credit: '0' }, { accountId: crId, debit: '0', credit: amt }],
      });
      await postPracticeJournal(practiceUser, engagement.id, j.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
    };
    await postEntry('2026-01-10', 'AR-ADV-0001', arAcc.id, revAcc.id, '10000.000000');
    await postEntry('2026-02-01', 'AR-TIME-0001', arAcc.id, revAcc.id, '500.000000');
    await postEntry('2026-02-15', 'AR-OTH-0001', arAcc.id, revAcc.id, '300.000000');
    const ledgerAtMarch = await practiceLedger(practiceUser, engagement.id);
    assert.equal(
      ledgerAtMarch.balances.find((b) => b.code === '120')?.balance,
      '10800.000000',
      'firm AR control balance reconciles to March QAR aging subtotal',
    );
    assert.equal(String(march.currencySubtotals.find((s) => s.currency === 'QAR')?.outstanding), '10800');
    await postEntry('2026-03-15', 'RCPT-ADV-0001', cashAcc.id, arAcc.id, '10000.000000');
    await postEntry('2026-03-20', 'AR-FIN-0001', arAcc.id, revAcc.id, '10000.000000');
    await postEntry('2026-04-02', 'CN-OTH-0001', revAcc.id, arAcc.id, '300.000000');
    const ledgerAtMay = await practiceLedger(practiceUser, engagement.id);
    assert.equal(
      ledgerAtMay.balances.find((b) => b.code === '120')?.balance,
      '10500.000000',
      'firm AR control balance reconciles to May QAR aging subtotal',
    );
    assert.equal(String(may.currencySubtotals.find((s) => s.currency === 'QAR')?.outstanding), '10500');
    assert.equal(await db.nativeOperationalInvoiceOpenItem.count({ where: { firmId } }), 0);

    // [OPS-02] A skewed client/currency population exercises the actual as-of reader.
    // This sample is local synthetic evidence, not a staging workload or a latency threshold.
    const sampleInvoices = 4_000, prefix = 'SYN-AGING-BULK-';
    const insertedTerms = await db.$executeRaw`
      WITH bulk AS (
        INSERT INTO "BillingInvoice" (id, "firmId", "billingAccountId", "invoiceNumber", currency,
          subtotal, tax, total, status, "createdByUserId", "createdAt", "approvedByUserId", "approvedAt", "postedAt")
        SELECT gen_random_uuid(), ${firmId}::uuid, i."billingAccountId", ${prefix} || n,
          i.currency, 1.25, 0, 1.25, 'POSTED', ${finance}::uuid,
          TIMESTAMPTZ '2026-02-20 08:00Z', ${reviewer}::uuid,
          TIMESTAMPTZ '2026-02-20 09:00Z', TIMESTAMPTZ '2026-02-20 10:00Z'
        FROM "BillingInvoice" i
        CROSS JOIN generate_series(1, ${sampleInvoices}::integer) AS n
        WHERE i.id = ${advance}::uuid AND i."firmId" = ${firmId}::uuid
        RETURNING id, "invoiceNumber"
      )
      INSERT INTO "BillingInvoicePaymentTermsRevision"
        (id, "firmId", "invoiceId", revision, "dueDate", basis, "termsDescription", "evidenceReference",
         status, "submittedByUserId", "submittedAt", "reviewedByUserId", "reviewedAt", "reviewReason")
      SELECT gen_random_uuid(), ${firmId}::uuid, bulk.id, r,
        CASE r WHEN 1 THEN DATE '2026-03-31' WHEN 2 THEN DATE '2026-06-10' ELSE DATE '2026-08-31' END,
        'CONTRACTUAL_DUE_DATE', 'Synthetic collection terms', 'Local bounded operations fixture',
        CASE WHEN r = 3 AND split_part(bulk."invoiceNumber", '-', 4)::integer % 2 = 1 THEN 'REJECTED' ELSE 'APPROVED' END,
        ${finance}::uuid, CASE r WHEN 1 THEN TIMESTAMPTZ '2026-02-21 11:00Z'
          WHEN 2 THEN TIMESTAMPTZ '2026-05-01 11:00Z' ELSE TIMESTAMPTZ '2026-05-17 11:00Z' END,
        ${reviewer}::uuid,
        CASE WHEN r = 1 THEN TIMESTAMPTZ '2026-02-22 11:00Z'
          WHEN r = 2 THEN TIMESTAMPTZ '2026-05-03 11:00Z'
          WHEN split_part(bulk."invoiceNumber", '-', 4)::integer % 2 = 1 THEN TIMESTAMPTZ '2026-05-18 11:00Z'
          ELSE TIMESTAMPTZ '2026-06-01 11:00Z' END,
        'Synthetic independent decision'
      FROM bulk CROSS JOIN generate_series(1, 3) AS r`;
    assert.equal(insertedTerms, sampleInvoices * 3);
    const elapsedMs: number[] = [];
    for (let take = 0; take < 3; take++) {
      const start = performance.now();
      const sample = await receivablesAging(actor, '2026-05-20');
      elapsedMs.push(Math.round(performance.now() - start));
      const bulk = sample.rows.filter(item => item.invoiceNumber.startsWith(prefix));
      assert.equal(bulk.length, sampleInvoices);
      assert.deepEqual(sample.rows.filter(item => !item.invoiceNumber.startsWith(prefix)), may.rows);
      for (const item of bulk) {
        const ordinal = Number(item.invoiceNumber.slice(prefix.length));
        assert.equal(item.dueDate, '2026-06-10');
        assert.equal(item.paymentTermsStatus, ordinal % 2 === 1 ? 'REJECTED' : 'PENDING_REVIEW');
        assert.equal(item.bucket, 'CURRENT_NOT_YET_DUE');
        assert.equal(micros(item.outstanding), 1250000n);
      }
      assert.deepEqual(totals(sample), {
        QAR: [4 + sampleInvoices, '25800', '10000', '300', '15500'], USD: [1, '800', '0', '0', '800'],
      });
    }
    console.log('OPS-02 local practice receivables sample', { sampleInvoices, terms: insertedTerms, elapsedMs });

    // Multiple retained allocations for one invoice must sum exactly, independent of the exclusive UTC cutoff.
    const settlementInvoice = await invoice('SETTLEMENT-HISTORY', qar, 'QAR', '1000', '2026-05-01T08:00:00Z');
    const settlementReceipts = Array.from({ length: 66 }, (_, index) => ({
      id: randomUUID(), firmId, billingAccountId: qar, amount: '0.010001', currency: 'QAR',
      reference: `Synthetic receipt ${index + 1}`, recordedByUserId: finance,
      receivedAt: at(index === 64 ? '2026-05-21T00:00:00Z' : '2026-05-20T09:00:00Z'),
    }));
    await db.billingReceipt.createMany({ data: settlementReceipts });
    await db.billingReceiptAllocation.createMany({ data: settlementReceipts.map(({ id: receiptId }, index) => ({
      id: randomUUID(), firmId, receiptId, invoiceId: settlementInvoice, amount: '0.010001',
      createdAt: at(index < 64 ? '2026-05-20T23:59:59.999Z' : '2026-05-21T00:00:00Z'),
    })) });
    await db.billingCreditNote.createMany({ data: ['0.000003', '0.000007', '0.005000'].map((amount, index) => ({
      id: randomUUID(), firmId, billingAccountId: qar, invoiceId: settlementInvoice, noteNumber: `CN-SUM-${index + 1}`,
      currency: 'QAR', amount, reason: 'Synthetic credit history', createdByUserId: finance,
      createdAt: at(index < 2 ? '2026-05-20T23:59:59.999Z' : '2026-05-21T00:00:00Z'),
    })) });
    for (const [date, appliedReceipts, appliedCredits, outstanding] of [
      ['2026-05-20', '0.640064', '0.000010', '999.359926'],
      ['2026-05-21', '0.660066', '0.005010', '999.334924'],
    ] as const) {
      const snapshot = await receivablesAging(actor, date);
      const settled = row(snapshot, settlementInvoice);
      assert.ok(settled);
      assert.deepEqual([settled.appliedReceipts.toFixed(6), settled.appliedCredits.toFixed(6), settled.outstanding.toFixed(6)],
        [appliedReceipts, appliedCredits, outstanding]);
      reconciles(snapshot);
    }

    // A malformed representation of a decision must never consume the pending terms decision.
    await db.roleGrant.create({ data: { userId: reviewer, capability: 'PRACTICE_POST', firmId, grantedBy: finance, reason: 'synthetic independent reviewer' } });
    const decisionInvoice = await invoice('TERMS-DECISION', qar, 'QAR', '50', '2026-06-01T08:00:00Z');
    const proposal = { dueDate: '2026-06-30', basis: 'CONTRACTUAL_DUE_DATE', termsDescription: 'Net 30',
      evidenceReference: 'Contract clause 6', reviewed: true };
    const pending = await submitInvoicePaymentTerms(actor, decisionInvoice, { ...proposal, expectedRevision: 0 });
    class AgingReviewModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, FinanceUiController], providers: [StaffSessionGuard] })(AgingReviewModule);
    app = await NestFactory.create<NestFastifyApplication>(AgingReviewModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    assert.ok(jar.get('auditsphere_session') && jar.get('XSRF-TOKEN'));
    const review = (revisionId: string, body: unknown) => fetch(`${origin}/api/ui/finance/invoice-payment-terms/${revisionId}/review`, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json',
        cookie: `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`,
        'x-xsrf-token': jar.get('XSRF-TOKEN')! },
    });
    for (const approve of ['true', 1, null]) {
      const response = await review(pending, { approve, reason: 'Matches the contract', reviewed: true });
      const current = await db.billingInvoicePaymentTermsRevision.findUniqueOrThrow({ where: { id: pending } });
      assert.equal(response.status, 400, `Reviewer response: ${await response.clone().text()}; retained status: ${current.status}`);
      assert.equal((await response.json()).code, 'request.invalid');
      assert.deepEqual([current.status, current.reviewedAt, current.reviewedByUserId], ['PENDING_REVIEW', null, null]);
    }
    // .NET binds property names case-insensitively, and both explicit Boolean choices retain their meaning.
    const accepted = await review(pending, { Approve: true, Reason: 'Matches the contract', Reviewed: true });
    assert.equal(accepted.status, 200, await accepted.text());
    const next = await submitInvoicePaymentTerms(actor, decisionInvoice, { ...proposal, dueDate: '2026-07-31', expectedRevision: 1 });
    const declined = await review(next, { approve: false, reason: 'No signed variation', reviewed: true });
    assert.equal(declined.status, 200, await declined.text());
    const decisions = await db.billingInvoicePaymentTermsRevision.findMany({ where: { firmId, invoiceId: decisionInvoice }, orderBy: { revision: 'asc' } });
    assert.deepEqual(decisions.map(row => [row.status, row.reviewedByUserId, row.reviewReason]),
      [['APPROVED', reviewer, 'Matches the contract'], ['REJECTED', reviewer, 'No signed variation']]);

    // Each amount fits invoice storage. The report must preserve their exact subtotal before and after a micro-unit settlement.
    const precisionClient = (await db.client.create({ data: { firmId, name: 'Synthetic precision client' } })).id;
    const precisionAccount = (await db.billingAccount.create({ data: { id: randomUUID(), firmId, clientId: precisionClient, currency: 'EUR', createdAt: setUp } })).id;
    const amount = '9000000000000.000001';
    const precisionInvoices: string[] = [];
    for (let index = 0; index < 12; index++)
      precisionInvoices.push(await invoice(`PRECISE-${index + 1}`, precisionAccount, 'EUR', amount, '2026-08-01T09:00:00Z'));
    const [stored] = await db.$queryRaw<{ total: string }[]>`SELECT SUM("total")::text AS total FROM "BillingInvoice"
      WHERE "firmId" = ${firmId}::uuid AND "billingAccountId" = ${precisionAccount}::uuid`;
    assert.equal(stored?.total, '108000000000000.000012');
    const exactReceipt = (await db.billingReceipt.create({ data: { id: randomUUID(), firmId, billingAccountId: precisionAccount, amount: '0.000001', currency: 'EUR',
      reference: 'Synthetic exact settlement', recordedByUserId: finance, receivedAt: at('2026-08-02T00:00:00Z') } })).id;
    await db.billingReceiptAllocation.create({ data: { id: randomUUID(), firmId, receiptId: exactReceipt, invoiceId: precisionInvoices[0]!,
      amount: '0.000001', createdAt: at('2026-08-02T00:00:00Z') } });
    const headers = { cookie: `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`, 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const snapshotOverHttp = async (date: string) => {
      const report = await fetch(`${origin}/api/ui/finance/receivables-aging?asOf=${date}`, { headers });
      assert.equal(report.status, 200, await report.clone().text());
      return report.json();
    };
    // Match the pinned historic finance-contact read: the selected UTC day is inclusive on both
    // valid edges, owner dispatch labels alone do not qualify, and contact details never cross client groups.
    const contact = (id: string, name: string, email: string, contactRole: string | null,
      validFrom: string | null = null, validTo: string | null = null, role: string | null = null) => ({
      firmId, clientId: id, name, email, contactRole, role, createdBy: finance,
      validFrom: validFrom ? at(validFrom) : null, validTo: validTo ? at(validTo) : null,
    });
    const evergreen = contact(clientId, 'Avery Accounts', 'accounts@history.test', 'accOUnts payable');
    const opensLater = 'Bryn Billing <future-billing@history.test>';
    const closing = 'Casey Finance <close-date@history.test>';
    const opening = 'Dee Billing <last-minute@history.test>';
    const isolated = 'Other Finance <dollar-finance@history.test>';
    await db.clientContact.createMany({ data: [
      evergreen, evergreen,
      contact(clientId, 'Bryn Billing', 'future-billing@history.test', 'billing desk', '2026-03-11T00:00:00Z'),
      contact(clientId, 'Casey Finance', 'close-date@history.test', 'customer finance', null, '2026-03-10T00:00:00Z'),
      contact(clientId, 'Dee Billing', 'last-minute@history.test', 'Billing', '2026-03-10T23:59:59Z'),
      contact(clientId, 'Executive Sponsor', 'dispatch-only@history.test', 'engagement sponsor', null, null, 'CFO_FD'),
      contact(clientId, 'Expired Accounts', 'expired@history.test', 'accounts', null, '2026-03-09T23:59:59Z'),
      contact(clientId, 'No Free-Text Role', 'no-label@history.test', null, null, null, 'AUDIT_LIAISON'),
      contact(dollarClient, 'Other Finance', 'dollar-finance@history.test', 'fInAnCe'),
    ] });
    type RecipientRow = { invoiceId: string; financeRecipients: string[] };
    const recipientsFor = (report: { rows: RecipientRow[] }, invoiceId: string) =>
      report.rows.find(item => item.invoiceId === invoiceId)?.financeRecipients;
    const historicRecipients = await snapshotOverHttp('2026-03-10');
    assert.deepEqual(recipientsFor(historicRecipients, advance), ['Avery Accounts <accounts@history.test>', closing, opening]);
    assert.deepEqual(recipientsFor(historicRecipients, dollar), [isolated]);
    const followingDay = await snapshotOverHttp('2026-03-11');
    assert.deepEqual(recipientsFor(followingDay, advance), ['Avery Accounts <accounts@history.test>', opensLater, opening]);
    const historicCsv = await fetch(`${origin}/api/ui/finance/receivables-aging/export`, { method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ asOfDate: '2026-03-10' }) });
    assert.equal(historicCsv.status, 200, await historicCsv.clone().text());
    const historicLines = (await historicCsv.text()).split('\r\n');
    assert.ok(historicLines.find(line => line.includes('"ADV-0001"'))?.endsWith(`"Avery Accounts <accounts@history.test>; ${closing}; ${opening}"`));
    assert.ok(historicLines.find(line => line.includes('"USD-0001"'))?.endsWith(`"${isolated}"`));

    type ExactSubtotal = { currency: string; clientId: string | null; engagementId: string | null; invoiceCount: number;
      originalAmount: string; appliedReceipts: string; outstanding: string };
    const snapshotTotals = (report: { clientCurrencySubtotals: ExactSubtotal[]; currencySubtotals: ExactSubtotal[] }) => [
      report.clientCurrencySubtotals.find(s => s.clientId === precisionClient && s.currency === 'EUR'),
      report.currencySubtotals.find(s => s.currency === 'EUR'),
    ].map(s => [s?.invoiceCount, s?.originalAmount, s?.appliedReceipts, s?.outstanding]);
    const beforeReceipt = await snapshotOverHttp('2026-08-01');
    const afterReceipt = await snapshotOverHttp('2026-08-02');
    const csvResponse = await fetch(`${origin}/api/ui/finance/receivables-aging/export`, { method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ asOfDate: '2026-08-02' }) });
    assert.equal(csvResponse.status, 200, await csvResponse.clone().text());
    const csvSubtotals = (await csvResponse.text()).split('\r\n').filter(line => line.includes('CURRENCY TOTAL') && line.includes('"EUR"'));
    assert.deepEqual(snapshotTotals(beforeReceipt), Array(2).fill([12, stored.total, '0.000000', stored.total]));
    assert.deepEqual(snapshotTotals(afterReceipt), Array(2).fill([12, stored.total, '0.000001', '108000000000000.000011']));
    assert.deepEqual(beforeReceipt.engagementCurrencySubtotals, afterReceipt.engagementCurrencySubtotals);
    assert.deepEqual(csvSubtotals.map(line => line.split(',').slice(9, 14)),
      Array(2).fill([stored.total, '0.000001', '0.000000', '0.000000', '108000000000000.000011']));
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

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
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, receivablesAging } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), clientId = randomUUID(), finance = randomUUID(), reviewer = randomUUID();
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
  } finally {
    await disconnect?.();
    await container.stop();
  }
});

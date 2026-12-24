import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

test('[R23-D07] VAT follows a dated setting, credits and refunds need a Partner, and the fee is income only after release', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, colleague, finance, checker, administrator, origin } = firm;
  const { createInvoiceDraft } = await import('../../../packages/server/dist/modules/practice/billing.js');
  const { vatOn } = await import('../../../packages/server/dist/modules/practice/invoice-policy.js');
  const { Prisma } = await import('../../../packages/server/dist/generated/prisma/client.js');
  const url = 'finance/invoice-accounting';
  const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
  const ledger = async (code: string, name: string, accountType: string, normalSide: string) => (await ok(await finance.post('finance/accounts', { code, name, accountType, normalSide }))).value as string;
  const bank = await ledger('1000', 'Bank', 'ASSET', 'DEBIT'), owed = await ledger('1100', 'Clients', 'ASSET', 'DEBIT');
  const advances = await ledger('2100', 'Fees billed in advance', 'LIABILITY', 'CREDIT'), vat = await ledger('2200', 'VAT payable', 'LIABILITY', 'CREDIT');
  const income = await ledger('4000', 'Audit fees', 'REVENUE', 'CREDIT'), lost = await ledger('5900', 'Fees written off', 'EXPENSE', 'DEBIT');

  // Finance records the setting, a Partner confirms it. Until then no invoice carries VAT.
  const setting = { version: 0, effectiveFrom: '2026-01-01', vatRatePercent: '5', vatAccountId: vat, receivableAccountId: owed, advanceAccountId: advances, incomeAccountId: income,
    writeOffAccountId: lost, reason: 'First setting of the firm', reviewed: true };
  for (const person of [checker, partner, administrator]) await failure(await person.post(`${url}/setting`, setting), 403, 'scope.denied');
  await failure(await administrator.get(url), 403, 'scope.denied');
  for (const wrong of [{ vatAccountId: null }, { vatRatePercent: '0' }, { vatRatePercent: '101' }, { advanceAccountId: income }, { incomeAccountId: advances }, { receivableAccountId: lost }, { writeOffAccountId: bank },
    { vatAccountId: advances }, { vatAccountId: randomUUID() }])
    await failure(await finance.post(`${url}/setting`, { ...setting, ...wrong }), 400, 'finance.setting-invalid');
  for (const wrong of [{ reviewed: false }, { reason: '' }, { effectiveFrom: '2026-02-30' }, { vatRatePercent: '5,0' }])
    await failure(await finance.post(`${url}/setting`, { ...setting, ...wrong }), 400, 'request.invalid');
  assert.deepEqual(await ok(await finance.post(`${url}/setting`, setting)), { value: { version: 1 } });
  await failure(await finance.post(`${url}/setting`, setting), 409, 'revision.stale');
  const net = (amount: string, at = new Date()) => vatOn(db, firmId, new Prisma.Decimal(amount), at).then(value => value.toFixed(2));
  assert.equal(await net('100'), '0.00');
  for (const person of [finance, checker]) await failure(await person.post(`${url}/setting/confirm`, { version: 1, reviewed: true }), 403, 'scope.denied');
  assert.deepEqual(await ok(await partner.post(`${url}/setting/confirm`, { version: 1, reviewed: true })), { value: { version: 1 } });
  await failure(await colleague.post(`${url}/setting/confirm`, { version: 1, reviewed: true }), 400, 'protected-state.denied');
  // Half a riyal cent goes up. A day before the setting starts has no VAT.
  assert.deepEqual([await net('100'), await net('0.10'), await net('100', new Date('2025-12-31T20:59:59Z')), await net('100', new Date('2025-12-31T21:00:00Z'))], ['5.00', '0.01', '0.00', '5.00']);
  await assert.rejects(db.firmInvoicePolicy.updateMany({ data: { vatRatePercent: '0', vatAccountId: null } }), /never changed/);

  // The agreed fee stays without VAT; the client owes and pays it with VAT.
  const { agreementId, engagementId, letterId } = await firm.year('2026-01-01', '2026-12-31');
  const [advance, balance] = await Promise.all(['ADVANCE', 'BALANCE'].map(kind => db.feeMilestone.findFirstOrThrow({ where: { agreementId, kind } })));
  const first = await db.billingInvoice.findUniqueOrThrow({ where: { id: advance!.invoiceId! } });
  assert.deepEqual([first.subtotal, first.tax, first.total].map(value => value.toFixed(2)), ['10000.00', '500.00', '10500.00']);
  const settled = (await ok(await finance.get(`finance/fee-agreements/${agreementId}`))).milestones.find((item: { kind: string }) => item.kind === 'ADVANCE');
  assert.deepEqual([settled.amount, settled.tax, settled.allocated, settled.outstanding], ['10000.000000', '500.000000', '10500.000000', '0.000000']);

  const prepare = (kind: string, sourceId: string, more = {}) => ({ kind, sourceId, cashAccountId: null, letterBasis: null, reviewed: true, ...more });
  const entry = async (kind: string, sourceId: string, more = {}) => (await ok(await finance.post(`${url}/entries`, prepare(kind, sourceId, more)))).value as string;
  const names = new Map([[bank, 'bank'], [owed, 'owed'], [advances, 'advances'], [vat, 'vat'], [income, 'income'], [lost, 'lost']]);
  const lines = async (journalId: string) => (await db.firmJournalLine.findMany({ where: { journalId }, orderBy: { lineNumber: 'asc' } }))
    .map(line => `${names.get(line.firmAccountId)} ${line.debit.isZero() ? '-' + line.credit.toFixed(2) : line.debit.toFixed(2)}`);
  const missing = async () => (await ok(await finance.get(url))).missing.map((item: { kind: string }) => item.kind) as string[];

  // The invoice is a debt of the client and a liability of the firm. It is not income.
  assert.deepEqual((await missing()).sort(), ['INVOICE', 'RECEIPT']);
  await failure(await finance.post(`${url}/entries`, prepare('INVOICE', first.id)), 400, 'gate.blocked');
  const period = (await ok(await finance.post('finance/periods', { periodCode: today.slice(0, 7) }))).value as string;
  for (const person of [checker, partner]) await failure(await person.post(`${url}/entries`, prepare('INVOICE', first.id)), 403, 'scope.denied');
  const invoiced = await entry('INVOICE', first.id);
  assert.deepEqual(await lines(invoiced), ['owed 10500.00', 'advances -10000.00', 'vat -500.00']);
  assert.equal(await entry('INVOICE', first.id), invoiced);
  const receipt = await db.billingReceipt.findFirstOrThrow({ where: { firmId } });
  for (const cashAccountId of [null, owed, income]) await failure(await finance.post(`${url}/entries`, prepare('RECEIPT', receipt.id, { cashAccountId })), 400, 'request.invalid');
  assert.deepEqual(await lines(await entry('RECEIPT', receipt.id, { cashAccountId: bank })), ['bank 10500.00', 'owed -10500.00']);
  const clause = { letterBasis: 'Clause 9: no fee is due for unfinished work' };
  await failure(await finance.post(`${url}/entries`, prepare('INCOME', agreementId, clause)), 400, 'gate.blocked');

  // A cancelled entry is prepared again under a new number.
  await db.firmJournal.update({ where: { id: invoiced }, data: { status: 'CANCELLED' } });
  assert.deepEqual(await missing(), ['INVOICE']);
  const again = await entry('INVOICE', first.id);
  assert.notEqual(again, invoiced);
  const reference = (await db.firmJournal.findUniqueOrThrow({ where: { id: again } }));
  assert.deepEqual([reference.sourceKind, reference.sourceKey, reference.sourceRevision, reference.periodId], ['BILLING_INVOICE', first.id, 2n, period]);

  // The balance invoice waits for decision D01, so it is drafted here directly.
  const second = await db.$transaction(async tx => {
    const id = await createInvoiceDraft(tx, finance.actor, { billingAccountId: first.billingAccountId, invoiceNumber: 'BAL-1', tax: await vatOn(tx, firmId, balance!.amount),
      lines: [{ description: 'Balance', quantity: new Prisma.Decimal(1), unitPrice: balance!.amount, sourceKind: 'FEE_MILESTONE', sourceId: balance!.id, sourceRevision: 1 }] });
    await tx.feeMilestone.update({ where: { id: balance!.id }, data: { invoiceId: id, state: 'INVOICED' } });
    return id;
  });
  await ok(await finance.post(`finance/invoices/${second}/submit`));
  await server.approveInvoice(checker.actor, second);
  await ok(await finance.post(`finance/invoices/${second}/post`));
  await entry('INVOICE', second);

  // Finance asks for a credit note. The balance moves only when a Partner approves it.
  const outstanding = async () => (await ok(await finance.get(`finance/invoices/${second}`))).outstanding as string;
  const ask = (noteNumber: string, amount: string, kind = 'CREDIT_NOTE') => ({ requestId: randomUUID(), noteNumber, amount, kind, reason: 'Smaller scope agreed', reviewed: true });
  const credits = `finance/invoices/${second}/credit-notes`, reviewed = { approve: true, reason: 'Agreed with the client', reviewed: true };
  await failure(await checker.post(credits, ask('CN-1', '1050')), 403, 'scope.denied');
  await failure(await finance.post(credits, ask('CN-1', '10500.01')), 400, 'billing.over-credit');
  await failure(await finance.post(credits, ask('CN-1', '1050', 'REFUND')), 400, 'billing.invalid');
  const { value: creditId } = await ok(await finance.post(credits, ask('CN-1', '1050')));
  assert.deepEqual([await outstanding(), await db.billingCreditNote.count()], ['10500.000000', 0]);
  await failure(await finance.post(credits, ask('CN-1', '5')), 400, 'billing.duplicate');
  const review = (id: string) => `finance/billing-adjustments/${id}/review`;
  for (const person of [finance, checker, administrator]) await failure(await person.post(review(creditId), reviewed), 403, 'scope.denied');
  await failure(await partner.post(review(creditId), { ...reviewed, reason: '' }), 400, 'request.invalid');
  await failure(await partner.post(review(randomUUID()), reviewed), 403, 'scope.denied');
  await ok(await partner.post(review(creditId), reviewed));
  await ok(await partner.post(review(creditId), reviewed));
  await failure(await colleague.post(review(creditId), { ...reviewed, approve: false }), 400, 'protected-state.denied');
  assert.deepEqual([await outstanding(), await db.billingCreditNote.count()], ['9450.000000', 1]);
  await assert.rejects(db.billingAdjustment.updateMany({ data: { amount: '1' } }), /never changed/);

  // A rejected request frees its number and its amount. A write-off is a cost, not a smaller invoice.
  const { value: refusedId } = await ok(await finance.post(credits, ask('WO-1', '9450', 'WRITE_OFF')));
  await ok(await partner.post(review(refusedId), { approve: false, reason: 'Ask the client once more', reviewed: true }));
  const { value: lostId } = await ok(await finance.post(credits, ask('WO-1', '450', 'WRITE_OFF')));
  const { value: late } = await ok(await finance.post(credits, ask('CN-2', '9450')));
  await ok(await partner.post(review(lostId), reviewed));
  await failure(await partner.post(review(late), reviewed), 400, 'billing.over-credit');
  await ok(await partner.post(review(late), { ...reviewed, approve: false }));
  const seen = await ok(await finance.get(`finance/invoices/${second}`));
  assert.deepEqual([seen.outstanding, seen.creditNotes.map((note: { kind: string }) => note.kind).sort(), seen.creditRequests.length], ['9000.000000', ['CREDIT_NOTE', 'WRITE_OFF'], 2]);

  // Money that no invoice uses can go back, once a Partner approves it. It cannot be used twice.
  const { value: spare } = await ok(await finance.post(`finance/billing-accounts/${first.billingAccountId}/receipts`, { requestId: randomUUID(), amount: '100', reference: 'TT-SPARE', reviewed: true, receivedAt: new Date(Date.now() - 1000).toISOString() }));
  const back = (reference: string, amount: string) => ({ requestId: randomUUID(), amount, reference, reason: 'Paid twice', reviewed: true });
  await failure(await checker.post(`finance/receipts/${spare}/refunds`, back('RF-1', '40')), 403, 'scope.denied');
  await failure(await finance.post(`finance/receipts/${spare}/refunds`, back('RF-1', '100.01')), 400, 'billing.over-refund');
  await failure(await finance.post(`finance/receipts/${receipt.id}/refunds`, back('RF-1', '1')), 400, 'billing.over-refund');
  const request = back('RF-1', '40'), { value: refundId } = await ok(await finance.post(`finance/receipts/${spare}/refunds`, request));
  assert.equal((await ok(await finance.post(`finance/receipts/${spare}/refunds`, request))).value, refundId);
  await failure(await finance.post(`finance/receipts/${spare}/refunds`, { ...request, amount: '41' }), 409, 'idempotency.conflict');
  await failure(await finance.post(`${url}/entries`, prepare('REFUND', refundId, { cashAccountId: bank })), 403, 'scope.denied');
  await ok(await partner.post(review(refundId), reviewed));
  await failure(await finance.post(`finance/receipts/${spare}/allocations`, { requestId: randomUUID(), invoiceId: second, amount: '60.01', reviewed: true }), 400, 'billing.over-allocation');
  await ok(await finance.post(`finance/receipts/${spare}/allocations`, { requestId: randomUUID(), invoiceId: second, amount: '60', reviewed: true }));
  assert.deepEqual(await lines(await entry('RECEIPT', spare, { cashAccountId: bank })), ['bank 100.00', 'owed -100.00']);
  assert.deepEqual(await lines(await entry('REFUND', refundId, { cashAccountId: bank })), ['owed 40.00', 'bank -40.00']);

  // The release itself has its own suites; here it only has to be recorded.
  await db.engagementTransition.create({ data: { engagementId, command: 'RELEASE_FINAL_PACKAGE', fromState: 'DELIVERABLE_RELEASE', toState: 'COMPLIANCE_COUNTDOWN', actorId: partner.id, evidence: {}, version: 99 } });
  await failure(await finance.post(`${url}/entries`, prepare('INCOME', agreementId, clause)), 400, 'gate.blocked');
  const notes = new Map((await db.billingCreditNote.findMany()).map(note => [note.noteNumber, note.id]));
  assert.deepEqual(await lines(await entry('CREDIT', notes.get('CN-1')!)), ['advances 1000.00', 'vat 50.00', 'owed -1050.00']);
  assert.deepEqual(await lines(await entry('CREDIT', notes.get('WO-1')!)), ['lost 450.00', 'owed -450.00']);
  await failure(await finance.post(`${url}/entries`, prepare('INCOME', agreementId)), 400, 'request.invalid');

  const { value: extra } = await ok(await finance.post(credits, ask('CN-3', '105')));
  const browser = await uiBrowser(origin);
  if (browser) try {
    const open = async (person: string) => {
      const { sessionToken } = await server.createStaffSession(person);
      return browser.open([{ name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' }, { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' }]);
    };
    const money = await open(finance.id);
    await money.page.goto(origin + '/ui/app/finance/invoice-accounting');
    await money.page.getByRole('button', { name: /^Prepare entry for Income on release/ }).click();
    await money.page.getByLabel('Clause of the signed letter that supports income on release').fill(clause.letterBasis);
    await money.page.getByLabel('I checked this record and the signed letter.').check();
    await money.page.getByRole('button', { name: 'Prepare draft journal' }).click();
    await money.page.getByText('Draft journal prepared. Submit it for review in the firm ledger.').waitFor();
    await money.page.getByText('Every billing record has its ledger entry.').waitFor();
    assert.equal(await money.page.getByRole('button', { name: 'Approve' }).count(), 0);
    const decider = await open(partner.id);
    await decider.page.goto(origin + '/ui/app/finance/invoice-accounting');
    const row = decider.page.getByRole('row', { name: /CN-3/ });
    await row.getByLabel('Reason for the decision').fill('Agreed with the client');
    await photograph(decider.page, 'invoice-accounting', decider.problems);
    await row.getByRole('button', { name: 'Approve' }).click();
    await decider.page.getByText('Request approved.').waitFor();
    assert.deepEqual([money.problems, decider.problems], [[], []]);
  } finally { await browser.close(); } else {
    await entry('INCOME', agreementId, clause);
    await ok(await partner.post(review(extra), reviewed));
  }
  // The agreed fee less the credit note, without VAT, with the clause finance relied on.
  const word = await db.feeIncomeEntry.findFirstOrThrow({ where: { agreementId } });
  const earned = word.journalId;
  assert.deepEqual(await lines(earned), ['advances 19000.00', 'income -19000.00']);
  assert.deepEqual([word.letterId, word.amount.toFixed(2), word.letterBasis, word.confirmedBy], [letterId, '19000.00', clause.letterBasis, finance.id]);
  assert.equal(await entry('INCOME', agreementId, clause), earned);
  // A later credit note takes the income back.
  const lateNote = await db.billingCreditNote.findFirstOrThrow({ where: { noteNumber: 'CN-3' } });
  assert.deepEqual(await lines(await entry('CREDIT', lateNote.id)), ['income 100.00', 'vat 5.00', 'owed -105.00']);
  assert.deepEqual(await missing(), []);

  // The entries go through the ordinary review by someone else, and then the liability is gone.
  await ok(await finance.post(`finance/journals/${earned}/submit`));
  // A finance manager has no right to review at all.
  await failure(await finance.post(`finance/journals/${earned}/review`, { confirmed: true, reviewed: true }), 403, 'scope.denied');
  await server.approveFirmJournal(checker.actor, earned);
  await server.postFirmJournal(finance.actor, earned);
  const totals = new Map<string, string>();
  for (const [id, name] of names) {
    const sum = await db.firmJournalLine.aggregate({ where: { firmAccountId: id, journalId: { not: invoiced } }, _sum: { debit: true, credit: true } });
    totals.set(name, new Prisma.Decimal(sum._sum.debit ?? 0).minus(sum._sum.credit ?? 0).toFixed(2));
  }
  assert.deepEqual(Object.fromEntries(totals), { bank: '10560.00', owed: '8835.00', advances: '0.00', vat: '-945.00', income: '-18900.00', lost: '450.00' });
  assert.equal(await outstanding(), '8835.000000');

  // A new setting starts today or later and keeps the accounts that open balances sit on.
  const next = { ...setting, version: 1, effectiveFrom: today, vatRatePercent: '0', vatAccountId: null, reason: 'The law ended VAT' };
  for (const wrong of [{ effectiveFrom: '2026-01-02' }, { receivableAccountId: bank }]) await failure(await finance.post(`${url}/setting`, { ...next, ...wrong }), 400, 'finance.setting-invalid');
  await ok(await finance.post(`${url}/setting`, next));
  assert.equal(await net('100'), '5.00');
  await ok(await colleague.post(`${url}/setting/confirm`, { version: 2, reviewed: true }));
  assert.equal(await net('100'), '0.00');
}));

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
test('[AC-42] firm practice ledger enforces scope, balanced posting, period locks, immutable lines and exact reversals', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('practice_ledger').withUsername('owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, approveFirmPostingPolicy, createPracticeAccount, createPracticePeriod, createPracticeJournal, createPracticeExpenseDraft, settlePracticeExpense, postPracticeJournal, reversePracticeJournal, closePracticePeriod, reopenPracticePeriod, practiceLedger } = await import('@auditsphere/server');
    try {
      const firmId = randomUUID(), clientId = randomUUID(), engagementId = randomUUID(), actorId = randomUUID();
      await db.firm.create({ data: { id: firmId, name: 'Ledger firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Client' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Audit engagement' } });
      await db.user.create({ data: { id: actorId, email: 'ledger@example.test', role: 'BILLING' } });
      await db.membership.create({ data: { userId: actorId, firmId, clientId, engagementId, role: 'BILLING' } });
      await db.roleGrant.create({ data: { userId: actorId, capability: 'PRACTICE_MANAGE', firmId, clientId, engagementId, grantedBy: actorId } });
      await assert.rejects(createPracticeAccount(actorId, engagementId, { code: '100', name: 'Cash', kind: 'ASSET' }), /firm-wide/);
      for (const capability of ['PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_READ']) await db.roleGrant.create({ data: { userId: actorId, capability, firmId, grantedBy: actorId } });
      const cash = await createPracticeAccount(actorId, engagementId, { code: '100', name: 'Cash', kind: 'ASSET' });
      const payable = await createPracticeAccount(actorId, engagementId, { code: '210', name: 'Accrued expenses', kind: 'LIABILITY' });
      const drawings = await createPracticeAccount(actorId, engagementId, { code: '310', name: 'Partner drawings', kind: 'EQUITY' });
      await assert.rejects(createPracticeAccount(actorId, engagementId, { code: '100', name: 'Duplicate cash', kind: 'ASSET' }), (error: any) => error.getStatus?.() === 409 && /already exists/.test(error.message));
      const rent = await createPracticeAccount(actorId, engagementId, { code: '500', name: 'Rent', kind: 'EXPENSE' });
      const settlementExpenseAccount = await createPracticeAccount(actorId, engagementId, { code: '501', name: 'Settlement test expense', kind: 'EXPENSE' });
      const period = await createPracticePeriod(actorId, engagementId, { startsOn: '2026-01-01', endsOn: '2026-12-31' });
      await assert.rejects(createPracticePeriod(actorId, engagementId, { startsOn: '2026-06-01', endsOn: '2027-05-31' }), (error: any) => error.getStatus?.() === 409 && /overlap/.test(error.message));
      const create = (reference: string, debit = '0.30', credit = '0.30') => createPracticeJournal(actorId, engagementId, { periodId: period.id, accountingDate: '2026-10-02', reference, memo: 'Rent payment', idempotencyKey: randomUUID(), lines: [{ accountId: rent.id, debit, credit: '0' }, { accountId: cash.id, debit: '0', credit }] });
      const unbalanced = await create('BAD', '0.31', '0.30');
      await assert.rejects(postPracticeJournal(actorId, engagementId, unbalanced.id, { expectedVersion: 1, idempotencyKey: randomUUID() }), /Approved firm posting policy/);
      await approveFirmPostingPolicy(actorId, engagementId, { policyVersion: 'TEST-D07-1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID() });
      const expenseInput = { periodId: period.id, accountingDate: '2026-10-02', category: 'OFFICE_RENT_FACILITIES', reference: 'EXP-RENT-1', description: 'October office rent', amount: '1250.25', debitAccountId: rent.id, creditAccountId: payable.id, idempotencyKey: randomUUID() };
      const expenseDraft = await createPracticeExpenseDraft(actorId, engagementId, expenseInput);
      assert.equal(expenseDraft.status, 'DRAFT');
      assert.equal(expenseDraft.memo, '[OFFICE_RENT_FACILITIES] October office rent');
      const expenseLines = expenseDraft.lines as { accountId: string; debit: { toString(): string }; credit: { toString(): string } }[];
      assert.equal(expenseLines.find(line => line.accountId === rent.id)?.debit.toString(), '1250.25');
      assert.equal(expenseLines.find(line => line.accountId === payable.id)?.credit.toString(), '1250.25');
      for (const category of ['STAFF_SALARIES', 'BENEFITS_END_OF_SERVICE', 'OVERHEAD', 'PETTY_CASH'] as const) {
        const draft = await createPracticeExpenseDraft(actorId, engagementId, { ...expenseInput, category, reference: `EXP-${category}`, idempotencyKey: randomUUID() });
        assert.match(draft.memo, new RegExp(`^\\[${category}\\]`), `${category} is recorded with its own classification`);
      }
      const expensePosted = await postPracticeJournal(actorId, engagementId, expenseDraft.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
      assert.equal(expensePosted.status, 'POSTED', 'expense recognition posts through the canonical policy/period/balance controls');
      const expenseReversal = await reversePracticeJournal(actorId, engagementId, expenseDraft.id, { expectedVersion: 2, idempotencyKey: randomUUID(), periodId: period.id, accountingDate: '2026-10-02', reference: 'REV-EXP-RENT-1' });
      assert.equal(expenseReversal.status, 'POSTED', 'expense correction preserves posted history through exact reversal');
      const payableExpense = await createPracticeExpenseDraft(actorId, engagementId, { ...expenseInput, amount: '100', reference: 'EXP-SETTLE-1', debitAccountId: settlementExpenseAccount.id, idempotencyKey: randomUUID() });
      await postPracticeJournal(actorId, engagementId, payableExpense.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
      const postOnlyActor = randomUUID();
      await db.user.create({ data: { id: postOnlyActor, email: 'post-only@example.test', role: 'BILLING' } });
      await db.membership.create({ data: { userId: postOnlyActor, firmId, clientId, engagementId, role: 'BILLING' } });
      await db.roleGrant.create({ data: { userId: postOnlyActor, capability: 'PRACTICE_POST', firmId, grantedBy: actorId } });
      await assert.rejects(settlePracticeExpense(postOnlyActor, engagementId, payableExpense.id, { periodId: period.id, accountingDate: '2026-10-04', reference: 'PAY-EXP-UNAUTHORIZED', amount: '1', assetAccountId: cash.id, idempotencyKey: randomUUID() }), /firm-wide practice grant is required/);
      const settlementInput = { periodId: period.id, accountingDate: '2026-10-04', amount: '60', assetAccountId: cash.id };
      const attempts = await Promise.allSettled([
        settlePracticeExpense(actorId, engagementId, payableExpense.id, { ...settlementInput, reference: 'PAY-EXP-SETTLE-1A', idempotencyKey: randomUUID() }),
        settlePracticeExpense(actorId, engagementId, payableExpense.id, { ...settlementInput, reference: 'PAY-EXP-SETTLE-1B', idempotencyKey: randomUUID() }),
      ]);
      const fulfilled = attempts.filter((attempt): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof settlePracticeExpense>>> => attempt.status === 'fulfilled');
      const rejected = attempts.filter(attempt => attempt.status === 'rejected');
      assert.equal(fulfilled.length, 1, 'only one racing settlement may consume the final outstanding balance');
      assert.equal(rejected.length, 1);
      assert.match(String(rejected[0].reason), /exceeds the outstanding/);
      const firstSettlement = fulfilled[0].value;
      assert.equal(firstSettlement.status, 'POSTED', 'settlement is a separate posted journal');
      const settlementLines = await db.practiceJournalLine.findMany({ where: { journalId: firstSettlement.id }, orderBy: { position: 'asc' } });
      assert.deepEqual(settlementLines.map(line => [line.accountId, line.debit.toString(), line.credit.toString()]), [[payable.id, '60', '0'], [cash.id, '0', '60']]);
      let expenseStatus = (await practiceLedger(actorId, engagementId)).expenses.find(item => item.journalId === payableExpense.id);
      assert.equal(expenseStatus?.settledAmount, '60.000000');
      assert.equal(expenseStatus?.outstandingAmount, '40.000000');
      assert.equal(expenseStatus?.settlementAllowed, true);
      await assert.rejects(settlePracticeExpense(actorId, engagementId, payableExpense.id, { ...settlementInput, reference: 'PAY-EXP-OVER', amount: '40.01', idempotencyKey: randomUUID() }), /exceeds the outstanding/);
      await assert.rejects(reversePracticeJournal(actorId, engagementId, payableExpense.id, { expectedVersion: 2, idempotencyKey: randomUUID(), periodId: period.id, accountingDate: '2026-10-04', reference: 'REV-EXP-SETTLED' }), /Reverse expense settlements/);
      await reversePracticeJournal(actorId, engagementId, firstSettlement.id, { expectedVersion: 2, idempotencyKey: randomUUID(), periodId: period.id, accountingDate: '2026-10-04', reference: 'REV-PAY-EXP-SETTLE-1' });
      expenseStatus = (await practiceLedger(actorId, engagementId)).expenses.find(item => item.journalId === payableExpense.id);
      assert.equal(expenseStatus?.settledAmount, '0.000000', 'exactly reversed settlement no longer consumes the obligation balance');
      const completeSettlement = await settlePracticeExpense(actorId, engagementId, payableExpense.id, { ...settlementInput, reference: 'PAY-EXP-SETTLE-FULL', amount: '100', idempotencyKey: randomUUID() });
      assert.equal(completeSettlement.status, 'POSTED');
      expenseStatus = (await practiceLedger(actorId, engagementId)).expenses.find(item => item.journalId === payableExpense.id);
      assert.equal(expenseStatus?.outstandingAmount, '0.000000');
      assert.equal(expenseStatus?.settlementAllowed, false);
      await assert.rejects(db.practiceExpenseSettlement.updateMany({ where: { journalId: firstSettlement.id }, data: { amount: '1' } }), /immutable/);
      const partnerWithdrawal = await createPracticeExpenseDraft(actorId, engagementId, { ...expenseInput, category: 'PARTNER_WITHDRAWAL', reference: 'EXP-DRAW-1', debitAccountId: drawings.id, creditAccountId: cash.id, idempotencyKey: randomUUID() });
      assert.match(partnerWithdrawal.memo, /^\[PARTNER_WITHDRAWAL\]/);
      const withdrawalPosted = await postPracticeJournal(actorId, engagementId, partnerWithdrawal.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
      assert.equal(withdrawalPosted.status, 'POSTED', 'withdrawal reaches the ledger only as its explicit equity classification');
      await reversePracticeJournal(actorId, engagementId, partnerWithdrawal.id, { expectedVersion: 2, idempotencyKey: randomUUID(), periodId: period.id, accountingDate: '2026-10-02', reference: 'REV-EXP-DRAW-1' });
      await assert.rejects(createPracticeExpenseDraft(actorId, engagementId, { ...expenseInput, category: 'PARTNER_WITHDRAWAL', reference: 'EXP-DRAW-BAD', debitAccountId: rent.id, creditAccountId: cash.id, idempotencyKey: randomUUID() }), /partner equity\/current account/);
      await assert.rejects(createPracticeExpenseDraft(actorId, engagementId, { ...expenseInput, amount: '-1', reference: 'EXP-NEG', idempotencyKey: randomUUID() }), /greater than zero/);
      await assert.rejects(postPracticeJournal(actorId, engagementId, unbalanced.id, { expectedVersion: 1, idempotencyKey: randomUUID() }), /balanced/);
      assert.equal((await db.practiceJournal.findUniqueOrThrow({ where: { id: unbalanced.id } })).status, 'DRAFT');
      const journal = await create('RENT');
      const header = await createPracticeAccount(actorId, engagementId, { code: '999', name: 'Nonposting heading', kind: 'EXPENSE', posting: false });
      await assert.rejects(createPracticeJournal(actorId, engagementId, { periodId: period.id, accountingDate: '2026-10-02', reference: 'HEADER', memo: 'Invalid heading', idempotencyKey: randomUUID(), lines: [{ accountId: header.id, debit: '1', credit: '0' }, { accountId: cash.id, debit: '0', credit: '1' }] }), /nonposting/);
      const racing = await create('RACE');
      await Promise.allSettled([
        db.practiceJournalLine.update({ where: { id: racing.lines[0].id }, data: { debit: '0.31' } }),
        postPracticeJournal(actorId, engagementId, racing.id, { expectedVersion: 1, idempotencyKey: randomUUID() }),
      ]);
      const raced = await db.practiceJournal.findUniqueOrThrow({ where: { id: racing.id }, include: { lines: true } });
      if (raced.status === 'POSTED') assert.equal(raced.lines.find(line => line.position === 0)?.debit.toString(), '0.3', 'a concurrent edit cannot invalidate a posted balance');
      // Neutralize any successful RACE posting with a genuine reversal, keeping report assertions isolated.
      if (raced.status === 'POSTED') await reversePracticeJournal(actorId, engagementId, racing.id, { expectedVersion: 2, idempotencyKey: randomUUID(), periodId: period.id, accountingDate: '2026-10-02', reference: 'REV-RACE' });
      const key = randomUUID();
      const posted = await postPracticeJournal(actorId, engagementId, journal.id, { expectedVersion: 1, idempotencyKey: key });
      assert.deepEqual(await postPracticeJournal(actorId, engagementId, journal.id, { expectedVersion: 1, idempotencyKey: key }), posted);
      await assert.rejects(db.practiceJournalLine.update({ where: { id: journal.lines[0].id }, data: { debit: '0.31' } }), /immutable/);
      await assert.rejects(db.practiceJournal.update({ where: { id: journal.id }, data: { memo: 'Change posted memo' } }), /immutable/);
      const before = await practiceLedger(actorId, engagementId);
      assert.equal(before.balances.find(a => a.code === '500')?.balance, '0.300000');
      const reversal = await reversePracticeJournal(actorId, engagementId, journal.id, { expectedVersion: 2, idempotencyKey: randomUUID(), periodId: period.id, accountingDate: '2026-10-02', reference: 'REV-RENT' });
      assert.equal(reversal.status, 'POSTED');
      assert.equal((await practiceLedger(actorId, engagementId)).balances.find(a => a.code === '500')?.balance, '0.000000');
      await assert.rejects(reversePracticeJournal(actorId, engagementId, journal.id, { expectedVersion: 2, idempotencyKey: randomUUID(), periodId: period.id, accountingDate: '2026-10-02', reference: 'REV-RENT-2' }), /already reversed/);
      const closingPeriod = await createPracticePeriod(actorId, engagementId, { startsOn: '2027-01-01', endsOn: '2027-12-31' });
      const createClosing = (reference: string) => createPracticeJournal(actorId, engagementId, { periodId: closingPeriod.id, accountingDate: '2027-02-10', reference, memo: 'Year-end correction', idempotencyKey: randomUUID(), lines: [{ accountId: rent.id, debit: '0.30', credit: '0' }, { accountId: cash.id, debit: '0', credit: '0.30' }] });
      const closeDraft = await createClosing('CLOSE-DRAFT');
      const closeCommand = { expectedVersion: 1, idempotencyKey: randomUUID(), reason: 'Month-end review is complete.' };
      await assert.rejects(closePracticePeriod(actorId, engagementId, closingPeriod.id, closeCommand), /All journals in the period must be posted/);
      assert.equal((await db.practicePeriod.findUniqueOrThrow({ where: { id: closingPeriod.id } })).closed, false, 'a failed close leaves the period open');
      await postPracticeJournal(actorId, engagementId, closeDraft.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
      const closing = await createClosing('CLOSE-READY');
      await postPracticeJournal(actorId, engagementId, closing.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
      // Reversal into a closed period is rejected before a reversal header or lines are written.
      const closeKey = randomUUID();
      const closeBody = { expectedVersion: 1, idempotencyKey: closeKey, reason: 'All draft journals have been reviewed.' };
      const closed = await closePracticePeriod(actorId, engagementId, closingPeriod.id, closeBody);
      assert.deepEqual(await closePracticePeriod(actorId, engagementId, closingPeriod.id, closeBody), closed, 'idempotent close must not advance the version twice');
      assert.equal(closed.version, 2);
      await assert.rejects(reversePracticeJournal(actorId, engagementId, closing.id, { expectedVersion: 2, idempotencyKey: randomUUID(), periodId: closingPeriod.id, accountingDate: '2027-02-10', reference: 'REV-CLOSED' }), /reversal must use an open accounting period/);
      await assert.rejects(createPracticeJournal(actorId, engagementId, { periodId: closingPeriod.id, accountingDate: '2027-02-10', reference: 'CLOSED-DRAFT', memo: 'Must fail', idempotencyKey: randomUUID(), lines: [{ accountId: rent.id, debit: '1', credit: '0' }, { accountId: cash.id, debit: '0', credit: '1' }] }), /open period/);
      await assert.rejects(db.practiceJournal.create({ data: { firmId, periodId: closingPeriod.id, accountingDate: new Date('2027-02-10T00:00:00.000Z'), reference: 'DIRECT-CLOSED', memo: 'Database guard', createdBy: actorId } }), /open accounting period/);
      // A caller-controlled search path and fake open period cannot bypass the database guard.
      await assert.rejects(db.$transaction(async tx => {
        await tx.$executeRawUnsafe('CREATE TEMP TABLE "PracticePeriod" AS SELECT * FROM public."PracticePeriod"');
        await tx.$executeRawUnsafe('UPDATE pg_temp."PracticePeriod" SET closed = false');
        await tx.$executeRawUnsafe('SET LOCAL search_path TO pg_temp, public');
        await tx.$executeRaw`INSERT INTO public."PracticeJournal" (id, "firmId", "periodId", "accountingDate", reference, memo, "createdBy") VALUES (${randomUUID()}::uuid, ${firmId}::uuid, ${closingPeriod.id}::uuid, DATE '2027-02-10', 'SEARCH-PATH-CLOSED', 'Must resolve actual period', ${actorId}::uuid)`;
      }), /open accounting period/);
      await assert.rejects(reopenPracticePeriod(actorId, engagementId, closingPeriod.id, { expectedVersion: 2, idempotencyKey: randomUUID(), reason: 'Approved correction period.' }), (error: any) => error.getStatus?.() === 403 && /firm-wide/.test(error.message));
      await db.roleGrant.create({ data: { userId: actorId, capability: 'PRACTICE_REOPEN_PERIOD', firmId, grantedBy: actorId, reason: 'Privileged period-reopen test grant' } });
      await assert.rejects(reopenPracticePeriod(actorId, engagementId, closingPeriod.id, { expectedVersion: 2, idempotencyKey: randomUUID(), reason: 'too short' }), (error: any) => error.getStatus?.() === 400);
      const reopenBody = { expectedVersion: 2, idempotencyKey: randomUUID(), reason: 'Approved correction journal requires this period.' };
      const reopened = await reopenPracticePeriod(actorId, engagementId, closingPeriod.id, reopenBody);
      assert.deepEqual(await reopenPracticePeriod(actorId, engagementId, closingPeriod.id, reopenBody), reopened, 'replayed reopen must not advance the version twice');
      assert.equal(reopened.closed, false);
      assert.equal(reopened.version, 3);
      assert.equal((await db.practicePeriod.findUniqueOrThrow({ where: { id: closingPeriod.id } })).lastTransitionReason, reopenBody.reason);
      const reopenAudit = await db.auditEvent.findFirst({ where: { engagementId, action: `PRACTICE_PERIOD_REOPENED:${closingPeriod.id}` } });
      assert.equal((reopenAudit?.payload as any).result.reason, reopenBody.reason, 'the immutable audit event records the reason');
      const reopenedPeriodDraft = await createClosing('REOPENED-POST');
      const reopenedPosting = await postPracticeJournal(actorId, engagementId, reopenedPeriodDraft.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
      assert.equal(reopenedPosting.status, 'POSTED', 'an authorized reopen permits a new posted correction');
      const foreignFirm = await db.firm.create({ data: { name: 'Other firm' } });
      const foreign = await db.practiceAccount.create({ data: { firmId: foreignFirm.id, code: '100', name: 'Other cash', kind: 'ASSET' } });
      await assert.rejects(db.practiceJournalLine.create({ data: { firmId, journalId: unbalanced.id, accountId: foreign.id, position: 2, debit: '1', credit: '0' } }), /foreign key/i);
      const foreignPeriod = await db.practicePeriod.create({ data: { firmId: foreignFirm.id, startsOn: new Date('2026-01-01T00:00:00.000Z'), endsOn: new Date('2026-12-31T00:00:00.000Z') } });
      const foreignJournal = await db.practiceJournal.create({ data: { firmId: foreignFirm.id, periodId: foreignPeriod.id, accountingDate: new Date('2026-10-02T00:00:00.000Z'), reference: 'FOREIGN-REVERSAL', memo: 'Foreign journal', createdBy: actorId } });
      await assert.rejects(db.practiceJournal.create({ data: { firmId, periodId: period.id, accountingDate: new Date('2026-10-02T00:00:00.000Z'), reference: 'CROSS-FIRM-REVERSAL', memo: 'Must stay within firm', reversalOf: foreignJournal.id, createdBy: actorId } }), /PracticeJournal_reversal_scope_fkey|foreign key/i);

      // [AC-42] End-to-end firm 50% advance accounting under DEFERRED_UNTIL_RELEASE (D07 interim boundary):
      // advance invoice and cash receipt stay in unearned advance liability (200), zero revenue until release,
      // then final release transfers the advance and posts the balance so contracted revenue (20,000) is
      // recognized exactly once with zero duplicate revenue recognition or client postings.
      const firmAr = await createPracticeAccount(actorId, engagementId, { code: '120', name: 'Accounts receivable', kind: 'ASSET' });
      const deferredAdv = await createPracticeAccount(actorId, engagementId, { code: '200', name: 'Deferred advance liability', kind: 'LIABILITY' });
      const feeRevenue = await createPracticeAccount(actorId, engagementId, { code: '400', name: 'Audit fee revenue', kind: 'INCOME' });
      const postAdvStep = async (reference: string, memo: string, debitId: string, creditId: string, amount: string) => {
        const draft = await createPracticeJournal(actorId, engagementId, {
          periodId: period.id, accountingDate: '2026-10-15', reference, memo, idempotencyKey: randomUUID(),
          lines: [{ accountId: debitId, debit: amount, credit: '0' }, { accountId: creditId, debit: '0', credit: amount }],
        });
        await postPracticeJournal(actorId, engagementId, draft.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
      };
      await postAdvStep('ADV-INV-50', '50% advance invoice billed to client', firmAr.id, deferredAdv.id, '10000.000000');
      await postAdvStep('ADV-RCPT-50', '50% advance cash received', cash.id, firmAr.id, '10000.000000');
      const { Decimal6 } = await import('@auditsphere/server');
      const midLedger = await practiceLedger(actorId, engagementId);
      assert.equal(Decimal6.from(midLedger.balances.find(a => a.code === '400')?.balance ?? '0').toFixed(6), '0.000000', 'advance billing/receipt recognizes zero revenue before release');
      assert.equal(Decimal6.from(midLedger.balances.find(a => a.code === '200')?.balance ?? '0').abs().toFixed(6), '10000.000000', 'unearned advance sits in liability');
      await postAdvStep('REL-ADV-REC', 'Recognize deferred advance on deliverable release', deferredAdv.id, feeRevenue.id, '10000.000000');
      await postAdvStep('FIN-INV-50', '50% final balance invoice recognized on release', firmAr.id, feeRevenue.id, '10000.000000');
      const finalLedger = await practiceLedger(actorId, engagementId);
      assert.equal(Decimal6.from(finalLedger.balances.find(a => a.code === '200')?.balance ?? '0').toFixed(6), '0.000000', 'deferred advance clears on recognition');
      assert.equal(Decimal6.from(finalLedger.balances.find(a => a.code === '400')?.balance ?? '0').abs().toFixed(6), '20000.000000', 'contracted fee recognized exactly once with zero duplicate revenue');
      assert.equal(await db.adjustmentJournal.count(), 0, 'firm postings must never create client audit adjustments');
    } finally { await db.$disconnect(); }
  } finally { await container.stop(); }
});

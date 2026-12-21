import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

test('firm books record expenses with their source document, review them independently and post them through the firm ledger', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_books').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-books-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, FinanceUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      approveFinanceProfile, createFinanceProfileDraft, approveFirmJournal, postFirmJournal, submitFirmJournal, closeFirmPeriod, reopenFirmPeriod,
      createFirmAccount, createFirmPeriod, recordFirmExpense, reviewFirmExpense, submitFirmExpense, postFirmExpense, firmBooksWorkspace,
      lookupFirmExpenseCreation, readExpenseForm, firmExpenseCreationHash,
    } = server;
    disconnect = () => db.$disconnect();

    // Finance managers hold PRACTICE_MANAGE and reviewers PRACTICE_POST, both firm-wide (D-P17); the session user is the manager.
    const firmId = randomUUID(), checker = randomUUID(), dual = randomUUID(), outsider = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Books firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'pat@example.test', displayName: 'Pat Manager', role: 'BILLING' } });
    await db.user.create({ data: { id: checker, email: 'rana@example.test', displayName: 'Rana Reviewer', role: 'BILLING' } });
    await db.user.create({ data: { id: dual, email: 'dana@example.test', displayName: 'Dana Both', role: 'BILLING' } });
    await db.user.create({ data: { id: outsider, email: 'olu@example.test', displayName: 'Olu Reader', role: 'BILLING' } });
    const grant = (userId: string, capability: string, reason: string, clientId?: string) =>
      db.roleGrant.create({ data: { userId, capability, firmId, grantedBy: fixtureUser, reason, ...(clientId ? { clientId } : {}) } as never });
    await grant(fixtureUser, 'PRACTICE_READ', 'session firm');
    await grant(fixtureUser, 'PRACTICE_MANAGE', 'finance manager');
    await grant(checker, 'PRACTICE_POST', 'finance reviewer');
    await grant(dual, 'PRACTICE_MANAGE', 'finance manager');
    await grant(dual, 'PRACTICE_POST', 'finance reviewer');
    await grant(outsider, 'PRACTICE_READ', 'reader only');
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class BooksModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, FinanceUiController], providers: [StaffSessionGuard] })(BooksModule);
      return BooksModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const xsrf = { 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body?: unknown, withXsrf = true) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(withXsrf ? xsrf : {}) },
    });
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const body = await response.json();
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const value = async (response: Response) => (await ok(response)).value;

    // The browser's creation fingerprint (apps/ui books-contracts hashExpenseCreation), computed here independently.
    const part = (text: string) => `${Buffer.byteLength(text, 'utf8')}:${text}`;
    type Fields = { expenseDate: string; category: string; payee: string; description: string; amount: string; currency: string;
      expenseAccountId: string; paymentAccountId: string; requestId: string };
    type Evidence = { name: string; type: string; bytes: Buffer };
    const canonical = (amount: string) => { const [whole, fraction = ''] = amount.trim().split('.'); return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(2, '0')}`; };
    const browserHash = (userId: string, f: Fields, file: Evidence) => createHash('sha256').update([
      'firm-expense-create-v1', firmId, userId, f.requestId, f.expenseDate, f.category.trim().toUpperCase(), f.payee.trim(), f.description.trim(),
      canonical(f.amount), f.currency.trim().toUpperCase(), f.expenseAccountId, f.paymentAccountId, file.name.trim(), file.type || 'application/octet-stream', sha256(file.bytes),
    ].map(part).join('')).digest('hex');
    const postExpense = (fields: Record<string, string>, evidence?: Evidence) => {
      const form = new FormData();
      for (const [key, v] of Object.entries(fields)) form.append(key, v);
      if (evidence) form.append('evidence', new Blob([new Uint8Array(evidence.bytes)], { type: evidence.type }), evidence.name);
      return fetch(`${origin}/api/ui/finance/books/expenses`, { method: 'POST', body: form, headers: { cookie, ...xsrf } });
    };
    /** The expense form decoded outside HTTP: the upload rate budget (20 a minute) covers only the cases that need the wire. */
    const formOf = (fields: Record<string, string>, evidence?: Evidence) => ({
      isMultipart: () => true,
      parts: async function* () {
        for (const [fieldname, v] of Object.entries(fields)) yield { type: 'field' as const, fieldname, value: v };
        if (evidence) yield { type: 'file' as const, fieldname: 'evidence', filename: evidence.name, mimetype: evidence.type,
          file: Object.assign((async function* () { yield evidence.bytes; })(), { truncated: false }) };
      },
    });
    const recordDirect = async (fields: Record<string, string>, evidence: Evidence, userId = fixtureUser) =>
      recordFirmExpense(actor(userId), await readExpenseForm(formOf(fields, evidence)));

    // Setup: accounts, the December period and an approved QAR finance profile.
    const manager = actor(fixtureUser);
    const cash = await createFirmAccount(manager, { code: '1000', name: 'Cash at bank', accountType: 'ASSET', normalSide: 'DEBIT', postingAllowed: true });
    const payable = await createFirmAccount(manager, { code: '2000', name: 'Accounts payable', accountType: 'LIABILITY', normalSide: 'CREDIT', postingAllowed: true });
    const fees = await createFirmAccount(manager, { code: '4000', name: 'Audit fees', accountType: 'REVENUE', normalSide: 'CREDIT', postingAllowed: true });
    const rent = await createFirmAccount(manager, { code: '6100', name: 'Office rent', accountType: 'EXPENSE', normalSide: 'DEBIT', postingAllowed: true });
    await createFirmAccount(manager, { code: '6900', name: 'Closed expense', accountType: 'EXPENSE', normalSide: 'DEBIT', postingAllowed: false });
    const december = await createFirmPeriod(manager, '2026-12');
    const profile = await createFinanceProfileDraft(manager, { functionalCurrency: 'QAR', profileKind: 'TEST' });
    await approveFinanceProfile(actor(checker), profile.id, { expectedRevision: 1, expectedDraftBasisSha256: profile.draftBasisSha256 });

    // The workspace: firm-wide finance users only; posting accounts and what each may do.
    await failure(await get('finance/books?expensePage=0'), 400, 'finance.page-invalid', 'Choose a valid expense page or exact expense.');
    await failure(await get('finance/books?expenseId=00000000-0000-0000-0000-000000000000'), 400, 'finance.page-invalid');
    await failure(await get('finance/books?expensePage=two'), 400, 'request.invalid');
    await failure(await get('finance/books?expenseId=nope'), 400, 'request.invalid');
    await assert.rejects(firmBooksWorkspace(actor(outsider), 1, null), refused('scope.denied', 'Firm books require a firm-wide finance assignment.'));
    const empty = await ok(await get('finance/books'));
    assert.deepEqual(empty.accounts.map((a: { code: string }) => a.code), ['1000', '2000', '4000', '6100']);
    assert.deepEqual(empty.accounts[0], { id: cash, code: '1000', name: 'Cash at bank', accountType: 'ASSET' });
    assert.deepEqual({ ...empty, accounts: undefined }, {
      accounts: undefined, expenses: [], categories: ['RENT', 'SALARIES', 'PETTY_CASH', 'UTILITIES', 'OTHER'], canPrepare: true, canReview: false,
      maxEvidenceBytes: 5 * 1024 * 1024, maxReviewCommentLength: 1000, expensePage: 1, hasMoreExpenses: false, accessMode: 'OPERATIONAL', accessReason: null,
    });
    const reviewerView = await firmBooksWorkspace(actor(checker), 1, null);
    assert.deepEqual([reviewerView.canPrepare, reviewerView.canReview], [false, true]);

    // Recording: the multipart form, its exact creation reference and its source document.
    const lease: Evidence = { name: 'december-lease-invoice.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF-1.7 december rent invoice') };
    const fields: Fields = { expenseDate: '2026-12-05', category: 'rent', payee: 'Corniche Towers', description: 'December office rent', amount: '12500.00',
      currency: 'qar', expenseAccountId: rent, paymentAccountId: cash, requestId: randomUUID() };
    const formFields = (f: Fields, hash: string) => ({ ...f, requestHash: hash });
    const goodHash = browserHash(fixtureUser, fields, lease);
    assert.equal(firmExpenseCreationHash(manager, await readExpenseForm(formOf(formFields(fields, goodHash), lease))), goodHash);
    await failure(await post('finance/books/expenses', { amount: '1' }), 400, 'request.invalid', 'Send the expense as a form with its source document.');
    await failure(await postExpense({ ...formFields(fields, goodHash), expenseDate: '2026-02-30' }, lease), 400, 'request.invalid',
      'Date, amount, both accounts and the exact expense request reference are required.');
    const invalidYear = { ...fields, requestId: randomUUID(), expenseDate: '0000-02-29' };
    const refusedYear = await postExpense(formFields(invalidYear, browserHash(fixtureUser, invalidYear, lease)), lease);
    const retainedYear = await db.firmExpense.findFirst({ where: { firmId, createRequestId: invalidYear.requestId } });
    assert.equal(refusedYear.status, 400, `Expense response: ${await refusedYear.clone().text()}; retained: ${retainedYear?.expenseDate.toISOString() ?? 'none'}`);
    assert.equal((await refusedYear.json()).code, 'request.invalid');
    assert.equal(retainedYear, null);
    const earlyLeapDay = { ...fields, requestId: randomUUID(), expenseDate: '0004-02-29' };
    assert.equal((await readExpenseForm(formOf(formFields(earlyLeapDay, browserHash(fixtureUser, earlyLeapDay, lease)), lease))).expenseDate, earlyLeapDay.expenseDate);
    await failure(await postExpense(formFields(fields, goodHash)), 400, 'request.invalid', 'Attach a source document up to 5 MB.');
    await failure(await postExpense({ ...formFields(fields, goodHash), surprise: 'x' }, lease), 400, 'request.invalid', 'Send the expense as a form with its source document.');
    await failure(await postExpense(formFields(fields, 'a'.repeat(64)), lease), 400, 'request.invalid',
      'The expense creation reference does not match these exact fields and source bytes.');
    const expense = await value(await postExpense(formFields(fields, goodHash), lease));
    assert.equal(await value(await postExpense(formFields(fields, goodHash), lease)), expense);
    // The same reference with other fields (and their own exact hash) is a conflict, not a second expense.
    const changedFields = { ...fields, amount: '12600.00' };
    await failure(await postExpense(formFields(changedFields, browserHash(fixtureUser, changedFields, lease)), lease), 409, 'idempotency.conflict',
      'This expense reference is already bound to different exact source evidence or fields.');
    const receipt = await ok(await get(`finance/books/expenses/receipts/${fields.requestId}?requestHash=${goodHash}`));
    assert.deepEqual(receipt, { found: true, receipt: { expenseId: expense, actorId: fixtureUser, requestId: fields.requestId, requestHash: goodHash, status: 'DRAFT' } });
    assert.deepEqual(await ok(await get(`finance/books/expenses/receipts/${randomUUID()}?requestHash=${goodHash}`)), { found: false, receipt: null });
    await failure(await get(`finance/books/expenses/receipts/${fields.requestId}?requestHash=${'b'.repeat(64)}`), 409, 'idempotency.conflict');
    await failure(await get(`finance/books/expenses/receipts/${fields.requestId}?requestHash=XYZ`), 400, 'request.invalid', 'The expense reference is invalid.');
    await assert.rejects(lookupFirmExpenseCreation(actor(checker), fields.requestId, goodHash), refused('scope.denied', 'The expense creation receipt is unavailable.'));

    // Field rules, decoded the same way without spending the upload budget.
    const attempt = async (change: Partial<Fields>, evidence = lease, userId = fixtureUser) => {
      const f = { ...fields, requestId: randomUUID(), ...change };
      return recordDirect(formFields(f, browserHash(userId, f, evidence)), evidence, userId);
    };
    const invalid = 'Category, payee, description, a positive amount, currency and a source document (up to 5 MB) are required.';
    const validInput = await readExpenseForm(formOf(formFields(fields, goodHash), lease));
    await assert.rejects(recordFirmExpense(manager, { ...validInput, expenseDate: '0000-02-29', requestId: randomUUID() }),
      refused('expense.invalid', invalid));
    for (const change of [{ category: 'TRAVEL' }, { amount: '0' }, { amount: '-5' }, { amount: '1.005' }, { amount: '10000000000000000' },
      { payee: ' ' }, { description: '' }, { currency: 'QA' }, { currency: 'Q1R' }] as Partial<Fields>[])
      await assert.rejects(attempt(change), refused('expense.invalid', invalid), JSON.stringify(change));
    await assert.rejects(attempt({ payee: 'p'.repeat(150), description: 'd'.repeat(149) }), refused('expense.invalid', 'The payee and description together must fit in 298 characters.'));
    await assert.rejects(attempt({ expenseAccountId: cash }), refused('expense.invalid', 'Choose an expense account and a cash, bank, petty-cash or payable account.'));
    await assert.rejects(attempt({ paymentAccountId: fees }), refused('expense.invalid', 'Choose an expense account and a cash, bank, petty-cash or payable account.'));
    await assert.rejects(attempt({}, lease, checker), refused('scope.denied'));
    // A two-decimal amount written with fewer places is the same amount.
    const utilities = await attempt({ category: 'UTILITIES', payee: 'Kahramaa', description: 'Electricity and water', amount: '845.5', paymentAccountId: payable });
    const march = await attempt({ expenseDate: '2027-03-02', description: 'March office rent' });

    // Submitting drafts the balanced EXPENSE journal in the expense period and sends it for review.
    await assert.rejects(submitFirmExpense(manager, march), refused('gate.blocked', 'Open the firm period 2027-03 first.'));
    await failure(await post(`finance/books/expenses/${expense}/submit`, undefined, false), 403, 'csrf.invalid');
    await failure(await post('finance/books/expenses/not-a-guid/submit'), 404, 'not.found');
    assert.equal(await value(await post(`finance/books/expenses/${expense}/submit`)), true);
    await failure(await post(`finance/books/expenses/${expense}/submit`), 400, 'protected-state.denied', 'Only an unlinked draft expense can be submitted.');
    const stored = await db.firmExpense.findFirstOrThrow({ where: { id: expense } });
    assert.equal(stored.status, 'SUBMITTED');
    assert.equal(stored.amount.toFixed(2), '12500.00');
    assert.equal(stored.currency, 'QAR');
    assert.equal(stored.category, 'RENT');
    assert.equal(stored.evidenceSha256, sha256(lease.bytes));
    const journal = await db.firmJournal.findFirstOrThrow({ where: { id: stored.journalId! } });
    assert.deepEqual([journal.journalNumber, journal.sourceKind, journal.sourceKey, journal.postingPurpose, journal.status, journal.periodId, journal.currency],
      [`EXP-20261205-${expense.replaceAll('-', '').toUpperCase()}`, 'EXPENSE', expense, 'FIRM EXPENSE: RENT', 'REVIEW_REQUIRED', december, 'QAR']);
    const lines = await db.firmJournalLine.findMany({ where: { journalId: journal.id }, orderBy: { lineNumber: 'asc' } });
    assert.deepEqual(lines.map(l => [l.firmAccountId, l.description, l.debit.toFixed(2), l.credit.toFixed(2)]),
      [[rent, 'Corniche Towers: December office rent', '12500.00', '0.00'], [cash, 'Corniche Towers: December office rent', '0.00', '12500.00']]);
    // The generic journal commands refuse an expense journal.
    for (const generic of [() => submitFirmJournal(manager, journal.id), () => approveFirmJournal(actor(checker), journal.id), () => postFirmJournal(manager, journal.id)])
      await assert.rejects(generic(), refused('protected-state.denied', 'Use the firm expense workflow for this journal.'));

    // Review: a reviewer other than the preparer approves; a rejection needs its reason.
    await failure(await post(`finance/books/expenses/${expense}/review`, { approve: true }), 403, 'scope.denied');
    await failure(await post(`finance/books/expenses/${expense}/review`, { approve: 'yes' }), 400, 'request.invalid');
    await assert.rejects(reviewFirmExpense(actor(checker), expense, false, '  '), refused('expense.invalid', 'Explain why the expense is rejected.'));
    await assert.rejects(reviewFirmExpense(actor(checker), expense, true, 'x'.repeat(1001)), refused('expense.invalid', 'The review comment must be 1000 characters or fewer.'));
    await assert.rejects(postFirmExpense(manager, expense), refused('protected-state.denied', 'Only an approved expense can be posted.'));
    await reviewFirmExpense(actor(checker), expense, true, ' Matches the signed lease. ');
    await assert.rejects(reviewFirmExpense(actor(checker), expense, true, null), refused('protected-state.denied', 'Only a submitted expense can be approved.'));
    const approved = await db.firmExpense.findFirstOrThrow({ where: { id: expense } });
    assert.deepEqual([approved.status, approved.reviewedByUserId, approved.reviewComment], ['APPROVED', checker, 'Matches the signed lease.']);
    const approvedJournal = await db.firmJournal.findFirstOrThrow({ where: { id: journal.id } });
    assert.deepEqual([approvedJournal.status, approvedJournal.approvedByUserId], ['APPROVED', checker]);
    // A preparer who also reviews may not review their own expense.
    const own = await attempt({ category: 'OTHER', payee: 'Stationers', description: 'Audit binders', amount: '120' }, lease, dual);
    await submitFirmExpense(actor(dual), own);
    await assert.rejects(reviewFirmExpense(actor(dual), own, true, null), refused('scope.denied', 'The preparer cannot review their own expense.'));
    // Rejecting cancels the linked unposted journal.
    await reviewFirmExpense(actor(checker), own, false, 'Binders were bought on the client engagement.');
    const rejected = await db.firmExpense.findFirstOrThrow({ where: { id: own } });
    assert.equal(rejected.status, 'REJECTED');
    assert.equal((await db.firmJournal.findFirstOrThrow({ where: { id: rejected.journalId! } })).status, 'CANCELLED');
    await assert.rejects(submitFirmExpense(actor(dual), own), refused('protected-state.denied', 'Only an unlinked draft expense can be submitted.'));

    // Posting copies the approved journal into the firm ledger; a replay answers the same posting.
    await assert.rejects(postFirmExpense(actor(checker), expense), refused('scope.denied'));
    const postingId = await value(await post(`finance/books/expenses/${expense}/post`));
    assert.equal(await postFirmExpense(manager, expense), postingId);
    const posted = await db.firmExpense.findFirstOrThrow({ where: { id: expense } });
    assert.deepEqual([posted.status, posted.postingId], ['POSTED', postingId]);
    const postingLines = await db.firmPostingLine.findMany({ where: { postingId }, orderBy: { lineNumber: 'asc' } });
    assert.deepEqual(postingLines.map(l => [l.firmAccountId, l.debit.toFixed(2), l.credit.toFixed(2)]), [[rent, '12500.00', '0.00'], [cash, '0.00', '12500.00']]);
    assert.equal((await db.ledgerSourceLink.findFirstOrThrow({ where: { postingId } })).sourceKind, 'EXPENSE');

    // A closed period holds new expense journals until it is reopened.
    await closeFirmPeriod(actor(checker), december, 'December books closed for review');
    await assert.rejects(submitFirmExpense(manager, utilities), refused('gate.blocked', 'A closed period cannot receive an expense journal.'));
    assert.equal((await db.firmExpense.findFirstOrThrow({ where: { id: utilities } })).journalId, null);
    await reopenFirmPeriod(manager, december, 'Late utilities invoice');
    await submitFirmExpense(manager, utilities);
    await reviewFirmExpense(actor(checker), utilities, true, null);
    await postFirmExpense(manager, utilities);

    // The database keeps what was recorded and refuses to change a posted expense or to delete any.
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "FirmExpense" SET "amount" = 1 WHERE id = '${march}'`), /recorded source, amount, accounts/);
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "FirmExpense" SET "reviewComment" = 'edited' WHERE id = '${expense}'`), /Posted firm expenses are immutable/);
    await assert.rejects(db.$executeRawUnsafe(`DELETE FROM "FirmExpense" WHERE id = '${march}'`), /retained/);
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "FirmExpense" SET "status" = 'POSTED' WHERE id = '${march}'`), /FirmExpense_values_check/);

    // The workspace lists expenses newest first, without their bytes, and one exact expense on request.
    const listed = await ok(await get('finance/books'));
    assert.deepEqual(listed.expenses.map((e: { id: string; status: string }) => [e.id, e.status]),
      [[march, 'DRAFT'], [own, 'REJECTED'], [utilities, 'POSTED'], [expense, 'POSTED']]);
    assert.deepEqual(listed.expenses.find((e: { id: string }) => e.id === expense), {
      id: expense, expenseDate: '2026-12-05', category: 'RENT', payee: 'Corniche Towers', description: 'December office rent', amount: '12500.00',
      currency: 'QAR', evidenceFileName: 'december-lease-invoice.pdf', evidenceSha256: sha256(lease.bytes), status: 'POSTED',
      reviewComment: 'Matches the signed lease.', preparedByMe: true,
    });
    assert.equal(listed.expenses.find((e: { id: string }) => e.id === own).preparedByMe, false);
    assert.equal(listed.expenses.find((e: { id: string }) => e.id === utilities).amount, '845.50');
    const exact = await ok(await get(`finance/books?expenseId=${utilities}`));
    assert.deepEqual(exact.expenses.map((e: { id: string }) => e.id), [utilities]);
    assert.equal(JSON.stringify(listed).includes('evidenceContent'), false);

    // Another firm's ids read as not found.
    const elsewhere = { ...manager, firmId: otherFirm };
    await assert.rejects(submitFirmExpense(elsewhere, march), refused('scope.denied'));
    await assert.rejects(postFirmExpense(elsewhere, expense), refused('scope.denied'));

    // The source stores expenses and journal lines at the same precision. A legacy JS expense can exist at a
    // wider amount: retain its original draft and exact receipt, but do not offer an unpostable new draft or journal.
    const beyond = { ...fields, amount: '10000000000000.00', requestId: randomUUID() };
    const beyondHash = browserHash(fixtureUser, beyond, lease);
    const rejectedCreate = await postExpense(formFields(beyond, beyondHash), lease);
    const unpostableDraft = await db.firmExpense.findFirst({ where: { firmId, createRequestId: beyond.requestId } });
    const history = { ...beyond, requestId: randomUUID() };
    const historyHash = browserHash(fixtureUser, history, lease);
    const legacy = await db.firmExpense.create({ data: {
      id: randomUUID(), firmId, expenseDate: new Date(`${history.expenseDate}T00:00:00Z`), category: 'RENT', payee: history.payee,
      description: history.description, amount: history.amount, currency: 'QAR', expenseAccountId: rent, paymentAccountId: cash,
      evidenceFileName: lease.name, evidenceContentType: lease.type, evidenceContent: new Uint8Array(lease.bytes), evidenceSha256: sha256(lease.bytes),
      createRequestId: history.requestId, createRequestHash: historyHash, preparedByUserId: fixtureUser, createdAt: new Date(),
    } });
    assert.equal(await value(await postExpense(formFields(history, historyHash), lease)), legacy.id);
    const rejectedSubmit = await post(`finance/books/expenses/${legacy.id}/submit`);
    const snapshot = await db.firmExpense.findFirstOrThrow({ where: { id: legacy.id } });
    const retainedJournals = await db.firmJournal.count({ where: { firmId, sourceKind: 'EXPENSE', sourceKey: legacy.id } });
    const cap = { ...fields, amount: '9999999999999.99', requestId: randomUUID() };
    const largest = await value(await postExpense(formFields(cap, browserHash(fixtureUser, cap, lease)), lease));
    assert.equal(await value(await post(`finance/books/expenses/${largest}/submit`)), true);
    const largestJournal = await db.firmJournal.findFirstOrThrow({ where: { firmId, sourceKind: 'EXPENSE', sourceKey: largest } });
    const largestLines = await db.firmJournalLine.findMany({ where: { journalId: largestJournal.id }, orderBy: { lineNumber: 'asc' } });
    assert.deepEqual(largestLines.map(l => [l.debit.toFixed(2), l.credit.toFixed(2)]), [[cap.amount, '0.00'], ['0.00', cap.amount]]);
    assert.deepEqual([rejectedCreate.status, unpostableDraft?.amount.toFixed(2) ?? null, rejectedSubmit.status, retainedJournals],
      [400, null, 400, 0], `new: ${await rejectedCreate.clone().text()}; existing: ${await rejectedSubmit.clone().text()}`);
    const amountMessage = 'The expense amount must fit in the firm journal (at most 9,999,999,999,999.99).';
    await failure(rejectedCreate, 400, 'expense.invalid', amountMessage);
    await failure(rejectedSubmit, 400, 'expense.invalid', amountMessage);
    assert.deepEqual([snapshot.status, snapshot.journalId, snapshot.amount.toFixed(2), snapshot.evidenceSha256],
      ['DRAFT', null, history.amount, legacy.evidenceSha256]);
    assert.deepEqual(await ok(await get(`finance/books/expenses/receipts/${history.requestId}?requestHash=${historyHash}`)),
      { found: true, receipt: { expenseId: legacy.id, actorId: fixtureUser, requestId: history.requestId, requestHash: historyHash, status: 'DRAFT' } });
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

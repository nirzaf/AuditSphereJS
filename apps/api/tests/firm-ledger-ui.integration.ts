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

test('the firm ledger keeps accounts and periods, moves manual journals through review to immutable postings, reverses them, and closes and reopens periods', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_ledger').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-ledger-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, FinanceUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      approveFinanceProfile, createFinanceProfileDraft, approveFirmJournal, createFirmJournalDraft, firmFinanceWorkspace, postFirmJournal,
      reverseFirmPosting, closeFirmPeriod, submitFirmJournal, safeEvidenceFileName, validPeriodCode, uuidv7, readJournalForm,
    } = server;
    disconnect = () => db.$disconnect();

    // Finance managers hold PRACTICE_MANAGE and reviewers PRACTICE_POST, both firm-wide (D-P17); the session user is the manager.
    const firmId = randomUUID(), checker = randomUUID(), dual = randomUUID(), outsider = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Ledger firm' } });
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

    // Pure rules: period codes, evidence file names and time-ordered ids.
    assert.ok(validPeriodCode('2026-12') && validPeriodCode(' 2027-01 '));
    for (const code of ['2026-13', '2026-00', '26-01', '0000-01', '2026-1', '2026-01-01']) assert.equal(validPeriodCode(code), false, code);
    assert.equal(safeEvidenceFileName('C:\\scans\\opening.pdf'), 'opening.pdf');
    assert.equal(safeEvidenceFileName('../../etc/passwd'), 'passwd');
    const ids = Array.from({ length: 50 }, () => uuidv7());
    assert.deepEqual([...ids].sort(), ids);
    assert.ok(ids.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)));

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class LedgerModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, FinanceUiController], providers: [StaffSessionGuard] })(LedgerModule);
      return LedgerModule;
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
    const postForm = (path: string, journal: string | null, evidence?: { name: string; type: string; bytes: Buffer }) => {
      const form = new FormData();
      if (journal !== null) form.append('journal', journal);
      if (evidence) form.append('evidence', new Blob([new Uint8Array(evidence.bytes)], { type: evidence.type }), evidence.name);
      return fetch(`${origin}/api/ui/${path}`, { method: 'POST', body: form, headers: { cookie, ...xsrf } });
    };
    /** The journal form decoded outside HTTP: the upload rate budget (20 a minute) covers only the cases that need the wire. */
    const formOf = (json: string, evidence?: { name: string; type: string; bytes: Buffer }) => ({
      isMultipart: () => true,
      parts: async function* () {
        yield { type: 'field' as const, fieldname: 'journal', value: json };
        if (evidence) yield { type: 'file' as const, fieldname: 'evidence', filename: evidence.name, mimetype: evidence.type,
          file: Object.assign((async function* () { yield evidence.bytes; })(), { truncated: false }) };
      },
    });
    const draftDirect = async (json: string, evidence?: { name: string; type: string; bytes: Buffer }, userId = fixtureUser) =>
      createFirmJournalDraft(actor(userId), await readJournalForm(formOf(json, evidence)));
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

    // The workspace before any setup: a manager may set up and prepare, but not review or close.
    await assert.rejects(firmFinanceWorkspace(actor(outsider)), refused('scope.denied'));
    const empty = await ok(await get('finance'));
    assert.deepEqual({ periods: empty.periods, accounts: empty.accounts, journals: empty.journals, postings: empty.postings }, { periods: [], accounts: [], journals: [], postings: [] });
    assert.deepEqual([empty.canCreateSetup, empty.canCreateJournals, empty.canPostJournals, empty.canReopenPeriod], [true, true, true, true]);
    assert.deepEqual([empty.canClosePeriod, empty.canReviewJournals, empty.canReversePostings], [false, false, false]);
    assert.equal(empty.accessMode, 'OPERATIONAL');
    assert.equal(empty.accessReason, null);

    // Accounts: bounded, typed, idempotent by code; a different definition under the same code is a conflict.
    await failure(await post('finance/accounts', { code: 'X', name: 'Y', accountType: 'ASSET', normalSide: 'DEBIT' }, false), 403, 'csrf.invalid');
    await failure(await post('finance/accounts', { code: 5, name: 'Cash' }), 400, 'request.invalid');
    await failure(await post('finance/accounts', { code: ' ', name: 'Cash', accountType: 'ASSET', normalSide: 'DEBIT' }), 400, 'ledger.invalid', 'Account code is required and bounded.');
    await failure(await post('finance/accounts', { code: '1000', name: 'x'.repeat(201), accountType: 'ASSET', normalSide: 'DEBIT' }), 400, 'ledger.invalid', 'Account name is required and bounded.');
    await failure(await post('finance/accounts', { code: '1000', name: 'Cash', accountType: 'CASH', normalSide: 'DEBIT' }), 400, 'ledger.invalid', 'Account type is invalid.');
    await failure(await post('finance/accounts', { code: '1000', name: 'Cash', accountType: 'asset', normalSide: 'LEFT' }), 400, 'ledger.invalid', 'Normal side is invalid.');
    const cash = await value(await post('finance/accounts', { code: ' 1000 ', name: 'Cash at bank', accountType: 'asset', normalSide: 'debit' }));
    assert.equal(await value(await post('finance/accounts', { code: '1000', name: 'Cash at bank', accountType: 'ASSET', normalSide: 'DEBIT', postingAllowed: true })), cash);
    await failure(await post('finance/accounts', { code: '1000', name: 'Petty cash', accountType: 'ASSET', normalSide: 'DEBIT' }), 409, 'idempotency.conflict');
    const capital = await value(await post('finance/accounts', { code: '3000', name: 'Partner capital', accountType: 'EQUITY', normalSide: 'CREDIT' }));
    const drawings = await value(await post('finance/accounts', { code: '3100', name: 'Partner drawings', accountType: 'EQUITY', normalSide: 'DEBIT' }));
    const revenue = await value(await post('finance/accounts', { code: '4000', name: 'Audit fees', accountType: 'REVENUE', normalSide: 'CREDIT' }));
    const frozen = await value(await post('finance/accounts', { code: '1900', name: 'Suspense', accountType: 'ASSET', normalSide: 'DEBIT', postingAllowed: false }));

    // Periods: YYYY-MM, idempotent by code.
    await failure(await post('finance/periods', { periodCode: '2026-13' }), 400, 'ledger.invalid', 'Period code must be YYYY-MM.');
    const december = await value(await post('finance/periods', { periodCode: '2026-12' }));
    assert.equal(await value(await post('finance/periods', { periodCode: ' 2026-12 ' })), december);
    const january = await value(await post('finance/periods', { periodCode: '2027-01' }));

    const line = (firmAccountId: string, debit: string, credit: string, description = 'Opening position') => ({ firmAccountId, description, debit, credit });
    const journal = (overrides: Record<string, unknown> = {}) => JSON.stringify({
      periodId: december, journalNumber: 'JV-0001', sourceKey: 'opening-2026', postingPurpose: 'OPENING_BALANCE', currency: 'QAR',
      lines: [line(cash, '250000.50', '0'), line(capital, '0', '250000.5')], ...overrides,
    });
    const scan = { name: 'C:\\scans\\bank-confirmation.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF-1.7 bank confirmation 2026-12-31') };

    // A journal needs an approved finance profile in its currency.
    await failure(await postForm('finance/journals', journal(), scan), 400, 'gate.blocked', 'An approved finance profile in the journal currency is required.');
    const draft = await createFinanceProfileDraft(actor(fixtureUser), { functionalCurrency: 'QAR', profileKind: 'TEST' });
    await approveFinanceProfile(actor(checker), draft.id, { expectedRevision: 1, expectedDraftBasisSha256: draft.draftBasisSha256 });

    // The multipart form and its line amounts are read exactly as the source binds them.
    await failure(await post('finance/journals', { journal: journal() }), 400, 'request.invalid', 'Send the journal details and supporting document as a multipart form.');
    await failure(await postForm('finance/journals', '{"periodId":'), 400, 'request.invalid', 'The journal details are invalid.');
    await assert.rejects(draftDirect(journal({ periodId: 'not-a-guid' })), refused('request.invalid', 'The journal details are invalid.'));
    await assert.rejects(draftDirect('null'), refused('request.invalid', 'Journal details are required.'));
    await failure(await postForm('finance/journals', journal(), { ...scan, bytes: Buffer.alloc(0) }), 400, 'request.invalid', 'The supporting document must be between 1 byte and 5 MB.');
    await failure(await postForm('finance/journals', journal(), { ...scan, bytes: Buffer.alloc(5 * 1024 * 1024 + 1, 1) }), 400, 'request.invalid', 'The supporting document must be between 1 byte and 5 MB.');
    await assert.rejects(draftDirect(journal({ lines: [line(cash, '1', '0')] })), refused('request.invalid', 'A journal needs 2 to 200 reviewed lines.'));
    for (const amount of ['1e3', ' 1', '1,000', 'NaN', ''])
      await assert.rejects(draftDirect(journal({ lines: [line(cash, amount, '0'), line(capital, '0', '1')] })), refused('request.invalid', 'Enter each debit and credit as an exact decimal amount.'));
    await assert.rejects(draftDirect(journal({ lines: [null, line(capital, '0', '1')] })), refused('request.invalid', 'Enter each debit and credit as an exact decimal amount.'));

    // Ledger rules on the draft itself.
    await assert.rejects(draftDirect(journal()), refused('ledger.invalid', 'Attach the source document for opening balances and Partner drawings (up to 5 MB).'));
    await assert.rejects(draftDirect(journal({ postingPurpose: 'BONUS' })), refused('ledger.invalid', 'Manual journal purpose is invalid.'));
    await assert.rejects(draftDirect(journal({ postingPurpose: 'END_OF_SERVICE_ACCRUAL' })), refused('ledger.invalid',
      'An end-of-service accrual needs its calculation basis (method, inputs, date) and a reason.'));
    await assert.rejects(draftDirect(journal({ currency: 'QA' }), scan), refused('ledger.invalid', 'Currency must be a three-letter code.'));
    await assert.rejects(draftDirect(journal({ lines: [line(cash, '1.0000001', '0'), line(capital, '0', '1.0000001')] }), scan), refused('ledger.invalid',
      'Journal lines must have one exact non-zero debit or credit value.'));
    await assert.rejects(draftDirect(journal({ lines: [line(cash, '10000000000000', '0'), line(capital, '0', '10000000000000')] }), scan), refused('ledger.invalid',
      'Journal lines must have one exact non-zero debit or credit value.'));
    await assert.rejects(draftDirect(journal({ lines: [line(cash, '5', '5'), line(capital, '0', '5')] }), scan), refused('ledger.invalid'));
    await assert.rejects(draftDirect(journal({ currency: 'USD' }), scan), refused('gate.blocked', 'An approved finance profile in the journal currency is required.'));
    await failure(await postForm('finance/journals', journal({ periodId: randomUUID() }), scan), 403, 'scope.denied');
    await assert.rejects(draftDirect(journal({ lines: [line(frozen, '1', '0'), line(capital, '0', '1')] }), scan), refused('gate.blocked',
      'A journal uses an account that is not open for posting.'));
    await assert.rejects(draftDirect(journal({ lines: [line(randomUUID(), '1', '0'), line(capital, '0', '1')] }), scan), refused('scope.denied',
      'A journal account is outside the firm scope.'));
    await assert.rejects(draftDirect(journal({ journalNumber: 'JV-D1', sourceKey: 'drawing-1', postingPurpose: 'PARTNER_DRAWING',
      lines: [line(revenue, '100', '0'), line(cash, '0', '100')] }), scan), refused('ledger.drawing-accounts-invalid'));

    // The opening balance with its bank confirmation; a replay returns it, a different replay or a reused number does not.
    const opening = await value(await postForm('finance/journals', journal(), scan));
    assert.equal(await value(await postForm('finance/journals', journal({ lines: [line(capital, '0', '250000.500000'), line(cash, '250000.5', '0')] }), scan)), opening);
    await assert.rejects(draftDirect(journal({ lines: [line(cash, '250000.5', '0'), line(capital, '0', '250000.5', 'Changed')] }), scan), refused('idempotency.conflict'));
    await assert.rejects(draftDirect(journal(), { ...scan, bytes: Buffer.from('%PDF-1.7 a different scan') }), refused('idempotency.conflict'));
    await assert.rejects(draftDirect(journal({ sourceKey: 'opening-again' }), scan), refused('ledger.duplicate', 'Journal or source identity is already used.'));

    // The retained supporting document comes back byte for byte with its hash; a journal without one has none to give.
    await failure(await post(`finance/journals/${opening}/evidence`, undefined, false), 403, 'csrf.invalid');
    const evidence = await post(`finance/journals/${opening}/evidence`);
    assert.equal(evidence.status, 200);
    assert.equal(evidence.headers.get('content-type'), 'application/octet-stream');
    assert.equal(evidence.headers.get('x-firm-journal-evidence-sha256'), sha256(scan.bytes));
    assert.equal(evidence.headers.get('x-content-type-options'), 'nosniff');
    assert.match(evidence.headers.get('content-disposition') ?? '', /^attachment; filename="bank-confirmation\.pdf"/);
    assert.deepEqual(Buffer.from(await evidence.arrayBuffer()), scan.bytes);
    assert.equal((await post('finance/journals/not-a-guid/evidence')).status, 404);
    assert.equal((await post('finance/journals/not-a-guid/submit')).status, 404);

    // Review: the manager submits; approval needs confirmation and a reviewer other than the preparer.
    assert.equal(await value(await post(`finance/journals/${opening}/submit`)), true);
    assert.equal(await value(await post(`finance/journals/${opening}/submit`)), true);
    await failure(await post(`finance/journals/${opening}/review`, { confirmed: false }), 400, 'ledger.review-unconfirmed', 'Confirm the journal review before approval.');
    await failure(await post(`finance/journals/${opening}/review`, { confirmed: true }), 403, 'scope.denied');
    await failure(await post(`finance/journals/${opening}/post`, { confirmed: true }), 400, 'protected-state.denied', 'Only an approved journal can be posted.');
    await approveFirmJournal(actor(checker), opening);
    await approveFirmJournal(actor(checker), opening);
    await failure(await post(`finance/journals/${opening}/post`, { confirmed: false }), 400, 'ledger.post-unconfirmed', 'Confirm the journal posting before continuing.');
    const posting = await value(await post(`finance/journals/${opening}/post`, { confirmed: true }));
    assert.equal(await value(await post(`finance/journals/${opening}/post`, { confirmed: true })), posting);
    await failure(await post(`finance/journals/${opening}/submit`), 400, 'protected-state.denied');

    // A preparer who also reviews cannot approve their own journal; an unbalanced journal never reaches review.
    // A journal a dual-role user prepares, through the same form decoding.
    const own = await draftDirect(journal({ journalNumber: 'JV-0002', sourceKey: 'capital-1', postingPurpose: 'CAPITAL',
      lines: [line(cash, '1000', '0', 'Capital paid in'), line(capital, '0', '1000', 'Capital paid in')] }), undefined, dual);
    await submitFirmJournal(actor(dual), own);
    await assert.rejects(approveFirmJournal(actor(dual), own), refused('protected-state.denied', 'Journal preparers cannot approve their own journal.'));
    const unbalanced = await value(await postForm('finance/journals', journal({ journalNumber: 'JV-0003', sourceKey: 'revenue-dec', postingPurpose: 'MONTHLY_REVENUE',
      lines: [line(cash, '100', '0'), line(revenue, '0', '99.99')] })));
    await failure(await post(`finance/journals/${unbalanced}/submit`), 400, 'ledger.unbalanced', 'Debit and credit totals must balance exactly.');

    // Posted rows are immutable and every posting balances, whatever writes to the database.
    await assert.rejects(db.firmJournal.update({ where: { id: opening }, data: { journalNumber: 'JV-9999' } }));
    await assert.rejects(db.firmJournalLine.updateMany({ where: { journalId: opening }, data: { description: 'Edited' } }));
    await assert.rejects(db.firmPosting.update({ where: { id: posting }, data: { currency: 'USD' } }));
    await assert.rejects(db.firmPostingLine.deleteMany({ where: { postingId: posting } }));
    await assert.rejects(db.ledgerSourceLink.deleteMany({ where: { postingId: posting } }));
    await assert.rejects(db.$transaction(async tx => {
      const id = randomUUID();
      await tx.firmPosting.create({ data: { id, firmId, periodId: december, journalId: own, currency: 'QAR', postedByUserId: dual, postedAt: new Date() } });
      await tx.firmPostingLine.create({ data: { id: randomUUID(), firmId, postingId: id, firmAccountId: cash, lineNumber: 1, debit: '5', credit: '0' } });
    }));
    await assert.rejects(db.firmJournal.update({ where: { id: unbalanced }, data: { createdByUserId: checker } }));
    await assert.rejects(db.firmJournal.update({ where: { id: unbalanced }, data: { firmId: otherFirm } }));

    // Reversal: a reviewer mirrors the posting into an open period, once.
    await failure(await post(`finance/postings/${posting}/reverse`, { periodId: january, reason: 'Wrong bank' }), 403, 'scope.denied');
    await assert.rejects(reverseFirmPosting(actor(checker), posting, january, ' '), refused('ledger.invalid', 'A reversal reason is required.'));
    const reversal = await reverseFirmPosting(actor(checker), posting, january, 'Opening balance keyed against the wrong bank account');
    assert.equal(await reverseFirmPosting(actor(checker), posting, january, 'Again'), reversal);
    const mirrored = await db.firmPostingLine.findMany({ where: { postingId: reversal }, orderBy: { lineNumber: 'asc' } });
    assert.deepEqual(mirrored.map(l => [l.firmAccountId, l.debit.toFixed(6), l.credit.toFixed(6)]), [[cash, '0.000000', '250000.500000'], [capital, '250000.500000', '0.000000']]);

    // Close: a reviewer closes once every journal is posted or cancelled; the manager reopens with a reason.
    await assert.rejects(closeFirmPeriod(actor(checker), december, 'Month end'), refused('gate.blocked', 'All journals must be posted or cancelled before period close.'));
    await failure(await post(`finance/periods/${january}/close`, { reason: 'Month end' }), 403, 'scope.denied');
    await assert.rejects(closeFirmPeriod(actor(checker), january, ''), refused('ledger.invalid', 'A close reason is required.'));
    await closeFirmPeriod(actor(checker), january, 'January closed after review');
    await closeFirmPeriod(actor(checker), january, 'Replay');
    await failure(await postForm('finance/journals', journal({ periodId: january, journalNumber: 'JV-0101', sourceKey: 'jan-1' }), scan), 400, 'gate.blocked',
      'A closed period cannot receive a journal draft.');
    await assert.rejects(reverseFirmPosting(actor(checker), posting, january, 'Late'), refused('gate.blocked', 'A reversal requires an open period.'));
    await failure(await post(`finance/periods/${january}/reopen`, { reason: ' ' }), 400, 'ledger.invalid', 'A reopen reason is required.');
    assert.equal(await value(await post(`finance/periods/${january}/reopen`, { reason: 'Late supplier invoice' })), true);
    assert.equal(await value(await post(`finance/periods/${january}/reopen`, { reason: 'Replay' })), true);
    assert.deepEqual((await db.periodCloseDecision.findMany({ where: { periodId: january }, orderBy: { decidedAt: 'asc' } })).map(d => [d.decisionKind, d.reason]),
      [['CLOSE', 'January closed after review'], ['REOPEN', 'Late supplier invoice']]);

    // The workspace shows all of it, newest first, with exact amounts and the actions each user holds.
    const view = await ok(await get('finance'));
    assert.deepEqual(view.periods.map((p: { periodCode: string; status: string; revision: number; closedAt: string | null }) => [p.periodCode, p.status, p.revision, p.closedAt]),
      [['2027-01', 'OPEN', 3, null], ['2026-12', 'OPEN', 1, null]]);
    assert.deepEqual(view.accounts.map((a: { code: string; accountType: string; normalSide: string; postingAllowed: boolean }) => [a.code, a.accountType, a.normalSide, a.postingAllowed]),
      [['1000', 'ASSET', 'DEBIT', true], ['1900', 'ASSET', 'DEBIT', false], ['3000', 'EQUITY', 'CREDIT', true], ['3100', 'EQUITY', 'DEBIT', true], ['4000', 'REVENUE', 'CREDIT', true]]);
    assert.ok(drawings);
    assert.deepEqual(view.postings.map((p: { id: string; reversalOfPostingId: string | null }) => [p.id, p.reversalOfPostingId]), [[reversal, posting], [posting, null]]);
    const shown = view.journals.find((j: { id: string }) => j.id === opening);
    assert.equal(shown.status, 'POSTED');
    assert.equal(shown.periodCode, '2026-12');
    assert.equal(shown.sourceRevision, 1);
    assert.equal(shown.approvedByUserId, checker);
    assert.equal(shown.supportingEvidenceFileName, 'bank-confirmation.pdf');
    assert.equal(shown.supportingEvidenceSha256, sha256(scan.bytes));
    assert.deepEqual(shown.lines.map((l: { accountCode: string; debit: string; credit: string }) => [l.accountCode, l.debit, l.credit]),
      [['1000', '250000.500000', '0.000000'], ['3000', '0.000000', '250000.500000']]);
    const reversed = view.journals.find((j: { sourceKind: string }) => j.sourceKind === 'REVERSAL');
    assert.equal(reversed.journalNumber, `REV-${posting.replaceAll('-', '')}`);
    assert.equal(reversed.lines[0].description, 'Opening balance keyed against the wrong bank account');
    const reviewerView = await firmFinanceWorkspace(actor(checker));
    assert.deepEqual([reviewerView.canClosePeriod, reviewerView.canReviewJournals, reviewerView.canReversePostings, reviewerView.canCreateJournals], [true, true, true, false]);

    // Another firm's ids read as not found.
    const elsewhere = { ...actor(fixtureUser), firmId: otherFirm };
    await assert.rejects(postFirmJournal(elsewhere, opening), refused('scope.denied'));
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

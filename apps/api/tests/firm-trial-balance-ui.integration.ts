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

test('[AC-42] the firm trial balance reads opening, movement and closing balances, operating P&L, a monthly series and paged activity from one snapshot, and exports it as CSV', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_firm_tb').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-firm-tb-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, FinanceUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      approveFinanceProfile, createFinanceProfileDraft, approveFirmJournal, postFirmJournal, submitFirmJournal, createFirmJournalDraft,
      createFirmAccount, createFirmPeriod, reverseFirmPosting, readJournalForm, firmBooksTrialBalance, exportFirmBooksTrialBalance,
    } = server;
    disconnect = () => db.$disconnect();

    // Finance managers hold PRACTICE_MANAGE and reviewers PRACTICE_POST, both firm-wide (D-P17); a firm-wide APPROVER is the source Partner (D-P14).
    const firmId = randomUUID(), checker = randomUUID(), partner = randomUUID(), outsider = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Trial balance firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'pat@example.test', displayName: 'Pat Manager', role: 'BILLING' } });
    await db.user.create({ data: { id: checker, email: 'rana@example.test', displayName: 'Rana Reviewer', role: 'BILLING' } });
    await db.user.create({ data: { id: partner, email: 'pia@example.test', displayName: 'Pia Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: outsider, email: 'olu@example.test', displayName: 'Olu Reader', role: 'BILLING' } });
    const grant = (userId: string, capability: string, reason: string, clientId?: string) =>
      db.roleGrant.create({ data: { userId, capability, firmId, grantedBy: fixtureUser, reason, ...(clientId ? { clientId } : {}) } as never });
    await grant(fixtureUser, 'PRACTICE_READ', 'session firm');
    await grant(fixtureUser, 'PRACTICE_MANAGE', 'finance manager');
    await grant(checker, 'PRACTICE_POST', 'finance reviewer');
    await grant(partner, 'PRACTICE_READ', 'firm partner');
    await grant(outsider, 'PRACTICE_READ', 'reader only');
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class TrialBalanceModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, FinanceUiController], providers: [StaffSessionGuard] })(TrialBalanceModule);
      return TrialBalanceModule;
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

    // Setup: the chart, four periods and an approved QAR finance profile.
    const manager = actor(fixtureUser);
    const account = (code: string, name: string, accountType: string, normalSide: string) =>
      createFirmAccount(manager, { code, name, accountType, normalSide, postingAllowed: true });
    const cash = await account('1000', 'Cash at bank', 'ASSET', 'DEBIT');
    const payable = await account('2000', 'Accounts payable', 'LIABILITY', 'CREDIT');
    const capital = await account('3000', 'Partner capital', 'EQUITY', 'CREDIT');
    const fees = await account('4000', '=Audit fees', 'REVENUE', 'CREDIT');
    const rent = await account('6100', 'Office rent', 'EXPENSE', 'DEBIT');
    await account('6200', 'Unused travel', 'EXPENSE', 'DEBIT');
    const profile = await createFinanceProfileDraft(manager, { functionalCurrency: 'QAR', profileKind: 'TEST' });
    await approveFinanceProfile(actor(checker), profile.id, { expectedRevision: 1, expectedDraftBasisSha256: profile.draftBasisSha256 });
    const priorDecember = await createFirmPeriod(manager, '2025-12');
    const october = await createFirmPeriod(manager, '2026-10');
    const november = await createFirmPeriod(manager, '2026-11');
    const december = await createFirmPeriod(manager, '2026-12');

    // An empty range still names the approved functional currency.
    const empty = await firmBooksTrialBalance(manager, '2026-11', '2026-12');
    assert.deepEqual([empty.rows, empty.currency, empty.balanced, empty.totalActivityCount, empty.monthlyProfitLoss.length], [[], 'QAR', true, 0, 2]);

    let sequence = 0;
    const scan = Buffer.from('%PDF-1.7 capital confirmation');
    // Journals are decoded from the multipart form outside HTTP, as the firm ledger test does, to keep the upload budget.
    const formOf = (json: string, withEvidence: boolean) => ({
      isMultipart: () => true,
      parts: async function* () {
        yield { type: 'field' as const, fieldname: 'journal', value: json };
        if (withEvidence) yield { type: 'file' as const, fieldname: 'evidence', filename: 'capital-confirmation.pdf', mimetype: 'application/pdf',
          file: Object.assign((async function* () { yield scan; })(), { truncated: false }) };
      },
    });
    const posted = async (periodId: string, postingPurpose: string, lines: [string, string, string, string][], withEvidence = false, retainedAt?: string) => {
      sequence += 1;
      const json = JSON.stringify({ periodId, journalNumber: `JV-${String(sequence).padStart(4, '0')}`, sourceKey: `tb-${sequence}`, postingPurpose, currency: 'QAR',
        lines: lines.map(([firmAccountId, debit, credit, description]) => ({ firmAccountId, debit, credit, description })) });
      const journal = await createFirmJournalDraft(manager, await readJournalForm(formOf(json, withEvidence)));
      await submitFirmJournal(manager, journal);
      await approveFirmJournal(actor(checker), journal);
      if (retainedAt) {
        // Model a pre-existing source posting whose clock was finer than JavaScript Date.
        // Insert it once; don't rewrite immutable history or disable the balance constraint.
        const id = randomUUID();
        await db.$transaction(async tx => {
          const { sourceKind, sourceKey, sourceRevision } = await tx.firmJournal.findUniqueOrThrow({ where: { id: journal } });
          const reviewed = await tx.firmJournalLine.findMany({ where: { firmId, journalId: journal } });
          await tx.$executeRaw`INSERT INTO "FirmPosting" ("id", "firmId", "periodId", "journalId", "currency", "postedByUserId", "postedAt")
            VALUES (${id}::uuid, ${firmId}::uuid, ${periodId}::uuid, ${journal}::uuid, 'QAR', ${fixtureUser}::uuid, ${retainedAt}::timestamptz)`;
          await tx.firmPostingLine.createMany({ data: reviewed.map(l => ({
            id: randomUUID(), firmId, postingId: id, firmAccountId: l.firmAccountId, lineNumber: l.lineNumber, debit: l.debit, credit: l.credit,
          })) });
          const createdAt = new Date(retainedAt);
          const requestKey = `${sourceKind}:${sourceKey}:${sourceRevision}:${postingPurpose}`;
          await tx.ledgerSourceLink.create({ data: { id: randomUUID(), firmId, postingId: id, sourceKind, sourceKey, sourceRevision, postingPurpose, createdAt } });
          await tx.ledgerPostingReceipt.create({ data: { id: randomUUID(), firmId, postingId: id, requestKey, requestDigest: sha256(Buffer.from(requestKey)), createdAt } });
          await tx.firmJournal.update({ where: { id: journal, status: 'APPROVED' }, data: { status: 'POSTED', postedAt: createdAt } });
        });
        return id;
      }
      return postFirmJournal(manager, journal);
    };
    await posted(priorDecember, 'MONTHLY_REVENUE', [[cash, '1000', '0', 'December 2025 fees'], [fees, '0', '1000', 'December 2025 fees']]);
    await posted(october, 'OPENING_BALANCE', [[cash, '50000', '0', 'Capital introduced'], [capital, '0', '50000', 'Capital introduced']], true);
    await posted(october, 'MANUAL', [[rent, '300', '0', 'October rent'], [cash, '0', '300', 'October rent']]);
    await posted(november, 'MONTHLY_REVENUE', [[cash, '8000', '0', 'Collected fees'], [fees, '0', '8000', '=SUM(A1) November fees']]);
    await posted(december, 'MANUAL', [[rent, '2500', '0', 'December rent "main office"'], [payable, '0', '2500', 'December rent']]);
    const yearEnd = await posted(december, 'YEAR_END_CLOSE', [[fees, '8000', '0', 'Close fees'], [capital, '0', '8000', 'Close fees']]);

    // Validation, binding and access.
    await failure(await get('finance/books/trial-balance?from=2026-13&to=2026-12'), 400, 'ledger.invalid', 'Choose a valid YYYY-MM period range and activity page.');
    await failure(await get('finance/books/trial-balance?from=2026-12&to=2026-11'), 400, 'ledger.invalid');
    await failure(await get('finance/books/trial-balance?from=0000-01&to=2026-11'), 400, 'ledger.invalid');
    await failure(await get('finance/books/trial-balance?from=2026-11&to=2026-12&activityPage=0'), 400, 'ledger.invalid');
    await failure(await get('finance/books/trial-balance?from=2026-11&to=2026-12&activityPage=two'), 400, 'request.invalid');
    await failure(await get('finance/books/trial-balance?from=2026-11'), 400, 'request.invalid');
    await failure(await get('finance/books/trial-balance?from=2026-11&to=2026-12&activityPage=2'), 409, 'generation.stale',
      'Reload the first report page before continuing or exporting it.');
    await assert.rejects(firmBooksTrialBalance(actor(outsider), '2026-11', '2026-12'), refused('scope.denied', 'Access denied.'));
    await assert.rejects(firmBooksTrialBalance({ ...manager, firmId: otherFirm }, '2026-11', '2026-12'), refused('scope.denied'));

    // Opening balances come from earlier periods, movement from the range, and closing nets the two.
    const report = await ok(await get('finance/books/trial-balance?from=%202026-11%20&to=2026-12'));
    const row = (code: string) => report.rows.find((r: { code: string }) => r.code === code);
    assert.deepEqual(report.rows.map((r: { code: string }) => r.code), ['1000', '2000', '3000', '4000', '6100']);
    assert.deepEqual(row('1000'), { accountId: cash, code: '1000', name: 'Cash at bank', accountType: 'ASSET', openingDebit: '50700.000000', openingCredit: '0.000000',
      movementDebit: '8000.000000', movementCredit: '0.000000', closingDebit: '58700.000000', closingCredit: '0.000000' });
    assert.deepEqual([row('4000').openingCredit, row('4000').movementDebit, row('4000').movementCredit, row('4000').closingCredit], ['1000.000000', '8000.000000', '8000.000000', '1000.000000']);
    assert.deepEqual([row('3000').closingCredit, row('6100').openingDebit, row('6100').closingDebit, row('2000').closingCredit], ['58000.000000', '300.000000', '2800.000000', '2500.000000']);
    assert.deepEqual({ ...report, rows: undefined, profitLossActivity: undefined, monthlyProfitLoss: undefined, reportIdentity: undefined }, {
      fromPeriod: '2026-11', toPeriod: '2026-12', rows: undefined, totalDebit: '61500.000000', totalCredit: '61500.000000', balanced: true,
      revenue: '8000.000000', expenses: '2500.000000', profit: '5500.000000', cumulativeProfit: '-1800.000000', assets: '58700.000000',
      liabilities: '2500.000000', equity: '58000.000000', positionReconciles: true, currency: 'QAR', activityPage: 1, activityPageSize: 100,
      totalActivityCount: 2, hasMoreActivity: false, profitLossActivity: undefined, monthlyProfitLoss: undefined, reportIdentity: undefined,
    });
    // The series runs over stored periods in the range, with a prior-year comparative only where that month is a stored period.
    assert.deepEqual(report.monthlyProfitLoss, [
      { periodCode: '2026-11', revenue: '8000.000000', expenses: '0.000000', profit: '8000.000000', priorYearRevenue: null, priorYearExpenses: null, priorYearProfit: null },
      { periodCode: '2026-12', revenue: '0.000000', expenses: '2500.000000', profit: '-2500.000000', priorYearRevenue: '1000.000000', priorYearExpenses: '0.000000', priorYearProfit: '1000.000000' },
    ]);
    // Activity: revenue and expense lines in the range, without the year-end close, described by their own journal line.
    assert.deepEqual(report.profitLossActivity.map((a: Record<string, string>) => [a.periodCode, a.journalNumber, a.postingPurpose, a.accountCode, a.description, a.revenueActivity, a.expenseActivity]), [
      ['2026-11', 'JV-0004', 'MONTHLY_REVENUE', '4000', '=SUM(A1) November fees', '8000.000000', '0.000000'],
      ['2026-12', 'JV-0005', 'MANUAL', '6100', 'December rent "main office"', '0.000000', '2500.000000'],
    ]);
    assert.match(report.reportIdentity, /^[0-9a-f]{64}$/);
    assert.match(report.profitLossActivity[0].postedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    // Later pages carry the first page's identity, which does not depend on the page.
    const second = await ok(await get(`finance/books/trial-balance?from=2026-11&to=2026-12&activityPage=2&reportIdentity=${report.reportIdentity}`));
    assert.deepEqual([second.activityPage, second.profitLossActivity, second.hasMoreActivity, second.reportIdentity, second.totalActivityCount], [2, [], false, report.reportIdentity, 2]);
    await failure(await get(`finance/books/trial-balance?from=2026-11&to=2026-12&activityPage=2&reportIdentity=${'0'.repeat(64)}`), 409, 'generation.stale',
      'The firm-books report changed. Reload the first page before continuing or exporting it.');
    // A reviewer and a firm-wide Partner read the same report.
    assert.equal((await firmBooksTrialBalance(actor(checker), '2026-11', '2026-12')).reportIdentity, report.reportIdentity);
    assert.equal((await firmBooksTrialBalance(actor(partner), '2026-11', '2026-12')).reportIdentity, report.reportIdentity);

    // The export: the whole report as formula-safe CSV for the identity the first page returned.
    await failure(await post('finance/books/trial-balance/export', { fromPeriod: '2026-11', toPeriod: '2026-12' }), 409, 'generation.stale');
    await failure(await post('finance/books/trial-balance/export', { fromPeriod: '2026-11', toPeriod: 7, reportIdentity: report.reportIdentity }), 400, 'request.invalid');
    await failure(await post('finance/books/trial-balance/export', { fromPeriod: '2026-11', toPeriod: '2026-12', reportIdentity: report.reportIdentity }, false), 403, 'csrf.invalid');
    const exported = await post('finance/books/trial-balance/export', { fromPeriod: '2026-11', toPeriod: '2026-12', reportIdentity: report.reportIdentity });
    assert.equal(exported.status, 200, await exported.clone().text());
    assert.equal(exported.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="firm-trial-balance-2026-11-2026-12.csv"');
    assert.deepEqual(['from', 'to', 'currency', 'identity'].map(name => exported.headers.get(`x-firm-trial-balance-${name}`)), ['2026-11', '2026-12', 'QAR', report.reportIdentity]);
    assert.equal(exported.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(exported.headers.get('cache-control'), 'no-store');
    const csv = (await exported.text()).split('\r\n');
    assert.equal(csv[0], 'record_type,from_period,to_period,currency,account_code,account_name,opening_debit,opening_credit,movement_debit,movement_credit,closing_debit,closing_credit,period,posted_at,journal_number,posting_purpose,description,revenue_activity,expense_activity,profit');
    const quoted = (...cells: string[]) => cells.map(cell => `"${cell}"`).join(',');
    const blank = (count: number) => Array<string>(count).fill('');
    assert.equal(csv[1], quoted('PROFIT_LOSS_SUMMARY', '2026-11', '2026-12', 'QAR', ...blank(13), '8000.000000', '2500.000000', '5500.000000'));
    assert.equal(csv[2], quoted('PROFIT_LOSS_MONTH', '2026-11', '2026-12', 'QAR', ...blank(8), '2026-11', ...blank(4), '8000.000000', '0.000000', '8000.000000'));
    assert.equal(csv[6], quoted('TRIAL_BALANCE', '2026-11', '2026-12', 'QAR', '3000', 'Partner capital', '0.000000', '50000.000000', '0.000000', '8000.000000', '0.000000', '58000.000000', ...blank(8)));
    assert.equal(csv[7], quoted('TRIAL_BALANCE', '2026-11', '2026-12', 'QAR', '4000', "'=Audit fees", '0.000000', '1000.000000', '8000.000000', '8000.000000', '0.000000', '1000.000000', ...blank(8)));
    assert.equal(csv[9], quoted('PROFIT_LOSS_ACTIVITY', '2026-11', '2026-12', 'QAR', '4000', "'=Audit fees", ...blank(6), '2026-11', report.profitLossActivity[0].postedAt,
      'JV-0004', 'MONTHLY_REVENUE', "'=SUM(A1) November fees", '8000.000000', '0.000000', ''));
    assert.equal(csv[10], quoted('PROFIT_LOSS_ACTIVITY', '2026-11', '2026-12', 'QAR', '6100', 'Office rent', ...blank(6), '2026-12', report.profitLossActivity[1].postedAt,
      'JV-0005', 'MANUAL', 'December rent ""main office""', '0.000000', '2500.000000', ''));
    assert.deepEqual([csv.length, csv.at(-1)], [12, '']);

    // Reversing the year-end close changes the snapshot, and its reversal is not operating activity either.
    await reverseFirmPosting(actor(checker), yearEnd, december, 'Year-end close entered a month early');
    await failure(await post('finance/books/trial-balance/export', { fromPeriod: '2026-11', toPeriod: '2026-12', reportIdentity: report.reportIdentity }), 409, 'generation.stale',
      'The firm-books report changed. Reload the first page before continuing or exporting it.');
    const reversed = await firmBooksTrialBalance(manager, '2026-11', '2026-12');
    assert.notEqual(reversed.reportIdentity, report.reportIdentity);
    assert.deepEqual([reversed.revenue, reversed.expenses, reversed.totalActivityCount, reversed.rows.find(r => r.code === '4000')!.closingCredit, reversed.cumulativeProfit, reversed.positionReconciles],
      ['8000.000000', '2500.000000', 2, '9000.000000', '6200.000000', true]);

    // The monthly series is limited to 1200 months of stored periods; a wide request over a short stored span is fine.
    assert.equal((await firmBooksTrialBalance(manager, '1900-01', '2026-12')).monthlyProfitLoss.length, 13);
    await createFirmPeriod(manager, '1926-12');
    await assert.rejects(firmBooksTrialBalance(manager, '1926-01', '2026-12'), refused('finance.report-limit',
      'The monthly report exceeds 1200 months. Choose a narrower period range.'));
    assert.equal((await firmBooksTrialBalance(manager, '1926-12', '2026-11')).monthlyProfitLoss.length, 1200);
    await assert.rejects(exportFirmBooksTrialBalance(manager, '2026-11', '2026-12', null), refused('generation.stale'));

    const precisionPeriod = await createFirmPeriod(manager, '2027-01');
    await posted(precisionPeriod, 'MANUAL', [
      [cash, '99', '0', 'Baseline control'],
      ...Array.from({ length: 99 }, (): [string, string, string, string] => [fees, '0', '1', 'Baseline activity']),
    ], false, '2027-01-08T07:00:00.000000Z');
    // Insert the later instant first, so the journal number tie-breaker disagrees with chronological order.
    const later = await posted(precisionPeriod, 'MANUAL', [[cash, '2', '0', 'Later cash'], [fees, '0', '2', 'Later activity']],
      false, '2027-01-08T07:00:00.123900Z');
    const earlier = await posted(precisionPeriod, 'MANUAL', [[cash, '3', '0', 'Earlier cash'], [fees, '0', '3', 'Earlier activity']],
      false, '2027-01-08T07:00:00.123100Z');
    const range = 'finance/books/trial-balance?from=2027-01&to=2027-01';
    const first = await ok(await get(range));
    const continuation = await ok(await get(`${range}&activityPage=2&reportIdentity=${first.reportIdentity}`));
    assert.deepEqual([first.totalActivityCount, first.hasMoreActivity, first.profitLossActivity.length,
      first.profitLossActivity.at(-1)?.postingId, continuation.profitLossActivity.map((x: { postingId: string }) => x.postingId),
      continuation.hasMoreActivity, continuation.reportIdentity, first.revenue, first.balanced],
    [101, true, 100, earlier, [later], false, first.reportIdentity, '104.000000', true]);
    const chronologicalCsv = await post('finance/books/trial-balance/export',
      { fromPeriod: '2027-01', toPeriod: '2027-01', reportIdentity: first.reportIdentity });
    assert.equal(chronologicalCsv.status, 200, await chronologicalCsv.clone().text());
    const tail = (await chronologicalCsv.text()).split('\r\n').filter(l => l.startsWith('"PROFIT_LOSS_ACTIVITY"')).slice(-2);
    assert.match(tail[0]!, /"Earlier activity"/);
    assert.match(tail[1]!, /"Later activity"/);

    // Each booked line fits numeric(19,6); the report total takes more than 20 significant digits.
    // Two approved, balanced journals leave a tiny exact profit rather than losing it in intermediate sums.
    const largePeriod = await createFirmPeriod(manager, '2027-02');
    const revenueLines = Array.from({ length: 12 }, (): [string, string, string, string][] => [
      [cash, '9000000000000.000001', '0', 'Large synthetic receipt'], [fees, '0', '9000000000000.000001', 'Large synthetic revenue'],
    ]).flat();
    const expenseLines = Array.from({ length: 12 }, (): [string, string, string, string][] => [
      [rent, '9000000000000.000000', '0', 'Large synthetic expense'], [payable, '0', '9000000000000.000000', 'Large synthetic payable'],
    ]).flat();
    const revenuePosting = await posted(largePeriod, 'MANUAL', revenueLines);
    const expensePosting = await posted(largePeriod, 'MANUAL', expenseLines);
    const [storedExact] = await db.$queryRaw<{ revenue: string; expenses: string; profit: string }[]>`
      SELECT SUM("credit") FILTER (WHERE "firmAccountId" = ${fees}::uuid)::text AS revenue,
        SUM("debit") FILTER (WHERE "firmAccountId" = ${rent}::uuid)::text AS expenses,
        (SUM("credit") FILTER (WHERE "firmAccountId" = ${fees}::uuid) - SUM("debit") FILTER (WHERE "firmAccountId" = ${rent}::uuid))::text AS profit
      FROM "FirmPostingLine" WHERE "firmId" = ${firmId}::uuid AND "postingId" IN (${revenuePosting}::uuid, ${expensePosting}::uuid)`;
    const expected = ['108000000000000.000012', '108000000000000.000000', '0.000012'];
    assert.deepEqual([storedExact?.revenue, storedExact?.expenses, storedExact?.profit], expected);
    const large = await ok(await get('finance/books/trial-balance?from=2027-02&to=2027-02'));
    const largeCsv = await post('finance/books/trial-balance/export',
      { fromPeriod: '2027-02', toPeriod: '2027-02', reportIdentity: large.reportIdentity });
    assert.equal(largeCsv.status, 200, await largeCsv.clone().text());
    const reportRows = (await largeCsv.text()).split('\r\n');
    assert.deepEqual([large.revenue, large.expenses, large.profit], expected);
    assert.deepEqual(large.monthlyProfitLoss.map((m: { revenue: string; expenses: string; profit: string }) => [m.revenue, m.expenses, m.profit]), [expected]);
    assert.deepEqual([large.rows.find((r: { code: string }) => r.code === '4000').movementCredit, large.balanced, large.positionReconciles,
      large.totalActivityCount], [expected[0], true, true, 24]);
    assert.deepEqual(reportRows[1]?.match(/"([^"]*)"/g)?.slice(-3).map(cell => cell.slice(1, -1)), expected);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

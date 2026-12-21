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

test('[AC-42] end-of-service accruals post only under a Partner-confirmed treatment and the basis a person entered', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_eos').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-eos-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, FinanceUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      approveFinanceProfile, createFinanceProfileDraft, approveFirmJournal, postFirmJournal, reverseFirmPosting, submitFirmJournal,
      createFirmAccount, createFirmPeriod, createFirmJournalDraft, recordEndOfServiceTreatment, confirmEndOfServiceTreatment,
      createEndOfServiceAccrualDraft, endOfServiceWorkspace, readAccrualForm, readJournalForm,
    } = server;
    disconnect = () => db.$disconnect();

    // Finance managers hold PRACTICE_MANAGE and reviewers PRACTICE_POST, both firm-wide (D-P17); a firm-wide APPROVER is the
    // source Partner (D-P14). The session user is the manager.
    const firmId = randomUUID(), checker = randomUUID(), partner = randomUUID(), partner2 = randomUUID(), outsider = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Books firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'pat@example.test', displayName: 'Pat Manager', role: 'BILLING' } });
    await db.user.create({ data: { id: checker, email: 'rana@example.test', displayName: 'Rana Reviewer', role: 'BILLING' } });
    await db.user.create({ data: { id: partner, email: 'pia@example.test', displayName: 'Pia Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: partner2, email: 'pax@example.test', displayName: 'Pax Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: outsider, email: 'olu@example.test', displayName: 'Olu Reader', role: 'BILLING' } });
    const grant = (userId: string, capability: string, reason: string, clientId?: string) =>
      db.roleGrant.create({ data: { userId, capability, firmId, grantedBy: fixtureUser, reason, ...(clientId ? { clientId } : {}) } as never });
    await grant(fixtureUser, 'PRACTICE_READ', 'session firm');
    await grant(fixtureUser, 'PRACTICE_MANAGE', 'finance manager');
    await grant(checker, 'PRACTICE_POST', 'finance reviewer');
    await grant(partner, 'PRACTICE_READ', 'firm partner');
    await grant(partner2, 'PRACTICE_READ', 'firm partner');
    await grant(outsider, 'PRACTICE_READ', 'reader only');
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class EndOfServiceModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, FinanceUiController], providers: [StaffSessionGuard] })(EndOfServiceModule);
      return EndOfServiceModule;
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

    const postAccrual = (fields: Record<string, string>, evidence?: { name: string; type: string; bytes: Buffer }, multipart = true) => {
      if (!multipart) return post('finance/end-of-service/accruals', fields);
      const form = new FormData();
      for (const [key, v] of Object.entries(fields)) form.append(key, v);
      if (evidence) form.append('evidence', new Blob([new Uint8Array(evidence.bytes)], { type: evidence.type }), evidence.name);
      return fetch(`${origin}/api/ui/finance/end-of-service/accruals`, { method: 'POST', body: form, headers: { cookie, ...xsrf } });
    };
    const UNCONFIRMED = 'End-of-service accruals are blocked: the accounting treatment named by a qualified accountant must be recorded and confirmed by a Partner first.';
    const READ_DENIED = 'The end-of-service provision requires a firm-wide finance or Partner assignment.';

    // Setup: the provision and expense accounts, an open period and an approved QAR finance profile.
    const manager = actor(fixtureUser);
    const cash = await createFirmAccount(manager, { code: '1000', name: 'Cash at bank', accountType: 'ASSET', normalSide: 'DEBIT', postingAllowed: true });
    const provision = await createFirmAccount(manager, { code: '2400', name: 'End-of-service provision', accountType: 'LIABILITY', normalSide: 'CREDIT', postingAllowed: true });
    await createFirmAccount(manager, { code: '2900', name: 'Closed liability', accountType: 'LIABILITY', normalSide: 'CREDIT', postingAllowed: false });
    const staffCost = await createFirmAccount(manager, { code: '6150', name: 'End-of-service expense', accountType: 'EXPENSE', normalSide: 'DEBIT', postingAllowed: true });
    const december = await createFirmPeriod(manager, '2026-12');
    const profile = await createFinanceProfileDraft(manager, { functionalCurrency: 'QAR', profileKind: 'TEST' });
    await approveFinanceProfile(actor(checker), profile.id, { expectedRevision: 1, expectedDraftBasisSha256: profile.draftBasisSha256 });

    // The workspace: firm-wide finance or a firm Partner; nothing can be prepared before a confirmed treatment.
    await assert.rejects(endOfServiceWorkspace(actor(outsider)), refused('scope.denied', READ_DENIED));
    const empty = await ok(await get('finance/end-of-service'));
    assert.deepEqual(empty, {
      canRecordTreatment: true, canConfirmTreatment: false, canPrepareAccrual: false, accrualBlockedReason: UNCONFIRMED, treatment: null,
      treatmentVersion: 0, currency: 'QAR', postedProvisionBalance: '0.000000',
      liabilityAccounts: [{ id: provision, code: '2400', name: 'End-of-service provision' }],
      expenseAccounts: [{ id: staffCost, code: '6150', name: 'End-of-service expense' }],
      openPeriods: [{ id: december, periodCode: '2026-12' }], accruals: [], maxEvidenceBytes: 5 * 1024 * 1024,
    });
    assert.equal((await endOfServiceWorkspace(actor(checker))).canRecordTreatment, false);
    assert.equal((await endOfServiceWorkspace(actor(partner))).canRecordTreatment, false);
    // Accruals and manual journals are decoded from their multipart forms outside HTTP, to keep the upload budget.
    const formOf = (values: Record<string, string>) => ({
      isMultipart: () => true,
      parts: async function* () { for (const [fieldname, v] of Object.entries(values)) yield { type: 'field' as const, fieldname, value: v }; },
    });
    const accrual = async (requestId: string, overrides: Record<string, string> = {}) => readAccrualForm(formOf({
      periodId: december, requestId, amount: '1500.00', calculationDate: '2026-12-10',
      method: 'Final salary times completed years per the labour law schedule.', inputs: 'Staff list as at 30 November; basic salaries.',
      reason: 'December provision top-up.', reviewed: 'true', ...overrides,
    }));
    await assert.rejects(createEndOfServiceAccrualDraft(manager, await accrual(randomUUID())), refused('gate.blocked', UNCONFIRMED));

    // Recording the treatment: the reviewed confirmation, its texts, two different accounts of the right kind, a finance manager.
    const treatmentBody = {
      measurementTreatment: 'Accrued monthly at the statutory gratuity rate under IAS 19 as a defined benefit obligation.',
      accountantName: 'Noor Accountant', accountantCredential: 'ACCA 1234567', provisionAccountId: provision, expenseAccountId: staffCost,
      expectedVersion: 0, reviewed: true,
    };
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, reviewed: false }), 400, 'request.invalid',
      'Confirm that you reviewed the treatment before recording it.');
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, provisionAccountId: 'nope' }), 400, 'request.invalid');
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, measurementTreatment: 'Too short.' }), 400, 'ledger.invalid',
      'State the measurement basis and the standard it follows in 20 to 4000 characters.');
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, accountantCredential: 'A' }), 400, 'ledger.invalid',
      'Name the qualified accountant and their qualification or membership reference.');
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, expenseAccountId: provision }), 400, 'ledger.invalid',
      'The provision and expense accounts must differ.');
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, provisionAccountId: cash }), 400, 'ledger.end-of-service-accounts-invalid',
      'The provision account must be a credit-normal liability account that is open for posting.');
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, expenseAccountId: cash }), 400, 'ledger.end-of-service-accounts-invalid',
      'The expense account must be a debit-normal expense account that is open for posting.');
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, provisionAccountId: randomUUID() }), 403, 'scope.denied');
    await failure(await post('finance/end-of-service/treatment', { ...treatmentBody, expectedVersion: 1 }), 409, 'revision.stale',
      'The recorded treatment changed; review the current version.');
    assert.equal((await post('finance/end-of-service/treatment', treatmentBody, false)).status, 403, 'the command needs the CSRF token');
    const asRequest = { ...treatmentBody, expectedVersion: 0 };
    await assert.rejects(recordEndOfServiceTreatment(actor(checker), asRequest), refused('scope.denied'));
    await assert.rejects(recordEndOfServiceTreatment(actor(partner), asRequest), refused('scope.denied'));
    const v1 = await value(await post('finance/end-of-service/treatment', treatmentBody));
    assert.equal(await value(await post('finance/end-of-service/treatment', { ...treatmentBody, expectedVersion: 1 })), v1, 'an unchanged treatment replays');
    await assert.rejects(createEndOfServiceAccrualDraft(manager, await accrual(randomUUID())), refused('gate.blocked', UNCONFIRMED));
    const recorded = await ok(await get('finance/end-of-service'));
    assert.equal(recorded.canConfirmTreatment, false, 'the recorder is not a Partner');
    assert.deepEqual(recorded.treatment, {
      id: v1, version: 1, status: 'RECORDED', measurementTreatment: treatmentBody.measurementTreatment, accountantName: 'Noor Accountant',
      accountantCredential: 'ACCA 1234567', provisionAccount: '2400 · End-of-service provision', expenseAccount: '6150 · End-of-service expense',
      recordedBy: 'Pat Manager', recordedAt: recorded.treatment.recordedAt, confirmedBy: null, confirmedAt: null, confirmationNote: null,
    });
    assert.equal((await endOfServiceWorkspace(actor(partner))).canConfirmTreatment, true);

    // Confirmation: a firm Partner with a note; finance cannot confirm.
    await failure(await post(`finance/end-of-service/treatment/${v1}/confirm`, { note: 'Agreed with the auditor.', reviewed: false }), 400, 'request.invalid',
      'Confirm that you reviewed the treatment before confirming it.');
    await failure(await post(`finance/end-of-service/treatment/${v1}/confirm`, { note: 'Agreed with the auditor.', reviewed: true }), 403, 'scope.denied');
    await failure(await post('finance/end-of-service/treatment/nope/confirm', { note: 'Agreed', reviewed: true }), 404, 'not.found');
    await assert.rejects(confirmEndOfServiceTreatment(actor(partner), v1, 'ok'), refused('ledger.invalid', 'Record a confirmation note of 5 to 1000 characters.'));
    await assert.rejects(confirmEndOfServiceTreatment(actor(partner), randomUUID(), 'Agreed with the auditor.'), refused('scope.denied'));
    await confirmEndOfServiceTreatment(actor(partner), v1, 'Agreed with the auditor.');
    await confirmEndOfServiceTreatment(actor(partner), v1, 'Agreed with the auditor.');
    await assert.rejects(confirmEndOfServiceTreatment(actor(partner2), v1, 'Agreed again.'), refused('protected-state.denied', 'This treatment version is already confirmed.'));
    const confirmed = await ok(await get('finance/end-of-service'));
    assert.equal(confirmed.treatment.status, 'CONFIRMED');
    assert.equal(confirmed.treatment.confirmedBy, 'Pia Partner');
    assert.equal(confirmed.treatment.confirmationNote, 'Agreed with the auditor.');
    assert.equal(confirmed.canPrepareAccrual, true);
    assert.equal(confirmed.accrualBlockedReason, null);

    // The accrual form: multipart, its fields, the reviewed confirmation and a supporting document of 1 byte to 5 MB.
    const requestId = randomUUID();
    const fields = {
      periodId: december, requestId, amount: '1500.00', calculationDate: '2026-12-10', method: 'Final salary times completed years per the labour law schedule.',
      inputs: 'Staff list as at 30 November; basic salaries.', reason: 'December provision top-up.', reviewed: 'true',
    };
    const schedule = { name: 'gratuity-schedule.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: randomBytes(2048) };
    await failure(await postAccrual(fields, undefined, false), 400, 'request.invalid', 'Send the accrual and any supporting document as a multipart form.');
    await failure(await postAccrual({ ...fields, reviewed: 'false' }), 400, 'request.invalid',
      'Period, amount, calculation date, request reference and the reviewed confirmation are required.');
    const invalidYear = { ...fields, requestId: randomUUID(), calculationDate: '0000-02-29' };
    const invalidResponse = await postAccrual(invalidYear);
    const retained = await db.firmJournal.findFirst({ where: { firmId, sourceKey: `END-OF-SERVICE:${invalidYear.requestId}` } });
    assert.equal(invalidResponse.status, 400, `Accrual response: ${await invalidResponse.clone().text()}; retained journal: ${retained !== null}`);
    assert.equal((await invalidResponse.json()).code, 'request.invalid');
    assert.equal(retained, null);
    await failure(await postAccrual(fields, { ...schedule, bytes: Buffer.alloc(0) }), 400, 'request.invalid', 'The supporting document must be between 1 byte and 5 MB.');
    const journal = await value(await postAccrual(fields, schedule));
    assert.equal(await value(await postAccrual(fields, schedule)), journal, 'the same request replays its draft');
    await failure(await postAccrual({ ...fields, reason: 'A different reason.' }, schedule), 409, 'idempotency.conflict',
      'This journal source is already bound to a different saved journal.');
    await assert.rejects(createEndOfServiceAccrualDraft(manager, await accrual(randomUUID(), { amount: '10.005' })),
      refused('ledger.invalid', 'Enter the accrual as a positive amount with at most two decimal places.'));
    await assert.rejects(createEndOfServiceAccrualDraft(manager, await accrual(randomUUID(), { amount: '0' })), refused('ledger.invalid'));
    await assert.rejects(createEndOfServiceAccrualDraft(manager, await accrual('00000000-0000-0000-0000-000000000000')),
      refused('ledger.invalid', 'An accrual request identity is required.'));
    await assert.rejects(createEndOfServiceAccrualDraft(manager, await accrual(randomUUID(), { calculationDate: '2099-01-01' })),
      refused('ledger.invalid', 'Record the date the calculation was performed; it cannot be in the future.'));
    const impossibleDate = await accrual(randomUUID());
    await assert.rejects(createEndOfServiceAccrualDraft(manager, { ...impossibleDate, calculationDate: '2026-02-30' }),
      refused('ledger.invalid', 'Record the date the calculation was performed; it cannot be in the future.'));
    assert.equal(await db.firmJournal.count({ where: { firmId, sourceKey: `END-OF-SERVICE:${impossibleDate.requestId}` } }), 0);
    await assert.rejects(createEndOfServiceAccrualDraft(manager, await accrual(randomUUID(), { method: 'abc' })),
      refused('ledger.invalid', 'Describe the calculation method in 5 to 2000 characters.'));
    await assert.rejects(createEndOfServiceAccrualDraft(manager, await accrual(randomUUID(), { periodId: randomUUID() })), refused('scope.denied'));
    await assert.rejects(createEndOfServiceAccrualDraft(actor(checker), await accrual(randomUUID())), refused('scope.denied'));

    // Only the accrual command carries a basis, and it uses only the confirmed accounts.
    let sequence = 0;
    const manual = async (purpose: string, lines: { account: string; debit: string; credit: string }[], basis?: object) => {
      sequence += 1;
      const journal = JSON.stringify({ periodId: december, journalNumber: `JV-${sequence}`, sourceKey: `eos-manual-${sequence}`, postingPurpose: purpose,
        currency: 'QAR', lines: lines.map(l => ({ firmAccountId: l.account, debit: l.debit, credit: l.credit, description: 'Line' })) });
      return createFirmJournalDraft(manager, { ...(await readJournalForm(formOf({ journal }))), ...(basis ? { endOfServiceBasis: basis } : {}) } as never);
    };
    const basis = { method: 'Manual method text.', inputs: 'Manual inputs.', calculationDate: '2026-12-10', reason: 'Manual reason.' };
    await assert.rejects(manual('END_OF_SERVICE_ACCRUAL', [{ account: staffCost, debit: '1', credit: '0' }, { account: provision, debit: '0', credit: '1' }]),
      refused('ledger.invalid', 'An end-of-service accrual needs its calculation basis (method, inputs, date) and a reason.'));
    await assert.rejects(manual('MANUAL', [{ account: staffCost, debit: '1', credit: '0' }, { account: provision, debit: '0', credit: '1' }], basis),
      refused('ledger.invalid', 'Only an end-of-service accrual carries a calculation basis.'));
    await assert.rejects(manual('END_OF_SERVICE_ACCRUAL', [{ account: staffCost, debit: '1', credit: '0' }, { account: cash, debit: '0', credit: '1' }], basis),
      refused('ledger.end-of-service-accounts-invalid'));

    // The listed accrual, then the ordinary maker and checker posts it and the provision balance follows.
    const prepared = await ok(await get('finance/end-of-service'));
    assert.equal(prepared.accruals.length, 1);
    assert.deepEqual(prepared.accruals[0], {
      id: prepared.accruals[0].id, journalId: journal, journalNumber: `EOS-2026-12-${requestId.replaceAll('-', '')}`, periodCode: '2026-12',
      amount: '1500.000000', currency: 'QAR', method: fields.method, inputs: fields.inputs, calculationDate: '2026-12-10', reason: fields.reason,
      journalStatus: 'DRAFT', preparedBy: 'Pat Manager', treatmentVersion: 1, createdAt: prepared.accruals[0].createdAt,
    });
    const stored = await db.firmJournal.findFirstOrThrow({ where: { id: journal } });
    assert.deepEqual([stored.sourceKind, stored.sourceKey, stored.postingPurpose, stored.supportingEvidenceSha256],
      ['MANUAL', `END-OF-SERVICE:${requestId}`, 'END_OF_SERVICE_ACCRUAL', sha256(schedule.bytes)]);
    const lines = await db.firmJournalLine.findMany({ where: { journalId: journal }, orderBy: { lineNumber: 'asc' } });
    assert.deepEqual(lines.map(l => [l.firmAccountId, l.description, l.debit.toFixed(2), l.credit.toFixed(2)]),
      [[staffCost, 'End-of-service accrual 2026-12', '1500.00', '0.00'], [provision, 'End-of-service accrual 2026-12', '0.00', '1500.00']]);
    await submitFirmJournal(manager, journal);
    await approveFirmJournal(actor(checker), journal);
    await postFirmJournal(manager, journal);
    const posted = await ok(await get('finance/end-of-service'));
    assert.equal(posted.postedProvisionBalance, '1500.000000');
    assert.equal(posted.accruals[0].journalStatus, 'POSTED');

    // Ordinary, individually valid posted journals can produce a provision balance wider than the decimal context.
    const wideAmount = '9000000000000.000001';
    const provisionLines = [
      { account: staffCost, debit: wideAmount, credit: '0' },
      { account: provision, debit: '0', credit: wideAmount },
    ];
    const widePostings: string[] = [];
    for (let index = 0; index < 13; index++) {
      const adjustment = await manual('MANUAL', provisionLines);
      await submitFirmJournal(manager, adjustment);
      await approveFirmJournal(actor(checker), adjustment);
      widePostings.push(await postFirmJournal(manager, adjustment));
    }
    await reverseFirmPosting(actor(checker), widePostings[0], december, 'Reverse one synthetic opening provision adjustment.');
    await manual('MANUAL', provisionLines); // A separate balanced draft is not part of the posted balance.
    const [exactProvision] = await db.$queryRaw<{ debits: string; credits: string; net: string }[]>`
      SELECT SUM(debit)::text AS debits, SUM(credit)::text AS credits, (SUM(credit) - SUM(debit))::text AS net
      FROM "FirmPostingLine" WHERE "firmId" = ${firmId}::uuid AND "firmAccountId" = ${provision}::uuid`;
    assert.deepEqual(exactProvision, { debits: wideAmount, credits: '117000000001500.000013', net: '108000000001500.000012' });
    const exactWorkspace = await ok(await get('finance/end-of-service'));
    assert.equal(exactWorkspace.postedProvisionBalance, exactProvision.net);
    assert.equal(exactWorkspace.accruals.length, 1, 'manual adjustments and their reversal are not listed as provision accruals');

    // A new treatment version stops posting an accrual prepared under the old one, even once it is confirmed.
    const second = await createEndOfServiceAccrualDraft(manager, await accrual(randomUUID(), { amount: '250.50' }));
    await submitFirmJournal(manager, second);
    await approveFirmJournal(actor(checker), second);
    const v2 = await recordEndOfServiceTreatment(manager, { ...asRequest, accountantCredential: 'ACCA 7654321', expectedVersion: 1 });
    assert.notEqual(v2, v1);
    assert.equal((await ok(await get('finance/end-of-service'))).accrualBlockedReason, UNCONFIRMED);
    await assert.rejects(postFirmJournal(manager, second), refused('gate.blocked', UNCONFIRMED));
    await assert.rejects(confirmEndOfServiceTreatment(actor(partner2), v1, 'Late confirmation.'), refused('protected-state.denied'));
    await confirmEndOfServiceTreatment(actor(partner2), v2, 'Updated membership reference.');
    await assert.rejects(postFirmJournal(manager, second), refused('gate.blocked',
      'The accounting treatment changed after this accrual was prepared; prepare a new accrual under the current treatment.'));

    // The database keeps the treatment and the basis as recorded, and refuses an accrual posting without its basis.
    await assert.rejects(db.firmEndOfServiceTreatment.update({ where: { id: v2 }, data: { accountantName: 'Someone else' } }), /immutable|final/);
    await assert.rejects(db.firmEndOfServiceTreatment.update({ where: { id: v1 }, data: { confirmationNote: 'Rewritten note.' } }), /final/);
    await assert.rejects(db.firmEndOfServiceTreatment.delete({ where: { id: v1 } }), /append-only/);
    await assert.rejects(db.firmEndOfServiceAccrual.updateMany({ where: { journalId: journal }, data: { reason: 'Rewritten reason.' } }), /append-only/);
    await assert.rejects(db.firmEndOfServiceAccrual.deleteMany({ where: { journalId: journal } }), /append-only/);
    await assert.rejects(db.firmPosting.create({ data: {
      id: randomUUID(), firmId, periodId: december, journalId: second, currency: 'QAR', postedByUserId: fixtureUser, postedAt: new Date(),
    } }), /cannot be posted/);

    // Another firm's ids read as not found.
    const elsewhere = { ...manager, firmId: otherFirm };
    await assert.rejects(confirmEndOfServiceTreatment({ ...actor(partner), firmId: otherFirm }, v2, 'Elsewhere note.'), refused('scope.denied'));
    await assert.rejects(createEndOfServiceAccrualDraft(elsewhere, await accrual(randomUUID())), refused('scope.denied'));
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

import { operationalMetrics } from '@auditsphere/server/observability/metrics';
import { exerciseLedgerLoad, exerciseStagedLedgerLoad } from './ledger-intake-load.js';
import { exerciseMultiPeriodLoad } from './multi-period-load.js';
import { exerciseStatementCandidate } from './statement-candidate-fixture.js';
import { finishPortalSignIn } from './portal-sign-in.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { execFileSync, fork, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('[AC-48] [AC-13] [AC-14] [AC-15] [AC-44] C09 accepts only reviewed current periods and reconciles durable exact sources', { timeout: (process.platform === 'win32' ? 420_000 : 180_000) + (process.env['RUN_STAGED_GL'] === '1' ? 360_000 : 0) + (process.env['RUN_STAGED_GL_BROWSER'] === '1' ? 450_000 : 0) }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withStartupTimeout(process.platform === 'win32' ? 240_000 : 120_000)
    .withDatabase('auditsphere').withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let accountingApp: NestFastifyApplication | undefined;
  let planningApp: NestFastifyApplication | undefined;
  let ac13App: NestFastifyApplication | undefined;
  let closeWorker: (() => Promise<void>) | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'intake-fixture', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    // Provision exactly the local production-style grants in an isolated Testcontainers database.
    const apiUrl = new URL(uri);
    apiUrl.username = 'auditsphere_api';
    apiUrl.password = randomBytes(32).toString('hex');
    const workerUrl = new URL(uri);
    assert.ok(['localhost', '127.0.0.1'].includes(workerUrl.hostname));
    workerUrl.username = 'auditsphere_worker';
    workerUrl.password = randomBytes(32).toString('hex');
    const cwd = mkdtempSync(resolve(tmpdir(), 'intake-roles-'));
    const path = resolve(cwd, '.env');
    writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
    try {
      execFileSync(process.execPath, [resolve('packages/server/scripts/provision-local-roles.ts')], {
        cwd, stdio: 'pipe', timeout: 45000, env: { ...env, DOTENV_CONFIG_PATH: path,
          DATABASE_URL: apiUrl.href, WORKER_DATABASE_URL: workerUrl.href, REPORT_DATABASE_URL: '' },
      });
    } finally {
      unlinkSync(path);
      rmdirSync(cwd);
    }
    const processOneProof = () => execFileSync(process.execPath, ['-e', [
      "import { db, calculatePendingProofs } from '@auditsphere/server';",
      'try { if (await calculatePendingProofs() !== 1) throw new Error("Expected one queued proof"); }',
      'finally { await db.$disconnect(); }',
    ].join(' ')], { timeout: 60000, stdio: 'pipe', env: { ...env, SERVICE_NAME: 'auditsphere-worker',
      DATABASE_URL: workerUrl.href, WORKER_DATABASE_URL: workerUrl.href, MIGRATION_DATABASE_URL: '' } });
    // Each command finishes before the next starts. Keep the worker role out of the HTTP process.
    const intakeWorker = fork(resolve('apps/api/tests/period-intake-worker.ts'), [], { execPath: process.execPath,
      execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...env, SERVICE_NAME: 'auditsphere-worker',
        DATABASE_URL: workerUrl.href, WORKER_DATABASE_URL: workerUrl.href, MIGRATION_DATABASE_URL: '' } });
    const exited = once(intakeWorker, 'exit');
    closeWorker = async () => {
      if (intakeWorker.connected) intakeWorker.send('close');
      const timer = setTimeout(() => intakeWorker.kill(), 5000);
      try {
        const [code] = await exited;
        assert.equal(code, 0, 'Intake worker exited abnormally');
      } finally { clearTimeout(timer); }
    };
    const work = async (command: 'render' | 'packages', expected: number | true) => {
      const signal = AbortSignal.timeout(command === 'render' ? 55000 : 60000);
      const reply = once(intakeWorker, 'message', { signal });
      intakeWorker.send(command);
      const [actual] = await Promise.race([reply, exited.then(() => { throw new Error('Intake worker stopped before reply'); })]);
      assert.equal(actual, expected, 'Unexpected result for ' + command);
    };
    const render = () => work('render', true);
    const processPackages = (count: number) => work('packages', count);
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, PortfolioUiController, NativeInvestigationUiController, PERIOD_UI_CONTROLLERS, PlanningUiController, StatementLayoutController, FinancialPackageController, PortalPackageController, PortalFinanceController, issuePortalInvitation, redeemPortalInvitation, startPortalSecondStep, completePortalFirstLogin, NativePortalJournalPublicationController, NativePortalJournalController, PortalAuthController,
      createStaffSession, staffXsrfToken, validatePendingPeriods, calculatePendingProofs } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();
    const evidenceId = randomUUID(), stockId = randomUUID(), riskId = randomUUID(), analyticalId = randomUUID();
    const browserPaper = randomUUID();
    const firmId = randomUUID(), clientId = randomUUID(), engagementId = randomUUID(), other = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Intake fixture' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Export fixture' } });
    await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Audit', state: 'PORTAL_ACTIVE_PLANNING' } });
    await db.engagement.create({ data: { id: other, firmId, clientId, name: 'Separate file', state: 'FIELDWORK_EXECUTION' } });
    await db.user.create({ data: { id: fixtureUser, email: 'preparer@example.test', role: 'PREPARER' } });
    const assignment = { firmId, clientId, userId: fixtureUser };
    await db.membership.create({ data: { ...assignment, engagementId, role: 'PREPARER' } });
    const grant = { ...assignment, grantedBy: fixtureUser, reason: 'Reporting periods' };
    await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ENGAGEMENT_READ' } });
    await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'FIELDWORK_WRITE' } });
    class ModuleUnderTest {}
    Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, PortfolioUiController, NativeInvestigationUiController, ...PERIOD_UI_CONTROLLERS, PlanningUiController, StatementLayoutController, FinancialPackageController, PortalPackageController, PortalFinanceController, NativePortalJournalPublicationController, NativePortalJournalController, PortalAuthController], providers: [StaffSessionGuard] })(ModuleUnderTest);
    const listen = async () => {
      const application = await NestFactory.create<NestFastifyApplication>(ModuleUnderTest, createFastifyAdapter(), { logger: false });
      await configureHttpSecurity(application, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
      await application.listen(0, '127.0.0.1');
      const address = application.getHttpServer().address();
      assert.ok(address && typeof address === 'object');
      const origin = `http://127.0.0.1:${address.port}`;
      return { application, origin };
    };
    const server = await listen();
    app = server.application;
    const { origin } = server;
    const signIn = await fetch(origin + '/auth/sign-in', { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const xsrf = { cookie, 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const workspace = (id = engagementId) => `${origin}/api/ui/engagements/${id}/tb-intake`;
    const get = (id = engagementId) => fetch(workspace(id), { headers: { cookie } });
    const create = (code: string, extra = {}) => fetch(`${origin}/api/ui/accounting/clients/${clientId}/periods`, {
      method: 'POST', headers: { ...xsrf, 'content-type': 'application/json' },
      body: JSON.stringify({ code, start: code + '-01-01', end: code + '-12-31', basis: 'Accrual', currency: 'qar', reviewed: true, ...extra }),
    });
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const header = 'PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode';
    const group = (year: string, amount: string) => [`${year},HQ,001,Cash,${amount},QAR,`, `${year},HQ,002,Capital,-${amount},QAR,`];
    const csv = [header, ...group('2025', '9999999999999.999999'), ...group('2026', '0.000001')].join('\n');
    const upload = (action: string, file = csv, review?: { revision: string; fileSha256: string }, secure = true, id = engagementId) => {
      const form = new FormData();
      form.set('file', new Blob([file], { type: 'text/csv' }), 'Export.csv');
      if (review) {
        form.set('reviewed', 'true');
        form.set('revision', review.revision);
        form.set('fileSha256', review.fileSha256);
      }
      return fetch(workspace(id) + '/' + action, { method: 'POST', headers: secure ? xsrf : { cookie }, body: form });
    };
    const disconnects = () => Number(/^auditsphere_upload_disconnects_total (\d+)$/m.exec(operationalMetrics.render())?.[1]);
    let expectedDisconnects = 0;
    // Disconnect under contention both before writes and during an actual row insert.
    const cancelImport = async (kind: 'tb-intake' | 'general-ledger', file: string,
      review: { revision: string; fileSha256: string }, stage: 'lock' | 'insert' | { periodId: string }) => {
      const isolated = await listen();
      assert.equal(disconnects(), expectedDisconnects);
      const cancel = new AbortController();
      try {
        const form = new FormData();
        form.set('file', new Blob([file], { type: 'text/csv' }), 'Cancel.csv');
        form.set('reviewed', 'true');
        form.set('revision', review.revision);
        form.set('fileSha256', review.fileSha256);
        const waiting = await db.$transaction(async tx => {
          // A foreign-key check on this period waits only after earlier periods have committed.
          if (typeof stage === 'object') await tx.$queryRaw`SELECT id FROM "ClientReportingPeriod"
            WHERE id = ${stage.periodId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE`;
          else if (stage === 'lock') await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid FOR UPDATE`;
          else if (kind === 'tb-intake') await tx.$executeRaw`LOCK TABLE "PeriodDatasetRow" IN SHARE MODE`;
          else await tx.$executeRaw`LOCK TABLE "ClientLedgerLine" IN SHARE MODE`;
          const closed = new Promise<void>(resolve => {
            isolated.application.getHttpServer().once('request', (_req: unknown, res: import('node:http').ServerResponse) => {
              res.once('close', resolve);
            });
          });
          const request = fetch(isolated.origin + '/api/ui/engagements/' + engagementId + '/' + kind + '/import',
            { method: 'POST', headers: xsrf, body: form, signal: cancel.signal });
          for (let attempt = 0; attempt < 250; attempt++) {
            const [blocked] = await tx.$queryRaw<{ virtualtransaction: string }[]>`SELECT virtualtransaction FROM pg_locks
              WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
            if (blocked) {
              cancel.abort();
              await assert.rejects(request, { name: 'AbortError' });
              await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Disconnect not observed')), 3000);
                void closed.then(() => { clearTimeout(timer); resolve(); });
              });
              assert.equal(disconnects(), ++expectedDisconnects);
              return blocked.virtualtransaction;
            }
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          throw new Error('Import did not reach its write lock');
        }, { timeout: 15000 });
        // Wait for the actual transaction to end before checking for unintended commits.
        for (let attempt = 0; attempt < 250; attempt++) {
          const active = await db.$queryRaw<{ pid: number }[]>`SELECT pid FROM pg_locks WHERE virtualtransaction = ${waiting}`;
          if (!active.length) return;
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error('Disconnected import transaction is still running');
      } finally {
        cancel.abort();
        await isolated.application.close();
      }
    };
    const accounting = await listen();
    accountingApp = accounting.application;
    const clientsUrl = accounting.origin + '/api/ui/accounting/clients';
    const profileUrl = clientsUrl + '/' + clientId;
    const profileRead = (url = profileUrl) => fetch(url, { headers: { cookie } });
    const profileWrite = (extra = {}, secure = true) => fetch(profileUrl + '/profile', {
      method: 'POST', headers: { ...(secure ? xsrf : { cookie }), 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: null, revision: '0', jurisdiction: 'QA', currency: 'qar', fiscalMonth: 1,
        fiscalDay: 1, sourceSystem: 'External ERP', sourceIdentifier: 'HQ', sourceMode: 'EXTERNAL_SOURCE', reviewed: true, ...extra }),
    });
    assert.equal((await profileRead()).status, 403);
    assert.equal((await profileWrite()).status, 403);
    assert.equal((await create('2025')).status, 403);
    assert.equal((await get(other)).status, 403);
    assert.equal((await upload('preview', csv, undefined, false)).status, 403);
    assert.equal((await upload('preview', csv, undefined, true, other)).status, 403);
    const wide = await db.roleGrant.create({ data: { ...grant, capability: 'FIELDWORK_WRITE' } });
    assert.equal((await profileRead(clientsUrl + '/' + randomUUID())).status, 403);
    assert.equal((await profileRead(clientsUrl + '?pageSize=101')).status, 400);
    assert.equal((await ok(await profileRead(clientsUrl + '?search=%25'))).total, 0);
    assert.equal((await ok(await profileRead())).profile, null);
    assert.equal((await profileWrite({}, false)).status, 403);
    for (const bad of [{ reviewed: false }, { fiscalMonth: 2, fiscalDay: 29 }, { fiscalMonth: 4, fiscalDay: 31 },
      { currency: '123' }, { sourceMode: 'NATIVE_BOOKKEEPING' }, { revision: '1' }])
      assert.equal((await profileWrite(bad)).status, 400);
    const attempts = await Promise.all([profileWrite(), profileWrite()]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 400]);
    const profileId = (await ok(attempts.find(r => r.status === 200)!)).id;
    const head = { profileId, revision: '1' };
    assert.equal((await profileWrite({ ...head, profileId: randomUUID() })).status, 403);
    assert.equal((await profileWrite({ ...head, fiscalMonth: 3 })).status, 400);
    const update = { ...head, fiscalMonth: 3, reason: 'Correct fiscal boundary' };
    const revisions = await Promise.all([profileWrite(update), profileWrite(update)]);
    assert.deepEqual(revisions.map(r => r.status).sort(), [200, 400]);
    assert.deepEqual(await ok(revisions.find(r => r.status === 200)!), { revision: '2' });
    const currentProfile = (await ok(await profileRead())).profile;
    assert.equal(currentProfile.id, profileId);
    assert.equal(currentProfile.fiscalMonth, 3);
    assert.equal(currentProfile.currency, 'QAR');
    assert.deepEqual((await ok(await profileRead(clientsUrl + '?search=EXPORT&page=0&pageSize=25'))).items,
      [{ id: clientId, name: 'Export fixture', profileConfigured: true }]);
    assert.equal(await db.accountingProfileRevision.count({ where: { clientId } }), 2);
    await assert.rejects(db.accountingProfileRevision.updateMany({ where: { clientId }, data: { currency: 'USD' } }));
    assert.equal((await create('2025', { reviewed: false })).status, 400);
    assert.equal((await create('2025', { start: '2025-02-29' })).status, 400);
    assert.equal((await create('2025', { priorPeriodId: randomUUID() })).status, 403);
    const first = await ok(await create('2025'));
    assert.equal((await profileWrite({ ...update, revision: '2', sourceIdentifier: 'different book' })).status, 400);
    assert.equal((await ok(await profileRead())).periods[0].id, first.id);
    assert.equal((await create('2025')).status, 400);
    const missing = (await ok(await upload('preview'))).value;
    assert.equal(missing.canImport, false);
    assert.equal((await upload('import', csv, missing)).status, 400);
    assert.equal(await db.periodDataset.count(), 0);
    await ok(await create('2026', { priorPeriodId: first.id }));
    // [AC-13] HTTP preview refusals for wrong-client, closed, currency, multi-entity and unbalanced
    // sources name the period (and the net difference) and never create accepted reporting data.
    // These extra uploads use an isolated listener so they do not consume the main listener's upload budget.
    const ac13Server = await listen();
    ac13App = ac13Server.application;
    const ac13 = (action: string, file: string, review?: { revision: string; fileSha256: string }) => {
      const form = new FormData();
      form.set('file', new Blob([file], { type: 'text/csv' }), 'AC13.csv');
      if (review) {
        form.set('reviewed', 'true');
        form.set('revision', review.revision);
        form.set('fileSha256', review.fileSha256);
      }
      return fetch(ac13Server.origin + '/api/ui/engagements/' + engagementId + '/tb-intake/' + action, { method: 'POST', headers: xsrf, body: form });
    };
    const foreignClient = randomUUID();
    await db.client.create({ data: { id: foreignClient, firmId, name: 'Foreign intake client' } });
    await db.clientReportingPeriod.create({ data: { firmId, clientId: foreignClient,
      periodCode: 'WRONG-CLIENT', startDate: new Date('2023-01-01'), endDate: new Date('2023-12-31'), currency: 'QAR',
      basis: 'Accrual', status: 'ACTIVE', createdByUserId: fixtureUser, createdAt: new Date() } });
    await db.clientReportingPeriod.create({ data: { firmId, clientId,
      periodCode: 'CLOSED-2023', startDate: new Date('2023-01-01'), endDate: new Date('2023-12-31'), currency: 'QAR',
    basis: 'Accrual', status: 'CLOSED', createdByUserId: fixtureUser, createdAt: new Date() } });
    // Reporting-period rows cannot be deleted (database invariant); these fixtures stay for this test's lifetime.
    const operationsBeforeRefusals = await db.backgroundOperation.count();
    const wrongClient = (await ok(await ac13('preview', [header, ...group('WRONG-CLIENT', '10.000000')].join('\n')))).value;
    assert.equal(wrongClient.canImport, false);
    assert.equal(wrongClient.periods[0].periodId, null);
    assert.equal(wrongClient.periods[0].error, 'No reporting period WRONG-CLIENT exists for this client.');
    const closed = (await ok(await ac13('preview', [header, ...group('CLOSED-2023', '10.000000')].join('\n')))).value;
    assert.equal(closed.canImport, false);
    assert.equal(closed.periods[0].error, 'Period CLOSED-2023 is closed.');
    const currency = (await ok(await ac13('preview', [header,
      '2026,HQ,001,Cash,1000.000000,USD,', '2026,HQ,002,Capital,-1000.000000,USD,'].join('\n')))).value;
    assert.equal(currency.canImport, false);
    assert.equal(currency.periods[0].error, 'Period 2026 currency does not match the source.');
    const entities = (await ok(await ac13('preview', [header,
      '2026,HQ,001,Cash,1000.000000,QAR,', '2026,BRANCH,002,Capital,-1000.000000,QAR,'].join('\n')))).value;
    assert.equal(entities.canImport, false);
    assert.equal(entities.periods[0].error, 'Period 2026 must contain exactly one legal entity.');
    const unbalanced = (await ok(await ac13('preview', [header,
      '2026,HQ,001,Cash,100.000000,QAR,', '2026,HQ,002,Capital,-99.990000,QAR,'].join('\n')))).value;
    assert.equal(unbalanced.canImport, false);
    assert.equal(unbalanced.periods[0].error, 'Period 2026 does not balance (net 0.01).');
    // Direct POST /tb-intake/import attempts with wrong-currency and unbalanced payloads are also refused.
    const wrongCurrencyImport = await ac13('import', [header,
      '2026,HQ,001,Cash,1000.000000,USD,', '2026,HQ,002,Capital,-1000.000000,USD,'].join('\n'),
      { revision: currency.revision, fileSha256: currency.fileSha256 });
    assert.ok(wrongCurrencyImport.status === 400 || wrongCurrencyImport.status === 409,
      `expected wrong-currency import refusal (400/409), got ${wrongCurrencyImport.status}`);
    const unbalancedImport = await ac13('import', [header,
      '2026,HQ,001,Cash,100.000000,QAR,', '2026,HQ,002,Capital,-99.990000,QAR,'].join('\n'),
      { revision: unbalanced.revision, fileSha256: unbalanced.fileSha256 });
    assert.ok(unbalancedImport.status === 400 || unbalancedImport.status === 409,
      `expected unbalanced import refusal (400/409), got ${unbalancedImport.status}`);
    assert.equal(await db.backgroundOperation.count(), operationsBeforeRefusals);
    assert.equal(await db.periodDataset.count(), 0);
    assert.equal(await db.periodSourceDecision.count(), 0);
    assert.equal((await upload('import', csv, missing)).status, 409);
    const review = (await ok(await upload('preview'))).value;
    assert.equal(review.canImport, true);
    assert.equal((await upload('import', csv + '\n2026,HQ,003,Bank,0,QAR,', review)).status, 409);
    assert.equal((await ok(await upload('reconcile'))).value.periods[0].datasetId, null);
    assert.equal(await db.periodDataset.count(), 0);
    await cancelImport('tb-intake', csv, review, 'lock');
    await cancelImport('tb-intake', csv, review, 'insert');
    assert.equal(await db.periodDataset.count(), 0);
    const [a, b] = await Promise.all([upload('import', csv, review).then(ok), upload('import', csv, review).then(ok)]);
    assert.deepEqual(a, b);
    assert.equal(a.value.revision, review.revision);
    assert.equal(a.value.periods[0].importState, 'SEALED');
    assert.equal(await db.periodDatasetRow.count(), 4);
    const sourceId = a.value.periods[0].datasetId;
    const row = await db.periodDatasetRow.findFirstOrThrow({ where: { datasetId: sourceId, sourceLine: 2 } });
    assert.equal(row.amount.toFixed(6), '9999999999999.999999');
    await assert.rejects(db.periodDatasetRow.update({ where: { id: row.id }, data: { amount: '0' } }));
    await assert.rejects(db.periodDatasetRow.create({ data: { ...row, id: randomUUID(), accountCode: '3', sourceLine: 4 } }));
    await assert.rejects(db.periodDataset.delete({ where: { id: sourceId } }));
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PERIOD_DATASET_SEALED' } }), 2);
    // [AC-13] The accepted source keeps its original file hash and per-row source lines.
    const acceptedFile = createHash('sha256').update(csv).digest('hex');
    const storedSource = await db.periodDataset.findUniqueOrThrow({ where: { id: sourceId } });
    assert.equal(a.value.fileSha256, acceptedFile);
    assert.equal(storedSource.sourceFileSha256, acceptedFile);
    assert.match(storedSource.rawFileSha256Hex, /^[0-9a-f]{64}$/);
    assert.match(storedSource.normalizedDatasetDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual(await db.periodDatasetRow.findMany({ where: { datasetId: sourceId }, orderBy: { sourceLine: 'asc' },
      select: { sourceLine: true, accountCode: true, entity: true, currency: true } }), [
      { sourceLine: 2, accountCode: '001', entity: 'HQ', currency: 'QAR' },
      { sourceLine: 3, accountCode: '002', entity: 'HQ', currency: 'QAR' },
    ]);
    // [AC-14] Repeating the same preview and import command adds no second population.
    const repeat = (await ok(await ac13('preview', csv))).value;
    assert.equal(repeat.canImport, true);
    assert.deepEqual(repeat.periods.map((p: { datasetId: string | null }) => p.datasetId), [sourceId, a.value.periods[1].datasetId]);
    assert.equal(repeat.periods.every((p: { importState: string | null }) => p.importState === 'SEALED'), true);
    assert.deepEqual((await ok(await ac13('import', csv, repeat))).value, a.value);
    assert.equal(await db.periodDataset.count(), 2);
    assert.equal(await db.periodDatasetRow.count(), 4);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PERIOD_DATASET_SEALED' } }), 2);
    // [AC-14] The same content re-exported with another column order has another raw hash but the same
    // normalized digest; the upload interface refuses the duplicate without writing another source.
    const reexport = ['PeriodCode,Entity,AccountCode,AccountName,Currency,NetClosingBalance,MappingCode',
      '2025,HQ,001,Cash,QAR,9999999999999.999999,', '2025,HQ,002,Capital,QAR,-9999999999999.999999,',
      '2026,HQ,001,Cash,QAR,0.000001,', '2026,HQ,002,Capital,QAR,-0.000001,'].join('\n');
    const reexportPreview = (await ok(await ac13('preview', reexport))).value;
    assert.equal(reexportPreview.canImport, true);
    assert.deepEqual(reexportPreview.periods.map((p: { datasetId: string | null }) => p.datasetId), [null, null]);
    const duplicate = await ac13('import', reexport, reexportPreview);
    assert.equal(duplicate.status, 400, await duplicate.clone().text());
    assert.equal((await duplicate.json()).code, 'import.duplicate');
    assert.equal(await db.periodDataset.count(), 2);
    assert.equal(await db.periodDatasetRow.count(), 4);
    assert.equal((await ok(await get())).datasets.length, 2);
    const source = (dataset = sourceId, query = '') =>
      fetch(origin + '/api/ui/datasets/' + dataset + '/source' + query, { headers: { cookie } });
    const download = (dataset = sourceId, revision = 1, secure = true) =>
      fetch(origin + '/api/ui/datasets/' + dataset + '/source/export', { method: 'POST',
        headers: { ...(secure ? xsrf : { cookie }), 'content-type': 'application/json' }, body: JSON.stringify({ revision }) });
    assert.equal((await source(randomUUID())).status, 403);
    assert.equal((await download(randomUUID())).status, 403);
    assert.equal((await source(sourceId, '?page=0')).status, 400);
    assert.equal((await source(sourceId, '?issuePage=21474838')).status, 400);
    assert.equal((await source(sourceId, '?filter=' + 'x'.repeat(101))).status, 400);
    assert.equal((await source(sourceId, '?filter=001&filter=002')).status, 400);
    const pending = await ok(await source());
    assert.equal(pending.rawFileSha256, storedSource.rawFileSha256Hex);
    assert.equal(pending.normalizedDigest, storedSource.normalizedDatasetDigest);
    assert.equal(pending.validationStatus, 'Pending');
    assert.equal(pending.rows.totalCount, 2);
    assert.equal(pending.rows.totalAmount, '0.000000');
    assert.equal(pending.rows.totalDebit, null);
    assert.equal(pending.rows.totalCredit, null);
    assert.equal(pending.rows.items[0].amount, '9999999999999.999999');
    const filtered = await ok(await source(sourceId, '?filter=%20001%20&page=2'));
    assert.equal(filtered.accountCodeFilter, '001');
    assert.equal(filtered.rows.items.length, 0);
    assert.equal(filtered.rows.totalCount, 1);
    assert.equal(filtered.rows.totalAmount, '9999999999999.999999');
    for (const filter of ['%25', '_', '%5C']) {
      assert.equal((await ok(await source(sourceId, '?filter=' + filter))).rows.totalCount, 0);
    }
    assert.equal((await download(sourceId, 1, false)).status, 403);
    assert.equal((await download(sourceId, 0)).status, 400);
    assert.equal((await download(sourceId, 2)).status, 409);
    const exported = await download();
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get('cache-control'), 'no-store');
    assert.equal(exported.headers.get('x-dataset-id'), sourceId);
    assert.equal(exported.headers.get('x-dataset-revision'), '1');
    assert.equal(exported.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(exported.headers.get('content-disposition'), `attachment; filename="auditsphere-tb-${sourceId}-r1.csv"`);
    assert.equal(await exported.text(), [
      '"account_code","account_name","amount","debit","credit","currency","entity","mapping_code","dataset_id","dataset_revision"',
      `"001","Cash",9999999999999.999999,,,"QAR","HQ","","${sourceId}",1`,
      `"002","Capital",-9999999999999.999999,,,"QAR","HQ","","${sourceId}",1`,
      '',
    ].join('\n'));
    const reviewerId = randomUUID();
    await db.user.create({ data: { id: reviewerId, email: 'reviewer@example.test', role: 'REVIEWER' } });
    await db.membership.create({ data: { ...assignment, userId: reviewerId, engagementId, role: 'REVIEWER' } });
    await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId, capability: 'ENGAGEMENT_READ' } });
    const reviewerGrant = await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId, capability: 'FIELDWORK_FINALIZE' } });
    const { sessionToken } = await createStaffSession(reviewerId);
    const token = staffXsrfToken(sessionToken);
    const reviewer = { cookie: `auditsphere_session=${sessionToken}; XSRF-TOKEN=${token}`, 'x-xsrf-token': token };
    // Client charts carry client-wide authority. The existing engagement-only grants are insufficient.
    const books = origin + '/api/ui/accounting/clients/' + clientId;
    const charts = books + '/charts';
    const read = (url: string, headers: Record<string, string> = xsrf) => fetch(url, { headers });
    const write = (url: string, body: object, headers = xsrf) => fetch(url, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ reviewed: true, ...body }),
    });
    const evidencePage = (kind: string, period = first.id) => `${origin}/api/ui/accounting/periods/${period}/evidence/${kind}`;
    assert.equal((await read(evidencePage('books'))).status, 403);
    assert.equal((await read(books + '/statement-layouts')).status, 403);
    assert.equal((await read(charts)).status, 403);
    assert.equal((await read(charts, reviewer)).status, 403);
    const chartGrant = (userId: string, capability: string) => db.roleGrant.create({ data: { ...grant, userId, capability } });
    await chartGrant(fixtureUser, 'ENGAGEMENT_READ');
    await chartGrant(reviewerId, 'ENGAGEMENT_READ');
    const bookInput = { periodId: first.id, code: 'Local', basis: 'Accrual', inclusionRule: 'Statutory', currency: 'qar' };
    const addBook = (extra = {}, headers = xsrf) => write(books + '/books', { ...bookInput, ...extra }, headers);
    assert.equal((await addBook({}, reviewer)).status, 403);
    assert.equal((await addBook({ reviewed: false })).status, 400);
    assert.equal((await addBook({ code: ' ' })).status, 400);
    assert.equal((await addBook({ currency: 'q9r' })).status, 400);
    assert.equal((await addBook({ periodId: randomUUID() })).status, 403);
    const bookRace = await Promise.all([addBook(), addBook()]);
    assert.deepEqual(bookRace.map(r => r.status).sort(), [200, 400]);
    const localBook = (await ok(bookRace.find(r => r.status === 200)!)).id;
    const bookPage = await ok(await read(evidencePage('books'), reviewer));
    assert.deepEqual(bookPage.items, [{ id: localBook, code: 'Local', basis: 'Accrual', inclusionRule: 'Statutory',
      currency: 'QAR', status: 'DRAFT', revision: '1' }]);
    assert.equal(bookPage.pageSize, 25);
    assert.equal((await read(evidencePage('books?page=0'))).status, 400);
    assert.equal((await read(evidencePage('books', randomUUID()))).status, 403);
    const periodLinks = await ok(await read(evidencePage('period-references')));
    assert.equal(periodLinks.items[0].relation, 'SUBSEQUENT');
    assert.equal(periodLinks.items[0].periodCode, '2026');
    assert.equal((await ok(await read(evidencePage('period-references', periodLinks.items[0].id)))).items[0].relation, 'PRIOR');
    const waitingTB = await ok(await read(evidencePage('trial-balances')));
    assert.equal(waitingTB.items[0].validationStatus, 'Pending');
    assert.equal(waitingTB.items[0].latestAcceptanceReceiptId, null);
    await assert.rejects(db.clientReportingBook.update({ where: { id: localBook }, data: { code: 'changed' } }));
    assert.deepEqual((await ok(await read(charts))).items, []);
    const input = { latestVersion: '0', sourceScope: 'ERP', effectiveFrom: '2025-01-01' };
    assert.equal((await write(charts, { ...input, reviewed: false })).status, 400);
    assert.equal((await write(charts, { ...input, effectiveFrom: '2025-02-29' })).status, 400);
    const drafts = await Promise.all([write(charts, input), write(charts, input)]);
    assert.deepEqual(drafts.map(r => r.status).sort(), [200, 400]);
    const chartId = (await ok(drafts.find(r => r.status === 200)!)).id;
    const draft = charts + '/' + chartId;
    const accountPage = draft + '/accounts';
    const reviewChart = (headers = reviewer) => read(draft + '/publication', headers).then(ok);
    const add = (accounts: object[]) => write(accountPage, { version: '1', accounts });
    const parent = { stableIdentity: 'parent', accountCode: '000', accountName: 'أصول & other', accountType: 'ASSET', isPosting: false, normalBalance: 'DEBIT' };
    const child = { ...parent, stableIdentity: 'cash', parentStableIdentity: 'parent', accountCode: '001', accountName: 'Bank', isPosting: true };
    assert.equal((await add([child])).status, 400);
    assert.equal((await add([{ ...parent, parentStableIdentity: 'cash' }, { ...child, isPosting: false }])).status, 400);
    assert.equal((await add([{ ...parent, isPosting: true }, child])).status, 400);
    assert.equal((await add([child, parent])).status, 204);
    assert.equal((await add([{ ...child, accountCode: '111', stableIdentity: 'CASH' }])).status, 400);
    const page = await ok(await read(accountPage + '?page=1&pageSize=1'));
    assert.deepEqual([page.page, page.pageSize, page.totalCount, page.items[0].childCount], [1, 1, 2, 1]);
    const bank = (await ok(await read(accountPage + '?page=2&pageSize=1'))).items[0];
    assert.deepEqual([bank.parentAccountCode, bank.parentAccountId], ['000', page.items[0].id]);
    assert.equal((await read(accountPage + '?page=0')).status, 400);
    assert.equal((await read(accountPage.replace(clientId, randomUUID()))).status, 403);
    assert.equal((await add([{ ...child, stableIdentity: 'receivable', accountCode: '003', accountName: 'Receivable' }])).status, 204);
    assert.equal((await reviewChart()).canPublish, false);
    const reviewPower = await chartGrant(reviewerId, 'FIELDWORK_FINALIZE');
    const layoutServer = await listen();
    const layoutCases = async () => {
      const layouts = layoutServer.origin + '/api/ui/accounting/clients/' + clientId + '/statement-layouts';
      const saveLayout = layouts + '/drafts';
      assert.equal((await read(layouts + '?page=-1')).status, 400);
      assert.equal((await read(layouts.replace(clientId, randomUUID()))).status, 403);
      assert.equal((await ok(await read(layouts))).totalCount, 0);
      const asset = { lineCode: 'asset', label: 'Assets', section: 'financial_position', kind: 'MAPPED_TAXONOMY_BALANCE',
        order: 1, taxonomyNodeCode: 'CASH', displaySign: 'SIGNED' };
      const total = { ...asset, lineCode: 'total', label: 'Total assets', order: 2, taxonomyNodeCode: null,
        kind: 'SUM_CHILD_LINES', childLineCodes: ['asset'], isSubtotal: true };
      const definition = { clientId, frameworkPolicy: 'IFRS-2026', name: 'Annual accounts', lines: [asset, total], supersedesLayoutId: null };
      const saveInput = { draft: { ...definition, lines: [asset, { ...total, childLineCodes: ['total'] }] },
        requestId: randomUUID(), layoutVersionId: null, expectedLayoutHash: null };
      const lookup = layouts + '/receipts/' + saveInput.requestId;
      assert.equal((await write(saveLayout, saveInput, reviewer)).status, 403);
      assert.equal((await write(saveLayout, { ...saveInput, reviewed: false })).status, 400);
      assert.equal((await write(saveLayout, { ...saveInput, draft: { ...definition, clientId: randomUUID() } })).status, 400);
      assert.equal((await write(saveLayout, { ...saveInput, draft: { ...definition, lines: [{ ...asset, kind: 'SCRIPT' }] } })).status, 400);
      assert.deepEqual(await ok(await read(lookup)), { found: false, receipt: null });
      const saved = await Promise.all([write(saveLayout, saveInput).then(ok), write(saveLayout, saveInput).then(ok)]);
      assert.deepEqual(saved[0], saved[1]);
      const original = saved[0].value;
      assert.equal(original.resultStatus, 'DRAFT');
      const layoutId = original.layoutVersionId;
      const detailUrl = layouts + '/' + layoutId;
      const publishUrl = detailUrl + '/publish';
      const publishInput = { requestId: randomUUID(), expectedLayoutHash: original.resultLayoutHash, reason: 'Independent review' };
      assert.equal((await write(publishUrl, publishInput, reviewer)).status, 400);
      assert.equal((await ok(await read(detailUrl))).errors[0].code, 'line.cycle');
      assert.equal((await write(saveLayout, { ...saveInput, draft: definition })).status, 409);
      const correction = { requestId: randomUUID(), draft: definition, layoutVersionId: layoutId, expectedLayoutHash: original.resultLayoutHash };
      const corrected = (await ok(await write(saveLayout, correction))).value;
      assert.equal(corrected.resultStatus, 'VALIDATED');
      const rename = { ...correction, requestId: randomUUID(), expectedLayoutHash: corrected.resultLayoutHash,
        draft: { ...definition, lines: [{ ...asset, label: 'Current assets' }, total] } };
      const renamed = (await ok(await write(saveLayout, rename))).value;
      assert.notEqual(renamed.resultLayoutHash, corrected.resultLayoutHash);
      assert.equal((await write(saveLayout, { ...rename, requestId: randomUUID() })).status, 409);
      assert.equal((await write(publishUrl, { ...publishInput, expectedLayoutHash: corrected.resultLayoutHash }, reviewer)).status, 409);
      assert.equal((await ok(await read(detailUrl, reviewer))).canPublish, true);
      assert.equal((await ok(await read(detailUrl))).canPublish, false);
      const sign = { ...publishInput, expectedLayoutHash: renamed.resultLayoutHash };
      assert.equal((await write(publishUrl, sign)).status, 403);
      const published = await Promise.all([write(publishUrl, sign, reviewer).then(ok), write(publishUrl, sign, reviewer).then(ok)]);
      assert.deepEqual(published[0], published[1]);
      assert.equal(published[0].value.resultStatus, 'PUBLISHED');
      assert.equal((await ok(await read(detailUrl))).publisherId, reviewerId);
      assert.deepEqual(await ok(await read(lookup)), { found: true, receipt: original });
      assert.deepEqual(await ok(await read(lookup, reviewer)), { found: false, receipt: null });
      assert.deepEqual((await ok(await write(saveLayout, saveInput))).value, original);
      assert.equal((await write(saveLayout, { ...saveInput, requestId: randomUUID() })).status, 409);
      await assert.rejects(db.statementLayout.update({ where: { id: layoutId }, data: { revision: { increment: 1 } } }));
      await assert.rejects(db.statementLayoutReceipt.deleteMany({ where: { layoutVersionId: layoutId } }));
      assert.equal(await db.statementLayoutReceipt.count({ where: { layoutVersionId: layoutId } }), 4);
      const successor = (await ok(await write(saveLayout, { ...saveInput, requestId: randomUUID(),
        draft: { ...definition, supersedesLayoutId: layoutId } }))).value;
      assert.equal(successor.resultVersionNumber, 2);
      const catalogue = await ok(await read(layouts));
      const changedClient = detailUrl.replace(clientId, randomUUID());
      assert.equal((await read(changedClient, reviewer)).status, 403);
      const different = { ...saveInput, draft: { ...definition, name: 'Supplementary', lines: [{ ...asset, section: 'NOTES' }] },
        requestId: randomUUID() };
      const extraLayout = (await ok(await write(saveLayout, different))).value;
      const supplementUrl = layouts + '/' + extraLayout.layoutVersionId;
      assert.equal((await ok(await read(supplementUrl, reviewer))).canPublish, false);
      assert.equal((await write(supplementUrl + '/publish', { ...sign, requestId: randomUUID(),
        expectedLayoutHash: extraLayout.resultLayoutHash }, reviewer)).status, 400);
      assert.equal(catalogue.totalCount, 1);
      assert.equal(catalogue.items[0].layoutVersionId, successor.layoutVersionId);
      assert.equal((await ok(await read(detailUrl))).status, 'PUBLISHED');
      await assert.rejects(db.statementLayout.update({ where: { id: successor.layoutVersionId }, data: { revision: { increment: 1 } } }));
      const capital = { ...asset, lineCode: 'capital', label: 'Share capital', order: 3,
        taxonomyNodeCode: 'CAP', displaySign: 'INVERTED' };
      const financial = (await ok(await write(saveLayout, { ...saveInput, requestId: randomUUID(),
        draft: { ...definition, frameworkPolicy: 'IFRS', lines: [asset, total, capital] } }))).value;
      await ok(await write(layouts + '/' + financial.layoutVersionId + '/publish', { ...sign,
        requestId: randomUUID(), expectedLayoutHash: financial.resultLayoutHash }, reviewer));
      const balances = Array.from({ length: 500 }, (_, i) => {
        const code = 'POSITION' + (i + 100);
        return { ...asset, order: i + 1, lineCode: code, label: code, taxonomyNodeCode: code };
      });
      const large = { ...saveInput, requestId: randomUUID(), draft: { ...definition, name: 'Large layout', lines: balances } };
      const oversize = { ...large, draft: { ...large.draft, lines: balances.map(row => ({ ...row, label: 'x'.repeat(300) })) } };
      assert.equal((await write(saveLayout, oversize)).status, 400);
      const largeReceipt = layouts + '/receipts/' + large.requestId;
      assert.equal((await ok(await read(largeReceipt))).found, false);
      const accepted = (await ok(await write(saveLayout, large))).value;
      assert.equal(accepted.resultStatus, 'VALIDATED');
      assert.ok(accepted.inputJson.length <= 120_000);
      assert.deepEqual((await ok(await read(largeReceipt))).receipt, accepted);
      assert.deepEqual((await ok(await write(saveLayout, large))).value, accepted);
      const stored = await ok(await read(layouts + '/' + accepted.layoutVersionId, reviewer));
      assert.equal(stored.lines.length, 500);
      assert.equal(stored.layoutHash, accepted.resultLayoutHash);
      assert.equal(stored.lines[499].label, 'POSITION599');
      balances[499]!.label = 'Revised last balance';
      assert.equal((await write(saveLayout, large)).status, 409);
      if (process.env['RUN_LAYOUT_SIZE_BROWSER'] === '1') await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/visual.config.ts', '--grep', 'Oversized statement layout', '--output', 'dist/layout-size'],
        { env: { ...process.env, INTAKE_FIXTURE_ORIGIN: layoutServer.origin, INTAKE_FIXTURE_ID: engagementId, LAYOUT_CLIENT: clientId }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Layout size browser failed')));
      });
      return { saveInput, financial, otherLayout: layoutId, unpublished: successor.layoutVersionId };
    };
    const { saveInput: retainedLayout, financial, otherLayout, unpublished } = await layoutCases().finally(() => layoutServer.application.close());
    const beforeAlias = await reviewChart();
    assert.equal(beforeAlias.canPublish, true);
    assert.equal((await reviewChart(xsrf)).canPublish, false);
    const alias = { clientAccountId: bank.id, sourceSystem: 'ERP', aliasCode: '1100', aliasName: 'Cash' };
    const aliases = draft + '/aliases';
    assert.equal((await write(aliases, { version: '1', aliases: [{ ...alias, clientAccountId: randomUUID() }] })).status, 403);
    assert.equal((await write(aliases, { version: '1', aliases: [alias] })).status, 204);
    assert.equal((await ok(await read(aliases)))[0].accountCode, '001');
    const submit = (digest: string, headers = reviewer) => write(draft + '/publish', { version: '1', digest }, headers);
    assert.equal((await submit(beforeAlias.digest)).status, 400);
    const reviewedChart = await reviewChart();
    assert.notEqual(reviewedChart.digest, beforeAlias.digest);
    const secondReviewer = randomUUID();
    await db.user.create({ data: { id: secondReviewer, email: 'publisher@example.test', role: 'REVIEWER' } });
    await db.membership.create({ data: { ...assignment, userId: secondReviewer, engagementId, role: 'REVIEWER' } });
    await chartGrant(secondReviewer, 'ENGAGEMENT_READ');
    await chartGrant(secondReviewer, 'FIELDWORK_FINALIZE');
    const secondSession = (await createStaffSession(secondReviewer)).sessionToken;
    const secondToken = staffXsrfToken(secondSession);
    const otherReviewer = { cookie: 'auditsphere_session=' + secondSession + '; XSRF-TOKEN=' + secondToken, 'x-xsrf-token': secondToken };
    const races = await Promise.all([submit(reviewedChart.digest), submit(reviewedChart.digest, otherReviewer)]);
    assert.deepEqual(races.map(r => r.status).sort(), [204, 400]);
    const approvedChart = await db.clientLedgerChart.findUniqueOrThrow({ where: { id: chartId } });
    assert.equal(approvedChart.publicationDigest, reviewedChart.digest);
    assert.equal(approvedChart.status, 'APPROVED');
    assert.ok(approvedChart.publishedByUserId === reviewerId || approvedChart.publishedByUserId === secondReviewer);
    assert.equal((await add([{ ...parent, accountCode: '099', stableIdentity: 'another' }])).status, 400);
    await assert.rejects(db.clientLedgerAccount.delete({ where: { id: bank.id } }));
    await assert.rejects(db.clientLedgerChart.update({ where: { id: chartId }, data: { sourceScope: 'Replaced' } }));
    const verifyDimensionSchema = async () => {
      // Use the exact client schema command body; unlike legacy chart writes there is no "reviewed" member.
      const schemaServer = await listen();
      try {
        const schemas = schemaServer.origin + '/api/ui/clients/' + clientId + '/dimension-schemas';
        const saveUrl = schemas + '/drafts';
        const postSchema = (url: string, body: object, headers = xsrf) => fetch(url, {
          method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        const initial = { baseRevisionRef: null, definitions: [{ dimensionType: 'BRANCH', code: 'BRANCH', name: 'Branch',
          required: true, values: [{ code: 'DOHA', name: 'Doha', effectiveFrom: '2025-01-01', effectiveTo: null, active: true }] }] };
        const refusedSchema = async (res: Response, status: number) => {
          assert.equal(res.status, status, await res.clone().text());
          assert.equal(JSON.stringify(await res.json()).includes('DOHA'), false, 'errors do not expose definitions');
        };
        await refusedSchema(await postSchema(saveUrl, initial, reviewer), 403);
        await refusedSchema(await postSchema(saveUrl.replace(clientId, randomUUID()), initial), 403);
        await refusedSchema(await postSchema(saveUrl, { ...initial, firmId }), 400);
        for (const value of [
          { ...initial, definitions: [{ ...initial.definitions[0], dimensionType: 'UNSUPPORTED' }] },
          { ...initial, definitions: [{ ...initial.definitions[0], values: [{ ...initial.definitions[0].values[0], effectiveFrom: '2025-02-29' }] }] },
        ]) await refusedSchema(await postSchema(saveUrl, value), 400);
        const initialWriter = await chartGrant(secondReviewer, 'FIELDWORK_WRITE');
        const original = (await ok(await postSchema(saveUrl, initial, otherReviewer))).value;
        assert.equal(original.revision, 1);
        assert.equal(original.canonicalDigestVersion, 1);
        assert.match(original.canonicalDigest, /^[a-f0-9]{64}$/);
        const publishUrl = schemas + '/' + original.schemaId + '/publish';
        const publishInput = { baseRevisionRef: null, draftRevisionRef: original.draftRevisionRef,
          expectedCanonicalDigest: original.canonicalDigest, definitions: original.definitions, impactAcknowledged: true };
        await refusedSchema(await postSchema(publishUrl, publishInput, otherReviewer), 400);
        // An editor with client-wide finalization must not be allowed to sign changes they made.
        const editorPower = await chartGrant(reviewerId, 'FIELDWORK_WRITE');
        const edit = { baseRevisionRef: null, draftRevisionRef: original.draftRevisionRef,
          expectedCanonicalDigest: original.canonicalDigest,
          definitions: [{ ...original.definitions[0], name: 'Registered branch' }] };
        const changed = (await ok(await postSchema(saveUrl, edit, reviewer))).value;
        assert.equal(changed.draftRevisionRef, original.draftRevisionRef);
        assert.notEqual(changed.canonicalDigest, original.canonicalDigest);
        await refusedSchema(await postSchema(saveUrl, edit, reviewer), 400);
        const sign = { ...publishInput, expectedCanonicalDigest: changed.canonicalDigest, definitions: changed.definitions };
        await refusedSchema(await postSchema(publishUrl, sign, reviewer), 400);
        await refusedSchema(await postSchema(publishUrl, sign, otherReviewer), 400);
        const signerId = randomUUID();
        await db.user.create({ data: { id: signerId, email: 'dimension-signer@example.test', role: 'REVIEWER' } });
        await db.membership.create({ data: { ...assignment, userId: signerId, engagementId, role: 'REVIEWER' } });
        await chartGrant(signerId, 'ENGAGEMENT_READ');
        await chartGrant(signerId, 'FIELDWORK_FINALIZE');
        const signerSession = (await createStaffSession(signerId)).sessionToken;
        const signerToken = staffXsrfToken(signerSession);
        const signer = { cookie: `auditsphere_session=${signerSession}; XSRF-TOKEN=${signerToken}`, 'x-xsrf-token': signerToken };
        const reviewUrl = schemas + '/' + original.schemaId + '/drafts/' + original.draftRevisionRef +
          '/review?expectedCanonicalDigest=' + changed.canonicalDigest;
        const readOnly = await ok(await read(schemaServer.origin + '/api/ui/accounting/clients/' + clientId + '/charts', signer));
        assert.deepEqual([readOnly.canSaveDimensionSchema, readOnly.canPublishDimensionSchema], [false, true]);
        await refusedSchema(await read(reviewUrl, otherReviewer), 403);
        await refusedSchema(await read(reviewUrl, reviewer), 403);
        await refusedSchema(await read(reviewUrl), 403);
        await refusedSchema(await read(reviewUrl.replace(clientId, randomUUID()), signer), 403);
        await refusedSchema(await read(reviewUrl.replace(changed.canonicalDigest, original.canonicalDigest), signer), 409);
        const actualReview = await read(reviewUrl, signer);
        assert.equal(actualReview.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await ok(actualReview), { ...changed, clientId, baseRevisionRef: null });
        await refusedSchema(await postSchema(publishUrl, { ...sign, impactAcknowledged: false }, signer), 400);
        await refusedSchema(await postSchema(publishUrl.replace(original.schemaId, randomUUID()), sign, signer), 403);
        await refusedSchema(await postSchema(publishUrl, publishInput, signer), 409);
        const submitted = await Promise.all([postSchema(publishUrl, sign, signer), postSchema(publishUrl, sign, signer)]);
        assert.deepEqual(submitted.map(r => r.status).sort(), [200, 400]);
        const published = (await ok(submitted.find(r => r.ok)!)).value;
        await refusedSchema(await read(reviewUrl, signer), 409);
        assert.deepEqual([published.schemaId, published.schemaRevisionRef, published.revision, published.canonicalDigest,
          published.status], [original.schemaId, original.draftRevisionRef, 1, changed.canonicalDigest, 'APPROVED']);
        const resolve = schemas + '/' + published.schemaId + '/revisions/1?revisionId=' + published.schemaRevisionRef +
          '&canonicalDigestVersion=1&canonicalDigest=' + published.canonicalDigest;
        const resolved = await ok(await read(resolve));
        assert.deepEqual(resolved.reference, { schemaId: published.schemaId, revisionId: published.schemaRevisionRef, revision: 1,
          canonicalDigestVersion: 1, canonicalDigest: published.canonicalDigest });
        await refusedSchema(await read(resolve, signer), 403);
        await refusedSchema(await read(resolve.replace(clientId, randomUUID())), 403);
        await refusedSchema(await read(resolve.replace(published.canonicalDigest, '0'.repeat(64))), 409);
        await refusedSchema(await postSchema(publishUrl, sign, signer), 400);
        await refusedSchema(await postSchema(saveUrl, { ...edit, expectedCanonicalDigest: changed.canonicalDigest }, reviewer), 400);
        const schemaRevisionId = published.schemaRevisionRef;
        const definition = await db.clientDimensionDefinition.findFirstOrThrow({ where: { schemaRevisionId } });
        const value = await db.clientDimensionValue.findFirstOrThrow({ where: { schemaRevisionId } });
        await assert.rejects(db.clientDimensionRevision.update({
          where: { id: schemaRevisionId }, data: { canonicalDigest: 'f'.repeat(64) },
        }));
        await assert.rejects(db.clientDimensionRevision.delete({ where: { id: schemaRevisionId } }));
        await assert.rejects(db.clientDimensionDefinition.updateMany({ where: { schemaRevisionId }, data: { name: 'Changed' } }));
        await assert.rejects(db.clientDimensionValue.deleteMany({ where: { schemaRevisionId } }));
        await assert.rejects(db.clientDimensionDefinition.createMany({ data: [{ ...definition, id: randomUUID(),
          code: 'EXTRA', dimensionType: 'DEPARTMENT' }] }));
        await assert.rejects(db.clientDimensionValue.createMany({ data: [{ ...value, id: randomUUID(), code: 'EXTRA' }] }));
        const next = (await ok(await postSchema(saveUrl, { baseRevisionRef: published.schemaRevisionRef,
          definitions: changed.definitions }))).value;
        assert.equal(next.revision, 2);
        assert.equal(next.schemaId, published.schemaId);
        assert.notEqual(next.draftRevisionRef, published.schemaRevisionRef);
        assert.deepEqual((await ok(await read(resolve))).reference, resolved.reference);
        await db.roleGrant.updateMany({ where: { id: { in: [initialWriter.id, editorPower.id] } },
          data: { revokedAt: new Date(), revokedBy: fixtureUser } });

        if (process.env['RUN_DIMENSION_BROWSER'] === '1') {
          // Two independent real sessions, with neither an approval grant for the author
          // nor a write/list grant for the reviewer on this isolated client.
          const browserClient = randomUUID(), browserEngagement = randomUUID();
          await db.client.create({ data: { id: browserClient, firmId, name: 'Client schema handoff' } });
          await db.engagement.create({ data: { id: browserEngagement, firmId, clientId: browserClient,
            name: 'Dimension review', state: 'PORTAL_ACTIVE_PLANNING' } });
          const member = { firmId, clientId: browserClient, engagementId: browserEngagement };
          await db.membership.createMany({ data: [
            { ...member, userId: fixtureUser, role: 'PREPARER' }, { ...member, userId: signerId, role: 'REVIEWER' },
          ] });
          const power = { firmId, clientId: browserClient, reason: 'Dimension handoff fixture', grantedBy: fixtureUser };
          await db.roleGrant.createMany({ data: [
            { ...power, userId: fixtureUser, capability: 'ENGAGEMENT_READ' },
            { ...power, userId: fixtureUser, capability: 'FIELDWORK_WRITE' },
            { ...power, userId: signerId, capability: 'ENGAGEMENT_READ' },
            { ...power, userId: signerId, capability: 'FIELDWORK_FINALIZE' },
          ] });
          const isolated = await listen();
          try {
            const session = await createStaffSession(signerId);
            await new Promise<void>((done, reject) => {
              const { PATH, TMPDIR, HOME, PLAYWRIGHT_BROWSERS_PATH, AUDITSPHERE_NODE_BIN, LD_LIBRARY_PATH } = process.env;
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright',
                '--config', 'scripts/parity/visual.config.ts'], { stdio: 'inherit',
                env: { PATH, TMPDIR, HOME, PLAYWRIGHT_BROWSERS_PATH, AUDITSPHERE_NODE_BIN, LD_LIBRARY_PATH,
                  DIMENSION_CLIENT_ID: browserClient, DIMENSION_ORIGIN: isolated.origin,
                  DIMENSION_REVIEWER_COOKIE: 'auditsphere_session=' + session.sessionToken },
              });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('Dimension review browser verification failed')));
            });
            const saved = await db.clientDimensionRevision.findFirstOrThrow({ where: { firmId, clientId: browserClient } });
            assert.deepEqual([saved.createdByUserId, saved.publishedByUserId, saved.status], [fixtureUser, signerId, 'APPROVED']);
          } finally {
            await isolated.application.close();
            await db.roleGrant.updateMany({ where: { firmId, clientId: browserClient, revokedAt: null },
              data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          }
        }
      } finally {
        await schemaServer.application.close();
      }
    };
    await verifyDimensionSchema();
    const dims = books + '/dimensions';
    const dimension = { dimensionType: 'BRANCH', code: 'QA', name: 'Qatar' };
    assert.equal((await write(dims, { dimensions: [dimension] })).status, 204);
    assert.equal((await write(dims, { dimensions: [{ ...dimension, code: 'qa' }] })).status, 400);
    assert.equal((await ok(await read(dims)))[0].status, 'ACTIVE');
    await db.roleGrant.update({ where: { id: reviewPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    // A separate listener keeps the test within the production per-IP upload limit.
    let streamRiskBatch: string | undefined;
    const glServer = await listen();
    try {
      const root = `${glServer.origin}/api/ui/engagements/${engagementId}/general-ledger`;
      const glCsv = [
        'PeriodCode,Entity,Currency,JournalId,LineId,DocumentNumber,PostingDate,SourceSystem,SourceUser,AccountCode,Debit,Credit,OriginalCurrency,OriginalAmount,FunctionalAmount,Branch,IntercompanyCounterparty,IsManual,IsYearEnd',
        '2025,HQ,QAR,J-2,B,D-1,2025-05-01,ERP,Staff,001,0,99999999999999.999999,QAR,-99999999999999.999999,-99999999999999.999999,QA,,true,false',
        '2025,HQ,QAR,J-2,A,D-1,2025-05-01,ERP,Staff,001,99999999999999.999999,0,QAR,99999999999999.999999,99999999999999.999999,QA,IC,true,false',
        '2025,HQ,QAR,J-1,D,D-2,2025-01-01,ERP,Staff,003,0,0.000001,QAR,-0.000001,-0.000001,QA,,false,false',
        '2025,HQ,QAR,J-1,C,D-2,2025-01-01,ERP,Staff,001,0.000001,0,USD,0.000003,0.000001,QA,,false,false',
      ].join('\n');
      const send = (action: string, file = glCsv, receipt?: { revision: string; fileSha256: string },
        url = root, headers: Record<string, string> = xsrf) => {
        const form = new FormData();
        form.set('file', new Blob([file], { type: 'text/csv' }), 'Client.csv');
        if (receipt) {
          form.set('reviewed', 'true');
          form.set('revision', receipt.revision);
          form.set('fileSha256', receipt.fileSha256);
        }
        return fetch(url + '/' + action, { method: 'POST', headers, body: form });
      };
      assert.equal((await send('preview', glCsv, undefined, root, { cookie })).status, 403);
      assert.equal((await send('preview', glCsv, undefined, root.replace(engagementId, other))).status, 403);
      assert.equal((await send('preview', glCsv.replace(',001,', ',000,'))).status, 400);
      assert.equal((await send('preview', glCsv.replace(',QA,', ',XX,'))).status, 400);
      assert.equal((await send('preview', glCsv.replace('2025-05-01', '2026-05-01'))).status, 400);
      assert.equal((await write(dims, { dimensions: [{ dimensionType: 'INTERCOMPANY_COUNTERPARTY', code: 'IC', name: 'Group' }] })).status, 204);
      // Separate restricted-role API processes. Nothing in the first process survives the restart.
      const ledgerListener = async () => {
        const child = fork(resolve('apps/api/tests/ledger-stage-listener.ts'), [], { execPath: process.execPath,
          execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...env, DATABASE_URL: apiUrl.href,
            WORKER_DATABASE_URL: '', MIGRATION_DATABASE_URL: '', REPORT_DATABASE_URL: '' } });
        const exit = once(child, 'exit');
        try {
          const [address] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(30000) }),
            exit.then(() => { throw new Error('Ledger API stopped before startup'); })]);
          assert.match(address, /^http:\/\/127\.0\.0\.1:\d+$/);
          return { origin: String(address), close: async () => {
            child.disconnect();
            const timer = setTimeout(() => child.kill(), 10000);
            try { assert.equal((await exit)[0], 0); } finally { clearTimeout(timer); }
          } };
        } catch (error) { child.kill(); throw error; }
      };
      const streamId = randomUUID();
      const stage = (index: number) => `stage?streamId=${streamId}&partNumber=${index}&expectedParts=2&expectedJournals=2&expectedLines=4`;
      const [glHeader, firstCredit, firstDebit, secondCredit, secondDebit] = glCsv.split('\n');
      const one = [glHeader, firstCredit, firstDebit].join('\n');
      const two = [glHeader, secondCredit, secondDebit].join('\n');
      const staging = await ledgerListener();
      const stagingRoot = root.replace(glServer.origin, staging.origin);
      try {
        const preview = (await ok(await send('preview', one, undefined, stagingRoot))).value;
        assert.equal((await send(stage(0), one, preview, stagingRoot, { cookie })).status, 403);
        assert.equal((await send(stage(0), one, preview, stagingRoot, reviewer)).status, 403);
        assert.equal((await send(stage(0), one, preview, stagingRoot.replace(engagementId, other))).status, 403);
        assert.equal((await send(stage(1), one, preview, stagingRoot)).status, 409);
        assert.equal((await send(stage(0), two, preview, stagingRoot)).status, 409);
        const receipts = await Promise.all([0, 1].map(async () => (await ok(await send(stage(0), one, preview, stagingRoot))).value));
        assert.deepEqual(receipts[0], receipts[1]);
        assert.equal((await write(stagingRoot + '/stage/' + streamId + '/review', {})).status, 409);
        assert.equal(receipts[0].receivedParts, 1);
      } finally { await staging.close(); }
      const resumed = await ledgerListener();
      const resumeRoot = root.replace(glServer.origin, resumed.origin);
      try {
        const progress = resumeRoot + '/stage/' + streamId;
        assert.equal((await read(progress, reviewer)).status, 403);
        assert.equal((await read(resumeRoot + '/stage/' + randomUUID())).status, 403);
        assert.deepEqual((await ok(await read(progress))).value, { streamId, expectedParts: 2, expectedJournals: 2,
          expectedLines: 4, receivedParts: 1, lastFileSha256: createHash('sha256').update(one).digest('hex') });
        const preview = (await ok(await send('preview', two, undefined, resumeRoot))).value;
        assert.equal((await send(stage(0), two, preview, resumeRoot)).status, 409);
        assert.equal((await send(stage(1).replace('expectedLines=4', 'expectedLines=5'), two, preview, resumeRoot)).status, 409);
        const final = (await ok(await send(stage(1), two, preview, resumeRoot))).value;
        assert.equal(final.receivedParts, 2);
        assert.equal((await ok(await read(progress))).value.receivedParts, 2);
        assert.deepEqual((await ok(await send(stage(1), two, preview, resumeRoot))).value, final);
        const parts = await db.clientLedgerPart.findMany({ where: { streamId }, orderBy: { partNumber: 'asc' } });
        assert.deepEqual(parts.map(part => Buffer.from(part.content).toString()), [one, two]);
        assert.equal(await db.auditEvent.count({ where: { action: 'CLIENT_LEDGER_PART_STAGED', resourceId: streamId } }), 2);
        const reviewUrl = progress + '/review';
        assert.equal((await write(reviewUrl, {}, reviewer)).status, 403);
        assert.equal((await write(reviewUrl, {}, { cookie, 'x-xsrf-token': '' })).status, 403);
        const full = (await ok(await write(reviewUrl, {}))).value;
        assert.deepEqual([full.journals, full.lines, full.debit, full.credit, full.explicitRiskMetadata],
          [2, 4, '100000000000000.000000', '100000000000000.000000', true]);
        assert.equal(full.normalizedDatasetDigest, createHash('sha256')
          .update('gl-import.stream.v2\n0:' + parts[0]!.chunkDigest + '\n1:' + parts[1]!.chunkDigest).digest('hex'));
        assert.deepEqual((await ok(await write(reviewUrl, {}))).value, full);
        const duplicate = randomUUID();
        for (const index of [0, 1]) await ok(await send(stage(index).replace(streamId, duplicate), two, preview, resumeRoot));
        assert.equal((await write(reviewUrl.replace(streamId, duplicate), {})).status, 400);
        assert.equal(await db.clientLedgerBatch.count({ where: { engagementId } }), 0);
      } finally { await resumed.close(); }
      const before = (await ok(await send('preview'))).value;
      assert.equal(before.sample[0].lineId, 'B');
      assert.equal(before.debit, '100000000000000.000000');
      assert.equal(before.canImport, true);
      assert.equal((await write(dims, { dimensions: [{ ...dimension, code: 'UAE' }] })).status, 204);
      assert.equal((await write(root + '/stage/' + streamId + '/review', {})).status, 409);
      assert.equal((await write(root + '/stage/' + streamId + '/publish', { revision: '0'.repeat(64) })).status, 409);
      assert.equal((await send('import', glCsv, before)).status, 409);
      const refreshed = (await ok(await send('reconcile'))).value;
      assert.notEqual(before.revision, refreshed.revision);
      assert.equal((await send('import', glCsv + '\n', refreshed)).status, 409);
      assert.equal((await send('import', glCsv, refreshed, root, reviewer)).status, 403);
      assert.equal((await ok(await read(root))).totalCount, 0);
      const transient = (await createStaffSession(fixtureUser)).sessionToken;
      const transientXsrf = staffXsrfToken(transient);
      const temporaryHeaders = { cookie: 'auditsphere_session=' + transient + '; XSRF-TOKEN=' + transientXsrf, 'x-xsrf-token': transientXsrf };
      const transientSession = await db.staffSession.findFirstOrThrow({
        where: { userId: fixtureUser }, orderBy: { createdAt: 'desc' }, select: { id: true },
      });
      // Block the in-flight request *after* parsing and authentication. Revoke before it gets the write lock.
      const waiting = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid FOR UPDATE`;
        const request = send('import', glCsv, refreshed, root, temporaryHeaders);
        for (let attempt = 0; attempt < 250; attempt++) {
          const locks = await tx.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (
            SELECT FROM pg_locks WHERE pid IS NOT NULL AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
          ) AS waiting`;
          if (locks[0]?.waiting) {
            await tx.staffSession.update({ where: { id: transientSession.id }, data: { revokedAt: new Date() } });
            return { request };
          }
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error('The import did not reach its client lock');
      }, { timeout: 20000 });
      assert.equal((await waiting.request).status, 401);
      assert.equal(await db.clientLedgerBatch.count(), 0);
      await cancelImport('general-ledger', glCsv, refreshed, 'lock');
      await cancelImport('general-ledger', glCsv, refreshed, 'insert');
      assert.equal(await db.clientLedgerBatch.count(), 0);
      const [left, right] = await Promise.all([send('import', glCsv, refreshed).then(ok), send('import', glCsv, refreshed).then(ok)]);
      assert.deepEqual(left, right);
      const receipt = left.value;
      assert.equal(receipt.canImport, false);
      assert.equal(receipt.importState, 'SEALED');
      assert.equal(receipt.revision, refreshed.revision);
      assert.deepEqual((await ok(await send('reconcile'))).value, receipt);
      const duplicate = (await ok(await send('preview', glCsv + '\n'))).value;
      assert.match(duplicate.blocker, /Equivalent normalized/);
      assert.equal((await send('import', glCsv + '\n', duplicate)).status, 400);
      const batchId: string = receipt.importBatchId;
      const url = root + '/' + batchId;
      assert.equal((await db.auditEvent.count({ where: { resourceId: batchId, action: 'CLIENT_LEDGER_SEALED' } })), 1);
      assert.equal((await read(root + '?page=0')).status, 400);
      assert.equal((await read(url.replace(engagementId, other))).status, 403);
      assert.equal((await read(url + '?from=2025-02-29')).status, 400);
      assert.equal((await read(url + '?from=2025-02-01&to=2025-01-31')).status, 400);
      const list = await ok(await read(root, reviewer));
      assert.equal(list.totalCount, 1);
      assert.equal(list.items[0].sourceHash, receipt.sourceHash);
      const page = await ok(await read(url));
      assert.equal(page.context.selected, null);
      assert.deepEqual(page.rows.items.map((l: { stableLineId: string }) => l.stableLineId), ['C', 'D', 'A', 'B']);
      assert.equal(page.rows.balanced, true);
      assert.equal(page.rows.totalCredit, before.debit);
      const filtered = await ok(await read(url + '?account=00&from=2025-05-01&to=2025-05-01&journal=J-2&counterparty=IC'));
      assert.equal(filtered.rows.totalCount, 1);
      assert.equal(filtered.rows.totalDebit, '99999999999999.999999');
      assert.equal(filtered.rows.balanced, false);
      assert.equal((await ok(await read(url + '?account=%25'))).rows.totalCount, 0);
      const next = await ok(await read(url + '?page=2'));
      assert.equal(next.rows.items.length, 0);
      assert.equal(next.rows.totalDebit, before.debit);
      const drill = (await ok(await read(url + '/journal?journal=J-1'))).journal;
      assert.equal(drill.totalDebit, '0.000001');
      assert.equal(drill.lines[0].originalAmount, '0.000003');
      assert.equal(drill.balanced, true);
      assert.equal((await read(url + '/journal?journal=unknown')).status, 403);
      const line = await db.clientLedgerLine.findFirstOrThrow({ where: { batchId } });
      await assert.rejects(db.clientLedgerLine.create({ data: { ...line, id: randomUUID(), stableLineId: 'extra' } }));
      await assert.rejects(db.clientLedgerLine.update({ where: { id: line.id }, data: { accountCode: 'changed' } }));
      await assert.rejects(db.clientLedgerBatch.delete({ where: { id: batchId } }));
      const withBook = glCsv.replaceAll('J-', 'LOCAL-').split('\n')
        .map((line, i) => line.slice(0, line.lastIndexOf(',')) + (i ? ',Local' : ',BookCode')).join('\n');
      assert.equal((await send('preview', withBook.replaceAll(',Local', ',Unknown'))).status, 400);
      const bookReview = (await ok(await send('preview', withBook))).value;
      assert.equal(bookReview.bookId, localBook);
      const attached = (await ok(await send('import', withBook, bookReview))).value;
      assert.equal(attached.bookId, localBook);
      assert.equal((await ok(await read(root + '/' + attached.importBatchId))).context.bookId, localBook);
      const ledgers = await ok(await read(evidencePage('general-ledgers')));
      assert.equal(ledgers.totalCount, 2);
      const byBook = ledgers.items.find((b: { bookId: string | null }) => b.bookId === localBook);
      assert.equal(byBook.normalizedDatasetDigest, attached.sourceHash);
      assert.equal(byBook.status, 'SEALED');
      assert.equal(byBook.latestAcceptanceReceiptId, null);
      assert.equal(byBook.receiptReference, 'GL CSV v1 file SHA-256 ' + attached.fileSha256);
      // The same client and period have another engagement whose population must stay private.
      await db.membership.create({ data: { ...assignment, userId: secondReviewer, engagementId: other, role: 'REVIEWER' } });
      await db.roleGrant.create({ data: { ...grant, engagementId: other, userId: secondReviewer, capability: 'FIELDWORK_WRITE' } });
      const separate = await listen();
      try {
        const otherUrl = `${separate.origin}/api/ui/engagements/${other}/general-ledger`;
        const otherPlan = (await ok(await send('preview', glCsv, undefined, otherUrl, otherReviewer))).value;
        const privateSource = (await ok(await send('import', glCsv, otherPlan, otherUrl, otherReviewer))).value;
        const restricted = await ok(await read(evidencePage('general-ledgers')));
        assert.equal(restricted.totalCount, 2);
        assert.equal(restricted.items.some((b: { id: string }) => b.id === privateSource.importBatchId), false);
        const all = await ok(await read(evidencePage('general-ledgers'), otherReviewer));
        assert.equal(all.totalCount, 3);
        assert.equal(all.items.some((b: { id: string }) => b.id === privateSource.importBatchId), true);
        await exerciseLedgerLoad(other, glCsv.split('\n')[0]!, (action, file, review) =>
          send(action, file, review, otherUrl, otherReviewer));
        const publisher = await ledgerListener();
        const target = otherUrl.replace(separate.origin, publisher.origin);
        try {
          const staged = randomUUID();
          const upload = (action: string, file: string, receipt?: { revision: string; fileSha256: string }) =>
            send(action, file, receipt, target, otherReviewer);
          const review = (key: string) => write(target + '/stage/' + key + '/review', {}, otherReviewer);
          const publish = (key: string, revision: string) => write(target + '/stage/' + key + '/publish', { revision }, otherReviewer);
          for (const [number, csv] of [one, two].entries()) {
            const file = csv.replaceAll(',J-', ',SEALED-');
            const preview = (await ok(await upload('preview', file))).value;
            await ok(await upload(stage(number).replace(streamId, staged), file, preview));
          }
          const checked = (await ok(await review(staged))).value;
          assert.equal((await write(target + '/stage/' + staged + '/publish', { revision: checked.revision })).status, 403);
          assert.equal((await publish(staged, '0'.repeat(64))).status, 409);
          assert.equal(await db.clientLedgerBatch.count({ where: { stagedStreamId: staged } }), 0);
          await db.$executeRawUnsafe(`CREATE FUNCTION fail_stream_audit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN IF NEW.action = 'CLIENT_LEDGER_SEALED' THEN RAISE EXCEPTION 'Injected seal failure'; END IF; RETURN NEW; END $$`);
          await db.$executeRawUnsafe('CREATE TRIGGER fail_stream_audit BEFORE INSERT ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION fail_stream_audit()');
          try {
            assert.equal((await publish(staged, checked.revision)).status, 500);
            assert.equal(await db.clientLedgerBatch.count({ where: { stagedStreamId: staged } }), 0);
            assert.equal(await db.clientLedgerPart.count({ where: { streamId: staged } }), 2);
          } finally {
            await db.$executeRawUnsafe('DROP TRIGGER fail_stream_audit ON "AuditEvent"');
            await db.$executeRawUnsafe('DROP FUNCTION fail_stream_audit()');
          }
          // A balanced ledger with an altered manual flag must still fail before sealing.
          await db.$executeRawUnsafe(`CREATE FUNCTION flip_stream_flag() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN NEW."isManual" := NOT NEW."isManual"; RETURN NEW; END $$`);
          await db.$executeRawUnsafe('CREATE TRIGGER flip_stream_flag BEFORE INSERT ON "ClientLedgerJournal" FOR EACH ROW EXECUTE FUNCTION flip_stream_flag()');
          try {
            assert.equal((await publish(staged, checked.revision)).status, 500);
            assert.equal(await db.clientLedgerBatch.count({ where: { stagedStreamId: staged } }), 0);
          } finally {
            await db.$executeRawUnsafe('DROP TRIGGER flip_stream_flag ON "ClientLedgerJournal"');
            await db.$executeRawUnsafe('DROP FUNCTION flip_stream_flag()');
          }
          const sealed = await Promise.all([0, 1].map(async () => (await ok(await publish(staged, checked.revision))).value));
          assert.deepEqual(sealed[0], sealed[1]);
          assert.equal(sealed[0].sourceHash, checked.normalizedDatasetDigest);
          const publishedId = sealed[0].importBatchId;
          assert.equal(await db.auditEvent.count({ where: { action: 'CLIENT_LEDGER_SEALED', resourceId: publishedId } }), 1);
          const stored = await db.clientLedgerBatch.findUniqueOrThrow({ where: { id: publishedId } });
          const flagProof = await db.clientLedgerRiskProvenance.findUniqueOrThrow({ where: { batchId: publishedId } });
          assert.equal(flagProof.parserVersion, 'gl-stream-v2-attested');
          assert.equal(flagProof.reviewRevision, checked.revision);
          assert.equal(flagProof.normalizedDatasetDigest, checked.normalizedDatasetDigest);
          assert.deepEqual(flagProof.manifest, [{ flagRoot: createHash('sha256').update(
            ['J-2,B,10', 'J-2,A,10', 'J-1,D,00', 'J-1,C,00'].map(row =>
              createHash('sha256').update(row.replace('J-', 'SEALED-').replaceAll(',', '\0')).digest('hex')).sort().join('')).digest('hex') }]);
          await assert.rejects(db.clientLedgerBatch.create({ data: { ...stored, id: randomUUID(), importState: 'STAGING',
            stagedStreamId: randomUUID(), rawFileSha256: 'a'.repeat(64), normalizedDatasetDigest: 'b'.repeat(64) } }),
            /GL stream requires complete reviewed parts/);
          await assert.rejects(db.clientLedgerPart.updateMany({ where: { streamId: staged }, data: { contextHash: 'a'.repeat(64) } }));
          // Keep the batch net and both declared counts correct. Only journal-level checks can reject these.
          const sourceJournals = await db.clientLedgerJournal.findMany({ where: { batchId: publishedId } });
          const sourceLines = await db.clientLedgerLine.findMany({ where: { batchId: publishedId } });
          for (const scenario of ['empty', 'unbalanced']) {
            await assert.rejects(db.$transaction(async tx => {
              const batchId = randomUUID();
              await tx.clientLedgerBatch.create({ data: { ...stored, id: batchId, importState: 'STAGING', stagedStreamId: null,
                profileVersion: 'gl-csv-v1', parserVersion: 'gl-csv-v1', rawFileSha256: 'c'.repeat(64), normalizedDatasetDigest: 'd'.repeat(64) } });
              const ids = [randomUUID(), randomUUID()];
              await tx.clientLedgerJournal.createMany({ data: sourceJournals.map((row, i) => ({ ...row, batchId, id: ids[i]! })) });
              await tx.clientLedgerLine.createMany({ data: sourceLines.map(row => ({ ...row, batchId, id: randomUUID(),
                journalId: ids[scenario === 'empty' || row.debit.gt(0) ? 0 : 1]! })) });
              await tx.clientLedgerBatch.update({ where: { id: batchId }, data: { importState: 'SEALED' } });
            }), /Unbalanced, incomplete or invalid client ledger/);
          }
          const detail = await ok(await read(target + '/' + publishedId, otherReviewer));
          assert.equal(detail.context.profileVersion, 'gl-stream-v2');
          assert.equal(detail.context.canAnalyzeJournalRisk, false);
          assert.equal(detail.rows.totalCount, 4);
          const evidence = (await ok(await read(evidencePage('general-ledgers'), otherReviewer))).items
            .find((b: { id: string }) => b.id === publishedId);
          assert.equal(evidence.acceptedChunkCount, 2);
          assert.equal(evidence.acceptedLineCount, 4);
          assert.equal(evidence.latestAcceptanceReceiptId, null);
          assert.equal((await publish(staged, '1'.repeat(64))).status, 409);
        } finally { await publisher.close(); }
        if (process.env['RUN_STAGED_GL'] === '1') {
          const large = await ledgerListener();
          const largeRoot = otherUrl.replace(separate.origin, large.origin);
          try {
            await exerciseStagedLedgerLoad(other, glHeader!,
              (action, file, receipt) => send(action, file, receipt, largeRoot, otherReviewer),
              stream => write(largeRoot + '/stage/' + stream + '/review', {}, otherReviewer),
              (stream, revision) => write(largeRoot + '/stage/' + stream + '/publish', { revision }, otherReviewer));
          } finally { await large.close(); }
        }
      } finally { await separate.application.close(); }
      if (process.env['RUN_STREAM_RISK'] === '1') {
        const server = await ledgerListener();
        try {
          const target = root.replace(glServer.origin, server.origin);
          const key = randomUUID();
          for (const [number, file] of [one, two].entries()) {
            const preview = (await ok(await send('preview', file, undefined, target))).value;
            await ok(await send(stage(number).replace(streamId, key), file, preview, target));
          }
          const path = target + '/stage/' + key;
          const { revision } = (await ok(await write(path + '/review', {}))).value;
          streamRiskBatch = (await ok(await write(path + '/publish', { revision }))).value.importBatchId;
          assert.ok(streamRiskBatch);
        } finally { await server.close(); }
      }
    } finally { await glServer.application.close(); }
    const acceptance = (id: string) => `${origin}/api/ui/datasets/${id}/source/acceptance`;
    const readReview = (id = sourceId, headers = reviewer) => fetch(acceptance(id), { headers });
    const accept = (revision: string, id = sourceId, headers = reviewer, extra = {}) => fetch(acceptance(id), {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ revision, evidenceReference: '  Reviewer workpaper 410  ', reviewed: true, ...extra }),
    });
    const second = a.value.periods[1].datasetId;
    assert.equal((await readReview(randomUUID())).status, 403);
    const pendingReview = await ok(await readReview());
    assert.equal(pendingReview.canAccept, false);
    assert.equal((await accept(pendingReview.revision)).status, 400);
    const validated = await Promise.all([validatePendingPeriods(), validatePendingPeriods()]);
    assert.equal(validated[0] + validated[1], 2);
    assert.equal(await validatePendingPeriods(), 0);
    const observed = (await ok(await upload('reconcile'))).value;
    assert.equal((await ok(await source())).validationStatus, 'Accepted');
    assert.equal(observed.revision, review.revision);
    for (const period of observed.periods) {
      assert.equal(period.validationStatus, 'Accepted');
      assert.equal(period.operationState, 'COMPLETED');
    }
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PERIOD_DATASET_VALIDATED' } }), 2);
    // [AC-13] Validation leaves the accepted lineage untouched: same hashes, rows and source lines.
    const validatedSource = await db.periodDataset.findUniqueOrThrow({ where: { id: sourceId } });
    assert.deepEqual([validatedSource.sourceFileSha256, validatedSource.rawFileSha256Hex, validatedSource.normalizedDatasetDigest],
      [storedSource.sourceFileSha256, storedSource.rawFileSha256Hex, storedSource.normalizedDatasetDigest]);
    assert.deepEqual(await db.periodDatasetRow.findMany({ where: { datasetId: sourceId }, orderBy: { sourceLine: 'asc' },
      select: { sourceLine: true, accountCode: true, amount: true } }).then((rows) => rows.map((r) => [r.sourceLine, r.accountCode, r.amount.toFixed(6)])),
      [[2, '001', '9999999999999.999999'], [3, '002', '-9999999999999.999999']]);
    assert.deepEqual((await ok(await upload('import', csv, review))).value, observed);
    const ledgerBatch = await db.clientLedgerBatch.findFirstOrThrow({ where: { engagementId, bookId: null, id: streamRiskBatch } });
    const ledgerDecision = `${origin}/api/ui/gl-sources/${ledgerBatch.id}/acceptance`;
    const inspectGL = (headers = reviewer) => read(ledgerDecision, headers).then(ok);
    const approveGL = (revision: string, headers = reviewer, extra = {}) =>
      write(ledgerDecision, { revision, evidenceReference: '  Independent GL workpaper 420  ', ...extra }, headers);
    assert.equal((await read(ledgerDecision.replace(ledgerBatch.id, randomUUID()))).status, 403);
    const initialGL = await inspectGL();
    assert.equal(initialGL.canAccept, true);
    assert.equal(initialGL.selected, null);
    assert.equal(initialGL.sourceHash, ledgerBatch.normalizedDatasetDigest);
    assert.equal((await approveGL(initialGL.revision, reviewer, { evidenceReference: '  ' })).status, 400);
    assert.equal((await approveGL(initialGL.revision, reviewer, { reviewed: false })).status, 409);
    const eligible = await ok(await readReview());
    assert.equal(eligible.canAccept, true);
    assert.equal(eligible.receipt, null);
    assert.equal(eligible.selected, null);
    const previous = await ok(await readReview(second));
    assert.equal((await accept(pendingReview.revision)).status, 409);
    assert.equal((await accept(eligible.revision, sourceId, reviewer, { reviewed: false })).status, 409);
    assert.equal((await accept(eligible.revision, sourceId, reviewer, { evidenceReference: ' ' })).status, 400);
    assert.equal((await accept(eligible.revision, sourceId, xsrf)).status, 403);
    // Even if promoted to a reviewer, the original importer cannot approve their own data.
    await db.membership.update({ where: { userId_engagementId: { userId: fixtureUser, engagementId } }, data: { role: 'REVIEWER' } });
    const promoted = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'FIELDWORK_FINALIZE' } });
    const importer = await inspectGL(xsrf);
    assert.match(importer.blocker, /other than the source importer/);
    assert.equal((await approveGL(importer.revision, xsrf)).status, 403);
    const own = await ok(await readReview(sourceId, xsrf));
    assert.match(own.blocker, /other than the source importer/);
    assert.equal((await accept(own.revision, sourceId, xsrf)).status, 403);
    await db.roleGrant.update({ where: { id: promoted.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await db.membership.update({ where: { userId_engagementId: { userId: fixtureUser, engagementId } }, data: { role: 'PREPARER' } });
    const hold = await db.engagementHold.create({ data: { id: randomUUID(), engagementId, firmId, clientId,
      kind: 'PROFESSIONAL', reason: 'Test hold', createdAt: new Date() } });
    assert.equal((await inspectGL()).canAccept, false);
    assert.equal((await approveGL(initialGL.revision)).status, 409);
    assert.equal((await ok(await readReview())).canAccept, false);
    assert.equal((await accept(eligible.revision)).status, 409);
    await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
    assert.equal(await db.periodSourceDecision.count(), 0);
    const refreshed = await ok(await readReview());
    // Source acceptance and reporting-period activation are different decisions.
    const selectedPeriod = () => db.clientReportingPeriod.findFirstOrThrow({
      where: { id: refreshed.periodId, firmId, clientId },
      select: { id: true, status: true, revision: true },
    });
    const beforeAcceptance = await selectedPeriod();
    assert.equal(beforeAcceptance.status, 'DRAFT');
    const race = await Promise.all([accept(refreshed.revision), accept(refreshed.revision)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
    const accepted = (await ok(race.find(r => r.status === 200)!)).value;
    const acceptedDecision = await db.periodSourceDecision.findUniqueOrThrow({ where: { id: accepted } });
    assert.equal(acceptedDecision.periodId, beforeAcceptance.id);
    assert.equal(acceptedDecision.sourceIdentityHash, refreshed.sourceHash);
    assert.deepEqual(await selectedPeriod(), beforeAcceptance, 'accepting this trial balance must not activate its reporting period');
    const mappingUrl = origin + '/api/ui/datasets/' + sourceId;
    const memoryUrl = mappingUrl + '/mapping-memory';
    assert.equal((await read(memoryUrl.replace(sourceId, randomUUID()))).status, 403);
    const memory = await ok(await read(memoryUrl));
    assert.equal(memory.sourceMappingVersionId, null);
    assert.deepEqual(memory.proposals.map((p: { status: string }) => p.status), ['NEW_ACCOUNT', 'NEW_ACCOUNT']);
    const profitFixture = process.env['RUN_PERIOD_PROFIT'] === '1';
    const creditSection = profitFixture ? 'INCOME' : 'EQUITY';
    const taxonomy = await db.taxonomyVersion.create({ data: { firmId, name: 'tax-v1', version: 1, createdBy: fixtureUser,
      lines: { create: [{ code: 'CASH', label: 'Cash', statementSection: 'ASSETS', sortOrder: 1 },
        { code: 'CAP', label: 'Capital', statementSection: creditSection, sortOrder: 2 }] } } });
    const allocations = [{ accountCode: '001', destination: 'cash', section: 'assets' },
      { accountCode: '002', destination: 'CAP', section: creditSection }];
    const makeDraft = (changes = allocations, headers = xsrf, dataset = sourceId) =>
      write(mappingUrl.replace(sourceId, dataset) + '/draft-mapping', { taxonomyVersion: 'tax-v1', allocations: changes }, headers);
    assert.equal((await makeDraft()).status, 400);
    await db.taxonomyVersion.update({ where: { id: taxonomy.id }, data: {
      status: 'APPROVED', approvedBy: reviewerId, approvedAt: new Date() } });
    assert.equal((await makeDraft(allocations, reviewer)).status, 403);
    assert.equal((await makeDraft(allocations, xsrf, second)).status, 400);
    assert.equal((await makeDraft(allocations.slice(1))).status, 400);
    assert.equal((await makeDraft([...allocations, ...allocations])).status, 400);
    assert.equal((await makeDraft(allocations.map(a => ({ ...a, section: 'ASSETS' })))).status, 400);
    const createdMappings = await Promise.all([makeDraft().then(ok), makeDraft().then(ok)]);
    assert.deepEqual(createdMappings[0], createdMappings[1]);
    const mappingId = createdMappings[0].value;
    const { decodePlan } = await import('../../ui/src/app/features/audit/plan-contracts.js');
    // Isolate planning requests from the intake server's rate-limit and revocation checks.
    const planningServer = await listen();
    planningApp = planningServer.application;
    const auditPlanUrl = planningServer.origin + '/api/ui/engagements/' + engagementId + '/audit-plan';
    const selectedPlan = auditPlanUrl + '?mappingId=' + mappingId;
    assert.equal((await read(selectedPlan)).status, 409);
    assert.equal((await read(auditPlanUrl + '?mappingId=' + randomUUID())).status, 403);
    assert.equal((await read(auditPlanUrl.replace(engagementId, other))).status, 403);
    assert.equal(decodePlan(await ok(await read(auditPlanUrl)), 'draft').materialitySource, null);
    const mapping = await db.periodMapping.findUniqueOrThrow({ where: { id: mappingId }, include: { allocations: true } });
    assert.deepEqual([mapping.version, mapping.chartId, mapping.decisionId, mapping.allocations.length], [1, chartId, accepted, 2]);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PERIOD_MAPPING_CREATED' } }), 1);
    await assert.rejects(db.periodMapping.update({ where: { id: mappingId }, data: { version: 2 } }));
    await assert.rejects(db.periodMappingAllocation.create({ data: { ...mapping.allocations[0]!, destinationCode: 'OTHER' } }));
    await assert.rejects(db.periodMappingAllocation.deleteMany({ where: { mappingId } }));
    const approval = { mappingId, reviewRevision: mapping.reviewRevision, reviewedAt: new Date() };
    await assert.rejects(db.periodMappingReview.create({ data: { ...approval, reviewedByUserId: fixtureUser } }));
    const nextMemory = memoryUrl.replace(sourceId, second);
    assert.equal((await ok(await read(nextMemory))).sourceMappingVersionId, null);
    const approvalUrl = origin + '/api/ui/accounting/mappings/' + mappingId + '/approval';
    const preparerView = await ok(await read(approvalUrl));
    assert.equal(preparerView.canApprove, false);
    assert.equal((await write(approvalUrl, { revision: preparerView.revision })).status, 403);
    const partnerView = await ok(await read(approvalUrl, reviewer));
    assert.equal(partnerView.canApprove, true);
    assert.equal((await write(approvalUrl, { revision: preparerView.revision }, reviewer)).status, 409);
    assert.equal((await write(approvalUrl, { revision: partnerView.revision, reviewed: false }, reviewer)).status, 409);
    const approveDraft = () => write(approvalUrl, { revision: partnerView.revision }, reviewer);
    const legacy = approvalUrl.replace(/approval$/, 'approve');
    const approveVersion = (version: number) => write(legacy, { revision: partnerView.revision, version }, reviewer);
    assert.equal((await approveVersion(0)).status, 400);
    assert.equal((await approveVersion(2)).status, 409);
    const decisions = await Promise.all([approveVersion(1), approveDraft()]);
    assert.deepEqual(decisions.map(d => d.status).sort(), [200, 409]);
    const outcome = (await ok(decisions.find(d => d.status === 200)!)).value;
    const approved = await ok(await read(approvalUrl, reviewer));
    assert.deepEqual(outcome, decisions[0]!.status === 200 ? true : approved);
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.reviewerId, reviewerId);
    assert.deepEqual(await ok(await read(approvalUrl, reviewer)), approved);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PERIOD_MAPPING_APPROVED' } }), 1);
    await assert.rejects(db.periodMappingReview.delete({ where: { mappingId } }));
    const journeys = {
      nativeMateriality: ['Native reviewed period materiality receipt', 'dist/parity-native-reviewed-materiality'],
      context: ['Select the reviewed audit planning context', 'dist/parity-planning'],
      assessment: ['Review an account risk band', 'dist/parity-assessment'],
      routing: ['Review red risk routing', 'dist/parity-routing'],
      link: ['Review procedure risk links', 'dist/parity-link'],
    } as const;
    const planningBrowser = async (journey: keyof typeof journeys = 'context') => {
      const nativeLink = journey === 'link' && process.env['RUN_NATIVE_PROCEDURE_RISK_BROWSER'] === '1';
      if (journey === 'nativeMateriality' ? process.env['RUN_NATIVE_MATERIALITY_BROWSER'] !== '1' : !nativeLink && process.env['RUN_PLANNING_BROWSER'] !== '1') return;
      // Each browser journey signs in against its own rate-limited test application.
      const browserServer = await listen();
      const [name, output] = journeys[journey];
      try {
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
            '--grep', name, '--output', output], {
            env: { ...process.env, PLANNING_FIXTURE: '1', PLANNING_OWNER_ID: reviewerId, INTAKE_FIXTURE_ORIGIN: browserServer.origin,
              INTAKE_FIXTURE_ID: engagementId, INTAKE_MAPPING_ID: mappingId }, stdio: 'inherit',
          });
          child.once('error', reject);
          child.once('exit', code => code === 0 ? done() : reject(new Error('Planning browser verification failed')));
        });
      } finally { await browserServer.application.close(); }
    };
    if (profitFixture) {
      const { decodePlanningFields, decodePlanningState, decodePlanningPreview, decodePlanningReceipt } =
        await import('../../ui/src/app/features/audit/planning-command-contracts.js');
      const root = auditPlanUrl + '/commands/';
      await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'MATERIALITY_MANAGE' } });
      await db.membership.update({ where: { userId_engagementId: { userId: fixtureUser, engagementId } }, data: { role: 'REVIEWER' } });
      await planningBrowser('nativeMateriality');
      const partnerId = randomUUID();
      await db.user.create({ data: { id: partnerId, role: 'APPROVER', displayName: 'Planning Partner', email: 'planning-partner@example.test' } });
      await db.membership.create({ data: { ...assignment, userId: partnerId, engagementId, role: 'APPROVER' } });
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: partnerId, grade: 'ENGAGEMENT_PARTNER',
        effectiveFrom: new Date('2020-01-01'), assignedBy: fixtureUser } });
      await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        userId: partnerId, staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER',
        assignedAt: new Date(), assignedByUserId: fixtureUser } });
      for (const capability of ['ENGAGEMENT_READ','MATERIALITY_APPROVE']) {
        await db.roleGrant.create({ data: { ...grant, userId: partnerId, engagementId, capability } });
      }
      const partnerSession = (await createStaffSession(partnerId)).sessionToken;
      const xsrfToken = staffXsrfToken(partnerSession);
      const partner = { cookie: 'auditsphere_session=' + partnerSession + '; XSRF-TOKEN=' + xsrfToken, 'x-xsrf-token': xsrfToken };
      const state = decodePlanningState(await ok(await read(root + 'state?action=CALCULATE_MATERIALITY')), 'profit');
      const item = { description: 'One-off gain', amount: '-0.000001', reason: 'Exclude exceptional proceeds' };
      const calculate = { benchmarkKind: 'PROFIT_BEFORE_TAX', ratePercent: '5', performancePercent: '75',
        trivialPercent: '5', rationale: 'Use recurring profit', periodAdjustments: [item] };
      const fields = decodePlanningFields({ action: 'CALCULATE_MATERIALITY', calculate }, 'profit');
      const body = { fields, requestId: randomUUID(), reviewBasis: state.reviewBasis, reviewed: false, expectedRequestHash: null };
      const preview = (patch: object) => write(root + 'preview', { ...body, fields: { ...fields, calculate: { ...fields.calculate, ...patch } } });
      for (const patch of [{ benchmarkKind: 'TOTAL_ASSETS' }, ...['0', '0.0000001'].map(amount => ({ periodAdjustments: [{ ...item, amount }] })),
        { periodAdjustments: [{ ...item, approvedBy: partnerId }] }]) assert.equal((await preview(patch)).status, 400);
      const loss = decodePlanningPreview((await ok(await preview({ periodAdjustments: [{ ...item, amount: "-9999999999999.999999" }] }))).value, "loss");
      assert.equal(loss.state.canProceed, false);
      const review = decodePlanningPreview((await ok(await preview({}))).value, 'profit');
      const submit = { ...body, fields: review.canonicalInput, reviewed: true, expectedRequestHash: review.requestHash };
      const changed = { ...fields.calculate, periodAdjustments: [{ ...item, reason: 'Different justification' }] };
      assert.equal((await write(root + 'actions', { ...submit, fields: { ...fields, calculate: changed } })).status, 409);
      const receipt = decodePlanningReceipt((await ok(await write(root + 'actions', submit))).value, 'profit');
      assert.equal(receipt.result.materiality?.benchmarkAmount, '9999999999999.999998');
      const originalId = receipt.result.resultId;
      await db.roleGrant.create({ data: { ...grant, userId: reviewerId, engagementId, capability: 'MATERIALITY_MANAGE' } });
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: reviewerId, grade: 'AUDIT_MANAGER',
        effectiveFrom: new Date('2020-01-01'), assignedBy: fixtureUser } });
      await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        userId: reviewerId, staffingLevel: 'AUDIT_MANAGER', membershipRole: 'REVIEWER',
        assignedAt: new Date(), assignedByUserId: fixtureUser } });
      const rounding = decodePlanningState(await ok(await read(root + 'state?action=ROUND_MATERIALITY&assessmentId=' + originalId, reviewer)), 'round');
      assert.deepEqual(rounding.periodAdjustments, [item]);
      const round = { ...body, requestId: randomUUID(), reviewBasis: rounding.reviewBasis,
        fields: decodePlanningFields({ action: 'ROUND_MATERIALITY', round: { assessmentId: originalId, planningMateriality: '501000000000',
          tolerableError: '375000000000', sadThreshold: '25000000000', rationale: 'Practical boundaries' } }, 'round') };
      const manager = decodePlanningPreview((await ok(await write(root + 'preview', round, reviewer))).value, 'manager');
      const assessmentId = decodePlanningReceipt((await ok(await write(root + 'actions', { ...round, reviewed: true,
        expectedRequestHash: manager.requestHash }, reviewer))).value, 'manager').result.resultId;
      assert.equal((await write(planningServer.origin + '/api/ui/materiality/' + assessmentId + '/approve', {}, partner)).status, 400);
      const approval = decodePlanningState(await ok(await read(root + 'state?action=APPROVE_MATERIALITY&assessmentId=' + assessmentId, partner)), 'approval');
      assert.deepEqual(approval.periodAdjustments, [item]);
      const approve = { ...body, requestId: randomUUID(), reviewBasis: approval.reviewBasis,
        fields: decodePlanningFields({ action: 'APPROVE_MATERIALITY', approve: { assessmentId } }, 'approval') };
      const exact = decodePlanningPreview((await ok(await write(root + 'preview', approve, partner))).value, 'partner');
      const approvedReceipt = decodePlanningReceipt((await ok(await write(root + 'actions', { ...approve, reviewed: true,
        expectedRequestHash: exact.requestHash }, partner))).value, 'partner');
      assert.equal(approvedReceipt.result.materiality?.approvedByUserId, partnerId);
      return;
    }
    // Exact independently reviewed mapping, at the approval generation before later GL changes.
    // Keep large sections in separate async control-flow graphs for the Bun TypeScript checker.
    const statementsServer = await listen();
    const exerciseStatements = async () => {
      const statements = statementsServer.origin + '/api/ui/engagements/' + engagementId + '/statements';
      const contextsUrl = statements + '/contexts';
      const workspaceUrl = statements + '/workspace';
      const splitUrl = statements + '/split';
      const query = (params: Record<string, string>) => '?' + new URLSearchParams(params).toString();
      const exact = { mappingId, section: 'position', page: '1', filter: '' };
      const refusal = async (response: Response, status: number, code?: string) => {
        assert.equal(response.status, status, await response.clone().text());
        if (code) assert.equal((await response.json()).code, code);
      };
      const source = await db.periodDataset.findUniqueOrThrow({ where: { id: sourceId }, include: { period: true } });
      const sourceDecision = await db.periodSourceDecision.findUniqueOrThrow({ where: { id: accepted } });
      const approvedMapping = await db.periodMappingReview.findUniqueOrThrow({ where: { mappingId } });
      assert.equal(approvedMapping.reviewedByUserId, reviewerId);
      assert.notEqual(approvedMapping.reviewedByUserId, mapping.createdByUserId);
      assert.equal(source.importState, 'SEALED');
      assert.equal(sourceDecision.sourceIdentityHash, source.normalizedDatasetDigest);
      assert.equal(approved.mappingGeneration, approved.inputGeneration);
      await refusal(await read(contextsUrl, {}), 401, 'session.unavailable');
      await refusal(await read(contextsUrl.replace(engagementId, other)), 403, 'scope.denied');
      await refusal(await read(workspaceUrl.replace(engagementId, other) + query(exact)), 403, 'scope.denied');
      await refusal(await read(splitUrl.replace(engagementId, other) + query({ mappingId })), 403, 'scope.denied');
      const catalogue = await ok(await read(contextsUrl));
      assert.equal(catalogue.length, 1);
      assert.deepEqual(await ok(await read(contextsUrl, reviewer)), catalogue);
      assert.deepEqual(catalogue[0], { engagementId, clientId, mappingId, mappingVersion: 1, datasetId: sourceId,
        datasetRevision: Number(source.revision), periodId: source.periodId, bookId: source.bookId, periodStart: '2025-01-01',
        periodEnd: '2025-12-31', basis: source.period.basis, currency: 'QAR', legalEntityKey: sourceDecision.entity,
        datasetDigest: source.normalizedDatasetDigest, eligible: true, blocker: null, nativeMappedBalancesOnly: true });
      const position = await ok(await read(workspaceUrl + query(exact)));
      assert.equal(position.nativeMappedBalancesOnly, true);
      assert.deepEqual([position.basis.engagementId, position.basis.clientId, position.basis.mappingId,
        position.basis.mappingVersion, position.basis.datasetId, position.basis.datasetDigest, position.basis.generation, position.basis.reviewerId],
        [engagementId, clientId, mappingId, 1, sourceId, source.normalizedDatasetDigest, approved.inputGeneration, reviewerId]);
      assert.match(position.basis.revision, /^[0-9a-f]{64}$/);
      assert.equal(position.section, 'position');
      assert.equal(position.balances, true);
      assert.equal(position.total, '0.000000');
      assert.deepEqual([position.page, position.pageSize, position.lineCount, position.filteredCount], [1, 25, 2, 2]);
      assert.deepEqual(position.lines.map((line: { destinationCode: string; statementSection: string; amount: string }) =>
        [line.destinationCode, line.statementSection, line.amount]), [['CASH', 'ASSETS', '9999999999999.999999'], ['CAP', 'EQUITY', '9999999999999.999999']]);
      for (const line of position.lines) {
        assert.equal(line.priorAmount, null);
        assert.equal(line.variance, null);
        assert.equal(line.percentageVariance, null);
        assert.equal(line.procedureCount, null);
        assert.notEqual(line.riskBand, 'Green');
        assert.notEqual(line.reviewStatus, 'REVIEWED');
      }
      assert.deepEqual(await ok(await read(workspaceUrl + query(exact))), position);
      const filtered = await ok(await read(workspaceUrl + query({ ...exact, filter: 'Cash' })));
      assert.equal(filtered.basis.revision, position.basis.revision);
      assert.equal(filtered.filteredCount, 1);
      assert.equal(filtered.lines[0].destinationCode, 'CASH');
      const split = await ok(await read(splitUrl + query({ mappingId })));
      assert.equal(split.nativeMappedBalancesOnly, true);
      assert.equal(split.basis.revision, position.basis.revision);
      assert.equal(split.section, 'split');
      assert.equal(split.financialPosition?.currentTotal, position.total);
      assert.equal(split.financialPosition?.priorTotal, null);
      assert.ok(split.profitOrLoss === null || split.profitOrLoss.lines.length === 0);
      const contributions = statements + '/contributions';
      const contribution = { mappingId, section: 'position', destination: 'CASH', statementSection: 'ASSETS',
        revision: position.basis.revision, page: '1', procedurePage: '1' };
      const account = await ok(await read(contributions + query(contribution)));
      assert.equal(account.nativeMappedBalancesOnly, true);
      assert.equal(account.basis.revision, position.basis.revision);
      assert.equal(account.lineTotal, '9999999999999.999999');
      assert.equal(account.accountCount, 1);
      assert.deepEqual(account.accounts, [{ accountCode: '001', accountName: 'Cash', amount: '9999999999999.999999' }]);
      assert.equal(account.procedureCount, null);
      assert.equal(account.procedures, null);
      await refusal(await read(contributions + query({ ...contribution, revision: '0'.repeat(64) })), 409, 'revision.stale');
      await refusal(await read(contributions.replace(engagementId, other) + query(contribution)), 403, 'scope.denied');
      const foreignMapping = randomUUID();
      await refusal(await read(workspaceUrl + query({ ...exact, mappingId: foreignMapping })), 403, 'scope.denied');
      await refusal(await read(splitUrl + query({ mappingId: foreignMapping })), 403, 'scope.denied');
      // The original bare drilldown returns only current, independently reviewed unadjusted lines.
      const legacyDrill=await ok(await read(statements));
      assert.deepEqual([legacyDrill.nativeUnadjustedStatementOnly,legacyDrill.engagementId,
        legacyDrill.mappingVersionId,legacyDrill.mappingVersion,legacyDrill.datasetDigest,legacyDrill.currency,legacyDrill.balances],
        [true,engagementId,mappingId,1,source.normalizedDatasetDigest,'QAR',true]);
      assert.deepEqual(legacyDrill.financialPosition.lines.map((x:{destinationCode:string;statementSection:string;amount:string;sourceAccountCount:number;sourceAccounts:string[];procedures:null})=>
        [x.destinationCode,x.statementSection,x.amount,x.sourceAccountCount,x.sourceAccounts,x.procedures]),
        [['CASH','ASSETS','9999999999999.999999',1,['001'],null],['CAP','EQUITY','9999999999999.999999',1,['002'],null]]);
      assert.equal(legacyDrill.financialPosition.total,'0.000000');
      assert.deepEqual(legacyDrill.profitOrLoss.lines,[]);
      await refusal(await read(statements.replace(engagementId,other)),403,'scope.denied');
      await refusal(await read(statements,{}),401,'session.unavailable');
      // The original CSV endpoint exports the actual current, independently reviewed mapped basis.
      const exportPath=statements+'/export';
      const exportBody={revision:position.basis.revision,mappingId};
      // This is a read/export despite POST; don't synthesize reviewed mutation fields via the generic helper.
      const csv188=(body:object,headers:Record<string,string>=xsrf,url=exportPath)=>fetch(url,{method:'POST',headers:{...headers,
        'content-type':'application/json'},body:JSON.stringify(body)});
      await refusal(await csv188({revision:'0'.repeat(64),mappingId}),409,'revision.stale');
      await refusal(await csv188({...exportBody,mappingId:foreignMapping}),403,'scope.denied');
      await refusal(await csv188(exportBody,xsrf,exportPath.replace(engagementId,other)),403,'scope.denied');
      await refusal(await csv188(exportBody,{}),401,'session.unavailable');
      await refusal(await csv188(exportBody,{cookie:xsrf.cookie}),403,'csrf.invalid');
      const csvResponse188=await csv188(exportBody);
      assert.equal(csvResponse188.status,200,await (csvResponse188.ok?Promise.resolve(''):csvResponse188.clone().text()));
      assert.match(csvResponse188.headers.get('content-type')??'',/^text\/csv;\s*charset=utf-8/i);
      assert.equal(csvResponse188.headers.get('cache-control'),'no-store');
      assert.match(csvResponse188.headers.get('content-disposition')??'',/^attachment;/i);
      assert.ok((csvResponse188.headers.get('content-disposition')??'').includes('auditsphere-statements-'+engagementId+'-'+mappingId+'.csv'));
      assert.equal(csvResponse188.headers.get('x-statement-basis'),exportBody.revision);
      assert.equal(csvResponse188.headers.get('x-mapping-id'),mappingId);
      assert.equal(csvResponse188.headers.get('x-engagement-id'),engagementId);
      const exported188bytes=Buffer.from(await csvResponse188.arrayBuffer());
      assert.equal(csvResponse188.headers.get('x-content-sha256'),createHash('sha256').update(exported188bytes).digest('hex'));
      const exported188=exported188bytes.toString('utf8');
      const rows188=exported188.split('\r\n');
      assert.deepEqual(rows188.slice(0,1),['engagement_id,mapping_id,mapping_version,dataset_id,dataset_digest,basis_revision,period_start,period_end,currency,statement,line,section,account_code,account_name,contribution,line_total,statement_total']);
      assert.equal(rows188.at(-1),'');
      assert.equal(rows188.length,4);
      const csv188Prefix='"'+engagementId+'","'+mappingId+'","1","'+sourceId+'","'+source.normalizedDatasetDigest+'","'+
        position.basis.revision+'","2025-01-01","2025-12-31","QAR","position",';
      assert.equal(rows188[1],csv188Prefix+'"CASH","ASSETS","001","Cash",9999999999999.999999,9999999999999.999999,0.000000');
      assert.equal(rows188[2],csv188Prefix+'"CAP","EQUITY","002","Capital",9999999999999.999999,9999999999999.999999,0.000000');
      // Authorizations are actor-bound. The reviewer sees the same signed amounts only with a fresh personal basis.
      await refusal(await csv188(exportBody,reviewer),409,'revision.stale');
      const reviewDrill188=await ok(await read(statements,reviewer));
      assert.match(reviewDrill188.basisRevision,/^[0-9a-f]{64}$/);
      assert.notEqual(reviewDrill188.basisRevision,exportBody.revision);
      const reviewExport188=await csv188({mappingId,revision:reviewDrill188.basisRevision},reviewer);
      assert.equal(reviewExport188.status,200);
      assert.equal(reviewExport188.headers.get('x-statement-basis'),reviewDrill188.basisRevision);
      assert.equal(await reviewExport188.text(),exported188.replaceAll(exportBody.revision,reviewDrill188.basisRevision));
      if (process.env['RUN_NATIVE_STATEMENT_EXPORT_BROWSER']==='1') {
        await new Promise<void>((done,reject)=>{
          const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
            env:{...process.env,NATIVE_STATEMENT_EXPORT_ORIGIN:statementsServer.origin,NATIVE_STATEMENT_EXPORT_ENGAGEMENT_ID:engagementId,
              NATIVE_STATEMENT_EXPORT_STAFF_COOKIE:xsrf.cookie,NATIVE_STATEMENT_EXPORT_MAPPING_ID:mappingId},stdio:'inherit',
          });
          child.once('error',reject);
          child.once('exit',code=>code===0?done():reject(new Error('Native mapped-statement export browser verification failed.')));
        });
      }
      if (process.env['RUN_STATEMENT_BASIS_BROWSER'] === '1') {
        const staffCookie = xsrf.cookie.split(';')[0]!;
        assert.match(staffCookie, /^auditsphere_session=.+$/);
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
            env: { ...process.env, STATEMENT_BASIS_ORIGIN: statementsServer.origin, STATEMENT_BASIS_STAFF_COOKIE: staffCookie,
              STATEMENT_BASIS_ENGAGEMENT_ID: engagementId, STATEMENT_BASIS_MAPPING_ID: mappingId }, stdio: 'inherit',
          });
          child.once('error', reject);
          child.once('exit', code => code === 0 ? done() : reject(new Error('Mapped statement basis browser verification failed.')));
        });
      }
      assert.deepEqual(await db.periodMappingReview.findUniqueOrThrow({ where: { mappingId } }), approvedMapping);
      assert.deepEqual(await db.periodSourceDecision.findUniqueOrThrow({ where: { id: accepted } }), sourceDecision);
    };
    try { await exerciseStatements(); } finally { await statementsServer.application.close(); }
    const planView = decodePlan(await ok(await read(selectedPlan)), 'plan');
    assert.deepEqual(planView, decodePlan(await ok(await read(auditPlanUrl)), 'implicit'));
    assert.equal(planView.materialityContexts.length, 1);
    assert.equal(planView.materialityContexts[0]?.eligible, true);
    assert.equal(planView.materialitySource?.datasetId, sourceId);
    assert.equal(planView.materialitySource?.mappingVersionId, mappingId);
    assert.equal(planView.materialitySource?.options.find(o => o.kind === 'TOTAL_ASSETS')?.amount, '9999999999999.999999');
    assert.equal(planView.materialitySource?.options.find(o => o.kind === 'REVENUE')?.amount, null);
    assert.equal(planView.canApproveMateriality, false);
    assert.equal(planView.canCalculateMateriality, false);
    const planningUrl = auditPlanUrl + '/commands/';
    const calculateState = planningUrl + 'state?action=CALCULATE_MATERIALITY';
    assert.equal((await read(calculateState)).status, 403);
    const calculatorGrant = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'MATERIALITY_MANAGE' } });
    const calculatorMember = { userId_engagementId: { userId: fixtureUser, engagementId } };
    await db.membership.update({ where: calculatorMember, data: { role: 'REVIEWER' } });
    const identifyUrl = planningUrl + 'state?action=CREATE_RISK';
    assert.equal((await read(identifyUrl)).status, 403);
    const riskGrant = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'RISK_MANAGE' } });
    await planningBrowser();
    if (process.env['RUN_PLANNING_BROWSER'] !== '1') await planningBrowser('nativeMateriality');
    const partnerId = randomUUID();
    const exercisePlanningCommands = async () => {
      const { decodePlanningFields, decodePlanningState, decodePlanningPreview, decodePlanningReceipt, decodePlanningLookup } =
        await import('../../ui/src/app/features/audit/planning-command-contracts.js');
      const riskState = decodePlanningState(await ok(await read(identifyUrl)), 'identify');
      assert.equal(riskState.canProceed, true);
      assert.equal(riskState.source?.datasetId, sourceId);
      assert.equal(riskState.source?.mappingVersion, '1');
      assert.equal(riskState.source?.datasetDigest, planView.materialitySource!.datasetDigest);
      assert.equal((await read(identifyUrl + '&assessmentId=' + randomUUID())).status, 400);
      // Same boundary case as AuditPlanningCommandReceiptApiTests.ArabicMultilineCanonicalPreviewAndReceiptRemainExactOverHttp.
      const narrative = 'مراجعة\r\n\t' + 'ع'.repeat(3991);
      assert.equal(narrative.length, 4000);
      const identified = { area: 'النقد', assertion: 'الوجود', description: narrative,
        drivers: narrative, significanceDecision: 'SIGNIFICANT', response: narrative, controlsConsidered: narrative };
      const riskInput = { requestId: randomUUID(), reviewBasis: riskState.reviewBasis, reviewed: false, expectedRequestHash: null,
        fields: decodePlanningFields({ action: 'CREATE_RISK', createRisk: identified }, 'risk') };
      const riskPreview = (patch: object) => write(planningUrl + 'preview', { ...riskInput,
        fields: { ...riskInput.fields, createRisk: { ...identified, ...patch } } });
      for (const patch of [{ assertion: ' ' }, { drivers: '' }, { response: 'x'.repeat(4001) }, { severity: 'Normal' }, { significanceDecision: 'RED' }])
        assert.equal((await riskPreview(patch)).status, 400);
      const reviewedRisk = decodePlanningPreview((await ok(await riskPreview({ area: ' ' + identified.area + ' ' }))).value, 'risk');
      assert.equal(reviewedRisk.materialityOutcome, null);
      assert.deepEqual(reviewedRisk.canonicalInput.createRisk, identified);
      assert.equal(await db.riskItem.count({ where: { engagementId, title: identified.area } }), 0);
      const publishRisk = { ...riskInput, reviewed: true, expectedRequestHash: reviewedRisk.requestHash };
      const riskActions = planningUrl + 'actions';
      assert.equal((await write(riskActions, { ...publishRisk, fields: { ...riskInput.fields,
        createRisk: { ...identified, significanceDecision: 'NORMAL' } } })).status, 409);
      const auditFilter = { engagementId, actorId: fixtureUser, action: 'RISK_CREATED' };
      const beforeRisk = await db.auditEvent.count({ where: auditFilter });
      const [savedRisk, replayRisk] = await Promise.all([write(riskActions, publishRisk).then(ok), write(riskActions, publishRisk).then(ok)]);
      assert.deepEqual(savedRisk, replayRisk);
      assert.equal(await db.auditEvent.count({ where: auditFilter }), beforeRisk + 1);
      const riskReceipt = decodePlanningReceipt(savedRisk.value, 'risk');
      const identifiedId = riskReceipt.result.resultId;
      assert.equal(riskReceipt.result.risk?.description, narrative);
      assert.equal(riskReceipt.preview.canonicalInput.createRisk?.controlsConsidered, narrative);
      assert.equal(riskReceipt.result.risk?.controlsConsidered, identified.controlsConsidered);
      assert.equal(riskReceipt.result.risk?.band, null);
      const bandStateUrl = planningUrl + 'state?action=ASSESS_RISK&riskId=' + identifiedId;
      const premature = decodePlanningState(await ok(await read(bandStateUrl)), 'before approval');
      assert.equal(premature.canProceed, false);
      assert.equal(premature.risk?.assessmentId, null);
      const recoveryUrl = planningUrl + 'receipts/' + riskInput.requestId + '?requestHash=' + reviewedRisk.requestHash;
      assert.deepEqual(decodePlanningLookup(await ok(await read(recoveryUrl)), 'risk').receipt, riskReceipt);
      const riskPlan = decodePlan(await ok(await read(auditPlanUrl)), 'risk');
      assert.equal(riskPlan.canCreateRisk, true);
      assert.equal(riskPlan.routing.find(r => r.riskId === identifiedId)?.response, identified.response);
      assert.deepEqual(riskPlan.risks.filter(r => r.id === identifiedId), [{ id: identifiedId, accountArea: identified.area,
        description: identified.description, assertion: identified.assertion, severity: 'Significant', status: 'IDENTIFIED' }]);
      assert.equal(riskPlan.routing.find(r => r.riskId === identifiedId)?.significanceDecision, 'SIGNIFICANT');
      assert.equal(await db.riskItem.count({ where: { engagementId, title: identified.area } }), 1);
      await assert.rejects(db.riskItem.update({ where: { id: identifiedId }, data: { significanceDecision: 'NORMAL' } }), /append-only/);
      // The full comparison journey creates its second selection in Chromium. The
      // standalone journey needs the same real origin without either legacy build.
      if (process.env['RUN_NATIVE_PROCEDURE_RISK_BROWSER'] === '1' && process.env['RUN_PLANNING_BROWSER'] !== '1') {
        const state = decodePlanningState(await ok(await read(identifyUrl)), 'standalone risk origin');
        const draft = { ...riskInput, requestId: randomUUID(), reviewBasis: state.reviewBasis,
          fields: decodePlanningFields({ action: 'CREATE_RISK', createRisk: {
            area: 'Cash deposits', assertion: 'Completeness', description: 'Unrecorded cash receipts',
            drivers: 'Manual entry', significanceDecision: 'NORMAL', response: 'Trace bank deposits',
            controlsConsidered: 'Review the deposit register' } }, 'standalone risk') };
        const proposal = decodePlanningPreview((await ok(await write(planningUrl + 'preview', draft))).value, 'cash risk');
        const created = decodePlanningReceipt((await ok(await write(riskActions, {
          ...draft, expectedRequestHash: proposal.requestHash, reviewed: true }))).value, 'cash risk');
        assert.equal(created.preview.canonicalInput.createRisk?.area, 'Cash deposits');
      }
      await db.roleGrant.update({ where: { id: riskGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      assert.equal((await read(recoveryUrl)).status, 403);
      assert.equal((await write(riskActions, publishRisk)).status, 403);
      const pins = { mappingId, expectedDatasetId: sourceId, expectedMappingVersion: '1',
        expectedDatasetDigest: planView.materialitySource!.datasetDigest };
      const exactUrl = calculateState + '&' + new URLSearchParams(pins);
      assert.equal((await read(calculateState + '&mappingId=' + mappingId)).status, 400);
      assert.equal((await read(exactUrl.replace(pins.expectedDatasetDigest, 'a'.repeat(64)))).status, 409);
      const state = decodePlanningState(await ok(await read(exactUrl)), 'calculate');
      assert.equal(state.canProceed, true);
      assert.equal(state.source?.datasetId, sourceId);
      assert.equal(state.source?.mappingVersion, '1');
      const implicit = decodePlanningState(await ok(await read(calculateState)), 'implicit');
      assert.notEqual(implicit.reviewBasis, state.reviewBasis);
      const calculate = { ...pins, benchmarkKind: 'TOTAL_ASSETS', destinationCode: null, ratePercent: '1', performancePercent: '75',
        trivialPercent: '5', rationale: 'Assets reflect the engagement activity', qualitativeConsiderations: 'Sensitive debt covenant' };
      const input = { requestId: randomUUID(), reviewBasis: state.reviewBasis, reviewed: false, expectedRequestHash: null,
        fields: decodePlanningFields({ action: 'CALCULATE_MATERIALITY', calculate }, 'calculation') };
      const preview = (patch: object) => write(planningUrl + 'preview', { ...input, fields: { ...input.fields, calculate: { ...calculate, ...patch } } });
      assert.equal((await preview({ ratePercent: '0.500001' })).status, 400);
      assert.equal((await preview({ rationale: '  ' })).status, 400);
      assert.equal((await preview({ expectedDatasetId: randomUUID() })).status, 409);
      const blocked = decodePlanningPreview((await ok(await preview({ ratePercent: '1.1' }))).value, 'blocked');
      assert.equal(blocked.state.canProceed, false);
      assert.equal(blocked.materialityOutcome, null);
      const prepared = decodePlanningPreview((await ok(await preview({}))).value, 'preview');
      assert.equal(prepared.materialityOutcome?.planningMateriality, '100000000000.000000');
      assert.equal(prepared.materialityOutcome?.tolerableError, '75000000000.000000');
      assert.equal(prepared.materialityOutcome?.sadThreshold, '5000000000.000000');
      const action = { ...input, fields: prepared.canonicalInput, reviewed: true, expectedRequestHash: prepared.requestHash };
      const actions = planningUrl + 'actions';
      assert.equal((await write(actions, { ...action, fields: { ...action.fields, calculate: { ...calculate, rationale: 'Changed' } } })).status, 409);
      const [one, again] = await Promise.all([write(actions, action).then(ok), write(actions, action).then(ok)]);
      assert.deepEqual(one, again);
      const receipt = decodePlanningReceipt(one.value, 'receipt');
      const assessmentId = receipt.result.resultId;
      assert.equal(receipt.result.materiality?.rationale, calculate.rationale);
      assert.equal(receipt.result.materiality?.qualitativeConsiderations, calculate.qualitativeConsiderations);
      assert.equal(receipt.result.materiality?.mappingId, mappingId);
      const saved = await db.materialityAssessment.findUniqueOrThrow({ where: { id: assessmentId } });
      assert.equal(saved.explicitContext, true);
      assert.equal(saved.publicationId, null);
      assert.equal(saved.datasetDigest, pins.expectedDatasetDigest);
      assert.equal(saved.periodMappingId, mappingId);
      const sourceCalculateUrl = auditPlanUrl + '/materiality/calculate';
      const sourceCalculateInput = {
        ...calculate, requestId: input.requestId, reviewBasis: input.reviewBasis,
        expectedRequestHash: prepared.requestHash, reviewed: true,
      };
      assert.equal((await write(sourceCalculateUrl, calculate)).status, 400);
      assert.equal((await write(sourceCalculateUrl, { ...sourceCalculateInput, expectedRequestHash: 'a'.repeat(64) })).status, 409);
      const calculationReplay = (await ok(await write(sourceCalculateUrl, sourceCalculateInput))).value;
      assert.equal(calculationReplay.assessmentId, assessmentId);
      assert.equal(calculationReplay.state, 'DRAFT');
      assert.equal(calculationReplay.rounding, null);
      assert.equal(await db.planningReceipt.count({ where: { engagementId, requestId: input.requestId } }), 1);
      await assert.rejects(db.materialityAssessment.create({ data: { ...saved, id: randomUUID(),
        datasetDigest: 'a'.repeat(64), periodAdjustments: undefined, normalizationAdjustments: undefined } }), /exact reviewed source/);
      await assert.rejects(db.materialityAssessment.update({ where: { id: assessmentId }, data: { benchmarkRationale: 'Rewrite' } }), /immutable/);
      const current = decodePlan(await ok(await read(selectedPlan)), 'latest');
      assert.equal(current.latestCalculation?.mappingVersionId, mappingId);
      assert.equal(current.latestCalculation?.mappingVersionNumber, 1);
      assert.equal(current.latestCalculation?.assessmentId, assessmentId);
      assert.equal(current.latestCalculation?.state, 'DRAFT');
      assert.deepEqual(current.fsliStratification.map(row => [row.destinationCode, row.balance, row.band]), [
        ['CASH', '9999999999999.999999', 'RED'], ['CAP', '-9999999999999.999999', 'RED'],
      ]);
      assert.equal((await write(actions, { ...action, requestId: randomUUID() })).status, 409);
      await db.roleGrant.create({ data: { ...grant, userId: reviewerId, engagementId, capability: 'MATERIALITY_MANAGE' } });
      const beforeStaffChange = decodePlanningState(await ok(await read(exactUrl)), 'before grade');
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: reviewerId, grade: 'AUDIT_MANAGER',
        effectiveFrom: new Date('2020-01-01'), assignedBy: fixtureUser } });
      await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        userId: reviewerId, staffingLevel: 'AUDIT_MANAGER', membershipRole: 'REVIEWER',
        assignedAt: new Date(), assignedByUserId: fixtureUser } });
      assert.equal((await write(planningUrl + 'preview', { ...input, requestId: randomUUID(),
        reviewBasis: beforeStaffChange.reviewBasis })).status, 409);
      const decide = async (headers: typeof xsrf, id: string, fields: ReturnType<typeof decodePlanningFields>) => {
        const current = decodePlanningState(await ok(await read(planningUrl + 'state?action=' + fields.action + '&assessmentId=' + id, headers)), 'state');
        assert.equal(current.canProceed, true);
        assert.equal(current.source?.datasetId, sourceId);
        assert.equal(current.owners.find(o => o.userId === reviewerId)?.staffingLevel, 'AUDIT_MANAGER');
        const body = { fields, requestId: randomUUID(), reviewBasis: current.reviewBasis, reviewed: false, expectedRequestHash: null };
        const review = decodePlanningPreview((await ok(await write(planningUrl + 'preview', body, headers))).value, 'decision');
        const reviewed = { ...body, fields: review.canonicalInput, reviewed: true, expectedRequestHash: review.requestHash };
        if (review.canonicalInput.action === 'ROUND_MATERIALITY' && review.canonicalInput.round) {
          const url = planningServer.origin + '/api/ui/materiality/' + id + '/rounding';
          const { assessmentId: _pathIdentity, ...figures } = review.canonicalInput.round;
          const direct = { ...figures, requestId: body.requestId, reviewBasis: body.reviewBasis,
            expectedRequestHash: review.requestHash, reviewed: true };
          assert.equal(_pathIdentity, id);
          assert.equal((await write(url, figures, headers)).status, 400);
          assert.equal((await write(url, { ...direct, expectedRequestHash: 'a'.repeat(64) }, headers)).status, 409);
          const roundedDirect = (await ok(await write(url, direct, headers))).value;
          assert.equal(roundedDirect.state, 'DRAFT');
          const recovered = decodePlanningLookup(await ok(await read(planningUrl + 'receipts/' + body.requestId +
            '?requestHash=' + review.requestHash, headers)), 'round alias recovery').receipt;
          assert.ok(recovered);
          assert.equal(roundedDirect.effectiveAssessmentId, recovered.result.resultId);
          assert.deepEqual((await ok(await write(actions, reviewed, headers))).value, recovered);
          assert.equal(await db.planningReceipt.count({ where: { engagementId, requestId: body.requestId } }), 1);
          return recovered;
        }
        return decodePlanningReceipt((await ok(await write(actions, reviewed, headers))).value, 'decision receipt');
      };
      const rounded = await decide(reviewer, assessmentId, decodePlanningFields({ action: 'ROUND_MATERIALITY', round: {
        assessmentId, planningMateriality: '101000000000', tolerableError: '75000000000', sadThreshold: '5000000000', rationale: 'Practical boundaries' } }, 'round'));
      assert.equal(rounded.result.materiality?.calculationId, assessmentId);
      assert.equal(rounded.result.materiality?.datasetId, sourceId);
      assert.equal(rounded.result.materiality?.rationale, calculate.rationale);
      await db.user.create({ data: { id: partnerId, role: 'APPROVER', displayName: 'Planning Partner', email: 'planning-partner@example.test' } });
      await db.membership.create({ data: { ...assignment, userId: partnerId, engagementId, role: 'APPROVER' } });
      await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: partnerId, grade: 'ENGAGEMENT_PARTNER',
        effectiveFrom: new Date('2020-01-01'), assignedBy: fixtureUser } });
      const partnerAssignment = await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId,
        userId: partnerId, staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER',
        assignedAt: new Date(), assignedByUserId: fixtureUser } });
      for (const capability of ['ENGAGEMENT_READ','MATERIALITY_APPROVE']) {
        await db.roleGrant.create({ data: { ...grant, userId: partnerId, engagementId, capability } });
      }
      const partnerSession = (await createStaffSession(partnerId)).sessionToken;
      const xsrfToken = staffXsrfToken(partnerSession);
      const partner = { cookie: 'auditsphere_session=' + partnerSession + '; XSRF-TOKEN=' + xsrfToken, 'x-xsrf-token': xsrfToken };
      const effective = rounded.result.resultId;
      const approval = await decide(partner, effective, decodePlanningFields({ action: 'APPROVE_MATERIALITY', approve: { assessmentId: effective } }, 'approve'));
      assert.equal(approval.result.materiality?.state, 'APPROVED');
      assert.equal(approval.result.materiality?.approvedByUserId, partnerId);
      const lookup = await ok(await read(planningUrl + 'receipts/' + input.requestId + '?requestHash=' + prepared.requestHash));
      assert.deepEqual(decodePlanningLookup(lookup, 'lookup').receipt, receipt);
      const { createRisk, assessRiskBand, currentRisks } = await import('@auditsphere/server');
      await db.roleGrant.create({ data: { ...grant, userId: reviewerId, engagementId, capability: 'RISK_MANAGE' } });
      assert.equal((await read(bandStateUrl)).status, 403);
      assert.equal((await read(bandStateUrl.replace(identifiedId, randomUUID()), reviewer)).status, 403);
      const beforeBand = decodePlanningState(await ok(await read(bandStateUrl, reviewer)), 'band');
      assert.equal(beforeBand.canProceed, true);
      assert.equal(beforeBand.materiality?.assessmentId, effective);
      const assessmentFields = { riskId: identifiedId, accountCode: '001', likelihood: 1, magnitude: 2,
        fraud: false, criticalEstimate: true, rationale: 'High estimation uncertainty' };
      const assess = { fields: decodePlanningFields({ action: 'ASSESS_RISK', assessRisk: assessmentFields }, 'assess'),
        requestId: randomUUID(), reviewBasis: beforeBand.reviewBasis, reviewed: false, expectedRequestHash: null };
      const propose = (patch: object) => write(planningUrl + 'preview', { ...assess,
        fields: { ...assess.fields, assessRisk: { ...assessmentFields, ...patch } } }, reviewer);
      for (const patch of [{ likelihood: 4 }, { magnitude: 0 }, { rationale: ' ' }, { accountCode: '' }, { significant: false }])
        assert.equal((await propose(patch)).status, 400);
      assert.equal((await propose({ accountCode: 'missing' })).status, 404);
      const proposedBand = decodePlanningPreview((await ok(await propose({}))).value, 'proposed risk');
      assert.equal(proposedBand.riskBandOutcome, 'RED');
      assert.match(proposedBand.summary, /9999999999999\.999999 QAR/);
      assert.equal(await db.riskBandAssessment.count({ where: { riskId: identifiedId } }), 0);
      const confirmBand = { ...assess, reviewed: true, expectedRequestHash: proposedBand.requestHash };
      assert.equal((await write(actions, { ...confirmBand, fields: { ...assess.fields,
        assessRisk: { ...assessmentFields, criticalEstimate: false } } }, reviewer)).status, 409);
      const [firstBand, sameBand] = await Promise.all([write(actions, confirmBand, reviewer).then(ok), write(actions, confirmBand, reviewer).then(ok)]);
      assert.deepEqual(firstBand, sameBand);
      const recordedBand = decodePlanningReceipt(firstBand.value, 'recorded risk');
      assert.equal(recordedBand.result.risk?.criticalEstimate, true);
      assert.equal(recordedBand.result.risk?.assessmentRationale, assessmentFields.rationale);
      assert.equal(recordedBand.result.risk?.accountCode, '001');
      assert.equal(recordedBand.result.risk?.assessedByUserId, reviewerId);
      assert.equal((await propose({})).status, 409);
      const storedBands = await db.riskBandAssessment.findMany({ where: { riskId: identifiedId } });
      assert.equal(storedBands.length, 1);
      const storedBand = storedBands[0]!;
      assert.equal(storedBand.materialityAssessmentId, effective);
      assert.equal(storedBand.absoluteBalance?.toFixed(6), '9999999999999.999999');
      assert.equal(storedBand.likelihood, 1);
      assert.equal(storedBand.magnitude, 2);
      const recoveredBand = await ok(await read(planningUrl + 'receipts/' + assess.requestId + '?requestHash=' + proposedBand.requestHash, reviewer));
      assert.deepEqual(decodePlanningLookup(recoveredBand, 'recover band').receipt, recordedBand);
      await assert.rejects(db.riskBandAssessment.create({ data: { ...storedBand, id: randomUUID(), likelihood: 0 } }), /risk_band_colour_inputs_check/);
      await assert.rejects(db.riskBandAssessment.create({ data: { ...storedBand, id: randomUUID(), band: 'GREEN' } }), /risk_band_derivation_check/);
      await assert.rejects(assessRiskBand(reviewerId, engagementId, identifiedId,
        { accountCode: '001', significant: true, fraudRisk: false }), /reviewed audit plan/);
      if (process.env['RUN_PLANNING_BROWSER'] === '1') {
        const browserGrant = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'RISK_MANAGE' } });
        try { await planningBrowser('assessment'); }
        finally { await db.roleGrant.update({ where: { id: browserGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } }); }
      }
      const routingUrl = (action: string) => planningUrl + 'state?action=' + action + '&riskId=' + identifiedId;
      assert.equal((await read(routingUrl('CLEAR_RISK'), partner)).status, 403);
      await assert.rejects(db.riskPartnerClearance.create({ data: { assessmentId: storedBand.id,
        partnerId: reviewerId, note: 'Self review' } }), /assessor cannot/);
      for (const capability of ['RISK_MANAGE', 'RISK_PARTNER_CLEAR'] as const)
        await db.roleGrant.create({ data: { ...grant, engagementId, userId: partnerId, capability } });
      const routingState = async (action: string) => decodePlanningState(await ok(await read(routingUrl(action), partner)), action);
      assert.equal((await routingState('ASSIGN_RISK_OWNER')).canProceed, false);
      const routeRisk = async (intent: object) => {
        const fields = decodePlanningFields(intent, 'route');
        const current = await routingState(fields.action);
        assert.equal(current.canProceed, true);
        const body = { fields, requestId: randomUUID(), reviewBasis: current.reviewBasis, reviewed: false, expectedRequestHash: null };
        const preview = decodePlanningPreview((await ok(await write(planningUrl + 'preview', body, partner))).value, 'route');
        const submit = { ...body, fields: preview.canonicalInput, reviewed: true, expectedRequestHash: preview.requestHash };
        assert.equal((await write(actions, { ...submit, expectedRequestHash: 'a'.repeat(64) }, partner)).status, 409);
        const [one, two] = await Promise.all([write(actions, submit, partner).then(ok), write(actions, submit, partner).then(ok)]);
        assert.deepEqual(one, two);
        const receipt = decodePlanningReceipt(one.value, 'routed');
        assert.equal(receipt.actorId, partnerId);
        return receipt.result.risk;
      };
      const target = { riskId: identifiedId, expectedAssessmentId: storedBand.id };
      const note = 'Independent review of estimate uncertainty';
      const cleared = await routeRisk({ action: 'CLEAR_RISK', clearRisk: { ...target, note } });
      assert.equal(cleared?.clearanceNote, note);
      assert.equal((await routingState('CLEAR_RISK')).canProceed, false);
      const assignedRisk = await routeRisk({ action: 'ASSIGN_RISK_OWNER', assignRiskOwner: { ...target, ownerUserId: reviewerId } });
      assert.equal(assignedRisk?.ownerUserId, reviewerId);
      assert.equal(assignedRisk?.ownerStaffingLevel, 'AuditManager');
      const routedPlan = decodePlan(await ok(await read(selectedPlan)), 'assigned reviewer');
      assert.deepEqual(routedPlan.routing.find(row => row.riskId === identifiedId)?.responsibleReviewer,
        { name: 'Planning Partner', approved: false });
      if (process.env['RUN_PLANNING_BROWSER'] === '1') {
        const cash = await db.riskItem.findFirstOrThrow({ where: { engagementId, title: 'Cash deposits' } });
        const state = decodePlanningState(await ok(await read(bandStateUrl.replace(identifiedId, cash.id), reviewer)), 'cash');
        const reassess = { ...assess, requestId: randomUUID(), reviewBasis: state.reviewBasis,
          fields: { ...assess.fields, assessRisk: { ...assessmentFields, riskId: cash.id } } };
        const preview = decodePlanningPreview((await ok(await write(planningUrl + 'preview', reassess, reviewer))).value, 'cash');
        await ok(await write(actions, { ...reassess, reviewed: true, expectedRequestHash: preview.requestHash }, reviewer));
        await db.membership.update({ where: calculatorMember, data: { role: 'APPROVER' } });
        const temporary = [];
        const browserAssignment = randomUUID();
        try {
          for (const capability of ['RISK_MANAGE', 'RISK_PARTNER_CLEAR'] as const)
            temporary.push((await db.roleGrant.create({ data: { ...grant, engagementId, capability } })).id);
          assert.equal(decodePlan(await ok(await read(selectedPlan)), 'unassigned approver').canClearRisk, false);
          await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: fixtureUser, grade: 'ENGAGEMENT_PARTNER',
            effectiveFrom: new Date('2020-01-01'), assignedBy: partnerId } });
          // Only one Partner may serve at a time. Preserve both appointments for historical clearance checks.
          const handover = new Date();
          await db.$transaction([
            db.engagementStaffAssignment.update({ where: { id: partnerAssignment.id },
              data: { revokedAt: handover, revokedByUserId: partnerId } }),
            db.engagementStaffAssignment.create({ data: { ...assignment, id: browserAssignment, engagementId,
              staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER', assignedAt: handover, assignedByUserId: partnerId } }),
          ]);
          try {
            assert.equal(decodePlan(await ok(await read(selectedPlan)), 'assigned partner').canClearRisk, true);
            await planningBrowser('routing');
          } finally {
            const restore = new Date();
            await db.$transaction([
              db.engagementStaffAssignment.update({ where: { id: browserAssignment },
                data: { revokedAt: restore, revokedByUserId: partnerId } }),
              db.engagementStaffAssignment.create({ data: { ...partnerAssignment, id: randomUUID(), assignedAt: restore } }),
            ]);
          }
        } finally {
          await db.roleGrant.updateMany({ where: { id: { in: temporary } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await db.membership.update({ where: calculatorMember, data: { role: 'REVIEWER' } });
        }
      }
      const procedureId = randomUUID(), foreignProcedure = randomUUID();
      for (const [id, file] of [[procedureId, engagementId], [foreignProcedure, other]] as const) {
        await db.retainedAuditProcedure.create({ data: { id, firmId, clientId, engagementId: file,
          procedureCode: 'BANK-71', status: 'PLANNED', currentResultRevision: 0 } });
        await db.retainedProcedureDefinition.create({ data: { procedureId: id, title: 'Bank deposits',
          effectiveTitle: 'Confirm deposits', effectiveWording: 'Trace bank confirmation', definitionRevision: 1,
          policyGeneration: 1n, applicabilityStatus: 'APPLICABLE' } });
      }
      const linkQuery = planningUrl + 'state?action=LINK_PROCEDURE_RISK&procedureId=' + procedureId;
      assert.equal((await read(linkQuery, partner)).status, 403);
      assert.equal((await read(linkQuery.replace(procedureId, foreignProcedure))).status, 403);
      assert.equal((await read(linkQuery + '&riskId=' + randomUUID())).status, 403);
      await assert.rejects(db.procedureRiskLink.create({ data: { procedureId: foreignProcedure, actorId: fixtureUser,
        riskId: identifiedId, revision: 1n } }), /identified risk in its engagement/);
      const prepareLink = async (riskId: string | null, expectedRiskId: string | null, targetId: string = procedureId) => {
        const state = decodePlanningState(await ok(await read(linkQuery.replace(procedureId, targetId) + (riskId ? '&riskId=' + riskId : ''))), 'procedure');
        assert.equal(state.procedure?.riskId, expectedRiskId);
        assert.equal(state.procedure?.resultRevision, '0');
        const fields = decodePlanningFields({ action: 'LINK_PROCEDURE_RISK', linkProcedureRisk: {
          procedureId: targetId, riskId, expectedRiskId } }, 'link');
        const draft = { requestId: randomUUID(), fields, reviewed: false, expectedRequestHash: null, reviewBasis: state.reviewBasis };
        const preview = decodePlanningPreview((await ok(await write(planningUrl + 'preview', draft))).value, 'link');
        assert.equal(preview.materialityOutcome, null);
        return { ...draft, reviewed: true, expectedRequestHash: preview.requestHash };
      };
      const attach = await prepareLink(identifiedId, null);
      const staleLink = await prepareLink(identifiedId, null);
      const [attached, retry] = await Promise.all([write(actions, attach).then(ok), write(actions, attach).then(ok)]);
      assert.deepEqual(attached, retry);
      const linked = decodePlanningReceipt(attached.value, 'attached');
      assert.equal(linked.result.procedure?.riskId, identifiedId);
      assert.equal((await write(actions, staleLink)).status, 409);
      // Existing canonical attach also replays via the reviewed source-shaped route.
      const directLink = planningServer.origin + '/api/ui/procedures/' + procedureId + '/risk';
      const directLinkBody = (command: Awaited<ReturnType<typeof prepareLink>>) => ({
        requestId: command.requestId, reviewBasis: command.reviewBasis, reviewed: command.reviewed,
        expectedRequestHash: command.expectedRequestHash,
        riskId: command.fields.linkProcedureRisk?.riskId ?? null,
        expectedRiskId: command.fields.linkProcedureRisk?.expectedRiskId ?? null,
      });
      assert.equal((await write(directLink, { riskId: identifiedId })).status, 400);
      assert.equal((await write(planningServer.origin + '/api/ui/procedures/' + foreignProcedure + '/risk', directLinkBody(attach))).status, 403);
      assert.equal((await write(directLink, { ...directLinkBody(attach), expectedRequestHash: 'a'.repeat(64) })).status, 409);
      assert.deepEqual(await ok(await write(directLink, directLinkBody(attach))), { value: true });
      const detach = await prepareLink(null, identifiedId);
      assert.deepEqual(await ok(await write(directLink, directLinkBody(detach))), { value: true });
      const removed = decodePlanningReceipt((await ok(await write(actions, detach))).value, 'removed');
      assert.equal(removed.result.procedure?.riskId, null);
      assert.equal((await write(actions, staleLink)).status, 409);
      const lookupLink = planningUrl + 'receipts/' + attach.requestId + '?requestHash=' + attach.expectedRequestHash;
      assert.deepEqual(decodePlanningLookup(await ok(await read(lookupLink)), 'link recovery').receipt, linked);
      assert.equal(await db.procedureRiskLink.count({ where: { procedureId } }), 2);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PROCEDURE_RISK_LINK_CHANGED' } }), 2);
      // Only this adoption scenario has a financial-statement audit mandate.
      await db.engagement.update({ where: { id: engagementId }, data: { serviceRoute: 'FinancialStatementAudit' } });
      try {
        const { adoptAuditWorkprogram } = await import('@auditsphere/server');
        const { applicableProcedureRiskIds, procedurePlanDigest } = await import('../../../packages/server/src/modules/fieldwork/public.js');
        const scope = { firmId, clientId, engagementId };
        const adopter = await db.roleGrant.create({ data: { ...grant, userId: reviewerId, engagementId, capability: 'LIFECYCLE_COMMAND' } });
        const adoption = await adoptAuditWorkprogram(reviewerId, engagementId);
        await db.roleGrant.update({ where: { id: adopter.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        const native = await db.auditWorkprogramProcedure.findFirstOrThrow({ where: { ...scope, adoptionId: adoption.adoptionId, procedureCode: 'WF-02-01' } });
        const nativeQuery = linkQuery.replace(procedureId, native.id);
        assert.equal((await read(nativeQuery, partner)).status, 403);
        const nativeAttach = await prepareLink(identifiedId, null, native.id);
        const nativeStale = await prepareLink(identifiedId, null, native.id);
        const digest = await procedurePlanDigest(db, scope);
        const savedLink = await ok(await write(actions, nativeAttach));
        assert.deepEqual(await ok(await write(actions, nativeAttach)), savedLink);
        assert.equal((await write(actions, nativeStale)).status, 409);
        assert.equal(await db.workprogramRiskLink.count({ where: { procedureId: native.id } }), 1);
        assert.ok((await applicableProcedureRiskIds(db, scope)).has(identifiedId));
        assert.notEqual(await procedurePlanDigest(db, scope), digest);
        await assert.rejects(db.workprogramRiskLink.updateMany({ where: { procedureId: native.id }, data: { riskId: null } }), /append-only/);
        const nativeDetach = await prepareLink(null, identifiedId, native.id);
        await ok(await write(planningServer.origin + '/api/ui/procedures/' + native.id + '/risk', directLinkBody(nativeDetach)));
        assert.ok(!(await applicableProcedureRiskIds(db, scope)).has(identifiedId));
        assert.notEqual(await procedurePlanDigest(db, scope), digest, 'unlink is a new decision');
        assert.equal((await write(actions, nativeStale)).status, 409);
        assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PROCEDURE_RISK_LINK_CHANGED' } }), 4);
        if (process.env['RUN_PLANNING_BROWSER'] === '1' || process.env['RUN_NATIVE_PROCEDURE_RISK_BROWSER'] === '1') await planningBrowser('link');
      } finally {
        await db.engagement.update({ where: { id: engagementId }, data: { serviceRoute: null } });
      }
      const legacyView = (await currentRisks(engagementId)).find(row => row.riskId === identifiedId);
      assert.equal(legacyView?.description, 'See the audit plan for the full risk description.');
      await assert.rejects(assessRiskBand(reviewerId, engagementId, identifiedId,
        { accountCode: '001', significant: false, fraudRisk: false }), /cannot be downgraded/);
      const risk = await createRisk(reviewerId, engagementId, { title: 'Cash recovery' }) as { riskId: string };
      const band = await assessRiskBand(reviewerId, engagementId, risk.riskId, { accountCode: '001', significant: false, fraudRisk: false }) as { band: string };
      assert.equal(band.band, 'RED');
      const downgrade = await db.riskBandAssessment.findFirstOrThrow({ where: { riskId: risk.riskId } });
      await assert.rejects(db.riskBandAssessment.create({ data: { ...downgrade, id: randomUUID(), riskId: identifiedId } }),
        /cannot be downgraded/);
      const reviewed = decodePlan(await ok(await read(selectedPlan)), 'reviewed');
      assert.equal(reviewed.routing.find(r => r.riskId === risk.riskId)?.band, 'RED');
      assert.equal(reviewed.latestCalculation?.state, 'APPROVED');
      assert.equal(reviewed.fsliStratification.find(row => row.destinationCode === 'CASH')?.criticalEstimate, true);
      assert.equal(reviewed.fsliStratification.find(row => row.destinationCode === 'CAP')?.criticalEstimate, false);
      assert.equal(reviewed.fsliStratification[0]?.planningMateriality, '101000000000.000000');
      assert.equal(reviewed.latestCalculation?.rounding?.adjustedPlanningMateriality, '101000000000.000000');

      // Exercise the compatibility route independently, after the reviewed command and
      // dependent browser/risk checks. Do not substitute it for the reviewed approval test.
      const latestForLegacy = decodePlanningState(await ok(await read(exactUrl)), 'legacy source');
      const legacyFields = decodePlanningFields({ action: 'CALCULATE_MATERIALITY',
        calculate: { ...calculate, ratePercent: '0.9', rationale: 'Independent legacy approval fixture' } }, 'legacy calculation');
      const legacyInput = { fields: legacyFields, requestId: randomUUID(), reviewBasis: latestForLegacy.reviewBasis,
        reviewed: false, expectedRequestHash: null };
      const reviewedLegacy = decodePlanningPreview((await ok(await write(planningUrl + 'preview', legacyInput))).value, 'legacy preview');
      const newAssessment = decodePlanningReceipt((await ok(await write(actions, { ...legacyInput,
        fields: reviewedLegacy.canonicalInput, reviewed: true, expectedRequestHash: reviewedLegacy.requestHash }))).value,
      'legacy fixture').result.resultId;
      const postLegacy = (id: string, headers: Record<string, string> = partner, empty = false) =>
        fetch(origin + '/api/ui/materiality/' + id + '/approve', { method: 'POST',
          headers: empty ? headers : { ...headers, 'content-type': 'application/json' }, ...(empty ? {} : { body: '{}' }) });
      const refusedLegacy = async (response: Response, status: number, code: string) => {
        assert.equal(response.status, status, await response.clone().text());
        assert.equal((await response.json()).code, code);
      };
      await refusedLegacy(await postLegacy(newAssessment, { cookie: partner.cookie }), 403, 'csrf.invalid');
      await refusedLegacy(await postLegacy(newAssessment, reviewer), 403, 'scope.denied');
      await refusedLegacy(await postLegacy(randomUUID()), 403, 'scope.denied');
      await refusedLegacy(await postLegacy(effective), 400, 'protected-state.denied');
      await refusedLegacy(await write(origin + '/api/ui/materiality/' + newAssessment + '/approve',
        { assessmentId: effective }, partner), 400, 'audit-planning.invalid');
      const foreignFirm = randomUUID(), outsideActor = randomUUID();
      await db.firm.create({ data: { id: foreignFirm, name: 'Other approval firm' } });
      await db.user.create({ data: { id: outsideActor, email: 'outside-approver@example.test', role: 'APPROVER' } });
      await db.roleGrant.create({ data: { userId: outsideActor, firmId: foreignFirm, grantedBy: outsideActor,
        reason: 'Unrelated firm', capability: 'ENGAGEMENT_READ' } });
      const outsideSession = (await createStaffSession(outsideActor)).sessionToken;
      const outsideToken = staffXsrfToken(outsideSession);
      await refusedLegacy(await postLegacy(newAssessment, { cookie: 'auditsphere_session=' + outsideSession +
        '; XSRF-TOKEN=' + outsideToken, 'x-xsrf-token': outsideToken }), 403, 'scope.denied');
      // Temporarily equip the calculator and the earlier rounding manager with the
      // real scoped approval capability. Neither may approve their own work.
      for (const [userId, target, headers] of [[fixtureUser, newAssessment, xsrf], [reviewerId, effective, reviewer]] as const) {
        const member = { userId_engagementId: { userId, engagementId } };
        await db.membership.update({ where: member, data: { role: 'APPROVER' } });
        const decision = await db.roleGrant.create({ data: { ...grant, userId, engagementId, capability: 'MATERIALITY_APPROVE' } });
        try { await refusedLegacy(await postLegacy(target, headers), 403, 'scope.denied'); }
        finally {
          await db.roleGrant.update({ where: { id: decision.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await db.membership.update({ where: member, data: { role: 'REVIEWER' } });
        }
      }
      const draftLegacy = await db.materialityAssessment.findUniqueOrThrow({ where: { id: newAssessment } });
      assert.equal(draftLegacy.status, 'DRAFT');
      const attempts = await Promise.all([postLegacy(newAssessment, partner, true), postLegacy(newAssessment)]);
      assert.deepEqual(attempts.map(r => r.status).sort(), [200, 400]);
      await refusedLegacy(attempts.find(r => r.status === 400)!, 400, 'protected-state.denied');
      const legacySuccess = attempts.find(r => r.status === 200)!;
      assert.equal(legacySuccess.headers.get('cache-control'), 'no-store');
      assert.equal(legacySuccess.status, 200, await legacySuccess.clone().text());
      assert.match(legacySuccess.headers.get('content-type') ?? '', /^application\/json/);
      assert.equal(await legacySuccess.text(), '{"value":{"assessmentId":"' + newAssessment +
        '","overallMateriality":' + draftLegacy.planningMateriality.toFixed(6) +
        ',"performanceMateriality":' + draftLegacy.tolerableError.toFixed(6) +
        ',"clearlyTrivialThreshold":' + draftLegacy.sadThreshold.toFixed(6) + ',"status":"APPROVED"}}');
      const savedLegacy = await db.materialityAssessment.findUniqueOrThrow({ where: { id: newAssessment } });
      assert.equal(savedLegacy.approvedBy, partnerId);
      assert.equal(savedLegacy.status, 'APPROVED');
      await refusedLegacy(await postLegacy(newAssessment), 400, 'protected-state.denied');
      assert.equal(await db.auditEvent.count({ where: { engagementId, actorId: partnerId,
        action: 'MATERIALITY_APPROVED', payload: { path: ['assessmentId'], equals: newAssessment } } }), 1);
      await assert.rejects(db.materialityAssessment.update({ where: { id: newAssessment }, data: { approvedBy: reviewerId } }), /immutable/);
      assert.equal((await db.materialityAssessment.findUniqueOrThrow({ where: { id: effective } })).approvedBy, partnerId);
      await db.roleGrant.update({ where: { id: calculatorGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await db.membership.update({ where: calculatorMember, data: { role: 'PREPARER' } });
      assert.equal((await read(calculateState)).status, 403);
    };
    await exercisePlanningCommands();
    const proposed = await ok(await read(nextMemory));
    assert.equal(proposed.sourceMappingVersionId, mappingId);
    assert.equal(proposed.proposals[0].allocations[0].destinationCode, 'CASH');
    assert.equal(proposed.proposals[0].allocations[0].fraction, '1.000000');
    assert.equal((await ok(await read(memoryUrl))).sourceMappingVersionId, null);
    const editorRoot = origin + '/api/ui/accounting/mappings/' + mappingId;
    const queue = origin + '/api/ui/accounting/mappings';
    assert.equal((await read(queue + '/' + randomUUID())).status, 403);
    const firstMapping = await ok(await read(editorRoot));
    assert.equal(firstMapping.priorMappingId, null);
    assert.deepEqual(firstMapping.comparison, []);
    assert.equal(firstMapping.generation, approved.mappingGeneration);
    const editor = await ok(await read(editorRoot + '/editor?page=1&search=Cash'));
    assert.equal(editor.sourceAccountCount, 2);
    assert.equal(editor.filteredCount, 1);
    assert.equal(editor.accounts[0].amount, '9999999999999.999999');
    assert.equal(editor.accounts[0].allocations[0].fraction, '1.000000');
    assert.equal((await read(editorRoot + '/editor?page=2')).status, 400);
    assert.equal((await ok(await read(editorRoot + '/editor', reviewer))).canCreate, false);
    const splits = [{ destinationCode: 'CASH', fraction: '0.7', rationale: 'Cash share' },
      { destinationCode: 'CAP', fraction: '0.3', rationale: 'Reclassification' }];
    const intent = { requestId: randomUUID(), baseRevision: editor.revision, changes: [{ accountCode: '001', splits }] };
    const previewUrl = editorRoot + '/draft-preview';
    const invalidPlan = await ok(await write(previewUrl, { ...intent, changes: [{ accountCode: '001', splits: splits.slice(1) }] }));
    assert.equal(invalidPlan.value.canCreate, false);
    const plan = (await ok(await write(previewUrl, intent))).value;
    assert.equal(plan.allocationCount, 3);
    const receiptUrl = editorRoot + '/draft-receipts/' + intent.requestId;
    assert.equal(await ok(await read(receiptUrl)), null);
    const confirm = { intent, revision: plan.revision };
    const draftUrl = editorRoot + '/draft';
    assert.equal((await write(draftUrl, { ...confirm, reviewed: false })).status, 400);
    assert.equal((await write(draftUrl, confirm, reviewer)).status, 403);
    const submissions = await Promise.all([write(draftUrl, confirm).then(ok), write(draftUrl, confirm).then(ok)]);
    assert.deepEqual(submissions[0], submissions[1]);
    const receipt = submissions[0].value;
    assert.equal(receipt.version, 2);
    assert.equal(receipt.requestHash, plan.requestHash);
    assert.deepEqual(await ok(await read(receiptUrl)), receipt);
    assert.equal(await ok(await read(receiptUrl, reviewer)), null);
    assert.equal((await write(previewUrl, intent)).status, 409);
    assert.equal((await write(draftUrl, { ...confirm, revision: '0'.repeat(64) })).status, 409);
    const records = await ok(await read(queue, reviewer));
    assert.deepEqual(records.map((m: { id: string }) => m.id), [receipt.mappingId, mappingId]);
    assert.equal(records[0].status, 'DRAFT');
    assert.equal(records[1].status, 'APPROVED');
    const detail = await ok(await read(queue + '/' + receipt.mappingId, reviewer));
    assert.equal(detail.priorMappingId, mappingId);
    assert.equal(detail.priorStatus, 'APPROVED');
    assert.deepEqual(detail.splits, [{ accountCode: '001', destinationCount: 2, totalFraction: '1.000000' }]);
    assert.deepEqual(detail.comparison[0], { sourceAccountCode: '001', prior: 'CASH (100.00%)',
      current: 'CAP (30.00%); CASH (70.00%)', status: 'CHANGED' });
    assert.equal(detail.comparison[1].status, 'UNCHANGED');
    assert.deepEqual(detail.impacts, [
      { destinationCode: 'CAP', statementSection: 'EQUITY', amount: '-6999999999999.999999', sourceCount: 2 },
      { destinationCode: 'CASH', statementSection: 'ASSETS', amount: '6999999999999.999999', sourceCount: 1 },
    ]);
    const copy = await ok(await read(editorRoot.replace(mappingId, receipt.mappingId) + '/editor'));
    assert.deepEqual(copy.accounts[0].allocations.map((a: { fraction: string }) => a.fraction), ['0.300000', '0.700000']);
    assert.equal(copy.accounts[1].allocations[0].destinationCode, 'CAP');
    assert.deepEqual(await ok(await read(nextMemory)), proposed);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PERIOD_MAPPING_CREATED' } }), 2);
    const retained = await ok(await readReview());
    assert.equal(retained.canAccept, false);
    assert.equal(retained.receipt.id, accepted);
    assert.equal(retained.receipt.acceptedByUserId, reviewerId);
    assert.equal(retained.receipt.evidenceReference, 'Reviewer workpaper 410');
    assert.equal(retained.selected.decisionId, accepted);
    assert.equal(retained.selected.inputGeneration, eligible.inputGeneration + 2);
    assert.equal(retained.selected.sourceIdentityHash, eligible.sourceHash);
    assert.equal((await accept(previous.revision, second)).status, 409);
    assert.equal((await ok(await readReview(second))).selected, null);
    assert.equal(await db.periodSourceDecision.count(), 1);
    assert.equal(await db.auditEvent.count({ where: { action: 'PERIOD_SOURCE_ACCEPTED', engagementId } }), 1);
    await assert.rejects(db.periodSourceDecision.update({ where: { id: accepted }, data: { evidenceReference: 'replace' } }));
    await assert.rejects(db.periodSourceDecision.delete({ where: { id: accepted } }));
    // The TB approval makes the old GL review stale, but does not select any GL.
    assert.equal((await approveGL(initialGL.revision)).status, 409);
    const glReview = await inspectGL();
    const glReview2 = await inspectGL(otherReviewer);
    assert.equal(glReview.inputGeneration, initialGL.inputGeneration + 2);
    assert.equal(glReview.selected, null);
    assert.notEqual(glReview.revision, glReview2.revision);
    assert.equal((await approveGL(glReview.revision, otherReviewer)).status, 409);
    const beforeLedger = await ok(await read(identifyUrl, reviewer));
    const results = await Promise.all([approveGL(glReview.revision), approveGL(glReview2.revision, otherReviewer)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
    const decisionId = (await ok(results.find(r => r.status === 200)!)).value;
    const afterLedger = await ok(await read(identifyUrl, reviewer));
    assert.deepEqual(afterLedger.source, beforeLedger.source);
    assert.deepEqual(afterLedger.owners, beforeLedger.owners);
    assert.notEqual(afterLedger.reviewBasis, beforeLedger.reviewBasis);
    const glAccepted = await inspectGL();
    assert.equal(glAccepted.receipt.id, decisionId);
    assert.equal(glAccepted.receipt.evidenceReference, 'Independent GL workpaper 420');
    assert.equal(glAccepted.receipt.acceptedByUserId, results[0]?.status === 200 ? reviewerId : secondReviewer);
    assert.equal(glAccepted.selected.inputGeneration, glReview.inputGeneration + 1);
    assert.equal(glAccepted.canAccept, false);
    assert.equal(glAccepted.selected.importBatchId, ledgerBatch.id);
    assert.equal(glAccepted.selected.trialBalanceDatasetId, null);
    // Journal risk is analysis-only and requires the selected exact current GL with explicit metadata.
    const recordedRiskIds = new Set<string>();
    const riskServer = await listen();
    const exerciseJournalRisk = async () => {
      const riskEngagement = riskServer.origin + '/api/ui/engagements/' + engagementId;
      const riskEndpoint = riskEngagement + '/journal-risk/analyze';
      const analyze = (url: string, input: object) => fetch(url, { method: 'POST',
        headers: { ...xsrf, 'content-type': 'application/json' }, body: JSON.stringify(input) });
      const riskSource = (batchId: string) => riskEngagement + '/general-ledger/' + batchId;
      const riskBody = { clientId, importBatchId: ledgerBatch.id, yearEnd: '2025-01-01',
        highValueThreshold: '99999999999999.999999', yearEndWindowDays: 0 };
      const refuseRisk = async (response: Response, status: number, code: string) => {
        assert.equal(response.status, status, await response.clone().text());
        assert.equal((await response.json()).code, code);
      };
      assert.equal(ledgerBatch.parserVersion, streamRiskBatch ? 'gl-stream-v2-attested' : 'gl-csv-v1-explicit-journal-metadata.v1');
      const proof = await db.clientLedgerRiskProvenance.findUniqueOrThrow({ where: { batchId: ledgerBatch.id } });
      assert.deepEqual([proof.rawFileSha256, proof.normalizedDatasetDigest, proof.journalCount, proof.rowCount, proof.reviewRevision],
        [ledgerBatch.rawFileSha256, ledgerBatch.normalizedDatasetDigest, 2, 4, ledgerBatch.reviewRevision]);
      assert.ok(Array.isArray(proof.manifest));
      assert.equal(proof.manifest.length, streamRiskBatch ? 1 : 4);
      await assert.rejects(db.clientLedgerRiskProvenance.update({ where: { batchId: ledgerBatch.id }, data: { manifest: [] } }));
      await assert.rejects(db.clientLedgerRiskProvenance.delete({ where: { batchId: ledgerBatch.id } }));
      await assert.rejects(db.$executeRaw`TRUNCATE TABLE "ClientLedgerRiskProvenance"`);
      const noAnalysis = (await ok(await read(riskSource(ledgerBatch.id)))).context;
      assert.equal(noAnalysis.canAnalyzeJournalRisk, false);
      assert.deepEqual(noAnalysis.selected, glAccepted.selected);
      await refuseRisk(await analyze(riskEndpoint, riskBody), 403, 'scope.denied');
      const analysisGrant = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'JOURNAL_RISK_ANALYZE' } });
      try {
        const authorized = (await ok(await read(riskSource(ledgerBatch.id)))).context;
        assert.equal(authorized.canAnalyzeJournalRisk, true);
        assert.equal(authorized.nativeJournalRiskReadOnly, true);
        assert.deepEqual(authorized.selected, glAccepted.selected);
        assert.equal((await ok(await read(riskSource(ledgerBatch.id), reviewer))).context.canAnalyzeJournalRisk, false);
        const old = await db.clientLedgerBatch.findFirstOrThrow({ where: { engagementId, bookId: localBook } });
        assert.notEqual(old.parserVersion, ledgerBatch.parserVersion);
        const oldContext = (await ok(await read(riskSource(old.id)))).context;
        assert.equal(oldContext.canAnalyzeJournalRisk, false);
        assert.equal(await db.clientLedgerRiskProvenance.count({ where: { batchId: old.id } }), 0);
        assert.ok(oldContext.unavailableMetadata.length);
        await assert.rejects(db.clientLedgerRiskProvenance.create({ data: { ...proof, batchId: old.id,
          rawFileSha256: old.rawFileSha256, normalizedDatasetDigest: old.normalizedDatasetDigest,
          reviewRevision: old.reviewRevision, manifest: proof.manifest } }));
        await refuseRisk(await analyze(riskEndpoint, { ...riskBody, importBatchId: old.id }), 400, 'gate.blocked');
        await refuseRisk(await analyze(riskEndpoint, { ...riskBody, importBatchId: randomUUID() }), 403, 'scope.denied');
        await refuseRisk(await analyze(riskEndpoint, { ...riskBody, clientId: randomUUID() }), 403, 'scope.denied');
        await refuseRisk(await analyze(riskEndpoint.replace(engagementId, other), riskBody), 403, 'scope.denied');
        for (const invalid of [{ yearEnd: '2025-02-29' }, { yearEndWindowDays: 91 }, { highValueThreshold: '0.0000001' },
          { highValueThreshold: 1 }, { yearEnd: '2026-01-01' }])
          await refuseRisk(await analyze(riskEndpoint, { ...riskBody, ...invalid }), 400, 'request.invalid');
        const flagsBefore = await db.retainedJournalRisk.count({ where: { batchId: ledgerBatch.id } });
        const owned = await db.clientLedgerJournal.findMany({ where: { batchId: ledgerBatch.id }, orderBy: { stableJournalId: 'asc' } });
        const beforeBasis = await db.clientLedgerDecision.findUniqueOrThrow({ where: { id: decisionId } });
        const candidates = (await ok(await analyze(riskEndpoint, riskBody))).value;
        assert.deepEqual(candidates.map((c: { stableJournalId: string; transactionId: string; ruleCode: string;
          score: string; absoluteAmount: string; sourceOriginAvailable: boolean }) =>
          [c.stableJournalId, c.transactionId, c.ruleCode, c.score, c.absoluteAmount, c.sourceOriginAvailable]), [
          ['J-1', owned[0]!.id, 'YEAR_END_ENTRY', '60', '0.000001', true],
          ['J-2', owned[1]!.id, 'MANUAL_ENTRY', '70', '99999999999999.999999', true],
          ['J-2', owned[1]!.id, 'HIGH_VALUE_ENTRY', '80', '99999999999999.999999', true],
        ]);
        assert.ok(candidates.every((c: { criteriaVersion: string; reason: string }) =>
          c.criteriaVersion === 'journal-risk.v1' && c.reason.includes('not a fraud conclusion')));
        assert.deepEqual((await ok(await analyze(riskEndpoint, riskBody))).value, candidates);
        assert.equal(await db.retainedJournalRisk.count({ where: { batchId: ledgerBatch.id } }), flagsBefore);
        assert.deepEqual(await db.clientLedgerDecision.findUniqueOrThrow({ where: { id: decisionId } }), beforeBasis);
        assert.deepEqual((await ok(await read(riskSource(ledgerBatch.id)))).context.selected, glAccepted.selected);
        if (process.env['RUN_JOURNAL_RISK_BROWSER'] === '1') {
          const riskStaffCookie = xsrf.cookie.split(';')[0]!;
          assert.match(riskStaffCookie, /^auditsphere_session=.+$/);
          await new Promise<void>((done, reject) => {
            const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
              env: { ...process.env, RUN_JOURNAL_RISK_FLAG_BROWSER: '0', JOURNAL_RISK_ORIGIN: riskServer.origin, JOURNAL_RISK_STAFF_COOKIE: riskStaffCookie,
                JOURNAL_RISK_ENGAGEMENT_ID: engagementId, JOURNAL_RISK_BATCH_ID: ledgerBatch.id, JOURNAL_RISK_CLIENT_ID: clientId },
              stdio: 'inherit',
            });
            child.once('error', reject);
            child.once('exit', code => code === 0 ? done() : reject(new Error('Journal risk browser verification failed.')));
          });
          assert.equal(await db.retainedJournalRisk.count({ where: { batchId: ledgerBatch.id } }), flagsBefore);
        }
        const flagEndpoint = riskEngagement + '/journal-risk/flags';
        const flagCall = (input: object, headers = xsrf) => fetch(flagEndpoint, {
          method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(input),
        });
        const manual = candidates.find((c: { ruleCode: string }) => c.ruleCode === 'MANUAL_ENTRY');
        assert.ok(manual && manual.transactionId === owned[1]!.id);
        const flagBody = { clientId, importBatchId: ledgerBatch.id, transactionId: manual.transactionId,
          ruleCode: manual.ruleCode, reason: manual.reason, score: manual.score,
          evidenceReference: 'Synthetic selected-source journal workpaper',
          selectedForTesting: true, managementExplanation: 'Synthetic explanation only.',
          corroborationReference: 'Synthetic record reference.' };
        await refuseRisk(await flagCall(flagBody), 403, 'scope.denied');
        assert.equal((await ok(await read(riskSource(ledgerBatch.id)))).context.nativeJournalRiskReadOnly, true);
        const recordGrant = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'JOURNAL_RISK_RECORD' } });
        try {
          const enabled = (await ok(await read(riskSource(ledgerBatch.id)))).context;
          assert.deepEqual([enabled.canAnalyzeJournalRisk, enabled.nativeJournalRiskReadOnly], [true, false]);
          assert.equal((await ok(await read(riskSource(old.id)))).context.nativeJournalRiskReadOnly, true);
          await refuseRisk(await flagCall(flagBody, { ...xsrf, 'x-xsrf-token': '' }), 403, 'csrf.invalid');
          await refuseRisk(await flagCall({ ...flagBody, importBatchId: randomUUID() }), 403, 'scope.denied');
          await refuseRisk(await flagCall({ ...flagBody, importBatchId: old.id }), 403, 'scope.denied');
          await refuseRisk(await flagCall({ ...flagBody, transactionId: randomUUID() }), 403, 'scope.denied');
          await refuseRisk(await flagCall({ ...flagBody, clientId: randomUUID() }), 403, 'scope.denied');
          for (const invalid of [{ score: '101' }, { evidenceReference: ' ' }, { selectedForTesting: 'yes' }]) {
            const refused = await flagCall({ ...flagBody, ...invalid });
            assert.equal(refused.status, 400, await refused.clone().text());
            assert.ok(['request.invalid', 'accounting.reconciliation-rejected'].includes((await refused.json()).code));
          }
          assert.equal(await db.retainedJournalRisk.count({ where: { batchId: ledgerBatch.id } }), flagsBefore);
          const [flag, same] = await Promise.all([flagCall(flagBody).then(ok), flagCall(flagBody).then(ok)]);
          assert.match(flag.value, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
          assert.deepEqual(same, flag);
          assert.deepEqual(await ok(await flagCall({ ...flagBody, reason: ' ' + flagBody.reason + ' ',
            evidenceReference: ' ' + flagBody.evidenceReference + ' ' })), flag);
          await refuseRisk(await flagCall({ ...flagBody, evidenceReference: 'Changed exact evidence reference' }), 409, 'idempotency.conflict');
          const stored = await db.retainedJournalRisk.findUniqueOrThrow({ where: { id: flag.value } });
          assert.deepEqual([stored.status, stored.createdByUserId, stored.reviewedByUserId, stored.reviewedAt, stored.batchId,
            stored.transactionId, stored.ruleCode, stored.score.toFixed(6), stored.evidenceReference],
            ['OPEN', fixtureUser, null, null, ledgerBatch.id, owned[1]!.id, 'MANUAL_ENTRY', '70.000000', flagBody.evidenceReference]);
          assert.equal(stored.selectedForTesting, true);
          const prepared = await db.nativeJournalRiskFlagPreparation.findFirstOrThrow({ where: { evidenceId: flag.value } });
          assert.deepEqual([prepared.evidenceId, prepared.actorId, prepared.batchId, prepared.transactionId, prepared.sourceDecisionId,
            prepared.sourceIdentityHash], [flag.value, fixtureUser, ledgerBatch.id, owned[1]!.id, decisionId, ledgerBatch.normalizedDatasetDigest]);
          assert.match(prepared.requestHash, /^[0-9a-f]{64}$/);
          await assert.rejects(db.nativeJournalRiskFlagPreparation.delete({ where: { id: prepared.id } }));
          recordedRiskIds.add(flag.value);
          assert.equal(await db.retainedJournalRisk.count({ where: { batchId: ledgerBatch.id } }), flagsBefore + 1);
          // 168: use the actual selected sealed GL, exact accepted source decision and recorded OPEN journal flag.
          {
            const investigations=(id=engagementId,auth=xsrf)=>read(riskServer.origin+'/api/ui/engagements/'+id+'/fieldwork/investigations',auth);
            await refuseRisk(await investigations(),403,'scope.denied');
            const investigationsPower=await db.roleGrant.create({data:{...grant,engagementId,capability:'ADJUSTMENT_MANAGE'}});
            try {
              await refuseRisk(await investigations(randomUUID()),403,'scope.denied');
              await refuseRisk(await investigations(engagementId,reviewer),403,'scope.denied');
              const actual=await ok(await investigations());
              assert.deepEqual([actual.engagementId,actual.nativeInvestigationSubset],[engagementId,true]);
              const items=actual.groups.find((group:{category:string})=>group.category==='TRANSACTIONS')?.items??[];
              const currentFlag=items.find((row:{sourceId:string})=>row.sourceId===stored.id);
              assert.equal(currentFlag?.sourceKind,'JOURNAL_RISK');
              assert.ok(currentFlag.subject.trim() && currentFlag.observation.trim() && currentFlag.nextStep.trim());
              assert.deepEqual(items.map((row:{sourceId:string})=>row.sourceId),[stored.id]);
              assert.equal(await db.retainedJournalRisk.count({where:{batchId:ledgerBatch.id}}),flagsBefore+1);
              assert.deepEqual((await ok(await investigations())).groups,actual.groups);
            } finally {
              await db.roleGrant.update({where:{id:investigationsPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            }
            await refuseRisk(await investigations(),403,'scope.denied');
          }
          if (process.env['RUN_JOURNAL_RISK_FLAG_BROWSER'] === '1') {
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
                env: { ...process.env, JOURNAL_RISK_ORIGIN: riskServer.origin, JOURNAL_RISK_STAFF_COOKIE: xsrf.cookie.split(';')[0],
                  JOURNAL_RISK_ENGAGEMENT_ID: engagementId, JOURNAL_RISK_BATCH_ID: ledgerBatch.id, JOURNAL_RISK_CLIENT_ID: clientId,
                  RUN_JOURNAL_RISK_BROWSER: '0' },
                stdio: 'inherit',
              });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('Journal risk flag browser verification failed.')));
            });
            const browserFlag = await db.retainedJournalRisk.findFirstOrThrow({ where: { batchId: ledgerBatch.id,
              transactionId: owned[1]!.id, ruleCode: 'YEAR_END_ENTRY', status: 'OPEN' } });
            recordedRiskIds.add(browserFlag.id);
            assert.equal(await db.retainedJournalRisk.count({ where: { batchId: ledgerBatch.id } }), flagsBefore + 2);
          }
          assert.deepEqual(await db.clientLedgerDecision.findUniqueOrThrow({ where: { id: decisionId } }), beforeBasis);
        } finally {
          await db.roleGrant.update({ where: { id: recordGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        }
        await refuseRisk(await flagCall(flagBody), 403, 'scope.denied');
        assert.equal((await ok(await read(riskSource(ledgerBatch.id)))).context.nativeJournalRiskReadOnly, true);
      } finally {
        await db.roleGrant.update({ where: { id: analysisGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      }
      await refuseRisk(await analyze(riskEndpoint, riskBody), 403, 'scope.denied');
      assert.equal((await ok(await read(riskSource(ledgerBatch.id)))).context.canAnalyzeJournalRisk, false);
    };
    try { await exerciseJournalRisk(); } finally { await riskServer.application.close(); }
    const inspected = await ok(await read(`${origin}/api/ui/engagements/${engagementId}/general-ledger/${ledgerBatch.id}`));
    assert.deepEqual(inspected.context.selected, glAccepted.selected);
    const tbEvidence = (await ok(await read(evidencePage('trial-balances')))).items[0];
    assert.equal(tbEvidence.validationStatus, 'Accepted');
    assert.equal(tbEvidence.controlTotal, '0.000000');
    assert.equal(tbEvidence.latestAcceptanceReceiptId, accepted);
    const glEvidence = (await ok(await read(evidencePage('general-ledgers')))).items;
    assert.equal(glEvidence.find((b: { id: string }) => b.id === ledgerBatch.id).latestAcceptanceReceiptId, decisionId);
    assert.equal(glEvidence.find((b: { bookId: string | null }) => b.bookId === localBook).latestAcceptanceReceiptId, null);
    const tbAgain = await ok(await readReview());
    assert.equal(tbAgain.selected.decisionId, accepted);
    assert.equal(tbAgain.selected.inputGeneration, glAccepted.inputGeneration);
    assert.equal(await db.auditEvent.count({ where: { action: 'CLIENT_LEDGER_ACCEPTED', engagementId } }), 1);
    await assert.rejects(db.clientLedgerDecision.update({ where: { id: decisionId }, data: { evidenceReference: 'changed' } }));
    await assert.rejects(db.clientLedgerDecision.delete({ where: { id: decisionId } }));
    await db.roleGrant.update({ where: { id: reviewerGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const noGrant = await ok(await readReview(second));
    assert.equal(noGrant.canAccept, false);
    assert.equal((await accept(noGrant.revision, second)).status, 403);
    const equivalent = [header, ...group('2025', '9999999999999.999999').reverse()].join('\n');
    const reordered = (await ok(await upload('preview', equivalent))).value;
    assert.equal((await upload('import', equivalent, reordered)).status, 400);
    assert.equal(await db.periodDataset.count(), 2);
    await ok(await create('2024'));
    const partial = [header, ...group('2024', '20'), ...group('2025', '9999999999999.999999').reverse()].join('\n');
    const batch = (await ok(await upload('preview', partial))).value;
    assert.equal(batch.canImport, true);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await upload('import', partial, batch)).status, 400);
      const receipts = (await ok(await upload('reconcile', partial))).value.periods;
      assert.equal(receipts[0].importState, 'SEALED');
      assert.equal(receipts[1].datasetId, null);
      assert.equal(await db.periodDataset.count(), 3);
    }
    assert.equal(await validatePendingPeriods(), 1);
    const proofServer = await listen();
    const exerciseLedgerProofs = async () => {
      const base = proofServer.origin + '/api/ui';
      const endpoint = (id: string) => `${base}/gl-sources/${id}/completeness`;
      const details = (id: string) => `${base}/gl-completeness/${id}`;
      const reviewProof = (id: string, headers = otherReviewer) => read(details(id), headers).then(ok);
      const save = (id: string, revision: string, approve: boolean, headers = otherReviewer) =>
        write(details(id) + '/review', { revision, approve }, headers);
      await db.roleGrant.create({ data: { ...grant, engagementId, userId: secondReviewer, capability: 'FIELDWORK_WRITE' } });
      const initial = await ok(await read(endpoint(ledgerBatch.id)));
      assert.equal(initial.context.selectedTrialBalance.decisionId, accepted);
      assert.equal(initial.context.source.selected.decisionId, decisionId);
      assert.equal(initial.context.canPrepare, true);
      assert.equal(initial.closingSources.items[0].id, sourceId);
      assert.equal(initial.openingSources.totalCount, 0);
      assert.equal((await read(endpoint(randomUUID()))).status, 403);
      assert.equal((await read(endpoint(ledgerBatch.id) + '?page=0')).status, 400);
      const planUrl = (id: string, close: string, open?: string) =>
        endpoint(id) + '/plan?trialBalanceId=' + close + (open ? '&openingId=' + open : '');
      assert.equal((await read(planUrl(ledgerBatch.id, second))).status, 403);
      assert.equal((await read(planUrl(ledgerBatch.id, sourceId, second))).status, 403);
      const url = planUrl(ledgerBatch.id, sourceId);
      const current = await ok(await read(url));
      const prepare = (id: string, trialBalanceId: string, revision: string, openingId: string | null = null) =>
        write(endpoint(id), { trialBalanceId, openingId, revision, evidenceReference: 'Workpaper GL-510' });
      assert.equal((await prepare(ledgerBatch.id, sourceId, '0'.repeat(64))).status, 409);
      const commands = await Promise.all([prepare(ledgerBatch.id, sourceId, current.revision), prepare(ledgerBatch.id, sourceId, current.revision)]);
      assert.deepEqual(commands.map(c => c.status).sort(), [200, 409]);
      const operationId = (await ok(commands.find(c => c.status === 200)!)).value;
      const scheduled = await ok(await read(url));
      assert.equal(scheduled.canPrepare, false);
      assert.equal(scheduled.operations[0].id, operationId);
      assert.equal(scheduled.operations[0].status, 'QUEUED');
      assert.equal((await prepare(ledgerBatch.id, sourceId, scheduled.revision)).status, 400);
      const completed = await Promise.all([calculatePendingProofs(), calculatePendingProofs()]);
      assert.equal(completed[0] + completed[1], 1);
      assert.equal(await calculatePendingProofs(), 0);
      const observed = await ok(await read(url));
      const bridgeId = observed.existingBridgeId;
      assert.equal(observed.operations[0].resultIdentity, bridgeId);
      assert.equal(observed.operations[0].status, 'COMPLETED');
      const incomplete = await reviewProof(bridgeId);
      assert.equal(incomplete.bridge.status, 'UNRECONCILED');
      assert.equal(incomplete.bridge.completenessDisclosure, 'OPENING_DATASET_NOT_PROVIDED');
      assert.equal(incomplete.residuals.items[0].opening, null);
      assert.equal(incomplete.residuals.items[0].movementClosingDifference, null);
      assert.equal(incomplete.canApprove, false);
      assert.equal(incomplete.canReject, true);
      assert.equal((await save(bridgeId, incomplete.revision, true)).status, 400);
      assert.equal((await save(bridgeId, incomplete.revision, false, xsrf)).status, 403);
      assert.equal((await ok(await save(bridgeId, incomplete.revision, false))).value, true);
      assert.equal((await reviewProof(bridgeId)).bridge.status, 'REJECTED');
      await assert.rejects(db.backgroundOperation.update({ where: { id: operationId }, data: { result: {} } }));

      // Bind two single-period imports to matching books and prove the positive roll-forward path.
      const currentBook = (await ok(await addBook({ periodId: periodLinks.items[0].id }))).id;
      const intake = async (file: string, bookId: string, claim?: { revision: string; fileSha256: string }, gl = false) => {
        const form = new FormData();
        form.set('file', new Blob([file], { type: 'text/csv' }), 'Book.csv');
        if (!gl) form.set('bookId', bookId);
        if (claim) {
          form.set('reviewed', 'true');
          form.set('fileSha256', claim.fileSha256);
          form.set('revision', claim.revision);
        }
        return fetch(`${base}/engagements/${engagementId}/${gl ? 'general-ledger' : 'tb-intake'}/${claim ? 'import' : 'preview'}`,
          { method: 'POST', headers: xsrf, body: form });
      };
      const single = (year: string) => [header, ...group(year, '10.000001')].join('\n').replace('Cash', 'Cash ' + year);
      assert.equal((await intake(csv, localBook)).status, 400);
      const retain = async (year: string, bookId: string) => {
        const data = single(year);
        const view = (await ok(await intake(data, bookId))).value;
        assert.equal((await intake(data, year === '2025' ? currentBook : localBook, view)).status, 403);
        return (await ok(await intake(data, bookId, view))).value.periods[0].datasetId;
      };
      const opening = await retain('2025', localBook);
      const closing = await retain('2026', currentBook);
      assert.equal(await validatePendingPeriods(), 2);
      const postings = [
        'PeriodCode,Entity,Currency,JournalId,LineId,DocumentNumber,PostingDate,SourceSystem,SourceUser,AccountCode,Debit,Credit,OriginalCurrency,OriginalAmount,FunctionalAmount,BookCode',
        '2026,HQ,QAR,R-1,L1,Doc,2026-04-01,ERP,Staff,001,2,0,QAR,2,2,Local',
        '2026,HQ,QAR,R-1,L2,Doc,2026-04-01,ERP,Staff,001,0,2,QAR,-2,-2,Local',
      ].join('\n');
      const exact = (await ok(await intake(postings, currentBook, undefined, true))).value;
      const imported = (await ok(await intake(postings, currentBook, exact, true))).value.importBatchId;
      const pair = await ok(await read(endpoint(imported)));
      assert.equal(pair.closingSources.totalCount, 1);
      assert.equal(pair.closingSources.items[0].id, closing);
      assert.equal(pair.openingSources.totalCount, 1);
      assert.equal(pair.openingSources.items[0].id, opening);
      const ready = planUrl(imported, closing, opening);
      const preview = await ok(await read(ready));
      await ok(await prepare(imported, closing, preview.revision, opening));
      processOneProof();
      const balancedId = (await ok(await read(ready))).existingBridgeId;
      const checked = await reviewProof(balancedId);
      assert.equal(checked.canApprove, true);
      assert.equal(checked.bridge.absoluteResidual, '0.000000');
      assert.equal(checked.bridge.matchedAccountCount, 2);
      assert.equal(checked.bridge.incompleteExtract, false);
      assert.equal(checked.residuals.items[0].opening, '10.000001');
      const empty = await ok(await read(details(balancedId) + '?page=2', otherReviewer));
      assert.equal(empty.revision, checked.revision);
      assert.equal(empty.residuals.items.length, 0);
      assert.equal(empty.residuals.totalCount, 2);
      const reviews = await Promise.all([save(balancedId, checked.revision, true), save(balancedId, checked.revision, true)]);
      assert.deepEqual(reviews.map(r => r.status).sort(), [200, 409]);
      const final = await reviewProof(balancedId);
      assert.equal(final.bridge.status, 'APPROVED');
      assert.equal(final.canReject, false);
      assert.equal(final.bridge.reviewedByUserId, secondReviewer);
      assert.equal(await db.auditEvent.count({ where: { action: 'LEDGER_PROOF_APPROVED', engagementId } }), 1);
      assert.equal(await db.auditEvent.count({ where: { action: 'LEDGER_PROOF_COMPLETED', engagementId } }), 2);
      await assert.rejects(db.clientLedgerProofReview.delete({ where: { proofId: balancedId } }));
      let revokedRequest: object;
      let reviewedPackageId: string;
      let independentPackageId: string | undefined;
      let packageServer: Awaited<ReturnType<typeof listen>> | undefined;
      const journalServer = await listen();
      const journalRoot = journalServer.origin + '/api/ui/datasets/' + sourceId + '/journal-drafts';
      const queuePath = '/api/ui/accounting/evidence';
      assert.equal((await read(journalServer.origin + queuePath)).status, 403);
      const ownersUrl = accounting.origin + '/api/ui/accounting/task-owners';
      assert.equal((await read(ownersUrl)).status, 403);
      const scheduledOwnerAccess = await db.roleGrant.create({ data: { ...grant, engagementId,
        capability: 'ADJUSTMENT_MANAGE', grantedAt: new Date(Date.now() + 86400000) } });
      assert.equal((await read(ownersUrl)).status, 403);
      await db.roleGrant.update({ where: { id: scheduledOwnerAccess.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      const choicesUrl = accounting.origin + '/api/ui/accounting/remeasurement/choices?engagementId=' + engagementId + '&periodId=' + first.id;
      assert.equal((await read(choicesUrl)).status, 403);
      const manage = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_MANAGE' } });
      const post = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_POST', userId: reviewerId } });
      try {
        const initialEvidenceQueue = await ok(await read(journalServer.origin + queuePath));
        assert.deepEqual(new Set(initialEvidenceQueue.map((r: { evidenceId: string }) => r.evidenceId)), recordedRiskIds);
        for (const id of recordedRiskIds) {
          const native = await ok(await read(journalServer.origin + queuePath + '/JOURNAL_RISK/' + id));
          assert.deepEqual([native.id, native.kind, native.status, native.source.id, native.source.retainedDigest,
            native.source.currentDigest], [id, 'JOURNAL_RISK', 'OPEN', ledgerBatch.id,
            ledgerBatch.normalizedDatasetDigest, ledgerBatch.normalizedDatasetDigest]);
          assert.equal(native.inputsCurrent, true);
          assert.doesNotMatch(native.blockers.join(' '), /flagged transaction are unavailable|no retained source digest/i);
        }
        const inPlanning = await ok(await read(journalRoot));
        assert.equal(inPlanning.canCreate, false);
        await db.engagement.update({ where: { id: engagementId }, data: { state: 'FIELDWORK_EXECUTION', version: { increment: 1 } } });
        assert.equal((await read(choicesUrl.replace(first.id, randomUUID()))).status, 403);
        assert.equal((await read(choicesUrl.replace(engagementId, other))).status, 403);
        assert.deepEqual(await ok(await read(ownersUrl)), { hasAssignedEngagements: true, hasMoreOwners: false, owners: [] });
        const beforeRates = await ok(await read(choicesUrl));
        assert.equal(beforeRates.functionalCurrency, 'QAR');
        assert.equal(beforeRates.canPrepare, true);
        assert.equal(beforeRates.glLines.some((line: { currency: string; originalAmount: string }) =>
          line.currency === 'USD' && line.originalAmount === '0.000003'), true);
        assert.equal(beforeRates.glLines.some((line: { currency: string }) => line.currency === 'QAR'), false);
        const rateSet = await db.currencyConfiguration.create({ data: { firmId, kind: 'SET', code: 'USD', source: 'Fixture',
          version: 1, createdByUserId: fixtureUser } });
        await db.currencyObservation.create({ data: { configurationId: rateSet.id, fromCurrency: 'USD', toCurrency: 'QAR',
          rateDate: new Date('2025-12-31'), rateType: 'CLOSING', rate: '3.640000', createdByUserId: fixtureUser } });
        const policy = await db.currencyConfiguration.create({ data: { firmId, kind: 'POLICY', code: 'Reporting',
          functionalCurrency: 'QAR', presentationCurrency: 'USD', createdByUserId: fixtureUser } });
        assert.deepEqual(await ok(await read(choicesUrl)), beforeRates);
        for (const configurationId of [rateSet.id, policy.id]) {
          await db.currencyApproval.create({ data: { configurationId, approvedByUserId: reviewerId, revision: 'a'.repeat(64) } });
        }
        const afterRates = await ok(await read(choicesUrl));
        assert.notEqual(afterRates.baseRevision, beforeRates.baseRevision);
        assert.deepEqual(afterRates.rateSets, [{ id: rateSet.id, label: 'USD v1 · Fixture' }]);
        assert.equal(afterRates.policies[0].id, policy.id);
        const reviewChoices = await ok(await read(choicesUrl, reviewer));
        assert.equal(reviewChoices.canPrepare, false);
        assert.notEqual(reviewChoices.baseRevision, afterRates.baseRevision);
        const fx = accounting.origin + '/api/ui/accounting/remeasurement';
        const workspaceFx = await ok(await read(fx));
        assert.ok(workspaceFx.contexts.some((c: { engagementId: string; periodId: string }) =>
          c.engagementId === engagementId && c.periodId === first.id));
        assert.ok(workspaceFx.contexts.every((c: { engagementId: string }) => c.engagementId === engagementId));
        assert.deepEqual(workspaceFx.history, []);
        const snapshot = async (file: string) => {
          const key = 'graph:fixture/' + randomUUID();
          const sha256 = createHash('sha256').update(key).digest('hex');
          const document = await db.document.create({ data: { engagementId: file, key, sha256, filename: 'FX.pdf' } });
          return db.documentVersion.create({ data: { engagementId: file, documentId: document.id, sequence: 1,
            provider: 'graph', storageReference: key, driveId: 'fixture', itemId: randomUUID(), versionId: '1',
            eTag: 'fixture', sha256, sizeBytes: key.length, createdBy: fixtureUser } });
        };
        const evidence = await snapshot(engagementId);
        const fxLine = { reference: 'USD receivable', snapshotId: evidence.id, sourceLineId: afterRates.glLines[0].id,
          isMonetary: true, currency: 'USD', foreignAmount: '0.000003', priorCarrying: '0.000001', historicalRateDate: null };
        const fxRequest = { clientId, engagementId, periodId: first.id, policyId: policy.id, rateSetId: rateSet.id,
          asOfDate: '2025-12-31', reviewToken: afterRates.baseRevision, items: [fxLine] };
        assert.equal((await write(fx, { ...fxRequest, reviewToken: beforeRates.baseRevision })).status, 409);
        assert.equal((await write(fx, fxRequest, reviewer)).status, 403);
        assert.equal((await write(fx, { ...fxRequest, clientId: randomUUID() })).status, 403);
        for (const bad of [{ reviewed: false }, { asOfDate: '2025-12-30' }, { items: [fxLine, fxLine] },
          { items: [{ ...fxLine, snapshotId: (await snapshot(other)).id }] },
          { items: [{ ...fxLine, sourceLineId: randomUUID() }] }, { items: [{ ...fxLine, foreignAmount: '1.1234567' }] }])
          assert.equal((await write(fx, { ...fxRequest, ...bad })).status, 400);
        assert.equal(await db.fxSchedule.count(), 0);
        const [savedFx, replayFx] = await Promise.all([write(fx, fxRequest).then(ok), write(fx, fxRequest).then(ok)]);
        assert.deepEqual(savedFx, replayFx);
        assert.equal(await db.fxSchedule.count(), 1);
        const fxUrl = fx + '/' + savedFx.value;
        const preparedFx = await ok(await read(fxUrl));
        assert.equal(preparedFx.canApprove, false);
        assert.equal(preparedFx.schedule.status, 'SUBMITTED');
        assert.equal(preparedFx.schedule.totalForeignExchangeAdjustment, '0.000010');
        assert.equal(preparedFx.schedule.items[0].evidenceSha256, evidence.sha256);
        assert.equal(preparedFx.schedule.items[0].remeasuredFunctionalAmount, '0.000011');
        assert.equal((await write(fxUrl + '/approve', { reviewToken: preparedFx.reviewToken })).status, 400);
        await assert.rejects(db.fxDecision.create({ data: { scheduleId: savedFx.value, actorId: fixtureUser,
          reviewToken: preparedFx.reviewToken, status: 'APPROVED' } }));
        const reviewFx = await ok(await read(fxUrl, reviewer));
        assert.equal(reviewFx.canApprove, true);
        const decideFx = (reviewToken: string) => write(fxUrl + '/approve', { reviewToken }, reviewer);
        assert.equal((await decideFx(preparedFx.reviewToken)).status, 409);
        const decisionsFx = await Promise.all([decideFx(reviewFx.reviewToken), decideFx(reviewFx.reviewToken)]);
        assert.deepEqual(decisionsFx.map(r => r.status).sort(), [200, 409]);
        assert.equal((await ok(decisionsFx.find(r => r.status === 200)!)).value, true);
        const approvedFx = await ok(await read(fxUrl));
        assert.equal(approvedFx.schedule.approvedByUserId, reviewerId);
        assert.equal((await ok(await read(fx))).history[0].status, 'APPROVED');
        assert.equal(await db.auditEvent.count({ where: { engagementId, resourceId: savedFx.value } }), 2);
        await assert.rejects(db.fxSchedule.updateMany({ data: { total: '0' } }));
        await assert.rejects(db.fxDecision.deleteMany({ where: { scheduleId: savedFx.value } }));
        if (process.env['RUN_FX_BROWSER'] === '1') {
          const fxBrowser = await listen();
          try {
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
                '--grep', 'Compare remeasurement', '--output', 'dist/parity-fx'], {
                env: { ...process.env, INTAKE_FIXTURE_ORIGIN: fxBrowser.origin, INTAKE_FIXTURE_ID: engagementId,
                  INTAKE_PERIOD: first.id, FX_SNAPSHOT: evidence.id }, stdio: 'inherit',
              });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('FX browser verification failed')));
            });
          } finally { await fxBrowser.application.close(); }
        }
        // A deliberately inconsistent synthetic import must remain inspectable after a failed review.
        const retainedFx = await db.fxSchedule.findUniqueOrThrow({ where: { id: savedFx.value } });
        const inconsistent = await db.fxSchedule.create({ data: { ...retainedFx, id: randomUUID(),
          items: JSON.parse(JSON.stringify(retainedFx.items)), inputHash: 'f'.repeat(64), total: '99' } });
        const staleUrl = fx + '/' + inconsistent.id;
        const obsolete = await ok(await read(staleUrl, reviewer));
        assert.equal((await write(staleUrl + '/approve', { reviewToken: obsolete.reviewToken }, reviewer)).status, 409);
        const staleFx = await ok(await read(staleUrl, reviewer));
        assert.equal(staleFx.schedule.status, 'STALE');
        assert.equal(staleFx.schedule.approvedByUserId, null);
        assert.equal(staleFx.canApprove, false);
        const context = await ok(await read(journalRoot));
        assert.equal(context.canCreate, true);
        assert.equal(context.datasetId, sourceId);
        assert.equal((await ok(await read(journalRoot.replace(sourceId, second)))).canCreate, false);
        assert.equal((await ok(await read(journalRoot, reviewer))).canCreate, false);
        const entry = { requestId: randomUUID(), reviewBasis: context.reviewBasis, journalNumber: 'AJ-001',
          purpose: 'REPORTING_ADJUSTMENT', origin: 'AUDIT_PROPOSED', reason: 'Reconcile cash', evidenceReference: 'AJ-100',
          lines: [{ accountCode: '001', debit: '10.000001', credit: '0' }, { accountCode: '002', debit: '0', credit: '10.000001' }] };
        const previewEntry = (extra = {}) => write(journalRoot + '/preview', { ...entry, reviewed: false, ...extra });
        assert.equal((await previewEntry({ reviewBasis: inPlanning.reviewBasis })).status, 409);
        for (const invalid of [{ accountCode: 'firm-account' }, { debit: '1e1' }, { debit: '-10' },
          { debit: '10.0000001' }, { credit: '1' }, { debit: '10' }]) {
          const bad = { lines: [{ ...entry.lines[0], ...invalid }, entry.lines[1]] };
          const refused = (await ok(await previewEntry(bad))).value;
          assert.equal(refused.canProceed, false);
          assert.equal(refused.errors.length, 1);
          assert.equal((await write(journalRoot, { ...entry, ...bad })).status, 400);
        }
        assert.equal((await write(journalRoot, entry, reviewer)).status, 403);
        assert.equal((await write(journalRoot, { ...entry, reviewed: false })).status, 400);
        const planned = (await ok(await previewEntry())).value;
        assert.equal(planned.totalDebit, '10.000001');
        assert.equal(planned.totalCredit, '10.000001');
        const receipt = journalRoot + '/receipts/' + entry.requestId + '?requestHash=' + planned.requestHash;
        assert.deepEqual(await ok(await read(receipt)), { found: false, receipt: null });
        const race = await Promise.all([write(journalRoot, entry).then(ok), write(journalRoot, entry).then(ok)]);
        assert.deepEqual(race[0], race[1]);
        assert.deepEqual(await ok(await read(receipt)), { found: true, receipt: race[0].value });
        assert.deepEqual(await ok(await read(receipt, reviewer)), { found: false, receipt: null });
        assert.equal((await read(receipt.replace(planned.requestHash, '0'.repeat(64)))).status, 409);
        assert.equal((await write(journalRoot, { ...entry, reason: 'Different reason' })).status, 409);
        const journalId = race[0].value.journalId;
        const journalList = journalServer.origin + '/api/ui/accounting/journals';
        const journalUrl = journalList + '/' + journalId;
        assert.equal((await ok(await read(journalList, reviewer)))[0].id, journalId);
        const review = await ok(await read(journalUrl + '/workspace', reviewer));
        assert.equal(review.history[0].id, race[0].value.id);
        assert.equal(review.revision, 1);
        assert.equal(review.totalDebit, '10.000001');
        const detailResponse = await read(journalUrl, reviewer);
        assert.equal(detailResponse.headers.get('cache-control'), 'no-store');
        const journalDetail = await ok(detailResponse);
        const journalRow = await db.adjustmentJournal.findUniqueOrThrow({ where: { id: journalId } });
        assert.deepEqual(journalDetail, { id: journalId, journalNumber: 'AJ-001', status: 'Draft', revision: 1,
          baseDatasetId: sourceId, createdAt: journalRow.createdAt.toISOString(), createdByUserId: fixtureUser,
          lines: planned.lines, totalDebit: '10.000001', totalCredit: '10.000001',
          managementDecision: null, managementEvidenceMode: null, managementJournalRevision: null,
          canPost: false, canExport: false });
        assert.deepEqual(await ok(await read(journalUrl)), journalDetail);
        assert.equal((await read(journalUrl, { cookie: 'auditsphere_session=' + secondSession })).status, 403);
        assert.equal((await read(journalList + '/' + randomUUID(), reviewer)).status, 403);
        assert.equal((await read(journalUrl + '/workspace?historyPage=2')).status, 400);
        assert.equal((await read(journalUrl + '/history/' + randomUUID())).status, 403);
        const history = await ok(await read(journalUrl + '/history/' + race[0].value.id, reviewer));
        assert.deepEqual(history.after.lines, planned.lines);
        assert.equal(history.before.status, 'NOT_CREATED');
        const retained = await db.periodJournalCreation.findUniqueOrThrow({ where: { journalId } });
        assert.deepEqual(retained.originalLines, planned.lines);
        assert.equal(retained.decisionId, accepted);
        assert.equal(await db.adjustmentJournal.count({ where: { engagementId, status: 'DRAFT' } }), 1);
        await assert.rejects(db.periodJournalCreation.delete({ where: { journalId } }));
        const { postAdjustmentJournal } = await import('@auditsphere/server');
        await assert.rejects(postAdjustmentJournal(reviewerId, engagementId, journalId, { expectedVersion: 1 }), /source-bound/);
        const workspace = (headers = xsrf) => read(journalUrl + '/workspace', headers).then(ok);
        const intent = (view: { reviewBasis: string }, action: string) => ({
          requestId: randomUUID(), action, reviewBasis: view.reviewBasis, reason: 'Recheck cash', evidenceReference: 'AJ-101',
          reversalNumber: '', lines: [] as typeof entry.lines,
        });
        const command = (body: object, headers = xsrf) => write(journalUrl + '/actions', body, headers);
        const check = (body: object, headers = xsrf) => write(journalUrl + '/preview', { ...body, reviewed: false }, headers).then(ok);
        const initial = await workspace();
        assert.equal(initial.canEdit, true);
        assert.equal(review.canEdit, false);
        const submit = intent(initial, 'SUBMIT');
        assert.equal((await command({ ...submit, reviewed: false })).status, 400);
        assert.equal((await command({ ...submit, requestId: entry.requestId })).status, 409);
        assert.equal((await command(intent(review, 'SUBMIT'), reviewer)).status, 403);
        await assert.rejects(db.adjustmentJournal.update({ where: { id: journalId }, data: { status: 'POSTED', postedBy: reviewerId, postedAt: new Date() } }));
        await assert.rejects(db.adjustmentJournalLine.updateMany({ where: { journalId }, data: { debit: '5' } }));
        await assert.rejects(db.adjustmentJournalLine.create({ data: { journalId, position: 3, draftRevision: 2, accountCode: '001', debit: '1' } }));
        const submitted = (await check(submit)).value;
        assert.equal(submitted.canProceed, true);
        const saved = await Promise.all([command(submit).then(ok), command(submit).then(ok)]);
        assert.deepEqual(saved[0], saved[1]);
        const lookup = journalUrl + '/receipts/' + submit.requestId + '?requestHash=' + submitted.requestHash;
        assert.deepEqual(await ok(await read(lookup)), { found: true, receipt: saved[0].value });
        assert.equal((await ok(await read(lookup, reviewer))).found, false);
        assert.equal((await command({ ...submit, evidenceReference: 'changed' })).status, 409);
        assert.equal((await command(intent(initial, 'SUBMIT'))).status, 409);
        const submittedView = await workspace(reviewer);
        assert.equal(submittedView.canPost, true);
        assert.equal(submittedView.canReturn, true);
        assert.equal((await ok(await read(journalUrl, reviewer))).canPost, true);
        assert.equal((await ok(await read(journalUrl))).canPost, false);
        await db.membership.update({ where: { userId_engagementId: { userId: fixtureUser, engagementId } }, data: { role: 'REVIEWER' } });
        const both = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_POST' } });
        const conflicted = await workspace();
        assert.equal(conflicted.canPost, false);
        assert.equal(conflicted.canReturn, false);
        assert.equal((await command(intent(conflicted, 'POST'))).status, 400);
        await db.roleGrant.update({ where: { id: both.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        await db.membership.update({ where: { userId_engagementId: { userId: fixtureUser, engagementId } }, data: { role: 'PREPARER' } });
        const sendBack = intent(submittedView, 'RETURN');
        assert.equal((await check({ ...sendBack, reason: 'a'.repeat(2001) }, reviewer)).value.canProceed, false);
        await ok(await command(sendBack, reviewer));
        const returned = await workspace();
        assert.equal(returned.returnReason, sendBack.reason);
        assert.equal(returned.revision, 1);
        const edit = { ...intent(returned, 'UPDATE'), reason: 'Correct cash', lines: [
          { ...entry.lines[0], debit: '10.000002' }, { ...entry.lines[1], credit: '10.000002' }] };
        const invalidEdit = { ...edit, lines: [entry.lines[0], edit.lines[1]] };
        assert.equal((await check(invalidEdit)).value.canProceed, false);
        assert.equal((await command(invalidEdit)).status, 400);
        const changed = (await ok(await command(edit))).value;
        const correction = await ok(await read(journalUrl + '/history/' + changed.id, reviewer));
        assert.deepEqual(correction.before.lines, planned.lines);
        assert.equal(correction.after.lines[0].debit, '10.000002');
        assert.equal(correction.after.revision, 2);
        assert.deepEqual(await ok(await read(journalUrl + '/history/' + race[0].value.id, reviewer)), history);
        await ok(await command(intent(await workspace(), 'SUBMIT')));
        assert.equal((await command(intent(submittedView, 'POST'), reviewer)).status, 409);
        const posting = intent(await workspace(reviewer), 'POST');
        const reviewedPost196=(await check(posting,reviewer)).value;
        assert.equal(reviewedPost196.totalCredit,'10.000002');
        assert.equal(posting.action,'POST');
        const post196={requestId:posting.requestId,reviewBasis:posting.reviewBasis,
          reason:posting.reason,evidenceReference:posting.evidenceReference,reviewed:true,expectedRequestHash:reviewedPost196.requestHash};
        const directPost196=(data:object,headers:Record<string,string>=reviewer,url=journalUrl+'/post')=>
          fetch(url,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(data)});
        const rejected196=async(response:Response,status:number,code?:string)=>{
          assert.equal(response.status,status,await response.clone().text());
          if(code) assert.equal((await response.json()).code,code);
        };
        await rejected196(await directPost196({}),400);
        await rejected196(await directPost196(post196,{cookie:reviewer.cookie}),403,'csrf.invalid');
        await rejected196(await directPost196(post196,xsrf),403,'scope.denied');
        await rejected196(await directPost196(post196,reviewer,journalUrl.replace(journalId,randomUUID())+'/post'),403,'scope.denied');
        await rejected196(await directPost196({...post196,reason:'Altered posting intent.'}),409,'revision.stale');
        assert.deepEqual(await ok(await directPost196(post196)),{value:true});
        await rejected196(await directPost196({...post196,reason:'Altered posting intent.'}),409,'idempotency.conflict');
        const mismatchedHash196=post196.expectedRequestHash==='0'.repeat(64)?'1'.repeat(64):'0'.repeat(64);
        await rejected196(await directPost196({...post196,expectedRequestHash:mismatchedHash196}),409,'revision.stale');
        assert.deepEqual(await ok(await directPost196(post196)),{value:true});
        const recovered196=(await ok(await command(posting,reviewer))).value;
        assert.deepEqual([recovered196.journalId,recovered196.action,recovered196.requestHash,recovered196.newStatus],
          [journalId,'POST',reviewedPost196.requestHash,'Posted']);
        const readReceipt196=await ok(await read(journalUrl+'/receipts/'+posting.requestId+
          '?requestHash='+reviewedPost196.requestHash,reviewer));
        assert.deepEqual(readReceipt196,{found:true,receipt:recovered196});
        assert.equal(await db.periodJournalAction.count({where:{journalId,requestId:posting.requestId,action:'POST'}}),1);
        const posted = await workspace(reviewer);
        assert.equal(posted.revision, 2);
        assert.equal(posted.status, 'Posted');
        assert.equal(posted.historyCount, 6);
        const postedDetail = await ok(await read(journalUrl, reviewer));
        assert.deepEqual(postedDetail, { ...journalDetail, status: 'Posted', revision: 2, lines: posted.lines,
          totalDebit: '10.000002', totalCredit: '10.000002' });
        assert.equal(posted.canReconcileReflection, true);
        assert.equal((await ok(await read(journalList)))[0].status, 'Posted');
        assert.equal((await command(intent(await workspace(), 'SUBMIT'))).status, 400);
        const reflection = { requestId: randomUUID(), reviewBasis: posted.reviewBasis, state: 'PARTIALLY_REFLECTED', evidence: '' };
        const reconcile = (body: object) => write(journalUrl + '/source-reflection', body, reviewer);
        assert.equal((await reconcile(reflection)).status, 400);
        const bridge = { ...reflection, evidence: 'GL-2025 line 1' };
        await ok(await reconcile(bridge));
        await ok(await reconcile(bridge));
        assert.equal((await reconcile({ ...bridge, state: 'REFLECTED' })).status, 409);
        assert.equal((await reconcile({ ...bridge, requestId: randomUUID() })).status, 409);
        const partial = await workspace(reviewer);
        assert.equal(partial.sourceReflection.state, 'PARTIALLY_REFLECTED');
        await ok(await reconcile({ ...bridge, requestId: randomUUID(), reviewBasis: partial.reviewBasis, state: 'NOT_REFLECTED' }));
        assert.equal(await db.journalReflection.count({ where: { journalId } }), 2);
        await assert.rejects(db.journalReflection.deleteMany({ where: { journalId } }));
        await assert.rejects(db.periodJournalAction.deleteMany({ where: { journalId } }));
        const original = await workspace();
        assert.equal(original.canReverse, true);
        const reverse = { ...intent(original, 'REVERSE'), reversalNumber: 'AJ-001-R', reason: 'Reverse cash correction' };
        assert.equal((await check({ ...reverse, reversalNumber: 'AJ-001' })).value.canProceed, false);
        const negative = (await check(reverse)).value;
        assert.equal(negative.lines[0].credit, '10.000002');
        assert.equal(negative.lines[1].debit, '10.000002');
        const reversal = await Promise.all([command(reverse).then(ok), command(reverse).then(ok)]);
        assert.deepEqual(reversal[0], reversal[1]);
        const linked = reversal[0].value;
        assert.equal(linked.action, 'REVERSE');
        assert.equal(linked.journalId, journalId);
        assert.notEqual(linked.resultJournalId, journalId);
        const recovery = journalUrl + '/receipts/' + reverse.requestId + '?requestHash=' + negative.requestHash;
        assert.deepEqual(await ok(await read(recovery)), { found: true, receipt: linked });
        const afterReversal = await workspace();
        assert.equal(afterReversal.status, 'Posted');
        assert.equal(afterReversal.canReverse, false);
        assert.deepEqual(afterReversal.history[0], linked);
        assert.equal((await command({ ...reverse, requestId: randomUUID(), reviewBasis: afterReversal.reviewBasis,
          reversalNumber: 'AJ-001-R2' })).status, 400);
        const linkedUrl = journalList + '/' + linked.resultJournalId;
        const reversalView = await ok(await read(linkedUrl + '/workspace'));
        assert.equal(reversalView.reversalOfId, journalId);
        assert.equal(reversalView.canEdit, false);
        assert.equal(reversalView.canSubmit, true);
        assert.deepEqual(reversalView.history[0], linked);
        assert.deepEqual(reversalView.lines, negative.lines);
        const eventPath = '/history/' + linked.id;
        const reversalHistory = await ok(await read(journalUrl + eventPath));
        assert.deepEqual(reversalHistory, await ok(await read(linkedUrl + eventPath)));
        assert.deepEqual(reversalHistory.before.lines, original.lines);
        assert.deepEqual(reversalHistory.after.lines, negative.lines);
        await assert.rejects(db.adjustmentJournal.update({ where: { id: linked.resultJournalId }, data: { reversesJournalId: null } }));
        await ok(await write(linkedUrl + '/actions', intent(reversalView, 'SUBMIT')));
        const toPost = await ok(await read(linkedUrl + '/workspace', reviewer));
        await ok(await write(linkedUrl + '/actions', intent(toPost, 'POST'), reviewer));
        assert.equal((await ok(await read(linkedUrl + '/workspace'))).status, 'Posted');
        assert.deepEqual(await ok(await read(journalUrl + eventPath)), reversalHistory);
        const planRoot = journalServer.origin + '/api/ui/datasets/' + sourceId + '/adjustment-plans';
        const planList = journalServer.origin + '/api/ui/accounting/adjustment-plans';
        const choices = await ok(await read(planRoot));
        assert.equal(choices.journals.length, 2);
        assert.equal(choices.journals[0].canInclude, true);
        assert.equal(choices.journals[1].canInclude, false);
        assert.equal((await read(planRoot + '?page=41')).status, 400);
        const selection = { journalId, revision: 2 };
        const draftPlan = { requestId: randomUUID(), action: 'CREATE', reviewBasis: choices.reviewBasis,
          reason: 'Apply approved cash', evidenceReference: 'PL-100', journals: [selection] };
        const choose = (extra = {}) => write(planRoot + '/preview', { ...draftPlan, reviewed: false, ...extra });
        assert.equal((await choose({ journals: [selection, selection] })).status, 400);
        assert.equal((await choose({ journals: [{ journalId, revision: 1 }] })).status, 403);
        assert.equal((await ok(await choose({ journals: [{ journalId: linked.resultJournalId, revision: 1 }] }))).value.canProceed, false);
        assert.equal((await write(planRoot, draftPlan, reviewer)).status, 403);
        assert.equal((await write(planRoot, { ...draftPlan, reviewed: false })).status, 400);
        const plannedSelection = (await ok(await choose())).value;
        assert.equal(plannedSelection.canProceed, true);
        const drafts = await Promise.all([write(planRoot, draftPlan).then(ok), write(planRoot, draftPlan).then(ok)]);
        assert.deepEqual(drafts[0], drafts[1]);
        const draftReceipt = planRoot + '/receipts/' + draftPlan.requestId + '?requestHash=' + plannedSelection.requestHash;
        assert.deepEqual(await ok(await read(draftReceipt)), { found: true, receipt: drafts[0].value });
        assert.equal((await ok(await read(draftReceipt, reviewer))).found, false);
        assert.equal((await write(planRoot, { ...draftPlan, reason: 'Change purpose' })).status, 409);
        const planId = drafts[0].value.planId;
        const planUrl = planList + '/' + planId;
        const reviewPlan = await ok(await read(planUrl));
        assert.equal(reviewPlan.eligibleCount, 1);
        assert.equal(reviewPlan.status, 'Draft');
        const finalize = { ...draftPlan, requestId: randomUUID(), action: 'FINALIZE', reviewBasis: reviewPlan.reviewBasis, journals: [] };
        const finalUrl = planUrl + '/finalization';
        const projected = (await ok(await write(finalUrl + '/preview', { ...finalize, reviewed: false }))).value;
        assert.equal(projected.debits, '10000000000010.000001');
        assert.equal(projected.credits, projected.debits);
        assert.equal(projected.appliedCount, 1);
        assert.equal((await write(finalUrl, finalize, reviewer)).status, 403);
        const finals = await Promise.all([write(finalUrl, finalize).then(ok), write(finalUrl, finalize).then(ok)]);
        assert.deepEqual(finals[0], finals[1]);
        assert.equal(finals[0].value.resultHash, projected.resultHash);
        assert.equal((await write(finalUrl, { ...finalize, requestId: randomUUID() })).status, 409);
        const finalReceipt = finalUrl + '/receipts/' + finalize.requestId + '?requestHash=' + projected.requestHash;
        assert.deepEqual((await ok(await read(finalReceipt))).receipt, finals[0].value);
        assert.deepEqual((await ok(await read(planUrl + '/history', reviewer))).items, [finals[0].value, drafts[0].value]);
        assert.equal((await ok(await read(planList, reviewer))).items[0].status, 'Finalized');
        const stored = await db.adjustedSnapshot.findUniqueOrThrow({ where: { planId } });
        assert.deepEqual(stored.balances, [{ accountCode: '001', amount: projected.debits }, { accountCode: '002', amount: '-' + projected.debits }]);
        await assert.rejects(db.adjustedSnapshot.delete({ where: { planId } }));
        await assert.rejects(db.adjustmentPlan.update({ where: { id: planId }, data: { members: [] } }));
        const empty = (await ok(await write(planRoot, { ...draftPlan, requestId: randomUUID(), journals: [] }))).value.planId;
        const emptyUrl = planList + '/' + empty;
        const emptyReview = await ok(await read(emptyUrl));
        const emptyIntent = { ...finalize, requestId: randomUUID(), reviewBasis: emptyReview.reviewBasis };
        await assert.rejects(db.adjustedSnapshot.create({ data: { ...stored, balances: stored.balances!, id: randomUUID(), requestId: randomUUID(), planId: empty, appliedCount: 0 } }));
        const raw = (await ok(await write(emptyUrl + '/finalization', emptyIntent))).value;
        assert.equal(raw.debits, '9999999999999.999999');
        assert.equal(raw.appliedCount, 0);
        const replaced = (await ok(await write(planRoot, { ...draftPlan, requestId: randomUUID() }))).value.planId;
        const replacedUrl = planList + '/' + replaced;
        const oldBasis = (await ok(await read(replacedUrl))).reviewBasis;
        await ok(await reconcile({ ...bridge, requestId: randomUUID(), reviewBasis: (await workspace(reviewer)).reviewBasis, state: 'REFLECTED' }));
        assert.equal((await write(replacedUrl + '/finalization', { ...finalize, requestId: randomUUID(), reviewBasis: oldBasis })).status, 409);
        const invalidated = await ok(await read(replacedUrl));
        assert.equal(invalidated.blockedCount, 1);
        assert.equal(invalidated.journals[0].reasonCode, 'reflection.changed-since-plan');
        assert.equal((await write(replacedUrl + '/finalization', { ...finalize, requestId: randomUUID(), reviewBasis: invalidated.reviewBasis })).status, 400);
        const historicalPlan = await ok(await read(planUrl));
        assert.equal(historicalPlan.resultHash, projected.resultHash);
        assert.equal(historicalPlan.blockedCount, 1);
        assert.equal((await choose()).status, 409);
        await ok(await write(linkedUrl + '/source-reflection', { requestId: randomUUID(), state: 'NOT_REFLECTED', evidence: 'GL-2025 line 2',
          reviewBasis: (await ok(await read(linkedUrl + '/workspace', reviewer))).reviewBasis }, reviewer));
        // Isolate the package journey from the journal fixture's request budget. Both use production rate limits.
        packageServer = await listen();
        {
          const root = packageServer.origin + '/api/ui/engagements/' + engagementId + '/specialist-preparation';
          const stateUrl = root + '/state?periodId=' + first.id + '&area=ASSETS';
          assert.equal((await read(root, reviewer)).status, 403);
          assert.equal((await read(root.replace(engagementId, other))).status, 403);
          assert.equal((await read(stateUrl.replace(first.id, randomUUID()))).status, 403);
          const context = await ok(await read(root));
          assert.equal(context.schedules.length, 0);
          assert.equal(context.periods.find((p: { id: string }) => p.id === first.id).canPrepare, true);
          const state = await ok(await read(stateUrl));
          assert.equal(state.nextRevision, 1);
          const fields = { clientId, engagementId, periodId: first.id, area: 'ASSETS', methodologyVersion: 'SL',
            assumptionsHash: 'a'.repeat(64), evidenceReference: 'Fixed asset register', openingAmount: '100', additionsAmount: '1',
            disposalsAmount: '0', depreciationAmount: '10', impairmentAmount: '0.000001', interestAmount: '0', currentPortion: '0',
            nonCurrentPortion: '0', capitalMovement: '0', dividends: '0', taxPaid: '0', managementAmount: '91',
            depreciationMethod: 'straight line', usefulLifeMonths: 60 };
          const intent = { fields, requestId: randomUUID(), reviewBasis: state.reviewBasis, supersedesScheduleId: null,
            reason: 'Reconcile register', reviewed: false };
          assert.equal((await write(root, intent)).status, 400);
          assert.equal((await write(root + '/preview', { ...intent, fields: { ...fields, usefulLifeMonths: 0 } })).status, 400);
          const preview = (await ok(await write(root + '/preview', intent))).value;
          assert.equal(preview.calculatedAmount, '90.999999');
          assert.equal(preview.difference, '-0.000001');
          const lookup = root + '/receipts/' + intent.requestId + '?requestHash=' + preview.requestHash;
          assert.deepEqual(await ok(await read(lookup)), { found: false, receipt: null });
          const confirm = { ...intent, reviewed: true };
          assert.equal((await write(root, confirm, reviewer)).status, 403);
          const [one, two] = await Promise.all([write(root, confirm).then(ok), write(root, confirm).then(ok)]);
          assert.deepEqual(one, two);
          assert.equal(one.value.requestHash, preview.requestHash);
          assert.equal(one.value.result.status, 'DRAFT');
          const evidence = packageServer.origin + '/api/ui/accounting/evidence/SPECIALIST/' + one.value.scheduleId;
          const inspection = await ok(await read(evidence));
          assert.equal(inspection.amounts[2].value, '90.999999');
          assert.equal(inspection.details[4].value, '60');
          assert.equal(inspection.assumptionsDigest, fields.assumptionsHash);
          assert.equal(inspection.hasCurrentReviewedProcedure, false);
          assert.equal(inspection.inputsCurrent, inspection.inputGeneration > 0 && inspection.inputGeneration === inspection.currentGeneration);
          assert.match(inspection.blockers.at(-1), /independent current-generation/);
          const independent = await ok(await read(evidence, reviewer));
          assert.notEqual((await ok(await read(evidence + '?page=19'))).reviewBasis, inspection.reviewBasis);
          assert.notEqual(independent.reviewBasis, inspection.reviewBasis);
          assert.deepEqual(independent.links, []);
          assert.equal((await read(evidence + '?page=20')).status, 400);
          assert.equal((await read(evidence.replace(one.value.scheduleId, randomUUID()))).status, 403);
          assert.equal((await write(root, { ...confirm, reason: 'different' })).status, 409);
          assert.equal((await write(root, { ...confirm, requestId: randomUUID() })).status, 409);
          const next = await ok(await read(stateUrl));
          assert.equal(next.currentScheduleId, one.value.scheduleId);
          const revision = { ...confirm, requestId: randomUUID(), reviewBasis: next.reviewBasis, supersedesScheduleId: next.currentScheduleId };
          const race = await Promise.all([write(root, revision), write(root, { ...revision, requestId: randomUUID() })]);
          assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
          assert.deepEqual(await ok(await read(lookup)), { found: true, receipt: one.value });
          assert.equal((await read(lookup.replace(preview.requestHash, '0'.repeat(64)))).status, 409);
          assert.equal((await ok(await read(root))).schedules.length, 2);
          const listing = packageServer.origin + '/api/ui/accounting/periods/' + first.id + '/evidence/specialist-schedules';
          const schedules = await ok(await read(listing));
          assert.equal(schedules.totalCount, 2);
          assert.equal(schedules.pageSize, 25);
          assert.equal(schedules.kind, 'specialist-schedules');
          assert.equal(schedules.items.length, 2);
          assert.ok(schedules.items[0].id < schedules.items[1].id);
          const successor = schedules.items.find((item: { revision: string }) => item.revision === '2');
          assert.equal(successor.supersedesScheduleId, one.value.scheduleId);
          assert.equal(successor.calculatedAmount, '90.999999');
          assert.equal(successor.difference, '-0.000001');
          assert.equal(successor.evidenceReference, fields.evidenceReference);
          assert.equal(successor.reviewedByUserId, null);
          assert.equal('fields' in successor, false);
          assert.equal('requestHash' in successor, false);
          assert.deepEqual(await ok(await read(listing, reviewer)), schedules);
          assert.deepEqual(await ok(await read(listing + '?page=2')), { ...schedules, page: 2, items: [] });
          assert.equal((await read(listing + '?page=0')).status, 400);
          assert.equal((await read(listing.replace(first.id, randomUUID()))).status, 403);
          assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'SPECIALIST_SCHEDULE_PREPARED' } }), 2);
          const reviewUrl = packageServer.origin + queuePath + '/SPECIALIST/' + successor.id + '/actions';
          const allowedReview = await ok(await read(reviewUrl, reviewer));
          assert.deepEqual(allowedReview.decisions, ['CHANGES_REQUIRED', 'REJECTED']);
          const specialistDecision = { action: 'REVIEW', decision: 'CHANGES_REQUIRED', resultId: null, resultBasis: null,
            requestId: randomUUID(), reviewBasis: allowedReview.reviewBasis, reason: 'Explain the residual',
            evidenceReference: 'WP-ASSET', reviewed: true };
          assert.equal((await (await write(reviewUrl, { ...specialistDecision, decision: 'APPROVED' }, reviewer)).json()).code, 'gate.blocked');
          await ok(await write(reviewUrl, specialistDecision, reviewer));
          const revised = (await ok(await read(listing))).items.find((item: { id: string }) => item.id === successor.id);
          assert.equal(revised.reviewedByUserId, reviewerId);
          assert.equal(revised.reviewConclusion, specialistDecision.reason);
          assert.equal((await ok(await read(root))).schedules[0].status, 'CHANGES_REQUIRED');
          await assert.rejects(db.specialistSchedule.delete({ where: { id: one.value.scheduleId } }));
          await assert.rejects(db.specialistSchedule.update({ where: { id: one.value.scheduleId }, data: { reason: 'replace' } }));
        }
        const inputs = packageServer.origin + '/api/ui/engagements/' + engagementId + '/financial-package-inputs';
        const buildOptions = await ok(await read(inputs));
        assert.deepEqual(buildOptions.mappings, [{ id: mappingId, version: 1, datasetId: sourceId }]);
        assert.deepEqual(buildOptions.plans, [{ id: empty, baseDatasetId: sourceId, resultHash: raw.resultHash }]);
        assert.deepEqual(await ok(await read(inputs, reviewer)), buildOptions);
        assert.equal((await read(inputs.replace(engagementId, other))).status, 403);
        const picker = inputs.replace('financial-package-inputs', 'specialist-preparation/source-lines?periodId=' + first.id);
        const exactSource = picker + '&mappingVersionId=' + mappingId;
        const schedule = await ok(await read(exactSource));
        assert.equal(schedule.acceptanceId, decisionId);
        assert.equal(schedule.batchId, ledgerBatch.id);
        assert.equal(schedule.sourceHash, ledgerBatch.normalizedDatasetDigest);
        assert.equal(schedule.bookId, null);
        assert.equal(schedule.lines.length, 4);
        assert.deepEqual(schedule.lines.map((l: { signedAmount: string }) => l.signedAmount).sort(),
          ['-0.000001', '-99999999999999.999999', '0.000001', '99999999999999.999999']);
        assert.equal(schedule.lines[0].journal, 'J-1');
        assert.equal(schedule.lines[3].journal, 'J-2');
        assert.deepEqual(await ok(await read(picker)), schedule);
        assert.deepEqual((await ok(await read(exactSource + '&page=2'))).lines, []);
        assert.equal((await read(exactSource + '&page=0')).status, 400);
        assert.equal((await read(exactSource.replace(mappingId, records[0].id))).status, 400);
        assert.equal((await read(exactSource.replace(mappingId, randomUUID()))).status, 403);
        assert.equal((await read(exactSource.replace(engagementId, other))).status, 403);
        const mismatch = buildOptions.periods.find((p: { periodCode: string }) => p.periodCode === '2026');
        assert.equal((await read(exactSource.replace(first.id, mismatch.id))).status, 400);
        const packages = packageServer.origin + '/api/ui/accounting/packages';
        const enqueue = packages + '/builds';
        const queuePackage = (body: object, headers = xsrf) => fetch(enqueue, {
          method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        const packageRequest = { adjustmentPlanId: empty, mappingVersionId: mappingId, framework: 'IFRS',
          periodStart: '2025-01-01', periodEnd: '2025-12-31', templateVersion: 'v1',
          supplementaryInformation: { cashBeginning: '9999999999999.999998', cashEnding: raw.debits,
            cashAccountCodes: ['001'], openingCashEvidenceReferences: ['opening'], closingCashEvidenceReferences: ['bank'],
            cashFlowLines: [{ section: 'OPERATING', description: 'Collections', amount: '0.000001', isNonCash: false,
              movementDate: '2025-01-01', activityCode: 'receipt', sourceReferences: ['J-1'], classificationRationale: 'Operating customer receipt' }],
            disclosures: [{ code: 'N1', response: 'Included', notApplicable: false }] } };
        const refusedPackage = await queuePackage(packageRequest, reviewer);
        assert.equal(refusedPackage.status, 403, await refusedPackage.text());
        assert.equal((await queuePackage({ ...packageRequest, periodEnd: '2026-01-01' })).status, 400);
        assert.equal((await queuePackage({ ...packageRequest, adjustmentPlanId: planId })).status, 400);
        assert.equal((await queuePackage({ ...packageRequest, mappingVersionId: records[0].id })).status, 400);
        assert.equal((await queuePackage({ ...packageRequest, adjustmentPlanId: randomUUID() })).status, 403);
        const queuedPackages = await Promise.all([0, 1].map(async () => ok(await queuePackage(packageRequest))));
        assert.deepEqual(queuedPackages[0], queuedPackages[1]);
        const op = queuedPackages[0].value;
        const poll = inputs.replace('financial-package-inputs', 'financial-package-builds/' + op);
        assert.equal((await read(poll, reviewer)).status, 403);
        assert.equal((await read(poll.replace(engagementId, other))).status, 403);
        const recordPath = packageServer.origin + '/api/ui/accounting/periods/' + first.id;
        const pendingRecord = await ok(await read(recordPath));
        assert.equal(pendingRecord.book, 'Local');
        assert.equal(pendingRecord.packageId, null);
        assert.equal(pendingRecord.mappingId, null);
        assert.equal((await read(recordPath.replace(first.id, randomUUID()))).status, 403);
        const waiting = await ok(await read(poll));
        assert.deepEqual(waiting, { operationId: op, status: 'PENDING', attemptCount: 0, createdAt: waiting.createdAt, completedAt: null, packageId: null });
        await assert.rejects(db.financialPackageBuild.update({ where: { operationId: op }, data: { request: {} } }));
        await assert.rejects(db.backgroundOperation.update({ where: { id: op }, data: { state: 'COMPLETED', completedAt: new Date() } }));
        await processPackages(1);
        await processPackages(0);
        const built = await ok(await read(poll));
        assert.equal(built.status, 'COMPLETED');
        assert.equal(built.attemptCount, 1);
        const detail = await ok(await read(packages + '/' + built.packageId, reviewer));
        const textServer = await listen();
        try {
          const root = textServer.origin + '/api/ui/accounting/packages/' + built.packageId;
          const postText = (action: string, headers = xsrf, body: object = {}) => fetch(root + '/' + action, {
            method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
          const format = { artifactVersion: 'financial-package-text.v1' };
          assert.equal(detail.artifact, null);
          await assert.rejects(db.packageTextRender.create({ data: { id: randomUUID(), actorId: fixtureUser,
            packageId: built.packageId, version: 'financial-package-docx.v1' } }), /Missing canonical package text/);
          assert.equal((await postText('artifact', reviewer, format)).status, 400);
          assert.equal((await postText('render', reviewer)).status, 403);
          assert.equal((await postText('render', { ...xsrf, 'x-xsrf-token': '' })).status, 403);
          const temporary = await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId, capability: 'ADJUSTMENT_MANAGE' } });
          const revokedJob = await ok(await postText('render', reviewer));
          await db.roleGrant.update({ where: { id: temporary.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await processPackages(1);
          const failed = await db.packageTextRender.findUniqueOrThrow({ where: { id: revokedJob.value } });
          assert.equal(failed.state, 'FAILED');
          assert.equal(failed.bytes, null);
          assert.equal((await postText('artifact', reviewer, format)).status, 400);
          const jobs = await Promise.all([0, 1].map(async () => ok(await postText('render'))));
          assert.deepEqual(jobs[0], jobs[1]);
          const where = { id: jobs[0].value };
          assert.equal((await db.packageTextRender.findUniqueOrThrow({ where })).state, 'QUEUED');
          await assert.rejects(db.packageTextRender.update({ where, data: { state: 'COMPLETED', finishedAt: new Date(),
            bytes: Buffer.from('invalid'), digest: '0'.repeat(64) } }));
          await processPackages(1);
          await processPackages(0);
          const retained = await db.packageTextRender.findUniqueOrThrow({ where });
          assert.equal(retained.state, 'COMPLETED');
          const artifact = (await ok(await read(root, reviewer))).artifact;
          assert.ok(artifact.renderedText.includes(detail.cashFlow[0].id + ' | 2025-01-01 | OPERATING | LEGACY'));
          assert.ok(artifact.renderedText.includes('Calculation Hash: ' + detail.calculationHash));
          assert.equal((await postText('artifact', reviewer, { ...format, packageId: randomUUID() })).status, 400);
          const file = await postText('artifact', reviewer, format);
          assert.equal(file.status, 200);
          assert.equal(file.headers.get('cache-control'), 'no-store');
          assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(file.headers.get('content-disposition'), 'attachment; filename="auditsphere-financial-package-' + built.packageId + '-r1.txt"');
          const bytes = Buffer.from(await file.arrayBuffer());
          assert.equal(bytes.toString(), artifact.renderedText);
          assert.equal(bytes.length, artifact.byteCount);
          assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.artifactSha256Hex);
          assert.deepEqual(await ok(await postText('render')), jobs[0]);
          await assert.rejects(db.packageTextRender.delete({ where }));
          await assert.rejects(db.packageTextRender.update({ where, data: { state: 'FAILED', digest: null, bytes: null } }));
          assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PACKAGE_TEXT_COMPLETED' } }), 1);
          const exports = ['xlsx', 'xlsx-controlled', 'docx', 'pdf'];
          const exportFile = (kind: string, headers = xsrf) =>
            postText('artifact', headers, { artifactVersion: 'financial-package-' + kind + '.v1' });
          assert.equal((await exportFile('xlsm')).status, 400);
          assert.equal((await exportFile('docx', reviewer)).status, 403);
          const requests = exports.map(kind => exportFile(kind));
          const repeat = exportFile('xlsx-controlled');
          const pending = { packageId: built.packageId, state: 'QUEUED' };
          const deadline = Date.now() + 10000;
          while (await db.packageTextRender.count({ where: pending }) < exports.length && Date.now() < deadline)
            await new Promise(resolve => setTimeout(resolve, 50));
          assert.equal(await db.packageTextRender.count({ where: pending }), exports.length);
          const pdfJob = await db.packageTextRender.findFirstOrThrow({ where: { ...pending, version: 'financial-package-pdf.v1' } });
          const wrong = Buffer.from('not a PDF');
          await assert.rejects(db.packageTextRender.update({ where: { id: pdfJob.id }, data: { state: 'COMPLETED',
            bytes: wrong, digest: createHash('sha256').update(wrong).digest('hex'), finishedAt: new Date() } }), /package_export_signature/);
          for (let i = 0; i < exports.length; i++) await processPackages(1);
          const hashes: Record<string, string> = {};
          for (const [i, kind] of exports.entries()) {
            const response = await requests[i]!;
            assert.equal(response.status, 200, kind);
            const extension = kind.split('-')[0];
            assert.equal(response.headers.get('content-disposition'),
              'attachment; filename="auditsphere-financial-package-' + built.packageId + '-r1.' + extension + '"');
            assert.equal(response.headers.get('cache-control'), 'no-store');
            const data = Buffer.from(await response.arrayBuffer());
            assert.equal(data.subarray(0, 2).toString(), kind === 'pdf' ? '%P' : 'PK');
            hashes[kind] = createHash('sha256').update(data).digest('hex');
            const saved = await db.packageTextRender.findFirstOrThrow({ where: { packageId: built.packageId,
              version: 'financial-package-' + kind + '.v1', state: 'COMPLETED' } });
            assert.equal(saved.digest, hashes[kind]);
            assert.deepEqual(Buffer.from(await (await exportFile(kind)).arrayBuffer()), data);
            if (kind === 'xlsx-controlled') assert.deepEqual(Buffer.from(await (await repeat).arrayBuffer()), data);
          }
          assert.equal(new Set(Object.values(hashes)).size, 4);
          assert.equal((await ok(await read(root, reviewer))).artifact.artifactSha256Hex, artifact.artifactSha256Hex);
          if (process.env['RUN_TEXT_BROWSER'] === '1') await new Promise<void>((resolve, reject) => {
            const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
              'scripts/parity/visual.config.ts', '--grep', 'Download canonical package', '--output', 'dist/parity-text'],
            { env: { ...process.env, INTAKE_FIXTURE_ORIGIN: textServer.origin, INTAKE_FIXTURE_ID: built.packageId,
              PACKAGE_EXPORT_HASHES: JSON.stringify(hashes), PACKAGE_TEXT_HASH: artifact.artifactSha256Hex }, stdio: 'inherit' });
            child.once('error', reject);
            child.once('exit', code => code === 0 ? resolve() : reject(new Error('Text browser check failed')));
          });
        } finally { await textServer.application.close(); }
        const record = await ok(await read(recordPath, reviewer));
        assert.equal(record.packageId, built.packageId);
        assert.equal(record.mappingId, mappingId);
        assert.equal(record.packageLabel, 'REVIEW_REQUIRED · v1 · QAR');
        assert.equal(record.mappingLabel, 'APPROVED · v1');
        const exerciseRetainedEvidence = async (packageServer: Awaited<ReturnType<typeof listen>>) => {
          const root = recordPath + '/evidence';
          const scope = { firmId, clientId, engagementId };
          const periodId = first.id;
          const createdAt = new Date('2026-01-02T12:00:00Z');
          const end = new Date('2025-12-31');
          const revision = 9007199254740993n;
          const task = { ...scope, periodId, title: 'Tie out cash', status: 'OPEN', assigneeUserId: fixtureUser,
            dueDate: end, phase: 'FIELDWORK', createdAt };
          await db.retainedPeriodTask.createMany({ data: [
            { ...task, id: randomUUID() },
            ...Array.from({ length: 25 }, (_, i) => ({ ...task, id: randomUUID(), engagementId: null,
              title: 'Historical task ' + i, status: 'COMPLETED', completedAt: createdAt })),
            { ...task, id: randomUUID(), engagementId: other, title: 'Restricted', dueDate: createdAt },
          ] });
          const pbc = { ...scope, objective: 'Confirm bank', area: 'BANK', periodStart: new Date('2025-01-01'),
            periodEnd: end, clientOwnerUserId: randomUUID(), firmOwnerUserId: fixtureUser, reviewerUserId: reviewerId,
            dueDate: '2026-01-04', state: 'SENT', revision, updatedAt: createdAt };
          await db.retainedPbcRequest.createMany({ data: [{ ...pbc, id: randomUUID() },
            { ...pbc, id: randomUUID(), state: 'CLOSED', dueDate: '2026-01-01' },
            { ...pbc, id: randomUUID(), periodStart: new Date('2025-01-02'), dueDate: '2026-01-01' },
            { ...pbc, id: randomUUID(), engagementId: other, dueDate: '2026-01-01' }] });
          const totals = { sourceTotal: '100.000001', glTotal: '100', residual: '0.000001', sourceHash: 'd'.repeat(64),
            inputGeneration: 1n, createdByUserId: fixtureUser, createdAt };
          const reconciliationId = randomUUID();
          const retained = { ...scope, ...totals, id: reconciliationId, periodId,
            area: 'BANK', trialBalanceDatasetId: sourceId, accountSelection: '001', asOfDate: end,
            agingBasis: 'POSTING', agingBucketRuleVersion: '1', status: 'UNRECONCILED', revision: 1n };
          await db.retainedReconciliation.create({ data: retained });
          const ids = [randomUUID(), randomUUID()].sort();
          await db.retainedReconciliationProof.createMany({ data: ids.map(id => ({ ...totals, id, reconciliationId,
            formulaVersion: 'Cash tie-out v1', itemsSignedTotal: '-0.000001', residual: '0', isReconciled: true,
            itemCount: 1, itemManifestDigest: 'e'.repeat(64) })) });
          const prep = packageServer.origin + '/api/ui/engagements/' + engagementId + '/reconciliation-preparation';
          const context = await ok(await read(prep));
          assert.equal((await read(prep.replace(engagementId, other))).status, 403);
          const tbOption = context.sources.find((s: { id: string }) => s.id === sourceId);
          assert.equal(tbOption.kind, 'TRIAL_BALANCE');
          assert.equal(tbOption.rowCount, new Set((await db.periodDatasetRow.findMany({
            where: { datasetId: sourceId }, select: { accountCode: true } })).map(r => r.accountCode)).size);
          const glOption = context.sources.find((s: { id: string }) => s.id === ledgerBatch.id);
          assert.equal(glOption.rowCount, ledgerBatch.rowCount);
          const stateUrl = prep + '/state?sourceKind=TRIAL_BALANCE&sourceId=' + sourceId;
          const selected = await ok(await read(stateUrl));
          assert.equal(selected.canPrepare, false);
          assert.equal(selected.sourceHash, tbOption.sourceHash);
          assert.match(selected.blockers.at(-1), /cannot reconcile itself/);
          assert.notEqual((await ok(await read(stateUrl, reviewer))).reviewBasis, selected.reviewBasis);
          assert.equal((await read(stateUrl.replace('TRIAL_BALANCE', 'GENERAL_LEDGER'))).status, 403);
          const glState = await ok(await read(prep + '/state?sourceKind=GENERAL_LEDGER&sourceId=' + ledgerBatch.id));
          assert.equal(glState.sourceHash, glOption.sourceHash);
          assert.equal(glState.canPrepare, false);
          const intent = { requestId: randomUUID(), reviewBasis: selected.reviewBasis, reason: 'Compare balances',
            evidenceReference: 'Control', fields: { sourceId, sourceKind: 'TRIAL_BALANCE', periodId, bookId: tbOption.bookId,
              area: 'BANK', accountCodes: ['001'], asOfDate: '2025-12-31' } };
          for (const path of [prep + '/preview', prep]) {
            const response = await write(path, intent);
            assert.equal(response.status, 400);
            assert.equal((await response.json()).code, 'gate.blocked');
          }
          assert.equal((await (await write(prep, { ...intent, reviewed: false })).json()).code, 'accounting.reconciliation-rejected');
          const duplicate = { ...intent, fields: { ...intent.fields, accountCodes: ['001', ' 001'] } };
          assert.equal((await (await write(prep + '/preview', duplicate)).json()).code, 'accounting.reconciliation-rejected');
          assert.equal(await db.retainedReconciliationPreparation.count(), 0);
          const requestHash = 'b'.repeat(64);
          const lookup = prep + '/receipts/' + intent.requestId + '?requestHash=' + requestHash;
          assert.deepEqual(await ok(await read(lookup)), { found: false, receipt: null });
          await db.retainedReconciliationPreparation.create({ data: { id: randomUUID(), firmId, reconciliationId,
            requestId: intent.requestId, requestHash, actorId: fixtureUser, reason: 'Historical tie out',
            evidenceReference: 'Statement', createdAt } });
          const recovery = await ok(await read(lookup));
          assert.equal(recovery.receipt.result.reconciliationId, reconciliationId);
          assert.equal(recovery.receipt.result.sourceTotal, '100.000001');
          assert.equal(recovery.receipt.result.status, 'UNRECONCILED');
          assert.deepEqual(await ok(await read(lookup, reviewer)), { found: false, receipt: null });
          assert.equal((await read(lookup.replace(requestHash, 'c'.repeat(64)))).status, 409);
          const inspection = packageServer.origin + '/api/ui/accounting/reconciliations/';
          const url = inspection + reconciliationId;
          const itemIds = Array.from({ length: 26 }, () => randomUUID()).sort();
          const items = itemIds.map((id, i) => ({ id, reconciliationId, stableItemId: 'Movement ' + (i + 1),
            signedAmount: i === 0 ? '-0.000001' : '0', currency: 'QAR', itemDate: end, reason: 'Bank timing',
            evidenceReference: 'Statement', disposition: 'OPEN', dateBasis: 'POSTING', agingBucket: 'CURRENT',
            isCredit: i === 0, settlementReference: '' }));
          await db.retainedReconciliationItem.createMany({ data: items.slice(0, 25) });
          const before = await ok(await read(url, reviewer));
          assert.equal(before.sourceAvailable, true);
          assert.equal(before.sourceId, sourceId);
          assert.equal(before.hasMore, false);
          assert.equal(before.items[0].signedAmount, '-0.000001');
          assert.equal(before.latestProof.id, ids[1]);
          assert.equal(before.latestProof.isReconciled, true);
          assert.equal(before.latestProof.matchesCurrentInputs, false);
          assert.equal(before.canReuseApprovedEvidence, false);
          assert.match(before.blockers[0], /independently evidenced/);
          await db.retainedReconciliationItem.create({ data: { ...items[25]!, itemDate: createdAt,
            linkedJournalId: randomUUID(), linkedJournalRevision: 1n } });
          const refreshed = await ok(await read(url, reviewer));
          assert.notEqual(refreshed.reviewBasis, before.reviewBasis);
          assert.equal(refreshed.hasMore, true);
          assert.deepEqual(refreshed.items, before.items);
          assert.match(refreshed.blockers.join(' '), /different currency or a date/);
          assert.match(refreshed.blockers.join(' '), /correction journal changed/);
          assert.equal((await ok(await read(url + '?page=1'))).items[0].id, itemIds[25]);
          assert.equal((await read(url + '?page=800')).status, 403);
          assert.equal((await read(url + '?page=-1')).status, 403);
          const hidden = randomUUID();
          await db.retainedReconciliation.create({ data: { ...retained, id: hidden, engagementId: other } });
          assert.equal((await read(inspection + hidden)).status, 403);
          const valuation = url + '/valuation-preparation/';
          const ecl = valuation + 'ECL', inventory = valuation + 'INVENTORY';
          const lossState = await ok(await read(ecl));
          const stockState = await ok(await read(inventory));
          assert.equal(lossState.canPrepare, false);
          assert.equal(stockState.canPrepare, false);
          assert.notEqual(lossState.reviewBasis, stockState.reviewBasis);
          assert.match(stockState.blockers.join(' '), /complete current source/);
          assert.equal((await read(valuation + 'OTHER')).status, 403);
          assert.equal((await read(ecl.replace(reconciliationId, hidden))).status, 403);
          const common = { methodologyVersion: 'v1', assumptionsHash: 'a'.repeat(64), reason: 'Year end', evidenceReference: 'Ref' };
          const lossIntent = { requestId: randomUUID(), reviewBasis: lossState.reviewBasis, fields: { ...common,
            method: 'PROVISION_MATRIX_V1', probabilityOfDefault: '0.25', lossGivenDefault: '0.5', managementOverlay: '1',
            managementExpectedLoss: '3', bookedAmount: '10' } };
          const stockIntent = { requestId: randomUUID(), reviewBasis: stockState.reviewBasis, fields: { ...common,
            method: 'LOWER_COST_NRV_V1', quantity: '2.000001', unitCost: '3', nrvPerUnit: '2.5',
            obsolescenceReserve: '0.000001', bookAmount: '6' } };
          assert.equal((await write(ecl + '/preview', { ...lossIntent,
            fields: { ...lossIntent.fields, probabilityOfDefault: '1e-1' } })).status, 400);
          const loss = (await ok(await write(ecl + '/preview', lossIntent))).value;
          assert.equal(loss.calculatedAmount, '13.500000');
          assert.equal(loss.difference, '3.500000');
          assert.equal(loss.canProceed, false);
          const stock = (await ok(await write(inventory + '/preview', stockIntent))).value;
          assert.equal(stock.difference, '-0.999998');
          assert.equal(stock.canProceed, false);
          assert.equal((await write(ecl + '/preview', stockIntent)).status, 400);
          assert.equal((await write(ecl + '/preview', lossIntent, reviewer)).status, 409);
          assert.equal((await write(ecl, { ...lossIntent, reviewed: false })).status, 400);
          assert.equal((await (await write(ecl, lossIntent)).json()).code, 'gate.blocked');
          assert.equal((await (await write(inventory, stockIntent)).json()).code, 'gate.blocked');
          assert.equal(await db.retainedValuationPreparation.count(), 0);
          const check = ecl + '/receipts/' + lossIntent.requestId + '?requestHash=' + loss.requestHash;
          assert.deepEqual(await ok(await read(check)), { found: false, receipt: null });
          await db.retainedValuationPreparation.create({ data: { id: randomUUID(), firmId, reconciliationId,
            actorId: fixtureUser, requestId: lossIntent.requestId, requestHash: loss.requestHash, evidenceId, kind: 'ECL',
            reason: common.reason, evidenceReference: common.evidenceReference, createdAt } });
          const historical = await ok(await read(check));
          assert.equal(historical.receipt.evidenceId, evidenceId);
          assert.deepEqual((await ok(await write(ecl, lossIntent))).value, historical.receipt);
          assert.equal((await write(ecl, { ...lossIntent, fields: { ...lossIntent.fields, reason: 'Changed' } })).status, 409);
          assert.equal((await read(check.replace('/ECL/', '/INVENTORY/'))).status, 409);
          assert.deepEqual(await ok(await read(check, reviewer)), { found: false, receipt: null });
          const assessment = { firmId, reconciliationId, version: 1, status: 'DRAFT', inputGeneration: 1n,
            reconciliationSourceHash: totals.sourceHash, assumptionsHash: common.assumptionsHash, methodologyVersion: 'v1',
            asOfDate: end, createdByUserId: fixtureUser, createdAt };
          const expected = { ...assessment, proposedJournalId: journalId, id: evidenceId, kind: 'ECL', method: 'PROVISION_MATRIX_V1',
            eligibleExposure: totals.sourceTotal, probabilityOfDefault: '0.25', lossGivenDefault: '0.5',
            managementOverlay: '1', managementExpectedLoss: '3', bookedAmount: '10',
            calculatedAmount: loss.calculatedAmount, difference: loss.difference };
          const wrongSource = randomUUID(), wrongJournal = randomUUID(), wrongTotal = randomUUID();
          const alternate = await db.periodDataset.findUniqueOrThrow({ where: { id: second } });
          await db.retainedReconciliation.create({ data: { ...retained, id: wrongSource, periodId: alternate.periodId,
            bookId: alternate.bookId, trialBalanceDatasetId: second } });
          const hiddenId = randomUUID(), mismatch = randomUUID(), orphan = randomUUID();
          await db.retainedValuation.createMany({ data: [expected, { ...expected, id: hiddenId, reconciliationId: hidden },
            { ...expected, id: wrongJournal, reconciliationId: wrongSource },
            { ...expected, id: wrongTotal, difference: '3.500001' },
            { ...expected, id: orphan, proposedJournalId: randomUUID() },
            { ...expected, id: mismatch, calculatedAmount: '999', reviewedByUserId: fixtureUser, reviewedAt: createdAt,
              status: 'APPROVED', assumptionsHash: 'invalid' },
            { ...assessment, id: stockId, kind: 'INVENTORY', method: 'LOWER_COST_NRV_V1', status: 'STALE',
              quantity: '2.000001', unitCost: '3', nrvPerUnit: '2.5', obsolescenceReserve: '0.000001', bookedAmount: '6',
              calculatedAmount: stock.calculatedAmount, difference: stock.difference }] });
          const analysis = packageServer.origin + '/api/ui/accounting/evidence/';
          const access = analysis + 'ECL/' + evidenceId;
          const inspected = await ok(await read(access));
          assert.equal(inspected.proposedJournalId, journalId);
          assert.equal(inspected.source.reconciliationId, reconciliationId);
          assert.equal(inspected.source.currentChecksPass, false);
          assert.equal(inspected.inputsCurrent, false);
          assert.equal(inspected.amounts[4].value, '13.500000');
          assert.equal(inspected.amounts[1].unit, 'RATIO');
          assert.doesNotMatch(inspected.blockers.join(' '), /No substitute/);
          assert.notEqual(inspected.reviewBasis, (await ok(await read(access, reviewer))).reviewBasis);
          assert.equal((await read(access + '?page=20')).status, 400);
          assert.equal((await read(analysis + 'INVENTORY/' + evidenceId)).status, 403);
          assert.equal((await read(analysis + 'ECL/' + hiddenId)).status, 403);
          assert.equal((await read(analysis + 'ECL/' + orphan)).status, 403);
          assert.equal((await read(analysis + 'ECL/' + wrongJournal)).status, 403);
          const drift = await ok(await read(analysis + 'ECL/' + wrongTotal));
          assert.equal(drift.amounts[7].value, '3.500001');
          assert.match(drift.blockers.join(' '), /No substitute/);
          const bad = await ok(await read(analysis + 'ECL/' + mismatch));
          assert.equal(bad.amounts[4].value, '999.000000');
          assert.equal(bad.assumptionsDigest, null);
          assert.match(bad.blockers.join(' '), /No substitute.*independent retained reviewer/);
          const inspectedStock = await ok(await read(analysis + 'INVENTORY/' + stockId));
          assert.equal(inspectedStock.amounts[6].value, '-0.999998');
          assert.match(inspectedStock.blockers.join(' '), /explicitly stale/);
          assert.doesNotMatch(inspectedStock.blockers.join(' '), /No substitute/);
          await assert.rejects(db.retainedValuation.update({ where: { id: stockId }, data: { status: 'APPROVED' } }));
          const flaggedLine = await db.clientLedgerLine.findFirstOrThrow({ where: { batchId: ledgerBatch.id } });
          const risk = { id: riskId, batchId: ledgerBatch.id, transactionId: flaggedLine.id, ruleCode: 'MANUAL',
            reason: 'Manual entry', selectedForTesting: true, managementExplanation: 'Year-end accrual',
            corroborationReference: 'Schedule A', disposition: 'Reviewed by management', status: 'CLEARED',
            score: '87.123456', evidenceReference: 'Ledger test', createdByUserId: fixtureUser, createdAt,
            reviewedByUserId: fixtureUser, reviewedAt: createdAt };
          const missing = randomUUID();
          await db.retainedJournalRisk.createMany({ data: [risk, { ...risk, id: missing, transactionId: randomUUID(),
            score: '100.000001', status: 'OPEN' }] });
          const riskUrl = analysis + 'JOURNAL_RISK/';
          const flag = await ok(await read(riskUrl + riskId));
          assert.equal(flag.amounts[0].value, risk.score);
          assert.equal(flag.source.id, ledgerBatch.id);
          assert.equal(flag.source.currentDigest, ledgerBatch.normalizedDatasetDigest);
          assert.equal(flag.source.retainedDigest, null);
          assert.equal(flag.inputsCurrent, false);
          assert.match(flag.blockers.join(' '), /no retained source digest.*independent retained reviewer/);
          assert.doesNotMatch(flag.blockers.join(' '), /flagged transaction are unavailable/);
          assert.notEqual((await ok(await read(riskUrl + riskId, reviewer))).reviewBasis, flag.reviewBasis);
          assert.equal((await read(riskUrl + riskId + '?page=20')).status, 400);
          assert.equal((await read(riskUrl + randomUUID())).status, 403);
          const broken = await ok(await read(riskUrl + missing));
          assert.match(broken.blockers.join(' '), /unsupported inputs.*flagged transaction are unavailable/);
          await assert.rejects(db.retainedJournalRisk.update({ where: { id: riskId }, data: { score: '0' } }));
          const snapshot = (prior: string) => {
            const inputSnapshotJson = JSON.stringify({ ClientId: clientId, EngagementId: engagementId, PeriodId: periodId,
              ComparisonPeriodId: alternate.periodId, Area: 'SALES', Measure: 'Revenue', CurrentAmount: 'CURRENT',
              PriorAmount: 'PRIOR', BudgetAmount: null, Currency: 'QAR', DenominatorBasis: 'Absolute prior',
              FormulaVersion: 'v1', MovementFlags: ['UP'], SeasonalityExplanation: 'None', Explanation: 'Seasonal sales' })
              .replace('"CURRENT"', '9999999999999.999999').replace('"PRIOR"', prior);
            return { inputSnapshotJson, inputHash: createHash('sha256').update(inputSnapshotJson).digest('hex') };
          };
          const reviewRow = { ...scope, id: analyticalId, periodId, comparisonPeriodId: alternate.periodId,
            inputGeneration: BigInt(inspected.currentGeneration), area: 'SALES', measure: 'Revenue',
            currentAmount: '9999999999999.999999', priorAmount: '-9999999999999.999999', ratio: '2', currency: 'QAR',
            denominatorBasis: 'Absolute prior', formulaVersion: 'v1', movementFlags: 'UP', seasonalityExplanation: 'None',
            explanation: 'Seasonal sales', reviewConclusion: '', status: 'DRAFT', createdByUserId: fixtureUser, createdAt,
            ...snapshot('-9999999999999.999999') };
          const changed = randomUUID(), noPrior = randomUUID(), corrupt = randomUUID(), wrongRatio = randomUUID();
          await db.retainedAnalyticalReview.createMany({ data: [reviewRow,
            { ...reviewRow, id: changed, currentAmount: '9999999999999.999998' },
            { ...reviewRow, id: noPrior, priorAmount: '0', ratio: null, ...snapshot('0') },
            { ...reviewRow, id: corrupt, inputHash: '0'.repeat(64), status: 'STALE' },
            { ...reviewRow, id: wrongRatio, ratio: '2.000001' }] });
          const analytical = analysis + 'ANALYTICAL/';
          const exact = await ok(await read(analytical + analyticalId));
          assert.equal(exact.replayMatchesInputs, true);
          assert.equal(exact.inputsCurrent, true);
          assert.equal(exact.hasCurrentReviewedProcedure, false);
          assert.equal(exact.amounts[0].value, reviewRow.currentAmount);
          assert.equal(exact.amounts[3].value, '2.000000');
          assert.notEqual((await ok(await read(analytical + analyticalId, reviewer))).reviewBasis, exact.reviewBasis);
          for (const key of [changed, corrupt, wrongRatio]) {
            const invalid = await ok(await read(analytical + key));
            assert.equal(invalid.replayMatchesInputs, false);
            assert.equal(invalid.inputsCurrent, false);
          }
          const insufficient = await ok(await read(analytical + noPrior));
          assert.equal(insufficient.replayMatchesInputs, true);
          assert.equal(insufficient.amounts[3].value, null);
          assert.match(insufficient.blockers.join(' '), /no zero ratio/);
          await assert.rejects(db.retainedAnalyticalReview.delete({ where: { id: analyticalId } }));
          const resultsUrl = analytical + analyticalId + '/procedure-results';
          assert.equal((await ok(await read(resultsUrl))).count, 0);
          const procedures = Array.from({ length: 30 }, (_, i) => ({ ...scope, id: randomUUID(),
            engagementId: i === 29 ? other : engagementId, procedureCode: 'REV-' + i,
            status: i === 0 || i >= 25 ? 'REVIEWED' : 'SUBMITTED', currentResultRevision: i === 27 ? 2 : 1 }));
          const papers = procedures.map(p => ({ id: randomUUID(), procedureId: p.id }));
          const results = papers.map((p, i) => ({ id: randomUUID(), procedureId: p.procedureId, workpaperId: p.id,
            revision: 1, inputGeneration: reviewRow.inputGeneration + (i === 28 ? 1n : 0n), status: procedures[i]!.status,
            preparedByUserId: fixtureUser, reviewedByUserId: i === 0 ? fixtureUser : i >= 25 ? reviewerId : null,
            reviewedAt: i === 0 || i >= 25 ? createdAt : null }));
          const linkIds = procedures.map(() => randomUUID()).sort();
          const links = results.map((r, i) => ({ id: linkIds[i]!, evidenceId: analyticalId, evidenceKind: 'ANALYTICAL',
            resultId: r.id, linkedByUserId: fixtureUser, linkedAt: createdAt }));
          await db.retainedAuditProcedure.createMany({ data: procedures });
          await db.retainedWorkpaper.createMany({ data: papers });
          {
            const url = (i: number) => proofServer.origin + '/api/ui/audit/workpapers/' + papers[i]!.id;
            const workpaperId = papers[25]!.id;
            const at = createdAt.toISOString();
            const record = { index: 'A-12', title: 'Revenue', objective: 'Occurrence', templateVersion: '1',
              procedure: 'Trace invoices', linkedProcedureTitle: 'Revenue testing', revision: '9007199254740993',
              status: 'SUBMITTED', workPerformed: 'Traced sample', conclusion: 'Agreed', createdAt: at, submittedAt: at,
              submissions: ['9007199254740992', '9007199254740993'].map(revision => ({ revision, submittedAt: at, conclusion: null })),
              evidence: [{ linkId: randomUUID(), uploadIntentId: randomUUID(), fileName: 'invoice.pdf',
                contentSha256: 'b'.repeat(64), note: null, linkedAt: at }], physicalEvidence: ['A (12) — Shelf 3'] };
            await db.retainedWorkpaperContent.createMany({ data: [25, 29].map(i => ({
              workpaperId: papers[i]!.id, policyGeneration: 3n, record })) });
            await db.retainedWorkpaperDraft.create({ data: { workpaperId, ownerUserId: fixtureUser, record: {
              lifecycle: 'ACTIVE', draftId: randomUUID(), baseWorkpaperRevision: '1', baseInputGeneration: '1',
              basePolicyGeneration: '3', draftRevision: '7', workPerformed: 'Private notes', conclusion: 'Pending',
              lastSaveId: randomUUID(), lastSavedAt: at } } });
            const view = await ok(await read(url(25)));
            assert.equal(view.draft.lifecycle, 'TARGET_CHANGED');
            assert.equal(view.draft.workPerformed, 'Private notes');
            assert.equal(view.submissions[0].revision, record.revision);
            assert.deepEqual(view.evidence, record.evidence);
            assert.deepEqual(view.physicalEvidence, record.physicalEvidence);
            assert.equal((await read(url(29))).status, 403);
            assert.equal((await read(url(24))).status, 403);
            const access = await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId, capability: 'FIELDWORK_WRITE' } });
            const shared = await ok(await read(url(25), reviewer));
            assert.equal(shared.draft.lifecycle, 'NONE');
            assert.equal(shared.draft.workPerformed, record.workPerformed);
            assert.equal(JSON.stringify(shared).includes('Private notes'), false);
            const procedureUrl = (id: string) => proofServer.origin + '/api/ui/procedures/' + id;
            const open = (id: string) => write(procedureUrl(id) + '/workpaper', {});
            const planned = randomUUID();
            const stage = async (id: string) => (await db.$queryRaw<{ status: string; currentResultRevision: bigint }[]>`
              SELECT status, "currentResultRevision" FROM "CurrentAuditProcedure" WHERE id = ${id}::uuid`)[0]!;
            await db.retainedAuditProcedure.create({ data: { ...scope, id: planned, status: 'PLANNED',
              procedureCode: 'REV-100', currentResultRevision: 0 } });
            assert.equal((await open(planned)).status, 400);
            assert.equal((await open(procedures[29]!.id)).status, 403);
            assert.equal((await ok(await open(procedures[25]!.id))).value, workpaperId);
            await db.retainedProcedureDefinition.create({ data: { procedureId: planned, title: 'Revenue',
              effectiveTitle: 'Cutoff', effectiveWording: 'Trace the final invoice', definitionRevision: 2,
              policyGeneration: 3n, applicabilityStatus: 'APPLICABLE' } });
            const { workpaperFieldwork } = await import('../../ui/src/app/features/audit/plan-contracts.js');
            const procedureList = async () => workpaperFieldwork(await ok(await read(auditPlanUrl.replace('/audit-plan', '/fieldwork'))), 'procedures');
            const beforeOpen = await procedureList();
            assert.equal(beforeOpen.canManageFieldwork, true);
            assert.equal(beforeOpen.procedures.find(p => p.id === planned)?.workpaperId, null);
            const [opened, repeated] = await Promise.all([open(planned).then(ok), open(planned).then(ok)]);
            assert.equal(opened.value, repeated.value);
            const linked = (await procedureList()).procedures.find(p => p.id === planned);
            assert.equal(linked?.workpaperId, opened.value);
            assert.equal(linked?.status, 'IN_PROGRESS');
            const register = decodePlan(await ok(await read(auditPlanUrl)), 'register');
            assert.equal(register.workpapers.find(p => p.id === workpaperId)?.revision, record.revision);
            assert.equal(register.workpapers.some(p => p.id === papers[29]!.id), false);
            assert.equal(JSON.stringify(register).includes('Private notes'), false);
            assert.equal(await db.retainedWorkpaper.count({ where: { procedureId: planned } }), 1);
            assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'WORKPAPER_CREATED' } }), 1);
            assert.deepEqual(await stage(planned), { status: 'IN_PROGRESS', currentResultRevision: 0n });
            const createdUrl = proofServer.origin + '/api/ui/audit/workpapers/' + opened.value;
            const created = await ok(await read(createdUrl));
            assert.equal(created.title, 'Cutoff');
            assert.equal(created.objective, 'Procedure REV-100: Cutoff');
            assert.equal(created.procedure, 'Trace the final invoice');
            assert.equal(created.linkedProcedureTitle, 'Revenue');
            assert.equal(created.revision, '1');
            assert.equal(created.draft.basePolicyGeneration, '3');
            assert.equal((await (await write(procedureUrl(planned) + '/results', {})).json()).code, 'request.invalid');
            assert.equal((await (await write(proofServer.origin + '/api/ui/procedure-results/' + randomUUID() + '/review', {})).json()).code,
              'request.invalid');
            const workingId = randomUUID();
            for (const id of [workingId, browserPaper]) await db.retainedAuditProcedure.create({ data: { ...scope, id: randomUUID(), procedureCode: 'TEST-' + id,
              status: 'IN_PROGRESS', currentResultRevision: 0, papers: { create: { id, content: { create: {
                policyGeneration: 3n, record: { ...record, status: 'WORKING', submittedAt: null, submissions: [],
                  workPerformed: null, conclusion: null } } } } } } });
            const paper = proofServer.origin + '/api/ui/audit/workpapers/' + workingId;
            const commands = paper + '/commands/';
            const state = async () => ok(await read(commands + 'state'));
            // 157: reserving a real working paper never advances or bypasses its existing authority.
            {
              const failure=async(response:Response,status:number,code:string)=>{
                assert.equal(response.status,status,await response.clone().text());
                assert.equal((await response.json()).code,code);
              };
              const entitlement=(userId:string,capability:string)=>db.roleGrant.create({data:{...grant,engagementId,userId,capability}});
              // Locks have their own exact wire body: the older write() helper adds reviewed:true.
              const lockCommand=(url:string,body:object,headers=xsrf)=>fetch(url,{
                method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body),
              });
              const acquireUrl=proofServer.origin+'/api/ui/engagements/'+engagementId+'/locks';
              const releaseUrl=(id:string)=>proofServer.origin+'/api/ui/locks/'+id+'/release';
              const acquire=(auth=xsrf,paperId=workingId,scopeId=engagementId)=>
                lockCommand(acquireUrl.replace(engagementId,scopeId),{documentKey:paperId},auth);
              await failure(await acquire(),403,'scope.denied');
              const reserveWriter=await entitlement(fixtureUser,'WORKPAPER_RESERVE');
              const reserveReviewer=await entitlement(reviewerId,'WORKPAPER_RESERVE');
              try {
                await failure(await acquire(xsrf,papers[29]!.id),403,'scope.denied');
                const paperBefore=await db.retainedWorkpaperContent.findUniqueOrThrow({where:{workpaperId:workingId}});
                const beforeReservation=await state();
                const savedBefore={expectedDraftRevision:'0',baseWorkpaperRevision:record.revision,
                  baseInputGeneration:beforeReservation.workpaper.inputGeneration,basePolicyGeneration:'3',
                  workPerformed:'Synthetic reservation exclusion',conclusion:'Unchanged'};
                const check={requestId:randomUUID(),reviewed:false,fields:{action:'SAVE_DRAFT',save:savedBefore,discard:null,submit:null}};
                const preLock=await ok(await write(commands+'prepare-save',check));
                const originalReservation=(await ok(await acquire(reviewer))).value;
                assert.match(originalReservation,/^[a-f0-9-]{36}$/i);
                assert.equal((await ok(await acquire(reviewer))).value,originalReservation);
                const physicalReservation=await db.workpaperReservation.findUniqueOrThrow({where:{id:originalReservation}});
                assert.deepEqual([physicalReservation.workpaperId,physicalReservation.holderUserId],[workingId,reviewerId]);
                await failure(await acquire(),409,'gate.blocked');
                await failure(await write(paper+'/draft',{...savedBefore,saveId:check.requestId,
                  expectedRequestHash:preLock.value.requestHash,reviewBasis:beforeReservation.reviewBasis,reviewed:true}),409,'gate.blocked');
                await failure(await lockCommand(releaseUrl(originalReservation),{}),403,'scope.denied');
                const ownerToken=xsrf.cookie.match(/(?:^|; *)auditsphere_session=([^;]+)/)?.[1];
                assert.ok(ownerToken);
                const writerSession=await db.staffSession.findUniqueOrThrow({where:{
                  tokenHash:createHash('sha256').update(ownerToken).digest('hex'),
                }});
                const writerEpoch=await db.identitySessionRevocation.aggregate({where:{userId:fixtureUser},_max:{revokedBefore:true}});
                await assert.rejects(db.workpaperCommand.create({data:{workpaperId:workingId,sequence:1n,firmId,
                  actorId:fixtureUser,actorSessionId:writerSession.id,actorEpoch:String(writerEpoch._max.revokedBefore?.getTime()??0),
                  requestId:check.requestId,requestHash:preLock.value.requestHash,action:'SAVE_DRAFT',draft:savedBefore,receipt:{},
                }}),/Workpaper is already reserved/);
                assert.equal(await db.workpaperCommand.count({where:{workpaperId:workingId}}),0);
                const blockedSave=await write(commands+'actions',{...check,expectedRequestHash:preLock.value.requestHash});
                assert.equal(blockedSave.status,409,await blockedSave.clone().text());
                assert.equal((await state()).canSaveDraft,false);
                assert.deepEqual(await db.retainedWorkpaperContent.findUniqueOrThrow({where:{workpaperId:workingId}}),paperBefore);
                assert.equal(await db.retainedWorkpaperDraft.count({where:{workpaperId:workingId}}),0);
                assert.deepEqual(await ok(await lockCommand(releaseUrl(originalReservation),{},reviewer)),{value:true});
                assert.deepEqual(await ok(await lockCommand(releaseUrl(originalReservation),{},reviewer)),{value:true});
                const physicalRelease=await db.workpaperReservationRelease.findUniqueOrThrow({where:{reservationId:originalReservation}});
                assert.equal(physicalRelease.actorUserId,reviewerId);
                assert.equal((await state()).canSaveDraft,true);
                const hold=await db.engagementHold.create({data:{...scope,id:randomUUID(),
                  kind:'PROFESSIONAL',reason:'Synthetic reservation hold',createdAt:new Date()}});
                try {
                  const held=await acquire();
                  assert.ok([400,409].includes(held.status),await held.clone().text());
                  assert.equal((await held.json()).code,'gate.blocked');
                  assert.equal((await state()).canSaveDraft,false);
                } finally {await db.engagementHold.update({where:{id:hold.id},data:{releasedAt:new Date()}});}
                assert.equal((await state()).canSaveDraft,true);
                if(process.env['RUN_NATIVE_WORKPAPER_RESERVATION_BROWSER']==='1') {
                  await new Promise<void>((done,reject)=>{
                    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                      env:{...process.env,NATIVE_WORKPAPER_RESERVATION_ORIGIN:proofServer.origin,
                        NATIVE_WORKPAPER_RESERVATION_ENGAGEMENT_ID:engagementId,NATIVE_WORKPAPER_RESERVATION_WORKPAPER_ID:browserPaper,
                        NATIVE_WORKPAPER_RESERVATION_STAFF_COOKIE:xsrf.cookie.split(';')[0],
                        NATIVE_WORKPAPER_RESERVATION_OTHER_COOKIE:reviewer.cookie.split(';')[0]},stdio:'inherit',
                    });
                    child.once('error',reject);
                    child.once('exit',code=>code===0?done():reject(new Error('Native workpaper reservation browser verification failed.')));
                  });
                }
              } finally {
                for(const cap of [reserveWriter,reserveReviewer])
                  await db.roleGrant.update({where:{id:cap.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
              await failure(await acquire(),403,'scope.denied');
            }
            // 169: old paths accept only exact retained reviewed intent and continue using the locked C17 kernel.
            {
              const directId=randomUUID();
              await db.retainedAuditProcedure.create({data:{...scope,id:randomUUID(),procedureCode:'DIRECT-WP-'+directId,
                status:'IN_PROGRESS',currentResultRevision:0,papers:{create:{id:directId,content:{create:{
                  policyGeneration:3n,record:{...record,status:'WORKING',submittedAt:null,submissions:[],workPerformed:null,conclusion:null},
                }}}}}});
              const direct=proofServer.origin+'/api/ui/audit/workpapers/'+directId;
              const c=direct+'/commands/';
              const directState=async()=>ok(await read(c+'state'));
              const decline=async(response:Response,status:number,code?:string)=>{
                assert.equal(response.status,status,await response.clone().text());
                if(code) assert.equal((await response.json()).code,code);
              };
              const first=await directState();
              const save={expectedDraftRevision:'0',baseWorkpaperRevision:record.revision,
                baseInputGeneration:first.workpaper.inputGeneration,basePolicyGeneration:'3',
                workPerformed:'Synthetic whose source intent is retained',conclusion:'Retained synthetic conclusion'};
              const saveId=randomUUID();
              await decline(await write(direct+'/draft',{...save,saveId}),400,'request.invalid');
              const firstIntent={requestId:saveId,fields:{action:'SAVE_DRAFT',save,discard:null,submit:null}};
              const prepared=(await ok(await write(c+'prepare-save',firstIntent))).value;
              const executeSave={...save,saveId,reviewed:true,reviewBasis:first.reviewBasis,expectedRequestHash:prepared.requestHash};
              await decline(await write(direct+'/draft',executeSave,{...xsrf,'x-xsrf-token':''}),403,'csrf.invalid');
              await decline(await write(direct+'/draft',{...executeSave,reviewed:false}),400,'request.invalid');
              await decline(await write(direct+'/draft',{...executeSave,baseWorkpaperRevision:Number(record.revision)}),400,'request.invalid');
              const retainedDraft=(await ok(await write(direct+'/draft',executeSave))).value;
              assert.deepEqual([retainedDraft.nativeReviewedCommandOnly,retainedDraft.workpaperId,retainedDraft.baseWorkpaperRevision,
                retainedDraft.draftRevision,retainedDraft.lastSaveId,retainedDraft.lifecycle],[true,directId,record.revision,'1',saveId,'ACTIVE']);
              assert.deepEqual((await ok(await write(direct+'/draft',executeSave))).value,retainedDraft);
              assert.equal((await ok(await read(c+'receipts/'+saveId+'?requestHash='+prepared.requestHash))).found,true);
              assert.equal((await ok(await read(c+'receipts/'+saveId+'?requestHash='+prepared.requestHash,reviewer))).found,false);
              await decline(await write(direct+'/draft',{...executeSave,reviewBasis:'d'.repeat(64)}),409,'idempotency.conflict');
              const discard={expectedDraftRevision:'1'};
              await decline(await write(direct+'/draft/discard',discard),400,'request.invalid');
              const discardIntent={requestId:randomUUID(),reviewBasis:(await directState()).reviewBasis,
                fields:{action:'DISCARD_DRAFT',save:null,discard,submit:null}};
              const discardPreview=(await ok(await write(c+'preview',discardIntent))).value;
              const discardExact={...discard,requestId:discardIntent.requestId,reviewed:true,reviewBasis:discardIntent.reviewBasis,
                expectedRequestHash:discardPreview.requestHash};
              assert.deepEqual(await ok(await write(direct+'/draft/discard',discardExact)),{value:true});
              assert.deepEqual(await ok(await write(direct+'/draft/discard',discardExact)),{value:true});
              const restartId=randomUUID();
              const restartPreview=(await ok(await write(c+'prepare-save',{...firstIntent,requestId:restartId}))).value;
              const restored=(await ok(await write(direct+'/draft',{...executeSave,saveId:restartId,
                reviewBasis:(await directState()).reviewBasis,expectedRequestHash:restartPreview.requestHash}))).value;
              assert.equal(restored.draftRevision,'2');
              const submit={expectedRevision:record.revision,expectedDraftRevision:'2',draftSaveId:restartId,
                workPerformed:save.workPerformed,conclusion:save.conclusion};
              await decline(await write(direct+'/submit',submit),400,'request.invalid');
              const submitIntent={requestId:randomUUID(),reviewBasis:(await directState()).reviewBasis,
                fields:{action:'SUBMIT',save:null,discard:null,submit}};
              const submitPreview=(await ok(await write(c+'preview',submitIntent))).value;
              const submitExact={...submit,requestId:submitIntent.requestId,reviewed:true,reviewBasis:submitIntent.reviewBasis,
                expectedRequestHash:submitPreview.requestHash};
              const held=await db.engagementHold.create({data:{...scope,id:randomUUID(),kind:'PROFESSIONAL',
                reason:'Synthetic reviewed direct workpaper hold',createdAt:new Date()}});
              try {await decline(await write(direct+'/submit',submitExact),409);}
              finally {await db.engagementHold.update({where:{id:held.id},data:{releasedAt:new Date()}});}
              const submittedDirect=(await ok(await write(direct+'/submit',submitExact))).value;
              assert.deepEqual([submittedDirect.nativeReviewedCommandOnly,submittedDirect.workpaperId,submittedDirect.index,
                submittedDirect.title,submittedDirect.revision],[true,directId,record.index,record.title,'9007199254740994']);
              assert.deepEqual((await ok(await write(direct+'/submit',submitExact))).value,submittedDirect);
              assert.equal(await db.workpaperCommand.count({where:{workpaperId:directId}}),4);
            }
            const initial = await state();
            assert.equal(initial.canSaveDraft, true);
            const save = { expectedDraftRevision: '0', baseWorkpaperRevision: record.revision,
              baseInputGeneration: initial.workpaper.inputGeneration, basePolicyGeneration: '3',
              workPerformed: '  Agreed records  ', conclusion: 'Verified' };
            const intent = { requestId: randomUUID(), reviewed: false,
              fields: { action: 'SAVE_DRAFT', save, discard: null, submit: null } };
            const prepare = async (input: object) => (await ok(await write(commands + 'prepare-save', input))).value;
            const prepared = await prepare(intent);
            assert.equal(prepared.canonicalInput.save.workPerformed, 'Agreed records');
            const execute = (input: object) => write(commands + 'actions', input);
            const dispatch = { ...intent, expectedRequestHash: prepared.requestHash };
            const [a, b] = await Promise.all([execute(dispatch).then(ok), execute(dispatch).then(ok)]);
            assert.deepEqual(a, b);
            const firstSave = a.value;
            assert.equal(firstSave.commandEvent.after.draft?.draftRevision, '1');
            assert.equal((await execute({ ...dispatch, fields: { ...intent.fields, save: { ...save, conclusion: 'Changed' } } })).status, 409);
            assert.equal((await write(commands + 'prepare-save', { ...intent, requestId: randomUUID() })).status, 409);
            const lookup = commands + 'receipts/' + intent.requestId + '?requestHash=' + prepared.requestHash;
            assert.equal((await ok(await read(lookup, reviewer))).found, false);
            assert.equal((await ok(await read(paper, reviewer))).draft.workPerformed, '');
            const discard = { requestId: randomUUID(), reviewBasis: (await state()).reviewBasis,
              fields: { action: 'DISCARD_DRAFT', discard: { expectedDraftRevision: '1' }, save: null, submit: null } };
            const preview = async (input: object) => (await ok(await write(commands + 'preview', input))).value;
            const finalDiscard = { ...discard, expectedRequestHash: (await preview(discard)).requestHash };
            assert.equal((await execute({ ...finalDiscard, reviewed: false })).status, 400);
            assert.equal((await ok(await execute(finalDiscard))).value.commandEvent.after.draft.lifecycle, 'DISCARDED');
            assert.equal((await ok(await read(paper))).draft.lifecycle, 'DISCARDED');
            const restart = { ...intent, requestId: randomUUID() };
            const next = await prepare(restart);
            await ok(await execute({ ...restart, expectedRequestHash: next.requestHash }));
            const ready = await state();
            assert.equal(ready.workpaper.draft?.draftRevision, '2');
            assert.equal(ready.canSubmit, true);
            const submit = { expectedRevision: record.revision, expectedDraftRevision: '2', draftSaveId: restart.requestId,
              workPerformed: 'Agreed records', conclusion: 'Verified' };
            const freeze = { requestId: randomUUID(), reviewBasis: ready.reviewBasis,
              fields: { action: 'SUBMIT', submit, discard: null, save: null } };
            assert.equal((await write(commands + 'preview', { ...freeze, fields: { ...freeze.fields,
              submit: { ...submit, draftSaveId: intent.requestId } } })).status, 409);
            const final = { ...freeze, expectedRequestHash: (await preview(freeze)).requestHash };
            const hold = await db.engagementHold.create({ data: { ...scope, id: randomUUID(),
              kind: 'PROFESSIONAL', reason: 'Workpaper hold', createdAt: new Date() } });
            assert.equal((await state()).canSubmit, false);
            assert.equal((await open(planned)).status, 400);
            assert.equal((await execute(final)).status, 409);
            await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
            const published = (await ok(await execute(final))).value;
            assert.equal(published.commandEvent.after.revision, '9007199254740994');
            assert.deepEqual(await stage(initial.workpaper.procedureId),
              { status: 'SUBMITTED', currentResultRevision: 9007199254740994n });
            assert.equal(await db.retainedProcedureResult.count({ where: { procedureId: initial.workpaper.procedureId } }), 0);
            const native = createdUrl + '/commands/';
            const nativeSave = { ...intent, requestId: randomUUID(), fields: { ...intent.fields, save: {
              ...save, baseWorkpaperRevision: '1', baseInputGeneration: created.draft.baseInputGeneration } } };
            const saveHash = (await ok(await write(native + 'prepare-save', nativeSave))).value.requestHash;
            await ok(await write(native + 'actions', { ...nativeSave, expectedRequestHash: saveHash }));
            const nativeState = await ok(await read(native + 'state'));
            const nativeSubmit = { ...freeze, requestId: randomUUID(), reviewBasis: nativeState.reviewBasis,
              fields: { ...freeze.fields, submit: { ...submit, expectedRevision: '1', expectedDraftRevision: '1',
                draftSaveId: nativeSave.requestId } } };
            const submitHash = (await ok(await write(native + 'preview', nativeSubmit))).value.requestHash;
            await ok(await write(native + 'actions', { ...nativeSubmit, expectedRequestHash: submitHash }));
            assert.deepEqual(await stage(planned), { status: 'SUBMITTED', currentResultRevision: 2n });
            assert.equal((await ok(await open(planned))).value, opened.value);
            // A retained result with a coincident revision must not become eligible via a paper submission.
            await db.retainedProcedureResult.create({ data: { id: randomUUID(), procedureId: planned,
              workpaperId: opened.value, revision: 2, inputGeneration: reviewRow.inputGeneration,
              status: 'SUBMITTED', preparedByUserId: fixtureUser } });
            assert.equal((await ok(await read(resultsUrl))).count, 0);
            assert.equal((await ok(await open(initial.workpaper.procedureId))).value, workingId);
            assert.deepEqual((await ok(await execute(final))).value, published);
            assert.equal((await state()).canSaveDraft, false);
            assert.equal((await ok(await read(paper, reviewer))).submissions[0].conclusion, 'Verified');
            assert.deepEqual((await ok(await read(lookup))).receipt, firstSave);
            assert.deepEqual((await ok(await write(commands + 'recover', intent))).value.receipt, firstSave);
            assert.equal(await db.workpaperCommand.count({ where: { workpaperId: workingId } }), 4);
            await assert.rejects(db.workpaperCommand.deleteMany({ where: { workpaperId: workingId } }));
            await db.roleGrant.update({ where: { id: access.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
            assert.equal((await read(url(25), reviewer)).status, 403);
            await assert.rejects(db.retainedWorkpaperContent.delete({ where: { workpaperId } }));
          }
          await db.retainedProcedureResult.createMany({ data: results });
          await db.retainedAccountingLink.createMany({ data: links.filter((_, i) => i !== 26) });
          const firstLinks = await ok(await read(analytical + analyticalId));
          assert.equal(firstLinks.linkCount, 28);
          assert.equal(firstLinks.hasCurrentReviewedProcedure, true);
          assert.equal(firstLinks.links.length, 25);
          assert.equal(firstLinks.links.some((x: { isCurrentReviewedResult: boolean }) => x.isCurrentReviewedResult), false);
          assert.notEqual(firstLinks.reviewBasis, exact.reviewBasis);
          const moreLinks = await ok(await read(analytical + analyticalId + '?page=1'));
          assert.deepEqual(moreLinks.links.map((x: { isCurrentReviewedResult: boolean }) => x.isCurrentReviewedResult), [true, false, false]);
          const choicesPage = await ok(await read(resultsUrl));
          assert.equal(choicesPage.reviewBasis, firstLinks.reviewBasis);
          assert.equal(choicesPage.count, 27);
          assert.equal(choicesPage.hasMore, true);
          const eligible = [...choicesPage.rows, ...(await ok(await read(resultsUrl + '?page=1'))).rows];
          assert.deepEqual(eligible.map(x => x.resultId), results.slice(0, 27).map(x => x.id).sort());
          assert.equal(eligible.filter(x => !x.alreadyLinked)[0].resultId, results[26]!.id);
          assert.equal(eligible.filter(x => x.currentIndependentReview).length, 2);
          assert.equal((await read(resultsUrl + '?page=20')).status, 400);
          await assert.rejects(db.retainedAccountingLink.delete({ where: { id: linkIds[0]! } }));
          const actionServer = await listen();
          try {
            const base = actionServer.origin + queuePath + '/ANALYTICAL/';
            const target = base + analyticalId, actions = target + '/actions';
            const state = await ok(await read(actions, reviewer));
            assert.deepEqual(state.decisions, ['APPROVED', 'CHANGES_REQUIRED', 'REJECTED']);
            assert.equal((await ok(await read(actions))).canReview, false);
            assert.equal((await read(actions + '?page=40')).status, 400);
            const decision = { action: 'REVIEW', decision: 'APPROVED', resultId: null, resultBasis: null,
              requestId: randomUUID(), reviewBasis: state.reviewBasis, reason: 'Movement independently verified',
              evidenceReference: 'WP-REV', reviewed: true };
            assert.equal((await write(actions, decision)).status, 403);
            assert.equal((await write(actions, { ...decision, reviewed: false }, reviewer)).status, 400);
            const preview = (await ok(await write(target + '/preview', decision, reviewer))).value;
            assert.equal(preview.canProceed, true);
            const freeze = await db.engagementHold.create({ data: { ...scope, id: randomUUID(),
              kind: 'PROFESSIONAL', reason: 'Review hold', createdAt: new Date() } });
            assert.equal((await ok(await read(actions, reviewer))).canReview, false);
            assert.equal((await (await write(actions, decision, reviewer)).json()).code, 'gate.blocked');
            await db.engagementHold.update({ where: { id: freeze.id }, data: { releasedAt: new Date() } });
            const approvals = await Promise.all([write(actions, decision, reviewer).then(ok), write(actions, decision, reviewer).then(ok)]);
            assert.deepEqual(approvals[0], approvals[1]);
            const saved = approvals[0].value;
            assert.equal(saved.requestHash, preview.requestHash);
            const lookup = target + '/receipts/' + decision.requestId + '?requestHash=' + preview.requestHash;
            assert.deepEqual(await ok(await read(lookup, reviewer)), { found: true, receipt: saved });
            assert.deepEqual(await ok(await read(lookup)), { found: false, receipt: null });
            assert.equal((await write(actions, { ...decision, reason: 'Changed' }, reviewer)).status, 409);
            const retainedState = await ok(await read(actions));
            assert.equal(retainedState.canLink, false);
            assert.deepEqual(retainedState.history, [saved]);
            assert.equal((await ok(await read(target))).status, 'APPROVED');
            assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'ACCOUNTING_EVIDENCE_REVIEW' } }), 2);
            await assert.rejects(db.accountingEvidenceAction.delete({ where: { id: saved.id } }));
            const pending = base + wrongRatio;
            const picker = await ok(await read(pending + '/procedure-results'));
            const option = picker.rows.find((r: { status: string }) => r.status === 'SUBMITTED');
            const link = { ...decision, action: 'LINK', decision: '', requestId: randomUUID(), reviewBasis: picker.reviewBasis,
              resultId: option.resultId, resultBasis: option.resultBasis };
            assert.equal((await write(pending + '/preview', { ...link, resultBasis: '0'.repeat(64) })).status, 409);
            assert.equal((await ok(await write(pending + '/preview', link))).value.canProceed, true);
            const linked = (await ok(await write(pending + '/actions', link))).value;
            assert.equal((await ok(await read(pending))).links[0].id, linked.linkId);
            assert.equal((await write(pending + '/actions', { ...link, requestId: randomUUID() })).status, 409);
            assert.deepEqual((await ok(await read(pending + '/actions', reviewer))).decisions, []);
          } finally { await actionServer.application.close(); }
          const queueUrl = packageServer.origin + queuePath;
          const queue = await ok(await read(queueUrl));
          assert.deepEqual(await ok(await read(queueUrl, reviewer)), queue);
          const byId = (id: string) => queue.find((x: { evidenceId: string }) => x.evidenceId === id);
          assert.equal(byId(analyticalId).linkStatus, 'REVIEWED_RESULT');
          assert.equal(byId(analyticalId).workpaperId, papers[25]!.id);
          assert.equal(byId(analyticalId).status, 'APPROVED');
          assert.equal(byId(wrongRatio).linkStatus, 'LINKED_PENDING_REVIEW');
          assert.equal(byId(analyticalId).reference, reviewRow.explanation);
          assert.equal(byId(analyticalId).kind, 'ANALYTICAL');
          assert.equal(byId(riskId).isTerminal, true);
          assert.equal(byId(riskId).inputGeneration, null);
          assert.equal(byId(riskId).isStale, true);
          assert.equal(byId(missing).isTerminal, false);
          assert.equal(byId(hidden), undefined);
          assert.equal(byId(hiddenId), undefined);
          assert.equal(byId(reconciliationId).linkStatus, 'SOURCE_REVIEW_REQUIRED');
          assert.equal(byId(reconciliationId).reference, '001');
          assert.equal(byId(stockId).kind, 'INVENTORY');
          assert.equal(byId(evidenceId).kind, 'ECL');
          assert.equal(byId(evidenceId).currentGeneration, inspected.currentGeneration);
          assert.equal(byId(evidenceId).isStale, inspected.currentGeneration !== inspected.inputGeneration);
          assert.equal(byId(mismatch).isTerminal, true);
          assert.equal(byId(mismatch).linkStatus, 'LINK_PENDING');
          assert.equal(byId(mismatch).workpaperId, null);
          assert.equal(queue.filter((x: { kind: string }) => x.kind === 'SPECIALIST').length, 2);
          assert.equal(queue.find((x: { kind: string }) => x.kind === 'SPECIALIST').reference, 'Fixed asset register');
          const oversized = randomUUID();
          await db.retainedReconciliation.create({ data: { ...retained, periodId: periodLinks.items[0].id,
            trialBalanceDatasetId: null, id: oversized, revision } });
          assert.equal((await read(inspection + oversized)).status, 400);
          await assert.rejects(db.retainedReconciliationItem.deleteMany({ where: { reconciliationId } }));
          await assert.rejects(db.retainedReconciliation.delete({ where: { id: reconciliationId } }));
          await assert.rejects(db.retainedPeriodTask.updateMany({ where: { periodId }, data: { title: 'replace' } }));
          const summary = await ok(await read(root, reviewer));
          assert.equal(summary.categories.length, 9);
          for (const category of summary.categories) {
            const page = await ok(await read(root + '/' + category.kind, reviewer));
            assert.equal(page.totalCount, category.totalCount);
            assert.equal(page.items.length, Math.min(25, page.totalCount));
            if (category.kind === 'reconciliations') {
              assert.equal(page.items[0].revision, '1');
              assert.equal(page.items[0].latestProof.id, ids[1]);
              assert.equal(page.items[0].latestProof.itemsSignedTotal, '-0.000001');
            }
            if (category.kind === 'pbc') {
              assert.equal(page.totalCount, 2);
              assert.equal(page.items[0].revision, revision.toString());
            }
            if (category.kind === 'tasks') assert.equal(page.totalCount, 26);
          }
          const last = await ok(await read(root + '/tasks?page=2'));
          assert.equal(last.items.length, 1);
          const handoffs = await ok(await read(recordPath, reviewer));
          assert.equal(handoffs.pbc.dueDate, '2026-01-04');
          assert.equal(handoffs.task.title, 'Tie out cash');
          assert.equal(handoffs.task.dueDate, '2025-12-31');
        };
        await exerciseRetainedEvidence(packageServer);
        const following = await ok(await read(recordPath.replace(first.id, periodLinks.items[0].id)));
        assert.equal(following.packageId, null);
        assert.equal(following.priorPeriodId, first.id);
        assert.equal(detail.status, 'REVIEW_REQUIRED');
        assert.equal(detail.canReview, false);
        assert.equal(detail.cashEnding, raw.debits);
        assert.equal(detail.cashFlow[0].amount, '0.000001');
        assert.deepEqual(detail.statementTotals, [{ section: 'ASSETS', amount: raw.debits }, { section: 'EQUITY', amount: '-' + raw.debits }]);
        assert.equal(detail.validations.find((v: { code: string }) => v.code === 'CASH_FLOW_SOURCE_LINEAGE').passed, false);
        assert.equal((await ok(await queuePackage(packageRequest))).value, op);
        await assert.rejects(db.financialPackage.delete({ where: { id: built.packageId } }));
        await assert.rejects(db.backgroundOperation.update({ where: { id: op }, data: { result: {} } }));
        assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PACKAGE_BUILD_COMPLETED' } }), 1);
        const reviewPath = (id: string) => packages + '/' + id + '/cash-flow-source-review';
        const unlinked = await ok(await read(reviewPath(built.packageId), reviewer));
        assert.equal(unlinked.sourceLinks, 0);
        assert.equal(unlinked.canReview, false);
        const counterpart = schedule.lines.find((l: { accountCode: string }) => l.accountCode === '003');
        const link = (generalLedgerLineId: string) => ({ ...packageRequest, supplementaryInformation: {
          ...packageRequest.supplementaryInformation,
          cashFlowLines: [{ ...packageRequest.supplementaryInformation.cashFlowLines[0],
            sourceAllocations: [{ generalLedgerLineId, signedAmount: '-0.000001' }] }],
          fxCashAssessment: { state: 'ASSESSED_ZERO', evidenceReference: 'FX-1', rationale: 'No exchange movement' } } });
        const linkedOp = (await ok(await queuePackage(link(counterpart.lineId)))).value;
        const cashLeg = schedule.lines.find((l: { accountCode: string }) => l.accountCode === '001');
        const rejectedOp = (await ok(await queuePackage(link(cashLeg.lineId)))).value;
        const missingOp = (await ok(await queuePackage(link(randomUUID())))).value;
        const legacyOp = (await ok(await queuePackage({ ...link(counterpart.lineId), templateVersion: 'legacy' }))).value;
        const fxSource = link(counterpart.lineId);
        const fxOp = (await ok(await queuePackage({ ...fxSource, supplementaryInformation: {
          noteLines: [{ noteCode: 'cash', faceDestinationCode: 'CASH', amount: raw.debits, evidenceReference: 'Bank confirmation' }],
          ...fxSource.supplementaryInformation, cashBeginning: '9999999999998.999998',
          fxCashEffects: [{ currencyPair: 'usd/qar', amount: '1.2', evidenceReference: 'FX+1' },
            { currencyPair: 'EUR/QAR', amount: '-0.2', evidenceReference: 'FX+2' }],
          fxCashAssessment: { state: 'EFFECTS_RECORDED', evidenceReference: 'FX+3', rationale: 'Two currency pairs' },
        } }))).value;
        await processPackages(5);
        const fxStatus = await ok(await read(poll.replace(op, fxOp)));
        assert.equal(fxStatus.status, 'COMPLETED');
        const fxReview = await ok(await read(reviewPath(fxStatus.packageId), reviewer));
        assert.equal(fxReview.fxAssessmentState, 'EFFECTS_RECORDED');
        assert.equal(fxReview.fxAssessmentMatchesEffects, true);
        assert.equal(fxReview.canReview, true);
        const fxRecord = await db.financialPackage.findUniqueOrThrow({ where: { id: fxStatus.packageId },
          select: { statementSources: true, cashEvidence: true, lineage: { select: { linkDigest: true } } } });
        const fxNotes = fxRecord.statementSources as { notes: string[]; disclosures: string[] };
        assert.equal(fxNotes.notes.length, 1);
        assert.notEqual(fxNotes.notes[0], fxNotes.disclosures[0]);
        assert.equal(fxReview.linkDigest, fxRecord.lineage?.linkDigest);
        const fxEvidence = fxRecord.cashEvidence as { effectIds: string[]; assessmentId: string; effectDigest: string };
        assert.equal(new Set([...fxEvidence.effectIds, fxEvidence.assessmentId]).size, 3);
        assert.match(fxEvidence.effectDigest, /^[a-f0-9]{64}$/);
        assert.equal((await ok(await read(reviewPath(fxStatus.packageId)))).linkDigest, fxReview.linkDigest);
        await assert.rejects(db.financialPackage.update({ where: { id: fxStatus.packageId }, data: { cashEvidence: {} } }));
        for (const failed of [rejectedOp, missingOp]) {
          const result = await ok(await read(poll.replace(op, failed)));
          assert.equal(result.status, 'DEAD_LETTER');
          assert.equal(result.packageId, null);
        }
        const linkedStatus = await ok(await read(poll.replace(op, linkedOp)));
        assert.equal(linkedStatus.status, 'COMPLETED');
        reviewedPackageId = linkedStatus.packageId;
        const componentServer = await listen();
        try {
          const base = componentServer.origin + '/api/ui';
          const linked = link(counterpart.lineId);
          const validatedOp = (await ok(await fetch(enqueue.replace(packageServer.origin, componentServer.origin), {
            method: 'POST', headers: { ...xsrf, 'content-type': 'application/json' },
            body: JSON.stringify({ ...linked, templateVersion: 'consolidation',
            supplementaryInformation: { ...linked.supplementaryInformation, equityLines: [{ lineCode: 'CAP',
              description: 'Capital', openingAmount: raw.debits, profitOrLossAmount: '0', ociAmount: '0',
              capitalMovementAmount: '0', dividendsAmount: '0', closingAmount: raw.debits, evidenceReference: 'Capital' }] } }) }))).value;
          await processPackages(1);
          const pkg = await ok(await read(poll.replace(op, validatedOp).replace(packageServer.origin, componentServer.origin)));
          assert.equal(pkg.status, 'COMPLETED');
          const retained = await db.financialPackage.findUniqueOrThrow({ where: { id: pkg.packageId },
            select: { statementSources: true } });
          const sources = retained.statementSources as { disclosures: string[]; equity: string[]; allocations: string[][]; noteHash: string };
          assert.equal(sources.disclosures.length, 1);
          assert.equal(sources.equity.length, 1);
          assert.deepEqual(sources.allocations.map(a => a.length), [1]);
          assert.equal(new Set([...sources.disclosures, ...sources.equity, ...sources.allocations.flat()]).size, 3);
          assert.match(sources.noteHash, /^[a-f0-9]{64}$/);
          await assert.rejects(db.financialPackage.update({ where: { id: pkg.packageId },
            data: { statementSources: { ...sources, equity: [randomUUID()] } } }));
          const presentation = base + '/accounting/packages/' + pkg.packageId + '/presentation';
          const response = await read(presentation);
          assert.equal(response.headers.get('cache-control'), 'no-store');
          const shown = await ok(response);
          assert.equal(shown.header.currency, 'QAR');
          assert.equal(shown.status, 'UNAPPROVED_DRAFT');
          assert.equal(shown.manifest.layoutVersionId, financial.layoutVersionId);
          assert.equal(shown.manifest.layoutHash, financial.resultLayoutHash);
          assert.equal(shown.canPin, false);
          assert.match(shown.manifest.noteSourceManifestHash, /^[a-f0-9]{64}$/);
          assert.notEqual(shown.manifest.noteSourceManifestHash, sources.noteHash);
          assert.equal('statementSources' in shown, false);
          assert.deepEqual(shown.statements.map((x: { code: string }) => x.code), ['FINANCIAL_POSITION', 'CHANGES_IN_EQUITY', 'CASH_FLOWS']);
          assert.equal(shown.statements[0].rows[2].current, '10000000000000');
          assert.equal(shown.statements[1].rows.at(-1).current, raw.debits);
          assert.equal(shown.statements[2].rows.at(-2).current, null);
          assert.equal(shown.statements[2].rows.at(-1).current, raw.debits);
          assert.equal(shown.notes[0].current.state, 'PREPARER_SUPPLIED_UNREVIEWED');
          assert.deepEqual(await ok(await read(presentation + '?layoutVersionId=' + financial.layoutVersionId, reviewer)), shown);
          for (const layoutId of [otherLayout, unpublished, randomUUID()]) {
            const denied = await read(presentation + '?layoutVersionId=' + layoutId);
            assert.equal(denied.status, 400);
            assert.equal((await denied.json() as { code: string }).code, 'mapping.incomplete');
          }
          assert.equal((await read(presentation + '?layoutVersionId=bad')).status, 400);
          assert.equal((await read(presentation.replace(pkg.packageId, randomUUID()))).status, 403);
          assert.equal((await read(presentation, otherReviewer)).status, 403);
          const exerciseExport = async (revision: string, stage: 'queued' | 'ready' | 'save') => {
            if (process.env['RUN_STATEMENT_PREPARE_BROWSER'] !== '1') return;
            await new Promise<void>((resolve, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
                'scripts/parity/visual.config.ts', '--grep', 'Cancel a prepared statement', '--output', 'dist/parity-prepare'],
              { env: { ...process.env, INTAKE_FIXTURE_ORIGIN: componentServer.origin, INTAKE_FIXTURE_ID: pkg.packageId,
                STATEMENT_PREPARE_STAGE: stage, PRESENTATION_PIN: revision }, stdio: 'inherit' });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? resolve() : reject(new Error('Statement preparation browser check failed')));
            });
          };
          const exercisePresentation = async (savedId = '', reviewOrigin = '') => {
            if (process.env['RUN_PRESENTATION_BROWSER'] !== '1') return;
            await new Promise<void>((resolve, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
                'scripts/parity/visual.config.ts', '--grep', 'Compare draft presentation', '--output', 'dist/parity-presentation'],
              { env: { ...process.env, INTAKE_FIXTURE_ORIGIN: reviewOrigin || componentServer.origin, CONTENT_REVIEW_BROWSER: reviewOrigin ? '1' : '', INTAKE_FIXTURE_ID: pkg.packageId, PRESENTATION_PACKAGE_ID: pkg.packageId, PRESENTATION_PIN: savedId }, stdio: 'inherit' });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? resolve() : reject(new Error('Presentation browser check failed')));
            });
          };
          await exercisePresentation();
          const cashPath = presentation.replace('/presentation', '/cash-flow-source-review');
          const beforeDecision = await ok(await read(cashPath, reviewer));
          const reviewIntent = { requestId: randomUUID(), decision: 'RETURNED', reason: 'Verify cash source',
            expectedPreviousReviewId: null, expectedLinkDigest: beforeDecision.linkDigest };
          const returnDraft = () => fetch(cashPath, { method: 'POST', headers: { ...reviewer, 'content-type': 'application/json' },
            body: JSON.stringify(reviewIntent) }).then(ok);
          const returned = await returnDraft();
          const afterReturn = await ok(await read(presentation));
          assert.match(afterReturn.manifest.noteSourceManifestHash, /^[a-f0-9]{64}$/);
          assert.notEqual(afterReturn.manifest.noteSourceManifestHash, shown.manifest.noteSourceManifestHash);
          assert.equal(afterReturn.manifest.calculationHash, shown.manifest.calculationHash);
          assert.deepEqual(await returnDraft(), returned);
          assert.deepEqual(await ok(await read(presentation)), afterReturn);
          const pins = presentation + '/pins';
          const pinDraft = (headers = xsrf, body: object = { layoutVersionId: financial.layoutVersionId }) =>
            fetch(pins, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
          assert.deepEqual(await ok(await read(pins)), []);
          assert.equal((await pinDraft()).status, 409);
          const nextReview = (decision: string, expectedPreviousReviewId: string) => fetch(cashPath, {
            method: 'POST', headers: { ...reviewer, 'content-type': 'application/json' },
            body: JSON.stringify({ ...reviewIntent, requestId: randomUUID(), decision, expectedPreviousReviewId }) }).then(ok);
          const approved = await nextReview('APPROVED', returned.value);
          const approvedDraft = await ok(await read(presentation));
          assert.equal(approvedDraft.canPin, true);
          assert.equal((await ok(await read(presentation, reviewer))).canPin, false);
          assert.equal((await pinDraft(reviewer)).status, 403);
          assert.equal((await pinDraft(xsrf, {})).status, 400);
          assert.equal((await pinDraft(xsrf, { layoutVersionId: unpublished })).status, 400);
          const [pin, replay] = await Promise.all([pinDraft().then(ok), pinDraft().then(ok)]);
          assert.deepEqual(pin, replay);
          assert.equal(pin.sourceIsCurrent, true);
          assert.equal(pin.noteSourceManifestHash, approvedDraft.manifest.noteSourceManifestHash);
          assert.deepEqual(await ok(await read(pins, reviewer)), [pin]);
          const savedPath = pins + '/' + pin.revisionId;
          const snapshot = await ok(await read(savedPath, reviewer));
          assert.deepEqual(snapshot, { ...approvedDraft, canPin: false });
          assert.equal((await read(savedPath, otherReviewer)).status, 403);
          assert.equal((await read(savedPath.replace(pkg.packageId, reviewedPackageId))).status, 403);
          assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'STATEMENT_DRAFT_PINNED' } }), 1);
          await assert.rejects(db.statementPin.update({ where: { id: pin.revisionId }, data: { sourceHash: '0'.repeat(64) } }));
          const contentServer = await listen();
          try {
            const path = savedPath.replace(componentServer.origin, contentServer.origin) + '/content-review';
            const initial = await ok(await read(path, reviewer));
            assert.equal(initial.sourceIsCurrent, true);
            assert.equal(initial.canReview, true);
            assert.equal(initial.approved, false);
            assert.deepEqual(initial.reviewedChecks, ['NOTE_CONTENT', 'EQUITY_SOURCE_LINEAGE']);
            assert.equal(initial.snapshotSha256Hex, pin.snapshotSha256Hex);
            assert.equal((await ok(await read(path))).canReview, false);
            assert.equal((await read(path, otherReviewer)).status, 403);
            assert.equal((await read(path.replace(pkg.packageId, reviewedPackageId), reviewer)).status, 403);
            const submitContent = (body: object, headers = reviewer) => fetch(path, { method: 'POST',
              headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
            const firstIntent = { decision: 'RETURNED', requestId: randomUUID(), reason: 'Check note classification',
              expectedPreviousReviewId: null, expectedSnapshotSha256Hex: pin.snapshotSha256Hex };
            assert.equal((await submitContent(firstIntent, xsrf)).status, 403);
            const preparer = { userId_engagementId: { userId: fixtureUser, engagementId } };
            await db.membership.update({ where: preparer, data: { role: 'REVIEWER' } });
            const dual = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_POST' } });
            try {
              assert.equal((await ok(await read(path))).canReview, false);
              assert.equal((await submitContent(firstIntent, xsrf)).status, 400);
            } finally {
              await db.roleGrant.update({ where: { id: dual.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
              await db.membership.update({ where: preparer, data: { role: 'PREPARER' } });
            }
            assert.equal((await submitContent({ ...firstIntent, reason: '  ' })).status, 400);
            assert.equal((await submitContent({ ...firstIntent, expectedSnapshotSha256Hex: '0'.repeat(64) })).status, 409);
            const [firstDecision, duplicate] = await Promise.all([submitContent(firstIntent).then(ok), submitContent(firstIntent).then(ok)]);
            assert.deepEqual(firstDecision, duplicate);
            assert.equal((await submitContent({ ...firstIntent, reason: 'Different' })).status, 409);
            assert.equal((await submitContent({ ...firstIntent, requestId: randomUUID() })).status, 409);
            const secondIntent = { ...firstIntent, decision: 'APPROVED', reason: null, requestId: randomUUID(),
              expectedPreviousReviewId: firstDecision.value };
            const approval = await ok(await submitContent(secondIntent));
            assert.deepEqual(await ok(await submitContent({ ...secondIntent, decision: ' approved ', reason: '  ',
              expectedSnapshotSha256Hex: pin.snapshotSha256Hex.toUpperCase() })), approval);
            const history = await ok(await read(path, reviewer));
            assert.equal(history.approved, true);
            assert.equal(history.latestReviewId, approval.value);
            assert.deepEqual(history.reviews.map((r: { id: string }) => r.id), [approval.value, firstDecision.value]);
            assert.equal(await db.auditEvent.count({ where: { engagementId, action: { startsWith: 'STATEMENT_CONTENT_' } } }), 2);
            await assert.rejects(db.statementContentReview.update({ where: { id: approval.value }, data: { reason: 'Override' } }));
            const row = await db.statementContentReview.findUniqueOrThrow({ where: { id: approval.value } });
            await assert.rejects(db.statementContentReview.create({ data: { ...row, id: randomUUID(), requestId: randomUUID(),
              sequence: 3, previousId: approval.value, actorId: fixtureUser } }), /Invalid independent statement content review/);
            assert.deepEqual(await ok(await read(savedPath)), snapshot);
            const candidatePath = path.replace('/content-review', '/candidate');
            const promote = (headers = xsrf, body = {}, url = candidatePath) => fetch(url, { method: 'POST',
              headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
            assert.equal((await promote(otherReviewer)).status, 403);
            assert.equal((await promote(reviewer)).status, 403);
            assert.equal((await promote(xsrf, { status: 'CANDIDATE' })).status, 400);
            assert.equal((await promote(xsrf, {}, candidatePath.replace(pkg.packageId, reviewedPackageId))).status, 403);
            const missingPdf = await promote();
            assert.equal(missingPdf.status, 400);
            assert.match((await missingPdf.json()).message, /Render the draft/);
            const filePath = path.replace('/content-review', '/artifacts');
            const download = (headers = xsrf, format = 'pdf', url = filePath) => fetch(url, { method: 'POST',
              headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ format }) });
            assert.equal((await download(otherReviewer)).status, 403);
            assert.equal((await download(xsrf, 'html')).status, 400);
            assert.equal((await download(xsrf, 'pdf', filePath.replace(pkg.packageId, reviewedPackageId))).status, 403);
            assert.equal(await db.statementRender.count(), 0);
            const prepare = (body: object, headers = xsrf) => fetch(filePath + '/prepare', {
              method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
            });
            assert.equal((await prepare({ format: 'pdf' }, otherReviewer)).status, 403);
            assert.equal((await prepare({ format: 'pdf', publish: true })).status, 400);
            assert.equal((await prepare({ format: 'pdf', renderId: randomUUID() })).status, 409);
            assert.equal(await db.statementRender.count(), 0);
            const queuedPdf = await ok(await prepare({ format: 'pdf' }));
            assert.equal(queuedPdf.state, 'QUEUED');
            assert.deepEqual(await ok(await prepare({ format: 'pdf' }, reviewer)), queuedPdf);
            assert.equal((await prepare({ format: 'xlsx', renderId: queuedPdf.renderId })).status, 409);
            assert.equal(await db.statementArtifact.count(), 0);
            assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'STATEMENT_RENDER_QUEUED' } }), 1);
            const downloads = Promise.all([download(), download(reviewer, ' PDF ')]);
            for (let count = 0; count < 100 && !await db.statementRender.count(); count++)
              await new Promise(resolve => setTimeout(resolve, 50));
            assert.equal(await db.statementRender.count({ where: { state: 'QUEUED' } }), 1);
            await render();
            const files = await downloads;
            const readFile = async (file: Response) => {
              assert.equal(file.status, 200, file.status === 200 ? '' : await file.text());
              assert.equal(file.headers.get('content-type'), 'application/pdf');
              assert.equal(file.headers.get('cache-control'), 'no-store');
              assert.equal(file.headers.get('x-statement-presentation-revision'), pin.revisionId);
              const bytes = Buffer.from(await file.arrayBuffer());
              assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
              assert.equal(file.headers.get('x-statement-presentation-sha256'), createHash('sha256').update(bytes).digest('hex'));
              return bytes;
            };
            const pdf = await readFile(files[0]);
            assert.ok(pdf.equals(await readFile(files[1])));
            assert.equal(await db.statementRender.count(), 1);
            assert.equal(await db.statementArtifact.count(), 1);
            assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'STATEMENT_ARTIFACT_SAVED' } }), 1);
            await assert.rejects(db.statementArtifact.deleteMany({ where: { pinId: pin.revisionId } }));
            await assert.rejects(db.statementRender.updateMany({ where: { pinId: pin.revisionId }, data: { state: 'FAILED' } }));
            assert.deepEqual(await ok(await read(pins)), [{ ...pin, artifactFormats: ['pdf'] }]);
            const office = async (format: 'xlsx' | 'docx', type: string) => {
              const queuedOffice = await ok(await prepare({ format }));
              assert.equal(queuedOffice.state, 'QUEUED');
              if (format === 'xlsx') await exerciseExport(pin.revisionId, 'queued');
              for (let count = 0; count < 100 && !await db.statementRender.count({ where: { format } }); count++)
                await new Promise(resolve => setTimeout(resolve, 50));
              await render();
              if (format === 'xlsx') await exerciseExport(pin.revisionId, 'ready');
              const check = { format, renderId: queuedOffice.renderId };
              assert.deepEqual(await ok(await prepare(check)), { ...queuedOffice, state: 'READY' });
              assert.deepEqual(await ok(await prepare({ format })), { ...queuedOffice, state: 'READY' });
              assert.equal(await db.statementArtifact.count({ where: { format } }), 0);
              if (format === 'xlsx') await exerciseExport(pin.revisionId, 'save');
              const file = await download(xsrf, ' ' + format.toUpperCase() + ' ');
              assert.deepEqual(await ok(await prepare(check)), { ...queuedOffice, state: 'SAVED' });
              assert.equal(file.status, 200);
              assert.equal(file.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.' + type);
              const bytes = Buffer.from(await file.arrayBuffer());
              assert.equal(bytes.readUInt32BE(), 0x504b0304);
              assert.equal(file.headers.get('x-statement-presentation-sha256'), createHash('sha256').update(bytes).digest('hex'));
              return bytes;
            };
            const xlsx = await office('xlsx', 'spreadsheetml.sheet');
            const docx = await office('docx', 'wordprocessingml.document');
            assert.equal(await db.statementArtifact.count(), 3);
            assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'STATEMENT_ARTIFACT_SAVED' } }), 3);
            const refused = await promote();
            assert.equal(refused.status, 400);
            const failure = await refused.json();
            assert.equal(failure.code, 'gate.blocked');
            assert.match(failure.message, /CASH_FLOW_REQUIRED_SECTIONS/);
            assert.doesNotMatch(failure.message, /NOTE_CONTENT|EQUITY_SOURCE_LINEAGE/);
            const originalPin = await db.statementPin.findUniqueOrThrow({ where: { id: pin.revisionId } });
            const forged = Buffer.from(JSON.stringify({ ...snapshot, status: 'CANDIDATE',
              checks: snapshot.checks.map((check: { code: string }) => ({ ...check, passed: true })) }));
            await assert.rejects(db.statementPin.create({ data: { ...originalPin, id: randomUUID(),
              predecessorId: pin.revisionId, approvalId: approval.value, revisionHash: 'c'.repeat(64),
              snapshot: forged, snapshotHash: createHash('sha256').update(forged).digest('hex') } }), /Invalid candidate evidence/);
            assert.equal(await db.statementPin.count({ where: { predecessorId: pin.revisionId } }), 0);
            await exercisePresentation(pin.revisionId);
            const changed = await nextReview('RETURNED', approved.value);
            assert.equal((await promote()).status, 409);
            assert.deepEqual(await ok(await read(path, reviewer)), { ...history, canReview: false, sourceIsCurrent: false });
            assert.deepEqual(await ok(await submitContent(secondIntent)), approval);
            assert.equal((await submitContent({ ...firstIntent, requestId: randomUUID(), expectedPreviousReviewId: approval.value })).status, 409);
            assert.equal((await read(savedPath)).status, 409);
            assert.deepEqual(await ok(await read(pins)), [{ ...pin, sourceIsCurrent: false, artifactFormats: ['docx', 'pdf', 'xlsx'] }]);
            assert.ok(pdf.equals(await readFile(await download())));
            assert.ok(xlsx.equals(Buffer.from(await (await download(reviewer, 'xlsx')).arrayBuffer())));
            assert.equal((await download(otherReviewer, 'xlsx')).status, 403);
            assert.ok(docx.equals(Buffer.from(await (await download(reviewer, 'docx')).arrayBuffer())));
            assert.equal((await download(otherReviewer, 'docx')).status, 403);
            assert.equal((await download(otherReviewer)).status, 403);
            if (process.env['RUN_PRESENTATION_BROWSER'] === '1') {
              const refreshed = await nextReview('APPROVED', changed.value);
              const manage = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_MANAGE', userId: reviewerId } });
              const fresh = await pinDraft(reviewer).then(ok);
              assert.notEqual(fresh.revisionId, pin.revisionId);
              await db.roleGrant.update({ where: { id: manage.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
              await db.membership.update({ where: preparer, data: { role: 'REVIEWER' } });
              const reviewGrant = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_POST' } });
              try {
                await exercisePresentation(fresh.revisionId, contentServer.origin);
                const entries = await db.statementContentReview.findMany({ where: { pinId: fresh.revisionId }, orderBy: { sequence: 'asc' } });
                assert.deepEqual(entries.map(e => [e.actorId, e.decision, e.previousId]), [
                  [fixtureUser, 'RETURNED', null], [fixtureUser, 'APPROVED', entries[0]?.id],
                ]);
                assert.equal((await ok(await read(path, reviewer))).sourceIsCurrent, false);
                const pendingFile = download(xsrf, 'pdf', filePath.replace(pin.revisionId, fresh.revisionId));
                const queued = { pinId: fresh.revisionId, state: 'QUEUED' };
                for (let count = 0; count < 100 && !await db.statementRender.count({ where: queued }); count++)
                  await new Promise(resolve => setTimeout(resolve, 50));
                assert.equal(await db.statementRender.count({ where: queued }), 1);
                await nextReview('RETURNED', refreshed.value);
                await render();
                assert.equal((await pendingFile).status, 409);
                assert.equal(await db.statementArtifact.count({ where: { pinId: fresh.revisionId } }), 0);
              } finally {
                await db.roleGrant.update({ where: { id: reviewGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
                await db.membership.update({ where: preparer, data: { role: 'PREPARER' } });
              }
            }
          } finally { await contentServer.application.close(); }
          const root = base + '/consolidation';
          const post = (path: string, body: object, headers = reviewer) => fetch(root + path, { method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
          await db.roleGrant.create({ data: { userId: reviewerId, firmId, grantedBy: reviewerId,
            reason: 'Group tests', capability: 'CONSOLIDATION_CREATE' } });
          const groupId = (await ok(await post('/groups', { name: 'Group', code: 'GRP' }))).value;
          await ok(await post('/groups/' + groupId + '/members', { clientId, effectiveFrom: '2025-01-01',
            controlMethod: 'CONTROLLED', ownershipPercent: '100', economicInterestPercent: '100', evidenceReference: 'Control' }));
          const scopeId = (await ok(await post('/scopes', { groupId, periodId: first.id, method: 'FULLY_OWNED_SAME_CURRENCY',
            reportingCurrency: 'QAR', openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 }))).value;
          const scope = '/scopes/' + scopeId;
          assert.equal((await read(root + scope)).status, 403);
          await db.consolidationGrant.create({ data: { firmId, groupId, role: 'PREPARE', grantedByUserId: reviewerId, userId: fixtureUser } });
          const eligible = (await ok(await read(root + scope))).eligiblePackages;
          assert.equal(eligible.totalCount, 1);
          const [{ packageId, periodBasis, taxonomyVersion, mappingVersion, calculationHash }] = eligible.items;
          assert.equal(packageId, pkg.packageId);
          assert.equal(mappingVersion, mappingId);
          const body = { packageId, clientId, engagementId, ownershipPercent: '100', controlMethod: 'CONTROLLED',
            periodBasis, taxonomyVersion, mappingVersion };
          assert.equal((await fetch(root + scope + '/components', { method: 'POST',
            headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 403);
          const submit = (changes: object) => post(scope + '/components', { ...body, ...changes }, xsrf);
          // [R23-D08] A group preparer with firm-wide rights, who is not on the engagement's team, is not offered its package.
          const groupOnly = (await db.user.create({ data: { email: 'group-only@example.test', role: 'REVIEWER' } })).id;
          await db.roleGrant.create({ data: { userId: groupOnly, firmId, grantedBy: reviewerId, reason: 'Group tests', capability: 'ENGAGEMENT_READ' } });
          await db.consolidationGrant.create({ data: { firmId, groupId, role: 'PREPARE', grantedByUserId: reviewerId, userId: groupOnly } });
          const groupSession = (await createStaffSession(groupOnly)).sessionToken, groupToken = staffXsrfToken(groupSession);
          const unassigned = { cookie: `auditsphere_session=${groupSession}; XSRF-TOKEN=${groupToken}`, 'x-xsrf-token': groupToken };
          const offered = await ok(await read(root + scope, unassigned));
          assert.equal(offered.canPrepare, true);
          assert.deepEqual([offered.eligiblePackages.totalCount, offered.eligiblePackages.items], [0, []]);
          assert.equal((await post(scope + '/components', body, unassigned)).status, 403);
          assert.equal((await submit({ engagementId: other })).status, 403);
          assert.equal((await submit({ ownershipPercent: '99.999999' })).status, 400);
          assert.equal((await submit({ packageId: reviewedPackageId })).status, 400);
          assert.equal((await submit({ taxonomyVersion: 'wrong' })).status, 400);
          let componentId: string;
          if (process.env['RUN_INTERNAL_BROWSER'] === '1') {
            await new Promise<void>((resolve, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
                'scripts/parity/visual.config.ts', '--grep', 'Compare internal component', '--output', 'dist/parity-component'],
              { env: { ...process.env, INTAKE_FIXTURE_ORIGIN: componentServer.origin, INTAKE_FIXTURE_ID: scopeId }, stdio: 'inherit' });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? resolve() : reject(new Error('Component browser check failed')));
            });
            componentId = (await db.componentPin.findFirstOrThrow({ where: { scopeId, clientId } })).id;
            assert.equal((await submit({})).status, 409);
          } else {
            const results = await Promise.all([submit({}), submit({})]);
            assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
            componentId = (await ok(results.find(r => r.ok)!)).value;
          }
          const selected = (await ok(await read(root + scope + '?selectedComponentId=' + componentId, reviewer))).resolvedComponent;
          assert.equal(selected.sourceType, 'INTERNAL_PACKAGE');
          assert.equal(selected.packageHash, calculationHash);
          assert.equal(selected.status, 'SUBMITTED');
          assert.equal(selected.canApprove, false);
          assert.match(selected.approvalBlocker, /composition/);
          const attempt = await post('/components/' + componentId + '/approve', {});
          assert.equal(attempt.status, 400);
          assert.match(await attempt.text(), /composition/);
          await assert.rejects(db.pinApproval.create({ data: { componentId, actorId: reviewerId } }), /composition/);
          assert.equal(await db.pinApproval.count({ where: { componentId } }), 0);
        } finally { await componentServer.application.close(); }
        const reviewUrl = reviewPath(reviewedPackageId);
        assert.equal((await ok(await read(reviewUrl))).canReview, false);
        const current = await ok(await read(reviewUrl, reviewer));
        assert.equal(current.canReview, true);
        assert.equal(current.currentSourceImportBatchId, ledgerBatch.id);
        assert.equal(current.resolvedMovements, 1);
        assert.equal(current.sourceLinks, 1);
        assert.equal(current.approved, false);
        const approveCash = { requestId: randomUUID(), decision: 'APPROVED', reason: null,
          expectedLinkDigest: current.linkDigest, expectedPreviousReviewId: null };
        const decide = (body: object, headers = reviewer) => fetch(reviewUrl, {
          method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        assert.equal((await decide(approveCash, xsrf)).status, 403);
        assert.equal((await decide({ ...approveCash, decision: 'RETURNED' })).status, 400);
        assert.equal((await decide({ ...approveCash, expectedLinkDigest: 'f'.repeat(64) })).status, 409);
        const decisions = await Promise.all([decide(approveCash).then(ok), decide(approveCash).then(ok)]);
        assert.deepEqual(decisions[0], decisions[1]);
        assert.deepEqual(await ok(await decide({ ...approveCash, decision: ' approved ', reason: '  ',
          expectedLinkDigest: ' ' + current.linkDigest.toUpperCase() + ' ' })), decisions[0]);
        const competing = await db.roleGrant.create({ data: { ...grant, engagementId, userId: secondReviewer, capability: 'ADJUSTMENT_POST' } });
        try {
          const competingIntent = { ...approveCash, decision: 'RETURNED', reason: 'Conflicting review', expectedPreviousReviewId: decisions[0].value };
          assert.equal((await ok(await read(reviewUrl, otherReviewer))).canReview, true);
          assert.equal((await decide(competingIntent, otherReviewer)).status, 409);
        } finally {
          await db.roleGrant.update({ where: { id: competing.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        }
        assert.equal((await ok(await read(reviewUrl))).approved, true);
        assert.equal((await decide({ ...approveCash, reason: 'changed' })).status, 409);
        assert.equal((await decide({ ...approveCash, requestId: randomUUID() })).status, 409);
        const cashReturn = await ok(await decide({ ...approveCash, requestId: randomUUID(), decision: 'RETURNED',
          expectedPreviousReviewId: decisions[0].value, reason: 'Recheck the evidence' }));
        const revised = await ok(await read(reviewUrl));
        assert.equal(revised.approved, false);
        assert.equal(revised.latestReviewId, cashReturn.value);
        assert.equal(revised.reviews.length, 2);
        assert.deepEqual(await ok(await decide(approveCash)), decisions[0]);
        await assert.rejects(db.packageCashReview.delete({ where: { id: cashReturn.value } }));
        await assert.rejects(db.packageCashLineage.delete({ where: { packageId: linkedStatus.packageId } }));
        // Simulate a retained 042 receipt. The same request identifier on a different package is independent.
        const legacyPackage = (await ok(await read(poll.replace(op, legacyOp)))).packageId;
        const legacyUrl = reviewPath(legacyPackage);
        const legacyDigest = (await ok(await read(legacyUrl, reviewer))).linkDigest;
        const legacyHash = createHash('sha256').update(JSON.stringify({ packageId: legacyPackage, decision: 'APPROVED',
          reason: '', previousId: null, linkDigest: legacyDigest })).digest('hex');
        const legacyReceipt = await db.packageCashReview.create({ data: { id: randomUUID(), actorId: reviewerId, packageId: legacyPackage,
          requestId: approveCash.requestId, requestHash: legacyHash, sequence: 1, decision: 'APPROVED', reason: '', linkDigest: legacyDigest } });
        const recover = (previous: string | null) => fetch(legacyUrl, { method: 'POST', headers: { ...reviewer, 'content-type': 'application/json' },
          body: JSON.stringify({ ...approveCash, expectedLinkDigest: legacyDigest, expectedPreviousReviewId: previous }) });
        assert.deepEqual(await ok(await recover(null)), { value: legacyReceipt.id });
        assert.equal((await recover(legacyReceipt.id)).status, 409);
        assert.equal(await db.packageCashReview.count({ where: { packageId: legacyPackage } }), 1);
        if (process.env['RUN_INTAKE_BROWSER'] === '1') {
          // Build as a distinct fixture staff member so the normal development sign-in can review it.
          const prepare = await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId, capability: 'ADJUSTMENT_MANAGE' } });
          try {
            const operation = await ok(await queuePackage(link(counterpart.lineId), reviewer));
            await processPackages(1);
            const separate = await ok(await read(poll.replace(op, operation.value), reviewer));
            assert.equal(separate.status, 'COMPLETED');
            assert.notEqual(separate.packageId, reviewedPackageId);
            independentPackageId = separate.packageId;
            assert.equal((await ok(await read(reviewPath(separate.packageId), reviewer))).canReview, false);
          } finally {
            await db.roleGrant.update({ where: { id: prepare.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          }
        }
        // Native OFFLINE management evidence is a separate record, never a technical journal transition.
        const managementServer = await listen();
        const managementManage = await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId,
          capability: 'ADJUSTMENT_MANAGE' } });
        let evidenceGrantId: string | undefined;
        try {
          const draftRoot = journalRoot.replace(journalServer.origin, managementServer.origin);
          const allocateManagementDraft = async (journalNumber: string) => {
            const scopeView = await ok(await read(draftRoot));
            assert.equal(scopeView.canCreate, true);
            assert.equal(scopeView.datasetId, sourceId);
            const draft = { ...entry, journalNumber, requestId: randomUUID(), reviewBasis: scopeView.reviewBasis, reviewed: true };
            const created = (await ok(await write(draftRoot, draft))).value;
            assert.equal(created.newStatus, 'Draft');
            return created.journalId as string;
          };
          const rejectedJournal = await allocateManagementDraft('AJ-MGMT-REJECT');
          const acceptedJournal = await allocateManagementDraft('AJ-MGMT-ACCEPT');
          const path = (id: string) => managementServer.origin + '/api/ui/accounting/journals/' + id + '/management';
          const view = (id: string, headers = reviewer) => read(path(id), headers).then(ok);
          const refuse = async (response: Response, status: number, code: string) => {
            assert.equal(response.status, status, await response.clone().text());
            assert.equal((await response.json()).code, code);
          };
          const technicalJournal = (id: string) => path(id).slice(0, -'/management'.length);
          const technicalWorkspace = (id: string) => read(technicalJournal(id) + '/workspace', reviewer).then(ok);
          const instructions = (id: string, body: object, headers = reviewer) =>
            fetch(technicalJournal(id) + '/workspace/instructions', {
              method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
            });
          const acceptedInstructionBytes = async (id: string, decision: 'ACCEPTED' | 'PARTIAL') => {
            const before = await technicalWorkspace(id);
            const retainedCount = await db.nativeJournalManagementDecision.count({ where: { journalId: id } });
            const technicalCount = await db.periodJournalAction.count({ where: { journalId: id } });
            const response = await instructions(id, { reviewBasis: before.reviewBasis });
            assert.equal(response.status, 200, await response.clone().text());
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.match(response.headers.get('content-type') ?? '', /^text\/csv;\s*charset=utf-8$/i);
            assert.match(response.headers.get('content-disposition') ?? '', /^attachment;.+\.csv(?:["';]|$)/i);
            assert.equal(response.headers.get('x-journal-id'), id);
            assert.equal(response.headers.get('x-journal-revision'), String(before.revision));
            assert.equal(response.headers.get('x-journal-basis'), before.reviewBasis);
            const bytes = await response.text();
            // Exact source route shape, requiring the same current reviewed basis as the existing native export.
            const sourceInstructions191=(body:object,headers:Record<string,string>=reviewer, targetId=id)=>
              fetch(technicalJournal(targetId)+'/instructions',{
                method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body),
              });
            await refuse(await sourceInstructions191({}),400,'request.invalid');
            await refuse(await sourceInstructions191({reviewBasis:'0'.repeat(64)}),409,'revision.stale');
            await refuse(await sourceInstructions191({reviewBasis:before.reviewBasis},{cookie:reviewer.cookie}),403,'csrf.invalid');
            await refuse(await sourceInstructions191({reviewBasis:before.reviewBasis},reviewer,randomUUID()),403,'scope.denied');
            const sourceFile191=await sourceInstructions191({reviewBasis:before.reviewBasis});
            assert.equal(sourceFile191.status,200,await (sourceFile191.ok?Promise.resolve(''):sourceFile191.clone().text()));
            assert.equal(sourceFile191.headers.get('x-journal-revision'),response.headers.get('x-journal-revision'));
            assert.equal(sourceFile191.headers.get('content-disposition'),response.headers.get('content-disposition'));
            assert.match(sourceFile191.headers.get('content-type')??'',/^text\/csv;\s*charset=utf-8/i);
            assert.equal(await sourceFile191.text(),bytes);
            if(decision==='ACCEPTED'&&process.env['RUN_NATIVE_JOURNAL_INSTRUCTIONS_BROWSER']==='1'){
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_JOURNAL_INSTRUCTIONS_ORIGIN:managementServer.origin,
                    NATIVE_JOURNAL_INSTRUCTIONS_STAFF_COOKIE:reviewer.cookie,NATIVE_JOURNAL_INSTRUCTIONS_JOURNAL_ID:id},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native exact journal instruction browser verification failed.')));
              });
            }

            assert.ok(bytes.length > 0 && Buffer.byteLength(bytes) <= 8 * 1024 * 1024);
            const [head, ...lines] = bytes.trim().split(/\r?\n/);
            assert.ok(head);
            assert.equal(lines.length, before.lines.length);
            for (const line of lines) {
              assert.ok(line.includes('ADJUSTMENT_INSTRUCTION'));
              assert.ok(line.includes('NOT_PROOF_OF_EXTERNAL_POSTING'));
              assert.ok(line.includes(id));
              assert.ok(line.includes(sourceId));
              assert.ok(line.includes(decision) && line.includes('OFFLINE'));
              assert.ok(line.includes('10.000001'));
            }
            assert.deepEqual(await technicalWorkspace(id), before, 'a download creates no technical state or review changes');
            assert.equal(await db.nativeJournalManagementDecision.count({ where: { journalId: id } }), retainedCount);
            assert.equal(await db.periodJournalAction.count({ where: { journalId: id } }), technicalCount);
          };
          const beforeGrant = await view(rejectedJournal);
          const forbiddenWorkspace = await technicalWorkspace(acceptedJournal);
          await refuse(await instructions(acceptedJournal, { reviewBasis: forbiddenWorkspace.reviewBasis }), 403, 'scope.denied');
          assert.equal(beforeGrant.canDecide, false);
          assert.equal(beforeGrant.datasetId, sourceId);
          assert.equal(beforeGrant.management, null);
          assert.equal(beforeGrant.status, 'Draft');
          assert.equal((await view(rejectedJournal, xsrf)).canDecide, false);
          const managementBody = (context: { reviewBasis: string }, decision: 'ACCEPTED' | 'REJECTED') => ({
            requestId: randomUUID(), reviewBasis: context.reviewBasis, decision,
            reason: 'Independently recorded fictional external management evidence.',
            evidenceReference: 'Synthetic reviewed record: ' + decision,
            reviewed: false,
          });
          await refuse(await write(path(rejectedJournal) + '/preview', managementBody(beforeGrant, 'REJECTED'), reviewer), 403, 'scope.denied');
          await refuse(await read(path(randomUUID()), reviewer), 403, 'scope.denied');
          const evidenceGrant = await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId,
            capability: 'ADJUSTMENT_MANAGEMENT_EVIDENCE' } });
          evidenceGrantId = evidenceGrant.id;
          // Legacy-cohort integration boundary: admitted memberships are synthetic fixture inputs.
          // This journey proves native credential rotation, terms, release and decision, not payment activation.
          assert.equal(await db.clientPortalIntent.count({ where: { firmId, clientId } }), 0);
          const portalJournalPublishGrant = await db.roleGrant.create({ data: { ...grant, engagementId,
            userId: reviewerId, capability: 'NATIVE_PORTAL_JOURNAL_PUBLISH' } });
          const termsKeys = ['WEB_ORIGIN','NATIVE_PORTAL_TERMS_VERSION','NATIVE_PORTAL_TERMS_TEXT','NATIVE_PORTAL_TERMS_SHA256'] as const;
          const originalTerms = termsKeys.map(key => process.env[key]);
          const termsText = 'Synthetic terms for the isolated portal journal publication fixture.';
          const termsDigest = createHash('sha256').update(termsText, 'utf8').digest('hex');
          process.env.NATIVE_PORTAL_TERMS_VERSION = 'synthetic-portal-journals-177';
          process.env.NATIVE_PORTAL_TERMS_TEXT = termsText;
          process.env.NATIVE_PORTAL_TERMS_SHA256 = termsDigest;
          const portalJournalOrigin = managementServer.origin;
          process.env.WEB_ORIGIN = portalJournalOrigin;
          const queue = portalJournalOrigin + '/api/ui/portal/accounting/journals';
          const termsEndpoint = portalJournalOrigin + '/api/ui/portal/first-sign-in';
          const portalPost = (url: string, headers: Record<string,string>, body: object) =>
            fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
          const portalAccount = async (name: string) => {
            const actor = await db.portalUser.create({ data: { email: name + '-' + randomUUID() + '@example.test' } });
            const membership = await db.portalMembership.create({ data: {
              firmId, clientId, engagementId, portalUserId: actor.id, advanceClearedAt: new Date(),
            } });
            const invitation = await issuePortalInvitation(membership.id);
            const restricted = await redeemPortalInvitation(invitation.token);
            const ready = await finishPortalSignIn({ startPortalSecondStep, completePortalFirstLogin }, restricted, randomUUID() + 'aA1!');
            const headers = { cookie: 'auditsphere_portal_session=' + ready.sessionToken +
              '; auditsphere_portal_csrf=' + ready.csrfToken, 'x-csrf-token': ready.csrfToken,
              origin: portalJournalOrigin, 'content-type': 'application/json' };
            return { actor, membership, headers };
          };
          try {
            const recipient = await portalAccount('journal-recipient');
            const otherRecipient = await portalAccount('journal-sibling');
            await refuse(await read(queue, recipient.headers), 403, 'scope.denied');
            assert.deepEqual(await ok(await portalPost(termsEndpoint, recipient.headers, { acknowledged: true, termsDigest })), { value: true });
            assert.deepEqual(await ok(await portalPost(termsEndpoint, otherRecipient.headers, { acknowledged: true, termsDigest })), { value: true });
            const signedJournal = await allocateManagementDraft('AJ-PORTAL-SIGNED');
            const revokedJournal = await allocateManagementDraft('AJ-PORTAL-REVOKED');
            const ownerDecisionUrl = queue + '/' + signedJournal;
            const getQueue = (headers: Record<string,string>) => read(queue + '?page=0', headers).then(ok);
            assert.deepEqual((await getQueue(recipient.headers)).items, []);
            await refuse(await read(ownerDecisionUrl, recipient.headers), 403, 'scope.denied');
            const publicationUrl = (id: string) => technicalJournal(id) + '/portal-publication';
            const publicationBody = (action: 'PUBLISH' | 'REVOKE') => ({
              action, requestId: randomUUID(), membershipId: recipient.membership.id,
              expectedRevision: 1, rationale: 'Synthetic reviewed disclosure solely to the selected recipient.',
              reviewed: false,
            });
            const previewPublish = async (id: string, action: 'PUBLISH' | 'REVOKE') => {
              const url = publicationUrl(id);
              const draft = publicationBody(action);
              const preview = (await ok(await write(url + '/preview', draft, reviewer))).value;
              assert.deepEqual([preview.journalId,preview.journalRevision,preview.membershipId,preview.action],
                [id,1,recipient.membership.id,action]);
              return { ...draft, reviewed: true, reviewBasis: preview.reviewBasis, expectedRequestHash: preview.requestHash };
            };
            const beforePublication = await ok(await read(publicationUrl(signedJournal), reviewer));
            assert.equal(beforePublication.nativeJournalPublicationOnly, true);
            assert.equal(beforePublication.publication, null);
            assert.ok(beforePublication.recipients.some((r: {membershipId:string}) => r.membershipId === recipient.membership.id));
            const publishBody = await previewPublish(signedJournal,'PUBLISH');
            await refuse(await write(publicationUrl(signedJournal), { ...publishBody, reviewed: false }, reviewer), 400, 'request.invalid');
            await refuse(await write(publicationUrl(signedJournal), publishBody, xsrf), 403, 'scope.denied');
            const published = (await ok(await write(publicationUrl(signedJournal), publishBody, reviewer))).value;
            assert.equal(published.membershipId, recipient.membership.id);
            assert.deepEqual((await ok(await write(publicationUrl(signedJournal), publishBody, reviewer))).value, published);
            const staffReceipt = publicationUrl(signedJournal) + '/receipts/' + publishBody.requestId +
              '?requestHash=' + publishBody.expectedRequestHash;
            assert.deepEqual(await ok(await read(staffReceipt, reviewer)), { found: true, receipt: published });
            assert.equal(await db.nativePortalJournalPublication.count({ where: { journalId: signedJournal } }), 1);
            const retainedPublication = await db.nativePortalJournalPublication.findUniqueOrThrow({ where: { id: published.publicationId } });
            assert.deepEqual([retainedPublication.portalUserId,retainedPublication.membershipId,retainedPublication.termsDigest,
              retainedPublication.sourceDecisionId,retainedPublication.actorUserId],
              [recipient.actor.id,recipient.membership.id,termsDigest,
                (await db.periodJournalCreation.findUniqueOrThrow({ where: { journalId: signedJournal } })).decisionId,reviewerId]);
            assert.deepEqual((await getQueue(recipient.headers)).items.map((item: {id:string}) => item.id), [signedJournal]);
            assert.deepEqual((await getQueue(otherRecipient.headers)).items, []);
            await refuse(await read(ownerDecisionUrl, otherRecipient.headers), 403, 'scope.denied');
            const current = await ok(await read(ownerDecisionUrl, recipient.headers));
            assert.deepEqual([current.nativePublishedJournalOnly,current.internalEvidenceAvailable,current.evidenceMode,
              current.journalId,current.revision,current.status,current.canDecide],
              [true,false,'SIGNED_IN',signedJournal,1,'Draft',true]);
            const decision = { requestId: randomUUID(), reviewBasis: current.reviewBasis, decision: 'PARTIAL',
              reason: 'Synthetic client reviewed only the first line.', evidenceReference: 'Synthetic client attestation 178', reviewed: false };
            const off = await view(signedJournal);
            assert.equal(off.canDecide, false);
            const offlineAttempt = managementBody(off,'ACCEPTED');
            const offlinePreview = await write(path(signedJournal) + '/preview', offlineAttempt, reviewer);
            if (offlinePreview.status === 403) await refuse(offlinePreview, 403, 'scope.denied');
            else {
              const rejectedPreview = (await ok(offlinePreview)).value;
              assert.equal(rejectedPreview.canProceed, false);
              assert.match(rejectedPreview.requestHash, /^[a-f0-9]{64}$/);
              await refuse(await write(path(signedJournal), { ...offlineAttempt, reviewed: true }, reviewer), 400, 'gate.blocked');
            }
            const decisionPreview = (await ok(await portalPost(ownerDecisionUrl + '/preview', recipient.headers, decision))).value;
            await refuse(await portalPost(ownerDecisionUrl + '/preview', otherRecipient.headers, decision), 403, 'scope.denied');
            const exact = { ...decision, reviewed: true, expectedRequestHash: decisionPreview.requestHash };
            await refuse(await portalPost(ownerDecisionUrl, { ...recipient.headers,'x-csrf-token':'wrong' }, exact), 403, 'access.denied');
            await refuse(await portalPost(ownerDecisionUrl, recipient.headers, { ...exact, expectedRequestHash: 'a'.repeat(64) }), 409, 'revision.stale');
            const confirmed = (await ok(await portalPost(ownerDecisionUrl, recipient.headers, exact))).value;
            const clientReceipt = ownerDecisionUrl + '/receipts/' + decision.requestId + '?requestHash=' + exact.expectedRequestHash;
            assert.deepEqual((await ok(await portalPost(ownerDecisionUrl, recipient.headers, exact))).value, confirmed);
            assert.deepEqual(await ok(await read(clientReceipt, recipient.headers)), { found: true, receipt: confirmed });
            await refuse(await read(clientReceipt, otherRecipient.headers), 403, 'scope.denied');
            const result = await db.nativePortalJournalDecision.findUniqueOrThrow({ where: { publicationId: published.publicationId } });
            assert.deepEqual([result.decision,result.portalUserId,result.termsReceiptId,result.requestId],
              ['PARTIAL',recipient.actor.id,retainedPublication.termsReceiptId,decision.requestId]);
            assert.equal(await db.nativeJournalManagementDecision.count({ where: { journalId: signedJournal } }), 0);
            assert.equal(await db.periodJournalAction.count({ where: { journalId: signedJournal } }), 0);
            assert.deepEqual(await db.adjustmentJournal.findUniqueOrThrow({ where: { id: signedJournal },
              select: { status: true, version: true, nativePortalPublicationId: true } }),
              { status: 'DRAFT', version: 1, nativePortalPublicationId: published.publicationId });
            const revocationTarget = (await ok(await write(publicationUrl(revokedJournal),
              await previewPublish(revokedJournal,'PUBLISH'), reviewer))).value;
            assert.ok((await getQueue(recipient.headers)).items.some((item: {id:string}) => item.id === revokedJournal));
            const revoked = (await ok(await write(publicationUrl(revokedJournal),
              await previewPublish(revokedJournal,'REVOKE'), reviewer))).value;
            assert.equal(revoked.publicationId, revocationTarget.publicationId);
            await refuse(await read(queue + '/' + revokedJournal, recipient.headers), 403, 'scope.denied');
            assert.equal(await db.nativePortalJournalRevocation.count({ where: { publicationId: revoked.publicationId } }), 1);
            if (process.env['RUN_NATIVE_PORTAL_JOURNAL_BROWSER'] === '1') {
              const browserJournal = await allocateManagementDraft('AJ-PORTAL-BROWSER');
              await new Promise<void>((resolve,reject) => {
                const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],
                  {env:{...process.env,NATIVE_PORTAL_JOURNAL_ORIGIN:portalJournalOrigin,NATIVE_PORTAL_JOURNAL_JOURNAL_ID:browserJournal,
                    NATIVE_PORTAL_JOURNAL_STAFF_COOKIE:reviewer.cookie,NATIVE_PORTAL_JOURNAL_CLIENT_COOKIE:recipient.headers.cookie,
                    NATIVE_PORTAL_JOURNAL_MEMBERSHIP_ID:recipient.membership.id},stdio:'inherit'});
                child.once('error',reject);
                child.once('exit', code => code === 0 ? resolve() : reject(new Error('Native portal journal browser failed')));
              });
            }
          } finally {
            termsKeys.forEach((key,index) => { const previous=originalTerms[index]; if(previous===undefined) delete process.env[key]; else process.env[key]=previous; });
            await db.roleGrant.update({ where: { id: portalJournalPublishGrant.id },
              data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          }

          const undecidedWorkspace = await technicalWorkspace(acceptedJournal);
          const exactExport = { reviewBasis: undecidedWorkspace.reviewBasis };
          await refuse(await instructions(acceptedJournal, exactExport, { ...reviewer, 'x-xsrf-token': '' }), 403, 'csrf.invalid');
          await refuse(await instructions(acceptedJournal, {}), 400, 'request.invalid');
          await refuse(await instructions(acceptedJournal, { ...exactExport, reviewed: true }), 400, 'request.invalid');
          await refuse(await instructions(acceptedJournal, { reviewBasis: 'not-a-hash' }), 400, 'request.invalid');
          await refuse(await instructions(acceptedJournal, { reviewBasis: '0'.repeat(64) }), 409, 'revision.stale');
          await refuse(await instructions(acceptedJournal, exactExport), 409, 'gate.blocked');
          for (const [id, decision] of [[rejectedJournal, 'REJECTED'], [acceptedJournal, 'ACCEPTED']] as const) {
            const before = await view(id);
            assert.equal(before.evidenceMode, 'OFFLINE');
            assert.equal(before.canDecide, true);
            assert.equal(before.status, 'Draft');
            assert.equal(before.revision, 1);
            assert.equal(before.engagementId, engagementId);
            assert.equal(before.datasetId, sourceId);
            const { refusedAdjustments } = await import('../../../packages/server/dist/modules/fieldwork/representation-basis.js');
            const refused = () => refusedAdjustments(db, { firmId, clientId, engagementId }), refusedBefore = await refused();
            const exact = managementBody(before, decision);
            await refuse(await write(path(id) + '/preview', { ...exact, decision: 'NOT_A_DECISION' }, reviewer), 400, 'request.invalid');
            await refuse(await write(path(id) + '/preview', { ...exact, reviewBasis: '0'.repeat(64) }, reviewer), 409, 'revision.stale');
            await refuse(await write(path(id), exact, reviewer), 400, 'request.invalid');
            await refuse(await write(path(id) + '/preview', { ...exact, evidenceMode: 'SIGNED_IN' }, reviewer), 400, 'request.invalid');
            assert.equal((await fetch(path(id), { method: 'POST', headers: {
              cookie: reviewer.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ ...exact, reviewed: true }) })).status, 403);
            if (decision === 'REJECTED') {
              const freeze = await db.engagementHold.create({ data: { id: randomUUID(), engagementId, firmId, clientId,
                kind: 'PROFESSIONAL', reason: 'Pause the evidence decision', createdAt: new Date() } });
              try {
                assert.equal((await view(id)).canDecide, false);
                await refuse(await write(path(id), { ...exact, reviewed: true }, reviewer), 409, 'revision.stale');
                assert.equal(await db.nativeJournalManagementDecision.count({ where: { journalId: id } }), 0);
              } finally {
                await db.engagementHold.update({ where: { id: freeze.id }, data: { releasedAt: new Date() } });
              }
            }
            const prepared = (await ok(await write(path(id) + '/preview', exact, reviewer))).value;
            assert.deepEqual([prepared.canProceed, prepared.decision, prepared.evidenceMode, prepared.reviewBasis],
              [true, decision, 'OFFLINE', exact.reviewBasis]);
            assert.match(prepared.requestHash, /^[a-f0-9]{64}$/);
            const lookup = path(id) + '/receipts/' + exact.requestId + '?requestHash=' + prepared.requestHash;
            assert.deepEqual(await ok(await read(lookup, reviewer)), { found: false, receipt: null });
            const dispatch = { ...exact, reviewed: true };
            const [first, replay] = await Promise.all([write(path(id), dispatch, reviewer).then(ok), write(path(id), dispatch, reviewer).then(ok)]);
            assert.deepEqual(first, replay);
            const { action, management } = first.value;
            assert.deepEqual([action.action, action.actorId, action.journalId, action.resultJournalId, action.oldRevision,
              action.newRevision, action.oldStatus, action.newStatus, action.requestHash],
              ['MANAGEMENT', reviewerId, id, id, 1, 1, 'Draft', 'Draft', prepared.requestHash]);
            assert.deepEqual([management.decision, management.evidenceMode, management.journalRevision,
              management.decidedByUserId, management.evidenceReference], [decision, 'OFFLINE', 1, null, exact.evidenceReference]);
            assert.deepEqual(await ok(await read(lookup, reviewer)), { found: true, receipt: first.value });
            // The page of the representation letter names what management did not book.
            assert.equal(await refused(), refusedBefore + (decision === 'REJECTED' ? 1 : 0));
            assert.deepEqual(await ok(await read(lookup, xsrf)), { found: false, receipt: null });
            await refuse(await write(path(id), { ...dispatch, reason: 'Altered external record.' }, reviewer), 409, 'idempotency.conflict');
            assert.deepEqual(await view(id), { ...before, management, reviewBasis: (await view(id)).reviewBasis, canDecide: false,
              blocker: (await view(id)).blocker });
            const persisted = await db.nativeJournalManagementDecision.findUniqueOrThrow({ where: { id: management.id } });
            assert.deepEqual([persisted.journalId, persisted.actorId, persisted.journalRevision, persisted.sourceDecisionId, persisted.decision, persisted.actionId],
              [id, reviewerId, 1, accepted, decision, action.id]);
            assert.equal(await db.periodJournalAction.count({ where: { journalId: id } }), 0);
            const retainedDraft = await db.adjustmentJournal.findUniqueOrThrow({ where: { id } });
            assert.deepEqual([retainedDraft.status, retainedDraft.version], ['DRAFT', 1]);
            await assert.rejects(db.adjustmentJournal.update({ where: { id }, data: { version: 2 } }));
            await assert.rejects(db.nativeJournalManagementDecision.delete({ where: { id: management.id } }));
            await assert.rejects(db.adjustmentJournalLine.create({ data: {
              journalId: id, draftRevision: 2, position: 0, accountCode: '001', debit: '1', credit: '0',
            } }), /retained management decision protects/);
            await assert.rejects(db.$executeRaw`TRUNCATE TABLE "AdjustmentJournalLine"`, /retained management evidence protects/);
            const technical = path(id).slice(0, -'/management'.length);
            const workspace = await ok(await read(technical + '/workspace', reviewer));
            assert.deepEqual([workspace.canEdit, workspace.canSubmit, workspace.canPost, workspace.managementDecision],
              [false, true, false, management]);
            assert.deepEqual(workspace.history.map((event: { action: string }) => event.action), ['MANAGEMENT', 'CREATE']);
            const history = await ok(await read(technical + '/history/' + action.id, reviewer));
            assert.deepEqual(history.receipt, action);
            assert.deepEqual(history.management, management);
            assert.deepEqual(history.before, history.after);
            const summary = await ok(await read(technical, reviewer));
            assert.deepEqual([summary.managementDecision, summary.managementEvidenceMode, summary.managementJournalRevision,
              summary.canPost, summary.canExport], [decision, 'OFFLINE', 1, false, decision === 'ACCEPTED']);
            assert.equal(workspace.canExport, decision === 'ACCEPTED');
            if (decision === 'REJECTED') {
              await refuse(await instructions(id, { reviewBasis: workspace.reviewBasis }), 409, 'gate.blocked');
            } else {
              await refuse(await instructions(id, exactExport), 409, 'revision.stale');
              await acceptedInstructionBytes(id, 'ACCEPTED');
            }
            const submit = { ...intent(workspace, 'SUBMIT'), reviewed: true };
            await refuse(await write(technical + '/actions', { ...submit, requestId: exact.requestId }, reviewer), 409, 'idempotency.conflict');
            await refuse(await write(technical + '/actions', { ...submit, action: 'UPDATE', lines: entry.lines }, reviewer), 400, 'gate.blocked');
            if (decision === 'ACCEPTED') {
              // The explicit technical submit starts its own sequence; management alone never submits.
              const manual = (await ok(await write(technical + '/actions', submit, reviewer))).value;
              assert.equal(manual.newStatus, 'Submitted');
              const after = await ok(await read(technical + '/workspace', reviewer));
              assert.deepEqual(after.history.map((event: { action: string }) => event.action), ['SUBMIT', 'MANAGEMENT', 'CREATE']);
              assert.equal(after.canPost, false);
              assert.deepEqual(await ok(await write(path(id), dispatch, reviewer)), first);
              await refuse(await write(path(id), { ...dispatch, requestId: submit.requestId }, reviewer), 409, 'idempotency.conflict');
            }
          }
          if (process.env['RUN_JOURNAL_MANAGEMENT_BROWSER'] === '1') {
            const partialJournalId = await allocateManagementDraft('AJ-MGMT-PARTIAL');
            const partialStaffCookie = reviewer.cookie.split(';')[0]!;
            assert.equal((await view(partialJournalId)).canDecide, true);
            assert.match(partialStaffCookie, /^auditsphere_session=.+$/);
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
                env: { ...process.env, JOURNAL_MANAGEMENT_ORIGIN: managementServer.origin,
                  JOURNAL_MANAGEMENT_STAFF_COOKIE: partialStaffCookie, JOURNAL_MANAGEMENT_ID: partialJournalId }, stdio: 'inherit',
              });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('Journal management browser verification failed')));
            });
            assert.equal((await view(partialJournalId)).management.decision, 'PARTIAL');
            await acceptedInstructionBytes(partialJournalId, 'PARTIAL');
          }
          await db.roleGrant.update({ where: { id: evidenceGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          evidenceGrantId = undefined;
          assert.equal((await view(acceptedJournal)).canDecide, false);
          const afterRevocation = await technicalWorkspace(acceptedJournal);
          await refuse(await instructions(acceptedJournal, { reviewBasis: afterRevocation.reviewBasis }), 403, 'scope.denied');
        } finally {
          if (evidenceGrantId) await db.roleGrant.update({ where: { id: evidenceGrantId }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await db.roleGrant.update({ where: { id: managementManage.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await managementServer.application.close();
        }
        revokedRequest = { ...packageRequest, templateVersion: 'revoked' };
      } finally { await Promise.all([journalServer.application.close(), packageServer?.application.close()]); }
      if (process.env['RUN_INTAKE_BROWSER'] === '1') {
        await ok(await create('2027'));
        await ok(await create('2021'));
        await ok(await create('2022'));
        // Give the browser scenario its own upload budget without changing production rate limits.
        const browser = await listen();
        const planBrowser = await listen();
        const specialistBrowser = await listen();
        const paperBrowser = await listen();
        try {
          // Process the unlinked and linked submissions under the actual worker grants on the disposable database.
          const worker = spawn(process.execPath, ['-e', [
            "import { db, calculatePendingPackages } from '@auditsphere/server';",
            'try { let processed = 0; while (processed < 2) { processed += await calculatePendingPackages(); if (processed < 2) await Bun.sleep(500); } } finally { await db.$disconnect(); }',
          ].join(' ')], { stdio: 'ignore', env: { ...env, SERVICE_NAME: 'auditsphere-worker',
            DATABASE_URL: workerUrl.href, WORKER_DATABASE_URL: workerUrl.href, MIGRATION_DATABASE_URL: '' } });
          const finished = new Promise<number | null>(done => worker.once('exit', done));
          // Keep the event loop free to serve the same Nest application to the pinned Playwright CLI.
          const runBrowser = (cashPackage?: string, planOrigin = planBrowser.origin) => new Promise<void>((done, reject) => {
            const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
              ...(cashPackage ? ['--grep', '^.*Independent cash review and replay$', '--output', 'dist/parity-cash-review'] : [])], {
              env: { ...process.env, INTAKE_CASH_PACKAGE: cashPackage, SPECIALIST_FIXTURE_ORIGIN: specialistBrowser.origin,
                INTAKE_ANALYTICAL: analyticalId, INTAKE_RISK: riskId, INTAKE_ECL: evidenceId, INTAKE_STOCK: stockId,
                WORKPAPER_FIXTURE_ORIGIN: paperBrowser.origin, INTAKE_WORKPAPER: browserPaper, INTAKE_FIXTURE_ORIGIN: browser.origin, PLAN_FIXTURE_ORIGIN: planOrigin, INTAKE_FIXTURE_ID: engagementId, INTAKE_PERIOD: first.id, INTAKE_CLIENT: clientId, INTAKE_ACCEPTED_GL: ledgerBatch.id,
                INTAKE_REVIEWED_PACKAGE: reviewedPackageId, INTAKE_ACCEPTED_TB: sourceId, INTAKE_MAPPING_TARGET: second, INTAKE_MAPPING_ID: mappingId, INTAKE_COMPLETE_GL: imported }, stdio: 'inherit',
            });
            child.once('error', reject);
            child.once('exit', code => code === 0 ? done() : reject(new Error('Intake browser verification failed')));
          });
          await runBrowser().finally(() => { if (worker.exitCode === null) worker.kill(); });
          if (process.env['RUN_STAGED_GL_BROWSER'] === '1') {
            const batches = await db.clientLedgerBatch.findMany({ where: { engagementId, importState: 'SEALED',
              profileVersion: 'gl-stream-v2', rowCount: 250000 }, select: { id: true, stagedStreamId: true } });
            assert.equal(batches.length, 1);
            const { id: batchId, stagedStreamId } = batches[0]!;
            assert.ok(stagedStreamId);
            assert.equal(await db.clientLedgerPart.count({ where: { streamId: stagedStreamId } }), 50);
            assert.equal(await db.clientLedgerJournal.count({ where: { batchId } }), 50000);
            const lines = await db.clientLedgerLine.aggregate({ where: { batchId }, _count: true,
              _sum: { debit: true, credit: true, functionalAmount: true } });
            assert.deepEqual([lines._count, lines._sum.debit?.toFixed(6), lines._sum.credit?.toFixed(6),
              lines._sum.functionalAmount?.toFixed(6)], [250000, '200000.200000', '200000.200000', '0.000000']);
            assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'CLIENT_LEDGER_SEALED', resourceId: batchId } }), 1);
          }
          assert.equal(await finished, 0);
          assert.ok(independentPackageId);
          const member = { userId_engagementId: { userId: fixtureUser, engagementId } };
          await db.membership.update({ where: member, data: { role: 'REVIEWER' } });
          const reviewGrant = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_POST' } });
          try {
            // Independent review starts a fresh browser session with its own normal request budget.
            const reviewBrowser = await listen();
            try { await runBrowser(independentPackageId, reviewBrowser.origin); }
            finally { await reviewBrowser.application.close(); }
            const history = await db.packageCashReview.findMany({ where: { packageId: independentPackageId }, orderBy: { sequence: 'asc' } });
            assert.deepEqual(history.map(r => [r.actorId, r.decision, r.previousId]), [
              [fixtureUser, 'APPROVED', null], [fixtureUser, 'RETURNED', history[0]?.id],
            ]);
            for (const row of history) {
              assert.equal(await db.auditEvent.count({ where: { engagementId, actorId: fixtureUser, action: 'PACKAGE_CASH_' + row.decision,
                payload: { path: ['id'], equals: row.id } } }), 1);
            }
          } finally {
            await db.roleGrant.update({ where: { id: reviewGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
            await db.membership.update({ where: member, data: { role: 'PREPARER' } });
          }
        } finally { await Promise.all([browser.application.close(), planBrowser.application.close(), specialistBrowser.application.close(), paperBrowser.application.close()]); }
        // The ordinary 2027 upload and the first split of the rejected pair each queue one validation.
        assert.equal(await db.periodDataset.count(), 7);
        assert.deepEqual(await db.periodDataset.findMany({
          where: { firmId, clientId, engagementId, period: { periodCode: { in: ['2021', '2022', '2027'] } } },
          select: { period: { select: { periodCode: true } }, importState: true, rowCount: true },
          orderBy: { period: { periodCode: 'asc' } },
        }), ['2021', '2027'].map(periodCode => ({ period: { periodCode }, importState: 'SEALED', rowCount: 2 })));
        assert.equal(await validatePendingPeriods(), 2);
      }
      const evidence = await ok(await read(evidencePage('completeness', periodLinks.items[0].id)));
      assert.equal(evidence.totalCount, 1);
      const { firmId: _, clientId: __, periodId: ___, ...expectedProof } = final.bridge;
      assert.deepEqual(evidence.items, [expectedProof]);
      assert.equal((await ok(await read(evidencePage('completeness')))).items[0].status, 'REJECTED');
      assert.equal((await ok(await read(evidencePage('completeness') + '?page=2'))).items.length, 0);
      const glReviewId = randomUUID();
      const glReviewUrl = proofServer.origin + '/api/ui/accounting/reconciliations/' + glReviewId;
      const glRecord = { id: glReviewId, firmId, clientId, engagementId, periodId: ledgerBatch.periodId,
        area: 'BANK', importBatchId: ledgerBatch.id, accountSelection: '001', asOfDate: new Date('2025-12-31'),
        agingBasis: 'POSTING', agingBucketRuleVersion: '1', status: 'APPROVED', revision: 1n,
        sourceTotal: '1', glTotal: '1', residual: '0', sourceHash: ledgerBatch.normalizedDatasetDigest,
        inputGeneration: 1n, createdByUserId: fixtureUser, createdAt: new Date() };
      await db.retainedReconciliation.create({ data: glRecord });
      const glView = await ok(await read(glReviewUrl));
      assert.equal(glView.sourceKind, 'GENERAL_LEDGER');
      assert.equal(glView.sourceAvailable, true);
      assert.equal(glView.currentSourceHash, glView.sourceHash);
      assert.equal(glView.latestProof, null);
      assert.equal(glView.canReuseApprovedEvidence, false);
      assert.match(glView.blockers.join(' '), /independent retained approval/);
      const mixed = await db.retainedReconciliation.create({ data: { ...glRecord, id: randomUUID(), trialBalanceDatasetId: sourceId } });
      const unbound = await ok(await read(glReviewUrl.replace(glReviewId, mixed.id)));
      assert.equal(unbound.sourceKind, 'UNBOUND');
      assert.equal(unbound.sourceAvailable, false);
      await db.$executeRaw`INSERT INTO "RetainedReconciliationItem"
        (id, "reconciliationId", "stableItemId", "signedAmount", currency, reason, "evidenceReference",
          disposition, "dateBasis", "agingBucket", "isCredit", "settlementReference")
        SELECT gen_random_uuid(), ${glReviewId}::uuid, i::text, 1, 'QAR', 'Timing', 'Register', 'OPEN', 'POSTING',
          'CURRENT', false, '' FROM generate_series(1, 20000) AS i`;
      const boundary = await ok(await read(glReviewUrl + '?page=799'));
      assert.equal(boundary.itemCount, 20000);
      assert.equal(boundary.items.length, 25);
      assert.equal(boundary.hasMore, false);
      await db.retainedReconciliationItem.create({ data: { id: randomUUID(), reconciliationId: glReviewId, stableItemId: '20001',
        signedAmount: '1', currency: 'QAR', reason: 'Timing', evidenceReference: 'Register', disposition: 'OPEN',
        dateBasis: 'POSTING', agingBucket: 'CURRENT', isCredit: false, settlementReference: '' } });
      assert.equal((await read(glReviewUrl)).status, 400);
      {
        const root = proofServer.origin + queuePath + '/ECL/' + evidenceId;
        const options = root + '/procedure-results';
        const before = await ok(await read(options));
        const generation = BigInt((await ok(await read(root))).currentGeneration);
        const parents = Array.from({ length: 501 }, (_, i) => ({ firmId, clientId, engagementId, id: randomUUID(),
          procedureCode: 'BOUND-' + i, status: 'SUBMITTED', currentResultRevision: 1 }));
        const papers = parents.map(p => ({ id: randomUUID(), procedureId: p.id }));
        const results = papers.map(p => ({ id: randomUUID(), procedureId: p.procedureId, workpaperId: p.id,
          revision: 1, status: 'SUBMITTED', inputGeneration: generation, preparedByUserId: fixtureUser }));
        await db.retainedAuditProcedure.createMany({ data: parents });
        await db.retainedWorkpaper.createMany({ data: papers });
        const split = 500 - before.count;
        await db.retainedProcedureResult.createMany({ data: results.slice(0, split) });
        assert.equal((await ok(await read(options + '?page=19'))).rows.length, 25);
        await db.retainedProcedureResult.createMany({ data: results.slice(split) });
        assert.equal((await (await read(options)).json()).code, 'gate.blocked');
        const links = results.map(r => ({ id: randomUUID(), evidenceKind: 'ECL', evidenceId, resultId: r.id,
          linkedByUserId: fixtureUser, linkedAt: new Date() }));
        await db.retainedAccountingLink.createMany({ data: links.slice(0, 500) });
        assert.equal((await ok(await read(root + '?page=19'))).links.length, 25);
        await db.retainedAccountingLink.create({ data: links[500]! });
        assert.equal((await (await read(root)).json()).code, 'gate.blocked');
      }
      {
        const task = { firmId, clientId, engagementId, periodId: first.id, phase: 'FIELDWORK',
          title: 'Confidential work item', status: 'OPEN', createdAt: new Date() };
        const named = randomUUID(), sibling = randomUUID(), disabled = randomUUID();
        await db.user.createMany({ data: [named, sibling, disabled].map((id, i) => ({
          id, email: id + '@example.test', role: 'PREPARER', active: id !== disabled,
          displayName: ['Assigned owner', 'Sibling owner', 'Disabled owner'][i]!,
        })) });
        await db.membership.createMany({ data: [named, sibling, disabled].map(userId => ({
          firmId, clientId, engagementId: userId === sibling ? other : engagementId, userId, role: 'PREPARER',
        })) });
        await db.retainedPeriodTask.createMany({ data: [
          { ...task, id: randomUUID(), assigneeUserId: named },
          { ...task, id: randomUUID(), assigneeUserId: named, status: 'IN_PROGRESS' },
          { ...task, id: randomUUID(), assigneeUserId: named, status: 'CANCELLED' },
          { ...task, id: randomUUID(), assigneeUserId: named, status: 'COMPLETED', completedAt: new Date() },
          { ...task, id: randomUUID(), assigneeUserId: named, engagementId: null },
          { ...task, id: randomUUID(), assigneeUserId: sibling, engagementId: other },
          { ...task, id: randomUUID(), assigneeUserId: disabled },
          { ...task, id: randomUUID(), assigneeUserId: null },
        ] });
        const summary = { hasAssignedEngagements: true, hasMoreOwners: false, owners: [
          { owner: 'Assigned owner', activeTaskCount: 2 },
          { owner: 'Unavailable staff member', activeTaskCount: 1 },
          { owner: 'Unavailable staff member', activeTaskCount: 1 },
        ] };
        assert.deepEqual(await ok(await read(ownersUrl)), summary);
        assert.deepEqual(await ok(await read(ownersUrl, reviewer)), summary);
        assert.equal((await read(profileUrl, reviewer)).status, 403);
        if (process.env['RUN_OWNERS_BROWSER'] === '1') {
          const browser = await listen();
          try {
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
                '--grep', 'Compare assigned accounting owners', '--output', 'dist/parity-owners'], {
                env: { ...process.env, INTAKE_FIXTURE_ORIGIN: browser.origin, INTAKE_FIXTURE_ID: engagementId }, stdio: 'inherit',
              });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('Accounting owners browser verification failed')));
            });
          } finally { await browser.application.close(); }
        }
        const seedTasks = (count: number, distinct: boolean) => db.$executeRaw`
          INSERT INTO "RetainedPeriodTask" (id, "firmId", "clientId", "engagementId", "periodId", "assigneeUserId", title, status, phase, "createdAt")
          SELECT gen_random_uuid(), ${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${first.id}::uuid,
            CASE WHEN ${distinct} THEN gen_random_uuid() ELSE ${named}::uuid END, 'Bound', 'OPEN', 'FIELDWORK', now()
          FROM generate_series(1, ${count}::int)`;
        await seedTasks(97, true);
        const full = await ok(await read(ownersUrl));
        assert.equal(full.owners.length, 100);
        assert.equal(full.hasMoreOwners, false);
        await seedTasks(1, true);
        assert.equal((await ok(await read(ownersUrl))).hasMoreOwners, true);
        await seedTasks(4898, false);
        assert.equal((await ok(await read(ownersUrl))).owners[0].activeTaskCount, 4900);
        await seedTasks(1, false);
        const overflow = await read(ownersUrl);
        assert.equal(overflow.status, 400);
        assert.equal((await overflow.json()).code, 'gate.blocked');
      }
      const pendingPackage = (await ok(await fetch(proofServer.origin + '/api/ui/accounting/packages/builds', {
        method: 'POST', headers: { ...xsrf, 'content-type': 'application/json' }, body: JSON.stringify(revokedRequest),
      }))).value;
      // Revoke after enqueue. The real worker role must re-evaluate the preparer's grants.
      await db.roleGrant.updateMany({ where: { id: { in: [manage.id, post.id] } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      assert.equal((await read(ownersUrl)).status, 403);
      assert.equal((await read(ownersUrl, reviewer)).status, 403);
      await processPackages(1);
      const deniedBuild = await db.backgroundOperation.findUniqueOrThrow({ where: { id: pendingPackage } });
      assert.equal(deniedBuild.errorCode, 'package.authority-changed');
      assert.equal(deniedBuild.result, null);
      assert.equal((await read(glReviewUrl)).status, 403);
      assert.equal((await read(proofServer.origin + '/api/ui/accounting/evidence/ECL/' + evidenceId)).status, 403);
      assert.equal((await read(proofServer.origin + queuePath)).status, 403);
      assert.equal((await read(proofServer.origin + queuePath, reviewer)).status, 403);
      assert.equal((await read(proofServer.origin + queuePath + '/JOURNAL_RISK/' + riskId)).status, 403);
      assert.equal((await read(proofServer.origin + queuePath + '/ANALYTICAL/' + analyticalId)).status, 403);
      assert.equal((await read(proofServer.origin + queuePath + '/ANALYTICAL/' + analyticalId + '/procedure-results')).status, 403);
      const revokedListing = proofServer.origin + '/api/ui/accounting/periods/' + first.id + '/evidence/specialist-schedules';
      assert.equal((await read(revokedListing.split('/evidence/')[0]!)).status, 403);
      assert.equal((await read(revokedListing.replace('/specialist-schedules', ''))).status, 403);
      assert.equal((await read(revokedListing)).status, 403);
      assert.equal((await read(revokedListing, reviewer)).status, 403);
      assert.equal((await read(journalRoot.replace(journalServer.origin, proofServer.origin))).status, 403);
      const replacementUrl = approvalUrl.replace(mappingId, receipt.mappingId);
      const replacement = await ok(await read(replacementUrl, otherReviewer));
      assert.equal(replacement.canApprove, false);
      assert.match(replacement.blocker, /Source inputs changed/);
      assert.equal((await write(replacementUrl, { revision: replacement.revision }, otherReviewer)).status, 400);
      const latestRoot = editorRoot.replace(mappingId, receipt.mappingId);
      const latestEditor = await ok(await read(latestRoot + '/editor'));
      const edit = { requestId: randomUUID(), baseRevision: latestEditor.revision, changes: [{ accountCode: '001',
        splits: [{ destinationCode: 'CASH', fraction: '1', rationale: 'Reviewed cash classification' }] }] };
      const candidate = (await ok(await write(latestRoot + '/draft-preview', edit))).value;
      const revised = (await ok(await write(latestRoot + '/draft', { intent: edit, revision: candidate.revision }))).value;
      // The optional browser recovery scenario creates and reads back version 3.
      assert.equal(revised.version, process.env['RUN_INTAKE_BROWSER'] === '1' ? 4 : 3);
      const revisedUrl = approvalUrl.replace(mappingId, revised.mappingId);
      const reviewVersion = await ok(await read(revisedUrl, otherReviewer));
      assert.equal((await write(revisedUrl, { revision: reviewVersion.revision }, otherReviewer)).status, 200);
      assert.equal((await read(selectedPlan)).status, 409);
      const remapped = decodePlan(await ok(await read(auditPlanUrl)), 'remapped');
      assert.equal(remapped.latestCalculation?.state, 'STALE');
      assert.deepEqual(remapped.fsliStratification, []);
      assert.equal(remapped.materialitySource?.mappingVersion, revised.version);
      assert.equal(remapped.routing.find(r => r.area === 'Cash recovery')?.band, null);
      assert.equal(remapped.routing.find(r => r.area === 'النقد')?.band, null);
      // Introduce the second approved period only after verifying single-period planning.
      const partnerSession = (await createStaffSession(partnerId)).sessionToken;
      const partnerToken = staffXsrfToken(partnerSession);
      const partner = { cookie: 'auditsphere_session=' + partnerSession + '; XSRF-TOKEN=' + partnerToken, 'x-xsrf-token': partnerToken };
      const candidateServer = await listen();
      const preparationServer = await listen();
      // Keep these read and browser assertions on their own listener under the production rate limits.
      const maintenanceServer = await listen();
      const presentationExportServer = await listen();
      const comparisonServer = await listen();
      const siblingServer = await listen();
      const groupReviewServer = await listen();
      const mixedGroupServer = await listen();
      const candidateGrants = await Promise.all([
        db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_POST', userId: partnerId } }),
        chartGrant(reviewerId, 'FIELDWORK_FINALIZE'),
        db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_MANAGE' } }),
        db.roleGrant.create({ data: { ...grant, engagementId, capability: 'ADJUSTMENT_POST', userId: reviewerId } }),
      ]);
      try {
        await exerciseStatementCandidate({ mixedBase: mixedGroupServer.origin + '/api/ui', partnerId, preparationOrigin: preparationServer.origin, db, firmId, clientId, engagementId, fixtureUser, reviewerId, secondReviewer, xsrf, reviewer, partner,
          maintenanceBase: maintenanceServer.origin + '/api/ui', exportBase: presentationExportServer.origin + '/api/ui', groupReviewBase: groupReviewServer.origin + '/api/ui', siblingBase: siblingServer.origin + '/api/ui', comparisonBase: comparisonServer.origin + '/api/ui', base: candidateServer.origin + '/api/ui', validatePendingPeriods, processPackages, render });
      } finally {
        await Promise.all([preparationServer.application.close(), maintenanceServer.application.close(), candidateServer.application.close(), presentationExportServer.application.close(), comparisonServer.application.close(), siblingServer.application.close(), groupReviewServer.application.close(), mixedGroupServer.application.close()]);
        await db.roleGrant.updateMany({ where: { id: { in: candidateGrants.map(g => g.id) } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      }
      const booked = await db.clientLedgerBatch.findFirstOrThrow({ where: { engagementId, bookId: localBook } });
      const lastPlan = await ok(await read(planUrl(booked.id, opening)));
      const pendingId = (await ok(await prepare(booked.id, opening, lastPlan.revision))).value;
      await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'FIELDWORK_WRITE' },
        data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      processOneProof();
      const refused = await db.backgroundOperation.findUniqueOrThrow({ where: { id: pendingId } });
      assert.equal(refused.state, 'FAILED');
      assert.equal(refused.result, null);
      assert.equal(refused.errorCode, 'completeness.authority-changed');
      assert.equal(await db.auditEvent.count({ where: { action: 'LEDGER_PROOF_FAILED', engagementId } }), 1);
      assert.equal(await calculatePendingProofs(), 0);
    };
    try { await exerciseLedgerProofs(); } finally { await proofServer.application.close(); }
    // [AC-14] Through the upload interface and the validation worker: a sealed replacement stays
    // outside reporting until an independent reviewer accepts it at the next accounting generation.
    const ac14Server = await listen();
    const ac14WriteGrant = await db.roleGrant.create({ data: { ...grant, capability: 'FIELDWORK_WRITE' } });
    const ac14ReadGrant = await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId, capability: 'ENGAGEMENT_READ' } });
    const ac14FinalizeGrant = await db.roleGrant.create({ data: { ...grant, engagementId, userId: reviewerId, capability: 'FIELDWORK_FINALIZE' } });
    try {
      const ac14Origin = ac14Server.origin;
      const ac14Form = (action: string, file: string, review?: { revision: string; fileSha256: string }) => {
        const form = new FormData();
        form.set('file', new Blob([file], { type: 'text/csv' }), 'ac14.csv');
        if (review) {
          form.set('reviewed', 'true');
          form.set('revision', review.revision);
          form.set('fileSha256', review.fileSha256);
        }
        return fetch(ac14Origin + '/api/ui/engagements/' + engagementId + '/tb-intake/' + action, { method: 'POST', headers: xsrf, body: form });
      };
      const ac14Review = (id: string) => fetch(ac14Origin + '/api/ui/datasets/' + id + '/source/acceptance', { headers: reviewer });
      const ac14Accept = (id: string, revision: string) => fetch(ac14Origin + '/api/ui/datasets/' + id + '/source/acceptance', {
        method: 'POST', headers: { ...reviewer, 'content-type': 'application/json' },
        body: JSON.stringify({ revision, evidenceReference: 'Reviewer AC-14 replacement workpaper', reviewed: true }),
      });
      assert.equal(await db.clientReportingPeriod.count({ where: { clientId, periodCode: 'AC14-2030' } }), 0);
      await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'AC14-2030',
        startDate: new Date('2030-01-01'), endDate: new Date('2030-12-31'), currency: 'QAR', basis: 'Accrual',
        status: 'DRAFT', createdByUserId: fixtureUser, createdAt: new Date() } });
      await validatePendingPeriods();
      const ac14File = (amount: string) => [header, ...group('AC14-2030', amount)].join('\n');
      const firstFile = ac14File('40.000000');
      const firstPreview = (await ok(await ac14Form('preview', firstFile))).value;
      assert.equal(firstPreview.canImport, true);
      const firstImport = (await ok(await ac14Form('import', firstFile, firstPreview))).value;
      const firstDataset = firstImport.periods[0].datasetId as string;
      assert.equal(firstImport.periods[0].importState, 'SEALED');
      assert.equal(await validatePendingPeriods(), 1);
      const firstReview = await ok(await ac14Review(firstDataset));
      assert.equal(firstReview.canAccept, true);
      assert.equal(firstReview.selected, null);
      const firstAcceptance = await ac14Accept(firstDataset, firstReview.revision);
      assert.equal(firstAcceptance.status, 200, await firstAcceptance.clone().text());
      const firstDecision = (await firstAcceptance.json()).value as string;
      const replacementFile = ac14File('50.000000');
      const replacementPreview = (await ok(await ac14Form('preview', replacementFile))).value;
      assert.equal(replacementPreview.canImport, true);
      const replacementImport = (await ok(await ac14Form('import', replacementFile, replacementPreview))).value;
      const replacementDataset = replacementImport.periods[0].datasetId as string;
      assert.notEqual(replacementDataset, firstDataset);
      assert.equal(await validatePendingPeriods(), 1);
      const replacementReview = await ok(await ac14Review(replacementDataset));
      assert.equal(replacementReview.canAccept, true);
      assert.equal(replacementReview.receipt, null);
      assert.equal(replacementReview.selected.trialBalanceDatasetId, firstDataset, 'the prior accepted source stays authoritative until acceptance');
      assert.equal(replacementReview.selected.decisionId, firstDecision);
      assert.equal(await db.periodSourceDecision.count({ where: { periodId: replacementReview.periodId } }), 1);
      const secondAcceptance = await ac14Accept(replacementDataset, replacementReview.revision);
      assert.equal(secondAcceptance.status, 200, await secondAcceptance.clone().text());
      const secondDecision = (await secondAcceptance.json()).value as string;
      const acceptedReplacement = await ok(await ac14Review(replacementDataset));
      assert.equal(acceptedReplacement.selected.trialBalanceDatasetId, replacementDataset);
      assert.equal(acceptedReplacement.selected.decisionId, secondDecision);
      assert.equal(acceptedReplacement.canAccept, false);
      const decisions = await db.periodSourceDecision.findMany({ where: { periodId: replacementReview.periodId }, orderBy: { generation: 'asc' } });
      assert.deepEqual(decisions.map((d) => d.id), [firstDecision, secondDecision]);
      assert.ok(decisions[1]!.generation > decisions[0]!.generation);
      await assert.rejects(db.periodSourceDecision.update({ where: { id: firstDecision }, data: { evidenceReference: 'changed' } }));
      await assert.rejects(db.periodSourceDecision.delete({ where: { id: firstDecision } }));
      assert.equal(await validatePendingPeriods(), 0);
      await exerciseMultiPeriodLoad(firmId, clientId, engagementId, ac14Form);
      // Interrupt the second of three periods, then reconcile after the first validation advances.
      const partialFile = [header, ...group('2041', '21.000001'), ...group('2042', '22.000002'),
        ...group('2043', '23.000003')].join('\n');
      const preview = (await ok(await ac14Form('preview', partialFile))).value;
      assert.equal(preview.canImport, true);
      await cancelImport('tb-intake', partialFile, preview, { periodId: preview.periods[1].periodId });
      const partialScope = { firmId, clientId, engagementId, sourceFileSha256: preview.fileSha256 };
      assert.equal(await db.periodDataset.count({ where: partialScope }), 1);
      const retained = await db.periodDataset.findFirstOrThrow({ where: partialScope });
      assert.equal(retained.periodId, preview.periods[0].periodId);
      assert.equal(retained.importState, 'SEALED');
      assert.equal(await validatePendingPeriods(), 1);
      const receipts = (await ok(await ac14Form('reconcile', partialFile))).value;
      assert.equal(receipts.revision, preview.revision);
      assert.deepEqual(receipts.periods.map((r: { datasetId: string | null }) => r.datasetId), [retained.id, null, null]);
      assert.equal(receipts.periods[0].validationStatus, 'Accepted');
      assert.equal((await ac14Form('import', partialFile + '\n', receipts)).status, 409);
      assert.equal(await db.periodDataset.count({ where: partialScope }), 1);
      const resumed = (await ok(await ac14Form('import', partialFile, receipts))).value;
      assert.equal(resumed.periods[0].datasetId, retained.id);
      assert.equal(resumed.periods[0].operationId, retained.operationId);
      assert.equal(await validatePendingPeriods(), 2);
      assert.equal(await db.periodDataset.count({ where: partialScope }), 3);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PERIOD_DATASET_SEALED', resourceId: retained.id } }), 1);
      assert.equal(await db.periodDatasetRow.count({ where: { dataset: partialScope } }), 6);
    } finally {
      await ac14Server.application.close();
      await db.roleGrant.updateMany({ where: { id: { in: [ac14WriteGrant.id, ac14ReadGrant.id, ac14FinalizeGrant.id] } },
        data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    }
    assert.equal((await upload('import', csv, review)).status, 403);
    assert.equal((await create('2028')).status, 403);
    assert.equal((await write(books + '/statement-layouts/drafts', retainedLayout)).status, 403);
    assert.equal((await read(queue)).status, 403);
    assert.equal((await read(editorRoot)).status, 403);
    assert.equal((await read(receiptUrl)).status, 403);
    assert.equal((await write(draftUrl, confirm)).status, 403);
    assert.equal((await read(nextMemory)).status, 403);
    assert.equal((await read(approvalUrl)).status, 403);
    assert.equal((await makeDraft()).status, 403);
    assert.equal(await db.roleGrant.count({ where: { id: wide.id, revokedAt: null } }), 0);
    assert.equal((await source()).status, 200);
    // Keep an unrelated capability so the staff session remains live while dataset access is revoked.
    const unrelated = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'REVIEW_RAISE' } });
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'ENGAGEMENT_READ' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await read(books + '/statement-layouts/receipts/' + retainedLayout.requestId)).status, 403);
    assert.equal((await source()).status, 403);
    assert.equal((await download()).status, 403);
    assert.equal((await read(auditPlanUrl)).status, 403);
    assert.equal((await read(auditPlanUrl.replace('/audit-plan', '/fieldwork'))).status, 403);
    await db.roleGrant.update({ where: { id: unrelated.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await source()).status, 401);
    assert.equal((await download()).status, 401);
  } finally {
    try {
      await closeWorker?.();
    } finally {
      await Promise.all([planningApp?.close(), accountingApp?.close(), ac13App?.close(), app?.close()]);
      await disconnect?.();
      await container.stop();
    }
  }
});

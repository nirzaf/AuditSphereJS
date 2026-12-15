import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('C09 accepts only reviewed current periods and reconciles durable exact sources', { timeout: process.platform === 'win32' ? 420_000 : 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withStartupTimeout(process.platform === 'win32' ? 240_000 : 120_000)
    .withDatabase('auditsphere_intake').withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'intake-fixture', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, PeriodIntakeController,
      createStaffSession, staffXsrfToken, validatePendingPeriods } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();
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
    Module({ controllers: [StaffSessionController, StaffSignInController, PeriodIntakeController], providers: [StaffSessionGuard] })(ModuleUnderTest);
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
    assert.equal((await create('2025')).status, 403);
    assert.equal((await get(other)).status, 403);
    assert.equal((await upload('preview', csv, undefined, false)).status, 403);
    assert.equal((await upload('preview', csv, undefined, true, other)).status, 403);
    const wide = await db.roleGrant.create({ data: { ...grant, capability: 'FIELDWORK_WRITE' } });
    assert.equal((await create('2025', { reviewed: false })).status, 400);
    assert.equal((await create('2025', { start: '2025-02-29' })).status, 400);
    assert.equal((await create('2025', { priorPeriodId: randomUUID() })).status, 403);
    const first = await ok(await create('2025'));
    assert.equal((await create('2025')).status, 400);
    const missing = (await ok(await upload('preview'))).value;
    assert.equal(missing.canImport, false);
    assert.equal((await upload('import', csv, missing)).status, 400);
    assert.equal(await db.periodDataset.count(), 0);
    await ok(await create('2026', { priorPeriodId: first.id }));
    assert.equal((await upload('import', csv, missing)).status, 409);
    const review = (await ok(await upload('preview'))).value;
    assert.equal(review.canImport, true);
    assert.equal((await upload('import', csv + '\n2026,HQ,003,Bank,0,QAR,', review)).status, 409);
    assert.equal((await ok(await upload('reconcile'))).value.periods[0].datasetId, null);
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
    const read = (url: string, headers = xsrf) => fetch(url, { headers });
    const write = (url: string, body: object, headers = xsrf) => fetch(url, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ reviewed: true, ...body }),
    });
    const evidencePage = (kind: string, period = first.id) => `${origin}/api/ui/accounting/periods/${period}/evidence/${kind}`;
    assert.equal((await read(evidencePage('books'))).status, 403);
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
    const linked = await ok(await read(evidencePage('period-references')));
    assert.equal(linked.items[0].relation, 'SUBSEQUENT');
    assert.equal(linked.items[0].periodCode, '2026');
    assert.equal((await ok(await read(evidencePage('period-references', linked.items[0].id)))).items[0].relation, 'PRIOR');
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
    assert.equal((await reviewChart()).canPublish, false);
    const reviewPower = await chartGrant(reviewerId, 'FIELDWORK_FINALIZE');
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
    const dims = books + '/dimensions';
    const dimension = { dimensionType: 'BRANCH', code: 'QA', name: 'Qatar' };
    assert.equal((await write(dims, { dimensions: [dimension] })).status, 204);
    assert.equal((await write(dims, { dimensions: [{ ...dimension, code: 'qa' }] })).status, 400);
    assert.equal((await ok(await read(dims)))[0].status, 'ACTIVE');
    await db.roleGrant.update({ where: { id: reviewPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    // A separate listener keeps the test within the production per-IP upload limit.
    const glServer = await listen();
    try {
      const root = `${glServer.origin}/api/ui/engagements/${engagementId}/general-ledger`;
      const glCsv = [
        'PeriodCode,Entity,Currency,JournalId,LineId,DocumentNumber,PostingDate,SourceSystem,SourceUser,AccountCode,Debit,Credit,OriginalCurrency,OriginalAmount,FunctionalAmount,Branch,IntercompanyCounterparty,IsManual',
        '2025,HQ,QAR,J-2,B,D-1,2025-05-01,ERP,Staff,001,0,99999999999999.999999,QAR,-99999999999999.999999,-99999999999999.999999,QA,,true',
        '2025,HQ,QAR,J-2,A,D-1,2025-05-01,ERP,Staff,001,99999999999999.999999,0,QAR,99999999999999.999999,99999999999999.999999,QA,IC,true',
        '2025,HQ,QAR,J-1,D,D-2,2025-01-01,ERP,Staff,001,0,0.000001,QAR,-0.000001,-0.000001,QA,,false',
        '2025,HQ,QAR,J-1,C,D-2,2025-01-01,ERP,Staff,001,0.000001,0,USD,0.000003,0.000001,QA,,false',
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
      const before = (await ok(await send('preview'))).value;
      assert.equal(before.sample[0].lineId, 'B');
      assert.equal(before.debit, '100000000000000.000000');
      assert.equal(before.canImport, true);
      assert.equal((await write(dims, { dimensions: [{ ...dimension, code: 'UAE' }] })).status, 204);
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
        .map((line, i) => line + (i ? ',Local' : ',BookCode')).join('\n');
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
      } finally { await separate.application.close(); }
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
    assert.deepEqual((await ok(await upload('import', csv, review))).value, observed);
    const ledgerBatch = await db.clientLedgerBatch.findFirstOrThrow({ where: { engagementId, bookId: null } });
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
    const race = await Promise.all([accept(refreshed.revision), accept(refreshed.revision)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
    const accepted = (await ok(race.find(r => r.status === 200)!)).value;
    const retained = await ok(await readReview());
    assert.equal(retained.canAccept, false);
    assert.equal(retained.receipt.id, accepted);
    assert.equal(retained.receipt.acceptedByUserId, reviewerId);
    assert.equal(retained.receipt.evidenceReference, 'Reviewer workpaper 410');
    assert.equal(retained.selected.decisionId, accepted);
    assert.equal(retained.selected.inputGeneration, eligible.inputGeneration + 1);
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
    assert.equal(glReview.inputGeneration, initialGL.inputGeneration + 1);
    assert.equal(glReview.selected, null);
    assert.notEqual(glReview.revision, glReview2.revision);
    assert.equal((await approveGL(glReview.revision, otherReviewer)).status, 409);
    const results = await Promise.all([approveGL(glReview.revision), approveGL(glReview2.revision, otherReviewer)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
    const decisionId = (await ok(results.find(r => r.status === 200)!)).value;
    const glAccepted = await inspectGL();
    assert.equal(glAccepted.receipt.id, decisionId);
    assert.equal(glAccepted.receipt.evidenceReference, 'Independent GL workpaper 420');
    assert.equal(glAccepted.receipt.acceptedByUserId, results[0]?.status === 200 ? reviewerId : secondReviewer);
    assert.equal(glAccepted.selected.inputGeneration, glReview.inputGeneration + 1);
    assert.equal(glAccepted.canAccept, false);
    assert.equal(glAccepted.selected.importBatchId, ledgerBatch.id);
    assert.equal(glAccepted.selected.trialBalanceDatasetId, null);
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
    if (process.env['RUN_INTAKE_BROWSER'] === '1') {
      await ok(await create('2027'));
      // Give the browser scenario its own upload budget without changing production rate limits.
      const browser = await listen();
      try {
        // Keep the event loop free to serve the same Nest application to the pinned Playwright CLI.
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.mjs', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
            env: { ...process.env, INTAKE_FIXTURE_ORIGIN: browser.origin, INTAKE_FIXTURE_ID: engagementId, INTAKE_ACCEPTED_GL: ledgerBatch.id }, stdio: 'inherit',
          });
          child.once('error', reject);
          child.once('exit', code => code === 0 ? done() : reject(new Error('Intake browser verification failed')));
        });
      } finally { await browser.application.close(); }
      assert.equal(await db.periodDataset.count(), 4);
      assert.equal(await validatePendingPeriods(), 1);
    }
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'FIELDWORK_WRITE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await upload('import', csv, review)).status, 403);
    assert.equal((await create('2028')).status, 403);
    assert.equal(await db.roleGrant.count({ where: { id: wide.id, revokedAt: null } }), 0);
    assert.equal((await source()).status, 200);
    // Keep an unrelated capability so the staff session remains live while dataset access is revoked.
    const unrelated = await db.roleGrant.create({ data: { ...grant, engagementId, capability: 'REVIEW_RAISE' } });
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'ENGAGEMENT_READ' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await source()).status, 403);
    assert.equal((await download()).status, 403);
    await db.roleGrant.update({ where: { id: unrelated.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await source()).status, 401);
    assert.equal((await download()).status, 401);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

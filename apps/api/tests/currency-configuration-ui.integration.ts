import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('currency configuration binds exact observations to firm authority and independent reviewed approval', async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_currency').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-pricing-policy-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, PERIOD_UI_CONTROLLERS,
      createStaffSession, staffXsrfToken } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();
    const { catalogueDecoder, decodeSet, policyDecoder } = await import('../../ui/src/app/features/accounting/currency-configuration-contracts.js');
    const firmId = randomUUID(), other = randomUUID(), clientId = randomUUID();
    await db.firm.createMany({ data: [firmId, other].map(id => ({ id, name: 'Currency fixture' })) });
    await db.client.create({ data: { id: clientId, firmId, name: 'Restricted client' } });
    class TestModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, ...PERIOD_UI_CONTROLLERS], providers: [StaffSessionGuard] })(TestModule);
    app = await NestFactory.create<NestFastifyApplication>(TestModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    await app.listen(0, '127.0.0.1');
    const origin = await app.getUrl();
    async function member(role: string, firm = firmId, restricted = false, id: string = randomUUID()) {
      await db.user.create({ data: { id, email: id + '@example.test', role } });
      const grant = { userId: id, firmId: firm, grantedBy: id, reason: 'Currency tests' };
      await db.roleGrant.create({ data: { ...grant, capability: 'ENGAGEMENT_READ' } });
      const permission = await db.roleGrant.create({ data: { ...grant, capability: 'CURRENCY_CONFIGURE',
        clientId: restricted ? clientId : null } });
      const { sessionToken } = await createStaffSession(id);
      const xsrf = staffXsrfToken(sessionToken);
      const request = (path: string, body?: object, valid = true) => fetch(origin + '/api/ui/accounting/currency-configuration' + path, {
        method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
        headers: { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + xsrf,
          ...(body && { 'content-type': 'application/json', 'x-xsrf-token': valid ? xsrf : 'wrong' }) },
      });
      const ok = async (path: string, body?: object) => {
        const response = await request(path, body);
        assert.equal(response.status, 200, path + ' ' + await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
      };
      const reviewCurrency = (datasetId: string, query = 'presentation=QAR') => fetch(
        origin + '/api/ui/datasets/' + datasetId + '/currency-review?' + query,
        { headers: { cookie: 'auditsphere_session=' + sessionToken } });
      return { id, request, ok, permission, reviewCurrency, catalogue: async () => catalogueDecoder(await ok(''), 'catalogue'),
        set: async (path: string) => decodeSet(await ok(path)), policy: async (path: string) => policyDecoder(await ok(path), 'policy') };
    }
    const maker = await member('REVIEWER'), checker = await member('APPROVER', firmId, false, fixtureUser);
    const contributor = await member('REVIEWER'), foreign = await member('REVIEWER', other);
    for (const denied of [await member('REVIEWER', firmId, true), await member('ADMIN'), await member('PREPARER')])
      assert.equal((await denied.request('')).status, 403);
    const revision = (await maker.catalogue()).revision;
    const set = { code: 'SYN-RATES', source: 'Synthetic bank observation', version: 1, effectiveFrom: '2026-01-01',
      effectiveTo: '2026-12-31', revision, reviewed: true };
    assert.equal((await maker.request('/sets', set, false)).status, 403);
    assert.equal((await maker.request('/sets', { ...set, reviewed: false })).status, 409);
    assert.equal((await maker.request('/sets', { ...set, effectiveTo: '2026-02-29' })).status, 400);
    assert.equal((await maker.request('/sets', { ...set, effectiveTo: '2025-12-31' })).status, 400);
    const attempts = await Promise.all([maker.request('/sets', set), maker.request('/sets', set)]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
    const id = (await attempts.find(r => r.ok)!.json()).value;
    const path = '/sets/' + id;
    assert.equal((await foreign.request(path)).status, 403);
    assert.equal((await foreign.catalogue()).rateSets.length, 0);
    assert.equal((await checker.request('/policies/' + id)).status, 403);
    const initial = await maker.set(path);
    const rate = { fromCurrency: 'USD', toCurrency: 'QAR', date: '2026-12-31', purpose: 'CLOSING', direction: 'DIRECT',
      rate: '3.700001', revision: initial.revision, reviewed: true };
    const approve = (v: { revision: string }) => ({ revision: v.revision, reviewed: true });
    assert.equal((await checker.request(path + '/approve', approve(await checker.set(path)))).status, 400);
    for (const bad of ['0', '-1', '1e3', '3.1234567', '1234567890123', '3,70', 3.7])
      assert.equal((await maker.request(path + '/rates', { ...rate, rate: bad })).status, 400);
    for (const patch of [{ direction: 'INVERSE' }, { date: '2027-01-01' }, { toCurrency: 'USD' }, { purpose: 'SPOT' }])
      assert.equal((await maker.request(path + '/rates', { ...rate, ...patch })).status, 400);
    assert.equal((await foreign.request(path + '/rates', rate)).status, 403);
    assert.equal((await contributor.request(path + '/rates', rate)).status, 409);
    await contributor.ok(path + '/rates', { ...rate, revision: (await contributor.set(path)).revision });
    const transaction = { ...rate, rate: '3.680000', purpose: 'TRANSACTION' };
    await contributor.ok(path + '/rates', { ...transaction, ...approve(await contributor.set(path)) });
    const populated = await maker.set(path);
    assert.deepEqual(populated.rates.map(r => [r.rateType, r.rate]), [['CLOSING', '3.700001'], ['TRANSACTION', '3.680000']]);
    assert.equal((await maker.request(path + '/rates', { ...transaction, ...approve(populated) })).status, 409);
    assert.equal(populated.rates[0]?.rate, '3.700001');
    assert.equal((await maker.request(path + '/rates', { ...rate, revision: populated.revision })).status, 409);
    assert.equal((await maker.request(path + '/approve', approve(initial))).status, 409);
    for (const person of [maker, contributor]) {
      const view = await person.set(path);
      assert.equal(view.canApprove, false);
      assert.equal((await person.request(path + '/approve', approve(view))).status, 400);
    }
    await assert.rejects(db.currencyApproval.create({ data: { configurationId: id, approvedByUserId: contributor.id, revision } }),
      /Independent currency approval/);
    const checked = await checker.set(path);
    assert.equal(checked.canApprove, true);
    await checker.ok(path + '/approve', approve(checked));
    const approved = await maker.set(path);
    assert.equal(approved.set.approvedByUserId, checker.id);
    assert.equal(approved.canWrite, false);
    assert.equal((await maker.request(path + '/rates', { ...rate, purpose: 'AVERAGE', revision: approved.revision })).status, 400);
    await assert.rejects(db.currencyObservation.create({ data: { configurationId: id, createdByUserId: maker.id, rate: '4',
      rateDate: new Date(rate.date), rateType: 'AVERAGE', fromCurrency: 'USD', toCurrency: 'QAR' } }), /open draft/);
    const policy = { code: 'SYN-POLICY', functionalCurrency: 'USD', presentationCurrency: 'QAR', closingRule: 'CLOSING',
      averageRule: 'AVERAGE', historicalRule: 'HISTORICAL', ...approve(await maker.catalogue()) };
    const policyPath = '/policies/' + (await maker.ok('/policies', policy)).value;
    assert.equal((await maker.request(policyPath + '/approve', approve(await maker.policy(policyPath)))).status, 400);
    await checker.ok(policyPath + '/approve', approve(await checker.policy(policyPath)));
    assert.equal((await maker.policy(policyPath)).policy.status, 'APPROVED');
    assert.equal(await db.securityEvent.count({ where: { action: { startsWith: 'CURRENCY_' } } }), 6);
    assert.equal(await db.securityEvent.count({ where: { action: 'CURRENCY_RATE_ADDED' } }), 2);
    // The client comparison reads sealed sources and independently approved rates, not draft rows.
    const priorFile = await db.engagement.create({ data: { firmId, clientId, name: 'Prior assignment' } });
    const currentFile = await db.engagement.create({ data: { firmId, clientId, name: 'Current assignment' } });
    const dataset = (file: string, year: string, sourceCurrency: string, amount: string, priorPeriodId?: string) =>
      db.$transaction(async tx => {
        const scope = { firmId, clientId, engagementId: file };
        const period = await tx.clientReportingPeriod.create({ data: {
          firmId, clientId, periodCode: year, startDate: new Date(year + '-01-01'), endDate: new Date(year + '-12-31'),
          currency: sourceCurrency, basis: 'Accrual', createdByUserId: maker.id, createdAt: new Date(), priorPeriodId,
        } });
        const op = await tx.backgroundOperation.create({ data: { ...scope, id: randomUUID(), type: 'ValidateTrialBalance.v1' } });
        const id = randomUUID(), digest = randomBytes(32).toString('hex');
        const canonicalCsv = `AccountCode,Amount,Currency
001,${amount},${sourceCurrency}
002,-${amount},${sourceCurrency}`;
        const raw = createHash('sha256').update(canonicalCsv).digest('hex');
        await tx.periodDataset.create({ data: {
          ...scope, id, periodId: period.id, operationId: op.id, sourceFileSha256: raw, rawFileSha256Hex: raw,
          normalizedDatasetDigest: digest, digestVersion: 'tb-csv-normalized.v3', sourceLayout: 'SIGNED_NET', importProfileVersion: 'tb-signed-net.v1',
          reviewRevision: digest, periodRevision: digest, canonicalCsv, formulaEvidence: [], currency: sourceCurrency,
          rowCount: 2, importedAt: new Date(), importedByUserId: maker.id,
        } });
        await tx.periodDatasetRow.createMany({ data: [
          { datasetId: id, sourceLine: 2, entity: 'HQ', accountCode: '001', accountName: 'Cash', amount, currency: sourceCurrency },
          { datasetId: id, sourceLine: 3, entity: 'HQ', accountCode: '002', accountName: 'Equity', amount: '-' + amount, currency: sourceCurrency },
        ] });
        await tx.periodDataset.update({ where: { id }, data: { importState: 'SEALED' } });
        return { id, periodId: period.id };
      });
    const prior = await dataset(priorFile.id, '2026', 'USD', '2');
    const newer = await dataset(currentFile.id, '2027', 'QAR', '10.005', prior.periodId);
    const assignment = (engagementId: string) => db.membership.create({ data: {
      firmId, clientId, engagementId, userId: maker.id, role: 'REVIEWER',
    } });
    const reviewedCurrency = async (id: string, query?: string) => {
      const response = await maker.reviewCurrency(id, query);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    assert.equal((await maker.reviewCurrency(newer.id)).status, 403, 'firm grant alone cannot read a dataset without an assignment');
    await assignment(currentFile.id);
    assert.equal((await foreign.reviewCurrency(newer.id)).status, 403);
    assert.equal((await maker.reviewCurrency(prior.id)).status, 403);
    assert.equal((await maker.reviewCurrency(newer.id, 'presentation=QAR&percent=-1')).status, 400);
    const currentOnly = await reviewedCurrency(newer.id);
    assert.equal(currentOnly.priorDatasetId, null);
    assert.deepEqual(currentOnly.lines.map((line: { translatedAmount: string }) => line.translatedAmount), ['10.00', '-10.00']);
    assert.equal(currentOnly.currentRate.rateType, 'IDENTITY');
    await assignment(priorFile.id);
    const comparison = await reviewedCurrency(newer.id);
    assert.equal(comparison.priorDatasetId, prior.id);
    assert.deepEqual([comparison.priorRate.rateSetId, comparison.priorRate.rate, comparison.lines[0].priorTranslatedAmount,
      comparison.lines[0].variance, comparison.lines[0].variancePercent, comparison.lines[0].highlighted],
      [id, '3.700001', '7.40', '2.60', '35.1', true]);
    assert.match(comparison.revision, /^[a-f0-9]{64}$/);
    assert.notEqual(comparison.revision, currentOnly.revision);
    assert.equal((await maker.reviewCurrency(newer.id, 'presentation=USD')).status, 400, 'no reverse or prior-date rate substitution');
    if (process.env['RUN_CURRENCY_BROWSER'] === '1') {
      const created = await maker.ok('/sets', { ...set, code: 'CHECK-FX', ...approve(await maker.catalogue()) });
      const checkPath = '/sets/' + created.value;
      await maker.ok(checkPath + '/rates', { ...rate, ...approve(await maker.set(checkPath)) });
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/visual.config.ts', '--grep', 'Compare reviewed currency configuration', '--output', 'dist/parity-currency'],
          { env: { ...process.env, CURRENCY_FIXTURE_ORIGIN: origin }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Currency browser verification failed')));
      });
      assert.equal((await maker.set(checkPath)).set.approvedByUserId, checker.id);
      const browserSet = (await maker.catalogue()).rateSets.find(r => r.code === 'BROWSER-FX');
      assert.ok(browserSet);
      const saved = await maker.set('/sets/' + browserSet.id);
      assert.equal(saved.rates[0]?.rate, '0.000001');
      assert.equal(saved.rates[1]?.rateType, 'TRANSACTION');
      assert.equal(saved.rates[1]?.rate, '0.260000');
      assert.equal(saved.set.status, 'DRAFT');
    }
    await db.roleGrant.update({ where: { id: contributor.permission.id }, data: { revokedAt: new Date(), revokedBy: checker.id } });
    assert.equal((await contributor.request(path)).status, 403);
    await db.user.update({ where: { id: maker.id }, data: { active: false } });
    assert.equal((await maker.request('')).status, 401);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
}, 180_000);

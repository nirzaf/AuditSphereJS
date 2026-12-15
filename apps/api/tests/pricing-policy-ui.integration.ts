import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('firm pricing policy versions need a distinct rule administrator to approve them', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_pricing_policy').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-pricing-policy-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), partner = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Pricing firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: partner, email: 'second@example.test', displayName: 'Sam Second', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });

    app = await NestFactory.create((() => {
      class PricingModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(PricingModule);
      return PricingModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body?: unknown, xsrf = true) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const failure = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status, await response.clone().text());
      // The source's settings endpoints answer refusals with the code alone.
      assert.deepEqual(await response.json(), { code });
    };
    const grant = (capability: string, clientId: string | null = null) =>
      db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, clientId, grantedBy: fixtureUser, reason: 'pricing' } });
    const policy = (overrides: Record<string, unknown> = {}) => ({
      currency: 'qar', minimumFee: '5000.005', maximumFee: '250000', maxDiscount: '12.5', validityDays: '30', reviewed: true, ...overrides,
    });
    const save = async (body: Record<string, unknown>) => {
      const response = await post('commercial-settings/pricing-policy', body);
      assert.equal(response.status, 200, await response.clone().text());
      const value = await response.json();
      assert.match(value.id, /^[0-9a-f-]{36}$/);
      return value.id as string;
    };
    const list = async () => {
      const response = await get('commercial-settings/pricing-policy');
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };

    // Reading and administering need a firm-wide commercial grant; a client grant is not enough.
    await failure(await get('commercial-settings/pricing-policy'), 403, 'scope.denied');
    const client = (await db.client.create({ data: { firmId, name: 'Doha Marine WLL' } })).id;
    await grant('COMMERCIAL_MANAGE', client);
    await failure(await get('commercial-settings/pricing-policy'), 403, 'scope.denied');
    await failure(await post('commercial-settings/pricing-policy', policy()), 403, 'scope.denied');
    await grant('COMMERCIAL_MANAGE');
    assert.deepEqual(await list(), []);

    // The endpoint's own shape checks come before authority and the service's rules.
    for (const body of [
      policy({ reviewed: false }), policy({ reviewed: undefined }), policy({ currency: 'QA' }), policy({ currency: 'QATR' }),
      policy({ validityDays: 30 }), policy({ validityDays: '-1' }), policy({ validityDays: ' 30' }), policy({ validityDays: '99999999999' }),
      policy({ minimumFee: '-1' }), policy({ minimumFee: '1e3' }), policy({ maximumFee: '1,000' }), policy({ maxDiscount: '1.2.3' }),
      policy({ maxDiscount: ' 5' }), policy({ minimumFee: 5 }), policy({ expectedRevision: '1' }), policy({ expectedRevision: 1.5 }), [],
    ]) await failure(await post('commercial-settings/pricing-policy', body), 400, 'request.invalid');
    for (const body of [
      policy({ currency: 'Q1R' }), policy({ currency: ' QA' }), policy({ minimumFee: '10', maximumFee: '9.999' }),
      policy({ maxDiscount: '100' }), policy({ maxDiscount: '99.99999' }), policy({ validityDays: '0' }), policy({ validityDays: '366' }),
      policy({ maximumFee: '99999999999999999' }),
    ]) await failure(await post('commercial-settings/pricing-policy', body), 400, 'pricing-policy.invalid');

    // A draft is versioned per currency with fees rounded half-to-even to cents; an unchanged draft repeats.
    const first = await save(policy());
    assert.equal(await save(policy({ minimumFee: '5000.00', maxDiscount: '12.5000', expectedRevision: 1 })), first);
    const row = await db.firmPricingPolicy.findUniqueOrThrow({ where: { id: first } });
    assert.deepEqual([row.version, row.currency, row.minimumFee?.toFixed(2), row.maximumFee?.toFixed(2), row.maxDiscountPercent?.toFixed(4), row.validityDays, row.status, row.createdByUserId],
      [1n, 'QAR', '5000.00', '250000.00', '12.5000', 30, 'DRAFT', fixtureUser]);
    await failure(await post('commercial-settings/pricing-policy', policy({ expectedRevision: 0 })), 400, 'revision.stale');
    const second = await save(policy({ minimumFee: '', maximumFee: null, maxDiscount: '0', validityDays: '045', expectedRevision: 1 }));
    assert.notEqual(second, first);
    const usd = await save(policy({ currency: 'usd', minimumFee: '0.015', maxDiscount: undefined }));
    let items = await list();
    assert.deepEqual(items.map((p: Record<string, unknown>) => [p.currency, p.version, p.minimumFee, p.maximumFee, p.maxDiscountPercent, p.validityDays, p.status, p.current, p.canSubmit, p.canApprove, p.approvedAt]), [
      ['QAR', '2', null, null, '0', '45', 'DRAFT', false, true, false, null],
      ['QAR', '1', '5000', '250000', '12.5', '30', 'DRAFT', false, true, false, null],
      ['USD', '1', '0.02', '250000', null, '30', 'DRAFT', false, true, false, null],
    ]);
    assert.equal(typeof items[0].createdAt, 'string');

    // Submitting is repeat-safe; the author cannot approve their own policy.
    const submit = (id: string, xsrf = true) => post(`commercial-settings/pricing-policy/${id}/submit`, undefined, xsrf);
    const approve = (id: string, body: unknown) => post(`commercial-settings/pricing-policy/${id}/approve`, body);
    for (let i = 0; i < 2; i++) assert.equal((await submit(second)).status, 204);
    await failure(await submit(randomUUID()), 403, 'scope.denied');
    assert.equal((await submit('not-a-guid')).status, 404);
    await failure(await approve(second, { reason: 'Reviewed pricing basis.', reviewed: true }), 400, 'protected-state.denied');
    await failure(await approve(first, { reason: 'Reviewed pricing basis.', reviewed: true }), 400, 'protected-state.denied');
    for (const body of [{ reason: 'Reviewed pricing basis.' }, { reason: '   ', reviewed: true }, { reason: 'x'.repeat(1001), reviewed: true }, null])
      await failure(await approve(second, body), 400, 'request.invalid');
    await failure(await approve(second, { reason: ' ok  ', reviewed: true }), 400, 'pricing-policy.invalid');
    // A new draft for the currency cannot be saved over a submitted one with a stale revision.
    await failure(await post('commercial-settings/pricing-policy', policy({ expectedRevision: 1 })), 400, 'revision.stale');

    // A distinct rule administrator approves a policy someone else authored; the reason is kept.
    const authored = randomUUID();
    await db.firmPricingPolicy.create({ data: { id: authored, firmId, version: 2n, currency: 'USD', maximumFee: '1000', validityDays: 14, status: 'PENDING_APPROVAL', createdByUserId: partner, createdAt: new Date() } });
    items = await list();
    assert.deepEqual(items.filter((p: Record<string, unknown>) => p.currency === 'USD').map((p: Record<string, unknown>) => [p.version, p.status, p.canSubmit, p.canApprove]),
      [['2', 'PENDING_APPROVAL', false, true], ['1', 'DRAFT', true, false]]);
    for (let i = 0; i < 2; i++) assert.equal((await approve(authored, { reason: '  Agreed at the pricing committee.  ', reviewed: true })).status, 204);
    const approved = await db.firmPricingPolicy.findUniqueOrThrow({ where: { id: authored } });
    assert.deepEqual([approved.status, approved.approvedByUserId, approved.approvalReason], ['APPROVED', fixtureUser, 'Agreed at the pricing committee.']);
    assert.equal((await submit(authored)).status, 204);
    items = await list();
    const current = items.find((p: Record<string, unknown>) => p.id === authored);
    assert.deepEqual([current.current, current.canApprove, current.maximumFee, current.validityDays, typeof current.approvedAt], [true, false, '1000', '14', 'string']);
    assert.equal(items.find((p: Record<string, unknown>) => p.id === usd).current, false);

    // The database keeps approved terms final, approvals independent and versions retained.
    await assert.rejects(db.firmPricingPolicy.update({ where: { id: authored }, data: { maximumFee: '2000' } }));
    await assert.rejects(db.firmPricingPolicy.update({ where: { id: authored }, data: { status: 'DRAFT' } }));
    await assert.rejects(db.firmPricingPolicy.update({ where: { id: second }, data: { status: 'APPROVED', approvedByUserId: fixtureUser, approvedAt: new Date(), approvalReason: 'Self approval.' } }));
    await assert.rejects(db.firmPricingPolicy.update({ where: { id: second }, data: { status: 'DRAFT' } }));
    await assert.rejects(db.firmPricingPolicy.delete({ where: { id: first } }));

    // Writes need the anti-forgery token, and losing firm-wide authority closes the page.
    await failure(await submit(first, false), 403, 'csrf.invalid');
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', clientId: null }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get('commercial-settings/pricing-policy'), 403, 'scope.denied');
    await failure(await approve(authored, { reason: 'Reviewed pricing basis.', reviewed: true }), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

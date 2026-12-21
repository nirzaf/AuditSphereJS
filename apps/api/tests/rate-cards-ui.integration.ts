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

test('charge-out rate versions need a different firm-wide approver', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_rate_cards').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-rate-cards-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, PortfolioUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), partner = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Rate firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: partner, email: 'second@example.test', displayName: 'Sam Second', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });

    app = await NestFactory.create((() => {
      class RateModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, PortfolioUiController], providers: [StaffSessionGuard] })(RateModule);
      return RateModule;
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
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const value = await response.json();
      assert.equal(value.code, code);
      if (message !== undefined) assert.equal(value.message, message);
    };
    const grant = (capability: string, clientId: string | null = null) =>
      db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, clientId, grantedBy: fixtureUser, reason: 'rates' } });
    const rate = (overrides: Record<string, unknown> = {}) => ({ role: ' Audit Senior ', activity: 'Fieldwork', currency: 'qar', ratePerHour: '450.5', expectedVersion: null, ...overrides });
    const save = async (body: Record<string, unknown>) => {
      const response = await post('practice/rate-cards', body);
      assert.equal(response.status, 200, await response.clone().text());
      const value = await response.json();
      assert.match(value.value, /^[0-9a-f-]{36}$/);
      return value.value as string;
    };
    const workspace = async () => {
      const response = await get('practice/rate-cards');
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };

    // Rate governance needs a firm-wide commercial grant; a client grant or a practice grant is not enough.
    await failure(await get('practice/rate-cards'), 403, 'scope.denied', 'Access denied.');
    const client = (await db.client.create({ data: { firmId, name: 'Doha Marine WLL' } })).id;
    await grant('COMMERCIAL_MANAGE', client);
    await failure(await get('practice/rate-cards'), 403, 'scope.denied');
    await failure(await post('practice/rate-cards', rate()), 403, 'scope.denied');
    await failure(await post('practice/rate-cards/ste-baseline'), 403, 'scope.denied');
    await grant('COMMERCIAL_MANAGE');
    const empty = await workspace();
    assert.deepEqual(empty.slots, []);
    assert.equal(empty.canRevise, true);
    assert.deepEqual(empty.steBaseline.map((l: { role: string; ratePerHour: string; state: string }) => [l.role, l.ratePerHour, l.state]), [
      ['Engagement Partner', '1000', 'MISSING'], ['Audit Manager', '750', 'MISSING'], ['Audit Supervisor', '500', 'MISSING'], ['Audit Associate', '200', 'MISSING'],
    ]);

    // Parsing failures answer request.invalid; the rate rules answer time.invalid.
    for (const body of [rate({ ratePerHour: 'abc' }), rate({ ratePerHour: '1e3' }), rate({ ratePerHour: ' 5' }), rate({ ratePerHour: '1,000' }),
      rate({ ratePerHour: 450 }), rate({ ratePerHour: undefined })])
      await failure(await post('practice/rate-cards', body), 400, 'request.invalid', 'Enter the hourly rate as a number.');
    await failure(await post('practice/rate-cards', rate({ expectedVersion: '1' })), 400, 'request.invalid');
    await failure(await post('practice/rate-cards', rate({ role: 5 })), 400, 'request.invalid');
    for (const [body, message] of [
      [rate({ role: '  ' }), 'Rate role is required.'], [rate({ role: null }), 'Rate role is required.'],
      [rate({ activity: '' }), 'Rate activity is required.'], [rate({ currency: 'QA' }), 'Currency must be a three-letter code.'],
      [rate({ currency: 'Q4R' }), 'Currency must be a three-letter code.'], [rate({ currency: null }), 'Currency must be a three-letter code.'],
      [rate({ ratePerHour: '-1' }), 'Hourly rate must be non-negative and have at most 6 decimals.'],
      [rate({ ratePerHour: '1.0000001' }), 'Hourly rate must be non-negative and have at most 6 decimals.'],
      [rate({ ratePerHour: '10000000000000' }), 'Hourly rate is too large.'],
    ] as const) await failure(await post('practice/rate-cards', body), 400, 'time.invalid', message);

    // A draft version, trimmed and upper-cased; exact trailing zeros beyond six decimals are the same value.
    const first = await save(rate({ ratePerHour: '450.5000000' }));
    let view = await workspace();
    assert.equal(view.slots.length, 1);
    assert.deepEqual({ ...view.slots[0], draft: { ...view.slots[0].draft, createdAt: 'x' } }, {
      role: 'Audit Senior', activity: 'Fieldwork', currency: 'QAR', approved: null,
      draft: { id: first, version: 1, ratePerHour: '450.500000', status: 'DRAFT', preparedByUserId: fixtureUser, approvedByUserId: null, approvedAt: null, createdAt: 'x', canApprove: false },
    });
    // The expected version guards against a concurrent revision.
    await failure(await post('practice/rate-cards', rate({ expectedVersion: 0 })), 409, 'revision.stale', 'The rate card changed; reload the current version.');
    const second = await save(rate({ ratePerHour: '+475', expectedVersion: 1 }));
    // Preparers cannot approve their own version.
    await failure(await post(`practice/rate-cards/${second}/approve`), 400, 'protected-state.denied', 'Rate card preparers cannot approve their own version.');
    await failure(await post(`practice/rate-cards/${randomUUID()}/approve`), 403, 'scope.denied');
    assert.equal((await post('practice/rate-cards/not-a-guid/approve')).status, 404);
    assert.equal((await post(`practice/rate-cards/${second}/approve`, undefined, false)).status, 403);

    // A version authored by another approver is approved here and supersedes the slot's approved rate.
    const older = randomUUID(), other = randomUUID();
    await db.rateCardVersion.create({ data: { id: older, firmId, version: 3n, role: 'Audit Senior', activity: 'Fieldwork', currency: 'QAR', ratePerHour: '480', status: 'DRAFT', createdByUserId: partner, createdAt: new Date() } });
    await db.rateCardVersion.create({ data: { id: other, firmId, version: 4n, role: 'Audit Senior', activity: 'Fieldwork', currency: 'QAR', ratePerHour: '490', status: 'DRAFT', createdByUserId: partner, createdAt: new Date() } });
    view = await workspace();
    assert.equal(view.slots[0].draft.id, other);
    assert.equal(view.slots[0].draft.canApprove, true);
    for (let i = 0; i < 2; i++) {
      const response = await post(`practice/rate-cards/${older}/approve`);
      assert.equal(response.status, 200, await response.clone().text());
      assert.deepEqual(await response.json(), { value: true });
    }
    assert.equal((await post(`practice/rate-cards/${other}/approve`)).status, 200);
    const cards = await db.rateCardVersion.findMany({ where: { firmId }, orderBy: { version: 'asc' } });
    assert.deepEqual(cards.map(c => [Number(c.version), c.status, c.approvedByUserId]), [
      [1, 'DRAFT', null], [2, 'DRAFT', null], [3, 'SUPERSEDED', fixtureUser], [4, 'APPROVED', fixtureUser],
    ]);
    view = await workspace();
    assert.equal(view.slots[0].approved.id, other);
    assert.equal(view.slots[0].approved.ratePerHour, '490.000000');
    assert.equal(view.slots[0].draft.id, second);
    await failure(await post(`practice/rate-cards/${older}/approve`), 400, 'protected-state.denied', 'Only a draft rate card can be approved.');

    // Preserve an already-approved baseline card, and create each missing draft once even if setup is retried concurrently.
    const approvedBaseline = randomUUID();
    await db.rateCardVersion.create({ data: { id: approvedBaseline, firmId, version: 1n, role: 'Engagement Partner', activity: 'General',
      currency: 'QAR', ratePerHour: '1000', status: 'DRAFT', createdByUserId: partner, createdAt: new Date() } });
    assert.equal((await post(`practice/rate-cards/${approvedBaseline}/approve`)).status, 200);
    const attempts = await Promise.all([post('practice/rate-cards/ste-baseline'), post('practice/rate-cards/ste-baseline')]);
    const results: string[][] = [];
    for (const attempt of attempts) {
      assert.equal(attempt.status, 200, await attempt.clone().text());
      results.push((await attempt.json()).value as string[]);
    }
    assert.deepEqual(results.map(x => x.length).sort((a, b) => a - b), [0, 3]);
    const ids = results.flat();
    const again = await post('practice/rate-cards/ste-baseline');
    assert.deepEqual(await again.json(), { value: [] });
    view = await workspace();
    assert.deepEqual(view.steBaseline.map((l: { state: string; cardId: string }) => [l.state, l.cardId]),
      [['APPROVED', approvedBaseline], ...ids.map(id => ['DRAFT', id])]);
    assert.equal(view.slots.length, 5);
    const baselineRows = await db.rateCardVersion.findMany({ where: { firmId, activity: 'General', currency: 'QAR' }, orderBy: { role: 'asc' } });
    assert.deepEqual(baselineRows.map(c => [c.role, c.ratePerHour.toFixed(6), c.version, c.status]), [
      ['Audit Associate', '200.000000', 1n, 'DRAFT'], ['Audit Manager', '750.000000', 1n, 'DRAFT'],
      ['Audit Supervisor', '500.000000', 1n, 'DRAFT'], ['Engagement Partner', '1000.000000', 1n, 'APPROVED'],
    ]);
    await failure(await post(`practice/rate-cards/${ids[0]}/approve`), 400, 'protected-state.denied', 'Rate card preparers cannot approve their own version.');

    // The database keeps versions, their rates and the independence of approval.
    await assert.rejects(db.rateCardVersion.delete({ where: { id: first } }));
    await assert.rejects(db.rateCardVersion.update({ where: { id: first }, data: { ratePerHour: '1' } }));
    await assert.rejects(db.rateCardVersion.update({ where: { id: first }, data: { status: 'APPROVED', approvedByUserId: fixtureUser, approvedAt: new Date() } }));
    await assert.rejects(db.rateCardVersion.update({ where: { id: other }, data: { status: 'DRAFT', approvedByUserId: null, approvedAt: null } }));

    // The source projects current versions even when later version numbers occur only in retained history.
    // A slot with no active version still exists; currency and the exactly priced STE baseline are independent.
    const date = new Date('2026-12-05T09:00:00.123Z');
    const historic = (version: bigint) => ({ id: randomUUID(), firmId, version, role: 'Audit Senior', activity: 'Fieldwork',
      currency: 'QAR', ratePerHour: '480', status: 'SUPERSEDED', createdByUserId: partner, createdAt: date, approvedByUserId: fixtureUser, approvedAt: date });
    const retired = { ...historic(1n), role: 'Retired Role' };
    const usd = { ...historic(1n), currency: 'USD', ratePerHour: '275.125', status: 'APPROVED' };
    const draftVariant = { ...historic(2n), role: 'Engagement Partner', activity: 'General', ratePerHour: '1000', status: 'DRAFT',
      approvedByUserId: null, approvedAt: null };
    const competingDraft = { ...draftVariant, id: randomUUID(), version: 3n, ratePerHour: '1050' };
    const latestManagerBaseline = { ...draftVariant, id: randomUUID(), role: 'Audit Manager', ratePerHour: '750' };
    assert.equal((await db.rateCardVersion.createMany({ data: [retired, usd, draftVariant, competingDraft, latestManagerBaseline,
      ...Array.from({ length: 2500 }, (_, i) => historic(BigInt(i + 100)))] })).count, 2505);
    assert.equal(await db.rateCardVersion.count({ where: { firmId } }), 2513);
    const retained = await workspace();
    assert.equal(retained.slots.length, 7);
    const senior = retained.slots.filter((slot: { role: string }) => slot.role === 'Audit Senior');
    assert.deepEqual(senior.map((slot: { currency: string; approved: { id: string; ratePerHour: string } | null; draft: { id: string } | null }) =>
      [slot.currency, slot.approved?.id, slot.approved?.ratePerHour, slot.draft?.id ?? null]),
    [['QAR', other, '490.000000', second], ['USD', usd.id, '275.125000', null]]);
    assert.deepEqual(retained.slots.at(-1), { role: 'Retired Role', activity: 'Fieldwork', currency: 'QAR', approved: null, draft: null });
    const partnerSlot = retained.slots.find((slot: { role: string }) => slot.role === 'Engagement Partner');
    assert.equal(partnerSlot.draft.id, competingDraft.id);
    assert.equal(retained.steBaseline.find((line: { role: string }) => line.role === 'Engagement Partner').cardId, approvedBaseline);
    assert.equal(retained.steBaseline.find((line: { role: string }) => line.role === 'Audit Manager').cardId, latestManagerBaseline.id);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

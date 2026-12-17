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

test('the ported UI profile is self-service and search stays inside the readable scope', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_account').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-account-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, UiAccountController,
      createStaffSession, resolveStaffSession, revokeStaffSession, staffXsrfToken, updateUserProfile } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Account firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'preparer@example.test', displayName: 'Pat Preparer', role: 'PREPARER' } });
    const otherUser = (await db.user.create({ data: { email: 'other@example.test', displayName: 'Other Person', role: 'PREPARER' } })).id;
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const harbour = (await db.client.create({ data: { firmId, name: 'Harbour Logistics' } })).id;
    const hidden = (await db.client.create({ data: { firmId, name: 'Harbour Hidden' } })).id;
    const engagement = async (client: string, data: Record<string, unknown>, role = 'PREPARER', grant = true) => {
      const id = (await db.engagement.create({ data: { firmId, clientId: client, name: 'Audit', ...data } })).id;
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId: client, engagementId: id, role } });
      if (grant) await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: client, engagementId: id, grantedBy: fixtureUser, reason: 'fixture' } });
      return id;
    };
    const audit2026 = await engagement(harbour, { name: 'Statutory audit 2026', serviceRoute: 'StatutoryAudit', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), state: 'FIELDWORK_EXECUTION' });
    const audit2025 = await engagement(harbour, { name: 'Statutory audit 2025', serviceRoute: 'StatutoryAudit', periodStart: new Date('2025-01-01'), periodEnd: new Date('2025-12-31'), state: 'ARCHIVED_READ_ONLY' }, 'REVIEWER');
    const review = await engagement(harbour, { name: 'Review engagement', state: 'DUAL_KEY_PENDING' });
    await engagement(hidden, { name: 'Hidden audit' }, 'PREPARER', false);

    app = await NestFactory.create((() => {
      class AccountModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, UiAccountController], providers: [StaffSessionGuard] })(AccountModule);
      return AccountModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    assert.equal((await fetch(`${origin}/api/ui/me/profile`)).status, 401);
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}${path}`, { headers: { cookie } });
    const put = (body: unknown, xsrf = true) => fetch(`${origin}/api/ui/me/profile`, {
      method: 'PUT', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });

    // Profile: identity from the user row, optional details absent until the first save.
    const empty = await get('/api/ui/me/profile');
    assert.equal(empty.status, 200);
    assert.equal(empty.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await empty.json(), {
      userId: fixtureUser, userType: 'Staff', roles: ['PREPARER', 'REVIEWER'], fullName: 'Pat Preparer', email: 'preparer@example.test',
      position: null, gender: null, dateOfBirth: null, mobileNumber: null, joinedDate: null, revision: 0, updatedAt: null,
    });
    const details = { position: '  Audit senior ', gender: 'female', dateOfBirth: '1990-05-04', mobileNumber: '+974 5555 1234', joinedDate: '2020-01-15', expectedRevision: 0 };
    assert.equal((await put(details, false)).status, 403, 'a profile change needs the XSRF token');
    const created = await put(details);
    assert.equal(created.status, 200);
    const { value } = await created.json();
    assert.deepEqual({ ...value, updatedAt: typeof value.updatedAt }, {
      userId: fixtureUser, userType: 'Staff', roles: ['PREPARER', 'REVIEWER'], fullName: 'Pat Preparer', email: 'preparer@example.test',
      position: 'Audit senior', gender: 'FEMALE', dateOfBirth: '1990-05-04', mobileNumber: '+974 5555 1234', joinedDate: '2020-01-15', revision: 1, updatedAt: 'string',
    });
    const replay = await put(details);
    assert.equal(replay.status, 409, 'a second first save is stale');
    assert.equal((await replay.json()).code, 'revision.stale');
    const cleared = await (await put({ position: '', gender: null, dateOfBirth: null, mobileNumber: null, joinedDate: null, expectedRevision: 1 })).json();
    assert.equal(cleared.value.revision, 2);
    assert.equal(cleared.value.position, null);
    assert.equal((await put({ expectedRevision: 1 })).status, 409, 'an older revision is stale');
    for (const [body, message] of [
      [{ gender: 'unknown', expectedRevision: 2 }, 'Choose a listed gender option or leave it blank.'],
      [{ dateOfBirth: '2999-01-01', expectedRevision: 2 }, 'Date of birth must be a past date.'],
      [{ mobileNumber: '12-34', expectedRevision: 2 }, 'Enter a mobile number of 7 to 15 digits, optionally starting with + and the country code.'],
      [{ joinedDate: '1980-01-01', dateOfBirth: '1990-01-01', expectedRevision: 2 }, 'Joined date must be after the date of birth.'],
      [{ position: 'x'.repeat(121), expectedRevision: 2 }, 'Position must be 120 characters or fewer.'],
      [{ expectedRevision: -1 }, 'Refresh your profile and try again.'],
      [{ dateOfBirth: '1990-02-30', expectedRevision: 2 }, 'Invalid profile request.'],
    ] as const) {
      const response = await put(body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.deepEqual(await response.json(), { code: 'request.invalid', message });
    }
    assert.equal(await db.userProfile.count({ where: { userId: otherUser } }), 0, 'no request touches another user');

    // An ordinary separate live session may save a revision; after normal revocation it cannot.
    const side = await createStaffSession(fixtureUser);
    const sideActor = await resolveStaffSession(side.sessionToken);
    assert.ok(sideActor);
    const sidePut = (body: unknown) => fetch(`${origin}/api/ui/me/profile`, {
      method: 'PUT', body: JSON.stringify(body), headers: {
        cookie: `auditsphere_session=${side.sessionToken}`,
        'content-type': 'application/json', 'x-xsrf-token': staffXsrfToken(side.sessionToken),
      },
    });
    const saved = await sidePut({ position: 'Current synthetic revision', expectedRevision: 2,
      userId: otherUser, fullName: 'Not a profile-owned field', email: 'ignored@example.invalid' });
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get('cache-control'), 'no-store');
    const { value: sideProfile } = await saved.json();
    assert.deepEqual([sideProfile.userId, sideProfile.fullName, sideProfile.email, sideProfile.position, sideProfile.revision],
      [fixtureUser, 'Pat Preparer', 'preparer@example.test', 'Current synthetic revision', 3]);
    const retained = await db.userProfile.findUniqueOrThrow({ where: { userId: fixtureUser } });
    await revokeStaffSession(sideActor.sessionId);
    const denied = await sidePut({ position: 'Do not retain', expectedRevision: 3 });
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).code, 'session.unavailable');
    // Distinguish expired authority from a validation or stale-revision error, even at the service boundary.
    await assert.rejects(updateUserProfile(sideActor, { position: 'Do not retain', expectedRevision: 3 }), {
      name: 'UiError', status: 401, response: { code: 'session.unavailable' },
    });
    assert.deepEqual(await db.userProfile.findUniqueOrThrow({ where: { userId: fixtureUser } }), retained);
    assert.equal(await db.userProfile.count({ where: { userId: otherUser } }), 0);

    // Search: clients and engagements inside the readable scope, pages only where their workspace is served.
    const search = async (term: string) => (await get(`/api/ui/search?term=${encodeURIComponent(term)}`)).json();
    assert.deepEqual(await search(' h '), { term: 'h', hits: [], truncated: false }, 'terms under two characters return nothing');
    assert.deepEqual(await search('harbour'), {
      term: 'harbour', truncated: false,
      hits: [
        { kind: 'Client', title: 'Harbour Logistics', detail: 'Client · ACTIVE', href: `/app/clients/${harbour}` },
        { kind: 'Engagement', title: 'Harbour Logistics — StatutoryAudit', detail: '2026-01-01 to 2026-12-31 · Active', href: `/app/engagements/${audit2026}` },
        { kind: 'Engagement', title: 'Harbour Logistics — StatutoryAudit', detail: '2025-01-01 to 2025-12-31 · Closed', href: `/app/engagements/${audit2025}` },
        { kind: 'Engagement', title: 'Harbour Logistics — Review engagement', detail: 'Period not set · Draft', href: `/app/engagements/${review}` },
      ],
    });
    assert.deepEqual(await search('dashboard'), { term: 'dashboard', truncated: false, hits: [{ kind: 'Page', title: 'Portfolio', detail: 'Page', href: '/app' }] });
    assert.deepEqual((await search('ledger')).hits, [], 'pages whose workspace is not served are not offered');
    assert.equal((await get(`/api/ui/search?term=${'a'.repeat(101)}`)).status, 400);
    assert.deepEqual(await (await get(`/api/ui/search?term=${'a'.repeat(101)}`)).json(), { code: 'request.invalid' });

    const legalName = 'North Wharf Logistics';
    await db.client.update({ where: { id: harbour }, data: {
      legalName, commercialName: 'Wharf Commercial', registrationNumber: 'fixture-REG_%41',
    } });
    await db.client.update({ where: { id: hidden }, data: {
      legalName: 'North Wharf Logistics Excluded', commercialName: 'Wharf Commercial', registrationNumber: 'fixture-REG_%42',
    } });
    const canonicalClient = { kind: 'Client', title: legalName, detail: 'Client · Trading as Wharf Commercial · ACTIVE', href: `/app/clients/${harbour}` };
    assert.deepEqual(await search('fixture-reg_%41'), { term: 'fixture-reg_%41', hits: [canonicalClient], truncated: false });
    assert.deepEqual(await search('fixture-reg_%42'), { term: 'fixture-reg_%42', hits: [], truncated: false });
    assert.deepEqual(await search('fixture-regXx41'), { term: 'fixture-regXx41', hits: [], truncated: false });
    assert.deepEqual(await search('wharf commercial'), { term: 'wharf commercial', hits: [canonicalClient], truncated: false });
    const namedResults = await search('north wharf');
    assert.equal(namedResults.hits.length, 4);
    assert.deepEqual(namedResults.hits[0], canonicalClient);
    assert.deepEqual(namedResults.hits.slice(1).map(({ title, href }: { title: string; href: string }) => [title, href]), [
      [`${legalName} — StatutoryAudit`, `/app/engagements/${audit2026}`],
      [`${legalName} — StatutoryAudit`, `/app/engagements/${audit2025}`],
      [`${legalName} — Review engagement`, `/app/engagements/${review}`],
    ]);

    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'ENGAGEMENT_READ' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.deepEqual(await search('north wharf'), { term: 'north wharf', hits: [], truncated: false }, 'revocation empties search');
    assert.deepEqual((await (await get('/api/ui/me/profile')).json()).roles, [], 'roles follow current grants');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

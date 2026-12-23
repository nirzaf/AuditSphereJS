import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Controller, Module, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

function cookies(response: Response): Map<string, string> {
  const jar = new Map<string, string>();
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const index = pair.indexOf('=');
    jar.set(pair.slice(0, index), decodeURIComponent(pair.slice(index + 1)));
  }
  return jar;
}

test('the ported UI cookie session signs in, reports identity, enforces XSRF, honours revocation and signs out', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-session-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    // Do not let the schema-owner fixture hide permissions that a real signed-in request needs.
    const apiUrl = new URL(uri);
    assert.ok(['localhost', '127.0.0.1'].includes(apiUrl.hostname));
    apiUrl.username = 'auditsphere_api';
    apiUrl.password = randomBytes(32).toString('hex');
    const roleDir = mkdtempSync(resolve(tmpdir(), 'staff-session-roles-'));
    const roleEnv = resolve(roleDir, '.env');
    writeFileSync(roleEnv, '', { flag: 'wx', mode: 0o600 });
    try {
      execFileSync(process.execPath, [resolve('packages/server/scripts/provision-local-roles.ts')], {
        cwd: roleDir, stdio: 'pipe', timeout: 45_000,
        env: { ...env, DOTENV_CONFIG_PATH: roleEnv, DATABASE_URL: apiUrl.href, WORKER_DATABASE_URL: '', REPORT_DATABASE_URL: '' },
      });
    } finally {
      unlinkSync(roleEnv);
      rmdirSync(roleDir);
    }
    Object.assign(process.env, { ...env, DATABASE_URL: apiUrl.href, MIGRATION_DATABASE_URL: '' });
    const { db, Readiness, operationalMetrics, fixtureUser, StaffRootController, StaffSessionController, StaffSignInController, StaffSessionGuard, UiErrorFilter } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();
    const [runtime] = await db.$queryRaw<{ account: string; superuser: boolean; reassign: boolean; remove: boolean }[]>`
      SELECT current_user::text AS account, rolsuper AS superuser,
        has_column_privilege(current_user, 'public."UserAccessInvitation"', 'roleGrantId', 'UPDATE') AS reassign,
        has_table_privilege(current_user, 'public."UserAccessInvitation"', 'DELETE,TRUNCATE') AS remove
      FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(runtime, { account: 'auditsphere_api', superuser: false, reassign: false, remove: false });

    // Run the production role check on the existing disposable API pool.
    process.env.NODE_ENV = 'production';
    try {
      const probe = new Readiness(db, operationalMetrics, { ping: async () => true, close() {} });
      assert.equal((await probe.assertRequired()).status, 'ready');
    } finally {
      process.env.NODE_ENV = 'test';
    }

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'UI session firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'preparer@example.test', displayName: 'Fixture Preparer', role: 'PREPARER' } });

    @UseFilters(UiErrorFilter)
    @UseGuards(StaffSessionGuard)
    @Controller('api/ui/probe')
    class ProbeController {
      @Post()
      probe(@Req() request: { actorId?: string }) { return { actorId: request.actorId }; }
    }
    class UiSessionModule {}
    Module({ controllers: [StaffRootController, StaffSessionController, StaffSignInController, ProbeController], providers: [StaffSessionGuard] })(UiSessionModule);
    app = await NestFactory.create(UiSessionModule, new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['/', 'health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    const localRedirect = async (suffix: string, expected: string, extra: Record<string,string> = {}) => {
      const result=await fetch(origin+suffix,{headers:extra,redirect:'manual'});
      assert.equal(result.status,302);
      assert.equal(result.headers.get('location'),expected);
      assert.equal(result.headers.get('cache-control'),'no-store');
    };
    await localRedirect('/?returnUrl=https%3A%2F%2Fexample.test','/ui/app');
    await localRedirect('/auth/landing?returnUrl=%2F%2Fexample.test','/ui/app');
    await localRedirect('/auth/landing','/auth/access-not-assigned',{cookie:'auditsphere_session='+'c'.repeat(64)});

    const anonymous = await fetch(`${origin}/api/ui/session`);
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await anonymous.json(), { code: 'session.unavailable' }, 'the UI reads the source refusal shape, not the /api/v1 problem envelope');
    assert.equal(anonymous.headers.get('cache-control'), 'no-store');

    // A user with no current firm-scoped grant has no workspace and cannot hold a UI session.
    const ungranted = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    assert.equal(ungranted.status, 302);
    const ungrantedSession = await fetch(`${origin}/api/ui/session`, { headers: { cookie: `auditsphere_session=${cookies(ungranted).get('auditsphere_session')}` } });
    assert.equal(ungrantedSession.status, 401);
    const earlyCookie = 'auditsphere_session=' + cookies(ungranted).get('auditsphere_session');
    const scheduled = await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'FIELDWORK_WRITE', firmId,
      grantedBy: fixtureUser, grantedAt: new Date(Date.now() + 86400000), reason: 'Scheduled grant is not current authority' } });
    await localRedirect('/auth/landing', '/auth/access-not-assigned', { cookie: earlyCookie });
    assert.equal((await fetch(origin + '/api/ui/session', { headers: { cookie: earlyCookie } })).status, 401);
    assert.ok(scheduled.id);
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'UI session fixture' } });

    const offsite = await fetch(`${origin}/auth/sign-in?returnUrl=${encodeURIComponent('//evil.example/steal')}`, { redirect: 'manual' });
    assert.equal(offsite.status, 302);
    assert.equal(offsite.headers.get('location'), '/ui/', 'an off-site return URL falls back to the UI root');

    const signIn = await fetch(`${origin}/auth/sign-in?returnUrl=${encodeURIComponent('/ui/app/portfolio?tab=open')}`, { redirect: 'manual' });
    assert.equal(signIn.status, 302);
    assert.equal(signIn.headers.get('location'), '/ui/app/portfolio?tab=open');
    const setCookies = signIn.headers.getSetCookie();
    assert.ok(setCookies.some(line => line.startsWith('auditsphere_session=') && /HttpOnly/i.test(line) && /SameSite=Lax/i.test(line)), 'the session cookie is HttpOnly');
    assert.ok(setCookies.some(line => line.startsWith('XSRF-TOKEN=') && !/HttpOnly/i.test(line)), 'Angular can read the XSRF cookie');
    const jar = cookies(signIn);
    const sessionToken = jar.get('auditsphere_session')!;
    const xsrf = jar.get('XSRF-TOKEN')!;
    assert.match(sessionToken, /^[a-f0-9]{64}$/);
    assert.notEqual(xsrf, sessionToken);
    const stored = await db.staffSession.findUniqueOrThrow({ where: { tokenHash: createHash('sha256').update(sessionToken).digest('hex') } });
    assert.equal(stored.userId, fixtureUser, 'only the token digest is stored');

    const cookie = `auditsphere_session=${sessionToken}; XSRF-TOKEN=${xsrf}`;
    const session = await fetch(`${origin}/api/ui/session`, { headers: { cookie } });
    assert.equal(session.status, 200);
    assert.deepEqual(await session.json(), {
      userId: fixtureUser, firmId, generation: '0', staff: true, displayName: 'Fixture Preparer', email: 'preparer@example.test', microsoftAccount: false,
    });
    assert.equal(cookies(session).get('XSRF-TOKEN'), xsrf, 'reading the session reissues the same session-bound XSRF token');

    await localRedirect('/auth/landing?returnUrl=%2F%2Fexample.test','/ui/app',{cookie});

    const missingXsrf = await fetch(`${origin}/api/ui/probe`, { method: 'POST', headers: { cookie } });
    assert.equal(missingXsrf.status, 403);
    assert.deepEqual(await missingXsrf.json(), { code: 'csrf.invalid' });
    const wrongXsrf = await fetch(`${origin}/api/ui/probe`, { method: 'POST', headers: { cookie, 'x-xsrf-token': 'a'.repeat(64) } });
    assert.equal(wrongXsrf.status, 403);
    const probe = await fetch(`${origin}/api/ui/probe`, { method: 'POST', headers: { cookie, 'x-xsrf-token': xsrf } });
    assert.equal(probe.status, 201);
    assert.deepEqual(await probe.json(), { actorId: fixtureUser });

    // Revoking the user's sessions ends this one and moves the generation for any new session.
    const revokedBefore = new Date(Date.now() + 1000);
    await db.identitySessionRevocation.create({ data: { userId: fixtureUser, revokedBefore } });
    assert.equal((await fetch(`${origin}/api/ui/session`, { headers: { cookie } })).status, 401);
    assert.equal((await fetch(`${origin}/api/ui/probe`, { method: 'POST', headers: { cookie, 'x-xsrf-token': xsrf } })).status, 401);
    await localRedirect('/auth/landing','/auth/access-not-assigned',{cookie});
    await new Promise(done => setTimeout(done, Math.max(0, revokedBefore.getTime() - Date.now()) + 50));
    const second = cookies(await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' }));
    const secondCookie = `auditsphere_session=${second.get('auditsphere_session')}`;
    const secondSession = await fetch(`${origin}/api/ui/session`, { headers: { cookie: secondCookie } });
    assert.equal(secondSession.status, 200);
    assert.equal((await secondSession.json()).generation, String(revokedBefore.getTime()));

    const thirdAuth = cookies(await fetch(origin+'/auth/sign-in',{redirect:'manual'}));
    const thirdAuthCookie='auditsphere_session='+thirdAuth.get('auditsphere_session');
    const authExit=(csrf?:string)=>fetch(origin+'/auth/sign-out?returnUrl=%2F%2Fexample.test',{
      method:'POST',headers:{cookie:thirdAuthCookie,...(csrf?{'x-xsrf-token':csrf}:{})},redirect:'manual',
    });
    for (const csrf of [undefined,second.get('XSRF-TOKEN')]) {
      const denied=await authExit(csrf);
      assert.equal(denied.status,403);
      assert.equal((await denied.json()).code,'csrf.invalid');
      assert.equal(denied.headers.getSetCookie().length,0);
      await localRedirect('/auth/landing','/ui/app',{cookie:thirdAuthCookie});
    }
    const exited=await authExit(thirdAuth.get('XSRF-TOKEN'));
    assert.equal(exited.status,302);
    assert.equal(exited.headers.get('location'),'/');
    for(const name of ['auditsphere_session','XSRF-TOKEN'])
      assert.ok(exited.headers.getSetCookie().some(item=>item.startsWith(name+'=;')&&/Max-Age=0/.test(item)));
    await localRedirect('/auth/landing','/auth/access-not-assigned',{cookie:thirdAuthCookie});
    assert.equal((await fetch(origin+'/api/ui/session',{headers:{cookie:thirdAuthCookie}})).status,401);
    assert.equal((await fetch(origin+'/api/ui/session',{headers:{cookie:secondCookie}})).status,200);

    const signOutWithoutXsrf = await fetch(`${origin}/api/ui/sign-out`, { method: 'POST', headers: { cookie: secondCookie } });
    assert.equal(signOutWithoutXsrf.status, 403);
    const signOut = await fetch(`${origin}/api/ui/sign-out`, { method: 'POST', headers: { cookie: secondCookie, 'x-xsrf-token': second.get('XSRF-TOKEN')! } });
    assert.equal(signOut.status, 204);
    assert.ok(signOut.headers.getSetCookie().some(line => line.startsWith('auditsphere_session=;') && /Max-Age=0/.test(line)));
    assert.equal((await fetch(`${origin}/api/ui/session`, { headers: { cookie: secondCookie } })).status, 401);

    // An inactive identity cannot use a live session.
    const third = cookies(await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' }));
    await db.user.update({ where: { id: fixtureUser }, data: { active: false } });
    assert.equal((await fetch(`${origin}/api/ui/session`, { headers: { cookie: `auditsphere_session=${third.get('auditsphere_session')}` } })).status, 401);
    await db.user.update({ where: { id: fixtureUser }, data: { active: true } });

    // Microsoft sign-in is not ported yet: it must refuse rather than fall back to the development identity.
    process.env.AUTH_PROVIDER = 'entra';
    const entra = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    assert.equal(entra.status, 503);
    assert.equal(entra.headers.getSetCookie().length, 0);
    process.env.AUTH_PROVIDER = 'development';
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

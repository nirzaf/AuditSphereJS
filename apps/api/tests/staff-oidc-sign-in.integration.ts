import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

/** A minimal RS256 signer, so the test does not depend on the server's JOSE library. */
function signJwt(claims: Record<string, unknown>, key: KeyObject): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const input = `${part({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${part(claims)}`;
  return `${input}.${createSign('RSA-SHA256').update(input).sign(key).toString('base64url')}`;
}

function cookies(response: Response): Map<string, { value: string; attributes: string }> {
  const jar = new Map<string, { value: string; attributes: string }>();
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const index = pair.indexOf('=');
    jar.set(pair.slice(0, index), { value: decodeURIComponent(pair.slice(index + 1)), attributes: rest.join(';') });
  }
  return jar;
}

test('Microsoft web sign-in runs the PKCE code flow, maps only existing active users and refuses every forged step', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_oidc').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let issuer: Server | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const tenantId = randomUUID(), clientId = randomUUID(), clientSecret = randomBytes(24).toString('base64url');
    const signing = generateKeyPairSync('rsa', { modulusLength: 2048 }), stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...signing.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };

    // A local stand-in for login.microsoftonline.com: JWKS plus a token endpoint that enforces PKCE.
    type Pending = { challenge: string; nonce: string; claims: Record<string, unknown>; key: KeyObject };
    const codes = new Map<string, Pending>();
    const tokenRequests: URLSearchParams[] = [];
    let origin = '';
    issuer = createServer(async (request, response) => {
      const path = new URL(request.url ?? '/', 'http://issuer').pathname;
      if (request.method === 'GET' && path === `/${tenantId}/discovery/v2.0/keys`) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      if (request.method === 'POST' && path === `/${tenantId}/oauth2/v2.0/token`) {
        let body = '';
        for await (const chunk of request) body += chunk;
        const form = new URLSearchParams(body);
        tokenRequests.push(form);
        const pending = codes.get(form.get('code') ?? '');
        const verifier = form.get('code_verifier') ?? '';
        if (!pending || form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret || form.get('grant_type') !== 'authorization_code'
          || form.get('redirect_uri') !== 'http://127.0.0.1/auth/signin-oidc'
          || createHash('sha256').update(verifier).digest('base64url') !== pending.challenge) {
          response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        codes.delete(form.get('code')!);
        const now = Math.floor(Date.now() / 1000);
        const idToken = signJwt({ iss: `${origin}/${tenantId}/v2.0`, aud: clientId, tid: tenantId, nonce: pending.nonce, iat: now, exp: now + 600, ...pending.claims }, pending.key);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id_token: idToken, token_type: 'Bearer' }));
        return;
      }
      response.writeHead(404).end();
    });
    await new Promise<void>(done => issuer!.listen(0, '127.0.0.1', done));
    const issuerAddress = issuer.address();
    assert.ok(issuerAddress && typeof issuerAddress === 'object');
    origin = `http://127.0.0.1:${issuerAddress.port}`;

    const uri = container.getConnectionUri();
    const env = {
      ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'false', DEV_AUTH_TOKEN: '', AUTH_PROVIDER: 'entra', M365_TENANT_ID: tenantId,
      ENTRA_WEB_CLIENT_ID: clientId, ENTRA_WEB_CLIENT_SECRET: clientSecret, ENTRA_WEB_REDIRECT_URI: 'http://127.0.0.1/auth/signin-oidc',
      ENTRA_WEB_AUTHORITY_ROOT: origin,
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, StaffSessionController, StaffSignInController, StaffSessionGuard, staffOidcConfig } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    // Configuration is all-or-nothing, and the issuer can be redirected only under test.
    assert.equal(staffOidcConfig({ NODE_ENV: 'test' }), null);
    assert.throws(() => staffOidcConfig({ ...env, ENTRA_WEB_CLIENT_SECRET: '' }), /together/);
    assert.throws(() => staffOidcConfig({ ...env, NODE_ENV: 'development' }), /only in tests/);
    assert.throws(() => staffOidcConfig({ ...env, ENTRA_WEB_AUTHORITY_ROOT: '', ENTRA_WEB_REDIRECT_URI: 'http://app.example/auth/signin-oidc' }), /HTTPS/);
    assert.throws(() => staffOidcConfig({ ...env, ENTRA_WEB_AUTHORITY_ROOT: '', ENTRA_WEB_REDIRECT_URI: 'https://app.example/signin-oidc' }), /HTTPS/);
    assert.throws(() => staffOidcConfig({ ...env, M365_TENANT_ID: 'common' }), /tenant/);

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'OIDC firm' } });
    const mappedOid = randomUUID(), inactiveOid = randomUUID();
    const mapped = (await db.user.create({ data: { email: 'partner@example.test', displayName: 'Stored Name', role: 'APPROVER', tenantId, entraObjectId: mappedOid } })).id;
    await db.roleGrant.create({ data: { userId: mapped, capability: 'PRACTICE_READ', firmId, grantedBy: mapped, reason: 'session firm' } });
    await db.user.create({ data: { email: 'former@example.test', role: 'PREPARER', active: false, tenantId, entraObjectId: inactiveOid } });

    app = await NestFactory.create((() => {
      class OidcModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController], providers: [StaffSessionGuard] })(OidcModule);
      return OidcModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const api = `http://127.0.0.1:${address.port}`;

    /** Starts a sign-in and plays Microsoft's part: the user authenticates and a code is issued. */
    const begin = async (returnUrl = '/ui/clients', claims: Record<string, unknown> = { oid: mappedOid, name: '  Partner Name  ' }, key = signing.privateKey) => {
      const started = await fetch(`${api}/auth/sign-in?returnUrl=${encodeURIComponent(returnUrl)}`, { redirect: 'manual' });
      assert.equal(started.status, 302);
      assert.equal(started.headers.get('cache-control'), 'no-store');
      const location = new URL(started.headers.get('location')!);
      const state = cookies(started).get('auditsphere_oidc')!;
      const code = randomBytes(16).toString('hex');
      codes.set(code, { challenge: location.searchParams.get('code_challenge')!, nonce: location.searchParams.get('nonce')!, claims, key });
      return { location, stateCookie: state, code, state: location.searchParams.get('state')! };
    };
    const callback = (query: Record<string, string>, stateCookie?: string) => fetch(`${api}/auth/signin-oidc?${new URLSearchParams(query)}`, {
      redirect: 'manual', headers: stateCookie ? { cookie: `auditsphere_oidc=${stateCookie}` } : {},
    });
    const refused = async (response: Response) => {
      assert.equal(response.status, 401);
      assert.equal(await response.text(), 'Microsoft sign-in could not be completed. Please try again.');
      assert.equal(cookies(response).has('auditsphere_session'), false);
      assert.match(cookies(response).get('auditsphere_oidc')?.attributes ?? '', /Max-Age=0/);
    };

    // 1. The authorize request carries state, nonce and an S256 challenge; the state cookie is narrow and HttpOnly.
    const first = await begin();
    assert.equal(first.location.origin + first.location.pathname, `${origin}/${tenantId}/oauth2/v2.0/authorize`);
    assert.equal(first.location.searchParams.get('client_id'), clientId);
    assert.equal(first.location.searchParams.get('response_type'), 'code');
    assert.equal(first.location.searchParams.get('scope'), 'openid profile email');
    assert.equal(first.location.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(first.location.searchParams.get('redirect_uri'), 'http://127.0.0.1/auth/signin-oidc');
    assert.match(first.stateCookie.attributes, /Path=\/auth\/signin-oidc/);
    assert.match(first.stateCookie.attributes, /HttpOnly/);
    assert.match(first.stateCookie.attributes, /SameSite=Lax/);

    // 2. A good callback signs in the mapped user, refreshes the display name and returns to the local page.
    const signedIn = await callback({ code: first.code, state: first.state }, first.stateCookie.value);
    assert.equal(signedIn.status, 302);
    assert.equal(signedIn.headers.get('location'), '/ui/clients');
    const jar = cookies(signedIn);
    assert.match(jar.get('auditsphere_oidc')!.attributes, /Max-Age=0/);
    assert.ok(jar.get('auditsphere_session')?.value);
    assert.equal(tokenRequests.at(-1)?.get('code_verifier')?.length, 43);
    const session = await fetch(`${api}/api/ui/session`, { headers: { cookie: `auditsphere_session=${jar.get('auditsphere_session')!.value}` } });
    assert.equal(session.status, 200);
    const identity = await session.json() as { userId: string; displayName: string; microsoftAccount: boolean };
    assert.equal(identity.userId, mapped);
    assert.equal(identity.displayName, 'Partner Name');
    assert.equal(identity.microsoftAccount, true);

    // 3. Replaying the callback without its one-time cookie, or with a forged state or cookie, is refused.
    await refused(await callback({ code: first.code, state: first.state }));
    const forged = await begin();
    await refused(await callback({ code: forged.code, state: `${forged.state}x` }, forged.stateCookie.value));
    const tampered = forged.stateCookie.value.replace(/^./, c => (c === 'e' ? 'f' : 'e'));
    await refused(await callback({ code: forged.code, state: forged.state }, tampered));
    await refused(await callback({ error: 'access_denied', state: forged.state }, forged.stateCookie.value));

    // 4. Tokens for another tenant, another audience, a wrong nonce or a foreign signing key are refused.
    const otherTenant = await begin('/ui/', { oid: mappedOid, tid: randomUUID() });
    await refused(await callback({ code: otherTenant.code, state: otherTenant.state }, otherTenant.stateCookie.value));
    const otherAudience = await begin('/ui/', { oid: mappedOid, aud: randomUUID() });
    await refused(await callback({ code: otherAudience.code, state: otherAudience.state }, otherAudience.stateCookie.value));
    const wrongNonce = await begin('/ui/', { oid: mappedOid, nonce: 'not-the-nonce' });
    await refused(await callback({ code: wrongNonce.code, state: wrongNonce.state }, wrongNonce.stateCookie.value));
    const foreignKey = await begin('/ui/', { oid: mappedOid }, stranger.privateKey);
    await refused(await callback({ code: foreignKey.code, state: foreignKey.state }, foreignKey.stateCookie.value));
    const noOid = await begin('/ui/', { oid: 'not-a-guid' });
    await refused(await callback({ code: noOid.code, state: noOid.state }, noOid.stateCookie.value));

    // 5. A valid Microsoft identity with no active local user is sent to "access not assigned"; nothing is created.
    const usersBefore = await db.user.count();
    for (const oid of [randomUUID(), inactiveOid]) {
      const attempt = await begin('/ui/', { oid });
      const response = await callback({ code: attempt.code, state: attempt.state }, attempt.stateCookie.value);
      assert.equal(response.status, 302);
      assert.equal(response.headers.get('location'), '/auth/access-not-assigned');
      assert.equal(cookies(response).has('auditsphere_session'), false);
    }
    assert.equal(await db.user.count(), usersBefore);
    const page = await fetch(`${api}/auth/access-not-assigned`);
    assert.equal(page.status, 403);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await page.text(), /Your Microsoft identity has no current AuditSphere access/);

    // 6. Only same-origin return paths survive the round trip; a blank name keeps the stored name.
    const offsite = await begin('//evil.example/steal', { oid: mappedOid, name: '   ' });
    const landed = await callback({ code: offsite.code, state: offsite.state }, offsite.stateCookie.value);
    assert.equal(landed.status, 302);
    assert.equal(landed.headers.get('location'), '/ui/');
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: mapped } })).displayName, 'Partner Name');

    // 7. [R23-D06] Before signing a report the same person proves themselves again with multi-factor sign-in, for this session only.
    const sessionCookie = `auditsphere_session=${cookies(landed).get('auditsphere_session')!.value}`;
    const confirmation = (cookie = sessionCookie) => fetch(`${api}/auth/confirm-identity?returnUrl=${encodeURIComponent('/ui/app/engagements')}`, { redirect: 'manual', headers: { cookie } });
    const confirmedSessions = () => db.staffSession.count({ where: { identityConfirmedAt: { not: null } } });
    assert.equal((await confirmation()).status, 503);
    assert.throws(() => staffOidcConfig({ ...env, ENTRA_SIGNING_AUTH_CONTEXT: 'mfa' }), /c1 to c99/);
    process.env.ENTRA_SIGNING_AUTH_CONTEXT = 'c1';
    assert.equal((await confirmation('')).status, 401);
    const prove = async (claims: Record<string, unknown>, cookie = sessionCookie) => {
      const started = await confirmation();
      assert.equal(started.status, 302);
      const location = new URL(started.headers.get('location')!), code = randomBytes(16).toString('hex');
      assert.equal(location.searchParams.get('prompt'), 'login');
      assert.deepEqual(JSON.parse(location.searchParams.get('claims')!), { id_token: { acrs: { essential: true, value: 'c1' } } });
      codes.set(code, { challenge: location.searchParams.get('code_challenge')!, nonce: location.searchParams.get('nonce')!, claims, key: signing.privateKey });
      return fetch(`${api}/auth/signin-oidc?${new URLSearchParams({ code, state: location.searchParams.get('state')! })}`, {
        redirect: 'manual', headers: { cookie: `auditsphere_oidc=${cookies(started).get('auditsphere_oidc')!.value}; ${cookie}` } });
    };
    const colleagueOid = randomUUID();
    await db.user.create({ data: { email: 'colleague@example.test', role: 'APPROVER', tenantId, entraObjectId: colleagueOid } });
    await refused(await prove({ oid: mappedOid }));
    await refused(await prove({ oid: mappedOid, acrs: ['c2'] }));
    await refused(await prove({ oid: colleagueOid, acrs: ['c1'] }));
    await refused(await prove({ oid: mappedOid, acrs: ['c1'] }, `auditsphere_session=${jar.get('auditsphere_session')!.value}`));
    await refused(await prove({ oid: mappedOid, acrs: ['c1'] }, ''));
    assert.equal(await confirmedSessions(), 0);
    const proven = await prove({ oid: mappedOid, acrs: ['c1'] });
    assert.deepEqual([proven.status, proven.headers.get('location'), cookies(proven).has('auditsphere_session')], [302, '/ui/app/engagements', false]);
    assert.equal(await confirmedSessions(), 1);
  } finally {
    delete process.env.ENTRA_SIGNING_AUTH_CONTEXT;
    await app?.close();
    await disconnect?.();
    await new Promise(done => issuer ? issuer.close(done) : done(undefined));
    await container.stop();
  }
});

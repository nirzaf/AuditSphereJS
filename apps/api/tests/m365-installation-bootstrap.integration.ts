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

import { withReadOnlyUi } from './read-only-ui.js';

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

test('Initial installation setup binds only the deployment-approved Microsoft identity, once, with the installation proof', { timeout: 150_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_m365_bootstrap').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let issuer: Server | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const tenantId = randomUUID(), clientId = randomUUID(), clientSecret = randomBytes(24).toString('base64url');
    const signing = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...signing.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
    type Pending = { challenge: string; nonce: string; claims: Record<string, unknown> };
    const codes = new Map<string, Pending>();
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
        const pending = codes.get(form.get('code') ?? '');
        if (!pending || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== pending.challenge) {
          response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        codes.delete(form.get('code')!);
        const now = Math.floor(Date.now() / 1000);
        const idToken = signJwt({ iss: `${origin}/${tenantId}/v2.0`, aud: clientId, tid: tenantId, nonce: pending.nonce, iat: now, exp: now + 600, ...pending.claims }, signing.privateKey);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id_token: idToken }));
        return;
      }
      response.writeHead(404).end();
    });
    await new Promise<void>(done => issuer!.listen(0, '127.0.0.1', done));
    const issuerAddress = issuer.address();
    assert.ok(issuerAddress && typeof issuerAddress === 'object');
    origin = `http://127.0.0.1:${issuerAddress.port}`;

    const firmId = randomUUID(), adminOid = randomUUID(), proof = randomBytes(32).toString('base64url');
    const setup = {
      SETUP_FIRM_ID: firmId, SETUP_FIRM_NAME: 'Installed Audit Firm', SETUP_INSTALLATION_ID: 'production-1',
      SETUP_BOOTSTRAP_PROOF_HASH: createHash('sha256').update(proof, 'utf8').digest('hex').toUpperCase(),
      SETUP_INITIAL_ADMINISTRATOR_TENANT_ID: tenantId.toUpperCase(), SETUP_INITIAL_ADMINISTRATOR_OBJECT_ID: adminOid,
    };
    const uri = container.getConnectionUri();
    const env = {
      ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'false', DEV_AUTH_TOKEN: '', AUTH_PROVIDER: 'entra', M365_TENANT_ID: tenantId,
      ENTRA_WEB_CLIENT_ID: clientId, ENTRA_WEB_CLIENT_SECRET: clientSecret, ENTRA_WEB_REDIRECT_URI: 'http://127.0.0.1/auth/signin-oidc',
      ENTRA_WEB_AUTHORITY_ROOT: origin, ...setup,
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, StaffSessionController, StaffSignInController, StaffSessionGuard, InstallationSetupController, installationOptions, issueSetupTicket, staffOidcConfig } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    // The deployment approval is all-or-nothing: anything missing or malformed means setup is not approved.
    assert.equal(installationOptions({}), null);
    assert.equal(installationOptions({ ...setup, SETUP_BOOTSTRAP_PROOF_HASH: 'abc' }), null);
    assert.equal(installationOptions({ ...setup, SETUP_FIRM_NAME: ' ' }), null);
    assert.equal(installationOptions({ ...setup, SETUP_INITIAL_ADMINISTRATOR_OBJECT_ID: 'admin' }), null);
    assert.equal(installationOptions(setup)?.administratorTenantId, tenantId);

    app = await NestFactory.create((() => {
      class SetupModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, InstallationSetupController], providers: [StaffSessionGuard] })(SetupModule);
      return SetupModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/setup/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const api = `http://127.0.0.1:${address.port}`;

    const signIn = async (claims: Record<string, unknown>) => {
      const started = await fetch(`${api}/auth/sign-in?returnUrl=%2Fui%2Fsetup%2Fmicrosoft365`, { redirect: 'manual' });
      const location = new URL(started.headers.get('location')!);
      const code = randomBytes(16).toString('hex');
      codes.set(code, { challenge: location.searchParams.get('code_challenge')!, nonce: location.searchParams.get('nonce')!, claims });
      return fetch(`${api}/auth/signin-oidc?${new URLSearchParams({ code, state: location.searchParams.get('state')! })}`, {
        redirect: 'manual', headers: { cookie: `auditsphere_oidc=${cookies(started).get('auditsphere_oidc')!.value}` },
      });
    };
    const read = (cookie?: string) => fetch(`${api}/api/setup/session`, { headers: cookie ? { cookie } : {} });
    const bootstrap = (cookie: string, xsrf: string | undefined, body: unknown) => fetch(`${api}/api/setup/bootstrap`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': xsrf } : {}) }, body: JSON.stringify(body),
    });
    const refusal = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
      assert.equal((await response.json() as { code: string }).code, code);
    };

    // 1. Any other Microsoft identity without a local user still lands on "access not assigned".
    const stranger = await signIn({ oid: randomUUID(), name: 'Somebody Else', email: 'someone@example.test' });
    assert.equal(stranger.headers.get('location'), '/auth/access-not-assigned');
    assert.equal(cookies(stranger).has('auditsphere_setup'), false);

    // 2. The approved identity gets only a setup ticket: no application session, no local user yet.
    const approved = await signIn({ oid: adminOid, name: 'First Admin', preferred_username: 'first.admin@example.test' });
    assert.equal(approved.status, 302);
    assert.equal(approved.headers.get('location'), '/ui/setup/microsoft365');
    const ticket = cookies(approved).get('auditsphere_setup')!;
    assert.match(ticket.attributes, /HttpOnly/);
    assert.match(ticket.attributes, /SameSite=Lax/);
    assert.equal(cookies(approved).has('auditsphere_session'), false);
    assert.equal(await db.user.count({ where: { entraObjectId: adminOid } }), 0);
    const setupCookie = `auditsphere_setup=${ticket.value}`;
    const ui = await fetch(`${api}/api/ui/session`, { headers: { cookie: setupCookie } });
    assert.equal(ui.status, 401);

    // 3. Setup reads need the ticket; a forged one, or one for an unapproved identity, is refused.
    await refusal(await read(), 401, 'session.unavailable');
    // Change a full signature character deterministically. Also reject a
    // noncanonical spelling even if a decoder would yield identical bytes.
    const [payload, signature] = ticket.value.split('.');
    assert.match(signature, /^[A-Za-z0-9_-]{43}$/);
    const changed = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    await refusal(await read(`auditsphere_setup=${payload}.${changed}`), 401, 'session.unavailable');
    await refusal(await read(setupCookie + '='), 401, 'session.unavailable');
    const config = staffOidcConfig()!;
    const unapproved = issueSetupTicket(config, { tenantId, objectId: randomUUID(), email: 'x@example.test', displayName: 'X' });
    await refusal(await read(`auditsphere_setup=${unapproved}`), 403, 'scope.denied');
    const status = await read(setupCookie);
    assert.equal(status.status, 200);
    assert.equal(status.headers.get('referrer-policy'), 'no-referrer');
    assert.deepEqual(await status.json(), { bound: false, canBootstrap: true });
    const xsrf = cookies(status).get('XSRF-TOKEN')!.value;
    assert.match(xsrf, /^[0-9a-f]{64}$/);

    const inspectSetup = async (bound: boolean) => {
      if (process.env.RUN_SETUP_BROWSER !== '1') return;
      await withReadOnlyUi(api, [{ name: 'auditsphere_setup', value: ticket.value, url: api, httpOnly: true }], async (page, expect) => {
        const paths: string[] = [];
        page.on('request', request => {
          const path = new URL(request.url()).pathname;
          if (path.startsWith('/api/')) paths.push(path);
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(api + '/ui/setup/microsoft365');
        const input = page.getByLabel('Installation proof', { exact: true });
        if (bound) {
          await expect(page.getByText(/Initial setup is already closed/)).toBeVisible();
          await expect(input).toHaveCount(0);
          await expect(page.getByRole('link', { name: 'Sign in with Microsoft' })).toHaveAttribute('href', /tenant-connection$/);
        } else {
          await expect(input).toHaveAttribute('type', 'password');
          const submit = page.getByRole('button', { name: 'Bind initial administrator' });
          await expect(submit).toBeDisabled();
          await page.getByRole('checkbox').check();
          await expect(submit).toBeDisabled();
          await expect(page.getByRole('link', { name: 'Sign in with Microsoft' })).toHaveAttribute('href', /setup%2Fmicrosoft365$/);
        }
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        assert.deepEqual(paths, ['/api/setup/session']);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'setup overflows');
      });
    };
    await inspectSetup(false);

    // 4. The command needs the anti-forgery token, the review and the right proof; refusals change nothing.
    await refusal(await bootstrap(setupCookie, undefined, { proof, reviewed: true }), 403, 'csrf.invalid');
    await refusal(await bootstrap(setupCookie, xsrf, { proof, reviewed: false }), 400, 'm365.bootstrap.invalid');
    await refusal(await bootstrap(setupCookie, xsrf, { proof: `${proof}x`, reviewed: true }), 400, 'm365.setup.denied');
    await refusal(await bootstrap(setupCookie, xsrf, { proof: 'p'.repeat(4097), reviewed: true }), 400, 'm365.bootstrap.invalid');
    assert.equal(await db.m365SetupSession.count(), 0);
    assert.equal(await db.firm.count({ where: { id: firmId } }), 0);

    // 5. The right proof binds the first administrator once and spends the ticket.
    // The everyday database login may not install. Nothing is saved, and the page says to ask the operator (D33).
    delete process.env.REQUEST_LOGIN;
    await refusal(await bootstrap(setupCookie, xsrf, { proof, reviewed: true }), 400, 'setup.operator-required');
    assert.equal(await db.m365SetupSession.count(), 0);
    process.env.REQUEST_LOGIN = 'auditsphere_setup';
    const bound = await bootstrap(setupCookie, xsrf, { Proof: proof, Reviewed: true });
    assert.equal(bound.status, 200);
    assert.deepEqual(await bound.json(), { completed: true, requiresFreshSignIn: true });
    assert.match(cookies(bound).get('auditsphere_setup')!.attributes, /Max-Age=0/);
    assert.equal((await db.firm.findUniqueOrThrow({ where: { id: firmId } })).name, 'Installed Audit Firm');
    const admin = await db.user.findUniqueOrThrow({ where: { tenantId_entraObjectId: { tenantId, entraObjectId: adminOid } } });
    assert.equal(admin.role, 'ADMIN');
    assert.equal(admin.email, 'first.admin@example.test');
    assert.equal(admin.displayName, 'First Admin');
    const grants = await db.roleGrant.findMany({ where: { userId: admin.id } });
    assert.equal(grants.length, 1);
    assert.deepEqual([grants[0].firmId, grants[0].clientId, grants[0].engagementId, grants[0].revokedAt], [firmId, null, null, null]);
    const session = await db.m365SetupSession.findFirstOrThrow({ where: { firmId } });
    assert.equal(session.claimedByUserId, admin.id);
    assert.ok(session.consumedAt);
    assert.match(session.bootstrapProofHash, /^[0-9a-f]{64}$/);
    assert.notEqual(session.bootstrapProofHash, proof);
    const record = await db.m365AdministratorBootstrap.findFirstOrThrow({ where: { firmId } });
    assert.deepEqual([record.userId, record.roleGrantId, record.tenantId, record.objectId], [admin.id, grants[0].id, tenantId, adminOid]);

    // 6. Setup is now closed, and the evidence cannot be rewritten.
    await refusal(await bootstrap(setupCookie, xsrf, { proof, reviewed: true }), 400, 'protected-state.denied');
    assert.deepEqual(await (await read(setupCookie)).json(), { bound: true, canBootstrap: false });
    await inspectSetup(true);
    await assert.rejects(db.m365AdministratorBootstrap.update({ where: { id: record.id }, data: { recordedAt: new Date() } }), /retained unchanged/);
    await assert.rejects(db.m365SetupSession.delete({ where: { id: session.id } }), /retained/);
    await assert.rejects(db.m365SetupSession.update({ where: { id: session.id }, data: { claimedByUserId: null, consumedAt: null } }), /retained unchanged/);

    // 7. A fresh sign-in now gives the bound administrator an ordinary session, which setup reads as bound.
    const fresh = await signIn({ oid: adminOid, name: 'First Admin' });
    assert.equal(fresh.headers.get('location'), '/ui/setup/microsoft365');
    const sessionCookie = `auditsphere_session=${cookies(fresh).get('auditsphere_session')!.value}`;
    assert.match(cookies(fresh).get('auditsphere_setup')!.attributes, /Max-Age=0/);
    assert.equal((await fetch(`${api}/api/ui/session`, { headers: { cookie: sessionCookie } })).status, 200);
    assert.deepEqual(await (await read(sessionCookie)).json(), { bound: true, canBootstrap: false });

    // 8. The bound identity cannot be approved again for another firm.
    process.env.SETUP_FIRM_ID = randomUUID();
    await refusal(await read(sessionCookie), 403, 'scope.denied');

    // 9. An expired claim is recorded as expired and stays closed for that installation.
    const laterFirm = randomUUID(), laterOid = randomUUID();
    Object.assign(process.env, { SETUP_FIRM_ID: laterFirm, SETUP_INITIAL_ADMINISTRATOR_OBJECT_ID: laterOid });
    await db.firm.create({ data: { id: laterFirm, name: 'Later firm' } });
    const claimedAt = new Date(Date.now() - 3_600_000);
    await db.m365SetupSession.create({ data: {
      id: randomUUID(), firmId: laterFirm, installationId: 'production-1', bootstrapProofHash: setup.SETUP_BOOTSTRAP_PROOF_HASH.toLowerCase(),
      capabilityHash: 'a'.repeat(64), state: 'CLAIMED', claimedAt, expiresAt: new Date(claimedAt.getTime() + 1_800_000),
    } });
    const laterTicket = `auditsphere_setup=${issueSetupTicket(config, { tenantId, objectId: laterOid, email: 'later@example.test', displayName: 'Later Admin' })}`;
    const laterXsrf = cookies(await read(laterTicket)).get('XSRF-TOKEN')!.value;
    await refusal(await bootstrap(laterTicket, laterXsrf, { proof, reviewed: true }), 400, 'm365.setup.expired');
    assert.equal((await db.m365SetupSession.findFirstOrThrow({ where: { firmId: laterFirm } })).state, 'EXPIRED');
    await refusal(await bootstrap(laterTicket, laterXsrf, { proof, reviewed: true }), 400, 'm365.setup.expired');

    // 10. A new installation cannot take over an email already bound to another immutable identity.
    process.env.SETUP_INSTALLATION_ID = 'production-2';
    const clash = `auditsphere_setup=${issueSetupTicket(config, { tenantId, objectId: laterOid, email: 'FIRST.ADMIN@example.test', displayName: 'Later Admin' })}`;
    const clashXsrf = cookies(await read(clash)).get('XSRF-TOKEN')!.value;
    await refusal(await bootstrap(clash, clashXsrf, { proof, reviewed: true }), 400, 'm365.bootstrap.identity-conflict');
    assert.equal(await db.m365SetupSession.count({ where: { firmId: laterFirm, installationId: 'production-2' } }), 0);
    assert.equal(await db.user.count({ where: { entraObjectId: laterOid } }), 0);
  } finally {
    await app?.close();
    await disconnect?.();
    await new Promise(done => issuer ? issuer.close(done) : done(undefined));
    await container.stop();
  }
});

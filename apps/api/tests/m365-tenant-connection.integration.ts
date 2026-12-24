import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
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

test('[AC-46] Microsoft 365 administration prepares only the configured tenant and saves reviewed setup labels', { timeout: process.platform === 'win32' ? 480_000 : process.env['RUN_ADMIN_PROJECT_PROGRESS_BROWSER'] === '1' ? 270_000 : 150_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withStartupTimeout(process.platform === 'win32' ? 240_000 : 120_000).withDatabase('auditsphere_m365_tenant').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let issuer: Server | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const tenantId = randomUUID(), clientId = randomUUID(), clientSecret = randomBytes(24).toString('base64url');
    const consentClientId = randomUUID(), consentSecret = randomBytes(24).toString('base64url');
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
        const identityLeg = form.get('client_id') === consentClientId;
        if (!pending || (identityLeg
          ? form.get('client_secret') !== consentSecret || form.get('redirect_uri') !== 'http://127.0.0.1/auth/m365-consent/identity-callback'
          : createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== pending.challenge)) {
          response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        codes.delete(form.get('code')!);
        const now = Math.floor(Date.now() / 1000);
        const idToken = signJwt({ iss: `${origin}/${tenantId}/v2.0`, aud: identityLeg ? consentClientId : clientId, tid: tenantId, nonce: pending.nonce, iat: now, exp: now + 600, ...pending.claims }, signing.privateKey);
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
    const uri = container.getConnectionUri();
    const env = {
      ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'false', DEV_AUTH_TOKEN: '', AUTH_PROVIDER: 'entra', NOTIFICATION_PROVIDER: 'disabled',
      M365_TENANT_ID: tenantId, M365_CLIENT_ID: consentClientId, M365_CLIENT_SECRET: consentSecret,
      M365_TENANT_CONSENT_ENABLED: 'true',
      ENTRA_WEB_CLIENT_ID: clientId, ENTRA_WEB_CLIENT_SECRET: clientSecret, ENTRA_WEB_REDIRECT_URI: 'http://127.0.0.1/auth/signin-oidc',
      ENTRA_WEB_AUTHORITY_ROOT: origin,
      SETUP_FIRM_ID: firmId, SETUP_FIRM_NAME: 'Installed Audit Firm', SETUP_INSTALLATION_ID: 'production-1',
      SETUP_BOOTSTRAP_PROOF_HASH: createHash('sha256').update(proof, 'utf8').digest('hex'),
      SETUP_INITIAL_ADMINISTRATOR_TENANT_ID: tenantId, SETUP_INITIAL_ADMINISTRATOR_OBJECT_ID: adminOid,
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, StaffSessionController, StaffSignInController, StaffSessionGuard, InstallationSetupController, PortfolioUiController, AdministrationController, TenantAdministrationUiController, TenantConsentCallbackController, readConfiguration } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    // Consent switched on without a separate Microsoft 365 application fails at start-up, not mid-consent.
    assert.throws(() => readConfiguration({ ...env, M365_CLIENT_ID: clientId }), /must not be the web sign-in application/);
    assert.throws(() => readConfiguration({ ...env, M365_TENANT_CONSENT_ENABLED: 'yes' }), /true or false/);

    app = await NestFactory.create((() => {
      class TenantModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, InstallationSetupController, PortfolioUiController, AdministrationController, TenantAdministrationUiController, TenantConsentCallbackController], providers: [StaffSessionGuard] })(TenantModule);
      return TenantModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/ui', 'api/setup/{*splat}', 'auth/{*splat}'] });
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
    const staff = async (oid: string) => {
      const signedIn = await signIn({ oid, name: 'Staff', preferred_username: `${oid}@example.test` });
      const cookie = `auditsphere_session=${cookies(signedIn).get('auditsphere_session')!.value}`;
      const session = await fetch(`${api}/api/ui/session`, { headers: { cookie } });
      assert.equal(session.status, 200);
      return { cookie, xsrf: cookies(session).get('XSRF-TOKEN')!.value };
    };

    // The deployment-approved identity binds the first administrator, which creates the firm's setup draft.
    const ticketResponse = await signIn({ oid: adminOid, name: 'First Admin', preferred_username: 'first.admin@example.test' });
    const ticket = `auditsphere_setup=${cookies(ticketResponse).get('auditsphere_setup')!.value}`;
    const setupXsrf = cookies(await fetch(`${api}/api/setup/session`, { headers: { cookie: ticket } })).get('XSRF-TOKEN')!.value;
    const bound = await fetch(`${api}/api/setup/bootstrap`, {
      method: 'POST', headers: { cookie: ticket, 'content-type': 'application/json', 'x-xsrf-token': setupXsrf }, body: JSON.stringify({ proof, reviewed: true }),
    });
    assert.equal(bound.status, 200);
    const draft = await db.m365SetupDraft.findFirstOrThrow({ where: { firmId } });
    assert.deepEqual([draft.revision, draft.state, draft.expectedTenantId, draft.accessProfile, draft.mailState, draft.recordsState],
      [1n, 'DRAFT', null, 'APP_MEDIATED', 'NOT_CONFIGURED', 'NOT_CONFIGURED']);
    const admin = await staff(adminOid);

    type Json = Record<string, any>;
    const get = async (path: string, who = admin) => fetch(`${api}/api/ui/administration/microsoft365${path}`, { headers: { cookie: who.cookie } });
    const post = (path: string, body: unknown, who = admin, xsrf = true) => fetch(`${api}/api/ui/administration/microsoft365${path}`, {
      method: 'POST', headers: { cookie: who.cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': who.xsrf } : {}) }, body: JSON.stringify(body),
    });
    const refusal = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal((await response.json() as { code: string }).code, code);
    };
    const workspace = async () => {
      const response = await get('');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return await response.json() as Json;
    };

    // 1. The workspace shows the configured tenant, the draft and the permission matrix before anything is prepared.
    let view = await workspace();
    assert.deepEqual([view.consentConfigured, view.directoryConfigured, view.simulation, view.preparationConfigured, view.configuredTenantId, view.mailAuthorizationEnrollmentAvailable],
      [true, false, false, true, tenantId, false]);
    assert.deepEqual(view.workspace.connection, { draftId: draft.id, expectedTenantId: null, draftState: 'DRAFT', connectionState: null, consentState: null,
      lastAttemptState: null, lastAttemptAt: null, directoryCapabilityState: 'NOT_VERIFIED', directoryLastCheckedAt: null });
    assert.deepEqual(view.workspace.capabilities.map((row: Json) => [row.capability, row.permission, row.enabled, row.state, row.diagnosticCode]), [
      ['SIGN_IN', 'openid profile email', true, 'VERIFIED', 'sign-in-configured'],
      ['DIRECTORY_READ', 'User.Read.All', false, 'DISABLED', 'capability-disabled'],
      ['SELECTED_SITE', 'Sites.Selected', true, 'NOT_VERIFIED', 'not-verified'],
      ['OUTBOUND_MAIL', 'Mail.Send', false, 'DISABLED', 'capability-disabled'],
      ['TENANT_USER_PROVISIONING', 'User.Create', false, 'DISABLED', 'capability-disabled'],
      ['GUEST_INVITATION', 'User.Invite.All', false, 'DISABLED', 'capability-disabled'],
      ['GROUP_MEMBERSHIP', 'GroupMember.ReadWrite.All', false, 'DISABLED', 'capability-disabled'],
    ]);
    assert.equal(view.workspace.draftRevision, '1');
    assert.equal(Object.values(view.workspace.setupProgress).some(Boolean), false);
    assert.deepEqual(view.workspace.setupMetadata, { tenantDisplayName: null, mailState: 'NOT_CONFIGURED', recordsState: 'NOT_CONFIGURED' });
    assert.equal(view.workspace.consentingAdministrator, null);

    // 2. Anyone other than the firm-wide Administrator is refused.
    const preparerOid = randomUUID();
    const preparer = await db.user.create({ data: { email: 'preparer@example.test', displayName: 'Preparer', role: 'PREPARER', tenantId, entraObjectId: preparerOid } });
    await db.roleGrant.create({ data: { userId: preparer.id, capability: 'ENGAGEMENT_READ', firmId, grantedBy: preparer.id, reason: 'test' } });
    const other = await staff(preparerOid);
    const administration = (path: string, who = admin) => fetch(api + '/api/ui/' + path, { headers: { cookie: who.cookie } });
    const progressHttp = await administration('administration/project-progress');
    assert.equal(progressHttp.status,200);
    assert.equal(progressHttp.headers.get('cache-control'),'no-store');
    const publication = await progressHttp.json() as Json;
    assert.deepEqual([publication.snapshot.modules,publication.snapshot.auditPhases,publication.snapshot.auditTasks],[[],[],[]]);
    assert.ok(!('ledgerSha256' in publication.snapshot) && !('sourceCommit' in publication.snapshot));
    const progressCards = publication.snapshot.tasks as { id:string; status:string }[];
    assert.ok(progressCards.length > 0);
    assert.equal(new Set(progressCards.map(card=>card.id)).size,progressCards.length);
    const completedCards = progressCards.filter(card=>card.status==='COMPLETED').length;
    const activeCards = progressCards.filter(card=>['IN_PROGRESS','IN_REVIEW'].includes(card.status)).length;
    const blockedCards = progressCards.filter(card=>card.status==='BLOCKED').length;
    assert.deepEqual([publication.snapshot.completed,publication.snapshot.active,publication.snapshot.pending,
      publication.snapshot.blocked,publication.snapshot.completionPercent],
      [completedCards,activeCards,progressCards.length-completedCards-activeCards-blockedCards,
        blockedCards,Math.floor(completedCards*100/progressCards.length)]);
    await refusal(await administration('administration/project-progress',other),403,'scope.denied');
    const reviewClient = await db.client.create({ data: { firmId, name: 'Offboarding grant fixture' } });
    const reviewEngagement = await db.engagement.create({ data: { firmId, clientId: reviewClient.id, name: 'Grant review' } });
    const disabled = await db.user.create({ data: { email: 'disabled-review@example.test', active: false, role: 'PREPARER' } });
    const grant = { firmId, clientId: reviewClient.id, capability: 'ENGAGEMENT_READ', grantedBy: preparer.id };
    const scheduledUser = await db.user.create({ data: { displayName: 'Scheduled staff', email: 'scheduled@example.test', role: 'PREPARER' } });
    const future = new Date(Date.now() + 3_600_000);
    const previous = new Date(Date.now() - 120000);
    await db.roleGrant.createMany({ data: [
      { ...grant, userId: scheduledUser.id, grantedAt: future },
      { ...grant, userId: scheduledUser.id, engagementId: reviewEngagement.id, grantedAt: future },
      { ...grant, userId: disabled.id, engagementId: reviewEngagement.id, capability: 'FIELDWORK_WRITE', grantedAt: future },
      { ...grant, userId: disabled.id },
      { ...grant, userId: disabled.id, engagementId: reviewEngagement.id },
      { ...grant, userId: preparer.id, grantedAt: previous, expiresAt: new Date(Date.now() - 60000) },
      { ...grant, userId: preparer.id, engagementId: reviewEngagement.id, revokedAt: new Date(), revokedBy: preparer.id, grantedAt: previous },
    ] });
    const outsiderFirm = await db.firm.create({ data: { name: 'Unrelated firm' } });
    const secondClient = await db.client.create({ data: { firmId, name: 'Offboarding second fixture' } });
    const futureClient = await db.client.create({ data: { firmId, name: 'Offboarding future only' } });
    const futureStaff = Array.from({ length: 26 }, (_, i) => ({
      id: randomUUID(), displayName: 'Upcoming ' + i, email: 'upcoming-' + i + '@example.test', role: 'PREPARER' as const,
    }));
    await db.user.createMany({ data: futureStaff });
    await db.roleGrant.createMany({ data: futureStaff.map(user => ({
      ...grant, clientId: futureClient.id, userId: user.id, grantedAt: future,
    })) });
    const outsideClient = await db.client.create({ data: { firmId: outsiderFirm.id, name: 'Outside access fixture' } });
    const portal = await db.portalUser.create({ data: { email: 'offboarding-portal@example.test' } });
    const inactive = await db.portalUser.create({ data: { email: 'offboarding-disabled@example.test', active: false } });
    const membership = async (client: { id: string; firmId: string }, portalUserId: string) => {
      const engagement = await db.engagement.create({ data: { clientId: client.id, firmId: client.firmId, name: 'Portal review' } });
      return { firmId: client.firmId, clientId: client.id, engagementId: engagement.id, portalUserId };
    };
    const pending = await membership(reviewClient, portal.id);
    await db.portalMembership.createMany({ data: [
      pending,
      { ...await membership(reviewClient, portal.id), advanceClearedAt: previous, releasedAt: previous, archivedAt: previous },
      { ...pending, portalUserId: inactive.id },
      { ...await membership(secondClient, portal.id), revokedAt: previous },
      await membership(outsideClient, portal.id),
    ] });
    // An assignment survives grant expiry or revocation. A member without grants or
    // a firm identity must contribute to the aggregate without entering the directory.
    const unlisted = await db.user.create({ data: { email: 'membership-only@example.test', role: 'PREPARER' } });
    const external = await db.engagement.create({ data: { firmId: outsiderFirm.id, clientId: outsideClient.id, name: 'Other firm' } });
    const history = Array.from({ length: 26 }, (_, i) => ({ id: randomUUID(), firmId, clientId: futureClient.id, name: 'History ' + i }));
    await db.engagement.createMany({ data: history });
    await db.membership.createMany({ data: [
      { firmId, clientId: reviewClient.id, engagementId: reviewEngagement.id, userId: preparer.id },
      { firmId, clientId: reviewClient.id, engagementId: reviewEngagement.id, userId: disabled.id },
      { firmId, clientId: reviewClient.id, engagementId: reviewEngagement.id, userId: scheduledUser.id },
      { firmId: outsiderFirm.id, clientId: outsideClient.id, engagementId: external.id, userId: unlisted.id },
      ...history.map(row => ({ firmId, clientId: futureClient.id, engagementId: row.id, userId: unlisted.id })),
    ] });
    for (const name of ['Current', 'Changed']) {
      const email = name.toLowerCase() + '-invite@example.test';
      const recipient = await db.user.create({ data: { displayName: name + ' recipient', email, role: 'PREPARER' } });
      const issued = await db.roleGrant.create({ data: { firmId, userId: recipient.id, capability: 'ENGAGEMENT_READ', grantedBy: preparer.id } });
      const now = new Date();
      await db.userAccessInvitation.create({ data: { id: randomUUID(), firmId, userId: recipient.id, roleGrantId: issued.id,
        recipientEmail: name === 'Current' ? email : 'prior-address@example.test', destinationPath: '/auth/landing',
        deliveryState: 'NOT_SENT', createdAt: now, updatedAt: now } });
    }
    const reviewResponse = await administration('administration/access');
    assert.equal(reviewResponse.status, 200);
    assert.equal(reviewResponse.headers.get('cache-control'), 'no-store');
    const accessReview = await reviewResponse.json();
    const scheduledRow = accessReview.users.find((u: { userId: string }) => u.userId === scheduledUser.id);
    assert.equal(scheduledRow.auditSphereStatus, 'NO_ACCESS');
    assert.equal(scheduledRow.access.length, 2);
    const review = accessReview.offboarding;
    assert.deepEqual(review.clients, [
      { clientId: reviewClient.id, holders: 1, scheduledHolders: 2, staffMemberships: 3, unrevokedPortalMemberships: 3 },
      { clientId: secondClient.id, holders: 0, scheduledHolders: 0, staffMemberships: 0, unrevokedPortalMemberships: 0 },
      { clientId: futureClient.id, holders: 0, scheduledHolders: 26, staffMemberships: 26, unrevokedPortalMemberships: 0 },
    ].sort((a, b) => a.clientId.localeCompare(b.clientId)));
    assert.equal(accessReview.engagements.find((e: { id: string }) => e.id === reviewEngagement.id).staffMemberships, 3);
    for (const privateValue of [unlisted.id, unlisted.email, external.id, outsideClient.id])
      assert.equal(JSON.stringify(accessReview).includes(privateValue), false);
    const portalRows = accessReview.engagements.filter((e: { name: string }) => e.name === 'Portal review');
    assert.deepEqual(portalRows.map((e: { unrevokedPortalMemberships: number }) => e.unrevokedPortalMemberships).sort(), [0, 1, 2]);
    assert.equal(JSON.stringify(accessReview).includes(portal.email), false);
    assert.equal(JSON.stringify(accessReview).includes(inactive.id), false);
    assert.ok(Number.isFinite(Date.parse(review.assessedAt)));
    await refusal(await administration('administration/access', other), 403, 'scope.denied');
    if (process.env['RUN_ADMIN_PROJECT_PROGRESS_BROWSER'] === '1') {
      await new Promise<void>((done,reject)=>{
        const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/admin-project-progress.config.ts'],{
          stdio:'inherit',env:{...process.env,ADMIN_PROJECT_PROGRESS_ORIGIN:api,
            ADMIN_PROJECT_PROGRESS_ADMIN_COOKIE:admin.cookie,ADMIN_PROJECT_PROGRESS_STAFF_COOKIE:other.cookie},
        });
        child.once('error',reject);
        child.once('exit',code=>code===0?done():reject(new Error('Admin project progress Chromium check failed.')));
      });
    }
    assert.equal(await db.portalMembership.count({ where: { firmId, clientId: reviewClient.id, revokedAt: null } }), 3);
    await db.portalMembership.updateMany({ where: pending, data: { revokedAt: new Date() } });
    await db.roleGrant.updateMany({ where: { firmId, clientId: reviewClient.id, userId: scheduledUser.id },
      data: { revokedAt: new Date(), revokedBy: preparer.id } });
    const afterRevocation = await (await administration('administration/access')).json();
    assert.equal(afterRevocation.engagements.find((e: { id: string }) => e.id === pending.engagementId).unrevokedPortalMemberships, 1);
    const refreshed = afterRevocation.offboarding;
    assert.equal(refreshed.clients.find((row: { clientId: string }) => row.clientId === reviewClient.id).staffMemberships, 3);
    assert.equal(refreshed.clients.find((row: { clientId: string }) => row.clientId === reviewClient.id).scheduledHolders, 1);
    assert.equal(refreshed.clients.find((row: { clientId: string }) => row.clientId === reviewClient.id).unrevokedPortalMemberships, 2);
    const seedOperation = async (owner: string, state: string) => {
      const client = await db.client.create({ data: { firmId: owner, name: 'Synthetic operations client' } });
      const engagement = await db.engagement.create({ data: { clientId: client.id, firmId: owner, name: 'Synthetic planning' } });
      return db.backgroundOperation.create({ data: {
        id: randomUUID(), firmId: owner, clientId: client.id, engagementId: engagement.id, type: 'SyntheticImport',
        state, startedAt: new Date('2026-01-01'),
        ...(state === 'FAILED' ? { errorCode: 'IMPORT_FAILED', failedAt: new Date() }
          : state === 'UNKNOWN' ? { unknownCode: 'TIMEOUT' }
            : { result: { hidden: 'private-payload' }, completedAt: new Date() }),
      } });
    };
    const outside = await seedOperation(outsiderFirm.id, 'FAILED');
    const failed = await seedOperation(firmId, 'FAILED');
    const uncertain = await seedOperation(firmId, 'UNKNOWN');
    await seedOperation(firmId, 'COMPLETED');
    // A role label alone does not expose the tracker. Keep the scoped grant alive so
    // withdrawing the broad grant tests authorization, not loss of the staff session.
    const scopedOid = randomUUID();
    const scopedAdmin = await db.user.create({ data: { email: 'scoped-tracker@example.test', displayName: 'Scoped tracker fixture',
      role: 'ADMIN', tenantId, entraObjectId: scopedOid } });
    await db.roleGrant.create({ data: { userId: scopedAdmin.id, capability: 'ENGAGEMENT_READ', firmId,
      clientId: uncertain.clientId, grantedBy: preparer.id, reason: 'Scoped tracker fixture' } });
    const limited = await staff(scopedOid);
    await refusal(await administration('administration/project-progress', limited), 403, 'scope.denied');
    await refusal(await administration('administration/access', limited), 403, 'scope.denied');
    const promotion = await db.roleGrant.create({ data: { userId: scopedAdmin.id, capability: 'ENGAGEMENT_READ', firmId,
      grantedBy: preparer.id, reason: 'Temporary broad tracker fixture' } });
    assert.equal((await administration('administration/project-progress', limited)).status, 200);
    await db.roleGrant.update({ where: { id: promotion.id }, data: { revokedAt: new Date(), revokedBy: preparer.id } });
    await refusal(await administration('administration/access', limited), 403, 'scope.denied');
    await refusal(await administration('administration/project-progress', limited), 403, 'scope.denied');

    for (const path of ['administration/overview', 'administration/runtime', 'administration/access',
      'administration/role-catalogue', 'operations', 'operations/discovery']) {
      await refusal(await administration(path, other), 403, 'scope.denied');
      const reply = await administration(path);
      assert.equal(reply.status, 200, path + ' ' + await reply.clone().text());
      assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
      const result = await reply.json();
      assert.ok(!JSON.stringify(result).includes(outside.id));
      assert.ok(!JSON.stringify(result).includes('private-payload'));
      if (path === 'administration/access') assert.ok(result.users.some((u: { userId: string }) => u.userId === preparer.id));
      if (path === 'administration/runtime') assert.deepEqual([result.safetyStateRecorded, result.operatingMode, result.deploymentEpoch], [true, 'LOCAL_ONLY', '1']);
      if (path === 'administration/overview') {
        assert.equal(result.tenantId, tenantId);
        assert.equal(result.progress.find((s: { key: string }) => s.key === 'consent').state, 'PENDING');
      }
    }
    const discovery = 'operations/discovery?';
    await refusal(await administration(discovery + 'operationId=' + outside.id), 403, 'scope.denied');
    await refusal(await administration(discovery + 'pageSize=51'), 400, 'operations.invalid');
    const firstPage = await (await administration(discovery + 'pageSize=1')).json();
    assert.ok(firstPage.nextCursor);
    const secondPage = await (await administration(discovery + 'pageSize=1&cursor=' + firstPage.nextCursor)).json();
    assert.deepEqual([firstPage.operations[0].id, secondPage.operations[0].id].sort(), [failed.id, uncertain.id].sort());
    assert.equal(secondPage.nextCursor, null);
    await refusal(await administration(discovery + 'state=DEAD_LETTER&cursor=' + firstPage.nextCursor), 400, 'operations.invalid');
    const byId = await (await administration(discovery + 'operationId=' + uncertain.id)).json();
    assert.equal(byId.operations[0].status, 'RESULT_UNCERTAIN');
    await refusal(await get('', other), 403, 'scope.denied');
    await refusal(await post('/prepare', { draftId: draft.id, expectedRevision: '1', reviewed: true }, other), 403, 'scope.denied');

    // 3. Preparing needs the anti-forgery token, a review and the current revision.
    await refusal(await post('/prepare', { draftId: draft.id, expectedRevision: '1', reviewed: true }, admin, false), 403, 'csrf.invalid');
    await refusal(await post('/prepare', { draftId: draft.id, expectedRevision: 'one', reviewed: true }), 400, 'request.invalid');
    await refusal(await post('/prepare', { draftId: draft.id, expectedRevision: '1', reviewed: false }), 400, 'review.required');
    await refusal(await post('/prepare', { draftId: draft.id, expectedRevision: '2', reviewed: true }), 409, 'revision.stale');
    await refusal(await post('/prepare', { draftId: randomUUID(), expectedRevision: '1', reviewed: true }), 403, 'scope.denied');
    // The everyday database login reads the setup but cannot change it. The administrator is told to ask the operator (D33).
    delete process.env.REQUEST_LOGIN;
    assert.equal((await get('')).status, 200);
    await refusal(await post('/prepare', { draftId: draft.id, expectedRevision: '1', reviewed: true }), 400, 'setup.operator-required');
    process.env.REQUEST_LOGIN = 'auditsphere_setup';
    assert.equal(await db.m365ConnectionRevision.count(), 0);

    // 4. The reviewed revision records the configured tenant and a consent-required connection; credentials appear by name only.
    const prepared = await post('/prepare', { draftId: draft.id, expectedRevision: '1', reviewed: true });
    assert.equal(prepared.status, 200);
    const connectionId = (await prepared.json() as { value: string }).value;
    const connection = await db.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } });
    assert.deepEqual([connection.revision, connection.tenantId, connection.state, connection.consentState, connection.cloudProfile, connection.loginClientIdReference, connection.runtimeCredentialReference],
      [1n, tenantId, 'CONSENT_REQUIRED', 'REQUIRED', 'PUBLIC', 'configuration:ENTRA_WEB_CLIENT_ID', 'configuration:M365_CLIENT_ID']);
    view = await workspace();
    assert.deepEqual([view.workspace.connection.expectedTenantId, view.workspace.connection.draftState, view.workspace.connection.connectionState, view.workspace.connection.consentState],
      [tenantId, 'CONSENT_REQUIRED', 'CONSENT_REQUIRED', 'REQUIRED']);
    assert.equal(view.workspace.draftRevision, '3');
    assert.deepEqual([view.workspace.setupProgress.tenantRecorded, view.workspace.setupProgress.connectionPrepared, view.workspace.setupProgress.consentVerified],
      [true, true, false]);
    // Preparing again for the same credentials keeps the one connection.
    const again = await post('/prepare', { draftId: draft.id, expectedRevision: '3', reviewed: true });
    assert.equal((await again.json() as { value: string }).value, connectionId);
    assert.equal(await db.m365ConnectionRevision.count(), 1);

    // 5. Local labels are saved only from an exact review of the current values, once per request.
    let revision = (await workspace()).workspace.draftRevision as string;
    const requestId = randomUUID();
    const edit = { requestId, draftId: draft.id, expectedRevision: revision, fields: { tenantDisplayName: '  Contoso Audit  ', mailState: 'CONFIGURED', recordsState: 'NOT_CONFIGURED' } };
    await refusal(await post('/setup/preview', { ...edit, fields: { ...edit.fields, tenantDisplayName: 'Bad\u0007name' } }), 400, 'm365.setup.review');
    await refusal(await post('/setup/preview', { ...edit, fields: { ...edit.fields, mailState: 'ON' } }), 400, 'm365.setup.review');
    await refusal(await post('/setup/preview', { ...edit, expectedRevision: '1' }), 409, 'revision.stale');
    const previewed = await post('/setup/preview', edit);
    assert.equal(previewed.status, 200);
    const preview = (await previewed.json() as { value: Json }).value;
    assert.equal(preview.requestId, requestId);
    assert.deepEqual(preview.fields, { tenantDisplayName: 'Contoso Audit', mailState: 'CONFIGURED', recordsState: 'NOT_CONFIGURED' });
    assert.deepEqual(preview.before, { tenantDisplayName: null, mailState: 'NOT_CONFIGURED', recordsState: 'NOT_CONFIGURED' });
    assert.match(preview.requestHash, /^[0-9a-f]{64}$/);
    assert.match(preview.reviewBasis, /^[0-9a-f]{64}$/);
    await refusal(await post('/setup/commands', { ...preview, reviewed: false }), 400, 'm365.setup.review');
    await refusal(await post('/setup/commands', { ...preview, requestHash: 'a'.repeat(64), reviewed: true }), 400, 'm365.setup.review');
    await refusal(await post('/setup/commands', { ...preview, reviewBasis: 'b'.repeat(64), reviewed: true }), 409, 'revision.stale');
    const missing = await get(`/setup/receipts/${requestId}?requestHash=${preview.requestHash}`);
    assert.deepEqual(await missing.json(), { found: false, receipt: null });
    const saved = await post('/setup/commands', { ...preview, reviewed: true });
    assert.equal(saved.status, 200);
    const receipt = (await saved.json() as { value: Json }).value;
    assert.deepEqual([receipt.requestId, receipt.draftId, receipt.requestHash, receipt.appliedRevision, receipt.previousFingerprint],
      [requestId, draft.id, preview.requestHash, (BigInt(revision) + 1n).toString(), preview.reviewBasis]);
    assert.match(receipt.recordedAt, /Z$/);
    const replay = await post('/setup/commands', { ...preview, reviewed: true });
    assert.deepEqual((await replay.json() as { value: Json }).value, receipt);
    const found = await get(`/setup/receipts/${requestId}?requestHash=${preview.requestHash}`);
    assert.deepEqual(await found.json(), { found: true, receipt });
    await refusal(await get(`/setup/receipts/${requestId}?requestHash=${'c'.repeat(64)}`), 400, 'm365.setup.review');
    view = await workspace();
    assert.deepEqual(view.workspace.setupMetadata, { tenantDisplayName: 'Contoso Audit', mailState: 'CONFIGURED', recordsState: 'NOT_CONFIGURED' });
    assert.equal(view.workspace.draftRevision, receipt.appliedRevision);
    const event = await db.m365AdministrationEvent.findFirstOrThrow({ where: { firmId, operation: 'TENANT_SETUP_METADATA_SAVED' } });
    assert.deepEqual([event.result, event.setupRequestId, event.oldState], ['SAVED_LOCAL_METADATA', requestId, preview.reviewBasis]);
    // A review made before the save no longer matches.
    revision = view.workspace.draftRevision;
    await refusal(await post('/setup/commands', { ...preview, requestId: randomUUID(), reviewed: true }), 400, 'm365.setup.review');

    // 6. Consent starts only from a reviewed request, at the configured tenant's admin-consent endpoint.
    await refusal(await post('/connect', { draftId: draft.id, reviewed: false }), 400, 'gate.blocked');
    await refusal(await post('/connect', { draftId: draft.id, reviewed: true }, other), 403, 'scope.denied');
    await refusal(await post('/connect', { draftId: randomUUID(), reviewed: true }), 403, 'scope.denied');
    const connect = async () => {
      const response = await post('/connect', { draftId: draft.id, reviewed: true });
      assert.equal(response.status, 200);
      const redirect = new URL((await response.json() as { value: { redirect: string } }).value.redirect);
      assert.equal(`${redirect.origin}${redirect.pathname}`, `${origin}/${tenantId}/v2.0/adminconsent`);
      assert.deepEqual([redirect.searchParams.get('client_id'), redirect.searchParams.get('scope'), redirect.searchParams.get('redirect_uri')],
        [consentClientId, 'https://graph.microsoft.com/.default', 'http://127.0.0.1/auth/m365-consent/callback']);
      return redirect.searchParams.get('state')!;
    };
    const callback = (query: string, cookie: string | null = admin.cookie) =>
      fetch(`${api}/auth/m365-consent/callback?${query}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
    const identityCallback = (query: string) =>
      fetch(`${api}/auth/m365-consent/identity-callback?${query}`, { redirect: 'manual', headers: { cookie: admin.cookie } });
    const page = '/ui/app/administration/microsoft365/tenant-connection';

    // A declined consent is recorded as denied, and the state cannot be used again.
    const declined = await connect();
    const declinedAttempt = await db.m365TenantConsentAttempt.findFirstOrThrow({ where: { stateHash: createHash('sha256').update(declined).digest('hex') } });
    assert.equal((await callback(`state=${declined}&tenant=${tenantId}`, null)).status, 403);
    assert.equal((await callback(`state=${declined}&state=${declined}&tenant=${tenantId}&admin_consent=True`)).headers.get('location'), `${page}?result=blocked`);
    const refusedConsent = await callback(`state=${declined}&tenant=${tenantId}&error=access_denied`);
    assert.equal(refusedConsent.headers.get('location'), `${page}?result=blocked`);
    assert.equal(refusedConsent.headers.get('referrer-policy'), 'no-referrer');
    assert.equal((await db.m365TenantConsentAttempt.findUniqueOrThrow({ where: { id: declinedAttempt.id } })).state, 'DENIED');
    assert.equal((await callback(`state=${declined}&tenant=${tenantId}&admin_consent=True`)).headers.get('location'), `${page}?result=blocked`);

    // A consent callback from another tenant is denied and consumes the state; the connection stays unconsented.
    const foreignTenant = randomUUID();
    const wrongTenantState = await connect();
    const wrongTenantAttempt = await db.m365TenantConsentAttempt.findFirstOrThrow({ where: { stateHash: createHash('sha256').update(wrongTenantState).digest('hex') } });
    const wrongTenantCallback = await callback(`state=${wrongTenantState}&tenant=${foreignTenant}&admin_consent=True`);
    assert.equal(wrongTenantCallback.headers.get('location'), `${page}?result=blocked`);
    assert.equal(wrongTenantCallback.headers.get('cache-control'), 'no-store');
    const wrongTenantRow = await db.m365TenantConsentAttempt.findUniqueOrThrow({ where: { id: wrongTenantAttempt.id } });
    assert.deepEqual([wrongTenantRow.state, wrongTenantRow.returnedTenantId, wrongTenantRow.consentingTenantId], ['DENIED', foreignTenant, null]);
    assert.equal((await db.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } })).consentState, 'REQUIRED');
    assert.equal((await callback(`state=${wrongTenantState}&tenant=${tenantId}&admin_consent=True`)).headers.get('location'), `${page}?result=blocked`);

    // A granted consent continues to a nonce-bound sign-in at the same tenant.
    const granted = await connect();
    const challengeResponse = await callback(`state=${granted}&tenant=${tenantId.toUpperCase()}&admin_consent=True`);
    assert.equal(challengeResponse.status, 302);
    const challenge = new URL(challengeResponse.headers.get('location')!);
    assert.equal(`${challenge.origin}${challenge.pathname}`, `${origin}/${tenantId}/oauth2/v2.0/authorize`);
    assert.deepEqual([challenge.searchParams.get('client_id'), challenge.searchParams.get('response_type'), challenge.searchParams.get('scope'), challenge.searchParams.get('redirect_uri')],
      [consentClientId, 'code', 'openid profile', 'http://127.0.0.1/auth/m365-consent/identity-callback']);
    const attempt = await db.m365TenantConsentAttempt.findFirstOrThrow({ where: { stateHash: createHash('sha256').update(granted).digest('hex') } });
    assert.equal(attempt.state, 'IDENTITY_PENDING');
    assert.notEqual(attempt.nonceHash, challenge.searchParams.get('nonce'));
    view = await workspace();
    assert.equal(view.workspace.connection.lastAttemptState, 'IDENTITY_PENDING');
    assert.equal(view.workspace.consentingAdministrator, null);

    // A sign-in that answers a different nonce is rejected, and that attempt is spent.
    const wrongCode = randomBytes(16).toString('hex');
    codes.set(wrongCode, { challenge: '', nonce: 'another-nonce', claims: { oid: adminOid } });
    assert.equal((await identityCallback(`state=${challenge.searchParams.get('state')}&code=${wrongCode}`)).headers.get('location'), `${page}?result=identity-blocked`);
    assert.equal((await db.m365TenantConsentAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).state, 'DENIED');
    assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, operation: 'TENANT_CONSENT_IDENTITY_REJECTED' } }), 1);
    assert.equal((await db.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } })).consentState, 'REQUIRED');

    // The matching administrator sign-in verifies consent, records tenant evidence and a capability check.
    const second = await connect();
    const secondChallenge = new URL((await callback(`state=${second}&tenant=${tenantId}&admin_consent=True`)).headers.get('location')!);
    // An identity token issued for another tenant fails the tid check, so that attempt is spent and cannot verify.
    const wrongTenantCode = randomBytes(16).toString('hex');
    codes.set(wrongTenantCode, { challenge: '', nonce: secondChallenge.searchParams.get('nonce')!, claims: { oid: adminOid, tid: foreignTenant } });
    assert.equal((await identityCallback(`state=${secondChallenge.searchParams.get('state')}&code=${wrongTenantCode}`)).headers.get('location'), `${page}?result=identity-blocked`);
    assert.equal((await db.m365TenantConsentAttempt.findFirstOrThrow({ where: { stateHash: createHash('sha256').update(second).digest('hex') } })).state, 'DENIED');
    assert.equal((await db.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } })).consentState, 'REQUIRED');
    assert.equal(await db.m365IntegrationVerificationEvidence.count({ where: { firmId, resourceKind: 'TENANT', operation: 'CONSENT' } }), 0);
    const third = await connect();
    const thirdChallenge = new URL((await callback(`state=${third}&tenant=${tenantId}&admin_consent=True`)).headers.get('location')!);
    const goodCode = randomBytes(16).toString('hex');
    codes.set(goodCode, { challenge: '', nonce: thirdChallenge.searchParams.get('nonce')!, claims: { oid: adminOid } });
    const verifiedResponse = await identityCallback(`state=${thirdChallenge.searchParams.get('state')}&code=${goodCode}`);
    assert.equal(verifiedResponse.headers.get('location'), `${page}?result=verified`);
    assert.equal(verifiedResponse.headers.get('cache-control'), 'no-store');
    const verifiedAttempt = await db.m365TenantConsentAttempt.findFirstOrThrow({ where: { state: 'CONSENT_VERIFIED' } });
    assert.deepEqual([verifiedAttempt.consentingTenantId, verifiedAttempt.consentingObjectId], [tenantId, adminOid]);
    assert.equal((await db.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } })).consentState, 'VERIFIED');
    const evidence = await db.m365IntegrationVerificationEvidence.findFirstOrThrow({ where: { firmId, resourceKind: 'TENANT', operation: 'CONSENT' } });
    assert.deepEqual([evidence.result, evidence.resourceId, evidence.identityReference], ['PASS', tenantId, adminOid]);
    assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, operation: 'CAPABILITIES_VERIFIED' } }), 1);
    assert.equal((await identityCallback(`state=${thirdChallenge.searchParams.get('state')}&code=${goodCode}`)).headers.get('location'), `${page}?result=identity-blocked`);
    view = await workspace();
    assert.deepEqual(view.workspace.consentingAdministrator.objectId, adminOid);
    assert.deepEqual([view.workspace.connection.consentState, view.workspace.connection.lastAttemptState], ['VERIFIED', 'CONSENT_VERIFIED']);
    assert.deepEqual([view.workspace.setupProgress.consentEvidenceRecorded, view.workspace.setupProgress.consentVerified], [true, true]);
    const checked = await post('/verify', {});
    assert.equal(checked.status, 200);
    const statuses = (await checked.json() as { value: Json[] }).value;
    assert.deepEqual(statuses.map(row => row.state), ['VERIFIED', 'DISABLED', 'NOT_VERIFIED', 'DISABLED', 'DISABLED', 'DISABLED', 'DISABLED']);
    await refusal(await post('/verify', {}, other), 403, 'scope.denied');
    revision = (await workspace()).workspace.draftRevision;

    // 7. A protected draft cannot be prepared or edited in place.
    await db.m365SetupDraft.update({ where: { id: draft.id }, data: { state: 'ACTIVE', updatedAt: new Date() } });
    await refusal(await post('/prepare', { draftId: draft.id, expectedRevision: revision, reviewed: true }), 400, 'protected-state.denied');
    await refusal(await post('/setup/preview', { ...edit, requestId: randomUUID(), expectedRevision: revision }), 400, 'protected-state.denied');

    // 8. History and evidence are retained; consent attempts and verified consent only move forward.
    await assert.rejects(db.m365AdministrationEvent.update({ where: { id: event.id }, data: { reason: 'changed' } }), /retained unchanged/);
    await assert.rejects(db.m365AdministrationEvent.delete({ where: { id: event.id } }), /retained unchanged/);
    await assert.rejects(db.m365SetupDraft.delete({ where: { id: draft.id } }), /drafts are retained/);
    await assert.rejects(db.m365SetupDraft.update({ where: { id: draft.id }, data: { revision: 1n } }), /retained unchanged/);
    const manualAttempt = await db.m365TenantConsentAttempt.create({ data: {
      id: randomUUID(), firmId, setupDraftId: draft.id, initiatedByUserId: preparer.id, initiatingSessionGeneration: '0', initiatorObjectId: adminOid,
      expectedTenantId: tenantId, applicationClientId: env.M365_CLIENT_ID, stateHash: 'd'.repeat(64), createdAt: new Date(), expiresAt: new Date(Date.now() + 600_000),
    } });
    await assert.rejects(db.m365TenantConsentAttempt.update({ where: { id: manualAttempt.id }, data: { state: 'CONSENT_VERIFIED' } }), /move forward only|check constraint/);
    await assert.rejects(db.m365TenantConsentAttempt.delete({ where: { id: manualAttempt.id } }), /attempts are retained/);
    await assert.rejects(db.m365ConnectionRevision.update({ where: { id: connectionId }, data: { consentState: 'REQUIRED' } }), /retained unchanged/);
    const verification = await db.m365TenantCapabilityVerification.create({ data: {
      id: randomUUID(), firmId, connectionRevisionId: connectionId, tenantId, capability: 'SELECTED_SITE', permission: 'Sites.Selected',
      state: 'VERIFIED', diagnosticCode: 'verified', observedByUserId: preparer.id, observedAt: new Date(),
    } });
    await assert.rejects(db.m365TenantCapabilityVerification.update({ where: { id: verification.id }, data: { state: 'FAILED' } }), /retained unchanged/);
    const finance = await db.user.create({ data: { email: 'finance@example.test', displayName: 'Finance', role: 'BILLING',
      tenantId, entraObjectId: randomUUID() } });
    await db.roleGrant.create({ data: { userId: finance.id, firmId, capability: 'PRACTICE_READ', grantedBy: preparer.id } });
    const proposed = { userId: finance.id, role: 'FinanceManager', scopeKind: 'CLIENT', clientId: failed.clientId,
      groupId: null, engagementId: null, effectiveFrom: null, expiresAt: null, replacesGrantId: null,
      reason: 'Synthetic finance assignment', confirmScopeExpansion: false };
    const changeAccess = (action: string, body: unknown, who = admin) =>
      fetch(api + '/api/ui/administration/access/' + action, { method: 'POST',
        headers: { cookie: who.cookie, 'content-type': 'application/json', 'x-xsrf-token': who.xsrf }, body: JSON.stringify(body) });
    const reviewedChange = async (patch: Record<string, unknown>, blocked = false) => {
      const request = { ...proposed, ...patch };
      const response = await changeAccess('preview', request);
      assert.equal(response.status, 200, await response.clone().text());
      const { value } = await response.json() as { value: { digest: string; review: { blockingReasons: string[] } } };
      assert.equal(value.review.blockingReasons.length > 0, blocked, JSON.stringify(value.review));
      return { request: { ...request, confirmScopeExpansion: true }, reviewDigest: value.digest, reviewed: true };
    };
    await refusal(await changeAccess('preview', proposed, other), 403, 'scope.denied');
    await refusal(await changeAccess('preview', { ...proposed, userId: randomUUID() }), 403, 'scope.denied');
    for (const patch of [{ role: 'Administrator' }, { clientId: outside.clientId }, { expiresAt: new Date().toISOString() },
      { scopeKind: 'GROUP', groupId: randomUUID() }])
      await refusal(await changeAccess('assign', await reviewedChange(patch, true)), 400, 'roles.blocked');
    const heldClient = await db.client.create({ data: { firmId, name: 'Synthetic conflict' } });
    const beforeHold = await reviewedChange({ clientId: heldClient.id });
    await db.clientAcceptanceClearance.create({ data: { id: randomUUID(), firmId, clientId: heldClient.id,
      area: 'Independence', status: 'HOLD', specialistName: 'Synthetic specialist', createdAt: new Date() } });
    await refusal(await changeAccess('assign', beforeHold), 409, 'revision.stale');
    await refusal(await changeAccess('assign', await reviewedChange({ clientId: heldClient.id }, true)), 400, 'roles.blocked');
    const reviewed = await reviewedChange({});
    await refusal(await changeAccess('assign', { ...reviewed, request: { ...reviewed.request, reason: 'Different purpose' } }),
      409, 'revision.stale');
    const stale = await reviewedChange({ clientId: uncertain.clientId });
    const assign = async (body: unknown) => {
      const response = await changeAccess('assign', body);
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json() as { value: { grantId: string; replaced: boolean } }).value;
    };
    const [createdGrant, repeatedGrant] = await Promise.all([assign(reviewed), assign(reviewed)]);
    assert.deepEqual(repeatedGrant, createdGrant);
    assert.equal(await db.securityEvent.count({ where: { action: 'ACCESS_GRANT_ASSIGNED',
      detail: { path: ['grantId'], equals: createdGrant.grantId } } }), 1);
    await refusal(await changeAccess('assign', stale), 409, 'revision.stale');
    await reviewedChange({ role: 'FinanceReviewer' }, true);
    const replacement = await assign(await reviewedChange({ replacesGrantId: createdGrant.grantId, clientId: uncertain.clientId }));
    assert.equal(replacement.replaced, true);
    await refusal(await changeAccess('assign', reviewed), 409, 'revision.stale');
    assert.ok((await db.roleGrant.findUniqueOrThrow({ where: { id: createdGrant.grantId } })).revokedAt);
    const grantsAfter = await db.roleGrant.findMany({ where: { userId: finance.id, capability: 'PRACTICE_MANAGE', revokedAt: null } });
    assert.deepEqual(grantsAfter.map(g => g.clientId), [uncertain.clientId]);
    // Revocation preserves grant history and must not switch a session to another firm.
    const reason = 'End of synthetic assignment';
    const revoke = (grantId: string, who = admin, reviewed = true, xsrf = true) =>
      fetch(api + '/api/ui/administration/access/revoke', { method: 'POST',
        headers: { cookie: who.cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': who.xsrf } : {}) },
        body: JSON.stringify({ grantId, reason, reviewed, groupGrant: false }) });
    const localGrant = await db.roleGrant.findFirstOrThrow({ where: { firmId, userId: preparer.id } });
    const own = await db.roleGrant.findFirstOrThrow({ where: { firmId, user: { entraObjectId: adminOid } } });
    const foreign = await db.roleGrant.create({ data: { userId: preparer.id, capability: 'ENGAGEMENT_READ',
      firmId: outsiderFirm.id, grantedBy: preparer.id, reason: 'Other firm' } });
    await refusal(await revoke(localGrant.id, admin, true, false), 403, 'csrf.invalid');
    await refusal(await revoke(localGrant.id, other), 403, 'scope.denied');
    await refusal(await revoke(localGrant.id, admin, false), 400, 'review.required');
    await refusal(await revoke(own.id), 400, 'roles.self-admin-change');
    await refusal(await revoke(foreign.id), 403, 'scope.denied');
    const attempts = await Promise.all([revoke(localGrant.id), revoke(localGrant.id)]);
    for (const response of attempts) {
      assert.equal(response.status, 200, await response.clone().text());
      assert.deepEqual(await response.json(), { value: true });
    }
    const retainedGrant = await db.roleGrant.findUniqueOrThrow({ where: { id: localGrant.id } });
    assert.equal(retainedGrant.reason, 'test');
    assert.equal(retainedGrant.revokedBy, own.userId);
    assert.equal((await db.roleGrant.findUniqueOrThrow({ where: { id: foreign.id } })).revokedAt, null);
    assert.equal(await db.securityEvent.count({ where: { action: 'ACCESS_GRANT_REVOKED', actorId: own.userId,
      detail: { path: ['grantId'], equals: localGrant.id } } }), 1);
    const roster = await (await administration('administration/access')).json();
    assert.ok(roster.disabledOrRevoked.some((u: { userId: string }) => u.userId === preparer.id));
    assert.ok(roster.grantHistory.some((e: { grantId: string; reason: string }) => e.grantId === localGrant.id && e.reason === reason));
    assert.equal((await administration('administration/access', other)).status, 401);
  } finally {
    await app?.close();
    await disconnect?.();
    await new Promise(done => issuer ? issuer.close(done) : done(undefined));
    await container.stop();
  }
});

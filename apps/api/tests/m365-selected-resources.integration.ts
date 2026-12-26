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

/** An unsigned-looking access token is enough: the server reads its claims as a fence only, after a direct TLS exchange. */
const accessToken = (claims: Record<string, unknown>) =>
  `${Buffer.from('{"alg":"RS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2lnbmF0dXJl`;

test('[AC-46] Microsoft 365 selected site checks the exact resources and an unrelated-site denial before activation', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_m365_resources').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let issuer: Server | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const tenantId = randomUUID(), foreignTenant = randomUUID(), clientId = randomUUID(), clientSecret = randomBytes(24).toString('base64url');
    const runtimeClientId = randomUUID(), runtimeSecret = randomBytes(24).toString('base64url');
    const signing = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...signing.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
    type Pending = { challenge: string; nonce: string; claims: Record<string, unknown> };
    const codes = new Map<string, Pending>();
    const siteUrl = 'https://contoso.sharepoint.com/sites/Audit', controlUrl = 'https://contoso.sharepoint.com/sites/Unrelated';
    const siteId = `contoso.sharepoint.com,${randomUUID()},${randomUUID()}`, driveId = `b!${randomBytes(12).toString('base64url')}`, rootFolderId = `01${randomBytes(10).toString('hex').toUpperCase()}`;
    const archive = { siteUrl: 'https://contoso.sharepoint.com/sites/Archive', siteId: `contoso.sharepoint.com,${randomUUID()},${randomUUID()}`,
      driveId: `b!${randomBytes(12).toString('base64url')}`, rootFolderId: `01${randomBytes(10).toString('hex').toUpperCase()}` };
    // How the stand-in Microsoft answers the selected-site check.
    const graph = { roles: ['Sites.Selected'], control: 403, site: 200, archive: 403, hold: null as Promise<void> | null, requests: [] as string[], tokenTenant: tenantId };
    let tokenClaims: Record<string, unknown> = {};
    let controlClaims: Record<string, unknown> = {};
    let origin = '';
    issuer = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://issuer');
      const path = url.pathname;
      const json = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (request.method === 'GET' && path === `/${tenantId}/discovery/v2.0/keys`) return json(200, { keys: [jwk] });
      if (request.method === 'POST' && path === `/${tenantId}/oauth2/v2.0/token`) {
        let body = '';
        for await (const chunk of request) body += chunk;
        const form = new URLSearchParams(body);
        const now = Math.floor(Date.now() / 1000);
        if (form.get('grant_type') === 'client_credentials') {
          if (form.get('client_id') !== runtimeClientId || form.get('client_secret') !== runtimeSecret || form.get('scope') !== 'https://graph.microsoft.com/.default')
            return json(401, { error: 'invalid_client' });
          return json(200, { access_token: accessToken({ tid: graph.tokenTenant, aud: 'https://graph.microsoft.com', appid: runtimeClientId, roles: graph.roles,
            exp: now + 600, ...tokenClaims, ...(graph.requests.length === 3 && controlClaims) }), token_type: 'Bearer' });
        }
        const pending = codes.get(form.get('code') ?? '');
        const identityLeg = form.get('client_id') === runtimeClientId;
        if (!pending || (identityLeg
          ? form.get('client_secret') !== runtimeSecret || form.get('redirect_uri') !== 'http://127.0.0.1/auth/m365-consent/identity-callback'
          : createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== pending.challenge))
          return json(400, { error: 'invalid_grant' });
        codes.delete(form.get('code')!);
        const idToken = signJwt({ iss: `${origin}/${tenantId}/v2.0`, aud: identityLeg ? runtimeClientId : clientId, tid: tenantId, nonce: pending.nonce, iat: now, exp: now + 600, ...pending.claims }, signing.privateKey);
        return json(200, { id_token: idToken });
      }
      if (request.method === 'GET' && path.startsWith('/v1.0/')) {
        const resource = decodeURIComponent(path.slice('/v1.0'.length));
        graph.requests.push(resource);
        if (request.headers.authorization?.startsWith('Bearer ') !== true) return json(401, {});
        if (resource === `/sites/${siteId}`) return graph.site === 200 ? json(200, { id: siteId, webUrl: siteUrl }) : json(graph.site, {});
        if (resource === `/sites/${siteId}/drives`) return json(200, { value: [{ id: `b!other` }, { id: driveId }] });
        if (resource === `/drives/${driveId}/items/${rootFolderId}`)
          return json(200, { id: rootFolderId, folder: { childCount: 0 }, parentReference: { driveId }, webUrl: `${siteUrl}/Shared Documents/AuditSphere` });
        if (resource === `/sites/${archive.siteId}`) { await graph.hold; return graph.archive === 200 ? json(200, { id: archive.siteId, webUrl: archive.siteUrl }) : json(graph.archive, {}); }
        if (resource === `/sites/${archive.siteId}/drives`) return json(200, { value: [{ id: archive.driveId }, { id: 'b!second' }] });
        const place = /^\/drives\/(.+)\/items\/(.+)$/.exec(resource);
        if (place && [archive.driveId, 'b!second'].includes(place[1]!) && place[2] === archive.rootFolderId)
          return json(200, { id: archive.rootFolderId, folder: {}, parentReference: { driveId: place[1] }, webUrl: `${archive.siteUrl}/Copies` });
        if (resource === '/sites/contoso.sharepoint.com:/sites/Unrelated') return json(graph.control, graph.control === 200 ? { id: 'unrelated' } : { error: { code: 'accessDenied' } });
        return json(404, {});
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
      M365_TENANT_ID: tenantId, M365_CLIENT_ID: runtimeClientId, M365_CLIENT_SECRET: runtimeSecret, M365_TENANT_CONSENT_ENABLED: 'true',
      M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: controlUrl, M365_GRAPH_ROOT: origin,
      ENTRA_WEB_CLIENT_ID: clientId, ENTRA_WEB_CLIENT_SECRET: clientSecret, ENTRA_WEB_REDIRECT_URI: 'http://127.0.0.1/auth/signin-oidc',
      ENTRA_WEB_AUTHORITY_ROOT: origin,
      SETUP_FIRM_ID: firmId, SETUP_FIRM_NAME: 'Installed Audit Firm', SETUP_INSTALLATION_ID: 'production-1',
      SETUP_BOOTSTRAP_PROOF_HASH: createHash('sha256').update(proof, 'utf8').digest('hex'),
      SETUP_INITIAL_ADMINISTRATOR_TENANT_ID: tenantId, SETUP_INITIAL_ADMINISTRATOR_OBJECT_ID: adminOid,
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const {
      db, StaffSessionController, StaffSignInController, StaffSessionGuard, InstallationSetupController, PortfolioUiController, AdministrationController, TenantAdministrationUiController,
      SelectedResourcesUiController, TenantConsentCallbackController, ArchiveLibraryUiController, RecordsArchiveCopiesUiController, Microsoft365ServicesModule, readConfiguration,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    // A half-configured selected-site check fails at start-up.
    assert.throws(() => readConfiguration({ ...env, M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: 'http://contoso.sharepoint.com/sites/x' }), /exact HTTPS address of a SharePoint site/);
    assert.throws(() => readConfiguration({ ...env, M365_CLIENT_SECRET: 'replace-me-later' }), /generated client secret/);
    assert.throws(() => readConfiguration({ ...env, ENTRA_WEB_AUTHORITY_ROOT: '', NODE_ENV: 'development' }), /M365_GRAPH_ROOT may be overridden only in tests/);

    app = await NestFactory.create((() => {
      class ResourcesModule {}
      Module({ imports: [Microsoft365ServicesModule], controllers: [ArchiveLibraryUiController, RecordsArchiveCopiesUiController, StaffSessionController, StaffSignInController, InstallationSetupController, PortfolioUiController, AdministrationController, TenantAdministrationUiController, SelectedResourcesUiController, TenantConsentCallbackController], providers: [StaffSessionGuard] })(ResourcesModule);
      return ResourcesModule;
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

    // Set-up as far as verified consent: bootstrap, prepare, consent and the administrator's sign-in.
    const ticketResponse = await signIn({ oid: adminOid, name: 'First Admin', preferred_username: 'first.admin@example.test' });
    const ticket = `auditsphere_setup=${cookies(ticketResponse).get('auditsphere_setup')!.value}`;
    const setupXsrf = cookies(await fetch(`${api}/api/setup/session`, { headers: { cookie: ticket } })).get('XSRF-TOKEN')!.value;
    assert.equal((await fetch(`${api}/api/setup/bootstrap`, {
      method: 'POST', headers: { cookie: ticket, 'content-type': 'application/json', 'x-xsrf-token': setupXsrf }, body: JSON.stringify({ proof, reviewed: true }),
    })).status, 200);
    const draft = await db.m365SetupDraft.findFirstOrThrow({ where: { firmId } });
    const admin = await staff(adminOid);

    type Json = Record<string, any>;
    // [AC-46] No administration response carries a provisioning credential: the app secrets or a Graph token.
    let screenedResponses = 0;
    const screened = async (response: Response) => {
      const text = await response.clone().text();
      for (const secret of [runtimeSecret, clientSecret]) assert.ok(!text.includes(secret), 'a Microsoft 365 administration response disclosed an app secret');
      assert.ok(!/access_token|eyJ[\w-]{10,}\.[\w-]+\./.test(text), 'a Microsoft 365 administration response disclosed a token');
      screenedResponses++;
      return response;
    };
    const get = async (path: string, who = admin) => screened(await fetch(`${api}/api/ui/administration/microsoft365${path}`, { headers: { cookie: who.cookie } }));
    const post = async (path: string, body: unknown, who = admin) => screened(await fetch(`${api}/api/ui/administration/microsoft365${path}`, {
      method: 'POST', headers: { cookie: who.cookie, 'content-type': 'application/json', 'x-xsrf-token': who.xsrf }, body: JSON.stringify(body),
    }));
    const refusal = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.json() as { code: string; message: string };
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
    };
    const value = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json() as { value: any }).value;
    };
    const resources = async () => {
      const response = await get('/resources');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return await response.json() as Json;
    };

    const connectionId = await value(await post('/prepare', { draftId: draft.id, expectedRevision: '1', reviewed: true }));
    const connectResponse = await post('/connect', { draftId: draft.id, reviewed: true });
    const state = new URL((await value(connectResponse)).redirect).searchParams.get('state')!;
    const challenge = new URL((await fetch(`${api}/auth/m365-consent/callback?state=${state}&tenant=${tenantId}&admin_consent=True`, { redirect: 'manual', headers: { cookie: admin.cookie } })).headers.get('location')!);
    const consentCode = randomBytes(16).toString('hex');
    codes.set(consentCode, { challenge: '', nonce: challenge.searchParams.get('nonce')!, claims: { oid: adminOid } });
    assert.match((await fetch(`${api}/auth/m365-consent/identity-callback?state=${challenge.searchParams.get('state')}&code=${consentCode}`, { redirect: 'manual', headers: { cookie: admin.cookie } })).headers.get('location')!, /result=verified$/);
    assert.equal((await db.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } })).consentState, 'VERIFIED');

    // 1. The workspace shows the draft, no templates yet, the default manifests and that the check is configured.
    let view = await resources();
    assert.equal(view.probeConfigured, true);
    assert.deepEqual([view.workspace.draft.id, view.workspace.draft.tenantId, view.workspace.draft.siteUrl, view.workspace.draft.connectionRevisionId, view.workspace.draft.connectionState, view.workspace.draft.consentState],
      [draft.id, tenantId, null, connectionId, 'CONSENT_REQUIRED', 'VERIFIED']);
    assert.deepEqual([view.workspace.templates, view.workspace.verification], [[], null]);
    for (const key of ['clientDefaultManifest', 'engagementDefaultManifest', 'engagementSteManifest']) assert.ok(JSON.parse(view.workspace[key]).nodes.length > 0, key);
    // The STE client layout has no intermediate folder, so years sit directly under the client folder.
    assert.equal(view.workspace.clientSteManifest, '{"nodes":[]}');

    // 2. Only the firm-wide Administrator may read or change it.
    const preparerOid = randomUUID();
    const preparer = await db.user.create({ data: { email: 'preparer@example.test', displayName: 'Preparer', role: 'PREPARER', tenantId, entraObjectId: preparerOid } });
    await db.roleGrant.create({ data: { userId: preparer.id, capability: 'ENGAGEMENT_READ', firmId, grantedBy: preparer.id, reason: 'test' } });
    const other = await staff(preparerOid);
    await refusal(await get('/resources', other), 403, 'scope.denied');
    await refusal(await get('/workspaces', other), 403, 'scope.denied');
    const workspacePage = await get('/workspaces?page=0');
    assert.equal(workspacePage.status, 200);
    assert.equal(workspacePage.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await workspacePage.json(), { workspace: { page: 0, hasMore: false, clients: [] }, providerConfigured: true });
    await refusal(await get('/workspaces?page=first'), 400, 'request.invalid');
    assert.equal((await get(`/workspaces/archives/${randomUUID()}/review`)).status, 404);
    await refusal(await get(`/workspaces/clients/${randomUUID()}/review`), 403, 'scope.denied');
    await refusal(await post('/workspaces/clients/provision', { targetId: randomUUID(), reason: 'x', reviewed: false }), 400, 'review.required');
    assert.equal((await post('/workspaces/archives/provision', { targetId: randomUUID() })).status, 404);
    for (const target of ['clients', 'engagements']) {
      const base = '/workspaces/' + target;
      const request = { targetId: randomUUID(), reason: 'Reviewed in this session', reviewed: true, reviewToken: '0'.repeat(64) };
      await refusal(await get(base + '/' + request.targetId + '/review', other), 403, 'scope.denied');
      await refusal(await post(base + '/provision', request, other), 403, 'scope.denied');
      await refusal(await post(base + '/provision', { ...request, engagement: target === 'clients' }), 400, 'request.invalid');
      await refusal(await post(base + '/provision', { ...request, reviewed: false }), 400, 'review.required');
    }
    await refusal(await get('/client-sites', other), 403, 'scope.denied');
    const sites = await get('/client-sites');
    assert.equal(sites.status, 200);
    const siteView = await sites.json() as Json;
    assert.deepEqual([siteView.enabled, siteView.policyState, siteView.workerReadiness, siteView.workerDiagnosticCode, siteView.clients],
      [false, 'DISABLED', 'DISABLED', 'client-site-policy-disabled', []]);
    await refusal(await post('/templates/save', { purpose: 'CLIENT_WORKSPACE', manifestJson: view.workspace.clientDefaultManifest, expectedVersion: '0', reviewed: true }, other), 403, 'scope.denied');

    // 3. The selected resource is saved only from a review of the current revision, as an exact HTTPS SharePoint site.
    let revision = view.workspace.draft.revision as string;
    const resource = { draftId: draft.id, expectedRevision: revision, siteUrl, siteId, driveId, rootFolderId, accessProfile: 'APP_MEDIATED', reviewed: true };
    await refusal(await post('/resources/save', { ...resource, reviewed: false }), 400, 'review.required');
    await refusal(await post('/resources/save', { ...resource, draftId: 'not-a-guid' }), 400, 'request.invalid');
    await refusal(await post('/resources/save', { ...resource, siteUrl: 'https://contoso.example.com/sites/Audit' }), 400, 'm365.setup.invalid');
    await refusal(await post('/resources/save', { ...resource, siteUrl: `${siteUrl}?x=1` }), 400, 'm365.setup.invalid');
    for (const accessProfile of ['EVERYONE', 'DIRECT_STAFF_COLLABORATION'])
      await refusal(await post('/resources/save', { ...resource, accessProfile }), 400, 'm365.setup.invalid');
    await refusal(await post('/resources/save', { ...resource, expectedRevision: (BigInt(revision) + 5n).toString() }), 409, 'revision.stale');
    await refusal(await post('/resources/save', { ...resource, draftId: randomUUID() }), 403, 'scope.denied');
    assert.equal(await value(await post('/resources/save', { ...resource, siteUrl: `  ${siteUrl}`.trim() })), draft.id);
    view = await resources();
    assert.deepEqual([view.workspace.draft.siteUrl, view.workspace.draft.siteId, view.workspace.draft.driveId, view.workspace.draft.rootFolderId, view.workspace.draft.state],
      [siteUrl, siteId, driveId, rootFolderId, 'VALIDATING']);
    assert.deepEqual([view.workspace.verification.state, view.workspace.verification.diagnosticCode], ['BLOCKED_EXTERNAL', 'selected-resource-draft-edited']);
    assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, operation: 'SELECTED_RESOURCE_DRAFT_SAVED', result: draft.id } }), 1);
    revision = view.workspace.draft.revision;

    // 4. A folder template is saved as an exact, bounded manifest and approved once against its reviewed digest.
    const template = { purpose: 'CLIENT_WORKSPACE', manifestJson: view.workspace.clientDefaultManifest, expectedVersion: '0', reviewed: true };
    await refusal(await post('/templates/save', { ...template, expectedVersion: '-1' }), 400, 'review.required');
    await refusal(await post('/templates/save', { ...template, manifestJson: '{"nodes":[{"key":"a","name":"A","key":"b"}]}' }), 400, 'm365.template.invalid');
    await refusal(await post('/templates/save', { ...template, manifestJson: '{"nodes":[{"key":"a","name":"../etc"}]}' }), 400, 'm365.template.invalid');
    await refusal(await post('/templates/save', { ...template, purpose: 'ENGAGEMENT_WORKSPACE', manifestJson: '{"nodes":[]}' }), 400, 'm365.template.invalid');
    await refusal(await post('/templates/save', { ...template, expectedVersion: '1' }), 409, 'revision.stale');
    const saved = await value(await post('/templates/save', template));
    assert.deepEqual([saved.purpose, saved.version], ['CLIENT_WORKSPACE', 1]);
    assert.match(saved.manifestDigest, /^[0-9a-f]{64}$/);
    assert.equal(saved.manifestDigest, createHash('sha256').update(saved.manifestJson, 'utf8').digest('hex'));
    assert.deepEqual(await value(await post('/templates/save', { ...template, expectedVersion: '1' })), saved);
    await refusal(await post('/templates/save', template), 409, 'revision.stale');
    view = await resources();
    assert.deepEqual(view.workspace.templates.map((row: Json) => [row.id, row.version, row.approvedAt]), [[saved.id, '1', null]]);
    await refusal(await post('/templates/approve', { templateId: saved.id, expectedDigest: saved.manifestDigest, reviewed: false }), 400, 'review.required');
    await refusal(await post('/templates/approve', { templateId: randomUUID(), expectedDigest: saved.manifestDigest, reviewed: true }), 403, 'scope.denied');
    await refusal(await post('/templates/approve', { templateId: saved.id, expectedDigest: 'a'.repeat(64), reviewed: true }), 409, 'revision.stale');
    // Activation is refused before the boundary is checked.
    await refusal(await post('/resources/activate', { draftId: draft.id, expectedRevision: revision, templateId: saved.id, reviewed: true }), 400, 'gate.blocked',
      'Connection evidence and an approved client template are required before activation.');
    assert.equal(await value(await post('/templates/approve', { templateId: saved.id, expectedDigest: saved.manifestDigest, reviewed: true })), true);
    assert.equal(await value(await post('/templates/approve', { templateId: saved.id, expectedDigest: saved.manifestDigest, reviewed: true })), true);
    assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, operation: 'FOLDER_TEMPLATE_APPROVED' } }), 1);

    // 5. The boundary check fails closed: a broader application, an unrelated site that answers, and a throttled read.
    const blockedMessage = 'BLOCKED_EXTERNAL: verify Microsoft consent, the selected-site grant, exact resource IDs and the approved unrelated-site denial control.';
    const verify = { draftId: draft.id, expectedRevision: revision, reviewed: true };
    await refusal(await post('/resources/verify', { ...verify, reviewed: false }), 400, 'review.required');
    await refusal(await post('/resources/verify', { ...verify, draftId: randomUUID() }), 403, 'scope.denied');
    await refusal(await post('/resources/verify', { ...verify, expectedRevision: '1' }), 409, 'revision.stale');
    graph.roles = ['Sites.Selected', 'Sites.Read.All'];
    await refusal(await post('/resources/verify', verify), 400, 'gate.blocked', blockedMessage);
    graph.roles = ['Sites.Selected'];
    graph.requests.length = 0;
    for (const claims of [
      { azp: randomUUID() }, { appid: randomUUID(), azp: runtimeClientId }, { appid: null, azp: runtimeClientId },
      { scp: 'Sites.Read.All' }, { idtyp: 'user' }, { nbf: Math.floor(Date.now() / 1000) + 300 },
      { nbf: 'invalid' }, { exp: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      tokenClaims = claims;
      await refusal(await post('/resources/verify', verify), 400, 'gate.blocked', blockedMessage);
      assert.deepEqual(graph.requests, [], 'Invalid application evidence must stop before any resource read');
    }
    tokenClaims = {};
    controlClaims = { azp: randomUUID() };
    await refusal(await post('/resources/verify', verify), 400, 'gate.blocked', blockedMessage);
    assert.deepEqual(graph.requests, [`/sites/${siteId}`, `/sites/${siteId}/drives`, `/drives/${driveId}/items/${rootFolderId}`]);
    controlClaims = {};
    graph.control = 200;
    await refusal(await post('/resources/verify', verify), 400, 'gate.blocked', blockedMessage);
    graph.control = 404;
    await refusal(await post('/resources/verify', verify), 400, 'gate.blocked', blockedMessage);
    graph.control = 403;
    graph.site = 429;
    await refusal(await post('/resources/verify', verify), 400, 'gate.blocked',
      'Microsoft temporarily limited the check. Refresh persisted verification status before requesting it again.');
    graph.tokenTenant = foreignTenant;
    await refusal(await post('/resources/verify', verify), 400, 'gate.blocked', blockedMessage);
    graph.tokenTenant = tenantId;
    graph.site = 200;
    view = await resources();
    assert.deepEqual([view.workspace.verification.state, view.workspace.verification.diagnosticCode], ['BLOCKED_EXTERNAL', 'boundary-verification-in-progress']);
    assert.equal(await db.m365IntegrationVerificationEvidence.count({ where: { firmId, operation: 'GRAPH_BOUNDARY_READ' } }), 0);
    assert.equal(view.workspace.draft.revision, revision);

    // 6. The exact read and the unrelated-site denial record evidence and move the connection and draft to verified.
    graph.requests.length = 0;
    tokenClaims = { appid: undefined, azp: runtimeClientId.toUpperCase(), idtyp: 'app', nbf: Math.floor(Date.now() / 1000) - 1 };
    controlClaims = { appid: runtimeClientId };
    assert.equal(await value(await post('/resources/verify', verify)), true);
    tokenClaims = {};
    controlClaims = {};
    assert.deepEqual(graph.requests, [`/sites/${siteId}`, `/sites/${siteId}/drives`, `/drives/${driveId}/items/${rootFolderId}`, '/sites/contoso.sharepoint.com:/sites/Unrelated']);
    view = await resources();
    assert.deepEqual([view.workspace.draft.state, view.workspace.draft.connectionState, view.workspace.verification.state, view.workspace.verification.diagnosticCode],
      ['VERIFIED', 'VERIFIED', 'VERIFIED', 'exact-resource-and-control-denial']);
    const evidence = await db.m365IntegrationVerificationEvidence.findMany({ where: { firmId, operation: 'GRAPH_BOUNDARY_READ' }, orderBy: { resourceKind: 'asc' } });
    assert.deepEqual(evidence.map(row => [row.resourceKind, row.resourceId, row.result, row.identityReference]),
      [['DRIVE', driveId, 'PASS', 'configuration:M365_CLIENT_ID'], ['ROOT', rootFolderId, 'PASS', 'configuration:M365_CLIENT_ID'], ['SITE', siteId, 'PASS', 'configuration:M365_CLIENT_ID']]);
    assert.equal(evidence[0]!.evidenceReference, `Exact resource read; denied synthetic control ${controlUrl}`);
    await refusal(await post('/resources/verify', verify), 409, 'revision.stale');
    revision = view.workspace.draft.revision;

    const checkBrowser = async (expected: 'BLOCKED_EXTERNAL' | 'VERIFIED') => {
      if (process.env['RUN_SITE_STATUS_BROWSER'] !== '1') return;
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/admin-project-progress.config.ts', '--grep', 'Selected-site capability follows',
          '--output', 'dist/parity-site-status'], {
          stdio: 'inherit', env: { ...process.env, ADMIN_PROJECT_PROGRESS_ORIGIN: api,
            ADMIN_PROJECT_PROGRESS_ADMIN_COOKIE: admin.cookie, SITE_STATUS_EXPECTED: expected },
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Selected-site Chromium check failed.')));
      });
    };
    const siteStatus = async () => {
      const response = await get('');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return (await response.json() as Json).workspace.capabilities.find((row: Json) => row.capability === 'SELECTED_SITE');
    };
    assert.equal((await siteStatus()).state, 'VERIFIED');
    // A new check commits a blocking observation without a consent ID before contacting Graph.
    graph.control = 200;
    await refusal(await post('/resources/verify', { ...verify, expectedRevision: revision }), 400, 'gate.blocked', blockedMessage);
    graph.control = 403;
    const pending = (await resources()).workspace.verification;
    assert.equal(pending.state, 'BLOCKED_EXTERNAL');
    const summary = await siteStatus();
    assert.deepEqual([summary.state, summary.diagnosticCode, summary.lastVerifiedAt],
      [pending.state, pending.diagnosticCode, pending.observedAt]);
    await checkBrowser('BLOCKED_EXTERNAL');
    const refreshed = await value(await post('/verify', {}));
    assert.equal(refreshed.find((row: Json) => row.capability === 'SELECTED_SITE').state, 'BLOCKED_EXTERNAL');
    await refusal(await post('/resources/activate', { draftId: draft.id, expectedRevision: revision,
      templateId: saved.id, reviewed: true }), 400, 'gate.blocked');
    assert.equal(await value(await post('/resources/verify', { ...verify, expectedRevision: revision })), true);
    view = await resources();
    revision = view.workspace.draft.revision;
    assert.equal((await siteStatus()).state, 'VERIFIED');
    const current = await db.m365TenantCapabilityVerification.findUniqueOrThrow({ where: { id: view.workspace.verification.verificationId } });
    await db.m365TenantCapabilityVerification.createMany({ data: Array.from({ length: 201 }, () => ({
      ...current, id: randomUUID(), capability: 'DIRECTORY_READ', permission: 'User.Read.All',
      observedAt: new Date(current.observedAt.getTime() + 1), state: 'NOT_GRANTED', diagnosticCode: 'not-granted',
    })) });
    assert.equal((await siteStatus()).state, 'VERIFIED', 'unrelated checks must not displace the latest selected-site evidence');

    await checkBrowser('VERIFIED');

    // 7. Activation needs the approved client template; it binds the verified site as the default for future clients.
    const activation = { draftId: draft.id, expectedRevision: revision, templateId: saved.id, reviewed: true };
    await refusal(await post('/resources/activate', { ...activation, reviewed: false }), 400, 'review.required');
    await refusal(await post('/resources/activate', { ...activation, templateId: randomUUID() }), 403, 'scope.denied');
    await refusal(await post('/resources/activate', { ...activation, expectedRevision: '2' }), 409, 'revision.stale');
    await refusal(await post('/resources/activate', activation, other), 403, 'scope.denied');
    // R23-D08: a draft saved earlier with direct staff access is still shown, but it can be neither verified nor activated.
    await db.m365SetupDraft.update({ where: { id: draft.id }, data: { accessProfile: 'DIRECT_STAFF_COLLABORATION' } });
    assert.equal((await resources()).workspace.draft.accessProfile, 'DIRECT_STAFF_COLLABORATION');
    await refusal(await post('/resources/activate', activation), 400, 'm365.activation.invalid');
    graph.requests.length = 0;
    await refusal(await post('/resources/verify', { ...verify, expectedRevision: revision }), 400, 'gate.blocked', blockedMessage);
    assert.deepEqual(graph.requests, [], 'a draft with a withdrawn profile never reaches Microsoft');
    await db.m365SetupDraft.update({ where: { id: draft.id }, data: { accessProfile: 'APP_MEDIATED' } });
    assert.equal(await value(await post('/resources/verify', { ...verify, expectedRevision: revision })), true);
    activation.expectedRevision = revision = (await resources()).workspace.draft.revision;
    const sessionBefore = await db.m365SetupSession.findUniqueOrThrow({ where: { id: draft.setupSessionId } });
    const workspaceId = await value(await post('/resources/activate', activation));
    const configuration = await db.m365FirmWorkspaceConfiguration.findUniqueOrThrow({ where: { id: workspaceId } });
    assert.deepEqual([configuration.connectionRevisionId, configuration.tenantId, configuration.siteId, configuration.driveId, configuration.rootFolderId, configuration.displayUrl, configuration.folderTemplateVersionId, configuration.defaultForFutureClients],
      [connectionId, tenantId, siteId, driveId, rootFolderId, siteUrl, saved.id, true]);
    const connection = await db.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } });
    assert.deepEqual([connection.state, connection.approvedByUserId !== null, connection.activatedAt !== null], ['ACTIVE', true, true]);
    const sessionAfter = await db.m365SetupSession.findUniqueOrThrow({ where: { id: draft.setupSessionId } });
    assert.deepEqual([sessionAfter.state, sessionAfter.revision, sessionAfter.consumedAt], ['ACTIVE', sessionBefore.revision + 1n, sessionBefore.consumedAt]);
    const progress = (await (await get('')).json() as Json).workspace.setupProgress;
    assert.deepEqual([progress.selectedResourcesEvidenceRecorded, progress.clientTemplateApproved, progress.workspaceActivated], [true, true, true]);
    view = await resources();
    assert.equal(view.workspace.draft.state, 'ACTIVE');
    // An active configuration is protected from in-place edits and from a second activation.
    await refusal(await post('/resources/save', { ...resource, expectedRevision: view.workspace.draft.revision }), 400, 'protected-state.denied');
    await refusal(await post('/resources/activate', { ...activation, expectedRevision: view.workspace.draft.revision }), 400, 'gate.blocked');

    // 8. [D33] The second archive has its own record and its own check beside the active daily library, which stays as it is.
    const daily = async () => JSON.stringify([await db.m365SetupDraft.findMany(), await db.m365ConnectionRevision.findMany(), await db.m365FirmWorkspaceConfiguration.findMany(),
      await db.m365TenantCapabilityVerification.findMany({ orderBy: { id: 'asc' } }), await db.m365IntegrationVerificationEvidence.findMany({ orderBy: { id: 'asc' } })],
    (_key, value) => typeof value === 'bigint' ? value.toString() : value);
    const dailyBefore = await daily();
    const own = async () => { const answer = await get('/archive-library'); assert.equal(answer.status, 200, await answer.clone().text()); return await answer.json() as Json; };
    const choices = async () => (await (await fetch(`${api}/api/ui/records/archive-copy-targets`, { headers: { cookie: admin.cookie } })).json()) as Json;
    const choose = async (place: typeof archive) => {
      const client = await db.client.findFirst({ where: { firmId } }) ?? await db.client.create({ data: { firmId, name: 'Archive client' } });
      const answer = await fetch(`${api}/api/ui/records/archive-copy-targets`, { method: 'POST', headers: { cookie: admin.cookie, 'content-type': 'application/json', 'x-xsrf-token': admin.xsrf },
        body: JSON.stringify({ clientId: client.id, tenantId, siteId: place.siteId, driveId: place.driveId, libraryRootItemId: place.rootFolderId, staffGroupId: randomUUID(), reviewed: true }) });
      return [answer.status, (await answer.json() as Json).code ?? null];
    };
    await refusal(await get('/archive-library', other), 403, 'scope.denied');
    assert.deepEqual(await own(), { connected: true, checkConfigured: true, library: null, check: null });
    const entry = { expectedRevision: '0', ...archive, reviewed: true };
    await refusal(await post('/archive-library/save', entry, other), 403, 'scope.denied');
    await refusal(await post('/archive-library/save', { ...entry, reviewed: false }), 400, 'review.required');
    await refusal(await post('/archive-library/save', { ...entry, tenantId }), 400, 'request.invalid');
    await refusal(await post('/archive-library/save', { ...entry, siteUrl: 'http://contoso.sharepoint.com/sites/Archive' }), 400, 'm365.setup.invalid');
    await refusal(await post('/archive-library/save', { ...entry, expectedRevision: '1' }), 409, 'revision.stale');
    const inDailyUse = 'This library is used for daily work now. Enter another one.';
    await refusal(await post('/archive-library/save', { ...entry, driveId }), 400, 'gate.blocked', inDailyUse);
    // The settings of the server also name libraries for daily files.
    const storage = process.env.ONEDRIVE_DRIVE_ID;
    process.env.ONEDRIVE_DRIVE_ID = archive.driveId;
    await refusal(await post('/archive-library/save', entry), 400, 'gate.blocked', inDailyUse);
    if (storage === undefined) delete process.env.ONEDRIVE_DRIVE_ID; else process.env.ONEDRIVE_DRIVE_ID = storage;
    // The location belongs to the Microsoft 365 setup, so the everyday login cannot write it.
    delete process.env.REQUEST_LOGIN;
    await refusal(await post('/archive-library/save', entry), 400, 'setup.operator-required');
    process.env.REQUEST_LOGIN = 'auditsphere_setup';
    const libraryId = await value(await post('/archive-library/save', entry));
    // The same location again changes nothing.
    assert.equal(await value(await post('/archive-library/save', { ...entry, expectedRevision: '1' })), libraryId);
    assert.deepEqual([(await own()).library.revision, (await own()).check, (await choices()).resources, await choose(archive)], ['1', null, [], [409, 'archive.copy-resource-unverified']]);

    // The check runs with the everyday login. Every refusal is stored with its reason, and nothing can be chosen.
    const check = (id = libraryId) => post('/archive-library/check', { libraryId: id, reviewed: true });
    await refusal(await post('/archive-library/check', { libraryId, reviewed: true }, other), 403, 'scope.denied');
    await refusal(await check(randomUUID()), 409, 'revision.stale');
    const refusedCheck = async (message: string) => {
      await refusal(await check(), 400, 'gate.blocked', message);
      const { check: stored } = await own();
      assert.deepEqual([stored.state, stored.message], ['NOT_PASSED', message]);
      assert.deepEqual(await choose(archive), [409, 'archive.copy-resource-unverified']);
    };
    await refusedCheck('Microsoft refused to show this location. Give the application of AuditSphere access to the site, and compare the IDs.');
    graph.archive = 200; graph.control = 200;
    await refusedCheck('The application can open a site that it must not see. Its access to SharePoint is too wide.');
    graph.control = 403; graph.archive = 429;
    await refusedCheck('Microsoft limited the check for a moment. Try again later.');
    assert.equal(await db.m365SecondaryArchiveResource.count({ where: { firmId } }), 0);
    graph.archive = 200; graph.requests.length = 0;
    assert.equal(await value(await check()), true);
    assert.deepEqual(graph.requests, [`/sites/${archive.siteId}`, `/sites/${archive.siteId}/drives`, `/drives/${archive.driveId}/items/${archive.rootFolderId}`, '/sites/contoso.sharepoint.com:/sites/Unrelated']);
    assert.deepEqual([(await own()).check.state, (await own()).check.message], ['PASSED', null]);
    const activated = await db.m365SecondaryArchiveResource.findFirstOrThrow({ where: { firmId } });
    assert.deepEqual([activated.draftId, activated.draftRevision, activated.driveId, activated.connectionRevisionId, activated.accessProfile], [libraryId, 1n, archive.driveId, connectionId, 'APP_MEDIATED']);
    assert.deepEqual(await choose(archive), [200, null]);
    const offered = async () => { const { resources: rows, targets } = await choices(); return [...rows, ...targets].map((row: { blocker: string | null }) => row.blocker); };
    assert.deepEqual(await offered(), [null, null]);
    // A later refusal ends the pass. A new pass is enough; nothing has to be activated or chosen again.
    graph.archive = 429;
    await refusedCheck('Microsoft limited the check for a moment. Try again later.');
    const again = 'Its newest check did not pass, is older than a day, or the connection to Microsoft changed. Check the library again.';
    assert.deepEqual(await offered(), [again, again]);
    graph.archive = 200;
    assert.equal(await value(await check()), true);
    assert.deepEqual([await offered(), await db.m365SecondaryArchiveResource.count({ where: { firmId } })], [[null, null], 1]);
    // Of two checks at the same time only the later one counts.
    let release = () => {};
    graph.hold = new Promise(done => { release = done; }); graph.requests.length = 0;
    const waiting = async (count: number) => { for (let i = 0; i < 100 && graph.requests.length < count; i++) await new Promise(done => setTimeout(done, 20)); assert.equal(graph.requests.length, count); };
    const first = check(); await waiting(1);
    assert.equal((await own()).check.state, 'RUNNING');
    const second = check(); await waiting(2);
    release(); graph.hold = null;
    await refusal(await first, 409, 'revision.stale');
    assert.equal(await value(await second), true);
    // Another location is a new record that needs its own check. The earlier one cannot be used any more.
    const moved = await value(await post('/archive-library/save', { ...entry, expectedRevision: '1', driveId: 'b!second' }));
    assert.deepEqual(await offered(), ['It is not the archive library that is entered now.', 'It is not the archive library that is entered now.']);
    await refusal(await check(), 409, 'revision.stale');
    // A library that was entered for daily work in the meantime is refused by the check too.
    await db.m365SetupDraft.update({ where: { id: draft.id }, data: { driveId: 'b!second' } });
    await refusal(await check(moved), 400, 'gate.blocked', inDailyUse);
    await db.m365SetupDraft.update({ where: { id: draft.id }, data: { driveId } });
    assert.equal(await value(await check(moved)), true);
    assert.deepEqual([(await own()).library.revision, await choose({ ...archive, driveId: 'b!second' }), await choose(archive)], ['2', [200, null], [409, 'archive.copy-resource-unverified']]);
    assert.equal(await daily(), dailyBefore, 'neither the record nor the checks of the archive change the daily library');
    // Records and checks are only added, and the administration events say who did what.
    await assert.rejects(db.m365ArchiveLibrary.update({ where: { id: libraryId }, data: { driveId: 'other' } }), /retained unchanged/);
    await assert.rejects(db.m365ArchiveLibraryCheck.deleteMany({}), /retained unchanged/);
    await assert.rejects(db.m365ArchiveLibraryCheck.create({ data: { id: randomUUID(), firmId, libraryId, connectionRevisionId: connectionId, consentAttemptId: current.consentAttemptId!,
      state: 'VERIFIED', diagnosticCode: 'selected-resource-throttled', observedByUserId: preparer.id, observedAt: new Date() } }), /m365_archive_check_content/);
    const counted = await db.m365AdministrationEvent.groupBy({ by: ['operation'], where: { firmId, operation: { in: ['ARCHIVE_LIBRARY_SAVED', 'ARCHIVE_LIBRARY_CHECKED', 'SECONDARY_ARCHIVE_RESOURCE_ACTIVATED'] } }, _count: true, orderBy: { operation: 'asc' } });
    assert.deepEqual(counted.map(row => [row.operation, row._count]), [['ARCHIVE_LIBRARY_CHECKED', 9], ['ARCHIVE_LIBRARY_SAVED', 2], ['SECONDARY_ARCHIVE_RESOURCE_ACTIVATED', 2]]);

    // 9. Templates and working-site configurations are retained; a configuration only stops being the default.
    await assert.rejects(db.m365FolderTemplateVersion.update({ where: { id: saved.id }, data: { manifestJson: '{"nodes":[]}' } }), /immutable and approved once/);
    await assert.rejects(db.m365FolderTemplateVersion.delete({ where: { id: saved.id } }), /templates are retained/);
    await assert.rejects(db.m365FirmWorkspaceConfiguration.update({ where: { id: workspaceId }, data: { siteId: 'other' } }), /only stop being the default/);
    await assert.rejects(db.m365FirmWorkspaceConfiguration.delete({ where: { id: workspaceId } }), /configurations are retained/);
    await db.m365FirmWorkspaceConfiguration.update({ where: { id: workspaceId }, data: { defaultForFutureClients: false } });
    await assert.rejects(db.m365FirmWorkspaceConfiguration.update({ where: { id: workspaceId }, data: { defaultForFutureClients: true } }), /only stop being the default/);
    for (const patch of [{ permission: 'Sites.Read.All' }, { diagnosticCode: 'not-bound' },
      { consentAttemptId: null }, { observedAt: new Date(Date.now() + 3_600_000) }]) {
      await db.m365TenantCapabilityVerification.create({ data: {
        ...current, id: randomUUID(), observedAt: new Date(), ...patch,
      } });
      const invalid = await siteStatus();
      const resource = (await resources()).workspace.verification;
      assert.deepEqual([resource.state, resource.diagnosticCode], [invalid.state, invalid.diagnosticCode]);
      assert.deepEqual([invalid.state, invalid.diagnosticCode], ['BLOCKED_EXTERNAL', 'selected-resource-verification-mismatch']);
    }
    assert.ok(screenedResponses > 10, 'the credential screen saw the administration responses');
  } finally {
    await app?.close();
    await disconnect?.();
    await new Promise(done => issuer ? issuer.close(done) : done(undefined));
    await container.stop();
  }
});

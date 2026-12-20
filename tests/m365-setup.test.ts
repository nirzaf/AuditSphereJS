import { describe, expect, test } from 'bun:test';
import { Graph, SetupError, parseEnvText, parseSetupArgs, reconcileTenant, signInAdministrator, updateEnvText, type Fetch, type SetupOptions } from '../scripts/m365/setup-lib.ts';

const TENANT = '11111111-2222-4333-8444-555555555555';
const GRAPH = '00000003-0000-0000-c000-000000000000';
const GRAPH_SP = 'aaaaaaaa-0000-4000-8000-000000000001';
const SITES_SELECTED = '883ea226-0bf2-4a8f-9f9d-92c9162a727d';
const SCOPES = { openid: '37f7f235-527c-4136-accd-4a02d197296e', profile: '14dad69e-099b-42c9-810b-d002981feec1', email: '64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0' };
const SITE = 'https://contoso.sharepoint.com/sites/audit';
const CONTROL = 'https://contoso.sharepoint.com/sites/other';
const noSleep = async () => {};

type Row = Record<string, any>;
let counter = 0;
const id = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

/** A small Microsoft Graph stand-in that keeps registrations, identities, consents and site grants in memory. */
class FakeTenant {
  apps: Row[] = [];
  principals: Row[] = [{ id: GRAPH_SP, appId: GRAPH, appOwnerOrganizationId: 'f8cdef31-a31e-4b4a-93e4-5f571e91255a', tags: [],
    appRoles: [{ id: SITES_SELECTED, value: 'Sites.Selected', isEnabled: true }, { id: 'b633e1c5-b582-4048-a93e-9f11b44c7e96', value: 'Mail.Send', isEnabled: true }],
    oauth2PermissionScopes: Object.entries(SCOPES).map(([value, scope]) => ({ id: scope, value, isEnabled: true })) }];
  assignments: Row[] = [];
  grants: Row[] = [];
  sites: Row[] = [{ id: 'site-audit', webUrl: SITE, drive: 'drive-audit', root: 'root-audit', permissions: [] }, { id: 'site-other', webUrl: CONTROL, drive: 'drive-other', root: 'root-other', permissions: [] }];
  writes: string[] = [];

  fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = decodeURIComponent(url.pathname.replace(/^\/v1\.0/, ''));
    const filter = url.searchParams.get('$filter') ?? '';
    const ok = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    const list = (value: unknown[]) => ok({ value });
    if (method !== 'GET') this.writes.push(`${method} ${path}`);
    if (path === '/organization') return list([{ id: TENANT }]);
    if (path === '/applications' && method === 'GET') return list(this.apps.filter(app => filter === `displayName eq '${app.displayName}'`));
    if (path === '/applications' && method === 'POST') { const app = { ...body, id: id(), appId: id(), passwordCredentials: [] }; this.apps.push(app); return ok(app, 201); }
    let match = /^\/applications\/([^/]+)(\/addPassword)?$/.exec(path);
    if (match) {
      const app = this.apps.find(row => row.id === match![1]);
      if (!app) return ok({ error: { code: 'Request_ResourceNotFound' } }, 404);
      if (match[2]) { const secret = { keyId: id(), secretText: `secret-${app.displayName}-${counter}` }; app.passwordCredentials.push({ keyId: secret.keyId }); return ok(secret); }
      Object.assign(app, body); return new Response(null, { status: 204 });
    }
    if (path === '/servicePrincipals' && method === 'GET') return list(this.principals.filter(row => filter === `appId eq '${row.appId}'`));
    if (path === '/servicePrincipals' && method === 'POST') { const principal = { ...body, id: id(), appOwnerOrganizationId: TENANT }; this.principals.push(principal); return ok(principal, 201); }
    match = /^\/servicePrincipals\/([^/]+)\/appRoleAssignments$/.exec(path);
    if (match) return list(this.assignments.filter(row => row.principalId === match![1]));
    if (path === '/oauth2PermissionGrants' && method === 'GET') return list(this.grants.filter(row => filter === `clientId eq '${row.clientId}' and resourceId eq '${row.resourceId}'`));
    if (path === '/oauth2PermissionGrants' && method === 'POST') { const grant = { ...body, id: id() }; this.grants.push(grant); return ok(grant, 201); }
    match = /^\/oauth2PermissionGrants\/(.+)$/.exec(path);
    if (match) { Object.assign(this.grants.find(row => row.id === match![1])!, body); return new Response(null, { status: 204 }); }
    match = /^\/sites\/contoso\.sharepoint\.com:(\/.*)$/.exec(path);
    if (match) { const site = this.sites.find(row => row.webUrl === `https://contoso.sharepoint.com${match![1]}`); return site ? ok({ id: site.id, webUrl: site.webUrl }) : ok({ error: { code: 'itemNotFound' } }, 404); }
    match = /^\/sites\/([^/]+)\/(drive\/root|drive|permissions)(?:\/(.+))?$/.exec(path);
    if (match) {
      const site = this.sites.find(row => row.id === match![1])!;
      if (match[2] === 'drive') return ok({ id: site.drive });
      if (match[2] === 'drive/root') return ok({ id: site.root });
      if (method === 'GET') return list(site.permissions);
      if (method === 'POST') { const grant = { id: id(), roles: body.roles, grantedToIdentitiesV2: body.grantedToIdentities }; site.permissions.push(grant); return ok(grant, 201); }
      Object.assign(site.permissions.find((row: Row) => row.id === match![3]), body); return ok({});
    }
    return ok({ error: { code: 'unexpected', message: `${method} ${path}` } }, 400);
  };
}

function options(extra: Partial<SetupOptions> = {}): SetupOptions {
  return { ...parseSetupArgs(['--tenant', TENANT, '--web-origin', 'https://audit.example.com', '--site', SITE, '--control-site', CONTROL, '--sender', 'audit@contoso.com'], {}), ...extra };
}

describe('Microsoft 365 setup script', () => {
  test('checks every value before anyone signs in', () => {
    expect(() => parseSetupArgs(['--web-origin', 'https://a.example.com', '--site', SITE], {})).toThrow('--tenant');
    expect(() => parseSetupArgs(['--tenant', TENANT, '--web-origin', 'http://audit.example.com', '--site', SITE], {})).toThrow('HTTPS');
    expect(() => parseSetupArgs(['--tenant', TENANT, '--web-origin', 'https://a.example.com/app', '--site', SITE], {})).toThrow('--web-origin');
    expect(() => parseSetupArgs(['--tenant', TENANT, '--web-origin', 'https://a.example.com', '--site', 'https://evil.example.com/sites/a'], {})).toThrow('SharePoint site');
    expect(() => parseSetupArgs(['--tenant', TENANT, '--web-origin', 'https://a.example.com', '--site', SITE, '--control-site', SITE], {})).toThrow('different site');
    expect(() => parseSetupArgs(['--tenant', TENANT, '--web-origin', 'https://a.example.com', '--site', SITE, '--control-site', 'https://fabrikam.sharepoint.com/sites/x'], {})).toThrow('same SharePoint host');
    expect(() => parseSetupArgs(['--tenant', TENANT, '--web-origin', 'https://a.example.com', '--site', SITE, '--graph-root', 'http://127.0.0.1:9'], {})).toThrow('only in tests');
    expect(() => parseSetupArgs(['--tenant', TENANT, '--web-origin', 'https://a.example.com', '--site', SITE, '--unknown', 'x'], {})).toThrow('Unknown option');
    const local = parseSetupArgs(['--web-origin', 'http://localhost:4200', '--site', `${SITE}/`], { M365_TENANT_ID: TENANT.toUpperCase() });
    expect(local).toMatchObject({ tenantId: TENANT, webOrigin: 'http://localhost:4200', siteUrl: SITE, apply: false, envFile: '.env', controlSiteUrl: '', sender: '' });
  });

  test('administrator sign-in waits for the code and refuses another tenant', async () => {
    const shown: string[] = [];
    const tokenFor = (tid: string) => `x.${Buffer.from(JSON.stringify({ tid })).toString('base64url')}.y`;
    let polls = 0;
    const fetcher = (tid: string): Fetch => async input => {
      if (input.endsWith('/devicecode')) return Response.json({ device_code: 'dc', message: 'Open the sign-in page and type ABC123', interval: 1, expires_in: 120 });
      return ++polls < 2 ? Response.json({ error: 'authorization_pending' }, { status: 400 }) : Response.json({ access_token: tokenFor(tid) });
    };
    expect(await signInAdministrator(options(), fetcher(TENANT), line => shown.push(line), noSleep)).toBe(tokenFor(TENANT));
    expect(shown).toEqual(['Open the sign-in page and type ABC123']);
    polls = 0;
    await expect(signInAdministrator(options(), fetcher('99999999-2222-4333-8444-555555555555'), () => {}, noSleep)).rejects.toThrow('different tenant');
    const declined: Fetch = async input => input.endsWith('/devicecode') ? Response.json({ device_code: 'dc', message: 'm' }) : Response.json({ error: 'authorization_declined' }, { status: 400 });
    await expect(signInAdministrator(options(), declined, () => {}, noSleep)).rejects.toThrow('declined');
  });

  test('plans without writing, then registers three least-privilege applications and keeps secrets out of the plan', async () => {
    const tenant = new FakeTenant();
    const graph = new Graph('https://graph.test', 'token', tenant.fetch, noSleep);
    const plan = await reconcileTenant(graph, options(), {}, new Date('2026-12-16T00:00:00Z'));
    expect(tenant.writes).toEqual([]);
    expect(plan.changes).toEqual(['Register the AuditSphereJS Sign-in application', 'Register the AuditSphereJS SharePoint application', 'Register the AuditSphereJS Mail application']);
    expect(plan.complete).toBe(false);

    const applied = await reconcileTenant(graph, options({ apply: true }), {}, new Date('2026-12-16T00:00:00Z'));
    expect(applied.complete).toBe(true);
    const app = (name: string) => tenant.apps.find(row => row.displayName === name)!;
    const signIn = app('AuditSphereJS Sign-in'), sharePoint = app('AuditSphereJS SharePoint'), mail = app('AuditSphereJS Mail');
    expect(signIn).toMatchObject({ signInAudience: 'AzureADMyOrg', tags: [`auditspherejs:${TENANT}:sign_in`], identifierUris: [`api://${signIn.appId}`],
      web: { redirectUris: ['https://audit.example.com/auth/signin-oidc'] }, spa: { redirectUris: ['https://audit.example.com'] } });
    expect(signIn.api).toMatchObject({ requestedAccessTokenVersion: 2, oauth2PermissionScopes: [{ value: 'access_as_user', type: 'Admin', isEnabled: true }] });
    expect(sharePoint.requiredResourceAccess).toEqual([{ resourceAppId: GRAPH, resourceAccess: [{ id: SITES_SELECTED, type: 'Role' }] }]);
    expect(sharePoint.web.redirectUris.sort()).toEqual(['https://audit.example.com/auth/m365-consent/callback', 'https://audit.example.com/auth/m365-consent/identity-callback']);
    expect(mail.requiredResourceAccess ?? []).toEqual([]);
    // No application permission is granted by the script: Sites.Selected is consented in the app, mail is scoped in Exchange.
    expect(tenant.writes.some(write => write.includes('appRoleAssignments'))).toBe(false);
    const signInPrincipal = tenant.principals.find(row => row.appId === signIn.appId)!;
    expect(tenant.grants.map(grant => [grant.resourceId === GRAPH_SP ? 'graph' : 'self', grant.consentType, grant.scope])).toEqual([['graph', 'AllPrincipals', 'openid profile email'], ['self', 'AllPrincipals', 'access_as_user']]);
    expect(tenant.grants.every(grant => grant.clientId === signInPrincipal.id)).toBe(true);
    expect(tenant.sites[0]!.permissions).toEqual([expect.objectContaining({ roles: ['write'], grantedToIdentitiesV2: [{ application: { id: sharePoint.appId, displayName: 'AuditSphereJS SharePoint' } }] })]);
    expect(tenant.sites[1]!.permissions).toEqual([]);
    expect(applied.env).toMatchObject({
      M365_TENANT_ID: TENANT, ENTRA_WEB_CLIENT_ID: signIn.appId, ENTRA_WEB_REDIRECT_URI: 'https://audit.example.com/auth/signin-oidc',
      ENTRA_BROWSER_CLIENT_ID: signIn.appId, ENTRA_BROWSER_REDIRECT_URI: 'https://audit.example.com', ENTRA_BROWSER_API_SCOPE: `api://${signIn.appId}/access_as_user`,
      ENTRA_API_AUDIENCE: signIn.appId, ENTRA_API_SCOPE: 'access_as_user', M365_CLIENT_ID: sharePoint.appId, M365_TENANT_CONSENT_ENABLED: 'true',
      M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: CONTROL, SHAREPOINT_DRIVE_ID: 'drive-audit', SHAREPOINT_FOLDER_ID: 'root-audit',
      M365_MAIL_TENANT_ID: TENANT, M365_MAIL_CLIENT_ID: mail.appId, M365_NOTIFICATION_SENDER: 'audit@contoso.com',
    });
    expect(applied.env.NOTIFICATION_PROVIDER).toBeUndefined();
    expect(Object.keys(applied.secrets).sort()).toEqual(['ENTRA_WEB_CLIENT_SECRET', 'M365_CLIENT_SECRET', 'M365_MAIL_CLIENT_SECRET']);
    expect(JSON.stringify([applied.changes, applied.notes, applied.env])).not.toContain('secret-');
    const mailPrincipal = tenant.principals.find(row => row.appId === mail.appId)!;
    expect(applied.notes.join('\n')).toContain(`New-ManagementRoleAssignment -App ${mail.appId} -Role 'Application Mail.Send' -CustomResourceScope 'AuditSphereJS mail sender'`);
    expect(applied.notes.join('\n')).toContain(`-ObjectId ${mailPrincipal.id}`);

    // A second run on the configured tenant changes nothing and makes no new secret.
    const env = { ...applied.env, ...applied.secrets };
    tenant.writes = [];
    const again = await reconcileTenant(graph, options({ apply: true }), env);
    expect(again.changes).toEqual([]);
    expect(tenant.writes).toEqual([]);
    expect(again.secrets).toEqual({});
    const rotated = await reconcileTenant(graph, options({ apply: true, rotateSecrets: true }), env);
    expect(Object.keys(rotated.secrets).sort()).toEqual(['ENTRA_WEB_CLIENT_SECRET', 'M365_CLIENT_SECRET', 'M365_MAIL_CLIENT_SECRET']);
  });

  test('refuses a namesake it did not make and any permission beyond what is needed, without changing them', async () => {
    const graph = (tenant: FakeTenant) => new Graph('https://graph.test', 'token', tenant.fetch, noSleep);
    const namesake = new FakeTenant();
    namesake.apps.push({ id: id(), appId: id(), displayName: 'AuditSphereJS Sign-in', tags: [], requiredResourceAccess: [] });
    await expect(reconcileTenant(graph(namesake), options({ apply: true }), {})).rejects.toThrow('was not made by this setup');
    expect(namesake.writes).toEqual([]);

    const configured = new FakeTenant();
    await reconcileTenant(graph(configured), options({ apply: true }), {});
    const sharePoint = configured.apps.find(row => row.displayName === 'AuditSphereJS SharePoint')!;
    const principal = configured.principals.find(row => row.appId === sharePoint.appId)!;

    configured.assignments.push({ principalId: principal.id, resourceId: GRAPH_SP, appRoleId: 'b633e1c5-b582-4048-a93e-9f11b44c7e96' });
    configured.writes = [];
    await expect(reconcileTenant(graph(configured), options({ apply: true }), {})).rejects.toThrow('beyond what AuditSphereJS needs');
    configured.assignments = [{ principalId: principal.id, resourceId: GRAPH_SP, appRoleId: SITES_SELECTED }];
    await reconcileTenant(graph(configured), options(), {});

    configured.sites[0]!.permissions[0]!.roles = ['owner'];
    await expect(reconcileTenant(graph(configured), options(), {})).rejects.toThrow('more than write');
    configured.sites[0]!.permissions[0]!.roles = ['read'];
    const raised = await reconcileTenant(graph(configured), options({ apply: true }), {});
    expect(raised.changes).toContain(`Raise AuditSphereJS SharePoint from read to write on ${SITE}`);
    expect(configured.sites[0]!.permissions[0]!.roles).toEqual(['write']);

    configured.sites[1]!.permissions.push({ id: id(), roles: ['read'], grantedToIdentitiesV2: [{ application: { id: sharePoint.appId } }] });
    await expect(reconcileTenant(graph(configured), options(), {})).rejects.toThrow('control site');
    configured.sites[1]!.permissions = [];

    const signIn = configured.apps.find(row => row.displayName === 'AuditSphereJS Sign-in')!;
    configured.grants[0]!.scope = 'openid profile email User.Read.All';
    await expect(reconcileTenant(graph(configured), options(), {})).rejects.toThrow('consented to more of Microsoft sign-in');
    configured.grants[0]!.scope = 'openid profile email';
    signIn.requiredResourceAccess = [...signIn.requiredResourceAccess, { resourceAppId: GRAPH, resourceAccess: [{ id: SITES_SELECTED, type: 'Role' }] }];
    configured.writes = [];
    await expect(reconcileTenant(graph(configured), options({ apply: true }), {})).rejects.toThrow('asks for permissions beyond');
    expect(configured.writes).toEqual([]);
  });

  test('leaves mail and the selected-site check off when their values are not given', async () => {
    const tenant = new FakeTenant();
    const graph = new Graph('https://graph.test', 'token', tenant.fetch, noSleep);
    const result = await reconcileTenant(graph, options({ apply: true, sender: '', controlSiteUrl: '' }), { SHAREPOINT_DRIVE_ID: 'kept', SHAREPOINT_FOLDER_ID: 'kept' });
    expect(tenant.apps.map(app => app.displayName)).toEqual(['AuditSphereJS Sign-in', 'AuditSphereJS SharePoint']);
    expect(result.env.M365_MAIL_CLIENT_ID).toBeUndefined();
    expect(result.env.M365_SELECTED_SITE_NEGATIVE_CONTROL_URL).toBeUndefined();
    expect(result.env.SHAREPOINT_DRIVE_ID).toBeUndefined();
    expect(result.notes.join('\n')).toContain('mail was left as it is');
  });

  test('reruns validate the control retained in the selected environment before changing the target grant', async () => {
    const tenant = new FakeTenant();
    const graph = new Graph('https://graph.test', 'token', tenant.fetch, noSleep);
    const setup = await reconcileTenant(graph, options({ apply: true }), {});
    const current = { ...setup.env, ...setup.secrets };
    const rerun = options({ controlSiteUrl: '' });
    const plan = await reconcileTenant(graph, rerun, current);
    expect(plan.env.M365_SELECTED_SITE_NEGATIVE_CONTROL_URL).toBe(CONTROL);
    expect(plan.notes.join(' ')).not.toContain('check stays off');

    const stale = { ...current, M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: SITE };
    await expect(reconcileTenant(graph, rerun, stale)).rejects.toThrow('different site');
    expect((await reconcileTenant(graph, options(), stale)).env.M365_SELECTED_SITE_NEGATIVE_CONTROL_URL).toBe(CONTROL);
    await expect(reconcileTenant(graph, rerun, { ...current,
      M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: 'https://fabrikam.sharepoint.com/sites/other' })).rejects.toThrow('same SharePoint host');

    const target = tenant.sites[0]!.permissions[0]!;
    target.roles = ['read'];
    tenant.sites[1]!.permissions.push({ ...target, id: id() });
    const before = tenant.writes.length;
    for (const apply of [false, true]) {
      await expect(reconcileTenant(graph, { ...rerun, apply }, current)).rejects.toThrow('control site');
      expect(tenant.writes).toHaveLength(before);
      expect(target.roles).toEqual(['read']);
    }
  });

  test('refuses a different tenant and a site address that is not the exact site', async () => {
    const tenant = new FakeTenant();
    const graph = new Graph('https://graph.test', 'token', tenant.fetch, noSleep);
    await expect(reconcileTenant(graph, options({ tenantId: '99999999-2222-4333-8444-555555555555' }), {})).rejects.toBeInstanceOf(SetupError);
    tenant.sites[0]!.webUrl = 'https://contoso.sharepoint.com/sites/audit/sub';
    await expect(reconcileTenant(graph, options(), {})).rejects.toThrow('Microsoft refused reading the SharePoint site');
  });

  test('updates only the named lines of the environment file', () => {
    const text = '# comment\nM365_CLIENT_ID=old\nOTHER="kept value"\n';
    const updated = updateEnvText(text, { M365_CLIENT_ID: 'new', M365_CLIENT_SECRET: 'abc$1' });
    expect(updated).toBe('# comment\nM365_CLIENT_ID=new\nOTHER="kept value"\nM365_CLIENT_SECRET=abc$1\n');
    expect(parseEnvText(updated)).toEqual({ M365_CLIENT_ID: 'new', OTHER: 'kept value', M365_CLIENT_SECRET: 'abc$1' });
    expect(() => updateEnvText(text, { M365_CLIENT_ID: 'a\nEVIL=1' })).toThrow('Refusing');
    expect(updateEnvText('', { A: '1' })).toBe('A=1\n');
  });
});

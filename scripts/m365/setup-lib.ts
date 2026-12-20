/**
 * One-command Microsoft 365 setup for AuditSphereJS (docs/microsoft365/tenant-setup.md, docs/parity D-P60).
 *
 * The source deploys Microsoft 365 through about 6,400 lines of PowerShell and certificate-bound plans. This port keeps the
 * parts that decide what the tenant ends up granting, and drops the operator ceremony:
 * - three single-tenant registrations, each marked with an ownership tag; an existing registration of the same name that
 *   this script did not make, or one carrying more than its intended permissions, is refused and never changed;
 * - sign-in: web sign-in, the browser app and the API scope, with tenant-wide consent to openid, profile, email and the
 *   API's own access_as_user scope only;
 * - SharePoint: Graph Sites.Selected declared for the in-app administrator consent, and write on the one chosen site;
 *   a second, unrelated site is checked to hold no grant for it;
 * - mail: no Entra permission at all; Exchange role-based access for applications scopes Mail.Send to the one sender
 *   mailbox, through commands printed for the administrator, so mail is never tenant-wide even for a moment.
 * Client secrets are written only to the private environment file, never printed. Nothing is changed until the
 * administrator confirms the printed plan.
 */
import { randomUUID } from 'node:crypto';

export const GRAPH_APP_ID = '00000003-0000-0000-c000-000000000000';
export const DEFAULT_AUTHORITY_ROOT = 'https://login.microsoftonline.com';
export const DEFAULT_GRAPH_ROOT = 'https://graph.microsoft.com';
/** Microsoft Graph Command Line Tools, Microsoft's own public client for administrative sign-in. */
export const DEFAULT_SETUP_CLIENT_ID = '14d82eec-204b-4c2f-b7e8-296a70dab67e';
export const SETUP_SCOPES = ['Application.ReadWrite.All', 'DelegatedPermissionGrant.ReadWrite.All', 'Sites.FullControl.All']
  .map(scope => `https://graph.microsoft.com/${scope}`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$/i;
const SIGN_IN_SCOPES = ['openid', 'profile', 'email'];
const API_SCOPE = 'access_as_user';
const SECRET_DAYS = 180;

export type Capability = 'SIGN_IN' | 'SHAREPOINT' | 'MAIL';
export const DISPLAY_NAMES: Record<Capability, string> = {
  SIGN_IN: 'AuditSphereJS Sign-in', SHAREPOINT: 'AuditSphereJS SharePoint', MAIL: 'AuditSphereJS Mail',
};

export class SetupError extends Error {}

export type SetupOptions = {
  tenantId: string;
  webOrigin: string;
  siteUrl: string;
  controlSiteUrl: string;
  sender: string;
  envFile: string;
  apply: boolean;
  rotateSecrets: boolean;
  authorityRoot: string;
  graphRoot: string;
  setupClientId: string;
};

function sharePointSite(value: string): URL | null {
  if (value.length > 2000 || !URL.canParse(value)) return null;
  const url = new URL(value);
  const ok = url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' && url.search === ''
    && url.hash === '' && url.hostname.toLowerCase().endsWith('.sharepoint.com') && !value.includes('?') && !value.includes('#');
  return ok ? url : null;
}

function testRoot(env: NodeJS.ProcessEnv, value: string | undefined, name: string, fallback: string): string {
  if (value === undefined || value === '') return fallback;
  if (env.NODE_ENV !== 'test') throw new SetupError(`${name} may be changed only in tests`);
  if (!URL.canParse(value) || new URL(value).origin !== value) throw new SetupError(`${name} must be an origin`);
  return value;
}

function checkedControlSite(siteUrl: string, controlSiteUrl: string): string {
  const site = sharePointSite(siteUrl);
  if (!site) throw new SetupError('Give the exact HTTPS address of the SharePoint site with --site');
  if (controlSiteUrl !== '') {
    const control = sharePointSite(controlSiteUrl);
    if (!control) throw new SetupError('--control-site must be the exact HTTPS address of a SharePoint site');
    if (control.hostname.toLowerCase() !== site.hostname.toLowerCase()) throw new SetupError('--control-site must be on the same SharePoint host as --site');
    if (control.pathname.replace(/\/$/, '').toLowerCase() === site.pathname.replace(/\/$/, '').toLowerCase()) throw new SetupError('--control-site must be a different site from --site');
  }
  return controlSiteUrl.replace(/\/$/, '');
}

// An omitted flag does not erase a control already used by the runtime.
export function effectiveControlSite(options: SetupOptions, current: NodeJS.ProcessEnv): string {
  return checkedControlSite(options.siteUrl, options.controlSiteUrl || current.M365_SELECTED_SITE_NEGATIVE_CONTROL_URL || '');
}

/** Reads the command line. Every value the tenant change depends on is checked here, before anyone signs in. */
export function parseSetupArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): SetupOptions {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const known = ['--tenant', '--web-origin', '--site', '--control-site', '--sender', '--env-file', '--authority-root', '--graph-root', '--setup-client-id'];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === '--apply' || argument === '--rotate-secrets') { flags.add(argument); continue; }
    if (!known.includes(argument)) throw new SetupError(`Unknown option ${argument}`);
    const value = argv[++index];
    if (value === undefined || value.startsWith('--')) throw new SetupError(`${argument} needs a value`);
    if (values.has(argument)) throw new SetupError(`${argument} was given twice`);
    values.set(argument, value);
  }
  const tenantId = values.get('--tenant') ?? env.M365_TENANT_ID ?? '';
  if (!UUID.test(tenantId)) throw new SetupError('Give the directory (tenant) ID with --tenant');
  const webOrigin = values.get('--web-origin') ?? env.WEB_ORIGIN ?? '';
  if (!URL.canParse(webOrigin) || new URL(webOrigin).origin !== webOrigin.replace(/\/$/, '')) throw new SetupError('Give the address staff open, such as https://audit.example.com, with --web-origin');
  const origin = new URL(webOrigin);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)) throw new SetupError('--web-origin must use HTTPS, or http://localhost for a local copy');
  const siteUrl = values.get('--site') ?? '';
  const controlSiteUrl = checkedControlSite(siteUrl, values.get('--control-site') ?? '');
  const sender = values.get('--sender') ?? '';
  if (sender !== '' && !EMAIL.test(sender)) throw new SetupError('--sender must be the mailbox address that sends AuditSphereJS mail');
  const setupClientId = values.get('--setup-client-id') ?? DEFAULT_SETUP_CLIENT_ID;
  if (!UUID.test(setupClientId)) throw new SetupError('--setup-client-id must be an application (client) ID');
  return {
    tenantId: tenantId.toLowerCase(), webOrigin: origin.origin, siteUrl: siteUrl.replace(/\/$/, ''), controlSiteUrl,
    sender: sender.toLowerCase(), envFile: values.get('--env-file') ?? '.env', apply: flags.has('--apply'), rotateSecrets: flags.has('--rotate-secrets'),
    authorityRoot: testRoot(env, values.get('--authority-root'), '--authority-root', DEFAULT_AUTHORITY_ROOT),
    graphRoot: testRoot(env, values.get('--graph-root'), '--graph-root', DEFAULT_GRAPH_ROOT), setupClientId,
  };
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export type Sleep = (milliseconds: number) => Promise<void>;
const realSleep: Sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

/**
 * Device-code sign-in for the administrator, fenced to the named tenant. The message Microsoft returns (the address and
 * the one-time code to type there) is shown to the administrator as it is.
 */
export async function signInAdministrator(options: SetupOptions, fetcher: Fetch, show: (line: string) => void, sleep: Sleep = realSleep): Promise<string> {
  const base = `${options.authorityRoot}/${options.tenantId}/oauth2/v2.0`;
  const form = (values: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values).toString() });
  const start = await fetcher(`${base}/devicecode`, form({ client_id: options.setupClientId, scope: SETUP_SCOPES.join(' ') }));
  const device = await start.json().catch(() => ({})) as { device_code?: string; message?: string; interval?: number; expires_in?: number };
  if (!start.ok || typeof device.device_code !== 'string' || typeof device.message !== 'string') throw new SetupError('Microsoft did not start the administrator sign-in');
  show(device.message);
  let interval = Math.min(Math.max(Number(device.interval) || 5, 1), 30);
  const deadline = Date.now() + Math.min(Math.max(Number(device.expires_in) || 900, 60), 1800) * 1000;
  while (Date.now() < deadline) {
    await sleep(interval * 1000);
    const response = await fetcher(`${base}/token`, form({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: options.setupClientId, device_code: device.device_code }));
    const body = await response.json().catch(() => ({})) as { access_token?: string; error?: string };
    if (response.ok && typeof body.access_token === 'string') {
      if (tokenTenant(body.access_token) !== options.tenantId) throw new SetupError('The administrator signed in to a different tenant');
      return body.access_token;
    }
    if (body.error === 'authorization_pending') continue;
    if (body.error === 'slow_down') { interval = Math.min(interval + 5, 30); continue; }
    throw new SetupError(body.error === 'authorization_declined' ? 'The administrator declined the sign-in' : 'The administrator sign-in did not finish');
  }
  throw new SetupError('The administrator sign-in timed out');
}

function tokenTenant(token: string): string {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { tid?: unknown };
    return typeof payload.tid === 'string' ? payload.tid.toLowerCase() : '';
  } catch { return ''; }
}

type Json = Record<string, unknown>;

/** A small Graph client. Errors name the step and Microsoft's error code, never a response body. */
export class Graph {
  constructor(private readonly root: string, private readonly token: string, private readonly fetcher: Fetch, private readonly sleep: Sleep = realSleep) {}

  async call(method: string, path: string, body?: unknown, step = path): Promise<Json> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.fetcher(`${this.root}/v1.0${path}`, {
        method, headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.status === 204) return {};
      const json = await response.json().catch(() => ({})) as Json;
      if (response.ok) return json;
      const code = typeof (json.error as Json | undefined)?.code === 'string' ? (json.error as Json).code as string : `http-${response.status}`;
      // A new registration takes a few seconds to reach every directory replica.
      const replicating = response.status === 404 || code === 'Request_ResourceNotFound' || code === 'Request_BadRequest';
      if ((response.status === 429 || response.status >= 500 || (replicating && method !== 'GET')) && attempt < 5) { await this.sleep(2000 * (attempt + 1)); continue; }
      throw new SetupError(`Microsoft refused ${step} (${code})`);
    }
  }

  async list(path: string): Promise<Json[]> {
    const body = await this.call('GET', path);
    if (!Array.isArray(body.value) || typeof body['@odata.nextLink'] === 'string') throw new SetupError(`Microsoft returned an unexpected list for ${path.split('?')[0]}`);
    return body.value as Json[];
  }
}

export type EnvUpdates = Record<string, string>;
export type SetupResult = { changes: string[]; env: EnvUpdates; secrets: Record<string, string>; notes: string[]; complete: boolean };

type Resource = { id: string; appRoles: Json[]; oauth2PermissionScopes: Json[] };
type App = { id: string; appId: string; tags: string[] } & Json;

function ownershipTag(tenantId: string, capability: Capability): string {
  return `auditspherejs:${tenantId}:${capability.toLowerCase()}`;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function sameSet(left: string[], right: string[]): boolean {
  const a = [...new Set(left.map(item => item.toLowerCase()))].sort(), b = [...new Set(right.map(item => item.toLowerCase()))].sort();
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** resourceAppId|Type|id keys for an application's declared permissions. */
function declared(requiredResourceAccess: unknown): string[] {
  if (!Array.isArray(requiredResourceAccess)) return [];
  return requiredResourceAccess.flatMap(entry => {
    const resource = (entry as Json).resourceAppId;
    const access = (entry as Json).resourceAccess;
    return Array.isArray(access) ? access.map(item => `${String(resource).toLowerCase()}|${String((item as Json).type)}|${String((item as Json).id).toLowerCase()}`) : [];
  });
}

function asResourceAccess(keys: string[]): Json[] {
  const grouped = new Map<string, Json[]>();
  for (const key of keys) {
    const [resourceAppId, type, id] = key.split('|') as [string, string, string];
    grouped.set(resourceAppId, [...(grouped.get(resourceAppId) ?? []), { id, type }]);
  }
  return [...grouped].map(([resourceAppId, resourceAccess]) => ({ resourceAppId, resourceAccess }));
}

function lookup(items: Json[], value: string, kind: string): string {
  const match = items.filter(item => item.value === value && item.isEnabled !== false);
  if (match.length !== 1 || typeof match[0]!.id !== 'string') throw new SetupError(`Microsoft Graph does not publish the ${kind} ${value}`);
  return (match[0]!.id as string).toLowerCase();
}

function secretMissing(value: string | undefined): boolean {
  return value === undefined || value.length < 8 || value.startsWith('replace-');
}

class Run {
  readonly changes: string[] = [];
  readonly env: EnvUpdates = {};
  readonly secrets: Record<string, string> = {};
  readonly notes: string[] = [];
  complete = true;
  constructor(readonly graph: Graph, readonly options: SetupOptions, readonly current: NodeJS.ProcessEnv, readonly now: Date) {}

  async write<T extends Json>(description: string, work: () => Promise<T>): Promise<T | null> {
    this.changes.push(description);
    if (!this.options.apply) { return null; }
    return work();
  }

  async graphResource(): Promise<Resource> {
    const rows = await this.graph.list(`/servicePrincipals?$filter=appId eq '${GRAPH_APP_ID}'&$select=id,appRoles,oauth2PermissionScopes`);
    if (rows.length !== 1 || typeof rows[0]!.id !== 'string') throw new SetupError('Microsoft Graph is not available in this tenant');
    return { id: rows[0]!.id as string, appRoles: (rows[0]!.appRoles as Json[] | undefined) ?? [], oauth2PermissionScopes: (rows[0]!.oauth2PermissionScopes as Json[] | undefined) ?? [] };
  }

  /** Finds this script's registration by name and ownership tag, refusing a namesake it did not make. */
  async registration(capability: Capability): Promise<App | null> {
    const name = DISPLAY_NAMES[capability], tag = ownershipTag(this.options.tenantId, capability);
    const rows = await this.graph.list(`/applications?$filter=displayName eq '${name}'&$select=id,appId,tags,displayName,signInAudience,web,spa,api,identifierUris,requiredResourceAccess,passwordCredentials`);
    if (rows.length > 1) throw new SetupError(`More than one application is named ${name}; remove the extra one before running setup`);
    if (!rows.length) return null;
    const app = rows[0] as App;
    if (!strings(app.tags).includes(tag)) throw new SetupError(`An application named ${name} already exists but was not made by this setup; rename or remove it first`);
    return app;
  }

  async ensureRegistration(capability: Capability): Promise<App | null> {
    const existing = await this.registration(capability);
    if (existing) return existing;
    const name = DISPLAY_NAMES[capability];
    return this.write(`Register the ${name} application`, async () => {
      const created = await this.graph.call('POST', '/applications', { displayName: name, signInAudience: 'AzureADMyOrg', tags: [ownershipTag(this.options.tenantId, capability)] }, `registering ${name}`) as App;
      if (typeof created.id !== 'string' || !UUID.test(String(created.appId))) throw new SetupError(`Microsoft did not return the new ${name} registration`);
      return { ...created, tags: strings(created.tags) };
    });
  }

  /** The service principal is the registration's identity in this tenant; a namesake without the tag is refused. */
  async principal(capability: Capability, app: App): Promise<Json | null> {
    const tag = ownershipTag(this.options.tenantId, capability);
    const rows = await this.graph.list(`/servicePrincipals?$filter=appId eq '${app.appId}'&$select=id,appId,appOwnerOrganizationId,tags`);
    if (rows.length > 1) throw new SetupError(`More than one identity exists for ${DISPLAY_NAMES[capability]}`);
    if (rows.length) {
      const principal = rows[0]!;
      if (!strings(principal.tags).includes(tag) || String(principal.appOwnerOrganizationId ?? '').toLowerCase() !== this.options.tenantId) throw new SetupError(`The identity for ${DISPLAY_NAMES[capability]} was not made by this setup`);
      return principal;
    }
    return this.write(`Create the ${DISPLAY_NAMES[capability]} identity in this tenant`, async () => {
      const created = await this.graph.call('POST', '/servicePrincipals', { appId: app.appId, tags: [tag] }, `creating the ${DISPLAY_NAMES[capability]} identity`);
      if (typeof created.id !== 'string') throw new SetupError(`Microsoft did not return the ${DISPLAY_NAMES[capability]} identity`);
      return created;
    });
  }

  /** Refuses an identity that already holds application permissions beyond the one it is meant to have. */
  async refuseExtraRoles(capability: Capability, principalId: string, allowed: string[]): Promise<void> {
    const rows = await this.graph.list(`/servicePrincipals/${principalId}/appRoleAssignments?$select=resourceId,appRoleId`);
    const extra = rows.filter(row => !allowed.includes(`${String(row.resourceId).toLowerCase()}|${String(row.appRoleId).toLowerCase()}`));
    if (extra.length) throw new SetupError(`${DISPLAY_NAMES[capability]} already holds application permissions beyond what AuditSphereJS needs; remove them in Entra before running setup`);
  }

  async declare(capability: Capability, app: App, wanted: string[], patch: Json, describe: string): Promise<void> {
    const current = declared(app.requiredResourceAccess);
    const extra = current.filter(key => !wanted.includes(key));
    if (extra.length) throw new SetupError(`${DISPLAY_NAMES[capability]} asks for permissions beyond what AuditSphereJS needs; remove them in Entra before running setup`);
    const body: Json = { ...patch };
    if (app.signInAudience !== 'AzureADMyOrg') body.signInAudience = 'AzureADMyOrg';
    const access = sameSet(current, wanted) ? null : { requiredResourceAccess: asResourceAccess(wanted) };
    if (!Object.keys(body).length && !access) return;
    // The permission list may name the application's own API scope, so it goes in after that scope exists.
    await this.write(describe, async () => {
      if (Object.keys(body).length) await this.graph.call('PATCH', `/applications/${app.id}`, body, `updating ${DISPLAY_NAMES[capability]}`);
      if (access) await this.graph.call('PATCH', `/applications/${app.id}`, access, `updating the permissions of ${DISPLAY_NAMES[capability]}`);
      return {};
    });
  }

  /** Adds a client secret when the environment file has none for this registration, or when rotation was asked for. */
  async secret(capability: Capability, app: App, idKey: string, secretKey: string): Promise<void> {
    const same = (this.current[idKey] ?? '').toLowerCase() === app.appId.toLowerCase();
    if (same && !secretMissing(this.current[secretKey]) && !this.options.rotateSecrets) return;
    const end = new Date(this.now.getTime() + SECRET_DAYS * 86_400_000);
    const created = await this.write(`Create a client secret for ${DISPLAY_NAMES[capability]}, valid until ${end.toISOString().slice(0, 10)}, and save it to ${this.options.envFile}`,
      () => this.graph.call('POST', `/applications/${app.id}/addPassword`, { passwordCredential: { displayName: `AuditSphereJS setup ${this.now.toISOString().slice(0, 10)}`, endDateTime: end.toISOString() } }, `creating the ${DISPLAY_NAMES[capability]} secret`));
    if (!created) return;
    if (typeof created.secretText !== 'string' || created.secretText.length < 8) throw new SetupError(`Microsoft did not return the ${DISPLAY_NAMES[capability]} secret`);
    this.secrets[secretKey] = created.secretText;
  }

  async delegatedGrant(clientId: string, resourceId: string, scopes: string[], label: string): Promise<void> {
    const rows = await this.graph.list(`/oauth2PermissionGrants?$filter=clientId eq '${clientId}' and resourceId eq '${resourceId}'`);
    const tenantWide = rows.filter(row => row.consentType === 'AllPrincipals');
    if (rows.length !== tenantWide.length) throw new SetupError(`${DISPLAY_NAMES.SIGN_IN} has per-user consents to ${label}; remove them in Entra before running setup`);
    if (tenantWide.length > 1) throw new SetupError(`${DISPLAY_NAMES.SIGN_IN} has more than one consent to ${label}`);
    const existing = tenantWide[0];
    const granted = String(existing?.scope ?? '').split(' ').filter(Boolean);
    if (granted.some(scope => !scopes.includes(scope))) throw new SetupError(`${DISPLAY_NAMES.SIGN_IN} is consented to more of ${label} than AuditSphereJS needs; remove the extra consent in Entra before running setup`);
    if (existing && sameSet(granted, scopes)) return;
    await this.write(`Consent for every staff member to ${label}: ${scopes.join(', ')}`, () => existing
      ? this.graph.call('PATCH', `/oauth2PermissionGrants/${String(existing.id)}`, { scope: scopes.join(' ') }, `updating the ${label} consent`)
      : this.graph.call('POST', '/oauth2PermissionGrants', { clientId, consentType: 'AllPrincipals', resourceId, scope: scopes.join(' ') }, `granting the ${label} consent`));
  }

  async site(url: string, label: string): Promise<{ id: string; drive: string; root: string } | null> {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/$/, '');
    const site = await this.graph.call('GET', `/sites/${parsed.hostname}:${path === '' ? '/' : path}?$select=id,webUrl`, undefined, `reading the ${label}`);
    if (typeof site.id !== 'string') throw new SetupError(`The ${label} was not found`);
    if (String(site.webUrl ?? '').replace(/\/$/, '').toLowerCase() !== url.toLowerCase()) throw new SetupError(`The ${label} address is not the exact address of a site; use the address shown on the site's home page`);
    if (label !== 'SharePoint site') return { id: site.id, drive: '', root: '' };
    const drive = await this.graph.call('GET', `/sites/${site.id}/drive?$select=id`, undefined, 'reading the site library');
    const root = await this.graph.call('GET', `/sites/${site.id}/drive/root?$select=id`, undefined, 'reading the site library');
    if (typeof drive.id !== 'string' || typeof root.id !== 'string') throw new SetupError('The site has no document library');
    return { id: site.id, drive: drive.id, root: root.id };
  }

  async sitePermissions(siteId: string, appId: string): Promise<Json[]> {
    const rows = await this.graph.list(`/sites/${siteId}/permissions`);
    return rows.filter(row => [...(row.grantedToIdentitiesV2 as Json[] | undefined ?? []), ...(row.grantedToIdentities as Json[] | undefined ?? [])]
      .some(identity => String(((identity as Json).application as Json | undefined)?.id ?? '').toLowerCase() === appId.toLowerCase()));
  }
}

/**
 * Plans, or with options.apply makes, every tenant change. Plan mode reads only. A step that depends on a registration
 * the plan would create is listed as part of that creation and checked again when the change is made.
 */
export async function reconcileTenant(graph: Graph, options: SetupOptions, current: NodeJS.ProcessEnv, now = new Date()): Promise<SetupResult> {
  const controlSiteUrl = effectiveControlSite(options, current);
  const run = new Run(graph, options, current, now);
  const organization = await graph.list('/organization?$select=id');
  if (organization.length !== 1 || String(organization[0]!.id).toLowerCase() !== options.tenantId) throw new SetupError('The signed-in administrator is not in the named tenant');
  const resource = await run.graphResource();
  const signInScopeIds = SIGN_IN_SCOPES.map(scope => lookup(resource.oauth2PermissionScopes, scope, 'delegated permission'));
  const sitesSelected = lookup(resource.appRoles, 'Sites.Selected', 'application permission');
  const site = await run.site(options.siteUrl, 'SharePoint site');
  const control = controlSiteUrl === '' ? null : await run.site(controlSiteUrl, 'control site');
  if (control && control.id === site!.id) throw new SetupError('The control site must be a different site from the SharePoint site');

  // Sign-in: web sign-in, the browser app and the API it calls share one registration.
  const signIn = await run.ensureRegistration('SIGN_IN');
  if (signIn) {
    const scopes = (signIn.api as Json | undefined)?.oauth2PermissionScopes as Json[] | undefined ?? [];
    if (scopes.some(scope => scope.value !== API_SCOPE)) throw new SetupError(`${DISPLAY_NAMES.SIGN_IN} exposes scopes other than ${API_SCOPE}; remove them in Entra before running setup`);
    const scopeId = typeof scopes[0]?.id === 'string' ? (scopes[0].id as string).toLowerCase() : randomUUID();
    const identifier = `api://${signIn.appId}`;
    const webRedirect = `${options.webOrigin}/auth/signin-oidc`;
    const patch: Json = {};
    if (!sameSet(strings(signIn.identifierUris), [identifier])) patch.identifierUris = [identifier];
    if (!sameSet(strings((signIn.web as Json | undefined)?.redirectUris), [webRedirect])) patch.web = { redirectUris: [webRedirect], implicitGrantSettings: { enableIdTokenIssuance: false, enableAccessTokenIssuance: false } };
    if (!sameSet(strings((signIn.spa as Json | undefined)?.redirectUris), [options.webOrigin])) patch.spa = { redirectUris: [options.webOrigin] };
    const api = signIn.api as Json | undefined;
    if (!scopes.length || api?.requestedAccessTokenVersion !== 2 || scopes[0]!.isEnabled !== true || scopes[0]!.type !== 'Admin') {
      patch.api = { requestedAccessTokenVersion: 2, oauth2PermissionScopes: [{
        id: scopeId, value: API_SCOPE, type: 'Admin', isEnabled: true,
        adminConsentDisplayName: 'Use AuditSphereJS', adminConsentDescription: 'Lets staff use AuditSphereJS as themselves.',
      }] };
    }
    const wanted = [...signInScopeIds.map(id => `${GRAPH_APP_ID}|Scope|${id}`), `${signIn.appId.toLowerCase()}|Scope|${scopeId}`];
    await run.declare('SIGN_IN', signIn, wanted, patch, `Set ${DISPLAY_NAMES.SIGN_IN} to sign staff in at ${options.webOrigin} and expose the ${API_SCOPE} scope`);
    const principal = await run.principal('SIGN_IN', signIn);
    if (principal) {
      await run.refuseExtraRoles('SIGN_IN', String(principal.id), []);
      await run.delegatedGrant(String(principal.id), resource.id, SIGN_IN_SCOPES, 'Microsoft sign-in');
      await run.delegatedGrant(String(principal.id), String(principal.id), [API_SCOPE], 'the AuditSphereJS API');
    } else run.changes.push(`Consent for every staff member to Microsoft sign-in (${SIGN_IN_SCOPES.join(', ')}) and the ${API_SCOPE} scope`);
    Object.assign(run.env, {
      M365_TENANT_ID: options.tenantId, ENTRA_WEB_CLIENT_ID: signIn.appId, ENTRA_WEB_REDIRECT_URI: webRedirect,
      ENTRA_BROWSER_CLIENT_ID: signIn.appId, ENTRA_BROWSER_REDIRECT_URI: options.webOrigin, ENTRA_BROWSER_API_SCOPE: `${identifier}/${API_SCOPE}`,
      ENTRA_API_AUDIENCE: signIn.appId, ENTRA_API_SCOPE: API_SCOPE,
    });
    await run.secret('SIGN_IN', signIn, 'ENTRA_WEB_CLIENT_ID', 'ENTRA_WEB_CLIENT_SECRET');
  } else run.complete = false;

  // SharePoint: Sites.Selected is declared for the administrator consent in Administration > Microsoft 365, and the
  // application gets write on the chosen site only.
  const sharePoint = await run.ensureRegistration('SHAREPOINT');
  if (sharePoint) {
    const consentBase = `${options.webOrigin}/auth/m365-consent`;
    const redirects = [`${consentBase}/callback`, `${consentBase}/identity-callback`];
    const patch: Json = {};
    if (!sameSet(strings((sharePoint.web as Json | undefined)?.redirectUris), redirects)) patch.web = { redirectUris: redirects, implicitGrantSettings: { enableIdTokenIssuance: false, enableAccessTokenIssuance: false } };
    if (strings(sharePoint.identifierUris).length || ((sharePoint.api as Json | undefined)?.oauth2PermissionScopes as Json[] | undefined)?.length) throw new SetupError(`${DISPLAY_NAMES.SHAREPOINT} exposes an API; remove it in Entra before running setup`);
    await run.declare('SHAREPOINT', sharePoint, [`${GRAPH_APP_ID}|Role|${sitesSelected}`], patch, `Set ${DISPLAY_NAMES.SHAREPOINT} to ask only for Sites.Selected, with the consent pages at ${consentBase}`);
    const principal = await run.principal('SHAREPOINT', sharePoint);
    if (principal) await run.refuseExtraRoles('SHAREPOINT', String(principal.id), [`${resource.id.toLowerCase()}|${sitesSelected}`]);
    if (control && (await run.sitePermissions(control.id, sharePoint.appId)).length) throw new SetupError(`${DISPLAY_NAMES.SHAREPOINT} already has access to the control site, so the control proves nothing; remove that grant or choose another control site`);
    const grants = await run.sitePermissions(site!.id, sharePoint.appId);
    if (grants.some(grant => strings(grant.roles).some(role => role !== 'write' && role !== 'read'))) throw new SetupError(`${DISPLAY_NAMES.SHAREPOINT} holds more than write on the SharePoint site; remove that grant before running setup`);
    if (grants.length > 1) throw new SetupError(`${DISPLAY_NAMES.SHAREPOINT} holds more than one grant on the SharePoint site; remove the extra one before running setup`);
    if (!grants.length) {
      await run.write(`Give ${DISPLAY_NAMES.SHAREPOINT} write on ${options.siteUrl} only`, () => run.graph.call('POST', `/sites/${site!.id}/permissions`, {
        roles: ['write'], grantedToIdentities: [{ application: { id: sharePoint.appId, displayName: DISPLAY_NAMES.SHAREPOINT } }],
      }, 'granting the site'));
    } else if (!strings(grants[0]!.roles).includes('write')) {
      await run.write(`Raise ${DISPLAY_NAMES.SHAREPOINT} from read to write on ${options.siteUrl}`, () => run.graph.call('PATCH', `/sites/${site!.id}/permissions/${String(grants[0]!.id)}`, { roles: ['write'] }, 'updating the site grant'));
    }
    Object.assign(run.env, { M365_TENANT_ID: options.tenantId, M365_CLIENT_ID: sharePoint.appId, M365_TENANT_CONSENT_ENABLED: 'true' });
    if (controlSiteUrl) run.env.M365_SELECTED_SITE_NEGATIVE_CONTROL_URL = controlSiteUrl;
    else run.notes.push('No --control-site was given, so the selected-site check stays off. Give an unrelated site on the same host to switch it on.');
    if (!current.SHAREPOINT_DRIVE_ID && !current.SHAREPOINT_FOLDER_ID) Object.assign(run.env, { SHAREPOINT_DRIVE_ID: site!.drive, SHAREPOINT_FOLDER_ID: site!.root });
    await run.secret('SHAREPOINT', sharePoint, 'M365_CLIENT_ID', 'M365_CLIENT_SECRET');
    run.notes.push('Next, sign in to AuditSphereJS as an administrator and open Administration > Microsoft 365 > Connect, so Microsoft records the consent to Sites.Selected.');
  } else run.complete = false;

  // Mail: no Entra permission; Exchange scopes Mail.Send to the one sender mailbox.
  if (options.sender) {
    const mail = await run.ensureRegistration('MAIL');
    if (mail) {
      const patch: Json = {};
      if (strings((mail.web as Json | undefined)?.redirectUris).length) patch.web = { redirectUris: [] };
      if (strings(mail.identifierUris).length) throw new SetupError(`${DISPLAY_NAMES.MAIL} exposes an API; remove it in Entra before running setup`);
      await run.declare('MAIL', mail, [], patch, `Keep ${DISPLAY_NAMES.MAIL} free of tenant-wide permissions`);
      const principal = await run.principal('MAIL', mail);
      if (principal) await run.refuseExtraRoles('MAIL', String(principal.id), []);
      Object.assign(run.env, { M365_MAIL_TENANT_ID: options.tenantId, M365_MAIL_CLIENT_ID: mail.appId, M365_NOTIFICATION_SENDER: options.sender });
      await run.secret('MAIL', mail, 'M365_MAIL_CLIENT_ID', 'M365_MAIL_CLIENT_SECRET');
      const scopeName = 'AuditSphereJS mail sender';
      run.notes.push([
        `Mail stays off until Exchange lets ${DISPLAY_NAMES.MAIL} send as ${options.sender} only. Run these in Exchange Online PowerShell (Connect-ExchangeOnline):`,
        `  New-ServicePrincipal -AppId ${mail.appId} -ObjectId ${principal ? String(principal.id) : '<identity ID shown after --apply>'} -DisplayName '${DISPLAY_NAMES.MAIL}'`,
        `  New-ManagementScope -Name '${scopeName}' -RecipientRestrictionFilter "PrimarySmtpAddress -eq '${options.sender}'"`,
        `  New-ManagementRoleAssignment -App ${mail.appId} -Role 'Application Mail.Send' -CustomResourceScope '${scopeName}'`,
        `  Test-ServicePrincipalAuthorization -Identity ${mail.appId} -Resource ${options.sender}`,
        'When the last command shows InScope True, set NOTIFICATION_PROVIDER=graph and restart the API and worker.',
      ].join('\n'));
    } else run.complete = false;
  } else run.notes.push('No --sender was given, so mail was left as it is.');
  return { changes: run.changes, env: run.env, secrets: run.secrets, notes: run.notes, complete: run.complete };
}

/** Replaces each named line of an environment file, or adds it, keeping every other line exactly as it was. */
export function updateEnvText(text: string, updates: EnvUpdates): string {
  let result = text;
  for (const [key, value] of Object.entries(updates)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || /[\r\n]/.test(value)) throw new SetupError(`Refusing to write ${key}`);
    const line = new RegExp(`^${key}=.*$`, 'm');
    result = line.test(result) ? result.replace(line, () => `${key}=${value}`) : `${result.replace(/\n*$/, '')}${result.trim() === '' ? '' : '\n'}${key}=${value}\n`;
  }
  return result.endsWith('\n') ? result : `${result}\n`;
}

/** Reads KEY=value lines; quoted values are returned without their quotes. */
export function parseEnvText(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) values[match[1]!] = match[2]!.replace(/^(['"])(.*)\1$/, '$2');
  }
  return values;
}

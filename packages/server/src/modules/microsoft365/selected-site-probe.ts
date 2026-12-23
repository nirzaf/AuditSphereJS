import { matchesGraphApplication } from '../../platform/graph-application.js';
import { sharePointSiteUrl, type SelectedSiteConfig } from '../../platform/selected-site-config.js';

/**
 * Read-only Microsoft Graph checks of the selected SharePoint site (source GraphSelectedResourceProbe and
 * CertificateSelectedSiteTokenSource, docs/parity C03 and D-P57). Target identifiers always come from the caller's
 * database record, never from a browser, and nothing here writes to Microsoft or to the database.
 */
export class SelectedSiteBlocked extends Error {
  constructor(readonly code: string) { super(code); }
}
export class SelectedSiteThrottled extends Error {
  private readonly delayMs: number;
  private readonly dateMs: number;

  constructor(response: Response) {
    super('selected-resource-throttled');
    const value = response.headers.get('retry-after')?.trim() ?? '';
    // Parse only integer seconds or an exact HTTP date. Do not keep raw
    // response data or allow Date.parse to reinterpret decimals as dates.
    const seconds = /^[0-9]+$/.test(value) ? Number(value) : 0;
    this.delayMs = Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : 0;
    const date = new Date(value);
    this.dateMs = Number.isFinite(date.getTime()) && date.toUTCString() === value ? date.getTime() : 0;
  }

  retryAt(now: Date, minimumMs: number): Date {
    const fallback = now.getTime() + minimumMs;
    const deadline = Math.max(fallback, now.getTime() + this.delayMs, this.dateMs);
    return new Date(deadline <= Date.UTC(9999, 11, 31, 23, 59, 59) ? deadline : fallback);
  }
}

export type ProbeDependencies = { fetch?: typeof fetch };
export type SelectedSiteToken = { accessToken: string; tenantId: string; roles: string[] };
export type BoundaryTarget = { tenantId: string; credentialReference: string; siteUrl: string; siteId: string; driveId: string; rootFolderId: string };

const GRAPH_AUDIENCES = ['https://graph.microsoft.com', '00000003-0000-0000-c000-000000000000'];

function claimsOf(token: string): Record<string, unknown> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new SelectedSiteBlocked('selected-resource-token-invalid');
  try {
    const parsed = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('claims');
    return parsed as Record<string, unknown>;
  } catch { throw new SelectedSiteBlocked('selected-resource-token-invalid'); }
}

/**
 * Source CertificateSelectedSiteTokenSource.GetAsync with the deployment's application secret (D-P57). The token is
 * received directly from the fixed Microsoft endpoint; its claims are checked as a fence: the exact tenant, Microsoft Graph
 * as audience, not expired, issued to this application, and exactly one application role, Sites.Selected.
 */
export async function selectedSiteToken(config: SelectedSiteConfig, tenantId: string, credentialReference: string,
  dependencies: ProbeDependencies = {}): Promise<SelectedSiteToken> {
  if (tenantId.toLowerCase() !== config.tenantId || credentialReference !== config.credentialReference)
    throw new SelectedSiteBlocked('selected-resource-credential-mismatch');
  let response: Response;
  try {
    response = await (dependencies.fetch ?? fetch)(`${config.authorityRoot}/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
    });
  } catch { throw new SelectedSiteBlocked('selected-resource-token-rejected'); }
  if (response.status === 429 || response.status === 503) throw new SelectedSiteThrottled(response);
  if (!response.ok) throw new SelectedSiteBlocked('selected-resource-token-rejected');
  const body = await response.json().catch(() => null) as { access_token?: unknown } | null;
  if (!body || typeof body.access_token !== 'string' || body.access_token.trim() === '') throw new SelectedSiteBlocked('selected-resource-token-missing');
  const claims = claimsOf(body.access_token);
  const now = Math.floor(Date.now() / 1000);
  const roles = Array.isArray(claims.roles) ? claims.roles.filter((role): role is string => typeof role === 'string') : null;
  if (typeof claims.tid !== 'string' || claims.tid.toLowerCase() !== config.tenantId
    || typeof claims.aud !== 'string' || !GRAPH_AUDIENCES.includes(claims.aud)
    || typeof claims.exp !== 'number' || !Number.isSafeInteger(claims.exp) || claims.exp <= now
    || (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || !Number.isSafeInteger(claims.nbf) || claims.nbf > now))
    || !matchesGraphApplication(claims, config.clientId)
    || !roles || roles.length !== (claims.roles as unknown[]).length || roles.length !== 1 || roles[0] !== 'Sites.Selected')
    throw new SelectedSiteBlocked('selected-resource-token-invalid');
  return { accessToken: body.access_token, tenantId: claims.tid.toLowerCase(), roles };
}

const pathOf = (value: string) => new URL(value).pathname.replace(/\/+$/, '').toLowerCase();
const sameSiteHost = (child: string, site: string) => new URL(child).hostname.toLowerCase() === new URL(site).hostname.toLowerCase();
/** Source SameSiteUrl: scheme, host and path compared without a trailing slash and without case. */
const sameSiteUrl = (observed: unknown, expected: string) => typeof observed === 'string' && sharePointSiteUrl(observed)
  && sameSiteHost(observed, expected) && pathOf(observed) === pathOf(expected);
/** Source UnderSite: a child address strictly inside the site's path. */
const underSite = (child: unknown, site: string) => typeof child === 'string' && sharePointSiteUrl(child) && sameSiteHost(child, site)
  && new URL(child).pathname.toLowerCase().startsWith(`${pathOf(site)}/`);
const exact = (value: unknown, key: string, expected: string) => !!value && typeof value === 'object' && !Array.isArray(value)
  && (value as Record<string, unknown>)[key] === expected;

async function graphGet(config: SelectedSiteConfig, path: string, token: string, dependencies: ProbeDependencies): Promise<Response> {
  try {
    return await (dependencies.fetch ?? fetch)(`${config.graphRoot}/v1.0${path}`, {
      headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
  } catch { throw new SelectedSiteBlocked('selected-resource-graph-unavailable'); }
}

async function graphJson(config: SelectedSiteConfig, path: string, token: string, dependencies: ProbeDependencies): Promise<Record<string, unknown>> {
  const response = await graphGet(config, path, token, dependencies);
  if (response.status === 429 || response.status === 503) throw new SelectedSiteThrottled(response);
  if (!response.ok) throw new SelectedSiteBlocked('selected-resource-graph-rejected');
  const body = await response.json().catch(() => null) as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SelectedSiteBlocked('selected-resource-graph-invalid');
  return body as Record<string, unknown>;
}

/** Source ProbeResourcesAsync: the exact site, one of its libraries, and a folder in that library under the site. */
async function probeResources(config: SelectedSiteConfig, target: BoundaryTarget, token: string, dependencies: ProbeDependencies) {
  const site = await graphJson(config, `/sites/${encodeURIComponent(target.siteId)}?$select=id,webUrl`, token, dependencies);
  if (!exact(site, 'id', target.siteId) || !sameSiteUrl(site.webUrl, target.siteUrl)) throw new SelectedSiteBlocked('selected-resource-site-mismatch');
  // Only the first page of the exact site's libraries is read; a nextLink is never followed to another target.
  const drives = await graphJson(config, `/sites/${encodeURIComponent(target.siteId)}/drives?$select=id&$top=200`, token, dependencies);
  if (!Array.isArray(drives.value) || !drives.value.some(drive => exact(drive, 'id', target.driveId)))
    throw new SelectedSiteBlocked('selected-resource-drive-mismatch');
  const root = await graphJson(config, `/drives/${encodeURIComponent(target.driveId)}/items/${encodeURIComponent(target.rootFolderId)}?$select=id,folder,parentReference,webUrl`, token, dependencies);
  if (!exact(root, 'id', target.rootFolderId) || !root.folder || typeof root.folder !== 'object' || Array.isArray(root.folder)
    || !exact(root.parentReference, 'driveId', target.driveId) || !underSite(root.webUrl, target.siteUrl))
    throw new SelectedSiteBlocked('selected-resource-root-mismatch');
}

/**
 * Source ProbeDraftBoundaryAsync: the positive exact-resource read, then a read of the unrelated control site on the same
 * SharePoint host that Microsoft must refuse with 403. Any other answer, including 404, fails closed.
 */
export async function probeBoundary(config: SelectedSiteConfig, target: BoundaryTarget, dependencies: ProbeDependencies = {}): Promise<void> {
  if (!sharePointSiteUrl(config.negativeControlSiteUrl)) throw new SelectedSiteBlocked('selected-resource-negative-control-invalid');
  if (!sharePointSiteUrl(target.siteUrl) || !target.siteId.trim() || !target.driveId.trim() || !target.rootFolderId.trim())
    throw new SelectedSiteBlocked('selected-resource-binding-unverified');
  if (!sameSiteHost(config.negativeControlSiteUrl, target.siteUrl) || sameSiteUrl(config.negativeControlSiteUrl, target.siteUrl))
    throw new SelectedSiteBlocked('selected-resource-negative-control-invalid');
  const resourceToken = await selectedSiteToken(config, target.tenantId, target.credentialReference, dependencies);
  await probeResources(config, target, resourceToken.accessToken, dependencies);
  const controlToken = await selectedSiteToken(config, target.tenantId, target.credentialReference, dependencies);
  const control = new URL(config.negativeControlSiteUrl);
  let path: string;
  try { path = control.pathname.split('/').filter(Boolean).map(segment => encodeURIComponent(decodeURIComponent(segment))).join('/'); }
  catch { throw new SelectedSiteBlocked('selected-resource-negative-control-invalid'); }
  const response = await graphGet(config, `/sites/${control.hostname}:/${path}?$select=id`, controlToken.accessToken, dependencies);
  if (response.status === 429 || response.status === 503) throw new SelectedSiteThrottled(response);
  if (response.status !== 403) throw new SelectedSiteBlocked('selected-resource-negative-control-not-denied');
}

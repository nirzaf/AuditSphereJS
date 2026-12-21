import { createHash, randomUUID } from 'node:crypto';
import type { SelectedSiteConfig } from '../../platform/selected-site-config.js';
import { SelectedSiteBlocked, SelectedSiteThrottled, selectedSiteToken, type ProbeDependencies } from './selected-site-probe.js';

/**
 * Microsoft Graph folder operations confined to one selected SharePoint library (source GraphSelectedSiteDrive.EnsureFolderAsync
 * and TestReadWriteAsync with GraphPreauthenticatedTransport; docs/parity C03 and D-P58). Every call names an exact library and
 * parent folder stored by AuditSphere and uses a Sites.Selected token for the binding's exact tenant. Microsoft's answer text is
 * never surfaced: failures map to fixed codes.
 */
export type SelectedSiteLocation = { tenantId: string; siteId: string; driveId: string; credentialReference: string };
export type RemoteFolder = { itemId: string; name: string };
export type RemoteCapabilityTest = { passed: boolean; diagnosticCode: string; correlationId: string | null };

/** A provider fault that a later attempt may clear (source IOException and SafeRetryException). */
export class SelectedSiteUnavailable extends Error {
  constructor(readonly code: string) { super(code); }
}

type Item = { itemId: string; name: string; parentId: string; size: number; isFolder: boolean };
const id = (value: string) => encodeURIComponent(value);

export class SelectedSiteDrive {
  private token: Promise<string> | null = null;
  constructor(private readonly config: SelectedSiteConfig, private readonly location: SelectedSiteLocation,
    private readonly dependencies: ProbeDependencies = {}) {}

  /** One Sites.Selected token per pass, fenced to the binding's exact tenant and credential slot. */
  private accessToken(): Promise<string> {
    this.token ??= selectedSiteToken(this.config, this.location.tenantId, this.location.credentialReference, this.dependencies)
      .then(token => token.accessToken);
    return this.token;
  }

  private async send(method: string, path: string, init: { body?: BodyInit; contentType?: string; redirect?: RequestRedirect } = {}): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${await this.accessToken()}`, 'client-request-id': randomUUID() };
    if (init.contentType) headers['content-type'] = init.contentType;
    try {
      return await (this.dependencies.fetch ?? fetch)(`${this.config.graphRoot}/v1.0${path}`, {
        method, headers, body: init.body, redirect: init.redirect ?? 'error', signal: AbortSignal.timeout(60_000),
      });
    } catch { throw new SelectedSiteUnavailable('selected-site-provider-unavailable'); }
  }

  /** Source Classify. */
  private static classify(response: Response): Error {
    if (response.status === 429 || response.status === 503) return new SelectedSiteThrottled(response);
    if (response.status === 401 || response.status === 403) return new SelectedSiteBlocked('selected-site-access-denied');
    if (response.status === 404) return new SelectedSiteBlocked('selected-site-item-not-found');
    if (response.status >= 500) return new SelectedSiteUnavailable('selected-site-provider-unavailable');
    return new SelectedSiteBlocked('selected-site-request-rejected');
  }

  private static async item(response: Response): Promise<Item> {
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.id !== 'string' || !body.id)
      throw new SelectedSiteBlocked('selected-site-item-invalid');
    const parent = body.parentReference && typeof body.parentReference === 'object' ? (body.parentReference as Record<string, unknown>).id : null;
    return {
      itemId: body.id, name: typeof body.name === 'string' ? body.name : '', parentId: typeof parent === 'string' ? parent : '',
      size: typeof body.size === 'number' ? body.size : 0, isFolder: !!body.folder && typeof body.folder === 'object',
    };
  }

  private async child(parentItemId: string, name: string): Promise<Item | null> {
    const response = await this.send('GET', `/drives/${id(this.location.driveId)}/items/${id(parentItemId)}:/${id(name)}:?$select=id,name,size,folder,file,parentReference`);
    if (response.status === 404) return null;
    if (!response.ok) throw SelectedSiteDrive.classify(response);
    const item = await SelectedSiteDrive.item(response);
    if (item.parentId !== parentItemId || item.name !== name) throw new SelectedSiteBlocked('selected-site-item-mismatch');
    return item;
  }

  /** Returns the existing child folder with this exact name, or creates it. Running it again never makes a second folder. */
  async ensureFolder(parentItemId: string, name: string): Promise<RemoteFolder> {
    const existing = await this.child(parentItemId, name);
    if (existing) {
      if (!existing.isFolder) throw new SelectedSiteBlocked('selected-site-name-is-a-file');
      return { itemId: existing.itemId, name: existing.name };
    }
    const created = await this.send('POST', `/drives/${id(this.location.driveId)}/items/${id(parentItemId)}/children`, {
      contentType: 'application/json', body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
    });
    if (created.status === 201 || created.status === 200) {
      const item = await SelectedSiteDrive.item(created);
      if (!item.isFolder || item.parentId !== parentItemId) throw new SelectedSiteBlocked('selected-site-folder-mismatch');
      return { itemId: item.itemId, name: item.name };
    }
    if (created.status !== 409) throw SelectedSiteDrive.classify(created);
    // A concurrent or earlier attempt created it: reconcile by the exact name under the exact parent.
    const reconciled = await this.child(parentItemId, name);
    if (!reconciled?.isFolder) throw new SelectedSiteBlocked('selected-site-folder-conflict');
    return { itemId: reconciled.itemId, name: reconciled.name };
  }

  private async remove(itemId: string): Promise<boolean> {
    try {
      const response = await this.send('DELETE', `/drives/${id(this.location.driveId)}/items/${id(itemId)}`);
      return response.status === 204 || response.status === 404;
    } catch { return false; }
  }

  /** Graph may answer a content read with a redirect to a pre-authenticated address, fetched without the token. */
  private async contentDigest(itemId: string, maxBytes: number): Promise<{ sha256: string; size: number }> {
    const response = await this.send('GET', `/drives/${id(this.location.driveId)}/items/${id(itemId)}/content`, { redirect: 'manual' });
    let body = response;
    if (response.status === 302 || response.status === 307) {
      const location = response.headers.get('location');
      if (!location) throw new SelectedSiteBlocked('selected-site-download-location-missing');
      body = await preauthenticatedGet(location, this.dependencies);
    } else if (!response.ok) throw SelectedSiteDrive.classify(response);
    const bytes = new Uint8Array(await body.arrayBuffer().catch(() => { throw new SelectedSiteBlocked('selected-site-download-rejected'); }));
    if (bytes.length > maxBytes) throw new SelectedSiteBlocked('selected-site-content-too-large');
    return { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
  }

  /** Source TestReadWriteAsync: upload a small probe file, read it back by content hash, then delete it. Nothing is kept. */
  async testReadWrite(folderItemId: string): Promise<RemoteCapabilityTest> {
    const content = Buffer.from(`AuditSphere selected-site capability probe ${randomUUID().replaceAll('-', '')} ${new Date().toISOString()}`, 'utf8');
    const expected = createHash('sha256').update(content).digest('hex');
    const name = `.auditsphere-probe-${randomUUID().replaceAll('-', '')}.txt`;
    let itemId: string | null = null;
    let correlationId: string | null = null;
    try {
      const created = await this.send('PUT', `/drives/${id(this.location.driveId)}/items/${id(folderItemId)}:/${id(name)}:/content`, {
        contentType: 'application/octet-stream', body: content,
      });
      correlationId = correlation(created);
      if (created.status === 429 || created.status === 503) throw new SelectedSiteThrottled(created);
      if (created.status !== 201 && created.status !== 200) return { passed: false, diagnosticCode: `probe-upload-${created.status}`, correlationId };
      const item = await SelectedSiteDrive.item(created);
      itemId = item.itemId;
      if (item.parentId !== folderItemId) {
        await this.remove(itemId);
        return { passed: false, diagnosticCode: 'probe-parent-mismatch', correlationId };
      }
      const read = await this.contentDigest(itemId, content.length);
      const matched = read.sha256 === expected && read.size === content.length;
      const deleted = await this.remove(itemId);
      itemId = null;
      return { passed: matched && deleted, diagnosticCode: matched ? (deleted ? 'upload-readback-delete-succeeded' : 'probe-cleanup-failed') : 'probe-readback-mismatch', correlationId };
    } catch (error) {
      const cleaned = !itemId || await this.remove(itemId);
      if (!cleaned) return { passed: false, diagnosticCode: 'probe-cleanup-failed', correlationId };
      if (error instanceof SelectedSiteThrottled) throw error;
      return { passed: false, diagnosticCode: error instanceof SelectedSiteBlocked ? error.code : 'probe-request-failed', correlationId };
    }
  }
}

/** Source request-id header, kept only when it is a plain identifier. */
function correlation(response: Response): string | null {
  const value = response.headers.get('request-id');
  return value && /^[A-Za-z0-9-]{1,100}$/.test(value) ? value : null;
}

/**
 * Source GraphPreauthenticatedTransport: a Microsoft-issued download address is a bearer-equivalent capability, so it gets no
 * token, follows no redirect, must be HTTPS on port 443 at a SharePoint or OneDrive host, and its text is never reported.
 */
async function preauthenticatedGet(address: string, dependencies: ProbeDependencies): Promise<Response> {
  let url: URL;
  try { url = new URL(address); } catch { throw new SelectedSiteBlocked('provider-capability-url-rejected'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443')
    || !(host.endsWith('.sharepoint.com') || host.endsWith('.1drv.com')))
    throw new SelectedSiteBlocked('provider-capability-url-rejected');
  let response: Response;
  try {
    response = await (dependencies.fetch ?? fetch)(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(60_000) });
  } catch { throw new SelectedSiteBlocked('provider-capability-transport-failed'); }
  if (response.status >= 300 && response.status < 400) throw new SelectedSiteBlocked('provider-capability-redirect-rejected');
  if (response.status === 429 || response.status === 503) throw new SelectedSiteThrottled(response);
  if (!response.ok) throw new SelectedSiteBlocked('selected-site-download-rejected');
  return response;
}

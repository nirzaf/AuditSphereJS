import { db } from '../../platform/db.js';
import { nativeTaskAvailability } from './workflow-queue.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readableUiScope, uiDate, uiEngagementStatus, uiServiceRoute } from '../../platform/ui-scope.js';
import type { UiScope } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';

/**
 * Portfolio and workspace-availability reads for the ported AuditSphere UI (source:
 * AuditSphereOps.Application/Practice/PortfolioQuery*.cs and WorkspaceAvailabilityQuery.cs).
 * Visibility is the readable UI scope (platform/ui-scope.ts).
 */
export const PORTFOLIO_RECENT_LIMIT = 25;
export const PORTFOLIO_EXPORT_CLIENT_LIMIT = 1000;
const AVAILABILITY_WINDOW_MS = 30_000;

const scopeDenied = () => new UiError(403, 'scope.denied', 'Access unavailable.');
const portfolioScope = (actor: StaffSessionActor, at = new Date()) => readableUiScope(actor, 'ENGAGEMENT_READ', at);

type PortfolioClient = { id: string; name: string; engagements: number; isArchived: boolean };

function visibleClients(scope: UiScope): PortfolioClient[] {
  const byId = new Map<string, PortfolioClient>();
  for (const engagement of scope.engagements) {
    const row = byId.get(engagement.clientId) ?? { id: engagement.clientId, name: engagement.clientName, engagements: 0, isArchived: engagement.clientStatus === 'ARCHIVED' };
    row.engagements += 1;
    byId.set(engagement.clientId, row);
  }
  return [...byId.values()].sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id));
}

const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function matchClients(clients: PortfolioClient[], search: string): PortfolioClient[] {
  const term = search.trim().toLowerCase();
  return term ? clients.filter(client => client.name.toLowerCase().includes(term) || client.id.includes(term)) : clients;
}

const integer = (value: unknown, fallback: number): number | null => {
  if (value === undefined || value === null || value === '') return fallback;
  return typeof value === 'string' && /^-?[0-9]{1,6}$/.test(value) ? Number(value) : null;
};

export type PortfolioWorkspaceQuery = { search?: unknown; page?: unknown; pageSize?: unknown };

export async function portfolioWorkspace(actor: StaffSessionActor, query: PortfolioWorkspaceQuery) {
  const page = integer(query.page, 0), pageSize = integer(query.pageSize, 25);
  const search = query.search === undefined ? '' : query.search;
  if (page === null || pageSize === null || typeof search !== 'string' || page < 0 || page > 10000 || pageSize < 1 || pageSize > 100 || search.length > 100)
    throw new UiError(400, 'request.invalid', 'Invalid pagination or search.');
  const { scope, openHolds } = await db.$transaction(async tx => {
    const scope = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), undefined, tx);
    if (!scope) throw scopeDenied();
    let openHolds = 0;
    // Engagement IDs are globally unique and the hold has an exact composite firm/client/engagement FK.
    // Chunk the authorized IDs to stay below database parameter limits.
    const ids = scope.engagements.map(e => e.id);
    for (let offset = 0; offset < ids.length; offset += 1000) {
      openHolds += await tx.engagementHold.count({ where: {
        firmId: actor.firmId, engagementId: { in: ids.slice(offset, offset + 1000) }, releasedAt: null,
      } });
    }
    return { scope, openHolds };
  }, { isolationLevel: 'RepeatableRead' });
  const current = await db.$transaction(
    tx => readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), undefined, tx),
    { isolationLevel: 'RepeatableRead' },
  );
  const authorized = new Set(current?.engagements.map(e => e.clientId + ':' + e.id));
  if (!current || current.validUntil && current.validUntil.getTime() <= Date.now() ||
      scope.engagements.some(e => !authorized.has(e.clientId + ':' + e.id))) throw scopeDenied();
  const all = visibleClients(scope);
  const matched = matchClients(all, search);
  return {
    search: search.trim(),
    clients: { items: matched.slice(page * pageSize, page * pageSize + pageSize), total: matched.length, page, pageSize },
    // Operations, release and package fields retain legacy placeholders; they are not verified counts.
    metrics: { clients: all.length, engagements: scope.engagements.length, openHolds, pendingOperations: 0, readyCandidates: 0, issuedReleases: 0 },
    hasActiveMicrosoftConfiguration: false,
    recentLimit: PORTFOLIO_RECENT_LIMIT,
    candidateTotal: 0,
    packageTotal: 0,
    candidates: [],
    packages: [],
  };
}

/** Formula-safe CSV cell, as the source escapes it. */
export function csvCell(value: string): string {
  const first = value.trimStart();
  const guarded = /^[=+\-@]/.test(first) || /^[\t\r\n]/.test(value);
  return '"' + ((guarded ? "'" : '') + value).replaceAll('"', '""') + '"';
}

export async function portfolioExport(actor: StaffSessionActor, body: unknown) {
  const search = body && typeof body === 'object' && !Array.isArray(body) ? (body as { search?: unknown }).search ?? '' : null;
  if (typeof search !== 'string' || search.length > 100) throw new UiError(400, 'request.invalid', 'Invalid search.');
  const scope = await portfolioScope(actor);
  if (!scope) throw scopeDenied();
  const rows = matchClients(visibleClients(scope), search);
  if (rows.length > PORTFOLIO_EXPORT_CLIENT_LIMIT)
    throw new UiError(400, 'export.limit', 'Narrow the search before exporting. The client export limit was exceeded.');
  const lines = ['record_type,client,identifier,status,period,details',
    ...rows.map(client => ['CLIENT', client.name, client.id, client.isArchived ? 'ARCHIVED' : 'CURRENT', '', `Visible engagements: ${client.engagements}`].map(csvCell).join(','))];
  return { fileName: 'auditsphere-portfolio.csv', csv: lines.join('\n'), clientCount: rows.length };
}

/** Destinations whose /api/ui reads are served by this application today. */
const PORTED_DESTINATIONS = ['portfolio'] as const;

export async function workspaceAvailability(actor: StaffSessionActor, at = new Date()) {
  const scope = await portfolioScope(actor, at);
  const destinations: string[] = scope ? [...PORTED_DESTINATIONS] : [];
  const untilExpiry = scope?.validUntil ? scope.validUntil.getTime() - at.getTime() : AVAILABILITY_WINDOW_MS;
  const native = await nativeTaskAvailability(actor, at);
  if (native?.nativeTasks === 'available') destinations.push('my-work');
  const nativeExpiry = native ? native.expiresAt - at.getTime() : Infinity;
  const validForMs = Math.max(1, Math.floor(Math.min(AVAILABILITY_WINDOW_MS, untilExpiry, nativeExpiry)));
  // Do not grant the broader legacy queue, mutation or summary capabilities by implication.
  return {
    userId: actor.userId, firmId: actor.firmId, generation: actor.generation, staff: actor.staff,
    ...(native ? { nativeTasks: native.nativeTasks } : {}),
    destinations, tasks: 'not_enabled' as const, reviews: 'not_enabled' as const, templates: 'not_enabled' as const, validForMs,
  };
}

/**
 * Context choices for the workspace context picker (source: PortfolioQuery.ContextChoices.cs):
 * the readable engagements of one visible client, in id order, with an opaque continuation.
 * The continuation is bound to the session (HMAC keyed by the session secret), the client, the
 * page size and a stamp of the readable scope, so a scope change between pages answers 409
 * scope.changed instead of mixing two views.
 */
const CHOICE_CURSOR_PREFIX = 'pc1.';
const CHOICE_CURSOR_LIFETIME_MS = 10 * 60_000;
export type ChoiceCursor = { c: string; s: number; a: string; t: string; e: number };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// An HMAC-SHA256 in unpadded base64url is always 43 characters and may itself contain '_',
// so the body/MAC boundary is found by length, never by searching for the separator.
const CHOICE_CURSOR_MAC_LENGTH = 43;

export function signCursor(secret: string, cursor: ChoiceCursor): string {
  const body = Buffer.from(JSON.stringify(cursor)).toString('base64url');
  const mac = createHmac('sha256', secret).update('auditsphere.ui.context-choices.v1:' + body).digest('base64url');
  return CHOICE_CURSOR_PREFIX + body + '_' + mac;
}
export function readCursor(secret: string, token: string): ChoiceCursor | null {
  if (!token.startsWith(CHOICE_CURSOR_PREFIX) || token.length > 600) return null;
  const rest = token.slice(CHOICE_CURSOR_PREFIX.length), split = rest.length - CHOICE_CURSOR_MAC_LENGTH - 1;
  if (split < 1 || rest[split] !== '_') return null;
  const body = rest.slice(0, split), mac = Buffer.from(rest.slice(split + 1));
  const expected = Buffer.from(createHmac('sha256', secret).update('auditsphere.ui.context-choices.v1:' + body).digest('base64url'));
  if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ChoiceCursor;
    return typeof value.c === 'string' && typeof value.s === 'number' && typeof value.a === 'string' && GUID.test(value.a) &&
      typeof value.t === 'string' && typeof value.e === 'number' ? value : null;
  } catch { return null; }
}

export async function portfolioContextChoices(actor: StaffSessionActor, sessionSecret: string, query: { clientId?: unknown; pageSize?: unknown; cursor?: unknown }, at = new Date()) {
  const clientId = typeof query.clientId === 'string' ? query.clientId.toLowerCase() : '';
  const pageSize = integer(query.pageSize, 25);
  if (!GUID.test(clientId) || clientId === '00000000-0000-0000-0000-000000000000' || pageSize === null || pageSize < 1 || pageSize > 100)
    throw new UiError(400, 'request.invalid', 'Invalid context choices request.');
  let after: string | null = null, expectedStamp: string | null = null;
  if (query.cursor !== undefined) {
    const cursor = typeof query.cursor === 'string' ? readCursor(sessionSecret, query.cursor) : null;
    if (!cursor || cursor.c !== clientId || cursor.s !== pageSize || cursor.e <= at.getTime())
      throw new UiError(400, 'request.invalid', 'Invalid context continuation.');
    after = cursor.a; expectedStamp = cursor.t;
  }
  const scope = await readableUiScope(actor, 'ENGAGEMENT_READ', at, clientId);
  if (!scope) throw new UiError(403, 'scope.denied', 'Context unavailable.');
  const engagements = [...scope.engagements].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const stamp = createHash('sha256').update(engagements.map(e => e.id).join(',')).digest('hex');
  if (expectedStamp !== null && expectedStamp !== stamp) throw new UiError(409, 'scope.changed', 'Context changed; start again.');
  const remaining = engagements.filter(e => after === null || e.id > after);
  const items = remaining.slice(0, pageSize);
  const hasMore = remaining.length > pageSize;
  const validForMs = Math.min(30_000, Math.floor((scope.validUntil?.getTime() ?? Infinity) - at.getTime()));
  if (validForMs <= 0) throw new UiError(409, 'scope.changed', 'Context changed; start again.');
  return {
    clientId, clientName: engagements[0].clientName, canOpenClient: true, pageSize,
    items: items.map(e => ({ engagementId: e.id, serviceRoute: uiServiceRoute(e), periodStart: uiDate(e.periodStart), periodEnd: uiDate(e.periodEnd), status: uiEngagementStatus(e.state) })),
    hasMore,
    nextCursor: hasMore ? signCursor(sessionSecret, { c: clientId, s: pageSize, a: items[items.length - 1].id, t: stamp, e: at.getTime() + CHOICE_CURSOR_LIFETIME_MS }) : null,
    validForMs,
  };
}

import { db } from '../../platform/db.js';
import { activeGrants, firmAdministrator, grantCoversScope, roleCapabilityAllowed } from '../../platform/authorization.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { qualityPartnerUntil } from '../governance/public.js';
import { nativeTaskAvailability } from './workflow-queue.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { clientPreparationScope, firmPartnerAuthority, readableUiScope, uiDate, uiEngagementStatus, uiServiceRoute } from '../../platform/ui-scope.js';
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

type ScopedClientStatus = { clientId: string; clientStatus: string };

async function visibleClients(tx: Prisma.TransactionClient, firmId: string, scope: ScopedClientStatus[]): Promise<PortfolioClient[]> {
  const byId = new Map<string, { engagements: number; isArchived: boolean }>();
  for (const item of scope) {
    const row = byId.get(item.clientId) ?? { engagements: 0, isArchived: item.clientStatus === 'ARCHIVED' };
    row.engagements += 1;
    byId.set(item.clientId, row);
  }
  if (!byId.size) return [];
  // Project the source's legal name and collation only after the portfolio owner has
  // authorized the client IDs. Legacy JS rows without a retained legal name use name.
  const names = await tx.$queryRaw<{ id: string; name: string }[]>`
    SELECT id,COALESCE("legalName",name) AS name FROM public."Client"
    WHERE "firmId"=${firmId}::uuid AND id=ANY(${[...byId.keys()]}::uuid[])
    ORDER BY COALESCE("legalName",name),id`;
  if (names.length !== byId.size) throw scopeDenied();
  return names.map(({ id, name }) => ({ id, name, ...byId.get(id)! }));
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

const portfolioReadRoles = ['PREPARER', 'REVIEWER', 'APPROVER', 'ADMIN'];

/** Dedicated legacy client page, scoped to the native membership-backed cohort.
 * A firm/client grant is not a substitute for a real engagement staff seat.
 * This read does not consume the dashboard's unrelated capability placeholders. */
async function exactPortfolioRows(tx: Prisma.TransactionClient, actor: StaffSessionActor) {
  const at = new Date();
  const [identity, grants] = await Promise.all([
    tx.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    activeGrants(tx, actor.userId, 'ENGAGEMENT_READ', at),
  ]);
  if (!actor.staff || !identity?.active || !portfolioReadRoles.includes(identity.role)) throw scopeDenied();
  const firm = grants.filter(g => g.firmId === actor.firmId);
  const broad = firm.some(g => g.clientId === null && g.engagementId === null);
  const clients = new Set(firm.flatMap(g => g.clientId && !g.engagementId ? [g.clientId] : []));
  const exact = new Set(firm.flatMap(g => g.clientId && g.engagementId ? [g.clientId + ':' + g.engagementId] : []));
  if (!broad && !clients.size && !exact.size) throw scopeDenied();

  const memberships = await tx.membership.findMany({
    where: { userId: actor.userId, firmId: actor.firmId, role: { in: portfolioReadRoles } },
    select: { role: true, clientId: true, engagementId: true,
      engagement: { select: { client: { select: { name: true, status: true } } } } },
    orderBy: [{ clientId: 'asc' }, { engagementId: 'asc' }],
  });
  const visible = memberships.filter(m => roleCapabilityAllowed(m.role, 'ENGAGEMENT_READ', identity.role) &&
    (broad || clients.has(m.clientId) || exact.has(m.clientId + ':' + m.engagementId)));
  if (!visible.length) throw scopeDenied();
  return visible;
}

export async function portfolioClients(actor: StaffSessionActor, query: PortfolioWorkspaceQuery) {
  const page = integer(query.page, 0), pageSize = integer(query.pageSize, 25);
  const search = query.search === undefined ? '' : query.search;
  if (page === null || pageSize === null || typeof search !== 'string' || page < 0 || page > 10000 ||
      pageSize < 1 || pageSize > 100 || search.length > 100)
    throw new UiError(400, 'request.invalid', 'Invalid pagination or search.');

  const snapshot = () => db.$transaction(async tx => {
    const visible = await exactPortfolioRows(tx, actor);
    const clients = await visibleClients(tx, actor.firmId, visible.map(row => ({
      clientId: row.clientId, clientStatus: row.engagement.client.status,
    })));
    return { visible, clients };
  }, { isolationLevel: 'RepeatableRead' });
  const observed = await snapshot();
  // Check the entire scoped basis again, including off-page canonical names.
  const fresh = await snapshot();
  if (JSON.stringify(fresh) !== JSON.stringify(observed)) throw scopeDenied();

  const matched = matchClients(fresh.clients, search);
  return { items: matched.slice(page * pageSize, page * pageSize + pageSize), total: matched.length, page, pageSize };
}

export async function portfolioWorkspace(actor: StaffSessionActor, query: PortfolioWorkspaceQuery) {
  const page = integer(query.page, 0), pageSize = integer(query.pageSize, 25);
  const search = query.search === undefined ? '' : query.search;
  if (page === null || pageSize === null || typeof search !== 'string' || page < 0 || page > 10000 || pageSize < 1 || pageSize > 100 || search.length > 100)
    throw new UiError(400, 'request.invalid', 'Invalid pagination or search.');
  const snapshot = () => db.$transaction(async tx => {
    const scope = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), undefined, tx);
    if (!scope) throw scopeDenied();
    let openHolds = 0, pendingOperations = 0;
    // Both tables are linked by exact composite scope FKs. Chunk the already
    // authorized globally unique engagement IDs before either aggregation.
    const ids = scope.engagements.map(e => e.id);
    for (let offset = 0; offset < ids.length; offset += 1000) {
      const where = { firmId: actor.firmId, engagementId: { in: ids.slice(offset, offset + 1000) } };
      const [holds, operations] = await Promise.all([
        tx.engagementHold.count({ where: { ...where, releasedAt: null } }),
        tx.backgroundOperation.count({ where: { ...where, state: { in: ['QUEUED', 'RUNNING'] } } }),
      ]);
      openHolds += holds;
      pendingOperations += operations;
    }
    // Read metadata only. An ACTIVE row does not prove live provider health,
    // and ambiguous concurrently-active rows do not establish a connection.
    const revisions = await tx.m365ConnectionRevision.findMany({
      where: { firmId: actor.firmId, state: 'ACTIVE' }, take: 2, orderBy: { id: 'asc' },
      select: { id: true, consentState: true, verifiedAt: true, activatedAt: true },
    });
    const active = revisions.length === 1 && revisions[0]?.consentState === 'VERIFIED' &&
      revisions[0].verifiedAt !== null && revisions[0].activatedAt !== null ? revisions[0].id : null;
    return { scope, clients: await visibleClients(tx, actor.firmId, scope.engagements), openHolds, pendingOperations, active };
  }, { isolationLevel: 'RepeatableRead' });
  const observed = await snapshot();
  const current = await snapshot();
  const orderedScope = (scope: UiScope) => scope.engagements.map(e => [e.clientId, e.id, e.membershipRole, e.clientName, e.clientStatus])
    .sort((a, b) => compareText(a[1]!, b[1]!));
  if ((current.scope.validUntil && current.scope.validUntil.getTime() <= Date.now()) ||
      JSON.stringify(orderedScope(observed.scope)) !== JSON.stringify(orderedScope(current.scope)) ||
      JSON.stringify(observed.clients) !== JSON.stringify(current.clients)) throw scopeDenied();
  const { scope, clients: all, openHolds, pendingOperations, active } = current;
  const matched = matchClients(all, search);
  return {
    search: search.trim(),
    clients: { items: matched.slice(page * pageSize, page * pageSize + pageSize), total: matched.length, page, pageSize },
    // Compatibility placeholders for release/package fields remain unavailable.
    // The marker lets the dashboard avoid portraying them as verified zeroes.
    nativePortfolioMetrics: true,
    metrics: { clients: all.length, engagements: scope.engagements.length, openHolds, pendingOperations, readyCandidates: 0, issuedReleases: 0 },
    hasActiveMicrosoftConfiguration: active !== null,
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
  const snapshot = () => db.$transaction(async tx => {
    const scope = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), undefined, tx);
    if (!scope) throw scopeDenied();
    const basis = scope.engagements.map(row => [row.clientId,row.id,row.membershipRole]).sort((a,b)=>compareText(a[1]!,b[1]!));
    return { basis, clients: await visibleClients(tx, actor.firmId, scope.engagements) };
  }, { isolationLevel: 'RepeatableRead' });
  const observed = await snapshot(), current = await snapshot();
  if (JSON.stringify(observed) !== JSON.stringify(current)) throw scopeDenied();
  const rows = matchClients(current.clients, search);
  if (rows.length > PORTFOLIO_EXPORT_CLIENT_LIMIT)
    throw new UiError(400, 'export.limit', 'Narrow the search before exporting. The client export limit was exceeded.');
  const lines = ['record_type,client,identifier,status,period,details',
    ...rows.map(client => ['CLIENT', client.name, client.id, client.isArchived ? 'ARCHIVED' : 'CURRENT', '', `Visible engagements: ${client.engagements}`].map(csvCell).join(','))];
  return { fileName: 'auditsphere-portfolio.csv', csv: lines.join('\n'), clientCount: rows.length };
}

/** Destinations whose /api/ui reads are served by this application today. */
const PORTED_DESTINATIONS = ['portfolio'] as const;

// A queue discovery grant alone never discloses a matter. This is a navigation hint;
// the review reader independently replays the current planning and signed workpaper proof.
async function supplementalInboxHint(actor: StaffSessionActor, scope: UiScope | null, at: Date) {
  const eligible = actor.staff && scope?.engagements.filter(e => e.membershipRole === 'APPROVER'
    && e.serviceRoute === 'FinancialStatementAudit'
    && ['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW'].includes(e.state));
  if (!eligible || !eligible.length) return null;
  const discover = (await activeGrants(db, actor.userId, 'NATIVE_PROCEDURE_INBOX', at))
    .find(row => row.firmId === actor.firmId && row.clientId === null && row.engagementId === null);
  if (!discover) return null;
  const required = await Promise.all((['FIELDWORK_WRITE', 'REVIEW_RESOLVE', 'NATIVE_MANUAL_RESULT_REVIEW'] as const)
    .map(capability => activeGrants(db, actor.userId, capability, at)));
  for (const seat of eligible) {
    const key = { firmId: actor.firmId, clientId: seat.clientId, engagementId: seat.id };
    const grants = required.map(group => group.find(row => grantCoversScope(row, key)));
    if (grants.every(Boolean)) return Math.min(...[discover, ...grants].map(g => g?.expiresAt?.getTime() ?? Infinity));
  }
  return null;
}

export async function workspaceAvailability(actor: StaffSessionActor, at = new Date()) {
  const scope = await portfolioScope(actor, at);
  const destinations: string[] = scope ? [...PORTED_DESTINATIONS] : [];
  const untilExpiry = scope?.validUntil ? scope.validUntil.getTime() - at.getTime() : AVAILABILITY_WINDOW_MS;
  const native = await nativeTaskAvailability(actor, at);
  const inboxExpiry = await supplementalInboxHint(actor, scope, at);
  if (native?.nativeTasks === 'available') destinations.push('my-work');
  // The quality partner works from outside every engagement, so this page may be their only destination.
  const qualityUntil = await qualityPartnerUntil(db, actor.firmId, actor.userId, at);
  if (qualityUntil !== null) destinations.push('quality-reviews');
  if (await firmPartnerAuthority(actor, true, at) || await firmAdministrator(actor)) destinations.push('settings');
  const nativeExpiry = native ? native.expiresAt - at.getTime() : Infinity;
  const validForMs = Math.max(1, Math.floor(Math.min(AVAILABILITY_WINDOW_MS, untilExpiry, nativeExpiry, inboxExpiry === null ? Infinity : inboxExpiry - at.getTime(), qualityUntil === null ? Infinity : qualityUntil - at.getTime())));
  // Do not grant the broader legacy queue, mutation or summary capabilities by implication.
  return {
    userId: actor.userId, firmId: actor.firmId, generation: actor.generation, staff: actor.staff,
    ...(native ? { nativeTasks: native.nativeTasks } : {}),
    ...(inboxExpiry !== null ? { nativeReviews: 'available' as const } : {}),
    destinations, tasks: 'not_enabled' as const, reviews: 'not_enabled' as const, templates: 'not_enabled' as const, validForMs,
  };
}

/**
 * Context choices for the workspace context picker (source: PortfolioQuery.ContextChoices.cs):
 * the readable engagements of one client the actor may open, in id order, with an opaque continuation.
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
  const { scope, clientName } = await db.$transaction(async tx => {
    const readable = await readableUiScope(actor, 'ENGAGEMENT_READ', at, clientId, tx);
    // A client whose files nobody works on yet opens for the people who prepare the first one (docs/parity D-P5): nothing to switch to.
    const scope = readable ?? await clientPreparationScope(actor, at, tx, clientId);
    if (!scope) throw new UiError(403, 'scope.denied', 'Context unavailable.');
    const [client] = await visibleClients(tx, actor.firmId, readable?.engagements ?? [{ clientId, clientStatus: '' }]);
    if (!client || client.id !== clientId) throw new UiError(403, 'scope.denied', 'Context unavailable.');
    return { scope: { engagements: readable?.engagements ?? [], validUntil: scope.validUntil }, clientName: client.name };
  }, { isolationLevel: 'RepeatableRead' });
  const engagements = [...scope.engagements].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const stamp = createHash('sha256').update(engagements.map(e => e.id).join(',')).digest('hex');
  if (expectedStamp !== null && expectedStamp !== stamp) throw new UiError(409, 'scope.changed', 'Context changed; start again.');
  const remaining = engagements.filter(e => after === null || e.id > after);
  const items = remaining.slice(0, pageSize);
  const hasMore = remaining.length > pageSize;
  const validForMs = Math.min(30_000, Math.floor((scope.validUntil?.getTime() ?? Infinity) - at.getTime()));
  if (validForMs <= 0) throw new UiError(409, 'scope.changed', 'Context changed; start again.');
  return {
    clientId, clientName, canOpenClient: true, pageSize,
    items: items.map(e => ({ engagementId: e.id, serviceRoute: uiServiceRoute(e), periodStart: uiDate(e.periodStart), periodEnd: uiDate(e.periodEnd), status: uiEngagementStatus(e.state) })),
    hasMore,
    nextCursor: hasMore ? signCursor(sessionSecret, { c: clientId, s: pageSize, a: items[items.length - 1].id, t: stamp, e: at.getTime() + CHOICE_CURSOR_LIFETIME_MS }) : null,
    validForMs,
  };
}

import { db } from '../../platform/db.js';
import { activeGrants, grantCoversScope, isActive, roleCapabilityAllowed } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';

/**
 * Portfolio and workspace-availability reads for the ported AuditSphere UI (source:
 * AuditSphereOps.Application/Practice/PortfolioQuery*.cs and WorkspaceAvailabilityQuery.cs).
 *
 * Visibility follows this application's authorization model rather than the source's role
 * names: an engagement is visible when the user holds a current membership on it inside the
 * session firm, the membership role permits ENGAGEMENT_READ and a current ENGAGEMENT_READ grant
 * covers it. A client is visible when one of its engagements is. The source also listed clients
 * reachable only through a client- or firm-scoped grant; here a grant without a membership has no
 * role ceiling and authorizes nothing, so such clients stay hidden (recorded in docs/parity).
 */
export const PORTFOLIO_RECENT_LIMIT = 25;
export const PORTFOLIO_EXPORT_CLIENT_LIMIT = 1000;
const AVAILABILITY_WINDOW_MS = 30_000;

type VisibleEngagement = { id: string; clientId: string; clientName: string; clientStatus: string };
type PortfolioScope = { engagements: VisibleEngagement[]; validUntil: Date | null };

const scopeDenied = () => new UiError(403, 'scope.denied', 'Access unavailable.');

async function portfolioScope(actor: StaffSessionActor, at = new Date()): Promise<PortfolioScope | null> {
  const [identity, memberships, grants] = await Promise.all([
    db.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    db.membership.findMany({
      where: { userId: actor.userId, firmId: actor.firmId },
      select: { role: true, engagement: { select: { id: true, firmId: true, clientId: true, client: { select: { name: true, status: true } } } } },
    }),
    activeGrants(db, actor.userId, 'ENGAGEMENT_READ', at),
  ]);
  if (!identity?.active) return null;
  let validUntil: Date | null = null;
  const engagements: VisibleEngagement[] = [];
  for (const { role, engagement } of memberships) {
    if (engagement.firmId !== actor.firmId || !roleCapabilityAllowed(role, 'ENGAGEMENT_READ', identity.role)) continue;
    const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const covering = grants.filter(grant => isActive(grant, at) && grantCoversScope(grant, scope));
    if (!covering.length) continue;
    // The engagement stays visible until its longest-lived covering grant expires.
    const expiry = covering.some(grant => grant.expiresAt === null) ? null
      : new Date(Math.max(...covering.map(grant => grant.expiresAt!.getTime())));
    if (expiry && (!validUntil || expiry < validUntil)) validUntil = expiry;
    engagements.push({ id: engagement.id, clientId: engagement.clientId, clientName: engagement.client.name, clientStatus: engagement.client.status });
  }
  return engagements.length ? { engagements, validUntil } : null;
}

type PortfolioClient = { id: string; name: string; engagements: number; isArchived: boolean };

function visibleClients(scope: PortfolioScope): PortfolioClient[] {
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
  const scope = await portfolioScope(actor);
  if (!scope) throw scopeDenied();
  const all = visibleClients(scope);
  const matched = matchClients(all, search);
  return {
    search: search.trim(),
    clients: { items: matched.slice(page * pageSize, page * pageSize + pageSize), total: matched.length, page, pageSize },
    // Holds, durable operations, release candidates, releases and financial packages are not yet
    // ported (docs/parity phases 4-5), so their counts are truthfully zero and their lists empty.
    metrics: { clients: all.length, engagements: scope.engagements.length, openHolds: 0, pendingOperations: 0, readyCandidates: 0, issuedReleases: 0 },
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
  const validForMs = Math.max(1, Math.min(AVAILABILITY_WINDOW_MS, Math.floor(untilExpiry)));
  // Workflow tasks, reviews and templates are not yet ported, as the source reports them when
  // its workflow experience is switched off.
  return {
    userId: actor.userId, firmId: actor.firmId, generation: actor.generation, staff: actor.staff,
    destinations, tasks: 'not_enabled' as const, reviews: 'not_enabled' as const, templates: 'not_enabled' as const, validForMs,
  };
}

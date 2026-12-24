import { db } from './db.js';
import { activeGrants, grantCoversScope, isActive, roleCapabilityAllowed } from './authorization.js';
import type { AuthClient, Capability } from './authorization.js';
import type { StaffSessionActor } from './staff-session.js';

/**
 * Read scope for the ported AuditSphere UI.
 *
 * This application authorizes per engagement: an engagement is readable when the user holds a
 * current membership on it inside the session firm, the membership role permits the capability,
 * and a current grant for that capability covers it. A client is visible through its readable
 * engagements. The source application also opened clients through client- or firm-scoped role
 * grants alone; here such a grant has no membership, hence no role ceiling, and authorizes
 * nothing, so those clients stay hidden (docs/parity C04).
 */
export type UiEngagement = {
  id: string;
  clientId: string;
  clientName: string;
  clientStatus: string;
  name: string;
  state: string;
  serviceRoute: string | null;
  serviceProfileId: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  createdAt: Date;
  membershipRole: string;
};
export type UiScope = { engagements: UiEngagement[]; validUntil: Date | null };

export async function readableUiScope(actor: StaffSessionActor, capability: Capability = 'ENGAGEMENT_READ', at = new Date(), clientId?: string, client: AuthClient = db): Promise<UiScope | null> {
  const [identity, memberships, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.membership.findMany({
      where: { userId: actor.userId, firmId: actor.firmId, ...(clientId ? { clientId } : {}) },
      select: {
        role: true,
        engagement: {
          select: {
            id: true, firmId: true, clientId: true, name: true, state: true, serviceRoute: true, serviceProfileId: true,
            periodStart: true, periodEnd: true, createdAt: true, client: { select: { name: true, status: true } },
          },
        },
      },
    }),
    activeGrants(client, actor.userId, capability, at),
  ]);
  if (!identity?.active) return null;
  let validUntil: Date | null = null;
  const engagements: UiEngagement[] = [];
  for (const { role, engagement } of memberships) {
    if (engagement.firmId !== actor.firmId || !roleCapabilityAllowed(role, capability, identity.role)) continue;
    const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const covering = grants.filter(grant => isActive(grant, at) && grantCoversScope(grant, scope));
    if (!covering.length) continue;
    // The engagement stays readable until its longest-lived covering grant expires.
    const expiry = covering.some(grant => grant.expiresAt === null) ? null
      : new Date(Math.max(...covering.map(grant => grant.expiresAt!.getTime())));
    if (expiry && (!validUntil || expiry < validUntil)) validUntil = expiry;
    engagements.push({
      id: engagement.id, clientId: engagement.clientId, clientName: engagement.client.name, clientStatus: engagement.client.status,
      name: engagement.name, state: engagement.state, serviceRoute: engagement.serviceRoute, serviceProfileId: engagement.serviceProfileId,
      periodStart: engagement.periodStart, periodEnd: engagement.periodEnd, createdAt: engagement.createdAt, membershipRole: role,
    });
  }
  return engagements.length ? { engagements, validUntil } : null;
}

/** Lifecycle states in which professional work may proceed: after activation, before the file is closed. */
export const ENGAGEMENT_WORK_OPEN_STATES = [
  'PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL', 'DELIVERABLE_RELEASE',
] as const;
const WORK_OPEN_STATES: ReadonlySet<string> = new Set(ENGAGEMENT_WORK_OPEN_STATES);

/**
 * The source engagement status vocabulary (Draft, Active, Completed, Closed) derived from this
 * application's lifecycle state. Pre-activation states read as Draft, as the source keeps an
 * engagement in Draft until Partner activation.
 */
export function uiEngagementStatus(state: string): 'Draft' | 'Active' | 'Completed' | 'Closed' {
  if (state === 'ARCHIVED_READ_ONLY') return 'Closed';
  if (state === 'COMPLIANCE_COUNTDOWN') return 'Completed';
  return WORK_OPEN_STATES.has(state) ? 'Active' : 'Draft';
}
export const uiProfessionalWorkBlocked = (state: string) => !WORK_OPEN_STATES.has(state);
export const uiDate = (value: Date | null) => value ? value.toISOString().slice(0, 10) : '';
/** Engagements recorded before the service route existed show their name in its place. */
export const uiServiceRoute = (engagement: Pick<UiEngagement, 'serviceRoute' | 'name'>) => engagement.serviceRoute ?? engagement.name;

export type ClientPreparationScope = { clientIds: Set<string>; validUntil: Date | null };

/**
 * Client-wide engagement preparation authority (source EngagementCreationWorkspace.DraftRoles at
 * client or firm scope). Here it needs both halves of this application's model: a current
 * COMMERCIAL_MANAGE grant scoped to the client or to the session firm, never to one engagement,
 * because an engagement grant cannot show that a successor period is missing; and a membership
 * on that client whose role permits COMMERCIAL_MANAGE, which supplies the role ceiling
 * (docs/parity C04). While nobody is assigned to a client the grant is enough, with the person's own role as the
 * ceiling (R23-D08, see {@link openToActor}): a new client's contacts and first engagement come before its first team.
 * Naming a client limits the read to it.
 */
export async function clientPreparationScope(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, at = new Date(),
  client: AuthClient & Pick<typeof db, 'client'> = db, clientId?: string): Promise<ClientPreparationScope | null> {
  const one = clientId ? { clientId } : {};
  const [identity, memberships, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.membership.findMany({ where: { userId: actor.userId, firmId: actor.firmId, ...one }, select: { clientId: true, role: true } }),
    activeGrants(client, actor.userId, 'COMMERCIAL_MANAGE', at),
  ]);
  const wide = grants.filter(grant => isActive(grant, at) && grant.firmId === actor.firmId && grant.engagementId === null);
  if (!identity?.active || !wide.length) return null;
  const permitted = (role: string) => roleCapabilityAllowed(role, 'COMMERCIAL_MANAGE', identity.role);
  const unassigned = permitted(identity.role) ? await client.client.findMany({
    where: { firmId: actor.firmId, ...(clientId ? { id: clientId } : {}), engagements: { none: { memberships: { some: {} } } } }, select: { id: true },
  }) : [];
  const clientIds = new Set<string>();
  let validUntil: Date | null = null;
  for (const id of new Set([...memberships.filter(m => permitted(m.role)).map(m => m.clientId), ...unassigned.map(c => c.id)])) {
    const covering = wide.filter(grant => grant.clientId === null || grant.clientId === id);
    if (!covering.length) continue;
    clientIds.add(id);
    const expiry = covering.some(grant => grant.expiresAt === null) ? null
      : new Date(Math.max(...covering.map(grant => grant.expiresAt!.getTime())));
    if (expiry && (!validUntil || expiry < validUntil)) validUntil = expiry;
  }
  return clientIds.size ? { clientIds, validUntil } : null;
}

/** {@link clientPreparationScope} for one client. */
export async function canPrepareClient(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, clientId: string, at = new Date(),
  client: AuthClient & Pick<typeof db, 'client'> = db): Promise<boolean> {
  return !!(await clientPreparationScope(actor, at, client, clientId))?.clientIds.has(clientId);
}

/**
 * Firm-wide commercial authority (the source's commercial roles with RequireFirmWide), used where
 * the subject belongs to the firm rather than to a client, such as leads. It needs an active user
 * whose own role permits COMMERCIAL_MANAGE and a current COMMERCIAL_MANAGE grant on the session firm
 * that names no client or engagement.
 */
export async function firmCommercialAuthority(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, at = new Date(),
  client: AuthClient = db): Promise<boolean> {
  const [identity, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    activeGrants(client, actor.userId, 'COMMERCIAL_MANAGE', at),
  ]);
  if (!identity?.active || !roleCapabilityAllowed(identity.role, 'COMMERCIAL_MANAGE', identity.role)) return false;
  return grants.some(grant => isActive(grant, at) && grant.firmId === actor.firmId && grant.clientId === null && grant.engagementId === null);
}

/**
 * R23-D08: staff open only the client files they are assigned to. A right covering the whole firm therefore opens a client's
 * or an engagement's file only to its team, each person within their place on it. While nobody is assigned the right is
 * enough, because this work comes before the first team.
 */
async function openToActor(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, capability: Capability,
  file: { clientId: string } | { engagementId: string }, client: AuthClient): Promise<boolean> {
  const team = { firmId: actor.firmId, ...file };
  const own = await client.membership.findMany({ where: { ...team, userId: actor.userId }, select: { role: true, user: { select: { role: true } } } });
  if (own.length) return own.some(place => roleCapabilityAllowed(place.role, capability, place.user.role));
  return !await client.membership.findFirst({ where: team, select: { engagementId: true } });
}

/** Firm commercial authority over one engagement's commercial file, such as its onboarding readiness. */
export async function engagementCommercialAuthority(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, engagementId: string,
  at = new Date(), client: AuthClient = db): Promise<boolean> {
  return await firmCommercialAuthority(actor, at, client) && openToActor(actor, 'COMMERCIAL_MANAGE', { engagementId }, client);
}

/**
 * What lets a person name the approver of an engagement that has none (docs/parity D-P5): engagement preparation for its
 * client, or a commercial right that names the client or covers the firm, because a partner cannot name themself and the
 * colleague who does so need not be on one of the client's teams. It opens no file. Callers check that the engagement has
 * no approver.
 */
export async function approverNamingAuthority(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, clientId: string, at = new Date(),
  client: AuthClient & Pick<typeof db, 'client'> = db): Promise<'CLIENT_PREPARATION' | 'COMMERCIAL_RIGHT' | null> {
  if (await canPrepareClient(actor, clientId, at, client)) return 'CLIENT_PREPARATION';
  return await clientRecordAuthority(actor, 'COMMERCIAL_MANAGE', clientId, at, client) ? 'COMMERCIAL_RIGHT' : null;
}

/** The widest current grant of a capability on this client: naming it, or the whole firm. The user's own role is the ceiling. */
async function clientGrant(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, capability: Capability, clientId: string | null,
  at: Date, client: AuthClient): Promise<'client' | 'firm' | null> {
  const [identity, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    activeGrants(client, actor.userId, capability, at),
  ]);
  if (!identity?.active || !roleCapabilityAllowed(identity.role, capability, identity.role)) return null;
  const covering = grants.filter(grant => isActive(grant, at) && grant.firmId === actor.firmId && grant.engagementId === null &&
    (grant.clientId === null || (clientId !== null && grant.clientId === clientId)));
  return covering.some(grant => grant.clientId !== null) ? 'client' : covering.length ? 'firm' : null;
}

/**
 * Authority over the firm's own records about a client, such as its invoices (docs/parity D-P17): the user's own role is the
 * ceiling and a current grant must name this client, or the whole firm, and no single engagement. It opens no client file.
 */
export async function clientRecordAuthority(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, capability: Capability,
  clientId: string | null, at = new Date(), client: AuthClient = db): Promise<boolean> {
  return !!await clientGrant(actor, capability, clientId, at, client);
}

/**
 * Client acceptance authority (docs/parity D-P9). The source grants acceptance work by firm role; here it needs the same
 * grant as {@link clientRecordAuthority}. A grant naming the client is an assignment to it (R23-D08); a firm-wide grant
 * needs a place on one of the client's engagement teams, see {@link openToActor}. Without a client the subject is the
 * firm's own, such as scoring rules. Callers still check the client is the firm's.
 */
export async function clientAcceptanceAuthority(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, capability: Capability,
  clientId: string | null, at = new Date(), client: AuthClient = db): Promise<boolean> {
  const grant = await clientGrant(actor, capability, clientId, at, client);
  return grant === 'firm' && clientId !== null ? openToActor(actor, capability, { clientId }, client) : !!grant;
}

/**
 * Source "Partner" authority (docs/parity D-P14): an active user whose own role is APPROVER, the Partner-level
 * role here, holding a current grant on the session firm. With firmWide the grant must name no client or
 * engagement (the source's RequireFirmWide). The operational ADMIN role holds no business authority (D-P10).
 */
export async function firmPartnerAuthority(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, firmWide: boolean, at = new Date(),
  client: AuthClient = db): Promise<boolean> {
  const [identity, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.roleGrant.findMany({ where: { userId: actor.userId, firmId: actor.firmId, capability: { notIn: ['CURRENCY_CONFIGURE', 'CONSOLIDATION_CREATE'] }, grantedAt: { lte: at }, revokedAt: null },
      select: { firmId: true, clientId: true, engagementId: true, expiresAt: true, revokedAt: true } }),
  ]);
  if (!identity?.active || identity.role !== 'APPROVER') return false;
  return grants.some(grant => isActive(grant, at) && grant.firmId === actor.firmId && (!firmWide || (grant.clientId === null && grant.engagementId === null)));
}

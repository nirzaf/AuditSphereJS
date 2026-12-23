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
 * (docs/parity C04).
 */
export async function clientPreparationScope(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, at = new Date(),
  client: AuthClient = db): Promise<ClientPreparationScope | null> {
  const [identity, memberships, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.membership.findMany({ where: { userId: actor.userId, firmId: actor.firmId }, select: { clientId: true, role: true } }),
    activeGrants(client, actor.userId, 'COMMERCIAL_MANAGE', at),
  ]);
  if (!identity?.active) return null;
  const wide = grants.filter(grant => isActive(grant, at) && grant.firmId === actor.firmId && grant.engagementId === null);
  const clientIds = new Set<string>();
  let validUntil: Date | null = null;
  for (const clientId of new Set(memberships.filter(m => roleCapabilityAllowed(m.role, 'COMMERCIAL_MANAGE', identity.role)).map(m => m.clientId))) {
    const covering = wide.filter(grant => grant.clientId === null || grant.clientId === clientId);
    if (!covering.length) continue;
    clientIds.add(clientId);
    const expiry = covering.some(grant => grant.expiresAt === null) ? null
      : new Date(Math.max(...covering.map(grant => grant.expiresAt!.getTime())));
    if (expiry && (!validUntil || expiry < validUntil)) validUntil = expiry;
  }
  return clientIds.size ? { clientIds, validUntil } : null;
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
 * Client acceptance authority (docs/parity D-P9). The source grants acceptance work by firm role;
 * here the user's own role is the ceiling and a current grant of the capability must name this
 * client, or the whole firm, and no single engagement. Callers still check the client is the firm's.
 */
export async function clientAcceptanceAuthority(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>, capability: Capability,
  clientId: string | null, at = new Date(), client: AuthClient = db): Promise<boolean> {
  const [identity, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    activeGrants(client, actor.userId, capability, at),
  ]);
  if (!identity?.active || !roleCapabilityAllowed(identity.role, capability, identity.role)) return false;
  return grants.some(grant => isActive(grant, at) && grant.firmId === actor.firmId && grant.engagementId === null &&
    (grant.clientId === null || (clientId !== null && grant.clientId === clientId)));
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

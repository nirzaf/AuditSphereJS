import { db } from '../../platform/db.js';
import { type Capability, grantCoversScope, isActive, roleCapabilityAllowed } from '../../platform/authorization.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';

/**
 * Engagement-scoped staff authority shared by the practice workflow services (docs/parity D-P46, D-P47). The source
 * AuthorizationDecision checks staff role names on a covering grant; here a source role list becomes a set of identity
 * roles that must also hold one scoped capability on a current grant covering the engagement. R23-D08 adds the
 * assignment: a firm- or client-wide grant reaches only the engagements whose team the person is on.
 */
export type EngagementScope = { clientId: string; engagementId: string };
export type EngagementActor = Pick<StaffSessionActor, 'userId' | 'firmId'>;
type Client = Prisma.TransactionClient | typeof db;

/** Source work roles (Staff, Senior, Manager, Partner, Administrator). */
export const WORK_ROLES = ['PREPARER', 'REVIEWER', 'APPROVER'];
/** Source management roles (Manager, Senior Manager, Partner, Administrator); the operational ADMIN holds none (D-P10). */
export const MANAGEMENT_ROLES = ['REVIEWER', 'APPROVER'];
/** Source internal read roles, Administrator included. */
export const READ_ROLES = ['PREPARER', 'REVIEWER', 'APPROVER', 'ADMIN'];

/**
 * The actor is active, holds one of the roles, is assigned to this engagement in a role that allows the capability, and
 * a current grant for the capability in the actor's firm covers the scope.
 */
export async function holdsEngagementAuthority(client: Client, actor: EngagementActor, scope: EngagementScope, roles: string[],
  capability: Capability): Promise<boolean> {
  const at = new Date();
  const [identity, assignment, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.membership.findUnique({
      where: { userId_engagementId: { userId: actor.userId, engagementId: scope.engagementId } },
      select: { firmId: true, clientId: true, role: true },
    }),
    client.roleGrant.findMany({
      where: { userId: actor.userId, firmId: actor.firmId, capability, grantedAt: { lte: at }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
      select: { firmId: true, clientId: true, engagementId: true, revokedAt: true, expiresAt: true },
    }),
  ]);
  if (!identity?.active || !roles.includes(identity.role) || !roleCapabilityAllowed(identity.role, capability, identity.role)) return false;
  if (assignment?.firmId !== actor.firmId || assignment.clientId !== scope.clientId ||
      !roleCapabilityAllowed(assignment.role, capability, identity.role)) return false;
  const target = { firmId: actor.firmId, ...scope };
  return grants.some(grant => isActive(grant, at) && grantCoversScope(grant, target));
}

/** Source work authority: an assigned, active PREPARER, REVIEWER or APPROVER with FIELDWORK_WRITE covering the engagement (D-P46). */
export const canWorkOnEngagement = (client: Client, actor: EngagementActor, scope: EngagementScope) =>
  holdsEngagementAuthority(client, actor, scope, WORK_ROLES, 'FIELDWORK_WRITE');
/** Source management authority: an assigned, active REVIEWER or APPROVER with REVIEW_RESOLVE covering the engagement (D-P46). */
export const canManageEngagement = (client: Client, actor: EngagementActor, scope: EngagementScope) =>
  holdsEngagementAuthority(client, actor, scope, MANAGEMENT_ROLES, 'REVIEW_RESOLVE');
/** Source internal read authority: assigned, active internal staff with ENGAGEMENT_READ covering the engagement (D-P47). */
export const canReadEngagement = (client: Client, actor: EngagementActor, scope: EngagementScope) =>
  holdsEngagementAuthority(client, actor, scope, READ_ROLES, 'ENGAGEMENT_READ');

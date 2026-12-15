import { db } from '../../platform/db.js';
import { roleCapabilityAllowed, type Capability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

const denied = () => new UiError(403, 'scope.denied');
const exceeded = () => new UiError(400, 'gate.blocked', 'The assigned task summary exceeds its safe review limit.');

// An engagement-only assignment is sufficient here. Never use this projection to authorize book setup.
async function assignments(actor: StaffSessionActor) {
  if (!actor.staff) throw denied();
  const { firmId, userId } = actor;
  const now = new Date();
  const [identity, grants] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { active: true, role: true } }),
    db.roleGrant.findMany({ where: { userId, firmId, revokedAt: null, grantedAt: { lte: now },
      capability: { in: ['ENGAGEMENT_READ', 'ADJUSTMENT_MANAGE', 'ADJUSTMENT_POST'] },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { capability: true, clientId: true, engagementId: true } }),
  ]);
  if (!identity?.active) throw denied();
  function coverage(capability: Capability) {
    const matching = grants.filter(g => g.capability === capability);
    return {
      firm: matching.some(g => !g.clientId && !g.engagementId),
      clients: new Set(matching.filter(g => !g.engagementId).map(g => g.clientId)),
      engagements: new Set(matching.filter(g => g.engagementId && g.clientId).map(g => g.clientId + '/' + g.engagementId)),
    };
  }
  const permissions = { ENGAGEMENT_READ: coverage('ENGAGEMENT_READ'), ADJUSTMENT_MANAGE: coverage('ADJUSTMENT_MANAGE'),
    ADJUSTMENT_POST: coverage('ADJUSTMENT_POST') };
  const memberships = await db.membership.findMany({ where: { firmId, userId },
    select: { clientId: true, engagementId: true, role: true }, orderBy: { engagementId: 'asc' } });
  const assigned = new Map<string, string>();
  for (const { engagementId, clientId, role } of memberships) {
    const allows = (key: keyof typeof permissions) => {
      const grants = permissions[key];
      return roleCapabilityAllowed(role, key, identity.role) &&
        (grants.firm || grants.clients.has(clientId) || grants.engagements.has(clientId + '/' + engagementId));
    };
    if (allows('ENGAGEMENT_READ') && (allows('ADJUSTMENT_MANAGE') || allows('ADJUSTMENT_POST'))) assigned.set(engagementId, clientId);
    if (assigned.size > 1000) throw exceeded();
  }
  if (!assigned.size) throw denied();
  return assigned;
}

export async function accountingTaskOwners(actor: StaffSessionActor) {
  const scope = await assignments(actor);
  const tasks = await db.retainedPeriodTask.findMany({
    where: { firmId: actor.firmId, engagementId: { in: [...scope.keys()] }, assigneeUserId: { not: null },
      status: { notIn: ['CANCELLED', 'COMPLETED'] } },
    select: { clientId: true, engagementId: true, assigneeUserId: true }, orderBy: { id: 'asc' }, take: 5001,
  });
  if (tasks.length > 5000) throw exceeded();
  const counts = new Map<string, number>();
  for (const task of tasks) {
    if (!task.engagementId || !task.assigneeUserId || scope.get(task.engagementId) !== task.clientId) continue;
    counts.set(task.assigneeUserId, (counts.get(task.assigneeUserId) ?? 0) + 1);
  }
  const users = await db.user.findMany({ where: { id: { in: [...counts.keys()] }, active: true,
    memberships: { some: { firmId: actor.firmId } } }, select: { id: true, displayName: true } });
  const names = new Map(users.map(u => [u.id, u.displayName?.trim()]));
  const owners = [...counts].map(([id, activeTaskCount]) => ({
    owner: names.get(id)?.slice(0, 200) || 'Unavailable staff member', activeTaskCount,
  })).sort((a, b) => {
    const left = a.owner.toUpperCase(), right = b.owner.toUpperCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const current = await assignments(actor);
  if (current.size !== scope.size || [...scope].some(([id, client]) => current.get(id) !== client)) throw denied();
  return { hasAssignedEngagements: true, hasMoreOwners: owners.length > 100, owners: owners.slice(0, 100) };
}

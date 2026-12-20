import { roleCapabilityAllowed, type Scope } from '../../platform/authorization.js';
import type { TransactionClient as Tx } from '../../platform/unit-of-work.js';
import { UiError } from '../../platform/ui-errors.js';
import { planningStaff } from '../practice/public.js';

// Practice grades determine responsibility only when the engagement has a matching assignment.
const staffingLevel: Record<string, string> = {
  ENGAGEMENT_PARTNER: 'ENGAGEMENT_PARTNER', AUDIT_MANAGER: 'AUDIT_MANAGER',
  AUDIT_SUPERVISOR: 'SENIOR_AUDITOR', AUDIT_SENIOR: 'SENIOR_AUDITOR',
  AUDIT_ASSOCIATE: 'STAFF_ASSOCIATE', AUDIT_JUNIOR: 'STAFF_ASSOCIATE',
};

export async function planningTeam(tx: Tx, scope: Scope) {
  const at = new Date();
  const members = await tx.membership.findMany({ where: { ...scope, role: { not: 'BILLING' }, user: { active: true } },
    select: { role: true, userId: true, user: { select: { displayName: true, role: true } } }, orderBy: { userId: 'asc' }, take: 501 });
  if (members.length > 500) throw new UiError(400, 'gate.blocked', 'The plan exceeds its review limit.');
  const names = new Map(members.map(m => [m.userId, m.user.displayName || m.userId]));
  const users = members.map(m => m.userId);
  const [grades, assignments, grants] = await Promise.all([
    planningStaff(tx, scope.firmId, users),
    tx.engagementStaffAssignment.findMany({ where: { ...scope, userId: { in: users }, assignedAt: { lte: at },
      OR: [{ revokedAt: null }, { revokedAt: { gt: at } }] }, select: { id: true, userId: true, staffingLevel: true, membershipRole: true } }),
    tx.roleGrant.findMany({ where: { firmId: scope.firmId, userId: { in: users }, capability: 'ENGAGEMENT_READ',
      grantedAt: { lte: at }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }],
      AND: [{ OR: [{ clientId: null, engagementId: null }, { clientId: scope.clientId, engagementId: null },
        { clientId: scope.clientId, engagementId: scope.engagementId }] }] }, select: { userId: true } }),
  ]);
  const byUser = new Map(grades.map(g => [g.userId, g]));
  const readers = new Set(grants.map(g => g.userId));
  const team = members.flatMap(m => {
    const g = byUser.get(m.userId);
    const matching = assignments.filter(a => a.userId === m.userId);
    return !g || !readers.has(m.userId) || !roleCapabilityAllowed(m.role, 'ENGAGEMENT_READ', m.user.role) ||
      matching.length !== 1 || matching[0]?.membershipRole !== m.role || matching[0]?.staffingLevel !== staffingLevel[g.grade]
      ? [] : [{ assignmentId: g.id, userId: m.userId, name: names.get(m.userId)!, level: g.grade,
      levelLabel: g.grade.replaceAll('_', ' '), authorizationRole: m.role, certified: g.certified }];
  });
  const byMember = new Map(assignments.map(a => [a.userId, a.id]));
  const staffing = team.map(member => ({ engagementAssignmentId: byMember.get(member.userId)!, gradeAssignmentId: member.assignmentId }));
  return { team, names, staffing };
}

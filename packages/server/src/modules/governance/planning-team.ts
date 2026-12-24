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

const words = (level: string) => level.toLowerCase().replaceAll('_', ' ').replace(/^engagement partner$/, 'Engagement Partner');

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
  /** People who were named for the audit but do not count, because their grade does not fit their place. */
  const counted = new Set(team.map(member => member.userId));
  const unmatched = assignments.filter(a => !counted.has(a.userId)).map(a => {
    const grade = byUser.get(a.userId)?.grade, person = `${names.get(a.userId)} is on the team as ${words(a.staffingLevel)}`;
    return !grade ? `${person}, but has no staff grade. An administrator records it under Staff grades.`
      : staffingLevel[grade] !== a.staffingLevel ? `${person}, but has the staff grade ${words(grade)}. Give them the matching grade or another place on the team.`
      : `${person}, but their rights for this engagement are not complete. Revoke the place and name them again.`;
  });
  return { team, names, staffing, unmatched };
}

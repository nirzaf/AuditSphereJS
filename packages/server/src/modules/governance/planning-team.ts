import type { Scope } from '../../platform/authorization.js';
import type { TransactionClient as Tx } from '../../platform/unit-of-work.js';
import { UiError } from '../../platform/ui-errors.js';
import { planningStaff } from '../practice/public.js';

export async function planningTeam(tx: Tx, scope: Scope) {
  const members = await tx.membership.findMany({ where: { ...scope, role: { not: 'BILLING' }, user: { active: true } },
    select: { role: true, userId: true, user: { select: { displayName: true } } }, orderBy: { userId: 'asc' }, take: 501 });
  if (members.length > 500) throw new UiError(400, 'gate.blocked', 'The plan exceeds its review limit.');
  const names = new Map(members.map(m => [m.userId, m.user.displayName || m.userId]));
  const grades = await planningStaff(tx, scope.firmId, members.map(m => m.userId));
  const byUser = new Map(grades.map(g => [g.userId, g]));
  const team = members.flatMap(m => {
    const g = byUser.get(m.userId);
    return !g ? [] : [{ assignmentId: g.id, userId: m.userId, name: names.get(m.userId)!, level: g.grade,
      levelLabel: g.grade.replaceAll('_', ' '), authorizationRole: m.role, certified: g.certified }];
  });
  return { team, names };
}

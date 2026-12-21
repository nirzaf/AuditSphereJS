import { isAuditManagerAt } from '../practice/public.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';

/** A firm grade alone does not assign a Partner to this engagement. */
export async function partnerAssignmentAt(tx: Prisma.TransactionClient, scope: Scope, userId: string, at: Date) {
  const day = new Date(at.toISOString().slice(0, 10));
  const [grades, assignments] = await Promise.all([
    tx.practiceStaffGradeAssignment.findMany({ where: { firmId: scope.firmId, userId,
      effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }] }, select: { grade: true } }),
    tx.engagementStaffAssignment.findMany({ where: { ...scope, userId, staffingLevel: 'ENGAGEMENT_PARTNER',
      membershipRole: 'APPROVER', assignedAt: { lte: at }, OR: [{ revokedAt: null }, { revokedAt: { gt: at } }] }, select: { id: true } }),
  ]);
  return grades.length === 1 && grades[0]?.grade === 'ENGAGEMENT_PARTNER' && assignments.length === 1 ? assignments[0]! : null;
}

export async function isPlanningReviewer(tx: Prisma.TransactionClient, scope: Scope, userId: string) {
  const at = new Date();
  if (!await planningCapability(tx, userId, 'LIFECYCLE_COMMAND', scope, at)) return false;
  const member = await tx.membership.findFirst({ where: { ...scope, userId }, select: { role: true } });
  if (member?.role === 'APPROVER' && await partnerAssignmentAt(tx, scope, userId, at)) return true;
  if (member?.role === 'REVIEWER' && await isAuditManagerAt(tx, scope.firmId, userId, at) &&
    await tx.engagementStaffAssignment.findFirst({ where: { ...scope, userId, membershipRole: 'REVIEWER',
      staffingLevel: 'AUDIT_MANAGER', assignedAt: { lte: at }, OR: [{ revokedAt: null }, { revokedAt: { gt: at } }] },
      select: { id: true } })) return true;
  return false;
}

import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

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

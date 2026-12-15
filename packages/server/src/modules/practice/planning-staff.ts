import type { Prisma } from '../../generated/prisma/client.js';
import { certificationApplicable } from './resource-certification-reviews.js';
import { todayDay } from './resource-planning.js';

// Return the effective grade and certification flag only, never evidence or review notes.
export async function planningStaff(tx: Prisma.TransactionClient, firmId: string, users: string[]) {
  const day = new Date(new Date().toISOString().slice(0, 10));
  const grades = await tx.practiceStaffGradeAssignment.findMany({
    where: { firmId, userId: { in: users }, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }] },
    select: { id: true, userId: true, grade: true } });
  const sources = await tx.staffCertification.findMany({ where: { firmId, userId: { in: users } } });
  const reviews = await tx.staffCertificationReview.findMany({ where: { firmId, certificationId: { in: sources.map(c => c.id) } },
    orderBy: { revision: 'desc' }, distinct: ['certificationId'] });
  const decisions = new Map(reviews.map(r => [r.certificationId, r]));
  const today = todayDay();
  const certified = new Set(sources.filter(c => certificationApplicable(c, decisions.get(c.id) ?? null, today)).map(c => c.userId));
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const g of grades) {
    if (seen.has(g.userId)) ambiguous.add(g.userId);
    seen.add(g.userId);
  }
  return grades.filter(g => !ambiguous.has(g.userId)).map(g => ({ ...g, certified: certified.has(g.userId) }));
}

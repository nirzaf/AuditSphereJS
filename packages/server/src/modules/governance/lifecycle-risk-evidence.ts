import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { planningBasis } from './planning-basis.js';
import { planningTeam } from './planning-team.js';
import { minimumRiskOwnerRank } from './materiality.js';
import { riskOwnerLevel, riskStaffingRanks } from './risk-service.js';

type Tx = Prisma.TransactionClient;

/** Recheck the latest band and its exact independent clearance, never an older decision. */
export async function lifecycleRiskEvidence(tx: Tx, scope: Scope) {
  const risks = await tx.riskItem.findMany({ where: scope, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { assessments: { orderBy: [{ assessedAt: 'desc' }, { id: 'desc' }], take: 1,
      include: { clearances: true, assignments: { orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], take: 1 } } } } });
  if (!risks.length) return { blockedRiskIds: [], clearanceIds: [], unownedRiskIds: [] };
  const plan = await planningBasis(tx, scope.engagementId);
  const { team } = await planningTeam(tx, scope);
  const blockedRiskIds: string[] = [];
  const unownedRiskIds: string[] = [];
  const clearanceIds: string[] = [];
  for (const risk of risks) {
    const assessment = risk.assessments[0];
    if (!plan.ready || !assessment || assessment.materialityAssessmentId !== plan.assessment?.id) {
      blockedRiskIds.push(risk.id);
      continue;
    }
    if (assessment.band !== 'GREEN') {
      const assignment = assessment.assignments[0];
      const level = riskOwnerLevel(team.find(person => person.userId === assignment?.ownerUserId)?.level);
      if (!assignment || assignment.assessmentId !== assessment.id || !level ||
          riskStaffingRanks[level]! < minimumRiskOwnerRank(assessment.band)) unownedRiskIds.push(risk.id);
    }
    if (assessment.band !== 'RED') continue;
    const clearance = assessment.clearances.find(c => c.partnerId !== assessment.assessedBy && c.note.trim());
    if (!clearance) { blockedRiskIds.push(risk.id); continue; }
    // A grant issued after the decision cannot retrospectively authorize it. Later revocation
    // preserves the historical decision, while a grant expired at the instant does not.
    const { firmId, clientId, engagementId } = scope;
    const grant = await tx.roleGrant.findFirst({ where: { userId: clearance.partnerId, firmId,
      capability: 'RISK_PARTNER_CLEAR', grantedAt: { lte: clearance.clearedAt },
      OR: [{ clientId: null, engagementId: null }, { clientId, engagementId: null }, { clientId, engagementId }],
      AND: [{ OR: [{ revokedAt: null }, { revokedAt: { gte: clearance.clearedAt } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: clearance.clearedAt } }] }] }, select: { id: true } });
    const day = new Date(clearance.clearedAt.toISOString().slice(0, 10));
    const grades = await tx.practiceStaffGradeAssignment.findMany({ where: { firmId, userId: clearance.partnerId,
      effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }] }, select: { grade: true } });
    if (!grant || grades.length !== 1 || grades[0]?.grade !== 'ENGAGEMENT_PARTNER') blockedRiskIds.push(risk.id);
    else clearanceIds.push(clearance.id);
  }
  return { blockedRiskIds, clearanceIds, unownedRiskIds };
}

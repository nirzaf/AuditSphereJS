import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { planningBasis } from './planning-basis.js';
import { planningTeam } from './planning-team.js';
import { minimumRiskOwnerRank } from './materiality.js';
import { riskOwnerLevel, riskStaffingRanks } from './risk-service.js';
import { validRiskClearance } from './risk-clearance-evidence.js';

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
    const clearance = await validRiskClearance(tx, scope, assessment);
    if (!clearance) blockedRiskIds.push(risk.id);
    else clearanceIds.push(clearance.id);
  }
  return { blockedRiskIds, clearanceIds, unownedRiskIds };
}

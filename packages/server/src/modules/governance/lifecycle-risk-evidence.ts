import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { planningBasis } from './planning-basis.js';

type Tx = Prisma.TransactionClient;

/** Recheck the latest band and its exact independent clearance, never an older decision. */
export async function lifecycleRiskEvidence(tx: Tx, scope: Scope) {
  const risks = await tx.riskItem.findMany({ where: scope, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { assessments: { orderBy: [{ assessedAt: 'desc' }, { id: 'desc' }], take: 1,
      include: { clearances: true } } } });
  if (!risks.length) return { blockedRiskIds: [], clearanceIds: [] };
  const plan = await planningBasis(tx, scope.engagementId);
  const blockedRiskIds: string[] = [];
  const clearanceIds: string[] = [];
  for (const risk of risks) {
    const assessment = risk.assessments[0];
    if (!plan.ready || !assessment || assessment.materialityAssessmentId !== plan.assessment?.id) {
      blockedRiskIds.push(risk.id);
      continue;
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
    if (!grant) blockedRiskIds.push(risk.id);
    else clearanceIds.push(clearance.id);
  }
  return { blockedRiskIds, clearanceIds };
}

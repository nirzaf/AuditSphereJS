import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { applicableProcedureRiskIds } from '../fieldwork/public.js';
import { planningBasis } from './planning-basis.js';
import { planningTeam } from './planning-team.js';
import { currentRiskOwner } from './risk-owner-level.js';
import { independentReviewer, reviewPartner } from './risk-reviewer.js';
import { validRiskClearance } from './risk-clearance-evidence.js';

type Tx = Prisma.TransactionClient;

/** Recheck the latest band and its exact independent clearance, never an older decision. */
export async function lifecycleRiskEvidence(tx: Tx, scope: Scope, basis?: Awaited<ReturnType<typeof planningBasis>>,
  roster?: Awaited<ReturnType<typeof planningTeam>>) {
  const routing: { riskId: string; assessmentId: string; ownerAssignmentId: string | null; clearanceId: string | null; reviewerUserId?: string; reviewerAssignmentId?: string }[] = [];
  const risks = await tx.riskItem.findMany({ where: scope, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { assessments: { orderBy: [{ assessedAt: 'desc' }, { id: 'desc' }], take: 1,
      include: { clearances: true, assignments: { orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], take: 1 } } } } });
  const significant = risks.filter(r => r.significanceDecision === 'SIGNIFICANT' || r.assessments[0]?.significant);
  const linked = significant.length ? await applicableProcedureRiskIds(tx, scope) : new Set<string>();
  const incompleteResponseIds = significant.filter(r => !r.assertion?.trim() || !r.response?.trim() || !linked.has(r.id)).map(r => r.id);
  const missingReviewerIds: string[] = [];
  if (!risks.length) return { blockedRiskIds: [], clearanceIds: [], unownedRiskIds: [], incompleteResponseIds, missingReviewerIds, routing };
  const plan = basis ?? await planningBasis(tx, scope.engagementId);
  const { team } = roster ?? await planningTeam(tx, scope);
  const partner = significant.length ? await reviewPartner(tx, scope, team) : null;
  const blockedRiskIds: string[] = [];
  const unownedRiskIds: string[] = [];
  const clearanceIds: string[] = [];
  for (const risk of risks) {
    const assessment = risk.assessments[0];
    if (!plan.ready || !assessment || assessment.materialityAssessmentId !== plan.assessment?.id) {
      blockedRiskIds.push(risk.id);
      continue;
    }
    const owner = currentRiskOwner(assessment.assignments[0], assessment, team);
    if (assessment.band !== 'GREEN' && !owner) unownedRiskIds.push(risk.id);
    const clearance = assessment.band === 'RED' ? await validRiskClearance(tx, scope, assessment) : null;
    if (assessment.band === 'RED' && !clearance) blockedRiskIds.push(risk.id);
    if (clearance) clearanceIds.push(clearance.id);
    const needsReviewer = risk.significanceDecision === 'SIGNIFICANT' || assessment.significant;
    const reviewer = needsReviewer ? independentReviewer(partner, assessment.assessedBy, owner?.assignment.ownerUserId) : null;
    if (needsReviewer && !reviewer) missingReviewerIds.push(risk.id);
    routing.push({ ...(reviewer && { reviewerUserId: reviewer.userId, reviewerAssignmentId: reviewer.assignmentId }), riskId: risk.id, assessmentId: assessment.id,
      ownerAssignmentId: owner?.assignment.id ?? null, clearanceId: clearance?.id ?? null });
  }
  return { blockedRiskIds, clearanceIds, unownedRiskIds, incompleteResponseIds, missingReviewerIds, routing };
}

/** Keep materiality approval distinct from planning readiness in the engagement overview. */
export async function planningReadiness(tx: Tx, scope: Scope) {
  const plan = await planningBasis(tx, scope.engagementId);
  if (!plan.ready) return { plan, routingReady: false };
  const evidence = await lifecycleRiskEvidence(tx, scope, plan);
  return { plan, routingReady: !evidence.blockedRiskIds.length && !evidence.unownedRiskIds.length && !evidence.incompleteResponseIds.length && !evidence.missingReviewerIds.length };
}

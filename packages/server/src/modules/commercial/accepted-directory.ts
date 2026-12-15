import type { Engagement, Prisma } from '../../generated/prisma/client.js';
import { ensureEngagementDirectory } from '../governance/public.js';
import { latestEngagementRiskDecision } from './engagement-risk-evidence.js';

type Target = Pick<Engagement, 'id' | 'firmId' | 'clientId' | 'serviceRoute' | 'periodStart' | 'periodEnd'>;

// Client acceptance may precede creation of the engagement, or conclude after it has been drafted.
// Both callers hold the client's generation lock. A recurring period needs its own risk decision.
export async function provisionAcceptedDirectory(tx: Prisma.TransactionClient, actorId: string, target: Target,
  generation: bigint, expectedDecisionId?: string) {
  const decision = await latestEngagementRiskDecision(tx, target.firmId, target);
  if (!decision || (expectedDecisionId && decision.id !== expectedDecisionId) ||
      decision.decision !== 'Accepted' || decision.generation !== generation || decision.conditions?.trim() ||
      !decision.decidedByUserId || !decision.decidedAt) return;
  if (decision.opportunityId) {
    const { firmId, clientId, periodStart, periodEnd, serviceRoute } = target;
    if (!periodStart || !periodEnd || !serviceRoute || !await tx.opportunity.findFirst({
      where: { firmId, id: decision.opportunityId, serviceRoute, periodStart, periodEnd,
        OR: [{ practiceClientId: clientId }, { acceptanceClientId: clientId }] },
      select: { id: true },
    })) return;
  }
  await ensureEngagementDirectory(tx, actorId, target, { decisionId: decision.id });
}

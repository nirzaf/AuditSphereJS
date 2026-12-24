import type { Prisma } from '../../generated/prisma/client.js';
import type { db } from '../../platform/db.js';

type Client = Prisma.TransactionClient | typeof db;
type Engagement = { id: string; firmId: string; clientId: string; serviceRoute: string | null; periodStart: Date | null };
const decisionOrder = [{ generation: 'desc' as const }, { decidedAt: 'desc' as const }, { id: 'desc' as const }];

/**
 * Source DualKeyEvidence.LatestRiskDecisionAsync: the newest decided client-level acceptance decision for a client and
 * service route (no engagement), by generation and then decision time.
 */
export function latestClientRiskDecision(client: Client, firmId: string, clientId: string, serviceRoute: string) {
  return client.clientAcceptanceDecision.findFirst({
    where: { firmId, clientId, engagementId: null, serviceRoute, decision: { not: 'Pending' } },
    orderBy: decisionOrder,
  });
}

/**
 * Source EngagementRiskEvidence.LatestAsync: risk evidence for the exact engagement. A client-level acceptance stops
 * counting once an earlier period of the same client and route exists (a recurring engagement needs its own decision).
 * Unlike the source, such an acceptance does not withdraw that decision either: accepting the client for the year after
 * leaves an open recurring engagement as it is. After a decision against the client the engagement needs a new one.
 */
export async function latestEngagementRiskDecision(client: Client, firmId: string, engagement: Engagement) {
  const { clientId, serviceRoute } = engagement;
  if (engagement.firmId !== firmId || serviceRoute === null) return null;
  const recurring = engagement.periodStart !== null && (await client.engagement.count({ where: {
    firmId, clientId, serviceRoute, id: { not: engagement.id }, periodEnd: { not: null, lt: engagement.periodStart },
  } })) > 0;
  const newest = (clientLevel: Prisma.ClientAcceptanceDecisionWhereInput) => client.clientAcceptanceDecision.findFirst({
    where: { firmId, clientId, serviceRoute, decision: { not: 'Pending' }, OR: [{ engagementId: engagement.id }, { engagementId: null, ...clientLevel }] },
    orderBy: decisionOrder,
  });
  const latest = await newest({});
  if (!recurring || latest?.engagementId !== null || latest.decision !== 'Accepted') return latest;
  const own = await newest({ decision: { not: 'Accepted' } });
  return own?.engagementId ? own : null;
}

// Scope the latest decision only after selection. An older matching clearance
// must never replace a later decision made for another opportunity.
export function coversOpportunity(decision: { opportunityId: string | null }, opportunityId: string) {
  return decision.opportunityId === null || decision.opportunityId === opportunityId;
}

/**
 * Source EngagementRiskEvidence.ForPeriodAsync: the decision that clears an engagement letter for one client, route and
 * financial period. With the period's engagement it is that engagement's evidence; before the first engagement exists
 * the client-level new-client decision stands, unless an earlier period of the route makes this a recurring letter.
 */
export async function riskDecisionForPeriod(client: Client, firmId: string, clientId: string, serviceRoute: string,
  periodStart: Date, periodEnd: Date, opportunityId: string) {
  const matches = await client.engagement.findMany({
    where: { firmId, clientId, serviceRoute, periodStart, periodEnd }, take: 2,
    select: { id: true, firmId: true, clientId: true, serviceRoute: true, periodStart: true },
  });
  if (matches.length > 1) return null;
  if (!matches.length) {
    const earlier = await client.engagement.count({ where: { firmId, clientId, serviceRoute, periodEnd: { not: null, lt: periodStart } } });
    if (earlier > 0) return null;
  }
  const decision = matches.length ? await latestEngagementRiskDecision(client, firmId, matches[0])
    : await latestClientRiskDecision(client, firmId, clientId, serviceRoute);
  return decision && coversOpportunity(decision, opportunityId) ? decision : null;
}

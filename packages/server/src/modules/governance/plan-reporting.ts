import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

// Never substitute a layout label, group policy or accounting basis for a reviewed
// engagement profile. A newer draft requires its own method-owner evidence.
export async function planReportingProfile(client: Prisma.TransactionClient, scope: Scope, engagement: {
  periodStart?: Date | null; periodEnd?: Date | null; currency?: string;
}) {
  const row = await client.auditReportingProfile.findFirst({ where: scope, orderBy: { revision: 'desc' },
    select: { id: true, revision: true, periodStart: true, periodEnd: true, currency: true,
      framework: true, edition: true, periodRule: true, accountingMethod: true, reviewHierarchy: true,
      templateFamily: true, creatorId: true, decisions: { where: { stage: 'METHOD_OWNER_APPROVAL' },
        select: { id: true, actorId: true } } } });
  if (!row) return null;
  const { periodStart, periodEnd, creatorId, decisions, ...profile } = row;
  const approval = decisions[0];
  if (!approval || approval.actorId === creatorId || periodStart.getTime() !== engagement.periodStart?.getTime()
    || periodEnd.getTime() !== engagement.periodEnd?.getTime() || profile.currency !== engagement.currency) return 'blocked';
  return { ...profile, approvalId: approval.id };
}

export type PlanReportingProfile = Exclude<Awaited<ReturnType<typeof planReportingProfile>>, 'blocked'>;

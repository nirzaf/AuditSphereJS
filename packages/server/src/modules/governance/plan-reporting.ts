import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

// Never substitute a layout label, group policy or accounting basis for a reviewed
// engagement profile. A newer draft requires its own method-owner evidence.
export async function planReportingProfile(client: Prisma.TransactionClient, scope: Scope, engagement: {
  periodStart?: Date | null; periodEnd?: Date | null; currency?: string;
}, basis: () => Promise<{ source: { activationId: string | null; issuedLetterId: string | null } } | null>) {
  const row = await client.auditReportingProfile.findFirst({ where: scope, orderBy: { revision: 'desc' },
    select: { id: true, activationId: true, issuedLetterId: true, revision: true, periodStart: true, periodEnd: true, currency: true,
      framework: true, edition: true, periodRule: true, accountingMethod: true, reviewHierarchy: true,
      templateFamily: true, creatorId: true, decisions: { where: { stage: 'METHOD_OWNER_APPROVAL' },
        select: { id: true, actorId: true } } } });
  if (!row) return null;
  const { activationId, issuedLetterId, periodStart, periodEnd, creatorId, decisions, ...profile } = row;
  const approval = decisions[0];
  const current = await basis();
  if (!current || current.source.activationId !== activationId || current.source.issuedLetterId !== issuedLetterId
    || periodStart.getTime() !== engagement.periodStart?.getTime()
    || periodEnd.getTime() !== engagement.periodEnd?.getTime() || profile.currency !== engagement.currency)
    return { revision: profile.revision, reason: 'SCOPE_MISMATCH' } as const;
  if (!approval || approval.actorId === creatorId)
    return { revision: profile.revision, reason: 'INDEPENDENT_REVIEW' } as const;
  return { ...profile, approvalId: approval.id };
}

type ProfileResult = Awaited<ReturnType<typeof planReportingProfile>>;
export type ReportingBlocker = Extract<ProfileResult, { reason: string }>;
export type PlanReportingProfile = Exclude<ProfileResult, ReportingBlocker>;

// Project only fields displayed during review from the immutable approved snapshot.
// A skipped draft must never appear as a previously approved revision.
export const previousReportingProfile = z.object({
  id: z.uuid(), approvalId: z.uuid(), revision: z.int().positive(), currency: z.string().regex(/^[A-Z]{3}$/),
  framework: z.string(), edition: z.string(), periodRule: z.string(), accountingMethod: z.string(),
  reviewHierarchy: z.string(), templateFamily: z.string(),
}).nullish();

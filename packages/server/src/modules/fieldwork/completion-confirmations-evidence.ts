import { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

export type CriticalConfirmationEvidence = {
  totalCount: number;
  criticalCount: number;
  unresolvedCriticalCount: number;
};

// Both completion reads use the scoped case c and select its latest request action
// and latest response review independently. A request action never proves a reply.
export const latestConfirmationEvidence = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT h.snapshot, h.rationale
    FROM "NativeManualConfirmationAction" h
    WHERE (h."firmId", h."clientId", h."engagementId", h."caseId") =
          (c."firmId", c."clientId", c."engagementId", c.id)
    ORDER BY h.revision DESC
    LIMIT 1
  ) a ON true
  LEFT JOIN LATERAL (
    SELECT rr.outcome, rr.reliable, rr."recordedAt"
    FROM "NativeConfirmationResponseReview" rr
    WHERE (rr."firmId", rr."clientId", rr."engagementId", rr."caseId") =
          (c."firmId", c."clientId", c."engagementId", c.id)
    ORDER BY rr.revision DESC
    LIMIT 1
  ) r ON true`;

export const criticalConfirmation = Prisma.sql`COALESCE((a.snapshot->>'critical')::boolean, false)`;

export const unresolvedCriticalConfirmation = Prisma.sql`
  ${criticalConfirmation} AND NOT (
    COALESCE(a.snapshot->>'status', 'DRAFT') = 'APPROVED'
    AND COALESCE(r.outcome IN ('RETURNED_RELIABLE', 'DIFFERENCE_REVIEWED'), false)
    AND r.reliable IS TRUE
    AND EXISTS (
      SELECT 1 FROM "NativeManualConfirmationAction" approval
      WHERE (approval."firmId", approval."clientId", approval."engagementId", approval."caseId") =
            (c."firmId", c."clientId", c."engagementId", c.id)
        AND approval.action = 'APPROVE' AND approval."createdAt" < r."recordedAt"
    )
  )`;

/** Shared by Manager Review, holding notices and the manual register. */
export const outstandingConfirmation = Prisma.sql`
  CASE WHEN ${criticalConfirmation} THEN (${unresolvedCriticalConfirmation})
       WHEN r.outcome IN ('PENDING_REVIEW', 'NO_RESPONSE', 'RETURNED_UNRELIABLE') THEN true
       ELSE COALESCE(a.snapshot->>'status', 'DRAFT') NOT IN ('APPROVED', 'CONFIRMED', 'CLEARED')
  END`;

/** D05 requires a reliably returned, independently reviewed response for each critical case. */
export async function criticalConfirmationCompletionEvidence(
  tx: Prisma.TransactionClient,
  scope: Scope,
): Promise<CriticalConfirmationEvidence> {
  const { firmId, clientId, engagementId } = scope;
  const [row] = await tx.$queryRaw<CriticalConfirmationEvidence[]>`
    SELECT
      count(*)::int AS "totalCount",
      count(*) FILTER (WHERE ${criticalConfirmation})::int AS "criticalCount",
      count(*) FILTER (WHERE ${unresolvedCriticalConfirmation})::int AS "unresolvedCriticalCount"
    FROM "NativeManualConfirmationCase" c
    ${latestConfirmationEvidence}
    WHERE (c."firmId", c."clientId", c."engagementId") =
          (${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid)`;
  return row ?? { totalCount: 0, criticalCount: 0, unresolvedCriticalCount: 0 };
}

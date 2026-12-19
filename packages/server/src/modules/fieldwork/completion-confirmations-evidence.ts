import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

export type CriticalConfirmationEvidence = {
  totalCount: number;
  criticalCount: number;
  unresolvedCriticalCount: number;
};

/**
 * Inspects registered manual confirmation cases, their latest action snapshots, and any
 * recorded confirmation response reviews for a scoped engagement so partner clearance cannot
 * declare critical confirmations cleared while an open critical confirmation case remains DRAFT,
 * has NO_RESPONSE, or has a RETURNED_UNRELIABLE response.
 */
export async function criticalConfirmationCompletionEvidence(
  tx: Prisma.TransactionClient,
  scope: Scope,
): Promise<CriticalConfirmationEvidence> {
  const { firmId, clientId, engagementId } = scope;
  const [row] = await tx.$queryRaw<CriticalConfirmationEvidence[]>`
    WITH latest AS (
      SELECT
        c.id,
        coalesce(a.snapshot->>'status', 'DRAFT') AS status,
        coalesce((a.snapshot->>'critical')::boolean, false) AS critical,
        r.outcome AS "responseOutcome"
      FROM "NativeManualConfirmationCase" c
      LEFT JOIN LATERAL (
        SELECT h.snapshot
        FROM "NativeManualConfirmationAction" h
        WHERE (h."firmId", h."clientId", h."engagementId", h."caseId") =
              (c."firmId", c."clientId", c."engagementId", c.id)
        ORDER BY h.revision DESC
        LIMIT 1
      ) a ON true
      LEFT JOIN LATERAL (
        SELECT rr.outcome
        FROM "NativeConfirmationResponseReview" rr
        WHERE (rr."firmId", rr."clientId", rr."engagementId", rr."caseId") =
              (c."firmId", c."clientId", c."engagementId", c.id)
        ORDER BY rr.revision DESC
        LIMIT 1
      ) r ON true
      WHERE (c."firmId", c."clientId", c."engagementId") =
            (${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid)
    )
    SELECT
      count(*)::int AS "totalCount",
      count(*) FILTER (WHERE critical)::int AS "criticalCount",
      count(*) FILTER (
        WHERE critical AND (
          status <> 'APPROVED'
          OR ("responseOutcome" IS NOT NULL AND "responseOutcome" NOT IN ('RETURNED_RELIABLE', 'DIFFERENCE_REVIEWED'))
        )
      )::int AS "unresolvedCriticalCount"
    FROM latest`;
  return row ?? { totalCount: 0, criticalCount: 0, unresolvedCriticalCount: 0 };
}

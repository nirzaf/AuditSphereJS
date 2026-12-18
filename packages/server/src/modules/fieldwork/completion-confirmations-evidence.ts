import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

export type CriticalConfirmationEvidence = {
  totalCount: number;
  criticalCount: number;
  unresolvedCriticalCount: number;
};

/**
 * Inspects registered manual confirmation cases and their latest action snapshots
 * for a scoped engagement so partner clearance cannot declare critical confirmations
 * cleared while an open critical confirmation case remains DRAFT.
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
        coalesce((a.snapshot->>'critical')::boolean, false) AS critical
      FROM "NativeManualConfirmationCase" c
      LEFT JOIN LATERAL (
        SELECT h.snapshot
        FROM "NativeManualConfirmationAction" h
        WHERE (h."firmId", h."clientId", h."engagementId", h."caseId") =
              (c."firmId", c."clientId", c."engagementId", c.id)
        ORDER BY h.revision DESC
        LIMIT 1
      ) a ON true
      WHERE (c."firmId", c."clientId", c."engagementId") =
            (${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid)
    )
    SELECT
      count(*)::int AS "totalCount",
      count(*) FILTER (WHERE critical)::int AS "criticalCount",
      count(*) FILTER (WHERE critical AND status <> 'APPROVED')::int AS "unresolvedCriticalCount"
    FROM latest`;
  return row ?? { totalCount: 0, criticalCount: 0, unresolvedCriticalCount: 0 };
}

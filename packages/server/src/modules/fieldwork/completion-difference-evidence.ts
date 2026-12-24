import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

type ReviewedDifferences = {
  assessmentId: string;
  reviewId: string;
  populationHash: string;
  materialityAssessmentId: string;
};

/** Reuse the exact native population recomputation and independent review chain used for
 * representation preparation. No native declarations is not evidence about imported records.
 * Commands already holding the engagement lock also lock the ratifying authority's basis. */
export async function nativeDifferenceCompletionEvidence(tx: Pick<Prisma.TransactionClient, 'nativeAuditDifferenceEvent' | 'engagementActivation' | '$queryRaw'>, scope: Scope, locked = false) {
  const declared = await tx.nativeAuditDifferenceEvent.findFirst({ where: { ...scope, action: 'DECLARE' }, select: { id: true } });
  if (!declared) return { state: 'NO_NATIVE_DIFFERENCES' } as const;
  const activation = await tx.engagementActivation.findFirst({ where: scope, select: { id: true } });
  if (!activation) return { state: 'CURRENT_REVIEW_REQUIRED' } as const;

  const { firmId, clientId, engagementId } = scope;
  const [review] = await tx.$queryRaw<ReviewedDifferences[]>`
    WITH expected AS MATERIALIZED (
      SELECT native_difference_snapshot(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${activation.id}::uuid,${locked}) AS snapshot
    )
    SELECT a.id AS "assessmentId", r.id AS "reviewId", a."populationHash"::text AS "populationHash",
      p.snapshot->>'materialityAssessmentId' AS "materialityAssessmentId"
    FROM expected p JOIN "NativeDifferenceAggregateEvent" a
      ON (a."firmId",a."clientId",a."engagementId",a."activationId",a.action)=
        (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${activation.id}::uuid,'PREPARE')
    JOIN "NativeDifferenceAggregateEvent" r
      ON (r."firmId",r."clientId",r."engagementId",r."activationId",r."assessmentId",r.action,r.revision)=
        (a."firmId",a."clientId",a."engagementId",a."activationId",a.id,'REVIEW',2)
    WHERE r."actorUserId"<>a."actorUserId" AND r.reviewed AND a.reviewed
      AND a."populationHash"::text=p.snapshot->>'populationHash' AND a.snapshot=p.snapshot->'__snapshot'
      AND (a."populationHash",a.snapshot,a."ratificationId")=(r."populationHash",r.snapshot,r."ratificationId")
    ORDER BY r."createdAt" DESC,r.id DESC LIMIT 1`;
  return review ? { state: 'CURRENT_REVIEW', review } as const : { state: 'CURRENT_REVIEW_REQUIRED' } as const;
}

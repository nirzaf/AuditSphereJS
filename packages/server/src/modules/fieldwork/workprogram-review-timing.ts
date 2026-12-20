import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

type ReviewTiming = { reviewed: number; changesRequired: number; measured: number; elapsedSeconds: Prisma.Decimal };

/** Firm-wide operational totals for an already authorized Practice reader; no case content is returned. */
export async function workprogramReviewTiming(firmId: string, from: Date, endExclusive: Date): Promise<ReviewTiming> {
  const [timing] = await db.$queryRaw<[ReviewTiming]>`
    SELECT (count(*) FILTER (WHERE "eventKind" = 'REVIEW_ACCEPT'))::integer AS reviewed,
           (count(*) FILTER (WHERE "eventKind" = 'REVIEW_RETURN'))::integer AS "changesRequired",
           count("elapsedSeconds")::integer AS measured,
           coalesce(sum("elapsedSeconds"), 0) AS "elapsedSeconds"
    FROM (
      SELECT review."eventKind",
             CASE WHEN review."occurredAt" >= submitted."occurredAt"
                THEN extract(epoch FROM review."occurredAt" - submitted."occurredAt") END AS "elapsedSeconds"
      FROM "AuditWorkprogramProcedureEvent" review
      LEFT JOIN "AuditWorkprogramProcedureEvent" submitted
        ON submitted."firmId" = review."firmId"
       AND submitted."clientId" = review."clientId"
       AND submitted."engagementId" = review."engagementId"
       AND submitted."procedureId" = review."procedureId"
       AND submitted.revision = review.revision - 1
       AND submitted."eventKind" = 'SUBMIT_WORK'
       AND submitted.status = 'SUBMITTED'
       AND submitted.applicability = 'APPLICABLE'
       AND submitted."actorUserId" <> review."actorUserId"
      WHERE review."firmId" = ${firmId}::uuid
        AND review."occurredAt" >= ${from} AND review."occurredAt" < ${endExclusive}
        AND review.applicability = 'APPLICABLE'
        AND ((review."eventKind" = 'REVIEW_ACCEPT' AND review.status = 'REVIEWED')
          OR (review."eventKind" = 'REVIEW_RETURN' AND review.status = 'RETURNED'))
    ) decisions
  `;
  return timing;
}

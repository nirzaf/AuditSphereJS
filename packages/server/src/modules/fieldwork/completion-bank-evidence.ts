import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

type Review = {
  reconciliationId: string;
  reviewId: string;
  ledgerScheduleId: string;
  statementScheduleId: string;
  sourceFingerprint: string;
};
type RecordRow = Omit<Review, 'reviewId'> & {
  reviewId: string | null;
  status: string | null;
  validReview: boolean | null;
};

/** Read retained native comparisons, including ones the inspection view omits as stale.
 * A current approved closing-control comparison is not external statement, opening,
 * confirmation, or imported-population proof. */
export async function nativeBankCompletionEvidence(tx: Prisma.TransactionClient, scope: Scope) {
  const { firmId:f, clientId:c, engagementId:g } = scope;
  const rows = await tx.$queryRaw<RecordRow[]>`
    WITH origins AS MATERIALIZED (
      SELECT x.id,x."activationId",x."ledgerScheduleId",x."statementScheduleId",x."sourceFingerprint",x."actorUserId"
      FROM "NativeBankReconciliationEvent" x
      WHERE (x."firmId",x."clientId",x."engagementId",x.action)=(${f}::uuid,${c}::uuid,${g}::uuid,'CREATE')
      ORDER BY x.id LIMIT 101
    ), readback AS MATERIALIZED (
      SELECT o.*, CASE WHEN a.id=o."activationId"
        THEN native_bank_reconciliation_current(${f}::uuid,${c}::uuid,${g}::uuid,o.id) END AS proof
      FROM origins o LEFT JOIN "EngagementActivation" a
        ON (a."firmId",a."clientId",a."engagementId")=(${f}::uuid,${c}::uuid,${g}::uuid)
    )
    SELECT o.id AS "reconciliationId",r.id AS "reviewId",o."ledgerScheduleId",o."statementScheduleId",
      o."sourceFingerprint"::text AS "sourceFingerprint",o.proof->>'status' AS status,
      (r.id IS NOT NULL AND r.reviewed AND r."actorUserId"<>o."actorUserId"
        AND r."actorUserId"::text=o.proof->>'reviewedByUserId' AND o.proof->>'reviewedAt' IS NOT NULL
        AND o.proof->>'residual'='0.000000') AS "validReview"
    FROM readback o LEFT JOIN "NativeBankReconciliationEvent" r
      ON (r."firmId",r."clientId",r."engagementId",r."activationId",r."reconciliationId",r.action,
          r."ledgerScheduleId",r."statementScheduleId",r."sourceFingerprint")=
        (${f}::uuid,${c}::uuid,${g}::uuid,o."activationId",o.id,'REVIEW',o."ledgerScheduleId",o."statementScheduleId",o."sourceFingerprint")
    ORDER BY o.id`;
  if (!rows.length) return { state:'NO_NATIVE_RECONCILIATIONS' } as const;
  if (rows.length>100) return { state:'NATIVE_REGISTER_UNAVAILABLE' } as const;
  const reviews:Review[]=[];
  let pending=0, stale=0;
  for (const row of rows) {
    if (row.status===null) stale++;
    else if (row.status!=='APPROVED' || !row.validReview || !row.reviewId) pending++;
    else {
      const { reconciliationId,reviewId,ledgerScheduleId,statementScheduleId,sourceFingerprint } = row;
      reviews.push({ reconciliationId,reviewId,ledgerScheduleId,statementScheduleId,sourceFingerprint });
    }
  }
  return { state:'NATIVE_RECONCILIATIONS', reviews, pending, stale } as const;
}

import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma, NativeGoingConcernRevision } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { supplementalPlanning } from './manual-result-planning.js';

const id = z.uuid(), day = z.iso.date();
const retained = z.object({
  id, clientId:id, engagementId:id, revision:z.string(), periodCoveredTo:day,
  conclusion:z.enum(['NO_MATERIAL_UNCERTAINTY','MATERIAL_UNCERTAINTY_DISCLOSED','INADEQUATE_DISCLOSURE','NOT_ASSESSED']),
  recordedByUserId:id, reviewedByUserId:id.nullable(), reviewedAt:z.iso.datetime().nullable(),
  reviewedRevision:z.string().nullable(), evidenceReferences:z.array(z.string()).min(1).max(100),
});
const scopeDates = z.object({ periodStart:day, periodEnd:day, minimumHorizon:day, currency:z.string().regex(/^[A-Z]{3}$/) });
const basis = z.object({ resultId:id, resultReviewId:id, evidenceIdentityHash:z.string().regex(/^[0-9a-f]{64}$/),
  planningBasis:z.record(z.string(),z.unknown()) });
type Head = Pick<NativeGoingConcernRevision, 'id' | 'assessmentId' | 'action' | 'revision' | 'expectedRevision' |
  'actorUserId' | 'resultId' | 'resultReviewId' | 'evidenceIdentityHash' | 'resultJson'>;

const noCurrentGoingConcern = { review: null, horizon: 'UNKNOWN' } as const;

/** Use one governing native assessment, not the largest local revision across distinct records.
 * Absence here is not evidence about an imported case. Native result and planning data are
 * replayed from their real version pins; no draft or stale evidence becomes reviewed. */
export async function nativeGoingConcernCompletionEvidence(tx: Prisma.TransactionClient, scope: Scope) {
  const { firmId:f, clientId:c, engagementId:g } = scope;
  const heads = await tx.$queryRaw<Head[]>`
    SELECT DISTINCT ON ("assessmentId") id,"assessmentId",action,revision,"expectedRevision","actorUserId",
      "resultId","resultReviewId","evidenceIdentityHash","resultJson"
    FROM "NativeGoingConcernRevision"
    WHERE ("firmId","clientId","engagementId")=(${f}::uuid,${c}::uuid,${g}::uuid)
    ORDER BY "assessmentId",revision DESC LIMIT 2`;
  const [head] = heads;
  if (!head) return { state:'NO_NATIVE_ASSESSMENT' } as const;
  if (heads.length>1) return { state:'AMBIGUOUS_NATIVE_ASSESSMENTS' } as const;
  const saved=retained.safeParse(head.resultJson);
  if (!saved.success || saved.data.id!==head.assessmentId || saved.data.clientId!==c || saved.data.engagementId!==g ||
      saved.data.revision!==String(head.revision)) return {state:'ONE_NATIVE_ASSESSMENT',...noCurrentGoingConcern} as const;
  const value=saved.data;
  const [dates]=await tx.$queryRaw<unknown[]>`
    SELECT to_char("periodStart",'YYYY-MM-DD') AS "periodStart",to_char("periodEnd",'YYYY-MM-DD') AS "periodEnd",
      to_char("periodEnd" + INTERVAL '12 months','YYYY-MM-DD') AS "minimumHorizon",currency
    FROM "Engagement" WHERE ("firmId","clientId",id)=(${f}::uuid,${c}::uuid,${g}::uuid)`;
  const context=scopeDates.safeParse(dates);
  if (!context.success) return {state:'ONE_NATIVE_ASSESSMENT',...noCurrentGoingConcern} as const;
  const horizon=value.periodCoveredTo<context.data.minimumHorizon?'SHORT':'MET';
  const unavailable={state:'ONE_NATIVE_ASSESSMENT',review:null,horizon} as const;
  if (head.action!=='REVIEW' || head.expectedRevision<1n || head.revision!==head.expectedRevision+1n ||
      value.reviewedRevision!==String(head.expectedRevision) || value.reviewedByUserId!==head.actorUserId ||
      value.recordedByUserId===head.actorUserId || !value.reviewedAt ||
      value.conclusion==='INADEQUATE_DISCLOSURE' || value.conclusion==='NOT_ASSESSED') return unavailable;
  const [latest]=await tx.$queryRaw<{ proof:unknown }[]>`SELECT native_going_concern_evidence(
    ${f}::uuid,${c}::uuid,${g}::uuid,${JSON.stringify(value.evidenceReferences)}::jsonb) AS proof`;
  const proof=basis.safeParse(latest?.proof);
  if (!proof.success || proof.data.resultId!==head.resultId || proof.data.resultReviewId!==head.resultReviewId ||
      proof.data.evidenceIdentityHash!==head.evidenceIdentityHash ||
      !isDeepStrictEqual(proof.data.planningBasis,await supplementalPlanning(tx,{scope,...context.data}))) return unavailable;
  return {state:'ONE_NATIVE_ASSESSMENT',horizon,review:{
    assessmentId:head.assessmentId, reviewId:head.id, reviewRevision:String(head.revision), conclusion:value.conclusion,
    periodCoveredTo:value.periodCoveredTo, minimumHorizon:context.data.minimumHorizon, evidenceIdentityHash:head.evidenceIdentityHash,
  }} as const;
}

/** Whether the latest version of any retained assessment concludes that there is material uncertainty (R23-D09). */
export async function recordedMaterialUncertainty(tx: Prisma.TransactionClient, { firmId, clientId, engagementId }: Scope) {
  const [row] = await tx.$queryRaw<{ found: boolean }[]>`SELECT EXISTS (
    SELECT FROM (SELECT DISTINCT ON ("assessmentId") "resultJson"->>'conclusion' AS conclusion FROM "NativeGoingConcernRevision"
      WHERE ("firmId","clientId","engagementId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid)
      ORDER BY "assessmentId",revision DESC) latest
    WHERE conclusion IN ('MATERIAL_UNCERTAINTY_DISCLOSED','INADEQUATE_DISCLOSURE')) AS found`;
  return row?.found === true;
}

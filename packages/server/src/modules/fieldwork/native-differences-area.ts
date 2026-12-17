import type { CompletionActor as Actor,CompletionAuthority as Context,CompletionTx as Tx } from './completion-authority.js';
import { blocked,denied } from './completion-authority.js';
import { canDifference,currentDifferencePlanning,differenceRead,exactQuery } from './native-audit-differences.js';
import { UiError } from '../../platform/ui-errors.js';

type Assessment={
  assessmentId:string;assessmentKind:'AGGREGATE_DIFFERENCES';status:'REVIEWED';conclusion:string;
  revision:string;preparedByMe:boolean;bookedAmount:null;auditedAmount:null;residualAmount:null;currency:null;
};
type Difference={differenceId:string;differenceType:string;amount:string;currency:string;status:'EVALUATED';correctionState:null};

async function areaProjection(tx:Tx,actor:Actor,ctx:Context) {
  if(!await canDifference(tx,actor,ctx,'REVIEW_AGGREGATE'))return null;
  if(!await currentDifferencePlanning(tx,ctx))return null;
  const {firmId,clientId,engagementId}=ctx.scope;
  const [r]=await tx.$queryRaw<{assessments:Assessment[];differences:Difference[]}[]>`
    WITH proof AS MATERIALIZED (SELECT native_difference_snapshot(
      ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${ctx.activationId}::uuid,false) AS p),
    assessed AS (
      SELECT a.id AS "assessmentId",'AGGREGATE_DIFFERENCES'::text AS "assessmentKind",'REVIEWED'::text AS status,
        a.conclusion,r.revision::text AS revision,a."actorUserId"=${actor.userId}::uuid AS "preparedByMe",
        NULL::text AS "bookedAmount",NULL::text AS "auditedAmount",NULL::text AS "residualAmount",NULL::text AS currency,
        r."createdAt" AS stamp
      FROM proof
      JOIN "NativeDifferenceAggregateEvent" a ON a."populationHash"=(proof.p->>'populationHash')
        AND a.snapshot=(proof.p->'__snapshot')
      JOIN "NativeDifferenceAggregateEvent" r ON
        (r."firmId",r."clientId",r."engagementId",r."assessmentId",r.action)=(a."firmId",a."clientId",a."engagementId",a.id,'REVIEW')
      WHERE (a."firmId",a."clientId",a."engagementId",a."activationId",a.action)=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${ctx.activationId}::uuid,'PREPARE')
        AND r."actorUserId"<>a."actorUserId" AND r.revision=2 AND r."populationHash"=a."populationHash"
        AND r.snapshot=a.snapshot AND r."ratificationId"=a."ratificationId"
      ORDER BY r."createdAt" DESC,a.id DESC LIMIT 101
    ), evaluated AS (
      SELECT d.id AS "differenceId",d.fields->>'differenceType' AS "differenceType",d.fields->>'amount' AS amount,
        d.fields->>'currency' AS currency,'EVALUATED'::text AS status,NULL::text AS "correctionState"
      FROM proof
      JOIN LATERAL jsonb_array_elements(coalesce(proof.p->'__snapshot'->'differences','[]'::jsonb)) p(subject) ON true
      JOIN "NativeAuditDifferenceEvent" d ON (d."firmId",d."clientId",d."engagementId",d.id,d."requestHash",d.action)=
        (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,(p.subject->>0)::uuid,p.subject->>1,'DECLARE')
      JOIN "NativeAuditDifferenceEvent" e ON (e."firmId",e."clientId",e."engagementId",e.id,e."requestHash",e.action,e."differenceId")=
        (d."firmId",d."clientId",d."engagementId",(p.subject->>3)::uuid,p.subject->>4,'EVALUATE',d.id)
      WHERE d.fields->>'accountArea'='AUDIT_DIFFERENCES'
        AND d.fields=(p.subject->2) AND e.fields=(p.subject->5) AND e."actorUserId"<>d."actorUserId"
      ORDER BY d.id LIMIT 501
    )
    SELECT coalesce((SELECT jsonb_agg(to_jsonb(x)-'stamp' ORDER BY x.stamp DESC,x."assessmentId" DESC) FROM assessed x),'[]'::jsonb) AS assessments,
      coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x."differenceId") FROM evaluated x),'[]'::jsonb) AS differences`;
  if(!r||!r.assessments.length||!r.differences.length)return null;
  if(r.assessments.length>100||r.differences.length>500)throw blocked('The evidence exceeds the supported area view.');
  return r;
}

export async function nativeDifferencesAreaAvailable(tx:Tx,actor:Actor,ctx:Context){
  return !!await areaProjection(tx,actor,ctx);
}

export async function nativeDifferencesArea(actor:Actor,g:string,areaCode:string,query:unknown){
  exactQuery(query);
  if(areaCode.trim().toUpperCase()!=='AUDIT_DIFFERENCES')throw new UiError(400,'mapping.invalid');
  return differenceRead(actor,g,async(tx,ctx)=>{
    if(!await canDifference(tx,actor,ctx,'REVIEW_AGGREGATE'))throw denied();
    const proof=await areaProjection(tx,actor,ctx);
    if(!proof)throw blocked('Current evaluated native differences and an independently reviewed current aggregate are required.');
    return {
      nativeAuditDifferencesAreaOnly:true,engagementId:g,areaCode:'AUDIT_DIFFERENCES',sectionNumber:19,
      sectionTitle:'Audit Differences & Adjustments',...proof,
      procedureCount:null,applicableProcedureCount:null,reviewedProcedureCount:null,procedures:null,
      scheduleCount:null,approvedScheduleCount:null,selectionCount:null,selectedItemCount:null,testedItemCount:null,exceptionItemCount:null,
      cutOffRecordedCount:null,cutOffExceptionCount:null,subsequentRecordedCount:null,subsequentMatchedCount:null,
      confirmationCount:null,confirmationClosedCount:null,workpapersReviewed:null,hasBlockingEvidence:null,
    };
  });
}

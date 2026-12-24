import { nativeDifferencesAreaAvailable } from './native-differences-area.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { CompletionTx as Tx,CompletionAuthority as Ctx,CompletionActor as Actor } from './completion-authority.js';
import { completionWrite,denied,blocked,conflict } from './completion-authority.js';
import { canDifference,currentDifferencePlanning,differenceRead,digest,exactQuery,id,invalid,mapSql,publicDifferenceProof,requestLookup,revision,stale } from './native-audit-differences.js';

const shape=z.strictObject({requestId:id,expectedRevision:revision,conclusion:z.string().trim().min(1).max(4000).optional(),
  reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional()});
type Intent=z.infer<typeof shape>;
type Action='PREPARE'|'REVIEW';
type Proof=Record<string,unknown>&{reviewBasis:string;requestHash:string};
type Row={action:Action;expectedRevision:string;assessmentId:string;actorEpoch:string;actorSessionId:string;
  conclusion:string;requestHash:string;reviewBasis:string;receiptJson:unknown};
const permission=(action:Action)=>action==='PREPARE'?'AGGREGATE':'REVIEW_AGGREGATE';
async function owner(tx:Tx,actor:Actor,ctx:Ctx,requestId:string){
  const {firmId,clientId,engagementId}=ctx.scope;
  const [row]=await tx.$queryRaw<Row[]>`SELECT action,"expectedRevision"::text,"assessmentId","actorEpoch"::text,"actorSessionId",
    conclusion,"requestHash","reviewBasis","receiptJson" FROM "NativeDifferenceAggregateEvent" WHERE
    ("firmId","clientId","engagementId","actorUserId","requestId")=
    (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${requestId}::uuid)`;
  if(row&&(row.actorEpoch!==String(actor.generation)||row.actorSessionId!==actor.sessionId))throw denied();
  return row;
}
async function executeAggregate(actor:Actor,engagementId:string,assessmentId:string|null,body:unknown,execute:boolean){
  const action=assessmentId?'REVIEW':'PREPARE',parsed=shape.safeParse(body);
  if(!parsed.success)throw invalid();
  const v:Intent=parsed.data;
  if((action==='PREPARE')!==!!v.conclusion || (execute ? !v.reviewBasis||!v.expectedRequestHash||!v.reviewed
    : v.reviewed!==undefined||v.expectedRequestHash!==undefined))throw invalid();
  return mapSql(()=>completionWrite(actor,engagementId,async(tx,ctx)=>{
    if(!await canDifference(tx,actor,ctx,permission(action)))throw denied();
    if(execute){
      const prior=await owner(tx,actor,ctx,v.requestId);
      if(prior){
        if(prior.action!==action||prior.expectedRevision!==v.expectedRevision||v.conclusion!==undefined&&prior.conclusion!==v.conclusion
          ||assessmentId&&prior.assessmentId!==assessmentId||prior.requestHash!==v.expectedRequestHash||prior.reviewBasis!==v.reviewBasis)throw conflict();
        return action==='REVIEW'?{value:true}:{value:{auditAreaAssessmentId:prior.assessmentId,status:'SUBMITTED'}};
      }
    }
    if(!await currentDifferencePlanning(tx,ctx))throw blocked('Current independently approved accounting planning is required.');
    const {firmId,clientId}=ctx.scope;
    const [row]=await tx.$queryRaw<{proof:Proof}[]>`SELECT native_difference_aggregate_preview(${firmId}::uuid,${clientId}::uuid,
      ${engagementId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,${v.requestId}::uuid,
      ${action},${assessmentId}::uuid,${v.expectedRevision}::bigint,${v.conclusion??null}) AS proof`;
    if(!row?.proof||v.reviewBasis&&row.proof.reviewBasis!==v.reviewBasis)throw stale();
    if(!execute){
      const snapshot=row.proof['__snapshot'] as {differences?:unknown[]} | undefined;
      if(!Array.isArray(snapshot?.differences))throw stale();
      const population=snapshot.differences.map(item=>{
        if(!Array.isArray(item)||item.length!==6||!item[2]||!item[3])throw stale();
        const fields=item[2] as Record<string,unknown>;
        return {differenceId:item[0] as string,evaluationId:item[3] as string,accountArea:fields['accountArea'],
          differenceType:fields['differenceType'],amount:fields['amount'],currency:fields['currency']};
      });
      return {value:{...publicDifferenceProof(row.proof),population}};
    }
    if(row.proof.requestHash!==v.expectedRequestHash)throw stale();
    const eventId=randomUUID();
    const [saved]=await tx.$queryRaw<{assessmentId:string}[]>`INSERT INTO "NativeDifferenceAggregateEvent"
     (id,"firmId","clientId","engagementId","assessmentId","actorUserId","actorSessionId","actorEpoch","requestId",action,"expectedRevision",
      conclusion,reviewed,"reviewBasis","requestHash") VALUES(${eventId}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,
      ${assessmentId??eventId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,${v.requestId}::uuid,${action},
      ${v.expectedRevision}::bigint,${v.conclusion??null},true,${v.reviewBasis},${v.expectedRequestHash}) RETURNING "assessmentId"`;
    if(!saved)throw stale();
    return action==='REVIEW'?{value:true}:{value:{auditAreaAssessmentId:saved.assessmentId,status:'SUBMITTED'}};
  }));
}
export function nativeAggregatePrepare(actor:Actor,engagementId:string,body:unknown,execute:boolean){
  return executeAggregate(actor,engagementId,null,body,execute);
}
export async function nativeAggregateReview(actor:Actor,engagementId:string|null,assessmentId:string,body:unknown,execute:boolean){
  // The source direct route names only the assessment. Resolve through the caller's exact
  // firm and current reviewing seat; canonical scoped write reauthorizes under lock.
  if(!engagementId){
    if(!actor.staff)throw denied();
    const [row]=await db.$queryRaw<{engagementId:string}[]>`SELECT a."engagementId" FROM "NativeDifferenceAggregateEvent" a
      JOIN "Membership" m ON (m."firmId",m."clientId",m."engagementId",m."userId")=
        (a."firmId",a."clientId",a."engagementId",${actor.userId}::uuid) AND m.role IN ('REVIEWER','APPROVER')
      WHERE (a."firmId",a.id,a.action)=(${actor.firmId}::uuid,${assessmentId}::uuid,'PREPARE')`;
    if(!row)throw denied();
    engagementId=row.engagementId;
  }
  return executeAggregate(actor,engagementId,assessmentId,body,execute);
}
export async function nativeAggregateReceipt(actor:Actor,engagementId:string,requestId:string,query:unknown){
  const hash=requestLookup(query);
  return differenceRead(actor,engagementId,async(tx,ctx)=>{
    if(!await canDifference(tx,actor,ctx,'AGGREGATE')&&!await canDifference(tx,actor,ctx,'REVIEW_AGGREGATE'))throw denied();
    const row=await owner(tx,actor,ctx,requestId);
    if(!row)return {found:false,receipt:null};
    if(!await canDifference(tx,actor,ctx,permission(row.action)))throw denied();
    if(row.requestHash!==hash)throw conflict();
    return {found:true,receipt:row.receiptJson};
  });
}
export async function nativeAggregateList(actor:Actor,engagementId:string,query:unknown){
  exactQuery(query);
  return differenceRead(actor,engagementId,async(tx,ctx)=>{
    const [make,review]=await Promise.all([canDifference(tx,actor,ctx,'AGGREGATE'),canDifference(tx,actor,ctx,'REVIEW_AGGREGATE')]);
    if(!make&&!review)throw denied();
    const {firmId,clientId}=ctx.scope;
    const p=await currentDifferencePlanning(tx,ctx);
    const [inputs]=p?await tx.$queryRaw<{hash:string|null;rank:number|null}[]>`
      SELECT native_difference_snapshot(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${ctx.activationId}::uuid,false)->>'populationHash' AS hash,
      (native_qualitative_risk_staff(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid)->>'rank')::int AS rank`:[];
    const items=await tx.$queryRaw<unknown[]>`SELECT a.id AS "assessmentId",a.conclusion,a."previewJson"->'basis' AS basis,
        coalesce(r.revision,a.revision)::text AS revision,
        (a."populationHash"=coalesce(${inputs?.hash??null},'')) AS "current",CASE WHEN r.id IS NULL THEN 'SUBMITTED' ELSE 'REVIEWED' END AS status,
        (${review} AND r.id IS NULL AND a."actorUserId"<>${actor.userId}::uuid
        AND a."populationHash"=coalesce(${inputs?.hash??null},'') AND ${inputs?.rank??0}>=3
        AND ${inputs?.rank??0} > coalesce((native_qualitative_risk_staff(a."firmId",a."clientId",a."engagementId",a."actorUserId")->>'rank')::int,100)) AS "canReview"
      FROM "NativeDifferenceAggregateEvent" a
      LEFT JOIN "NativeDifferenceAggregateEvent" r ON (r."firmId",r."clientId",r."engagementId",r."assessmentId",r.action)=
        (a."firmId",a."clientId",a."engagementId",a.id,'REVIEW')
      WHERE (a."firmId",a."clientId",a."engagementId",a.action)=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,'PREPARE')
      ORDER BY a."createdAt" DESC,a.id DESC LIMIT 101`;
    if(items.length>100)throw blocked('The aggregate register exceeds the supported limit.');
    const area=review&&await nativeDifferencesAreaAvailable(tx,actor,ctx);
    return {nativeUncorrectedAggregateOnly:true,engagementId,...(area?{nativeAuditDifferencesAreaAvailable:true}:{}),canAggregate:make&&!!inputs?.hash&&!!inputs.rank&&items.length<100,items};
  });
}

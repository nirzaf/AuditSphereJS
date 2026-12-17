import { exactTbPower } from './native-tb-account-schedules.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { planningCapability } from '../../platform/authorization.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { blocked,completionWrite,conflict,denied,type CompletionActor as Actor,type CompletionAuthority as Context,type CompletionTx as Tx } from './completion-authority.js';
import { currentDifferencePlanning,differenceRead,digest,id,invalid,mapSql,requestLookup,revision,stale } from './native-audit-differences.js';

type Action='RECORD'|'REVIEW';
type Proof={reviewBasis:string;requestHash:string;[key:string]:unknown};
type Target={engagementId:string;itemId:string;testId:string|null};
type Retained={action:Action;expectedRevision:string;actorEpoch:string;actorSessionId:string;reviewBasis:string;requestHash:string;
  fields:unknown;receiptJson:Record<string,unknown>};
const marker={nativeTbItemLimitationOnly:true};
const base={requestId:id,expectedRevision:revision,reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional()};
const text=z.string().trim().min(1).max(4000);
const maker=z.strictObject({...base,workPerformed:text,evidenceReferences:z.tuple([]),result:z.literal('LIMITATION'),
  exceptionAmount:z.null(),contradictoryEvidence:z.null(),followUp:text});
const reviewer=z.strictObject({...base,decision:z.enum(['REVIEWED','CHANGES_REQUIRED']),comment:text.nullable()})
  .refine(r=>r.decision!=='CHANGES_REQUIRED'||r.comment!==null);

async function targetOf(actor:Actor,a:Action,recordId:string):Promise<Target>{
  if(!actor.staff)throw denied();
  await requireStaffSession(db,actor);
  const scope=a==='RECORD'?'PREPARER':'APPROVER';
  const rows=a==='RECORD'?await db.$queryRaw<Target[]>`
    SELECT i."engagementId",i.id AS "itemId",NULL::uuid AS "testId" FROM "NativeTbSampleItem" i JOIN "Membership" m ON
     (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(i."firmId",i."clientId",i."engagementId",${actor.userId}::uuid,${scope})
    WHERE (i."firmId",i.id)=(${actor.firmId}::uuid,${recordId}::uuid)`
  :await db.$queryRaw<Target[]>`
    SELECT i."engagementId",i."selectionItemId" AS "itemId",i.id AS "testId" FROM "NativeTbItemLimitationEvent" i JOIN "Membership" m ON
      (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(i."firmId",i."clientId",i."engagementId",${actor.userId}::uuid,${scope})
    WHERE (i."firmId",i.id,i.action)=(${actor.firmId}::uuid,${recordId}::uuid,'RECORD')`;
  if(!rows[0])throw denied();
  return rows[0];
}
async function allowed(tx:Tx,ctx:Context,actor:Actor,a:Action){
  const review=a==='REVIEW';
  if(ctx.staffRole!==(review?'APPROVER':'PREPARER'))return false;
  const at=new Date();
  const caps=await Promise.all([
    exactTbPower(tx,actor,ctx,review?'NATIVE_TB_ITEM_LIMITATION_REVIEW':'NATIVE_TB_ITEM_LIMITATION_PREPARE',at),
    exactTbPower(tx,actor,ctx,review?'NATIVE_TB_SCHEDULE_REVIEW':'NATIVE_TB_SCHEDULE_PREPARE',at),
    planningCapability(tx,actor.userId,review?'REVIEW_RESOLVE':'NATIVE_MANUAL_RESULT_SUBMIT',ctx.scope,at),
    planningCapability(tx,actor.userId,'FIELDWORK_WRITE',ctx.scope,at),
  ]);
  if(caps.some(x=>!x))return false;
  if(!review)return true;
  const {firmId,clientId,engagementId}=ctx.scope;
  const [grade]=await tx.$queryRaw<{rank:number|null}[]>`SELECT (native_qualitative_risk_staff(
    ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid)->>'rank')::int AS rank`;
  return !!grade?.rank&&grade.rank>=3;
}
async function own(tx:Tx,ctx:Context,actor:Actor,k:string,a:Action,target:Target){
  const {firmId,clientId,engagementId}=ctx.scope;
  const [r]=await tx.$queryRaw<Retained[]>`SELECT action,"expectedRevision"::text,"actorEpoch"::text,"actorSessionId","reviewBasis","requestHash",fields,"receiptJson"
    FROM "NativeTbItemLimitationEvent" WHERE ("firmId","clientId","engagementId","actorUserId","requestId","selectionItemId",action)=
    (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${k}::uuid,${target.itemId}::uuid,${a})
    AND (${target.testId}::uuid IS NULL OR "testId"=${target.testId}::uuid)`;
  if(r&&(r.actorSessionId!==actor.sessionId||r.actorEpoch!==String(actor.generation)))throw denied();
  return r;
}
const ack=(a:Action,r:Record<string,unknown>)=>a==='REVIEW'
  ?{value:true}:{value:{auditItemTestId:r['testId'],revision:r['revision'],result:'LIMITATION'}};

export async function nativeTbLimitationCommand(actor:Actor,recordId:string,a:Action,body:unknown,execute:boolean){
  const parsed=(a==='RECORD'?maker:reviewer).safeParse(body);
  if(!parsed.success)throw invalid();
  const {requestId,expectedRevision,reviewBasis,expectedRequestHash,reviewed,...fields}=parsed.data;
  if(execute?!reviewBasis||!expectedRequestHash||!reviewed:reviewed!==undefined||expectedRequestHash!==undefined)throw invalid();
  const target=await targetOf(actor,a,recordId);
  return mapSql(()=>completionWrite(actor,target.engagementId,async(tx,ctx)=>{
    if(!await allowed(tx,ctx,actor,a))throw denied();
    if(execute){
      const prior=await own(tx,ctx,actor,requestId,a,target);
      if(prior){
        if(prior.reviewBasis!==reviewBasis||prior.requestHash!==expectedRequestHash||prior.expectedRevision!==expectedRevision||
          !isDeepStrictEqual(prior.fields,fields))throw conflict();
        return ack(a,prior.receiptJson);
      }
    }
    if(!await currentDifferencePlanning(tx,ctx))throw stale();
    const {firmId,clientId,engagementId}=ctx.scope;
    const [row]=await tx.$queryRaw<{proof:Proof}[]>`SELECT native_tb_limitation_preview(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,
      ${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,${requestId}::uuid,${a},
      ${target.itemId}::uuid,${target.testId}::uuid,${expectedRevision}::bigint,${JSON.stringify(fields)}::jsonb) AS proof`;
    if(!row?.proof||reviewBasis&&reviewBasis!==row.proof.reviewBasis)throw stale();
    const {__proof:_proof,__grade:_grade,...p}=row.proof;
    if(!execute)return {value:p};
    if(p.requestHash!==expectedRequestHash)throw stale();
    const eventId=randomUUID();
    const [stored]=await tx.$queryRaw<{receiptJson:Record<string,unknown>}[]>`INSERT INTO "NativeTbItemLimitationEvent"(
      id,"firmId","clientId","engagementId","selectionItemId","testId","actorUserId","actorSessionId","actorEpoch","requestId",
      action,"expectedRevision",fields,reviewed,"reviewBasis","requestHash")
      VALUES(${eventId}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${target.itemId}::uuid,${target.testId??eventId}::uuid,
      ${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,${requestId}::uuid,${a},${expectedRevision}::bigint,
      ${JSON.stringify(fields)}::jsonb,true,${p.reviewBasis},${p.requestHash}) RETURNING "receiptJson"`;
    if(!stored)throw stale();
    return ack(a,stored.receiptJson);
  }));
}

export async function nativeTbLimitationReceipt(actor:Actor,recordId:string,a:Action,k:string,query:unknown){
  const hash=requestLookup(query),target=await targetOf(actor,a,recordId);
  return differenceRead(actor,target.engagementId,async(tx,ctx)=>{
    if(!await allowed(tx,ctx,actor,a))throw denied();
    const row=await own(tx,ctx,actor,k,a,target);
    if(!row)return {found:false,receipt:null};
    if(hash!==row.requestHash)throw conflict();
    return {found:true,receipt:row.receiptJson};
  });
}

export async function nativeTbItemLimitationViews(tx:Tx,ctx:Context,actor:Actor,selectionId:string,itemIds:string[],reviewedSelection:boolean){
  if(!reviewedSelection||ctx.obstacle)return new Map<string,Record<string,unknown>>();
  const record=await allowed(tx,ctx,actor,'RECORD'),review=await allowed(tx,ctx,actor,'REVIEW');
  if(!record&&!review)return new Map<string,Record<string,unknown>>();
  const {firmId,clientId,engagementId}=ctx.scope;
  // The caller already established the full exact current reviewed selection proof.
  // Never return a limitation that was prepared against a different/stale selection review.
  const rows=await tx.$queryRaw<{itemId:string;limitation:Record<string,unknown>|null;canRecordLimitation:boolean;canReviewLimitation:boolean}[]>`
    SELECT i.id AS "itemId",
     CASE WHEN t.id IS NULL THEN NULL ELSE jsonb_build_object('testId',t.id,'workPerformed',t.fields->>'workPerformed','followUp',t.fields->>'followUp',
        'revision','1','status',coalesce(r.decision,'RECORDED'),'review',CASE WHEN r.id IS NULL THEN NULL ELSE
          jsonb_build_object('id',r.id,'decision',r.decision,'comment',r.fields->'comment','reviewedAt',r."createdAt") END) END AS limitation,
     (${record} AND t.id IS NULL) AS "canRecordLimitation",
     (${review} AND t.id IS NOT NULL AND r.id IS NULL AND t."actorUserId"<>${actor.userId}::uuid) AS "canReviewLimitation"
    FROM "NativeTbSampleItem" i
    JOIN "NativeTbSelectionReview" sel ON (sel."firmId",sel."clientId",sel."engagementId",sel."selectionId",sel.decision)=
       (i."firmId",i."clientId",i."engagementId",i."selectionId",'REVIEWED')
    LEFT JOIN "NativeTbItemLimitationEvent" t ON (t."firmId",t."clientId",t."engagementId",t."selectionItemId",t."selectionReviewId",t.action)=
       (i."firmId",i."clientId",i."engagementId",i.id,sel.id,'RECORD')
    LEFT JOIN "NativeTbItemLimitationEvent" r ON (r."firmId",r."clientId",r."engagementId",r."selectionItemId",r."selectionReviewId",r."testId",r.action)=
       (i."firmId",i."clientId",i."engagementId",i.id,sel.id,t.id,'REVIEW')
    WHERE (i."firmId",i."clientId",i."engagementId",i."selectionId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${selectionId}::uuid)
       AND i.id=ANY(${itemIds}::uuid[]) ORDER BY i.ordinal`;
  if(rows.length!==itemIds.length)throw blocked('The exact selected item limitation scope changed.');
  return new Map(rows.map(({itemId,...item})=>[itemId,{...marker,...item}]));
}

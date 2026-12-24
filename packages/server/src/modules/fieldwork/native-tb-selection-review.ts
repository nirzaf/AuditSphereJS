import { exactTbPower } from './native-tb-power.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { planningCapability } from '../../platform/authorization.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { completionWrite,denied,conflict,type CompletionActor as Actor,type CompletionTx as Tx,type CompletionAuthority as Context } from './completion-authority.js';
import { currentDifferencePlanning,differenceRead,digest,id,invalid,mapSql,requestLookup,revision,stale } from './native-audit-differences.js';

const request=z.strictObject({
  requestId:id, decision:z.enum(['REVIEWED','CHANGES_REQUIRED']),comment:z.string().trim().min(1).max(4000).nullable(),
  expectedRevision:revision,reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional(),
});
type Body=z.infer<typeof request>;
type Retained={decision:Body['decision'];comment:string|null;expectedRevision:string;actorSessionId:string;actorEpoch:string;reviewBasis:string;requestHash:string;
  receiptJson:Record<string,unknown>};
type Proof={reviewBasis:string;requestHash:string;[key:string]:unknown};

async function scopeOf(actor:Actor,selectionId:string){
  if(!actor.staff)throw denied();
  await requireStaffSession(db,actor);
  const [row]=await db.$queryRaw<{engagementId:string}[]>`
    SELECT x."engagementId" FROM "NativeTbScheduleEvent" x JOIN "Membership" m ON
      (m."firmId",m."clientId",m."engagementId",m."userId")=(x."firmId",x."clientId",x."engagementId",${actor.userId}::uuid) AND m.role IN ('REVIEWER','APPROVER')
    WHERE (x."firmId",x."selectionId",x.action)=(${actor.firmId}::uuid,${selectionId}::uuid,'SAMPLE')`;
  if(!row)throw denied();
  return row.engagementId;
}

async function reviewAuthority(tx:Tx,ctx:Context,actor:Actor){
  if(ctx.staffRole==='PREPARER')throw denied();
  const {firmId,clientId,engagementId}=ctx.scope;
  const at=new Date();
  const granted=await Promise.all([
    exactTbPower(tx,actor,ctx,'NATIVE_TB_SCHEDULE_REVIEW',at),
    planningCapability(tx,actor.userId,'FIELDWORK_WRITE',ctx.scope,at),
    planningCapability(tx,actor.userId,'REVIEW_RESOLVE',ctx.scope,at),
  ]);
  if(granted.some(v=>!v))throw denied();
  const [grade]=await tx.$queryRaw<{rank:number|null}[]>`SELECT (native_qualitative_risk_staff(
    ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid)->>'rank')::int AS rank`;
  if(!grade?.rank||grade.rank<3)throw denied();
}

async function retainedOwn(tx:Tx,ctx:Context,actor:Actor,selectionId:string,k:string){
  const {firmId,clientId,engagementId}=ctx.scope;
  const [r]=await tx.$queryRaw<Retained[]>`SELECT decision,comment,"expectedRevision"::text,"actorSessionId","actorEpoch"::text,"reviewBasis","requestHash","receiptJson"
    FROM "NativeTbSelectionReview" WHERE ("firmId","clientId","engagementId","actorUserId","requestId","selectionId")=
    (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${k}::uuid,${selectionId}::uuid)`;
  if(r&&(r.actorSessionId!==actor.sessionId||r.actorEpoch!==String(actor.generation)))throw denied();
  return r;
}
const ack=(receipt:Record<string,unknown>)=>({value:{
  selectionId:receipt['selectionId'], selectedCount:receipt['selectedCount'],
  selectedSignedTotal:receipt['selectedSignedTotal'], status:receipt['status'],
}});

export async function nativeTbSelectionReview(actor:Actor,selectionId:string,body:unknown,execute:boolean){
  const parsed=request.safeParse(body);
  if(!parsed.success)throw invalid();
  const v=parsed.data;
  if((v.decision==='CHANGES_REQUIRED'&&v.comment===null)||
    (execute?!v.reviewBasis||!v.expectedRequestHash||!v.reviewed:v.reviewed!==undefined||v.expectedRequestHash!==undefined))throw invalid();
  const g=await scopeOf(actor,selectionId);
  return mapSql(()=>completionWrite(actor,g,async(tx,ctx)=>{
    await reviewAuthority(tx,ctx,actor);
    if(execute){
      const old=await retainedOwn(tx,ctx,actor,selectionId,v.requestId);
      if(old){
        if(old.requestHash!==v.expectedRequestHash||old.reviewBasis!==v.reviewBasis||old.decision!==v.decision||old.comment!==v.comment||
          old.expectedRevision!==v.expectedRevision)throw conflict();
        return ack(old.receiptJson);
      }
    }
    if(!await currentDifferencePlanning(tx,ctx))throw stale();
    const {firmId,clientId,engagementId}=ctx.scope;
    const [row]=await tx.$queryRaw<{proof:Proof}[]>`SELECT native_tb_selection_review_preview(
      ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,
      ${v.requestId}::uuid,${selectionId}::uuid,${v.decision},${v.comment},${v.expectedRevision}::bigint) AS proof`;
    if(!row?.proof||v.reviewBasis&&v.reviewBasis!==row.proof.reviewBasis)throw stale();
    const {__proof:_private,...p}=row.proof;
    if(!execute)return {value:p};
    if(v.expectedRequestHash!==p.requestHash)throw stale();
    const [saved]=await tx.$queryRaw<{receiptJson:Record<string,unknown>}[]>`INSERT INTO "NativeTbSelectionReview"
      (id,"firmId","clientId","engagementId","selectionId","actorUserId","actorSessionId","actorEpoch","requestId",
       decision,comment,"expectedRevision",reviewed,"reviewBasis","requestHash")
      VALUES(${randomUUID()}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${selectionId}::uuid,${actor.userId}::uuid,
      ${actor.sessionId}::uuid,${actor.generation}::bigint,${v.requestId}::uuid,${v.decision},${v.comment},${v.expectedRevision}::bigint,
      true,${p.reviewBasis},${p.requestHash}) RETURNING "receiptJson"`;
    if(!saved)throw stale();
    return ack(saved.receiptJson);
  }));
}
export async function nativeTbSelectionReviewReceipt(actor:Actor,selectionId:string,k:string,query:unknown){
  const h=requestLookup(query);
  const g=await scopeOf(actor,selectionId);
  return differenceRead(actor,g,async(tx,ctx)=>{
    await reviewAuthority(tx,ctx,actor);
    const old=await retainedOwn(tx,ctx,actor,selectionId,k);
    if(!old)return {found:false,receipt:null};
    if(old.requestHash!==h)throw conflict();
    return {found:true,receipt:old.receiptJson};
  });
}

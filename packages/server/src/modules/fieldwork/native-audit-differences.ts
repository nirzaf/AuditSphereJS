import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { activeGrants, planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { completionRead,completionWrite,denied,blocked,conflict, type CompletionTx as Tx, type CompletionActor as Actor,
  type CompletionAuthority as Context } from './completion-authority.js';
import { supplementalPlanning } from './manual-result-planning.js';

export const id=z.uuid().toLowerCase().refine(v=>v!=='00000000-0000-0000-0000-000000000000');
export const digest=z.string().regex(/^[a-f0-9]{64}$/);
export const revision=z.string().regex(/^(0|[1-9][0-9]{0,8})$/);
const definitions={
  DECLARE:z.strictObject({accountArea:z.string().regex(/^[A-Z0-9][A-Z0-9 _-]{0,79}$/),differenceType:z.string().regex(/^[A-Z0-9][A-Z0-9 _-]{0,79}$/),
    description:z.string().trim().min(1).max(4000),amount:z.string().regex(/^-?(0|[1-9][0-9]{0,12})\.[0-9]{6}$/).refine(x=>! /^-?0\.000000$/.test(x)),
    currency:z.string().regex(/^[A-Z]{3}$/),qualitativeConcerns:z.string().trim().min(1).max(4000).nullish().transform(v=>v??null)}),
  EVALUATE:z.strictObject({differenceId:id,evaluation:z.string().trim().min(1).max(4000)}),
  RATIFY_MATERIALITY:z.strictObject({materialityAssessmentId:id,rationale:z.string().trim().min(1).max(4000)}),
};
export const stale=()=>new UiError(409,'revision.stale');
export const invalid=()=>new UiError(400,'request.invalid');
const envelope=z.strictObject({requestId:id,action:z.enum(['DECLARE','EVALUATE','RATIFY_MATERIALITY']),expectedRevision:revision,
  reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional(),fields:z.unknown()});
type Action=z.infer<typeof envelope>['action'];
export type AuthorityAction=Action|'AGGREGATE'|'REVIEW_AGGREGATE';
type Proof=Record<string,unknown>&{ requestHash:string;reviewBasis:string };
type Retained={ action:string; expectedRevision:string; fields:unknown;requestHash:string;reviewBasis:string;
  actorEpoch:string;actorSessionId:string;receiptJson:unknown };
const same=(a:unknown,b:unknown)=>isDeepStrictEqual(a,b);
export const exactQuery=(query:unknown)=>{if(!z.strictObject({}).safeParse(query).success)throw invalid();};
export const requestLookup=(query:unknown)=>{
  const q=z.strictObject({requestHash:digest}).safeParse(query);
  if(!q.success)throw invalid();
  return q.data.requestHash;
};
function parse(body:unknown,execute:boolean){
  const v=envelope.safeParse(body);
  if(!v.success || (execute ? !v.data.reviewed||!v.data.reviewBasis||!v.data.expectedRequestHash
    : v.data.reviewed!==undefined||v.data.expectedRequestHash!==undefined)) throw invalid();
  const fields=definitions[v.data.action].safeParse(v.data.fields);
  if(!fields.success)throw invalid();
  return {...v.data,fields:fields.data};
}
export async function mapSql<T>(run:()=>Promise<T>){
  try{return await run();}catch(error){
    if(error instanceof UiError)throw error;
    const e=error as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
    const code=e?.meta?.driverAdapterError?.cause?.originalCode??e?.meta?.code??e?.code;
    if(code==='42501')throw denied();
    if(code==='23514')throw blocked();
    if(code==='40001'||code==='P2034')throw stale();
    if(code==='22023')throw invalid();
    if(code==='23505'||code==='P2002')throw conflict();
    throw error;
  }
}
export function publicDifferenceProof(p:Proof){
  const { __proof: _private, __activationId: _activation, __snapshot: _snapshot, ...view }=p;
  return view;
}
export async function canDifference(tx:Tx,actor:Actor,ctx:Context,action:AuthorityAction){
  const {scope,staffRole}=ctx;
  const maker=action==='DECLARE'||action==='AGGREGATE', partner=action==='RATIFY_MATERIALITY';
  if(staffRole!==(maker?'PREPARER':'APPROVER'))return false;
  const at=new Date();
  const base=await Promise.all([
    planningCapability(tx,actor.userId,'FIELDWORK_WRITE',scope,at),
    planningCapability(tx,actor.userId,maker?'NATIVE_DIFFERENCE_PREPARE':partner?'NATIVE_DIFFERENCE_PARTNER':'NATIVE_DIFFERENCE_REVIEW',scope,at),
    maker?Promise.resolve(true):planningCapability(tx,actor.userId,'REVIEW_RESOLVE',scope,at),
    partner?planningCapability(tx,actor.userId,'MATERIALITY_APPROVE',scope,at):Promise.resolve(true),
  ]);
  if(base.some(x=>!x))return false;
  if(!partner)return true;
  const [row]=await tx.$queryRaw<{grade:unknown}[]>`SELECT native_qualitative_risk_staff(
    ${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.engagementId}::uuid,${actor.userId}::uuid)->>'grade' AS grade`;
  return row?.grade==='ENGAGEMENT_PARTNER';
}
export async function currentDifferencePlanning(tx:Tx,ctx:Context){
  if(ctx.obstacle)return null;
  return supplementalPlanning(tx,ctx);
}
async function preview(tx:Tx,actor:Actor,ctx:Context,v:ReturnType<typeof parse>){
  if(!await canDifference(tx,actor,ctx,v.action))throw denied();
  if(!await currentDifferencePlanning(tx,ctx))throw blocked('Current independently approved accounting planning is required.');
  const {firmId,clientId,engagementId}=ctx.scope;
  const [row]=await tx.$queryRaw<{proof:Proof}[]>`SELECT native_difference_preview(
    ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,
    ${v.requestId}::uuid,${v.action},${v.expectedRevision}::bigint,${JSON.stringify(v.fields)}::jsonb) AS proof`;
  if(!row?.proof)throw stale();
  if(v.reviewBasis&&v.reviewBasis!==row.proof.reviewBasis)throw stale();
  return row.proof;
}
async function own(tx:Tx,actor:Actor,ctx:Context,requestId:string){
  const {firmId,clientId,engagementId}=ctx.scope;
  const [row]=await tx.$queryRaw<Retained[]>`SELECT action,"expectedRevision"::text,fields,"requestHash","reviewBasis","actorEpoch"::text,
    "actorSessionId","receiptJson" FROM "NativeAuditDifferenceEvent"
    WHERE ("firmId","clientId","engagementId","actorUserId","requestId")=
      (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${requestId}::uuid)`;
  if(!row)return null;
  if(row.actorEpoch!==String(actor.generation)||row.actorSessionId!==actor.sessionId)throw denied();
  return row;
}
export async function nativeDifferenceCommand(actor:Actor,engagementId:string,body:unknown,execute:boolean){
  const v=parse(body,execute);
  return mapSql(()=>completionWrite(actor,engagementId,async (tx,ctx)=>{
    if(!await canDifference(tx,actor,ctx,v.action))throw denied();
    if(execute){
      const retained=await own(tx,actor,ctx,v.requestId);
      if(retained){
        if(retained.action!==v.action||retained.expectedRevision!==v.expectedRevision||!same(retained.fields,v.fields)
          ||retained.reviewBasis!==v.reviewBasis||retained.requestHash!==v.expectedRequestHash)throw conflict();
        return {value:retained.receiptJson};
      }
    }
    const p=await preview(tx,actor,ctx,v);
    if(!execute)return {value:publicDifferenceProof(p)};
    if(p.requestHash!==v.expectedRequestHash)throw stale();
    const {firmId,clientId,engagementId}=ctx.scope;
    const [held]=await tx.$queryRaw<{receiptJson:unknown}[]>`
      INSERT INTO "NativeAuditDifferenceEvent"(id,"firmId","clientId","engagementId","actorUserId","actorSessionId","actorEpoch","requestId",
      action,"expectedRevision",fields,reviewed,"reviewBasis","requestHash")
      VALUES(${randomUUID()}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
      ${actor.generation}::bigint,${v.requestId}::uuid,${v.action},${v.expectedRevision}::bigint,${JSON.stringify(v.fields)}::jsonb,
      true,${p.reviewBasis},${p.requestHash}) RETURNING "receiptJson"`;
    if(!held)throw stale();
    return {value:held.receiptJson};
  }));
}
export async function differenceRead<T>(actor:Actor,g:string,read:(tx:Tx,ctx:Context)=>Promise<T>){
  const first=await completionRead(actor,g,read),next=await completionRead(actor,g,read);
  if(!same(first,next))throw stale();
  return next;
}
export async function nativeDifferenceReceipt(actor:Actor,engagementId:string,requestId:string,query:unknown){
  const hash=requestLookup(query);
  return differenceRead(actor,engagementId,async (tx,ctx)=>{
    const caps=await Promise.all((['DECLARE','EVALUATE','RATIFY_MATERIALITY'] as const).map(a=>canDifference(tx,actor,ctx,a)));
    if(!caps.some(Boolean))throw denied();
    const row=await own(tx,actor,ctx,requestId);
    if(!row)return {found:false,receipt:null};
    if(!await canDifference(tx,actor,ctx,row.action as Action))throw denied();
    if(hash!==row.requestHash)throw conflict();
    return {found:true,receipt:row.receiptJson};
  });
}
export async function nativeDifferenceList(actor:Actor,engagementId:string,query:unknown){
  exactQuery(query);
  return differenceRead(actor,engagementId,async (tx,ctx)=>{
    const [declare,review,partner]=await Promise.all((['DECLARE','EVALUATE','RATIFY_MATERIALITY'] as const).map(a=>canDifference(tx,actor,ctx,a)));
    if(!declare&&!review&&!partner)throw denied();
    const p=await currentDifferencePlanning(tx,ctx);
    const {firmId,clientId}=ctx.scope;
    const [current]=p?await tx.$queryRaw<{h:string;ratificationId:string|null;partnerDeclared:boolean;authorId:string|null}[]>`
      SELECT q.h,q.p->>'materialityAuthorId' AS "authorId", (SELECT d.id FROM "NativeAuditDifferenceEvent" d WHERE
        (d."firmId",d."clientId",d."engagementId",d.action,d."planningHash")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,'RATIFY_MATERIALITY',q.h)) AS "ratificationId",
      EXISTS (SELECT 1 FROM "NativeAuditDifferenceEvent" d WHERE
        (d."firmId",d."clientId",d."engagementId",d.action,d."actorUserId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,'DECLARE',${actor.userId}::uuid)) AS "partnerDeclared"
      FROM (SELECT p,native_manual_procedure_hash(p) AS h FROM (SELECT native_difference_planning(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid) AS p) s) q`:[];
    const rows=await tx.$queryRaw<{id:string;fields:Record<string,unknown>;evaluation:string|null;revision:string;status:string;canEvaluate:boolean}[]>`
      SELECT d.id,d.fields,e.fields->>'evaluation' AS evaluation,coalesce(e.revision,d.revision)::text AS revision,
        CASE WHEN e.id IS NULL THEN 'RECORDED' ELSE 'EVALUATED' END AS status,
        (${review} AND e.id IS NULL AND d."actorUserId"<>${actor.userId}::uuid AND d."planningHash"=coalesce(${current?.h??null},'')) AS "canEvaluate"
      FROM "NativeAuditDifferenceEvent" d
      LEFT JOIN "NativeAuditDifferenceEvent" e ON (e."firmId",e."clientId",e."engagementId",e."differenceId",e.action)=
        (d."firmId",d."clientId",d."engagementId",d.id,'EVALUATE')
      WHERE (d."firmId",d."clientId",d."engagementId",d.action)=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,'DECLARE')
      ORDER BY d."createdAt" DESC,d.id DESC LIMIT 501`;
    if(rows.length>500)throw blocked('The difference register exceeds the supported limit.');
    return {nativeUncorrectedOnly:true,nativeAggregateAvailable:declare||review,engagementId,currency:ctx.currency,canDeclare:!!p&&!!current&&declare&&rows.length<500,
      planning:p&&current?{materialityAssessmentId:p.assessmentId,ratificationId:current.ratificationId,
        canRatify:partner&&!current.ratificationId&&!current.partnerDeclared&&p.materialityApproverId!==actor.userId&&current.authorId!==actor.userId}:null,
      items:rows.map(({fields,...r})=>({...r,...fields}))};
  });
}
export async function accountingNativeDifferences(actor:Actor,query:unknown){
  exactQuery(query);
  const read=()=>db.$transaction(async tx=>{
    if(!actor.staff)throw denied();
    await requireStaffSession(tx,actor);
    const at=new Date();
    const candidates=await activeGrants(tx,actor.userId,'NATIVE_DIFFERENCE_REVIEW',at);
    if(!candidates.some(g=>g.firmId===actor.firmId))throw denied();
    const seats=await tx.membership.findMany({where:{firmId:actor.firmId,userId:actor.userId,role:'APPROVER',user:{active:true,role:'APPROVER'}},
      select:{clientId:true,engagementId:true},take:501});
    if(seats.length>500)throw blocked('The accounting review scope exceeds the supported limit.');
    const scopes:string[]=[];
    for(const s of seats){
      const scope={firmId:actor.firmId,...s};
      if(await planningCapability(tx,actor.userId,'NATIVE_DIFFERENCE_REVIEW',scope,at)&&
        await planningCapability(tx,actor.userId,'ENGAGEMENT_READ',scope,at)&&
        await planningCapability(tx,actor.userId,'REVIEW_RESOLVE',scope,at)&&
        await planningCapability(tx,actor.userId,'FIELDWORK_WRITE',scope,at))scopes.push(s.engagementId);
    }
    if(!scopes.length)throw denied();
    const results=await tx.$queryRaw<unknown[]>`SELECT d.id,d.fields->>'accountArea' AS "accountArea",d.fields->>'differenceType' AS "differenceType",
      coalesce(c."legalName",c.name) AS "clientName",g.name AS "engagementName",d.fields->>'amount' AS amount,d.fields->>'currency' AS currency,
      CASE WHEN r.id IS NULL THEN 'OPEN' ELSE 'EVALUATED' END AS status,
      NULL::text AS "correctionState",NULL::uuid AS "proposedJournalId",true AS "nativeUncorrectedOnly"
      FROM "NativeAuditDifferenceEvent" d
      JOIN "Client" c ON (c."firmId",c.id)=(d."firmId",d."clientId")
      JOIN "Engagement" g ON (g."firmId",g."clientId",g.id)=(d."firmId",d."clientId",d."engagementId")
      LEFT JOIN "NativeAuditDifferenceEvent" r ON (r."firmId",r."clientId",r."engagementId",r."differenceId",r.action)=
       (d."firmId",d."clientId",d."engagementId",d.id,'EVALUATE')
      WHERE d."firmId"=${actor.firmId}::uuid AND d."engagementId"=ANY(${scopes}::uuid[]) AND d.action='DECLARE'
      ORDER BY d."createdAt" DESC,d.id DESC LIMIT 1001`;
    if(results.length>1000)throw blocked('The accounting difference register exceeds the supported limit.');
    return results;
  },{isolationLevel:'RepeatableRead',timeout:15000});
  const first=await read();const second=await read();
  if(!same(first,second))throw stale();
  return second;
}

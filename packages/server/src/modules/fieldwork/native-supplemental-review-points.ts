import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { NativeSupplementalReviewPoint, NativeSupplementalReviewPointEvent } from '../../generated/prisma/client.js';
import { blocked, conflict, denied, stale, type CompletionActor as Actor, type CompletionAuthority as Context,
  type CompletionTx as Tx } from './completion-authority.js';
import { digest, identifier, invalid, manualCommand, narrative, parse } from './manual-audit-access.js';
import { supplementalPlanning } from './manual-result-planning.js';

const powers={prepare:'NATIVE_MANUAL_RESULT_SUBMIT',review:'NATIVE_MANUAL_RESULT_REVIEW'} as const;
const positive=z.string().regex(/^[1-9]\d{0,18}$/).refine(v=>BigInt(v)<=9223372036854775807n);
const action=z.enum(['CLEAR','REOPEN']);
const raiseFields=z.strictObject({significant:z.boolean(),comment:narrative(4000)});
const cmdFields=z.strictObject({action});
const assent={requestId:identifier,reviewBasis:digest.nullish(),expectedRequestHash:digest.nullish(),reviewed:z.boolean()};
const raiseInput=z.strictObject({...assent,expectedTargetRevision:positive,fields:raiseFields});
const commandInput=z.strictObject({...assent,reviewBasis:digest,expectedDispositionRevision:positive,fields:cmdFields});
const directInput=z.strictObject({requestId:identifier,reviewBasis:digest,expectedRequestHash:digest,reviewed:z.literal(true),
  expectedDispositionRevision:positive,cleared:z.boolean()});
const snapshot=z.object({reviewPointId:identifier,clientId:identifier,engagementId:identifier,dispositionRevision:positive,
  targetKind:z.literal('workpaper'),targetId:identifier,targetRevision:z.literal('1'),raisedByUserId:identifier,raisedAt:z.iso.datetime(),
  significant:z.boolean(),cleared:z.boolean(),comment:narrative(4000),status:z.enum(['CLEARED','BLOCKING','OPEN'])});
const state=z.object({nativeSupplementalReviewPointsOnly:z.literal(true),reviewPoint:snapshot,reviewBasis:digest,
  canChangeDisposition:z.boolean(),blockers:z.array(z.string())});
const raisePreview=z.object({requestId:identifier,requestHash:digest,reviewBasis:digest,workpaperId:identifier,targetRevision:z.literal('1'),
  fields:raiseFields,canProceed:z.literal(true),blockers:z.tuple([])});
const actionPreview=z.object({requestId:identifier,requestHash:digest,expectedDispositionRevision:positive,reviewBasis:digest,
  canonicalInput:cmdFields,before:snapshot,nextDispositionRevision:positive,cleared:z.boolean(),canProceed:z.boolean(),
  blockers:z.array(z.string()),summary:z.string()});
const scopedProof=z.object({workpaperId:identifier,targetRevision:z.literal('1'),planningBasis:z.record(z.string(),z.unknown())});
const requestLookup=z.strictObject({requestHash:digest});
const empty=z.strictObject({});

async function owner(actor:Actor,id:string,workpaper:boolean){
  if(!actor.staff) throw denied();
  const where={id,firmId:actor.firmId};
  const projection={engagementId:true,clientId:true} as const;
  const row=await (workpaper?db.nativeSupplementalWorkpaper.findFirst({where,select:projection})
    :db.nativeSupplementalReviewPoint.findFirst({where,select:projection}));
  if(!row)throw denied();
  return row;
}
async function run<T>(actor:Actor,id:string,isWorkpaper:boolean,fn:(tx:Tx,ctx:Context)=>Promise<T>){
  const row=await owner(actor,id,isWorkpaper);
  return manualCommand(actor,row.engagementId,powers,true,async(tx,ctx)=>{
    if(ctx.scope.clientId!==row.clientId)throw denied();
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    await tx.$queryRaw`SELECT native_supplemental_point_authority(${f}::uuid,${c}::uuid,${g}::uuid,
      ${actor.userId}::uuid,${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint)`;
    return fn(tx,ctx);
  });
}
async function workpaperProof(tx:Tx,ctx:Context,actor:Actor,id:string){
  const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
  const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_supplemental_point_workpaper(
    ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${id}::uuid) AS proof`;
  const proof=scopedProof.parse(row?.proof),basis=await supplementalPlanning(tx,ctx);
  if(!basis)throw blocked();
  if(proof.workpaperId!==id||!isDeepStrictEqual(proof.planningBasis,basis))throw stale();
  return basis;
}
async function current(tx:Tx,ctx:Context,actor:Actor,id:string){
  const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
  const [row]=await tx.$queryRaw<{data:unknown}[]>`SELECT native_supplemental_point_state(
    ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint,${id}::uuid) AS data`;
  const data=state.parse(row?.data);
  if(data.reviewPoint.reviewPointId!==id||data.reviewPoint.clientId!==c||data.reviewPoint.engagementId!==g)throw stale();
  return data;
}
async function prior(tx:Tx,actor:Actor,ctx:Context,q:string){
  const where={firmId:ctx.scope.firmId,actorUserId:actor.userId,requestId:q};
  const raise=await tx.nativeSupplementalReviewPoint.findFirst({where});
  const event=await tx.nativeSupplementalReviewPointEvent.findFirst({where});
  const stored=raise??event;
  if(stored){
    if(stored.clientId!==ctx.scope.clientId||stored.engagementId!==ctx.scope.engagementId)throw conflict();
    if(stored.actorEpoch.toString()!==actor.generation||stored.actorSessionId!==actor.sessionId)throw stale();
  }
  return {raise,event};
}
function raised(r:NativeSupplementalReviewPoint) {
  return {requestId:r.requestId,requestHash:r.requestHash,reviewPoint:snapshot.parse(r.originSnapshot)};
}
function disposition(r:NativeSupplementalReviewPointEvent){
  const preview=actionPreview.parse(r.preview),after=snapshot.parse(r.afterSnapshot),createdAt=r.createdAt.toISOString();
  const actorEpoch=r.actorEpoch.toString(),verb=action.parse(r.action);
  return {id:r.id,reviewPointId:r.reviewPointId,actorId:r.actorUserId,actorEpoch,requestId:r.requestId,requestHash:r.requestHash,
    reviewBasis:r.reviewBasis,action:verb,createdAt,preview,dispositionEvent:{id:r.amendmentId,actorId:r.actorUserId,
      actorEpoch,action:verb,createdAt,before:preview.before,after}};
}

export function nativeSupplementalPoints(actor:Actor,rawId:string,query:unknown){
  const id=parse(identifier,rawId);parse(empty,query);
  return run(actor,id,true,async(tx,ctx)=>{
    await workpaperProof(tx,ctx,actor,id);
    const rows=await tx.nativeSupplementalReviewPoint.findMany({where:{...ctx.scope,workpaperId:id},
      orderBy:[{createdAt:'desc'},{id:'asc'}],take:51});
    if(rows.length>50)throw blocked();
    const items=[];
    for (const row of rows) items.push((await current(tx,ctx,actor,row.id)).reviewPoint);
    return {nativeSupplementalReviewPointsOnly:true,workpaperId:id,engagementId:ctx.scope.engagementId,targetRevision:'1',canRaise:rows.length<50,items};
  });
}
export function nativeSupplementalPointRaise(actor:Actor,rawId:string,body:unknown,execute:boolean){
  const id=parse(identifier,rawId),b=parse(raiseInput,body);
  if(b.reviewed!==execute||(execute?!b.reviewBasis||!b.expectedRequestHash:!!b.reviewBasis||!!b.expectedRequestHash))throw invalid();
  return run(actor,id,true,async(tx,ctx)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    if(execute){
      const {raise,event}=await prior(tx,actor,ctx,b.requestId);
      if(event)throw conflict();
      if(raise){
        if(raise.workpaperId!==id||raise.targetRevision.toString()!==b.expectedTargetRevision||raise.significant!==b.fields.significant||
          raise.comment!==b.fields.comment||raise.reviewBasis!==b.reviewBasis||raise.requestHash!==b.expectedRequestHash)throw conflict();
        return {value:raised(raise)};
      }
    }
    const planning=await workpaperProof(tx,ctx,actor,id);
    const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_supplemental_point_raise_preview(
      ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint,
      ${id}::uuid,${b.requestId}::uuid,${BigInt(b.expectedTargetRevision)}::bigint,${b.fields.significant}::boolean,${b.fields.comment}::text) AS proof`;
    const value=raisePreview.parse(row?.proof);
    const {__proof}=z.object({__proof:scopedProof}).parse(row?.proof);
    if(value.workpaperId!==id||value.requestId!==b.requestId||!isDeepStrictEqual(__proof.planningBasis,planning))throw stale();
    if(!execute)return {value:{...value,engagementId:g}};
    if(b.reviewBasis!==value.reviewBasis||b.expectedRequestHash!==value.requestHash)throw stale();
    const [stored]=await tx.$queryRaw<NativeSupplementalReviewPoint[]>`INSERT INTO "NativeSupplementalReviewPoint"
      (id,"firmId","clientId","engagementId","workpaperId","targetRevision","actorUserId","actorSessionId","actorEpoch","requestId",
      significant,comment,reviewed,"reviewBasis","requestHash")
      VALUES (${randomUUID()}::uuid,${f}::uuid,${c}::uuid,${g}::uuid,${id}::uuid,1,${actor.userId}::uuid,${actor.sessionId}::uuid,
      ${BigInt(actor.generation)}::bigint,${b.requestId}::uuid,${b.fields.significant},${b.fields.comment},true,${value.reviewBasis},${value.requestHash})
      RETURNING *`;
    if(!stored||!isDeepStrictEqual(planning,await supplementalPlanning(tx,ctx)))throw stale();
    return {value:raised(stored)};
  });
}
export function nativeSupplementalPointRaiseReceipt(actor:Actor,rawId:string,rawRequest:string,query:unknown){
  const id=parse(identifier,rawId),q=parse(identifier,rawRequest),{requestHash}=parse(requestLookup,query);
  return run(actor,id,true,async(tx,ctx)=>{
    const {raise,event}=await prior(tx,actor,ctx,q);
    if(event)throw conflict();
    if(!raise)return {found:false,receipt:null};
    if(raise.workpaperId!==id||raise.requestHash!==requestHash)throw conflict();
    return {found:true,receipt:raised(raise)};
  });
}
export function nativeSupplementalPointState(actor:Actor,rawId:string,query:unknown,detail:boolean){
  const id=parse(identifier,rawId);parse(empty,query);
  return run(actor,id,false,async(tx,ctx)=>{
    const value=await current(tx,ctx,actor,id);
    if(!detail)return value;
    const {reviewPointId,clientId:_clientId,...record}=value.reviewPoint;
    return {nativeSupplementalReviewPointsOnly:true,id:reviewPointId,...record,canChangeDisposition:value.canChangeDisposition};
  });
}
export function nativeSupplementalPointAction(actor:Actor,rawId:string,body:unknown,execute:boolean,direct=false){
  const id=parse(identifier,rawId);
  const normalized=(()=>{
    if(!direct)return body;
    const {cleared,...value}=parse(directInput,body);
    return {...value,fields:{action:cleared?'CLEAR':'REOPEN'}};
  })();
  const b=parse(commandInput,normalized);
  if(b.reviewed!==execute||(execute?!b.expectedRequestHash:!!b.expectedRequestHash))throw invalid();
  return run(actor,id,false,async(tx,ctx)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    if(execute){
      const {raise,event}=await prior(tx,actor,ctx,b.requestId);
      if(raise)throw conflict();
      if(event){
        if(event.reviewPointId!==id||event.action!==b.fields.action||event.reviewBasis!==b.reviewBasis||
          event.requestHash!==b.expectedRequestHash||event.expectedDispositionRevision.toString()!==b.expectedDispositionRevision)throw conflict();
        return {value:direct?true:disposition(event)};
      }
    }
    const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_supplemental_point_disposition_preview(
      ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint,
      ${id}::uuid,${b.requestId}::uuid,${BigInt(b.expectedDispositionRevision)}::bigint,${b.reviewBasis}::text,${b.fields.action}::text) AS proof`;
    const proof=actionPreview.parse(row?.proof);
    if(proof.before.reviewPointId!==id||proof.requestId!==b.requestId||proof.canonicalInput.action!==b.fields.action)throw stale();
    if(!execute)return {value:proof};
    if(b.expectedRequestHash!==proof.requestHash||proof.reviewBasis!==b.reviewBasis)throw stale();
    const [saved]=await tx.$queryRaw<NativeSupplementalReviewPointEvent[]>`INSERT INTO "NativeSupplementalReviewPointEvent"
      (id,"firmId","clientId","engagementId","reviewPointId","actorUserId","actorSessionId","actorEpoch","requestId",
      "expectedDispositionRevision",action,reviewed,"reviewBasis","requestHash")
      VALUES (${randomUUID()}::uuid,${f}::uuid,${c}::uuid,${g}::uuid,${id}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
      ${BigInt(actor.generation)}::bigint,${b.requestId}::uuid,${BigInt(b.expectedDispositionRevision)}::bigint,${b.fields.action},true,
      ${proof.reviewBasis},${proof.requestHash}) RETURNING *`;
    if(!saved)throw stale();
    return {value:direct?true:disposition(saved)};
  });
}
export function nativeSupplementalPointDispositionReceipt(actor:Actor,rawId:string,rawRequest:string,query:unknown){
  const id=parse(identifier,rawId),q=parse(identifier,rawRequest),{requestHash}=parse(requestLookup,query);
  return run(actor,id,false,async(tx,ctx)=>{
    const {raise,event}=await prior(tx,actor,ctx,q);
    if(raise)throw conflict();
    if(!event)return {found:false,receipt:null};
    if(event.reviewPointId!==id||event.requestHash!==requestHash)throw conflict();
    return {found:true,receipt:disposition(event)};
  });
}

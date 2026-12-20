import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { normalizedRequestHash } from '../../platform/idempotency.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionAuthority, completionWrite, conflict, denied, type CompletionActor as Actor,
  type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';
import { digest, identifier, invalid, narrative, parse } from './manual-audit-access.js';

const actions=z.enum(['CREATE','BAND','OWNER','PARTNER_REVIEW']);
type Action=z.infer<typeof actions>;
const revision=z.enum(['0','1','2','3']);
const singleLine=(size:number)=>narrative(size).refine(s=>!/[\r\n\t]/.test(s));
const score=z.number().int().min(1).max(3);
const fields={
  CREATE:{area:singleLine(200),assertion:singleLine(100),description:narrative(4000),drivers:narrative(4000),
    significance:z.enum(['NORMAL','SIGNIFICANT']),response:narrative(4000)},
  BAND:{likelihood:score,magnitude:score,fraud:z.boolean(),rationale:narrative(4000),criticalEstimate:z.boolean()},
  OWNER:{ownerUserId:identifier},
  PARTNER_REVIEW:{note:narrative(4000)},
};
const envelope={requestId:identifier,expectedRevision:revision};
const previewInput=z.strictObject({...envelope,action:actions,riskId:identifier.nullable(),fields:z.unknown()});
const grade=z.object({userId:identifier,gradeAssignmentId:identifier,
  grade:z.enum(['ENGAGEMENT_PARTNER','AUDIT_MANAGER','AUDIT_SUPERVISOR','AUDIT_SENIOR','AUDIT_ASSOCIATE','AUDIT_JUNIOR']),
  rank:z.number().int().min(1).max(4)});
const assessment=z.object({...fields.BAND,id:identifier,band:z.enum(['GREEN','AMBER','RED']),assessedByUserId:identifier});
const facts=z.object({riskId:identifier,revision:z.enum(['1','2','3','4']),origin:z.object(fields.CREATE),
  assessment:assessment.nullable(),clearance:z.object({id:identifier,assessmentId:identifier,partnerUserId:identifier,note:narrative(4000)}).nullable(),
  owner:grade.omit({userId:true}).extend({id:identifier,assessmentId:identifier,ownerUserId:identifier}).nullable()});
const preview=z.object({...envelope,action:actions,riskId:identifier.nullable(),reviewBasis:digest,requestHash:digest,
  fields:z.unknown(),before:z.unknown(),canProceed:z.literal(true),resultFacts:z.unknown()});
const stale=()=>new UiError(409,'revision.stale');
const marker={nativeQualitativeRisk:true} as const;
const maxRegisterSize=100;

async function staffGrade(tx:Tx,scope:Scope,userId:string) {
  const {firmId:f,clientId:c,engagementId:g}=scope;
  const [row]=await tx.$queryRaw<{rank:unknown}[]> `SELECT native_qualitative_risk_staff(
    ${f}::uuid,${c}::uuid,${g}::uuid,${userId}::uuid) AS rank`;
  return grade.nullable().parse(row?.rank);
}

async function access(tx:Tx,actor:Actor,ctx:Context) {
  if (!ctx.prepare || !['REVIEWER','APPROVER'].includes(ctx.staffRole)) throw denied();
  const grants=(permissions:Parameters<typeof planningCapability>[2][])=>Promise.all(permissions.map(
    permission=>planningCapability(tx,actor.userId,permission,ctx.scope))).then(checks=>checks.every(Boolean));
  const [prepare,review,rank]=await Promise.all([
    grants(['RISK_MANAGE','NATIVE_QUALITATIVE_RISK_PREPARE']),
    ctx.review && ctx.staffRole==='APPROVER' && grants(['RISK_PARTNER_CLEAR','NATIVE_QUALITATIVE_RISK_APPROVE']),
    staffGrade(tx,ctx.scope,actor.userId),
  ]);
  const clear=Boolean(review && rank?.grade==='ENGAGEMENT_PARTNER');
  if (!prepare && !clear) throw denied();
  if (ctx.obstacle || !['PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION'].includes(ctx.stage)) throw blocked();
  return {prepare,clear,assign:prepare && (rank?.rank??0)>=3};
}

export async function qualitativeRiskAvailable(tx:Tx,actor:Actor,scope:Scope) {
  try {
    const ctx=await completionAuthority(tx,actor,scope.engagementId);
    if (ctx.scope.firmId!==scope.firmId || ctx.scope.clientId!==scope.clientId) return false;
    await access(tx,actor,ctx);
    return true;
  } catch(error) {
    if (error instanceof UiError && [403,409].includes(error.getStatus())) return false;
    throw error;
  }
}

function translate(error:unknown):never {
  if (error instanceof UiError) {
    if (error.getStatus()===409 && (error.getResponse() as {code?:string}).code==='generation.stale') throw stale();
    throw error;
  }
  const e=error as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
  switch(e?.meta?.driverAdapterError?.cause?.originalCode ?? e?.meta?.code ?? e?.code) {
    case '42501': throw denied();
    case '40001': case 'P2034': throw stale();
    case '23514': throw blocked();
    case '22023': throw invalid();
    case '23505': case 'P2002': throw conflict();
    default: throw error;
  }
}
type Access=Awaited<ReturnType<typeof access>>;
const allowed=(a:Action,p:Access)=>a==='OWNER'?p.assign:a==='PARTNER_REVIEW'?p.clear:p.prepare;
async function locked<T>(actor:Actor,key:string,op:(tx:Tx,ctx:Context,p:Access)=>Promise<T>) {
  try {
    return await completionWrite(actor,key,async(tx,ctx)=>{
      const p=await access(tx,actor,ctx);
      const result=await op(tx,ctx,p);
      if (!isDeepStrictEqual(p,await access(tx,actor,ctx))) throw stale();
      return result;
    });
  } catch(e) { return translate(e); }
}
function scopeArgs(ctx:Context,actor:Actor) {
  const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
  return {f,c,g,u:actor.userId,s:actor.sessionId,e:BigInt(actor.generation)};
}
const currentPins=(ctx:Context)=>({activationId:ctx.activationId,engagementVersion:ctx.engagementVersion,inputGeneration:ctx.inputGeneration});

// Risk events are immutable and unique by scope, risk and revision. Preserve
// their history across lifecycle version changes without exposing narratives.
export async function qualitativeRiskPlanDigest(tx: Tx, scope: Scope) {
  const risks = await tx.nativeQualitativeRiskEvent.groupBy({
    by: ['riskId'], where: scope, orderBy: { riskId: 'asc' }, _max: { revision: true },
  });
  if (!risks.length) return null;
  return normalizedRequestHash(['qualitative-risk.v1', risks.map(row => [row.riskId, String(row._max.revision)])]);
}

export function qualitativeRiskList(actor:Actor,key:string,query:unknown) {
  const engagementId=parse(identifier,key);
  parse(z.strictObject({}),query);
  return locked(actor,engagementId,async(tx,ctx,p)=>{
    const {f,c,g}=scopeArgs(ctx,actor);
    const pins=currentPins(ctx);
    const saved=await tx.$queryRaw<{result:unknown}[]>`SELECT result FROM (
      SELECT DISTINCT ON ("riskId") "riskId",result,"createdAt" FROM "NativeQualitativeRiskEvent"
      WHERE ("firmId","clientId","engagementId","activationId","engagementVersion","inputGeneration")=
        (${f}::uuid,${c}::uuid,${g}::uuid,${pins.activationId}::uuid,${pins.engagementVersion}::int,${pins.inputGeneration}::bigint)
      ORDER BY "riskId",revision DESC
    ) current_risk ORDER BY "createdAt" DESC,"riskId" LIMIT 101`;
    if (saved.length>maxRegisterSize) throw blocked();
    const items=saved.map(({result})=>{
      const row=facts.parse(result);
      return {...row,canAssess:p.prepare && !row.assessment,
        canAssign:p.assign && !!row.assessment && !row.owner && (row.assessment.band!=='RED' || !!row.clearance),
        canClear:p.clear && row.assessment?.band==='RED' && !row.clearance && row.assessment.assessedByUserId!==actor.userId};
    });
    const roster=await tx.$queryRaw<{displayName:string;staff:unknown}[]>`
      SELECT names."displayName",names.staff FROM (
        SELECT u."displayName",u.id,native_qualitative_risk_staff(${f}::uuid,${c}::uuid,${g}::uuid,u.id) AS staff
        FROM "Membership" m JOIN "User" u ON m."userId"=u.id
        WHERE (m."firmId",m."clientId",m."engagementId")=(${f}::uuid,${c}::uuid,${g}::uuid)
          AND u.active AND m.role=u.role
      ) names WHERE names.staff IS NOT NULL
      ORDER BY names."displayName",names.id LIMIT 501`;
    if (roster.length>500) throw blocked();
    const owners=roster.map(({displayName,staff})=>{
      const {userId,grade:level,rank}=grade.parse(staff);
      return {userId,grade:level,rank,displayName:displayName?.trim().slice(0,300)||'Staff member'};
    });
    return {...marker,engagementId,canCreate:p.prepare&&items.length<maxRegisterSize,items,owners};
  });
}

async function proofFor(tx:Tx,ctx:Context,actor:Actor,input:{requestId:string;riskId:string|null;action:Action;expectedRevision:string;fields:unknown}) {
  const {f,c,g,u,s,e}=scopeArgs(ctx,actor);
  if (input.action==='CREATE' &&
      await tx.nativeQualitativeRiskEvent.count({where:{...ctx.scope,...currentPins(ctx),action:'CREATE'}})>=maxRegisterSize) throw blocked();
  const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_qualitative_risk_preview(
    ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,
    ${input.requestId}::uuid,${input.riskId}::uuid,${BigInt(input.expectedRevision)}::bigint,${input.action}::text,
    ${JSON.stringify(input.fields)}::jsonb) AS proof`;
  return {...preview.parse(row?.proof),...marker,engagementId:g};
}

export function qualitativeRiskPreview(actor:Actor,key:string,body:unknown) {
  const id=parse(identifier,key), input=parse(previewInput,body);
  const data=parse(z.strictObject(fields[input.action]),input.fields);
  return locked(actor,id,async(tx,ctx,p)=>{
    if (!allowed(input.action,p)) throw denied();
    if (await tx.nativeQualitativeRiskEvent.findFirst({where:{...ctx.scope,actorUserId:actor.userId,requestId:input.requestId},
      select:{id:true}})) throw conflict();
    return proofFor(tx,ctx,actor,{...input,fields:data});
  });
}

export function qualitativeRiskReceipt(actor:Actor,key:string,request:string,query:unknown) {
  const engagementId=parse(identifier,key),requestId=parse(identifier,request);
  const {requestHash}=parse(z.strictObject({requestHash:digest}),query);
  return locked(actor,engagementId,async(tx,ctx,p)=>{
    const previous=await tx.nativeQualitativeRiskEvent.findFirst({where:{...ctx.scope,actorUserId:actor.userId,requestId}});
    if (!previous || !allowed(actions.parse(previous.action),p) || previous.actorSessionId!==actor.sessionId ||
        previous.actorEpoch!==BigInt(actor.generation)) return {found:false,receipt:null};
    if (previous.expectedRequestHash!==requestHash) throw conflict();
    return {found:true,receipt:{...marker,engagementId,requestId,requestHash,riskId:previous.riskId,
      action:previous.action,actorUserId:previous.actorUserId,eventId:previous.id,revision:String(previous.revision)}};
  });
}

export async function qualitativeRiskApply(actor:Actor,key:string,action:Action,body:unknown) {
  const id=parse(identifier,key);
  const {reviewed: _reviewed,expectedRequestHash,reviewBasis,requestId,expectedRevision,...data}=parse(z.strictObject({
    ...fields[action],...envelope,reviewed:z.literal(true),expectedRequestHash:digest,reviewBasis:digest,
  }),body);
  const riskId=action==='CREATE'?null:id;
  const origin=riskId && await db.nativeQualitativeRiskEvent.findFirst({
    where:{firmId:actor.firmId,id:riskId,action:'CREATE',riskId},select:{engagementId:true},
  });
  if (riskId && !origin) throw denied();
  const engagementId=origin?origin.engagementId:id;
  return locked(actor,engagementId,async(tx,ctx,p)=>{
    if (!allowed(action,p)) throw denied();
    const {f,c,g,u,s,e}=scopeArgs(ctx,actor);
    // Acquire the same live grant and grade locks as the INSERT trigger even for a recovered response.
    await tx.$queryRaw`SELECT native_qualitative_risk_context(
      ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,${action}::text)`;
    const prior=await tx.nativeQualitativeRiskEvent.findFirst({where:{...ctx.scope,actorUserId:u,requestId}});
    let eventId:string;
    let result:unknown;
    if (prior) {
      if ((riskId && prior.riskId!==riskId) || prior.action!==action || prior.actorSessionId!==s || prior.actorEpoch!==e ||
        prior.expectedRevision!==BigInt(expectedRevision) || prior.expectedRequestHash!==expectedRequestHash ||
        prior.reviewBasis!==reviewBasis || !isDeepStrictEqual(prior.fields,data)) throw conflict();
      eventId=prior.id;
      result=prior.result;
    } else {
      const current=await proofFor(tx,ctx,actor,{requestId,riskId,action,expectedRevision,fields:data});
      if (current.reviewBasis!==reviewBasis || current.requestHash!==expectedRequestHash) throw stale();
      eventId=randomUUID();
      const [stored]=await tx.$queryRaw<{result:unknown}[]>`INSERT INTO "NativeQualitativeRiskEvent"
        (id,"firmId","clientId","engagementId","riskId",action,"actorUserId","actorSessionId","actorEpoch","requestId",
          "expectedRevision",reviewed,"reviewBasis","expectedRequestHash",fields)
        VALUES (${eventId}::uuid,${f}::uuid,${c}::uuid,${g}::uuid,${riskId??eventId}::uuid,${action}::text,
          ${u}::uuid,${s}::uuid,${e}::bigint,${requestId}::uuid,${BigInt(expectedRevision)}::bigint,
          true,${reviewBasis}::text,${expectedRequestHash}::text,${JSON.stringify(data)}::jsonb) RETURNING result`;
      result=stored?.result;
    }
    if (action!=='CREATE') return {value:eventId};
    const row=facts.parse(result);
    const significanceDecision=row.origin.significance;
    return {value:{riskId:row.riskId,area:row.origin.area,assertion:row.origin.assertion,significanceDecision,
      severity:significanceDecision==='SIGNIFICANT'?'Significant':'Normal',status:'IDENTIFIED'}};
  });
}

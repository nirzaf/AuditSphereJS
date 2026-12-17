import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativeVarianceRevision as Revision } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { blocked, conflict, denied, stale, type CompletionActor as Actor, type CompletionAuthority as Context,
  type CompletionTx as Tx } from './completion-authority.js';
import { digest, identifier, invalid, manualAvailable, manualCommand, manualRead, narrative, parse } from './manual-audit-access.js';
import { noOpenReviewNotes, supplementalPlanning } from './manual-result-planning.js';

const powers={prepare:'NATIVE_VARIANCE_PREPARE',review:'NATIVE_VARIANCE_REVIEW'} as const;
const label=(n:number)=>narrative(n).refine(v=>!/[\r\n\t]/.test(v)).transform(v=>v.toUpperCase()).pipe(z.string().max(n));
const selector={accountArea:label(80),periodReference:label(60)};
const money=z.string().regex(/^-?\d{1,13}(?:\.\d{1,6})?$/).transform(value=>{
  const [integer,fraction='']=value.replace(/^-/,'').split('.');
  const scaled=BigInt(integer!)*1000000n+BigInt(fraction.padEnd(6,'0'));
  return (value.startsWith('-')&&scaled>0n?'-':'')+(scaled/1000000n)+'.'+(scaled%1000000n).toString().padStart(6,'0');
});
const revision=z.string().regex(/^(0|[1-9]\d{0,18})$/).refine(v=>BigInt(v)<9223372036854775807n);
const evidenceReferences=z.array(narrative(500).refine(v=>!/[\r\n\t]/.test(v))).min(1).max(100)
  .refine(items=>new Set(items).size===items.length && Buffer.byteLength(JSON.stringify(items),'utf8')<=20000);
const fields=z.strictObject({procedureId:z.null(),...selector,expectedAmount:money,actualAmount:money,
  investigationThreshold:money.refine(value=>!value.startsWith('-')),currency:z.string().regex(/^[A-Z]{3}$/),
  explanation:narrative(4000).nullable(),evidenceReferences});
const intent=z.strictObject({requestId:identifier,expectedRevision:revision,reviewBasis:digest,fields:fields.nullable()});
const execute=intent.extend({expectedRequestHash:digest,reviewed:z.literal(true)});

export function planningVariance(tx:Tx,actor:Actor,scope:Scope) {
  return manualAvailable(tx,actor,scope,powers);
}

function present(row:Revision) {
  return {id:row.id,engagementId:row.engagementId,varianceInvestigationId:row.varianceId,actorId:row.actorUserId,
    actorEpoch:String(row.actorEpoch),requestId:row.requestId,requestHash:row.requestHash,action:row.action,
    createdAt:row.createdAt.toISOString(),preview:row.previewJson,result:row.resultJson};
}

// A label is not evidence. Every exact reference must resolve unambiguously
// to one independently reviewed manual result, still matching the recomputed
// mapping and materiality. This does not assert external file verification.
async function resolveEvidence(tx:Tx,ctx:Context,refs:string[]) {
  const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
  const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_variance_evidence(
    ${f}::uuid,${c}::uuid,${g}::uuid,${JSON.stringify(refs)}::jsonb) AS proof`;
  if (!row?.proof) throw blocked('Use exact references from one current, independently reviewed supplemental result.');
  const proof=z.object({resultId:identifier,resultReviewId:identifier,evidenceIdentityHash:digest,
    planningBasis:z.record(z.string(),z.unknown())}).parse(row.proof);
  if (!isDeepStrictEqual(proof.planningBasis,await supplementalPlanning(tx,ctx))) throw stale();
  return proof;
}

export function varianceState(actor:Actor,key:string,raw:unknown) {
  const {accountArea,periodReference}=parse(z.strictObject(selector),raw);
  return manualCommand(actor,key,powers,null,async(tx,ctx,access)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    const [row]=await tx.$queryRaw<{state:unknown}[]>`SELECT native_variance_state(
      ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
      ${BigInt(actor.generation)}::bigint,${accountArea}::text,${periodReference}::text) AS state`;
    const state=z.object({nativeReviewedManualEvidenceOnly:z.literal(true),engagementId:identifier,clientId:identifier,
      declaredAmounts:z.literal(true),...selector,expectedRevision:revision,reviewBasis:digest,record:z.record(z.string(),z.unknown()).nullable(),
      canPrepare:z.boolean(),canReview:z.boolean(),blockers:z.array(z.string())}).parse(row?.state);
    if (state.engagementId!==g || state.clientId!==c || state.accountArea!==accountArea || state.periodReference!==periodReference) throw denied();
    if (!await noOpenReviewNotes(tx,ctx) || !await supplementalPlanning(tx,ctx)) {
      return {...state,canPrepare:false,canReview:false,blockers:[...state.blockers,
        'The verified reporting basis or review-note clearance is unavailable.']};
    }
    return {...state,canPrepare:state.canPrepare&&access.canPrepare,canReview:state.canReview&&access.canReview};
  });
}

export function varianceLookup(actor:Actor,key:string,id:string,raw:unknown) {
  const requestId=parse(identifier,id), {requestHash}=parse(z.strictObject({requestHash:digest}),raw);
  return manualRead(actor,key,{},powers,async(tx,ctx,access)=>{
    const saved=await tx.nativeVarianceRevision.findFirst({
      where:{...ctx.scope,actorUserId:actor.userId,requestId},
    });
    if (!saved || !(saved.action==='PREPARE'?access.canPrepare:access.canReview)) return {found:false,receipt:null};
    if (saved.requestHash!==requestHash) throw conflict();
    return {found:true,receipt:present(saved)};
  });
}

export function varianceAction(actor:Actor,key:string,body:unknown,variance:string|null,preview:boolean) {
  const request=preview?parse(intent,body):parse(execute,body);
  const {requestId,expectedRevision,reviewBasis,fields:input}=request;
  const id=variance===null?null:parse(identifier,variance);
  const action=id?'REVIEW':'PREPARE';
  if ((id===null)!==(input!==null)) throw invalid();
  return manualCommand(actor,key,powers,id!==null,async(tx,ctx)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    const {userId:u,sessionId:s}=actor, e=BigInt(actor.generation);
    const prior=await tx.nativeVarianceRevision.findFirst({where:{...ctx.scope,actorUserId:u,requestId}});
    if (prior) {
      if (!('expectedRequestHash' in request) || prior.requestHash!==request.expectedRequestHash ||
          prior.action!==action || prior.actorEpoch!==e || prior.actorSessionId!==s ||
          prior.expectedRevision!==BigInt(expectedRevision) || prior.reviewBasis!==reviewBasis ||
          (id && id!==prior.varianceId) || !isDeepStrictEqual(input,prior.fields)) throw conflict();
      return {value:present(prior)};
    }
    const head=id?await tx.nativeVarianceRevision.findFirst({
      where:{...ctx.scope,varianceId:id},orderBy:{revision:'desc'},
      select:{resultJson:true,accountArea:true,periodReference:true,evidenceIdentityHash:true},
    }):null;
    if (id && !head) throw denied();
    const accountArea=input?.accountArea??head?.accountArea,periodReference=input?.periodReference??head?.periodReference;
    if (!accountArea || !periodReference) throw invalid();
    const refs=input?.evidenceReferences??z.object({evidenceReferences}).parse(head?.resultJson).evidenceReferences;
    const evidence=await resolveEvidence(tx,ctx,refs);
    if (head && head.evidenceIdentityHash!==evidence.evidenceIdentityHash) throw stale();
    const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_variance_preview(
      ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,${requestId}::uuid,
      ${accountArea}::text,${periodReference}::text,${action}::text,${id}::uuid,${BigInt(expectedRevision)}::bigint,${reviewBasis}::text,
      ${input ? JSON.stringify(input) : null}::jsonb) AS proof`;
    const proof=z.object({requestId:identifier,action:z.enum(['PREPARE','REVIEW']),expectedRevision:revision,
      requestHash:digest,reviewBasis:digest,canProceed:z.boolean(),blockers:z.array(z.string()),
      currentRecord:z.record(z.string(),z.unknown()).nullable(),summary:z.string()}).parse(row?.proof);
    if (proof.requestId!==requestId || proof.action!==action || proof.reviewBasis!==reviewBasis ||
        proof.expectedRevision!==expectedRevision) throw stale();
    if (preview) return {value:proof};
    if (!proof.canProceed || proof.blockers.length) throw blocked();
    if (!('expectedRequestHash' in request) || request.expectedRequestHash!==proof.requestHash) throw stale();
    const saved=await tx.nativeVarianceRevision.create({data:{
      ...ctx.scope,id:randomUUID(),accountArea,periodReference,action,expectedRevision:BigInt(expectedRevision),
      actorUserId:u,actorSessionId:s,actorEpoch:e,requestId,reviewed:true,reviewBasis,requestHash:proof.requestHash,
      ...(input?{fields:input}:{}),...(id?{varianceId:id}:{}),
    }});
    if (saved.resultId!==evidence.resultId || saved.resultReviewId!==evidence.resultReviewId ||
        saved.evidenceIdentityHash!==evidence.evidenceIdentityHash ||
        !isDeepStrictEqual(evidence,await resolveEvidence(tx,ctx,refs))) throw stale();
    return {value:present(saved)};
  });
}

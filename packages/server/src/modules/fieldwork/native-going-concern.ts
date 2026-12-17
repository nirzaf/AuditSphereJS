import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativeGoingConcernRevision as Revision } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { blocked, conflict, denied, stale, type CompletionActor as Actor, type CompletionAuthority as Context,
  type CompletionTx as Tx } from './completion-authority.js';
import { digest, identifier, invalid, manualAvailable, manualCommand, manualRead, narrative, parse } from './manual-audit-access.js';
import { noOpenReviewNotes, supplementalPlanning } from './manual-result-planning.js';

const powers={prepare:'NATIVE_GOING_CONCERN_PREPARE',review:'NATIVE_GOING_CONCERN_REVIEW'} as const;
const date=z.iso.date().refine(v=>!v.startsWith('0000'));
const revision=z.string().regex(/^(0|[1-9]\d{0,18})$/).refine(v=>BigInt(v)<9223372036854775807n);
const evidenceReferences=z.array(narrative(500).refine(v=>!/[\r\n\t]/.test(v))).min(1).max(100)
  .refine(items=>new Set(items).size===items.length && Buffer.byteLength(JSON.stringify(items),'utf8')<=20000);
const fields=z.strictObject({procedureId:z.null(),assessmentDate:date,periodCoveredTo:date,forecastReviewOutcome:narrative(4000),
  materialUncertaintyIdentified:z.boolean(),disclosureAdequate:z.boolean(),currency:z.string().regex(/^[A-Z]{3}$/),
  rationale:narrative(4000),evidenceReferences}).refine(data=>data.periodCoveredTo>=data.assessmentDate);
const intent=z.strictObject({requestId:identifier,expectedRevision:revision,reviewBasis:digest,fields:fields.nullable()});
const execute=intent.extend({expectedRequestHash:digest,reviewed:z.literal(true)});
const asDate=(day:string)=>new Date(day+'T00:00:00.000Z');

export function planningGoingConcern(tx:Tx,actor:Actor,scope:Scope) {
  return manualAvailable(tx,actor,scope,powers);
}

function present(row:Revision) {
  return {id:row.id,engagementId:row.engagementId,goingConcernAssessmentId:row.assessmentId,actorId:row.actorUserId,
    actorEpoch:String(row.actorEpoch),requestId:row.requestId,requestHash:row.requestHash,action:row.action,
    createdAt:row.createdAt.toISOString(),preview:row.previewJson,result:row.resultJson};
}

// A label is not evidence. Every exact reference must resolve unambiguously
// to one independently reviewed manual result, still matching the recomputed
// mapping and materiality. This does not assert external file verification.
async function resolveEvidence(tx:Tx,ctx:Context,refs:string[]) {
  const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
  const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_going_concern_evidence(
    ${f}::uuid,${c}::uuid,${g}::uuid,${JSON.stringify(refs)}::jsonb) AS proof`;
  if (!row?.proof) throw blocked('Use exact references from one current, independently reviewed supplemental result.');
  const proof=z.object({resultId:identifier,resultReviewId:identifier,evidenceIdentityHash:digest,
    planningBasis:z.record(z.string(),z.unknown())}).parse(row.proof);
  if (!isDeepStrictEqual(proof.planningBasis,await supplementalPlanning(tx,ctx))) throw stale();
  return proof;
}

export function goingConcernState(actor:Actor,key:string,raw:unknown) {
  const {assessmentDate}=parse(z.strictObject({assessmentDate:date}),raw);
  return manualCommand(actor,key,powers,null,async(tx,ctx,access)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    const [row]=await tx.$queryRaw<{state:unknown}[]>`SELECT native_going_concern_state(
      ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
      ${BigInt(actor.generation)}::bigint,${assessmentDate}::date) AS state`;
    const state=z.object({nativeReviewedManualEvidenceOnly:z.literal(true),engagementId:identifier,clientId:identifier,
      assessmentDate:date,expectedRevision:revision,reviewBasis:digest,record:z.record(z.string(),z.unknown()).nullable(),
      canPrepare:z.boolean(),canReview:z.boolean(),blockers:z.array(z.string())}).parse(row?.state);
    if (state.engagementId!==g || state.clientId!==c || state.assessmentDate!==assessmentDate) throw denied();
    if (!await noOpenReviewNotes(tx,ctx) || !await supplementalPlanning(tx,ctx)) {
      return {...state,canPrepare:false,canReview:false,blockers:[...state.blockers,
        'The verified reporting basis or review-note clearance is unavailable.']};
    }
    return {...state,canPrepare:state.canPrepare&&access.canPrepare,canReview:state.canReview&&access.canReview};
  });
}

export function goingConcernLookup(actor:Actor,key:string,id:string,raw:unknown) {
  const requestId=parse(identifier,id), {requestHash}=parse(z.strictObject({requestHash:digest}),raw);
  return manualRead(actor,key,{},powers,async(tx,ctx,access)=>{
    const saved=await tx.nativeGoingConcernRevision.findFirst({
      where:{...ctx.scope,actorUserId:actor.userId,requestId},
    });
    if (!saved || !(saved.action==='PREPARE'?access.canPrepare:access.canReview)) return {found:false,receipt:null};
    if (saved.requestHash!==requestHash) throw conflict();
    return {found:true,receipt:present(saved)};
  });
}

export function goingConcernAction(actor:Actor,key:string,body:unknown,assessment:string|null,preview:boolean) {
  const request=preview?parse(intent,body):parse(execute,body);
  const {requestId,expectedRevision,reviewBasis,fields:input}=request;
  const id=assessment===null?null:parse(identifier,assessment);
  const action=id?'REVIEW':'PREPARE';
  if ((id===null)!==(input!==null)) throw invalid();
  return manualCommand(actor,key,powers,id!==null,async(tx,ctx)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    const {userId:u,sessionId:s}=actor, e=BigInt(actor.generation);
    const prior=await tx.nativeGoingConcernRevision.findFirst({where:{...ctx.scope,actorUserId:u,requestId}});
    if (prior) {
      if (!('expectedRequestHash' in request) || prior.requestHash!==request.expectedRequestHash ||
          prior.action!==action || prior.actorEpoch!==e || prior.actorSessionId!==s ||
          prior.expectedRevision!==BigInt(expectedRevision) || prior.reviewBasis!==reviewBasis ||
          (id && id!==prior.assessmentId) || !isDeepStrictEqual(input,prior.fields)) throw conflict();
      return {value:present(prior)};
    }
    const head=id?await tx.nativeGoingConcernRevision.findFirst({
      where:{...ctx.scope,assessmentId:id},orderBy:{revision:'desc'},
      select:{resultJson:true,assessmentDate:true,evidenceIdentityHash:true},
    }):null;
    if (id && !head) throw denied();
    const day=input?.assessmentDate??head?.assessmentDate.toISOString().slice(0,10);
    if (!day) throw invalid();
    const refs=input?.evidenceReferences??z.object({evidenceReferences}).parse(head?.resultJson).evidenceReferences;
    const evidence=await resolveEvidence(tx,ctx,refs);
    if (head && head.evidenceIdentityHash!==evidence.evidenceIdentityHash) throw stale();
    const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_going_concern_preview(
      ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,${requestId}::uuid,
      ${day}::date,${action}::text,${id}::uuid,${BigInt(expectedRevision)}::bigint,${reviewBasis}::text,
      ${input ? JSON.stringify(input) : null}::jsonb) AS proof`;
    const proof=z.object({requestId:identifier,action:z.enum(['PREPARE','REVIEW']),expectedRevision:revision,
      requestHash:digest,reviewBasis:digest,canProceed:z.boolean(),blockers:z.array(z.string()),
      currentRecord:z.record(z.string(),z.unknown()).nullable(),summary:z.string()}).parse(row?.proof);
    if (proof.requestId!==requestId || proof.action!==action || proof.reviewBasis!==reviewBasis ||
        proof.expectedRevision!==expectedRevision) throw stale();
    if (preview) return {value:proof};
    if (!proof.canProceed || proof.blockers.length) throw blocked();
    if (!('expectedRequestHash' in request) || request.expectedRequestHash!==proof.requestHash) throw stale();
    const saved=await tx.nativeGoingConcernRevision.create({data:{
      ...ctx.scope,id:randomUUID(),assessmentDate:asDate(day),action,expectedRevision:BigInt(expectedRevision),
      actorUserId:u,actorSessionId:s,actorEpoch:e,requestId,reviewed:true,reviewBasis,requestHash:proof.requestHash,
      ...(input?{fields:input}:{}),...(id?{assessmentId:id}:{}),
    }});
    if (saved.resultId!==evidence.resultId || saved.resultReviewId!==evidence.resultReviewId ||
        saved.evidenceIdentityHash!==evidence.evidenceIdentityHash ||
        !isDeepStrictEqual(evidence,await resolveEvidence(tx,ctx,refs))) throw stale();
    return {value:present(saved)};
  });
}

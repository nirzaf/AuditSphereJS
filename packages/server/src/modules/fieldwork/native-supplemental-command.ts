import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { blocked, conflict, denied, stale, type CompletionActor as Actor } from './completion-authority.js';
import { digest, identifier, invalid, manualCommand, manualRead, narrative, parse } from './manual-audit-access.js';
import { supplementalPlanning } from './manual-result-planning.js';

const powers={prepare:'NATIVE_MANUAL_RESULT_SUBMIT',review:'NATIVE_MANUAL_RESULT_REVIEW'} as const;
const serial=z.number().int().nonnegative().refine(Number.isSafeInteger);
const reference=narrative(500).refine(s=>!/[\r\n\t]/.test(s));
const observation=narrative(4000);
const typedReference=z.strictObject({kind:z.literal('MANUAL_REFERENCE'),linkId:z.null().optional(),
  physicalLinkId:z.null().optional(),manualReference:reference,observation});
const pins={requestId:identifier,expectedDefinitionRevision:serial,expectedInputGeneration:serial,expectedResultRevision:serial,
  reviewed:z.boolean(),expectedRequestHash:digest.nullable()};
const command=z.discriminatedUnion('action',[
  z.strictObject({...pins,action:z.literal('SUBMIT_RESULT'),resultId:z.null(),workPerformed:narrative(20000),
    structuredResultJson:z.string().min(2).max(18000),conclusion:narrative(4000),decision:z.null(),comment:z.null(),
    evidenceReferences:z.array(reference).min(1).max(50),evidenceSelections:z.array(typedReference).min(1).max(50)}),
  z.strictObject({...pins,action:z.literal('REVIEW_RESULT'),resultId:identifier,workPerformed:z.null(),
    structuredResultJson:z.null(),conclusion:z.null(),decision:z.literal('REVIEWED'),comment:narrative(2000).nullable(),
    evidenceReferences:z.null(),evidenceSelections:z.null()}),
]);
const basis=z.object({procedureId:identifier,sourceProcedureId:z.string(),title:z.string(),applicabilityStatus:z.literal('APPLICABLE'),
  procedureStatus:z.enum(['IN_PROGRESS','SUBMITTED','REVIEWED']),definitionRevision:serial,inputGeneration:serial,
  currentResultRevision:serial,latestResultId:identifier.nullable(),latestResultRevision:serial,
  latestResultStatus:z.enum(['SUBMITTED','REVIEWED']).nullable(),latestReviewId:identifier.nullable(),
  latestReviewDecision:z.literal('REVIEWED').nullable(),canSubmit:z.boolean(),canReview:z.boolean(),blockers:z.array(z.string())});
const state=z.object({nativeSupplementalOnly:z.literal(true),basis,stateHash:digest});
const preview=z.object({nativeSupplementalOnly:z.literal(true),requestId:identifier,requestHash:digest,action:z.enum(['SUBMIT_RESULT','REVIEW_RESULT']),
  basis,canProceed:z.boolean(),blockers:z.array(z.string())});

async function engagement(actor:Actor,definitionId:string) {
  if (!actor.staff) throw denied();
  const owner=await db.nativeManualProcedureDefinition.findFirst({
    where:{id:definitionId,firmId:actor.firmId},select:{engagementId:true},
  });
  if (!owner) throw denied();
  return owner.engagementId;
}

export async function procedureState(actor:Actor,key:string,query:unknown) {
  const d=parse(identifier,key);
  parse(z.strictObject({}),query);
  return manualCommand(actor,await engagement(actor,d),powers,null,async(tx,ctx)=>{
    if (!await supplementalPlanning(tx,ctx)) throw blocked();
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    const [row]=await tx.$queryRaw<{view:unknown}[]>`SELECT native_supplemental_procedure_state(
      ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
      ${BigInt(actor.generation)}::bigint,${d}::uuid) AS view`;
    const result=state.parse(row?.view);
    if (result.basis.procedureId!==d) throw stale();
    return result;
  });
}

export async function procedureReceipt(actor:Actor,key:string,request:string,query:unknown) {
  const definitionId=parse(identifier,key),requestId=parse(identifier,request);
  const {requestHash}=parse(z.strictObject({requestHash:digest}),query);
  return manualRead(actor,await engagement(actor,definitionId),{},powers,async(tx,ctx,access)=>{
    const saved=await tx.nativeSupplementalProcedureCommand.findFirst({
      where:{...ctx.scope,definitionId,requestId,actorUserId:actor.userId},
    });
    if (!saved || !(saved.action==='SUBMIT_RESULT'?access.canPrepare:access.canReview)) return {found:false,receipt:null};
    if (saved.expectedRequestHash!==requestHash) throw conflict();
    return {found:true,receipt:saved.receiptJson};
  });
}

export async function procedureAction(actor:Actor,key:string,raw:unknown,isPreview:boolean) {
  const d=parse(identifier,key);
  const {expectedRequestHash,reviewed,...input}=parse(command,raw);
  if (isPreview?(reviewed||expectedRequestHash!==null):(!reviewed||!expectedRequestHash)) throw invalid();
  if (Buffer.byteLength(JSON.stringify(input),'utf8')>80000) throw invalid();
  if (input.action==='SUBMIT_RESULT') {
    const refs=input.evidenceSelections.map(x=>x.manualReference);
    if (new Set(refs).size!==refs.length || !isDeepStrictEqual(refs,input.evidenceReferences)) throw invalid();
    let content:unknown;
    try { content=JSON.parse(input.structuredResultJson); } catch { throw invalid(); }
    parse(z.strictObject({observation}),content);
  }
  const {requestId,action}=input;
  return manualCommand(actor,await engagement(actor,d),powers,action==='REVIEW_RESULT',async(tx,ctx)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    const actorEpoch=BigInt(actor.generation), actorUserId=actor.userId, actorSessionId=actor.sessionId;
    const prior=await tx.nativeSupplementalProcedureCommand.findFirst({where:{...ctx.scope,actorUserId,requestId}});
    if (prior) {
      if (isPreview || prior.definitionId!==d || prior.action!==action || prior.actorEpoch!==actorEpoch ||
          prior.actorSessionId!==actorSessionId || prior.expectedRequestHash!==expectedRequestHash ||
          !isDeepStrictEqual(input,prior.inputJson)) throw conflict();
      return {value:prior.receiptJson};
    }
    const current=await supplementalPlanning(tx,ctx);
    if (!current) throw blocked();
    const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_supplemental_procedure_preview(
      ${f}::uuid,${c}::uuid,${g}::uuid,${actorUserId}::uuid,${actorSessionId}::uuid,
      ${actorEpoch}::bigint,${d}::uuid,${JSON.stringify(input)}::jsonb) AS proof`;
    // Never serialize the database's internal evidence and review context.
    const proof=preview.parse(row?.proof);
    if (proof.requestId!==requestId || proof.basis.procedureId!==d || proof.action!==action) throw stale();
    if (proof.canProceed && !isDeepStrictEqual(current,
      z.object({__native:z.object({planningBasis:z.record(z.string(),z.unknown())})}).parse(row?.proof).__native.planningBasis)) throw stale();
    if (isPreview) return {value:proof};
    if (!proof.canProceed || proof.blockers.length) throw blocked();
    if (expectedRequestHash!==proof.requestHash) throw stale();
    const stored=await tx.nativeSupplementalProcedureCommand.create({data:{
      ...ctx.scope,id:randomUUID(),definitionId:d,actorUserId,actorSessionId,actorEpoch,requestId,action,
      reviewed:true,expectedRequestHash, inputJson:input,
    }});
    const paper=await tx.nativeSupplementalWorkpaper.findFirst({where:{
      ...ctx.scope,id:stored.workpaperId,definitionId:d,resultId:stored.resultId,
    },select:{id:true,submissionCommandId:true,evidenceDigest:true}});
    if (!paper || (action==='SUBMIT_RESULT' && paper.submissionCommandId!==stored.id) ||
        (action==='REVIEW_RESULT' && (!stored.reviewId || stored.resultId!==input.resultId)) ||
        !isDeepStrictEqual(current,await supplementalPlanning(tx,ctx))) throw stale();
    return {value:stored.receiptJson};
  });
}

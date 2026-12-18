import { randomUUID } from 'node:crypto';
import { attachNotes } from './native-manual-note.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativeManualProcedureResult as Result, NativeManualProcedureResultReview as Review } from '../../generated/prisma/client.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { blocked, conflict, denied, stale, type CompletionActor as Actor, type CompletionTx as Tx } from './completion-authority.js';
import { assent, digest, identifier, invalid, manualAvailable, manualCommand, manualRead, narrative, parse, pins } from './manual-audit-access.js';
import { noOpenReviewNotes, supplementalPlanning } from './manual-result-planning.js';

const powers={prepare:'NATIVE_MANUAL_RESULT_SUBMIT',review:'NATIVE_MANUAL_RESULT_REVIEW'} as const;
const evidence=z.array(z.strictObject({
  reference:narrative(500).refine(s=>!/[\t\r\n]/.test(s)),observation:narrative(4000),
})).min(1).max(50).refine(items=>new Set(items.map(item=>item.reference)).size===items.length);
const submit=z.strictObject({requestId:identifier,definitionId:identifier,applicabilityId:identifier,
  workPerformed:narrative(20000),conclusion:narrative(4000),manualEvidence:evidence});
const review=z.strictObject({requestId:identifier,resultId:identifier,rationale:narrative(2000)});
const saveSubmission=submit.extend(assent), saveReview=review.extend(assent);
const envelope=(engagementId:string)=>({nativeManualResultsOnly:true,engagementId});
const proof=submit.strip().extend({engagementId:identifier,publicationId:identifier,
  contentHash:digest,evidenceDigest:digest,reviewBasis:digest});
const priorBasis=z.object({planningBasis:z.record(z.string(),z.unknown())});

export function planningManualResults(tx:Tx,actor:Actor,scope:Scope) {
  return manualAvailable(tx,actor,scope,powers);
}

export function listManualResults(actor:Actor,key:string,query:unknown) {
  return manualRead(actor,key,query,powers,async(tx,ctx,access)=>{
    const current=await supplementalPlanning(tx,ctx);
    // A single scoped availability check for the list. The item route independently
    // replays the immutable workpaper, review command and current planning basis.
    const showPoints = !!current && access.canReview && ctx.staffRole === 'APPROVER' && !ctx.obstacle &&
      await planningCapability(tx,actor.userId,'NATIVE_SUPPLEMENTAL_REVIEW_POINT',ctx.scope);
    const exact=pins(ctx);
    const eligible=await tx.nativeManualProcedureDecision.findMany({
      where:{...exact,kind:'APPLICABLE'},orderBy:[{createdAt:'desc'},{id:'asc'}],take:101,
      select:{id:true,definitionId:true,publicationId:true,contentHash:true,definition:{
        select:{code:true,title:true,wording:true,contentHash:true,results:{
          where:ctx.scope,select:{id:true,applicabilityId:true,publicationId:true,actorUserId:true,contentHash:true,
            sourceCommandId:true,supplementalWorkpapers:{select:{id:true,submissionCommandId:true,evidenceDigest:true}},
            previewJson:true,evidenceDigest:true,workPerformed:true,conclusion:true,manualEvidence:true,
            review:{select:{id:true,actorUserId:true,evidenceDigest:true,contentHash:true,sourceCommandId:true}}}}},
      }},
    });
    if (eligible.length>100) throw blocked('Narrow the supplemental result register before display.');
    let unavailablePriorResults=0;
    const items=eligible.flatMap(({definition,definitionId,id,publicationId,contentHash})=>{
      const {code,title,wording,results}=definition;
      if (!publicationId || contentHash!==definition.contentHash || results.length>1) throw blocked();
      const result=results[0], reviewed=result?.review;
      // Old submissions never become a fresh blank form merely because the
      // reporting basis changed. Require a new reviewed definition instead.
      if (result && (!current || !isDeepStrictEqual(current,priorBasis.parse(result.previewJson).planningBasis))) {
        unavailablePriorResults++;
        return [];
      }
      if (result && (result.applicabilityId!==id || result.publicationId!==publicationId || result.contentHash!==contentHash ||
          (reviewed && (reviewed.actorUserId===result.actorUserId || reviewed.contentHash!==contentHash ||
           reviewed.evidenceDigest!==result.evidenceDigest)))) throw stale();
      const paper=result?.supplementalWorkpapers[0];
      if (result && (result.supplementalWorkpapers.length>1 || !!paper!==!!result.sourceCommandId ||
          (paper && (paper.submissionCommandId!==result.sourceCommandId || paper.evidenceDigest!==result.evidenceDigest)))) throw stale();
      return [{definitionId,publicationId,applicabilityId:id,code,title,wording,contentHash,
        nativeWorkpaperCommand:!!paper,workpaperId:paper?.id??null,
        ...(showPoints && paper && reviewed?.sourceCommandId && result?.actorUserId !== actor.userId
          ? { nativeSupplementalReviewPointsOnly: true } : {}),
        resultId:result?.id??null,reviewId:reviewed?.id??null,submittedBy:result?.actorUserId??null,
        workPerformed:result?.workPerformed??null,conclusion:result?.conclusion??null,
        manualEvidence:result?evidence.parse(result.manualEvidence):null,evidenceDigest:result?.evidenceDigest??null,
        state:reviewed?'REVIEWED':result?'SUBMITTED':'APPLICABLE'}];
    });
    // These same unresolved threads already block manager handoff. Explain that
    // blocker without exposing hidden result or note identities, bodies, or actions.
    const visibleIds=items.flatMap(item=>item.resultId?[item.resultId]:[]);
    const unresolvedHiddenNotes=await tx.nativeManualResultNote.count({
      where:{...ctx.scope,...(visibleIds.length ? {resultId:{notIn:visibleIds}} : {}),
        events:{none:{kind:'RESOLVED'}}},
    });
    const planningReady=!!current;
    return {...envelope(ctx.scope.engagementId),planningReady,nativeAnchoredNotes:true,nativeSupplementalCommands:true,
      items:await attachNotes(tx,ctx,actor,items),unavailablePriorResults,unresolvedHiddenNotes,
      canSubmit:planningReady&&access.canPrepare,
      canReview:planningReady&&access.canReview&&await noOpenReviewNotes(tx,ctx)};
  });
}

async function retained(tx:Tx,actor:Actor,scope:Scope,requestId:string) {
  const where={...scope,actorUserId:actor.userId,requestId};
  const result=await tx.nativeManualProcedureResult.findFirst({where});
  const decision=await tx.nativeManualProcedureResultReview.findFirst({where});
  if (result && decision) throw conflict();
  return result??decision;
}
function receipt(row:Result|Review) {
  const definitionId='definitionId' in row ? row.definitionId : z.object({definitionId:identifier}).parse(row.previewJson).definitionId;
  return {...envelope(row.engagementId),actorId:row.actorUserId,requestId:row.requestId,definitionId,
    resultId:'resultId' in row?row.resultId:row.id,reviewId:'resultId' in row?row.id:null,
    action:'resultId' in row?'REVIEW':'SUBMIT',evidenceDigest:row.evidenceDigest,reviewBasis:row.reviewBasis};
}
export function manualResultReceipt(actor:Actor,key:string,id:string,query:unknown) {
  const requestId=parse(identifier,id);
  return manualRead(actor,key,query,powers,async(tx,ctx,access)=>{
    const row=await retained(tx,actor,ctx.scope,requestId);
    if (!row || row.sourceCommandId || !('resultId' in row?access.canReview:access.canPrepare)) return {found:false,receipt:null};
    return {found:true,receipt:receipt(row)};
  });
}

export function manualResultAction(actor:Actor,key:string,body:unknown,isReview:boolean,preview:boolean) {
  const data=isReview?(preview?parse(review,body):parse(saveReview,body)):
    (preview?parse(submit,body):parse(saveSubmission,body));
  if (Buffer.byteLength(JSON.stringify(data),'utf8')>80000) throw invalid();
  const {requestId}=data;
  return manualCommand(actor,key,powers,isReview,async(tx,ctx)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    const {userId:u,sessionId:s}=actor, e=BigInt(actor.generation);
    if (await tx.nativeSupplementalProcedureCommand.findFirst({
      where:{...ctx.scope,actorUserId:u,requestId},select:{id:true},
    })) throw conflict();
    if ('resultId' in data && await tx.nativeManualProcedureResult.findFirst({
      where:{...ctx.scope,id:data.resultId,sourceCommandId:{not:null}},select:{id:true},
    })) throw blocked('Use the original workpaper command to review this result.');
    const prior=await retained(tx,actor,ctx.scope,requestId);
    if (prior) {
      if (!('reviewBasis' in data) || prior.actorEpoch!==e || prior.actorSessionId!==s || prior.reviewBasis!==data.reviewBasis ||
          ('resultId' in data ? !('resultId' in prior) || prior.resultId!==data.resultId || prior.rationale!==data.rationale :
            !('definitionId' in prior) || prior.definitionId!==data.definitionId || prior.applicabilityId!==data.applicabilityId ||
             prior.workPerformed!==data.workPerformed || prior.conclusion!==data.conclusion ||
             !isDeepStrictEqual(prior.manualEvidence,data.manualEvidence))) throw conflict();
      return receipt(prior);
    }
    const basis=await supplementalPlanning(tx,ctx);
    if (!basis || (isReview && !await noOpenReviewNotes(tx,ctx))) throw blocked();
    const [row]='resultId' in data ?
      await tx.$queryRaw<{proof:unknown}[]>`SELECT native_manual_result_review_preview(
        ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,${requestId}::uuid,
        ${data.resultId}::uuid,${data.rationale}::text) AS proof` :
      await tx.$queryRaw<{proof:unknown}[]>`SELECT native_manual_result_submit_preview(
        ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,${requestId}::uuid,
        ${data.definitionId}::uuid,${data.applicabilityId}::uuid,${data.workPerformed}::text,
        ${data.conclusion}::text,${JSON.stringify(data.manualEvidence)}::jsonb) AS proof`;
    if (!isDeepStrictEqual(priorBasis.parse(row?.proof).planningBasis,basis)) throw stale();
    const current=isReview ? proof.extend({kind:z.literal('REVIEW'),resultId:identifier,rationale:narrative(2000)}).parse(row?.proof)
      : proof.extend({kind:z.literal('SUBMIT')}).parse(row?.proof);
    if (current.engagementId!==g || current.requestId!==requestId) throw denied();
    if (preview) {
      const {kind,...safe}=current;
      return {...safe,...envelope(g),action:kind};
    }
    if (!('reviewBasis' in data) || current.reviewBasis!==data.reviewBasis) throw stale();
    const base={id:randomUUID(),...ctx.scope,actorUserId:u,actorSessionId:s,actorEpoch:e};
    const saved='resultId' in data ? await tx.nativeManualProcedureResultReview.create({data:{...base,...parse(saveReview,data)}})
      : await tx.nativeManualProcedureResult.create({data:{...base,...parse(saveSubmission,data)}});
    if (saved.evidenceDigest!==current.evidenceDigest || saved.contentHash!==current.contentHash ||
        !isDeepStrictEqual(await supplementalPlanning(tx,ctx),basis)) throw stale();
    return receipt(saved);
  });
}

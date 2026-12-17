import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { NativeManualProcedureDecision as Decision, NativeManualProcedureDefinition as Definition } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { blocked, conflict, denied, stale, type CompletionActor as Actor, type CompletionTx as Tx } from './completion-authority.js';
import { assent, digest, identifier, manualAvailable, manualCommand, manualRead, narrative, parse, pins } from './manual-audit-access.js';

const powers = { prepare:'NATIVE_MANUAL_PROCEDURE_AUTHOR', review:'NATIVE_MANUAL_PROCEDURE_PUBLISH' } as const;
const author = z.strictObject({requestId:identifier,code:z.string().trim().regex(/^MANUAL-[A-Z0-9][A-Z0-9-]{0,31}$/),
  title:narrative(200).refine(v=>!/[\n\r\t]/.test(v)),wording:narrative(4000),rationale:narrative(2000)});
const decision = z.strictObject({requestId:identifier,definitionId:identifier,kind:z.enum(['PUBLISH','APPLICABLE']),
  publicationId:identifier.nullable(),rationale:narrative(2000)});
const authorSave = author.extend(assent), decisionSave = decision.extend(assent);
const envelope = (engagementId:string) => ({nativeSupplementalOnly:true,engagementId});

export function planningSupplementalProcedures(tx:Tx,actor:Actor,scope:Scope) {
  return manualAvailable(tx,actor,scope,powers);
}

export function listSupplementalProcedures(actor:Actor,key:string,query:unknown) {
  return manualRead(actor,key,query,powers,async(tx,ctx,{canPrepare,canReview})=>{
    const where = pins(ctx);
    const rows = await tx.nativeManualProcedureDefinition.findMany({
      where, orderBy:[{code:'asc'},{id:'asc'}], take:1001,
      select:{id:true,code:true,title:true,wording:true,rationale:true,contentHash:true,actorUserId:true,
        decisions:{where,select:{id:true,kind:true,publicationId:true,contentHash:true,actorUserId:true}}},
    });
    if (rows.length>1000) throw blocked('This register exceeds the supported display limit.');
    const items = rows.map(({decisions,actorUserId,...definition})=>{
      const pub = decisions.find(d=>d.kind==='PUBLISH');
      const applied = decisions.find(d=>d.kind==='APPLICABLE');
      if (decisions.some(d=>d.contentHash!==definition.contentHash || d.actorUserId===actorUserId)
        || (applied && (!pub || applied.publicationId!==pub.id))) throw blocked();
      return {...definition,authorId:actorUserId,publicationId:pub?.id??null,applicabilityId:applied?.id??null,
        status:applied?'APPLICABLE':pub?'PUBLISHED':'DRAFT'};
    });
    return {...envelope(where.engagementId),canAuthor:canPrepare,canPublish:canReview,items};
  });
}

async function retained(tx:Tx,actor:Actor,scope:Scope,requestId:string) {
  const where={...scope,actorUserId:actor.userId,requestId};
  const definition=await tx.nativeManualProcedureDefinition.findFirst({where});
  const action=await tx.nativeManualProcedureDecision.findFirst({where});
  if (definition && action) throw conflict();
  return definition??action;
}
function receipt(row: Definition|Decision) {
  return {...envelope(row.engagementId),requestId:row.requestId,actorId:row.actorUserId,recordId:row.id,
    definitionId:'definitionId' in row?row.definitionId:row.id,action:'kind' in row?row.kind:'AUTHOR',
    contentHash:row.contentHash,reviewBasis:row.reviewBasis};
}

export function supplementalReceipt(actor:Actor,key:string,id:string,query:unknown) {
  const requestId=parse(identifier,id);
  return manualRead(actor,key,query,powers,async(tx,ctx,access)=>{
    const row=await retained(tx,actor,ctx.scope,requestId);
    if (!row || !('kind' in row?access.canReview:access.canPrepare)) return {found:false,receipt:null};
    return {found:true,receipt:receipt(row)};
  });
}

const proof=z.object({engagementId:identifier,requestId:identifier,code:author.shape.code,title:narrative(200),
  wording:narrative(4000),rationale:narrative(2000),reviewBasis:digest,contentHash:digest});
const reviewProof=proof.extend({kind:decision.shape.kind,definitionId:identifier,publicationId:identifier.nullable(),
  definitionRationale:narrative(2000)});

export function supplementalAction(actor:Actor,key:string,body:unknown,review:boolean,preview:boolean) {
  const data=review ? (preview?parse(decision,body):parse(decisionSave,body))
    : (preview?parse(author,body):parse(authorSave,body));
  const {requestId,rationale}=data;
  return manualCommand(actor,key,powers,review,async(tx,ctx)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    const {userId:u,sessionId:s}=actor, e=BigInt(actor.generation);
    const prior=await retained(tx,actor,ctx.scope,requestId);
    if (prior) {
      if (!('reviewBasis' in data) || prior.actorEpoch!==e || prior.actorSessionId!==s ||
          prior.reviewBasis!==data.reviewBasis || prior.rationale!==rationale ||
          ('kind' in data ? (!('kind' in prior) || prior.kind!==data.kind || prior.definitionId!==data.definitionId ||
            prior.publicationId!==data.publicationId)
            : (!('code' in prior) || prior.code!==data.code || prior.title!==data.title || prior.wording!==data.wording))) throw conflict();
      return receipt(prior);
    }
    const [result]='kind' in data ?
      await tx.$queryRaw<{proof:unknown}[]>`SELECT native_manual_procedure_decision_preview(
        ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,${requestId}::uuid,
        ${data.definitionId}::uuid,${data.kind}::text,${data.publicationId}::uuid,${rationale}::text) AS proof` :
      await tx.$queryRaw<{proof:unknown}[]>`SELECT native_manual_procedure_author_preview(
        ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,${requestId}::uuid,
        ${data.code}::text,${data.title}::text,${data.wording}::text,${rationale}::text) AS proof`;
    const current='kind' in data ? reviewProof.parse(result?.proof) : proof.extend({kind:z.literal('AUTHOR')}).parse(result?.proof);
    if (current.engagementId!==g || current.requestId!==requestId) throw denied();
    if (preview) return {...current,...envelope(g)};
    if (!('reviewBasis' in data) || current.reviewBasis!==data.reviewBasis) throw stale();
    const base={id:randomUUID(),...ctx.scope,actorUserId:u,actorSessionId:s,actorEpoch:e};
    const saved='kind' in data ? await tx.nativeManualProcedureDecision.create({data:{...base,...parse(decisionSave,data)}})
      : await tx.nativeManualProcedureDefinition.create({data:{...base,...parse(authorSave,data)}});
    if (saved.contentHash!==current.contentHash) throw stale();
    return receipt(saved);
  });
}

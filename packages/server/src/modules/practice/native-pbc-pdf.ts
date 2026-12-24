import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { HttpException } from '@nestjs/common';
import { z } from 'zod';
import type { NativePbcPdfUpload, NativeSharedPbcEvent, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import { financeIdentity } from '../../platform/portal-auth.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { inspectReadability } from '../../platform/pdf-readability.js';
import { finalizeDocumentUpload, initiateDocumentUpload, receiveDocumentUpload } from '../../platform/document-uploads.js';
import { requireCleanClientFile } from '../../platform/client-file-scan.js';
import { UiError } from '../../platform/ui-errors.js';
import { portalContactTerms, requireNativePortalTerms, type AcceptedPortalTerms } from '../commercial/public.js';
import { portalPdfUploads } from '../../platform/feature-switches.js';

type Tx=Prisma.TransactionClient;
type Session={id:string;portalUserId:string};
type Scope={firmId:string;clientId:string;engagementId:string};
const uid=z.guid().toLowerCase().refine(x=>x!=='00000000-0000-0000-0000-000000000000');
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const suppliedHash=z.string().regex(/^[a-fA-F0-9]{64}$/).toLowerCase();
const fileName=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,111}\.pdf$/i).refine(v=>!v.includes('..'));
const maxTotal=8_388_608;
export const NATIVE_PBC_PDF_CHUNK_CAP=524_288;
export const PDF_TRANSPORT_COOKIE='auditsphere_pbc_pdf_transport';
export const PDF_TRANSPORT_PATH='/api/pbc/uploads';
const bytes=z.string().regex(/^[1-9][0-9]{0,6}$/).transform(Number).refine(v=>v<=maxTotal);
const startInput=z.strictObject({requestId:uid,fileName,contentType:z.literal('application/pdf'),byteCount:bytes,sha256:suppliedHash});
const resumeInput=z.strictObject({fileName,byteCount:bytes,sha256:suppliedHash});
const state=z.object({state:z.enum(['STARTED','CHUNKING','STAGED']),receivedByteCount:z.number().int().min(0).max(maxTotal),
  nextChunkIndex:z.number().int().min(0).max(16),revision:z.number().int().min(0).max(117),capabilityOrdinal:z.number().int().nullable()});
const chunkAck=z.object({uploadId:uid,chunkIndex:z.number().int(),offset:z.number().int(),byteCount:z.number().int(),state:z.literal('CHUNKING')});
const completeInput=z.strictObject({declaredSha256:suppliedHash,expectedRevision:z.number().int().min(1).max(116),reviewed:z.literal(true)});
const bin=z.object({bytesHex:z.string().regex(/^(?:[a-f0-9]{2})+$/).max(maxTotal*2),contentSha256:hash,bytesFingerprint:hash,
  byteCount:z.number().int().min(1).max(maxTotal),revision:z.number().int().min(1).max(117),staged:z.boolean()});
const enabled=portalPdfUploads;
const denied=()=>new UiError(403,'scope.denied','The requested PDF upload is unavailable.');
const invalid=()=>new UiError(400,'request.invalid');
const blocked=()=>new UiError(409,'gate.blocked','The actual staged PDF is not eligible.');
const stale=()=>new UiError(409,'revision.stale','Refresh the exact current upload and review it again.');
const conflict=()=>new UiError(409,'idempotency.conflict');
const H=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
const opaque=()=>randomBytes(32).toString('hex');
const parse=<T>(s:z.ZodType<T>,x:unknown)=>{const r=s.safeParse(x);if(!r.success)throw invalid();return r.data;};
function scope(p:Scope):Scope {const {firmId,clientId,engagementId}=p;return {firmId,clientId,engagementId};}
async function pg<T>(f:()=>Promise<T>,chunk=false){
  try{return await f();}catch(e){
    const x=e as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
    switch(x?.meta?.driverAdapterError?.cause?.originalCode??x?.meta?.code??x?.code){
      case '42501':throw denied();case '23514':throw blocked();case '23505':case 'P2002':
        throw chunk?new UiError(409,'pbc.chunk.conflict'):conflict();
      case '40001':case 'P2034':throw chunk?new UiError(409,'pbc.chunk-offset'):stale();
      case '22023':case '22P02':throw chunk?new UiError(400,'pbc.chunk.invalid'):invalid();
      case '54000':throw new UiError(413,'pbc.quota');
      default:throw e;
    }
  }
}
const txOptions={isolationLevel:'ReadCommitted' as const,timeout:30_000};
async function reviewerEligible(tx:Tx,p:NativeSharedPbcEvent){
  if(!enabled())return false;
  const m=await tx.membership.findFirst({where:{...scope(p),userId:p.reviewerUserId,role:{in:['APPROVER','REVIEWER']},
    user:{active:true}},select:{role:true,user:{select:{role:true}}}});
  if(!m||m.role!==m.user.role)return false;
  for(const cap of ['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF'] as const)
    if(!await hasCapability(tx,p.reviewerUserId,cap,scope(p)))return false;
  return true;
}
async function currentParticipant(tx:Tx,p:NativeSharedPbcEvent,c:AcceptedPortalTerms,s:Session){
  if(!enabled()||p.action!=='PUBLISH'||p.recipientUserId!==s.portalUserId||p.recipientMembershipId!==c.grant.id||
    p.recipientMembershipVersion!==c.grant.version||p.termsReceiptId!==c.receipt||p.termsDigest!==c.digest)throw denied();
  await tx.$queryRaw`SELECT native_pbc_pdf_participant(${p.firmId}::uuid,${p.clientId}::uuid,${p.engagementId}::uuid,
    ${s.portalUserId}::uuid,${s.id}::uuid,${p.id}::uuid,${c.receipt}::uuid,${c.digest}::text)::text`;
}
async function published(tx:Tx,c:AcceptedPortalTerms,s:Session,id:string){
  const p=await tx.nativeSharedPbcEvent.findFirst({where:{...scope(c.grant),id,action:'PUBLISH'}});
  if(!p)throw denied();
  await currentParticipant(tx,p,c,s);
  return p;
}
/** A request has one open file. After a return the client sends another one, and the earlier one stays on record. */
const latestUpload=(tx:Tx,p:NativeSharedPbcEvent)=>tx.nativePbcPdfUpload.findFirst({where:{...scope(p),pbcRequestId:p.id},
  orderBy:[{createdAt:'desc'},{id:'desc'}],include:{stage:{select:{decision:true}}}});
function sameUpload(a:NativePbcPdfUpload,b:z.output<typeof resumeInput>){
  return a.fileName===b.fileName&&a.declaredByteCount===b.byteCount&&a.declaredSha256===b.sha256;
}
const view=(u:NativePbcPdfUpload,v:z.output<typeof state>,capability:string|null)=>({uploadIntentId:u.id,pbcRequestId:u.pbcRequestId,
  state:v.state,receivedByteCount:v.receivedByteCount,revision:v.revision,capability});
async function clientStatus(tx:Tx,x:string,s:Session){
  const [r]=await tx.$queryRaw<{v:unknown}[]>`SELECT native_pbc_pdf_client_status(${x}::uuid,${s.portalUserId}::uuid,${s.id}::uuid,NULL::text) AS v`;
  return state.parse(r?.v);
}
async function issue(tx:Tx,s:Session,x:string){
  const capability=opaque(),transport=opaque();
  const [row]=await tx.$queryRaw<{v:unknown}[]>`SELECT native_pbc_pdf_issue_cap(${x}::uuid,${s.portalUserId}::uuid,${s.id}::uuid,
    ${H(capability)}::text,${H(transport)}::text) AS v`;
  return {v:state.parse(row?.v),capability,transport};
}
export function nativePbcPdfStart(token:string,rawId:string,raw:unknown){
  if(!enabled())throw denied();
  const id=parse(uid,rawId),input=parse(startInput,raw);
  return pg(()=>db.$transaction(async tx=>{
    const {session,grants}=await financeIdentity(tx,token),c=await requireNativePortalTerms(tx,grants,session.portalUserId);
    const p=await published(tx,c,session,id);
    const prior=await tx.nativePbcPdfUpload.findFirst({where:{firmId:p.firmId,portalUserId:session.portalUserId,requestId:input.requestId}});
    if(prior){
      if(prior.pbcRequestId!==id||prior.initialSessionId!==session.id||!sameUpload(prior,input))throw conflict();
      return {value:view(prior,await clientStatus(tx,prior.id,session),null),transport:null};
    }
    const earlier=await latestUpload(tx,p);
    if(earlier&&earlier.stage?.decision?.decision!=='RETURNED')throw blocked();
    const uploaded=await tx.nativePbcPdfUpload.create({data:{...scope(p),id:randomUUID(),pbcRequestId:id,
      portalUserId:session.portalUserId,initialSessionId:session.id,requestId:input.requestId,termsReceiptId:c.receipt,termsDigest:c.digest,
      fileName:input.fileName,declaredByteCount:input.byteCount,declaredSha256:input.sha256}});
    const t=await issue(tx,session,uploaded.id);
    return {value:view(uploaded,t.v,t.capability),transport:t.transport};
  },txOptions));
}
export function nativePbcPdfResume(token:string,rawId:string,rawUpload:string,raw:unknown){
  if(!enabled())throw denied();
  const id=parse(uid,rawId),x=parse(uid,rawUpload),input=parse(resumeInput,raw);
  return pg(()=>db.$transaction(async tx=>{
    const {session,grants}=await financeIdentity(tx,token),c=await requireNativePortalTerms(tx,grants,session.portalUserId);
    const p=await published(tx,c,session,id);
    const a=await tx.nativePbcPdfUpload.findFirst({where:{...scope(p),id:x,pbcRequestId:p.id,portalUserId:session.portalUserId}});
    if(!a)throw denied();
    if(!sameUpload(a,input))throw new UiError(409,'pbc.upload.resume-mismatch');
    const t=await issue(tx,session,x);
    return {value:{...view(a,t.v,t.capability),nextChunkIndex:t.v.nextChunkIndex},transport:t.transport};
  },txOptions));
}
export function nativePbcPdfChunk(rawUpload:string,rawIndex:string,rawOffset:unknown,declared:unknown,cap:unknown,transport:string,
  csrf:string,body:unknown,contentLength:string|undefined){
  if(!enabled())throw denied();
  const index=z.string().regex(/^(0|[1-9][0-9]?)$/).transform(Number).refine(i=>i<=15);
  const offset=z.string().regex(/^(0|[1-9][0-9]{0,6})$/).transform(Number).refine(o=>o<maxTotal);
  const x=parse(uid,rawUpload);
  const i=index.safeParse(rawIndex),o=offset.safeParse(rawOffset),d=suppliedHash.safeParse(declared),h=hash.safeParse(cap);
  if(!i.success||!o.success||!d.success||!h.success||!Buffer.isBuffer(body)||body.length===0)throw new UiError(400,'pbc.chunk.invalid');
  if(body.length>NATIVE_PBC_PDF_CHUNK_CAP)throw new UiError(413,'pbc.quota');
  if(contentLength!==undefined&&contentLength!==String(body.length))throw new UiError(400,'pbc.chunk.length-mismatch');
  if(H(body)!==d.data)throw new UiError(400,'pbc.chunk.hash-mismatch');
  if(!hash.safeParse(transport).success)throw denied();
  return pg(()=>db.$transaction(async tx=>{
    const [row]=await tx.$queryRaw<{v:unknown}[]>`SELECT native_pbc_pdf_transport(${x}::uuid,${H(transport)}::text,${H(csrf)}::text) AS v`;
    const {portalUserId,sessionId}=z.object({portalUserId:uid,sessionId:uid}).parse(row?.v);
    const a=await tx.nativePbcPdfUpload.findFirst({where:{id:x,portalUserId}});
    if(!a)throw denied();
    // The upload belongs to its request's engagement, also after the client switched the portal to another one.
    const p=await tx.nativeSharedPbcEvent.findFirst({where:{...scope(a),id:a.pbcRequestId,action:'PUBLISH'}});
    if(!p)throw denied();
    await currentParticipant(tx,p,await portalContactTerms(tx,a,p.recipientMembershipId),{portalUserId,id:sessionId});
    if(o.data+body.length+(15-i.data)*NATIVE_PBC_PDF_CHUNK_CAP<a.declaredByteCount)throw new UiError(400,'pbc.chunk.invalid');
    const [ack]=await tx.$queryRaw<{v:unknown}[]>`SELECT native_pbc_pdf_append_chunk(${x}::uuid,${portalUserId}::uuid,${sessionId}::uuid,
      ${H(h.data)}::text,${i.data}::int,${o.data}::int,${d.data}::text,${body}::bytea) AS v`;
    return chunkAck.parse(ack?.v);
  },txOptions),true);
}

async function staffProof(tx:Tx,actor:StaffSessionActor,x:string,staged:boolean){
  if(!enabled()||!actor.staff)throw denied();
  await requireStaffSession(tx,actor);
  const a=await tx.nativePbcPdfUpload.findFirst({where:{id:x,firmId:actor.firmId}});
  if(!a)throw denied();
  const p=await tx.nativeSharedPbcEvent.findFirst({where:{...scope(a),id:a.pbcRequestId,action:'PUBLISH',reviewerUserId:actor.userId}});
  if(!p||!await reviewerEligible(tx,p))throw denied();
  const c=await portalContactTerms(tx,a,p.recipientMembershipId);
  if(c.portalUserId!==a.portalUserId||c.grant.version!==p.recipientMembershipVersion||
    c.receipt!==a.termsReceiptId||c.digest!==a.termsDigest)throw denied();
  const [row]=await tx.$queryRaw<{v:unknown}[]>`SELECT native_pbc_pdf_staff_read(${x}::uuid,${actor.firmId}::uuid,${actor.userId}::uuid,
    ${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint,${staged}) AS v`;
  const proof=bin.parse(row?.v);
  if(proof.byteCount!==a.declaredByteCount||proof.contentSha256!==a.declaredSha256)throw blocked();
  return {a,proof};
}
function exactBytes(proof:z.output<typeof bin>){
  const content=Buffer.from(proof.bytesHex,'hex');
  if(content.length!==proof.byteCount||H(content)!==proof.contentSha256||content.subarray(0,5).toString('ascii')!=='%PDF-')throw blocked();
  return content;
}
async function readable(proof:z.output<typeof bin>){
  const content=exactBytes(proof);
  if(!await inspectReadability(new Uint8Array(content),'pdf'))throw blocked();
  return content;
}
async function stageReceipt(tx:Tx,a:NativePbcPdfUpload,expected:number,digest:string){
  const row=await tx.nativeParkedPbcPdfTransfer.findUnique({where:{uploadId:a.id}});
  if(!row||row.pbcRequestId!==a.pbcRequestId||row.firmId!==a.firmId||row.clientId!==a.clientId||
    row.engagementId!==a.engagementId||row.contentSha256!==digest||row.dispatchEnabled||row.state!=='QUEUED')throw blocked();
  return {value:{uploadIntentId:a.id,pbcRequestId:a.pbcRequestId,state:'STAGED',receivedByteCount:a.declaredByteCount,revision:expected,capability:null}};
}
export function nativePbcPdfComplete(actor:StaffSessionActor,rawId:string,body:unknown){
  const x=parse(uid,rawId),b=parse(completeInput,body);
  return pg(()=>db.$transaction(async tx=>{
    const {a,proof}=await staffProof(tx,actor,x,false);
    if(proof.contentSha256!==b.declaredSha256)throw stale();
    if(proof.staged){
      const current=await tx.nativePbcPdfStage.findUnique({where:{uploadId:x}});
      if(!current||current.expectedRevision!==b.expectedRevision||current.staffUserId!==actor.userId||
        current.staffSessionId!==actor.sessionId||current.staffEpoch.toString()!==actor.generation)throw stale();
      return stageReceipt(tx,a,current.finalRevision,proof.contentSha256);
    }
    if(proof.revision!==b.expectedRevision)throw stale();
    await readable(proof);
    const latest=await staffProof(tx,actor,x,false);
    if(!isDeepStrictEqual(latest.proof,proof))throw stale();
    const [stage]=await tx.$queryRaw<{finalRevision:number}[]>`INSERT INTO "NativePbcPdfStage"
      ("uploadId","staffUserId","staffSessionId","staffEpoch","expectedRevision","contentSha256","bytesFingerprint",admission,reviewed)
      VALUES(${x}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint,
        ${b.expectedRevision}::int,${proof.contentSha256},${proof.bytesFingerprint},'LOCAL_PDF_READABILITY_V1',true) RETURNING "finalRevision"`;
    if(!stage||stage.finalRevision!==b.expectedRevision+1)throw stale();
    return stageReceipt(tx,a,stage.finalRevision,proof.contentSha256);
  },txOptions));
}
export async function nativePbcPdfDownload(actor:StaffSessionActor,rawId:string){
  const x=parse(uid,rawId);
  return pg(async()=>{
    const read=()=>db.$transaction(async tx=>{
      const data=await staffProof(tx,actor,x,true);
      await stageReceipt(tx,data.a,data.proof.revision,data.proof.contentSha256);
      return data;
    },txOptions);
    const initial=await read(),bytes=await readable(initial.proof),last=await read();
    if(!isDeepStrictEqual(initial,last))throw stale();
    await requireCleanClientFile(Buffer.from(bytes));
    return {id:x,fileName:fileName.parse(last.a.fileName),bytes,sha256:last.proof.contentSha256};
  });
}
type Latest=NonNullable<Awaited<ReturnType<typeof latestUpload>>>;
const decisionInput=z.discriminatedUnion('decision',[
  z.strictObject({decision:z.literal('ACCEPTED'),contentSha256:suppliedHash,reviewed:z.literal(true)}),
  z.strictObject({decision:z.literal('RETURNED'),contentSha256:suppliedHash,reviewed:z.literal(true),reason:z.string().trim().min(5).max(2000)}),
]);
/**
 * The named reviewer accepts the checked file as evidence or sends it back (docs/parity D-P99). An accepted file passes the same
 * steps as a file that staff upload: virus scan, check for active content, storage with the firm's provider, one document version.
 */
export async function nativePbcPdfDecide(actor:StaffSessionActor,rawId:string,raw:unknown){
  const x=parse(uid,rawId),input=parse(decisionInput,raw);
  const read=()=>pg(()=>db.$transaction(async tx=>({...await staffProof(tx,actor,x,true),
    decided:await tx.pbcDocumentDecision.findUnique({where:{uploadId:x}})}),txOptions));
  const {a,proof,decided}=await read();
  if(proof.contentSha256!==input.contentSha256)throw stale();
  const same=(row:{decision:string;reason:string|null})=>row.decision===input.decision&&(input.decision==='ACCEPTED'||row.reason===input.reason);
  if(decided){if(same(decided))return {value:decided.documentId};throw new UiError(400,'gate.blocked','This file has its decision already. Refresh the request.');}
  const documentId=input.decision==='ACCEPTED'?await fileDocument(actor,a,await readable(proof)):null;
  return pg(()=>db.$transaction(async tx=>{
    const {proof:now}=await staffProof(tx,actor,x,true);
    if(!isDeepStrictEqual(now,proof))throw stale();
    const row=await tx.pbcDocumentDecision.create({data:{...scope(a),uploadId:x,pbcRequestId:a.pbcRequestId,contentSha256:proof.contentSha256,
      decision:input.decision,reason:input.decision==='RETURNED'?input.reason:null,documentId,
      actorUserId:actor.userId,actorSessionId:actor.sessionId,actorEpoch:BigInt(actor.generation)}});
    await tx.auditEvent.create({data:{engagementId:a.engagementId,actorId:actor.userId,action:'CLIENT_DOCUMENT_'+input.decision,
      resourceType:'PbcDocumentDecision',resourceId:x,payload:{pbcRequestId:a.pbcRequestId,contentSha256:proof.contentSha256,documentId}}});
    return {value:row.documentId};
  },txOptions));
}
/** An attempt that was stored but not recorded is taken up again, so a repeated click files one document. */
async function fileDocument(actor:StaffSessionActor,a:NativePbcPdfUpload,content:Buffer){
  const filed=await db.documentUploadSession.findFirst({where:{...scope(a),actorId:actor.userId,status:'FINALIZED',expectedSha256:a.declaredSha256,
    originalFilename:a.fileName,finalizedAt:{gt:a.createdAt},document:{pbcDecision:null}},orderBy:{finalizedAt:'desc'},select:{documentId:true}});
  if(filed?.documentId)return filed.documentId;
  try{
    const {id}=await initiateDocumentUpload(actor.userId,{engagementId:a.engagementId,category:'03_Fieldwork & Testing',filename:a.fileName,
      contentType:'application/pdf',sizeBytes:content.length,expectedSha256:a.declaredSha256});
    await receiveDocumentUpload(actor.userId,id,{filename:a.fileName,mimetype:'application/pdf',file:(async function*(){yield content;})()});
    return (await finalizeDocumentUpload(actor.userId,id)).documentId;
  }catch(error){
    // The page shows the text of a 400. Everything here names a reason the reviewer can act on.
    if(error instanceof HttpException&&!(error instanceof UiError)&&[400,409,503].includes(error.getStatus()))
      throw new UiError(400,'gate.blocked',error.message==='Engagement does not permit uploads in its current state'
        ?'Documents are filed during fieldwork. Accept this one when fieldwork has started.':error.message);
    throw error;
  }
}
function summary(a:Latest,v:z.output<typeof state>,staff:boolean){
  const decided=a.stage?.decision;
  return {uploadIntentId:a.id,pbcRequestId:a.pbcRequestId,fileName:fileName.parse(a.fileName),contentType:'application/pdf' as const,
    state:v.state,receivedByteCount:v.receivedByteCount,declaredByteCount:a.declaredByteCount,revision:v.revision,
    sha256:a.declaredSha256,canComplete:staff&&v.state==='CHUNKING'&&v.receivedByteCount===a.declaredByteCount,
    canDownload:staff&&v.state==='STAGED',canDecide:staff&&v.state==='STAGED'&&!decided,transferDispatchEnabled:false as const,
    decision:decided?{decision:decided.decision,reason:decided.reason,decidedAt:decided.decidedAt.toISOString(),documentId:staff?decided.documentId:null}:null};
}
export async function nativePbcPdfPortalProjection(tx:Tx,p:NativeSharedPbcEvent,c:AcceptedPortalTerms,s:Session) {
  if(!await reviewerEligible(tx,p))return {};
  await currentParticipant(tx,p,c,s);
  const found=await latestUpload(tx,p),a=found?.portalUserId===s.portalUserId?found:null;
  const v=a?await clientStatus(tx,a.id,s):null;
  return {nativeLocalPbcPdfAvailable:true as const,attachmentsAvailable:true as const,
    canUpload:v===null||v.state!=='STAGED'||a?.stage?.decision?.decision==='RETURNED',localPdfUpload:a&&v?summary(a,v,false):null};
}
export async function nativePbcPdfStaffProjection(tx:Tx,p:NativeSharedPbcEvent,actor:StaffSessionActor) {
  if(!actor.staff||p.reviewerUserId!==actor.userId||!await reviewerEligible(tx,p))return {};
  const a=await latestUpload(tx,p);
  const {firmId:f,clientId:c,engagementId:g}=p;
  await tx.$queryRaw`SELECT native_pbc_pdf_reviewer(${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,
    ${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint,${p.id}::uuid)::text`;
  if(!a)return {nativeLocalPbcPdfAvailable:true as const,attachmentsAvailable:true as const,localPdfUpload:null};
  const [row]=await tx.$queryRaw<{v:unknown}[]>`SELECT native_pbc_pdf_staff_summary(${a.id}::uuid,${f}::uuid,
    ${actor.userId}::uuid,${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint) AS v`;
  return {nativeLocalPbcPdfAvailable:true as const,attachmentsAvailable:true as const,localPdfUpload:summary(a,state.parse(row?.v),true)};
}

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { DOCX_CONTENT_TYPE } from '../../platform/docx.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork, packageContext } from '../fieldwork/public.js';
import { packageReviewContext } from './cash-review.js';
import { presentationContext } from './package-presentation.js';
import { currentStatementPin } from './statement-pins.js';
import { statementHash } from './statement-json.js';

const formats=['pdf','docx','xlsx'] as const;
type Format=typeof formats[number];
const sha=z.string().regex(/^[0-9a-f]{64}$/);
const guid=z.uuid().toLowerCase().refine(v=>v!=='00000000-0000-0000-0000-000000000000');
const selection=z.strictObject({layoutVersionId:guid.nullish(),
  format:z.string().trim().toLowerCase().pipe(z.enum(formats)).nullish()});
const blocked=()=>new UiError(409,'gate.blocked','A current independently approved retained composition is required.');
const stale=()=>new UiError(409,'revision.stale','The reviewed composition or source is no longer current.');
const invalid=()=>new UiError(400,'request.invalid','Select an exact PDF, Word, or Excel format and current layout.');
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

async function currentFinal(actor:StaffSessionActor,packageId:string,layoutVersionId?:string|null,format?:Format){
  return db.$transaction(tx=>reviewedComposition(tx,actor,packageId,layoutVersionId,format),{timeout:20_000});
}

// Reuse the caller's transaction and period locks for a selected group component.
export async function componentReviewDecision(tx:Prisma.TransactionClient,actor:StaffSessionActor,packageId:string){
  try{
    const {version}=await reviewedComposition(tx,actor,packageId);
    return version.currentPartnerApprovalId;
  }catch(e){
    if(e instanceof UiError&&[400,403,409].includes(e.getStatus()))return null;
    throw e;
  }
}

async function reviewedComposition(tx:Prisma.TransactionClient,actor:StaffSessionActor,packageId:string,layoutVersionId?:string|null,format?:Format){
    const {scope}=await packageReviewContext(actor,packageId,tx);
    await lockPeriodWork(tx,actor,scope);
    await requireStaffSession(tx,actor);
    // Never walk backwards to an older sealed composition, even if it was approved.
    const selected=await tx.statementComposition.findFirst({
      where:{pin:{packageId,package:{build:scope}}},
      orderBy:[{selectedAt:'desc'},{id:'desc'}],
      include:{pin:{include:{
        predecessor:{include:{contentReviews:{orderBy:{sequence:'desc'},take:1}}},
        approval:true,
        artifacts:{include:{render:{select:{id:true,pinId:true,format:true,state:true,digest:true}}}},
      }}},
    });
    if(!selected)throw blocked();
    const pin=selected.pin;
    const original=pin.predecessor, approval=pin.approval;
    if(!original||original.packageId!==packageId||original.predecessorId!==null||original.layoutId!==pin.layoutId||
      !approval||approval.id!==original.contentReviews[0]?.id||approval.pinId!==original.id||
      approval.decision!=='APPROVED'||approval.actorId===original.actorId||approval.snapshotHash!==original.snapshotHash||
      digest(original.snapshot)!==original.snapshotHash||!pin.artifacts.some(a=>a.format==='pdf'&&a.promotedFrom===original.id))throw blocked();
    if(layoutVersionId&&layoutVersionId!==pin.layoutId)throw stale();
    let payload:unknown;
    try{payload=JSON.parse(Buffer.from(pin.snapshot).toString('utf8'));}catch{throw stale();}
    if(!z.object({status:z.literal('CANDIDATE')}).safeParse(payload).success)throw blocked();
    const c=await presentationContext(tx,actor,packageId,{});
    if(c.draft.manifest.layoutVersionId!==pin.layoutId)throw stale();
    await packageContext(tx,scope,actor.userId,c.request);
    if(!c.validated||!currentStatementPin(c,pin)||!currentStatementPin(c,original))throw stale();

    const stage=async(name:string)=>tx.packageDecision.findFirst({where:{packageId,compositionId:selected.id,stage:name},orderBy:{sequence:'desc'}});
    const management=await stage('MANAGEMENT_APPROVAL');
    const accounting=await stage('ACCOUNTING_REVIEW');
    const partner=await stage('PARTNER_APPROVAL');
    const tail=await tx.packageDecision.findFirst({where:{packageId},orderBy:{sequence:'desc'},select:{id:true}});
    if(management?.decision!=='APPROVED'||accounting?.decision!=='APPROVED'||partner?.decision!=='APPROVED'||
      !(management.sequence<accounting.sequence && accounting.sequence<partner.sequence)||
      !accounting.actorId||!partner.actorId||accounting.actorId===partner.actorId||
      accounting.evidenceMode!=='SIGNED_IN'||partner.evidenceMode!=='SIGNED_IN'||tail?.id!==partner.id)throw blocked();

    if(pin.artifacts.length!==formats.length)throw stale();
    const Formats=formats.map(Format=>{
      const a=pin.artifacts.find(x=>x.format===Format);
      if(!a||a.renderId!==a.render.id||a.render.pinId!==pin.id||a.render.format!==Format||
        a.render.state!=='COMPLETED'||!sha.safeParse(a.render.digest).success)throw stale();
      return {Format,ArtifactId:a.renderId,ArtifactSha256Hex:a.render.digest!};
    });
    if(statementHash({Version:'statement-composition.v1',PresentationRevisionId:pin.id,
      PackageCalculationHash:c.metadata.packageCalculationHash,Formats})!==selected.manifestDigest)throw stale();

    const basis={presentationRevisionId:pin.id,compositionId:selected.id,compositionManifestDigest:selected.manifestDigest,
      layoutVersionId:pin.layoutId,formats:Formats.map(x=>({format:x.Format,sha256:x.ArtifactSha256Hex}))};
    const files=Formats.map(f=>f.ArtifactId);
    const version={basis,files,currentPartnerApprovalId:partner.id,currentAccountingReviewId:accounting.id,
      currentManagementApprovalId:management.id,approvalId:approval.id,revisionHash:pin.revisionHash};
    if(!format)return {version,bytes:null};
    const asset=Formats.find(a=>a.Format===format)!;
    const saved=await tx.statementRender.findFirst({where:{id:asset.ArtifactId,state:'COMPLETED',pinId:pin.id,format},
      select:{bytes:true,digest:true}});
    if(!saved?.bytes?.length||saved.digest!==asset.ArtifactSha256Hex||digest(saved.bytes)!==asset.ArtifactSha256Hex)throw stale();
    await requireStaffSession(tx,actor);
    return {version,bytes:Buffer.from(saved.bytes)};
}
export async function nativeFinalPresentationExportHint(actor:StaffSessionActor,packageId:string,query:unknown){
  const input=z.strictObject({layoutVersionId:guid.optional()}).safeParse(query);
  if(!input.success)return null;
  try{
    const first=await currentFinal(actor,packageId,input.data.layoutVersionId);
    const last=await currentFinal(actor,packageId,input.data.layoutVersionId);
    return isDeepStrictEqual(first.version,last.version)?last.version.basis:null;
  }catch(e){
    if(e instanceof UiError&&[400,403,409].includes(e.getStatus()))return null;
    throw e;
  }
}
export async function exportFinalStatementPresentation(actor:StaffSessionActor,packageId:string,body:unknown){
  const input=selection.safeParse(body??{});
  if(!input.success)throw invalid();
  const {layoutVersionId,format='pdf'}=input.data;
  const chosen=format??'pdf';
  const first=await currentFinal(actor,packageId,layoutVersionId,chosen);
  const last=await currentFinal(actor,packageId,layoutVersionId,chosen);
  if(!first.bytes||!last.bytes||!isDeepStrictEqual(first.version,last.version)||!first.bytes.equals(last.bytes))throw stale();
  const {basis}=last.version;
  const selected=basis.formats.find(f=>f.format===chosen);
  if(!selected)throw stale();
  return {bytes:last.bytes,digest:selected.sha256,presentationRevisionId:basis.presentationRevisionId,
    compositionId:basis.compositionId,manifestDigest:basis.compositionManifestDigest,
    contentType:chosen==='pdf'?'application/pdf':chosen==='docx'?DOCX_CONTENT_TYPE:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    format:chosen,name:'auditsphere-statement-presentation-'+packageId+'-'+basis.presentationRevisionId.replaceAll('-','')+'.'+chosen};
}

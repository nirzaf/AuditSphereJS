import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { financeIdentity,requirePortalCsrf,type PortalFinanceGrant } from '../../platform/portal-auth.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { renderDeliverableDocx } from '../../platform/deliverable-docx.js';
import { requireNativePortalTerms } from '../commercial/public.js';
import { completionWrite,type CompletionTx } from './completion-authority.js';
import { currentDifferencePlanning } from './native-audit-differences.js';

export const NATIVE_REPRESENTATION_TEST_POLICY=Symbol('NATIVE_REPRESENTATION_TEST_POLICY');
export type NativeRepresentationTestPolicy={readonly policyId:string};
export const representationMime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const representationKind='REPRESENTATION_LETTER';
export const representationTitle='Unsigned representation letter draft';
export const representationMessage='Unsigned representation-letter draft generated for review. Not signed, released or audited for whole-engagement completeness.';
const flags={nativePreIssueRepresentationOnly:true,wholeAuditCurrentnessVerified:false,signed:false,released:false} as const;
const maxBytes=524_288;
const format=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
 .refine(v=>v!=='00000000-0000-0000-0000-000000000000');
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const version=z.union([z.number().int().min(1).max(100),z.string().regex(/^(?:[1-9][0-9]?|100)$/)]).transform(String);
const epoch=z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(v=>BigInt(v)<=9223372036854775807n);
const empty=z.strictObject({});
const text=(n:number)=>z.string().min(1).max(n).refine(x=>x.trim()===x&&!/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/.test(x));
const f6=z.string().regex(/^-?(?:0|[1-9][0-9]{0,22})\.[0-9]{6}$/);
const shape={kind:z.literal(representationKind),requestId:format};
const proofs={reviewed:z.literal(true),reviewBasis:digest,expectedRequestHash:digest};
const draft=z.strictObject(shape),draftAction=draft.extend(proofs);
const share=z.strictObject({...shape,mandateId:format}),shareAction=share.extend(proofs);
const receiptQuery=z.strictObject({action:z.enum(['DRAFT','SHARE']),requestHash:digest});
const acknowledgement=z.strictObject({sha256:digest,reviewed:z.literal(true)});
const invalid=()=>new UiError(400,'request.invalid');
const unavailable=()=>new UiError(404,'not.found');
const denied=()=>new UiError(403,'scope.denied');
const stale=()=>new UiError(409,'revision.stale');
const blocked=()=>new UiError(409,'gate.blocked');
type Actor=StaffSessionActor;
type Tx=CompletionTx;
type Fixture=NativeRepresentationTestPolicy|undefined;
type Action='DRAFT'|'SHARE';
const sha=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex');
function input<S extends z.ZodType>(schema:S,v:unknown):z.output<S>{
 const p=schema.safeParse(v);if(!p.success)throw invalid();return p.data;
}
function output<S extends z.ZodType>(schema:S,v:unknown):z.output<S>{
 const p=schema.safeParse(v);if(!p.success)throw blocked();return p.data;
}
function exactPolicy(f:Fixture){
 if(process.env.NODE_ENV!=='test'||!f||!format.safeParse(f.policyId).success)throw unavailable();
 return f.policyId;
}
async function sql<T>(tx:Tx,q:Prisma.Sql):Promise<T>{
 const [r]=await tx.$queryRaw<{v:T}[]>(q);if(!r)throw blocked();return r.v;
}
async function pg<T>(f:()=>Promise<T>){
 try{return await f();}catch(e){
  if(e instanceof UiError)throw e;
  const x=e as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
  switch(x?.meta?.driverAdapterError?.cause?.originalCode??x?.meta?.code??x?.code){
   case '42501':throw denied();
   case 'P0002':throw unavailable();
   case '22023':case '22P02':case '22003':throw invalid();
   case '23514':case '54000':throw blocked();
   case '23505':case 'P2002':throw new UiError(409,'idempotency.conflict');
   case '40001':case '40P01':case '55P03':case 'P2034':throw stale();
   default:throw e;
  }
 }
}
const actorId=(a:Actor)=>{if(!a.staff||!epoch.safeParse(a.generation).success)throw denied();};
const location=z.object({firmId:format,clientId:format,engagementId:format});
async function staffLocation(a:Actor,p:string,d:string){
 actorId(a);await requireStaffSession(db,a);
 const v=await pg(()=>sql(db,Prisma.sql`SELECT public.native_representation_locator(
   ${p}::uuid,'STAFF_DRAFT'::text,${d}::uuid,${a.userId}::uuid,${a.firmId}::uuid) v`));
 if(v===null)throw denied();
 const g=output(location,v);if(g.firmId!==a.firmId)throw denied();return g;
}
function staff<T>(a:Actor,p:string,g:string,fn:(tx:Tx,k:Prisma.Sql)=>Promise<T>,known?:z.output<typeof location>,checkPlanning=true){
 actorId(a);
 return pg(()=>completionWrite(a,g,async(tx,ctx)=>{
  if(known&&(known.clientId!==ctx.scope.clientId||known.engagementId!==g||known.firmId!==ctx.scope.firmId))throw denied();
  const k=Prisma.sql`${ctx.scope.firmId}::uuid,${ctx.scope.clientId}::uuid,${g}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,
    ${BigInt(a.generation)}::bigint,${p}::uuid`;
  const value=await fn(tx,k);
  if(checkPlanning&&(ctx.obstacle||!await currentDifferencePlanning(tx,ctx)))throw blocked();
  return value;
 }));
}
type ReadMode='ROOT'|'RENDER'|'STAFF_DOWNLOAD'|'RECEIPT_DRAFT'|'RECEIPT_SHARE';
const staffRead=<T>(tx:Tx,k:Prisma.Sql,mode:ReadMode,s:string|null=null,r:string|null=null,h:string|null=null)=>
 sql<T>(tx,Prisma.sql`SELECT public.native_representation_staff_read(${k},${mode}::text,${s}::uuid,${r}::uuid,${h}::text) v`);
const termsProof=z.object({termsDigest:digest,termsVersion:text(80)});
function currentTerms(raw:unknown){
 const p=output(termsProof,raw),t=process.env.NATIVE_PORTAL_TERMS_TEXT;
 if(!t||Buffer.byteLength(t,'utf8')>65536||sha(t)!==process.env.NATIVE_PORTAL_TERMS_SHA256||
  p.termsDigest!==process.env.NATIVE_PORTAL_TERMS_SHA256||p.termsVersion!==process.env.NATIVE_PORTAL_TERMS_VERSION)throw denied();
 return p;
}
const section=z.strictObject({heading:text(200),paragraphs:z.array(text(2000)).min(1).max(12)});
const renderProof=z.object({
 sourceModel:z.object({firmName:text(400),clientName:text(400),periodStart:z.iso.date(),periodEnd:z.iso.date(),currency:z.string().regex(/^[A-Z]{3}$/),
  materialityAssessmentId:format,differenceAssessmentId:format,differenceReviewId:format,differencePopulationHash:digest,differenceRatificationId:format,
  uncorrectedCount:z.coerce.number().int().min(1).max(500),grossUncorrected:f6,netUncorrected:f6,
  approvedTemplateSections:z.array(section).min(1).max(10)}).passthrough(),
 templateText:text(16000),templateSha256:digest,sourceDigest:digest,version,artifactDate:z.iso.date(),
});
async function render(tx:Tx,k:Prisma.Sql,r:string){
 const v=output(renderProof,await staffRead(tx,k,'RENDER'));
 let parsed:unknown;try{parsed=JSON.parse(v.templateText);}catch{throw blocked();}
 if(sha(v.templateText)!==v.templateSha256||!isDeepStrictEqual(parsed,v.sourceModel.approvedTemplateSections))throw blocked();
 const {firmName,clientName,periodEnd,currency,grossUncorrected,netUncorrected}=v.sourceModel;
 const b=renderDeliverableDocx({firmName,title:representationTitle,
  reference:'representation-letter-'+r+'-v'+v.version,date:new Date(v.artifactDate+'T00:00:00.000Z'),
  addressedTo:'The authorized representative for '+clientName,
  sections:[
   {heading:'Unsigned pre-issue draft for review',paragraphs:[
    'Period ended '+periodEnd+'. This draft is limited to the approved accounting source and the independently reviewed uncorrected differences recorded for this scope.',
    'No audit opinion, signature, verification, whole-audit completeness statement or release is included.',
   ]},
   ...v.sourceModel.approvedTemplateSections,
   {heading:'Recorded uncorrected differences in this draft scope',
    paragraphs:['Gross recorded amount: '+grossUncorrected+' '+currency+'.','Net signed amount: '+netUncorrected+' '+currency+'.']},
  ],
 });
 if(b.byteLength<200||b.byteLength>maxBytes)throw blocked();
 return {bytes:b,sha:sha(b),v};
}
const receipt=z.object({action:z.enum(['DRAFT','SHARE']),requestId:format,requestHash:digest,reviewBasis:digest,
 sourceDigest:digest,deliverableId:format,reviewId:format.nullable(),artifactSha256:digest,version,
 actorUserId:format,actorEpoch:epoch,engagementId:format,mandateId:format.nullable()});
const preview=z.object({action:z.enum(['DRAFT','SHARE']),requestId:format,requestHash:digest,reviewBasis:digest,
 sourceDigest:digest,deliverableId:format,artifactSha256:digest,version,actorUserId:format,actorEpoch:epoch,engagementId:format,
 fileName:text(100),byteCount:z.number().int().min(200).max(maxBytes),
 mandateId:format.nullable().optional(),recipientLabel:text(400).nullable().optional(),templateSha256:digest.optional(),artifactDate:z.iso.date().optional()});
const fileName=(id:string,v:string)=>'representation-letter-'+id+'-v'+v+'.docx';
function presentPreview(a:Action,r:string,g:string,actor:Actor,raw:unknown,d:string|null,m:string|null,b:Awaited<ReturnType<typeof render>>|null){
 const p=output(preview,raw);
 if(p.action!==a||p.requestId!==r||p.actorUserId!==actor.userId||p.actorEpoch!==actor.generation||p.engagementId!==g||p.fileName!==fileName(p.deliverableId,p.version)||
    (a==='DRAFT'&&(!b||p.deliverableId!==r||p.artifactSha256!==b.sha||p.byteCount!==b.bytes.byteLength||
      p.sourceDigest!==b.v.sourceDigest||p.version!==b.v.version||p.templateSha256!==b.v.templateSha256||p.artifactDate!==b.v.artifactDate))||
    (a==='SHARE'&&(p.deliverableId!==d||p.mandateId!==m||!p.recipientLabel)))throw stale();
 if(a==='SHARE')currentTerms(raw);
 return {value:{...flags,...p,engagementId:g,kind:representationKind,canProceed:true,
  ...(b?{clientName:b.v.sourceModel.clientName,periodStart:b.v.sourceModel.periodStart,periodEnd:b.v.sourceModel.periodEnd,
    currency:b.v.sourceModel.currency,materialityAssessmentId:b.v.sourceModel.materialityAssessmentId,
    differenceAssessmentId:b.v.sourceModel.differenceAssessmentId,differenceReviewId:b.v.sourceModel.differenceReviewId,
    differencePopulationHash:b.v.sourceModel.differencePopulationHash,differenceRatificationId:b.v.sourceModel.differenceRatificationId,
    uncorrectedCount:b.v.sourceModel.uncorrectedCount,grossUncorrected:b.v.sourceModel.grossUncorrected,
    netUncorrected:b.v.sourceModel.netUncorrected,templateSha256:b.v.templateSha256,approvedTemplateSections:b.v.sourceModel.approvedTemplateSections}:{})}};
}
function presentReceipt(v:unknown,a:Actor,g:string,r:string,lane:Action,h:string){
 const p=output(receipt,v);
 if(p.action!==lane||p.requestId!==r||p.requestHash!==h||p.actorUserId!==a.userId||p.actorEpoch!==a.generation||
  p.engagementId!==g||(p.action==='DRAFT'?(p.reviewId!==null||p.mandateId!==null||p.deliverableId!==r):p.reviewId===null||p.mandateId===null))throw stale();
 return {...flags,kind:representationKind,...p};
}
function params(k:Prisma.Sql,a:Action,r:string,d:string|null,m:string|null,b:Uint8Array|null){
 return Prisma.sql`${k},${a}::text,${r}::uuid,${d}::uuid,${m}::uuid,${b}::bytea`;
}
const stateModel=z.object({
 nativePreIssueRepresentationOnly:z.literal(true),engagementId:format,canPrepare:z.boolean(),canShare:z.boolean(),sourceDigest:digest.nullable(),
 mandate:termsProof.extend({mandateId:format,recipientLabel:text(400)}).nullable(),
 drafts:z.array(z.object({deliverableId:format,version,artifactSha256:digest,sourceDigest:digest,current:z.boolean(),
  reviewId:format.nullable(),acknowledgedAt:z.string().nullable(),preparedByMe:z.boolean(),fileName:text(100),byteCount:z.number().int().min(200).max(maxBytes)})).max(100),
});
export function nativeRepresentationState(a:Actor,f:Fixture,g0:unknown,q:unknown){
 const p=exactPolicy(f),g=input(format,g0);input(empty,q);
 return staff(a,p,g,async(tx,k)=>{
  const s=output(stateModel,await staffRead(tx,k,'ROOT'));
  if(s.engagementId!==g||s.drafts.some(d=>d.fileName!==fileName(d.deliverableId,d.version)))throw stale();
  if(s.mandate)currentTerms(s.mandate);
  const mandate=s.mandate?{mandateId:s.mandate.mandateId,recipientLabel:s.mandate.recipientLabel}:null;
  return {...s,mandate,...flags,kind:representationKind,drafts:s.drafts.map(d=>({...d,
   canShare:s.canShare&&d.current&&!d.preparedByMe&&d.reviewId===null,
   downloadPath:d.current?'/api/ui/deliverables/'+d.deliverableId+'/native-representation/download':null}))};
 });
}
export function nativeRepresentationDraft(a:Actor,f:Fixture,g0:unknown,raw:unknown,apply:boolean,q:unknown={}){
 const p=exactPolicy(f),g=input(format,g0);input(empty,q);
 const x=apply?input(draftAction,raw):null;
 const r=x?.requestId??input(draft,raw).requestId;
 return staff(a,p,g,async(tx,k)=>{
  if(x){
   const prior=await staffRead(tx,k,'RECEIPT_DRAFT',null,r,x.expectedRequestHash);
   if(prior!==null){
    const stored=presentReceipt(prior,a,g,r,'DRAFT',x.expectedRequestHash);
    if(stored.reviewBasis!==x.reviewBasis)throw new UiError(409,'idempotency.conflict');
    return {value:{deliverableId:stored.deliverableId,message:representationMessage}};
   }
  }
  const b=await render(tx,k,r),args=params(k,'DRAFT',r,null,null,b.bytes);
  const v0=await sql(tx,Prisma.sql`SELECT public.native_representation_preview(${args}) v`);
  const ready=presentPreview('DRAFT',r,g,a,v0,null,null,b);
  if(!x)return ready;
  if(ready.value.reviewBasis!==x.reviewBasis||ready.value.requestHash!==x.expectedRequestHash)throw stale();
  const v=await sql(tx,Prisma.sql`SELECT public.native_representation_command(
   ${args},${x.reviewBasis}::text,${x.expectedRequestHash}::text,true) v`);
  const stored=presentReceipt(v,a,g,r,'DRAFT',x.expectedRequestHash);
  if(stored.reviewBasis!==x.reviewBasis||stored.artifactSha256!==b.sha||stored.sourceDigest!==b.v.sourceDigest)throw stale();
  return {value:{deliverableId:stored.deliverableId,message:representationMessage}};
 });
}
export async function nativeRepresentationShare(a:Actor,f:Fixture,d0:unknown,raw:unknown,apply:boolean,q:unknown={}){
 const p=exactPolicy(f),d=input(format,d0);input(empty,q);
 const action=apply?input(shareAction,raw):null,x=action??input(share,raw),g=await staffLocation(a,p,d);
 return staff(a,p,g.engagementId,async(tx,k)=>{
  const root=output(stateModel,await staffRead(tx,k,'ROOT'));
  if(!root.mandate||root.mandate.mandateId!==x.mandateId)throw denied();
  currentTerms(root.mandate);
  const r=x.requestId,args=params(k,'SHARE',r,d,x.mandateId,null);
  if(!action){
   const v=await sql(tx,Prisma.sql`SELECT public.native_representation_preview(${args}) v`);
   return presentPreview('SHARE',r,g.engagementId,a,v,d,x.mandateId,null);
  }
  const v=await sql(tx,Prisma.sql`SELECT public.native_representation_command(
   ${args},${action.reviewBasis}::text,${action.expectedRequestHash}::text,true) v`);
  currentTerms(v);
  const stored=presentReceipt(v,a,g.engagementId,r,'SHARE',action.expectedRequestHash);
  if(stored.deliverableId!==d||stored.mandateId!==x.mandateId||stored.reviewBasis!==action.reviewBasis)throw stale();
  return {value:stored.reviewId};
 },g);
}
export function nativeRepresentationReceipt(a:Actor,f:Fixture,g0:unknown,r0:unknown,q:unknown){
 const p=exactPolicy(f),g=input(format,g0),r=input(format,r0),x=input(receiptQuery,q);
 return staff(a,p,g,async(tx,k)=>{
  const mode=x.action==='DRAFT'?'RECEIPT_DRAFT':'RECEIPT_SHARE';
  const v=await staffRead(tx,k,mode,null,r,x.requestHash);
  return {...flags,found:v!==null,receipt:v===null?null:presentReceipt(v,a,g,r,x.action,x.requestHash)};
 },undefined,false);
}
const binary=z.object({fileName:text(100),byteCount:z.number().int().min(200).max(maxBytes),
 artifactSha256:digest,contentBase64:z.string().max(Math.ceil(maxBytes/3)*4+50_000)});
function bytes(v:unknown,expected?:string){
 const b=output(binary,v),enc=b.contentBase64.replace(/\n/g,''),content=Buffer.from(enc,'base64');
 const name=/^representation-letter-([0-9a-f-]{36})-v([1-9][0-9]{0,2})\.docx$/.exec(b.fileName);
 if(!name||!format.safeParse(name[1]).success||!version.safeParse(name[2]).success||(expected&&name[1]!==expected)||
  enc!==content.toString('base64')||content.length!==b.byteCount||sha(content)!==b.artifactSha256||
  content[0]!==0x50||content[1]!==0x4b||content[2]!==3||content[3]!==4)throw stale();
 return {content,fileName:b.fileName,sha256:b.artifactSha256};
}
export async function nativeRepresentationStaffDownload(a:Actor,f:Fixture,d0:unknown,q:unknown){
 const p=exactPolicy(f),d=input(format,d0);input(empty,q);
 const g=await staffLocation(a,p,d);
 return staff(a,p,g.engagementId,async(tx,k)=>bytes(await staffRead(tx,k,'STAFF_DOWNLOAD',d),d),g);
}
type Grant=PortalFinanceGrant;
type PortalMode='LIST'|'DOWNLOAD'|'ACK';
const grantKey=(s:Grant)=>[s.id,s.version,s.firmId,s.clientId,s.engagementId].join(':');
async function portal<T>(token:string,p:string,mode:PortalMode,w:string|null,h:string|null,csrf:string|null,
 project:(value:unknown,g:Grant)=>T){
 if(csrf!==null){try{await requirePortalCsrf(token,csrf);}catch{throw new UiError(403,'csrf.invalid');}}
 return pg(()=>db.$transaction(async tx=>{
  const first=await financeIdentity(tx,token);
  await requireNativePortalTerms(tx,first.grants,first.session.portalUserId);
  const grant=first.grants[0];if(!grant||first.grants.length!==1)throw denied();
  const {firmId,clientId,engagementId}=grant,u=first.session.portalUserId,s=first.session.id;
  if(csrf!==null){
   const check=await tx.portalSession.findFirst({where:{id:s,portalUserId:u,csrfHash:sha(csrf),revokedAt:null,
    expiresAt:{gt:new Date()},mustChangePassword:false},select:{id:true}});
   if(!check)throw new UiError(403,'csrf.invalid');
  }
  const key=Prisma.sql`${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${u}::uuid,${s}::uuid,${p}::uuid`;
  if(mode==='ACK'){
   const list=await sql(tx,Prisma.sql`SELECT public.native_representation_portal(${key},NULL::uuid,'LIST'::text,NULL::text,NULL::boolean) v`);
   currentTerms(list);
   if(!output(portalDocs,list).documents.some(x=>x.reviewId===w&&x.artifactSha256===h))throw stale();
  }
  const v=await sql(tx,Prisma.sql`SELECT public.native_representation_portal(${key},${w}::uuid,${mode}::text,${h}::text,${mode==='ACK'?true:null}::boolean) v`);
  if(mode!=='ACK')currentTerms(v);
  const after=await financeIdentity(tx,token);
  await requireNativePortalTerms(tx,after.grants,after.session.portalUserId);
  const next=after.grants[0];
  if(!next||after.grants.length!==1||after.session.id!==s||after.session.portalUserId!==u||grantKey(next)!==grantKey(grant))throw denied();
  return project(v,grant);
 },{isolationLevel:'ReadCommitted',maxWait:5000,timeout:20000}));
}
const portalDocs=z.object({engagementId:format,documents:z.array(z.object({
 reviewId:format,deliverableId:format,version,fileName:text(100),byteCount:z.number().int().min(200).max(maxBytes),
 artifactSha256:digest,acknowledgedAt:z.string().nullable(),
})).max(50)});
export function nativeRepresentationClientList(token:string,f:Fixture,q:unknown){
 const p=exactPolicy(f);input(empty,q);
 return portal(token,p,'LIST',null,null,null,(raw,g)=>{
  const v=output(portalDocs,raw);
  if(v.engagementId!==g.engagementId||v.documents.some(d=>d.fileName!==fileName(d.deliverableId,d.version)))throw stale();
  return {...flags,engagementId:v.engagementId,documents:v.documents.map(d=>({...d,kind:representationKind,title:representationTitle,
   downloadPath:'/api/ui/portal/native-representations/'+d.reviewId+'/download'})),signedLetters:null,bundles:null};
 });
}
export function nativeRepresentationClientDownload(token:string,f:Fixture,w0:unknown,q:unknown){
 const p=exactPolicy(f),w=input(format,w0);input(empty,q);
 return portal(token,p,'DOWNLOAD',w,null,null,v=>bytes(v));
}
export function nativeRepresentationAck(token:string,csrf:string,f:Fixture,w0:unknown,b:unknown,q:unknown){
 const p=exactPolicy(f),w=input(format,w0),x=input(acknowledgement,b);input(empty,q);
 return portal(token,p,'ACK',w,x.sha256,csrf,v=>{if(v!==true)throw stale();return {value:true};});
}

import {createHash} from 'node:crypto';
import {z} from 'zod';
import {Prisma} from '../../generated/prisma/client.js';
import {db} from '../../platform/db.js';
import {financeIdentity,requirePortalCsrf,type PortalFinanceGrant} from '../../platform/portal-auth.js';
import type {StaffSessionActor} from '../../platform/staff-session.js';
import {requireStaffSession} from '../../platform/staff-session-lock.js';
import {inspectReadability} from '../../platform/pdf-readability.js';
import {UiError} from '../../platform/ui-errors.js';
import {requireNativePortalTerms} from '../commercial/public.js';
import {completionWrite,type CompletionTx} from './completion-authority.js';
import {REPRESENTATION_PDF_MAX} from './native-representation-scan-multipart.js';

export const NATIVE_REPRESENTATION_SCAN_TEST_POLICY=Symbol('NATIVE_REPRESENTATION_SCAN_TEST_POLICY');
export type NativeRepresentationScanTestPolicy={readonly policyId:string};
const markers={nativeRepresentationScanOnly:true,syntheticOnly:true,cryptographicSignatureVerified:false,signedByApplication:false,released:false} as const;
type Tx=CompletionTx;
type Pilot=NativeRepresentationScanTestPolicy|undefined;
type Actor=StaffSessionActor;
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
 .refine(v=>v!=='00000000-0000-0000-0000-000000000000');
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const epoch=z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(x=>BigInt(x)<=9223372036854775807n);
const word=(min:number,max:number)=>z.string().trim().min(min).max(max).refine(x=>!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(x));
const signatory=word(2,200);
const count=z.number().int().min(32).max(REPRESENTATION_PDF_MAX);
const empty=z.strictObject({});
const verify=z.strictObject({expectedSha256:hash,reason:word(10,2000),reviewed:z.literal(true)});
const scope=z.object({firmId:uuid,clientId:uuid,engagementId:uuid});
const pdf=z.object({
 fileName:z.string().max(100),contentBase64:z.string().max(Math.ceil(REPRESENTATION_PDF_MAX/3)*4+16),
 scanSha256:hash,byteCount:count,
});
const scan=z.object({
 scanId:uuid,scanSha256:hash,byteCount:count,uploadedAt:z.string(),verificationId:uuid.nullable(),status:z.enum(['PENDING','MANUALLY_VERIFIED']),
 signatory:signatory.optional(),verificationActorUserId:uuid.nullable().optional(),verificationReasonSha256:hash.nullable().optional(),verifiedAt:z.string().nullable().optional(),
});
const state=z.object({
 nativeRepresentationScanOnly:z.literal(true),engagementId:uuid,deliverableId:uuid,reviewId:uuid,letterSha256:hash,scan:scan.nullable(),
 canUpload:z.boolean().optional(),canVerify:z.boolean().optional(),authorizedSignatory:signatory.nullable().optional(),
});
const verifyReceipt=z.object({scanId:uuid,verificationId:uuid,scanSha256:hash,status:z.literal('MANUALLY_VERIFIED'),
 verificationActorUserId:uuid,verificationReasonSha256:hash,verifiedAt:z.string()});
const terms=z.object({termsVersion:z.string().min(1).max(80),termsDigest:hash});
const invalid=()=>new UiError(400,'request.invalid');
const hidden=()=>new UiError(404,'not.found');
const denied=()=>new UiError(403,'scope.denied');
const csrfError=()=>new UiError(403,'csrf.invalid');
const stale=()=>new UiError(409,'revision.stale');
const blocked=()=>new UiError(409,'gate.blocked');
const sha=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex');
function input<S extends z.ZodType>(s:S,v:unknown):z.output<S>{
 const check=s.safeParse(v);if(!check.success)throw invalid();return check.data;
}
function output<S extends z.ZodType>(s:S,v:unknown):z.output<S>{
 const check=s.safeParse(v);if(!check.success)throw blocked();return check.data;
}
function profile(f:Pilot){
 if(process.env.NODE_ENV!=='test'||!f||!uuid.safeParse(f.policyId).success)throw hidden();
 return f.policyId;
}
function requireConfiguredTerms(raw:unknown){
 const p=output(terms,raw),t=process.env.NATIVE_PORTAL_TERMS_TEXT;
 if(!t||Buffer.byteLength(t,'utf8')>65536||sha(t)!==process.env.NATIVE_PORTAL_TERMS_SHA256||
  p.termsVersion!==process.env.NATIVE_PORTAL_TERMS_VERSION||p.termsDigest!==process.env.NATIVE_PORTAL_TERMS_SHA256)throw denied();
}
async function pg<T>(run:()=>Promise<T>){
 try{return await run();}catch(e){
  if(e instanceof UiError)throw e;
  const x=e as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
  switch(x?.meta?.driverAdapterError?.cause?.originalCode??x?.meta?.code??x?.code){
   case '42501':throw denied();
   case 'P0002':throw hidden();
   case '22023':case '22P02':case '22003':case '22021':throw invalid();
   case '23514':case '54000':throw blocked();
   case '23505':case 'P2002':throw new UiError(409,'idempotency.conflict');
   case '40001':case '40P01':case '55P03':case 'P2034':throw stale();
   default:throw e;
  }
 }
}
async function one<T>(tx:Tx,k:Prisma.Sql):Promise<T>{
 const [r]=await tx.$queryRaw<{v:T}[]>(k);if(!r)throw blocked();return r.v;
}
function cleanState(raw:unknown,side:'PORTAL'|'STAFF',g:string,d:string){
 const v=output(state,raw),s=v.scan;
 if(v.engagementId!==g||v.deliverableId!==d||
  s&&(s.status==='PENDING')!==(s.verificationId===null)||
  side==='PORTAL'&&(!v.authorizedSignatory||typeof v.canUpload!=='boolean'||v.canUpload&&s!==null)||
  side==='STAFF'&&(typeof v.canVerify!=='boolean'||v.canVerify&&s?.status!=='PENDING'||
   s?.status==='MANUALLY_VERIFIED'&&(!s.verificationActorUserId||!s.verificationReasonSha256||!s.verifiedAt)))throw stale();
 return {...markers,engagementId:g,deliverableId:d,reviewId:v.reviewId,letterSha256:v.letterSha256,
  authorizedSignatory:side==='PORTAL'?v.authorizedSignatory:null,
  canUpload:side==='PORTAL'?v.canUpload===true:false,canVerify:side==='STAFF'?v.canVerify===true:false,
  scan:s?{scanId:s.scanId,scanSha256:s.scanSha256,byteCount:s.byteCount,uploadedAt:s.uploadedAt,status:s.status,verificationId:s.verificationId,
   ...(side==='STAFF'?{signatory:s.signatory,verificationActorUserId:s.verificationActorUserId??null,
    verificationReasonSha256:s.verificationReasonSha256??null,verifiedAt:s.verifiedAt??null}:{})}:null};
}
const exactGrant=(a:PortalFinanceGrant,b:PortalFinanceGrant)=>a.id===b.id&&a.version===b.version&&a.firmId===b.firmId&&a.clientId===b.clientId&&a.engagementId===b.engagementId;
async function portal<T>(token:string,p:string,d:string,csrf:string|null,run:(tx:Tx,k:Prisma.Sql,g:PortalFinanceGrant)=>Promise<T>){
 if(csrf!==null){try{await requirePortalCsrf(token,csrf);}catch{throw csrfError();}}
 return pg(()=>db.$transaction(async tx=>{
  const f=await financeIdentity(tx,token);
  await requireNativePortalTerms(tx,f.grants,f.session.portalUserId);
  const g=f.grants[0],u=f.session.portalUserId,s=f.session.id;
  if(!g||f.grants.length!==1)throw denied();
  if(csrf!==null&&!(await tx.portalSession.findFirst({where:{id:s,portalUserId:u,csrfHash:sha(csrf),
   revokedAt:null,mustChangePassword:false,expiresAt:{gt:new Date()}},select:{id:true}})))throw csrfError();
  const k=Prisma.sql`${g.firmId}::uuid,${g.clientId}::uuid,${g.engagementId}::uuid,${u}::uuid,${s}::uuid,${p}::uuid,${d}::uuid`;
  const value=await run(tx,k,g);
  const a=await financeIdentity(tx,token);
  await requireNativePortalTerms(tx,a.grants,a.session.portalUserId);
  const fresh=a.grants[0];
  if(!fresh||a.grants.length!==1||!exactGrant(g,fresh)||a.session.id!==s||a.session.portalUserId!==u)throw denied();
  return value;
 },{isolationLevel:'ReadCommitted',maxWait:5000,timeout:30_000}));
}
function portalState(tx:Tx,k:Prisma.Sql){
 return one(tx,Prisma.sql`SELECT public.native_representation_scan_portal(${k},'STATE'::text,NULL::text,NULL::text,NULL::bytea) v`);
}
export function nativeRepresentationScanPortalState(token:string,f:Pilot,d0:unknown,query:unknown,csrf:string|null=null){
 const p=profile(f),d=input(uuid,d0);input(empty,query);
 return portal(token,p,d,csrf,async(tx,k,g)=>{
  const v=await portalState(tx,k);requireConfiguredTerms(v);return cleanState(v,'PORTAL',g.engagementId,d);
 });
}
export async function nativeRepresentationScanUpload(token:string,f:Pilot,d0:unknown,csrf:string,
 body:{expectedHash:string;signatory:string;bytes:Buffer}){
 const p=profile(f),d=input(uuid,d0),expected=input(hash,body.expectedHash),who=input(signatory,body.signatory),bytes=body.bytes;
 if(!Buffer.isBuffer(bytes)||bytes.length<32||bytes.length>REPRESENTATION_PDF_MAX||!await inspectReadability(bytes,'pdf-admission'))throw invalid();
 const check=sha(bytes);
 return portal(token,p,d,csrf,async(tx,k,g)=>{
  const v=await portalState(tx,k);requireConfiguredTerms(v);
  const before=cleanState(v,'PORTAL',g.engagementId,d);
  if(before.letterSha256!==expected)throw stale();
  if(before.authorizedSignatory!==who)throw denied();
  // Do not accept stale retries. SQL decides whether the *exact* bytes/signatory are a retained replay.
  const saved=await one(tx,Prisma.sql`SELECT public.native_representation_scan_portal(${k},'UPLOAD'::text,
   ${expected}::text,${who}::text,${bytes}::bytea) v`);
  const afterRaw=await portalState(tx,k);requireConfiguredTerms(afterRaw);
  const after=cleanState(afterRaw,'PORTAL',g.engagementId,d),s=after.scan;
  if(!s||s.scanSha256!==check||s.byteCount!==bytes.length||after.reviewId!==before.reviewId||after.letterSha256!==expected)throw stale();
  const supplied=typeof saved==='string'?saved:saved&&typeof saved==='object'&&'scanId' in saved?saved.scanId:
   saved&&typeof saved==='object'&&'scan' in saved&&saved.scan&&typeof saved.scan==='object'&&'scanId' in saved.scan?saved.scan.scanId:undefined;
  if(supplied!==s.scanId)throw stale();
  return {value:s.scanId};
 });
}
type StaffMode='STATE'|'DOWNLOAD'|'VERIFY';
async function staff<T>(a:Actor,p:string,k:string,m:StaffMode,f:(tx:Tx,coords:Prisma.Sql,g:string)=>Promise<T>){
 if(!a.staff||!epoch.safeParse(a.generation).success)throw denied();
 await requireStaffSession(db,a);
 const loc=m==='STATE'?'STAFF_DRAFT':'STAFF_SCAN';
 const q=await pg(()=>one(db,Prisma.sql`SELECT public.native_representation_scan_locator(
  ${p}::uuid,${loc}::text,${k}::uuid,${a.userId}::uuid,${a.firmId}::uuid) v`));
 if(q===null)throw denied();
 const s=output(scope,q);if(s.firmId!==a.firmId)throw denied();
 return pg(()=>completionWrite(a,s.engagementId,async(tx,ctx)=>{
  if(ctx.obstacle||ctx.scope.clientId!==s.clientId||ctx.scope.firmId!==s.firmId)throw denied();
  const coords=Prisma.sql`${s.firmId}::uuid,${s.clientId}::uuid,${s.engagementId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,
   ${BigInt(a.generation)}::bigint,${p}::uuid,${k}::uuid,${m}::text`;
  return f(tx,coords,s.engagementId);
 }));
}
export function nativeRepresentationScanStaffState(a:Actor,f:Pilot,d0:unknown,q:unknown){
 const p=profile(f),d=input(uuid,d0);input(empty,q);
 return staff(a,p,d,'STATE',async(tx,k,g)=>{
  const v=await one(tx,Prisma.sql`SELECT public.native_representation_scan_staff(${k},NULL::text,NULL::text,NULL::boolean) v`);
  requireConfiguredTerms(v);
  return cleanState(v,'STAFF',g,d);
 });
}
export function nativeRepresentationScanDownload(a:Actor,f:Pilot,s0:unknown,q:unknown){
 const p=profile(f),scanId=input(uuid,s0);input(empty,q);
 return staff(a,p,scanId,'DOWNLOAD',async(tx,k)=>{
  const v=await one(tx,Prisma.sql`SELECT public.native_representation_scan_staff(${k},NULL::text,NULL::text,NULL::boolean) v`);
  requireConfiguredTerms(v);
  const b=output(pdf,v),content=Buffer.from(b.contentBase64,'base64');
  if(content.toString('base64')!==b.contentBase64||b.fileName!=='Management-signed-LOR-'+scanId+'.pdf'||
   content.length!==b.byteCount||sha(content)!==b.scanSha256||content.subarray(0,5).toString('ascii')!=='%PDF-')throw stale();
  return {content,sha256:b.scanSha256,fileName:b.fileName};
 });
}
export function nativeRepresentationScanVerify(a:Actor,f:Pilot,s0:unknown,b:unknown,q:unknown){
 const p=profile(f),scanId=input(uuid,s0),v=input(verify,b);input(empty,q);
 return staff(a,p,scanId,'VERIFY',async(tx,k)=>{
  const raw=await one(tx,Prisma.sql`SELECT public.native_representation_scan_staff(${k},
   ${v.expectedSha256}::text,${v.reason}::text,true) v`);
  // Reject within completionWrite so a stale terms policy rolls back the verification.
  requireConfiguredTerms(raw);
  const saved=output(verifyReceipt,raw);
  if(saved.scanId!==scanId||saved.scanSha256!==v.expectedSha256||
   saved.verificationActorUserId!==a.userId||saved.verificationReasonSha256!==sha(v.reason))throw stale();
  return {value:saved.verificationId};
 });
}

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativePbcDelegationPermit, NativePbcTextDelegation, NativePbcTextDelegationRevocation, NativeSharedPbcEvent, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { financeIdentity, portalFinanceSnapshot, type PortalFinanceGrant } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { commercialOnboardingCleared, requireNativePortalTerms } from '../commercial/public.js';

type Tx=Prisma.TransactionClient;
type Scope={firmId:string;clientId:string;engagementId:string};
type PortalSession={id:string;portalUserId:string};
type Consent={grant:PortalFinanceGrant;receipt:string;digest:string};
type Action='PERMIT'|'DELEGATE'|'REVOKE';
const uid=z.guid().toLowerCase().refine(x=>x!=='00000000-0000-0000-0000-000000000000');
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const summary=z.string().trim().min(1).max(500).refine(v=>!/[\p{Cc}\p{Cs}]/u.test(v));
const assent={requestId:uid,reviewed:z.boolean(),reviewBasis:sha.nullish(),expectedRequestHash:sha.nullish()};
const permitInput=z.strictObject({...assent,membershipId:uid,summary});
const grantInput=z.strictObject({...assent,userId:uid,permitId:uid});
const revokeInput=z.strictObject(assent);
const lookup=z.strictObject({requestHash:sha});
const proof=z.object({pbcRequestId:uid,requestId:uid,requestHash:sha,reviewBasis:sha,action:z.enum(['PERMIT','DELEGATE','REVOKE']),
  fields:z.record(z.string(),z.unknown()),canProceed:z.literal(true),blockers:z.tuple([]),
  expiresAt:z.iso.datetime({offset:true}).nullable()});
const safeSummary=z.strictObject({nativeTextDelegatedSummaryOnly:z.literal(true),id:uid,summary,dueDate:z.iso.date()});
const enabled=()=>process.env['NATIVE_PBC_TEXT_DELEGATION_ENABLED']==='true';
const deny=()=>new UiError(403,'scope.denied','The exact text-only delegation authority is unavailable.');
const invalid=()=>new UiError(400,'request.invalid');
const gated=()=>new UiError(409,'gate.blocked','The current exact delegation cannot proceed.');
const stale=()=>new UiError(409,'revision.stale','Review the current exact delegation again.');
const conflict=()=>new UiError(409,'idempotency.conflict');
const opts={isolationLevel:'ReadCommitted' as const,timeout:20_000};
const asScope=(x:Scope):Scope=>({firmId:x.firmId,clientId:x.clientId,engagementId:x.engagementId});
const parse=<T>(s:z.ZodType<T>,x:unknown)=>{const r=s.safeParse(x);if(!r.success)throw invalid();return r.data;};
function check(b:{reviewed:boolean;reviewBasis?:string|null;expectedRequestHash?:string|null},execute:boolean){
  if(b.reviewed!==execute||(execute?!b.reviewBasis||!b.expectedRequestHash:!!b.reviewBasis||!!b.expectedRequestHash))throw invalid();
}
async function pg<T>(f:()=>Promise<T>){
  try{return await f();}catch(err){
    const x=err as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
    switch(x?.meta?.driverAdapterError?.cause?.originalCode??x?.meta?.code??x?.code){
      case '42501':throw deny();case '23514':throw gated();case '40001':case 'P2034':throw stale();
      case '23505':case 'P2002':throw conflict();case '22023':case '22P02':throw invalid();default:throw err;
    }
  }
}
async function consistent<T>(f:()=>Promise<T>){const a=await f();if(!isDeepStrictEqual(a,await f()))throw stale();return a;}
async function consent(tx:Tx,grants:PortalFinanceGrant[],u:string):Promise<Consent>{
  await requireNativePortalTerms(tx,grants,u);
  const g=grants.length===1?grants[0]:undefined;
  if(!g||!await commercialOnboardingCleared(tx,g))throw deny();
  const r=await tx.portalFirstSignInReceipt.findFirst({where:{...asScope(g),portalUserId:u,membershipId:g.id,identityPath:'UNOBSERVED',
    observedSignInAt:null},select:{id:true,nativeConsent:{select:{termsDigest:true,membershipVersion:true}}}});
  if(!r?.nativeConsent||r.nativeConsent.membershipVersion!==g.version)throw deny();
  return {grant:g,receipt:r.id,digest:r.nativeConsent.termsDigest};
}
async function currentGrant(tx:Tx,u:string){
  const candidates=await tx.portalMembership.findMany({where:{portalUserId:u,portalUser:{active:true,mustChangePassword:false},
    revokedAt:null,releasedAt:null,archivedAt:null,advanceClearedAt:{not:null},engagement:{state:{notIn:['COMPLIANCE_COUNTDOWN','ARCHIVED_READ_ONLY']}}},
    select:{id:true,version:true,firmId:true,clientId:true,engagementId:true,advanceClearedAt:true},take:51});
  if(candidates.length>50||new Set(candidates.map(g=>g.firmId)).size!==1)throw deny();
  const grants:PortalFinanceGrant[]=[];
  for(const g of candidates)if(await commercialOnboardingCleared(tx,g))grants.push(g);
  return consent(tx,grants,u);
}
async function pub(tx:Tx,p:string,f:string){
  const row=await tx.nativeSharedPbcEvent.findFirst({where:{id:p,firmId:f,action:'PUBLISH'}});
  if(!row)throw deny();
  return row;
}
function exactTerms(p:NativeSharedPbcEvent,c:Consent){
  const g=c.grant;
  return p.firmId===g.firmId&&p.clientId===g.clientId&&p.engagementId===g.engagementId&&p.recipientMembershipId===g.id&&
    p.recipientMembershipVersion===g.version&&p.termsReceiptId===c.receipt&&p.termsDigest===c.digest;
}
async function owner(tx:Tx,p:NativeSharedPbcEvent,c:Consent,s:PortalSession){
  if(!exactTerms(p,c)||p.recipientUserId!==s.portalUserId)throw deny();
  await tx.$queryRaw`SELECT native_pbc_delegate_owner(${p.firmId}::uuid,${p.clientId}::uuid,${p.engagementId}::uuid,${p.id}::uuid,
    ${s.portalUserId}::uuid,${s.id}::uuid)`;
}
async function staff(tx:Tx,p:NativeSharedPbcEvent,a:StaffSessionActor){
  if(!enabled()||!a.staff||p.reviewerUserId!==a.userId||p.firmId!==a.firmId)throw deny();
  await requireStaffSession(tx,a);
  await tx.$queryRaw`SELECT native_shared_pbc_context(${p.firmId}::uuid,${p.clientId}::uuid,${p.engagementId}::uuid)`;
  await tx.$queryRaw`SELECT native_pbc_delegate_staff(${p.firmId}::uuid,${p.clientId}::uuid,${p.engagementId}::uuid,${p.id}::uuid,
    ${a.userId}::uuid,${a.sessionId}::uuid,${BigInt(a.generation)}::bigint)::text`;
  if(!exactTerms(p,await currentGrant(tx,p.recipientUserId)))throw deny();
}
async function target(tx:Tx,p:NativeSharedPbcEvent,m:string){
  const row=await tx.portalMembership.findFirst({where:{...asScope(p),id:m},select:{portalUserId:true}});
  if(!row||row.portalUserId===p.recipientUserId)throw deny();
  const c=await currentGrant(tx,row.portalUserId);
  if(c.grant.id!==m)throw deny();
  return {...c,userId:row.portalUserId};
}
async function preview(tx:Tx,p:NativeSharedPbcEvent,u:string,s:string,e:bigint,q:string,a:Action,t:string|null,
  r:string|null,d:string|null,fields:unknown){
  const [row]=await tx.$queryRaw<{v:unknown}[]>`SELECT native_pbc_delegate_preview(${p.firmId}::uuid,${p.clientId}::uuid,
    ${p.engagementId}::uuid,${p.id}::uuid,${u}::uuid,${s}::uuid,${e}::bigint,${q}::uuid,${a}::text,${t}::uuid,
    ${r}::uuid,${d}::text,${JSON.stringify(fields)}::jsonb) AS v`;
  const v=proof.parse(row?.v);
  if(v.pbcRequestId!==p.id||v.requestId!==q||v.action!==a||!isDeepStrictEqual(v.fields,fields))throw stale();
  return {...v,expiresAt:v.expiresAt ? new Date(v.expiresAt).toISOString() : null};
}
function record(a:Action,p:NativePbcDelegationPermit,d:NativePbcTextDelegation|null,r:NativePbcTextDelegationRevocation|null){
  const o=r??d??p;
  return {requestId:o.requestId,requestHash:o.requestHash,action:a,permitId:p.id,delegationId:d?.id??null,expiresAt:p.expiresAt.toISOString()};
}
export function nativePbcPermitCommand(a:StaffSessionActor,key:string,raw:unknown,execute:boolean){
  const id=parse(uid,key),b=parse(permitInput,raw);check(b,execute);
  return pg(()=>db.$transaction(async tx=>{
    const p=await pub(tx,id,a.firmId);await staff(tx,p,a);
    const existing=await tx.nativePbcDelegationPermit.findFirst({where:{firmId:p.firmId,staffUserId:a.userId,requestId:b.requestId}});
    if(existing){
      if(!execute||existing.pbcRequestId!==id||existing.staffSessionId!==a.sessionId||existing.staffEpoch.toString()!==a.generation||
        existing.delegateMembershipId!==b.membershipId||existing.summary!==b.summary||existing.reviewBasis!==b.reviewBasis||
        existing.requestHash!==b.expectedRequestHash)throw conflict();
      return {value:existing.id};
    }
    const selected=await target(tx,p,b.membershipId),e=BigInt(a.generation);
    const v=await preview(tx,p,a.userId,a.sessionId,e,b.requestId,'PERMIT',null,selected.receipt,selected.digest,
      {membershipId:b.membershipId,summary:b.summary});
    if(!execute)return {value:v};
    if(v.reviewBasis!==b.reviewBasis||v.requestHash!==b.expectedRequestHash)throw stale();
    const [row]=await tx.$queryRaw<{id:string}[]>`INSERT INTO "NativePbcDelegationPermit"
     (id,"firmId","clientId","engagementId","pbcRequestId","delegateMembershipId","delegateTermsReceiptId","delegateTermsDigest",
      "staffUserId","staffSessionId","staffEpoch","requestId",summary,reviewed,"reviewBasis","requestHash")
     VALUES(${randomUUID()}::uuid,${p.firmId}::uuid,${p.clientId}::uuid,${p.engagementId}::uuid,${p.id}::uuid,
       ${b.membershipId}::uuid,${selected.receipt}::uuid,${selected.digest},${a.userId}::uuid,${a.sessionId}::uuid,${e}::bigint,
       ${b.requestId}::uuid,${b.summary},true,${v.reviewBasis},${v.requestHash}) RETURNING id`;
    if(!row)throw stale();
    return {value:row.id};
  },opts));
}
export function nativePbcPermitReceipt(a:StaffSessionActor,key:string,request:string,query:unknown){
  const id=parse(uid,key),q=parse(uid,request),{requestHash}=parse(lookup,query);
  return pg(()=>consistent(()=>db.$transaction(async tx=>{
    const p=await pub(tx,id,a.firmId);await staff(tx,p,a);
    const x=await tx.nativePbcDelegationPermit.findFirst({where:{firmId:p.firmId,staffUserId:a.userId,requestId:q}});
    if(x&&(x.pbcRequestId!==id||x.requestHash!==requestHash||x.staffSessionId!==a.sessionId||x.staffEpoch.toString()!==a.generation))throw conflict();
    return {found:!!x,receipt:x?record('PERMIT',x,null,null):null};
  },opts)));
}
async function ownerPrior(tx:Tx,p:NativeSharedPbcEvent,s:PortalSession,q:string){
  const where={firmId:p.firmId,ownerUserId:s.portalUserId,requestId:q};
  const d=await tx.nativePbcTextDelegation.findFirst({where});
  const revoke=await tx.nativePbcTextDelegationRevocation.findFirst({where});
  const delegation=d??(revoke?await tx.nativePbcTextDelegation.findUnique({where:{id:revoke.delegationId}}):null);
  const saved=revoke??d;
  if(!saved)return null;
  if(!delegation||delegation.pbcRequestId!==p.id||saved.ownerSessionId!==s.id)throw conflict();
  const permit=await tx.nativePbcDelegationPermit.findUniqueOrThrow({where:{id:delegation.permitId}});
  return {saved,delegation,permit,revoke,action:revoke?'REVOKE' as const:'DELEGATE' as const};
}

export function nativePbcOwnerDelegationCommand(token:string,key:string,revokeId:string|null,raw:unknown,execute:boolean){
  if(!enabled())throw deny();
  const id=parse(uid,key),revoked=revokeId===null?null:parse(uid,revokeId);
  const b=revoked?{...parse(revokeInput,raw),userId:null,permitId:null}:parse(grantInput,raw);check(b,execute);
  const verb:Action=revoked?'REVOKE':'DELEGATE';
  return pg(()=>db.$transaction(async tx=>{
    const {session:s,grants}=await financeIdentity(tx,token),c=await consent(tx,grants,s.portalUserId);
    const p=await pub(tx,id,c.grant.firmId);await owner(tx,p,c,s);
    const {permitId,userId:targetId}=b;
    const existing=await ownerPrior(tx,p,s,b.requestId);
    if(existing){
      if(!execute||existing.action!==verb||existing.saved.reviewBasis!==b.reviewBasis||existing.saved.requestHash!==b.expectedRequestHash||
        (revoked?existing.delegation.id!==revoked:existing.permit.id!==permitId||existing.permit.delegateUserId!==targetId))throw conflict();
      return {value:revoked?true:existing.delegation.id};
    }
    if(permitId){
      const permit=await tx.nativePbcDelegationPermit.findFirst({where:{...asScope(p),pbcRequestId:p.id,id:permitId,
        ownerUserId:s.portalUserId}});
      if(!permit||permit.delegateUserId!==targetId)throw deny();
      const selected=await target(tx,p,permit.delegateMembershipId);
      if(selected.receipt!==permit.delegateTermsReceiptId||selected.digest!==permit.delegateTermsDigest||selected.userId!==targetId)throw stale();
    }
    const v=await preview(tx,p,s.portalUserId,s.id,0n,b.requestId,verb,revoked??permitId,null,null,
      revoked?{}:{userId:targetId,permitId});
    if(!execute)return {value:v};
    if(v.reviewBasis!==b.reviewBasis||v.requestHash!==b.expectedRequestHash)throw stale();
    if(revoked){
      await tx.nativePbcTextDelegationRevocation.create({data:{...asScope(p),delegationId:revoked,ownerUserId:s.portalUserId,
        ownerSessionId:s.id,requestId:b.requestId,reviewed:true,reviewBasis:v.reviewBasis,requestHash:v.requestHash}});
      return {value:true};
    }
    if(!permitId)throw invalid();
    const saved=await tx.nativePbcTextDelegation.create({data:{...asScope(p),id:randomUUID(),pbcRequestId:p.id,permitId,
      ownerUserId:s.portalUserId,ownerSessionId:s.id,requestId:b.requestId,reviewed:true,reviewBasis:v.reviewBasis,requestHash:v.requestHash}});
    return {value:saved.id};
  },opts));
}
export function nativePbcOwnerDelegationReceipt(token:string,key:string,request:string,query:unknown){
  if(!enabled())throw deny();
  const id=parse(uid,key),q=parse(uid,request),{requestHash}=parse(lookup,query);
  return pg(()=>consistent(()=>portalFinanceSnapshot(token,async(tx,grants,s)=>{
    const c=await consent(tx,grants,s.portalUserId),p=await pub(tx,id,c.grant.firmId);
    await owner(tx,p,c,s);
    const found=await ownerPrior(tx,p,s,q);
    if(found&&found.saved.requestHash!==requestHash)throw conflict();
    return {found:!!found,receipt:found?record(found.action,found.permit,found.delegation,found.revoke):null};
  })));
}
export async function nativePbcPermitHint(tx:Tx,p:NativeSharedPbcEvent,a:StaffSessionActor){
  if(!enabled()||!a.staff||a.userId!==p.reviewerUserId||a.firmId!==p.firmId||
    !await hasCapability(tx,a.userId,'NATIVE_PBC_DELEGATION_APPROVE',asScope(p)))return {};
  const primary=await tx.portalUser.findFirst({where:{id:p.recipientUserId,active:true,mustChangePassword:false},select:{email:true}});
  if(!primary)return {};
  const now=new Date(),contact=await tx.clientContact.findFirst({where:{firmId:p.firmId,clientId:p.clientId,clientPrimary:true,
    isActive:true,email:{equals:primary.email,mode:'insensitive'},
    AND:[{OR:[{validFrom:null},{validFrom:{lte:now}}]},{OR:[{validTo:null},{validTo:{gt:now}}]}]},select:{id:true}});
  if(!contact)return {};
  try{if(!exactTerms(p,await currentGrant(tx,p.recipientUserId)))return {};}
  catch(e){if(e instanceof UiError&&e.getStatus()===403)return {};throw e;}
  return {canPermitTextDelegation:true as const};
}
export async function nativePbcOwnerDelegationProjection(tx:Tx,p:NativeSharedPbcEvent,c:Consent,s:PortalSession){
  if(!enabled()||p.recipientUserId!==s.portalUserId||!exactTerms(p,c))return {};
  const [r]=await tx.$queryRaw<{available:boolean}[]>`SELECT native_pbc_delegate_owner_available(${p.firmId}::uuid,${p.clientId}::uuid,
    ${p.engagementId}::uuid,${p.id}::uuid,${s.portalUserId}::uuid,${s.id}::uuid) AS available`;
  if(!r?.available)return {};
  const permits=await tx.nativePbcDelegationPermit.findMany({where:{...asScope(p),pbcRequestId:p.id,ownerUserId:s.portalUserId,
    expiresAt:{gt:new Date()}},orderBy:[{createdAt:'desc'},{id:'asc'}],include:{delegateUser:{select:{email:true}}},take:51});
  if(permits.length>50)throw gated();
  const candidates=[],delegations=[];
  for(const x of permits){
    const used=await tx.nativePbcTextDelegation.findUnique({where:{permitId:x.id}});
    if(used){
      if(!await tx.nativePbcTextDelegationRevocation.findUnique({where:{delegationId:used.id}}))
        delegations.push({id:used.id,userId:x.delegateUserId,name:x.delegateUser.email,createdAt:used.createdAt.toISOString(),expiresAt:x.expiresAt.toISOString()});
      continue;
    }
    let active:Consent;
    try{active=await target(tx,p,x.delegateMembershipId);}
    catch(e){if(e instanceof UiError&&e.getStatus()===403)continue;throw e;}
    if(active.receipt!==x.delegateTermsReceiptId||active.digest!==x.delegateTermsDigest)continue;
    const [valid]=await tx.$queryRaw<{v:boolean}[]>`SELECT native_pbc_delegate_permit_available(
       ${p.firmId}::uuid,${p.clientId}::uuid,${p.engagementId}::uuid,${p.id}::uuid,${x.id}::uuid,${s.portalUserId}::uuid,${s.id}::uuid) AS v`;
    if(valid?.v)candidates.push({userId:x.delegateUserId,name:x.delegateUser.email,permitId:x.id,summary:x.summary,expiresAt:x.expiresAt.toISOString()});
  }
  return {nativeTextDelegationOnly:true as const,canManageDelegations:true as const,canDelegate:candidates.length>0,candidates,delegations};
}
async function availableSummaries(tx:Tx,c:Consent,s:PortalSession,pbcRequestId?:string){
  if(!enabled())return [];
  const scope=asScope(c.grant);
  // Target already has their ordinary portal access. This query cannot add any other role or membership.
  const permits=await tx.nativePbcDelegationPermit.findMany({where:{...scope,delegateUserId:s.portalUserId,delegateMembershipId:c.grant.id,
    delegateTermsReceiptId:c.receipt,delegateTermsDigest:c.digest,expiresAt:{gt:new Date()},
    ...(pbcRequestId?{pbcRequestId}:{}),delegations:{some:{revocations:{none:{}}}}},
    select:{pbcRequestId:true,delegations:{where:{revocations:{none:{}}},select:{id:true}}},
    orderBy:[{createdAt:'desc'},{id:'asc'}],take:50});
  const results:Array<z.output<typeof safeSummary>>=[];
  for(const permit of permits)for(const grant of permit.delegations){
    const [row]=await tx.$queryRaw<{v:unknown}[]>`SELECT native_pbc_delegate_summary_if_current(${scope.firmId}::uuid,
      ${scope.clientId}::uuid,${scope.engagementId}::uuid,${permit.pbcRequestId}::uuid,${grant.id}::uuid,${s.portalUserId}::uuid,
      ${s.id}::uuid,${c.receipt}::uuid,${c.digest}::text) AS v`;
    if(row?.v){const data=safeSummary.parse(row.v);if(data.id!==permit.pbcRequestId)throw stale();results.push(data);}
  }
  return results;
}
export async function nativePbcDelegatedSummaries(tx:Tx,grants:PortalFinanceGrant[],s:PortalSession){
  if(!enabled())return {};
  const c=await consent(tx,grants,s.portalUserId),results=await availableSummaries(tx,c,s);
  return {nativeDelegatedSummaries:results.map(({id,summary,dueDate})=>({id,summary,dueDate}))};
}
export async function nativePbcDelegatedDetail(tx:Tx,c:Consent,s:PortalSession,id:string){
  const [summary]=await availableSummaries(tx,c,s,id);
  return summary??null;
}

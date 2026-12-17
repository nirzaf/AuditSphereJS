import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativePortalJournalDecision, NativePortalJournalPublication, NativePortalJournalRevocation, Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { hasCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { financeIdentity, portalFinanceSnapshot, type PortalFinanceGrant } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { commercialOnboardingCleared, requireNativePortalTerms } from '../commercial/public.js';

type Tx = Prisma.TransactionClient;
type Scope = { firmId: string; clientId: string; engagementId: string };
const denied = () => new UiError(403,'scope.denied','The requested published journal is unavailable.');
const invalid = () => new UiError(400,'request.invalid');
const stale = () => new UiError(409,'revision.stale','Refresh and review the same exact journal again.');
const gate = () => new UiError(409,'gate.blocked','The current exact journal or publication is not eligible.');
const conflict = () => new UiError(409,'idempotency.conflict');
const uid = z.uuid().toLowerCase().refine(x => x !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().min(1).max(2147483647);
const text = (max: number) => z.string().trim().min(1).max(max).refine(x => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\p{Cs}/u.test(x));
const strictEmpty = z.strictObject({});
const lookup = z.strictObject({requestHash:sha});
const staffBody = z.strictObject({action:z.enum(['PUBLISH','REVOKE']),requestId:uid,membershipId:uid,expectedRevision:revision,
  rationale:text(1000),reviewed:z.boolean(),reviewBasis:sha.optional(),expectedRequestHash:sha.optional()});
const portalBody = z.strictObject({requestId:uid,reviewBasis:sha,decision:z.enum(['ACCEPTED','REJECTED','PARTIAL']),
  reason:text(4000),evidenceReference:text(2000),reviewed:z.boolean(),expectedRequestHash:sha.optional()});
const exactAmount = z.string().regex(/^\d{1,19}\.\d{6}$/);
const snapshotInput = z.object({
  nativePublishedJournalOnly:z.literal(true),internalEvidenceAvailable:z.literal(false),
  journalId:uid,clientId:uid,engagementId:uid,journalNumber:z.string().min(1).max(32),revision,
  purpose:z.enum(['REPORTING_ADJUSTMENT','PRESENTATION_RECLASSIFICATION','CLIENT_BOOK_CORRECTION']),
  status:z.literal('Draft'),datasetId:uid,datasetRevision:z.string().regex(/^[1-9][0-9]{0,15}$/)
    .transform(Number).refine(Number.isSafeInteger),datasetDigest:sha,
  periodStart:z.iso.date(),periodEnd:z.iso.date(),currency:z.string().regex(/^[A-Z]{3}$/),
  reason:z.null(),evidenceReference:z.null(),evidenceMode:z.literal('SIGNED_IN'),
  totalDebit:exactAmount,totalCredit:exactAmount,
  lines:z.array(z.object({accountCode:z.string().min(1).max(32),debit:exactAmount,credit:exactAmount})).min(2).max(500),
});
type Snapshot = z.output<typeof snapshotInput>;
const staffProof = z.object({reviewBasis:sha,requestHash:sha,snapshot:snapshotInput,publicationId:uid.nullable(),sourceDecisionId:uid,membershipVersion:revision});
const decisionProof = z.object({reviewBasis:sha,requestHash:sha,snapshot:snapshotInput});
const purposes = ['REPORTING_ADJUSTMENT','PRESENTATION_RECLASSIFICATION','CLIENT_BOOK_CORRECTION'];
const capability = ['ENGAGEMENT_READ','ADJUSTMENT_MANAGE','ADJUSTMENT_MANAGEMENT_EVIDENCE','NATIVE_PORTAL_JOURNAL_PUBLISH'] as const;
const staged = ['FIELDWORK_EXECUTION','MANAGERIAL_REVIEW'];

function parse<S extends z.ZodType>(s:S, value:unknown):z.output<S> {
  const v=s.safeParse(value); if(!v.success) throw invalid(); return v.data;
}
function dbCode(e:unknown):string|undefined {
  if(!e || typeof e!=='object') return;
  const m=e as {code?:unknown;meta?:{code?:unknown}};
  return typeof m.meta?.code==='string'?m.meta.code:typeof m.code==='string'?m.code:undefined;
}
async function pg<T>(fn:()=>Promise<T>):Promise<T>{
  try{return await fn();}catch(e){
    switch(dbCode(e)){case '22023':throw invalid();case '23505':case 'P2002':throw conflict();
      case '42501':throw denied();case '23514':throw gate();case '40001':case 'P2034':throw stale();default:throw e;}
  }
}
const terms = async (tx:Tx,grants:PortalFinanceGrant[],u:string) => {
  await requireNativePortalTerms(tx,grants,u);
  const grant=grants.length===1 ? grants[0] : undefined;
  if(!grant) throw denied();
  const proof=await tx.portalFirstSignInReceipt.findFirst({where:{firmId:grant.firmId,clientId:grant.clientId,
    engagementId:grant.engagementId,membershipId:grant.id,portalUserId:u,identityPath:'UNOBSERVED',observedSignInAt:null},
    select:{id:true,nativeConsent:{select:{termsDigest:true,membershipVersion:true}}}});
  if(!proof?.nativeConsent || proof.nativeConsent.membershipVersion!==grant.version) throw denied();
  return {grant,receipt:proof.id,digest:proof.nativeConsent.termsDigest};
};
export async function nativePortalJournalWorkspaceHint(tx:Tx,scope:Scope):Promise<boolean>{
  const e=await tx.engagement.findFirst({where:{id:scope.engagementId,firmId:scope.firmId,clientId:scope.clientId},select:{state:true}});
  const client=await tx.client.findFirst({where:{id:scope.clientId,firmId:scope.firmId,status:'ACTIVE'},select:{id:true}});
  return !!e && !!client && staged.includes(e.state) &&
    !await tx.engagementHold.findFirst({where:{firmId:scope.firmId,clientId:scope.clientId,engagementId:scope.engagementId,releasedAt:null},select:{id:true}});
}
async function staffContext(tx:Tx, actor:StaffSessionActor, id:string) {
  if(!actor.staff) throw denied();
  await requireStaffSession(tx,actor);
  const j=await tx.adjustmentJournal.findFirst({where:{id,firmId:actor.firmId},select:{
    id:true,firmId:true,clientId:true,engagementId:true,version:true,status:true,periodSource:{select:{purpose:true}},
  }});
  if(!j?.periodSource || !purposes.includes(j.periodSource.purpose)) throw denied();
  const {firmId,clientId,engagementId}=j;
  const scope={firmId,clientId,engagementId};
  const member=await tx.membership.findFirst({where:{...scope,userId:actor.userId,role:{in:['REVIEWER','APPROVER']},
    user:{active:true}},select:{role:true,user:{select:{role:true}}}});
  if(!member || member.role!==member.user.role) throw denied();
  for(const p of capability) if(!await hasCapability(tx,actor.userId,p,scope)) throw denied();
  return {j,scope};
}
export async function nativeJournalPublicationHint(actor:StaffSessionActor,journalId:string):Promise<boolean>{
  try {return await db.$transaction(async tx=>{
    const {j,scope}=await staffContext(tx,actor,parse(uid,journalId));
    const previous=await tx.nativePortalJournalPublication.findFirst({where:{...scope,journalId:j.id,journalRevision:j.version},select:{id:true}});
    return !!previous || j.status==='DRAFT' && await nativePortalJournalWorkspaceHint(tx,scope);
  });} catch(e){if(e instanceof UiError && [400,401,403].includes(e.getStatus())) return false; throw e;}
}
async function recipient(tx:Tx,scope:Scope,membershipId:string) {
  const m=await tx.portalMembership.findFirst({where:{...scope,id:membershipId,revokedAt:null,releasedAt:null,archivedAt:null,
    advanceClearedAt:{lte:new Date()},portalUser:{active:true,mustChangePassword:false}},
    select:{id:true,portalUserId:true,portalUser:{select:{email:true}}}});
  if(!m) throw denied();
  const candidates=await tx.portalMembership.findMany({where:{portalUserId:m.portalUserId,revokedAt:null,releasedAt:null,archivedAt:null,
    advanceClearedAt:{not:null},engagement:{state:{notIn:['COMPLIANCE_COUNTDOWN','ARCHIVED_READ_ONLY']}}},
    select:{id:true,version:true,firmId:true,clientId:true,engagementId:true,advanceClearedAt:true},take:51});
  if(candidates.length>50 || new Set(candidates.map(x=>x.firmId)).size!==1) throw denied();
  const eligible:PortalFinanceGrant[]=[];
  for(const item of candidates) if(await commercialOnboardingCleared(tx,item)) eligible.push(item);
  const p=await terms(tx,eligible,m.portalUserId);
  if(p.grant.id!==m.id) throw denied();
  return {...p,displayLabel:m.portalUser.email};
}
function fresh<T>(read:()=>Promise<T>) {
  return (async()=>{const a=await read();if(!isDeepStrictEqual(a,await read())) throw stale();return a;})();
}
export function nativeStaffPublicationState(actor:StaffSessionActor,rawId:string,rawQuery:unknown){
  const id=parse(uid,rawId); parse(strictEmpty,rawQuery);
  return fresh(()=>db.$transaction(async tx=>{
    const {j,scope}=await staffContext(tx,actor,id);
    const publication=await tx.nativePortalJournalPublication.findFirst({where:{...scope,journalId:id,journalRevision:j.version}});
    const revoke=publication && await tx.nativePortalJournalRevocation.findUnique({where:{publicationId:publication.id}});
    const offline=await tx.nativeJournalManagementDecision.findFirst({where:{...scope,journalId:id,journalRevision:j.version},select:{id:true}});
    const recipients:Array<{membershipId:string;displayLabel:string}>=[];
    if(!publication && !offline && j.status==='DRAFT' && await nativePortalJournalWorkspaceHint(tx,scope)){
      const candidates=await tx.portalMembership.findMany({where:{...scope,revokedAt:null,releasedAt:null,archivedAt:null,
        advanceClearedAt:{lte:new Date()},portalUser:{active:true,mustChangePassword:false}},select:{id:true},orderBy:{id:'asc'},take:51});
      if(candidates.length>50) throw gate();
      for(const m of candidates){
        try{const r=await recipient(tx,scope,m.id);recipients.push({membershipId:m.id,displayLabel:r.displayLabel});}
        catch(e){if(!(e instanceof UiError)||e.getStatus()!==403)throw e;}
      }
    }
    return {nativeJournalPublicationOnly:true,journalId:id,journalRevision:j.version,canPublish:recipients.length>0,
      canRevoke:!!publication && !revoke,recipients,
      publication:publication?{id:publication.id,membershipId:publication.membershipId,revoked:!!revoke}:null};
  },{isolationLevel:'RepeatableRead',timeout:30_000}));
}
const staffReceipt = (p:NativePortalJournalPublication,r:NativePortalJournalRevocation|null)=>({
  action:r?'REVOKE' as const:'PUBLISH' as const,requestId:(r??p).requestId,requestHash:(r??p).requestHash,
  publicationId:p.id,journalId:p.journalId,journalRevision:p.journalRevision,membershipId:p.membershipId,
});
async function staffPrior(tx:Tx,scope:Scope,actor:StaffSessionActor,id:string,q:string){
  const a={...scope,actorUserId:actor.userId,requestId:q};
  const p=await tx.nativePortalJournalPublication.findFirst({where:a});
  const r=await tx.nativePortalJournalRevocation.findFirst({where:a});
  if(p && r) throw conflict();
  if(!p && !r) return null;
  const pub=p??await tx.nativePortalJournalPublication.findFirst({where:{...scope,id:r!.publicationId}});
  const row=r??p!;
  if(row.actorEpoch.toString()!==actor.generation || row.actorSessionId!==actor.sessionId) throw stale();
  if(!pub || pub.journalId!==id) throw conflict();
  return {row,receipt:staffReceipt(pub,r)};
}
export function nativeStaffPublicationReceipt(actor:StaffSessionActor,rawId:string,request:string,rawQuery:unknown){
  const id=parse(uid,rawId),q=parse(uid,request),{requestHash}=parse(lookup,rawQuery);
  return fresh(()=>db.$transaction(async tx=>{
    const {scope}=await staffContext(tx,actor,id);
    const prior=await staffPrior(tx,scope,actor,id,q);
    if(prior && prior.receipt.requestHash!==requestHash) throw conflict();
    return {found:!!prior,receipt:prior?.receipt??null};
  },{isolationLevel:'RepeatableRead'}));
}
export function nativeStaffPublicationCommand(actor:StaffSessionActor,rawId:string,body:unknown,execute:boolean){
  const id=parse(uid,rawId),b=parse(staffBody,body);
  if(b.reviewed!==execute || (execute ? !b.reviewBasis || !b.expectedRequestHash : !!b.expectedRequestHash || !!b.reviewBasis)) throw invalid();
  return pg(()=>db.$transaction(async tx=>{
    const {j,scope}=await staffContext(tx,actor,id);
    const {firmId:f,clientId:c,engagementId:g}=scope;
    if(execute){
      const found=await staffPrior(tx,scope,actor,id,b.requestId);
      if(found){
        if(found.receipt.requestHash!==b.expectedRequestHash || found.receipt.action!==b.action ||
          found.receipt.journalRevision!==b.expectedRevision || found.receipt.membershipId!==b.membershipId ||
          found.row.rationale!==b.rationale || found.row.reviewBasis!==b.reviewBasis) throw conflict();
        return {value:found.receipt};
      }
    }
    if(j.version!==b.expectedRevision) throw stale();
    const old=b.action==='REVOKE'?await tx.nativePortalJournalPublication.findFirst({
      where:{...scope,journalId:id,journalRevision:j.version,membershipId:b.membershipId}}):null;
    if(b.action==='REVOKE'&&!old) throw denied();
    const m=old?{receipt:old.termsReceiptId,digest:old.termsDigest}:await recipient(tx,scope,b.membershipId);
    const [row]=await tx.$queryRaw<Array<{proof:unknown}>>`SELECT native_portal_journal_publication_preview(
      ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,
      ${id}::uuid,${j.version}::integer,${b.membershipId}::uuid,${m.receipt}::uuid,${m.digest}::text,
      ${b.requestId}::uuid,${b.action}::text,${b.rationale}::text) AS proof`;
    const proof=staffProof.parse(row?.proof);
    if(!execute)return {value:{action:b.action,requestId:b.requestId,membershipId:b.membershipId,journalId:id,
      journalRevision:j.version,rationale:b.rationale,reviewBasis:proof.reviewBasis,requestHash:proof.requestHash,snapshot:proof.snapshot}};
    if(b.expectedRequestHash!==proof.requestHash || b.reviewBasis!==proof.reviewBasis)throw stale();
    const args={actorUserId:actor.userId,actorSessionId:actor.sessionId,actorEpoch:actor.generation,
      requestId:b.requestId,rationale:b.rationale,reviewBasis:proof.reviewBasis,requestHash:proof.requestHash};
    if(old){
      const revoke=await tx.nativePortalJournalRevocation.create({data:{...scope,...args,actorEpoch:BigInt(args.actorEpoch),
        publicationId:old.id,reviewed:true}});
      return {value:staffReceipt(old,revoke)};
    }
    // Recheck actual selected recipient after SQL obtained the shared engagement and exact consent locks.
    const p=await recipient(tx,scope,b.membershipId);
    if(p.receipt!==m.receipt||p.digest!==m.digest||p.grant.version!==proof.membershipVersion)throw stale();
    const [published]=await tx.$queryRaw<NativePortalJournalPublication[]>`INSERT INTO "NativePortalJournalPublication"
      (id,"firmId","clientId","engagementId","journalId","journalRevision","membershipId","termsReceiptId","termsDigest",
      "actorUserId","actorSessionId","actorEpoch","requestId",rationale,reviewed,"reviewBasis","requestHash")
      VALUES (${randomUUID()}::uuid,${f}::uuid,${c}::uuid,${g}::uuid,${id}::uuid,${j.version}::int,
      ${b.membershipId}::uuid,${p.receipt}::uuid,${p.digest},${args.actorUserId}::uuid,${args.actorSessionId}::uuid,
      ${args.actorEpoch}::bigint,${args.requestId}::uuid,${args.rationale},true,${args.reviewBasis},${args.requestHash}) RETURNING *`;
    if(!published)throw gate();
    return {value:staffReceipt(published,null)};
  },{isolationLevel:'ReadCommitted',timeout:30_000}));
}

async function portalPublication(tx:Tx,p:Awaited<ReturnType<typeof terms>>,u:string,journal:string) {
  const {grant,receipt,digest}=p,{firmId,clientId,engagementId}=grant;
  if(!await nativePortalJournalWorkspaceHint(tx,grant))throw denied();
  const publication=await tx.nativePortalJournalPublication.findFirst({where:{firmId,clientId,engagementId,
    journalId:journal,portalUserId:u,membershipId:grant.id,membershipVersion:grant.version,termsReceiptId:receipt,termsDigest:digest}});
  if(!publication || await tx.nativePortalJournalRevocation.findUnique({where:{publicationId:publication.id}}))throw denied();
  return publication;
}
async function portalSnapshot(tx:Tx,pub:NativePortalJournalPublication,u:string,s:string):Promise<{snapshot:Snapshot;reviewBasis:string}> {
  const {firmId:f,clientId:c,engagementId:g,id:pubId,termsReceiptId:r,termsDigest:d}=pub;
  const [view]=await tx.$queryRaw<Array<{snapshot:unknown;basis:string}>>`WITH snap AS MATERIALIZED (
    SELECT native_portal_journal_current(${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${pubId}::uuid,${r}::uuid,${d}::text) AS value
  )
  SELECT value AS snapshot,encode(public.digest(convert_to(jsonb_build_array(
    'portal-journal-decision-v1',${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s}::uuid,${pubId}::uuid,${r}::uuid,${d}::text,value
  )::text,'UTF8'),'sha256'),'hex') AS basis FROM snap`;
  const s0=snapshotInput.safeParse(view?.snapshot);
  if(!s0.success) throw gate();
  const v=s0.data;
  if(v.journalId!==pub.journalId||v.revision!==pub.journalRevision||v.engagementId!==g||v.clientId!==c)throw gate();
  return {snapshot:v,reviewBasis:sha.parse(view?.basis)};
}
function portalReceipt(row:NativePortalJournalDecision,pub:NativePortalJournalPublication){
  const {createdAt,decision,evidenceReference,id,portalUserId,requestHash,requestId,actionId,reason}=row;
  const at=createdAt.toISOString(),journalId=pub.journalId,journalRevision=pub.journalRevision;
  return {action:{id:actionId,requestId,requestHash,journalId,resultJournalId:journalId,actorId:portalUserId,
    action:'MANAGEMENT',oldRevision:journalRevision,newRevision:journalRevision,oldStatus:'Draft',newStatus:'Draft',
    reason,evidenceReference,createdAt:at},management:{id,journalRevision,decision,evidenceMode:'SIGNED_IN',
    evidenceReference,decidedByUserId:portalUserId,decidedAt:at}};
}
function portalPrior(tx:Tx,pub:NativePortalJournalPublication,u:string,q:string){
  return tx.nativePortalJournalDecision.findFirst({where:{firmId:pub.firmId,portalUserId:u,requestId:q}});
}
function consistentPortal<T>(token:string,read:(tx:Tx,p:Awaited<ReturnType<typeof terms>>,session:{id:string;portalUserId:string})=>Promise<T>){
  return pg(()=>fresh(()=>portalFinanceSnapshot(token,async(tx,grants,session)=>{
    const p=await terms(tx,grants,session.portalUserId);
    const result=await read(tx,p,session);
    return result;
  })));
}
const queueQuery=z.strictObject({page:z.string().regex(/^(0|[1-9][0-9]{0,4})$/).transform(Number).refine(x=>x<=10000).optional()});
export function nativePortalJournalQueue(token:string,rawQuery:unknown){
  const {page=0}=parse(queueQuery,rawQuery);
  return consistentPortal(token,async(tx,{grant,receipt,digest},session)=>{
    if(!await nativePortalJournalWorkspaceHint(tx,grant))throw denied();
    const {firmId,clientId,engagementId}=grant;
    const published=await tx.$queryRaw<NativePortalJournalPublication[]>`SELECT p.* FROM "NativePortalJournalPublication" p
      JOIN "AdjustmentJournal" j
        ON (j."firmId",j."clientId",j."engagementId",j.id,j.version,j."nativePortalPublicationId")=
           (p."firmId",p."clientId",p."engagementId",p."journalId",p."journalRevision",p.id)
      WHERE (p."firmId",p."clientId",p."engagementId",p."portalUserId",p."membershipId",p."membershipVersion",p."termsReceiptId",p."termsDigest")=
        (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${session.portalUserId}::uuid,${grant.id}::uuid,
         ${grant.version}::int,${receipt}::uuid,${digest}::text)
      AND NOT EXISTS (SELECT 1 FROM "NativePortalJournalRevocation" r WHERE r."publicationId"=p.id)
      ORDER BY j."createdAt" DESC,j.id ASC LIMIT 51`;
    if(published.length>50)throw gate();
    const items=[];
    for(const p of published){
      if(await tx.nativePortalJournalRevocation.findUnique({where:{publicationId:p.id}}))continue;
      // A currentness rejection deliberately fails the entire page instead of claiming a complete queue.
      const {snapshot:s}=await portalSnapshot(tx,p,session.portalUserId,session.id);
      items.push({id:s.journalId,number:s.journalNumber,revision:s.revision,purpose:s.purpose,status:s.status,currency:s.currency});
    }
    const start=page*25;
    return {nativePublishedJournalOnly:true,items:items.slice(start,start+25),page,hasMore:start+25<items.length};
  });
}
export function nativePortalJournalDetail(token:string,rawId:string,rawQuery:unknown){
  const id=parse(uid,rawId);parse(strictEmpty,rawQuery);
  return consistentPortal(token,async(tx,p,s)=>{
    const pub=await portalPublication(tx,p,s.portalUserId,id);
    const {snapshot,reviewBasis}=await portalSnapshot(tx,pub,s.portalUserId,s.id);
    const decision=await tx.nativePortalJournalDecision.findFirst({where:{firmId:pub.firmId,clientId:pub.clientId,
      engagementId:pub.engagementId,publicationId:pub.id,portalUserId:s.portalUserId}});
    return {...snapshot,reviewBasis,canDecide:!decision,blocker:decision?'A management decision is already retained.':null,
      management:decision?portalReceipt(decision,pub).management:null};
  });
}
export function nativePortalJournalReceipt(token:string,rawId:string,request:string,rawQuery:unknown){
  const id=parse(uid,rawId),q=parse(uid,request),{requestHash}=parse(lookup,rawQuery);
  return consistentPortal(token,async(tx,p,s)=>{
    const pub=await portalPublication(tx,p,s.portalUserId,id);
    await portalSnapshot(tx,pub,s.portalUserId,s.id);
    const prior=await portalPrior(tx,pub,s.portalUserId,q);
    if(!prior)return {found:false,receipt:null};
    if(prior.portalSessionId!==s.id)throw stale();
    if(prior.publicationId!==pub.id||prior.requestHash!==requestHash)throw conflict();
    return {found:true,receipt:portalReceipt(prior,pub)};
  });
}
export function nativePortalJournalCommand(token:string,rawId:string,body:unknown,execute:boolean){
  const id=parse(uid,rawId),b=parse(portalBody,body);
  if(b.reviewed!==execute || (execute?!b.expectedRequestHash:!!b.expectedRequestHash))throw invalid();
  return pg(()=>db.$transaction(async tx=>{
    const auth=await financeIdentity(tx,token),s=auth.session,u=s.portalUserId;
    const p=await terms(tx,auth.grants,u);
    const pub=await portalPublication(tx,p,u,id);
    const {reviewBasis}=await portalSnapshot(tx,pub,u,s.id);
    if(execute){
      const prior=await portalPrior(tx,pub,u,b.requestId);
      if(prior){
        if(prior.portalSessionId!==s.id)throw stale();
        if(prior.publicationId!==pub.id||prior.requestHash!==b.expectedRequestHash||prior.reviewBasis!==b.reviewBasis||
          prior.decision!==b.decision||prior.reason!==b.reason||prior.evidenceReference!==b.evidenceReference)throw conflict();
        return {value:portalReceipt(prior,pub)};
      }
    }
    if(b.reviewBasis!==reviewBasis)throw stale();
    const {firmId:f,clientId:c,engagementId:g}=pub;
    const [row]=await tx.$queryRaw<Array<{proof:unknown}>>`SELECT native_portal_journal_decision_preview(
      ${f}::uuid,${c}::uuid,${g}::uuid,${u}::uuid,${s.id}::uuid,${pub.id}::uuid,${p.receipt}::uuid,${p.digest}::text,
      ${b.requestId}::uuid,${b.decision}::text,${b.reason}::text,${b.evidenceReference}::text) AS proof`;
    const proof=decisionProof.parse(row?.proof);
    if(proof.reviewBasis!==reviewBasis||proof.snapshot.journalId!==pub.journalId)throw stale();
    if(!execute)return {value:{reviewBasis,requestHash:proof.requestHash,decision:b.decision,evidenceMode:'SIGNED_IN',
      reason:b.reason,evidenceReference:b.evidenceReference,canProceed:true,blocker:null}};
    if(proof.requestHash!==b.expectedRequestHash)throw stale();
    const again=await financeIdentity(tx,token),p2=await terms(tx,again.grants,u);
    if(again.session.id!==s.id||p2.grant.id!==p.grant.id||p2.grant.version!==p.grant.version||p2.receipt!==p.receipt||p2.digest!==p.digest)
      throw stale();
    const [retained]=await tx.$queryRaw<NativePortalJournalDecision[]>`INSERT INTO "NativePortalJournalDecision"
      (id,"firmId","clientId","engagementId","publicationId","portalUserId","portalSessionId","termsReceiptId","termsDigest",
      "requestId","reviewBasis","requestHash",decision,reason,"evidenceReference",reviewed)
      VALUES (${randomUUID()}::uuid,${f}::uuid,${c}::uuid,${g}::uuid,${pub.id}::uuid,${u}::uuid,${s.id}::uuid,
      ${p.receipt}::uuid,${p.digest},${b.requestId}::uuid,${proof.reviewBasis},${proof.requestHash},${b.decision},${b.reason},${b.evidenceReference},true)
      RETURNING *`;
    if(!retained)throw gate();
    return {value:portalReceipt(retained,pub)};
  },{isolationLevel:'ReadCommitted',timeout:30_000}));
}

export async function hasNativePortalJournalPublication(tx:Tx, scope:Scope, journalId:string, journalRevision:number) {
  return !!await tx.nativePortalJournalPublication.findFirst({where:{...scope,journalId,journalRevision},select:{id:true}});
}

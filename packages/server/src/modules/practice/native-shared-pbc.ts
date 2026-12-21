import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativeSharedPbcEvent, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { financeIdentity, portalFinanceSnapshot, type PortalFinanceGrant } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { commercialOnboardingCleared, requireNativePortalTerms } from '../commercial/public.js';
import { nativePbcPdfPortalProjection, nativePbcPdfStaffProjection } from './native-pbc-pdf.js';
import { nativePbcDelegatedDetail, nativePbcOwnerDelegationProjection, nativePbcPermitHint } from './native-pbc-text-delegation.js';

type Tx=Prisma.TransactionClient;
type Scope={firmId:string;clientId:string;engagementId:string};
type ClientSession={id:string;portalUserId:string};
type Action='PROPOSE'|'PUBLISH'|'MORE_FILES'|'REPLY';
const uid=z.guid().toLowerCase().refine(v=>v!=='00000000-0000-0000-0000-000000000000');
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const message=(max:number)=>z.string().trim().min(1).max(max).refine(v=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\p{Cs}/u.test(v));
const empty=z.strictObject({});
const idempotency={requestId:uid,reviewed:z.boolean(),reviewBasis:hash.nullish(),expectedRequestHash:hash.nullish()};
const fields={description:message(4000),clientOwnerId:uid,membershipId:uid,reviewerId:uid,dueDate:z.iso.date(),
  requestedFormat:z.string().trim().max(100).nullish().transform(v=>v||null)};
const proposer=z.strictObject({...fields,...idempotency});
const publisher=z.strictObject({...fields,...idempotency,proposalId:uid});
const conversation=z.strictObject({...idempotency,body:message(4000),expectedConversationRevision:z.string().regex(/^(0|[1-9][0-9]{0,3})$/)});
const lookup=z.strictObject({requestHash:hash});
const originalPage=z.string().regex(/^(0|[1-9][0-9]{0,4})$/).transform(Number).refine(v=>v<=10000);
const originalSize=z.enum(['10','25','50']).transform(Number);
const historyQuery=z.strictObject({uploadPage:originalPage.optional(),conversationPage:originalPage.optional(),pageSize:originalSize.optional()});
const requestSnapshot=z.object({area:z.literal('Client documents'),objective:message(4000),instructions:message(4000),
  requestedFormat:z.string().max(100).nullable(),dueDate:z.iso.date(),periodStart:z.iso.date(),periodEnd:z.iso.date()});
const commandProof=z.object({requestId:uid,action:z.enum(['PROPOSE','PUBLISH','MORE_FILES','REPLY']),reviewBasis:hash,requestHash:hash,
  fields:z.record(z.string(),z.unknown()),canProceed:z.literal(true),blockers:z.tuple([])});
const context=z.object({activationId:uid,serviceRoute:z.literal('FinancialStatementAudit'),periodStart:z.iso.date(),periodEnd:z.iso.date()});
const staging=['PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW'];
const denied=()=>new UiError(403,'scope.denied','The requested text-only PBC scope is unavailable.');
const invalid=()=>new UiError(400,'request.invalid');
const gate=()=>new UiError(409,'gate.blocked','The current text-only PBC request cannot be changed.');
const stale=()=>new UiError(409,'revision.stale','Refresh and review this exact request again.');
const conflict=()=>new UiError(409,'idempotency.conflict');
const supported={nativePortalTextPbcOnly:true,attachmentsAvailable:false,notificationDispatchEnabled:false} as const;

function parse<T>(s:z.ZodType<T>,value:unknown){const r=s.safeParse(value);if(!r.success)throw invalid();return r.data;}
function asScope(p:Scope):Scope {const {firmId,clientId,engagementId}=p;return {firmId,clientId,engagementId};}
async function pg<T>(read:()=>Promise<T>){
  try{return await read();}catch(e){
    const x=e as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
    switch(x?.meta?.driverAdapterError?.cause?.originalCode??x?.meta?.code??x?.code){
      case '22023':case '22P02':case '22008':throw invalid();case '42501':throw denied();case '23514':throw gate();
      case '40001':case 'P2034':throw stale();case '23505':case 'P2002':throw conflict();default:throw e;
    }
  }
}
async function consistent<T>(read:()=>Promise<T>){const a=await read();if(!isDeepStrictEqual(a,await read()))throw stale();return a;}
async function sqlScope(tx:Tx,scope:Scope){
  const {firmId:f,clientId:c,engagementId:g}=scope;
  const [row]=await tx.$queryRaw<{state:unknown}[]>`SELECT native_shared_pbc_context(${f}::uuid,${c}::uuid,${g}::uuid) AS state`;
  if(!await commercialOnboardingCleared(tx,scope))throw denied();
  return context.parse(row?.state);
}
async function admitted(tx:Tx,scope:Scope){
  const row=await tx.engagement.findFirst({where:{id:scope.engagementId,firmId:scope.firmId,clientId:scope.clientId,
    serviceRoute:'FinancialStatementAudit'},select:{state:true}});
  return !!row && staging.includes(row.state) && !!await tx.engagementActivation.findFirst({where:scope,select:{id:true}}) &&
    !await tx.engagementHold.findFirst({where:{...scope,releasedAt:null},select:{id:true}});
}
async function staffFlags(tx:Tx,scope:Scope,actorId:string){
  const member=await tx.membership.findFirst({where:{...scope,userId:actorId,user:{active:true}},select:{role:true,user:{select:{role:true}}}});
  if(!member||member.role!==member.user.role||!await hasCapability(tx,actorId,'ENGAGEMENT_READ',scope)||
      !await hasCapability(tx,actorId,'FIELDWORK_WRITE',scope))return {canPropose:false,canPublish:false};
  return {canPropose:member.role==='PREPARER',canPublish:['APPROVER','REVIEWER'].includes(member.role) &&
    await hasCapability(tx,actorId,'REVIEW_RESOLVE',scope) && await hasCapability(tx,actorId,'NATIVE_PBC_PUBLISH',scope)};
}
async function sqlStaff(tx:Tx,scope:Scope,actor:StaffSessionActor,publish:boolean){
  if(!actor.staff)throw denied();
  const {firmId:f,clientId:c,engagementId:g}=scope;
  await tx.$queryRaw`SELECT native_shared_pbc_staff(${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,
    ${actor.sessionId}::uuid,${BigInt(actor.generation)}::bigint,${publish})::text`;
}
async function staffScope(tx:Tx,actor:StaffSessionActor,engagement:string){
  if(!actor.staff)throw denied();
  await requireStaffSession(tx,actor);
  const row=await tx.engagement.findFirst({where:{id:engagement,firmId:actor.firmId},select:{clientId:true}});
  if(!row)throw denied();
  const scope={firmId:actor.firmId,clientId:row.clientId,engagementId:engagement};
  const flags=await staffFlags(tx,scope,actor.userId);
  if(!flags.canPropose&&!flags.canPublish)throw denied();
  return {scope,flags};
}
export async function nativeSharedPbcHint(tx:Tx,actor:StaffSessionActor,scope:Scope){
  if(!actor.staff || actor.firmId!==scope.firmId || !await admitted(tx,scope))return false;
  const flags=await staffFlags(tx,scope,actor.userId);
  return (flags.canPropose||flags.canPublish) && await commercialOnboardingCleared(tx,scope);
}

// Only publication issues a request. Replies and follow-ups advance its review
// revision. Neither is an acceptance or closure event.
export async function issuedNativeRequestReader(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const scope = { firmId: actor.firmId, clientId };
  const publications = { ...scope, action: 'PUBLISH' };
  const groups = await tx.nativeSharedPbcEvent.groupBy({ by: ['engagementId'], where: publications });
  const covered = new Set<string>();
  for (const { engagementId } of groups) {
    if (!await nativeSharedPbcHint(tx, actor, { ...scope, engagementId })) return null;
    covered.add(engagementId);
  }
  return async (after: string | undefined, take: number) => {
    const rows = await tx.nativeSharedPbcEvent.findMany({
      where: { ...publications, ...(after && { id: { gt: after } }) }, select: { id: true, engagementId: true },
      orderBy: { id: 'asc' }, take,
    });
    if (rows.some(row => !covered.has(row.engagementId))) return null;
    // Match the whole key interval, including gaps and the tail, so orphaned
    // conversations cannot disappear between pages of publications.
    const through = rows.length === take ? rows.at(-1)?.id : undefined;
    const revisions = await tx.nativeSharedPbcEvent.groupBy({
      by: ['engagementId', 'pbcRequestId'],
      where: { ...scope, pbcRequestId: { not: null, ...(after && { gt: after }), ...(through && { lte: through }) } },
      _max: { conversationRevision: true }, orderBy: { pbcRequestId: 'asc' }, take: take + 1,
    });
    if (revisions.length !== rows.length) return null;
    const issued = [];
    for (const [index, row] of rows.entries()) {
      const event = revisions[index];
      if (!event || event.pbcRequestId !== row.id || event.engagementId !== row.engagementId ||
          event._max.conversationRevision === null) return null;
      issued.push({ ...row, state: 'PUBLISHED', revision: event._max.conversationRevision.toString() });
    }
    return issued;
  };
}

async function terms(tx:Tx,grants:PortalFinanceGrant[],portalUserId:string){
  await requireNativePortalTerms(tx,grants,portalUserId);
  const g=grants.length===1?grants[0]:undefined;
  if(!g)throw denied();
  const proof=await tx.portalFirstSignInReceipt.findFirst({where:{...asScope(g),portalUserId,membershipId:g.id,
    identityPath:'UNOBSERVED',observedSignInAt:null},select:{id:true,nativeConsent:{select:{termsDigest:true,membershipVersion:true}}}});
  if(!proof?.nativeConsent || proof.nativeConsent.membershipVersion!==g.version)throw denied();
  return {grant:g,receipt:proof.id,digest:proof.nativeConsent.termsDigest};
}
async function recipient(tx:Tx,scope:Scope,membershipId:string){
  const named=await tx.portalMembership.findFirst({where:{...scope,id:membershipId,revokedAt:null,releasedAt:null,archivedAt:null,
    advanceClearedAt:{lte:new Date()},portalUser:{active:true,mustChangePassword:false}},
    select:{id:true,portalUserId:true,portalUser:{select:{email:true}}}});
  if(!named)throw denied();
  const candidates=await tx.portalMembership.findMany({where:{portalUserId:named.portalUserId,revokedAt:null,releasedAt:null,archivedAt:null,
    advanceClearedAt:{not:null},engagement:{state:{notIn:['COMPLIANCE_COUNTDOWN','ARCHIVED_READ_ONLY']}}},
    select:{id:true,version:true,firmId:true,clientId:true,engagementId:true,advanceClearedAt:true},take:51});
  if(candidates.length>50 || new Set(candidates.map(x=>x.firmId)).size!==1)throw denied();
  const grants:PortalFinanceGrant[]=[];
  for(const g of candidates)if(await commercialOnboardingCleared(tx,g))grants.push(g);
  const t=await terms(tx,grants,named.portalUserId);
  if(t.grant.id!==named.id)throw denied();
  return {...t,portalUserId:named.portalUserId,name:named.portalUser.email};
}
async function publication(tx:Tx,scope:Scope,id:string){
  const row=await tx.nativeSharedPbcEvent.findFirst({where:{...scope,id,action:'PUBLISH'}});
  if(!row)throw denied();
  return row;
}
async function requireClient(tx:Tx,p:Awaited<ReturnType<typeof terms>>,s:ClientSession,id:string){
  const row=await publication(tx,asScope(p.grant),id);
  if(row.recipientMembershipId!==p.grant.id || row.recipientMembershipVersion!==p.grant.version ||
    row.recipientUserId!==s.portalUserId || row.termsReceiptId!==p.receipt || row.termsDigest!==p.digest)throw denied();
  await tx.$queryRaw`SELECT native_shared_pbc_participant(${row.firmId}::uuid,${row.clientId}::uuid,${row.engagementId}::uuid,
    ${s.portalUserId}::uuid,${s.id}::uuid,${id}::uuid,${p.receipt}::uuid,${p.digest}::text)`;
  return row;
}
async function timeline(tx:Tx,p:NativeSharedPbcEvent,page:number,size:number){
  const rows=await tx.nativeSharedPbcEvent.findMany({where:{...asScope(p),pbcRequestId:p.id,action:{in:['MORE_FILES','REPLY']}},
    orderBy:[{conversationRevision:'asc'}],skip:page*size,take:size+1});
  return {conversation:rows.slice(0,size).map(x=>({id:uid.parse(x.communicationId),at:x.createdAt.toISOString(),
    speaker:x.actorKind==='CLIENT'?'client':'staff',body:z.object({body:message(4000)}).parse(x.fields).body})),
    hasMoreConversation:rows.length>size};
}
async function revision(tx:Tx,p:NativeSharedPbcEvent){
  return (await tx.nativeSharedPbcEvent.aggregate({where:{...asScope(p),pbcRequestId:p.id},_max:{conversationRevision:true}}))
    ._max.conversationRevision?.toString()??'0';
}
async function parked(tx:Tx,row:NativeSharedPbcEvent){
  if(!['PUBLISH','MORE_FILES'].includes(row.action))return null;
  const effect=await tx.nativeParkedPbcNotification.findUnique({where:{eventId:row.id}});
  if(!effect || effect.dispatchEnabled || effect.state!=='QUEUED' || effect.pbcRequestId!==row.pbcRequestId ||
    effect.recipientMembershipId!==row.recipientMembershipId)throw gate();
  return 'QUEUED_DISPATCH_DISABLED';
}
async function staffReceipt(tx:Tx,r:NativeSharedPbcEvent){return {requestId:r.requestId,requestHash:r.requestHash,action:r.action,
  proposalId:r.proposalId,pbcRequestId:r.pbcRequestId,communicationId:r.communicationId,
  conversationRevision:r.conversationRevision?.toString()??null,notificationState:await parked(tx,r)};}
function replyReceipt(r:NativeSharedPbcEvent){return {requestId:r.requestId,pbcRequestId:uid.parse(r.pbcRequestId),
  communicationId:uid.parse(r.communicationId),bodySha256:hash.parse(r.bodySha256)};}
function assertReviewed(data:{reviewed:boolean;reviewBasis?:string|null;expectedRequestHash?:string|null},execute:boolean){
  if(data.reviewed!==execute||(execute?!data.reviewBasis||!data.expectedRequestHash:!!data.reviewBasis||!!data.expectedRequestHash))throw invalid();
}

export function nativeSharedPbcStaffWorkspace(actor:StaffSessionActor,rawEngagement:string,query:unknown){
  const engagement=parse(uid,rawEngagement);parse(empty,query);
  return pg(()=>consistent(()=>db.$transaction(async tx=>{
    const {scope,flags}=await staffScope(tx,actor,engagement);
    const ctx=await sqlScope(tx,scope);
    await sqlStaff(tx,scope,actor,flags.canPublish);
    const owners=await tx.portalMembership.findMany({where:{...scope,revokedAt:null,releasedAt:null,archivedAt:null,
      advanceClearedAt:{lte:new Date()},portalUser:{active:true,mustChangePassword:false}},orderBy:{id:'asc'},select:{id:true},take:51});
    if(owners.length>50)throw gate();
    const clientOwners=[];
    for(const o of owners)try{const r=await recipient(tx,scope,o.id);clientOwners.push({id:r.portalUserId,membershipId:o.id,name:r.name});}
      catch(e){if(!(e instanceof UiError)||e.getStatus()!==403)throw e;}
    const reviewSeats=await tx.membership.findMany({where:{...scope,role:{in:['REVIEWER','APPROVER']},user:{active:true}},
      select:{userId:true,user:{select:{displayName:true,email:true}}},orderBy:{userId:'asc'},take:51});
    if(reviewSeats.length>50)throw gate();
    const reviewers=[];
    for(const reviewer of reviewSeats)if(reviewer.userId!==actor.userId && (await staffFlags(tx,scope,reviewer.userId)).canPublish)
      reviewers.push({id:reviewer.userId,name:reviewer.user.displayName?.trim()||reviewer.user.email});
    const rows=await tx.nativeSharedPbcEvent.findMany({where:{...scope,activationId:ctx.activationId,action:{in:['PROPOSE','PUBLISH']}},
      orderBy:[{createdAt:'desc'},{id:'asc'}],take:101});
    if(rows.length>100)throw gate();
    const published=rows.filter(x=>x.action==='PUBLISH');
    const proposals=rows.filter(x=>x.action==='PROPOSE' && (x.actorUserId===actor.userId || x.reviewerUserId===actor.userId)
      && !published.some(p=>p.proposalId===x.id)).map(x=>({id:x.id,proposerId:x.actorUserId,
        ...z.object(fields).parse(x.fields),canPublish:flags.canPublish && x.reviewerUserId===actor.userId}));
    const requests=[];
    for(const p of published){
      const s=requestSnapshot.parse(p.requestSnapshot);
      const notificationState=await parked(tx,p);
      const {conversation,hasMoreConversation}=await timeline(tx,p,0,25);
      requests.push({id:p.id,area:s.area,objective:s.objective,dueDate:s.dueDate,state:'Sent',revision:'2',
        conversationRevision:await revision(tx,p),intents:null,acceptance:null,canRequestMore:flags.canPublish && p.reviewerUserId===actor.userId &&
          clientOwners.some(m=>m.membershipId===p.recipientMembershipId),canStartReview:false,canAccept:false,
        timeline:conversation,hasMoreConversation,notificationState,...await nativePbcPdfStaffProjection(tx,p,actor),...await nativePbcPermitHint(tx,p,actor)});
    }
    return {...supported,engagementId:engagement,serviceRoute:ctx.serviceRoute,periodStart:ctx.periodStart,periodEnd:ctx.periodEnd,
      canPropose:flags.canPropose,canPublish:flags.canPublish,clientOwners,reviewers,proposals,requests,
      attachmentsAvailable:requests.some(x=>x.nativeLocalPbcPdfAvailable===true)};
  },{isolationLevel:'ReadCommitted',timeout:30_000})));
}
async function prior(tx:Tx,scope:Scope,actorKind:'STAFF'|'CLIENT',actorUserId:string,session:string,epoch:bigint,q:string){
  const row=await tx.nativeSharedPbcEvent.findFirst({where:{firmId:scope.firmId,actorKind,actorUserId,requestId:q}});
  if(row){
    if(row.clientId!==scope.clientId||row.engagementId!==scope.engagementId)throw conflict();
    if(row.actorSessionId!==session||row.actorEpoch!==epoch)throw stale();
  }
  return row;
}
async function preview(tx:Tx,scope:Scope,actorId:string,sessionId:string,epoch:bigint,a:Action,target:string|null,q:string,
    proof:{receipt:string;digest:string},fields:unknown){
  const [raw]=await tx.$queryRaw<{p:unknown}[]>`SELECT native_shared_pbc_preview(${scope.firmId}::uuid,${scope.clientId}::uuid,
    ${scope.engagementId}::uuid,${actorId}::uuid,${sessionId}::uuid,${epoch}::bigint,${a}::text,${target}::uuid,
    ${q}::uuid,${proof.receipt}::uuid,${proof.digest}::text,${JSON.stringify(fields)}::jsonb) AS p`;
  const data=commandProof.parse(raw?.p);
  if(data.requestId!==q||data.action!==a||!isDeepStrictEqual(data.fields,fields))throw stale();
  return data;
}
async function write(tx:Tx,scope:Scope,actorId:string,sessionId:string,epoch:bigint,a:Action,target:string|null,q:string,
    p:{receipt:string;digest:string},value:z.output<typeof commandProof>){
  const [row]=await tx.$queryRaw<NativeSharedPbcEvent[]>`INSERT INTO "NativeSharedPbcEvent"
    (id,"firmId","clientId","engagementId",action,"proposalId","pbcRequestId","termsReceiptId","termsDigest",
     "actorUserId","actorSessionId","actorEpoch","requestId",reviewed,"reviewBasis","requestHash",fields)
    VALUES (${randomUUID()}::uuid,${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.engagementId}::uuid,${a},
      ${a==='PUBLISH'?target:null}::uuid,${a==='MORE_FILES'||a==='REPLY'?target:null}::uuid,
      ${p.receipt}::uuid,${p.digest},${actorId}::uuid,${sessionId}::uuid,${epoch}::bigint,${q}::uuid,true,
      ${value.reviewBasis},${value.requestHash},${JSON.stringify(value.fields)}::jsonb) RETURNING *`;
  if(!row||row.action!==a||row.requestHash!==value.requestHash)throw stale();
  return row;
}
export function nativeSharedPbcStaffAction(actor:StaffSessionActor,rawId:string,raw:unknown,
    a:'PROPOSE'|'PUBLISH'|'MORE_FILES',execute:boolean){
  const id=parse(uid,rawId);
  const decoded=a==='PROPOSE'?parse(proposer,raw):a==='PUBLISH'?parse(publisher,raw):parse(conversation,raw);
  assertReviewed(decoded,execute);
  const {requestId,reviewed:_reviewed,reviewBasis,expectedRequestHash,...remaining}=decoded;
  const target=a==='MORE_FILES'?id:'proposalId' in remaining?parse(uid,remaining.proposalId):null;
  const material='proposalId' in remaining ? (({proposalId:_p,...f})=>f)(remaining) : remaining;
  return pg(()=>db.$transaction(async tx=>{
    let engagement=id;
    if(a==='MORE_FILES'){
      const origin=await tx.nativeSharedPbcEvent.findFirst({where:{id,firmId:actor.firmId,action:'PUBLISH'},select:{engagementId:true}});
      if(!origin)throw denied();
      engagement=origin.engagementId;
    }
    const {scope}=await staffScope(tx,actor,engagement);
    await sqlScope(tx,scope);
    await sqlStaff(tx,scope,actor,a!=='PROPOSE');
    const epoch=BigInt(actor.generation);
    const row=await prior(tx,scope,'STAFF',actor.userId,actor.sessionId,epoch,requestId);
    if(row){
      if(!execute||row.action!==a||row.reviewBasis!==reviewBasis||row.requestHash!==expectedRequestHash||
        !isDeepStrictEqual(row.fields,material)|| (a==='PUBLISH'&&row.proposalId!==target)||
        (a==='MORE_FILES'&&row.pbcRequestId!==target))throw conflict();
      await parked(tx,row);
      return {value:a==='MORE_FILES'?true:row.id};
    }
    const m='membershipId' in material?material.membershipId:(await publication(tx,scope,id)).recipientMembershipId;
    const contact=await recipient(tx,scope,m);
    if('clientOwnerId' in material&&material.clientOwnerId!==contact.portalUserId)throw denied();
    const proof=await preview(tx,scope,actor.userId,actor.sessionId,epoch,a,target,requestId,contact,material);
    // The proposal identity is a separately bound SQL target, not a field the
    // client can choose again after independently reviewing this preview.
    if(!execute)return {value:a==='PUBLISH'?{...proof,fields:{...material,proposalId:target}}:proof};
    if(reviewBasis!==proof.reviewBasis||expectedRequestHash!==proof.requestHash)throw stale();
    const saved=await write(tx,scope,actor.userId,actor.sessionId,epoch,a,target,requestId,contact,proof);
    await parked(tx,saved);
    return {value:a==='MORE_FILES'?true:saved.id};
  },{isolationLevel:'ReadCommitted',timeout:30_000}));
}
export function nativeSharedPbcStaffReceipt(actor:StaffSessionActor,rawEngagement:string,rawRequest:string,query:unknown){
  const engagement=parse(uid,rawEngagement),q=parse(uid,rawRequest),{requestHash}=parse(lookup,query);
  return pg(()=>consistent(()=>db.$transaction(async tx=>{
    const {scope,flags}=await staffScope(tx,actor,engagement);
    await sqlScope(tx,scope);
    await sqlStaff(tx,scope,actor,flags.canPublish);
    const row=await prior(tx,scope,'STAFF',actor.userId,actor.sessionId,BigInt(actor.generation),q);
    if(row&&row.requestHash!==requestHash)throw conflict();
    return {found:!!row,receipt:row?await staffReceipt(tx,row):null};
  },{isolationLevel:'ReadCommitted',timeout:30_000})));
}

function clientRead<T>(token:string,read:(tx:Tx,p:Awaited<ReturnType<typeof terms>>,s:ClientSession)=>Promise<T>){
  return pg(()=>consistent(()=>portalFinanceSnapshot(token,async(tx,grants,s)=>{
    const p=await terms(tx,grants,s.portalUserId);
    await sqlScope(tx,asScope(p.grant));
    return read(tx,p,s);
  })));
}
export async function nativeSharedPbcPortalWorkspace(tx:Tx,grants:PortalFinanceGrant[],s:ClientSession,page:number,pageSize:number) {
  const p=await terms(tx,grants,s.portalUserId),scope=asScope(p.grant);
  if(!await admitted(tx,scope))return {nativePortalTextPbcAvailable:false as const,requests:null,hasMoreRequests:null};
  if(!Number.isInteger(page)||page<0||page>10000||![10,25,50].includes(pageSize))throw invalid();
  const ctx=await sqlScope(tx,scope);
  const rows=await tx.$queryRaw<NativeSharedPbcEvent[]>`SELECT * FROM "NativeSharedPbcEvent"
    WHERE ("firmId","clientId","engagementId","activationId","recipientMembershipId","recipientMembershipVersion","recipientUserId","termsReceiptId","termsDigest")=
    (${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.engagementId}::uuid,${ctx.activationId}::uuid,${p.grant.id}::uuid,
     ${p.grant.version}::int,${s.portalUserId}::uuid,${p.receipt}::uuid,${p.digest}::text) AND action='PUBLISH'
    ORDER BY ("requestSnapshot"->>'dueDate') ASC,id ASC OFFSET ${page*pageSize} LIMIT ${pageSize+1}`;
  const requests=[];
  for(const row of rows.slice(0,pageSize)){
    await requireClient(tx,p,s,row.id);
    const v=requestSnapshot.parse(row.requestSnapshot),pdf=await nativePbcPdfPortalProjection(tx,row,p,s);
    requests.push({id:row.id,area:v.area,objective:v.objective,periodStart:v.periodStart,periodEnd:v.periodEnd,dueDate:v.dueDate,
      state:'Sent',delegated:false,clarificationReason:null,clarificationReasonTruncated:false,canWrite:true,canUpload:pdf.canUpload===true,canReply:true});
  }
  return {nativePortalTextPbcAvailable:true as const,requests,hasMoreRequests:rows.length>pageSize};
}
export function nativeSharedPbcDetail(token:string,rawId:string,query:unknown){
  const id=parse(uid,rawId);parse(empty,query);
  return clientRead(token,async(tx,p,s)=>{
    // A strictly separate summary-only projection cannot inherit any conversation/upload authority.
    const delegated=await nativePbcDelegatedDetail(tx,p,s,id);
    if(delegated)return delegated;
    const r=await requireClient(tx,p,s,id),v=requestSnapshot.parse(r.requestSnapshot);
    const {conversation,hasMoreConversation}=await timeline(tx,r,0,25);
    return {...supported,id:r.id,area:v.area,objective:v.objective,instructions:v.instructions,
      requestedFormat:v.requestedFormat??'Not specified',dueDate:v.dueDate,state:'Sent',revision:'2',
      firstSignIn:{completed:true,identityPath:'UNOBSERVED',canComplete:false,message:'Current terms recorded.'},canWrite:true,
      canDelegate:false,delegations:null,candidates:null,uploads:null,conversation,clarificationReason:null,
      hasMoreUploads:null,hasMoreConversation,canManageDelegations:false,acceptance:null,canUpload:false,canReply:true,
      conversationRevision:await revision(tx,r),...await nativePbcPdfPortalProjection(tx,r,p,s),...await nativePbcOwnerDelegationProjection(tx,r,p,s)};
  });
}
export function nativeSharedPbcHistory(token:string,rawId:string,query:unknown){
  const id=parse(uid,rawId),{uploadPage=0,conversationPage=0,pageSize=25}=parse(historyQuery,query);
  return clientRead(token,async(tx,p,s)=>{
    const r=await requireClient(tx,p,s,id);
    return {...supported,requestId:id,uploadPage,conversationPage,pageSize,uploads:null,hasMoreUploads:null,
      ...await timeline(tx,r,conversationPage,pageSize),conversationRevision:await revision(tx,r),...await nativePbcPdfPortalProjection(tx,r,p,s)};
  });
}
export function nativeSharedPbcReplyReceipt(token:string,rawId:string,rawRequest:string,query:unknown){
  const id=parse(uid,rawId),q=parse(uid,rawRequest);parse(empty,query);
  return clientRead(token,async(tx,p,s)=>{
    const pub=await requireClient(tx,p,s,id),row=await prior(tx,asScope(pub),'CLIENT',s.portalUserId,s.id,0n,q);
    if(!row)return null;
    if(row.pbcRequestId!==id||row.action!=='REPLY')throw conflict();
    return replyReceipt(row);
  });
}
export function nativeSharedPbcReplyCommand(token:string,rawId:string,raw:unknown,execute:boolean){
  const id=parse(uid,rawId),b=parse(conversation,raw);
  assertReviewed(b,execute);
  const {requestId,reviewed:_reviewed,reviewBasis,expectedRequestHash,...fields}=b;
  return pg(()=>db.$transaction(async tx=>{
    const auth=await financeIdentity(tx,token),s=auth.session;
    const p=await terms(tx,auth.grants,s.portalUserId);
    const pub=await requireClient(tx,p,s,id),scope=asScope(pub);
    const row=await prior(tx,scope,'CLIENT',s.portalUserId,s.id,0n,requestId);
    if(row){
      if(!execute||row.action!=='REPLY'||row.pbcRequestId!==id||row.reviewBasis!==reviewBasis||row.requestHash!==expectedRequestHash||
        !isDeepStrictEqual(row.fields,fields))throw conflict();
      return {value:replyReceipt(row)};
    }
    const result=await preview(tx,scope,s.portalUserId,s.id,0n,'REPLY',id,requestId,p,fields);
    if(!execute)return {value:result};
    if(reviewBasis!==result.reviewBasis||expectedRequestHash!==result.requestHash)throw stale();
    const current=await financeIdentity(tx,token),p2=await terms(tx,current.grants,s.portalUserId);
    if(current.session.id!==s.id||p2.grant.id!==p.grant.id||p2.grant.version!==p.grant.version||p2.receipt!==p.receipt||p2.digest!==p.digest)
      throw stale();
    const saved=await write(tx,scope,s.portalUserId,s.id,0n,'REPLY',id,requestId,p,result);
    return {value:replyReceipt(saved)};
  },{isolationLevel:'ReadCommitted',timeout:30_000}));
}

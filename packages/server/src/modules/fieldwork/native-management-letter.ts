import { createHash,randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { planningCapability } from '../../platform/authorization.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import type { PortalFinanceGrant } from '../../platform/portal-auth.js';
import { financeIdentity,portalFinanceSnapshot,requirePortalCsrf } from '../../platform/portal-auth.js';
import { renderDeliverableDocx } from '../../platform/deliverable-docx.js';
import { commercialOnboardingCleared,requireNativePortalTerms } from '../commercial/public.js';
import { blocked,completionWrite,conflict,denied,type CompletionActor as Actor,type CompletionAuthority as Context,type CompletionTx as Tx } from './completion-authority.js';
import { differenceRead,digest,exactQuery,id,invalid,mapSql,requestLookup,stale } from './native-audit-differences.js';

type Scope={firmId:string;clientId:string;engagementId:string};
type StaffAction='DRAFT'|'SHARE'|'WITHDRAW'|'RESOLVE';
type Proof={reviewBasis:string;requestHash:string;[key:string]:unknown};
type DraftMeta={id:string;version:number;sha256:string;byteCount:number;fileName:string;sourceDigest:string;actorUserId:string};
const marker={nativeUnsignedManagementLetterOnly:true};
const message='Unsigned management letter draft generated for review. Not issued or signed.';
export const letterMime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const bounded=(n:number)=>z.string().trim().min(1).max(n).refine(v=>!/\p{Cs}|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v));
const envelope={requestId:id,reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional()};
const draftForm=z.strictObject({...envelope,kind:z.literal('MANAGEMENT_LETTER')});
const shareForm=z.strictObject({...envelope,membershipId:id});
const withdrawForm=z.strictObject({...envelope,reviewId:id,reason:bounded(2000)});
const resolveForm=z.strictObject({...envelope,resolution:bounded(4000)});
const commentForm=z.strictObject({requestId:id,body:bounded(4000)});
const ackForm=z.strictObject({reviewed:z.literal(true),sha256:digest});
const draftProof=z.object({deliverableId:id,engagementId:id,requestId:id,kind:z.literal('MANAGEMENT_LETTER'),version:z.string().regex(/^[1-9][0-9]{0,2}$/),
  reviewBasis:digest,artifactDate:z.iso.date(),fileName:z.string().regex(/^management-letter-[0-9a-f-]{36}-v[1-9][0-9]{0,2}\.docx$/),
  model:z.object({clientName:bounded(400),firmName:bounded(400),sourceDigest:digest,periodEnd:z.iso.date(),
    findings:z.array(z.object({findingType:bounded(100),impact:bounded(20000),recommendation:bounded(2000),managementResponse:bounded(20000).nullable()}).passthrough()).min(1).max(50)}).passthrough()
}).passthrough();
type Target={engagementId:string;draftId:string;commentId?:string};

const sha=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const exactInput=(v:{reviewBasis?:string;expectedRequestHash?:string;reviewed?:boolean},apply:boolean)=>{
  if(apply?!v.reviewBasis||!v.expectedRequestHash||!v.reviewed:v.reviewed!==undefined||v.expectedRequestHash!==undefined)throw invalid();
};
const asScope=(v:Scope):Scope=>({firmId:v.firmId,clientId:v.clientId,engagementId:v.engagementId});
async function currentTerm(tx:Tx,grants:PortalFinanceGrant[],userId:string){
  await requireNativePortalTerms(tx,grants,userId);
  const grant=grants[0];
  if(!grant||grants.length!==1)throw denied();
  const consent=await tx.portalFirstSignInReceipt.findFirst({where:{...asScope(grant),portalUserId:userId,membershipId:grant.id,identityPath:'UNOBSERVED'},
    select:{id:true,nativeConsent:{select:{termsDigest:true,membershipVersion:true}}}});
  if(!consent?.nativeConsent||consent.nativeConsent.membershipVersion!==grant.version)throw denied();
  return {grant,receiptId:consent.id,termsDigest:consent.nativeConsent.termsDigest,userId};
}
async function eligibleRecipient(tx:Tx,scope:Scope,membershipId:string){
  const [r]=await tx.$queryRaw<{a:{membershipId:string;membershipVersion:number;userId:string;receiptId:string;termsDigest:string;label:string}|null}[]>`
    SELECT native_management_letter_audience(${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.engagementId}::uuid,${membershipId}::uuid) AS a`;
  if(!r?.a)throw denied();
  const records=await tx.portalMembership.findMany({where:{portalUserId:r.a.userId,revokedAt:null,releasedAt:null,archivedAt:null,
    advanceClearedAt:{not:null},engagement:{state:{notIn:['COMPLIANCE_COUNTDOWN','ARCHIVED_READ_ONLY']}}},
    select:{id:true,version:true,firmId:true,clientId:true,engagementId:true,advanceClearedAt:true},take:51});
  if(records.length>50||new Set(records.map(x=>x.firmId)).size!==1)throw denied();
  const usable:PortalFinanceGrant[]=[];
  for(const row of records)if(await commercialOnboardingCleared(tx,row))usable.push(row);
  const terms=await currentTerm(tx,usable,r.a.userId);
  if(terms.grant.id!==membershipId||terms.receiptId!==r.a.receiptId||terms.termsDigest!==r.a.termsDigest)throw denied();
  return r.a;
}

async function can(tx:Tx,ctx:Context,actor:Actor,a:StaffAction){
  const maker=a==='DRAFT';
  if(ctx.staffRole!==(maker?'PREPARER':'APPROVER')||!ctx.prepare)return false;
  const t=new Date();
  const yes=await planningCapability(tx,actor.userId,maker?'NATIVE_MANAGEMENT_LETTER_PREPARE':'NATIVE_MANAGEMENT_LETTER_SHARE',ctx.scope,t);
  if(!yes||(!maker&&!ctx.review))return false;
  if(maker)return true;
  const {firmId,clientId,engagementId}=ctx.scope;
  const [grade]=await tx.$queryRaw<{rank:number|null}[]>`SELECT (native_qualitative_risk_staff(
   ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid)->>'rank')::int AS rank`;
  return !!grade?.rank&&grade.rank>=3;
}

async function draftScope(actor:Actor,recordId:string,comment=false):Promise<Target>{
  if(!actor.staff)throw denied();
  await requireStaffSession(db,actor);
  const rows=comment?await db.$queryRaw<Target[]>`SELECT n."engagementId",d."draftId",n.id AS "commentId"
    FROM "NativeManagementLetterComment" n JOIN "NativeManagementLetterDisclosure" d ON
      (d."firmId",d."clientId",d."engagementId",d.id)=(n."firmId",n."clientId",n."engagementId",n."reviewId")
    JOIN "Membership" m ON (m."firmId",m."clientId",m."engagementId",m."userId")=(n."firmId",n."clientId",n."engagementId",${actor.userId}::uuid)
    WHERE (n."firmId",n.id)=(${actor.firmId}::uuid,${recordId}::uuid)`
  :await db.$queryRaw<Target[]>`SELECT d."engagementId",d.id AS "draftId"
    FROM "NativeManagementLetterDraft" d JOIN "Membership" m ON
    (m."firmId",m."clientId",m."engagementId",m."userId")=(d."firmId",d."clientId",d."engagementId",${actor.userId}::uuid)
    WHERE (d."firmId",d.id)=(${actor.firmId}::uuid,${recordId}::uuid)`;
  if(!rows[0])throw denied();
  return rows[0];
}
async function staffDraftReceipt(tx:Tx,ctx:Context,actor:Actor,key:string){
  const {firmId,clientId,engagementId}=ctx.scope;
  const [r]=await tx.$queryRaw<(DraftMeta&{requestHash:string;reviewBasis:string;actorSessionId:string;actorEpoch:string})[]>`
    SELECT id,version,sha256,"fileName","byteCount","sourceDigest","actorUserId","requestHash","reviewBasis","actorSessionId","actorEpoch"::text
    FROM "NativeManagementLetterDraft" WHERE ("firmId","clientId","engagementId","actorUserId","requestId")=
    (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${key}::uuid)`;
  if(!r)return null;
  if(r.actorSessionId!==actor.sessionId||r.actorEpoch!==String(actor.generation))throw denied();
  return {...marker,id:r.id,deliverableId:r.id,requestId:key,engagementId,action:'DRAFT',kind:'MANAGEMENT_LETTER',version:String(r.version),
    fileName:r.fileName,byteCount:r.byteCount,sha256:r.sha256,sourceDigest:r.sourceDigest,actorUserId:r.actorUserId,
    reviewBasis:r.reviewBasis,requestHash:r.requestHash,status:'DRAFT'};
}
async function eventReceipt(tx:Tx,ctx:Context,actor:Actor,key:string){
  const {firmId,clientId,engagementId}=ctx.scope;
  const rows=await tx.$queryRaw<{actorSessionId:string;actorEpoch:string;receiptJson:Record<string,unknown>}[]>`
    SELECT "actorSessionId","actorEpoch"::text,"receiptJson" FROM "NativeManagementLetterDisclosure" WHERE
     ("firmId","clientId","engagementId","actorUserId","requestId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${key}::uuid)
    UNION ALL
    SELECT "actorSessionId","actorEpoch"::text,"receiptJson" FROM "NativeManagementLetterResolution" WHERE
     ("firmId","clientId","engagementId","actorUserId","requestId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${key}::uuid)`;
  if(rows.length>1)throw conflict();
  if(!rows[0])return null;
  if(rows[0].actorSessionId!==actor.sessionId||rows[0].actorEpoch!==String(actor.generation))throw denied();
  return rows[0].receiptJson;
}

export async function nativeLetterDraft(actor:Actor,g:string,body:unknown,apply:boolean){
  const v=draftForm.safeParse(body);if(!v.success)throw invalid();
  exactInput(v.data,apply);
  return mapSql(()=>completionWrite(actor,g,async(tx,ctx)=>{
    if(!await can(tx,ctx,actor,'DRAFT'))throw denied();
    const {requestId,reviewBasis,expectedRequestHash}=v.data;
    const prior=apply?await staffDraftReceipt(tx,ctx,actor,requestId):null;
    if(prior){
      if(prior.reviewBasis!==reviewBasis||prior.requestHash!==expectedRequestHash)throw conflict();
      return {value:{deliverableId:prior.deliverableId,message}};
    }
    if(ctx.obstacle)throw blocked();
    const {firmId,clientId,engagementId}=ctx.scope;
    const [row]=await tx.$queryRaw<{p:unknown}[]>`SELECT native_management_letter_draft_preview(${firmId}::uuid,${clientId}::uuid,
      ${engagementId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,${requestId}::uuid) AS p`;
    const p=draftProof.parse(row?.p);
    if(reviewBasis&&reviewBasis!==p.reviewBasis)throw stale();
    const bytes=renderDeliverableDocx({firmName:p.model.firmName,title:'Draft management letter',reference:p.fileName.replace(/\.docx$/,''),date:new Date(p.artifactDate+'T00:00:00Z'),
      addressedTo:'Those charged with governance, '+p.model.clientName,
      sections:[{heading:'Draft for review only',paragraphs:['Period ended '+p.model.periodEnd+'. This unsigned draft does not issue an audit opinion or final report. No signature, seal or release is included.']},
        ...p.model.findings.map(f=>({heading:f.findingType,paragraphs:['Impact: '+f.impact,'Recommendation: '+f.recommendation,'Management response: '+(f.managementResponse??'Awaiting response')]}))]});
    const byteCount=bytes.byteLength, contentSha256=sha(bytes);
    if(byteCount<256||byteCount>2097152)throw blocked('The draft exceeds the supported Word document size.');
    const [h]=await tx.$queryRaw<{h:string}[]>`SELECT native_manual_procedure_hash(jsonb_build_array('management-letter-bytes-v1',
      ${p.reviewBasis}::text,${contentSha256}::text,${byteCount}::int)) AS h`;
    if(!h?.h)throw stale();
    const {model,...present}=p;
    if(!apply)return {value:{...present,sourceDigest:model.sourceDigest,clientName:model.clientName,periodEnd:model.periodEnd,findings:model.findings,sha256:contentSha256,byteCount,requestHash:h.h}};
    if(expectedRequestHash!==h.h)throw stale();
    const [saved]=await tx.$queryRaw<{id:string}[]>`INSERT INTO "NativeManagementLetterDraft"(id,"firmId","clientId","engagementId",
      "actorUserId","actorSessionId","actorEpoch","requestId",reviewed,"reviewBasis","requestHash",content,sha256)
      VALUES(${requestId}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
        ${actor.generation}::bigint,${requestId}::uuid,true,${p.reviewBasis},${h.h},${bytes}::bytea,${contentSha256}) RETURNING id`;
    if(!saved)throw stale();
    return {value:{deliverableId:saved.id,message}};
  }));
}

export async function nativeLetterDisclose(actor:Actor,draftId:string,a:'SHARE'|'WITHDRAW',body:unknown,apply:boolean){
  const v=(a==='SHARE'?shareForm:withdrawForm).safeParse(body);if(!v.success)throw invalid();
  exactInput(v.data,apply);
  const {engagementId}=await draftScope(actor,draftId);
  return mapSql(()=>completionWrite(actor,engagementId,async(tx,ctx)=>{
    if(!await can(tx,ctx,actor,a))throw denied();
    const {requestId,reviewBasis,expectedRequestHash}=v.data;
    const member='membershipId' in v.data?v.data.membershipId:null, w='reviewId'in v.data?v.data.reviewId:null,reason='reason'in v.data?v.data.reason:null;
    const prior=apply?await eventReceipt(tx,ctx,actor,requestId):null;
    if(prior){
      if(prior['action']!==a||prior['deliverableId']!==draftId||prior['reviewBasis']!==reviewBasis||prior['requestHash']!==expectedRequestHash||
        (a==='SHARE'&&prior['recipientId']!==member)||(a==='WITHDRAW'&&(prior['reviewId']!==w||prior['reason']!==reason)))throw conflict();
      return {value:a==='SHARE'?prior['reviewId']:true};
    }
    if(a==='SHARE'){
      if(ctx.obstacle||!member)throw blocked();
      await eligibleRecipient(tx,ctx.scope,member);
    }
    const {firmId,clientId}=ctx.scope;
    const [row]=await tx.$queryRaw<{p:Proof}[]>`SELECT native_management_letter_disclosure_preview(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,
      ${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,${requestId}::uuid,${a},${draftId}::uuid,${member}::uuid,${w}::uuid,${reason}) AS p`;
    if(!row?.p||reviewBasis&&reviewBasis!==row.p.reviewBasis)throw stale();
    const {__audience:_internal,...p}=row.p;
    if(!apply)return {value:p};
    if(expectedRequestHash!==p.requestHash)throw stale();
    const eventId=randomUUID();
    const [saved]=await tx.$queryRaw<{reviewId:string}[]>`INSERT INTO "NativeManagementLetterDisclosure"(id,"firmId","clientId","engagementId","draftId",
     "reviewId",action,reason,"membershipId","actorUserId","actorSessionId","actorEpoch","requestId",reviewed,"reviewBasis","requestHash")
     VALUES(${eventId}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${draftId}::uuid,${w??eventId}::uuid,${a},${reason},
      ${member??'00000000-0000-0000-0000-000000000000'}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
      ${actor.generation}::bigint,${requestId}::uuid,true,${p.reviewBasis},${p.requestHash}) RETURNING "reviewId"`;
    if(!saved)throw stale();
    return {value:a==='SHARE'?saved.reviewId:true};
  }));
}

export async function nativeLetterResolve(actor:Actor,k:string,body:unknown,apply:boolean){
  const v=resolveForm.safeParse(body);if(!v.success)throw invalid();
  exactInput(v.data,apply);
  const {engagementId}=await draftScope(actor,k,true);
  const {requestId,reviewBasis,expectedRequestHash,resolution}=v.data;
  return mapSql(()=>completionWrite(actor,engagementId,async(tx,ctx)=>{
    if(!await can(tx,ctx,actor,'RESOLVE'))throw denied();
    const prior=apply?await eventReceipt(tx,ctx,actor,requestId):null;
    if(prior){
      if(prior['action']!=='RESOLVE'||prior['commentId']!==k||prior['reviewBasis']!==reviewBasis||
        prior['requestHash']!==expectedRequestHash||prior['resolution']!==resolution)throw conflict();
      return {value:true};
    }
    if(ctx.obstacle)throw blocked();
    const {firmId,clientId}=ctx.scope;
    const [m]=await tx.$queryRaw<{membershipId:string}[]>`SELECT s."membershipId" FROM "NativeManagementLetterComment" c JOIN
      "NativeManagementLetterDisclosure" s ON (s."firmId",s."clientId",s."engagementId",s.id)=(c."firmId",c."clientId",c."engagementId",c."reviewId")
      WHERE (c."firmId",c."clientId",c."engagementId",c.id)=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${k}::uuid)`;
    if(!m)throw denied();
    await eligibleRecipient(tx,ctx.scope,m.membershipId);
    const [row]=await tx.$queryRaw<{p:Proof}[]>`SELECT native_management_letter_resolve_preview(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,
      ${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,${requestId}::uuid,${k}::uuid,${resolution}) AS p`;
    if(!row?.p||reviewBasis&&reviewBasis!==row.p.reviewBasis)throw stale();
    if(!apply)return {value:row.p};
    if(expectedRequestHash!==row.p.requestHash)throw stale();
    await tx.$executeRaw`INSERT INTO "NativeManagementLetterResolution"(id,"firmId","clientId","engagementId","commentId","actorUserId",
      "actorSessionId","actorEpoch","requestId",resolution,reviewed,"reviewBasis","requestHash")
      VALUES(${randomUUID()}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${k}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
      ${actor.generation}::bigint,${requestId}::uuid,${resolution},true,${row.p.reviewBasis},${row.p.requestHash})`;
    return {value:true};
  }));
}

export async function nativeLetterStaffReceipt(actor:Actor,g:string,k:string,query:unknown){
  const h=requestLookup(query);
  return differenceRead(actor,g,async(tx,ctx)=>{
    const maker=await can(tx,ctx,actor,'DRAFT'),reviewer=await can(tx,ctx,actor,'SHARE');
    if(!maker&&!reviewer)throw denied();
    const row=maker?await staffDraftReceipt(tx,ctx,actor,k):await eventReceipt(tx,ctx,actor,k);
    if(!row)return {found:false,receipt:null};
    if(row['requestHash']!==h)throw conflict();
    return {found:true,receipt:row};
  });
}

type ByteRow={content:Uint8Array;sha256:string;byteCount:number;fileName:string};
function verifiedBytes(b:ByteRow|undefined){
  if(!b||!/^management-letter-[0-9a-f-]{36}-v[1-9][0-9]{0,2}\.docx$/.test(b.fileName)||b.byteCount!==b.content.byteLength||
     b.byteCount<256||b.byteCount>2097152||sha(b.content)!==b.sha256||
     Buffer.from(b.content.subarray(0,4)).toString('hex')!=='504b0304')throw stale();
  return b;
}

export async function nativeLetterStaffDownload(actor:Actor,draftId:string){
  const {engagementId}=await draftScope(actor,draftId);
  return differenceRead(actor,engagementId,async(tx,ctx)=>{
    const [make,publish]=await Promise.all([can(tx,ctx,actor,'DRAFT'),can(tx,ctx,actor,'SHARE')]);
    if(!make&&!publish)throw denied();
    const {firmId,clientId}=ctx.scope;
    const [b]=await tx.$queryRaw<ByteRow[]>`SELECT content,sha256,"byteCount","fileName" FROM "NativeManagementLetterDraft" d
      WHERE (d."firmId",d."clientId",d."engagementId",d.id)=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${draftId}::uuid)
      AND (${publish} OR d."actorUserId"=${actor.userId}::uuid) AND d."sourceModel"=native_management_letter_model(d."firmId",d."clientId",d."engagementId")
      AND NOT EXISTS (SELECT FROM "NativeManagementLetterDisclosure" w WHERE
        (w."firmId",w."clientId",w."engagementId",w."draftId",w.action)=(d."firmId",d."clientId",d."engagementId",d.id,'WITHDRAW'))`;
    if(!b)throw denied();
    return verifiedBytes(b);
  });
}

export function nativeLetterStaffList(actor:Actor,engagementId:string,query:unknown){
  exactQuery(query);
  return differenceRead(actor,engagementId,async(tx,ctx)=>{
    const [make,publish]=await Promise.all([can(tx,ctx,actor,'DRAFT'),can(tx,ctx,actor,'SHARE')]);
    if(!make&&!publish)throw denied();
    const {firmId,clientId}=ctx.scope;
    const [model]=await tx.$queryRaw<{digest:string|null}[]>`SELECT native_management_letter_model(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid)->>'sourceDigest' AS digest`;
    const drafts=await tx.$queryRaw<Array<{deliverableId:string;sourceDigest:string}&Record<string,unknown>>>`
      SELECT d.id AS "deliverableId",d.version::text,d.sha256,d."byteCount",d."fileName",d."sourceDigest",
         CASE WHEN w.id IS NOT NULL THEN 'WITHDRAWN' WHEN s.id IS NOT NULL THEN 'SHARED_FOR_REVIEW' ELSE 'DRAFT' END AS status,
         (d."sourceDigest"=coalesce(${model?.digest??null},'') AND w.id IS NULL) AS current,
         (${publish} AND d."actorUserId"<>${actor.userId}::uuid AND s.id IS NULL AND d."sourceDigest"=coalesce(${model?.digest??null},'')) AS "canShare",
         (${publish} AND s.id IS NOT NULL AND w.id IS NULL AND s."actorUserId"<>${actor.userId}::uuid) AS "canWithdraw",
         s.id AS "reviewId", CASE WHEN ${publish} THEN s."membershipId" END AS "recipientId", CASE WHEN ${publish} THEN pu.email END AS "recipientLabel",a."createdAt" AS "acknowledgedAt",
         'MANAGEMENT_LETTER'::text AS kind, 'Draft management letter'::text AS title,
         coalesce((
          SELECT jsonb_agg(jsonb_build_object('commentId',c.id,'body',c.body,'fromClient',true,'resolution',r.resolution,
            'bodySha256',c."bodySha256",'canResolve',${publish} AND r.id IS NULL AND a.id IS NULL AND w.id IS NULL
              AND d."actorUserId"<>${actor.userId}::uuid AND d."sourceDigest"=coalesce(${model?.digest??null},'')) ORDER BY c."createdAt",c.id)
          FROM "NativeManagementLetterComment" c LEFT JOIN "NativeManagementLetterResolution" r ON r."commentId"=c.id WHERE c."reviewId"=s.id
         ),'[]'::jsonb) AS comments
      FROM "NativeManagementLetterDraft" d
      LEFT JOIN "NativeManagementLetterDisclosure" s ON (s."draftId",s.action)=(d.id,'SHARE')
      LEFT JOIN "NativeManagementLetterDisclosure" w ON (w."reviewId",w.action)=(s.id,'WITHDRAW')
      LEFT JOIN "NativeManagementLetterAcknowledgement" a ON a."reviewId"=s.id
      LEFT JOIN "PortalUser" pu ON pu.id=s."recipientUserId"
      WHERE (d."firmId",d."clientId",d."engagementId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid) AND (${publish} OR d."actorUserId"=${actor.userId}::uuid)
      ORDER BY d.version DESC LIMIT 101`;
    if(drafts.length>100)throw blocked('The native draft register exceeds the supported scope.');
    const candidates=publish&&!ctx.obstacle?await tx.$queryRaw<{id:string}[]>`SELECT m.id FROM "PortalMembership" m
      WHERE (m."firmId",m."clientId",m."engagementId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid)
       AND native_management_letter_audience(m."firmId",m."clientId",m."engagementId",m.id) IS NOT NULL
      ORDER BY m.id LIMIT 51`:[];
    if(candidates.length>50)throw blocked('The proposed recipient cohort exceeds the supported scope.');
    const recipients:{membershipId:string;name:string}[]=[];
    for(const c of candidates){
      try{const who=await eligibleRecipient(tx,ctx.scope,c.id);recipients.push({membershipId:who.membershipId,name:who.label});}
      catch(e){if(!(e instanceof Error)||!(e as Error & {getStatus?:()=>number}).getStatus|| (e as Error & {getStatus:()=>number}).getStatus()!==403)throw e;}
    }
    return {...marker,engagementId,canPrepare:make&&!ctx.obstacle&&!!model?.digest&&!drafts.some(x=>x.sourceDigest===model.digest),
      canShare:publish&&!ctx.obstacle&&recipients.length>0,drafts:drafts.map(x=>({...x,downloadPath:x['current']?'/api/deliverables/'+x.deliverableId+'/download':null})),recipients};
  });
}

type PortalProof=Awaited<ReturnType<typeof currentTerm>>;
const withPortalCurrent=<T>(token:string,read:(tx:Tx,proof:PortalProof)=>Promise<T>)=>portalFinanceSnapshot(token,async(tx,grants,session)=>{
  const proof=await currentTerm(tx,grants,session.portalUserId);
  if(!await commercialOnboardingCleared(tx,proof.grant))throw denied();
  return read(tx,proof);
});
async function visible(tx:Tx,p:PortalProof,w:string){
  const {firmId,clientId,engagementId,id:member}=p.grant;
  const [row]=await tx.$queryRaw<{available:boolean}[]>`SELECT native_management_letter_visible(
    ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${w}::uuid,${member}::uuid,${p.userId}::uuid) AS available`;
  if(!row?.available)throw denied();
}
export function nativePortalLetterDocuments(token:string,query:unknown){
  exactQuery(query);
  return withPortalCurrent(token,async(tx,p)=>{
    const {firmId,clientId,engagementId,id:member}=p.grant;
    const docs=await tx.$queryRaw<{reviewId:string;version:string}[]>`
      SELECT w.id AS "reviewId",d.id AS "deliverableId",'MANAGEMENT_LETTER'::text AS kind,'Draft management letter'::text AS title,
        d.version::text,d.sha256,d."fileName",d."byteCount",w."createdAt" AS "sharedAt",a."createdAt" AS "acknowledgedAt",
        jsonb_build_object('clientName',d."sourceModel"->'clientName','serviceRoute',e."serviceRoute",'periodStart',e."periodStart"::text,'periodEnd',e."periodEnd"::text) AS context,
        coalesce((SELECT jsonb_agg(jsonb_build_object('commentId',c.id,'body',c.body,'bodySha256',c."bodySha256",'fromClient',true,'resolution',r.resolution)
          ORDER BY c."createdAt",c.id) FROM "NativeManagementLetterComment" c LEFT JOIN "NativeManagementLetterResolution" r ON r."commentId"=c.id
          WHERE c."reviewId"=w.id),'[]'::jsonb) AS comments
      FROM "NativeManagementLetterDisclosure" w JOIN "NativeManagementLetterDraft" d ON
        (d."firmId",d."clientId",d."engagementId",d.id)=(w."firmId",w."clientId",w."engagementId",w."draftId")
      JOIN "Engagement" e ON (e."firmId",e."clientId",e.id)=(w."firmId",w."clientId",w."engagementId")
      LEFT JOIN "NativeManagementLetterAcknowledgement" a ON a."reviewId"=w.id
      WHERE (w."firmId",w."clientId",w."engagementId",w."membershipId",w."recipientUserId",w.action)=
        (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${member}::uuid,${p.userId}::uuid,'SHARE')
      AND native_management_letter_visible(w."firmId",w."clientId",w."engagementId",w.id,w."membershipId",w."recipientUserId")
      ORDER BY w."createdAt" DESC,w.id DESC LIMIT 51`;
    if(docs.length>50)throw blocked('The unsigned draft review scope is too broad.');
    return {...marker,documents:docs.map(d=>({...d,engagementId,downloadPath:'/api/ui/portal/documents/'+d.reviewId+'/download'})),signedLetters:null,bundles:null};
  });
}
export function nativePortalLetterDownload(token:string,w:string){
  return withPortalCurrent(token,async(tx,p)=>{
    await visible(tx,p,w);
    const {firmId,clientId,engagementId}=p.grant;
    const [b]=await tx.$queryRaw<ByteRow[]>`SELECT d.content,d.sha256,d."byteCount",d."fileName" FROM "NativeManagementLetterDisclosure" s
      JOIN "NativeManagementLetterDraft" d ON (d."firmId",d."clientId",d."engagementId",d.id)=(s."firmId",s."clientId",s."engagementId",s."draftId")
      WHERE (s."firmId",s."clientId",s."engagementId",s.id,s.action)=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${w}::uuid,'SHARE')`;
    return verifiedBytes(b);
  });
}
async function clientWrite<T>(token:string,csrf:string,w:string,work:(tx:Tx,p:PortalProof,sessionId:string,expected:string)=>Promise<T>){
  await requirePortalCsrf(token,csrf);
  return mapSql(()=>db.$transaction(async tx=>{
    const first=await financeIdentity(tx,token), p=await currentTerm(tx,first.grants,first.session.portalUserId);
    const {firmId,clientId,engagementId}=p.grant;
    const [d]=await tx.$queryRaw<{expected:string}[]>`SELECT native_management_letter_client(
      ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${w}::uuid,${p.userId}::uuid,${first.session.id}::uuid) AS expected`;
    if(!d?.expected)throw denied();
    const fresh=await financeIdentity(tx,token), after=await currentTerm(tx,fresh.grants,fresh.session.portalUserId);
    if(first.session.id!==fresh.session.id||!isDeepStrictEqual(p,after)||!await commercialOnboardingCleared(tx,p.grant))throw denied();
    const [proof]=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "PortalSession" WHERE id=${fresh.session.id}::uuid
      AND "portalUserId"=${p.userId}::uuid AND "csrfHash"=${sha(csrf)} AND "revokedAt" IS NULL AND NOT "mustChangePassword" FOR SHARE`;
    if(!proof)throw denied();
    return work(tx,p,fresh.session.id,d.expected);
  },{isolationLevel:'ReadCommitted',timeout:20000}));
}
export async function nativePortalLetterComment(token:string,csrf:string,w:string,body:unknown){
  const v=commentForm.safeParse(body);if(!v.success)throw invalid();
  return clientWrite(token,csrf,w,async(tx,p,s)=>{
    const {firmId,clientId,engagementId}=p.grant;
    const [prior]=await tx.$queryRaw<{id:string;reviewId:string;bodySha256:string;actorSessionId:string}[]>`
      SELECT id,"reviewId","bodySha256","actorSessionId" FROM "NativeManagementLetterComment"
      WHERE ("firmId","actorUserId","requestId")=(${firmId}::uuid,${p.userId}::uuid,${v.data.requestId}::uuid)`;
    if(prior){
      if(prior.reviewId!==w||prior.bodySha256!==sha(v.data.body))throw conflict();
      if(prior.actorSessionId!==s)throw denied();
      return {value:prior.id};
    }
    const [saved]=await tx.$queryRaw<{id:string}[]>`INSERT INTO "NativeManagementLetterComment"(id,"firmId","clientId","engagementId",
     "reviewId","actorUserId","actorSessionId","requestId",body)
     VALUES(${randomUUID()}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${w}::uuid,${p.userId}::uuid,${s}::uuid,
     ${v.data.requestId}::uuid,${v.data.body}) RETURNING id`;
    if(!saved)throw stale();
    return {value:saved.id};
  });
}
export function nativePortalLetterCommentReceipt(token:string,w:string,k:string,query:unknown){
  exactQuery(query);
  return withPortalCurrent(token,async(tx,p)=>{
    await visible(tx,p,w);
    const {firmId,clientId,engagementId}=p.grant;
    const [saved]=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "NativeManagementLetterComment"
      WHERE ("firmId","clientId","engagementId","reviewId","actorUserId","requestId")=
        (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${w}::uuid,${p.userId}::uuid,${k}::uuid)`;
    return saved?.id??null;
  });
}
export function nativePortalLetterAck(token:string,csrf:string,w:string,body:unknown){
  const v=ackForm.safeParse(body);if(!v.success)throw invalid();
  return clientWrite(token,csrf,w,async(tx,p,s,expected)=>{
    if(v.data.sha256!==expected)throw stale();
    const {firmId,clientId,engagementId}=p.grant;
    const [prior]=await tx.$queryRaw<{sha256:string;actorUserId:string}[]>`
      SELECT sha256,"actorUserId" FROM "NativeManagementLetterAcknowledgement" WHERE
       ("firmId","clientId","engagementId","reviewId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${w}::uuid)`;
    if(prior){
      if(prior.sha256!==expected||prior.actorUserId!==p.userId)throw stale();
      return {value:true};
    }
    await tx.$executeRaw`INSERT INTO "NativeManagementLetterAcknowledgement"(id,"firmId","clientId","engagementId","reviewId",
      "actorUserId","actorSessionId",sha256,reviewed)
      VALUES(${randomUUID()}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${w}::uuid,${p.userId}::uuid,${s}::uuid,${expected},true)`;
    return {value:true};
  });
}

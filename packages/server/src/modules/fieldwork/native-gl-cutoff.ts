
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { roleAllowsCapability } from '../../platform/authorization.js';
import { blocked,completionWrite,conflict,denied,type CompletionActor as Actor,type CompletionAuthority as Context,type CompletionTx as Tx } from './completion-authority.js';
import { currentDifferencePlanning,differenceRead,digest,exactQuery,id,invalid,mapSql,requestLookup,stale } from './native-audit-differences.js';
type Obj=Record<string,unknown>;
type Proof=Obj&{reviewBasis:string;requestHash:string};
type Event={action:string;fields:unknown;actorSessionId:string;actorEpoch:string;reviewBasis:string;requestHash:string;receiptJson:Obj};
const flags={nativeGlCutOffOnly:true,documentArtifactVerified:false,shippingEvidenceAvailable:false,balancesReconciled:false,cutOffClearanceAvailable:false};
const action=z.enum(['PREPARE_SCHEDULE','APPROVE_SCHEDULE','SAMPLE','REVIEW_SELECTION','RECORD_CUTOFF']);
const base={requestId:id,reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional()};
const ask=z.strictObject({...base,action,fields:z.unknown()});
const text=(n:number)=>z.string().trim().min(1).max(n).refine(v=>!/\p{Cs}|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v));
const date=z.iso.date();
const f6=z.string().regex(/^(0|[1-9][0-9]{0,12})\.[0-9]{6}$/).refine(v=>v!=='0.000000');
const evidence=z.string().regex(/^sealed-local-gl:[0-9a-f-]{36}:[0-9a-f-]{36}:[0-9a-f]{64}$/);
const dates={periodEndDate:date,transactionDate:date,documentDate:date,shipReceiveDate:z.null(),workPerformed:text(20000),
 evidenceReferences:z.array(evidence).length(1),expectedRevision:z.literal(0)};
const forms={
 PREPARE_SCHEDULE:z.strictObject({periodId:id,accountCode:z.string().regex(/^[A-Za-z0-9_.-]{1,32}$/),asOfDate:date}),
 APPROVE_SCHEDULE:z.strictObject({scheduleId:id,conclusion:text(4000)}),
 SAMPLE:z.strictObject({procedureId:id,scheduleId:id,keyItemThreshold:f6,tolerableMisstatement:f6,rationale:text(4000)}),
 REVIEW_SELECTION:z.strictObject({selectionId:id,decision:z.literal('REVIEWED'),conclusion:text(4000)}),
 RECORD_CUTOFF:z.strictObject({selectionItemId:id,...dates}),
};
const original=z.strictObject({...base,...dates});
const coords=({scope}:Context)=>[scope.firmId,scope.clientId,scope.engagementId] as const;
const identity=(ctx:Context,a:Actor)=>[...coords(ctx),a.userId,a.sessionId,a.generation] as const;
const clean=(p:Obj)=>Object.fromEntries(Object.entries(p).filter(([key])=>!key.startsWith('__')));
const isReview=(a:string)=>a==='APPROVE_SCHEDULE'||a==='REVIEW_SELECTION';
type Body=z.infer<typeof ask>;
type ExactGrant='NATIVE_GL_CUTOFF_PREPARE'|'NATIVE_GL_CUTOFF_REVIEW';
async function exactDedicatedGrant(tx:Tx,userId:string,capability:ExactGrant,scope:Context['scope'],at:Date){
  if(!await roleAllowsCapability(tx,userId,capability,scope))return false;
  return !!await tx.roleGrant.findFirst({where:{...scope,userId,capability,grantedAt:{lte:at},revokedAt:null,
    OR:[{expiresAt:null},{expiresAt:{gt:at}}]},select:{id:true}});
}
async function admission(tx:Tx,ctx:Context,a:Actor){
  if(ctx.currency!=='QAR')return {make:false,judge:false};
  if(ctx.staffRole==='PREPARER'&&ctx.prepare)
    return {make:!!await exactDedicatedGrant(tx,a.userId,'NATIVE_GL_CUTOFF_PREPARE',ctx.scope,new Date()),judge:false};
  if(ctx.staffRole!=='PREPARER'&&ctx.prepare&&ctx.review&&await exactDedicatedGrant(tx,a.userId,'NATIVE_GL_CUTOFF_REVIEW',ctx.scope,new Date())){
    const [rank]=await tx.$queryRawUnsafe<{rank:number|null}[]>(
     "SELECT (native_qualitative_risk_staff($1::uuid,$2::uuid,$3::uuid,$4::uuid)->>'rank')::int AS rank",...coords(ctx),a.userId);
    return {make:false,judge:(rank?.rank??0)>=3};
  }
  return {make:false,judge:false};
}
async function exactPrior(tx:Tx,ctx:Context,a:Actor,k:string){
  const [row]=await tx.$queryRawUnsafe<Event[]>(
    'SELECT action,fields,"actorSessionId","actorEpoch"::text,"reviewBasis","requestHash","receiptJson" FROM "NativeGlCutOffEvent" WHERE ("firmId","clientId","engagementId","actorUserId","requestId")=($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid)',
    ...coords(ctx),a.userId,k);
  if(row&&(row.actorSessionId!==a.sessionId||row.actorEpoch!==String(a.generation)))throw denied();
  return row;
}
async function command(a:Actor,g:string,v:Body,execute:boolean){
  if(execute?!v.reviewBasis||!v.expectedRequestHash||!v.reviewed:v.expectedRequestHash!==undefined||v.reviewed!==undefined)throw invalid();
  const fields=forms[v.action].safeParse(v.fields);
  if(!fields.success)throw invalid();
  return mapSql(()=>completionWrite(a,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,a);
    if(isReview(v.action)?!can.judge:!can.make)throw denied();
    if(execute){
      const old=await exactPrior(tx,ctx,a,v.requestId);
      if(old){
        if(old.action!==v.action||old.requestHash!==v.expectedRequestHash||old.reviewBasis!==v.reviewBasis||!isDeepStrictEqual(old.fields,fields.data))throw conflict();
        return {value:v.action==='RECORD_CUTOFF'?old.receiptJson['cutOff']:old.receiptJson};
      }
    }
    if(ctx.obstacle||!await currentDifferencePlanning(tx,ctx))throw blocked('Current independently approved native planning is required.');
    const args=[...identity(ctx,a),v.requestId,v.action,JSON.stringify(fields.data)] as const;
    const [row]=await tx.$queryRawUnsafe<{p:Proof}[]>(
      'SELECT native_gl_cutoff_preview($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8,$9::jsonb) AS p',...args);
    if(!row?.p||v.reviewBasis&&row.p.reviewBasis!==v.reviewBasis)throw stale();
    if(!execute)return {value:clean(row.p)};
    if(v.expectedRequestHash!==row.p.requestHash)throw stale();
    const [saved]=await tx.$queryRawUnsafe<{receiptJson:Obj}[]>(
      'INSERT INTO "NativeGlCutOffEvent"(id,"firmId","clientId","engagementId","actorUserId","actorSessionId","actorEpoch","requestId",action,fields,reviewed,"reviewBasis","requestHash") VALUES($10::uuid,$1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8,$9::jsonb,true,$11,$12) RETURNING "receiptJson"',
      ...args,randomUUID(),row.p.reviewBasis,row.p.requestHash);
    if(!saved)throw stale();
    return {value:v.action==='RECORD_CUTOFF'?saved.receiptJson['cutOff']:saved.receiptJson};
  }));
}
export function nativeGlCutOffCommand(a:Actor,g:string,body:unknown,execute:boolean){
  const result=ask.safeParse(body);if(!result.success||execute&&result.data.action==='RECORD_CUTOFF')throw invalid();
  return command(a,g,result.data,execute);
}
export async function nativeGlCutOffOriginal(a:Actor,k:string,body:unknown){
  const v=original.safeParse(body);if(!v.success)throw invalid();
  const [item]=await db.$queryRawUnsafe<{engagementId:string}[]>(
   'SELECT i."engagementId" FROM "NativeGlCutOffSampleItem" i JOIN "Membership" m ON (m."firmId",m."clientId",m."engagementId")=(i."firmId",i."clientId",i."engagementId") WHERE (i."firmId",i.id,m."userId")=($1::uuid,$2::uuid,$3::uuid)',
   a.firmId,k,a.userId);
  if(!item)throw denied();
  const {requestId,reviewBasis,expectedRequestHash,reviewed,...fields}=v.data;
  return command(a,item.engagementId,{requestId,reviewBasis,expectedRequestHash,reviewed,action:'RECORD_CUTOFF',fields:{selectionItemId:k,...fields}},true);
}
export function nativeGlCutOffReceipt(a:Actor,g:string,k:string,q:unknown){
  const hash=requestLookup(q);
  return differenceRead(a,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,a);if(!can.make&&!can.judge)throw denied();
    const old=await exactPrior(tx,ctx,a,k);
    if(!old)return {...flags,found:false,receipt:null};
    if(old.requestHash!==hash)throw conflict();
    return {...flags,found:true,receipt:old.receiptJson};
  });
}
async function eligible(tx:Tx,ctx:Context){
  const profile=await tx.accountingProfileRevision.findFirst({
    where:{firmId:ctx.scope.firmId,clientId:ctx.scope.clientId},orderBy:{revision:'desc'},
    select:{sourceMode:true,currency:true},
  });
  if(profile?.sourceMode!=='EXTERNAL_SOURCE'||profile.currency!=='QAR')return [];
  // SQL revalidates current profile identity/revision with the exact retained GL; no bank/TB balance equality is required.
  const rows=await tx.$queryRawUnsafe<{periodId:string;asOfDate:string;accountCode:string;accountName:string}[]>(
    'SELECT p.id AS "periodId",p."endDate"::text AS "asOfDate",a."accountCode",a."accountName" FROM "ClientReportingPeriod" p JOIN "ClientLedgerDecision" s ON (s."firmId",s."clientId",s."periodId")=(p."firmId",p."clientId",p.id) AND s."engagementId"=$3::uuid JOIN "ClientLedgerBatch" b ON (b."firmId",b."clientId",b."engagementId",b.id)=(s."firmId",s."clientId",s."engagementId",s."batchId") JOIN "ClientLedgerAccount" a ON (a."firmId",a."clientId",a."chartId")=(b."firmId",b."clientId",b."chartId") WHERE (p."firmId",p."clientId",p."endDate")=($1::uuid,$2::uuid,$4::date) AND s.id=(SELECT d.id FROM "ClientLedgerDecision" d WHERE (d."firmId",d."clientId",d."engagementId",d."periodId")=(s."firmId",s."clientId",s."engagementId",s."periodId") ORDER BY generation DESC LIMIT 1) AND a.status=$5 AND a."isPosting" ORDER BY p.id,a."accountCode" LIMIT 101',
    ...coords(ctx),ctx.periodEnd,'ACTIVE');
  if(rows.length>100)throw blocked('Too many current GL account populations.');
  const result:typeof rows=[];
  for(const r of rows){
    const [joined]=await tx.$queryRawUnsafe<{ok:boolean}[]>('SELECT native_gl_cutoff_population($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6::date) IS NOT NULL AS ok',
      ...coords(ctx),r.periodId,r.accountCode,r.asOfDate);
    if(joined?.ok)result.push(r);
  }
  return result;
}
export async function nativeGlCutOffPlanAvailable(tx:Tx,ctx:Context,a:Actor){
  const can=await admission(tx,ctx,a);
  return (can.make||can.judge)&&!ctx.obstacle&&!!await currentDifferencePlanning(tx,ctx)&&(await eligible(tx,ctx)).length>0;
}
export function nativeGlCutOffState(a:Actor,g:string,q:unknown){
  exactQuery(q);
  return differenceRead(a,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,a);if(!can.make&&!can.judge)throw denied();
    const marker={...flags,engagementId:g};
    if(ctx.obstacle||!await currentDifferencePlanning(tx,ctx))
      return {...marker,canPrepare:false,canReview:false,eligibleSources:[],schedules:[],procedures:[],selections:[]};
    const eligibleSources=await eligible(tx,ctx);
    const sr=await tx.$queryRawUnsafe<{p:Obj|null}[]>(
      'SELECT native_gl_cutoff_schedule(x."firmId",x."clientId",x."engagementId",x.id) AS p FROM "NativeGlCutOffEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."activationId",x.action)=($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5) ORDER BY x."createdAt",x.id LIMIT 101',
      ...coords(ctx),ctx.activationId,'PREPARE_SCHEDULE');
    const se=await tx.$queryRawUnsafe<{p:Obj|null;tolerableMisstatement:string|null}[]>(
      'SELECT native_gl_cutoff_selection(x."firmId",x."clientId",x."engagementId",x.id) AS p,x.fields->>\'tolerableMisstatement\' AS "tolerableMisstatement" FROM "NativeGlCutOffEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."activationId",x.action)=($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5) ORDER BY x."createdAt",x.id LIMIT 101',
      ...coords(ctx),ctx.activationId,'SAMPLE');
    const proc=await tx.$queryRawUnsafe<{p:Obj}[]>(
      'SELECT p FROM (SELECT native_tb_schedule_procedure(q."firmId",q."clientId",q."engagementId",q."activationId",q.id) AS p FROM "NativeManualProcedureDefinition" q WHERE (q."firmId",q."clientId",q."engagementId",q."activationId")=($1::uuid,$2::uuid,$3::uuid,$4::uuid) ORDER BY q.code,q.id) t WHERE p IS NOT NULL LIMIT 101',
      ...coords(ctx),ctx.activationId);
    if(sr.length>100||se.length>100||proc.length>100)throw blocked('GL cut-off workspace exceeds the safe supported scope.');
    const schedules=sr.flatMap(({p})=>p?[{...clean(p),canApprove:can.judge&&p['status']==='DRAFT'&&p['__makerId']!==a.userId}]:[]);
    const selections=se.flatMap(({p,tolerableMisstatement})=>p?[{...clean(p),tolerableMisstatement,canReview:can.judge&&p['status']==='SUBMITTED'&&p['__makerId']!==a.userId,
      items:(p['items'] as Obj[]).map(i=>({...i,canRecordCutOff:can.make&&p['status']==='REVIEWED'&&i['cutOff']===null}))}]:[]);
    return {...marker,canPrepare:can.make&&eligibleSources.length>0,canReview:can.judge,eligibleSources,schedules,selections,
      procedures:proc.map(({p})=>({procedureId:p['procedureId'],title:p['title'],code:p['code']}))};
  });
}

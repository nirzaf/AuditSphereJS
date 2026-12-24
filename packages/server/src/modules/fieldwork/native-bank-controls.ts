
import { createHash,randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { planningCapability } from '../../platform/authorization.js';
import { blocked,completionWrite,conflict,denied,type CompletionActor as Actor,type CompletionAuthority as Context,type CompletionTx as Tx } from './completion-authority.js';
import { differenceRead,digest,exactQuery,id,invalid,mapSql,requestLookup,revision,stale } from './native-audit-differences.js';
type Obj=Record<string,unknown>;
type Proof=Obj&{reviewBasis:string;requestHash:string};
type Row={action:string;fields:unknown;actorSessionId:string;actorEpoch:string;reviewBasis:string;requestHash:string;receiptJson:Obj;expectedGeneration?:string};
const marker={nativeBankReconciliationOnly:true,openingVerified:false,statementExternallyVerified:false,bankConfirmationEligible:false,currency:'QAR'};
const words=(n:number)=>z.string().trim().min(1).max(n).refine(v=>!/\p{Cs}|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v));
const start={periodId:id,accountCode:z.string().regex(/^[A-Za-z0-9_.-]{1,32}$/),asOfDate:z.iso.date()};
const ledgerForm=z.strictObject(start);
const stmtForm=z.strictObject({...start,statementAccountReference:z.string().regex(/^[A-Za-z0-9_.-]{3,80}$/),statementDigest:digest,
  statementCsvBase64:z.string().min(100).max(349528).regex(/^[A-Za-z0-9+/]+={0,2}$/)});
const approveForm=z.strictObject({scheduleId:id,conclusion:words(4000)});
const envelope={requestId:id,reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional()};
const scheduleForm=z.strictObject({...envelope,action:z.enum(['PREPARE_LEDGER','PREPARE_STATEMENT','APPROVE']),fields:z.unknown()});
const amount=z.string().regex(/^-?(0|[1-9][0-9]{0,12})\.[0-9]{6}$/).refine(x=>x!=='-0.000000');
const item=z.strictObject({stableItemId:words(200),itemType:z.enum(['LEDGER','STATEMENT']),signedAmount:amount,description:words(250),
  sourceReference:words(200),evidenceReference:words(300),sourceScheduleId:id,proposedJournalId:z.null()});
const reconCreate=z.strictObject({procedureId:z.null(),ledgerScheduleId:id,statementScheduleId:id,asOfDate:z.iso.date(),items:z.array(item).min(2).max(1000)});
const reconReview=z.strictObject({reconciliationId:id,decision:z.literal('APPROVED'),conclusion:words(4000)});
const reconForm=z.strictObject({...envelope,reviewBasis:digest,expectedGeneration:revision,create:reconCreate.nullish(),review:reconReview.nullish()});
const pagination=(max:number,def:number)=>z.strictObject({
  offset:z.string().regex(/^(0|[1-9][0-9]{0,3})$/).transform(Number).optional().default(0),
  limit:z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).refine(n=>n<=max).optional().default(def),
});
const clean=(p:Obj)=>Object.fromEntries(Object.entries(p).filter(([key])=>!key.startsWith('__')));
const coordinates=({scope}:Context)=>[scope.firmId,scope.clientId,scope.engagementId] as const;
const identity=(ctx:Context,a:Actor)=>[...coordinates(ctx),a.userId,a.sessionId,a.generation] as const;
function proofPresence(x:{reviewBasis?:string;expectedRequestHash?:string;reviewed?:true},execute:boolean){
  if(execute?!x.reviewBasis||!x.expectedRequestHash||!x.reviewed:x.expectedRequestHash!==undefined||x.reviewed!==undefined)throw invalid();
}
async function admission(tx:Tx,ctx:Context,a:Actor){
  if(ctx.currency!=='QAR')return {make:false,judge:false};
  const t=new Date();
  if(ctx.staffRole==='PREPARER'&&ctx.prepare)
    return {make:!!await planningCapability(tx,a.userId,'NATIVE_BANK_SCHEDULE_PREPARE',ctx.scope,t),judge:false};
  if(ctx.staffRole!=='PREPARER'&&ctx.prepare&&ctx.review&&await planningCapability(tx,a.userId,'NATIVE_BANK_SCHEDULE_REVIEW',ctx.scope,t)){
    const [rank]=await tx.$queryRawUnsafe<{rank:number|null}[]>(
     "SELECT (native_qualitative_risk_staff($1::uuid,$2::uuid,$3::uuid,$4::uuid)->>'rank')::int AS rank",...coordinates(ctx),a.userId);
    return {make:false,judge:(rank?.rank??0)>=3};
  }
  return {make:false,judge:false};
}
async function requireExternalBankProfile(tx:Tx,ctx:Context){
  const {firmId,clientId}=ctx.scope;
  const current=await tx.accountingProfileRevision.findFirst({where:{firmId,clientId},orderBy:{revision:'desc'},
    select:{sourceMode:true,currency:true}});
  if(current?.sourceMode!=='EXTERNAL_SOURCE'||current.currency!=='QAR')
    throw blocked('A current QAR external-source accounting profile is required for this closing-control workspace.');
}
async function exactPrior(tx:Tx,ctx:Context,a:Actor,k:string,recon:boolean){
  const query=recon?
    'SELECT action,fields,"actorSessionId","actorEpoch"::text,"reviewBasis","requestHash","receiptJson","expectedGeneration"::text FROM "NativeBankReconciliationEvent" WHERE ("firmId","clientId","engagementId","actorUserId","requestId")=($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid)':
    'SELECT action,fields,"actorSessionId","actorEpoch"::text,"reviewBasis","requestHash","receiptJson" FROM "NativeBankScheduleEvent" WHERE ("firmId","clientId","engagementId","actorUserId","requestId")=($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid)';
  const [row]=await tx.$queryRawUnsafe<Row[]>(query,...coordinates(ctx),a.userId,k);
  if(row&&(row.actorSessionId!==a.sessionId||row.actorEpoch!==String(a.generation)))throw denied();
  return row;
}
function scheduleInput(body:unknown){
  const parsed=scheduleForm.safeParse(body);if(!parsed.success)throw invalid();
  const v=parsed.data;let fields:unknown,bytes:Buffer|null=null;
  if(v.action==='PREPARE_STATEMENT'){
    const value=stmtForm.safeParse(v.fields);if(!value.success)throw invalid();
    const {statementCsvBase64,...bound}=value.data;
    bytes=Buffer.from(statementCsvBase64,'base64');
    if(bytes.byteLength>262144||bytes.toString('base64')!==statementCsvBase64||
       createHash('sha256').update(bytes).digest('hex')!==bound.statementDigest)throw invalid();
    fields=bound;
  }else{
    const value=(v.action==='PREPARE_LEDGER'?ledgerForm:approveForm).safeParse(v.fields);
    if(!value.success)throw invalid();fields=value.data;
  }
  return {...v,fields,bytes};
}
function scheduleAck(v:Obj){return {value:{...marker,scheduleId:v['scheduleId'],status:v['status']}};}
export function nativeBankScheduleCommand(a:Actor,g:string,body:unknown,execute:boolean){
  const v=scheduleInput(body);proofPresence(v,execute);
  return mapSql(()=>completionWrite(a,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,a);
    if(v.action==='APPROVE'?!can.judge:!can.make)throw denied();
    if(execute){
      const old=await exactPrior(tx,ctx,a,v.requestId,false);
      if(old){
        if(old.action!==v.action||old.requestHash!==v.expectedRequestHash||old.reviewBasis!==v.reviewBasis||!isDeepStrictEqual(old.fields,v.fields))
          throw conflict();
        return scheduleAck(old.receiptJson);
      }
    }
    if(ctx.obstacle)throw blocked();
    const args=[...identity(ctx,a),v.requestId,v.action,JSON.stringify(v.fields),v.bytes] as const;
    const [r]=await tx.$queryRawUnsafe<{p:Proof}[]>('SELECT native_bank_schedule_preview($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8,$9::jsonb,$10::bytea) AS p',...args);
    if(!r?.p||v.reviewBasis&&v.reviewBasis!==r.p.reviewBasis)throw stale();
    if(!execute)return {value:clean(r.p)};
    if(v.expectedRequestHash!==r.p.requestHash)throw stale();
    const [saved]=await tx.$queryRawUnsafe<{receiptJson:Obj}[]>('INSERT INTO "NativeBankScheduleEvent"(id,"firmId","clientId","engagementId","actorUserId","actorSessionId","actorEpoch","requestId",action,fields,"statementBytes",reviewed,"reviewBasis","requestHash") VALUES($11::uuid,$1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8,$9::jsonb,$10::bytea,true,$12,$13) RETURNING "receiptJson"',...args,randomUUID(),r.p.reviewBasis,r.p.requestHash);
    if(!saved)throw stale();return scheduleAck(saved.receiptJson);
  }));
}
export function nativeBankScheduleList(a:Actor,g:string,q:unknown){
  exactQuery(q);
  return differenceRead(a,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,a);
    if(!can.make&&!can.judge)throw denied();
    if(ctx.obstacle)return {...marker,engagementId:g,eligiblePeriods:[],schedules:[],canPrepare:false,canApprove:false};
    await requireExternalBankProfile(tx,ctx);
    // Authorize before scanning and cap the candidate set before expensive repeated source verification.
    const candidates=await tx.$queryRawUnsafe<{periodId:string;asOfDate:string;accountCode:string;accountName:string}[]>(
      'SELECT p.id AS "periodId",p."endDate"::text AS "asOfDate",a."accountCode",a."accountName" FROM "ClientReportingPeriod" p JOIN "ClientLedgerDecision" s ON (s."firmId",s."clientId",s."periodId")=(p."firmId",p."clientId",p.id) AND s."engagementId"=$3::uuid JOIN "ClientLedgerBatch" b ON (b."firmId",b."clientId",b."engagementId",b.id)=(s."firmId",s."clientId",s."engagementId",s."batchId") JOIN "ClientLedgerAccount" a ON (a."firmId",a."clientId",a."chartId")=(b."firmId",b."clientId",b."chartId") WHERE (p."firmId",p."clientId",p."endDate")=($1::uuid,$2::uuid,$4::date) AND s.id=(SELECT d.id FROM "ClientLedgerDecision" d WHERE (d."firmId",d."clientId",d."engagementId",d."periodId")=(s."firmId",s."clientId",s."engagementId",s."periodId") ORDER BY generation DESC LIMIT 1) AND a.status=$5 AND a."isPosting" ORDER BY p.id,a."accountCode" LIMIT 101',
      ...coordinates(ctx),ctx.periodEnd,'ACTIVE');
    if(candidates.length>100)throw blocked('Too many exact current control accounts.');
    const buckets=new Map<string,{periodId:string;asOfDate:string;accounts:{accountCode:string;accountName:string}[]}>();
    for(const v of candidates){
      const [r]=await tx.$queryRawUnsafe<{ok:boolean}[]>('SELECT native_bank_gl_control($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6::date) IS NOT NULL AS ok',...coordinates(ctx),v.periodId,v.accountCode,v.asOfDate);
      if(!r?.ok)continue;
      const row=buckets.get(v.periodId)??{periodId:v.periodId,asOfDate:v.asOfDate,accounts:[]};
      row.accounts.push({accountCode:v.accountCode,accountName:v.accountName});buckets.set(v.periodId,row);
    }
    const records=await tx.$queryRawUnsafe<{p:Obj|null}[]>(
      'SELECT native_bank_schedule_current(x."firmId",x."clientId",x."engagementId",x.id) AS p FROM "NativeBankScheduleEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."activationId")=($1::uuid,$2::uuid,$3::uuid,$4::uuid) AND action<>$5 ORDER BY x."createdAt",x.id LIMIT 101',
      ...coordinates(ctx),ctx.activationId,'APPROVE');
    if(records.length>100)throw blocked();
    const schedules=records.flatMap(({p})=>p?[{...clean(p),canApprove:can.judge&&p['status']==='DRAFT'&&p['__makerId']!==a.userId}]:[]);
    return {...marker,engagementId:g,eligiblePeriods:[...buckets.values()],schedules,canPrepare:can.make&&buckets.size>0,canApprove:can.judge};
  });
}
export function nativeBankReceipt(a:Actor,g:string,k:string,q:unknown,recon:boolean){
  const query=recon?z.strictObject({requestHash:digest,action:z.enum(['CREATE','REVIEW'])}).safeParse(q):null;
  if(query&&!query.success)throw invalid();
  const hash=query?query.data.requestHash:requestLookup(q);
  const selected=query?.data.action;
  return differenceRead(a,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,a);
    if(!can.make&&!can.judge)throw denied();
    const old=await exactPrior(tx,ctx,a,k,recon);
    if(!old)return {...marker,found:false,receipt:null};
    if(old.requestHash!==hash||selected&&old.action!==selected)throw conflict();
    return {...marker,found:true,receipt:old.receiptJson};
  });
}
export function nativeBankReconCommand(actor:Actor,g:string,k:string|null,body:unknown,execute:boolean){
  const parsed=reconForm.safeParse(body);if(!parsed.success)throw invalid();
  const v=parsed.data,a=k?'REVIEW':'CREATE';
  if(k?v.create!=null||v.review?.reconciliationId!==k:v.review!=null||!v.create)throw invalid();
  const fields=(k?v.review:v.create)!;
  proofPresence(v,execute);
  return mapSql(()=>completionWrite(actor,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,actor);
    if(k?!can.judge:!can.make)throw denied();
    if(execute){
      const old=await exactPrior(tx,ctx,actor,v.requestId,true);
      if(old){
        if(old.action!==a||old.expectedGeneration!==v.expectedGeneration||old.reviewBasis!==v.reviewBasis||
          old.requestHash!==v.expectedRequestHash||!isDeepStrictEqual(old.fields,fields))throw conflict();
        return {value:old.receiptJson};
      }
    }
    if(ctx.obstacle)throw blocked();
    const args=[...identity(ctx,actor),v.requestId,a,v.expectedGeneration,v.reviewBasis,JSON.stringify(fields)] as const;
    const [p]=await tx.$queryRawUnsafe<{p:Proof}[]>('SELECT native_bank_reconciliation_preview($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8,$9::bigint,$10,$11::jsonb) AS p',...args);
    if(!p?.p)throw stale();
    if(!execute)return {value:clean(p.p)};
    if(v.expectedRequestHash!==p.p.requestHash)throw stale();
    const [row]=await tx.$queryRawUnsafe<{receiptJson:Obj}[]>('INSERT INTO "NativeBankReconciliationEvent"(id,"firmId","clientId","engagementId","actorUserId","actorSessionId","actorEpoch","requestId",action,"expectedGeneration",fields,reviewed,"reviewBasis","requestHash") VALUES($12::uuid,$1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8,$9::bigint,$11::jsonb,true,$10,$13) RETURNING "receiptJson"',...args,randomUUID(),p.p.requestHash);
    if(!row)throw stale();return {value:row.receiptJson};
  }));
}
async function state(tx:Tx,ctx:Context,actor:Actor,k:string|null,can:{make:boolean;judge:boolean}){
  const [r]=await tx.$queryRawUnsafe<{p:Obj|null}[]>('SELECT native_bank_reconciliation_state($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8,$9) AS p',
   ...identity(ctx,actor),k,can.make,can.judge);
  if(!r?.p)throw stale();
  return r.p;
}
export function nativeBankReconState(actor:Actor,g:string,q:unknown){
  const v=z.strictObject({reconciliationId:id.optional()}).safeParse(q);if(!v.success)throw invalid();
  return differenceRead(actor,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,actor);
    if(!can.make&&!can.judge)throw denied();
    if(ctx.obstacle)throw blocked();
    await requireExternalBankProfile(tx,ctx);
    return {...await state(tx,ctx,actor,v.data.reconciliationId??null,can),canInspectReconciliations:can.judge};
  });
}
const inspectionRow=(x:Obj)=>{
  const {items:_items,clientId:_client,engagementId:_engagement,ledgerScheduleId:_ledger,statementScheduleId:_statement,...r}=x;
  return {...r,generationState:'CURRENT'};
};
export function nativeBankReconInspect(actor:Actor,g:string,k:string|null,q:unknown){
  const query=pagination(k?100:25,k?100:25).safeParse(q);if(!query.success)throw invalid();
  const {offset,limit}=query.data;
  return differenceRead(actor,g,async(tx,ctx)=>{
    const can=await admission(tx,ctx,actor);if(!can.judge)throw denied();
    if(ctx.obstacle)throw blocked();
    await requireExternalBankProfile(tx,ctx);
    const common=await state(tx,ctx,actor,k,can);
    const currentInputGeneration=common['expectedGeneration'];
    if(!k){
      const rows=await tx.$queryRawUnsafe<{p:Obj|null}[]>('SELECT native_bank_reconciliation_current(x."firmId",x."clientId",x."engagementId",x.id) AS p FROM "NativeBankReconciliationEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."activationId",x.action)=($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5) ORDER BY x."createdAt" DESC,x.id LIMIT 101',
        ...coordinates(ctx),ctx.activationId,'CREATE');
      if(rows.length>100)throw blocked();
      const current=rows.flatMap(x=>x.p?[inspectionRow(x.p)]:[]);
      return {...marker,engagementId:g,currentInputGeneration,offset,limit,total:current.length,rows:current.slice(offset,offset+limit)};
    }
    const r=common['record'] as Obj|null;
    if(!r)throw stale();
    const [pair]=await tx.$queryRawUnsafe<{p:{ledger:Obj;statement:Obj}|null}[]>('SELECT native_bank_pair($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS p',
      ...coordinates(ctx),r['ledgerScheduleId'],r['statementScheduleId']);
    if(!pair?.p)throw stale();
    const project=(x:Obj)=>{
      const src=x['__source'] as Obj, ledger=x['kind']==='BANK_LEDGER', asOf=String(x['asOfDate']);
      return {id:x['scheduleId'],scheduleType:x['kind'],entityIdentifier:'HQ',sourceReceiptReference:'local-source:'+String(x['sourceDigest']),
        asOfDate:asOf+'T00:00:00.000Z',periodStart:src['periodStart'],periodEnd:asOf,currency:'QAR',signConvention:'SIGNED_DEBIT_MINUS_CREDIT_OR_DECLARED_STATEMENT',
        sourceHash:x['sourceDigest'],sourceImportBatchId:ledger?src['ledgerBatchId']:null,
        acceptedSourceDecisionId:ledger?src['ledgerDecisionId']:null,acceptedSourceHash:ledger?src['ledgerNormalizedDigest']:src['statementDigest'],
        rowCount:(x['rows'] as unknown[]).length,signedControlTotal:x['signedControlTotal'],
        glControlTotal:ledger?x['signedControlTotal']:null,residual:'0.000000',inputGeneration:currentInputGeneration,generationState:'CURRENT',status:'APPROVED'};
    };
    const items=(r['items'] as Obj[]);
    return {...marker,engagementId:g,currentInputGeneration,reconciliation:inspectionRow(r),ledgerScheduleId:r['ledgerScheduleId'],
      statementScheduleId:r['statementScheduleId'],ledgerSchedule:project(pair.p.ledger),statementSchedule:project(pair.p.statement),
      offset,limit,total:items.length,items:items.slice(offset,offset+limit)};
  });
}

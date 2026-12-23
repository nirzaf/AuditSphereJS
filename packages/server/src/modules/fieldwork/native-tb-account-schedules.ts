import { nativeTbItemLimitationViews } from './native-tb-item-limitation.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { planningCapability } from '../../platform/authorization.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { blocked,completionWrite,conflict,denied,type CompletionActor as Actor,type CompletionAuthority as Context,type CompletionTx as Tx } from './completion-authority.js';
import { currentDifferencePlanning,differenceRead,digest,exactQuery,id,invalid,mapSql,requestLookup,revision,stale } from './native-audit-differences.js';

type Action='PREPARE'|'APPROVE'|'SAMPLE';
type Input={requestId:string;action:Action;expectedRevision:string;fields:unknown;reviewBasis?:string;expectedRequestHash?:string};
type Proof={requestHash:string;reviewBasis:string;outcome?:Outcome;sourceDigest:string;[key:string]:unknown};
type Outcome={selectedCount:number;populationCount:number;coveragePercent:string;selectedSignedTotal:string;[key:string]:unknown};
type Row={action:Action;expectedRevision:string;fields:unknown;actorEpoch:string;actorSessionId:string;
  requestHash:string;reviewBasis:string;receiptJson:Record<string,unknown>;previewJson:Proof};
const marker={nativeTbAccountSamplingOnly:true};
const amount=z.string().regex(/^(0|[1-9][0-9]{0,12})\.[0-9]{6}$/).refine(v=>v!=='0.000000');
const wording=z.string().trim().min(1).max(4000);
const scopeFields=z.strictObject({requestId:id,action:z.enum(['PREPARE','APPROVE']),expectedRevision:revision,fields:z.unknown(),
  reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional()});
const sampling=z.strictObject({requestId:id,procedureId:id,scheduleId:id,method:z.literal('KEY_ITEM'),keyItemThreshold:amount,tolerableMisstatement:amount,rationale:wording,
  interval:z.null().optional(),sampleSize:z.null().optional(),seed:z.null().optional(),attributeFields:z.null().optional(),
  expectedPreviewDigest:digest.optional(),reviewed:z.literal(true).optional()});

export async function exactTbPower(tx:Tx,actor:Actor,ctx:Context,capability:string,at:Date){
  const {firmId,clientId,engagementId}=ctx.scope;
  const grant=await tx.roleGrant.findFirst({where:{firmId,clientId,engagementId,userId:actor.userId,capability,
    grantedAt:{lte:at},revokedAt:null,OR:[{expiresAt:null},{expiresAt:{gt:at}}]},select:{id:true}});
  return !!grant;
}
async function can(tx:Tx,actor:Actor,ctx:Context,action:Action){
  const review=action==='APPROVE', at=new Date();
  if(ctx.staffRole!==(review?'APPROVER':'PREPARER'))return false;
  const [write,power,extra]=await Promise.all([
    planningCapability(tx,actor.userId,'FIELDWORK_WRITE',ctx.scope,at),
    exactTbPower(tx,actor,ctx,review?'NATIVE_TB_SCHEDULE_REVIEW':'NATIVE_TB_SCHEDULE_PREPARE',at),
    action==='PREPARE'?Promise.resolve(true):planningCapability(tx,actor.userId,review?'REVIEW_RESOLVE':'NATIVE_MANUAL_RESULT_SUBMIT',ctx.scope,at),
  ]);
  if(!write||!power||!extra)return false;
  if(!review)return true;
  const {firmId,clientId,engagementId}=ctx.scope;
  const [role]=await tx.$queryRaw<{rank:number|null}[]>`SELECT (native_qualitative_risk_staff(
    ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid)->>'rank')::integer AS rank`;
  return (role?.rank??0)>=3;
}
async function exactPrior(tx:Tx,actor:Actor,ctx:Context,requestId:string){
  const {firmId,clientId,engagementId}=ctx.scope;
  const [row]=await tx.$queryRaw<Row[]>`SELECT action,"expectedRevision"::text,fields,"actorEpoch"::text,"actorSessionId","requestHash","reviewBasis","receiptJson","previewJson"
    FROM "NativeTbScheduleEvent" WHERE ("firmId","clientId","engagementId","actorUserId","requestId")=
    (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${requestId}::uuid)`;
  if(row&&(row.actorEpoch!==String(actor.generation)||row.actorSessionId!==actor.sessionId))throw denied();
  return row;
}
const render=(p:Proof)=>{
  const {__proof:_proof,__procedure:_procedure,__activationId:_activation,...value}=p;
  return value;
};
const renderRun=(receipt:Record<string,unknown>,proof:Proof)=>{
  if(!proof.outcome||!receipt['selectionId'])throw stale();
  const {selectedCount,populationCount,coveragePercent}=proof.outcome;
  return {...marker,selectionId:receipt['selectionId'],previewDigest:proof.requestHash,selectedCount,populationCount,coveragePercent};
};
async function command(actor:Actor,g:string,v:Input,execute:boolean){
  return mapSql(()=>completionWrite(actor,g,async(tx,ctx)=>{
    if(!await can(tx,actor,ctx,v.action))throw denied();
    if(execute){
      const prior=await exactPrior(tx,actor,ctx,v.requestId);
      if(prior){
        if(prior.action!==v.action||prior.expectedRevision!==v.expectedRevision||prior.requestHash!==v.expectedRequestHash||
          (v.action!=='SAMPLE'&&prior.reviewBasis!==v.reviewBasis)||!isDeepStrictEqual(prior.fields,v.fields))throw conflict();
        return {value:v.action==='SAMPLE'?renderRun(prior.receiptJson,prior.previewJson):prior.receiptJson};
      }
    }
    if(!await currentDifferencePlanning(tx,ctx))throw blocked('The exact current approved trial balance and planning are required.');
    const {firmId,clientId,engagementId}=ctx.scope;
    const [row]=await tx.$queryRaw<{proof:Proof}[]>`SELECT native_tb_schedule_preview(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,
      ${actor.userId}::uuid,${actor.sessionId}::uuid,${actor.generation}::bigint,${v.requestId}::uuid,${v.action},${v.expectedRevision}::bigint,
      ${JSON.stringify(v.fields)}::jsonb) AS proof`;
    if(!row?.proof||v.reviewBasis&&row.proof.reviewBasis!==v.reviewBasis)throw stale();
    const p=row.proof;
    if(!execute)return {value:v.action==='SAMPLE'?{...marker,previewDigest:p.requestHash,reviewBasis:p.reviewBasis,sourceDigest:p.sourceDigest,outcome:p.outcome}:render(p)};
    if(v.expectedRequestHash!==p.requestHash)throw stale();
    const [stored]=await tx.$queryRaw<{receiptJson:Record<string,unknown>}[]>`INSERT INTO "NativeTbScheduleEvent"(id,"firmId","clientId","engagementId",
      "actorUserId","actorSessionId","actorEpoch","requestId",action,"expectedRevision",fields,reviewed,"reviewBasis","requestHash")
      VALUES(${randomUUID()}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
        ${actor.generation}::bigint,${v.requestId}::uuid,${v.action},${v.expectedRevision}::bigint,${JSON.stringify(v.fields)}::jsonb,
        true,${p.reviewBasis},${p.requestHash}) RETURNING "receiptJson"`;
    if(!stored)throw stale();
    return {value:v.action==='SAMPLE'?renderRun(stored.receiptJson,p):stored.receiptJson};
  }));
}
export function nativeTbScheduleCommand(actor:Actor,g:string,body:unknown,execute:boolean){
  const parsed=scopeFields.safeParse(body);
  if(!parsed.success)throw invalid();
  const v=parsed.data;
  if(execute?!v.reviewBasis||!v.expectedRequestHash||!v.reviewed:v.reviewed!==undefined||v.expectedRequestHash!==undefined)throw invalid();
  const fields=(v.action==='PREPARE'?z.strictObject({rationale:wording}):z.strictObject({scheduleId:id,conclusion:wording})).safeParse(v.fields);
  if(!fields.success)throw invalid();
  return command(actor,g,{...v,fields:fields.data},execute);
}
export function nativeTbKeyItemCommand(actor:Actor,g:string,body:unknown,execute:boolean){
  const parsed=sampling.safeParse(body);
  if(!parsed.success)throw invalid();
  const v=parsed.data;
  if(execute?!v.expectedPreviewDigest||!v.reviewed:v.expectedPreviewDigest!==undefined||v.reviewed!==undefined)throw invalid();
  return command(actor,g,{requestId:v.requestId,action:'SAMPLE',expectedRevision:'2',expectedRequestHash:v.expectedPreviewDigest,
    fields:{procedureId:v.procedureId,scheduleId:v.scheduleId,keyItemThreshold:v.keyItemThreshold,tolerableMisstatement:v.tolerableMisstatement,rationale:v.rationale}},execute);
}
export async function nativeTbScheduleReceipt(actor:Actor,g:string,k:string,query:unknown){
  const hash=requestLookup(query);
  return differenceRead(actor,g,async(tx,ctx)=>{
    if(!await can(tx,actor,ctx,'PREPARE')&&!await can(tx,actor,ctx,'APPROVE'))throw denied();
    const row=await exactPrior(tx,actor,ctx,k);
    if(!row)return {found:false,receipt:null};
    if(!await can(tx,actor,ctx,row.action))throw denied();
    if(row.requestHash!==hash)throw conflict();
    return {found:true,receipt:row.receiptJson};
  });
}

export function nativeTbScheduleList(actor:Actor,g:string,query:unknown){
  exactQuery(query);
  return differenceRead(actor,g,async(tx,ctx)=>{
    const prep=await can(tx,actor,ctx,'PREPARE'), review=await can(tx,actor,ctx,'APPROVE'), sample=await can(tx,actor,ctx,'SAMPLE');
    if(!prep&&!review&&!sample)throw denied();
    const {firmId,clientId,engagementId}=ctx.scope;
    const plan=await currentDifferencePlanning(tx,ctx);
    const [pop]=plan?await tx.$queryRaw<{sourceDigest:string|null}[]>`SELECT
      native_tb_schedule_population(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid)->>'sourceDigest' AS "sourceDigest"`:[];
    const schedules=await tx.$queryRaw<{sourceDigest:string;status:string}[]>`
      SELECT d.id AS "scheduleId",CASE WHEN a.id IS NULL THEN 'RECONCILED' ELSE 'APPROVED' END AS status,
        (${review} AND a.id IS NULL AND d."actorUserId"<>${actor.userId}::uuid AND d."sourceDigest"=coalesce(${pop?.sourceDigest??null},'')) AS "canApprove",
        d."previewJson"->'basis'->'rowCount' AS "rowCount",d."previewJson"->'basis'->>'datasetId' AS "datasetId",
        d."previewJson"->'basis'->>'sourceDecisionId' AS "sourceDecisionId", d."previewJson"->'basis'->>'currency' AS currency,
        d."previewJson"->'basis'->>'entity' AS entity,d."sourceDigest"
      FROM "NativeTbScheduleEvent" d LEFT JOIN "NativeTbScheduleEvent" a ON
        (a."firmId",a."clientId",a."engagementId",a."scheduleId",a.action)=(d."firmId",d."clientId",d."engagementId",d.id,'APPROVE')
      WHERE (d."firmId",d."clientId",d."engagementId",d."activationId",d.action)=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${ctx.activationId}::uuid,'PREPARE')
       AND d."sourceDigest"=coalesce(${pop?.sourceDigest??null},'')
      ORDER BY d."createdAt" DESC,d.id DESC LIMIT 101`;
    if(schedules.length>100)throw blocked('The schedule history exceeds the supported limit.');
    const procedures=sample&&pop?.sourceDigest?await tx.$queryRaw<unknown[]>`
      SELECT d.id AS "procedureId",d.title,d.code FROM "NativeManualProcedureDefinition" d
      WHERE (d."firmId",d."clientId",d."engagementId",d."activationId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${ctx.activationId}::uuid)
        AND native_tb_schedule_procedure(d."firmId",d."clientId",d."engagementId",d."activationId",d.id) IS NOT NULL
      ORDER BY d.code,d.id LIMIT 101`:[];
    if(procedures.length>100)throw blocked('The procedure scope exceeds the supported limit.');
    return {...marker,engagementId,currency:ctx.currency,canPrepare:prep&&!!pop?.sourceDigest&&!schedules.some(s=>s.sourceDigest===pop?.sourceDigest),
      canSample:sample&&!!pop?.sourceDigest&&schedules.some(s=>s.sourceDigest===pop?.sourceDigest&&s.status==='APPROVED')&&procedures.length>0,
      schedules,procedures};
  });
}

const pageInput=z.strictObject({page:z.string().regex(/^[1-9][0-9]{0,5}$/).optional(),pageSize:z.string().regex(/^[1-9][0-9]{0,2}$/).optional()});
const withheld={
  canReview:false,
  testResult:null,testRevision:null,exceptionAmount:null,cutOffTestId:null,cutOffIndicator:null,cutOffException:null,cutOffRevision:null,
  subsequentMatchId:null,subsequentState:null,matchedAmount:null,subsequentRevision:null,auditItemTestId:null,testWorkPerformed:null,
  evidenceReferences:null,contradictoryEvidence:null,followUp:null,testReviewed:null,testReviewDecision:null,testReviewComment:null,canReviewTest:false,
};
export async function nativeTbSampleSet(actor:Actor,selectionId:string,input:unknown){
  const q=pageInput.safeParse(input);
  if(!q.success)throw invalid();
  const page=Number(q.data.page??1),pageSize=Number(q.data.pageSize??100);
  if(pageSize>500)throw invalid();
  if(!actor.staff)throw denied();
  await requireStaffSession(db,actor);
  const [row]=await db.$queryRaw<{engagementId:string}[]>`SELECT s."engagementId" FROM "NativeTbScheduleEvent" s JOIN "Membership" m
    ON (m."firmId",m."clientId",m."engagementId",m."userId")=(s."firmId",s."clientId",s."engagementId",${actor.userId}::uuid)
    WHERE (s."firmId",s."selectionId",s.action)=(${actor.firmId}::uuid,${selectionId}::uuid,'SAMPLE')`;
  if(!row)throw denied();
  return differenceRead(actor,row.engagementId,async(tx,ctx)=>{
    const reviewAccess=await can(tx,actor,ctx,'APPROVE');
    if(!reviewAccess&&!await can(tx,actor,ctx,'SAMPLE'))throw denied();
    if(!await currentDifferencePlanning(tx,ctx))throw blocked('Current accepted source and planning are required.');
    const {firmId,clientId,engagementId}=ctx.scope;
    const [set]=await tx.$queryRaw<{scheduleId:string;procedureId:string;rationale:string;tolerableMisstatement:string|null;inputGeneration:string;selectedCount:number;selectedSignedTotal:string;totalCount:number; sourceDigest:string; canReview:boolean; selectionReview:{id:string;decision:string;comment:string|null;revision:string;reviewedAt:string}|null}[]>`
      SELECT s."scheduleId",s."procedureId",s.fields->>'rationale' AS rationale,s.fields->>'tolerableMisstatement' AS "tolerableMisstatement",s."sourceDigest",
        (${reviewAccess} AND rv.id IS NULL AND s."actorUserId"<>${actor.userId}::uuid AND
         coalesce((native_qualitative_risk_staff(s."firmId",s."clientId",s."engagementId",${actor.userId}::uuid)->>'rank')::int,0)>=3) AS "canReview",
        CASE WHEN rv.id IS NOT NULL THEN jsonb_build_object('id',rv.id,'decision',rv.decision,
           'comment',rv.comment,'revision',rv.revision::text,'reviewedAt',rv."createdAt") END AS "selectionReview",
        pr.p->>'inputGeneration' AS "inputGeneration",(s."previewJson"->'outcome'->>'selectedCount')::int AS "selectedCount",
        s."previewJson"->'outcome'->>'selectedSignedTotal' AS "selectedSignedTotal",
        (SELECT count(*)::int FROM "NativeTbSampleItem" i WHERE (i."firmId",i."clientId",i."engagementId",i."selectionId")=
          (s."firmId",s."clientId",s."engagementId",s."selectionId")) AS "totalCount"
      FROM "NativeTbScheduleEvent" s
      JOIN "NativeTbScheduleEvent" a ON (a."firmId",a."clientId",a."engagementId",a."scheduleId",a.action)=
        (s."firmId",s."clientId",s."engagementId",s."scheduleId",'APPROVE')
      LEFT JOIN "NativeTbSelectionReview" rv ON (rv."firmId",rv."clientId",rv."engagementId",rv."selectionId")=
        (s."firmId",s."clientId",s."engagementId",s."selectionId")
      CROSS JOIN LATERAL (SELECT native_tb_selection_current(s."firmId",s."clientId",s."engagementId",s."activationId",s."selectionId") AS p) exact
      CROSS JOIN LATERAL (SELECT native_tb_schedule_procedure(s."firmId",s."clientId",s."engagementId",s."activationId",s."procedureId") AS p) pr
      CROSS JOIN LATERAL (SELECT native_tb_schedule_population(s."firmId",s."clientId",s."engagementId") AS p) pop
      WHERE (s."firmId",s."clientId",s."engagementId",s."activationId",s."selectionId",s.action)=
        (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${ctx.activationId}::uuid,${selectionId}::uuid,'SAMPLE')
       AND a."sourceDigest"=s."sourceDigest" AND a.population=s.population AND s.population=(pop.p->'__proof')
       AND s."sourceDigest"=(pop.p->>'sourceDigest') AND pr.p=(s."previewJson"->'__procedure') AND exact.p IS NOT NULL
       AND (rv.id IS NULL OR (rv."actorUserId"<>s."actorUserId" AND rv.revision=2 AND rv.reviewed AND (rv."proofJson"-'reviewerGrade')=exact.p))`;
    if(!set||set.totalCount!==set.selectedCount||set.totalCount<1||set.totalCount>500)throw blocked('The exact current retained selection is unavailable.');
    if(page>Math.ceil(set.totalCount/pageSize))throw invalid();
    const items=await tx.$queryRaw<Array<{selectionItemId:string}&Record<string,unknown>>>`SELECT i.id AS "selectionItemId",i."sourceRowId",i."stableRowId",i."signedAmount"::text,
      i.currency,i."inclusionReason" FROM "NativeTbSampleItem" i
      WHERE (i."firmId",i."clientId",i."engagementId",i."selectionId")=(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${selectionId}::uuid)
      ORDER BY i.ordinal LIMIT ${pageSize} OFFSET ${(page-1)*pageSize}`;
    const limitations=await nativeTbItemLimitationViews(tx,ctx,actor,selectionId,items.map(x=>x.selectionItemId),set.selectionReview?.decision==='REVIEWED');
    return {...marker,...set,engagementId,selectionId,method:'KEY_ITEM',status:set.selectionReview?.decision??'SUBMITTED',page,pageSize,testedCount:null,exceptionCount:null,cutOffRecordedCount:null,
      subsequentMatchedCount:null,items:items.map(x=>({...x,...withheld,...limitations.get(x.selectionItemId)}))};
  });
}

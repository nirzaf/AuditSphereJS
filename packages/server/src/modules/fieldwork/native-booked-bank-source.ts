
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { roleAllowsCapability } from '../../platform/authorization.js';
import { blocked,completionWrite,conflict,denied,type CompletionActor as Actor,type CompletionAuthority as Context,type CompletionTx as Tx } from './completion-authority.js';
import { differenceRead,digest,exactQuery,id,invalid,mapSql,requestLookup,stale } from './native-audit-differences.js';
type Obj=Record<string,unknown>;
type Proof=Obj&{reviewBasis:string;requestHash:string};
type Receipt={id:string;actorUserId:string;actorEpoch:string;actorSessionId:string;requestId:string;engagementId:string;
 reconciliationId:string;reason:string;reviewBasis:string;requestHash:string;createdAt:Date};
const flags={nativeZeroOpeningBookedSourceOnly:true,openingVerified:false,statementExternallyVerified:false,canDispatch:false};
const body=z.strictObject({requestId:id,reconciliationId:id,reason:z.string().trim().min(1).max(2000)
 .refine(v=>!/\p{Cs}|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v)),
 reviewBasis:digest.optional(),expectedRequestHash:digest.optional(),reviewed:z.literal(true).optional()});
const pageShape=z.strictObject({page:z.string().regex(/^(0|[1-9][0-9]{0,5})$/).transform(Number).refine(x=>x<=100000).optional().default(0),
 pageSize:z.string().regex(/^[1-5]$/).transform(Number).optional().default(5)});
const coords=({scope}:Context)=>[scope.firmId,scope.clientId,scope.engagementId] as const;
const identity=(ctx:Context,a:Actor)=>[...coords(ctx),a.userId,a.sessionId,a.generation] as const;
const clean=(p:Obj)=>Object.fromEntries(Object.entries(p).filter(([k])=>!k.startsWith('__')));
const columns='id,"actorUserId","actorEpoch"::text,"actorSessionId","requestId","engagementId","reconciliationId",reason,"reviewBasis","requestHash","createdAt"';
function present(r:Receipt) {
 return {...flags,id:r.id,actorUserId:r.actorUserId,actorEpoch:r.actorEpoch,
  requestId:r.requestId,engagementId:r.engagementId,reconciliationId:r.reconciliationId,reviewBasis:r.reviewBasis,requestHash:r.requestHash,createdAt:r.createdAt.toISOString()};
}
type ExactGrant='NATIVE_BANK_SOURCE_APPROVE'|'NATIVE_CONFIRMATION_PREPARE'|'NATIVE_BANK_SCHEDULE_PREPARE';
async function exactDedicatedGrant(tx:Tx,userId:string,capability:ExactGrant,scope:Context['scope'],at:Date){
  if(!await roleAllowsCapability(tx,userId,capability,scope))return false;
  return !!await tx.roleGrant.findFirst({where:{...scope,userId,capability,grantedAt:{lte:at},revokedAt:null,
    OR:[{expiresAt:null},{expiresAt:{gt:at}}]},select:{id:true}});
}
async function canRead(tx:Tx,ctx:Context,a:Actor){
 if(ctx.obstacle||ctx.staffRole!=='PREPARER'||!ctx.prepare||ctx.currency!=='QAR')return false;
 const now=new Date();
 return await exactDedicatedGrant(tx,a.userId,'NATIVE_CONFIRMATION_PREPARE',ctx.scope,now)&&
   await exactDedicatedGrant(tx,a.userId,'NATIVE_BANK_SCHEDULE_PREPARE',ctx.scope,now);
}
async function canApprove(tx:Tx,ctx:Context,a:Actor){
 if(ctx.staffRole==='PREPARER'||!ctx.prepare||!ctx.review||ctx.currency!=='QAR'||
  !await exactDedicatedGrant(tx,a.userId,'NATIVE_BANK_SOURCE_APPROVE',ctx.scope,new Date()))return false;
 const [grade]=await tx.$queryRawUnsafe<{rank:number|null}[]>(
  "SELECT (native_qualitative_risk_staff($1::uuid,$2::uuid,$3::uuid,$4::uuid)->>'rank')::int AS rank",...coords(ctx),a.userId);
 return (grade?.rank??0)>=3;
}
async function own(tx:Tx,ctx:Context,a:Actor,r:string){
 const [old]=await tx.$queryRawUnsafe<Receipt[]>('SELECT '+columns+
  ' FROM "NativeZeroOpeningBookedSourceApproval" WHERE ("firmId","clientId","engagementId","actorUserId","requestId")=($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid)',
  ...coords(ctx),a.userId,r);
 if(old&&(old.actorSessionId!==a.sessionId||old.actorEpoch!==a.generation))throw denied();
 return old;
}
export function nativeBookedSourceCommand(a:Actor,g:string,raw:unknown,execute:boolean){
 const v=body.safeParse(raw);if(!v.success)throw invalid();const p=v.data;
 if(execute?!p.reviewBasis||!p.expectedRequestHash||!p.reviewed:p.reviewed!==undefined||p.expectedRequestHash!==undefined)throw invalid();
 return mapSql(()=>completionWrite(a,g,async(tx,ctx)=>{
   if(!await canApprove(tx,ctx,a))throw denied();
   if(execute){
    const old=await own(tx,ctx,a,p.requestId);
    if(old){
     if(old.reconciliationId!==p.reconciliationId||old.reason!==p.reason||old.reviewBasis!==p.reviewBasis||old.requestHash!==p.expectedRequestHash)throw conflict();
     return {value:present(old)};
    }
   }
   if(ctx.obstacle)throw blocked();
   const args=[...identity(ctx,a),p.requestId,p.reconciliationId,p.reason] as const;
   const [q]=await tx.$queryRawUnsafe<{v:Proof}[]>('SELECT native_booked_source_preview($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8::uuid,$9) AS v',...args);
   if(!q?.v||p.reviewBasis&&p.reviewBasis!==q.v.reviewBasis)throw stale();
   if(!execute)return {value:clean(q.v)};
   if(p.expectedRequestHash!==q.v.requestHash)throw stale();
   const [saved]=await tx.$queryRawUnsafe<Receipt[]>('INSERT INTO "NativeZeroOpeningBookedSourceApproval"(id,"firmId","clientId","engagementId","actorUserId","actorSessionId","actorEpoch","requestId","reconciliationId",reason,reviewed,"reviewBasis","requestHash") VALUES($10::uuid,$1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint,$7::uuid,$8::uuid,$9,true,$11,$12) RETURNING '+columns,
    ...args,randomUUID(),q.v.reviewBasis,q.v.requestHash);
   if(!saved)throw stale();
   return {value:present(saved)};
 }));
}
export function nativeBookedSourceReceipt(a:Actor,g:string,r:string,q:unknown){
 const hash=requestLookup(q);
 return differenceRead(a,g,async(tx,ctx)=>{
  if(!await canApprove(tx,ctx,a))throw denied();
  const old=await own(tx,ctx,a,r);
  if(!old)return {...flags,found:false,receipt:null};
  if(old.requestHash!==hash)throw conflict();
  return {...flags,found:true,receipt:present(old)};
 });
}
export function nativeBookedSourcesApprovalState(a:Actor,g:string,q:unknown){
 exactQuery(q);
 return differenceRead(a,g,async(tx,ctx)=>{
  const approve=!ctx.obstacle&&await canApprove(tx,ctx,a),read=await canRead(tx,ctx,a);
  if(!approve&&!read)throw denied();
  if(!approve)return {...flags,engagementId:g,canApprove:false,canRead:true,candidates:[]};
  const rows=await tx.$queryRawUnsafe<{proof:Obj|null;approved:boolean}[]>(
  'SELECT native_booked_source_current(x."firmId",x."clientId",x."engagementId",x."reconciliationId") AS proof, EXISTS(SELECT FROM "NativeZeroOpeningBookedSourceApproval" p WHERE (p."firmId",p."clientId",p."engagementId",p."reconciliationId")=(x."firmId",x."clientId",x."engagementId",x."reconciliationId")) AS approved FROM "NativeBankReconciliationEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."activationId",x.action)=($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5) AND x."resultJson"->>\'status\'=\'APPROVED\' ORDER BY x."createdAt" DESC,x.id LIMIT 101',
   ...coords(ctx),ctx.activationId,'REVIEW');
  if(rows.length>100)throw blocked('Narrow the current booked-source approval population.');
  return {...flags,engagementId:g,canApprove:true,canRead:false,
   candidates:rows.flatMap(({proof,approved})=>proof&&proof['__makerId']!==a.userId&&proof['__reviewerId']!==a.userId?[{...clean(proof),canApprove:!approved}]:[])};
 });
}
export function nativeBookedSources(a:Actor,g:string,k:string|null,q:unknown){
 let page=0,pageSize=5;
 if(k)exactQuery(q);
 else{const parsed=pageShape.safeParse(q);if(!parsed.success)throw invalid();({page,pageSize}=parsed.data);}
 return differenceRead(a,g,async(tx,ctx)=>{
  if(!await canRead(tx,ctx,a))throw denied();
  if(k){
   const [row]=await tx.$queryRawUnsafe<{p:Obj|null}[]>(
    'SELECT native_booked_source_option($1::uuid,$2::uuid,$3::uuid,$4::uuid) AS p',...coords(ctx),k);
   if(!row?.p)throw denied();
   return row.p;
  }
  // Keep total and page in the same authorized repeatable-read snapshot, including empty pages.
  const filter='FROM "NativeBankReconciliationEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.action)=($1::uuid,$2::uuid,$3::uuid,$4) AND x."resultJson"->>\'status\'=\'APPROVED\'';
  const params=[...coords(ctx),'REVIEW'] as const;
  const [count]=await tx.$queryRawUnsafe<{total:number}[]>('SELECT COUNT(*)::int AS total '+filter,...params);
  if(!count)throw stale();
  const rows=await tx.$queryRawUnsafe<{id:string}[]>(
   'SELECT x."reconciliationId" AS id '+filter+' ORDER BY x."resultJson"->>\'asOfDate\' DESC,x."reconciliationId" OFFSET $5::int LIMIT $6::int',
   ...params,page*pageSize,pageSize);
  const sources:Obj[]=[];
  for(const row of rows){
   const [option]=await tx.$queryRawUnsafe<{p:Obj|null}[]>(
    'SELECT native_booked_source_option($1::uuid,$2::uuid,$3::uuid,$4::uuid) AS p',...coords(ctx),row.id);
   if(!option?.p)throw stale();
   sources.push(option.p);
  }
  return {...flags,engagementId:g,page,pageSize,total:count.total,sources};
 });
}

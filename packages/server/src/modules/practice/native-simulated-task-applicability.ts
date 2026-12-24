import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { isClosedFileRefusal } from '../../platform/closed-file.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { nativePbcSimulationPolicyId,type NativePbcVerifiedTransferTestPolicy } from './native-verified-pbc-transfer.js';
import { workflowExperience } from '../../platform/feature-switches.js';

const uuid=z.guid().toLowerCase().refine(v=>v!=='00000000-0000-0000-0000-000000000000');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const revision=z.string().regex(/^[1-9][0-9]{0,18}$/).refine(x=>BigInt(x)<=9223372036854775807n);
const why=z.string().trim().min(1).max(1000).refine(x=>!/[\u0000-\u001f\u007f-\u009f]/u.test(x));
const common={expectedTaskRevision:revision,basisHash:hex,reason:why,idempotencyKey:uuid,reviewed:z.literal(true)};
const propose=z.strictObject({...common,sourceReceiptId:uuid,expectedProposalId:uuid.nullable()});
const decide=z.strictObject({...common,proposalId:uuid,expectedDecisionId:uuid.nullable(),kind:z.enum(['APPROVE','RETURN','REVOKE'])});
const rootQuery=z.strictObject({sourceRequestId:uuid.optional(),proposalId:uuid.optional()});
const cursor=z.strictObject({
 afterOccurredAt:z.iso.datetime({offset:true}).refine(x=>x.length<=45).optional(),
 afterType:z.enum(['PROPOSAL','DECISION']).optional(),afterId:uuid.optional(),
}).refine(x=>[0,3].includes(Number(x.afterOccurredAt!==undefined)+Number(x.afterType!==undefined)+Number(x.afterId!==undefined)));
const empty=z.strictObject({});
const invalid=()=>new UiError(400,'request.invalid');
function check<S extends z.ZodType>(schema:S,input:unknown):z.output<S>{
 const v=schema.safeParse(input);if(!v.success)throw invalid();return v.data;
}
function scope(a:StaffSessionActor,fixture:NativePbcVerifiedTransferTestPolicy|undefined,engagementId:unknown,taskId:unknown) {
 if(!a.staff)throw new UiError(403,'scope.denied');
 const policy=nativePbcSimulationPolicyId(fixture);
 // Integration reuses the dedicated PBC simulation runtime policy resolver.
 // No production profile and no request-provided override.
 if(!workflowExperience()||!policy)throw new UiError(404,'not.found');
 return Prisma.sql`${a.firmId}::uuid,${check(uuid,engagementId)}::uuid,${check(uuid,taskId)}::uuid,${a.userId}::uuid,
   ${a.sessionId}::uuid,${BigInt(a.generation)}::bigint,${check(uuid,policy)}::uuid`;
}
function terms(){
 const digest=process.env.NATIVE_PORTAL_TERMS_SHA256,v=process.env.NATIVE_PORTAL_TERMS_VERSION,txt=process.env.NATIVE_PORTAL_TERMS_TEXT;
 if(!digest||!hex.safeParse(digest).success||!v||v.length>80||!txt||txt.length>50000||
     createHash('sha256').update(txt,'utf8').digest('hex')!==digest)return {digest:null,version:null};
 return {digest,version:v};
}
async function execute(q:Prisma.Sql) {
 try {
  const [r]=await db.$queryRaw<{value:Prisma.JsonValue}[]>(q);
  if(!r?.value||typeof r.value!=='object'||Array.isArray(r.value))throw new UiError(503,'workflow.applicability-unavailable');
  return r.value;
 } catch(e) {
  if(isClosedFileRefusal(e))throw e;
  const x=e as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
  switch(x?.meta?.driverAdapterError?.cause?.originalCode??x?.meta?.code??x?.code){
    case '42501': throw new UiError(403,'scope.denied');
    case 'P0002': throw new UiError(404,'not.found');
    case '22023': case '22P02': case '22007': case '22008': throw invalid();
    case 'P2034': case '40001': case '55P03': case '40P01': throw new UiError(409,'revision.stale');
    case '23514': throw new UiError(409,'gate.blocked');
    case 'P2002': case '23505': throw new UiError(409,'idempotency.conflict');
  }
  if(e instanceof UiError)throw e;
  throw new UiError(503,'workflow.applicability-unavailable');
 }
}
export function simulatedTaskApplicability(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,g:unknown,t:unknown,q:unknown) {
 const key=scope(a,p,g,t),x=check(rootQuery,q),d=terms();
 return execute(Prisma.sql`SELECT native_workflow_sim_workspace(${key},${d.digest}::text,${d.version}::text,
  ${x.sourceRequestId??null}::uuid,${x.proposalId??null}::uuid) value`);
}
export function simulatedTaskApplicabilityHistory(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,g:unknown,t:unknown,q:unknown) {
 const key=scope(a,p,g,t),x=check(cursor,q);
 return execute(Prisma.sql`SELECT native_workflow_sim_history(${key},${x.afterOccurredAt??null}::timestamptz,
  ${x.afterType??null}::text,${x.afterId??null}::uuid) value`);
}
export function simulatedTaskApplicabilityReceipt(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,g:unknown,t:unknown,id:unknown,q:unknown) {
 const key=scope(a,p,g,t);check(empty,q);
 return execute(Prisma.sql`SELECT native_workflow_sim_receipt(${key},${check(uuid,id)}::uuid) value`);
}
export function proposedSimulatedTaskApplicability(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,g:unknown,t:unknown,body:unknown) {
 const key=scope(a,p,g,t),x=check(propose,body),d=terms();
 return execute(Prisma.sql`SELECT native_workflow_sim_command(${key},${d.digest}::text,${d.version}::text,'PROPOSE'::text,${x.idempotencyKey}::uuid,
 ${x.sourceReceiptId}::uuid,NULL::uuid,${x.expectedProposalId}::uuid,${BigInt(x.expectedTaskRevision)}::bigint,${x.basisHash},${x.reason},true) value`);
}
export function decidedSimulatedTaskApplicability(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,g:unknown,t:unknown,body:unknown) {
 const key=scope(a,p,g,t),x=check(decide,body),d=terms();
 return execute(Prisma.sql`SELECT native_workflow_sim_command(${key},${d.digest}::text,${d.version}::text,${x.kind}::text,${x.idempotencyKey}::uuid,
 NULL::uuid,${x.proposalId}::uuid,${x.expectedDecisionId}::uuid,${BigInt(x.expectedTaskRevision)}::bigint,${x.basisHash},${x.reason},true) value`);
}

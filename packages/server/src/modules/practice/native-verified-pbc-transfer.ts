import { localSimulationPolicy } from './native-pbc-simulation-profile.js';
import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { z } from 'zod';
import { isClosedFileRefusal } from '../../platform/closed-file.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

export const NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY=Symbol('NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY');
export type NativePbcVerifiedTransferTestPolicy={policyId:string};
const guid=z.guid().toLowerCase().refine(v=>v!=='00000000-0000-0000-0000-000000000000');
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const smallRevision=z.string().regex(/^[1-9][0-9]{0,8}$/);
const action=z.enum(['VERIFY','UNDER_REVIEW','ACCEPTED']);
const pins={requestId:guid,expectedRevision:smallRevision,reviewedUploadIntentId:guid,reviewedUploadRevision:smallRevision,reviewedContentSha256Hex:sha};
const reviewed={reviewed:z.literal(true),reviewBasis:sha,expectedRequestHash:sha};
const previewInput=z.strictObject({action,...pins});
const verifyInput=z.strictObject({action:z.literal('VERIFY'),...pins,...reviewed});
const stateInput=z.strictObject({state:z.enum(['UNDER_REVIEW','ACCEPTED']),clarificationReason:z.null(),...pins,...reviewed});
const empty=z.strictObject({});
const receiptQuery=z.strictObject({requestHash:sha});

const unavailable=()=>new UiError(404,'not.found');
const bad=()=>new UiError(400,'request.invalid');
function validated<S extends z.ZodType>(schema:S,body:unknown):z.output<S>{
 const x=schema.safeParse(body);if(!x.success)throw bad();return x.data;
}
// No production opt-in. Either non-production profile additionally requires an independent,
// non-expired DB policy scoped to the exact synthetic engagement. The API cannot issue one.
export function nativePbcSimulationPolicyId(fixture?:NativePbcVerifiedTransferTestPolicy):string|undefined {
 const {NODE_ENV,DEV_AUTH_ENABLED,NATIVE_PBC_LOCAL_SIMULATION_POLICY_ID}=process.env;
 return localSimulationPolicy({NODE_ENV,DEV_AUTH_ENABLED,NATIVE_PBC_LOCAL_SIMULATION_POLICY_ID},fixture);
}
function authorization(a:StaffSessionActor,fixture:NativePbcVerifiedTransferTestPolicy|undefined,id:unknown) {
 if(!a.staff)throw new UiError(403,'scope.denied');
 const policy=nativePbcSimulationPolicyId(fixture);
 if(!policy)throw unavailable();
 const termsText=process.env.NATIVE_PORTAL_TERMS_TEXT,termsDigest=process.env.NATIVE_PORTAL_TERMS_SHA256;
 const version=process.env.NATIVE_PORTAL_TERMS_VERSION;
 if(!version||version.length>80||!termsText||termsText.length>50000||!sha.safeParse(termsDigest).success||
    createHash('sha256').update(termsText,'utf8').digest('hex')!==termsDigest)throw unavailable();
 return {firmId:a.firmId,userId:a.userId,sessionId:a.sessionId,epoch:BigInt(a.generation),
  policyId:policy,termsVersion:version,termsDigest,pbcRequestId:validated(guid,id)};
}
type Shape=ReturnType<typeof authorization>;
type Mode='state'|'preview'|'run'|'lookup';
type Fields=Omit<z.output<typeof previewInput>,'action'|'requestId'>;
function fieldPins(v:Fields):Fields {
 return {expectedRevision:v.expectedRevision,reviewedUploadIntentId:v.reviewedUploadIntentId,
  reviewedUploadRevision:v.reviewedUploadRevision,reviewedContentSha256Hex:v.reviewedContentSha256Hex};
}
async function query(scope:Shape,mode:Mode,arg?:{requestId:string;action?:z.output<typeof action>;fields?:Fields;reviewBasis?:string;expectedRequestHash?:string}){
 const prefix=Prisma.sql`${scope.firmId}::uuid,${scope.pbcRequestId}::uuid,${scope.userId}::uuid,${scope.sessionId}::uuid,
  ${scope.epoch}::bigint,${scope.policyId}::uuid,${scope.termsDigest},${scope.termsVersion}`;
 const q=mode==='state'?Prisma.sql`SELECT native_pbc_sim_state(${prefix}) value`:
  mode==='preview'?Prisma.sql`SELECT native_pbc_sim_prepare(${prefix},${arg!.requestId}::uuid,${arg!.action},${JSON.stringify(arg!.fields)}::jsonb) value`:
  mode==='lookup'?Prisma.sql`SELECT native_pbc_sim_lookup(${prefix},${arg!.requestId}::uuid,${arg!.expectedRequestHash}) value`:
  Prisma.sql`SELECT native_pbc_sim_run(${prefix},${arg!.requestId}::uuid,${arg!.action},${JSON.stringify(arg!.fields)}::jsonb,
   true,${arg!.reviewBasis},${arg!.expectedRequestHash}) value`;
 try{
  const [row]=await db.$queryRaw<{value:Prisma.JsonValue}[]>(q);
  if(!row||!row.value||typeof row.value!=='object'||Array.isArray(row.value))throw new UiError(503,'pbc.simulation-unavailable');
  return row.value;
 }catch(e){
  if(isClosedFileRefusal(e))throw e;
  const x=e as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
  switch(x?.meta?.driverAdapterError?.cause?.originalCode??x?.meta?.code??x?.code){
   case '42501':throw new UiError(403,'scope.denied');
   case '22023':case '22P02':throw bad();
   case '23514':throw new UiError(409,'gate.blocked');
   case '40001':case '55P03':case '40P01':case 'P2034':throw new UiError(409,'revision.stale');
   case '23505':case 'P2002':throw new UiError(409,'idempotency.conflict');
  }
  if(e instanceof UiError)throw e;
  throw new UiError(503,'pbc.simulation-unavailable');
 }
}
export function verifiedPbcTransferState(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,id:unknown,v:unknown){
 const scope=authorization(a,p,id);validated(empty,v);
 return query(scope,'state');
}
export function previewVerifiedPbcTransfer(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,id:unknown,v:unknown){
 const scope=authorization(a,p,id),x=validated(previewInput,v);
 return query(scope,'preview',{action:x.action,requestId:x.requestId,fields:fieldPins(x)});
}
export function verifyPbcTransfer(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,id:unknown,v:unknown){
 const scope=authorization(a,p,id),x=validated(verifyInput,v);
 return query(scope,'run',{action:x.action,requestId:x.requestId,fields:fieldPins(x),reviewBasis:x.reviewBasis,expectedRequestHash:x.expectedRequestHash});
}
export async function advanceVerifiedPbcState(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,id:unknown,v:unknown){
 const scope=authorization(a,p,id),x=validated(stateInput,v);
 await query(scope,'run',{action:x.state,requestId:x.requestId,fields:fieldPins(x),reviewBasis:x.reviewBasis,expectedRequestHash:x.expectedRequestHash});
 return true;
}
export function verifiedPbcTransferReceipt(a:StaffSessionActor,p:NativePbcVerifiedTransferTestPolicy|undefined,id:unknown,request:unknown,q:unknown){
 const scope=authorization(a,p,id),x=validated(receiptQuery,q);
 return query(scope,'lookup',{requestId:validated(guid,request),expectedRequestHash:x.requestHash});
}

import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';

type Headers=Record<string,string>;
type Inputs={
 origin:string;firmId:string;clientId:string;engagementId:string;
 makerId:string;reviewerId:string;recipientUserId:string;membershipId:string;grantedBy:string;
 maker:Headers;reviewer:Headers;client:Headers;wrongClient?:Headers;wrongStaff?:Headers;
 mandateId:string;materialityAssessmentId:string;differenceAssessmentId:string;differenceReviewId:string;
 differencePopulationHash:string;differenceRatificationId:string;grossUncorrected:string;netUncorrected:string;
 seededPolicy:()=>Promise<void>;
 assertPhysical:(e:{deliverableId:string;reviewId:string;artifactSha256:string;byteCount:number;fileName:string})=>Promise<void>;
};
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const match=/^[a-f0-9]{64}$/;
const K='REPRESENTATION_LETTER';
const mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const privateFlags={nativePreIssueRepresentationOnly:true,wholeAuditCurrentnessVerified:false,signed:false,released:false};
const mark=(v:Record<string,unknown>)=>{for(const [k,f] of Object.entries(privateFlags))assert.equal(v[k],f,k);};
const noCsrf=(h:Headers)=>Object.fromEntries(Object.entries(h).filter(([k])=>!['x-xsrf-token','x-csrf-token'].includes(k.toLowerCase())));
const uuid=()=>randomUUID();

export async function exerciseUnsignedRepresentationFeeWitness(x:Inputs){
 const {db}=await import('@auditsphere/server');
 const {origin,firmId,clientId,engagementId,makerId,reviewerId,maker,reviewer,client,mandateId}=x;
 const endpoint=new URL(origin);
 assert.deepEqual([endpoint.origin,endpoint.protocol,endpoint.hostname,process.env.NODE_ENV,process.env.WEB_ORIGIN],
  [origin,'http:','127.0.0.1','test',origin]);
 assert.equal(new Set([makerId,reviewerId,x.recipientUserId]).size,3);
 const scope={firmId,clientId,engagementId};
 const base='/engagements/'+engagementId, staff=base+'/native-representation', portal='/portal/native-representations';
 const req=(path:string,h:Headers,body?:object)=>fetch(origin+'/api/ui'+path,{method:body===undefined?'GET':'POST',redirect:'error',
  headers:body===undefined?h:{...h,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const ok=async(r:Response)=>{
  assert.equal(r.status,200,await r.clone().text());assert.match(r.headers.get('cache-control')??'',/no-store/);return r.json();
 };
 const fail=async(r:Response,codes:number|number[],code?:string)=>{
  const cs=typeof codes==='number'?[codes]:codes; assert.ok(cs.includes(r.status),await r.clone().text());
  if(code)assert.equal((await r.json()).code,code);
 };
 const get=async(path:string,h:Headers)=>{ const v=await ok(await req(path,h));mark(v);return v; };
 const preview=async(path:string,h:Headers,body:object)=>{const v=(await ok(await req(path,h,body))).value;mark(v);return v;};
 const exact=(d:object,p:{requestHash:string;reviewBasis:string})=>({...d,reviewed:true,expectedRequestHash:p.requestHash,reviewBasis:p.reviewBasis});
 const lookup=(lane:'DRAFT'|'SHARE',p:{requestId:string;requestHash:string},h:Headers)=>
  get(staff+'/receipts/'+p.requestId+'?action='+lane+'&requestHash='+p.requestHash,h);
 const download=async(path:string,h:Headers,expected:{artifactSha256:string;byteCount:number;fileName:string})=>{
  const out=await req(path,h);
  assert.equal(out.status,200,await out.clone().text());
  assert.equal(out.headers.get('content-type'),mime);assert.equal(out.headers.get('content-length'),String(expected.byteCount));
  assert.equal(out.headers.get('content-disposition'),'attachment; filename="'+expected.fileName+'"');
  assert.equal(out.headers.get('x-content-type-options'),'nosniff');assert.match(out.headers.get('cache-control')??'',/no-store.*no-transform/);
  assert.equal(out.headers.get('x-content-sha256'),expected.artifactSha256);
  const bytes=Buffer.from(await out.arrayBuffer());assert.equal(bytes.length,expected.byteCount);
  assert.equal(sha(bytes),expected.artifactSha256);assert.deepEqual([...bytes.subarray(0,4)],[80,75,3,4]);
  return bytes;
 };
 const outbound=()=>db.outboundMessage.count({where:{engagementId}});
 const outbox=()=>db.outboxEvent.count({where:scope});
 const before=[await outbound(),await outbox()];
 const period=await db.engagementActivation.findFirstOrThrow({where:scope,select:{id:true}});assert.ok(period.id);
 const terms=await db.portalFirstSignInReceipt.findFirstOrThrow({where:{...scope,portalUserId:x.recipientUserId,membershipId:x.membershipId,identityPath:'UNOBSERVED'},
  include:{nativeConsent:true}});
 assert.deepEqual([terms.termsVersion,terms.nativeConsent?.termsDigest],[process.env.NATIVE_PORTAL_TERMS_VERSION,process.env.NATIVE_PORTAL_TERMS_SHA256]);
 await fail(await req(staff,{}),401);
 await fail(await req(staff,maker),[403,404]);
 await x.seededPolicy();
 await fail(await req(staff,maker),403,'scope.denied');
 const power=await Promise.all([
  db.roleGrant.create({data:{...scope,userId:makerId,capability:'NATIVE_REPRESENTATION_PREPARE',grantedBy:x.grantedBy}}),
  db.roleGrant.create({data:{...scope,userId:reviewerId,capability:'NATIVE_REPRESENTATION_DISCLOSE',grantedBy:x.grantedBy}}),
 ]);
 try{
  const start=await get(staff,maker),to=await get(staff,reviewer);
  assert.deepEqual([start.engagementId,start.canPrepare,start.canShare,to.canPrepare,to.canShare,to.mandate?.mandateId],
   [engagementId,true,false,false,true,mandateId]);assert.match(start.sourceDigest,match);assert.ok(to.mandate?.recipientLabel);
  assert.deepEqual((await get(portal,client)).documents,[]);
  if(x.wrongStaff)await fail(await req(staff,x.wrongStaff),403,'scope.denied');
  if(x.wrongClient){
   const denied=await req(portal,x.wrongClient);
   if(denied.status===200)assert.deepEqual((await denied.json()).documents,[]);
   else await fail(denied,[401,403,404]);
  }
  const d={kind:K,requestId:uuid()};
  await fail(await req(base+'/completion/reports',maker,d),400,'request.invalid');
  await fail(await req(staff+'/preview',noCsrf(maker),d),403,'csrf.invalid');
  await fail(await req(staff+'/preview',reviewer,d),403,'scope.denied');
  const p=await preview(staff+'/preview',maker,d);
  const pAgain=await preview(staff+'/preview',maker,d);
  assert.deepEqual(pAgain,p);
  assert.deepEqual([p.engagementId,p.requestId,p.canProceed,p.kind,p.materialityAssessmentId,p.differenceAssessmentId,p.differenceReviewId,
   p.differencePopulationHash,p.differenceRatificationId,p.grossUncorrected,p.netUncorrected],
   [engagementId,d.requestId,true,K,x.materialityAssessmentId,x.differenceAssessmentId,x.differenceReviewId,
    x.differencePopulationHash,x.differenceRatificationId,x.grossUncorrected,x.netUncorrected]);
  for(const h of [p.artifactSha256,p.sourceDigest,p.requestHash,p.reviewBasis,p.templateSha256])assert.match(h,match);
  assert.match(p.fileName,/^representation-letter-[a-f0-9-]{36}-v[1-9][0-9]*\.docx$/);
  let expected:{deliverableId:string;reviewId:string;artifactSha256:string;byteCount:number;fileName:string};
  if(process.env.RUN_NATIVE_UNSIGNED_REPRESENTATION_BROWSER==='1'){
   await new Promise<void>((resolve,reject)=>{
    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
     env:{...process.env,NATIVE_UNSIGNED_REPRESENTATION_ORIGIN:origin,NATIVE_UNSIGNED_REPRESENTATION_ENGAGEMENT_ID:engagementId,NATIVE_UNSIGNED_REPRESENTATION_CLIENT_ID:clientId,
      NATIVE_UNSIGNED_REPRESENTATION_MAKER_COOKIE:maker.cookie,NATIVE_UNSIGNED_REPRESENTATION_REVIEWER_COOKIE:reviewer.cookie,
      NATIVE_UNSIGNED_REPRESENTATION_CLIENT_COOKIE:client.cookie,NATIVE_UNSIGNED_REPRESENTATION_MANDATE_ID:mandateId},stdio:'inherit',
    });
    child.once('error',reject);
    child.once('exit',(code,signal)=>code===0?resolve():reject(new Error('Native representation Chromium witness failed: '+(code??signal))));
   });
   const v=await get(portal,client);assert.equal(v.documents.length,1);assert.ok(v.documents[0].acknowledgedAt);
   expected=v.documents[0];
  }else{
   await fail(await req(base+'/completion/reports',maker,{...exact(d,p),expectedRequestHash:'0'.repeat(64)}),409,'revision.stale');
   const created=(await ok(await req(base+'/completion/reports',maker,exact(d,p)))).value;
   const deliverableId=created.deliverableId;
   assert.equal(deliverableId,p.deliverableId);assert.match(created.message,/unsigned/i);
   const recovered=await lookup('DRAFT',p,maker);
   assert.deepEqual([recovered.found,recovered.receipt.deliverableId,recovered.receipt.actorUserId,recovered.receipt.reviewId],
    [true,deliverableId,makerId,null]);
   const raw='/deliverables/'+deliverableId+'/native-representation/download';
   const bytes=await download(raw,reviewer,p);
   await fail(await req(raw,{}),401);
   if(x.wrongStaff)await fail(await req(raw,x.wrongStaff),[403,404]);
   assert.deepEqual((await get(portal,client)).documents,[]);
   const sh={kind:K,requestId:uuid(),mandateId};
   const sharePath='/deliverables/'+deliverableId+'/share', sharePreview='/deliverables/'+deliverableId+'/native-representation-share/preview';
   await fail(await req(sharePreview,maker,sh),403,'scope.denied');
   await fail(await req(sharePreview,reviewer,{...sh,mandateId:uuid()}),403,'scope.denied');
   const sp=await preview(sharePreview,reviewer,sh);
   assert.deepEqual([sp.deliverableId,sp.mandateId,sp.recipientLabel,sp.artifactSha256,sp.byteCount,sp.fileName],
    [deliverableId,mandateId,to.mandate.recipientLabel,p.artifactSha256,p.byteCount,p.fileName]);
   await fail(await req(sharePath,noCsrf(reviewer),exact(sh,sp)),403,'csrf.invalid');
   const reviewId=(await ok(await req(sharePath,reviewer,exact(sh,sp)))).value;
   const shared=await lookup('SHARE',sp,reviewer);
   assert.deepEqual([shared.found,shared.receipt.deliverableId,shared.receipt.reviewId,shared.receipt.actorUserId,shared.receipt.artifactSha256],
    [true,deliverableId,reviewId,reviewerId,p.artifactSha256]);
   const available=await get(portal,client);
   assert.equal(available.documents.length,1);assert.equal(available.documents[0].acknowledgedAt,null);
   assert.deepEqual([available.signedLetters,available.bundles],[null,null]);
   const portalFile=portal+'/'+reviewId+'/download';assert.deepEqual(await download(portalFile,client,p),bytes);
   if(x.wrongClient)await fail(await req(portalFile,x.wrongClient),[401,403,404]);
   const ack=portal+'/'+reviewId+'/acknowledge';
   await fail(await req(ack,noCsrf(client),{sha256:p.artifactSha256,reviewed:true}),403,'csrf.invalid');
   await fail(await req(ack,client,{sha256:'a'.repeat(64),reviewed:true}),409,'revision.stale');
   await fail(await req(ack,client,{sha256:p.artifactSha256,reviewed:false}),400,'request.invalid');
   assert.deepEqual(await ok(await req(ack,client,{sha256:p.artifactSha256,reviewed:true})),{value:true});
   const now=await get(portal,client);
   const current=now.documents.find((r:{reviewId:string})=>r.reviewId===reviewId);
   assert.deepEqual([current?.deliverableId,current?.artifactSha256,current?.version],[deliverableId,p.artifactSha256,p.version]);
   assert.ok(current?.acknowledgedAt);
   expected={deliverableId,reviewId,artifactSha256:p.artifactSha256,byteCount:p.byteCount,fileName:p.fileName};
  }
  await x.assertPhysical(expected);
  assert.deepEqual([await outbound(),await outbox()],before);
  return expected;
 }finally{
  for(const cap of power)await db.roleGrant.update({where:{id:cap.id},data:{revokedAt:new Date(),revokedBy:x.grantedBy}});
 }
}

import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';

type H=Record<string,string>;
type Input={
 origin:string;firmId:string;clientId:string;engagementId:string;representationPolicyId:string;scanPolicyId:string;mandateId:string;
 deliverableId:string;reviewId:string;letterSha256:string;participantId:string;signatory:string;approvedByUserId:string;
 partnerId:string;staffingManager:H;certificationRecorder:H;certificationAdmin:H;independentButNotAppointed:H;
 portal:H;wrongPortal?:H;issuePartnerSession:()=>Promise<H>;syntheticPdf:Buffer;grantedByUserId:string;
};
const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const clear=(h:H)=>Object.fromEntries(Object.entries(h).filter(([k])=>!['x-csrf-token','x-xsrf-token'].includes(k.toLowerCase())));
const ids=/^[a-f0-9-]{36}$/;
const markers={nativeRepresentationScanOnly:true,syntheticOnly:true,cryptographicSignatureVerified:false,signedByApplication:false,released:false};
const exact=(v:Record<string,unknown>)=>{for(const [k,p] of Object.entries(markers))assert.equal(v[k],p,k);};

export async function exerciseRepresentationScanFeeWitness(x:Input){
 const {db}=await import('@auditsphere/server');
 const {origin,firmId,clientId,engagementId,partnerId,scanPolicyId,representationPolicyId,mandateId,deliverableId,reviewId,
  letterSha256,portal,signatory,syntheticPdf}=x;
 const host=new URL(origin);
 assert.deepEqual([host.origin,host.hostname,host.protocol,process.env.NODE_ENV,process.env.WEB_ORIGIN],
  [origin,'127.0.0.1','http:','test',origin]);
 assert.notEqual(partnerId,x.approvedByUserId);
 assert.ok(syntheticPdf.length>=32&&syntheticPdf.length<=10*1024*1024);
 const scope={firmId,clientId,engagementId},staffPath='/deliverables/'+deliverableId+'/native-representation-scan',
  portalState='/portal/native-representations/'+deliverableId+'/native-scan',
  uploadPath='/portal/documents/'+deliverableId+'/signed-representation',
  assignmentBase='/engagements/'+engagementId+'/staffing-change', certBase='/practice/resources/certifications';
 const http=(path:string,a:H,body?:object|FormData,raw=false)=>fetch(origin+(raw?'':'/api/ui')+path,{
  method:body===undefined?'GET':'POST',redirect:'error',
  headers:body===undefined||body instanceof FormData?a:{...a,'content-type':'application/json'},
  ...(body!==undefined?{body:body instanceof FormData?body:JSON.stringify(body)}:{}),
 });
 const ok=async(r:Response)=>{
  assert.equal(r.status,200,await r.clone().text());assert.match(r.headers.get('cache-control')??'',/no-store/);return r.json();
 };
 const fail=async(r:Response,codes:number|number[],code?:string)=>{
  const c=Array.isArray(codes)?codes:[codes];assert.ok(c.includes(r.status),await r.clone().text());if(code)assert.equal((await r.json()).code,code);
 };
 const staffState=async(a:H)=>{const v=await ok(await http(staffPath,a));exact(v);return v;};
 const clientState=async()=>{const v=await ok(await http(portalState,portal));exact(v);return v;};
 const before=[await db.outboxEvent.count({where:scope}),await db.outboundMessage.count({where:{engagementId}})];
 const [ack]=await db.$queryRaw<{id:string;authorityDigest:string;actorUserId:string;letterSha256:string}[]>`
  SELECT a.id,m."authorityEvidenceSha256" AS "authorityDigest",a."portalUserId" AS "actorUserId",a."artifactSha256" AS "letterSha256"
  FROM "NativeRepresentationAcknowledgement" a JOIN "NativeRepresentationDisclosure" r ON
   (r."firmId",r."clientId",r."engagementId",r.id)=(a."firmId",a."clientId",a."engagementId",a."reviewId")
  JOIN "NativeRepresentationMandate" m ON
   (m."firmId",m."clientId",m."engagementId",m.id,m."policyId")=(r."firmId",r."clientId",r."engagementId",r."mandateId",${representationPolicyId}::uuid)
  WHERE (a."firmId",a."clientId",a."engagementId",a."reviewId",r."draftId",m.id)=
    (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${reviewId}::uuid,${deliverableId}::uuid,${mandateId}::uuid) AND a.reviewed`;
 assert.ok(ack);
 assert.deepEqual([ack.actorUserId,ack.letterSha256],[x.participantId,letterSha256]);
 assert.equal(await db.engagementStaffAssignment.count({where:{...scope,staffingLevel:'ENGAGEMENT_PARTNER',revokedAt:null}}),0);
 await fail(await http(portalState,portal),[403,404]);
 await fail(await http(staffPath,x.independentButNotAppointed),[403,404]);
 // ResourcePlanning preview/review below uses the actual fixture staff sessions; no certification or review status is seeded.
 const certificationId=(await ok(await http(certBase,x.certificationRecorder,{userId:partnerId,name:'Synthetic Partner qualification 193',expiresOn:null}))).value;
 const certPath=certBase+'/'+certificationId+'/review';
 const preCert=await ok(await http(certPath,x.certificationAdmin));
 assert.deepEqual([preCert.certificationId,preCert.subjectUserId,preCert.canReview,preCert.verifiedForCurrentSource,preCert.revision],
  [certificationId,partnerId,true,false,0]);
 const input={certificationId,requestId:randomUUID(),sourceDigest:preCert.sourceDigest,expectedRevision:String(preCert.revision),decision:'VERIFIED',
  evidenceReference:'Synthetic isolated certification register reference 193',reason:'Independently inspected the synthetic source record for this pilot.',reviewed:true};
 await fail(await http(certBase+'/reviews',x.certificationAdmin,{...input,reviewed:false}),400);
 const certificationReviewId=(await ok(await http(certBase+'/reviews',x.certificationAdmin,input))).value;
 const cert=await ok(await http(certPath,x.certificationAdmin));
 assert.deepEqual([cert.latestReview?.id,cert.latestReview?.decision,cert.verifiedForCurrentSource,cert.sourceDigest],
  [certificationReviewId,'VERIFIED',true,preCert.sourceDigest]);
 const proposal={requestId:randomUUID(),fields:{action:'ASSIGN',userId:partnerId,level:'ENGAGEMENT_PARTNER',assignmentId:null}};
 const staffPreview=(await ok(await http(assignmentBase+'/preview',x.staffingManager,proposal))).value;
 assert.deepEqual([staffPreview.authorizationRole,staffPreview.certified,staffPreview.engagementId,staffPreview.fields.userId],
  ['Partner',true,engagementId,partnerId]);
 const command={...proposal,reviewBasis:staffPreview.reviewBasis,requestHash:staffPreview.requestHash,reviewed:true};
 await fail(await http(assignmentBase,x.staffingManager,{...command,reviewed:false}),400);
 const appointed=(await ok(await http(assignmentBase,x.staffingManager,command))).value;
 const {assignmentId,id:assignmentReceiptId}=appointed;
 assert.match(assignmentId,ids);assert.match(assignmentReceiptId,ids);
 const retained=await ok(await http(assignmentBase+'/receipts/'+proposal.requestId+'?requestHash='+staffPreview.requestHash,x.staffingManager));
 assert.deepEqual(retained,{found:true,receipt:appointed});
 const physicalAssignment=await db.engagementStaffAssignment.findUniqueOrThrow({where:{id:assignmentId}});
 assert.deepEqual([physicalAssignment.firmId,physicalAssignment.clientId,physicalAssignment.engagementId,
  physicalAssignment.userId,physicalAssignment.staffingLevel,physicalAssignment.membershipRole,physicalAssignment.revokedAt],
  [firmId,clientId,engagementId,partnerId,'ENGAGEMENT_PARTNER','APPROVER',null]);
 const staffCredentials=await x.issuePartnerSession(); // real authenticated session after reviewed assignment
 const active=await db.roleGrant.findFirst({where:{...scope,userId:partnerId,capability:'NATIVE_REPRESENTATION_SCAN_VERIFY',revokedAt:null}});
 assert.equal(active,null,'Staffing alone must not automatically grant the scan pilot permission');
 await db.$executeRaw`INSERT INTO "NativeRepresentationScanPolicy"(id,"firmId","clientId","engagementId","representationPolicyId","mandateId",
  "assignmentId","assignmentReceiptId","certificationId","certificationReviewId","certificationSourceDigest","authorizedSignatory",
  "signatoryAuthorityDigest","approvedByUserId","validFrom","validUntil")
 VALUES(${scanPolicyId}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${representationPolicyId}::uuid,
  ${mandateId}::uuid,${assignmentId}::uuid,${assignmentReceiptId}::uuid,${certificationId}::uuid,${certificationReviewId}::uuid,
  ${cert.sourceDigest},${signatory},${ack.authorityDigest},${x.approvedByUserId}::uuid,now()-interval '5 minutes',now()+interval '2 hours')`;
 await fail(await http(staffPath,staffCredentials),403,'scope.denied');
 const grant=await db.roleGrant.create({data:{...scope,userId:partnerId,capability:'NATIVE_REPRESENTATION_SCAN_VERIFY',
  grantedBy:x.grantedByUserId,reason:'Exact isolated scan pilot, not inherited from staffing'}});
 const form=(content=syntheticPdf,expectedHash=letterSha256,who=signatory,type='application/pdf')=>{
  const data=new FormData();
  data.set('file',new Blob([new Uint8Array(content)],{type}),'synthetic-representation-scan.pdf');
  data.set('expectedHash',expectedHash);data.set('signatory',who);return data;
 };
 const contentDigest=hash(syntheticPdf);
 const file=(scanId:string)=>'/api/representation-scans/'+scanId+'/download';
 const verifyPath=(scanId:string)=>'/representation-scans/'+scanId+'/verify';
 let scanId:string,verificationId:string;
 try {
  const ready=await clientState(),staffReady=await staffState(staffCredentials);
  assert.deepEqual([ready.engagementId,ready.deliverableId,ready.reviewId,ready.letterSha256,ready.scan,ready.canUpload,ready.authorizedSignatory],
   [engagementId,deliverableId,reviewId,letterSha256,null,true,signatory]);
  assert.deepEqual([staffReady.scan,staffReady.canVerify],[null,false]);
  await fail(await http(uploadPath,clear(portal),form()),403,'csrf.invalid');
  await fail(await http(uploadPath,{...portal,origin:'http://localhost.invalid'},form()),403,'scope.denied');
  await fail(await http(uploadPath.replace(deliverableId,randomUUID()),portal,form()),[403,404,409]);
  if(x.wrongPortal)await fail(await http(uploadPath,x.wrongPortal,form()),[401,403,404]);
  await fail(await http(uploadPath,portal,form(syntheticPdf,'0'.repeat(64))),409,'revision.stale');
  await fail(await http(uploadPath,portal,form(syntheticPdf,letterSha256,'Different synthetic person')),403,'scope.denied');
  await fail(await http(uploadPath,portal,form(Buffer.from('%PDF-1.7\nNot a readable PDF.\n%%EOF\n'))),400,'request.invalid');
  await fail(await http(uploadPath,portal,form(syntheticPdf,letterSha256,signatory,'application/octet-stream')),400,'request.invalid');
  const duplicate=form();duplicate.append('signatory',signatory);
  await fail(await http(uploadPath,portal,duplicate),400,'request.invalid');
  assert.equal((await clientState()).scan,null,'Denied input must not create a retained scan');
  if(process.env.RUN_NATIVE_REPRESENTATION_SCAN_BROWSER==='1'){
   await new Promise<void>((resolve,reject)=>{
    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
      env:{...process.env,NATIVE_REPRESENTATION_SCAN_ORIGIN:origin,NATIVE_REPRESENTATION_SCAN_ENGAGEMENT_ID:engagementId,NATIVE_REPRESENTATION_SCAN_CLIENT_ID:clientId,
       NATIVE_REPRESENTATION_SCAN_DELIVERABLE_ID:deliverableId,NATIVE_REPRESENTATION_SCAN_REVIEW_ID:reviewId,
       NATIVE_REPRESENTATION_SCAN_PARTNER_COOKIE:staffCredentials.cookie,NATIVE_REPRESENTATION_SCAN_CLIENT_COOKIE:portal.cookie,
       NATIVE_REPRESENTATION_SCAN_PDF_BASE64:syntheticPdf.toString('base64'),NATIVE_REPRESENTATION_SCAN_SIGNATORY:signatory},
      stdio:'inherit',
    });
    child.once('error',reject);
    child.once('exit',(c,s)=>c===0?resolve():reject(new Error('Synthetic appointed-Partner scan browser witness did not pass: '+(c??s))));
   });
   const s=(await staffState(staffCredentials)).scan;assert.equal(s?.status,'MANUALLY_VERIFIED');
   scanId=s.scanId;verificationId=s.verificationId;
  }else{
   scanId=(await ok(await http(uploadPath,portal,form()))).value;assert.match(scanId,ids);
   assert.deepEqual(await ok(await http(uploadPath,portal,form())),{value:scanId});
   const pending=await clientState();assert.deepEqual([pending.canUpload,pending.scan?.scanId,pending.scan?.scanSha256,pending.scan?.status],
    [false,scanId,contentDigest,'PENDING']);
   assert.ok(!Object.hasOwn(pending.scan,'verificationActorUserId')&&!Object.hasOwn(pending.scan,'verificationReasonSha256'));
   const view=await staffState(staffCredentials);
   assert.deepEqual([view.canVerify,view.scan?.scanId,view.scan?.scanSha256,view.scan?.verificationId],[true,scanId,contentDigest,null]);
   const r=await http(file(scanId),staffCredentials,undefined,true);
   assert.equal(r.status,200,await r.clone().text());assert.match(r.headers.get('cache-control')??'',/no-store.*no-transform/);
   assert.deepEqual([r.headers.get('content-type'),r.headers.get('content-length'),r.headers.get('content-disposition'),
    r.headers.get('x-content-sha256'),r.headers.get('x-content-type-options')],
    ['application/pdf',String(syntheticPdf.length),'attachment; filename="Management-signed-LOR-'+scanId+'.pdf"',contentDigest,'nosniff']);
   assert.deepEqual(Buffer.from(await r.arrayBuffer()),syntheticPdf);
   await fail(await http(file(scanId),portal,undefined,true),401);
   await fail(await http(file(scanId),x.independentButNotAppointed,undefined,true),403);
   const reason='Manually inspected the synthetic signatory authority and complete demo pages; no cryptographic signature or issuance asserted.';
   const decision={expectedSha256:contentDigest,reason,reviewed:true};
   await fail(await http(verifyPath(scanId),x.independentButNotAppointed,decision),403,'scope.denied');
   await fail(await http(verifyPath(scanId),clear(staffCredentials),decision),403,'csrf.invalid');
   await fail(await http(verifyPath(scanId),staffCredentials,{...decision,reviewed:false}),400,'request.invalid');
   await fail(await http(verifyPath(scanId),staffCredentials,{...decision,expectedSha256:'f'.repeat(64)}),409,'revision.stale');
   // Same exact actors and PDF: change only the configured terms version, then restore it.
   const versionBefore=process.env.NATIVE_PORTAL_TERMS_VERSION;
   assert.ok(versionBefore);
   process.env.NATIVE_PORTAL_TERMS_VERSION=versionBefore+'-changed-180';
   try {
    await fail(await http(staffPath,staffCredentials),403,'scope.denied');
    await fail(await http(file(scanId),staffCredentials,undefined,true),403,'scope.denied');
    await fail(await http(verifyPath(scanId),staffCredentials,decision),403,'scope.denied');
    const [deniedCount]=await db.$queryRaw<{n:number}[]>`SELECT count(*)::int n FROM "NativeRepresentationScanVerification"
      WHERE "scanId"=${scanId}::uuid`;
    assert.equal(deniedCount?.n,0,'A changed terms version must not retain a verification');
   } finally {process.env.NATIVE_PORTAL_TERMS_VERSION=versionBefore;}
   const restored=await staffState(staffCredentials);
   assert.deepEqual([restored.scan?.scanId,restored.canVerify,restored.scan?.verificationId],[scanId,true,null]);
   verificationId=(await ok(await http(verifyPath(scanId),staffCredentials,decision))).value;assert.match(verificationId,ids);
   assert.deepEqual(await ok(await http(verifyPath(scanId),staffCredentials,decision)),{value:verificationId});
   await fail(await http(verifyPath(scanId),staffCredentials,{...decision,reason:'A different reason cannot rewrite a retained verification.'}),409,'idempotency.conflict');
   const after=await staffState(staffCredentials);
   assert.deepEqual([after.canVerify,after.scan?.scanSha256,after.scan?.verificationActorUserId,after.scan?.verificationReasonSha256,
    after.scan?.verificationId,after.scan?.status],[false,contentDigest,partnerId,hash(reason),verificationId,'MANUALLY_VERIFIED']);
   const visible=await clientState();assert.equal(visible.scan?.verificationId,verificationId);
   assert.ok(!Object.hasOwn(visible.scan,'verificationActorUserId')&&!Object.hasOwn(visible.scan,'verificationReasonSha256'));
  }
  const rows=await db.$queryRaw<Array<{actorPortalUserId:string;actorUserId:string;certificationReviewId:string;assignmentReceiptId:string;
   signatoryAuthorityDigest:string;letterSha256:string;scanSha256:string;physicalSha:string;acknowledgementId:string}>>`
   SELECT s."actorPortalUserId",v."actorUserId",v."certificationReviewId",v."assignmentReceiptId",v."signatoryAuthorityDigest",
    s."letterSha256",s."scanSha256",encode(sha256(s.content),'hex') AS "physicalSha",s."acknowledgementId"
   FROM "NativeRepresentationScan" s JOIN "NativeRepresentationScanVerification" v ON
    (v."firmId",v."clientId",v."engagementId",v."scanId",v."policyId")=(s."firmId",s."clientId",s."engagementId",s.id,s."policyId")
   WHERE (s."firmId",s."clientId",s."engagementId",s.id,s."deliverableId",s."reviewId",s."policyId",v.id)=
    (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${scanId}::uuid,${deliverableId}::uuid,${reviewId}::uuid,
     ${scanPolicyId}::uuid,${verificationId}::uuid) AND v.reviewed`;
  assert.deepEqual(rows,[{actorPortalUserId:x.participantId,actorUserId:partnerId,certificationReviewId,assignmentReceiptId,
   signatoryAuthorityDigest:ack.authorityDigest,letterSha256,scanSha256:contentDigest,physicalSha:contentDigest,acknowledgementId:ack.id}]);
  assert.deepEqual([await db.outboxEvent.count({where:scope}),await db.outboundMessage.count({where:{engagementId}})],before);
  // Dedicated capability loss is not the same as expiry of the client mandate, certification or real appointment.
  await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:x.grantedByUserId}});
  assert.equal((await db.engagementStaffAssignment.findUniqueOrThrow({where:{id:assignmentId}})).revokedAt,null);
  await fail(await http(staffPath,staffCredentials),403,'scope.denied');
  await fail(await http(file(scanId),staffCredentials,undefined,true),403,'scope.denied');
  await fail(await http(portalState,portal),403,'scope.denied');
  await fail(await http(uploadPath,portal,form()),403,'scope.denied');
  const retainedUnsigned=await ok(await http('/portal/native-representations',portal));
  const stillAcknowledged=retainedUnsigned.documents.find((entry:{reviewId:string})=>entry.reviewId===reviewId);
  assert.equal(stillAcknowledged?.artifactSha256,letterSha256);
  assert.ok(stillAcknowledged?.acknowledgedAt);
  assert.equal(stillAcknowledged?.nativeRepresentationScanAvailable,undefined);
  // Retain the scan and manual verification while removing only the actual named assignment through its reviewed protocol.
  const removal={requestId:randomUUID(),fields:{action:'REVOKE',userId:partnerId,level:'ENGAGEMENT_PARTNER',assignmentId}};
  const rp=(await ok(await http(assignmentBase+'/preview',x.staffingManager,removal))).value;
  await ok(await http(assignmentBase,x.staffingManager,{...removal,reviewBasis:rp.reviewBasis,requestHash:rp.requestHash,reviewed:true}));
  await fail(await http(file(scanId),staffCredentials,undefined,true),[401,403]);
  await fail(await http(portalState,portal),403,'scope.denied');
  const [keep]=await db.$queryRaw<{n:number}[]>`SELECT count(*)::int n FROM "NativeRepresentationScanVerification" WHERE id=${verificationId}::uuid`;
  assert.equal(keep?.n,1);
  return {scanId,verificationId,assignmentId,assignmentReceiptId,certificationId,certificationReviewId};
 }finally{
  await db.roleGrant.updateMany({where:{id:grant.id,revokedAt:null},data:{revokedAt:new Date(),revokedBy:x.grantedByUserId}});
 }
}

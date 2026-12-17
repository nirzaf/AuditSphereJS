import {expect,test} from '@playwright/test';
import {createHash} from 'node:crypto';
import {resolve,sep} from 'node:path';

const env=(k:string)=>process.env['NATIVE_SIMULATED_PBC_REVIEW_'+k]??'';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sha=/^[0-9a-f]{64}$/;
const flags={nativeVerifiedSimulatedTransferOnly:true,externalProviderVerified:false,providerDispatchEnabled:false};
test('reviews exact independently verified simulation bytes, reconciles actual first ACK loss, and separately accepts the same PDF',async({browser})=>{
 const origin=env('ORIGIN'),e=env('ENGAGEMENT_ID'),id=env('PBC_REQUEST_ID'),uploadId=env('UPLOAD_ID'),contentSha256=env('PDF_SHA256');
 expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);for(const guid of [e,id,uploadId])expect(guid).toMatch(uuid);expect(contentSha256).toMatch(sha);
 const cookies=env('REVIEWER_COOKIE').split(/;\s*/);
 const session=cookies.find(c=>c.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
 const csrf=cookies.find(c=>c.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
 if(!session||!csrf)throw new Error('Actual synthetic scoped reviewer session and CSRF required.');
 const ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:true}), dir=resolve('dist/ui/browser');
 await ctx.addCookies([{name:'auditsphere_session',value:session,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:csrf,url:origin}]);
 const base='/api/ui/pbc-requests/'+id,transfer=base+'/local-transfer',download='/api/pbc/uploads/'+uploadId+'/download';
 let actorId='',actorEpoch='',uploadRevision='',verificationId='',operationId='',objectId='',downloads=0;
 let phase='UNDER_REVIEW',requestId='',requestHash='',reviewBasis='',lost=false,recovered=false,accepted=false,checkedFinal=false;
 const writes:string[]=[];
 await ctx.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url()),path=u.pathname,method=req.method();
  if(u.origin!==origin)return route.abort();
  if(path.startsWith('/ui/')){
   const file=resolve(dir,req.isNavigationRequest()?'index.html':path.slice(4));
   return file.startsWith(dir+sep)?route.fulfill({path:file}):route.abort();
  }
  if(!path.startsWith('/api/'))return route.continue();
  // The signed-in shell resolves only its current engagement and workspace choices.
  if(path==='/api/ui/workspace-availability'||path==='/api/ui/engagements/'+e||path==='/api/ui/portfolio/context-choices'){expect(method).toBe('GET');return route.continue();}
  expect(path===download||path===base+'/state'||path===transfer||path===transfer+'/preview'||
    path.startsWith(transfer+'/receipts/')||path==='/api/ui/session','Unexpected '+method+' '+path).toBe(true);
  const res=await route.fetch({maxRetries:0,maxRedirects:0});expect(res.ok()).toBe(true);
  if(path===download){
   expect(method).toBe('GET');expect(res.headers()['x-content-sha256']).toBe(contentSha256);
   expect(res.headers()['x-pbc-upload-id']).toBe(uploadId);downloads++;
   expect(createHash('sha256').update(await res.body()).digest('hex')).toBe(contentSha256);
  }else{
   const raw=await res.json();
   if(path==='/api/ui/session'){actorId=raw.userId;actorEpoch=raw.generation;}
   else if(path===transfer){
    expect(method).toBe('GET');
    expect(raw).toMatchObject({...flags,pbcRequestId:id,engagementId:e,uploadId,contentSha256,
      verification:{operationId:expect.stringMatching(uuid),verificationId:expect.stringMatching(uuid),objectId:expect.stringMatching(uuid),contentSha256}});
    if(!lost){
     expect(raw).toMatchObject({state:'RECEIVED',revision:'3',canReview:true,canAccept:false});uploadRevision=raw.uploadRevision;
     ({verificationId,operationId,objectId}=raw.verification);
    }else if(accepted){
     expect(raw).toMatchObject({state:'ACCEPTED',revision:'5',uploadRevision,canAccept:false,verification:{verificationId,operationId,objectId}});checkedFinal=true;
    }else expect(raw).toMatchObject({state:'UNDER_REVIEW',revision:'4',uploadRevision,canAccept:true,verification:{verificationId,operationId,objectId}});
   }else if(path.includes('/receipts/')){
    expect(method).toBe('GET');expect(path).toBe(transfer+'/receipts/'+requestId);expect(u.searchParams.get('requestHash')).toBe(requestHash);
    expect(raw).toMatchObject({found:true,receipt:{...flags,pbcRequestId:id,engagementId:e,actorUserId:actorId,actorEpoch,uploadId,uploadRevision,
     action:phase,state:phase,requestId,reviewBasis,requestHash,verification:{verificationId,operationId,objectId},contentSha256}});
    if(phase==='UNDER_REVIEW')recovered=true;
   }else{
    expect(method).toBe('POST');writes.push(path);
    const before=phase==='UNDER_REVIEW'?'3':'4',body=req.postDataJSON();
    expect(body).toMatchObject({expectedRevision:before,reviewedContentSha256Hex:contentSha256,reviewedUploadIntentId:uploadId,reviewedUploadRevision:uploadRevision});
    expect(downloads).toBe(phase==='UNDER_REVIEW'?1:2);
    if(path.endsWith('/preview')){
     expect(body).toMatchObject({action:phase,requestId:expect.stringMatching(uuid)});expect(body.reviewed).toBeUndefined();
     requestId=body.requestId;requestHash=raw.value.requestHash;reviewBasis=raw.value.reviewBasis;
     expect(raw.value).toMatchObject({...flags,canProceed:true,action:phase,requestId,nextState:phase,requestHash:expect.stringMatching(sha)});
    }else{
     expect(body).toMatchObject({state:phase,clarificationReason:null,requestId,reviewBasis,expectedRequestHash:requestHash,reviewed:true});
     expect(raw.value).toBe(true);
     if(phase==='UNDER_REVIEW'){expect(lost).toBe(false);lost=true;return route.abort();}
     accepted=true;
    }
   }
  }
  return route.fulfill({response:res});
 });
 try{
  const page=await ctx.newPage();await page.goto(origin+'/ui/app/engagements/'+e+'/pbc/requests/'+id+'/simulated-review');
  await expect(page.getByRole('heading',{name:'Simulated PDF evidence review'})).toBeVisible();
  const reviewFile=async()=>{
   await expect(page.getByRole('button',{name:'Download exact PDF for review'})).toBeEnabled();
   const pending=page.waitForEvent('download');
   await page.getByRole('button',{name:'Download exact PDF for review'}).click();
   const file=await pending, stream=await file.createReadStream();if(!stream)throw new Error('Actual PDF download stream unavailable');
   const hash=createHash('sha256');for await(const part of stream)hash.update(part);
   expect(hash.digest('hex')).toBe(contentSha256);
   await page.getByLabel('I opened and reviewed this exact PDF for the displayed request and revision.').check();
  };
  await reviewFile();
  await page.getByRole('button',{name:'Preview starting simulation review'}).click();
  await page.getByRole('button',{name:'Record under review',exact:true}).click();
  await page.getByRole('button',{name:'Check recorded simulation decision'}).click();
  await expect(page.getByText('Exact simulation decision verified: UNDER_REVIEW.')).toBeVisible();
  phase='ACCEPTED';
  await reviewFile();
  await page.getByRole('button',{name:'Preview accepting exact simulation PDF'}).click();
  await page.getByRole('button',{name:'Accept exact simulation PDF',exact:true}).click();
  await expect(page.getByText('Exact simulation decision verified: ACCEPTED.')).toBeVisible();
  expect([lost,recovered,accepted,checkedFinal]).toEqual([true,true,true,true]);
  expect(writes).toEqual([transfer+'/preview',base+'/state',transfer+'/preview',base+'/state']);
 }finally{await ctx.close();}
});

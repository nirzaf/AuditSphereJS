import { expect,test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve,sep } from 'node:path';

test('resume exact local PDF after lost start ACK, verify independent staging, then save and hash actual downloaded bytes',async({browser})=>{
  const env=(k:string)=>process.env['NATIVE_PORTAL_PBC_UPLOAD_'+k]??'';
  const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),requestId=env('PBC_REQUEST_ID');
  const ownCookie=(raw:string,key:string)=>raw.split(/;\s*/).find(x=>x.startsWith(key+'='))?.slice(key.length+1);
  const portal=ownCookie(env('CLIENT_COOKIE'),'auditsphere_portal_session'),csrf=ownCookie(env('CLIENT_COOKIE'),'auditsphere_portal_csrf');
  const staff=ownCookie(env('REVIEWER_COOKIE'),'auditsphere_session');
  const source=Buffer.from(env('PDF_BASE64'),'base64');
  const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!guid.test(engagementId)||!guid.test(requestId)||
     !portal||!csrf||!staff||source.length<16||source.length>512*1024||source.subarray(0,5).toString()!=='%PDF-')
    throw new Error('Exact loopback synthetic scoped upload, reviewer and generated test PDF are required.');
  const sha256=createHash('sha256').update(source).digest('hex'),filename='synthetic-local-staging.pdf';
  const portalContext=await browser.newContext({serviceWorkers:'block'}),
    reviewerContext=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
  const build=resolve('dist/ui/browser'),request='/api/ui/portal/requests/'+requestId,start=request+'/uploads';
  let uploadId='',lostStart=false,stagedBytes=false,lostComplete=false,verifiedRead=false,binaryRead=false;
  const unsafe:string[]=[],forbidden:string[]=[];
  try{
    await portalContext.addCookies([{name:'auditsphere_portal_session',value:portal,url:origin,httpOnly:true,sameSite:'Strict'},
      {name:'auditsphere_portal_csrf',value:csrf,url:origin,httpOnly:false,sameSite:'Strict'}]);
    await reviewerContext.addCookies([{name:'auditsphere_session',value:staff,url:origin,httpOnly:true}]);
    for(const ctx of [portalContext,reviewerContext])await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      const resume=start+'/'+uploadId+'/resume',chunk='/api/pbc/uploads/'+uploadId+'/chunks/0',
        complete='/api/ui/pbc-uploads/'+uploadId+'/complete',download='/api/pbc/uploads/'+uploadId+'/download';
      if(url.origin!==origin)return route.abort();
      if(path.startsWith('/api/')){
        if(req.method()==='POST'){
          unsafe.push(path);
          if(ctx===portalContext&&![start,resume,chunk].includes(path)||ctx===reviewerContext&&path!==complete){
            forbidden.push(path);return route.abort();
          }
          if(path===chunk){
            expect(req.headers()['x-content-sha256']).toBe(sha256);
            expect(req.headers()['x-upload-offset']).toBe('0');
            expect(req.headers()['x-pbc-upload-capability']).toMatch(/^[a-f0-9]{64}$/);
            expect(req.postDataBuffer()).toEqual(source);
          }
          const response=await route.fetch({maxRedirects:0,maxRetries:0});
          expect(response.ok()).toBe(true);
          const body=await response.json();
          if(path===start){
            expect(lostStart).toBe(false);
            expect(req.postDataJSON()).toMatchObject({fileName:filename,contentType:'application/pdf',byteCount:String(source.length),sha256,requestId:expect.stringMatching(guid)});
            expect(body).toMatchObject({value:{pbcRequestId:requestId,uploadIntentId:expect.stringMatching(guid),state:'STARTED',receivedByteCount:0}});
            uploadId=body.value.uploadIntentId;lostStart=true;return route.abort();
          }else if(path===resume){
            expect(lostStart).toBe(true);
            expect(req.postDataJSON()).toMatchObject({fileName:filename,byteCount:String(source.length),sha256});
            expect(body).toMatchObject({value:{uploadIntentId:uploadId,pbcRequestId:requestId,nextChunkIndex:0,receivedByteCount:0}});
          }else if(path===chunk){
            expect(body).toMatchObject({uploadId,offset:0,chunkIndex:0,byteCount:source.length,state:'CHUNKING'});
            stagedBytes=true;
          }else{
            expect(stagedBytes&&!lostComplete).toBe(true);
            expect(req.postDataJSON()).toMatchObject({declaredSha256:sha256,expectedRevision:expect.any(Number),reviewed:true});
            expect(body).toMatchObject({value:{uploadIntentId:uploadId,pbcRequestId:requestId,state:'STAGED',receivedByteCount:source.length,capability:null}});
            lostComplete=true;return route.abort();
          }
          return route.fulfill({response});
        }
        if(req.method()!=='GET'){forbidden.push(path);return route.abort();}
        if(path===download){
          expect(ctx===reviewerContext&&verifiedRead).toBe(true);
          const response=await route.fetch({maxRedirects:0,maxRetries:0});
          expect(response.ok()).toBe(true);
          expect(response.headers()).toMatchObject({'x-pbc-upload-id':uploadId,'x-content-sha256':sha256,'content-type':'application/pdf'});
          expect(await response.body()).toEqual(source);
          binaryRead=true;
          return route.fulfill({response});
        }
        if(path===request||ctx===reviewerContext&&path==='/api/ui/engagements/'+engagementId+'/pbc'){
          const response=await route.fetch({maxRedirects:0,maxRetries:0});
          expect(response.ok()).toBe(true);
          const data=await response.json();
          if(path===request){
            expect(data).toMatchObject({nativeLocalPbcPdfAvailable:true,attachmentsAvailable:true,uploads:null,notificationDispatchEnabled:false});
            if(data.localPdfUpload)expect(data.localPdfUpload).toMatchObject({uploadIntentId:uploadId,canComplete:false,canDownload:false,sha256});
          }else if(lostComplete){
            const record=(data.requests as Array<{id:string;localPdfUpload:unknown}>).find(r=>r.id===requestId);
            expect(record?.localPdfUpload).toMatchObject({uploadIntentId:uploadId,state:'STAGED',canDownload:true,sha256,transferDispatchEnabled:false});
            verifiedRead=true;
          }
          return route.fulfill({response});
        }
        if(/\/(delegations|artifact-transfer)(\/|$)/.test(path)){
          forbidden.push(path);return route.abort();
        }
        return route.continue();
      }
      if(!path.startsWith('/ui/'))return route.continue();
      const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
      return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
    });
    const holder=await portalContext.newPage();
    await holder.goto(origin+'/ui/portal/text-requests/'+requestId);
    const stage=holder.getByRole('region',{name:'Exact local PDF staging'});
    await stage.getByLabel('Exact PDF for local staging').setInputFiles({name:filename,mimeType:'application/pdf',buffer:source});
    await stage.getByRole('checkbox',{name:'I reviewed this exact PDF and request for local staging.'}).check();
    await stage.getByRole('button',{name:'Start reviewed local PDF staging'}).click();
    await expect.poll(()=>lostStart).toBe(true);
    await stage.getByRole('button',{name:'Refresh verified upload status'}).click();
    await stage.getByRole('checkbox',{name:'I reviewed this exact PDF and request for local staging.'}).check();
    await stage.getByRole('button',{name:'Resume exact verified upload'}).click();
    await expect(stage.getByText('All local bytes are recorded. The assigned reviewer must verify them.',{exact:true})).toBeVisible();

    const reviewer=await reviewerContext.newPage();
    await reviewer.goto(origin+'/ui/app/engagements/'+engagementId+'/pbc/portal-text');
    const document=reviewer.locator('[data-request-id="'+requestId+'"]');
    await document.getByRole('checkbox',{name:'I reviewed the exact local PDF upload, byte count, digest and revision.'}).check();
    await document.getByRole('button',{name:'Verify exact local staging'}).click();
    await expect.poll(()=>lostComplete).toBe(true);
    await document.getByRole('button',{name:'Refresh reviewer upload status'}).click();
    const save=reviewer.waitForEvent('download');
    await document.getByRole('button',{name:'Download verified local PDF'}).click();
    const artifact=await save;
    expect(artifact.suggestedFilename()).toBe(filename);
    const file=await artifact.path();
    if(!file)throw new Error('Verified browser download path missing');
    expect(await readFile(file)).toEqual(source);
    await expect(document.getByText(/Verified the saved PDF bytes against the retained digest/)).toBeVisible();
    expect(binaryRead).toBe(true);expect(forbidden).toEqual([]);
    expect(unsafe).toEqual([start,start+'/'+uploadId+'/resume','/api/pbc/uploads/'+uploadId+'/chunks/0','/api/ui/pbc-uploads/'+uploadId+'/complete']);
  }finally{await reviewerContext.close();await portalContext.close();}
});

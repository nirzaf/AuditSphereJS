import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('independent whole-account selection review recovers exact actor receipt and keeps operational tests unavailable',async({browser})=>{
 const env=(k:string)=>process.env['NATIVE_TB_SELECTION_REVIEW_'+k]??'';
 const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),selectionId=env('SELECTION_ID'),procedureId=env('PROCEDURE_ID'),scheduleId=env('SCHEDULE_ID');
 const raw=env('REVIEWER_COOKIE'),csrf=raw.split(/;\s*/).find(c=>c.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
 const auth=raw.split(/;\s*/).find(c=>c.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
 const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![engagementId,selectionId,procedureId].every(x=>guid.test(x))||
    scheduleId&&!guid.test(scheduleId)||!auth||!csrf)throw new Error('Exact loopback native account selection fixture required');
 const ctx=await browser.newContext({serviceWorkers:'block'}),build=resolve('dist/ui/browser');
 const base='/api/ui/selections/'+selectionId,previewPath=base+'/native-review/preview',postPath=base+'/review';
 const comment='Synthetic independent review of the exact account balance selection';
 let lost=false,verified=false,confirmedState=false,requestId='',requestHash='',sourceDigest='';
 const posts:string[]=[];
 try{
  await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:csrf,url:origin,httpOnly:false}]);
  await ctx.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()),path=u.pathname;
   if(u.origin!==origin)return route.abort();
   if(path.startsWith('/api/')){
    if(req.method()==='POST'){
     expect([previewPath,postPath]).toContain(path);posts.push(path);
     const body=req.postDataJSON();
     expect(body).toMatchObject({decision:'REVIEWED',comment,expectedRevision:'1'});
     const reply=await route.fetch({maxRedirects:0,maxRetries:0});expect(reply.ok()).toBe(true);
     const represented=(await reply.json()).value;
     if(path===previewPath){
      expect(represented).toMatchObject({nativeTbAccountSamplingOnly:true,selectionId,sourceDigest,decision:'REVIEWED',requestId:body.requestId,
       requestHash:expect.stringMatching(/^[0-9a-f]{64}$/),canProceed:true,selectedCount:2,selectedSignedTotal:'0.000000'});
      requestId=body.requestId;requestHash=represented.requestHash;
     }else{
      expect(body).toMatchObject({reviewed:true,requestId,expectedRequestHash:requestHash,reviewBasis:expect.stringMatching(/^[0-9a-f]{64}$/)});
      expect(represented).toMatchObject({selectionId,selectedCount:2,selectedSignedTotal:'0.000000',status:'REVIEWED'});
      expect(lost).toBe(false);lost=true;return route.abort();
     }
     return route.fulfill({response:reply});
    }
    expect(req.method()).toBe('GET');
    if(path===base+'/sample-set'||path.startsWith(base+'/native-review/receipts/')){
     const r=await route.fetch({maxRedirects:0,maxRetries:0});expect(r.ok()).toBe(true);
     const d=await r.json();
     if(path===base+'/sample-set'){
      expect(d).toMatchObject({nativeTbAccountSamplingOnly:true,engagementId,selectionId,procedureId,sourceDigest:expect.stringMatching(/^[0-9a-f]{64}$/),
       selectedCount:2,testedCount:null,cutOffRecordedCount:null,subsequentMatchedCount:null});
      if(scheduleId)expect(d.scheduleId).toBe(scheduleId);
      for(const row of d.items)expect(row).toMatchObject({testResult:null,canReview:false,canReviewTest:false});
      if(!lost){expect(d).toMatchObject({status:'SUBMITTED',canReview:true,selectionReview:null});sourceDigest=d.sourceDigest;}
      else{
       expect(verified).toBe(true);
       expect(d).toMatchObject({status:'REVIEWED',canReview:false,selectionReview:{decision:'REVIEWED',comment,revision:'2'}});
       confirmedState=true;
      }
     }else{
      expect(path).toBe(base+'/native-review/receipts/'+requestId);expect(u.searchParams.get('requestHash')).toBe(requestHash);
      expect(d).toMatchObject({found:true,receipt:{nativeTbAccountSamplingOnly:true,engagementId,selectionId,requestId,requestHash,sourceDigest,
       decision:'REVIEWED',status:'REVIEWED',comment,revision:'2',reviewerUserId:expect.stringMatching(guid)}});
      verified=true;
     }
     return route.fulfill({response:r});
    }
    return route.continue();
   }
   if(!path.startsWith('/ui/'))return route.continue();
   const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
   return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
  });
  const page=await ctx.newPage();await page.goto(origin+'/ui/app/engagements/'+engagementId+'/audit-fieldwork/tb-account-selection/'+selectionId);
  const decision=page.getByLabel('Selection decision');
  await decision.selectOption('CHANGES_REQUIRED');
  await expect(page.getByRole('button',{name:'Preview exact independent selection review'})).toBeDisabled();
  await decision.selectOption('REVIEWED');
  await page.getByLabel('Review comment').fill(comment);
  await page.getByRole('button',{name:'Preview exact independent selection review'}).click();
  await page.getByRole('checkbox',{name:'I reviewed the exact selection, source and decision.'}).check();
  await page.getByRole('button',{name:'Record independent selection decision'}).click();
  await expect.poll(()=>lost).toBe(true);
  await page.getByRole('button',{name:'Check original selection review receipt'}).click();
  await expect(page.getByText('Verified the original independent selection review receipt.',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Recorded independent decision · REVIEWED'})).toBeVisible();
  await expect(page.getByLabel('Selection decision')).toHaveCount(0);
  expect(confirmedState).toBe(true);
  expect(posts).toEqual([previewPath,postPath]);
 }finally{await ctx.close();}
});

import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('deterministic key-item selection uses the exact independently approved TB balances and recovers without resending',async({browser})=>{
 const env=(key:string)=>process.env['NATIVE_TB_SAMPLING_'+key]??'';
 const origin=env('ORIGIN'),id=env('ENGAGEMENT_ID'),scheduleId=env('SCHEDULE_ID'),procedureId=env('PROCEDURE_ID');
 const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 const raw=env('PREPARER_COOKIE'),auth=raw.split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
 const csrf=raw.split(/;\s*/).find(x=>x.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![id,scheduleId,procedureId].every(x=>guid.test(x))||!auth||!csrf)
  throw new Error('Exact synthetic approved schedule and applicable procedure fixture required');
 const ctx=await browser.newContext({serviceWorkers:'block'}),build=resolve('dist/ui/browser');
 const base='/api/ui/engagements/'+id,list=base+'/native-tb-account-schedules',sample=base+'/fieldwork/sampling';
 let lost=false,verified=false,foundSet=false,selectionId='',previewDigest='',reviewBasis='',requestId='';
 const posts:string[]=[];
 try{
  await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:csrf,url:origin,httpOnly:false}]);
  await ctx.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()),path=u.pathname;
   if(u.origin!==origin)return route.abort();
   if(path.startsWith('/api/')){
    if(req.method()==='POST'){
     expect([sample+'/preview',sample]).toContain(path);posts.push(path);
     const body=req.postDataJSON();
     expect(body).toMatchObject({scheduleId,procedureId,method:'KEY_ITEM',keyItemThreshold:'100000.000000',tolerableMisstatement:'1.000000',rationale:'Synthetic account balance key item check'});
     const response=await route.fetch({maxRetries:0,maxRedirects:0});expect(response.ok()).toBe(true);
     const d=(await response.json()).value;
     if(path===sample+'/preview'){
       expect(d).toMatchObject({nativeTbAccountSamplingOnly:true,previewDigest:expect.stringMatching(/^[0-9a-f]{64}$/),
        reviewBasis:expect.stringMatching(/^[0-9a-f]{64}$/),outcome:{
        selectedCount:2,populationCount:2,populationSignedTotal:'0.000000',populationAbsoluteTotal:'200000.000000',selectedAbsoluteTotal:'200000.000000',
        coveragePercent:'100.000000',items:[expect.objectContaining({cumulativeAbsoluteAmount:'100000.000000'}),expect.objectContaining({cumulativeAbsoluteAmount:'200000.000000'})]
       }});
       expect(d.outcome.items.map((x:{signedAmount:string})=>x.signedAmount)).toEqual(['100000.000000','-100000.000000']);
       requestId=body.requestId;previewDigest=d.previewDigest;reviewBasis=d.reviewBasis;
       expect(reviewBasis).not.toBe(previewDigest);
     }else{
       expect(body).toMatchObject({requestId,expectedPreviewDigest:previewDigest,reviewed:true});
       expect(d).toMatchObject({nativeTbAccountSamplingOnly:true,selectionId:expect.stringMatching(guid),selectedCount:2,populationCount:2,previewDigest});
       expect(lost).toBe(false);lost=true;selectionId=d.selectionId;return route.abort();
     }
     return route.fulfill({response});
    }
    expect(req.method()).toBe('GET');
    if(path===list+'/receipts/'+requestId||path==='/api/ui/selections/'+selectionId+'/sample-set'){
     const res=await route.fetch({maxRetries:0,maxRedirects:0});expect(res.ok()).toBe(true);
     const d=await res.json();
     if(path.startsWith(list)){
       expect(u.searchParams.get('requestHash')).toBe(previewDigest);
       expect(d).toMatchObject({found:true,receipt:{selectionId,scheduleId,engagementId:id,requestId,action:'SAMPLE',status:'SUBMITTED',requestHash:previewDigest,reviewBasis}});
       verified=true;
     }else{
       expect(verified).toBe(true);
       expect(d).toMatchObject({nativeTbAccountSamplingOnly:true,selectionId,scheduleId,procedureId,selectedCount:2,selectedSignedTotal:'0.000000',
        testedCount:null,exceptionCount:null,cutOffRecordedCount:null,subsequentMatchedCount:null});
       expect(d.items).toHaveLength(2);foundSet=true;
     }
     return route.fulfill({response:res});
    }
    return route.continue();
   }
   if(!path.startsWith('/ui/'))return route.continue();
   const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
   return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
  });
  const page=await ctx.newPage();await page.goto(origin+'/ui/app/engagements/'+id+'/audit-fieldwork/tb-account-sampling');
  await page.getByLabel('Approved account schedule').selectOption(scheduleId);
  await page.getByLabel('Current applicable procedure').selectOption(procedureId);
  await page.getByLabel('Absolute amount threshold').fill('100000.000000');
  await page.getByLabel('Tolerable misstatement').fill('1.000000');
  await page.getByLabel('Selection rationale').fill('Synthetic account balance key item check');
  await page.getByRole('button',{name:'Preview exact key-item account selection'}).click();
  await expect(page.getByText(/threshold 100000\.000000 · tolerable misstatement 1\.000000/)).toBeVisible();
  await page.getByRole('checkbox',{name:'I reviewed the exact source, rows and action.'}).check();
  await page.getByRole('button',{name:'Record reviewed key-item selection'}).click();
  await expect.poll(()=>lost).toBe(true);
  await page.getByRole('button',{name:'Check original account selection receipt'}).click();
  await expect(page.getByText('Verified the original account selection receipt.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Open retained account selection'}).click();
  const listRegion=page.getByRole('region',{name:'Retained trial balance account selection'});
  await expect(listRegion.getByText(/2 account rows · signed total 0.000000/)).toBeVisible();
  await expect(listRegion).toContainText('tolerable misstatement 1.000000');
  await expect(listRegion.locator('[data-source-row-id]')).toHaveCount(2);
  expect(foundSet).toBe(true);expect(posts).toEqual([sample+'/preview',sample]);
 }finally{await ctx.close();}
});

import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('narrow account-balance limitation records and independently reviews genuine observations with actor-only recovery',async({browser})=>{
 const env=(k:string)=>process.env['NATIVE_TB_ITEM_LIMITATION_'+k]??'';
 const origin=env('ORIGIN'),engagement=env('ENGAGEMENT_ID'),selection=env('SELECTION_ID'),item=env('ITEM_ID');
 const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![engagement,selection,item].every(x=>guid.test(x)))
  throw new Error('Exact local synthetic reviewed account balance selection and item required');
 const maker=await browser.newContext({serviceWorkers:'block'}),reviewer=await browser.newContext({serviceWorkers:'block'});
 const build=resolve('dist/ui/browser'),itemPath='/api/ui/selection-items/'+item,sample='/api/ui/selections/'+selection+'/sample-set';
 const work='Read the exact synthetic trial balance account row and assessed the available detail';
 const follow='The account balance alone cannot support a transaction test; obtain underlying detail for follow-up';
 const reviewComment='Independent synthetic review of the documented account-balance limitation';
 let lost=false,recovered=false,testId='',sourceRowId='',sourceDigest='',signedAmount='',reviewed=false;
 const posts:string[]=[];
 try{
  for(const [ctx,cookieKey] of [[maker,'PREPARER_COOKIE'],[reviewer,'REVIEWER_COOKIE']] as const){
   const raw=env(cookieKey),pick=(n:string)=>raw.split(/;\s*/).find(x=>x.startsWith(n+'='))?.slice(n.length+1);
   const auth=pick('auditsphere_session'),csrf=pick('XSRF-TOKEN');
   if(!auth||!csrf)throw new Error('Independent synthetic current staff cookie pairs are required');
   await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:csrf,url:origin,httpOnly:false}]);
   await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname;
    if(u.origin!==origin)return route.abort();
    if(p.startsWith('/api/')){
     const testPath='/api/ui/item-tests/'+testId;
     if(req.method()==='POST'){
      expect(ctx===maker?[itemPath+'/native-test/preview',itemPath+'/tests']:[testPath+'/native-review/preview',testPath+'/review']).toContain(p);
      posts.push(p);const input=req.postDataJSON();
      if(ctx===maker)expect(input).toMatchObject({expectedRevision:'0',workPerformed:work,followUp:follow,result:'LIMITATION',
        evidenceReferences:[],exceptionAmount:null,contradictoryEvidence:null});
      else expect(input).toMatchObject({expectedRevision:'1',decision:'REVIEWED',comment:reviewComment});
      const res=await route.fetch({maxRetries:0,maxRedirects:0});expect(res.ok()).toBe(true);const v=(await res.json()).value;
      if(p.endsWith('/preview')){
       expect(v).toMatchObject({nativeTbItemLimitationOnly:true,engagementId:engagement,selectionId:selection,selectionItemId:item,
         sourceRowId,signedAmount,sourceDigest,action:ctx===maker?'RECORD':'REVIEW',canProceed:true});
      }else{
       expect(input).toMatchObject({reviewed:true,expectedRequestHash:expect.stringMatching(/^[0-9a-f]{64}$/),reviewBasis:expect.stringMatching(/^[0-9a-f]{64}$/)});
       if(ctx===maker){
        expect(lost).toBe(false);expect(v).toMatchObject({auditItemTestId:expect.stringMatching(guid),revision:'1',result:'LIMITATION'});
        lost=true;testId=v.auditItemTestId;return route.abort();
       }else{expect(v).toBe(true);reviewed=true;}
      }
      return route.fulfill({response:res});
     }
     expect(req.method()).toBe('GET');
     if(p===sample){
      const res=await route.fetch({maxRetries:0,maxRedirects:0});expect(res.ok()).toBe(true);const w=await res.json();
      expect(w).toMatchObject({nativeTbAccountSamplingOnly:true,engagementId:engagement,selectionId:selection,status:'REVIEWED',testedCount:null,exceptionCount:null});
      const row=(w.items as Array<{selectionItemId:string;sourceRowId:string;signedAmount:string}>).find(r=>r.selectionItemId===item);
      expect(row).toMatchObject({nativeTbItemLimitationOnly:true,canReviewTest:false});
      sourceRowId=row!.sourceRowId;signedAmount=row!.signedAmount;sourceDigest=w.sourceDigest;
      if(ctx===reviewer)expect(row).toMatchObject({limitation:{testId,revision:'1',status:reviewed?'REVIEWED':'RECORDED'},canReviewLimitation:!reviewed});
      return route.fulfill({response:res});
     }
     if(p.startsWith(itemPath+'/native-test/receipts/')||p.startsWith(testPath+'/native-review/receipts/')){
       const res=await route.fetch({maxRetries:0,maxRedirects:0});expect(res.ok()).toBe(true);
       expect(await res.json()).toMatchObject({found:true,receipt:{nativeTbItemLimitationOnly:true,testId,selectionItemId:item,
        action:ctx===maker?'RECORD':'REVIEW',status:ctx===maker?'RECORDED':'REVIEWED',sourceRowId,signedAmount,sourceDigest}});
       if(ctx===maker)recovered=true;
       return route.fulfill({response:res});
     }
     return route.continue();
    }
    if(!p.startsWith('/ui/'))return route.continue();
    const f=resolve(build,req.isNavigationRequest()?'index.html':p.slice(4));
    return f.startsWith(build+sep)?route.fulfill({path:f}):route.abort();
   });
  }
  const path=origin+'/ui/app/engagements/'+engagement+'/audit-fieldwork/tb-account-selection/'+selection;
  const prep=await maker.newPage();await prep.goto(path);
  await prep.locator('[data-selection-item-id="'+item+'"]').getByRole('button',{name:'Open account-balance limitation'}).click();
  await prep.getByLabel('Work actually performed').fill(work);
  await prep.getByLabel('Limitation and follow-up').fill(follow);
  await prep.getByRole('button',{name:'Preview exact account limitation'}).click();
  await prep.getByRole('checkbox',{name:'I reviewed this exact row and limitation action.'}).check();
  await prep.getByRole('button',{name:'Record reviewed account limitation'}).click();
  await expect.poll(()=>lost).toBe(true);
  await prep.getByRole('button',{name:'Check original limitation receipt'}).click();
  await expect(prep.getByText('Verified the original account limitation receipt.',{exact:true})).toBeVisible();
  expect(recovered).toBe(true);

  const rev=await reviewer.newPage();await rev.goto(path);
  await rev.locator('[data-selection-item-id="'+item+'"]').getByRole('button',{name:'Open account-balance limitation'}).click();
  await rev.getByLabel('Limitation review decision').selectOption('REVIEWED');
  await rev.getByLabel('Limitation review comment').fill(reviewComment);
  await rev.getByRole('button',{name:'Preview exact limitation review'}).click();
  await rev.getByRole('checkbox',{name:'I reviewed this exact row and limitation action.'}).check();
  await rev.getByRole('button',{name:'Record independent limitation review'}).click();
  await expect(rev.getByText('Verified the original independent limitation review receipt.',{exact:true})).toBeVisible();
  await expect(rev.getByText('Independent limitation decision: REVIEWED',{exact:true})).toBeVisible();
  await expect(rev.getByLabel('Limitation review decision')).toHaveCount(0);
  expect(posts).toEqual([itemPath+'/native-test/preview',itemPath+'/tests','/api/ui/item-tests/'+testId+'/native-review/preview','/api/ui/item-tests/'+testId+'/review']);
 }finally{await Promise.all([maker.close(),reviewer.close()]);}
});

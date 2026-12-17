import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('genuine uncorrected declaration, independent evaluation and reviewed full-population aggregate',async({browser})=>{
 const env=(k:string)=>process.env['NATIVE_UNCORRECTED_DIFFERENCES_'+k]??'';
 const origin=env('ORIGIN'),id=env('ENGAGEMENT_ID'),currency=env('CURRENCY')||'QAR',guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!guid.test(id)||!/^[A-Z]{3}$/.test(currency))throw new Error('Synthetic loopback scope required');
 const preparer=await browser.newContext({serviceWorkers:'block'}),reviewer=await browser.newContext({serviceWorkers:'block'}),partner=await browser.newContext({serviceWorkers:'block'});
 const build=resolve('dist/ui/browser'),base='/api/ui/engagements/'+id+'/native-audit-differences',
  agg=base+'/aggregate',postAgg='/api/ui/engagements/'+id+'/fieldwork/aggregate',originalList='/api/ui/accounting/differences';
 const description='Browser synthetic uncorrected signed difference',amount='-2.500001';
 let differenceId='',assessmentId='',populationHash='',lost=false,verified=false,legacy=false;
 let exactRatification='',evaluationId='',evaluationHash='';
 const posts:string[]=[];
 try{
  for(const [ctx,name] of [[preparer,'PREPARER_COOKIE'],[reviewer,'REVIEWER_COOKIE'],[partner,'PARTNER_COOKIE']] as const){
   const cookie=env(name),pick=(key:string)=>cookie.split(/;\s*/).find(x=>x.startsWith(key+'='))?.slice(key.length+1);
   const auth=pick('auditsphere_session'),csrf=pick('XSRF-TOKEN');
   if(!auth||!csrf)throw new Error('Exact synthetic authorized staff cookies needed');
   await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:csrf,url:origin,httpOnly:false}]);
   await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),path=u.pathname;
    if(u.origin!==origin)return route.abort();
    if(path.startsWith('/api/')){
     if(req.method()==='POST'){
      const postedReview='/api/ui/area-assessments/'+assessmentId+'/review',reviewPreview=agg+'/'+assessmentId+'/review/preview';
      expect(ctx===preparer?[base+'/preview',base+'/actions',agg+'/preview',postAgg]:ctx===reviewer?
       [base+'/preview',base+'/actions',reviewPreview,postedReview]:[]).toContain(path);
      const body=req.postDataJSON();
      posts.push(path);
      const response=await route.fetch({maxRedirects:0,maxRetries:0});
      expect(response.ok()).toBe(true);
      const sent=(await response.json()).value;
      if(path===base+'/actions'&&body.action==='DECLARE'){
       expect(ctx).toBe(preparer);
       expect(body).toMatchObject({reviewed:true,fields:{amount,currency,description}});
       expect(sent).toMatchObject({engagementId:id,status:'RECORDED',revision:'1',differenceId:expect.stringMatching(guid)});
       differenceId=sent.differenceId;
      }
      if(path===base+'/actions'&&body.action==='EVALUATE'){
       expect(ctx).toBe(reviewer);expect(body).toMatchObject({reviewed:true,expectedRevision:'1',fields:{differenceId}});
       expect(sent).toMatchObject({differenceId,status:'EVALUATED',revision:'2'});
       expect(lost).toBe(false);evaluationId=body.requestId;evaluationHash=body.expectedRequestHash;lost=true;return route.abort();
      }
      if(path===agg+'/preview'){
       expect(sent.basis).toMatchObject({currency,ratificationId:exactRatification,rowCount:expect.any(Number),grossUncorrected:expect.any(String),
        netUncorrected:expect.any(String),populationHash:expect.stringMatching(/^[0-9a-f]{64}$/)});
       expect(sent.basis.rowCount).toBeGreaterThan(0);populationHash=sent.basis.populationHash;
      }
      if(path===postAgg){
       expect(body).toMatchObject({reviewed:true,expectedRevision:'0',conclusion:'Synthetic full aggregate professional conclusion'});
       expect(sent).toMatchObject({auditAreaAssessmentId:expect.stringMatching(guid),status:'SUBMITTED'});
       assessmentId=sent.auditAreaAssessmentId;
      }
      if(assessmentId&&path===reviewPreview)expect(sent.basis.populationHash).toBe(populationHash);
      if(assessmentId&&path===postedReview){expect(body).toMatchObject({reviewed:true,expectedRevision:'1'});expect(sent).toBe(true);}
      return route.fulfill({response});
     }
     expect(req.method()).toBe('GET');
     if(path===base||path===originalList||path.startsWith(base+'/receipts/')||path.startsWith(agg+'/receipts/')){
      const response=await route.fetch({maxRedirects:0,maxRetries:0});
      expect(response.ok()).toBe(true);
      const d=await response.json();
      if(path===base&&ctx===partner){
       expect(d).toMatchObject({nativeUncorrectedOnly:true,engagementId:id,currency,planning:{ratificationId:expect.stringMatching(guid),canRatify:false}});
       exactRatification=d.planning.ratificationId;
      }else if(path.startsWith(base+'/receipts/')&&ctx===reviewer&&lost){
       expect(path.endsWith('/'+evaluationId)).toBe(true);expect(u.searchParams.get('requestHash')).toBe(evaluationHash);
       expect(d).toMatchObject({found:true,receipt:{requestId:evaluationId,requestHash:evaluationHash,differenceId,status:'EVALUATED',action:'EVALUATE',revision:'2'}});
       verified=true;
      }else if(path===originalList){
       expect(d).toEqual(expect.arrayContaining([expect.objectContaining({id:differenceId,nativeUncorrectedOnly:true,amount,currency})]));
       legacy=true;
      }
      return route.fulfill({response});
     }
     return route.continue();
    }
    if(!path.startsWith('/ui/'))return route.continue();
    const f=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
    return f.startsWith(build+sep)?route.fulfill({path:f}):route.abort();
   });
  }
  const web=origin+'/ui/app/engagements/'+id+'/audit-fieldwork/uncorrected-differences';
  const partnerPage=await partner.newPage();await partnerPage.goto(web);
  await expect(partnerPage.getByText('Partner ratification was recorded. Its current authority is checked again for aggregate review.',{exact:true})).toBeVisible();
  expect(exactRatification).toMatch(guid);

  const p=await preparer.newPage();await p.goto(web);
  await p.getByLabel('Recorded area code').fill('CASH_AND_BANK');
  await p.getByLabel('Recorded difference type').fill('FACTUAL');
  await p.getByLabel('Difference description').fill(description);
  await p.getByLabel('Signed difference amount').fill(amount);
  await p.getByRole('button',{name:'Preview exact declaration'}).click();
  await p.getByRole('checkbox',{name:'I reviewed this exact record and action.'}).check();
  await p.getByRole('button',{name:'Record reviewed declaration'}).click();
  await expect(p.getByText('Verified the original reviewed declaration receipt.',{exact:true})).toBeVisible();

  const r=await reviewer.newPage();await r.goto(web);
  const diff=r.locator('[data-difference-id="'+differenceId+'"]');
  await diff.getByRole('button',{name:'Prepare an independent evaluation'}).click();
  await diff.getByLabel('Evaluation rationale').fill('Independent synthetic evaluation retained without journal posting');
  await diff.getByRole('button',{name:'Preview independent evaluation'}).click();
  await r.getByRole('checkbox',{name:'I reviewed this exact record and action.'}).check();
  await r.getByRole('button',{name:'Record independent evaluation'}).click();
  await expect.poll(()=>lost).toBe(true);
  await r.getByRole('button',{name:'Check original difference receipt'}).click();
  await expect(r.getByText('Verified the original independent evaluation receipt.',{exact:true})).toBeVisible();
  expect(verified).toBe(true);

  const listing=await reviewer.newPage();await listing.goto(origin+'/ui/app/accounting/differences');
  await expect.poll(()=>legacy).toBe(true);
  await expect(listing.getByText(/This may show only supported declared uncorrected records/)).toBeVisible();

  if(env('AGGREGATE')!=='0'){
   await p.getByRole('button',{name:'Refresh recorded differences'}).click();
   await p.getByRole('button',{name:'Open aggregate assessments'}).click();
   const aggregate=p.getByRole('region',{name:'Aggregate uncorrected differences'});
   await aggregate.getByLabel('Aggregate conclusion').fill('Synthetic full aggregate professional conclusion');
   await aggregate.getByRole('button',{name:'Preview full uncorrected aggregate'}).click();
   await aggregate.getByRole('checkbox',{name:'I reviewed this exact population and conclusion.'}).check();
   await aggregate.getByRole('button',{name:'Record reviewed aggregate'}).click();
   await expect(aggregate.getByText('Verified the original aggregate assessment receipt.',{exact:true})).toBeVisible();
   await r.getByRole('button',{name:'Open aggregate assessments'}).click();
   const a=r.locator('[data-assessment-id="'+assessmentId+'"]');
   await a.getByRole('button',{name:'Preview independent aggregate review'}).click();
   const region=r.getByRole('region',{name:'Aggregate uncorrected differences'});
   await region.getByRole('checkbox',{name:'I reviewed this exact population and conclusion.'}).check();
   await region.getByRole('button',{name:'Record independent aggregate review'}).click();
   await expect(region.getByText('Verified the original aggregate review receipt.',{exact:true})).toBeVisible();
   await expect(a.getByRole('heading',{name:'REVIEWED · revision 2',exact:true})).toBeVisible();
  }
  expect(posts.filter(x=>x===base+'/actions')).toHaveLength(2);
  expect(posts.length).toBe(env('AGGREGATE')==='0'?4:8);
 }finally{await Promise.all([preparer.close(),reviewer.close(),partner.close()]);}
});

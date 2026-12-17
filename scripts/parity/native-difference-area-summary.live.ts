import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('exact audit-differences area reads a genuinely reviewed summary without implying audit readiness',async({browser})=>{
 const env=(key:string)=>process.env['NATIVE_DIFFERENCE_AREA_SUMMARY_'+key]??'';
 const origin=env('ORIGIN'),id=env('ENGAGEMENT_ID'),assessment=env('ASSESSMENT_ID'),difference=env('DIFFERENCE_ID');
 const cookie=env('REVIEWER_COOKIE').split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![id,assessment,difference].every(x=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x))||!cookie)
  throw new Error('Exact synthetic loopback reviewed aggregate and evaluated difference are required.');
 const ctx=await browser.newContext({serviceWorkers:'block'}),build=resolve('dist/ui/browser');
 const base='/api/ui/engagements/'+id,area=base+'/fieldwork/areas/AUDIT_DIFFERENCES/summary';
 const nativeReads:string[]=[];
 try{
  await ctx.addCookies([{name:'auditsphere_session',value:cookie,url:origin,httpOnly:true}]);
  await ctx.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin!==origin)return route.abort();
   if(u.pathname.startsWith('/api/')){
    expect(req.method()).toBe('GET');
    // The shell initializes WorkspaceContext with a read of this exact engagement.
    if(u.pathname===base){expect(u.search).toBe('?holdPage=0&holdPageSize=10');return route.continue();}
    if(u.pathname.startsWith(base)){
     expect([base+'/native-audit-differences',base+'/native-audit-differences/aggregate',area]).toContain(u.pathname);
     expect(u.search).toBe('');
     nativeReads.push(u.pathname);
     const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
     const d=await r.json();
     if(u.pathname===area){
      expect(d).toMatchObject({nativeAuditDifferencesAreaOnly:true,engagementId:id,areaCode:'AUDIT_DIFFERENCES',sectionNumber:19,
       procedureCount:null,procedures:null,scheduleCount:null,selectionCount:null,confirmationCount:null,workpapersReviewed:null,hasBlockingEvidence:null,
       assessments:[expect.objectContaining({assessmentId:assessment,status:'REVIEWED',revision:'2'})]});
      expect(d.differences).toHaveLength(3);
      expect(d.differences).toEqual(expect.arrayContaining([expect.objectContaining({differenceId:difference,status:'EVALUATED',amount:expect.stringMatching(/^-?\d+\.\d{6}$/)})]));
     }
     return route.fulfill({response:r});
    }
    return route.continue();
   }
   if(!u.pathname.startsWith('/ui/'))return route.continue();
   const f=resolve(build,req.isNavigationRequest()?'index.html':u.pathname.slice(4));
   return f.startsWith(build+sep)?route.fulfill({path:f}):route.abort();
  });
  const page=await ctx.newPage();await page.goto(origin+'/ui/app/engagements/'+id+'/audit-fieldwork/uncorrected-differences');
  await page.getByRole('button',{name:'Open aggregate assessments'}).click();
  const aggregate=page.getByRole('region',{name:'Aggregate uncorrected differences'});
  const open=aggregate.getByRole('button',{name:'View reviewed audit differences area'});
  await expect(open).toBeVisible();
  expect(nativeReads).toEqual([base+'/native-audit-differences',base+'/native-audit-differences/aggregate']);
  await open.click();
  const summary=page.getByRole('region',{name:'Audit differences area summary'});
  await expect(summary.locator('[data-area-assessment-id="'+assessment+'"]')).toBeVisible();
  await expect(summary.locator('[data-area-difference-id="'+difference+'"]')).toBeVisible();
  await expect(summary.getByText(/blocking evidence were not assessed in this view/)).toBeVisible();
  await expect(summary.getByRole('button',{name:/record|review approval|post|correct/i})).toHaveCount(0);
  expect(nativeReads).toEqual([base+'/native-audit-differences',base+'/native-audit-differences/aggregate',area]);
 }finally{await ctx.close();}
});

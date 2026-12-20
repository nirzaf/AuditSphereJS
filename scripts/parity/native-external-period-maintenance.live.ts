import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('scoped external reporting period overview with explicitly selected partial readiness and blocked roll-forward state',async({browser})=>{
 const env=(key:string)=>process.env['NATIVE_EXTERNAL_PERIOD_MAINTENANCE_'+key]??'';
 const origin=env('ORIGIN'),clientId=env('CLIENT_ID'),periodId=env('PERIOD_ID'),periodCode=env('PERIOD_CODE');
 const expectedPackageId=env('PACKAGE_ID');
 const packageCount=env('PACKAGE_COUNT')?Number(env('PACKAGE_COUNT')):1;
 const cookie=env('STAFF_COOKIE').split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![clientId,periodId].every(x=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x))||
    !periodCode||!cookie||!Number.isSafeInteger(packageCount)||packageCount<1)throw new Error('Exact loopback approved external period fixture required.');
 const ctx=await browser.newContext({serviceWorkers:'block'}),build=resolve('dist/ui/browser');
 const overview='/api/ui/accounting/external-period-maintenance',readiness='/api/ui/accounting/clients/'+clientId+'/periods/'+periodId+'/readiness';
 const state=overview+'/clients/'+clientId+'/state';
 const requests:string[]=[];
 let packageId='',packageHash='';
 let revision='';
 try{
   await ctx.addCookies([{name:'auditsphere_session',value:cookie,url:origin,httpOnly:true}]);
   await ctx.route('**/*',async route=>{
     const req=route.request(),u=new URL(req.url());
     if(u.origin!==origin)return route.abort();
     if(u.pathname.startsWith('/api/')){
       expect(req.method()).toBe('GET');
       if(u.pathname.startsWith(overview)||u.pathname.endsWith('/readiness')){
         expect([overview,readiness,state]).toContain(u.pathname);
         if(u.pathname===state)expect(Object.fromEntries(u.searchParams)).toEqual({action:'ROLL_FORWARD',periodId});
         else expect(u.search).toBe('');
         requests.push(u.pathname);
         const r=await route.fetch({maxRetries:0,maxRedirects:0});
         expect(r.ok()).toBe(true);
         const data=await r.json();
         if(u.pathname===overview){
           expect(data).toMatchObject({nativeExternalPeriodMaintenanceReadOnly:true,restatementsAvailable:false,restatements:null});
           const row=(data.periods as Array<{id:string;revision:string}>).find(x=>x.id===periodId);
           expect(row).toMatchObject({id:periodId,clientId,periodCode,status:'DRAFT',revision:expect.stringMatching(/^[1-9]\d*$/)});
           revision=row!.revision;
         }else if(u.pathname===readiness){
           expect(data).toMatchObject({nativeExternalPeriodMaintenanceReadOnly:true,readinessAssessmentAvailable:false,
             periodId,clientId,periodCode,periodStatus:'DRAFT',revision,packageCount,canClose:false,canDecideClose:false,canReopen:false});
         }else{
           expect(data).toMatchObject({nativeExternalPeriodMaintenanceReadOnly:true,readinessAssessmentAvailable:false,clientId,periodId,
             action:'ROLL_FORWARD',restatementId:null,periodStatus:'DRAFT',revision,canProceed:false,blockers:['A closed reporting period is required.'],
             reviewBasis:expect.stringMatching(/^[a-f0-9]{64}$/)});
           const p=data.packages.find((pkg:{id:string})=>!expectedPackageId||pkg.id===expectedPackageId);
           expect(p).toMatchObject({id:expect.stringMatching(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
             currency:expect.stringMatching(/^[A-Z]{3}$/),calculationHash:expect.stringMatching(/^[a-f0-9]{64}$/)});
           packageId=p.id;packageHash=p.calculationHash;
         }
         return route.fulfill({response:r});
       }
       return route.continue();
     }
     if(!u.pathname.startsWith('/ui/'))return route.continue();
     const file=resolve(build,req.isNavigationRequest()?'index.html':u.pathname.slice(4));
     return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
   });
   const page=await ctx.newPage();await page.goto(origin+'/ui/app/accounting/external-periods');
   const index=page.getByRole('region',{name:'Authorized external reporting periods'});
   const selected=index.locator('[data-period-id="'+periodId+'"][data-client-id="'+clientId+'"]');
   await expect(selected.getByRole('heading',{level:3})).toContainText(periodCode);
   expect(requests).toEqual([overview]);
   await selected.getByRole('button',{name:'View recorded readiness for '+periodCode}).click();
   const section=page.getByRole('region',{name:'Recorded partial period readiness'});
   await expect(section.getByText(packageCount+' recorded '+(packageCount===1?'package':'packages')+' · revision '+revision,{exact:true})).toBeVisible();
   await expect(section.getByText(/This is not a close-readiness determination/)).toBeVisible();
   await expect(section.getByText('A visible period-end reconciliation for this reporting period has not been approved.',{exact:true})).toBeVisible();
   await expect(page.getByRole('button',{name:/^Close period$|^Reopen period$|roll forward|restate/i})).toHaveCount(0);
   expect(requests).toEqual([overview,readiness]);
   await section.getByRole('button',{name:'Inspect roll-forward blocker'}).click();
   const blocked=page.getByRole('region',{name:'Blocked roll-forward state'});
   await expect(blocked.getByText('A closed reporting period is required.',{exact:true})).toBeVisible();
   await expect(blocked.getByText(packageId,{exact:true})).toBeVisible();
   await expect(blocked.getByText(packageHash,{exact:true})).toBeVisible();
   await expect(blocked.getByRole('button')).toHaveCount(0);
   expect(requests).toEqual([overview,readiness,state]);
 }finally{await ctx.close();}
});

import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('review one current signed supplemental workpaper point, then clear and explicitly reopen without implying audit approval',async({browser})=>{
  const env=(key:string)=>process.env['NATIVE_SUPPLEMENTAL_REVIEW_POINT_'+key]??'';
  const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),workpaperId=env('WORKPAPER_ID');
  const session=env('REVIEWER_COOKIE').split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
  const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!guid.test(engagementId)||!guid.test(workpaperId)||!session)
    throw new Error('A real synthetic independently approved workpaper and authorized staff session are required.');
  const base='/api/ui/audit/native-supplemental-workpapers/'+workpaperId+'/review-points';
  const pagePath='/ui/app/engagements/'+engagementId+'/fieldwork/supplemental-workpapers/'+workpaperId+'/review-points';
  const build=resolve('dist/ui/browser'),context=await browser.newContext({serviceWorkers:'block'});
  let key='',createHash='',clearHash='',openHash='',lostCreation=false,recoveredCreation=false,witnessState=false,verifiedDirect=false;
  const mutations:string[]=[];
  try{
    await context.addCookies([{name:'auditsphere_session',value:session,url:origin,httpOnly:true,sameSite:'Lax'}]);
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname,review='/api/ui/reviews/'+key;
      if(url.origin!==origin)return route.abort();
      if(path.startsWith('/api/')){
        if(req.method()==='POST'){
          mutations.push(path);
          const allowed=[base+'/preview',base,review+'/commands/preview',review+'/commands/actions',review+'/disposition'];
          if(!allowed.includes(path))return route.abort();
          const response=await route.fetch({maxRedirects:0,maxRetries:0});
          expect(response.ok()).toBe(true);
          const body=await response.json();
          if(path===base+'/preview'){
            expect(body.value).toMatchObject({workpaperId,engagementId,targetRevision:'1',canProceed:true,fields:{significant:true}});
            createHash=body.value.requestHash;
          }else if(path===base){
            expect(req.postDataJSON()).toMatchObject({reviewed:true,expectedRequestHash:createHash});
            expect(body.value).toMatchObject({requestHash:createHash,reviewPoint:{targetId:workpaperId,engagementId,targetRevision:'1',dispositionRevision:'1'}});
            key=body.value.reviewPoint.reviewPointId;
            expect(guid.test(key)).toBe(true);lostCreation=true;return route.abort();
          }else if(path===review+'/commands/preview'){
            expect(witnessState).toBe(true);
            expect(body.value.before).toMatchObject({targetId:workpaperId,reviewPointId:key});
            if(body.value.canonicalInput.action==='CLEAR')clearHash=body.value.requestHash;
            else if(body.value.canonicalInput.action==='REOPEN')openHash=body.value.requestHash;
            else throw new Error('Unexpected real source disposition proposal');
          }else if(path===review+'/commands/actions'){
            expect(req.postDataJSON()).toMatchObject({reviewed:true,expectedRequestHash:clearHash,fields:{action:'CLEAR'}});
            expect(body.value).toMatchObject({requestHash:clearHash,dispositionEvent:{after:{cleared:true,dispositionRevision:'2'}}});
          }else{
            expect(req.postDataJSON()).toMatchObject({reviewed:true,expectedRequestHash:openHash,cleared:false});
            expect(body).toMatchObject({value:true});
          }
          return route.fulfill({response});
        }
        if(req.method()!=='GET') return route.abort();
        if(path===base||path.startsWith(base+'/receipts/')||key&&(path===review||path===review+'/commands/state'||path.startsWith(review+'/commands/receipts/'))){
          const response=await route.fetch({maxRedirects:0,maxRetries:0});
          expect(response.ok()).toBe(true);
          const body=await response.json();
          if(path===base)expect(body).toMatchObject({nativeSupplementalReviewPointsOnly:true,workpaperId,engagementId,targetRevision:'1'});
          else if(path.startsWith(base+'/receipts/')){
            expect(body).toMatchObject({found:true,receipt:{requestHash:createHash,reviewPoint:{reviewPointId:key}}});recoveredCreation=true;
          }else if(path===review+'/commands/state'){
            expect(body).toMatchObject({nativeSupplementalReviewPointsOnly:true,reviewPoint:{reviewPointId:key,targetId:workpaperId}});witnessState=true;
          }else if(path.startsWith(review+'/commands/receipts/')){
            expect(body).toMatchObject({found:true,receipt:{requestHash:openHash,dispositionEvent:{after:{cleared:false,dispositionRevision:'3'}}}});verifiedDirect=true;
          }else expect(body).toMatchObject({nativeSupplementalReviewPointsOnly:true,id:key,targetKind:'workpaper',targetId:workpaperId});
          return route.fulfill({response});
        }
        return route.continue();
      }
      if(!path.startsWith('/ui/'))return route.continue();
      const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
      return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
    });
    const page=await context.newPage();
    await page.goto(origin+pagePath);
    await page.getByRole('textbox',{name:'Review point comment'}).fill('Synthetic Chromium administrative review point on the retained signed supplemental workpaper.');
    await page.getByRole('checkbox',{name:'Mark this administrative point significant'}).check();
    await page.getByRole('button',{name:'Preview new review point'}).click();
    await page.getByRole('checkbox',{name:'I reviewed this exact workpaper, revision and administrative comment.'}).check();
    await page.getByRole('button',{name:'Raise reviewed point'}).click();
    await expect.poll(()=>lostCreation).toBe(true);
    await page.getByRole('button',{name:'Look up exact creation receipt'}).click();
    await expect(page.getByText(/Verified retained administrative review point/)).toBeVisible();
    expect(recoveredCreation).toBe(true);
    await page.locator('a[href$="/review-points/'+key+'"]').click();
    await page.getByRole('button',{name:'Preview clearing administrative point'}).click();
    await page.getByRole('checkbox',{name:'I reviewed this exact review point, immutable target and disposition change.'}).check();
    await page.getByRole('button',{name:'Confirm reviewed disposition'}).click();
    await expect(page.getByRole('heading',{name:'Verified recorded disposition'})).toBeVisible();
    await page.getByRole('combobox',{name:'Reviewed submission route'}).selectOption('DIRECT');
    await page.getByRole('button',{name:'Preview reopening administrative point'}).click();
    await page.getByRole('checkbox',{name:'I reviewed this exact review point, immutable target and disposition change.'}).check();
    await page.getByRole('button',{name:'Confirm reviewed disposition'}).click();
    await expect.poll(()=>verifiedDirect).toBe(true);
    await expect(page.getByText('Open, marked significant · disposition revision 3',{exact:true})).toBeVisible();
    await expect(page.getByText('Significant point completion blocker',{exact:true})).toHaveCount(0);
    const review='/api/ui/reviews/'+key;
    expect(mutations).toEqual([base+'/preview',base,review+'/commands/preview',review+'/commands/actions',review+'/commands/preview',review+'/disposition']);
  }finally{await context.close();}
});

import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

test('exact scoped synthetic PDF upload, independent byte review and manual attestation',async({browser})=>{
 test.setTimeout(90_000);
 const env=(key:string)=>process.env['NATIVE_REPRESENTATION_SCAN_'+key]??'';
 const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),deliverableId=env('DELIVERABLE_ID'),reviewId=env('REVIEW_ID'),
   signatory=env('SIGNATORY'),pdf=Buffer.from(env('PDF_BASE64'),'base64'),
   digest=createHash('sha256').update(pdf).digest('hex');
 const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![engagementId,deliverableId,reviewId].every(s=>id.test(s))||
    !signatory||!pdf.length||pdf.length>10*1024*1024||pdf.toString('ascii',0,5)!=='%PDF-')
  throw new Error('Exact local synthetic scan fixtures are required.');
 const maker=await browser.newContext({serviceWorkers:'block'}),partner=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
 const dist=resolve('dist/ui/browser'),portal='/api/ui/portal/native-representations',
   upload='/api/ui/portal/documents/'+deliverableId+'/signed-representation',
   staff='/api/ui/deliverables/'+deliverableId+'/native-representation-scan',
   clientState=portal+'/'+deliverableId+'/native-scan';
 const reason='Compared the exact retained synthetic PDF to the reviewed draft; no identity or digital signature validation.';
 let scanId='',verificationId='',unsigned='',lost=false,verified=false,explicit=false;
 const writes:string[]=[];
 try{
  for(const [ctx,role] of [[maker,'CLIENT'],[partner,'PARTNER']] as const){
   const auth=role==='CLIENT'?'auditsphere_portal_session':'auditsphere_session',
    csrf=role==='CLIENT'?'auditsphere_portal_csrf':'XSRF-TOKEN',cookie=env(role+'_COOKIE');
   const take=(n:string)=>cookie.split(/;\s*/).find(c=>c.startsWith(n+'='))?.slice(n.length+1),a=take(auth),c=take(csrf);
   if(!a||!c)throw new Error('Actual synthetic signed-in cookie pair is required.');
   await ctx.addCookies([{name:auth,value:a,url:origin,httpOnly:true},{name:csrf,value:c,url:origin,httpOnly:false}]);
   await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname;
    if(u.origin!==origin)return route.abort();
    if(p.startsWith('/api/')){
     const raw='/api/representation-scans/'+scanId+'/download',verify='/api/ui/representation-scans/'+scanId+'/verify';
     if(req.method()==='POST'){
      expect(role==='CLIENT'?p===upload:p===verify).toBe(true);
      writes.push(p);
      if(role==='CLIENT'){
       expect(req.headers()['content-type']).toMatch(/^multipart\/form-data; boundary=/);
       const body=req.postDataBuffer();
       expect(body?.includes(pdf)).toBe(true);expect(body?.includes(unsigned)).toBe(true);expect(body?.includes(signatory)).toBe(true);
      }else expect(req.postDataJSON()).toMatchObject({expectedSha256:digest,reason,reviewed:true});
      const r=await route.fetch({maxRedirects:0,maxRetries:0});expect(r.ok()).toBe(true);
      const {value}=await r.json();expect(value).toMatch(id);
      if(role==='CLIENT')scanId=value;
      else{verificationId=value;expect(lost).toBe(false);lost=true;return route.abort();}
      return route.fulfill({response:r});
     }
     expect(req.method()).toBe('GET');
     if(role!=='CLIENT'&&p==='/api/ui/engagements/'+engagementId){
      expect(Array.from(u.searchParams.entries())).toEqual([['holdPage','0'],['holdPageSize','10']]);
      return route.continue();
     }
     if(role!=='CLIENT'&&p==='/api/ui/portfolio/context-choices'){
      expect(Array.from(u.searchParams.entries())).toEqual([['clientId',env('CLIENT_ID')],['pageSize','100']]);
      return route.continue();
     }
     if(p==='/api/ui/workspace-availability')return route.continue();
     expect(role==='CLIENT'?[portal,clientState,'/api/ui/portal/session']:[staff,raw,'/api/ui/session']).toContain(p);
     const r=await route.fetch({maxRedirects:0,maxRetries:0});expect(r.ok()).toBe(true);
     if(p===raw){
       expect(r.headers()).toMatchObject({'content-type':'application/pdf','content-length':String(pdf.length),'x-content-sha256':digest});
       expect(await r.body()).toEqual(pdf);
     }else if(p===portal){
       const j=await r.json(),d=j.documents.find((x:{reviewId:string})=>x.reviewId===reviewId);
       expect(d).toMatchObject({deliverableId,acknowledgedAt:expect.any(String),artifactSha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
       unsigned=d.artifactSha256;expect(unsigned).not.toBe(digest);
     }else if(p===clientState){
       expect(explicit).toBe(true);expect(await r.json()).toMatchObject({deliverableId,reviewId,letterSha256:unsigned,syntheticOnly:true});
     }else if(p===staff&&lost){
       const root=await r.json();expect(JSON.stringify(root)).toContain(verificationId);verified=true;
     }
     return route.fulfill({response:r});
    }
    if(!p.startsWith('/ui/'))return route.abort();
    const file=resolve(dist,req.isNavigationRequest()?'index.html':p.slice(4));
    return file.startsWith(dist+sep)?route.fulfill({path:file}):route.abort();
   });
  }
  const c=await maker.newPage();await c.goto(origin+'/ui/portal/unsigned-representations');
  const document=c.locator('[data-representation-review-id="'+reviewId+'"]');
  await expect(document.getByRole('button',{name:'Open exact representation scan pilot'})).toBeVisible();
  explicit=true;await document.getByRole('button',{name:'Open exact representation scan pilot'}).click();
  await document.getByLabel('Local synthetic representation PDF').setInputFiles({name:'synthetic-representation.pdf',mimeType:'application/pdf',buffer:pdf});
  await document.getByLabel('Name recorded on the PDF').fill(signatory);
  await document.getByRole('checkbox',{name:'I reviewed these exact PDF bytes and entered the name shown on the scan.'}).check();
  await document.getByRole('button',{name:'Record this exact scoped representation scan'}).click();
  await expect.poll(()=>scanId).toMatch(id);
  await expect(document.getByText('Exact scan retained for independent staff review.',{exact:true})).toBeVisible();

  const p=await partner.newPage();
  await p.goto(origin+'/ui/app/engagements/'+engagementId+'/audit-fieldwork/representation-scans/'+deliverableId);
  const item=p.locator('[data-representation-scan-id="'+scanId+'"]');
  await expect(item).toBeVisible();
  await expect(item.getByRole('button',{name:'Record manual Partner review'})).toHaveCount(0);
  const saved=p.waitForEvent('download');
  await item.getByRole('button',{name:'Verify and download exact retained PDF'}).click();
  expect(createHash('sha256').update(await readFile(await (await saved).path())).digest('hex')).toBe(digest);
  await item.getByLabel('Manual Partner review reason').fill(reason);
  await item.getByRole('checkbox',{name:'I inspected the downloaded PDF and am recording a manual review only.'}).check();
  await item.getByRole('button',{name:'Record manual Partner review'}).click();
  await expect.poll(()=>lost).toBe(true);
  await p.getByRole('button',{name:'Read exact retained Partner review'}).click();
  await expect(item.getByText('Manual Partner review retained. No identity or digital signature was verified.',{exact:true})).toBeVisible();
  expect(verified).toBe(true);
  expect(writes).toEqual([upload,'/api/ui/representation-scans/'+scanId+'/verify']);
 }finally{
  await Promise.all([maker,partner].map(c=>c.unrouteAll({behavior:'wait'})));
  await Promise.all([maker.close(),partner.close()]);}
});

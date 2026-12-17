import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

test('reviewed unsigned representation candidate, exact named client, and checksum acknowledgment',async({browser})=>{
 test.setTimeout(90_000);
 const env=(k:string)=>process.env['NATIVE_UNSIGNED_REPRESENTATION_'+k]??'';
 const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),mandateId=env('MANDATE_ID');
 const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![engagementId,mandateId].every(x=>guid.test(x)))
   throw new Error('An exact synthetic loopback fixture is required.');
 const maker=await browser.newContext({serviceWorkers:'block'}),reviewer=await browser.newContext({serviceWorkers:'block',acceptDownloads:true}),
   client=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
 const dist=resolve('dist/ui/browser'),engagement='/api/ui/engagements/'+engagementId,staff=engagement+'/native-representation',
   portal='/api/ui/portal/native-representations';
 let artifactId='',reviewId='',sha='',reviewerId='',makerId='',shareRequestId='',shareHash='',lost=false,recovered=false,portalVerified=false;
 const actions:string[]=[];
 try{
  for(const [context,role] of [[maker,'MAKER'],[reviewer,'REVIEWER'],[client,'CLIENT']] as const){
   const auth=role==='CLIENT'?'auditsphere_portal_session':'auditsphere_session',csrf=role==='CLIENT'?'auditsphere_portal_csrf':'XSRF-TOKEN',
    raw=env(role+'_COOKIE');
   const pick=(key:string)=>raw.split(/;\s*/).find(x=>x.startsWith(key+'='))?.slice(key.length+1);
   const session=pick(auth),token=pick(csrf);
   if(!session||!token)throw new Error('Actual synthetic session and CSRF cookies are required.');
   await context.addCookies([{name:auth,value:session,url:origin,httpOnly:true},{name:csrf,value:token,url:origin,httpOnly:false}]);
   await context.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),path=u.pathname;
    if(u.origin!==origin)return route.abort();
    if(path.startsWith('/api/')){
     const doc='/api/ui/deliverables/'+artifactId,document=portal+'/'+reviewId;
     const write=role==='MAKER'?[staff+'/preview',engagement+'/completion/reports']:
       role==='REVIEWER'?[doc+'/native-representation-share/preview',doc+'/share']:[document+'/acknowledge'];
     const read=role==='CLIENT'?[portal,document+'/download','/api/ui/portal/session']:
       [staff,doc+'/native-representation/download','/api/ui/session','/api/ui/workspace-availability'];
     if(req.method()==='POST'){
      expect(write).toContain(path);actions.push(role+':'+path);
      const body=req.postDataJSON(),r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
      const {value}=await r.json();
      if(path===engagement+'/completion/reports'){
       expect(body).toMatchObject({kind:'REPRESENTATION_LETTER',reviewed:true});expect(value.deliverableId).toMatch(guid);artifactId=value.deliverableId;
      }else if(path===doc+'/native-representation-share/preview'){
       expect(body).toMatchObject({kind:'REPRESENTATION_LETTER',mandateId});
       shareRequestId=body.requestId;shareHash=value.requestHash;expect(shareHash).toMatch(/^[a-f0-9]{64}$/);
      }else if(path===doc+'/share'){
       expect(body).toMatchObject({kind:'REPRESENTATION_LETTER',mandateId,reviewed:true,requestId:shareRequestId,expectedRequestHash:shareHash});
       expect(value).toMatch(guid);reviewId=value;expect(lost).toBe(false);lost=true;return route.abort();
      }else if(path===document+'/acknowledge'){
       expect(body).toEqual({sha256:sha,reviewed:true});expect(recovered&&portalVerified).toBe(true);expect(value).toBe(true);
      }
      return route.fulfill({response:r});
     }
     expect(req.method()).toBe('GET');
     if(role!=='CLIENT'&&path===engagement){
      expect(Array.from(u.searchParams.entries())).toEqual([['holdPage','0'],['holdPageSize','10']]);
      return route.continue();
     }
     if(role!=='CLIENT'&&path==='/api/ui/portfolio/context-choices'){
      expect(Array.from(u.searchParams.entries())).toEqual([['clientId',env('CLIENT_ID')],['pageSize','100']]);
      return route.continue();
     }
     const receipt=role!=='CLIENT'&&path.startsWith(staff+'/receipts/');
     expect(receipt||read.includes(path)).toBe(true);
     if(path==='/api/ui/workspace-availability')return route.continue();
     const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.status(),role+' GET '+path).toBe(200);
     if(path==='/api/ui/session'){
      const a=await r.json();if(role==='MAKER')makerId=a.userId;else reviewerId=a.userId;
     }else if(path.endsWith('/download')){
      const bytes=await r.body(),digest=createHash('sha256').update(bytes).digest('hex');
      expect(r.headers()).toMatchObject({'x-content-sha256':digest,'content-length':String(bytes.length),
        'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
      expect(bytes.subarray(0,4)).toEqual(Buffer.from([80,75,3,4]));
      if(role==='CLIENT'){expect(digest).toBe(sha);portalVerified=true;}else sha=digest;
     }else if(receipt&&role==='REVIEWER'){
      expect(path).toBe(staff+'/receipts/'+shareRequestId);expect(u.searchParams.get('requestHash')).toBe(shareHash);expect(u.searchParams.get('action')).toBe('SHARE');
      expect(await r.json()).toMatchObject({found:true,receipt:{requestId:shareRequestId,requestHash:shareHash,actorUserId:reviewerId,mandateId,reviewId}});
      recovered=true;
     }
     return route.fulfill({response:r});
    }
    if(!path.startsWith('/ui/'))return route.abort();
    const file=resolve(dist,req.isNavigationRequest()?'index.html':path.slice(4));
    return file.startsWith(dist+sep)?route.fulfill({path:file}):route.abort();
   });
  }
  const internal=origin+'/ui/app/engagements/'+engagementId+'/audit-fieldwork/unsigned-representation';
  const p=await maker.newPage();await p.goto(internal);
  await p.getByRole('button',{name:'Preview exact unsigned representation'}).click();
  await p.getByRole('checkbox',{name:'I reviewed this exact unsigned draft and action.'}).check();
  await p.getByRole('button',{name:'Record reviewed unsigned representation'}).click();
  await expect.poll(()=>artifactId).toMatch(guid);
  await expect(p.locator('[data-representation-id="'+artifactId+'"]')).toBeVisible();

  const q=await reviewer.newPage();await q.goto(internal);
  const draft=q.locator('[data-representation-id="'+artifactId+'"]');
  const staffDownload=q.waitForEvent('download');
  await draft.getByRole('button',{name:'Verify and download exact unsigned DOCX'}).click();
  expect(createHash('sha256').update(await readFile(await (await staffDownload).path())).digest('hex')).toBe(sha);
  await draft.getByRole('button',{name:'Preview exact share to named representative'}).click();
  await q.getByRole('checkbox',{name:'I reviewed this exact unsigned draft and action.'}).check();
  await q.getByRole('button',{name:'Share unsigned draft in this portal only'}).click();
  await expect.poll(()=>lost).toBe(true);
  await q.getByRole('button',{name:'Read original representation receipt'}).click();
  await expect(q.getByText('Verified the exact retained portal share.',{exact:true})).toBeVisible();

  const c=await client.newPage();await c.goto(origin+'/ui/portal/unsigned-representations');
  const item=c.locator('[data-representation-review-id="'+reviewId+'"]');
  await expect(item).toBeVisible();
  await expect(item.getByRole('button',{name:'Acknowledge this exact unsigned draft'})).toHaveCount(0);
  const clientDownload=c.waitForEvent('download');
  await item.getByRole('button',{name:'Verify and download exact unsigned DOCX'}).click();
  expect(createHash('sha256').update(await readFile(await (await clientDownload).path())).digest('hex')).toBe(sha);
  await item.getByRole('checkbox',{name:'I reviewed the downloaded unsigned draft.'}).check();
  await item.getByRole('button',{name:'Acknowledge this exact unsigned draft'}).click();
  await expect(item.getByText('Acknowledged in this portal only.',{exact:true})).toBeVisible();
  expect(makerId).toMatch(guid);expect(reviewerId).toMatch(guid);expect(makerId).not.toBe(reviewerId);
  expect(actions).toEqual(['MAKER:'+staff+'/preview','MAKER:'+engagement+'/completion/reports',
    'REVIEWER:/api/ui/deliverables/'+artifactId+'/native-representation-share/preview',
    'REVIEWER:/api/ui/deliverables/'+artifactId+'/share','CLIENT:'+portal+'/'+reviewId+'/acknowledge']);
 }finally{
  await Promise.all([maker,reviewer,client].map(c=>c.unrouteAll({behavior:'wait'})));
  await Promise.all([maker.close(),reviewer.close(),client.close()]);}
});

import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

test('reviewed unsigned management letter, exact one-recipient share, retained comment and verified acknowledgment',async({browser})=>{
 const env=(k:string)=>process.env['NATIVE_MANAGEMENT_LETTER_'+k]??'';
 const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),membershipId=env('MEMBERSHIP_ID'),findingId=env('FINDING_ID');
 const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![engagementId,membershipId,findingId].every(x=>guid.test(x)))throw new Error('Exact synthetic loopback scope required');
 const maker=await browser.newContext({serviceWorkers:'block'}),reviewer=await browser.newContext({serviceWorkers:'block',acceptDownloads:true}),
  client=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
 const build=resolve('dist/ui/browser'),root='/api/ui/engagements/'+engagementId,staffRoot=root+'/native-management-letter',
  clientDocuments='/api/ui/portal/documents';
 const mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
 const comment='Synthetic client comment on the exact unsigned management draft',resolution='Considered and retained without changing the draft bytes';
 let draftId='',reviewId='',commentId='',sha='',clientDownloaded=false,lost=false,recovered=false;
 const written:string[]=[];
 try{
  for(const [ctx,k] of [[maker,'MAKER_COOKIE'],[reviewer,'REVIEWER_COOKIE'],[client,'CLIENT_COOKIE']] as const){
    const raw=env(k),auth=ctx===client?'auditsphere_portal_session':'auditsphere_session',csrf=ctx===client?'auditsphere_portal_csrf':'XSRF-TOKEN';
    const pick=(n:string)=>raw.split(/;\s*/).find(s=>s.startsWith(n+'='))?.slice(n.length+1);
    const a=pick(auth),c=pick(csrf);
    if(!a||!c)throw new Error('Exact synthetic authenticated cookie pair required');
    await ctx.addCookies([{name:auth,value:a,url:origin,httpOnly:true},{name:csrf,value:c,url:origin,httpOnly:false}]);
    await ctx.route('**/*',async route=>{
     const req=route.request(),u=new URL(req.url()),path=u.pathname;
     if(u.origin!==origin)return route.abort();
     if(path.startsWith('/api/')){
      const d='/api/ui/deliverables/'+draftId,doc=clientDocuments+'/'+reviewId,c='/api/ui/deliverable-comments/'+commentId;
      if(req.method()==='POST'){
       expect(ctx===maker?[staffRoot+'/preview',root+'/completion/reports']:ctx===reviewer?
        [d+'/native-share/preview',d+'/share',c+'/native-resolve/preview',c+'/resolve']:[doc+'/comment',doc+'/acknowledge']).toContain(path);
       written.push(path);const body=req.postDataJSON();
       const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);const v=(await r.json()).value;
       if(path===root+'/completion/reports'){
        expect(body.kind).toBe('MANAGEMENT_LETTER');
        expect(v.deliverableId).toMatch(guid);draftId=v.deliverableId;
       }else if(path===d+'/share'){
        expect(body).toMatchObject({membershipId,reviewed:true});
        expect(v).toMatch(guid);reviewId=v;
       }else if(path===doc+'/comment'){
        expect(body).toMatchObject({requestId:expect.stringMatching(guid),body:comment});
        expect(v).toMatch(guid);expect(lost).toBe(false);lost=true;commentId=v;return route.abort();
       }else if(path===c+'/resolve'){
        expect(body).toMatchObject({resolution,reviewed:true});expect(v).toBe(true);
       }else if(path===doc+'/acknowledge'){
        expect(clientDownloaded&&recovered).toBe(true);expect(body).toEqual({sha256:sha,reviewed:true});expect(v).toBe(true);
       }
       return route.fulfill({response:r});
      }
      expect(req.method()).toBe('GET');
      if(path==='/api/deliverables/'+draftId+'/download'||path===doc+'/download'){
       const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
       const bytes=await r.body(),digest=createHash('sha256').update(bytes).digest('hex');
       expect(r.headers()).toMatchObject({'content-type':mime,'x-content-sha256':digest,'content-length':String(bytes.length)});
       expect(bytes.subarray(0,4)).toEqual(Buffer.from([80,75,3,4]));
       if(ctx===client){expect(digest).toBe(sha);clientDownloaded=true;}else sha=digest;
       return route.fulfill({response:r});
      }
      if(path.startsWith(doc+'/comment-receipts/')){
       const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);expect(await r.json()).toBe(commentId);recovered=true;
       return route.fulfill({response:r});
      }
      if(path===clientDocuments){
       const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
       expect(await r.json()).toMatchObject({nativeUnsignedManagementLetterOnly:true,signedLetters:null,bundles:null,
         documents:expect.arrayContaining([expect.objectContaining({reviewId,deliverableId:draftId,sha256:sha})])});
       return route.fulfill({response:r});
      }
      if(ctx===client)expect(path).not.toMatch(/\/portal\/(?:journals|requests|bundles|branding)$/);
      return route.continue();
     }
     if(!path.startsWith('/ui/'))return route.continue();
     const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
     return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
    });
  }
  const staffUrl=origin+'/ui/app/engagements/'+engagementId+'/audit-fieldwork/unsigned-management-letter';
  const p=await maker.newPage();await p.goto(staffUrl);
  await p.getByRole('button',{name:'Preview exact unsigned management letter'}).click();
  const draftPreview=p.getByRole('region',{name:'Review exact unsigned management letter action'});
  await expect(draftPreview.locator('[data-finding-id="'+findingId+'"]')).toBeVisible();
  await draftPreview.getByRole('checkbox',{name:'I reviewed the exact included content, scope and action.'}).check();
  await draftPreview.getByRole('button',{name:'Record reviewed unsigned draft'}).click();
  await expect.poll(()=>draftId).toMatch(guid);
  const q=await reviewer.newPage();await q.goto(staffUrl);
  const row=q.locator('[data-deliverable-id="'+draftId+'"]');
  const staffDownload=q.waitForEvent('download');
  await row.getByRole('button',{name:'Verify and download unsigned draft'}).click();
  const sd=await staffDownload, sp=await sd.path();
  expect(createHash('sha256').update(await readFile(sp)).digest('hex')).toBe(sha);
  await row.getByLabel('Exact portal recipient').selectOption(membershipId);
  await row.getByRole('button',{name:'Preview share to one named member'}).click();
  const share=q.getByRole('region',{name:'Review exact unsigned management letter action'});
  await share.getByRole('checkbox',{name:'I reviewed the exact included content, scope and action.'}).check();
  await share.getByRole('button',{name:'Share reviewed unsigned draft in portal'}).click();
  await expect.poll(()=>reviewId).toMatch(guid);

  const x=await client.newPage();await x.goto(origin+'/ui/portal/unsigned-management-letters');
  const document=x.locator('[data-review-id="'+reviewId+'"]');
  await expect(document.getByRole('button',{name:'Acknowledge this exact unsigned draft'})).toHaveCount(0);
  await document.getByRole('button',{name:'Prepare a comment on this draft'}).click();
  await document.getByRole('textbox',{name:'Draft comment',exact:true}).fill(comment);
  await document.getByRole('button',{name:'Record comment in the portal'}).click();
  await expect.poll(()=>lost).toBe(true);
  await x.getByRole('button',{name:'Check original portal action'}).click();
  await expect(x.getByText('Verified your original retained comment.',{exact:true})).toBeVisible();
  await q.getByRole('button',{name:'Refresh unsigned drafts'}).click();
  const commentRow=q.locator('[data-comment-id="'+commentId+'"]');
  await commentRow.getByRole('button',{name:'Prepare comment resolution'}).click();
  await commentRow.getByRole('textbox',{name:'Comment resolution',exact:true}).fill(resolution);
  await commentRow.getByRole('button',{name:'Preview exact comment resolution'}).click();
  const res=q.getByRole('region',{name:'Review exact unsigned management letter action'});
  await res.getByRole('checkbox',{name:'I reviewed the exact included content, scope and action.'}).check();
  await res.getByRole('button',{name:'Record exact comment resolution'}).click();
  await expect(q.getByText('Verified the original comment resolution receipt.',{exact:true})).toBeVisible();
  await x.getByRole('button',{name:'Refresh shared unsigned drafts'}).click();
  await expect(document.getByText('Recorded resolution: '+resolution,{exact:true})).toBeVisible();
  const clientDownload=x.waitForEvent('download');await document.getByRole('button',{name:'Download exact unsigned draft'}).click();
  const cd=await clientDownload,cp=await cd.path();
  expect(createHash('sha256').update(await readFile(cp)).digest('hex')).toBe(sha);
  await document.getByRole('checkbox',{name:'I reviewed this exact unsigned draft and checksum.'}).check();
  await document.getByRole('button',{name:'Acknowledge this exact unsigned draft'}).click();
  await expect(x.getByText('Verified acknowledgment of this exact unsigned draft.',{exact:true})).toBeVisible();
  await expect(document.getByText(/^Acknowledged this exact unsigned draft at/)).toBeVisible();
  await Promise.all([maker,reviewer,client].map(context=>context.unrouteAll({behavior:'wait'})));
  expect(written.length).toBe(8);
 }finally{await Promise.all([maker.close(),reviewer.close(),client.close()]);}
});

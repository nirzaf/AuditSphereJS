import { expect,test,type BrowserContext } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('independent reviewed portal text publication, held notification, and exact in-app reply without attachment or resend',async({browser})=>{
  const env=(k:string)=>process.env['NATIVE_PORTAL_PBC_'+k]??'';
  const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),membershipId=env('MEMBERSHIP_ID'),owner=env('CLIENT_OWNER_ID'),reviewer=env('REVIEWER_ID');
  const val=(raw:string,key:string)=>raw.split(/;\s*/).find(x=>x.startsWith(key+'='))?.slice(key.length+1);
  const maker=val(env('STAFF_COOKIE'),'auditsphere_session'),approver=val(env('REVIEWER_COOKIE'),'auditsphere_session');
  const client=val(env('CLIENT_COOKIE'),'auditsphere_portal_session'),csrf=val(env('CLIENT_COOKIE'),'auditsphere_portal_csrf');
  const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![engagementId,membershipId,owner,reviewer].every(k=>id.test(k))||
    !maker||!approver||maker===approver||!client||!csrf)throw new Error('Distinct synthetic proposer/reviewer and one exact portal member are required.');
  const root='/api/ui/engagements/'+engagementId,proposalPath=root+'/native-shared-pbc-proposals',publishPreview=root+'/native-shared-pbc-publication/preview';
  const build=resolve('dist/ui/browser'),proposalContext=await browser.newContext({serviceWorkers:'block'}),
    reviewContext=await browser.newContext({serviceWorkers:'block'}),portalContext=await browser.newContext({serviceWorkers:'block'});
  const subject='Synthetic Chromium request for exact portal text context';
  const follow='Synthetic follow-up in the portal only: clarify the retained form wording.';
  const reply='Synthetic client reply in the portal only: the source reference is retained.';
  const mutations:string[]=[],otherPortalCalls:string[]=[];
  const hashes=new Map<string,string>();
  let pid='',requestId='',publishCommits=0,replies=0,staffReceipt=false,replyReceipt=false,stagedReceipt=false;
  for(const context of [proposalContext,reviewContext,portalContext]) context.setDefaultTimeout(8_000);
  try{
    await proposalContext.addCookies([{name:'auditsphere_session',value:maker,url:origin,httpOnly:true}]);
    await reviewContext.addCookies([{name:'auditsphere_session',value:approver,url:origin,httpOnly:true}]);
    await portalContext.addCookies([{name:'auditsphere_portal_session',value:client,url:origin,httpOnly:true,sameSite:'Strict'},
      {name:'auditsphere_portal_csrf',value:csrf,url:origin,httpOnly:false,sameSite:'Strict'}]);
    for(const context of [proposalContext,reviewContext,portalContext])await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      const more='/api/ui/pbc-requests/'+requestId+'/more-files',detail='/api/ui/portal/requests/'+requestId;
      if(url.origin!==origin)return route.abort();
      if(path.startsWith('/api/')){
        const commandPaths=context===proposalContext?[proposalPath+'/preview',proposalPath]:
          context===reviewContext?[publishPreview,root+'/pbc',more+'/preview',more]:[detail+'/reply/preview',detail+'/reply'];
        if(req.method()==='POST'){
          mutations.push(path);
          if(!commandPaths.includes(path))return route.abort();
          const wire=req.postDataJSON();
          const response=await route.fetch({maxRedirects:0,maxRetries:0});
          expect(response.ok()).toBe(true);
          const result=await response.json();
          const stage=path===publishPreview||path===root+'/pbc'?'PUBLISH':path.startsWith(proposalPath)?'PROPOSE':path.startsWith(more)?'MORE_FILES':'REPLY';
          if(path.endsWith('/preview')){
            expect(wire.reviewed).toBe(false);expect(result.value.requestHash).toMatch(/^[a-f0-9]{64}$/);
            hashes.set(stage,result.value.requestHash);
            if(stage==='PROPOSE'||stage==='PUBLISH')expect(result.value.fields).toMatchObject({description:subject,clientOwnerId:owner,membershipId,reviewerId:reviewer});
            else expect(result.value.fields.body).toBe(stage==='MORE_FILES'?follow:reply);
          }else{
            expect(wire).toMatchObject({reviewed:true,expectedRequestHash:hashes.get(stage)});
            if(stage==='PROPOSE'){expect(typeof result.value).toBe('string');pid=result.value;expect(id.test(pid)).toBe(true);}
            if(stage==='PUBLISH'){
              expect(wire.proposalId).toBe(pid);expect(stagedReceipt).toBe(true);
              expect(typeof result.value).toBe('string');requestId=result.value;expect(id.test(requestId)).toBe(true);
              publishCommits++;return route.abort();
            }
            if(stage==='MORE_FILES')expect(result.value).toBe(true);
            if(stage==='REPLY'){
              expect(result.value).toMatchObject({pbcRequestId:requestId,bodySha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
              replies++;return route.abort();
            }
          }
          return route.fulfill({response});
        }
        if(req.method()!=='GET')return route.abort();
        if(context===portalContext&&!(['/api/ui/portal/session','/api/ui/portal/first-sign-in','/api/ui/portal',detail,detail+'/history'].includes(path)||
          path.startsWith(detail+'/reply-receipts/'))){otherPortalCalls.push(path);return route.abort();}
        if(path.startsWith(root+'/native-shared-pbc-receipts/')||path===detail||path===detail+'/history'||
          path.startsWith(detail+'/reply-receipts/')||context===portalContext&&path==='/api/ui/portal'){
          const response=await route.fetch({maxRedirects:0,maxRetries:0});
          expect(response.ok()).toBe(true);
          const data=await response.json();
          if(path.startsWith(root+'/native-shared-pbc-receipts/')){
            expect(data.found).toBe(true);
            if(data.receipt.action==='PROPOSE'){
              expect(data.receipt).toMatchObject({action:'PROPOSE',proposalId:pid,pbcRequestId:null,notificationState:null});stagedReceipt=true;
            }else{
              expect(data.receipt).toMatchObject({pbcRequestId:requestId,notificationState:'QUEUED_DISPATCH_DISABLED'});
              if(data.receipt.action==='PUBLISH')staffReceipt=true;
            }
          }else if(path.startsWith(detail+'/reply-receipts/')){
            expect(data).toMatchObject({pbcRequestId:requestId,bodySha256:expect.stringMatching(/^[a-f0-9]{64}$/)});replyReceipt=true;
          }else if(path===detail||path===detail+'/history'){
            expect(data).toMatchObject({nativePortalTextPbcOnly:true,notificationDispatchEnabled:false,attachmentsAvailable:false,uploads:null});
          }else expect(data).toMatchObject({nativePortalTextPbcAvailable:true,requests:expect.arrayContaining([expect.objectContaining({id:requestId,objective:subject})])});
          return route.fulfill({response});
        }
        return route.continue();
      }
      if(!path.startsWith('/ui/'))return route.continue();
      const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
      return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
    });
    const staffRoute=origin+'/ui/app/engagements/'+engagementId+'/pbc/portal-text';
    const proposer=await proposalContext.newPage();
    await proposer.goto(staffRoute);
    await proposer.getByRole('textbox',{name:'Request description'}).fill(subject);
    await proposer.getByRole('combobox',{name:'Exact client recipient'}).selectOption(membershipId);
    await proposer.getByRole('combobox',{name:'Assigned independent reviewer'}).selectOption(reviewer);
    const due=env('DUE_DATE')||new Date(Date.now()+7*86400000).toISOString().slice(0,10);
    await proposer.getByLabel('Requested date',{exact:true}).fill(due);
    await proposer.getByRole('button',{name:'Preview staff proposal'}).click();
    await proposer.getByRole('checkbox',{name:'I reviewed the exact text, scope and effect.'}).check();
    await proposer.getByRole('button',{name:'Record reviewed proposal'}).click();
    await expect(proposer.getByText('Verified staff proposal receipt.',{exact:true})).toBeVisible();

    const review=await reviewContext.newPage();
    await review.goto(staffRoute);
    await expect(review.locator('[data-proposal-id="'+pid+'"]')).toContainText(subject);
    await review.locator('[data-proposal-id="'+pid+'"]').getByRole('button',{name:'Preview independent portal publication'}).click();
    await review.getByRole('checkbox',{name:'I reviewed the exact text, scope and effect.'}).check();
    await review.getByRole('button',{name:'Publish reviewed portal request'}).click();
    await expect.poll(()=>publishCommits).toBe(1);
    await review.getByRole('button',{name:'Check retained staff request receipt'}).click();
    await expect.poll(()=>staffReceipt).toBe(true);
    const article=review.locator('[data-request-id="'+requestId+'"]');
    await article.getByRole('button',{name:'Prepare portal follow-up'}).click();
    await article.getByRole('textbox',{name:'Follow-up text'}).fill(follow);
    await article.getByRole('button',{name:'Preview portal follow-up'}).click();
    await review.getByRole('checkbox',{name:'I reviewed the exact text, scope and effect.'}).check();
    await review.getByRole('button',{name:'Publish reviewed follow-up'}).click();
    await expect(article.getByText(follow,{exact:false})).toBeVisible();

    const portal=await portalContext.newPage();
    await portal.goto(origin+'/ui/portal');
    await portal.getByRole('link',{name:subject,exact:true}).click();
    await expect(portal.getByText(follow,{exact:true})).toBeVisible();
    await expect(portal.locator('input[type=file]')).toHaveCount(0);
    const original=await portalContext.newPage();
    await original.setViewportSize({width:390,height:844});
    await original.goto(origin+'/ui/portal/requests/'+requestId);
    await expect(original).toHaveURL(origin+'/ui/portal/text-requests/'+requestId);
    await expect(original.getByText(follow,{exact:true})).toBeVisible();
    await expect(original.getByRole('textbox',{name:'Reply text'})).toBeEnabled();
    await expect(original.locator('input[type=file]')).toHaveCount(0);
    await portal.getByRole('textbox',{name:'Reply text'}).fill(reply);
    await portal.getByRole('button',{name:'Preview your portal reply'}).click();
    await portal.getByRole('checkbox',{name:'I reviewed this exact text and request.'}).check();
    await portal.getByRole('button',{name:'Record reviewed portal reply'}).click();
    await expect.poll(()=>replies).toBe(1);
    await portal.getByRole('button',{name:'Check retained portal reply receipt'}).click();
    await expect(portal.getByText(reply,{exact:true})).toBeVisible();
    expect(replyReceipt).toBe(true);
    expect(mutations).toHaveLength(8);expect(otherPortalCalls).toEqual([]);
  }finally{await portalContext.close();await reviewContext.close();await proposalContext.close();}
});

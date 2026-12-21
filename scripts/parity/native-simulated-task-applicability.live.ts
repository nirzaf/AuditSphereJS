import {expect,test,type Browser,type Route} from '@playwright/test';
import {resolve,sep} from 'node:path';

const env=(k:string)=>process.env['NATIVE_SIMULATED_TASK_APPLICABILITY_'+k]??'';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sha=/^[0-9a-f]{64}$/;
const flags={nativeSimulatedTaskApplicabilityOnly:true,affectsTaskProgress:false};
async function open(browser:Browser,actor:'PROPOSER'|'REVIEWER',handler:(r:Route,u:URL)=>Promise<unknown>){
 const o=env('ORIGIN'),raw=env(actor+'_COOKIE').split(/;\s*/);
 expect(o).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
 const auth=raw.find(s=>s.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
 const xsrf=raw.find(s=>s.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
 if(!auth||!xsrf)throw new Error('Genuine scoped Manager session and CSRF are required.');
 const ctx=await browser.newContext({serviceWorkers:'block'}),dist=resolve('dist/ui/browser');
 await ctx.addCookies([{name:'auditsphere_session',value:auth,url:o,httpOnly:true},{name:'XSRF-TOKEN',value:xsrf,url:o}]);
 await ctx.route('**/*',async r=>{
  const req=r.request(),u=new URL(req.url());
  if(u.origin!==o)return r.abort();
  if(u.pathname.startsWith('/api/'))return handler(r,u);
  if(!u.pathname.startsWith('/ui/'))return r.continue();
  const f=resolve(dist,req.isNavigationRequest()?'index.html':u.pathname.slice(4));
  return f.startsWith(dist+sep)?r.fulfill({path:f}):r.abort();
 });
 return ctx;
}
test('private lost proposal recovery and genuine separate Manager approval and revocation of the exact accepted simulation task basis',async({browser})=>{
 const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),taskId=env('TASK_ID'),sourceRequestId=env('PBC_REQUEST_ID');
 for(const id of [engagementId,taskId,sourceRequestId])expect(id).toMatch(uuid);
 const base='/api/ui/engagements/'+engagementId+'/workflow/tasks/'+taskId+'/applicability';
 const path='/ui/app/engagements/'+engagementId+'/workflow/tasks/'+taskId+'/simulated-applicability';
 let makerId='',makerEpoch='',reviewerId='',reviewerEpoch='',proposalId='',approvalId='',revokeId='',sourceReceiptId='',basisHash='',taskRevision='';
 let proposerKey='',lost=false,recovered=false,historySeen=false;
 const writes:string[]=[];
 const handler=(actor:'PROPOSER'|'REVIEWER')=>async(r:Route,u:URL)=>{
  const req=r.request(),p=u.pathname;
  if(p==='/api/ui/workspace-availability'||p==='/api/ui/engagements/'+engagementId||p==='/api/ui/portfolio/context-choices'){expect(req.method()).toBe('GET');return r.continue();}
  expect(p==='/api/ui/session'||p===base||p===base+'/proposals'||p===base+'/decisions'||p===base+'/history'||p.startsWith(base+'/receipts/'),'Unexpected '+req.method()+' '+p).toBe(true);
  const resp=await r.fetch({maxRetries:0,maxRedirects:0});expect(resp.ok()).toBe(true);const raw=await resp.json();
  if(p==='/api/ui/session'){
   if(actor==='PROPOSER'){makerId=raw.userId;makerEpoch=raw.generation;} else {reviewerId=raw.userId;reviewerEpoch=raw.generation;}
  }else if(p===base){
   expect(req.method()).toBe('GET');
   expect(raw).toMatchObject({...flags,engagementId,taskId,sourceRequestId,templateRevisionId:expect.stringMatching(uuid),templateStepId:expect.stringMatching(uuid),condition:expect.any(String),taskTitle:expect.any(String)});
   if(!taskRevision)taskRevision=raw.taskRevision;else expect(raw.taskRevision).toBe(taskRevision);
   if(u.searchParams.has('sourceRequestId')){
    expect(u.searchParams.get('sourceRequestId')).toBe(sourceRequestId);
    expect(raw.preview).toMatchObject({sourceRequestId,sourceReceiptId:expect.stringMatching(uuid),basisHash:expect.stringMatching(sha),blocker:null});
    ({basisHash,sourceReceiptId}=raw.preview);
   }else expect(raw.preview).toBeNull();
   if(actor==='PROPOSER')expect(raw.canApprove).toBe(false);
   if(approvalId&&!revokeId)expect(raw.proposal?.decision).toMatchObject({id:approvalId,kind:'APPROVE',actorUserId:reviewerId});
   if(revokeId)expect(raw.proposal?.decision).toMatchObject({id:revokeId,kind:'REVOKE',actorUserId:reviewerId});
  }else if(p.endsWith('/proposals')){
   writes.push(p);expect(actor).toBe('PROPOSER');const body=req.postDataJSON(),v=raw.value;
   expect(body).toMatchObject({sourceReceiptId,expectedProposalId:null,expectedTaskRevision:taskRevision,basisHash,reviewed:true});
   proposerKey=body.idempotencyKey;
   expect(v).toMatchObject({...flags,engagementId,taskId,idempotencyKey:proposerKey,proposalId:expect.stringMatching(uuid),decisionId:null,actorUserId:makerId,actorEpoch:makerEpoch,action:'PROPOSE',basisHash});
   proposalId=v.proposalId;expect(lost).toBe(false);lost=true;return r.abort();
  }else if(p.startsWith(base+'/receipts/')){
   expect(req.method()).toBe('GET');expect(actor).toBe('PROPOSER');expect(p).toBe(base+'/receipts/'+proposerKey);
   expect(raw).toMatchObject({...flags,engagementId,taskId,idempotencyKey:proposerKey,proposalId,decisionId:null,actorUserId:makerId,actorEpoch:makerEpoch,action:'PROPOSE',basisHash});
   recovered=true;
  }else if(p.endsWith('/decisions')){
   writes.push(p);expect(actor).toBe('REVIEWER');expect(reviewerId).not.toBe(makerId);const body=req.postDataJSON(),v=raw.value;
   const kind=approvalId?'REVOKE':'APPROVE';
   expect(body).toMatchObject({kind,proposalId,expectedDecisionId:approvalId||null,expectedTaskRevision:taskRevision,basisHash,reviewed:true});
   expect(v).toMatchObject({...flags,actorUserId:reviewerId,actorEpoch:reviewerEpoch,action:kind,proposalId,basisHash,decisionId:expect.stringMatching(uuid)});
   if(kind==='APPROVE')approvalId=v.decisionId;else revokeId=v.decisionId;
  }else{
   expect(p).toBe(base+'/history');expect(req.method()).toBe('GET');
   expect(raw).toMatchObject({...flags,engagementId,taskId,items:expect.arrayContaining([
     expect.objectContaining({kind:'PROPOSE',id:proposalId,actorUserId:makerId}),expect.objectContaining({kind:'APPROVE',id:approvalId,actorUserId:reviewerId}),
     expect.objectContaining({kind:'REVOKE',id:revokeId,actorUserId:reviewerId})])});historySeen=true;
  }
  return r.fulfill({response:resp});
 };
 const maker=await open(browser,'PROPOSER',handler('PROPOSER')),reviewer=await open(browser,'REVIEWER',handler('REVIEWER'));
 try{
  const m=await maker.newPage();await m.goto(origin+path);
  await m.getByRole('button',{name:'Inspect the exact accepted simulation request'}).click();
  await m.getByLabel('Reason for the applicability review').fill('Synthetic evidence of the recorded applicability condition.');
  await m.getByRole('button',{name:'Review exact proposal'}).click();
  await m.getByLabel('I reviewed this exact scoped task, source basis and decision.').check();
  await m.getByRole('button',{name:'Save reviewed applicability proposal'}).click();
  await m.getByRole('button',{name:'Read saved applicability decision'}).click();
  await expect(m.getByText('Exact recorded applicability event verified: PROPOSE. Task progress was not changed.')).toBeVisible();
  const a=await reviewer.newPage();await a.goto(origin+path);
  await a.getByLabel('Reason for the applicability review').fill('Synthetic independent Manager approval of simulation scope only.');
  await a.getByRole('button',{name:'Review independent approval'}).click();
  await a.getByLabel('I reviewed this exact scoped task, source basis and decision.').check();
  await a.getByRole('button',{name:'Record independent applicability approval'}).click();
  await expect(a.getByText('Exact recorded applicability event verified: APPROVE. Task progress was not changed.')).toBeVisible();
  const progressPath='/api/ui/engagements/'+engagementId+'/progress';
  const progressMutations:string[]=[];
  const progressContext=await open(browser,'REVIEWER',async (route,url)=>{
    if(route.request().method()!=='GET'){
      progressMutations.push(url.pathname);
      return route.abort();
    }
    return route.continue();
  });
  try {
    const progressPage=await progressContext.newPage();
    await progressPage.setViewportSize({width:390,height:900});
    const progressResponse=progressPage.waitForResponse(response=>response.url()===origin+progressPath);
    await progressPage.goto(origin+'/ui/app/engagements/'+engagementId);
    expect((await progressResponse).ok()).toBe(true);
    const tracker=progressPage.getByRole('region',{name:'Engagement progress',exact:true});
    await tracker.locator('summary').click();
    const row=tracker.getByRole('row').filter({hasText:'Synthetic scope applicability'});
    await expect(row).toContainText('A separately specified synthetic scope applies to this period.');
    await expect(row.getByRole('cell',{name:'Conditional',exact:true})).toBeVisible();
    await expect(row).toContainText(/pending/i);
    await expect(tracker.getByRole('note')).toBeVisible();
    expect(progressMutations).toEqual([]);
  } finally { await progressContext.close(); }
  await a.getByLabel('Reason for the applicability review').fill('Synthetic independent revocation of the exact approval.');
  await a.getByRole('button',{name:'Review revocation of approval'}).click();
  await a.getByLabel('I reviewed this exact scoped task, source basis and decision.').check();
  await a.getByRole('button',{name:'Revoke exact applicability approval'}).click();
  await expect(a.getByText('Exact recorded applicability event verified: REVOKE. Task progress was not changed.')).toBeVisible();
  await a.getByRole('button',{name:'Read retained applicability history'}).click();
  await expect(a.getByRole('list',{name:'Retained applicability events'}).getByRole('listitem')).toHaveCount(3);
  expect([lost,recovered,historySeen]).toEqual([true,true,true]);
  expect(writes).toEqual([base+'/proposals',base+'/decisions',base+'/decisions']);
 }finally{await maker.close();await reviewer.close();}
});

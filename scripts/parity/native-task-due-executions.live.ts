import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

const env=(key:string)=>process.env['NATIVE_TASK_DUE_EXECUTIONS_'+key]??'';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
for(const pulse of [false,true]) test(pulse
 ? 'queues one reviewed local follow-up as the exact rule publisher and recovers its original receipt'
 : 'reads actual local-only task-due history as Administrator without notifications, retries, or implied automation',async({browser})=>{
  test.setTimeout(75_000);
  const origin=env('ORIGIN'), ruleId=env('RULE_ID'), followup=env('FOLLOWUP_TASK_ID'), suppressed=env('SUPPRESSED_SOURCE_TASK_ID');
  const raw=env(pulse?'AUTHOR_COOKIE':'ADMIN_COOKIE'),taskId=pulse?env('PULSE_TASK_ID'):'';
  const expectedUserId=env(pulse?'AUTHOR_USER_ID':'ADMIN_USER_ID');
  const auth=raw.split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
  const xsrf=raw.split(/;\s*/).find(x=>x.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![ruleId,followup,suppressed].every(x=>uuid.test(x))||
    !uuid.test(expectedUserId)||(pulse&&!uuid.test(taskId))||!auth||(pulse&&!xsrf))throw new Error('Exact signed-in synthetic fixture required.');
  const root='/api/ui/practice/reminder-rules/'+ruleId, b=root+'/native-pulse';
  const ctx=await browser.newContext({serviceWorkers:'block'}),build=resolve('dist/ui/browser');
  let counted=0,requestId='',requestHash='',operationId='',lost=false,receiptFound=false,explicit=false;
  const writes:string[]=[];
  let actorId='',actorEpoch='';
  let previewPins:Record<string,string>={};
  try{
    await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},
      ...(xsrf?[{name:'XSRF-TOKEN',value:xsrf,url:origin,httpOnly:false}]:[])]);
    await ctx.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),path=u.pathname;
      if(u.origin!==origin)return route.abort();
      if(path.startsWith('/api/')){
        if(path==='/api/ui/session'){
          expect(req.method()).toBe('GET');expect(u.search).toBe('');
          const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
          const a=await r.json();expect(a.staff).toBe(true);expect(a.userId).toBe(expectedUserId);expect(a.generation).toMatch(/^(?:0|[1-9]\d{0,18})$/);
          if(actorId){expect(a.userId).toBe(actorId);expect(a.generation).toBe(actorEpoch);}
          actorId=a.userId;actorEpoch=a.generation;return route.fulfill({response:r});
        }
        if(path==='/api/ui/workspace-availability'){
          expect(req.method()).toBe('GET');expect(u.search).toBe('');return route.continue();
        }
        expect(actorId).toMatch(uuid);
        if(req.method()!=='GET'){
          expect(explicit&&!!taskId).toBe(true);expect(req.method()).toBe('POST');expect([b+'/preview',b]).toContain(path);writes.push(path);
          const input=req.postDataJSON(),r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
          const v=(await r.json()).value;
          expect(v).toMatchObject({nativeLocalTaskRemindersOnly:true,ruleId,taskId});
          expect(input.taskId).toBe(taskId);
          if(path.endsWith('/preview')){
            expect(input.reviewed).toBeUndefined();expect(input.expectedRequestHash).toBeUndefined();
            expect(requestId).toBe('');requestId=input.requestId;requestHash=v.requestHash;
            expect(requestId).toMatch(uuid);expect(requestHash).toMatch(/^[a-f0-9]{64}$/);
            previewPins={ruleRevisionId:v.ruleRevisionId,dueDate:v.dueDate,recipientUserId:v.recipientUserId,engagementId:v.engagementId};
            for(const k of ['ruleRevisionId','recipientUserId','engagementId'])expect(previewPins[k]).toMatch(uuid);
            expect(previewPins.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          }else{
            expect(input).toMatchObject({requestId,expectedRequestHash:requestHash,reviewed:true});
            expect(v).toMatchObject({...previewPins,actorUserId:actorId,actorEpoch});
            expect(v.operationId).toMatch(uuid);operationId=v.operationId;expect(lost).toBe(false);lost=true;return route.abort();
          }
          return route.fulfill({response:r});
        }
        if(path===root+'/executions'){
          expect([...u.searchParams]).toEqual([['pageSize','25']]);
          const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
          const d=await r.json();
          expect(d).toMatchObject({nativeLocalTaskRemindersOnly:true,ruleId,canOpenOperations:false});
          expect(d.items).toContainEqual(expect.objectContaining({state:'COMPLETED',sourceKind:'TASK_DUE',createdTaskId:followup,sourceHref:null}));
          expect(d.items).toContainEqual(expect.objectContaining({state:'SUPPRESSED',sourceKind:'TASK_DUE',sourceId:suppressed,createdTaskId:null,sourceHref:null}));
          counted++;return route.fulfill({response:r});
        }
        if(path===b+'/state'||path.startsWith(b+'/receipts/')){
          expect(explicit&&!!taskId).toBe(true);
          const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
          const d=await r.json();
          if(path.endsWith('/state')){expect(u.search).toBe('');expect(d).toMatchObject({nativeLocalTaskRemindersOnly:true,ruleId,canRunNativePulse:true});}
          else {
            expect(path).toBe(b+'/receipts/'+requestId);
            expect([...u.searchParams]).toEqual([['requestHash',requestHash]]);
            expect(d).toMatchObject({found:true,receipt:{nativeLocalTaskRemindersOnly:true,ruleId,taskId,requestId,requestHash,operationId,actorUserId:actorId,actorEpoch,...previewPins}});
            receiptFound=true;
          }
          return route.fulfill({response:r});
        }
        throw new Error('Unexpected API request outside local task-due proof: '+path);
      }
      if(!path.startsWith('/ui/'))return route.continue();
      const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
      return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
    });
    const page=await ctx.newPage();await page.goto(origin+'/ui/app/practice/reminder-rules/'+ruleId+'/local-task-due');
    const history=page.getByRole('region',{name:'Recorded local task-due executions'});
    await expect(history.getByText(followup,{exact:true})).toBeVisible();
    const rejected=history.locator('[data-source-task-id="'+suppressed+'"]');
    await expect(rejected).toContainText('Suppressed; no follow-up task created');
    await expect(page.getByText(/does not.*show all reminders/s)).toBeVisible();
    await expect(page.getByRole('link',{name:/Operations|Retry/i})).toHaveCount(0);
    expect(writes).toEqual([]);expect(counted).toBe(1);
    if(pulse){
      explicit=true;await page.getByRole('button',{name:'Check on-demand task availability'}).click();
      await page.getByLabel('Known task ID').fill(taskId);
      await page.getByRole('button',{name:'Preview one local follow-up'}).click();
      await expect(page.getByRole('button',{name:'Queue this local follow-up'})).toBeDisabled();
      await page.getByRole('checkbox',{name:/I reviewed the exact source/}).check();
      await page.getByRole('button',{name:'Queue this local follow-up'}).click();
      await expect.poll(()=>lost).toBe(true);
      await page.getByRole('button',{name:'Read exact original local receipt'}).click();
      await expect(page.getByText(/Local request receipt verified/)).toBeVisible();
      expect(receiptFound).toBe(true);expect(writes).toEqual([b+'/preview',b]);
    }
  }finally{await ctx.close();}
});

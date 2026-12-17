import { expect,test } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('staff permits exactly one summary, primary owner grants and revokes, secondary receives no full request',async({browser})=>{
  const env=(name:string)=>process.env['NATIVE_PORTAL_PBC_DELEGATION_'+name]??'';
  const origin=env('ORIGIN'),engagement=env('ENGAGEMENT_ID'),id=env('PBC_REQUEST_ID'),member=env('DELEGATE_MEMBERSHIP_ID'),user=env('DELEGATE_USER_ID');
  const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||![engagement,id,member,user].every(x=>guid.test(x)))throw new Error('Synthetic loopback scope required');
  const summary='Synthetic summary visible only with explicit delegation';
  const staff=await browser.newContext({serviceWorkers:'block'}),owner=await browser.newContext({serviceWorkers:'block'}),delegate=await browser.newContext({serviceWorkers:'block'});
  const base='/api/ui/portal/requests/'+id, staffBase='/api/ui/pbc-requests/'+id+'/native-delegation-permits', ownerBase=base+'/delegations';
  const build=resolve('dist/ui/browser');
  const actualPosts:string[]=[];
  const pending:Record<string,{id:string;hash:string}>={};
  let permitId='',delegationId='',lost=false,verified=false,delegateRead=false,revoked=false;
  try{
    for(const [ctx,suffix] of [[staff,'STAFF_COOKIE'],[owner,'OWNER_COOKIE'],[delegate,'DELEGATE_COOKIE']] as const){
      const raw=env(suffix);
      const pick=(name:string)=>raw.split(/;\s*/).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
      const auth=ctx===staff?'auditsphere_session':'auditsphere_portal_session';
      const csrf=ctx===staff?'XSRF-TOKEN':'auditsphere_portal_csrf';
      const a=pick(auth),s=pick(csrf);
      if(!a||!s)throw new Error('Exact synthetic session and CSRF are required');
      await ctx.addCookies([{name:auth,value:a,url:origin,httpOnly:true},{name:csrf,value:s,url:origin,httpOnly:false}]);
      await ctx.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url()),path=u.pathname;
        if(u.origin!==origin)return route.abort();
        if(path.startsWith('/api/')){
          if(req.method()==='POST'){
            const action=ctx===staff&&[staffBase,staffBase+'/preview'].includes(path)?'PERMIT':
              ctx===owner&&[ownerBase,ownerBase+'/preview'].includes(path)?'DELEGATE':
              ctx===owner&&delegationId&&[ownerBase+'/'+delegationId+'/revoke',ownerBase+'/'+delegationId+'/revoke/preview'].includes(path)?'REVOKE':null;
            expect(action).not.toBeNull();
            if(!action)return route.abort();
            actualPosts.push(path);
            const preview=path.endsWith('/preview'),body=req.postDataJSON();
            if(action==='PERMIT')expect(body).toMatchObject({membershipId:member,summary});
            if(action==='DELEGATE')expect(body).toMatchObject({userId:user,permitId});
            if(preview)expect(body).toMatchObject({reviewed:false,requestId:expect.stringMatching(guid)});
            else expect(body).toMatchObject({reviewed:true,requestId:pending[action]?.id,expectedRequestHash:pending[action]?.hash,reviewBasis:expect.stringMatching(/^[a-f0-9]{64}$/)});
            const r=await route.fetch({maxRetries:0,maxRedirects:0});
            expect(r.ok()).toBe(true);
            const data=await r.json();
            if(preview){
              expect(data.value).toMatchObject({pbcRequestId:id,requestId:body.requestId,action,canProceed:true,blockers:[],requestHash:expect.stringMatching(/^[a-f0-9]{64}$/)});
              pending[action]={id:data.value.requestId,hash:data.value.requestHash};
            }else if(action==='PERMIT'){
              expect(data.value).toMatch(guid);permitId=data.value;
            }else if(action==='DELEGATE'){
              expect(lost).toBe(false);expect(data.value).toMatch(guid);delegationId=data.value;lost=true;
              return route.abort();
            }else{expect(data.value).toBe(true);revoked=true;}
            return route.fulfill({response:r});
          }
          if(ctx===delegate){
            expect(req.method()).toBe('GET');
            expect(path===base||!path.startsWith(base+'/')).toBe(true);
            if(path===base){
              const res=await route.fetch({maxRetries:0,maxRedirects:0});
              if(revoked)expect(res.status()).toBe(403);
              else{
                expect(res.ok()).toBe(true);
                const payload=await res.json();
                expect(payload).toEqual({nativeTextDelegatedSummaryOnly:true,id,summary,dueDate:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)});
                delegateRead=true;
              }
              return route.fulfill({response:res});
            }
          }
          if(ctx===owner&&lost&&!verified&&path===ownerBase+'/receipts/'+pending['DELEGATE']?.id){
            expect(u.searchParams.get('requestHash')).toBe(pending['DELEGATE'].hash);
            const res=await route.fetch({maxRetries:0,maxRedirects:0});
            expect(await res.json()).toMatchObject({found:true,receipt:{action:'DELEGATE',permitId,delegationId,requestHash:pending['DELEGATE'].hash}});
            verified=true;return route.fulfill({response:res});
          }
          return route.continue();
        }
        if(!path.startsWith('/ui/'))return route.continue();
        const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
        return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
      });
    }
    const reviewer=await staff.newPage();await reviewer.goto(origin+'/ui/app/engagements/'+engagement+'/pbc/portal-text');
    const staffPanel=reviewer.locator('[data-request-id="'+id+'"]').getByRole('region',{name:'Summary-only delegation'});
    await staffPanel.getByLabel('Named summary recipient').selectOption(member);
    await staffPanel.getByLabel('Summary to share').fill(summary);
    await staffPanel.getByRole('button',{name:'Preview summary permit'}).click();
    await staffPanel.getByRole('checkbox',{name:'I reviewed the exact recipient and scope.'}).check();
    await staffPanel.getByRole('button',{name:'Confirm reviewed permit'}).click();
    await expect.poll(()=>permitId).toMatch(guid);

    const original=await owner.newPage();await original.goto(origin+'/ui/portal/text-requests/'+id);
    const ownerPanel=original.getByRole('region',{name:'Summary-only delegation'});
    await ownerPanel.locator('[data-permit-id="'+permitId+'"]').getByRole('button',{name:'Preview this summary delegation'}).click();
    await ownerPanel.getByRole('checkbox',{name:'I reviewed the exact recipient and scope.'}).check();
    await ownerPanel.getByRole('button',{name:'Confirm reviewed summary access'}).click();
    await expect.poll(()=>lost).toBe(true);
    await ownerPanel.getByRole('button',{name:'Check original summary access receipt'}).click();
    await expect.poll(()=>verified).toBe(true);

    const secondary=await delegate.newPage();await secondary.goto(origin+'/ui/portal');
    const section=secondary.getByRole('region',{name:'Delegated request summaries'});
    await section.getByRole('link',{name:summary,exact:true}).click();
    await expect(secondary.getByRole('region',{name:'Approved delegated summary'}).getByText(summary,{exact:true})).toBeVisible();
    await expect(secondary.getByText('Text conversation',{exact:true})).toHaveCount(0);
    await expect(secondary.getByRole('button',{name:/reply|upload|delegate/i})).toHaveCount(0);
    expect(delegateRead).toBe(true);

    await ownerPanel.locator('[data-delegation-id="'+delegationId+'"]').getByRole('button',{name:'Preview revoking summary access'}).click();
    await ownerPanel.getByRole('checkbox',{name:'I reviewed the exact recipient and scope.'}).check();
    await ownerPanel.getByRole('button',{name:'Confirm reviewed revocation'}).click();
    await expect.poll(()=>revoked).toBe(true);
    await secondary.reload();
    await expect(secondary.getByText(summary,{exact:true})).toHaveCount(0);
    await secondary.goto(origin+'/ui/portal');
    await expect(secondary.getByRole('region',{name:'Financial packages for management review'})).toBeVisible();
    await expect(secondary.getByRole('link',{name:summary,exact:true})).toHaveCount(0);
    expect(actualPosts).toEqual([staffBase+'/preview',staffBase,ownerBase+'/preview',ownerBase,
      ownerBase+'/'+delegationId+'/revoke/preview',ownerBase+'/'+delegationId+'/revoke']);
  }finally{await Promise.all([staff.close(),owner.close(),delegate.close()]);}
});

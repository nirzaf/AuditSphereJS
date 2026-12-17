import { expect, test, type Browser, type Route } from '@playwright/test';
import { resolve, sep } from 'node:path';

const env=(key:string)=>process.env['NATIVE_BOOKED_SOURCE_'+key]??'';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const flags={nativeZeroOpeningBookedSourceOnly:true,openingVerified:false,statementExternallyVerified:false,canDispatch:false};
async function session(browser:Browser,role:string,read:(route:Route,u:URL)=>Promise<unknown>){
  const origin=env('ORIGIN'),raw=env(role+'_COOKIE');
  const auth=raw.split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
  const csrf=raw.split(/;\s*/).find(x=>x.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!auth||!csrf)throw new Error('Exact signed-in synthetic staff fixtures required.');
  const ctx=await browser.newContext({serviceWorkers:'block'}),build=resolve('dist/ui/browser');
  await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:csrf,url:origin,httpOnly:false}]);
  await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==origin)return route.abort();
    if(u.pathname.startsWith('/api/')){await read(route,u);return;}
    if(!u.pathname.startsWith('/ui/'))return route.continue();
    const file=resolve(build,req.isNavigationRequest()?'index.html':u.pathname.slice(4));
    return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
  });
  return ctx;
}
test('separately approves a genuine current booked amount and reads only the two scoped original source routes',async({browser})=>{
  test.setTimeout(90_000);
  const origin=env('ORIGIN'),engagementId=env('ENGAGEMENT_ID'),recon=env('RECONCILIATION_ID');
  expect([engagementId,recon].every(v=>uuid.test(v))).toBe(true);
  const amount=env('BOOKED_AMOUNT')||'100000.000000';
  const root='/api/ui/engagements/'+engagementId, a=root+'/native-bank-source-approvals', book=root+'/confirmations/bank-sources';
  const ui=origin+'/ui/app/engagements/'+engagementId+'/audit-fieldwork/';
  const purpose='Synthetic independent approval of the exact recorded booked amount only.';
  let lost=false,recovered=false,authorizedId='',requestId='',requestHash='',reviewBasis='';
  let readList=false,readDetail=false,viewing=false,inspecting=false,sourceSnapshot='',makerId='',makerEpoch='',viewerId='';
  const posts:string[]=[];
  const approver=await session(browser,'APPROVER',async(route,u)=>{
    const req=route.request();
    if(u.pathname==='/api/ui/session'){
      const res=await route.fetch({maxRetries:0,maxRedirects:0});expect(res.ok()).toBe(true);
      expect(req.method()).toBe('GET');expect(u.search).toBe('');
      const actor=await res.json();expect(actor.staff).toBe(true);expect(actor.userId).toMatch(uuid);expect(actor.generation).toMatch(/^(?:0|[1-9]\d{0,18})$/);
      if(makerId){expect(actor.userId).toBe(makerId);expect(actor.generation).toBe(makerEpoch);}
      makerId=actor.userId;makerEpoch=actor.generation;return route.fulfill({response:res});
    }
    if(u.pathname===a||u.pathname.startsWith(a+'/')){
      const res=await route.fetch({maxRetries:0,maxRedirects:0});expect(res.ok()).toBe(true);
      const raw=await res.json();
      if(req.method()==='GET'){
        if(u.pathname.includes('/receipts/')){
          expect(u.pathname).toBe(a+'/receipts/'+requestId);expect([...u.searchParams]).toEqual([['requestHash',requestHash]]);
          expect(raw).toMatchObject({found:true,receipt:{...flags,id:authorizedId,actorUserId:makerId,actorEpoch:makerEpoch,
            reconciliationId:recon,engagementId,requestId,requestHash,reviewBasis}});
          recovered=true;
        }else expect(raw).toMatchObject({...flags,canApprove:true,engagementId});
      }else{
        expect(req.method()).toBe('POST');expect([a+'/preview',a+'/actions']).toContain(u.pathname);posts.push(u.pathname);
        const input=req.postDataJSON(),value=raw.value;
        expect(input).toMatchObject({reconciliationId:recon,reason:purpose});
        expect(value).toMatchObject({...flags,reconciliationId:recon,engagementId});
        if(u.pathname.endsWith('/preview')){
          expect(input.reviewed).toBeUndefined();expect(input.expectedRequestHash).toBeUndefined();
          expect(value.candidate).toMatchObject({reconciliationId:recon,bookedAmount:amount,currency:'QAR',snapshotSha256:expect.stringMatching(/^[0-9a-f]{64}$/)});
          ({requestId,requestHash,reviewBasis}=value);
          sourceSnapshot=value.candidate.snapshotSha256;
        }else{
          expect(input).toMatchObject({reviewed:true,requestId,reviewBasis,expectedRequestHash:requestHash});
          expect(value).toMatchObject({actorUserId:makerId,actorEpoch:makerEpoch,requestId,requestHash,id:expect.stringMatching(uuid)});
          expect(lost).toBe(false);authorizedId=value.id;lost=true;return route.abort();
        }
      }
      return route.fulfill({response:res});
    }
    expect(req.method()).toBe('GET');
    if(u.pathname===root){
      expect([...u.searchParams.entries()]).toEqual([['holdPage','0'],['holdPageSize','10']]);
      return route.continue();
    }
    expect(u.pathname.startsWith(root)).toBe(false);
    return route.continue();
  });
  const reader=await session(browser,'PREPARER',async(route,u)=>{
    const req=route.request();expect(req.method()).toBe('GET');
    if(u.pathname==='/api/ui/session'){
      const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
      expect(u.search).toBe('');const actor=await r.json();expect(actor.staff).toBe(true);expect(actor.userId).toMatch(uuid);
      if(viewerId)expect(actor.userId).toBe(viewerId);viewerId=actor.userId;return route.fulfill({response:r});
    }
    if(u.pathname===a){
      const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
      expect(await r.json()).toMatchObject({...flags,engagementId,canRead:true,canApprove:false,candidates:[]});
      return route.fulfill({response:r});
    }
    if(u.pathname===book||u.pathname===book+'/'+recon){
      expect(viewerId).toMatch(uuid);
      if(u.pathname===book){expect(viewing).toBe(true);expect([...u.searchParams]).toEqual([['page','0'],['pageSize','5']]);}
      else {expect(inspecting&&readList).toBe(true);expect(u.search).toBe('');}
      const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
      const src=await r.json();
      if(u.pathname===book){
        expect(viewing).toBe(true);expect(u.searchParams.get('page')).toBe('0');expect(u.searchParams.get('pageSize')).toBe('5');
        expect(src).toMatchObject({...flags,engagementId,page:0,pageSize:5});
        expect(src.sources).toContainEqual(expect.objectContaining({reconciliationId:recon,bookedAmount:amount,snapshotSha256:sourceSnapshot,eligible:true}));
        readList=true;
      }else{
        expect(readList).toBe(true);
        expect(src).toMatchObject({...flags,reconciliationId:recon,bookedAmount:amount,currency:'QAR',snapshotSha256:sourceSnapshot,eligible:true});
        readDetail=true;
      }
      return route.fulfill({response:r});
    }
    if(u.pathname===root){
      expect([...u.searchParams.entries()]).toEqual([['holdPage','0'],['holdPageSize','10']]);
      return route.continue();
    }
    expect(u.pathname.startsWith(root)).toBe(false);
    return route.continue();
  });
  try{
    const reviewer=await approver.newPage();await reviewer.goto(ui+'bank-booked-source-approval');
    const candidate=reviewer.locator('[data-reconciliation-id="'+recon+'"]');
    await candidate.getByLabel('Independent booked-source approval reason').fill(purpose);
    await candidate.getByRole('button',{name:'Preview booked-source approval'}).click();
    await expect(reviewer.getByRole('button',{name:'Approve booked amount source'})).toBeDisabled();
    await reviewer.getByRole('checkbox',{name:/I reviewed this exact booked amount/}).check();
    await reviewer.getByRole('button',{name:'Approve booked amount source'}).click();
    await expect.poll(()=>lost).toBe(true);
    await reviewer.getByRole('button',{name:'Check original booked-source receipt'}).click();
    await expect(reviewer.getByText('Verified the original booked-source approval receipt.')).toBeVisible();
    expect(recovered).toBe(true);

    const p=await reader.newPage();await p.goto(ui+'bank-booked-sources');
    const load=p.getByRole('button',{name:'Load approved booked sources'});
    await expect(load).toBeVisible();expect(readList).toBe(false);expect(readDetail).toBe(false);
    viewing=true;await load.click();
    const exact=p.locator('[data-reconciliation-id="'+recon+'"]');
    await expect(exact).toBeVisible();
    await expect(p.getByRole('region',{name:'Exact booked amount'})).toHaveCount(0);
    expect(readDetail).toBe(false);
    inspecting=true;await exact.getByRole('button',{name:/Inspect booked amount/}).click();
    await expect(p.getByRole('region',{name:'Exact booked amount'})).toContainText(amount+' QAR');
    await expect(p.getByText(/external origin are not verified/)).toBeVisible();
    await expect(p.getByRole('button',{name:/create confirmation|send|dispatch/i})).toHaveCount(0);
    expect(readList&&readDetail).toBe(true);
    expect(viewerId).toMatch(uuid);expect(makerId).toMatch(uuid);expect(viewerId).not.toBe(makerId);
    expect(posts).toEqual([a+'/preview',a+'/actions']);
  }finally{await Promise.all([approver.close(),reader.close()]);}
});

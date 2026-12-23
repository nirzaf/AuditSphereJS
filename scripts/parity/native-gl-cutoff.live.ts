import { expect, test, type Browser, type Route } from '@playwright/test';
import { resolve, sep } from 'node:path';

const env = (k: string) => process.env['NATIVE_GL_CUTOFF_' + k] ?? '';
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const marker = {nativeGlCutOffOnly:true,documentArtifactVerified:false,shippingEvidenceAvailable:false,
  balancesReconciled:false,cutOffClearanceAvailable:false};
async function session(browser: Browser, role: string, api: (route: Route,u: URL)=>Promise<unknown>) {
  const origin = env('ORIGIN'), raw = env(role + '_COOKIE');
  const auth = raw.split(/;\s*/).find(x => x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
  const xsrf = raw.split(/;\s*/).find(x => x.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !auth || !xsrf) throw new Error('Exact live synthetic session needed.');
  const ctx = await browser.newContext({serviceWorkers:'block'}), build = resolve('dist/ui/browser');
  await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:xsrf,url:origin,httpOnly:false}]);
  await ctx.route('**/*',async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin !== origin) return route.abort();
    if (u.pathname.startsWith('/api/')) { await api(route,u); return; }
    if (!u.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(build,req.isNavigationRequest()?'index.html':u.pathname.slice(4));
    if (!file.startsWith(build+sep)) return route.abort();
    return route.fulfill({path:file});
  });
  return ctx;
}
test('uses an independently reviewed real GL selection, retains one date discrepancy, and recovers the lost ACK without resending',async({browser})=>{
  test.setTimeout(90_000);
  const origin=env('ORIGIN'), engagementId=env('ENGAGEMENT_ID'), selectionId=env('SELECTION_ID'), itemId=env('SELECTION_ITEM_ID');
  expect([engagementId,selectionId,itemId].every(x=>guid.test(x))).toBe(true);
  const root='/api/ui/engagements/'+engagementId+'/native-gl-cutoff';
  const execute='/api/ui/selection-items/'+itemId+'/cut-off-test';
  const path=origin+'/ui/app/engagements/'+engagementId+'/audit-fieldwork/gl-transaction-cutoff';
  const dates={periodEndDate:'2026-12-31',transactionDate:'2026-12-31',documentDate:'2027-01-02'};
  const expectedWork='Synthetic check of the imported document date against the booked period end.';
  let reviewerActor='', makerActor='', requestId='', requestHash='', expectedRef='', cutOffTestId='', lost=false, recovered=false;
  const posts:string[]=[];
  const sessions=new Map<string,{userId:string;generation:string}>();
  const preview=new Map<string,{requestId:string;requestHash:string;reviewBasis:string;fields:unknown}>();
  let selectionDigest='',selectedRowId='',selectedJournalId='',retained=false;
  const onApi=(role:'REVIEWER'|'PREPARER')=>async(route:Route,u:URL)=>{
    const req=route.request(), endpoint=u.pathname;
    if(endpoint==='/api/ui/session'){
      expect(req.method()).toBe('GET');expect(u.search).toBe('');
      const r=await route.fetch({maxRetries:0,maxRedirects:0});expect(r.ok()).toBe(true);
      const a=await r.json();expect(a.staff).toBe(true);expect(a.userId).toMatch(guid);expect(a.generation).toMatch(/^(?:0|[1-9]\d{0,18})$/);
      const exact={userId:a.userId as string,generation:a.generation as string};
      if(sessions.has(role))expect(exact).toEqual(sessions.get(role));else sessions.set(role,exact);
      return route.fulfill({response:r});
    }
    const actor=sessions.get(role);if(!actor)throw new Error('Signed-in fixture staff scope not established.');
    if (req.method()==='GET' && endpoint===root) {
      const res=await route.fetch({maxRetries:0,maxRedirects:0}); expect(res.ok()).toBe(true);
      const data=await res.json(); expect(data).toMatchObject({...marker,engagementId});
      expect(u.search).toBe('');
      const s=data.selections.find((s:{selectionId:string})=>s.selectionId===selectionId);
      expect(s?.tolerableMisstatement).toBe('1.000000');
      expect(s?.sourceDigest).toMatch(/^[0-9a-f]{64}$/);
      if(selectionDigest)expect(s.sourceDigest).toBe(selectionDigest);else selectionDigest=s.sourceDigest;
      if (s.status==='REVIEWED') {
        const row=s.items.find((i:{selectionItemId:string})=>i.selectionItemId===itemId);
        expect(row).toMatchObject({...dates,signedAmount:'99999.000000',evidenceReferences:[expect.any(String)]});
        expect(row.sourceRowId).toMatch(guid);expect(row.journalId).toMatch(guid);
        if(selectedRowId){expect(row.sourceRowId).toBe(selectedRowId);expect(row.journalId).toBe(selectedJournalId);expect(row.evidenceReferences[0]).toBe(expectedRef);}
        else{selectedRowId=row.sourceRowId;selectedJournalId=row.journalId;expectedRef=row.evidenceReferences[0];}
        if(row.cutOff){expect(row.cutOff).toMatchObject({cutOffTestId,selectionItemId:itemId,isCutOffException:true,revision:1});retained=true;}
      }
      return route.fulfill({response:res});
    }
    if (req.method()==='GET' && endpoint.startsWith(root+'/receipts/')) {
      const res=await route.fetch({maxRetries:0,maxRedirects:0}); expect(res.ok()).toBe(true);
      const body=await res.json(), exact=preview.get(role);expect(body.found).toBe(true);expect(exact).toBeDefined();
      expect(endpoint).toBe(root+'/receipts/'+exact?.requestId);
      expect([...u.searchParams]).toEqual([['requestHash',exact?.requestHash]]);
      expect(body.receipt).toMatchObject({actorUserId:actor.userId,actorEpoch:actor.generation,reviewBasis:exact?.reviewBasis,
        requestId:exact?.requestId,requestHash:exact?.requestHash,sourceDigest:selectionDigest});
      if (role==='REVIEWER') {
        expect(body.receipt).toMatchObject({...marker,status:'REVIEWED',action:'REVIEW_SELECTION',selectionId,actorUserId:expect.stringMatching(guid)});
        reviewerActor=body.receipt.actorUserId;
      } else {
        expect(u.searchParams.get('requestHash')).toBe(requestHash);
        expect(body.receipt).toMatchObject({...marker,status:'RECORDED',action:'RECORD_CUTOFF',requestId,requestHash,selectionId,
          selectionItemId:itemId,cutOffTestId,actorUserId:expect.stringMatching(guid)});
        makerActor=body.receipt.actorUserId; recovered=true;
      }
      return route.fulfill({response:res});
    }
    if (req.method()==='GET') {
      if (endpoint.endsWith('/fieldwork')||endpoint.endsWith('/audit-plan')) throw new Error('Broad fieldwork/plan reads are not allowed here.');
      return route.continue();
    }
    expect(req.method()).toBe('POST');
    expect(role==='REVIEWER'?[root+'/preview',root+'/actions']:[root+'/preview',execute]).toContain(endpoint);
    posts.push(role+':'+endpoint);
    const body=req.postDataJSON();
    const r=await route.fetch({maxRetries:0,maxRedirects:0}); expect(r.ok()).toBe(true);
    const value=(await r.json()).value;
    expect(value).toMatchObject(marker);
    if (endpoint.endsWith('/preview')) {
      expect(body.reviewed).toBeUndefined();expect(body.expectedRequestHash).toBeUndefined();
      expect(value).toMatchObject({requestId:body.requestId,engagementId,reviewBasis:expect.stringMatching(/^[0-9a-f]{64}$/),
        requestHash:expect.stringMatching(/^[0-9a-f]{64}$/)});
      expect(preview.has(role)).toBe(false);
      preview.set(role,{requestId:value.requestId,requestHash:value.requestHash,reviewBasis:value.reviewBasis,fields:body.fields});
      if (role==='PREPARER') {
        expect(body.fields).toMatchObject({...dates,selectionItemId:itemId,shipReceiveDate:null,expectedRevision:0,
          workPerformed:expectedWork,evidenceReferences:[expectedRef]});
        expect(value.cutOff).toMatchObject({...dates,selectionItemId:itemId,isCutOffException:true,periodEndIndicator:'BEFORE_PERIOD_END',
          evidenceReferences:[expectedRef],revision:1});
        requestId=body.requestId; requestHash=value.requestHash;
      } else expect(body).toMatchObject({action:'REVIEW_SELECTION',fields:{selectionId,decision:'REVIEWED'}});
    } else if (role==='PREPARER') {
      expect(body.reviewBasis).toBe(preview.get(role)?.reviewBasis);
      expect(body).toMatchObject({...dates,shipReceiveDate:null,expectedRevision:0,requestId,expectedRequestHash:requestHash,reviewed:true,
        workPerformed:expectedWork,evidenceReferences:[expectedRef]});
      expect(value).toMatchObject({selectionItemId:itemId,periodEndIndicator:'BEFORE_PERIOD_END',isCutOffException:true,
        revision:1,cutOffTestId:expect.stringMatching(guid)});
      cutOffTestId=value.cutOffTestId; expect(lost).toBe(false); lost=true;
      return route.abort();
    } else {
      const exact=preview.get(role);expect(exact).toBeDefined();
      expect(body).toMatchObject({action:'REVIEW_SELECTION',reviewed:true,requestId:exact?.requestId,
        expectedRequestHash:exact?.requestHash,reviewBasis:exact?.reviewBasis,fields:exact?.fields});
    }
    return route.fulfill({response:r});
  };
  const reviewer=await session(browser,'REVIEWER',onApi('REVIEWER')), maker=await session(browser,'PREPARER',onApi('PREPARER'));
  try {
    const r=await reviewer.newPage(); await r.goto(path);
    const sel=r.locator('[data-selection-id="'+selectionId+'"]');
    await expect(sel).toContainText('Tolerable misstatement 1.000000');
    await sel.getByLabel('Independent transaction selection review conclusion').fill('Synthetic independent review of exact selected GL transaction.');
    await sel.getByRole('button',{name:'Preview transaction selection review'}).click();
    await expect(r.getByRole('button',{name:'Approve this transaction selection'})).toBeDisabled();
    await r.getByRole('checkbox',{name:/I reviewed this exact GL source/}).check();
    await r.getByRole('button',{name:'Approve this transaction selection'}).click();
    await expect(sel).toContainText('Selection REVIEWED');
    expect(reviewerActor).toMatch(guid);
    const m=await maker.newPage(); await m.goto(path);
    const row=m.locator('[data-selection-item-id="'+itemId+'"]');
    await row.getByRole('button',{name:'Open date-only cut-off'}).click();
    await m.getByLabel('Cut-off work performed').fill(expectedWork);
    await m.getByRole('button',{name:'Preview date-only cut-off'}).click();
    await expect(m.getByText('These imported dates cross the reporting period end.',{exact:true})).toBeVisible();
    await expect(m.getByRole('button',{name:'Record exact date-only cut-off'})).toBeDisabled();
    await m.getByRole('checkbox',{name:/I reviewed this exact GL source/}).check();
    await m.getByRole('button',{name:'Record exact date-only cut-off'}).click();
    await expect.poll(()=>lost).toBe(true);
    await m.getByRole('button',{name:'Check original GL workflow receipt'}).click();
    await expect(m.getByText('Verified the original date-only cut-off receipt.',{exact:true})).toBeVisible();
    await expect(row).toContainText('Date discrepancy recorded');
    expect(recovered&&retained).toBe(true);
    expect(makerActor).not.toBe(reviewerActor);
    expect(posts).toEqual(['REVIEWER:'+root+'/preview','REVIEWER:'+root+'/actions','PREPARER:'+root+'/preview','PREPARER:'+execute]);
  } finally { await Promise.all([reviewer.close(),maker.close()]); }
});

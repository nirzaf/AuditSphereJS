import { expect, test } from '@playwright/test';
import { bankBrowser, bankFixture, fixtureGuid } from './native-bank-browser-fixture.ts';

test('records exact approved closing controls and independently approves the original scoped comparison', async ({browser}) => {
  test.setTimeout(90_000);
  const origin = bankFixture('ORIGIN'), engagementId = bankFixture('ENGAGEMENT_ID'), asOfDate = bankFixture('AS_OF_DATE');
  const ledgerScheduleId = bankFixture('LEDGER_SCHEDULE_ID'), statementScheduleId = bankFixture('STATEMENT_SCHEDULE_ID');
  expect([ledgerScheduleId, statementScheduleId].every(id => fixtureGuid.test(id))).toBe(true);
  expect(ledgerScheduleId).not.toBe(statementScheduleId);
  const api = '/api/ui/engagements/' + engagementId + '/fieldwork/bank-reconciliations';
  const href = origin + '/ui/app/engagements/' + engagementId + '/audit-fieldwork/bank-closing-controls';
  const scope = { nativeBankReconciliationOnly:true, openingVerified:false, statementExternallyVerified:false, bankConfirmationEligible:false };
  const totals = { currency:'QAR', ledgerBalance:'100000.000000', statementBalance:'100000.000000',
    residual:'0.000000', timingItemTotal:'0.000000', proposedCorrectionTotal:'0.000000' };
  let requestId = '', requestHash = '', recon = '', makerActor = '', reviewerActor = '', lost = false, recovered = false;
  const posts: string[] = [], reads = new Set<string>();
  let orderedItems: unknown[]|null=null;
  const maker = await bankBrowser(browser, 'PREPARER', async (route, url, actorSession) => {
    const req = route.request();
    if(url.pathname==='/api/ui/engagements/'+engagementId+'/native-bank-schedules'){
      expect(req.method()).toBe('GET');expect(url.search).toBe('');return route.continue();
    }
    expect(url.pathname===api||url.pathname.startsWith(api+'/')).toBe(true);
    const path = url.pathname.slice(api.length);
    if (req.method() === 'GET') {
      expect(['/command-state', '/receipts/' + requestId]).toContain(path);
      const res = await route.fetch({maxRedirects:0,maxRetries:0}); expect(res.ok()).toBe(true);
      const raw = await res.json();
      if (path.startsWith('/receipts/')) {
        expect([...url.searchParams]).toEqual([['requestHash',requestHash],['action','CREATE']]);
        expect(raw).toMatchObject({found:true,receipt:{...scope, requestId, requestHash, bankReconciliationId:recon, actorId:makerActor,actorEpoch:actorSession.generation,
          result:{...totals,status:'RECONCILED',procedureId:null,ledgerScheduleId,statementScheduleId}}});
        recovered = true;
      } else {
        expect(url.search).toBe('');
        expect(raw).toMatchObject({...scope,engagementId});
        if(raw.canCreate){
          const selected=(id:string)=>raw.sources.find((s:{id:string})=>s.id===id)?.reconciliationItems;
          const ledger=selected(ledgerScheduleId), statement=selected(statementScheduleId);
          expect(ledger?.length).toBeGreaterThan(0);expect(statement?.length).toBeGreaterThan(0);
          orderedItems=[...ledger,...statement];
        }
      }
      return route.fulfill({response:res});
    }
    expect(req.method()).toBe('POST'); expect(['/create/preview','/create']).toContain(path); posts.push(path);
    const body = req.postDataJSON();
    expect(orderedItems).not.toBeNull();expect(body.create.items).toEqual(orderedItems);
    expect(body.create).toMatchObject({procedureId:null,ledgerScheduleId,statementScheduleId,asOfDate});
    expect(body.create.items.map((item:{itemType:string}) => item.itemType)).toEqual(
      [...body.create.items.filter((item:{itemType:string})=>item.itemType==='LEDGER').map(()=> 'LEDGER'),
        ...body.create.items.filter((item:{itemType:string})=>item.itemType==='STATEMENT').map(()=> 'STATEMENT')]);
    expect(body.create.items.some((item:{itemType:string}) => item.itemType === 'LEDGER')).toBe(true);
    expect(body.create.items.some((item:{itemType:string}) => item.itemType === 'STATEMENT')).toBe(true);
    const res = await route.fetch({maxRedirects:0,maxRetries:0}); expect(res.ok()).toBe(true);
    const value = (await res.json()).value;
    if (path.endsWith('/preview')) {
      expect(body.reviewed).toBeUndefined(); expect(body.expectedRequestHash).toBeUndefined();
      expect(value).toMatchObject({...scope,canProceed:true,action:'CREATE',calculated:{...totals,status:'RECONCILED'}});
      requestId = value.requestId; requestHash = value.requestHash;
      return route.fulfill({response:res});
    }
    expect(body).toMatchObject({requestId,expectedRequestHash:requestHash,reviewed:true});
    expect(value).toMatchObject({...scope,requestId,requestHash,result:{...totals,status:'RECONCILED',procedureId:null,ledgerScheduleId,statementScheduleId}});
    expect(lost).toBe(false);expect(value.actorId).toBe(actorSession.userId);expect(value.actorEpoch).toBe(actorSession.generation);
    recon = value.bankReconciliationId; makerActor = value.actorId;
    expect(fixtureGuid.test(recon)).toBe(true);
    lost = true;
    return route.abort();
  });
  const reviewer = await bankBrowser(browser, 'REVIEWER', async (route, url, actorSession) => {
    const req = route.request();
    if(url.pathname==='/api/ui/engagements/'+engagementId+'/native-bank-schedules'){
      expect(req.method()).toBe('GET');expect(url.search).toBe('');return route.continue();
    }
    expect(url.pathname===api||url.pathname.startsWith(api+'/')).toBe(true);
    const path = url.pathname.slice(api.length);
    const res = await route.fetch({maxRedirects:0,maxRetries:0}); expect(res.ok()).toBe(true);
    const data = await res.json();
    if (req.method() === 'GET') {
      expect(['','/command-state','/' + recon]).toContain(path);
      expect(data).toMatchObject(scope); reads.add(path);
      if(path==='')expect([...url.searchParams]).toEqual([['offset','0'],['limit','25']]);
      if(path==='/command-state')expect([[],[['reconciliationId',recon]]]).toContainEqual([...url.searchParams]);
      if(path==='/'+recon)expect([...url.searchParams]).toEqual([['offset','0'],['limit','100']]);
      if (path === '/' + recon) expect(data).toMatchObject({ledgerScheduleId,statementScheduleId,reconciliation:{id:recon,...totals}});
    } else {
      expect(req.method()).toBe('POST');
      expect(['/' + recon + '/review/preview','/' + recon + '/review']).toContain(path);
      posts.push(path);
      expect(req.postDataJSON().review).toMatchObject({reconciliationId:recon,decision:'APPROVED'});
      expect(data.value).toMatchObject(scope);
      if (!path.endsWith('/preview')) {
        expect(data.value.result).toMatchObject({...totals,status:'APPROVED',id:recon,createdByUserId:makerActor});
        expect(data.value.actorId).toBe(actorSession.userId);expect(data.value.actorEpoch).toBe(actorSession.generation);
        reviewerActor = data.value.actorId;
      }
    }
    return route.fulfill({response:res});
  });
  try {
    const m = await maker.newPage(); await m.goto(href);
    await m.getByRole('button',{name:'Open closing comparisons'}).click();
    await m.getByLabel('Independently approved ledger source').selectOption(ledgerScheduleId);
    await m.getByLabel('Independently approved supplied statement').selectOption(statementScheduleId);
    await m.getByRole('button',{name:'Preview exact closing comparison'}).click();
    await m.getByRole('checkbox',{name:/I reviewed the exact closing comparison/}).check();
    await m.getByRole('button',{name:'Record reviewed closing comparison'}).click();
    await expect.poll(() => lost).toBe(true);
    await m.getByRole('button',{name:'Check original closing-comparison receipt'}).click();
    await expect(m.getByText('Verified the original closing-comparison receipt.',{exact:true})).toBeVisible();

    const r = await reviewer.newPage(); await r.goto(href);
    await r.getByRole('button',{name:'Open closing comparisons'}).click();
    await r.locator('[data-reconciliation-id="' + recon + '"]').getByRole('button').click();
    await r.getByLabel('Independent closing-comparison review conclusion').fill('Synthetic review: closing controls match; opening and bank origin not verified.');
    await r.getByRole('button',{name:'Preview independent closing review'}).click();
    await r.getByRole('checkbox',{name:/I reviewed the exact closing comparison/}).check();
    await r.getByRole('button',{name:'Record independent closing approval'}).click();
    await expect(r.getByText('Verified the independent closing approval receipt.',{exact:true})).toBeVisible();
    await expect(r.getByRole('region',{name:'Exact retained closing comparison'})).toContainText('APPROVED');
    await expect(r.locator('[data-reconciliation-id="' + recon + '"]').getByRole('button')).toContainText('APPROVED');
    expect(recovered).toBe(true);
    expect(reviewerActor).not.toBe(makerActor);
    expect(reads).toEqual(new Set(['','/command-state','/' + recon]));
    expect(posts).toEqual(['/create/preview','/create','/' + recon + '/review/preview','/' + recon + '/review']);
  } finally {
    await Promise.all([maker, reviewer].map(context => context.unrouteAll({behavior:'wait'})));
    await Promise.all([maker.close(),reviewer.close()]);
  }
});

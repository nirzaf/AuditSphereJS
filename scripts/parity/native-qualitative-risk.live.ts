import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('record a qualitative red risk, recover its band acknowledgement, and independently clear before assigning',async ({browser}) => {
  const env = (key: string) => process.env['NATIVE_QUALITATIVE_RISK_' + key] ?? '';
  const origin = env('ORIGIN'), id = env('ENGAGEMENT_ID'), ownerId = env('OWNER_USER_ID'), ownerName = env('OWNER_NAME');
  const cookie = (key: string) => env(key).match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const authorCookie = cookie('AUTHOR_COOKIE'), partnerCookie = cookie('PARTNER_COOKIE');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !ownerId || !ownerName || !authorCookie || !partnerCookie || authorCookie === partnerCookie)
    throw new Error('Two scoped synthetic qualitative risk actors required.');
  const base = '/api/ui/engagements/' + id + '/qualitative-risks';
  const build = resolve('dist/ui/browser');
  const author = await browser.newContext({serviceWorkers:'block'}), partner = await browser.newContext({serviceWorkers:'block'});
  const area = 'Synthetic Chromium exposure 172', description = 'Review operational exposure without any mapped balances.';
  const writes: string[] = [];
  type Proof = {requestId:string; requestHash:string; reviewBasis:string};
  const proofs = new Map<string,Proof>();
  let riskId = '', bandActor = '', bandRecovered = false;
  try {
    for (const [context,value] of [[author,authorCookie],[partner,partnerCookie]] as const) {
      await context.addCookies([{name:'auditsphere_session',value,url:origin,httpOnly:true,sameSite:'Lax'}]);
      await context.route('**/*',async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (request.method() === 'POST') {
          const body = request.postDataJSON();
          const action = url.pathname === base + '/preview' ? body.action :
            url.pathname === '/api/ui/engagements/' + id + '/audit-plan/risks' ? 'CREATE' :
              url.pathname === '/api/ui/risks/' + riskId + '/band' ? 'BAND' :
                url.pathname === '/api/ui/risks/' + riskId + '/partner-review' ? 'PARTNER_REVIEW' :
                  url.pathname === '/api/ui/risks/' + riskId + '/owner' ? 'OWNER' : null;
          if (!action) { writes.push('unexpected'); return route.abort(); }
          const preview = url.pathname.endsWith('/preview');
          expect(context === partner).toBe(action === 'PARTNER_REVIEW');
          writes.push(action + (preview ? ':preview' : ':execute'));
          const response = await route.fetch({maxRetries:0,maxRedirects:0});
          expect(response.ok()).toBe(true);
          const data = await response.json();
          if (preview) {
            expect(data).toMatchObject({nativeQualitativeRisk:true,engagementId:id,requestId:body.requestId,action,canProceed:true});
            expect(data.fields).toEqual(body.fields);
            if (action === 'BAND') {
              expect(data.resultFacts.assessment.band).toBe('RED');
              bandActor = data.resultFacts.assessment.assessedByUserId;
            }
            if (action === 'PARTNER_REVIEW') expect(data.resultFacts.clearance.partnerUserId).not.toBe(bandActor);
            proofs.set(action,data);
          } else {
            const proof = proofs.get(action)!;
            expect(body).toMatchObject({reviewed:true,requestId:proof.requestId,expectedRequestHash:proof.requestHash,reviewBasis:proof.reviewBasis});
            if (action === 'CREATE') {
              expect(data.value).toMatchObject({area,assertion:'Occurrence',status:'IDENTIFIED',significanceDecision:'SIGNIFICANT'});
              riskId = data.value.riskId;
            }
            if (action === 'OWNER') expect(body.ownerUserId).toBe(ownerId);
            if (action === 'BAND') return route.abort();
          }
          return route.fulfill({response});
        }
        const proof = proofs.get('BAND');
        if (proof && url.pathname === base + '/receipts/' + proof.requestId) {
          expect(context).toBe(author);
          expect(url.searchParams.get('requestHash')).toBe(proof.requestHash);
          const response = await route.fetch({maxRetries:0,maxRedirects:0});
          expect(response.ok()).toBe(true);
          expect(await response.json()).toMatchObject({found:true,receipt:{action:'BAND',actorUserId:bandActor,riskId,revision:'2'}});
          bandRecovered = true;
          return route.fulfill({response});
        }
        if (!url.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build,request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({path:file}) : route.abort();
      });
    }
    const link = origin + '/ui/app/engagements/' + id + '/audit-plan/qualitative-risks';
    const a = await author.newPage(), p = await partner.newPage();
    const record = async (page: typeof a) => {
      await page.getByRole('button',{name:'Preview qualitative risk change'}).click();
      await page.getByRole('checkbox',{name:'I reviewed this exact qualitative risk change'}).check();
      await page.getByRole('button',{name:'Record reviewed change'}).click();
    };
    await a.goto(link);
    await a.getByRole('button',{name:'Identify risk',exact:true}).click();
    await a.getByLabel('Area',{exact:true}).fill(area);
    await a.getByLabel('Assertion',{exact:true}).fill('Occurrence');
    await a.getByLabel('Description',{exact:true}).fill(description);
    await a.getByLabel('Drivers',{exact:true}).fill('Synthetic staff-described qualitative drivers');
    await a.getByRole('combobox',{name:'Significance',exact:true}).selectOption('SIGNIFICANT');
    await a.getByLabel('Planned response',{exact:true}).fill('Inspect the scoped synthetic records under an independent review.');
    await record(a);
    const item = a.locator('article').filter({hasText:area});
    await item.getByRole('button',{name:'Assess qualitative band'}).click();
    await a.getByRole('combobox',{name:'Likelihood',exact:true}).selectOption({label:'3'});
    await a.getByRole('combobox',{name:'Magnitude',exact:true}).selectOption({label:'3'});
    await a.getByRole('combobox',{name:'Fraud risk considered',exact:true}).selectOption('no');
    await a.getByRole('combobox',{name:'Critical estimate',exact:true}).selectOption('no');
    await a.getByLabel('Assessment rationale').fill('Qualitative drivers materially increase the need for examination.');
    await record(a);
    await expect(a.getByText('Outcome not confirmed.',{exact:false})).toBeVisible();
    await a.getByRole('button',{name:'Look up qualitative risk receipt'}).click();
    await expect(item.getByText('Qualitative band: RED',{exact:false})).toBeVisible();
    await expect(item.getByRole('button',{name:'Assign owner'})).toHaveCount(0);
    await expect(item.getByRole('button',{name:'Record Partner review'})).toHaveCount(0);
    await p.goto(link);
    const partnerItem = p.locator('article').filter({hasText:area});
    await partnerItem.getByRole('button',{name:'Record Partner review'}).click();
    await p.getByLabel('Partner review note').fill('Independent synthetic Partner review of the active qualitative red assessment.');
    await record(p);
    await expect(partnerItem.getByText('Independent Partner review recorded:',{exact:false})).toBeVisible();
    await a.getByRole('button',{name:'Refresh qualitative risks'}).click();
    await item.getByRole('button',{name:'Assign owner'}).click();
    const owner = a.getByRole('combobox',{name:'Scoped owner'});
    await expect(owner.getByRole('option',{name:new RegExp(ownerName)})).toHaveAttribute('value',ownerId);
    await owner.selectOption(ownerId);
    await expect(owner).toHaveValue(ownerId);
    await record(a);
    await expect(item.getByText('Owner assigned:',{exact:false})).toContainText(ownerId);
    expect(bandRecovered).toBe(true);
    expect(writes).toEqual(['CREATE:preview','CREATE:execute','BAND:preview','BAND:execute','PARTNER_REVIEW:preview','PARTNER_REVIEW:execute','OWNER:preview','OWNER:execute']);
  } finally { await author.close(); await partner.close(); }
});

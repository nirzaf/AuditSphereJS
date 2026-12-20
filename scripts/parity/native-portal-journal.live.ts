import { expect, test, type BrowserContext } from '@playwright/test';
import { resolve,sep } from 'node:path';

test('an authorized publisher seals one draft for a specific portal member; only that client records a signed-in management decision',async({browser})=>{
  const env=(key:string)=>process.env['NATIVE_PORTAL_JOURNAL_'+key]??'';
  const origin=env('ORIGIN'),journalId=env('JOURNAL_ID'),membershipId=env('MEMBERSHIP_ID');
  const value=(raw:string,name:string)=>raw.split(/;\s*/).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
  const staffToken=value(env('STAFF_COOKIE'),'auditsphere_session');
  const portalToken=value(env('CLIENT_COOKIE'),'auditsphere_portal_session');
  const portalCsrf=value(env('CLIENT_CSRF_COOKIE')||env('CLIENT_COOKIE'),'auditsphere_portal_csrf');
  const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!id.test(journalId)||!id.test(membershipId)||
    !staffToken||!portalToken||!portalCsrf) throw new Error('Isolated authenticated staff and portal synthetic journal fixture required.');
  const build=resolve('dist/ui/browser'),staff=await browser.newContext({serviceWorkers:'block'}),
    portal=await browser.newContext({serviceWorkers:'block'});
  const publication='/api/ui/accounting/journals/'+journalId+'/portal-publication';
  const queue='/api/ui/portal/accounting/journals',detail=queue+'/'+journalId;
  const provided=new Map<BrowserContext,string[]>([[staff,[]],[portal,[]]]);
  const unexpected:string[]=[];
  let publicationLost=false,decisionLost=false,publicationRecovered=false,decisionRecovered=false,queueObserved=false;
  let publicationHash='',decisionHash='';
  try{
    await staff.addCookies([{name:'auditsphere_session',value:staffToken,url:origin,httpOnly:true,sameSite:'Lax'}]);
    await portal.addCookies([{name:'auditsphere_portal_session',value:portalToken,url:origin,httpOnly:true,sameSite:'Strict'},
      {name:'auditsphere_portal_csrf',value:portalCsrf,url:origin,httpOnly:false,sameSite:'Strict'}]);
    for(const context of [staff,portal]){
      await context.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url()),path=url.pathname,post=req.method()==='POST',isClient=context===portal;
        if(url.origin!==origin)return route.abort();
        if(path.startsWith('/api/')){
          if(post){
            const limit=isClient?detail:publication;
            provided.get(context)?.push(path);
            if(path!==limit&&path!==limit+'/preview'){unexpected.push(path);return route.abort();}
            const response=await route.fetch({maxRetries:0,maxRedirects:0});
            expect(response.ok()).toBe(true);
            const body=await response.json();
            if(path.endsWith('/preview')){
              expect(body.value.requestHash).toMatch(/^[a-f0-9]{64}$/);
              if(isClient){
                expect(body.value).toMatchObject({decision:'ACCEPTED',evidenceMode:'SIGNED_IN',canProceed:true});
                decisionHash=body.value.requestHash;
              }else{
                expect(body.value).toMatchObject({action:'PUBLISH',journalId,membershipId,snapshot:{journalId,reason:null,evidenceReference:null}});
                publicationHash=body.value.requestHash;
              }
              return route.fulfill({response});
            }
            expect(req.postDataJSON()).toMatchObject({reviewed:true,expectedRequestHash:isClient?decisionHash:publicationHash});
            if(isClient){
              expect(decisionLost).toBe(false);
              expect(body.value).toMatchObject({action:{journalId,requestHash:decisionHash},management:{decision:'ACCEPTED',evidenceMode:'SIGNED_IN'}});
              decisionLost=true;
            }else{
              expect(publicationLost).toBe(false);
              expect(body.value).toMatchObject({action:'PUBLISH',journalId,membershipId,requestHash:publicationHash});
              publicationLost=true;
            }
            return route.abort();
          }
          if(req.method()!=='GET'){unexpected.push(req.method()+':'+path);return route.abort();}
          if(isClient && !(['/api/ui/portal/session','/api/ui/portal/first-sign-in','/api/ui/portal',queue,detail].includes(path)||
            path.startsWith(detail+'/receipts/'))){unexpected.push(path);return route.abort();}
          if(path.startsWith(publication+'/receipts/')||path.startsWith(detail+'/receipts/')||path===queue||path===detail||
            path==='/api/ui/portal'){
            const response=await route.fetch({maxRedirects:0,maxRetries:0});
            expect(response.ok()).toBe(true);
            const body=await response.json();
            if(path.startsWith(publication+'/receipts/')){
              expect(body).toMatchObject({found:true,receipt:{journalId,membershipId,requestHash:publicationHash}});publicationRecovered=true;
            }else if(path.startsWith(detail+'/receipts/')){
              expect(body).toMatchObject({found:true,receipt:{action:{journalId,requestHash:decisionHash},management:{evidenceMode:'SIGNED_IN'}}});decisionRecovered=true;
            }else if(path===queue){
              expect(publicationRecovered).toBe(true);
              expect(body).toMatchObject({nativePublishedJournalOnly:true,items:expect.arrayContaining([expect.objectContaining({id:journalId})])});
              queueObserved=true;
            }else if(path===detail){
              expect(body).toMatchObject({journalId,nativePublishedJournalOnly:true,internalEvidenceAvailable:false,
                reason:null,evidenceReference:null,evidenceMode:'SIGNED_IN',status:'Draft'});
            }else{
              expect(body).toMatchObject({nativeValidatedPackagesOnly:true,nativePublishedJournalsAvailable:true,requests:null});
            }
            return route.fulfill({response});
          }
          return route.continue();
        }
        if(!path.startsWith('/ui/'))return route.continue();
        const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
        return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
      });
    }
    const maker=await staff.newPage();
    await maker.goto(origin+'/ui/app/accounting/journals/'+journalId+'/management');
    await maker.getByRole('combobox',{name:'Exact portal recipient'}).selectOption(membershipId);
    await maker.getByRole('textbox',{name:'Publication rationale'}).fill('Synthetic review scope; release only the exact proposed lines.');
    await maker.getByRole('button',{name:'Preview exact portal publication'}).click();
    await expect(maker.getByRole('heading',{name:'Review sealed draft publication'})).toBeVisible();
    await maker.getByRole('checkbox',{name:'I reviewed the exact recipient, revision and effect.'}).check();
    await maker.getByRole('button',{name:'Publish and seal exact revision'}).click();
    await expect.poll(()=>publicationLost).toBe(true);
    await maker.getByRole('button',{name:'Check retained publication receipt'}).click();
    await expect(maker.getByText(/Publication receipt retained · revision sealed/)).toBeVisible();

    const client=await portal.newPage();
    await client.goto(origin+'/ui/portal');
    await client.getByRole('link',{name:'Published adjustment journals',exact:true}).click();
    await expect.poll(()=>queueObserved).toBe(true);
    await client.locator('a[href$="/portal/published-journals/'+journalId+'"]').click();
    await expect(client.getByText(/Internal staff reasons and supporting evidence are not shared here/)).toBeVisible();
    // The original client link and the queue link must use the same sealed publication.
    const original=await portal.newPage();
    await original.setViewportSize({width:390,height:844});
    const originalUrl=origin+'/ui/portal/accounting/journals/'+journalId;
    await original.goto(originalUrl);
    await expect(original).toHaveURL(originalUrl);
    await expect(original.getByText(/Internal staff reasons and supporting evidence are not shared here/)).toBeVisible();
    await expect(original.getByRole('combobox',{name:'Management disposition'})).toBeEnabled();
    await client.getByRole('combobox',{name:'Management disposition'}).selectOption('ACCEPTED');
    await client.getByRole('textbox',{name:'Management response rationale'}).fill('Synthetic in-scope client acceptance of the exact proposed draft.');
    await client.getByRole('textbox',{name:'Management response evidence reference'}).fill('SYNTHETIC-PORTAL-REVIEW');
    await client.getByRole('button',{name:'Preview management response'}).click();
    await expect(client.getByRole('heading',{name:'Review exact management disposition'})).toBeVisible();
    await client.getByRole('checkbox',{name:/I reviewed the exact journal revision/}).check();
    await client.getByRole('button',{name:'Record reviewed management response'}).click();
    await expect.poll(()=>decisionLost).toBe(true);
    await client.getByRole('button',{name:'Check retained management receipt'}).click();
    await expect(client.getByRole('heading',{name:'Response retained'})).toBeVisible();
    await client.getByRole('button',{name:'Acknowledge retained management receipt'}).click();
    await expect(client.getByRole('heading',{name:'Retained management response'})).toBeVisible();
    expect(decisionRecovered).toBe(true);
    await original.reload();
    await expect(original).toHaveURL(originalUrl);
    await expect(original.getByRole('heading',{name:'Retained management response'})).toBeVisible();
    await expect(original.getByText(/ACCEPTED · SIGNED_IN · exact revision/)).toBeVisible();
    await expect(original.getByRole('combobox',{name:'Management disposition'})).toHaveCount(0);
    expect(await original.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    expect(provided.get(staff)).toEqual([publication+'/preview',publication]);
    expect(provided.get(portal)).toEqual([detail+'/preview',detail]);
    expect(unexpected).toEqual([]);
  }finally{await portal.close();await staff.close();}
});

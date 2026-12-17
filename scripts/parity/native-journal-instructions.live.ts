import { expect,test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve,sep } from 'node:path';

test('download canonical reviewed journal instructions without posting or changing exact management evidence',async({browser})=>{
  const env=(key:string)=>process.env['NATIVE_JOURNAL_INSTRUCTIONS_'+key]??'';
  const origin=env('ORIGIN'),id=env('JOURNAL_ID');
  const token=env('STAFF_COOKIE').split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!token||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
    throw new Error('An actual scoped journal with retained independent offline evidence is required.');
  const build=resolve('dist/ui/browser'),root='/api/ui/accounting/journals/'+id,endpoint=root+'/instructions';
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
  const posts:string[]=[];
  let scope:{reviewBasis:string;revision:number;journalNumber:string}|null=null,delivery:Buffer|null=null;
  try{
    await context.addCookies([{name:'auditsphere_session',value:token,url:origin,httpOnly:true,sameSite:'Lax'}]);
    expect((await context.request.get(origin+'/api/ui/session',{maxRedirects:0})).ok()).toBe(true);
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      if(url.origin!==origin)return route.abort();
      if(req.method()==='POST'){
        posts.push(path);
        if(path!==endpoint||!scope)return route.abort();
        expect(req.postDataJSON()).toEqual({reviewBasis:scope.reviewBasis});
        const response=await route.fetch({maxRedirects:0,maxRetries:0});
        expect(response.ok()).toBe(true);
        expect(response.headers()).toMatchObject({'content-type':expect.stringMatching(/^text\/csv/),
          'x-journal-id':id,'x-journal-basis':scope.reviewBasis,'x-journal-revision':String(scope.revision)});
        delivery=await response.body();
        return route.fulfill({response});
      }
      if(req.method()!=='GET')return route.abort();
      if(path===root+'/workspace'){
        const response=await route.fetch({maxRedirects:0,maxRetries:0});
        expect(response.ok()).toBe(true);
        scope=await response.json();
        expect(scope).toMatchObject({journalId:id,canExport:true,nativeReviewedJournalInstructions:true,
          managementDecision:{evidenceMode:'OFFLINE',decision:'ACCEPTED',decidedByUserId:null}});
        return route.fulfill({response});
      }
      if(!path.startsWith('/ui/'))return route.continue();
      const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
      return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
    });
    const page=await context.newPage();
    await page.goto(origin+'/ui/app/accounting/journals/'+id);
    expect(posts).toEqual([]);
    const wait=page.waitForEvent('download');
    await page.getByRole('button',{name:'Download controlled instructions',exact:true}).click();
    const csv=await wait;
    expect(csv.suggestedFilename()).toMatch(/\.csv$/);
    const file=await csv.path();
    if(!file||!delivery)throw new Error('Exact reviewed instruction download was not retained in the browser.');
    const bytes=await readFile(file);
    expect(bytes).toEqual(delivery);
    const first=bytes.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/,1)[0];
    expect(first?.split(',')).toHaveLength(32);
    expect(first).toContain('"external_posting_status"');
    await expect(page.getByText('Instructions downloaded. This is not proof of external posting or package application.')).toBeVisible();
    const after=await context.request.get(origin+root+'/workspace?historyPage=1',{maxRedirects:0});
    expect(after.ok()).toBe(true);
    expect(await after.json()).toMatchObject({journalId:id,nativeReviewedJournalInstructions:true,managementDecision:{decision:'ACCEPTED',evidenceMode:'OFFLINE'}});
    expect(posts).toEqual([endpoint]);
  }finally{await context.close();}
});

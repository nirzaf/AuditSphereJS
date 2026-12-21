import { expect,test,type Browser,type Route } from '@playwright/test';
import {resolve,sep} from 'node:path';

const env=(k:string)=>process.env['NATIVE_INDEPENDENT_CATALOGUE_'+k]??'';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
async function staff(browser:Browser,role:string,handle:(r:Route,u:URL)=>Promise<unknown>){
  const origin=env('ORIGIN'),raw=env(role+'_COOKIE');
  const auth=raw.split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
  const xsrf=raw.split(/;\s*/).find(x=>x.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!auth||!xsrf)throw new Error('Exact signed-in synthetic staff fixtures needed.');
  const ctx=await browser.newContext({serviceWorkers:'block'}),build=resolve('dist/ui/browser');
  await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:xsrf,url:origin,httpOnly:false}]);
  await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==origin)return route.abort();
    if(u.pathname.startsWith('/api/')){await handle(route,u);return;}
    if(!u.pathname.startsWith('/ui/'))return route.continue();
    const file=resolve(build,req.isNavigationRequest()?'index.html':u.pathname.slice(4));
    return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
  });
  return ctx;
}
test('prepares and independently publishes the real synthetic catalogue pin, reads the lost prepare receipt, then opens only an authorized section',async({browser})=>{
  test.setTimeout(90_000);
  const origin=env('ORIGIN'),version=env('VERSION'),sourceHash=env('SOURCE_HASH'),contentDigest=env('CONTENT_DIGEST');
  const n=env('SECTION_NUMBER')||'1',title=env('SYNTHETIC_TITLE')||'Synthetic catalogue controls';
  expect(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(version)).toBe(true);
  expect([sourceHash,contentDigest].every(x=>/^[0-9a-f]{64}$/.test(x))).toBe(true);
  const root='/api/ui/audit/library',href=origin+'/ui/app/audit/independent-catalogue', reason='Synthetic independent publication review 236';
  const pinned={sourceHash,contentDigest},posts:string[]=[];
  let makerId='',makerEpoch='',publisherId='',publisherEpoch='',commandId='',publishCommandId='',versionId='',policyId='';
  let lost=false,recovered=false,publishLost=false,publishRecovered=false,sectionRequested=false,sectionFetched=false;
  const observedPages:{page:number;search:string;rows:string[]}[]=[];
  const handler=(actor:'PREPARER'|'PUBLISHER')=>async(route:Route,u:URL)=>{
    const req=route.request(),path=u.pathname;
    if(path==='/api/ui/session'){
      const s=await route.fetch({maxRedirects:0,maxRetries:0});expect(s.ok()).toBe(true);
      const response=await s.json();
      expect(req.method()).toBe('GET');expect(u.search).toBe('');expect(response.staff).toBe(true);
      expect(response.userId).toMatch(uuid);expect(response.generation).toMatch(/^(?:0|[1-9]\d{0,18})$/);
      if(actor==='PREPARER'){if(makerId)expect([response.userId,response.generation]).toEqual([makerId,makerEpoch]);makerId=response.userId;makerEpoch=response.generation;}
      else{if(publisherId)expect([response.userId,response.generation]).toEqual([publisherId,publisherEpoch]);publisherId=response.userId;publisherEpoch=response.generation;}
      return route.fulfill({response:s});
    }
    if(path===root||path.startsWith(root+'/')){
      const res=await route.fetch({maxRedirects:0,maxRetries:0});expect(res.ok()).toBe(true);
      const raw=await res.json();
      if(req.method()==='POST'){
        posts.push(path);expect(req.postDataJSON().reviewed).toBe(true);
        const data=raw.value;
        expect(data).toMatchObject({nativeIndependentCatalogueOnly:true,policy:{...pinned,id:policyId},version});
        if(actor==='PREPARER'){
          expect(path).toBe(root+'/versions/prepare');
          expect(req.postDataJSON()).toMatchObject({version,sourceHash,commandId:expect.stringMatching(uuid)});
          expect(data).toMatchObject({status:'DRAFT',createdByUserId:makerId,approvedByUserId:null,programVersionId:expect.stringMatching(uuid)});
          expect(data.commandId).toBe(req.postDataJSON().commandId);
          versionId=data.programVersionId;commandId=data.commandId;expect(lost).toBe(false);lost=true;return route.abort();
        }
        expect(path).toBe(root+'/versions/'+versionId+'/publish');
        expect(req.postDataJSON()).toMatchObject({expectedContentDigest:contentDigest,publicationReviewReference:reason,commandId:expect.stringMatching(uuid)});
        expect(data).toMatchObject({status:'PUBLISHED',createdByUserId:makerId,approvedByUserId:publisherId,programVersionId:versionId,commandId:req.postDataJSON().commandId});
        publishCommandId=data.commandId;expect(publishLost).toBe(false);publishLost=true;return route.abort();
      }else{
        expect(req.method()).toBe('GET');
        if(path===root){
          expect(raw).toMatchObject({nativeIndependentCatalogueOnly:true,policy:{...pinned,id:expect.stringMatching(uuid),programCode:expect.stringMatching(/^NATIVE-INDEPENDENT-/)}});
          if(policyId)expect(raw.policy.id).toBe(policyId);else policyId=raw.policy.id;
        }else if(path===root+'/receipts/'+commandId){
          expect(actor).toBe('PREPARER');
          expect(raw).toMatchObject({found:true,receipt:{action:'PREPARE',actorUserId:makerId,actorEpoch:makerEpoch,policyId,commandId,
            fields:{version,sourceHash},result:{programVersionId:versionId,status:'DRAFT'}}});
          expect(u.search).toBe('');recovered=true;
        }else if(path===root+'/receipts/'+publishCommandId){
          expect(actor).toBe('PUBLISHER');expect(u.search).toBe('');
          expect(raw).toMatchObject({found:true,receipt:{action:'PUBLISH',actorUserId:publisherId,actorEpoch:publisherEpoch,
            policyId,commandId:publishCommandId,fields:{programVersionId:versionId,expectedContentDigest:contentDigest,publicationReviewReference:reason},
            result:{programVersionId:versionId,status:'PUBLISHED',createdByUserId:makerId,approvedByUserId:publisherId}}});
          publishRecovered=true;
        }else{
          expect(sectionRequested&&publishRecovered).toBe(true);
          expect(path).toBe(root+'/'+versionId+'/sections/'+n);
          expect(raw).toMatchObject({nativeIndependentCatalogueOnly:true,policy:{...pinned,id:policyId},
            programVersionId:versionId,sectionNumber:Number(n),sectionTitle:title});
          const page=Number(u.searchParams.get('page')??1),search=u.searchParams.get('search')??'';
          expect([raw.page,raw.pageSize,raw.totalCount]).toEqual([page,100,search==='%_'?1:101]);
          expect(raw.items).toHaveLength(Math.max(0,Math.min(raw.pageSize,raw.totalCount-(page-1)*raw.pageSize)));
          expect(new Set(raw.items.map((row:{procedureId:string})=>row.procedureId)).size).toBe(raw.items.length);
          expect(raw.items.every((row:{sectionNumber:number})=>row.sectionNumber===Number(n))).toBe(true);
          observedPages.push({page,search,rows:raw.items.map((row:{sourceProcedureId:string})=>row.sourceProcedureId)});
          sectionFetched=true;
        }
      }
      return route.fulfill({response:res});
    }
    expect(req.method()).toBe('GET');expect(['/api/ui/workspace-availability']).toContain(path);
    return route.continue();
  };
  const maker=await staff(browser,'PREPARER',handler('PREPARER')),reviewer=await staff(browser,'PUBLISHER',handler('PUBLISHER'));
  try{
    const a=await maker.newPage();await a.goto(href);
    await expect(a.getByText(/not the original audit programme catalogue/s)).toBeVisible();
    await a.getByLabel('New independent version').fill(version);
    await a.getByRole('button',{name:'Review draft preparation'}).click();
    await expect(a.getByRole('button',{name:'Prepare this independent draft'})).toBeDisabled();
    await a.getByRole('checkbox',{name:/I reviewed the exact deployment pin/}).check();
    await a.getByRole('button',{name:'Prepare this independent draft'}).click();
    await expect.poll(()=>lost).toBe(true);
    await a.getByRole('button',{name:'Read original catalogue receipt'}).click();
    await expect(a.getByText('Verified the independent draft result.')).toBeVisible();
    await expect(a.getByRole('heading',{name:version+' · Draft'})).toBeVisible();
    expect(recovered).toBe(true);
    await expect(a.getByRole('button',{name:'Review independent publication'})).toHaveCount(0);

    const r=await reviewer.newPage();await r.goto(href);
    await r.getByLabel('Retained independent version').selectOption(version);
    await r.getByLabel('Independent publication review reference').fill(reason);
    await r.getByRole('button',{name:'Review independent publication'}).click();
    await expect(r.getByRole('button',{name:'Publish this independent version'})).toBeDisabled();
    await r.getByRole('checkbox',{name:/I reviewed the exact deployment pin/}).check();
    await r.getByRole('button',{name:'Publish this independent version'}).click();
    await expect.poll(()=>publishLost).toBe(true);
    await r.getByRole('button',{name:'Read original catalogue receipt'}).click();
    await expect(r.getByText('Verified independent publication. No engagement was changed.')).toBeVisible();
    await expect(r.getByRole('heading',{name:version+' · Published'})).toBeVisible();
    expect(sectionFetched).toBe(false);
    sectionRequested=true;
    await r.locator('[data-section-number="'+n+'"]').getByRole('button').click();
    const section=r.getByRole('region',{name:'Exact independent catalogue section'});
    await expect(section).toContainText(title);
    const pages=section.getByRole('navigation',{name:'Catalogue section pages'});
    await expect(pages).toContainText('Page 1 of 2');
    await expect(pages.getByRole('button',{name:'Previous page'})).toBeDisabled();
    await expect(section.getByText('LOCAL-236-100',{exact:true})).toBeVisible();
    await expect(section.getByText('LOCAL-236-101',{exact:true})).toHaveCount(0);
    await pages.getByRole('button',{name:'Next page'}).click();
    await expect(pages).toContainText('Page 2 of 2');
    await expect(pages.getByRole('button',{name:'Next page'})).toBeDisabled();
    await expect(section.getByText('LOCAL-236-101',{exact:true})).toBeVisible();
    await expect(section.getByText('LOCAL-236-100',{exact:true})).toHaveCount(0);
    await pages.getByRole('button',{name:'Previous page'}).click();
    await expect(pages).toContainText('Page 1 of 2');
    await pages.getByRole('button',{name:'Next page'}).click();
    await expect(pages).toContainText('Page 2 of 2');
    const search=section.getByLabel('Search this exact section');
    await search.fill('%_');
    await section.getByRole('button',{name:'Search section'}).click();
    await expect(section).toContainText('1 of 1 approved-source entries on this page.');
    await expect(pages).toHaveCount(0);
    await expect(section.getByText('LOCAL-236-101',{exact:true})).toBeVisible();
    const first=observedPages.find(p=>p.page===1&&!p.search),next=observedPages.find(p=>p.page===2&&!p.search);
    expect([...first?.rows??[],...next?.rows??[]]).toEqual(Array.from({length:101},(_,i)=>'LOCAL-236-'+String(i+1).padStart(2,'0')));
    expect(observedPages.find(p=>p.search==='%_')).toEqual({page:1,search:'%_',rows:['LOCAL-236-101']});
    expect(sectionFetched).toBe(true);
    await r.goto(origin+'/ui/app/audit/library');
    const library=r.locator('audit-program-library');
    await library.getByRole('row').filter({hasText:title}).getByRole('button',{name:'Browse'}).click();
    const navigation=library.getByRole('navigation',{name:'Procedure pages'});
    await expect(navigation).toContainText('Page 1 of 2');
    await expect(library.getByText('LOCAL-236-100',{exact:true})).toBeVisible();
    await navigation.getByRole('button',{name:'Next page'}).click();
    await expect(navigation).toContainText('Page 2 of 2');
    await expect(navigation.getByRole('button',{name:'Next page'})).toBeDisabled();
    await expect(library.getByText('LOCAL-236-101',{exact:true})).toBeVisible();
    await expect(library.getByText('LOCAL-236-100',{exact:true})).toHaveCount(0);
    await navigation.getByRole('button',{name:'Previous page'}).click();
    await expect(navigation).toContainText('Page 1 of 2');
    await library.getByLabel('Search procedures').fill('%_');
    await library.getByRole('button',{name:'Search',exact:true}).click();
    await expect(library.getByText('LOCAL-236-101',{exact:true})).toBeVisible();
    await expect(navigation).toHaveCount(0);
    expect(observedPages.slice(-4).map(p=>[p.page,p.search])).toEqual([[1,''],[2,''],[1,''],[1,'%_']]);
    expect(makerId).toMatch(uuid);expect(publisherId).toMatch(uuid);expect(makerId).not.toBe(publisherId);
    expect(posts).toEqual([root+'/versions/prepare',root+'/versions/'+versionId+'/publish']);
  }finally{await Promise.all([maker.close(),reviewer.close()]);}
});

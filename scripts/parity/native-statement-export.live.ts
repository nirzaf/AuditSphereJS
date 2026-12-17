import { expect,test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve,sep } from 'node:path';

test('read exact full unadjusted mapped lines, then verify the downloaded complete current contribution CSV',async({browser})=>{
  const env=(key:string)=>process.env['NATIVE_STATEMENT_EXPORT_'+key]??'';
  const origin=env('ORIGIN'),engagement=env('ENGAGEMENT_ID'),mapping=env('MAPPING_ID');
  const token=env('STAFF_COOKIE').split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
  const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!id.test(engagement)||!id.test(mapping)||!token)
    throw new Error('A verified isolated mapped-statement fixture is required.');
  const root=resolve('dist/ui/browser'),api='/api/ui/engagements/'+engagement+'/statements';
  const ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
  const posts:string[]=[];
  let basis='',digestHeader='',seenDrilldown=false,explicit=false;
  try{
    await ctx.addCookies([{name:'auditsphere_session',value:token,url:origin,httpOnly:true,sameSite:'Lax'}]);
    expect((await ctx.request.get(origin+'/api/ui/session',{maxRedirects:0})).ok()).toBe(true);
    await ctx.route('**/*',async route=>{
      const request=route.request(),address=new URL(request.url()),path=address.pathname;
      if(address.origin!==origin)return route.abort();
      if(request.method()==='POST'){
        posts.push(path);
        if(path!==api+'/export')return route.abort();
        expect(seenDrilldown).toBe(true);
        expect(request.postDataJSON()).toEqual({mappingId:mapping,revision:basis});
        const result=await route.fetch({maxRedirects:0,maxRetries:0});
        expect(result.ok()).toBe(true);
        digestHeader=result.headers()['x-content-sha256']??'';
        expect(digestHeader).toMatch(/^[a-f0-9]{64}$/);
        expect(result.headers()).toMatchObject({'x-statement-basis':basis,'x-engagement-id':engagement,'x-mapping-id':mapping});
        return route.fulfill({response:result});
      }
      if(request.method()!=='GET')return route.abort();
      if(path===api+'/workspace'||path===api){
        const response=await route.fetch({maxRedirects:0,maxRetries:0});
        expect(response.ok()).toBe(true);
        const value=await response.json();
        if(path===api+'/workspace'){
          expect(value).toMatchObject({nativeMappedBalancesOnly:true,nativeStatementExportAvailable:true,nativeStatementDrilldownAvailable:true,
            basis:{engagementId:engagement,mappingId:mapping,revision:expect.stringMatching(/^[a-f0-9]{64}$/)}});
          basis=value.basis.revision;
        }else{
          expect(explicit).toBe(true);
          expect(address.search).toBe('');
          expect(value).toMatchObject({nativeUnadjustedStatementOnly:true,engagementId:engagement,mappingVersionId:mapping,basisRevision:basis,
            financialPosition:{total:'0.000000',lines:expect.arrayContaining([
              expect.objectContaining({destinationCode:'CASH',sourceAccounts:['001'],procedures:null,amount:'9999999999999.999999'}),
              expect.objectContaining({destinationCode:'CAP',sourceAccounts:['002'],procedures:null,amount:'9999999999999.999999'}),
            ])}});
          seenDrilldown=true;
        }
        return route.fulfill({response});
      }
      if(!path.startsWith('/ui/'))return route.continue();
      const file=resolve(root,request.isNavigationRequest()?'index.html':path.slice(4));
      return file.startsWith(root+sep)?route.fulfill({path:file}):route.abort();
    });
    const page=await ctx.newPage();
    await page.goto(origin+'/ui/app/engagements/'+engagement+'/statements?section=position&filter=Cash&mappingId='+mapping);
    const mapped=page.getByRole('region',{name:'Unadjusted mapped balances',exact:true}),exportPanel=page.getByRole('region',{name:'Exact mapped statement exports and drill-down'});
    await expect(mapped).toBeVisible();
    await expect(mapped.getByRole('cell',{name:'EQUITY',exact:true})).toHaveCount(0);
    await expect(exportPanel.getByRole('button',{name:'Export full mapped statement CSV'})).toBeDisabled();
    expect(seenDrilldown).toBe(false);expect(posts).toEqual([]);
    explicit=true;
    await exportPanel.getByRole('button',{name:'Open full mapped statement drill-down'}).click();
    const rows=page.getByRole('region',{name:'Full native mapped statement drill-down'});
    await expect(rows.getByRole('cell',{name:'002',exact:true})).toBeVisible();
    await exportPanel.getByRole('checkbox',{name:'I reviewed the current unadjusted mapping and want its full contribution CSV.'}).check();
    const download=page.waitForEvent('download');
    await exportPanel.getByRole('button',{name:'Export full mapped statement CSV'}).click();
    const csv=await download;
    expect(csv.suggestedFilename()).toBe('auditsphere-statements-'+engagement+'-'+mapping+'.csv');
    const local=await csv.path();if(!local)throw new Error('The verified CSV was not saved by the browser.');
    const bytes=await readFile(local),lines=bytes.toString('utf8').trimEnd().split('\r\n');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(digestHeader);
    expect(lines).toHaveLength(3);
    expect(lines[0]?.split(',')).toHaveLength(17);
    expect(lines.some(row=>row.includes('"CASH","ASSETS","001","Cash",9999999999999.999999'))).toBe(true);
    expect(lines.some(row=>row.includes('"CAP","EQUITY","002","Capital",9999999999999.999999'))).toBe(true);
    await expect(exportPanel.getByText(/Saved the full unadjusted CSV and verified its digest/)).toBeVisible();
    expect(posts).toEqual([api+'/export']);
  }finally{await ctx.close();}
});

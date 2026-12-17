import { expect,test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve,sep } from 'node:path';

const env=(key:string)=>process.env['NATIVE_PRESENTATION_EXPORT_'+key]??'';
const expectBlocked=env('EXPECT_BLOCKED')==='1';
test(expectBlocked ? 'a management return hides all reviewed downloads without writing'
  : 'download the three exact independently reviewed presentation artifacts without new render or issue',async({browser})=>{
  const origin=env('ORIGIN'),pkg=env('PACKAGE_ID'),pin=env('PIN_ID'),composition=env('COMPOSITION_ID'),layout=env('LAYOUT_VERSION_ID');
  const session=env('STAFF_COOKIE').split(/;\s*/).find(x=>x.startsWith('auditsphere_session='))?.slice('auditsphere_session='.length);
  const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const formats=['pdf','docx','xlsx'] as const;
  const hashes={pdf:env('PDF_SHA256'),docx:env('DOCX_SHA256'),xlsx:env('XLSX_SHA256')};
  if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||!session||![pkg,pin,composition,layout].every(x=>id.test(x))||
    !formats.every(x=>/^[a-f0-9]{64}$/.test(hashes[x])))throw new Error('Isolated current reviewed exact presentation fixture required.');
  const build=resolve('dist/ui/browser'),api='/api/ui/accounting/packages/'+pkg+'/presentation';
  const ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
  const writes:string[]=[],delivered=new Map<string,Buffer>();
  let manifest='';
  try{
    await ctx.addCookies([{name:'auditsphere_session',value:session,url:origin,httpOnly:true,sameSite:'Lax'}]);
    expect((await ctx.request.get(origin+'/api/ui/session',{maxRedirects:0})).ok()).toBe(true);
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      if(url.origin!==origin)return route.abort();
      if(req.method()!=='GET'){
        if(expectBlocked||req.method()!=='POST'||path!==api+'/export'){
          writes.push(req.method()+':'+path);return route.abort();
        }
        const format=formats.find(f=>f===req.postDataJSON().format);
        expect(format).not.toBeUndefined();
        if(!format)return route.abort();
        writes.push(format);
        expect(req.postDataJSON()).toEqual({format,layoutVersionId:layout});
        const response=await route.fetch({maxRedirects:0,maxRetries:0});
        expect(response.ok()).toBe(true);
        expect(response.headers()).toMatchObject({'x-statement-presentation-revision':pin,'x-statement-presentation-composition':composition,
          'x-statement-presentation-manifest-sha256':manifest,'x-statement-presentation-format':format,'x-statement-presentation-sha256':hashes[format]});
        const bytes=await response.body();
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(hashes[format]);
        delivered.set(format,bytes);
        return route.fulfill({response});
      }
      if(path===api){
        const response=await route.fetch({maxRedirects:0,maxRetries:0});
        expect(response.ok()).toBe(true);
        const wire=await response.json();
        const summary=wire.nativeFinalPresentationExport;
        if(expectBlocked){
          expect(summary).toBeUndefined();
          return route.fulfill({response});
        }
        expect(summary).toMatchObject({presentationRevisionId:pin,compositionId:composition,layoutVersionId:layout,
          compositionManifestDigest:expect.stringMatching(/^[a-f0-9]{64}$/),formats:formats.map(format=>({format,sha256:hashes[format]}))});
        manifest=summary.compositionManifestDigest;
        return route.fulfill({response});
      }
      if(!path.startsWith('/ui/'))return route.continue();
      const file=resolve(build,req.isNavigationRequest()?'index.html':path.slice(4));
      return file.startsWith(build+sep)?route.fulfill({path:file}):route.abort();
    });
    const page=await ctx.newPage();
    const presentationLoaded=expectBlocked ? page.waitForResponse(response=>new URL(response.url()).pathname===api&&response.ok()) : null;
    await page.goto(origin+'/ui/app/accounting/packages/'+pkg);
    if(presentationLoaded)await presentationLoaded;
    const region=page.getByRole('region',{name:'Retained reviewed presentation files',exact:true});
    if(expectBlocked){
      await expect(page.getByRole('heading',{name:'Statement presentation (unapproved draft)',exact:true})).toBeVisible();
      await expect(page.getByRole('button',{name:'Download PDF draft',exact:true})).toBeVisible();
      await expect(region).toHaveCount(0);
      await expect(page.getByRole('button',{name:/^Download reviewed /})).toHaveCount(0);
      expect(writes).toEqual([]);
      return;
    }
    await expect(region).toBeVisible();await expect(region).toContainText(composition);
    expect(writes).toEqual([]);
    for(const format of formats){
      const label=format==='pdf'?'PDF':format==='docx'?'Word':'Excel';
      const waiting=page.waitForEvent('download');
      await region.getByRole('button',{name:'Download reviewed '+label,exact:true}).click();
      const download=await waiting;
      expect(download.suggestedFilename()).toBe('auditsphere-statement-presentation-'+pkg+'-'+pin.replaceAll('-','')+'.'+format);
      const local=await download.path();
      if(!local)throw new Error('Verified retained artifact was not saved.');
      expect(await readFile(local)).toEqual(delivered.get(format));
      await expect(region.getByText('Verified exact retained '+format.toUpperCase()+' bytes. No report was issued or sent.')).toBeVisible();
    }
    expect(writes).toEqual([...formats]);
  }finally{await ctx.close();}
});

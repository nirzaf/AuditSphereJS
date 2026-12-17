import { expect, type Browser, type Route } from '@playwright/test';
import { resolve, sep } from 'node:path';

export const bankFixture = (key: string) => process.env['NATIVE_BANK_' + key] ?? '';
export const fixtureGuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type BankActor={userId:string;generation:string};
export async function bankBrowser(browser: Browser, role: string, onApi: (route: Route, url: URL, actor: BankActor) => Promise<unknown>) {
  const origin = bankFixture('ORIGIN'), id = bankFixture('ENGAGEMENT_ID');
  const cookies = bankFixture(role + '_COOKIE').split(/;\s*/);
  const exact = (name:string) => {
    const values=cookies.filter(v=>v.startsWith(name+'='));
    return values.length===1 ? values[0].slice(name.length+1) : '';
  };
  const auth=exact('auditsphere_session'),csrf=exact('XSRF-TOKEN');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !fixtureGuid.test(id) || !auth || !csrf)
    throw new Error('Exact loopback synthetic fixture and actual staff session required.');
  const build = resolve('dist/ui/browser');
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await ctx.addCookies([{name:'auditsphere_session',value:auth,url:origin,httpOnly:true},{name:'XSRF-TOKEN',value:csrf,url:origin,httpOnly:false}]);
  let actor:BankActor|null=null;
  let boundClient:Promise<string>|null=null;
  await ctx.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path=url.pathname,method=req.method();
    if(path==='/api/ui/session'){
      expect(method).toBe('GET');expect(url.search).toBe('');
      const res=await route.fetch({maxRetries:0,maxRedirects:0});expect(res.ok()).toBe(true);
      const data=await res.json();expect(data.staff).toBe(true);expect(data.userId).toMatch(fixtureGuid);
      expect(data.generation).toMatch(/^(?:0|[1-9]\d{0,18})$/);
      const current={userId:data.userId as string,generation:data.generation as string};
      if(actor)expect(current).toEqual(actor);else actor=current;
      return route.fulfill({response:res});
    }
    if(path==='/api/ui/workspace-availability'){
      expect(method).toBe('GET');expect(url.search).toBe('');return route.continue();
    }
    if(path==='/api/ui/engagements/'+id){
      expect(method).toBe('GET');expect([...url.searchParams]).toEqual([['holdPage','0'],['holdPageSize','10']]);
      const response=route.fetch({maxRetries:0,maxRedirects:0});
      boundClient=response.then(async r=>{expect(r.ok()).toBe(true);const data=await r.json();
        expect(data.id).toBe(id);expect(data.clientId).toMatch(fixtureGuid);return data.clientId as string;});
      await boundClient;return route.fulfill({response:await response});
    }
    if(path==='/api/ui/portfolio/context-choices'){
      expect(method).toBe('GET');expect(boundClient).not.toBeNull();
      expect([...url.searchParams]).toEqual([['clientId',await boundClient],['pageSize','100']]);return route.continue();
    }
    if(path.startsWith('/api/')){
      if(!actor)throw new Error('No witnessed scoped staff session before bank request.');
      await onApi(route,url,actor);return;
    }
    if (!url.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
    return file.startsWith(build + sep) ? route.fulfill({path:file}) : route.abort();
  });
  return ctx;
}

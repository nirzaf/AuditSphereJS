import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('a signed-in portal client sees current validated packages and explicit unavailable PBC',async ({browser}) => {
  const env = (key: string) => process.env['NATIVE_PORTAL_PACKAGE_WORKSPACE_' + key] ?? '';
  const origin = env('ORIGIN'), packageId = env('PACKAGE_ID'), framework = env('FRAMEWORK');
  const token = env('SESSION_COOKIE').match(/^auditsphere_portal_session=([^;\s=]+)$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !/^[a-f0-9-]{36}$/.test(packageId) || !framework || !token)
    throw new Error('A rotated scoped synthetic portal package fixture is required.');
  const build = resolve('dist/ui/browser'), context = await browser.newContext({serviceWorkers:'block'});
  const calls = new Set<string>(), unsupported: string[] = [];
  const terms = '/api/ui/portal/first-sign-in', workspace = '/api/ui/portal', detail = '/api/ui/portal/accounting/packages/' + packageId;
  let witnessedTerms = false, witnessedWorkspace = false, witnessedDetail = false;
  try {
    await context.addCookies([{name:'auditsphere_portal_session',value:token,url:origin,httpOnly:true,sameSite:'Lax'}]);
    await context.route('**/*',async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') { unsupported.push(request.method() + ':' + url.pathname); return route.abort(); }
      if (url.pathname.startsWith('/api/')) {
        calls.add(url.pathname);
        if (url.pathname === '/api/ui/portal/session') return route.continue();
        if (![terms,workspace,detail].includes(url.pathname)) { unsupported.push(url.pathname); return route.abort(); }
        const response = await route.fetch({maxRedirects:0,maxRetries:0});
        expect(response.ok()).toBe(true);
        const result = await response.json();
        if (url.pathname === terms) {
          expect(result).toMatchObject({completed:true,available:false,termsDigest:expect.stringMatching(/^[a-f0-9]{64}$/)});
          witnessedTerms = true;
        } else if (url.pathname === workspace) {
          expect(witnessedTerms).toBe(true);
          expect(url.search).toBe('?page=0&pageSize=50&packagePage=0&packagePageSize=10');
          expect(result).toMatchObject({nativeValidatedPackagesOnly:true,engagementCount:1,
            firstSignIn:{completed:true,identityPath:'UNOBSERVED',canComplete:false},pendingOnboarding:null,requests:null,hasMoreRequests:null,
            packages:expect.arrayContaining([expect.objectContaining({id:packageId,framework})]),packagePage:0,packagePageSize:10});
          witnessedWorkspace = true;
        } else {
          expect(witnessedWorkspace).toBe(true);
          expect(result).toMatchObject({packageId,framework,packageHash:expect.stringMatching(/^[a-f0-9]{64}$/)});
          witnessedDetail = true;
        }
        return route.fulfill({response});
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build,request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({path:file}) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/portal');
    await expect(page.getByText('Document requests (PBC) are unavailable in this workspace.',{exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'Portal account and terms'})).toBeVisible();
    const packages = page.getByRole('region',{name:'Financial packages for management review'});
    const item = packages.locator('a').filter({hasText:framework});
    await expect(item).toHaveCount(1);
    await expect(item).toHaveAttribute('href',new RegExp('/portal/accounting/packages/' + packageId + '$'));
    await item.click();
    await expect(page.getByRole('heading',{name:'Financial package',exact:true})).toBeVisible();
    await expect.poll(() => witnessedDetail).toBe(true);
    expect(unsupported).toEqual([]);
    expect(new Set(calls)).toEqual(new Set(['/api/ui/portal/session',terms,workspace,detail]));
  } finally { await context.close(); }
});

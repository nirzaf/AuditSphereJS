import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Read scoped draft-period checks without presenting an Accounting close decision', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_PERIOD_READINESS_' + key] ?? '';
  const origin = env('ORIGIN'), company = env('CLIENT_NAME'), clientId = env('CLIENT_ID'), periodId = env('PERIOD_ID');
  const cookie = env('STAFF_COOKIE').match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !company || !clientId || !periodId || !cookie)
    throw new Error('Isolated native readiness fixture required.');
  const build = resolve('dist/ui/browser');
  const endpoint = '/api/ui/accounting/clients/' + clientId + '/periods/' + periodId + '/readiness';
  const expected = new Set((env('BLOCKER_CODES') || 'native-journals.unposted').split(',').map(code => code.trim()).filter(Boolean));
  expected.add('period.additional-checks-unavailable');
  const details = new Map<string, string>();
  const writes: string[] = [];
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') { writes.push(request.method() + ':' + url.pathname); return route.abort(); }
      if (url.pathname === endpoint) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result).toMatchObject({ nativePeriodReadinessOnly: true, clientId, periodId, periodStatus: 'DRAFT',
          canClose: false, canDecideClose: false, canReopen: false, packageCount: null });
        for (const blocker of result.blockers) details.set(blocker.code, blocker.detail);
        for (const code of expected) expect(details.get(code)).toBeTruthy();
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(company); await search.press('Enter');
    await page.getByRole('button', { name: company, exact: true }).click();
    const panel = page.getByRole('region', { name: 'Native period readiness' });
    const blockers = panel.getByRole('list', { name: 'Recorded blockers and unavailable checks' });
    await expect(blockers).toBeVisible();
    for (const code of expected) await expect(blockers.getByText(details.get(code)!, { exact: true })).toBeVisible();
    await expect(panel.getByText(/No close readiness determination is made/)).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(1);
    expect(writes).toEqual([]);
    const deniedCookie = env('DENIED_COOKIE');
    if (deniedCookie) {
      const denied = await browser.newContext();
      try {
        const result = await denied.request.get(origin + endpoint, { headers: { Cookie: deniedCookie }, maxRedirects: 0 });
        expect(result.status()).toBe(403);
      } finally { await denied.close(); }
    }
  } finally { await context.close(); }
});

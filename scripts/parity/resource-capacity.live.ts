import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('capacity calendar shows total approved work separately from billable utilization', async ({ browser }) => {
  const origin = process.env['RESOURCE_CAPACITY_ORIGIN'];
  const token = process.env['RESOURCE_CAPACITY_STAFF_TOKEN'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !token)
    throw new Error('Isolated capacity calendar fixture required.');
  const build = resolve('dist/ui/browser');
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 850 } });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    expect((await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 })).status()).toBe(200);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || !['GET', 'HEAD'].includes(request.method())) return route.abort();
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/practice/resources');
    await page.getByRole('heading', { name: 'Resource planning' }).waitFor();
    await page.getByLabel('First week', { exact: true }).fill('2026-11-01');
    await page.getByLabel('Weeks', { exact: true }).fill('3');
    const response = page.waitForResponse(r => r.url().startsWith(origin + '/api/ui/practice/resources?') &&
      new URL(r.url()).searchParams.get('start') === '2026-11-01' && r.ok());
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await response;
    const cell = page.getByRole('cell', { name: /Sam Senior week of 2026-11-15:/ });
    await expect(cell).toContainText('approved actual 28 h');
    await expect(cell).toContainText('billable 8 h, 20% utilised');
  } finally { await context.close(); }
});

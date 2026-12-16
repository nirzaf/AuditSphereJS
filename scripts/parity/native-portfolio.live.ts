import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Native portfolio shows real scoped operation counts and discloses unavailable metrics', async ({ browser }) => {
  const origin = process.env['NATIVE_PORTFOLIO_ORIGIN'];
  const cookie = process.env['NATIVE_PORTFOLIO_STAFF_COOKIE']?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !cookie) throw new Error('Isolated native portfolio fixture required.');
  const root = resolve('dist/ui/browser');
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    expect((await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 })).status()).toBe(200);
    await context.route('**/*', async route => {
      const address = new URL(route.request().url());
      if (address.origin !== origin || !['GET', 'HEAD'].includes(route.request().method())) return route.abort();
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    const dashboard = origin + '/ui/app';
    const summarize = page.getByRole('region', { name: 'Current scope summary' });
    const clients = page.getByRole('table', { name: 'Authorized clients' });
    const operations = summarize.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Queued or running engagement operations' }) });
    await page.goto(dashboard);
    await expect(operations.locator('strong')).toHaveText('3');
    await expect(summarize.getByRole('article').filter({ hasText: 'Open holds' }).locator('strong')).toHaveText('2');
    for (const label of ['Ready candidates', 'Issued releases']) {
      await expect(summarize.getByRole('article').filter({ hasText: label }).locator('strong')).toHaveText('Unavailable');
    }
    const configuration = page.getByRole('complementary', { name: 'Microsoft configuration status' });
    await expect(configuration).toContainText('An active Microsoft 365 tenant connection is recorded');
    await expect(configuration).toContainText('does not verify live Microsoft service health or any SharePoint site');
    await expect(page.getByRole('region', { name: 'Recent release candidates' })).toContainText('Release candidates are unavailable');
    await expect(page.getByRole('region', { name: 'Recent financial packages' })).toContainText('Financial packages are unavailable');
    await expect(clients.locator('tbody tr')).toHaveCount(3);
    await expect(clients).not.toContainText(/Delta Hidden|Foreign Client/);
    await page.goto(dashboard + '?search=BETA');
    await expect(clients.locator('tbody tr')).toHaveCount(1);
    await expect(clients.locator('tbody')).toContainText('Beta Trading');
    await expect(operations.locator('strong')).toHaveText('3');
  } finally { await context.close(); }
});

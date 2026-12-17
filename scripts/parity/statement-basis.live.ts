import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Inspect real independently mapped trial-balance amounts without statement approval or export', async ({ browser }) => {
  const e = process.env;
  const origin = e.STATEMENT_BASIS_ORIGIN, engagement = e.STATEMENT_BASIS_ENGAGEMENT_ID, mapping = e.STATEMENT_BASIS_MAPPING_ID;
  const token = e.STATEMENT_BASIS_STAFF_COOKIE?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagement || !mapping ||
      !uuid.test(engagement) || !uuid.test(mapping) || !token) throw new Error('Isolated mapped-balance fixture required.');
  const root = resolve('dist/ui/browser');
  const app = origin + '/ui/app/engagements/' + engagement + '/statements';
  const api = origin + '/api/ui/engagements/' + engagement + '/statements/';
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    expect((await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 })).status()).toBe(200);
    await context.route('**/*', async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== origin || request.method() !== 'GET') return route.abort();
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, request.isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    const writes: string[] = [];
    page.on('request', req => { if (req.method() !== 'GET') writes.push(req.url()); });
    const wait = (endpoint: string) => page.waitForResponse(r => r.request().method() === 'GET' && r.url().split('?')[0] === api + endpoint);
    const contexts = wait('contexts'), workspace = wait('workspace');
    await page.goto(app + '?section=position&mappingId=' + mapping);
    expect((await contexts).ok()).toBe(true);
    const initialView=await workspace;
    expect(initialView.ok()).toBe(true);
    const supportsExport=(await initialView.json()).nativeStatementExportAvailable===true;
    const native = page.getByRole('region', { name: 'Unadjusted mapped balances', exact: true });
    await expect(native).toContainText('not posted, reviewed or released financial statements');
    await expect(native).toContainText('9999999999999.999999');
    const cash = native.getByRole('row').filter({ hasText: '9999999999999.999999' }).filter({ hasText: /cash/i });
    const contributions = wait('contributions');
    await cash.getByRole('button').first().click();
    const detail = await contributions;
    expect(detail.ok()).toBe(true);
    const query = new URL(detail.url()).searchParams;
    expect(query.get('mappingId')).toBe(mapping);
    expect(query.get('revision')).toMatch(/^[a-f0-9]{64}$/);
    const account = native.getByRole('region', { name: 'Mapped account contributions', exact: true });
    await expect(account.getByRole('cell', { name: '9999999999999.999999', exact: true })).toBeVisible();
    await expect(account).toContainText('001');
    const split = wait('split');
    await native.getByRole('button', { name: 'Split mapped balances', exact: true }).click();
    expect((await split).ok()).toBe(true);
    await expect(native).toContainText('9999999999999.999999');
    await expect(page.getByRole('button', { name: /approve|release/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export full mapped statement CSV', exact: true })).toHaveCount(supportsExport?1:0);
    await expect(page.getByText(/Low \(Green\)|Assigned Staff|Review Status/)).toHaveCount(0);
    expect(writes).toEqual([]);
  } finally { await context.close(); }
});

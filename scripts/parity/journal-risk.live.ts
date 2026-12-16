import { expect, test, type APIResponse } from '@playwright/test';
import { resolve, sep } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Candidate = { stableJournalId: string; postingDate: string; ruleCode: string; sourceOriginAvailable: boolean };

test('Calculate scoped indicators from sealed GL without exposing flag creation', async ({ browser }) => {
  const e = process.env;
  const origin = e.JOURNAL_RISK_ORIGIN;
  const engagementId = e.JOURNAL_RISK_ENGAGEMENT_ID;
  const batchId = e.JOURNAL_RISK_BATCH_ID;
  const clientId = e.JOURNAL_RISK_CLIENT_ID;
  const cookie = e.JOURNAL_RISK_STAFF_COOKIE?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !batchId || !clientId ||
      ![engagementId, batchId, clientId].every(x => uuid.test(x)) || !cookie) throw new Error('Isolated journal risk fixture required.');
  const api = origin + '/api/ui/engagements/' + engagementId + '/journal-risk/analyze';
  const root = resolve('dist/ui/browser');
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    expect((await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 })).status()).toBe(200);
    await context.route('**/*', async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== origin || (request.method() !== 'GET' && (request.method() !== 'POST' || request.url() !== api))) {
        return route.abort();
      }
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, request.isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    const postUrls: string[] = [];
    page.on('request', request => { if (request.method() === 'POST') postUrls.push(request.url()); });
    let real: APIResponse | undefined;
    await page.route(api, async route => {
      real = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
      return route.fulfill({ response: real });
    });
    await page.goto(origin + '/ui/app/engagements/' + engagementId + '/general-ledger');
    await page.getByRole('button', { name: 'Inspect ledger ' + batchId, exact: true }).click();
    const panel = page.getByRole('region', { name: 'Journal-risk review indicators', exact: true });
    await expect(panel).toContainText('Calculated indicators only');
    await panel.getByLabel('Analysis year end (within this source period)', { exact: true }).fill('2025-05-01');
    await panel.getByLabel('High-value threshold (exact decimal)', { exact: true }).fill('100000');
    await panel.getByLabel('Year-end window (days)', { exact: true }).fill('0');
    const analyzing = page.waitForResponse(r => r.url() === api && r.request().method() === 'POST');
    await panel.getByRole('button', { name: 'Analyze sealed source', exact: true }).click();
    const response = await analyzing;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({ clientId, importBatchId: batchId, yearEnd: '2025-05-01',
      highValueThreshold: '100000', yearEndWindowDays: 0 });
    const indicators = (await real!.json()).value as Candidate[];
    expect(indicators).toContainEqual(expect.objectContaining({ stableJournalId: 'J-2', postingDate: '2025-05-01', ruleCode: 'YEAR_END_ENTRY' }));
    expect(indicators.some(item => item.stableJournalId === 'J-1' && item.ruleCode === 'YEAR_END_ENTRY')).toBe(false);
    const table = panel.getByRole('table');
    await expect(table.getByRole('row').filter({ hasText: 'J-2' }).filter({ hasText: 'YEAR_END_ENTRY' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Review indicator', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Record reviewed indicator', exact: true })).toHaveCount(0);
    expect(postUrls).toEqual([api]);
  } finally { await context.close(); }
});

import { expect, test, type APIResponse } from '@playwright/test';
import { resolve, sep } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Candidate = { stableJournalId: string; postingDate: string; ruleCode: string; sourceOriginAvailable: boolean; transactionId: string; reason: string; score: string };

test('Compute indicators on sealed GL and expose recording only to a separately authorized member', async ({ browser }) => {
  const e = process.env;
  const origin = e.JOURNAL_RISK_ORIGIN;
  const engagementId = e.JOURNAL_RISK_ENGAGEMENT_ID;
  const batchId = e.JOURNAL_RISK_BATCH_ID;
  const clientId = e.JOURNAL_RISK_CLIENT_ID;
  const cookie = e.JOURNAL_RISK_STAFF_COOKIE?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !batchId || !clientId ||
      ![engagementId, batchId, clientId].every(x => uuid.test(x)) || !cookie) throw new Error('Isolated journal risk fixture required.');
  const api = origin + '/api/ui/engagements/' + engagementId + '/journal-risk/analyze';
  const flag = api.replace(/\/analyze$/, '/flags');
  const recordFlag = e.RUN_JOURNAL_RISK_FLAG_BROWSER === '1';
  const root = resolve('dist/ui/browser');
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    expect((await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 })).status()).toBe(200);
    await context.route('**/*', async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== origin || (request.method() !== 'GET' && (request.method() !== 'POST' || ![api, ...(recordFlag ? [flag] : [])].includes(request.url())))) {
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
    if (!recordFlag) await expect(panel).toContainText('Calculated indicators only');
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
    if (recordFlag) {
      const candidate = indicators.find(item => item.stableJournalId === 'J-2' && item.ruleCode === 'YEAR_END_ENTRY');
      expect(candidate).toBeDefined();
      await table.getByRole('row').filter({ hasText: 'J-2' }).filter({ hasText: 'YEAR_END_ENTRY' })
        .getByRole('button', { name: 'Review indicator', exact: true }).click();
      const form = panel.getByRole('form', { name: 'Review journal risk indicator' });
      const evidenceReference = 'Synthetic reviewer evidence for manual OPEN indicator';
      await form.getByLabel('Evidence reference', { exact: true }).fill(evidenceReference);
      const submit = form.getByRole('button', { name: 'Record indicator', exact: true });
      await expect(submit).toBeDisabled();
      await form.getByRole('checkbox', { name: 'I reviewed this exact indicator and source.', exact: true }).check();
      let recorded: APIResponse | undefined;
      await page.route(flag, async route => {
        recorded = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        return route.fulfill({ response: recorded });
      });
      const writing = page.waitForResponse(r => r.url() === flag && r.request().method() === 'POST');
      await submit.click();
      const saved = await writing;
      expect(saved.ok()).toBe(true);
      expect(saved.request().postDataJSON()).toEqual({ clientId, importBatchId: batchId, transactionId: candidate!.transactionId,
        ruleCode: candidate!.ruleCode, reason: candidate!.reason, score: candidate!.score, evidenceReference,
        selectedForTesting: false, managementExplanation: '', corroborationReference: '' });
      const id = (await recorded!.json()).value as string;
      expect(id).toMatch(uuid);
      await expect(panel.getByText('Indicator recorded as ' + id + '. Pending independent review. No fraud finding or approval was made.', { exact: true })).toBeVisible();
      await expect(form).toHaveCount(0);
      expect(postUrls).toEqual([api, flag]);
      return;
    }
    await expect(panel.getByRole('button', { name: 'Review indicator', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Record indicator', exact: true })).toHaveCount(0);
    expect(postUrls).toEqual([api]);
  } finally { await context.close(); }
});

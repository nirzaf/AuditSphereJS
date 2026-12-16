import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Retain exact scoped analytical preparation and recover it without resubmission', async ({ browser }) => {
  const env = process.env;
  const origin = env.ANALYTICAL_PREPARATION_ORIGIN;
  const id = env.ANALYTICAL_PREPARATION_ENGAGEMENT_ID;
  const period = env.ANALYTICAL_PREPARATION_PERIOD_ID;
  const comparison = env.ANALYTICAL_PREPARATION_COMPARISON_PERIOD_ID;
  const token = env.ANALYTICAL_PREPARATION_STAFF_COOKIE?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !period || !comparison ||
      ![id, period, comparison].every(x => uuid.test(x)) || period === comparison || !token) throw new Error('Isolated analytical preparation fixture required.');
  const api = origin + '/api/ui/engagements/' + id + '/analytical-preparation';
  const build = resolve('dist/ui/browser');
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  const reason = 'Record the synthetic comparison for independent analysis.';
  const evidence = 'Synthetic manual comparator reference';
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    const session = await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 });
    expect(session.status()).toBe(200);
    const actor = await session.json();
    expect(actor.staff).toBe(true);
    await context.route('**/*', async route => {
      const req = route.request(), address = new URL(req.url());
      if (address.origin !== origin || (req.method() !== 'GET' && !(req.method() === 'POST' && [api, api + '/preview'].includes(req.url())))) {
        return route.abort();
      }
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    const posts: string[] = [];
    page.on('request', req => { if (req.method() === 'POST' && req.url().startsWith(api)) posts.push(req.url()); });
    await page.goto(origin + '/ui/app/engagements/' + id + '/analysis/new');
    await page.getByRole('combobox', { name: 'Reporting period', exact: true }).selectOption(period);
    await page.getByRole('combobox', { name: 'Comparison period (optional)', exact: true }).selectOption(comparison);
    const values = { 'Analysis area': 'Liquidity', Measure: 'Cash movement', 'Current amount': '125.123456', 'Prior amount': '100.000000',
      'Denominator basis': 'Absolute prior period amount', 'Formula version': 'manual-v1',
      'Preparer explanation': 'The normalized cash movement is greater than the prior period.',
      'Reason for preparation': reason, 'Evidence reference': evidence };
    for (const [label, value] of Object.entries(values)) await page.getByLabel(label, { exact: true }).fill(value);
    const previewing = page.waitForResponse(r => r.url() === api + '/preview' && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Preview exact analysis' }).click();
    const previewed = await previewing;
    expect(previewed.ok()).toBe(true);
    expect(previewed.request().postDataJSON()).toMatchObject({ reviewed: false, reason, evidenceReference: evidence,
      fields: { periodId: period, comparisonPeriodId: comparison, currentAmount: '125.123456', priorAmount: '100.000000' } });
    await expect(page.getByText('LIQUIDITY · Cash movement · QAR · DRAFT')).toBeVisible();
    await page.getByRole('checkbox', { name: /^I reviewed this exact period/ }).check();
    let saved: { requestId: string; requestHash: string; evidenceId: string } | undefined;
    await page.route(api, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      try {
        expect(route.request().postDataJSON()).toEqual({ ...previewed.request().postDataJSON(), reviewed: true });
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        expect(response.ok()).toBe(true);
        saved = (await response.json()).value;
        expect(saved).toMatchObject({ actorId: actor.userId, evidenceId: expect.stringMatching(uuid), reason, evidenceReference: evidence,
          result: { status: 'DRAFT', area: 'LIQUIDITY', measure: 'Cash movement' } });
      } finally { await route.abort(); }
    });
    await page.getByRole('button', { name: 'Retain analytical preparation' }).click();
    await expect(page.getByRole('heading', { name: 'Preparation outcome needs reconciliation' })).toBeVisible();
    await expect.poll(() => Boolean(saved)).toBe(true);
    const getting = page.waitForResponse(r => r.request().method() === 'GET' &&
      r.url() === api + '/receipts/' + saved!.requestId + '?requestHash=' + saved!.requestHash);
    await page.getByRole('button', { name: 'Check retained receipt' }).click();
    expect((await getting).ok()).toBe(true);
    await expect(page.getByRole('link', { name: 'Inspect analytical evidence' })).toHaveAttribute('href',
      '/ui/app/accounting/evidence/ANALYTICAL/' + saved!.evidenceId);
    await page.getByRole('button', { name: 'Acknowledge retained preparation' }).first().click();
    await expect(page.getByRole('heading', { name: 'Preparation outcome needs reconciliation' })).toHaveCount(0);
    expect(posts).toEqual([api + '/preview', api]);
  } finally { await context.close(); }
});

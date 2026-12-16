import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { resolve, sep } from 'node:path';

const env = process.env;
const cookie = (value: string | undefined) => value?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
test('Retain a manual opening balance through lost acknowledgement and independent review', async ({ browser }) => {
  test.setTimeout(75_000);
  const origin = env.OPENING_BALANCES_ORIGIN;
  const id = env.OPENING_BALANCES_ENGAGEMENT_ID;
  const period = env.OPENING_BALANCES_AS_OF_DATE;
  const preparer = cookie(env.OPENING_BALANCES_PREPARER_COOKIE);
  const reviewer = cookie(env.OPENING_BALANCES_REVIEWER_COOKIE);
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) || !period || !/^\d{4}-\d{2}-\d{2}$/.test(period) ||
      !preparer || !reviewer || preparer === reviewer) throw new Error('Isolated opening-balances fixture required.');
  const build = resolve('dist/ui/browser');
  const path = '/app/engagements/' + id + '/completion/opening-balances';
  const api = origin + '/api/ui/engagements/' + id + '/completion/opening-balances';
  const description = 'Synthetic opening balance ' + randomUUID();
  const evidence = 'Fixture reference only';
  const writes: string[] = [];

  async function open(token: string) {
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin!, httpOnly: true, sameSite: 'Lax' }]);
    const session = await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 });
    expect(session.status()).toBe(200);
    const actor = await session.json();
    await context.route('**/*', async route => {
      const request = route.request();
      const address = new URL(request.url());
      if (address.origin !== origin) return route.abort();
      if (request.method() === 'POST' && !request.url().startsWith(api + '/')) return route.abort();
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const files = resolve(build, request.isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return files.startsWith(build + sep) ? route.fulfill({ path: files }) : route.abort();
    });
    const page = await context.newPage();
    page.on('request', req => { if (req.method() === 'POST' && req.url().startsWith(api + '/')) writes.push(req.url()); });
    await page.goto(origin + '/ui' + path);
    const panel = page.getByRole('region', { name: 'Opening-balance verification', exact: true });
    await expect(panel).toContainText('Evidence references are required text, not verified workpapers or trial balances.');
    return { context, page, panel, actor };
  }

  const first = await open(preparer);
  try {
    const second = await open(reviewer);
    try {
      expect(first.actor.staff && second.actor.staff && first.actor.firmId === second.actor.firmId &&
        first.actor.userId !== second.actor.userId).toBe(true);
      const form = first.panel;
      await form.getByLabel('Exact as-of date').fill(period);
      await form.getByRole('button', { name: 'Load exact opening-balance basis' }).click();
      await form.getByLabel('Prior reference').fill(description);
      await form.getByLabel('Currency').fill('QAR');
      await form.getByLabel('Opening signed total').fill('250.123456');
      await form.getByLabel('Agreed signed total').fill('250.123456');
      await form.getByLabel('Accounting policies consistent').selectOption('false');
      await form.getByLabel('Rationale').fill('Opening comparison is resolved; policy difference is documented manually.');
      await expect(form.getByRole('button', { name: 'Preview preparation' })).toBeDisabled();
      await form.getByLabel('Manual evidence references', { exact: false }).fill(evidence);
      await expect(form.locator('[name="obProcedure"], [name="obPriorPeriod"]')).toHaveCount(0);
      await form.getByRole('button', { name: 'Preview preparation' }).click();
      await form.getByRole('checkbox', { name: /^I reviewed this exact intent and evidence/ }).check();
      let saved: { result: { id: string }; requestId: string; requestHash: string } | undefined;
      await first.page.route(api + '/prepare', async route => {
        try {
          expect(route.request().postDataJSON()).toMatchObject({ reviewed: true, fields: { procedureId: null, priorPeriodId: null, asOfDate: period, currency: 'QAR', accountingPoliciesConsistent: false,
            openingSignedTotal: '250.123456', agreedSignedTotal: '250.123456', evidenceReferences: [evidence] } });
          const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
          expect(response.ok()).toBe(true);
          saved = (await response.json()).value;
          expect(saved).toMatchObject({ actorId: first.actor.userId, result: { recordedByUserId: first.actor.userId, reviewedByUserId: null, priorReference: description, conclusion: 'DIFFERENCES_RESOLVED', currentIndependentReview: false } });
        } finally { await route.abort(); }
      }, { times: 1 });
      await form.getByRole('button', { name: 'Confirm unreviewed preparation' }).click();
      await expect(form.getByText(/No financial draft is stored/)).toBeVisible();
      await form.getByRole('button', { name: 'Load saved request scope' }).click();
      await expect(form.getByRole('button', { name: 'Look up exact request' })).toBeEnabled();
      const recovering = first.page.waitForResponse(r => r.request().method() === 'GET' &&
        r.url() === api + '/receipts/' + saved?.requestId + '?requestHash=' + saved?.requestHash);
      await form.getByRole('button', { name: 'Look up exact request' }).click();
      expect((await recovering).ok()).toBe(true);
      await expect(form.locator('[data-ob-record]')).toContainText(description);
      await expect(form.getByText(/Unresolved prepare request/)).toHaveCount(0);
      await second.panel.getByLabel('Exact as-of date').fill(period);
      await second.panel.getByRole('button', { name: 'Load exact opening-balance basis' }).click();
      await expect(second.panel.locator('[data-ob-record]')).toContainText('DIFFERENCES_RESOLVED');
      await expect(second.panel.locator('[data-ob-record]')).toContainText('Not currently independently reviewed');
      await second.panel.getByRole('button', { name: 'Preview independent review' }).click();
      await second.panel.getByRole('checkbox', { name: /^I reviewed this exact intent and evidence/ }).check();
      const review = second.page.waitForResponse(r => r.request().method() === 'POST' && r.url() === api + '/' + saved?.result.id + '/review');
      await second.panel.getByRole('button', { name: 'Confirm independent review' }).click();
      expect((await review).ok()).toBe(true);
      await expect(second.panel.locator('[data-ob-record]')).toContainText(second.actor.userId);
      await expect(second.panel.locator('[data-ob-record]')).toContainText('basis revision');
      expect(writes).toEqual([api + '/prepare/preview', api + '/prepare', api + '/' + saved!.result.id + '/review/preview',
        api + '/' + saved!.result.id + '/review']);
    } finally { await second.context.close(); }
  } finally { await first.context.close(); }
});

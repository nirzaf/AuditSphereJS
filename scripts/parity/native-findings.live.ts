import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Create a native finding and recover the sole reviewed response receipt', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_FINDINGS_' + k];
  const origin = env('ORIGIN'), engagement = env('ENGAGEMENT_ID'),
    cookie = env('STAFF_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagement || !cookie) throw new Error('Isolated native findings fixture required.');
  const build = resolve('dist/ui/browser'), create = origin + '/api/ui/engagements/' + engagement + '/audit-plan/findings';
  const findingType = 'Synthetic browser control observation', impactDescription = 'Synthetic observation with quantified impact.', monetaryAmount = '10.000001';
  const managementResponse = 'Management recorded the observation for later remediation.';
  let finding: string | undefined, requestId: string | undefined, digest: string | undefined;
  let recovered = false;
  const writes: string[] = [];
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const base = origin + '/api/ui/findings/' + finding + '/commands';
      if (req.method() !== 'GET') {
        writes.push(req.method() + ':' + req.url());
        if (req.method() !== 'POST') return route.abort();
        if (req.url() === create) {
          expect(req.postDataJSON()).toEqual({ findingType, impactDescription, monetaryAmount });
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const retained = (await response.json()).value;
          expect(retained).toMatchObject({ findingType, corrected: false, status: 'OPEN' });
          finding = retained.findingId;
          return route.fulfill({ response });
        }
        if (finding && req.url() === base + '/preview') {
          const body = req.postDataJSON();
          expect(body).toMatchObject({ fields: { action: 'RECORD_RESPONSE', response: { managementResponse, corrected: false }, designation: null },
            expectedRequestHash: null, reviewed: false });
          requestId = body.requestId;
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const retained = (await response.json()).value;
          expect(retained).toMatchObject({ requestId, canProceed: true });
          digest = retained.requestHash;
          return route.fulfill({ response });
        }
        if (finding && req.url() === base + '/actions') {
          expect(req.postDataJSON()).toMatchObject({ requestId, expectedRequestHash: digest, reviewed: true });
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          expect((await response.json()).value).toMatchObject({ requestId, requestHash: digest, findingId: finding,
            amendment: { after: { status: 'EVALUATED', corrected: false, managementResponse } } });
          return route.abort();
        }
        return route.abort();
      }
      if (requestId && req.url() === base + '/receipts/' + requestId + '?requestHash=' + digest) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ found: true, receipt: { findingId: finding, requestId, requestHash: digest } });
        recovered = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/engagements/' + engagement + '/audit-plan');
    const list = page.getByRole('region', { name: 'Findings (§23)' });
    await list.getByText('Record a finding', { exact: true }).click();
    await list.getByLabel('Finding type').fill(findingType);
    await list.getByLabel('Impact description').fill(impactDescription);
    await list.getByLabel('Monetary amount (optional)').fill(monetaryAmount);
    await list.getByRole('button', { name: 'Record finding', exact: true }).click();
    await list.getByRole('listitem').filter({ hasText: findingType }).getByRole('link', { name: 'Open' }).click();
    await expect(page.getByRole('heading', { name: 'Finding details (§23)' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Management response' }).fill(managementResponse);
    await page.getByRole('button', { name: 'Preview management response' }).click();
    const preview = page.getByRole('region', { name: 'Exact finding preview' });
    await preview.getByRole('checkbox').check();
    await preview.getByRole('button', { name: 'Confirm reviewed finding action' }).click();
    await page.getByRole('button', { name: 'Look up exact finding receipt' }).click();
    await expect(page.getByText(managementResponse, { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Exact finding amendment receipt verified.', { exact: true })).toBeVisible();
    expect(recovered).toBe(true);
    expect(writes).toEqual(['POST:' + create, 'POST:' + origin + '/api/ui/findings/' + finding + '/commands/preview',
      'POST:' + origin + '/api/ui/findings/' + finding + '/commands/actions']);
  } finally { await context.close(); }
});

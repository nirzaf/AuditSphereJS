import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Register an exact native population declaration and open the pending record', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_POPULATIONS_' + k];
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID'),
    cookie = env('STAFF_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !cookie)
    throw new Error('Isolated native population fixture required.');
  const build = resolve('dist/ui/browser'), create = origin + '/api/ui/engagements/' + engagementId + '/audit-plan/populations';
  const declaration = { purpose: 'Synthetic browser sales population', assertion: 'Completeness',
    sourceReceiptReference: 'Synthetic reference POP-143', extractionParameters: 'Manually stated file and period filter',
    rowCount: 3, monetaryControlTotal: '10.000001', currency: 'QAR' };
  const writes: string[] = [];
  let id: string | undefined, detailRead = false;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() !== 'GET') {
        writes.push(req.method() + ':' + req.url());
        if (req.method() !== 'POST' || req.url() !== create) return route.abort();
        expect(req.postDataJSON()).toEqual(declaration);
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const receipt = (await response.json()).value;
        expect(receipt).toMatchObject({ purpose: declaration.purpose, rowCount: 3, monetaryControlTotal: '10.000001', status: 'PENDING_APPROVAL' });
        id = receipt.populationId;
        expect(id).toMatch(/^[\da-f-]{36}$/i);
        return route.fulfill({ response });
      }
      if (id && url.pathname === '/api/ui/audit/populations/' + id) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ ...declaration, id, engagementId, status: 'PENDING_APPROVAL',
          nativeDeclaredOnly: true, exclusions: null, selections: null, evidence: null });
        detailRead = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/engagements/' + engagementId + '/audit-plan');
    const panel = page.getByRole('region', { name: 'Populations (§20.1)' });
    await panel.getByText('Register a manual population', { exact: true }).click();
    await panel.getByLabel('Purpose', { exact: true }).fill(declaration.purpose);
    await panel.getByLabel('Assertion').fill(declaration.assertion);
    await panel.getByLabel('Manually declared source receipt reference').fill(declaration.sourceReceiptReference);
    await panel.getByLabel('Declared extraction parameters').fill(declaration.extractionParameters);
    await panel.getByLabel('Row count').fill(String(declaration.rowCount));
    await panel.getByLabel('Monetary control total').fill(declaration.monetaryControlTotal);
    await panel.getByLabel('Currency (ISO 4217)').fill(declaration.currency);
    await panel.getByRole('button', { name: 'Record population' }).click();
    await panel.getByRole('link', { name: declaration.purpose, exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Manual population declaration' })).toBeVisible();
    await expect(page.getByText('QAR 10.000001', { exact: true })).toBeVisible();
    await expect(page.getByText('This declaration is pending approval.', { exact: false })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Selections and test results' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Linked evidence' })).toHaveCount(0);
    expect(detailRead).toBe(true);
    expect(writes).toEqual(['POST:' + create]);
  } finally { await context.close(); }
});

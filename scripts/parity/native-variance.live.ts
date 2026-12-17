import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Prepare and independently review a variance using one genuine reviewed supplemental reference', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_VARIANCE_' + k] ?? '';
  const origin = env('ORIGIN'), id = env('ENGAGEMENT_ID'), reference = env('REFERENCE');
  const area = env('AREA_CODE') || 'SYNTHETIC BROWSER VARIANCE 162';
  const subject = env('SUBJECT_KEY') || env('PERIOD_REFERENCE') || '2026', currency = env('CURRENCY') || 'QAR';
  const token = (k: string) => env(k).match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const maker = token('PREPARER_COOKIE'), reviewer = token('REVIEWER_COOKIE');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !reference || !area || !subject || !maker || !reviewer || maker === reviewer)
    throw new Error('Isolated variance fixture required.');
  const base = '/api/ui/engagements/' + id + '/completion/variance-investigations', build = resolve('dist/ui/browser');
  const author = await browser.newContext({ serviceWorkers: 'block' }), independent = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let varianceId = '', requestId = '', hash = '', makerId = '', recovered = false;
    const fields = { accountArea: area, periodReference: subject, procedureId: null, evidenceReferences: [reference], currency,
      expectedAmount: '-200.000000', actualAmount: '-150.000000', investigationThreshold: '50.000000' };
  try {
    for (const [context, cookie] of [[author, maker], [independent, reviewer]] as const) {
      await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await context.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        if (req.method() === 'POST') {
          writes.push(url.pathname);
          const expected = context === author ? base + '/prepare' : base + '/' + varianceId + '/review';
          if (![expected, expected + '/preview'].includes(url.pathname)) return route.abort();
          const body = req.postDataJSON();
          if (context === author) expect(body.fields).toMatchObject(fields);
          else expect(body.fields).toBeNull();
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const json = await response.json(), result = json.value ?? json;
          if (url.pathname === expected + '/preview') expect(result).toMatchObject({ requestId: body.requestId,
            action: context === author ? 'PREPARE' : 'REVIEW', canProceed: true });
          else {
            expect(body.reviewed).toBe(true);
            expect(result).toMatchObject({ engagementId: id, requestId: body.requestId, requestHash: body.expectedRequestHash,
              result: { ...fields, differenceAmount: '50.000000', differencePercent: '25.0000', exceedsThreshold: false } });
            if (context === author) {
              varianceId = result.varianceInvestigationId; requestId = result.requestId; hash = result.requestHash; makerId = result.actorId;
              expect(result.result.reviewedByUserId).toBeNull();
              return route.abort();
            }
            expect(result.varianceInvestigationId).toBe(varianceId);
            expect(result.actorId).not.toBe(makerId);
            expect(result.result.reviewedByUserId).toBe(result.actorId);
          }
          return route.fulfill({ response });
        }
        if (url.pathname === base + '/state') {
          expect(url.searchParams.get('accountArea')).toBe(area);
          expect(url.searchParams.get('periodReference')).toBe(subject);
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          expect(await response.json()).toMatchObject({ nativeReviewedManualEvidenceOnly: true, declaredAmounts: true, accountArea: area, periodReference: subject, engagementId: id });
          return route.fulfill({ response });
        }
        if (requestId && url.pathname === base + '/receipts/' + requestId) {
          expect(context === author).toBe(true);
          expect(url.searchParams.get('requestHash')).toBe(hash);
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          expect(await response.json()).toMatchObject({ found: true, receipt: { requestId, requestHash: hash, actorId: makerId,
            varianceInvestigationId: varianceId } });
          recovered = true;
          return route.fulfill({ response });
        }
        if (!url.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
      });
    }
    const url = origin + '/ui/app/engagements/' + id + '/completion/variance-investigations';
    const a = await author.newPage();
    await a.goto(url);
    const first = a.getByRole('region', { name: 'Analytical completion variance investigation' });
    await first.getByLabel('Account area').fill(area);
    await first.getByLabel('Period reference').fill(subject);
    await first.getByRole('button', { name: 'Load exact variance basis' }).click();
    await first.getByLabel('Expected amount').fill(fields.expectedAmount);
    await first.getByLabel('Actual amount').fill(fields.actualAmount);
    await first.getByLabel('Investigation threshold').fill(fields.investigationThreshold);
    await first.getByLabel('Currency').fill(currency);
    await first.getByLabel('Investigation explanation').fill('Synthetic corroborated variance, no ledger verification.');
    await first.getByLabel('Reviewed supplemental reference labels (one per line)').fill(reference);
    await expect(first.getByLabel('Procedure ID (optional, exact scope)')).toHaveCount(0);
    await first.getByRole('button', { name: 'Review preparation preview' }).click();
    await first.getByRole('checkbox', { name: /reviewed this exact preview/ }).check();
    await first.getByRole('button', { name: 'Submit this exact request once' }).click();
    const lookUp = first.getByRole('button', { name: 'Look up this exact request' });
    await expect(first.getByText(/earlier prepare request remains unresolved/)).toBeVisible();
    if (await first.getByRole('button', { name: 'Load pending request scope' }).count()) {
      await first.getByRole('button', { name: 'Load pending request scope' }).click();
    }
    await lookUp.click();
    await expect.poll(() => recovered).toBe(true);
    await expect(first.getByText(/server confirmed the retained prepare request/)).toBeVisible();
    await expect(first.getByText(/staff declarations, not verified against the ledger/)).toBeVisible();

    const b = await independent.newPage();
    await b.goto(url);
    const second = b.getByRole('region', { name: 'Analytical completion variance investigation' });
    await second.getByLabel('Account area').fill(area);
    await second.getByLabel('Period reference').fill(subject);
    await second.getByRole('button', { name: 'Load exact variance basis' }).click();
    await expect(second.getByText(reference, { exact: true })).toBeVisible();
    await second.getByRole('button', { name: 'Review current variance record' }).click();
    await second.getByRole('checkbox', { name: /reviewed this exact preview/ }).check();
    await second.getByRole('button', { name: 'Submit this exact request once' }).click();
    await expect(second.getByText(/Currently reviewed by/)).toBeVisible();
    await expect(second.getByText(/not verified against the ledger/)).toBeVisible();
    expect(writes).toEqual(['/prepare/preview', '/prepare', '/' + varianceId + '/review/preview', '/' + varianceId + '/review'].map(path => base + path));
  } finally { await author.close(); await independent.close(); }
});

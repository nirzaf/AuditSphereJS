import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Prepare and independently review a going-concern assessment using one genuine reviewed supplemental reference', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_GOING_CONCERN_' + k] ?? '';
  const origin = env('ORIGIN'), id = env('ENGAGEMENT_ID'), reference = env('REFERENCE');
  const date = env('ASSESSMENT_DATE'), horizon = env('MINIMUM_HORIZON'), currency = env('CURRENCY') || 'QAR';
  const token = (k: string) => env(k).match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const maker = token('PREPARER_COOKIE'), reviewer = token('REVIEWER_COOKIE');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !reference || !date || !horizon || !maker || !reviewer || maker === reviewer)
    throw new Error('Isolated going-concern fixture required.');
  const base = '/api/ui/engagements/' + id + '/completion/going-concern-assessments', build = resolve('dist/ui/browser');
  const author = await browser.newContext({ serviceWorkers: 'block' }), independent = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let assessmentId = '', requestId = '', hash = '', makerId = '', recovered = false;
  try {
    for (const [context, cookie] of [[author, maker], [independent, reviewer]] as const) {
      await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await context.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        if (req.method() === 'POST') {
          writes.push(url.pathname);
          const expected = context === author ? base + '/prepare' : base + '/' + assessmentId + '/review';
          if (![expected, expected + '/preview'].includes(url.pathname)) return route.abort();
          const body = req.postDataJSON();
          if (context === author) expect(body.fields).toMatchObject({ procedureId: null, assessmentDate: date,
            periodCoveredTo: horizon, evidenceReferences: [reference], currency, materialUncertaintyIdentified: false, disclosureAdequate: true });
          else expect(body.fields).toBeNull();
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const json = await response.json(), result = json.value ?? json;
          if (url.pathname === expected + '/preview') expect(result).toMatchObject({ requestId: body.requestId,
            action: context === author ? 'PREPARE' : 'REVIEW', canProceed: true });
          else {
            expect(body.reviewed).toBe(true);
            expect(result).toMatchObject({ engagementId: id, requestId: body.requestId, requestHash: body.expectedRequestHash,
              result: { procedureId: null, evidenceReferences: [reference], assessmentDate: date } });
            if (context === author) {
              assessmentId = result.goingConcernAssessmentId; requestId = result.requestId; hash = result.requestHash; makerId = result.actorId;
              expect(result.result.reviewedByUserId).toBeNull();
              return route.abort();
            }
            expect(result.goingConcernAssessmentId).toBe(assessmentId);
            expect(result.actorId).not.toBe(makerId);
            expect(result.result.reviewedByUserId).toBe(result.actorId);
          }
          return route.fulfill({ response });
        }
        if (url.pathname === base + '/state') {
          expect(url.searchParams.get('assessmentDate')).toBe(date);
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          expect(await response.json()).toMatchObject({ nativeReviewedManualEvidenceOnly: true, assessmentDate: date, engagementId: id });
          return route.fulfill({ response });
        }
        if (requestId && url.pathname === base + '/receipts/' + requestId) {
          expect(context === author).toBe(true);
          expect(url.searchParams.get('requestHash')).toBe(hash);
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          expect(await response.json()).toMatchObject({ found: true, receipt: { requestId, requestHash: hash, actorId: makerId,
            goingConcernAssessmentId: assessmentId } });
          recovered = true;
          return route.fulfill({ response });
        }
        if (!url.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
      });
    }
    const url = origin + '/ui/app/engagements/' + id + '/completion/going-concern';
    const a = await author.newPage();
    await a.goto(url);
    const first = a.getByRole('region', { name: 'Going-concern assessment' });
    await first.getByLabel('Exact assessment date').fill(date);
    await first.getByRole('button', { name: 'Load exact assessment basis' }).click();
    await first.getByLabel('Coverage through').fill(horizon);
    await first.getByLabel('Forecast review observations').fill('Synthetic review observation, not a verified forecast.');
    await first.getByLabel('Material uncertainty identified').selectOption('false');
    await first.getByLabel('Disclosure adequate').selectOption('true');
    await first.getByLabel('Currency').fill(currency);
    await first.getByLabel('Rationale').fill('Synthetic assessment for scoped browser proof.');
    await first.getByLabel('Reviewed supplemental reference labels (one per line)').fill(reference);
    await expect(first.getByLabel('Procedure identifier (optional)')).toHaveCount(0);
    await first.getByRole('button', { name: 'Preview preparation' }).click();
    await first.getByRole('checkbox', { name: /reviewed this exact intent/ }).check();
    await first.getByRole('button', { name: 'Confirm unreviewed preparation' }).click();
    await first.getByRole('button', { name: 'Load saved request scope' }).click();
    await first.getByRole('button', { name: 'Look up exact request' }).click();
    await expect(first.getByText(/Confirmed prepare receipt/)).toBeVisible();
    expect(recovered).toBe(true);

    const b = await independent.newPage();
    await b.goto(url);
    const second = b.getByRole('region', { name: 'Going-concern assessment' });
    await second.getByLabel('Exact assessment date').fill(date);
    await second.getByRole('button', { name: 'Load exact assessment basis' }).click();
    await expect(second.getByText(reference, { exact: true })).toBeVisible();
    await second.getByRole('button', { name: 'Preview independent review' }).click();
    await second.getByRole('checkbox', { name: /reviewed this exact intent/ }).check();
    await second.getByRole('button', { name: 'Confirm independent review' }).click();
    await expect(second.getByText(/Confirmed review receipt/)).toBeVisible();
    await expect(second.locator('[data-gc-record]')).toContainText('reviewed revision 1');
    await expect(second.locator('[data-gc-record]')).toContainText(assessmentId + ' · revision 2');
    await expect(second.getByText(/not verified uploads/)).toBeVisible();
    expect(writes).toEqual(['/prepare/preview', '/prepare', '/' + assessmentId + '/review/preview', '/' + assessmentId + '/review'].map(path => base + path));
  } finally { await author.close(); await independent.close(); }
});

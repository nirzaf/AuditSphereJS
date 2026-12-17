import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Recover a manual supplemental result submission and independently review its exact attestations', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_MANUAL_RESULTS_' + k] ?? '';
  const origin = env('ORIGIN'), id = env('ENGAGEMENT_ID'), definitionId = env('DEFINITION_ID');
  const token = (k: string) => env(k).match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const maker = token('PREPARER_COOKIE'), independent = token('REVIEWER_COOKIE');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !definitionId || !maker || !independent || maker === independent)
    throw new Error('Isolated manual result fixture required.');
  const base = '/api/ui/engagements/' + id + '/native-manual-results', build = resolve('dist/ui/browser');
  const code = env('PROCEDURE_CODE') || 'MANUAL-BROWSER-160';
  const content = { workPerformed: 'Observed the synthetic manual procedure.', conclusion: 'Observation recorded; no external verification.',
    manualEvidence: [{ reference: 'SYNTHETIC-BROWSER-160', observation: 'Manually attested synthetic record.' }] };
  const author = await browser.newContext({ serviceWorkers: 'block' }), reviewer = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let requestId = '', makerId = '', resultId = '', digest = '', recovered = false;
  const bases = { submit: '', review: '' };
  try {
    for (const [context, cookie] of [[author, maker], [reviewer, independent]] as const) {
      await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (request.method() === 'POST') {
          const mode = context === author ? 'submit' as const : 'review' as const;
          const suffix = url.pathname.slice(base.length);
          writes.push(url.pathname);
          if (!url.pathname.startsWith(base) || (suffix !== '/' + mode && suffix !== '/' + mode + '/preview'))
            return route.abort();
          const body = request.postDataJSON();
          const reviewing = mode === 'review';
          if (reviewing) expect(body).toMatchObject({ resultId, rationale: 'Independent review of exact manual attestations.' });
          else expect(body).toMatchObject({ definitionId, ...content });
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const result = await response.json();
          expect(result).toMatchObject({ nativeManualResultsOnly: true, engagementId: id, definitionId,
            requestId: body.requestId, action: mode.toUpperCase() });
          if (suffix.endsWith('/preview')) {
            expect(result).toMatchObject(content);
            bases[mode] = result.reviewBasis;
            if (!reviewing) digest = result.evidenceDigest;
            else expect(result.evidenceDigest).toBe(digest);
          } else {
            expect(body).toMatchObject({ reviewed: true, reviewBasis: bases[mode] });
            expect(result).toMatchObject({ evidenceDigest: digest, reviewBasis: bases[mode] });
            if (!reviewing) {
              requestId = result.requestId; makerId = result.actorId; resultId = result.resultId;
              expect(result.reviewId).toBeNull();
              return route.abort();
            }
            expect(result.actorId).not.toBe(makerId);
            expect(result.resultId).toBe(resultId);
            expect(result.reviewId).toMatch(/^[a-f0-9-]{36}$/i);
          }
          return route.fulfill({ response });
        }
        if (requestId && url.pathname === base + '/receipts/' + requestId) {
          expect(context === author).toBe(true);
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          expect(await response.json()).toMatchObject({ found: true, receipt: { requestId, actorId: makerId, resultId,
            evidenceDigest: digest, action: 'SUBMIT' } });
          recovered = true;
          return route.fulfill({ response });
        }
        if (!url.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
      });
    }
    const url = origin + '/ui/app/engagements/' + id + '/audit-plan';
    const a = await author.newPage();
    await a.goto(url);
    const first = a.getByRole('region', { name: 'Manual supplemental results' });
    const row = first.getByRole('listitem').filter({ has: a.getByRole('heading', { name: code, exact: false }) });
    await row.getByRole('button', { name: /^Prepare manual result(?: without workpaper)?$/ }).click();
    await first.getByLabel('Manual work performed').fill(content.workPerformed);
    await first.getByLabel('Manual result conclusion').fill(content.conclusion);
    await first.getByLabel('Evidence reference 1').fill(content.manualEvidence[0].reference);
    await first.getByLabel('Observation 1').fill(content.manualEvidence[0].observation);
    await first.getByRole('button', { name: 'Preview manual result submission' }).click();
    const confirm = async (panel: typeof first) => {
      const proof = panel.getByRole('region', { name: 'Exact manual result review' });
      await proof.getByRole('checkbox').check();
      await proof.getByRole('button', { name: 'Confirm manual result action' }).click();
    };
    await confirm(first);
    await first.getByRole('button', { name: 'Look up manual result receipt' }).click();
    await expect(row.getByText('Status: SUBMITTED', { exact: true })).toBeVisible();
    expect(recovered).toBe(true);
    await expect(row.getByRole('button', { name: 'Prepare independent result review' })).toHaveCount(0);
    const b = await reviewer.newPage();
    await b.goto(url);
    const second = b.getByRole('region', { name: 'Manual supplemental results' });
    const reviewedRow = second.getByRole('listitem').filter({ has: b.getByRole('heading', { name: code, exact: false }) });
    await reviewedRow.getByRole('button', { name: 'Prepare independent result review' }).click();
    await second.getByLabel('Independent review rationale').fill('Independent review of exact manual attestations.');
    await second.getByRole('button', { name: 'Preview independent result review' }).click();
    await confirm(second);
    await expect(reviewedRow.getByText('Status: REVIEWED', { exact: true })).toBeVisible();
    await expect(second.getByText(/not verified uploads/)).toBeVisible();
    expect(writes).toEqual(['/submit/preview', '/submit', '/review/preview', '/review'].map(path => base + path));
  } finally { await author.close(); await reviewer.close(); }
});

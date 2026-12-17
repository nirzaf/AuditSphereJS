import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Open the supplemental review inbox from Work and inspect one authorized submitted snapshot without writing', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_PROCEDURE_INBOX_' + k] ?? '';
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID'), procedureId = env('PROCEDURE_ID'), resultId = env('RESULT_ID');
  const token = env('REVIEWER_COOKIE').match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !procedureId || !resultId || !token)
    throw new Error('Isolated supplemental review fixture required.');
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const build = resolve('dist/ui/browser'), detail = '/api/ui/procedures/' + procedureId + '/review';
  const writes: string[] = [];
  let code = '', workpaper = '', reference = '', observed = false;
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') { writes.push(request.method() + ':' + url.pathname); return route.abort(); }
      if (url.pathname === '/api/ui/work/reviews' && url.searchParams.get('pageSize') === '25') {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result.nativeSupplementalOnly).toBe(true);
        const row = result.reviews.find((item: { resultId: string }) => item.resultId === resultId);
        expect(row).toMatchObject({ resultId, procedureId, engagementId, revision: 1 });
        expect(row.submittedAt).toMatch(/\.\d{6}Z$/);
        code = row.sourceProcedureId;
        return route.fulfill({ response });
      }
      if (url.pathname === detail) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result).toMatchObject({ nativeSupplementalOnly: true, procedureId, currentResult: { id: resultId, revision: 1 },
          storedEvidenceAvailable: false, physicalAssociationsOnly: true, evidence: [] });
        workpaper = result.currentResult.workpaperId;
        reference = JSON.parse(result.currentResult.evidenceReferencesJson)[0];
        expect(workpaper).toBe(env('WORKPAPER_ID') || workpaper);
        expect(reference).toBe(env('REFERENCE') || reference);
        expect(workpaper).toMatch(/^[0-9a-f-]{36}$/i);
        expect(reference).toBeTruthy();
        observed = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/work');
    await page.getByRole('link', { name: 'Browse supplemental reviews' }).click();
    await expect(page.getByRole('heading', { name: 'Supplemental procedure review inbox' })).toBeVisible();
    await expect.poll(() => code).not.toBe('');
    expect(observed).toBe(false);
    await page.getByRole('button', { name: 'Inspect submission ' + code, exact: true }).click();
    const panel = page.getByRole('region', { name: 'Exact supplemental submission' });
    await expect(panel.getByText(/Staff-attested references only/)).toBeVisible();
    await expect(panel.getByRole('list', { name: 'Retained manual attestations' }).getByText(reference, { exact: false })).toBeVisible();
    await expect(panel.getByText(workpaper, { exact: false })).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(0);
    await expect(panel.getByRole('link')).toHaveCount(0);
    expect(observed).toBe(true);
    expect(writes).toEqual([]);
  } finally { await context.close(); }
});

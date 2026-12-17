import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Read authenticated limited investigation suggestions for exact native analytical evidence', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_INVESTIGATIONS_' + k] ?? '';
  const origin = env('ORIGIN'), id = env('ENGAGEMENT_ID'), sourceId = env('SOURCE_ID'), subject = env('EXPECTED_SUBJECT');
  const staff = env('STAFF_COOKIE').match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !sourceId || !subject || !staff)
    throw new Error('Exact native investigation fixture required.');
  const path = '/api/ui/engagements/' + id + '/fieldwork/investigations', build = resolve('dist/ui/browser');
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let observed = false, opened = false;
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: staff, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') { writes.push(request.method() + ':' + url.pathname); return route.abort(); }
      if (url.pathname === path) {
        expect(opened).toBe(true);
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result).toMatchObject({ engagementId: id, nativeInvestigationSubset: true, nativeEvidenceLinksAvailable: true,
          evaluatedGroups: ['TRANSACTIONS', 'MOVEMENTS'] });
        expect(result.groups.find((g: { category: string }) => g.category === 'MOVEMENTS')?.items)
          .toContainEqual(expect.objectContaining({ sourceId, sourceKind: 'ANALYTICAL', subject }));
        observed = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
    await page.getByRole('link', { name: 'Scoped investigation suggestions' }).click();
    await expect(page.getByRole('heading', { name: 'Scoped investigation suggestions' })).toBeVisible();
    expect(observed).toBe(false);
    opened = true;
    await page.locator('summary').getByText('Investigation suggestions', { exact: true }).click();
    const section = page.getByRole('region', { name: 'Financial movements' });
    await expect(section.getByText(subject, { exact: true })).toBeVisible();
    await expect(section.getByRole('link', { name: 'Open source for ' + subject, exact: true }))
      .toHaveAttribute('href', new RegExp('/app/accounting/evidence/ANALYTICAL/' + sourceId + '$'));
    await expect(page.getByText(/unresolved findings, and review points are not assessed/)).toBeVisible();
    expect(observed).toBe(true);
    expect(writes).toEqual([]);
    const deniedCookie = env('DENIED_COOKIE');
    if (deniedCookie) {
      const denied = await browser.newContext();
      try {
        const response = await denied.request.get(origin + path, { headers: { Cookie: deniedCookie }, maxRedirects: 0 });
        expect(response.status()).toBe(403);
      } finally { await denied.close(); }
    }
  } finally { await context.close(); }
});

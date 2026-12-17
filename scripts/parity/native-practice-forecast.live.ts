import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Read native forecast effort without requesting analytics or financial data', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_PRACTICE_FORECAST_' + key];
  const origin = env('ORIGIN'), label = env('ENGAGEMENT_LABEL'), engagement = env('ENGAGEMENT_ID');
  const cookie = env('STAFF_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const approved = env('APPROVED_MINUTES'), remaining = env('REMAINING_MINUTES');
  const minutes = (value: string | undefined): number | null | undefined => {
    if (value === 'UNAVAILABLE') return null;
    if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return undefined;
    return Number(value);
  };
  const expectedApproved = minutes(approved), expectedRemaining = minutes(remaining);
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !label || !cookie ||
      expectedApproved === undefined || expectedRemaining === undefined) throw new Error('Isolated forecast fixture required.');
  const expectedText = (value: number | null) => value === null ? 'Unavailable' : Math.floor(value / 60) + ' h ' + value % 60 + ' min';
  const base = origin + '/api/ui/practice/forecasts';
  const build = resolve('dist/ui/browser');
  const forbiddenRequests: string[] = [];
  let fetched = false;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET' || url.pathname.startsWith('/api/ui/practice/analytics')) {
        forbiddenRequests.push(request.method() + ':' + url.pathname);
        return route.abort();
      }
      if (request.url() === base) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result).toMatchObject({ nativeEffortOnly: true, pageSize: 25 });
        const rows = result.items.filter((item: { label: string; engagementId: string }) =>
          item.label === label && (!engagement || item.engagementId === engagement));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ approvedMinutesToDate: expectedApproved, remainingMinutes: expectedRemaining,
          currency: null, costToComplete: null, projectedStaffCost: null, projectedContribution: null, budgetOverrunMinutes: null });
        fetched = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/practice/forecasts');
    await expect(page.getByRole('heading', { name: 'Practice effort forecast', exact: true })).toBeVisible();
    const row = page.getByRole('article').filter({ has: page.getByRole('heading', { name: label, exact: true }) });
    await expect(row.getByRole('term').filter({ hasText: 'Estimated remaining' }).locator('..').getByRole('definition'))
      .toHaveText(expectedText(expectedRemaining));
    await expect(row.getByRole('term').filter({ hasText: 'Approved time to date' }).locator('..').getByRole('definition'))
      .toHaveText(expectedText(expectedApproved));
    await expect(page.getByText(/Estimated cost to complete|Forecast contribution|Estimated budget variance/)).toHaveCount(0);
    expect(fetched).toBe(true);
    expect(forbiddenRequests).toEqual([]);
  } finally { await context.close(); }
});

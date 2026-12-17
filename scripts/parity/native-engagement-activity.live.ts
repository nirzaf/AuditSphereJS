import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Read scoped recorded activity from the engagement, without dispatch or unsupported source links', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_ACTIVITY_' + k] ?? '';
  const origin = env('ORIGIN'), id = env('ENGAGEMENT_ID'), from = env('FROM'), to = env('TO');
  const cookie = env('MANAGER_COOKIE').match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !cookie || !from || !to)
    throw new Error('Isolated activity browser fixture required.');
  const base = origin + '/api/ui/engagements/' + id + '/activity', build = resolve('dist/ui/browser');
  const writes: string[] = [];
  let observed = false;
  const labels = [env('TASK_LABEL') || 'Operational task activity',
    env('CORRESPONDENCE_LABEL') || 'Correspondence routing recorded', env('NOTIFICATION_LABEL') || 'Commercial notification recorded'];
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') { writes.push(request.method() + ':' + url.pathname); return route.abort(); }
      if (origin + url.pathname === base && url.searchParams.get('from') === from && url.searchParams.get('to') === to) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result).toMatchObject({ engagementId: id, from, to, nativeActivityOnly: true, supportedSources: [3, 6, 7] });
        expect(new Set(result.items.map((row: { source: number }) => row.source))).toEqual(new Set([3, 6, 7]));
        observed = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/engagements/' + id + '#engagement-history');
    const disclosure = page.locator('#engagement-history');
    await disclosure.locator('summary').click();
    const activity = disclosure.getByRole('region', { name: 'Activity' });
    await activity.getByLabel('To (UTC)').fill(to);
    await activity.getByLabel('From (UTC)').fill(from);
    const events = activity.getByRole('list', { name: 'Recorded engagement activity' });
    for (const label of labels) await expect(events.getByText(label, { exact: true }).first()).toBeVisible();
    await expect(activity.getByText(/Other activity sources are not included/)).toBeVisible();
    await expect(events.getByRole('link', { name: 'Open source workspace' })).toHaveCount(0);
    expect(observed).toBe(true);
    expect(writes).toEqual([]);
    const staff = env('STAFF_COOKIE');
    if (staff) {
      const denied = await context.request.get(base + '?' + new URLSearchParams({ from, to, pageSize: '50' }),
        { headers: { Cookie: staff }, maxRedirects: 0 });
      expect(denied.status()).toBe(403);
    }
  } finally { await context.close(); }
});

import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Accept exact deployed synthetic terms with a genuine portal session, recover state, then read scoped finance activity', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_PORTAL_ACCOUNT_' + k] ?? '';
  const origin = env('ORIGIN'), digest = env('TERMS_DIGEST'), expectedEvent = env('EXPECTED_EVENT') || 'Invoice posted';
  const token = env('SESSION_COOKIE').match(/^auditsphere_portal_session=([^;\s=]+)$/)?.[1];
  const csrf = env('CSRF_COOKIE').match(/^auditsphere_portal_csrf=([a-f0-9]{64})$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !/^[a-f0-9]{64}$/.test(digest) || !token || !csrf)
    throw new Error('Isolated rotated portal terms fixture required.');
  const build = resolve('dist/ui/browser'), endpoint = '/api/ui/portal/first-sign-in';
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let posted = false, observedCompleted = false, observedActivity = false;
  try {
    await context.addCookies([
      { name: 'auditsphere_portal_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'auditsphere_portal_csrf', value: csrf, url: origin, httpOnly: false, sameSite: 'Lax' },
    ]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') {
        writes.push(request.method() + ':' + url.pathname);
        if (request.method() !== 'POST' || url.pathname !== endpoint || posted) return route.abort();
        expect(request.postDataJSON()).toEqual({ acknowledged: true, termsDigest: digest, engagementId: expect.any(String) });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ value: true });
        posted = true;
        return route.abort();
      }
      if (url.pathname === endpoint) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const terms = await response.json();
        expect(terms).toMatchObject({ available: !posted, completed: posted, termsDigest: digest });
        if (terms.completed) observedCompleted = true;
        return route.fulfill({ response });
      }
      if (url.pathname === '/api/ui/portal/activity') {
        expect(observedCompleted).toBe(true);
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result.nativeFinanceActivityOnly).toBe(true);
        expect(result.items).toContainEqual(expect.objectContaining({ label: expectedEvent }));
        expect(result.items.every((event: { kind: string }) => ['INVOICE_POSTED', 'INVOICE_SENT', 'PAYMENT_RECEIPT'].includes(event.kind))).toBe(true);
        observedActivity = true;
        return route.fulfill({ response });
      }
      if (url.pathname === '/api/ui/portal') throw new Error('Broad portal workspace must not open on standalone account.');
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/portal/account');
    const panel = page.getByRole('region', { name: 'Exact portal terms' });
    await expect(panel.getByText(digest, { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Accept exact portal terms' })).toBeDisabled();
    expect(observedActivity).toBe(false);
    await panel.getByRole('checkbox', { name: 'I have read and accept these exact portal terms.' }).check();
    await panel.getByRole('button', { name: 'Accept exact portal terms' }).click();
    await expect(panel.getByText(/^Acceptance is not confirmed yet\./)).toBeVisible();
    await panel.getByRole('button', { name: 'Check recorded terms acceptance' }).click();
    await expect(panel.getByText('Exact portal terms acceptance is recorded.')).toBeVisible();
    const activity = page.getByRole('region', { name: 'Your client activity' });
    await expect(activity.getByText(expectedEvent, { exact: false }).first()).toBeVisible();
    await expect(activity.getByText(/does not verify delivery/)).toBeVisible();
    await expect(activity.getByRole('link')).toHaveCount(0);
    expect(observedActivity).toBe(true);
    expect(writes).toEqual(['POST:' + endpoint]);
  } finally { await context.close(); }
});

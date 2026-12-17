import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Reserve one real workpaper, recover current state, block another editor, and release', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_WORKPAPER_RESERVATION_' + key] ?? '';
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID'), id = env('WORKPAPER_ID');
  const cookie = (key: string) => env(key).match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const staff = cookie('STAFF_COOKIE'), other = cookie('OTHER_COOKIE');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !engagementId || !staff || !other || staff === other)
    throw new Error('Isolated workpaper reservation browser fixture required.');
  const build = resolve('dist/ui/browser');
  const state = '/api/ui/audit/workpapers/' + id + '/commands/state';
  const acquire = '/api/ui/engagements/' + engagementId + '/locks';
  const writes: string[] = [];
  let lockId = '', observedRecovery = false, dropped = false;
  const maker = await browser.newContext({ serviceWorkers: 'block' });
  const alternate = await browser.newContext({ serviceWorkers: 'block' });
  try {
    for (const [context, value] of [[maker, staff], [alternate, other]] as const) {
      await context.addCookies([{ name: 'auditsphere_session', value, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (request.method() === 'POST') {
          writes.push(url.pathname);
          if (context !== maker) return route.abort();
          if (url.pathname === acquire && !dropped) {
            expect(request.postDataJSON()).toEqual({ documentKey: id });
            const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
            expect(response.ok()).toBe(true);
            lockId = (await response.json()).value;
            expect(lockId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
            dropped = true;
            return route.abort();
          }
          if (lockId && url.pathname === '/api/ui/locks/' + lockId + '/release') {
            expect(request.postDataJSON()).toEqual({});
            return route.continue();
          }
          return route.abort();
        }
        if (url.pathname === state && dropped && context === maker) {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const result = await response.json();
          if (result.reservation?.heldByMe) {
            expect(result.reservation).toMatchObject({ nativeWorkpaperOnly: true, workpaperId: id,
              lockId, heldByMe: true, writeBlocked: false });
            observedRecovery = true;
          }
          return route.fulfill({ response });
        }
        if (!url.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
      });
    }
    const a = await maker.newPage();
    await a.goto(origin + '/ui/app/audit/workpapers/' + id);
    const panel = a.getByRole('region', { name: 'Workpaper reservation' });
    await panel.getByRole('button', { name: 'Reserve workpaper' }).click();
    await expect(panel.getByText('Reserved by you', { exact: true })).toBeVisible();
    await expect(panel.getByText(/Reservation outcome was not confirmed/)).toBeVisible();
    expect(observedRecovery).toBe(true);

    const b = await alternate.newPage();
    await b.goto(origin + '/ui/app/audit/workpapers/' + id);
    const otherPanel = b.getByRole('region', { name: 'Workpaper reservation' });
    await expect(otherPanel.getByText('Reserved by another user', { exact: true })).toBeVisible();
    await expect(b.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    await expect(b.getByRole('button', { name: 'Submit for review' })).toBeDisabled();
    await expect(b.getByRole('textbox', { name: 'Work performed' })).not.toBeEditable();

    await panel.getByRole('button', { name: 'Release reservation' }).click();
    await expect(panel.getByText('Not reserved', { exact: true })).toBeVisible();
    await otherPanel.getByRole('button', { name: 'Check reservation' }).click();
    await expect(otherPanel.getByText('Not reserved', { exact: true })).toBeVisible();
    await expect(b.getByRole('textbox', { name: 'Work performed' })).toBeEditable();
    expect(writes).toEqual([acquire, '/api/ui/locks/' + lockId + '/release']);
  } finally { await maker.close(); await alternate.close(); }
});

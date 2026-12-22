import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('client archive and restore retain history and respect client-wide authority', async ({ browser }) => {
  const origin = process.env['CLIENT_ARCHIVE_ORIGIN'];
  const client = process.env['ARCHIVE_CLIENT'], limited = process.env['LIMITED_CLIENT'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !client || !limited || client === limited)
    throw new Error('Isolated client archive fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(error.name));
    page.on('response', response => {
      if (response.url().startsWith(origin + '/api/ui/') && response.status() >= 400)
        failures.push(response.status() + ' ' + new URL(response.url()).pathname);
    });
    const root = resolve('dist/ui/browser');
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const action = page.locator('[data-client-archive]');
    const history = page.locator('[aria-label="Archived client history"]');
    await page.goto(origin + '/ui/app/clients/' + limited);
    await expect(history).toBeVisible();
    await expect(action).toHaveCount(0);
    await page.goto(origin + '/ui/app/clients/' + client);
    for (const [width, archived, revision] of [[1280, false, '7'], [390, true, '8']] as const) {
      await page.setViewportSize({ width, height: 900 });
      await expect(action).toHaveText(archived ? 'Archive client' : 'Restore client');
      const response = page.waitForResponse(r => r.request().method() === 'PUT' &&
        r.url() === origin + '/api/ui/clients/' + client + '/archive-state');
      await action.click();
      const result = await response;
      expect(result.request().postDataJSON()).toEqual({ isArchived: archived, expectedRevision: revision });
      expect(result.status()).toBe(200);
      await expect(action).toHaveText(archived ? 'Restore client' : 'Archive client');
      await page.reload();
      await expect(action).toHaveText(archived ? 'Restore client' : 'Archive client');
      await expect(history).toHaveCount(archived ? 1 : 0);
    }
    expect(failures).toEqual([]);
  } finally {
    await context.close();
  }
});

import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

// The fixture serves real staff sessions, engagement records and progress. Only the
// application assets come from disk; API requests are never replaced by screenshots.
test('engagement progress keeps the release blocked after the required work is done', async ({ browser }, info) => {
  test.setTimeout(90_000);
  const origin = process.env['PROGRESS_FIXTURE_ORIGIN'];
  const id = process.env['PROGRESS_FIXTURE_ID'];
  const source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !id) throw new Error('Local progress fixture required');
  const clientId = process.env['PROGRESS_CLIENT_ID'];
  const roots = source ? [resolve(source), resolve('dist/ui/browser')] : [resolve('dist/ui/browser')];
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const signIn = await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 });
  expect(signIn.status()).toBe(302);
  const views = [];
  const originals = new Map<string, Buffer>();
  for (const root of roots) {
    const page = await context.newPage();
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      if (!file.startsWith(root + sep)) return route.abort();
      return route.fulfill({ path: file });
    });
    if (clientId) {
      for (const [path, endpoint, heading, count] of [
        ['/ui/app/clients/' + clientId, '/api/ui/clients/' + clientId + '/progress', 'Progress by engagement', 1],
        ['/ui/app', '/api/ui/portfolio/progress', 'Engagement progress', 2],
      ] as const) {
        const pending = page.waitForResponse(r => r.url() === origin + endpoint, { timeout: 20_000 });
        await page.goto(origin + path);
        const result = await pending;
        expect(result.status()).toBe(200);
        expect(result.headers()['cache-control']).toBe('no-store');
        const tracker = page.getByRole('region', { name: heading, exact: true });
        await expect(tracker.locator('tbody tr')).toHaveCount(count);
        const row = tracker.getByRole('row').filter({ hasText: 'Progress client' });
        await expect(row).toContainText('99%');
        await expect(row).toContainText('2 of 2 required steps');
        await row.locator('summary').click();
        await expect(row).toContainText('Some engagement readiness details are restricted to firm-wide management.');
        await expect(row.getByRole('rowheader').getByRole('link')).toHaveAttribute('href', '/ui/app/engagements/' + id);
        await expect(tracker.getByRole('button', { name: 'Next progress page' })).toBeDisabled();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 2200 });
          await page.mouse.move(0, 0);
          await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
          await tracker.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
          const name = (count === 1 ? 'client' : 'portfolio') + '-' + width;
          const path = info.outputPath(name + (source && root === roots[0] ? '-source' : '-target') + '.png');
          const image = await tracker.screenshot({ path, animations: 'disabled', caret: 'hide' });
          if (source && root === roots[0]) originals.set(name, image);
          else if (source) expect.soft(image.equals(originals.get(name)!), 'progress ' + name).toBe(true);
        }
      }
      continue;
    }
    const response = page.waitForResponse(r => r.url() === origin + '/api/ui/engagements/' + id + '/progress');
    await page.goto(origin + '/ui/app/engagements/' + id);
    const progress = await response;
    expect(progress.status()).toBe(200);
    expect(progress.headers()['cache-control']).toBe('no-store');
    const tracker = page.getByRole('region', { name: 'Engagement progress', exact: true });
    await expect(tracker.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '99', { timeout: 20_000 });
    await expect(tracker).toContainText('All required steps are complete; open gates prevent completion.');
    await expect(tracker.getByRole('note')).toContainText('Some engagement readiness details are restricted to firm-wide management.');
    await expect(tracker.locator('[aria-current=step]')).toHaveText('Client onboarding');
    await tracker.locator('summary').click();
    const row = tracker.getByRole('row').filter({ hasText: 'Verify signed commercial scope' });
    await expect(row).toContainText(/completed/i);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    views.push({ page, tracker });
  }
  if (clientId) {
    expect(originals.size).toBe(source ? 4 : 0);
    await context.close();
    return;
  }
  expect(views).toHaveLength(roots.length);
  for (const width of [390, 1440]) {
    const images = [];
    for (const [index, { page, tracker }] of views.entries()) {
      await page.setViewportSize({ width, height: 2400 });
      await page.mouse.move(0, 0);
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await tracker.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const path = info.outputPath('progress-' + (source && !index ? 'source' : 'target') + '-' + width + '.png');
      images.push(await tracker.screenshot({ path, animations: 'disabled', caret: 'hide' }));
    }
    if (source) expect.soft(images[0].equals(images[1]), 'engagement progress at ' + width + 'px').toBe(true);
  }
  await context.close();
});

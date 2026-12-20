import { expect, test, type Locator } from '@playwright/test';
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
  const grouped = process.env['PROGRESS_GROUPED'] === '1';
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
    const comparePanel = async (tracker: Locator, panel: string) => {
      await page.evaluate(() => document.fonts.ready.then(() => true));
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 2200 });
        await page.mouse.move(0, 0);
        await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        await tracker.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        const name = panel + '-' + width;
        const path = info.outputPath(name + (source && root === roots[0] ? '-source' : '-target') + '.png');
        const options = { animations: 'disabled', caret: 'hide' } as const;
        // Portfolio notices above the panel wrap differently. Retain the natural capture,
        // then align the page by less than one CSS pixel without changing panel layout.
        const align = panel === 'portfolio' || panel === 'overview';
        if (align) await tracker.screenshot({ ...options, path: path.replace('.png', '-natural.png') });
        const before = await tracker.boundingBox();
        if (!before) throw new Error('Progress panel missing');
        const offset = Math.round(before.y) - before.y;
        const alignment = align && offset ? await page.addStyleTag({
          content: `body { position: relative; top: ${offset}px; }`,
        }) : null;
        let image: Buffer;
        try {
          const after = await tracker.boundingBox();
          expect(after).toEqual({ ...before, y: align ? Math.round(before.y) : before.y });
          image = await tracker.screenshot({ ...options, path });
        } finally {
          await alignment?.evaluate(tag => { tag.parentNode?.removeChild(tag); });
        }
        if (source && root === roots[0]) originals.set(name, image);
        else if (source) expect.soft(image.equals(originals.get(name)!), 'progress ' + name).toBe(true);
      }
    };
    if (clientId && grouped) {
      const url = origin + '/api/ui/portfolio/client-progress';
      const list = page.waitForResponse(r => r.url().startsWith(url + '?'));
      await page.goto(origin + '/ui/app?view=progress');
      const result = await list;
      expect(result.status()).toBe(200);
      expect(result.headers()['cache-control']).toBe('no-store');
      const tracker = page.locator('audit-client-progress-tracker');
      const rows = tracker.locator('.client-progress-rows > tbody > tr');
      await expect(rows).toHaveCount(2);
      const row = rows.filter({ hasText: 'Progress client' });
      await expect(row.getByRole('link', { name: 'Open client' })).toHaveAttribute('href', '/ui/app/clients/' + clientId);
      const pending = page.waitForResponse(r => r.url().startsWith(url + '/' + clientId + '/engagements?'));
      await row.getByRole('button', { name: 'View matching engagements' }).click();
      const detail = await pending;
      expect(detail.status()).toBe(200);
      expect(detail.headers()['cache-control']).toBe('no-store');
      const section = tracker.getByRole('region', { name: 'Engagements for Progress client' });
      await expect(section).toContainText('4 matching visible engagements.');
      const table = section.getByRole('table', { name: 'Matching engagement details' });
      await expect(table.locator('tbody tr')).toHaveCount(4);
      await expect(table).toContainText('99%');
      await comparePanel(table, 'grouped');
      await tracker.locator('input[name=search]').fill('Progress');
      await tracker.locator('input[name=periodFrom]').fill('2026-12-31');
      await tracker.locator('input[name=periodTo]').fill('2027-01-01');
      const filtered = page.waitForResponse(r => r.url().startsWith(url + '?') && r.url().includes('periodFrom=2026-12-31'));
      await tracker.getByRole('button', { name: 'Apply' }).click();
      expect((await filtered).status()).toBe(200);
      await expect(rows).toHaveCount(1);
      await expect(tracker.locator('.progress-metrics dd')).toHaveText(['1', '2']);
      await expect(row).toContainText('2 matching visible engagements');
      continue;
    }
    if (clientId) {
      for (const [path, endpoint, heading, count] of [
        ['/ui/app/clients/' + clientId, '/api/ui/clients/' + clientId + '/progress', 'Progress by engagement', 1],
        ['/ui/app', '/api/ui/portfolio/progress', 'Engagement progress', 2],
        ['/ui/app/overview', '/api/ui/portfolio/progress', 'Engagement progress', 2],
      ] as const) {
        const pending = page.waitForResponse(r => r.url() === origin + endpoint, { timeout: 20_000 });
        await page.goto(origin + path);
        if (path === '/ui/app/overview') await expect(page).toHaveURL(origin + '/ui/app');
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
        await comparePanel(tracker, count === 1 ? 'client' : path === '/ui/app/overview' ? 'overview' : 'portfolio');
      }
      continue;
    }
    // The same Partner still has an unsupported advisory engagement in scope here.
    const denied = page.waitForResponse(r => r.url() === origin + '/api/ui/portfolio/progress');
    await page.goto(origin + '/ui/app/overview');
    await expect(page).toHaveURL(origin + '/ui/app');
    const refusal = await denied;
    expect(refusal.status()).toBe(409);
    expect(refusal.headers()['cache-control']).toBe('no-store');
    const body = await refusal.json();
    expect(body.code).toBe('progress.evidence-unsupported');
    expect(body).not.toHaveProperty('items');
    expect(body).not.toHaveProperty('total');
    const overview = page.getByRole('region', { name: 'Engagement progress', exact: true });
    await expect(overview).toContainText('No percentage is available.');
    await expect(overview.getByRole('table')).toHaveCount(0);
    await expect(overview).not.toContainText(/\d+%/);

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
    expect(originals.size).toBe(source ? grouped ? 2 : 6 : 0);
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

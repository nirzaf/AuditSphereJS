import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

// Run only from the fee-payments integration fixture. Both Angular builds use the same
// isolated NestJS + PostgreSQL service. Only static Angular files are served from disk.
test('Partner compares the review, activates and recovers a lost confirmation', async ({ browser }, info) => {
  test.setTimeout(150_000);
  const origin = process.env['ACTIVATION_FIXTURE_ORIGIN'];
  const engagementId = process.env['ACTIVATION_FIXTURE_ID'];
  const source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !engagementId || !source) throw new Error('Local activation fixture required');
  const endpoint = `${origin}/api/ui/engagements/${engagementId}/activation-review`;
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  const signedIn = await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 });
  expect(signedIn.status()).toBe(302);
  const pages = [];
  for (const root of [resolve(source), resolve('dist/ui/browser')]) {
    const page = await context.newPage();
    await page.route('**/ui/**', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      if (!file.startsWith(root + sep)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.goto(`${origin}/ui/app/engagements/${engagementId}`);
    const panel = page.getByRole('region', { name: 'Client onboarding readiness' });
    const activate = panel.getByRole('link', { name: 'Review and activate the engagement' });
    await expect(activate).toBeVisible({ timeout: 25_000 });
    await expect(panel.locator('article')).toHaveCount(4);
    await expect(panel.getByRole('status')).toHaveAttribute('data-status', 'READY_FOR_REVIEW');
    await page.evaluate(() => document.fonts.ready.then(() => true));
    pages.push(page);
  }
  for (const width of [390, 1440]) {
    const images = [];
    for (const [index, page] of pages.entries()) {
      // Keep the complete panel below sticky navigation without hiding or restyling the page.
      await page.setViewportSize({ width, height: 2000 });
      const panel = page.getByRole('region', { name: 'Client onboarding readiness' });
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await panel.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      for (const heading of await panel.getByRole('heading').all()) {
        await expect.poll(() => heading.evaluate(element => {
          const box = element.getBoundingClientRect();
          const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return element.contains(top) || { heading: element.tagName, top: top?.tagName, x: box.x, y: box.y, width: box.width };
        })).toBe(true);
      }
      const path = info.outputPath(`readiness-${index ? 'target' : 'source'}-${width}.png`);
      // Keep the natural capture. As in intake.live.ts, isolate rasterization from the
      // document offset of the surrounding workspace without shifting panel geometry.
      await panel.screenshot({ path: path.replace('.png', '-natural.png'), animations: 'disabled', caret: 'hide' });
      const before = await panel.boundingBox();
      const previous = await panel.evaluate(element => {
        const value = element.style.willChange;
        element.style.willChange = 'transform';
        return value;
      });
      try {
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        expect(await panel.boundingBox()).toEqual(before);
        images.push(await panel.screenshot({ path, animations: 'disabled', caret: 'hide' }));
      } finally {
        await panel.evaluate((element, value) => { element.style.willChange = value; }, previous);
      }
    }
    expect.soft(images[0].equals(images[1]), `onboarding readiness at ${width}px`).toBe(true);
  }
  for (const page of pages) {
    const panel = page.getByRole('region', { name: 'Client onboarding readiness' });
    await panel.getByRole('link', { name: 'Review and activate the engagement' }).click();
    await expect(page.getByRole('button', { name: 'Prepare activation review' })).toBeEnabled({ timeout: 25_000 });
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  for (const width of [390, 1440]) {
    const images = [];
    for (const [index, page] of pages.entries()) {
      await page.setViewportSize({ width, height: 900 });
      // Chromium can report the previous viewport's document height during responsive reflow.
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const path = info.outputPath(`${index ? 'target' : 'source'}-${width}.png`);
      images.push(await page.screenshot({ path, fullPage: true, animations: 'disabled', caret: 'hide' }));
    }
    expect.soft(images[0].equals(images[1]), `review at ${width}px`).toBe(true);
  }
  const page = pages[1];
  await page.getByRole('button', { name: 'Prepare activation review' }).click();
  const confirm = page.getByRole('button', { name: 'Confirm engagement activation' });
  await expect(confirm).toBeDisabled({ timeout: 20_000 });
  await page.getByRole('checkbox').check();
  // Submit the actual Angular request twice concurrently, then lose the successful response.
  let committedId: string | undefined;
  let decisionId: string | undefined;
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const [first, second] = await Promise.all([route.fetch(), route.fetch()]);
    expect(first.status()).toBe(200);
    expect(second.status()).toBe(200);
    const body = await first.json();
    expect(await second.json()).toEqual(body);
    committedId = body.value.id;
    decisionId = body.value.acceptanceDecisionId;
    return route.abort('connectionfailed');
  });
  await confirm.click();
  const recover = page.getByRole('button', { name: 'Verify activation receipt' });
  await expect(recover).toBeVisible({ timeout: 30_000 });
  expect(committedId).toBeTruthy();
  await recover.click();
  const receipt = page.getByRole('region', { name: 'Activation receipt' });
  await expect(receipt).toContainText(committedId!, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Acknowledge activation result' }).click();
  expect(decisionId).toBeTruthy();
  await expect(page.getByRole('region', { name: 'Retained activation evidence' })).toContainText(decisionId!, { timeout: 20_000 });
  const clientId = process.env['ACTIVATION_CLIENT_ID'];
  if (!clientId) throw new Error('Local client required');
  for (const browserPage of pages) {
    await browserPage.goto(`${origin}/ui/app/clients/${clientId}`);
    await browserPage.getByRole('button', { name: 'Check offboarding readiness' }).click({ timeout: 20_000 });
    await expect(browserPage.getByRole('region', { name: 'Record a blocked review' })).toBeVisible({ timeout: 20_000 });
    await browserPage.evaluate(() => document.fonts.ready.then(() => true));
  }
  for (const width of [390, 1440]) {
    const images = [];
    for (const [index, browserPage] of pages.entries()) {
      await browserPage.setViewportSize({ width, height: 3000 });
      // The previous click leaves the cursor over different controls after responsive reflow.
      await browserPage.mouse.move(0, 0);
      await browserPage.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const panel = browserPage.getByRole('region', { name: 'Offboarding readiness' });
      await panel.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const assessment = panel.getByRole('status');
      await expect(assessment).toContainText('Assessed');
      const path = info.outputPath(`offboarding-${index ? 'target' : 'source'}-${width}.png`);
      // Independently fetched snapshots have distinct UTC timestamps. Mask only the live status line.
      images.push(await panel.screenshot({ path, animations: 'disabled', caret: 'hide', mask: [assessment] }));
    }
    expect.soft(images[0].equals(images[1]), `offboarding at ${width}px`).toBe(true);
  }
  const review = page.getByRole('region', { name: 'Record a blocked review' });
  const notes = review.getByRole('textbox');
  const disposition = 'Awaiting independent records and finance review.';
  await notes.fill(disposition);
  const closeout = `${origin}/api/ui/clients/${clientId}/offboarding-closeout`;
  await page.route(closeout, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    expect((await response.json()).status).toBe('BLOCKED_DECISION');
    return route.abort('connectionfailed');
  }, { times: 1 });
  await review.getByRole('button', { name: 'Record blocked review' }).click();
  await expect(review.getByRole('button', { name: 'Check original review outcome' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Check offboarding readiness' }).click();
  await notes.fill(disposition);
  await review.getByRole('button', { name: 'Check original review outcome' }).click();
  await expect(review.getByRole('status')).toContainText('BLOCKED_DECISION', { timeout: 15_000 });
  await context.close();
});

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
      await panel.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      for (const heading of await panel.getByRole('heading').all()) {
        await expect.poll(() => heading.evaluate(element => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        })).toBe(true);
      }
      const path = info.outputPath(`readiness-${index ? 'target' : 'source'}-${width}.png`);
      images.push(await panel.screenshot({ path, animations: 'disabled', caret: 'hide' }));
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
  await context.close();
});

import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

// Run only from the period-intake integration fixture. Both Angular builds use the same
// isolated NestJS + PostgreSQL service. Only static Angular files are served from disk.
test('Compare intake and recover a reviewed import in both Angular builds', async ({ browser }, info) => {
  test.setTimeout(150_000);
  const origin = process.env['INTAKE_FIXTURE_ORIGIN'];
  const engagementId = process.env['INTAKE_FIXTURE_ID'];
  const source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !engagementId || !source) throw new Error('Local intake fixture required');
  const endpoint = `${origin}/api/ui/engagements/${engagementId}/tb-intake`;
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
    await page.goto(origin + '/ui/app/engagements/' + engagementId + '/tb-intake');
    const panel = page.getByRole('region', { name: 'Multi-period upload' });
    await expect(panel).toBeVisible({ timeout: 25_000 });
    const preview = page.waitForResponse(r => r.url() === endpoint + '/preview');
    const data = ['PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode',
      '2027,HQ,001,Cash,4.000001,QAR,', '2027,HQ,002,Capital,-4.000001,QAR,'].join('\n');
    await panel.getByLabel('Trial balance file').setInputFiles({ name: 'Export.csv', mimeType: 'text/csv', buffer: Buffer.from(data) });
    expect((await preview).status()).toBe(200);
    await expect(panel.getByRole('cell', { name: 'Not imported' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Import reviewed periods' })).toBeDisabled();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    pages.push({ page, panel });
  }
  for (const width of [390, 1440]) {
    const images = [];
    for (const [index, { page, panel }] of pages.entries()) {
      await page.setViewportSize({ width, height: 2300 });
      await panel.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const png = await panel.screenshot({ animations: 'disabled', path: info.outputPath(`${index ? 'target' : 'reference'}-${width}.png`) });
      images.push(png);
    }
    expect(images[1].equals(images[0])).toBe(true);
  }
  const [reference, target] = pages;
  const imported = target.page.waitForResponse(r => r.url() === endpoint + '/import');
  await target.panel.getByRole('checkbox').check();
  await target.panel.getByRole('button', { name: 'Import reviewed periods' }).click();
  expect((await imported).status()).toBe(200);
  await expect(target.panel.getByText(/Every period has a persisted source receipt/)).toBeVisible();
  await reference.panel.getByRole('button', { name: 'Refresh period receipts' }).click();
  await expect(reference.panel.getByText(/Every period has a persisted source receipt/)).toBeVisible();
  await expect(reference.panel.getByRole('table')).toHaveText(await target.panel.getByRole('table').innerText(), { useInnerText: true });
  await context.close();
});

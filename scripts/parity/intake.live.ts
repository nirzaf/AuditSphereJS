import { readFile } from 'node:fs/promises';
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
    const data = ['PeriodCode,Entity,AccountCode,AccountName,Debit,Credit,Currency,MappingCode',
      '2027,HQ,001,Cash,4.000001,0,QAR,=2+2', '2027,HQ,002,Capital,0,4.000001,QAR,'].join('\n');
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
  const id = await target.panel.getByRole('table').locator('tbody td').last().locator('code').first().innerText();
  for (const { page } of pages) {
    // The reference page was opened before the import. Reload to read the updated dataset list.
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    const picker = page.getByRole('combobox', { name: 'Dataset', exact: true });
    await picker.selectOption(id);
    const panel = page.getByRole('region', { name: 'Imported source records' });
    await expect(panel.getByText('Cash', { exact: true })).toBeVisible();
    await panel.getByLabel('Account code prefix').fill('001');
    const download = panel.getByRole('button', { name: /export.*csv/i });
    await expect(download).toBeDisabled();
    await panel.getByRole('button', { name: 'Apply source filter' }).click();
    await expect(panel.getByText('Capital', { exact: true })).toHaveCount(0);
    await expect(download).toBeEnabled();
    const result = page.waitForEvent('download');
    await download.click();
    const file = await result;
    expect(file.suggestedFilename()).toBe(`auditsphere-tb-${id}-r1.csv`);
    const csv = await readFile(await file.path(), 'utf8');
    expect(csv).toContain('"001","Cash",4.000001,4.000001,0,');
    expect(csv).toContain('"002","Capital",-4.000001,0,4.000001,');
    expect(csv).toContain(`"'=2+2"`);
    await file.delete();
  }
  for (const { page } of pages) {
    const retained = await page.getByRole('combobox', { name: 'Dataset', exact: true })
      .locator('option').filter({ hasText: '2025' }).getAttribute('value');
    expect(retained).toMatch(/^[0-9a-f-]{36}$/i);
    await page.goto(`${origin}/ui/app/accounting/sources/${retained}/acceptance`);
    const receipt = page.getByRole('region', { name: 'Retained acceptance decision' });
    await expect(receipt).toContainText('Reviewer workpaper 410', { timeout: 20000 });
    await expect(receipt).toContainText('This is the currently selected source.');
    await expect(page.getByLabel('Acceptance evidence reference')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  for (const width of [390, 1440]) {
    const evidence = [];
    for (const [index, { page }] of pages.entries()) {
      await page.setViewportSize({ width, height: 1800 });
      const receipt = page.getByRole('region', { name: 'Retained acceptance decision' });
      await receipt.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      evidence.push(await receipt.screenshot({ animations: 'disabled',
        path: info.outputPath(`receipt-${index ? 'target' : 'reference'}-${width}.png`) }));
    }
    expect(evidence[1].equals(evidence[0])).toBe(true);
  }
  await context.close();
});

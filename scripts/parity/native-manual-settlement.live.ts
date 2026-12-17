import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';
test('Native settlement drafts remain drafts and a lost acknowledgement is recovered', async ({ browser }) => {
  const env = (name: string) => process.env['NATIVE_MANUAL_SETTLEMENT_' + name] ?? '';
  const origin = env('ORIGIN'), client = env('CLIENT_ID'), name = env('CLIENT_NAME'), period = env('PERIOD_ID');
  const cookie = env('STAFF_COOKIE').match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const date = env('POSTING_DATE') || '2026-01-02', amount = env('AMOUNT') || '1.250001', cash = env('CASH_ACCOUNT_CODE') || '101';
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !client || !name || !period || !cookie) throw new Error('Isolated native settlement fixture required');
  const base = origin + '/api/ui/accounting/clients/' + client, build = resolve('dist/ui/browser');
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let command = '', savedHash = '', digest = '', recovered = false, kind = '';
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() !== 'GET') {
        const preview = req.url() === base + '/manual-settlements/preview';
        writes.push(preview ? 'preview' : req.url() === base + '/manual-settlements' ? 'save' : 'unexpected');
        if (req.method() !== 'POST' || (!preview && req.url() !== base + '/manual-settlements')) return route.abort();
        const body = req.postDataJSON();
        expect(body).toMatchObject({ sourceKind: kind, amount, postingDate: date, cashAccountCode: cash, periodId: period, reviewed: true });
        if (!preview) expect(body).toMatchObject({ commandId: command, previewDigest: digest });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        if (preview) {
          expect(result).toMatchObject({ nativeSettlementDraftOnly: true, sourceKind: kind, amount });
          command = body.commandId; digest = result.digest; savedHash = response.headers()['x-auditsphere-intent-hash'];
          expect(savedHash).toMatch(/^[a-f0-9]{64}$/);
        } else {
          expect(result).toMatchObject({ commandId: command, outcome: 'DRAFT' });
          if (kind === 'SALES_RECEIPT') return route.abort();
        }
        return route.fulfill({ response });
      }
      if (command && req.url() === base + '/manual-settlement-requests/' + command) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ commandId: command, intentHash: savedHash, found: true, draft: { status: 'DRAFT', revision: '1', postingDate: date } });
        if (kind === 'SALES_RECEIPT') recovered = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(name); await search.press('Enter');
    await page.getByRole('button', { name, exact: true }).click();
    const panel = page.getByRole('region', { name: 'Native manual settlement drafts' });
    for (const [side, party] of [['SALES_RECEIPT', env('CUSTOMER_ID')], ['SUPPLIER_PAYMENT', env('SUPPLIER_ID')]]) {
      kind = side;
      await panel.getByRole('combobox', { name: 'Type', exact: true }).selectOption(side);
      await panel.getByLabel('Posting date').fill(date);
      await panel.getByRole('combobox', { name: 'Period', exact: true }).selectOption(period);
      await panel.getByRole('combobox', { name: 'Customer or supplier', exact: true }).selectOption(party);
      await panel.getByRole('combobox', { name: 'Cash or bank ledger account', exact: true }).selectOption(cash);
      await panel.getByLabel('Amount', { exact: true }).fill(amount);
      await panel.getByLabel('External reference').fill('BROWSER-SETTLEMENT-REF-' + side);
      await panel.getByLabel('Evidence reference').fill('Browser synthetic retained reference');
      await panel.getByLabel('Journal number').fill('BROWSER-SETTLEMENT-' + side);
      await panel.getByLabel('Description', { exact: true }).fill('Synthetic external settlement draft');
      await panel.getByRole('checkbox').check();
      await panel.getByRole('button', { name: 'Preview settlement journal' }).click();
      await panel.getByRole('button', { name: 'Create draft for independent review' }).click();
      if (side === 'SALES_RECEIPT') await panel.getByRole('button', { name: 'Check retained settlement draft' }).click();
      await expect(panel.getByRole('list', { name: 'Retained settlement draft lines' })).toContainText(amount);
      await panel.getByRole('button', { name: 'Acknowledge exact journal draft' }).click();
      await expect(panel.getByText(/not posted and no bank payment was initiated/)).toBeVisible();
    }
    expect(writes).toEqual(['preview','save','preview','save']);
    expect(recovered).toBe(true);
  } finally { await context.close().catch(() => undefined); }
});

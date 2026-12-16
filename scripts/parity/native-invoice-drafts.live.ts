import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Create native sales and purchase drafts with no posting, and recover a lost sales response', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_INVOICE_' + k];
  const origin = env('ORIGIN'), client = env('CLIENT_ID'), name = env('CLIENT_NAME'), income = env('INCOME_CODE'), expense = env('EXPENSE_CODE');
  const customer = env('CUSTOMER_NAME'), supplier = env('SUPPLIER_NAME'), cookie = env('STAFF_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !client || !name || !income || !expense || !customer || !supplier || !cookie)
    throw new Error('Isolated native invoice fixture required.');
  const base = origin + '/api/ui/accounting/clients/' + client;
  const build = resolve('dist/ui/browser');
  const writes: string[] = [];
  let command: string | undefined;
  let recovered = false;
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    const workspace = await context.request.get(base, { maxRedirects: 0 });
    expect(workspace.ok()).toBe(true);
    const setup = (await workspace.json()).nativeBookkeepingSetup.invoiceSetup;
    const date = setup.period.start;
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') {
        writes.push(request.method() + ':' + request.url());
        const sale = request.url() === base + '/sales-invoice-drafts';
        if (request.method() !== 'POST' || !sale && request.url() !== base + '/purchase-invoice-drafts') return route.abort();
        const body = request.postDataJSON();
        expect(body).toMatchObject({ invoiceId: null, periodId: setup.period.id, reviewed: true, currency: setup.period.currency,
          expectedRevision: sale ? '0' : 0, policy: { decimalPlaces: 2, midpointRule: 'TO_EVEN', residualTreatment: 'REJECT' },
          lines: [expect.objectContaining({ accountCode: sale ? income : expense, quantity: '1', unitPrice: '12.50', discount: '0' })] });
        if (!sale) expect(body).toMatchObject({ sourceReceiptId: null, statedNet: '12.50', statedTax: '0.00', statedGross: '12.50',
          lines: [expect.objectContaining({ taxTreatment: 'NONE', taxes: [] })] });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ nativeDraftOnly: true, revision: '1', commandId: body.commandId });
        if (sale) { command = body.commandId; return route.abort(); }
        return route.fulfill({ response });
      }
      if (command && request.url() === base + '/sales-invoice-draft-requests/' + command) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ nativeDraftOnly: true, revision: '1', commandId: command });
        recovered = true; return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(name); await search.press('Enter');
    await page.getByRole('button', { name, exact: true }).click();
    const form = page.getByRole('region', { name: 'Native manual invoice drafts' });
    async function fill(mode: 'sales' | 'purchase', label: string, account: string, reference: string) {
      await form.getByLabel('Invoice draft type').selectOption(mode);
      await form.getByRole('button', { name: 'Load eligible invoice parties' }).click();
      await form.getByRole('combobox', { name: 'Invoice party', exact: true }).selectOption({ label });
      await form.getByLabel('Draft reference', { exact: true }).fill(reference);
      await form.getByLabel('Invoice source reference').fill(reference + '-SRC');
      await form.getByLabel('Invoice evidence reference').fill(reference + '-EVIDENCE');
      for (const type of ['document', 'accounting', 'supply', 'due']) await form.getByLabel('Invoice ' + type + ' date').fill(date);
      if (mode === 'purchase') { await form.getByLabel('Invoice receipt date').fill(date); await form.getByLabel('Stated purchase total (net equals gross)').fill('12.50'); }
      await form.getByLabel('Approved invoice account code').fill(account);
      await form.getByLabel('Invoice line description').fill('Synthetic invoice line');
      await form.getByLabel('Invoice quantity').fill('1');
      await form.getByLabel('Invoice unit price').fill('12.50');
      await form.getByRole('checkbox').check();
      await form.getByRole('button', { name: 'Save native invoice draft' }).click();
    }
    await fill('sales', customer, income, 'BROWSER-NATIVE-SALES-001');
    await expect(form.getByText(/Invoice draft outcome unconfirmed/)).toBeVisible();
    await form.getByRole('button', { name: 'Recover exact native invoice draft' }).click();
    await expect(form.getByRole('heading', { name: 'Retained sales draft BROWSER-NATIVE-SALES-001' })).toBeVisible();
    expect(recovered).toBe(true);
    await fill('purchase', supplier, expense, 'BROWSER-NATIVE-PURCHASE-001');
    await expect(form.getByRole('heading', { name: 'Retained purchase draft BROWSER-NATIVE-PURCHASE-001' })).toBeVisible();
    await form.getByRole('button', { name: 'List my purchase drafts' }).click();
    await form.getByRole('button', { name: 'BROWSER-NATIVE-PURCHASE-001', exact: true }).click();
    await expect(form.getByRole('heading', { name: 'Retained purchase draft BROWSER-NATIVE-PURCHASE-001' })).toBeVisible();
    expect(writes).toEqual(['POST:' + base + '/sales-invoice-drafts', 'POST:' + base + '/purchase-invoice-drafts']);
  } finally { await context.close(); }
});

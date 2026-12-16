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
  const revise = process.env['RUN_NATIVE_INVOICE_REVISION_BROWSER'] === '1';
  const writes: string[] = [];
  const heads = new Map<string, { id: string; revisionId: string; commandId: string }>();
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
        const prior = heads.get(request.url());
        expect(body).toMatchObject({ invoiceId: prior?.id ?? null, periodId: setup.period.id, reviewed: true, currency: setup.period.currency,
          expectedRevision: sale ? prior ? '1' : '0' : prior ? 1 : 0, policy: { decimalPlaces: 2, midpointRule: 'TO_EVEN', residualTreatment: 'REJECT' },
          lines: [expect.objectContaining({ accountCode: sale ? income : expense, description: prior ? 'Synthetic invoice revised line' : 'Synthetic invoice line', quantity: prior ? '1.000000' : '1', unitPrice: prior ? '12.500000' : '12.50', discount: prior ? '0.000000' : '0' })] });
        if (!sale) expect(body).toMatchObject({ sourceReceiptId: null, statedNet: '12.50', statedTax: '0.00', statedGross: '12.50',
          lines: [expect.objectContaining({ taxTreatment: 'NONE', taxes: [] })] });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const retained = await response.json();
        expect(retained).toMatchObject({ nativeDraftOnly: true, revision: prior ? '2' : '1', commandId: body.commandId });
        if (prior) expect(retained).toMatchObject({ invoiceId: prior.id, previousRevisionId: prior.revisionId,
          snapshot: { lines: [expect.objectContaining({ description: 'Synthetic invoice revised line' })] } });
        else heads.set(request.url(), { id: retained.invoiceId, revisionId: retained.id, commandId: retained.commandId });
        if (prior) expect(body.commandId).not.toBe(prior.commandId);
        if (sale && !prior) { command = body.commandId; return route.abort(); }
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
    async function reviseDraft(ref: string) {
      await form.getByRole('button', { name: 'Revise exact retained draft' }).click();
      await expect(form.getByLabel('Draft reference', { exact: true })).toHaveValue(ref);
      await expect(form.getByLabel('Invoice quantity')).toHaveValue('1.000000');
      await form.getByLabel('Invoice line description').fill('Synthetic invoice revised line');
      await expect(form.getByLabel('Invoice line description')).toHaveValue('Synthetic invoice revised line');
      await form.getByRole('checkbox').check();
      await form.getByRole('button', { name: 'Save native invoice revision' }).click();
      await expect(form.getByText(/DRAFT · revision 2/)).toBeVisible();
      await expect(form.getByRole('table', { name: 'Retained invoice preparation lines' })).toContainText('Synthetic invoice revised line');
    }
    if (revise) {
      await reviseDraft('BROWSER-NATIVE-SALES-001');
      await form.getByLabel('Saved invoice draft ID').fill(heads.get(base + '/sales-invoice-drafts')!.id);
      await form.getByLabel('Saved sales revision (optional)').fill('1');
      await form.getByRole('button', { name: 'Open my exact invoice draft' }).click();
      await expect(form.getByText(/DRAFT · revision 1/)).toBeVisible();
      await expect(form.getByRole('button', { name: 'Revise exact retained draft' })).toHaveCount(0);
    }
    await fill('purchase', supplier, expense, 'BROWSER-NATIVE-PURCHASE-001');
    await expect(form.getByRole('heading', { name: 'Retained purchase draft BROWSER-NATIVE-PURCHASE-001' })).toBeVisible();
    if (revise) await reviseDraft('BROWSER-NATIVE-PURCHASE-001');
    await form.getByRole('button', { name: 'List my purchase drafts' }).click();
    await form.getByRole('button', { name: 'BROWSER-NATIVE-PURCHASE-001', exact: true }).click();
    await expect(form.getByRole('heading', { name: 'Retained purchase draft BROWSER-NATIVE-PURCHASE-001' })).toBeVisible();
    const sale = 'POST:' + base + '/sales-invoice-drafts', purchase = 'POST:' + base + '/purchase-invoice-drafts';
    expect(writes).toEqual(revise ? [sale, sale, purchase, purchase] : [sale, purchase]);
  } finally { await context.close(); }
});

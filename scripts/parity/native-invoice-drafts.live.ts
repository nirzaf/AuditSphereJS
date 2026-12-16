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
  const approval = process.env['RUN_NATIVE_INVOICE_APPROVAL_BROWSER'] === '1';
  const openItems = process.env['RUN_NATIVE_OPEN_ITEMS_BROWSER'] === '1';
  if (openItems && !approval) throw new Error('Open-item proof requires real invoice posting.');
  const history = process.env['RUN_NATIVE_INVOICE_HISTORY_BROWSER'] === '1';
  const lifecycle = process.env['RUN_NATIVE_INVOICE_REVIEW_BROWSER'] === '1';
  if ((history || approval) && !lifecycle) throw new Error('Native invoice history requires the real submit and return workflow.');
  const independentCookie = env('REVIEWER_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const ar = env('AR_ROLE_ID'), ap = env('AP_ROLE_ID');
  if (lifecycle && (!independentCookie || independentCookie === cookie || !ar || !ap)) throw new Error('Independent invoice reviewer fixture required.');
  const submissionIds = new Map<string, string>();
  const digests = new Map<string, string>();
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
        const match = /^\/(sales|purchase)-invoices\/([0-9a-f-]+)\/(preview|submit)$/.exec(request.url().slice(base.length));
        if (lifecycle && request.method() === 'POST' && match) {
          const [, type, invoice, action] = match;
          const body = request.postDataJSON();
          expect(body.expectedDraftRevision).toBe(revise ? '2' : '1');
          expect(body[type === 'sales' ? 'receivableRoleId' : 'payableRoleId']).toBe(type === 'sales' ? ar : ap);
          expect(body.reviewed).toBe(action === 'submit');
          if (action === 'submit') expect(body.previewDigest).toBe(digests.get(type));
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const returned = await response.json();
          if (action === 'preview') { expect(returned).toMatchObject({ invoiceId: invoice, nativeReturnOnly: true }); digests.set(type, returned.digest); }
          else { expect(returned).toMatchObject({ invoiceId: invoice, commandId: body.commandId, outcome: 'SUBMITTED' }); submissionIds.set(type, returned.submissionId); }
          return route.fulfill({ response });
        }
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
      await form.getByLabel('Invoice evidence reference').fill('Synthetic native invoice review evidence');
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
    async function submit(type: 'sales' | 'purchase') {
      const nativeSubmit = form.getByRole('region', { name: 'Native invoice submission' });
      await nativeSubmit.getByLabel('Approved invoice control role').selectOption((type === 'sales' ? ar : ap)!);
      if (type === 'sales') await nativeSubmit.getByLabel('Manual sales source basis').fill('Synthetic manual sales basis');
      await nativeSubmit.getByRole('button', { name: 'Preview native invoice submission' }).click();
      await nativeSubmit.getByRole('checkbox').check();
      await nativeSubmit.getByRole('button', { name: 'Submit native invoice for independent review' }).click();
      await expect(nativeSubmit.getByText(/Native invoice submitted/)).toBeVisible();
      expect(submissionIds.get(type)).toBeTruthy();
    }
    if (lifecycle) {
      // Historical sales proof may have selected rev1; only exact current head may submit.
      if (revise) {
        await form.getByLabel('Saved sales revision (optional)').fill('');
        await form.getByRole('button', { name: 'Open my exact invoice draft' }).click();
        await expect(form.getByText(/DRAFT · revision 2/)).toBeVisible();
      }
      await submit('sales');
    }
    await fill('purchase', supplier, expense, 'BROWSER-NATIVE-PURCHASE-001');
    await expect(form.getByRole('heading', { name: 'Retained purchase draft BROWSER-NATIVE-PURCHASE-001' })).toBeVisible();
    if (revise) await reviseDraft('BROWSER-NATIVE-PURCHASE-001');
    await form.getByRole('button', { name: 'List my purchase drafts' }).click();
    await form.getByRole('button', { name: 'BROWSER-NATIVE-PURCHASE-001', exact: true }).click();
    await expect(form.getByRole('heading', { name: 'Retained purchase draft BROWSER-NATIVE-PURCHASE-001' })).toBeVisible();
    const sale = 'POST:' + base + '/sales-invoice-drafts', purchase = 'POST:' + base + '/purchase-invoice-drafts';
    async function salesHistory(state: 'SUBMITTED' | 'RETURNED' | 'POSTED') {
      const view = page.getByRole('region', { name: 'Native invoice history' });
      await view.getByLabel('My exact sales invoice ID').fill(heads.get(base + '/sales-invoice-drafts')!.id);
      await view.getByRole('button', { name: 'Read exact sales lifecycle' }).click();
      const exact = view.getByRole('region', { name: 'Exact retained sales lifecycle' });
      await expect(exact.getByText(new RegExp('Sales state ' + state))).toBeVisible();
      await expect(exact.getByText('Retained sales submission ' + submissionIds.get('sales'))).toBeVisible();
    }
    if (lifecycle && independentCookie) {
      await submit('purchase');
      if (history) await salesHistory('SUBMITTED');
      const independent = await browser.newContext({ serviceWorkers: 'block' });
      try {
        await independent.addCookies([{ name: 'auditsphere_session', value: independentCookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
        const reviewDigests = new Map<string, string>();
        await independent.route('**/*', async route => {
          const req = route.request(), u = new URL(req.url());
          if (u.origin !== origin) return route.abort();
          const kind = u.pathname.includes('/purchase-') ? 'purchase' : 'sales';
          if (req.method() !== 'GET') {
            writes.push(req.method() + ':' + req.url());
            if (req.method() !== 'POST' || req.url() !== base + '/' + kind + '-invoice-reviews') return route.abort();
            const body = req.postDataJSON();
            expect(body).toMatchObject({ submissionId: submissionIds.get(kind), decision: approval ? 'APPROVE' : 'RETURN', previewDigest: reviewDigests.get(kind), reviewed: true });
            const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
            expect(response.ok()).toBe(true);
            expect(await response.json()).toMatchObject({ submissionId: submissionIds.get(kind), outcome: approval ? 'POSTED' : 'RETURNED' });
            return route.fulfill({ response });
          }
          if (req.url() === base + '/' + kind + '-invoice-submissions/' + submissionIds.get(kind) + '/preview') {
            const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
            expect(response.ok()).toBe(true);
            const body = await response.json();
            expect(body).toMatchObject({ submissionId: submissionIds.get(kind), canPost: approval, canReturn: true, nativeReturnOnly: !approval });
            if (approval) expect(body).toMatchObject({ nativeInvoicePosting: true, postingBlock: null });
            reviewDigests.set(kind, body.digest);
            return route.fulfill({ response });
          }
          if (!u.pathname.startsWith('/ui/')) return route.continue();
          const file = resolve(build, req.isNavigationRequest() ? 'index.html' : u.pathname.slice(4));
          return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
        });
        const reviewer = await independent.newPage();
        await reviewer.goto(origin + '/ui/app/accounting');
        const reviewerSearch = reviewer.getByRole('textbox', { name: 'Search client name' });
        await reviewerSearch.fill(name); await reviewerSearch.press('Enter');
        await reviewer.getByRole('button', { name, exact: true }).click();
        const review = reviewer.getByRole('region', { name: 'Independent native invoice return' });
        const purchaseHistory = async (state: 'SUBMITTED' | 'RETURNED' | 'POSTED') => {
          const view = reviewer.getByRole('region', { name: 'Native invoice history' });
          await view.getByRole('button', { name: 'Read retained purchase submissions' }).click();
          const table = view.getByRole('table', { name: 'Retained native purchase submissions' });
          await expect(table.getByRole('row').filter({ hasText: submissionIds.get('purchase') })).toContainText(state);
        };
        if (history) await purchaseHistory('SUBMITTED');
        for (const type of ['sales','purchase']) {
          await review.getByLabel('Submitted invoice type').selectOption(type);
          await review.getByLabel('Retained native submission ID').fill(submissionIds.get(type)!);
          await review.getByRole('button', { name: 'Open retained native submission' }).click();
          await review.getByLabel('Native invoice return reason').fill(approval ? 'Synthetic independent invoice approval' : 'Synthetic independent invoice return');
          if (approval) await review.getByLabel('Native invoice decision').selectOption('APPROVE');
          await review.getByRole('checkbox').check();
          await review.getByRole('button', { name: approval ? 'Approve and post exact invoice' : 'Return native invoice to preparer' }).click();
          await expect(review.getByText(approval ? /Native invoice posting confirmed; not issued/ : /Native invoice returned/)).toBeVisible();
          if ((history || approval) && type === 'purchase') await purchaseHistory(approval ? 'POSTED' : 'RETURNED');
        }
        if (openItems) {
          const balances = reviewer.getByRole('region', { name: 'Native invoice open balances' });
          await balances.getByLabel('Native balances as of').fill(date);
          await balances.getByRole('button', { name: 'Read native invoice balances and reconciliation' }).click();
          const principals = balances.getByRole('table', { name: 'Retained native invoice open principals' });
          const arPrincipal = principals.getByRole('row').filter({ hasText: customer }).filter({ has: reviewer.getByRole('cell', { name: date, exact: true }) });
          const apPrincipal = principals.getByRole('row').filter({ hasText: supplier }).filter({ has: reviewer.getByRole('cell', { name: date, exact: true }) });
          await expect(arPrincipal).toContainText('SALES_INVOICE');
          await expect(apPrincipal).toContainText('PURCHASE_INVOICE');
          await expect(arPrincipal).toContainText('12.500000');
          await expect(apPrincipal).toContainText('12.500000');
          const controls = balances.getByRole('table', { name: 'Native AR/AP control reconciliation' });
          await expect(controls.getByRole('row').filter({ has: reviewer.getByRole('cell', { name: 'AR', exact: true }) }).first()).toContainText('0.000000');
          await expect(controls.getByRole('row').filter({ has: reviewer.getByRole('cell', { name: 'AP', exact: true }) }).first()).toContainText('0.000000');
          await expect(balances.getByText('Reconciled on this no-settlement basis')).toBeVisible();
        }
      } finally { await independent.close(); }
      if (history || approval) await salesHistory(approval ? 'POSTED' : 'RETURNED');
      if (approval) await expect(page.getByText(/Unissued native AR open item:/)).toBeVisible();
      expect(writes).toHaveLength(revise ? 10 : 8);
      expect(writes.filter(w => /-invoice-reviews$/.test(w))).toHaveLength(2);
    } else expect(writes).toEqual(revise ? [sale, sale, purchase, purchase] : [sale, purchase]);
  } finally { await context.close(); }
});

import { expect, test, type BrowserContext } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Independently allocate and reverse one native credit only against its linked invoice', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_ALLOCATION_' + key];
  const origin = env('ORIGIN'), client = env('CLIENT_ID'), name = env('CLIENT_NAME'), period = env('PERIOD_ID');
  const maker = env('MAKER_COOKIE'), reviewer = env('REVIEWER_COOKIE'), credit = env('CREDIT_OPEN_ITEM_ID'), invoice = env('INVOICE_OPEN_ITEM_ID');
  const cutoff = env('AS_OF'), amount = env('AMOUNT');
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !client || !name || !period ||
      !maker || !reviewer || maker === reviewer || !credit || !invoice || !cutoff || amount !== '0.600001')
    throw new Error('Actual synthetic linked allocation fixture required.');
  const base = origin + '/api/ui/accounting/clients/' + client;
  const build = resolve('dist/ui/browser'), contexts: BrowserContext[] = [], writes: string[] = [];
  const reference = 'BROWSER-NATIVE-LINKED-ALLOCATION';
  const sourceKind = 'PURCHASE_CREDIT', targetKind = 'PURCHASE_INVOICE';
  let disposition = 'ALLOCATE', reversal: string | null = null, submitted: string | undefined, makerDigest: string | undefined,
    reviewDigest: string | undefined, recovery: string | undefined, completed = false;
  async function open(cookie: string, role: 'maker' | 'reviewer') {
    const value = cookie.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
    if (!value) throw new Error('Invalid scoped session cookie.');
    const context = await browser.newContext({ serviceWorkers: 'block' }); contexts.push(context);
    await context.addCookies([{ name: 'auditsphere_session', value, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const isPreview = req.url() === base + '/open-item-allocations/preview';
      const isSubmit = req.url() === base + '/open-item-allocations/submit';
      const isReview = req.url() === base + '/open-item-allocation-reviews';
      if (req.method() !== 'GET') {
        writes.push(disposition + ':' + (isPreview ? 'preview' : isSubmit ? 'submit' : isReview ? 'review' : 'unexpected'));
        if (req.method() !== 'POST' || (!isPreview && !isSubmit && !isReview)) return route.abort();
        const body = req.postDataJSON();
        if (isPreview || isSubmit) {
          expect(role).toBe('maker');
          expect(body).toEqual({ commandId: expect.stringMatching(/^[a-f\d-]{36}$/i), sourceKind, sourceItemId: credit, disposition,
            reference: reference + '-' + disposition, reason: 'Synthetic exact allocation basis', previewDigest: isPreview ? '' : makerDigest,
            lines: [{ lineNumber: 1, targetKind, targetOpenItemId: invoice, amount, reversesAllocationLineId: reversal }], reviewed: isSubmit });
        } else {
          expect(role).toBe('reviewer');
          expect(body).toEqual({ commandId: expect.stringMatching(/^[a-f\d-]{36}$/i), submissionId: submitted, decision: 'APPROVE',
            reason: 'Independent synthetic allocation review', previewDigest: reviewDigest, reviewed: true });
        }
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        if (isPreview) {
          expect(result).toMatchObject({ nativeLinkedAllocationOnly: true, clientId: client, periodId: period, sourceItemId: credit, disposition });
          makerDigest = result.digest;
        } else if (isSubmit) {
          expect(result).toMatchObject({ commandId: body.commandId, outcome: 'SUBMITTED', decisionId: null });
          submitted = result.submissionId;
        } else {
          expect(result).toMatchObject({ commandId: body.commandId, submissionId: submitted, outcome: 'APPROVED' });
          recovery = body.commandId;
          if (disposition === 'ALLOCATE') return route.abort();
        }
        return route.fulfill({ response });
      }
      if (submitted && req.url() === base + '/open-item-allocation-submissions/' + submitted + '/preview') {
        expect(role).toBe('reviewer');
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result).toMatchObject({ nativeLinkedAllocationOnly: true, submissionId: submitted, canApprove: true, canReturn: true });
        expect(result.digest).not.toBe(makerDigest);
        reviewDigest = result.digest;
        return route.fulfill({ response });
      }
      if (recovery && req.url() === base + '/open-item-allocation-requests/' + recovery + '?kind=REVIEW') {
        expect(role).toBe('reviewer');
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ found: true, receipt: { commandId: recovery, submissionId: submitted,
          outcome: 'APPROVED', previewDigest: reviewDigest, sourceItemId: credit, lines: [{ targetOpenItemId: invoice }] } });
        completed = true;
        return route.fulfill({ response });
      }
      if (req.url() === base + '/open-item-allocations/history?page=0&pageSize=25') {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        const row = (result.lines as { allocationLineId: string; sourceItemId: string; targetOpenItemId: string; reference: string }[])
          .find(item => item.sourceItemId === credit && item.targetOpenItemId === invoice && item.reference === reference + '-ALLOCATE');
        if (row) reversal = row.allocationLineId;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(name!); await search.press('Enter');
    await page.getByRole('button', { name, exact: true }).click();
    return page.getByRole('region', { name: 'Native linked credit allocations' });
  }
  try {
    const preparer = await open(maker, 'maker'), independent = await open(reviewer, 'reviewer');
    const read = async () => {
      await preparer.getByLabel('Allocation principals as of').fill(cutoff);
      await preparer.getByRole('button', { name: 'Read linked allocation principals' }).click();
      await preparer.getByRole('combobox', { name: 'Source credit', exact: true }).selectOption(credit);
    };
    for (const step of ['ALLOCATE', 'UNALLOCATE']) {
      disposition = step;
      await read();
      await expect(preparer.getByText(step === 'ALLOCATE' ? 'Credit ' + credit + ' · available 1.250001 · applied 0.000000' :
        'Credit ' + credit + ' · available 0.650000 · applied 0.600001', { exact: true })).toBeVisible();
      if (step === 'UNALLOCATE') {
        await expect(preparer.getByText('Linked invoice ' + invoice + ' · available 11.899999 · applied 0.600001', { exact: true })).toBeVisible();
        await preparer.getByRole('button', { name: 'Read approved allocation history' }).click();
        await expect(preparer.getByRole('region', { name: 'Native approved allocation history' })).toContainText(reference + '-ALLOCATE');
        if (!reversal) throw new Error('No actual approved reversible source line.');
        await preparer.getByLabel('Allocation action').selectOption('UNALLOCATE');
        await preparer.getByLabel('Exact approved allocation line').selectOption(reversal);
      }
      await preparer.getByLabel('Allocation amount').fill(amount);
      await preparer.getByLabel('Allocation reference').fill(reference + '-' + step);
      await preparer.getByLabel('Allocation reason').fill('Synthetic exact allocation basis');
      await preparer.getByRole('button', { name: 'Preview linked allocation' }).click();
      const preview = preparer.getByRole('region', { name: 'Exact linked allocation preview' });
      await preview.getByRole('checkbox').check();
      await preview.getByRole('button', { name: 'Submit linked allocation' }).click();
      await expect(preparer.getByText('Linked allocation submitted. No ledger or payment entry was created.')).toBeVisible();
      if (!submitted) throw new Error('No retained submission ID.');
      await independent.getByRole('button', { name: 'Read pending allocations' }).click();
      await independent.getByLabel('Pending allocation selection').selectOption(submitted);
      await independent.getByRole('button', { name: 'Read fresh independent allocation preview' }).click();
      const decision = independent.getByRole('region', { name: 'Exact linked allocation preview' });
      await decision.getByLabel('Allocation review decision').selectOption('APPROVE');
      await decision.getByLabel('Allocation decision reason').fill('Independent synthetic allocation review');
      await decision.getByRole('checkbox').check();
      await decision.getByRole('button', { name: 'Approve linked allocation', exact: true }).click();
      if (step === 'ALLOCATE') await independent.getByRole('button', { name: 'Look up exact allocation receipt' }).click();
      await expect(independent.getByText('Linked allocation approved. No ledger or payment entry was created.')).toBeVisible();
    }
    await read();
    await expect(preparer.getByText('Credit ' + credit + ' · available 1.250001 · applied 0.000000', { exact: true })).toBeVisible();
    await expect(preparer.getByText('Linked invoice ' + invoice + ' · available 12.500000 · applied 0.000000', { exact: true })).toBeVisible();
    expect(writes).toEqual(['ALLOCATE:preview','ALLOCATE:submit','ALLOCATE:review','UNALLOCATE:preview','UNALLOCATE:submit','UNALLOCATE:review']);
    expect(completed).toBe(true);
  } finally { await Promise.all(contexts.map(context => context.close())); }
});

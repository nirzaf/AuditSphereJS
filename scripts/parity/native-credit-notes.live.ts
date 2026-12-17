import { expect, test, type BrowserContext } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Submit linked native credits and verify the independent review outcome', async ({ browser }) => {
  const approval = process.env['RUN_NATIVE_CREDIT_APPROVAL_BROWSER'] === '1';
  const env = (k: string) => process.env['NATIVE_CREDIT_' + k];
  const origin = env('ORIGIN'), client = env('CLIENT_ID'), name = env('CLIENT_NAME'), periodId = env('PERIOD_ID');
  const sales = env('SALES_INVOICE_ID'), purchase = env('PURCHASE_INVOICE_ID'), supplierId = env('SUPPLIER_ID'), payableRoleId = env('AP_ROLE_ID');
  const expense = env('EXPENSE_CODE'), maker = env('MAKER_COOKIE'), reviewer = env('REVIEWER_COOKIE');
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !client || !name || !periodId || !sales ||
      !purchase || !supplierId || !payableRoleId || !expense || !maker || !reviewer || maker === reviewer)
    throw new Error('Isolated native credit note fixture required.');
  const base = origin + '/api/ui/accounting/clients/' + client, build = resolve('dist/ui/browser');
  const options = { sales: base + '/sales-invoices/' + sales + '/credit-notes', purchase: base + '/purchase-credit-notes' };
  const date = '2026-01-02', reason = 'Synthetic original line correction for browser', sourceBasis = 'Synthetic manually reviewed correction basis';
  const returnReason = approval ? 'Independently approved native credit in Chromium' : 'Independently returned for correction in Chromium';
  const prefix = approval ? 'BROWSER-NATIVE-APPROVED-CREDIT-' : 'BROWSER-NATIVE-CREDIT-';
  const outcome = approval ? 'POSTED' : 'RETURNED';
  const writes: string[] = [], recent = new Map<string, { credit: string; digest: string; body: Record<string, unknown> }>();
  const submission = new Map<string, { id: string; credit: string; digest: string; command: string; duplicateWarning?: boolean }>();
  const returns = new Map<string, { command: string; submission: string }>();
  const contexts: BrowserContext[] = [];
  const recovered = new Set<string>();
  async function open(cookie: string, role: 'maker' | 'reviewer') {
    const value = cookie.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
    if (!value) throw new Error('Synthetic staff cookie required.');
    const context = await browser.newContext({ serviceWorkers: 'block' }); contexts.push(context);
    await context.addCookies([{ name: 'auditsphere_session', value, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      for (const side of ['sales', 'purchase'] as const) {
        const expected = options[side];
        const isPreview = request.url() === expected + '/preview', isSubmit = request.url() === expected;
        const isReturn = request.url() === base + '/' + side + '-credit-note-reviews';
        if (request.method() === 'POST' && (isPreview || isSubmit || isReturn)) {
          writes.push(side + ':' + (isPreview ? 'preview' : isSubmit ? 'submit' : 'return'));
          const body = request.postDataJSON();
          const ref = prefix + side.toUpperCase();
          const retained = submission.get(side);
          if (isPreview) {
            expect(role).toBe('maker');
            const common = { creditNoteId: expect.stringMatching(/^[a-f\d-]{36}$/i), creditNoteReference: ref, periodId,
              postingDate: date, reason, sourceReceiptId: null, sourceBasis };
            expect(body).toEqual(side === 'sales' ? { ...common, lines: [{ originalLineNumber: 1, amount: '1.250001' }],
              previewDigest: '', reviewed: false } : { ...common, originalInvoiceId: purchase, supplierId, payableRoleId,
              unlinkedExceptionRationale: '', lines: [{ originalLineNumber: 1, accountCode: expense, amount: '1.250001' }] });
          } else if (isSubmit) {
            expect(role).toBe('maker');
            const previous = recent.get(side);
            expect(previous).toBeTruthy();
            expect(body).toEqual(side === 'sales' ? { ...previous?.body, commandId: body.commandId, previewDigest: previous?.digest, reviewed: true } :
              { commandId: body.commandId, credit: previous?.body, previewDigest: previous?.digest, reviewed: true });
          } else {
            expect(role).toBe('reviewer');
            expect(body).toEqual({ commandId: body.commandId, submissionId: retained?.id, decision: approval ? 'APPROVE' : 'RETURN', reason: returnReason,
              previewDigest: retained?.digest, reviewed: true, ...(side === 'purchase' ? { duplicateResolutionReason: retained?.duplicateWarning ? 'Reviewed independent duplicate warning' : '' } : {}) });
          }
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const result = await response.json();
          if (isPreview) {
            expect(result).toMatchObject({ nativeCreditReturnOnly: true, clientId: client, periodId, totalCredit: '1.250001' });
            recent.set(side, { credit: result.creditNoteId, digest: result.digest, body });
          } else if (isSubmit) {
            expect(result).toMatchObject({ commandId: body.commandId, creditNoteId: recent.get(side)?.credit, kind: 'SUBMIT', outcome: 'SUBMITTED' });
            submission.set(side, { id: result.submissionId, credit: result.creditNoteId, digest: '', command: body.commandId });
            if (side === 'sales') return route.abort();
          } else {
            expect(result).toMatchObject({ commandId: body.commandId, creditNoteId: retained?.credit, submissionId: retained?.id, kind: 'REVIEW', outcome });
            returns.set(side, { command: body.commandId, submission: result.submissionId });
            if (side === 'purchase') return route.abort();
          }
          return route.fulfill({ response });
        }
        const retained = submission.get(side), returned = returns.get(side);
        const preview = retained && request.url() === base + '/' + side + '-credit-note-submissions/' + retained.id + '/preview';
        const recoverSubmit = retained && request.url() === base + '/' + side + '-credit-note-requests/' + retained.command + '?kind=SUBMIT';
        const recoverReview = returned && request.url() === base + '/' + side + '-credit-note-requests/' + returned.command + '?kind=REVIEW';
        if (request.method() === 'GET' && (preview || recoverSubmit || recoverReview)) {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const result = await response.json();
          if (preview && retained) {
            expect(role).toBe('reviewer');
            expect(result).toMatchObject({ nativeCreditReturnOnly: !approval, clientId: client, periodId, submissionId: retained.id,
              creditNoteId: retained.credit, canPost: approval, canReturn: true });
            if (approval) expect(result).toMatchObject({ nativeCreditPosting: true, postingBlock: null });
            retained.digest = result.digest;
            retained.duplicateWarning = side === 'purchase' && result.duplicateWarning === true;
          } else {
            expect(role).toBe(recoverSubmit ? 'maker' : 'reviewer');
            expect(result).toMatchObject({ submissionId: retained?.id, outcome: recoverSubmit ? 'SUBMITTED' : outcome });
            recovered.add(side + ':' + (recoverSubmit ? 'submit' : 'return'));
          }
          return route.fulfill({ response });
        }
      }
      if (request.method() !== 'GET') { writes.push('unexpected:' + request.url()); return route.abort(); }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(name!); await search.press('Enter');
    await page.getByRole('button', { name, exact: true }).click();
    return { page, panel: page.getByRole('region', { name: 'Native credit notes' }) };
  }
  try {
    const { panel: provide } = await open(maker, 'maker');
    for (const side of ['sales', 'purchase'] as const) {
      await provide.getByRole('combobox', { name: 'Credit note type' }).selectOption(side);
      if (side === 'sales') {
        await provide.getByLabel('Original sales invoice ID').fill(sales);
        await provide.getByRole('button', { name: 'Read exact original sales invoice' }).click();
      } else {
        await provide.getByRole('button', { name: 'Read eligible native purchase invoices' }).click();
        await provide.getByRole('combobox', { name: 'Original purchase invoice' }).selectOption(purchase);
      }
      const fields = provide.getByRole('region', { name: 'Retained original credit basis' });
      await fields.getByLabel('Credit reference').fill(prefix + side.toUpperCase());
      await fields.getByLabel('Proposed posting date').fill(date);
      await fields.getByLabel('Correction reason').fill(reason);
      await fields.getByLabel('Manual source basis').fill(sourceBasis);
      await fields.getByLabel('Credit amount for line 1', { exact: true }).fill('1.250001');
      await fields.getByRole('button', { name: 'Preview linked credit' }).click();
      const review = provide.getByRole('region', { name: 'Exact native credit preview' });
      await review.getByRole('checkbox').check();
      await review.getByRole('button', { name: 'Submit native credit for review' }).click();
      if (side === 'sales') await provide.getByRole('button', { name: 'Look up exact credit receipt' }).click();
      await expect(provide.getByText('Native credit submitted for independent review. Nothing was posted.', { exact: true })).toBeVisible();
    }
    const { panel: independent, page: reviewerPage } = await open(reviewer, 'reviewer');
    for (const side of ['sales', 'purchase'] as const) {
      const retained = submission.get(side);
      if (!retained) throw new Error('No genuine credit submission received.');
      await independent.getByRole('combobox', { name: 'Credit note type' }).selectOption(side);
      await independent.getByLabel('Exact credit submission ID').fill(retained.id);
      await independent.getByRole('button', { name: 'Read independent return preview' }).click();
      const review = independent.getByRole('region', { name: 'Exact native credit preview' });
      if (approval) await review.getByLabel('Independent credit decision').selectOption('APPROVE');
      await review.getByLabel(approval ? 'Approval reason' : 'Return reason', { exact: true }).fill(returnReason);
      if (retained.duplicateWarning) await review.getByLabel('Duplicate review reason').fill('Reviewed independent duplicate warning');
      if (!approval) await expect(review.getByRole('button', { name: /Approve|Post credit/ })).toHaveCount(0);
      await review.getByRole('checkbox').check();
      await review.getByRole('button', { name: approval ? 'Approve and post native credit' : 'Return native credit', exact: true }).click();
      if (side === 'purchase') await independent.getByRole('button', { name: 'Look up exact credit receipt' }).click();
      if (approval) {
        await expect(independent.getByText('Approval receipt retained. Verify the posted credit in retained history.', { exact: true })).toBeVisible();
        await independent.getByRole('button', { name: 'Verify posted native credit in retained history' }).click();
        await expect(independent.getByText('Posted native credit verified in retained history. No settlement or payment was made.', { exact: true })).toBeVisible();
        await expect(independent.getByRole('list', { name: 'Retained credit history' }).getByRole('listitem')
          .filter({ hasText: prefix + side.toUpperCase() })).toContainText('POSTED');
      } else await expect(independent.getByText('Native credit returned for correction. Nothing was posted.', { exact: true })).toBeVisible();
    }
    if (approval) {
      const balances = reviewerPage.getByRole('region', { name: 'Native invoice open balances' });
      const pendingRead = reviewerPage.waitForResponse(response => response.request().method() === 'GET' &&
        response.url().startsWith(base + '/open-item-balances?'));
      await balances.getByLabel('Native balances as of').fill(date);
      await balances.getByRole('button', { name: 'Read native invoice balances and reconciliation' }).click();
      const read = await pendingRead;
      expect(read.ok()).toBe(true);
      const credits = balances.getByRole('table', { name: 'Retained unapplied native credits' });
      for (const side of ['sales', 'purchase'] as const) {
        const retained = submission.get(side);
        if (!retained) throw new Error('Credit custody missing');
        const row = credits.getByRole('row').filter({ hasText: retained.credit });
        await expect(row).toContainText(side === 'sales' ? 'SALES_CREDIT' : 'PURCHASE_CREDIT');
        await expect(row).toContainText('1.250001');
      }
      await expect(balances.getByRole('table', { name: 'Retained native invoice open principals' })).toContainText('12.500000');
      await expect(balances.getByText('Reconciled on this no-settlement basis', { exact: true })).toBeVisible();
    }
    expect(writes).toEqual(['sales:preview', 'sales:submit', 'purchase:preview', 'purchase:submit', 'sales:return', 'purchase:return']);
    expect([...recovered]).toEqual(['sales:submit', 'purchase:return']);
  } finally { await Promise.all(contexts.map(context => context.close())); }
});

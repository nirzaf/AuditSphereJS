import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('A staff preparer records an unsent confirmation and an independent reviewer approves it', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_CONFIRMATIONS_' + key];
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID');
  const prepareCookie = env('PREPARER_COOKIE'), approveCookie = env('APPROVER_COOKIE'), criticalityCookie = env('CRITICALITY_COOKIE');
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !prepareCookie || !approveCookie ||
      prepareCookie === approveCookie || (criticalityCookie && [prepareCookie, approveCookie].includes(criticalityCookie)))
    throw new Error('Synthetic scoped confirmation fixture required.');
  const confirmationDate = env('DATE') ?? '2026-07-15';
  const fields = { procedureId: null, areaCode: 'LEGAL', sourceRecordId: 'browser-native-confirmation-144', bookedAmount: '-10.000001',
    currency: 'QAR', confirmationDate, respondent: 'Synthetic Browser Confirmation', contactValidationSource: 'Declared internal roster',
    bookedSource: null, reviewed: true };
  const base = origin + '/api/ui/engagements/' + engagementId + '/confirmations';
  const url = origin + '/ui/app/engagements/' + engagementId + '/confirmations';
  const build = resolve('dist/ui/browser');
  const writes: string[] = [];
  const contexts: BrowserContext[] = [];
  const detailBodies = new WeakMap<BrowserContext, unknown>();
  let id: string | undefined;
  const visit = async (person: 'prepare' | 'approve' | 'criticality', cookie: string): Promise<Page> => {
    const value = cookie.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
    if (!value) throw new Error('Missing synthetic session cookie.');
    const context = await browser.newContext({ serviceWorkers: 'block' });
    contexts.push(context);
    await context.addCookies([{ name: 'auditsphere_session', value, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    let reviewToken: string | undefined;
    await context.route('**/*', async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== origin) return route.abort();
      if (request.url() === base + '/bank-sources' || address.pathname.startsWith(new URL(base).pathname + '/bank-sources'))
        throw new Error('Unsupported source picker requested.');
      if (request.method() !== 'GET') {
        const isCreate = person === 'prepare' && request.url() === base;
        const isAction = person !== 'prepare' && id && request.url() === base + '/' + id + '/actions';
        writes.push(person + ':' + request.method() + ':' + request.url());
        if (request.method() !== 'POST' || (!isCreate && !isAction)) return route.abort();
        expect(reviewToken).toMatch(/^[a-f0-9]{64}$/i);
        expect(request.postDataJSON()).toEqual(isCreate ? { ...fields, reviewToken } :
          person === 'approve' ? { action: 'APPROVE', reviewToken, reviewed: true } :
            { action: 'CRITICALITY', reviewToken, reviewed: true, critical: true, rationale: 'Synthetic independent metadata rationale' });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = (await response.json()).value;
        if (isCreate) {
          expect(result).toMatchObject({ status: 'DRAFT' });
          id = result.confirmationCaseId;
          expect(id).toMatch(/^[\da-f-]{36}$/i);
        } else {
          expect(result).toBe(true);
        }
        return route.fulfill({ response });
      }
      if ((person === 'prepare' && request.url() === base + '?page=0&filter=ALL') ||
          (id && request.url() === base + '/' + id)) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result.nativeManualPreDispatchOnly).toBe(true);
        if (request.url() === base + '/' + id) {
          expect(result).toMatchObject({ case: { id, monitoring: 'NOT_DISPATCHED', dispatchedAt: null }, dispatchReference: null,
            bookedSource: null, responses: null, alternatives: null, closure: null });
          reviewToken = result.reviewToken;
          // Keep the validated body of the actual routed GET; Chromium can evict its protocol buffer on refresh.
          detailBodies.set(context, result.case);
        } else reviewToken = result.createReviewToken;
        return route.fulfill({ response });
      }
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(url);
    return page;
  };
  const openCase = async (page: Page) => {
    await page.getByRole('button', { name: 'Review confirmation for ' + fields.respondent }).click();
    const detail = page.getByRole('region', { name: fields.respondent + ' · current case review' });
    await expect(detail.getByText('The booked amount, contact source and dispatch are unverified here.', { exact: false })).toBeVisible();
    return detail;
  };
  try {
    const maker = await visit('prepare', prepareCookie);
    await maker.getByText('Prepare confirmation', { exact: true }).click();
    const form = maker.getByRole('group', { name: 'New case identity' });
    await form.getByLabel('Confirmation area').selectOption('LEGAL');
    await form.getByLabel('Source record').fill(fields.sourceRecordId);
    await form.getByLabel('Booked amount', { exact: true }).fill(fields.bookedAmount);
    await form.getByLabel('Currency', { exact: true }).fill(fields.currency);
    await form.getByLabel('Confirmation date').fill(fields.confirmationDate);
    await form.getByLabel('Respondent').fill(fields.respondent);
    await form.getByLabel('Declared contact source').fill(fields.contactValidationSource);
    await form.getByRole('checkbox').check();
    await form.getByRole('button', { name: 'Prepare reviewed confirmation' }).click();
    const own = await openCase(maker);
    await expect(own.getByText('DRAFT', { exact: false }).first()).toBeVisible();
    await expect(own.getByRole('combobox', { name: 'Case action' })).toHaveCount(0);

    const reviewer = await visit('approve', approveCookie);
    const reviewedAction = async (page: Page, label: string) => {
      detailBodies.delete(page.context());
      const ack = page.waitForResponse(r => r.request().method() === 'POST' && r.url() === base + '/' + id + '/actions');
      const refreshed = page.waitForResponse(r => r.request().method() === 'GET' && r.url() === base + '/' + id);
      await page.getByRole('button', { name: label, exact: true }).click();
      expect((await ack).ok()).toBe(true);
      expect((await refreshed).ok()).toBe(true);
      expect(detailBodies.has(page.context())).toBe(true);
      return detailBodies.get(page.context());
    };
    const review = await openCase(reviewer);
    await review.getByRole('combobox', { name: 'Case action' }).selectOption('APPROVE');
    await review.getByRole('checkbox').check();
    expect(await reviewedAction(reviewer, 'Approve preparation')).toMatchObject({ id, status: 'APPROVED', critical: false });
    await expect(review.locator('p').first()).toHaveText(id + ' · APPROVED · Not marked critical');
    await expect(review.getByText('Record observed dispatch', { exact: true })).toHaveCount(0);
    await expect(review.getByRole('heading', { name: 'Response revisions' })).toHaveCount(0);

    if (criticalityCookie) {
      const approver = await visit('criticality', criticalityCookie);
      const panel = await openCase(approver);
      await panel.getByRole('combobox', { name: 'Case action' }).selectOption('CRITICALITY');
      await panel.getByLabel('Mark internal record critical').check();
      await panel.getByLabel('Criticality rationale').fill('Synthetic independent metadata rationale');
      await panel.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
      expect(await reviewedAction(approver, 'Record criticality')).toMatchObject({ id, status: 'APPROVED', critical: true });
      await expect(panel.locator('p').first()).toHaveText(id + ' · APPROVED · Critical');
    }
    expect(writes).toEqual(['prepare:POST:' + base, 'approve:POST:' + base + '/' + id + '/actions',
      ...(criticalityCookie ? ['criticality:POST:' + base + '/' + id + '/actions'] : [])]);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

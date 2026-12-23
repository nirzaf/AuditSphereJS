import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

test('A staff preparer records an unsent confirmation and an independent reviewer approves it', async ({ browser }) => {
  // Three people and about 25 requests take close to 30 seconds. Each step keeps its own 5-second limit.
  test.setTimeout(90_000);
  const env = (key: string) => process.env['NATIVE_CONFIRMATIONS_' + key];
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID');
  const prepareCookie = env('PREPARER_COOKIE'), approveCookie = env('APPROVER_COOKIE'), criticalityCookie = env('CRITICALITY_COOKIE');
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !prepareCookie || !approveCookie ||
      prepareCookie === approveCookie || (criticalityCookie && [prepareCookie, approveCookie].includes(criticalityCookie)))
    throw new Error('Synthetic scoped confirmation fixture required.');
  const receipt = { documentVersionId: env('DOCUMENT_VERSION') ?? '', sha256: env('DOCUMENT_HASH') ?? '' };
  const confirmationDate = env('DATE') ?? '2026-07-15';
  // R23-D05 makes bank, custodian and lawyer cases Critical by default, so raising one is shown on a receivable.
  const fields = { procedureId: null, areaCode: 'RECEIVABLES', sourceRecordId: 'browser-native-confirmation-144', bookedAmount: '-10.000001',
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
        if (person === 'approve' && id && request.method() === 'POST' && request.url() === base + '/' + id + '/original') {
          expect(request.postDataJSON()).toMatchObject({ ...receipt, reviewToken, revision: 3 });
          return route.continue();
        }
        const isCreate = person === 'prepare' && request.url() === base;
        const isAction = person !== 'prepare' && id && request.url() === base + '/' + id + '/actions';
        const isResponse = person !== 'criticality' && id && request.url() === base + '/' + id + '/response-assessments';
        writes.push(person + ':' + request.method() + ':' + request.url());
        if (request.method() !== 'POST' || (!isCreate && !isAction && !isResponse)) return route.abort();
        expect(reviewToken).toMatch(/^[a-f0-9]{64}$/i);
        const firstAssessment = writes.filter(write => write.endsWith('/response-assessments')).length <= 2;
        expect(request.postDataJSON()).toEqual(isResponse && firstAssessment ? (person === 'prepare' ? {
          action: 'OBSERVE', reviewToken, reviewed: true, revision: 0, origin: 'NO_RESPONSE', channel: 'Mail',
          reference: 'No reply', dispatchReference: 'Dispatch receipt', assessment: 'Checked incoming mail', confirmedAmount: null,
          alternative: { procedure: 'Inspected subsequent payment', reference: 'Receipt 18' },
        } : { action: 'ASSESS_ALTERNATIVE', reviewToken, reviewed: true, revision: 1, sufficient: true,
          conclusion: 'Agreed to bank statement' }) : isResponse ? (person === 'prepare' ? {
          action: 'OBSERVE', reviewToken, reviewed: true, revision: 2, origin: 'DIRECT', channel: 'Secure mail',
          reference: 'Retained original', dispatchReference: 'Dispatch receipt', assessment: 'Verified independent address',
          confirmedAmount: '-10.000002', original: receipt,
          reminder: { sentOn: '2025-12-02', channel: 'Courier', reference: 'Reminder receipt' },
        } : { action: 'ASSESS', reviewToken, reviewed: true, revision: 3, reliable: true,
          conclusion: 'Verified original and reviewed the difference' }) : isCreate ? { ...fields, reviewToken } :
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
    await form.getByLabel('Confirmation area').selectOption('RECEIVABLES');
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

    await maker.reload();
    const noReply = await openCase(maker);
    await noReply.getByLabel('Case action').selectOption('OBSERVE');
    await noReply.getByLabel('Response source').selectOption('NO_RESPONSE');
    await noReply.getByLabel('Observed dispatch reference').fill('Dispatch receipt');
    await noReply.getByLabel('Communication channel').fill('Mail');
    await noReply.getByLabel('Original response or nonresponse reference').fill('No reply');
    await noReply.getByLabel('Assessment of source and authenticity').fill('Checked incoming mail');
    await noReply.getByLabel('Procedures performed').fill('Inspected subsequent payment');
    await noReply.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await expect(noReply.getByRole('button', { name: 'Record response evidence' })).toBeDisabled();
    await noReply.getByLabel('Alternative evidence reference').fill('Receipt 18');
    await expect(noReply.getByRole('checkbox', { name: /I reviewed this exact case/ })).not.toBeChecked();
    await noReply.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await noReply.getByRole('button', { name: 'Record response evidence' }).click();
    await expect(noReply.getByRole('region', { name: 'Current response evidence' })).toContainText('Receipt 18');
    await reviewer.reload();
    const procedures = await openCase(reviewer);
    await procedures.getByLabel('Case action').selectOption('ASSESS_ALTERNATIVE');
    await procedures.getByLabel('Alternative evidence decision').selectOption('SUFFICIENT');
    await procedures.getByLabel('Independent procedure conclusion').fill('Agreed to bank statement');
    await procedures.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await procedures.getByRole('button', { name: 'Assess alternative procedures' }).click();
    await expect(procedures.getByRole('region', { name: 'Current response evidence' })).toContainText('Agreed to bank statement');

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
    await maker.reload();
    const entry = await openCase(maker);
    await entry.getByLabel('Case action').selectOption('OBSERVE');
    await entry.getByLabel('Response source').selectOption('DIRECT');
    await entry.getByLabel('Observed dispatch reference').fill('Dispatch receipt');
    await entry.getByLabel('Communication channel').fill('Secure mail');
    await entry.getByLabel('Original response or nonresponse reference').fill('Retained original');
    await entry.getByLabel('Confirmed amount if applicable').fill('-10.000002');
    await entry.getByLabel('Assessment of source and authenticity').fill('Verified independent address');
    const submit = entry.getByRole('button', { name: 'Record response evidence' });
    await expect(submit).toBeDisabled();
    await entry.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await expect(submit).toBeEnabled();
    await entry.getByLabel('Document version ID').fill(receipt.documentVersionId);
    await expect(entry.getByRole('checkbox', { name: /I reviewed this exact case/ })).not.toBeChecked();
    await entry.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await expect(submit).toBeDisabled();
    await entry.getByLabel('File SHA-256').fill(receipt.sha256);
    await expect(entry.getByRole('checkbox', { name: /I reviewed this exact case/ })).not.toBeChecked();
    await entry.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await expect(submit).toBeEnabled();
    await entry.getByLabel('Reminder date (UTC)').fill('2025-12-02');
    await expect(entry.getByRole('checkbox', { name: /I reviewed this exact case/ })).not.toBeChecked();
    await entry.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await expect(submit).toBeDisabled();
    await entry.getByLabel('Reminder channel').fill('Courier');
    await entry.getByLabel('Reminder evidence reference').fill('Reminder receipt');
    await expect(entry.getByRole('checkbox', { name: /I reviewed this exact case/ })).not.toBeChecked();
    await entry.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await submit.click();
    await expect(entry.getByRole('heading', { name: /Response assessment.*revision 3/ })).toBeVisible();
    await expect(entry.getByRole('option', { name: 'Assess current response' })).toHaveCount(0);
    await reviewer.setViewportSize({ width: 390, height: 844 });
    await reviewer.reload();
    const verification = await openCase(reviewer);
    const original = verification.getByRole('region', { name: 'Current response evidence' });
    await expect(original).toContainText('Retained original');
    await expect(original).toContainText(receipt.documentVersionId);
    await expect(original).toContainText(receipt.sha256);
    await expect(original).toContainText('2025-12-02 UTC · Courier · Reminder receipt');
    await expect(original).toContainText('-0.000001 QAR');
    const verifyDownload = async (button: ReturnType<Page['getByRole']>) => {
      const [file] = await Promise.all([reviewer.waitForEvent('download'), button.click()]);
      expect(file.suggestedFilename()).toBe('reply.csv');
      expect(createHash('sha256').update(await readFile(await file.path())).digest('hex')).toBe(receipt.sha256);
    };
    await verifyDownload(original.getByRole('button', { name: 'Download original file' }));
    await verification.getByLabel('Case action').selectOption('ASSESS');
    await verification.getByLabel('Reliability decision').selectOption('RELIABLE');
    await verification.getByLabel('Independent conclusion and difference review').fill('Verified original and reviewed the difference');
    await verification.getByRole('checkbox', { name: /I reviewed this exact case/ }).check();
    await verification.getByRole('button', { name: 'Assess current response' }).click();
    await expect(original).toContainText('Verified original and reviewed the difference');
    await expect(original.getByText('Reviewed by', { exact: true })).toBeVisible();
    const actors = await original.locator('code').allTextContents();
    expect(actors).toHaveLength(2);
    expect(actors[0]).not.toEqual(actors[1]);
    await reviewer.reload();
    const restored = await openCase(reviewer);
    await expect(restored.getByRole('heading', { name: /Response assessment.*revision 4/ })).toBeVisible();
    await restored.getByText('Previous response revisions (3)').click();
    const history = restored.locator('details').filter({ hasText: 'Previous response revisions' });
    await expect(history.getByRole('heading', { name: /Revision 3.*PENDING_REVIEW/ })).toBeVisible();
    await expect(history).toContainText('ALTERNATIVE_PROCEDURES_REVIEWED');
    await expect(history).toContainText('Agreed to bank statement');
    await expect(history).toContainText('Retained original');
    await expect(history).toContainText(receipt.sha256);
    await expect(history).toContainText('Reminder receipt');
    await expect(history).toContainText('-0.000001 QAR');
    await expect(history.getByRole('button')).toHaveCount(1);
    await verifyDownload(history.getByRole('button', { name: 'Download original for revision 3' }));
    expect(writes).toEqual(['prepare:POST:' + base, 'approve:POST:' + base + '/' + id + '/actions',
      'prepare:POST:' + base + '/' + id + '/response-assessments',
      'approve:POST:' + base + '/' + id + '/response-assessments',
      ...(criticalityCookie ? ['criticality:POST:' + base + '/' + id + '/actions'] : []),
      'prepare:POST:' + base + '/' + id + '/response-assessments',
      'approve:POST:' + base + '/' + id + '/response-assessments']);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

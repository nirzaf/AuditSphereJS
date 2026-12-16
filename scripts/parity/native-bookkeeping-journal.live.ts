import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Set up the first native draft period and record one standard draft without posting', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_BOOKKEEPING_JOURNAL_' + key];
  const origin = env('ORIGIN'), client = env('CLIENT_ID'), clientName = env('CLIENT_NAME');
  const nativeProfileId = env('PROFILE_ID'), acceptanceDecisionId = env('DECISION_ID');
  const debitCode = env('DEBIT_ACCOUNT_CODE'), creditCode = env('CREDIT_ACCOUNT_CODE');
  const cookie = env('STAFF_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !clientName || !client || !guid.test(client) ||
      !nativeProfileId || !guid.test(nativeProfileId) || !acceptanceDecisionId || !guid.test(acceptanceDecisionId) ||
      !debitCode || !creditCode || debitCode === creditCode || !cookie) throw new Error('Isolated native journal draft fixture required.');
  const endpoint = origin + '/api/ui/accounting/clients/' + client;
  const build = resolve('dist/ui/browser');
  const writes: string[] = [];
  const periodBody = { code: 'NATIVE-2026', start: '2026-01-01', end: '2026-12-31', basis: 'STATUTORY',
    currency: 'QAR', priorPeriodId: null, reviewed: true, nativeProfileId, acceptanceDecisionId };
  const lines = [{ accountCode: debitCode, description: '', debit: '12.345678', credit: '0' },
    { accountCode: creditCode, description: '', debit: '0', credit: '12.345678' }];
  const description = 'Browser standard native draft', journalNumber = 'BROWSER-NATIVE-001', postingDate = '2026-06-30';
  let periodId: string | undefined;
  let journalId: string | undefined;
  let verifiedDetail = false;
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') {
        writes.push(request.method() + ':' + request.url());
        if (request.method() !== 'POST') return route.abort();
        if (!periodId && request.url() === endpoint + '/periods') expect(request.postDataJSON()).toEqual(periodBody);
        else if (periodId && !journalId && request.url() === endpoint + '/operational-journals')
          expect(request.postDataJSON()).toEqual({ periodId, journalNumber, description, postingDate, reviewed: true, acceptanceDecisionId, lines });
        else return route.abort();
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(typeof result.id === 'string' && guid.test(result.id)).toBe(true);
        if (!periodId) periodId = result.id;
        else journalId = result.id;
        return route.fulfill({ response });
      }
      if (journalId && request.url() === endpoint + '/operational-journals/' + journalId) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ id: journalId, clientId: client, periodId, status: 'DRAFT', revision: '1',
          journalNumber, description, decisions: [], nativeDraftOnly: true, canDraft: true });
        verifiedDetail = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(clientName);
    await search.press('Enter');
    await page.getByRole('button', { name: clientName, exact: true }).click();
    const period = page.getByRole('region', { name: 'Initial native reporting period' });
    await period.getByLabel('Native period code').fill(periodBody.code);
    await period.getByLabel('Native period start').fill(periodBody.start);
    await period.getByLabel('Native period end').fill(periodBody.end);
    await period.getByLabel('Native period reporting basis').fill(periodBody.basis);
    await period.getByRole('checkbox', { name: /I reviewed the client, dates and profile currency/ }).check();
    await period.getByRole('button', { name: 'Create first native period' }).click();
    await expect(period.getByText(/NATIVE-2026 .* DRAFT .* revision 1/)).toBeVisible();
    await expect(period.getByRole('button', { name: 'Create first native period' })).toHaveCount(0);

    const drafts = page.getByRole('region', { name: 'Native standard journal drafts' });
    const periodPick = drafts.getByRole('combobox', { name: 'Native journal period' });
    await expect(periodPick).toHaveValue('');
    await periodPick.selectOption({ label: 'NATIVE-2026 · QAR' });
    await drafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
    await drafts.getByLabel('Journal number').fill(journalNumber);
    await drafts.getByLabel('Journal description').fill(description);
    await drafts.getByLabel('Journal accounting date').fill(postingDate);
    for (let index = 0; index < lines.length; index++) {
      const line = drafts.getByRole('table', { name: 'Enter balanced journal lines' }).getByRole('row').nth(index + 1);
      await line.getByRole('textbox', { name: 'Journal account code' }).fill(lines[index].accountCode);
      await line.getByRole('textbox', { name: 'Debit' }).fill(lines[index].debit);
      await line.getByRole('textbox', { name: 'Credit' }).fill(lines[index].credit);
    }
    const save = drafts.getByRole('button', { name: 'Save standard journal draft' });
    await expect(save).toBeDisabled();
    await drafts.getByRole('checkbox', { name: /I reviewed this client, date/ }).check();
    await save.click();
    await expect(drafts.getByRole('heading', { name: 'Saved draft ' + journalNumber })).toBeVisible();
    await drafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
    await expect(drafts.getByRole('row').filter({ hasText: journalNumber })).toContainText('DRAFT · revision 1');
    await expect(drafts.getByRole('button', { name: /submit|post|approve/i })).toHaveCount(0);
    expect(verifiedDetail).toBe(true);
    expect(writes).toEqual(['POST:' + endpoint + '/periods', 'POST:' + endpoint + '/operational-journals']);
  } finally { await context.close(); }
});

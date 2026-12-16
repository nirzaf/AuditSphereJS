import { expect, test, type BrowserContext } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Independently approve an exact native posting account role without a ledger write', async ({ browser }) => {
  const env = (key: string) => process.env['BOOKKEEPING_ROLES_' + key];
  const origin = env('ORIGIN');
  const client = env('CLIENT_ID');
  const clientName = env('CLIENT_NAME');
  const accountId = env('ACCOUNT_ID');
  const chartVersionId = env('CHART_VERSION_ID');
  const cookie = (key: string) => env(key)?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const proposer = cookie('PROPOSER_COOKIE');
  const reviewer = cookie('REVIEWER_COOKIE');
  const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !clientName || !client || !guid.test(client) ||
      !accountId || !guid.test(accountId) || !chartVersionId || !guid.test(chartVersionId) ||
      !proposer || !reviewer || proposer === reviewer) throw new Error('Isolated bookkeeping roles fixture required.');
  const endpoint = origin + '/api/ui/accounting/clients/' + client + '/account-roles';
  const build = resolve('dist/ui/browser');
  const control = process.env['RUN_NATIVE_CONTROL_ROLES_BROWSER'] === '1';
  const basis = { chartVersionId, accountId, role: control ? 'AP' : 'REVENUE', effectiveFrom: '2026-01-01', effectiveTo: null, reason: 'Browser role proposal' };
  const reason = 'Browser independently verified this account and effective date';
  let proposalId: string | undefined;
  const writes: string[] = [];

  async function prepare(context: BrowserContext, token: string, role: 'proposer' | 'reviewer') {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin!, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') {
        writes.push(role + ':' + request.method() + ':' + request.url());
        if (request.method() !== 'POST') return route.abort();
        if (role === 'proposer' && request.url() === endpoint) expect(request.postDataJSON()).toEqual({ reviewed: true, proposal: basis });
        else if (role === 'reviewer' && proposalId && request.url() === endpoint + '/' + proposalId + '/review')
          expect(request.postDataJSON()).toEqual({ reviewed: true, decision: 'APPROVE', reason });
        else return route.abort();
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const body = await response.json();
        if (role === 'proposer') {
          expect(typeof body.id === 'string' && guid.test(body.id)).toBe(true);
          proposalId = body.id;
        } else expect(body).toEqual({ saved: true });
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(clientName!);
    await search.press('Enter');
    await page.getByRole('button', { name: clientName, exact: true }).click();
    await page.getByText('Client posting account roles', { exact: true }).click();
    const roleRead = page.waitForResponse(r => r.request().method() === 'GET' && r.url().startsWith(endpoint + '?'));
    await page.getByRole('button', { name: 'Refresh client account roles' }).click();
    const payload = await (await roleRead).json();
    const hasControls = payload.nativeControlRoles === true;
    if (control) {
      expect(hasControls).toBe(true);
      expect(payload.accounts).toEqual(expect.arrayContaining([expect.objectContaining({ id: accountId, accountCode: '211', accountType: 'LIABILITY' })]));
    }
    await expect(page.getByRole('table', { name: 'Retained client account-role history' })).toBeVisible();
    return { page, hasControls };
  }

  const author = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  const approver = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    const { page: authorPage, hasControls } = await prepare(author, proposer, 'proposer');
    const account = authorPage.getByRole('combobox', { name: 'Client role account', exact: true });
    const kind = authorPage.getByRole('combobox', { name: 'Posting account role', exact: true });
    await expect(account).toHaveValue('');
    await expect(kind).toHaveValue('');
    await expect(kind.locator('option[value="AR"], option[value="AP"]')).toHaveCount(hasControls ? 2 : 0);
    await account.selectOption(basis.accountId);
    await kind.selectOption(basis.role);
    await authorPage.getByLabel('Role effective from').fill(basis.effectiveFrom);
    await authorPage.getByLabel('Account role proposal reason').fill(basis.reason);
    await authorPage.getByRole('checkbox', { name: /I checked the client account/ }).check();
    await authorPage.getByRole('button', { name: 'Propose client account role' }).click();
    const pending = authorPage.getByRole('row').filter({ hasText: basis.reason });
    await expect(pending).toContainText('Pending independent review');
    await expect(pending.getByRole('button', { name: 'Review role ' + basis.role })).toHaveCount(0);
    const { page: reviewerPage } = await prepare(approver, reviewer, 'reviewer');
    const reviewed = reviewerPage.getByRole('row').filter({ hasText: basis.reason });
    await reviewed.getByRole('button', { name: 'Review role ' + basis.role }).click();
    const review = reviewerPage.getByRole('region', { name: 'Independent account role review' });
    await expect(review).toContainText(basis.chartVersionId);
    await expect(review).toContainText(basis.accountId);
    await review.getByLabel('Account role review reason').fill(reason);
    await review.getByRole('checkbox', { name: /I independently checked this exact role proposal/ }).check();
    await review.getByRole('button', { name: 'Approve client account role' }).click();
    await expect(reviewed).toContainText('APPROVE');
    await expect(reviewed).toContainText(reason);
    expect(writes).toEqual(['proposer:POST:' + endpoint, 'reviewer:POST:' + endpoint + '/' + proposalId + '/review']);
  } finally {
    await approver.close();
    await author.close();
  }
});

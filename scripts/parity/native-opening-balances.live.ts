import { expect, test, type BrowserContext } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Prepare exact native opening lines and approve their manifest independently', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_OPENING_BALANCES_' + key];
  const origin = env('ORIGIN'), client = env('CLIENT_ID'), name = env('CLIENT_NAME'), period = env('PERIOD_ID');
  const cookie = (key: string) => env(key)?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const preparer = cookie('STAFF_COOKIE'), reviewer = cookie('REVIEWER_COOKIE');
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !client || !name || !period ||
      !preparer || !reviewer || reviewer === preparer) throw new Error('Isolated opening balances fixture required.');
  const build = resolve('dist/ui/browser'), endpoint = origin + '/api/ui/accounting/clients/' + client + '/operational-opening-balances';
  const reference = 'Synthetic native opening evidence', sha256 = 'b'.repeat(64), amount = '10.000001';
  let openingId: string | undefined, manifest: string | undefined, asOfDate: string | undefined;
  const writes: string[] = [];
  async function open(context: BrowserContext, token: string, mode: 'preparer' | 'reviewer') {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin!, httpOnly: true, sameSite: 'Lax' }]);
    const workspace = await context.request.get(origin + '/api/ui/accounting/clients/' + client, { maxRedirects: 0 });
    const scoped = (await workspace.json()).nativeBookkeepingSetup.openingSetup;
    expect(scoped.period.id).toBe(period);
    asOfDate = scoped.period.start;
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') {
        writes.push(mode + ':' + request.url());
        if (request.method() !== 'POST') return route.abort();
        if (mode === 'preparer' && request.url() === endpoint) {
          expect(request.postDataJSON()).toEqual({ periodId: period, periodRevision: '1', asOfDate, currency: 'QAR',
            evidenceReference: reference, evidenceSha256: sha256, lines: [{ accountCode: '101', debit: amount, credit: '0' },
              { accountCode: '301', debit: '0', credit: amount }], openItems: [], reviewed: true });
        } else if (mode === 'reviewer' && request.url() === endpoint + '/' + openingId + '/approve') {
          expect(request.postDataJSON()).toEqual({ periodRevision: '1', manifestSha256: manifest, reviewed: true });
        } else return route.abort();
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        if (mode === 'preparer') { expect(response.ok()).toBe(true); openingId = (await response.json()).id; }
        else expect(response.status()).toBe(204);
        return route.fulfill({ response });
      }
      if (request.url() === endpoint + '/' + period && openingId) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const saved = await response.json();
        expect(saved).toMatchObject({ id: openingId, periodId: period, clientId: client, openItems: [] });
        expect(saved.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
        manifest = saved.manifestSha256;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(name!); await search.press('Enter');
    await page.getByRole('button', { name, exact: true }).click();
    const view = page.getByRole('region', { name: 'First native opening balances' });
    await view.getByRole('button', { name: 'Refresh native opening balances' }).click();
    return view;
  }
  const staff = await browser.newContext({ serviceWorkers: 'block' });
  const independent = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const prepare = await open(staff, preparer, 'preparer');
    await prepare.getByLabel('Opening evidence reference').fill(reference);
    await prepare.getByLabel('Opening evidence SHA-256').fill(sha256);
    await prepare.getByLabel('Opening account code').first().fill('101');
    await prepare.getByLabel('Opening account code').nth(1).fill('301');
    await prepare.getByLabel('Opening debit').first().fill(amount);
    await prepare.getByLabel('Opening credit').nth(1).fill(amount);
    await prepare.getByRole('checkbox').check();
    await prepare.getByRole('button', { name: 'Save native opening balances' }).click();
    await expect(prepare.getByText('Awaiting independent opening approval')).toBeVisible();
    await expect(prepare.getByRole('button', { name: 'Approve exact opening balances' })).toHaveCount(0);
    const approve = await open(independent, reviewer, 'reviewer');
    const rows = approve.getByRole('table', { name: 'Retained native opening balances' });
    await expect(rows.getByRole('row').filter({ hasText: '101' })).toContainText(amount);
    await expect(rows.getByRole('row').filter({ hasText: '301' })).toContainText(amount);
    await approve.getByRole('checkbox').check();
    await approve.getByRole('button', { name: 'Approve exact opening balances' }).click();
    await expect(approve.getByText('Independently approved native opening')).toBeVisible();
    expect(writes).toEqual(['preparer:' + endpoint, 'reviewer:' + endpoint + '/' + openingId + '/approve']);
  } finally { await independent.close(); await staff.close(); }
});

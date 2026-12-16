import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Create the first native bookkeeping profile against the exact accepted mandate', async ({ browser }) => {
  const origin = process.env['BOOKKEEPING_PROFILE_ORIGIN'];
  const client = process.env['BOOKKEEPING_PROFILE_CLIENT_ID'];
  const decision = process.env['BOOKKEEPING_PROFILE_DECISION_ID'];
  const name = process.env['BOOKKEEPING_PROFILE_CLIENT_NAME'];
  const cookie = process.env['BOOKKEEPING_PROFILE_STAFF_COOKIE']?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !client || !guid.test(client) ||
      !decision || !guid.test(decision) || !name || !cookie) throw new Error('Isolated native bookkeeping profile fixture required.');
  const api = origin + '/api/ui/accounting/clients/' + client;
  const build = resolve('dist/ui/browser');
  const profile = { profileId: null, revision: '0', jurisdiction: 'QA', currency: 'QAR', fiscalMonth: 1, fiscalDay: 1,
    sourceSystem: 'Synthetic native ledger', sourceIdentifier: 'BOOKKEEPING-FIXTURE', sourceMode: 'NATIVE_BOOKKEEPING',
    reviewed: true, reason: null, acceptanceDecisionId: decision };
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    const before = await context.request.get(api, { maxRedirects: 0 });
    expect(before.status()).toBe(200);
    expect(await before.json()).toMatchObject({ clientId: client, profile: null, periods: [], hasMorePeriods: false,
      nativeBookkeepingSetup: { canCreate: true, acceptanceDecisionId: decision, active: true } });
    const posts: string[] = [];
    let profileId: unknown;
    await context.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() !== 'GET') {
        posts.push(req.method() + ' ' + url.pathname);
        if (req.method() !== 'POST' || req.url() !== api + '/profile') return route.abort();
        expect(req.postDataJSON()).toEqual(profile);
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        profileId = (await response.json()).id;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(name);
    await search.press('Enter');
    await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('combobox', { name: 'Book source mode' }).selectOption('NATIVE_BOOKKEEPING');
    await page.getByRole('textbox', { name: 'Jurisdiction', exact: true }).fill(profile.jurisdiction);
    await page.getByRole('textbox', { name: 'Functional currency' }).fill(profile.currency);
    await page.getByRole('textbox', { name: 'Source system' }).fill(profile.sourceSystem);
    await page.getByRole('textbox', { name: 'Source identifier' }).fill(profile.sourceIdentifier);
    const save = page.getByRole('button', { name: 'Save profile' });
    await expect(save).toBeDisabled();
    await page.getByRole('checkbox', { name: /I reviewed this client profile and revision 0/ }).check();
    await save.click();
    await expect(page.getByText('Native bookkeeping profile setup only. The client-level bookkeeping mandate is current.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create period', exact: true })).toHaveCount(0);
    await expect(page.locator('audit-client-counterparties, audit-account-roles, audit-sales-invoice-drafts')).toHaveCount(0);
    const actual = await context.request.get(api, { maxRedirects: 0 });
    expect(actual.status()).toBe(200);
    expect(typeof profileId === 'string' && guid.test(profileId)).toBe(true);
    expect(await actual.json()).toMatchObject({ clientId: client, profile: { id: profileId, revision: '1', sourceMode: 'NATIVE_BOOKKEEPING',
      sourceSystem: profile.sourceSystem, sourceIdentifier: profile.sourceIdentifier }, periods: [],
      nativeBookkeepingSetup: { canCreate: false, active: true } });
    expect(posts).toEqual(['POST /api/ui/accounting/clients/' + client + '/profile']);
  } finally {
    await context.close();
  }
});

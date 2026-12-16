import { expect, test, type BrowserContext } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Create a native client supplier and independently approve a contact amendment', async ({ browser }) => {
  const origin = process.env['BOOKKEEPING_PARTIES_ORIGIN'];
  const client = process.env['BOOKKEEPING_PARTIES_CLIENT_ID'];
  const name = process.env['BOOKKEEPING_PARTIES_CLIENT_NAME'];
  const cookie = (field: string) => process.env[field]?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const manager = cookie('BOOKKEEPING_PARTIES_MANAGER_COOKIE');
  const reviewer = cookie('BOOKKEEPING_PARTIES_REVIEWER_COOKIE');
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !client ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(client) || !name ||
      !manager || !reviewer || manager === reviewer) throw new Error('Isolated bookkeeping party fixture required.');
  const endpoint = origin + '/api/ui/accounting/clients/' + client + '/counterparties';
  const build = resolve('dist/ui/browser');
  const designation = 'Browser Ledger Supplies LLC';
  const address = 'Synthetic replacement mailing address';
  const proposalReason = 'Browser fixture: verified updated mailing record';
  const reviewReason = 'Browser fixture: independently reviewed exact revision';
  let id: string | undefined;
  let amendment: string | undefined;
  const commands: string[] = [];

  async function prepare(context: BrowserContext, token: string, role: 'manager' | 'reviewer') {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin!, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() !== 'GET') {
        commands.push(role + ':' + req.method() + ':' + req.url());
        if (req.method() !== 'POST') return route.abort();
        if (role === 'manager' && req.url() === endpoint) {
          expect(req.postDataJSON()).toEqual({ reviewed: true, party: { legalName: designation, displayName: designation,
            role: 'SUPPLIER', country: 'QA', address: '', taxIdentifier: '', contactDetails: '', paymentTerms: '',
            defaultCurrency: '', externalSystem: '', externalReference: '' } });
        } else if (role === 'manager' && id && req.url() === endpoint + '/' + id + '/amendments') {
          expect(req.postDataJSON()).toEqual({ displayName: designation, address, taxIdentifier: '', contactDetails: '',
            paymentTerms: '', reason: proposalReason, expectedRevision: '1', reviewed: true });
        } else if (role === 'reviewer' && id && amendment && req.url() === endpoint + '/' + id + '/amendments/' + amendment + '/review') {
          expect(req.postDataJSON()).toEqual({ expectedRevision: '2', decision: 'APPROVE', reason: reviewReason, reviewed: true });
        } else return route.abort();
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        if (req.url() === endpoint) id = result.id;
        else if (role === 'manager') amendment = result.id;
        else expect(result).toMatchObject({ decided: true });
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(name!);
    await search.press('Enter');
    await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('button', { name: 'Refresh counterparties' }).click();
    const parties = page.getByRole('region', { name: 'Client customers and suppliers' });
    await expect(parties.getByRole('table', { name: 'Saved client counterparties' })).toBeVisible();
    return parties;
  }

  const author = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  const approver = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    const authorParties = await prepare(author, manager, 'manager');
    await authorParties.getByText('Add a customer or supplier', { exact: true }).click();
    await authorParties.getByLabel('Party legal name').fill(designation);
    await authorParties.getByLabel('Party display name').fill(designation);
    await authorParties.getByLabel('Party country').fill('QA');
    await authorParties.getByRole('combobox', { name: 'Party role', exact: true }).selectOption('SUPPLIER');
    await authorParties.getByRole('checkbox', { name: /I reviewed this client's party identity/ }).check();
    await authorParties.getByRole('button', { name: 'Save client counterparty' }).click();
    await authorParties.getByRole('row').filter({ hasText: designation }).getByRole('button', { name: 'Open party revisions' }).click();
    const history = authorParties.getByRole('region', { name: 'Counterparty revision workspace' });
    await history.getByText('Propose a contact detail amendment', { exact: true }).click();
    await history.getByLabel('Amended address').fill(address);
    await history.getByLabel('Amendment reason', { exact: true }).fill(proposalReason);
    await history.getByRole('checkbox', { name: /I checked the current party revision/ }).check();
    await history.getByRole('button', { name: 'Submit party amendment' }).click();
    await expect(history.getByText('Proposed revision 2 · PENDING')).toBeVisible();
    await expect(history.getByText('Effective party revision 1 · ' + designation)).toBeVisible();

    const reviewerParties = await prepare(approver, reviewer, 'reviewer');
    await reviewerParties.getByRole('row').filter({ hasText: designation }).getByRole('button', { name: 'Open party revisions' }).click();
    const independent = reviewerParties.getByRole('region', { name: 'Counterparty revision workspace' });
    await independent.getByText('Proposed revision 2 · PENDING').click();
    await independent.getByRole('button', { name: 'Review this party amendment' }).click();
    await independent.getByLabel('Party amendment review reason').fill(reviewReason);
    await independent.getByRole('checkbox', { name: /I independently reviewed this exact party proposal/ }).check();
    await independent.getByRole('button', { name: 'Approve party amendment' }).click();
    await expect(independent.getByText('Effective party revision 2 · ' + designation)).toBeVisible();
    await expect(independent.getByText('Effective address: ' + address)).toBeVisible();
    expect(commands).toEqual(['manager:POST:' + endpoint, 'manager:POST:' + endpoint + '/' + id + '/amendments',
      'reviewer:POST:' + endpoint + '/' + id + '/amendments/' + amendment + '/review']);
  } finally {
    await approver.close();
    await author.close();
  }
});

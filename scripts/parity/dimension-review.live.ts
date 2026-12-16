import { expect, test, type BrowserContext } from '@playwright/test';
import { resolve, sep } from 'node:path';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;

test('An independent reviewer publishes the exact saved client dimension draft', async ({ browser }) => {
  test.setTimeout(90_000);
  const origin = process.env['DIMENSION_ORIGIN'];
  const clientId = process.env['DIMENSION_CLIENT_ID'];
  const reviewerCookie = process.env['DIMENSION_REVIEWER_COOKIE']?.match(/^(auditsphere_session)=([^;\s=]+)$/);
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
      !clientId || !uuid.test(clientId) || !reviewerCookie) throw new Error('Isolated dimension fixture is required.');
  const base = origin + '/api/ui/clients/' + clientId + '/dimension-schemas';
  const build = resolve('dist/ui/browser');
  const [preparerContext, reviewerContext] = await Promise.all([1, 2].map(() => browser.newContext({
    reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US', serviceWorkers: 'block',
  })));

  async function openCharts(context: BrowserContext, reviewPath?: string) {
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    const requested: string[] = [];
    page.on('request', request => { if (request.url().startsWith(origin + '/api/ui/accounting/clients')) requested.push(request.url()); });
    await page.goto(reviewPath ?? origin + '/ui/app/accounting');
    if (!reviewPath) {
      await page.getByRole('button', { name: 'Client schema handoff', exact: true }).click();
      await page.getByRole('button', { name: 'Open chart of accounts', exact: true }).click();
    }
    const panel = page.getByRole('region', { name: 'Client dimension schema revisions', exact: true });
    await expect(panel).toBeVisible();
    return { page, panel, requested };
  }

  try {
    const login = await preparerContext.request.get(origin + '/auth/sign-in', { maxRedirects: 0 });
    expect(login.status()).toBe(302);
    await reviewerContext.addCookies([{ name: reviewerCookie[1], value: reviewerCookie[2], url: origin,
      httpOnly: true, sameSite: 'Lax' }]);
    // The live staff session endpoint returns a fresh, session-bound XSRF cookie.
    const [preparerSession, reviewerSession] = await Promise.all([preparerContext, reviewerContext].map(
      context => context.request.get(origin + '/api/ui/session', { maxRedirects: 0 }),
    ));
    expect(preparerSession.status()).toBe(200);
    expect(reviewerSession.status()).toBe(200);
    const author = await preparerSession.json(), reviewer = await reviewerSession.json();
    expect(author.staff === true && reviewer.staff === true && author.firmId === reviewer.firmId &&
      author.userId !== reviewer.userId).toBe(true);

    const { page: authorPage, panel: authorPanel } = await openCharts(preparerContext);
    await authorPanel.getByLabel('Dimension definitions JSON', { exact: true }).fill(JSON.stringify([{
      dimensionType: 'BRANCH', code: 'BRANCH', name: 'Registered branches', required: true,
      values: [{ code: 'DOHA', name: 'Doha branch', effectiveFrom: '2026-01-01', effectiveTo: null, active: true }],
    }]));
    const saved = authorPage.waitForResponse(res => res.url() === base + '/drafts' && res.request().method() === 'POST');
    await authorPanel.getByRole('button', { name: 'Save dimension schema draft', exact: true }).click();
    expect((await saved).status()).toBe(200);
    const receipt = authorPanel.getByText(/^Saved draft revision 1/);
    await expect(receipt).toBeVisible();
    const exact = (await receipt.innerText()).match(/schema ([0-9a-f-]+) · draft ([0-9a-f-]+) · SHA-256 ([0-9a-f]+)/);
    if (!exact || !uuid.test(exact[1]) || !uuid.test(exact[2]) || !digest.test(exact[3]))
      throw new Error('The rendered draft did not provide its exact review references.');
    const [, schemaId, draftId, sha] = exact;
    await expect(authorPanel.getByRole('button', { name: 'Publish reviewed dimension schema' })).toHaveCount(0);

    const reviewLink = authorPanel.getByRole('link', { name: 'Open independent dimension review', exact: true });
    const linkPath = await reviewLink.getAttribute('href');
    expect(linkPath).toBe('/ui/app/accounting/clients/' + clientId + '/dimension-review');
    const { page: reviewerPage, panel: reviewPanel, requested } = await openCharts(reviewerContext, origin + linkPath);
    await expect(reviewPanel.getByLabel('Dimension definitions JSON', { exact: true })).toHaveCount(0);
    await expect(reviewerPage.getByRole('button', { name: 'Open chart of accounts', exact: true })).toHaveCount(0);
    await reviewPanel.getByLabel('Schema ID', { exact: true }).fill(schemaId);
    await reviewPanel.getByLabel('Draft revision ID', { exact: true }).fill(draftId);
    await reviewPanel.getByLabel('Draft SHA-256', { exact: true }).fill(sha);
    const openUrl = base + '/' + schemaId + '/drafts/' + draftId + '/review?expectedCanonicalDigest=' + sha;
    const opened = reviewerPage.waitForResponse(res => res.url() === openUrl && res.request().method() === 'GET');
    await reviewPanel.getByRole('button', { name: 'Open exact draft', exact: true }).click();
    expect((await opened).status()).toBe(200);
    await expect(reviewPanel.getByText('Registered branches', { exact: true })).toBeVisible();
    await expect(reviewPanel.getByText(/Doha branch · DOHA/)).toBeVisible();
    await expect(reviewPanel.getByText('Published base: None (first revision)', { exact: true })).toBeVisible();
    const publish = reviewPanel.getByRole('button', { name: 'Publish reviewed dimension schema' });
    await expect(publish).toBeDisabled();
    await reviewPanel.getByRole('checkbox', { name: /^I reviewed the exact saved definitions/ }).check();
    await expect(publish).toBeDisabled();
    await reviewPanel.getByRole('checkbox', { name: /^I reviewed the schema impact/ }).check();
    const publication = reviewerPage.waitForResponse(res =>
      res.url() === base + '/' + schemaId + '/publish' && res.request().method() === 'POST');
    await publish.click();
    const response = await publication;
    expect(response.status()).toBe(200);
    expect((await response.json()).value).toMatchObject({
      schemaId, schemaRevisionRef: draftId, revision: 1, canonicalDigestVersion: 1, canonicalDigest: sha, status: 'APPROVED',
    });
    await expect(reviewPanel.getByText('Dimension schema revision published by an independent reviewer.', { exact: true })).toBeVisible();
    await expect(reviewPanel.getByRole('button', { name: 'Resolve this exact published revision' })).toHaveCount(0);
    expect(requested).toEqual([]);
  } finally {
    await Promise.all([preparerContext.close(), reviewerContext.close()]);
  }
});

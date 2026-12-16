import { randomUUID } from 'node:crypto';
import { resolve, sep } from 'node:path';
import { expect, test } from '@playwright/test';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
test('Unsent PBC drafts recover the exact saved receipt without repeating the write', async ({ browser }) => {
  test.setTimeout(60_000);
  const origin = process.env['PBC_DRAFT_ORIGIN'];
  const engagementId = process.env['PBC_DRAFT_ENGAGEMENT_ID'];
  const token = process.env['PBC_DRAFT_STAFF_COOKIE']?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !uuid.test(engagementId) || !token) {
    throw new Error('Local PBC draft fixture is required.');
  }
  const path = '/app/engagements/' + engagementId + '/pbc/drafts';
  const api = origin + '/api/ui/engagements/' + engagementId + '/pbc/drafts';
  const root = resolve('dist/ui/browser');
  const objective = 'Synthetic bank evidence ' + randomUUID();
  const dueDate = '2026-11-30';
  const requests: { url: string; body: unknown }[] = [];
  let saved: { requestId: string; id: string } | undefined;
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    const session = await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 });
    expect(session.status()).toBe(200);
    expect((await session.json()).staff).toBe(true);
    await context.route('**/*', async route => {
      const address = new URL(route.request().url());
      if (address.origin !== origin) return route.abort();
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/pbc')) {
        requests.push({ url: request.url(), body: request.postDataJSON() });
      }
    });
    await page.route(api, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      try {
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        expect(response.ok()).toBe(true);
        saved = (await response.json()).value;
        expect(saved).toMatchObject({ state: 'DRAFT', revision: '1', objective, requestedFormat: 'PDF', dueDate,
          contentHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      } finally {
        await route.abort();
      }
    });
    const loading = page.waitForResponse(r => r.url() === api && r.request().method() === 'GET');
    await page.goto(origin + '/ui' + path);
    const workspace = await loading;
    expect(workspace.ok()).toBe(true);
    // The shell may cancel an initial load while its session renews. Resolve the expected
    // roster through the real same-session endpoint, not a cancelled CDP response body.
    const basis = await context.request.get(api, { maxRedirects: 0 });
    expect(basis.ok()).toBe(true);
    const data = await basis.json();
    expect(data.engagementId).toBe(engagementId);
    const owner = data.clientOwners[0] as { id: string; membershipId: string } | undefined;
    const reviewer = data.reviewers[0] as { id: string } | undefined;
    if (!owner || !reviewer) throw new Error('Local fixture must expose an authorized client owner and reviewer.');
    const editor = page.getByRole('region', { name: 'New unsent draft' });
    const save = editor.getByRole('button', { name: 'Save unsent draft' });
    await expect(editor.getByLabel('Due date')).toHaveValue('');
    await expect(save).toBeDisabled();
    await editor.getByLabel('Files required').fill(objective);
    await editor.getByLabel('Requested format').fill('PDF');
    await editor.getByRole('combobox', { name: 'Client owner', exact: true }).selectOption(owner.membershipId);
    await editor.getByRole('combobox', { name: 'Reviewer', exact: true }).selectOption(reviewer.id);
    await editor.getByLabel('Due date').fill(dueDate);
    await expect(save).toBeDisabled();
    await editor.getByRole('checkbox').check();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByText('Save not confirmed. Check the saved draft; do not resend.')).toBeVisible();
    expect(saved?.id).toMatch(uuid);
    expect(saved?.requestId).toMatch(uuid);
    expect(requests).toEqual([{ url: api, body: { requestId: saved!.requestId, expectedReviewBasis: data.reviewBasis, objective,
      requestedFormat: 'PDF', clientMembershipId: owner.membershipId, clientOwnerUserId: owner.id, reviewerUserId: reviewer.id,
      dueDate, reviewed: true } }]);
    const recoveryUrl = api + '/requests/' + saved!.requestId;
    const recovering = page.waitForResponse(r => r.request().method() === 'GET' && r.url() === recoveryUrl);
    await page.getByRole('button', { name: 'Check saved draft' }).click();
    const recovered = await recovering;
    expect(recovered.ok()).toBe(true);
    const proof = await context.request.get(recoveryUrl, { maxRedirects: 0 });
    expect(proof.ok()).toBe(true);
    expect(await proof.json()).toEqual({ found: true, receipt: saved });
    await expect(page.getByText('Unsent draft saved: ' + saved!.id + '. No email or client portal action.')).toBeVisible();
    const own = page.getByRole('region', { name: 'Your unsent drafts' }).getByText(objective, { exact: true });
    await expect(own).toHaveCount(1);
    await page.reload();
    await expect(own).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check saved draft' })).toHaveCount(0);
    expect(requests).toHaveLength(1);
  } finally {
    await context.close();
  }
});

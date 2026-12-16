import { randomUUID } from 'node:crypto';
import { resolve, sep } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
test('Native nonbillable time uses separate staff and independent manager sessions', async ({ browser }) => {
  test.setTimeout(90_000);
  const origin = process.env['NATIVE_TIME_ORIGIN'], engagementId = process.env['NATIVE_TIME_ENGAGEMENT_ID'];
  const parsed = [process.env['NATIVE_TIME_STAFF_COOKIE'], process.env['NATIVE_TIME_MANAGER_COOKIE']]
    .map(value => value?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1]);
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !uuid.test(engagementId) ||
      !parsed[0] || !parsed[1]) throw new Error('Local native time fixture is required.');
  const root = resolve('dist/ui/browser'), url = origin + '/ui/app/practice/time', api = origin + '/api/ui/practice/time';
  const title = 'Standalone reconciliation';
  const narrative = 'Synthetic standalone reconciliation ' + randomUUID();
  const reason = 'Clarify the standalone reconciliation before independent approval.';
  const date = '2026-07-16';
  const requests: { url: string; body: unknown }[] = [];
  const [staffContext, managerContext] = await Promise.all(parsed.map(() => browser.newContext({
    locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', serviceWorkers: 'block',
  })));
  async function setup(context: BrowserContext, token: string) {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin!, httpOnly: true, sameSite: 'Lax' }]);
    const session = await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 });
    expect(session.status()).toBe(200); // Actual session supplies its bound XSRF cookie.
    await context.route('**/*', async route => {
      const address = new URL(route.request().url());
      if (address.origin !== origin) return route.abort();
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().startsWith(api)) requests.push({ url: req.url(), body: req.postDataJSON() });
    });
    await page.goto(url);
    return { page, actor: await session.json() };
  }

  function post(page: Page, target: string) {
    return page.waitForResponse(r => r.request().method() === 'POST' && r.url() === target);
  }

  try {
    const { page: staff, actor: author } = await setup(staffContext, parsed[0]);
    const { page: manager, actor: reviewer } = await setup(managerContext, parsed[1]);
    expect(author.staff === true && reviewer.staff === true && author.firmId === reviewer.firmId &&
      author.userId !== reviewer.userId).toBe(true);
    const creation = staff.getByRole('region', { name: 'Create engagement task', exact: true });
    const engagement = creation.getByRole('combobox', { name: 'Engagement', exact: true });
    await expect(engagement).toHaveValue('');
    await engagement.selectOption(engagementId);
    await creation.getByLabel('Task title', { exact: true }).fill(title);
    const taskCreated = post(staff, api + '/tasks');
    await creation.getByRole('button', { name: 'Create engagement task', exact: true }).click();
    const created = await taskCreated;
    expect(created.ok()).toBe(true);
    const taskId = (await created.json()).value as string;
    expect(taskId).toMatch(uuid);
    const draft = staff.getByRole('region', { name: 'Record time draft' });
    const selector = draft.getByRole('combobox', { name: 'Work task', exact: true });
    await selector.selectOption(taskId);
    await expect(selector.locator('option:checked')).toContainText(title);
    await expect(draft.locator('[name="billable"]')).toHaveCount(0);
    await draft.getByLabel('Work date (UTC)', { exact: true }).fill(date);
    await draft.getByLabel('Start time (UTC)', { exact: true }).fill('09:00');
    await draft.getByLabel('Duration (minutes)', { exact: true }).fill('60');
    await draft.getByLabel('Role', { exact: true }).fill('Staff');
    await draft.getByLabel('Activity', { exact: true }).fill('Fieldwork');
    await draft.getByLabel('Narrative (optional)', { exact: true }).fill(narrative);
    const saved = post(staff, api + '/entries');
    await draft.getByRole('button', { name: 'Save time draft', exact: true }).click();
    const save = await saved;
    expect(save.ok()).toBe(true);
    const id = (await save.json()).value as string;
    expect(id).toMatch(uuid);
    const entryUrl = api + '/entries/' + id;
    const own = () => staff.getByRole('table', { name: 'My recorded time entries' }).getByRole('row')
      .filter({ hasText: title }).filter({ hasText: date });
    const awaiting = () => manager.getByRole('region', { name: 'Time approval queue' }).getByRole('row')
      .filter({ hasText: narrative });
    const submitted = post(staff, entryUrl + '/submit');
    await own().getByRole('button', { name: 'Submit', exact: true }).click();
    expect((await submitted).ok()).toBe(true);

    await manager.reload();
    await awaiting().getByRole('button', { name: 'Return with reason', exact: true }).click();
    await awaiting().getByLabel('Return reason', { exact: false }).fill(reason);
    const returned = post(manager, entryUrl + '/return');
    await awaiting().getByRole('button', { name: 'Return time', exact: true }).click();
    expect((await returned).ok()).toBe(true);

    await staff.reload();
    await expect(own()).toContainText(reason);
    const resubmitted = post(staff, entryUrl + '/submit');
    await own().getByRole('button', { name: 'Resubmit', exact: true }).click();
    expect((await resubmitted).ok()).toBe(true);

    await manager.reload();
    const approved = post(manager, entryUrl + '/approve');
    await awaiting().getByRole('button', { name: 'Approve', exact: true }).click();
    expect((await approved).ok()).toBe(true);
    await staff.reload();
    await expect(own().getByText(/^approved$/i)).toBeVisible();
    await expect(own().getByRole('cell', { name: 'NON_BILLABLE', exact: true })).toBeVisible();
    await expect(own().getByRole('button', { name: /approve|submit|edit|correct/i })).toHaveCount(0);

    expect(requests).toEqual([
      { url: api + '/tasks', body: { title, reportingPeriodId: null, dueDate: null,
        engagementId, mappingVersionId: null, fsliCode: null } },
      { url: api + '/entries', body: { taskId, workDate: date, startMinute: 540, durationMinutes: 60,
        role: 'Staff', activity: 'Fieldwork', billable: false, narrative } },
      { url: entryUrl + '/submit', body: {} },
      { url: entryUrl + '/return', body: { reason } },
      { url: entryUrl + '/submit', body: {} },
      { url: entryUrl + '/approve', body: {} },
    ]);
  } finally {
    await Promise.all([staffContext.close(), managerContext.close()]);
  }
});

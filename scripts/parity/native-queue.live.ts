import { expect, test, type BrowserContext } from '@playwright/test';
import { resolve, sep } from 'node:path';

const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

/** Synthetic scoped staff cookies only, never a production or development impersonation header. */
test('Operational work lists preserve staff visibility, holds and exact task links', async ({ browser }) => {
  test.setTimeout(75_000);
  const origin = process.env['NATIVE_QUEUE_ORIGIN'];
  const engagementId = process.env['NATIVE_QUEUE_ENGAGEMENT'];
  const taskId = process.env['NATIVE_QUEUE_ASSIGNED'];
  const heldId = process.env['NATIVE_QUEUE_HELD'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !guid.test(engagementId) ||
      !taskId || !guid.test(taskId) || !heldId || !guid.test(heldId)) throw new Error('Isolated queue fixture required.');
  const build = resolve('dist/ui/browser');
  const open = async (context: BrowserContext, cookie: string | undefined) => {
    const token = cookie?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
    if (!token) throw new Error('A synthetic staff session is required.');
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || request.method() !== 'GET') return route.abort();
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    return page;
  };
  const options = { locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', serviceWorkers: 'block' } as const;
  const first = await browser.newContext(options);
  const second = await browser.newContext({ ...options, viewport: { width: 375, height: 810 } });
  const unstarted = await browser.newContext({ ...options, viewport: { width: 390, height: 900 } });
  try {
    const page = await open(first, process.env['NATIVE_QUEUE_STAFF']);
    const writes: string[] = [];
    const reads: string[] = [];
    page.on('request', req => {
      const url = new URL(req.url());
      if (req.method() !== 'GET' && url.pathname.startsWith('/api/ui/')) writes.push(url.pathname);
      if (url.pathname === '/api/ui/work/tasks') reads.push(url.search);
    });
    await page.goto(origin + '/ui/app/work');
    const go = page.getByRole('link', { name: 'Browse operational tasks', exact: true });
    await expect(go).toBeVisible();
    await expect(page.getByText('Workflow work is not enabled on this server.')).toHaveCount(0);
    expect(reads).toEqual([]);
    await go.click();
    const list = page.getByRole('region', { name: 'Operational tasks', exact: true });
    await expect(list.getByRole('link', { name: 'Count petty cash' })).toBeVisible();
    await expect(list).toContainText('Client one');
    await expect(list).toContainText('Sam Staff');
    await expect(list).not.toContainText('Other client queue task');
    await expect(list).not.toContainText('Confirm bank balances');
    await list.getByRole('button', { name: 'Team', exact: true }).click();
    await expect(list).toContainText('Confirm bank balances');
    await expect(list).not.toContainText('Other client queue task');
    await list.getByRole('button', { name: 'On hold', exact: true }).click();
    await expect(list).toContainText('No operational tasks match this view.');
    await list.getByRole('button', { name: 'My tasks', exact: true }).click();
    const link = list.getByRole('link', { name: 'Count petty cash' });
    await expect(link).toHaveAttribute('href', '/ui/app/engagements/' + engagementId + '/workflow/tasks/' + taskId);
    await link.click();
    await expect(page.getByRole('region', { name: 'Exact workflow task' }).getByRole('heading', { name: 'Count petty cash' })).toBeVisible();
    expect(reads.map(query => new URLSearchParams(query).get('view'))).toEqual(['MY_TASKS', 'TEAM', 'ON_HOLD', 'MY_TASKS']);
    expect(writes).toEqual([]);

    const held = await open(second, process.env['NATIVE_QUEUE_OTHER_STAFF']);
    await held.goto(origin + '/ui/app/work/operational?view=ON_HOLD');
    const queue = held.getByRole('region', { name: 'Operational tasks', exact: true });
    await expect(queue.getByRole('button', { name: 'On hold', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(queue.getByRole('link', { name: 'Other client queue task' })).toHaveAttribute('href', new RegExp('/workflow/tasks/' + heldId + '$'));
    await expect(queue).toContainText('Client two');
    await expect(queue).not.toContainText('Client one');
    await expect(queue).not.toContainText('Count petty cash');
    expect(await queue.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);

    const empty = await open(unstarted, process.env['NATIVE_QUEUE_UNSTARTED_STAFF']);
    const emptyWrites: string[] = [];
    empty.on('request', request => {
      if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/ui/'))
        emptyWrites.push(request.method());
    });
    await empty.goto(origin + '/ui/app/work');
    const emptyBrowse = empty.getByRole('link', { name: 'Browse operational tasks', exact: true });
    await expect(emptyBrowse).toBeVisible();
    await emptyBrowse.click();
    const emptyQueue = empty.getByRole('region', { name: 'Operational tasks', exact: true });
    await expect(emptyQueue.getByText('No operational tasks match this view.', { exact: true })).toBeVisible();
    await emptyQueue.getByRole('button', { name: 'Team', exact: true }).click();
    await expect(emptyQueue.getByRole('button', { name: 'Team', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(emptyQueue.getByText('No operational tasks match this view.', { exact: true })).toBeVisible();
    await expect(emptyQueue).not.toContainText('Client one');
    expect(emptyWrites).toEqual([]);
  } finally {
    await first.close();
    await second.close();
    await unstarted.close();
  }
});

test('Exact task reads preserve dependency reopening order', async ({ browser }) => {
  test.skip(process.env.RUN_NATIVE_TASK_REOPEN_READ_BROWSER !== '1', 'Requires the separate signed-in dependency fixture');
  const origin = process.env.NATIVE_QUEUE_ORIGIN;
  const engagementId = process.env.NATIVE_QUEUE_REOPEN_ENGAGEMENT;
  const blocked = process.env.NATIVE_QUEUE_REOPEN_BLOCKED;
  const eligible = process.env.NATIVE_QUEUE_REOPEN_ELIGIBLE;
  const token = process.env.NATIVE_QUEUE_REOPEN_COOKIE?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
      !engagementId || !guid.test(engagementId) || !blocked || !guid.test(blocked) ||
      !eligible || !guid.test(eligible) || !token) throw new Error('Isolated dependency fixture required.');
  const build = resolve('dist/ui/browser');
  const context = await browser.newContext({ viewport: { width: 390, height: 900 },
    reducedMotion: 'reduce', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    const writes: string[] = [];
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') {
        if (url.pathname.startsWith('/api/ui/')) writes.push(url.pathname);
        return route.abort();
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    for (const [taskId, title, canReopen] of [
      [blocked, 'Request bank confirmations', false], [eligible, 'Agree bank confirmations', true],
    ] as const) {
      const pending = page.waitForResponse(response =>
        response.url() === origin + '/api/ui/engagements/' + engagementId + '/workflow/tasks?taskId=' + taskId);
      await page.goto(origin + '/ui/app/engagements/' + engagementId + '/workflow/tasks/' + taskId);
      const response = await pending;
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({ engagementId, tasks: [
        { id: taskId, title, status: 'COMPLETED', canReopen },
      ] });
      const detail = page.getByRole('region', { name: 'Exact workflow task' });
      await expect(detail.getByRole('heading', { name: title, exact: true })).toBeVisible();
    }
    expect(writes).toEqual([]);
  } finally { await context.close(); }
});

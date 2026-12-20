import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Read actual scoped active planning tasks from the engagement workflow', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_ENGAGEMENT_WORKFLOW_' + key] ?? '';
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID'), taskId = env('TASK_ID'), title = env('TASK_TITLE');
  const cookie = env('STAFF_COOKIE').match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !taskId || !title || !cookie)
    throw new Error('Isolated active planning browser fixture required.');
  const endpoint = '/api/ui/engagements/' + engagementId + '/workflow';
  const build = resolve('dist/ui/browser');
  const unrelatedOrWrite: string[] = [];
  let observed = false;
  let unmet: string[] = [];
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET' || url.pathname.startsWith(endpoint + '/tasks')) {
        unrelatedOrWrite.push(request.method() + ':' + url.pathname);
        return route.abort();
      }
      if (url.pathname === endpoint) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result).toMatchObject({ engagementId, nativeActivePlanningOnly: true, canonicalIndex: null,
          canonicalStage: 'PORTAL_ACTIVE_PLANNING', currentPhase: 'AUDIT_PLANNING', phases: null,
          responsibleRole: null, responsibleUsers: null, blockers: null, nextActions: null, archive: null });
        expect(result.evidenceGate.command).toBe('START_FIELDWORK');
        unmet = result.evidenceGate.unmet;
        expect(result.tasks).toContainEqual(expect.objectContaining({ id: taskId, title }));
        observed = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/engagements/' + engagementId + '#engagement-workflow-section');
    const panel = page.getByRole('region', { name: 'Engagement workflow', exact: true });
    await expect(panel.getByRole('heading', { name: 'Active audit planning' })).toBeVisible();
    await expect(panel.getByRole('list', { name: 'Engagement tasks' }).getByText(title, { exact: false })).toBeVisible();
    await expect(panel.getByText('Current staffed owner: Workflow Associate', { exact: false }).first()).toBeVisible();
    await expect(panel.getByText('Accounting source: External source')).toBeVisible();
    await panel.getByText('Planned milestones', { exact: true }).click();
    await expect(panel.getByText(/Final report due \d{4}-\d{2}-\d{2}/)).toBeVisible();
    await expect(panel.getByRole('list', { name: 'Seven workflow phases' }).getByRole('listitem')).toHaveCount(7);
    await expect(panel.locator('[aria-current="step"]')).toContainText('Audit Planning');
    await expect(panel.getByRole('heading', { name: 'Start fieldwork' })).toBeVisible();
    if (unmet.length) {
      await expect(panel.getByRole('list', { name: 'Outstanding evidence' }).getByRole('listitem')).toHaveText(unmet);
    } else {
      await expect(panel.getByText(/No missing evidence is visible with your access/)).toBeVisible();
    }
    await expect(panel.getByRole('link')).toHaveCount(0);
    expect(observed).toBe(true);
    expect(unrelatedOrWrite).toEqual([]);
    const deniedCookie = env('DENIED_COOKIE');
    if (deniedCookie) {
      const deniedContext = await browser.newContext();
      try {
        const response = await deniedContext.request.get(origin + endpoint, { headers: { Cookie: deniedCookie }, maxRedirects: 0 });
        expect(response.status()).toBe(403);
      } finally { await deniedContext.close(); }
    }
  } finally { await context.close(); }
});

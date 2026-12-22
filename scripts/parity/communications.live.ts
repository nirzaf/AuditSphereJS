import { expect, test, type APIResponse } from '@playwright/test';
import { resolve, sep } from 'node:path';

const cookie = (input: string | undefined) => input?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Row = { source: string; subject: string; kind: string; recipient: string; status: string };

const overdue = process.env['RUN_OVERDUE_REGISTER_BROWSER'] === '1';
test(overdue ? 'Overdue register keeps prior notes readable without a freeze claim' :
  'Scoped communications show only supported recorded and queued metadata', async ({ browser }) => {
  const origin = process.env['COMMUNICATIONS_ORIGIN'];
  const id = process.env['COMMUNICATIONS_ENGAGEMENT_ID'];
  const manager = cookie(process.env['COMMUNICATIONS_MANAGER_COOKIE']);
  const staff = cookie(process.env['COMMUNICATIONS_STAFF_COOKIE']);
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !uuid.test(id) || !manager ||
      (process.env['COMMUNICATIONS_STAFF_COOKIE'] && (!staff || staff === manager))) throw new Error('Isolated communications fixture required.');
  const endpoint = origin + '/api/ui/engagements/' + id + '/communications';
  const app = origin + '/ui/app/engagements/' + id + '#engagement-messages';
  const build = resolve('dist/ui/browser');

  async function verify(token: string, allowed: boolean) {
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', serviceWorkers: 'block' });
    try {
      await context.addCookies([{ name: 'auditsphere_session', value: token, url: origin!, httpOnly: true, sameSite: 'Lax' }]);
      expect((await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 })).status()).toBe(200);
      await context.route('**/*', async route => {
        const address = new URL(route.request().url());
        if (address.origin !== origin || !['GET', 'HEAD'].includes(route.request().method())) return route.abort();
        if (!address.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build, route.request().isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
      });
      const page = await context.newPage();
      if (overdue) {
        const errors: string[] = [];
        // The fixture has no commercial grant or signed release packet. Check that
        // unrelated panels stay restricted while register paging remains accessible.
        const restricted = new Map(['onboarding-readiness', 'progress', 'planning', 'communications']
          .map(panel => ['/api/ui/engagements/' + id + '/' + panel, 403] as const));
        const expectedStatus = (path: string) => path === '/api/ui/engagements/' + id + '/workflow' ? 409 : restricted.get(path);
        const observed = new Set<string>();
        page.on('pageerror', error => errors.push(error.name));
        page.on('console', message => {
          if (message.type() !== 'error') return;
          const url = message.location().url;
          const status = url.startsWith(origin + '/') && expectedStatus(new URL(url).pathname);
          if (!status || !message.text().startsWith('Failed to load resource: the server responded with a status of ' + status))
            errors.push('console error');
        });
        page.on('response', response => {
          const path = new URL(response.url()).pathname;
          if (expectedStatus(path)) {
            observed.add(path);
            if (response.status() !== expectedStatus(path)) errors.push('Unexpected panel status ' + response.status());
          } else if (response.status() >= 400) errors.push(response.status() + ' ' + path);
        });
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          if (width === 390) await page.goto(app);
          else await page.reload();
          await expect(page.locator('#engagement-messages')).toBeAttached();
          await page.locator('#engagement-messages').scrollIntoViewIfNeeded();
          await page.getByText('Communication register', { exact: true }).click();
          const register = page.getByRole('region', { name: 'Internal communication register' });
          await expect(register).toContainText('This register is read-only.');
          await expect(register).not.toContainText('frozen engagement');
          await expect(register.locator('form')).toHaveCount(0);
          await register.getByRole('button', { name: 'Next notes' }).click();
          await expect(register.getByRole('button', { name: 'Previous notes' })).toBeEnabled();
          await expect(register.getByRole('button', { name: 'Next notes' })).toBeDisabled();
          await expect(register).toContainText('Old note');
          await register.getByRole('button', { name: 'Previous notes' }).click();
          await expect(register.getByRole('button', { name: 'Previous notes' })).toBeDisabled();
        }
        expect(errors).toEqual([]);
        expect(observed.size).toBe(restricted.size + 1);
        return;
      }
      let actual: APIResponse | undefined;
      await page.route(endpoint, async route => {
        if (route.request().method() !== 'GET') return route.abort();
        actual = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        return route.fulfill({ response: actual });
      });
      const reading = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'GET');
      await page.goto(app);
      const response = await reading;
      expect(response.status()).toBe(allowed ? 200 : 403);
      const table = page.getByRole('table', { name: 'Supported communication records, newest first' });
      if (!allowed) {
        await expect(table).toHaveCount(0);
        return;
      }
      const payload = await actual!.json() as { engagementId: string; supportedCount: number; entries: Row[]; unsupportedSources: string[] };
      expect(payload.engagementId).toBe(id);
      expect(payload).not.toHaveProperty('totalCount');
      expect(payload.entries).toHaveLength(200);
      expect(payload.supportedCount).toBeGreaterThanOrEqual(200);
      expect(payload.unsupportedSources).toEqual(['PBC_PROVIDER_EMAIL', 'AUDIT_DELIVERABLE_NOTIFICATION']);
      const recorded = payload.entries.find(r => r.source === 'CORRESPONDENCE' && r.status === 'RECORDED');
      const queued = payload.entries.find(r => r.source === 'COMMERCIAL' && r.status === 'QUEUED');
      if (!recorded || !queued) throw new Error('Fixture must retain a recorded and queued item in the newest 200.');
      await expect(page.getByText(/PBC provider email and audit deliverable notifications are not included/)).toBeVisible();
      await expect(table.locator('tbody tr')).toHaveCount(200);
      for (const [item, status] of [[recorded, 'Dispatch recorded, no provider receipt'], [queued, 'Queued, not sent']] as const) {
        const row = table.getByRole('row').filter({ has: page.getByRole('cell', { name: item.recipient, exact: true }) })
          .filter({ has: page.getByRole('cell', { name: item.subject || '—', exact: true }) })
          .filter({ has: page.getByRole('cell', { name: status, exact: true }) }).first();
        await expect(row.getByRole('cell', { name: item.kind, exact: true })).toBeVisible();
      }
    } finally { await context.close(); }
  }

  await verify(manager, true);
  if (staff) await verify(staff, false);
});

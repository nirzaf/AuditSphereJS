import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Partner reviews changed planning inputs before fieldwork submission', async ({ page }) => {
  const origin = process.env['PLAN_RENEWAL_ORIGIN'], id = process.env['PLAN_RENEWAL_ID'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !id) throw new Error('Local planning fixture required');
  const root = resolve('dist/ui/browser');
  const endpoint = '/api/ui/engagements/' + id + '/audit-plan';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('console', message => { if (message.type() === 'error') errors.push('console error'); });
  page.on('response', response => { if (response.status() >= 400) errors.push(String(response.status()) + ' ' + new URL(response.url()).pathname); });
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() !== 'GET' && !(request.method() === 'POST' && url.pathname === endpoint + '/renewal')) return route.abort();
    if (!url.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(root, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
    return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
  });
  expect((await page.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
  await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
  const panel = page.locator('[data-plan-renewal]');
  await expect(panel).toContainText('Accepted engagement terms');
  await expect(panel).toContainText('Materiality assessment');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(panel).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  const submit = panel.getByRole('button', { name: 'Approve revised plan' });
  await expect(submit).toBeDisabled();
  const reason = panel.getByRole('textbox');
  await reason.fill('Reviewed the accepted letter and replacement assessment.');
  await panel.getByRole('checkbox').check();
  await expect(submit).toBeEnabled();
  await reason.fill('Reviewed the amended inputs and confirmed the planned procedures remain appropriate.');
  await expect(submit).toBeDisabled();
  await panel.getByRole('checkbox').check();
  const saved = page.waitForResponse(r => r.url() === origin + endpoint + '/renewal');
  await submit.click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText('Revised plan approved. Fieldwork continues.')).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

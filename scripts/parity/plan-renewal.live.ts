import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

const amendment = process.env['PLAN_ACTION'] === 'amendment';
const period = process.env['PLAN_ACTION'] === 'period';
const initial = period || process.env['PLAN_ACTION'] === 'approval';
test(initial ? 'Partner approves the initial plan and starts fieldwork' : 'Partner reviews changed planning inputs before fieldwork submission', async ({ page }) => {
  const origin = process.env['PLAN_RENEWAL_ORIGIN'], id = process.env['PLAN_RENEWAL_ID'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !id) throw new Error('Local planning fixture required');
  const root = resolve('dist/ui/browser');
  const endpoint = '/api/ui/engagements/' + id + '/audit-plan';
  const target = endpoint + (initial ? '/approval' : '/renewal');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('console', message => { if (message.type() === 'error') errors.push('console error'); });
  page.on('response', response => { if (response.status() >= 400) errors.push(String(response.status()) + ' ' + new URL(response.url()).pathname); });
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() !== 'GET' && !(request.method() === 'POST' && url.pathname === target)) return route.abort();
    if (!url.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(root, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
    return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
  });
  expect((await page.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
  await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
  const panel = page.locator(initial ? '[data-plan-approval]' : '[data-plan-renewal]');
  if (period || amendment) await expect(panel).toContainText('Accounting basis · Accrual');
  else await expect(panel).not.toContainText('Accounting basis ·');
  if (amendment) {
    await expect(panel).toContainText('Accepted engagement terms');
    await expect(panel).toContainText('Original proposal for comparison');
    await expect(panel).toContainText('Client accepted · Email');
    await expect(panel.locator('[data-amended-terms] dd')).toHaveText(['Audit with inventory observation', 'Revised audit report',
      'Fieldwork in February', 'None recorded', 'None recorded']);
    await expect(panel).not.toContainText('Signed PDF reviewed by a Partner');
  } else if (initial) {
    await expect(panel).toContainText('Engagement service profile · ' + (period ? 'standard' : 'Not recorded'));
    if (period) {
      await expect(panel).toContainText('Accepted engagement letter');
      await expect(panel).toContainText('Signed PDF reviewed by a Partner');
      await expect(panel).toContainText('Accepted proposal · Revision 1');
      await expect(panel).toContainText('Partner authorized');
      await expect(panel).toContainText('Dispatched · Email');
      await expect(panel).toContainText('Client accepted · Signed letter');
      await expect(panel.locator('.proposal-terms dd')).toHaveText(['IFRS audit', 'Audit of Gulf Trading WLL.', 'Audit report', 'Fieldwork in February', 'Tax filings']);
      await expect(panel).toContainText('different service profiles');
      await expect(panel).toContainText('Accepted reporting-period trial balance');
      await expect(panel).toContainText('Mapping version 1');
      await expect(panel).toContainText('Pat Partner');
      await expect(panel).toContainText('Cash deposits · Existence — Pat Partner');
      await expect(page.locator('[data-risk="Cash deposits"]')).toContainText('Proposed reviewer · Pat Partner');
    } else {
      await expect(panel).toContainText('Financial statement audit · Issued letter and receipted advance');
      await expect(panel).toContainText('Proposal revision 1');
      await expect(panel).not.toContainText('Signed PDF reviewed by a Partner');
    }
    await expect(panel).toContainText('9 planning procedures reviewed');
    await expect(panel).toContainText(period ? 'PBC Reviewer' : 'Reviewer User');
    await expect(panel).toContainText(period ? 'Workflow Associate' : 'Preparer User');
    await expect(panel).toContainText(period ? 'Filing cutoff ' + process.env['PLAN_CUTOFF'] : 'Filing cutoff 2027-04-30');
  } else {
    await expect(panel).toContainText('Engagement service profile · Revised annual audit');
    await expect(panel).toContainText('Previously approved service profile · Not recorded');
    await expect(panel).not.toContainText('Previously approved period');
    await expect(panel).toContainText('Accepted engagement terms');
    await expect(panel.locator('.proposal-terms')).toHaveCount(0);
    await expect(panel).toContainText('Accepted engagement letter');
    await expect(panel).toContainText('Proposal revision 1');
    await expect(panel).not.toContainText('Signed PDF reviewed by a Partner');
    await expect(panel).toContainText('Materiality assessment');
  }
  if (period || amendment) {
    const pending = page.waitForEvent('download');
    await panel.getByRole('link', { name: 'Download accepted engagement letter' }).click();
    const file = await pending;
    const bytes = await readFile(await file.path());
    expect(bytes.length).toBeGreaterThan(0);
    await expect(panel.locator('.letter-history code')).toHaveText(createHash('sha256').update(bytes).digest('hex'));
  } else {
    await expect(panel.locator('.letter-history')).toHaveCount(0);
    await expect(panel.getByRole('link', { name: 'Download accepted engagement letter' })).toHaveCount(0);
  }
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(panel).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  const submit = panel.getByRole('button', { name: initial ? 'Approve plan and start fieldwork' : 'Approve revised plan' });
  await expect(submit).toBeDisabled();
  const reason = panel.getByRole('textbox');
  await reason.fill('Reviewed the accepted letter and replacement assessment.');
  await panel.getByRole('checkbox').check();
  await expect(submit).toBeEnabled();
  await reason.fill(initial ? 'Reviewed the mandate, team, materiality and schedule.' : 'Reviewed the amended inputs and confirmed the planned procedures remain appropriate.');
  await expect(submit).toBeDisabled();
  await panel.getByRole('checkbox').check();
  const saved = page.waitForResponse(r => r.url() === origin + target);
  await submit.click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText(initial ? 'Plan approved. Fieldwork started.' : 'Revised plan approved. Fieldwork continues.')).toBeVisible();
  await expect(panel).toHaveCount(0);
  if (period) {
    await page.reload();
    const risk = page.locator('[data-risk="Cash deposits"]');
    await expect(risk).toContainText('Reviewer in the last approved plan · Pat Partner');
    await expect(risk).toContainText('Owner: PBC Reviewer');
    await expect(risk).toContainText('WF-02-01');
  }
  expect(errors).toEqual([]);
});

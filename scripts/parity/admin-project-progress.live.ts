import { expect, test, type Browser } from '@playwright/test';
import { resolve, sep } from 'node:path';

const origin = process.env['ADMIN_PROJECT_PROGRESS_ORIGIN'] ?? '';
const path = '/api/ui/administration/project-progress';
const pagePath = '/ui/app/administration/project-progress';

async function actor(browser: Browser, key: 'ADMIN' | 'STAFF', width: number) {
  const cookie = process.env['ADMIN_PROJECT_PROGRESS_' + key + '_COOKIE'] ?? '';
  const match = /^auditsphere_session=([-\w]+)$/u.exec(cookie);
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(origin) || !match)
    throw new Error('Synthetic loopback staff session required.');
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height: 1000 } });
  await context.addCookies([{ name: 'auditsphere_session', value: match[1]!, url: origin, httpOnly: true }]);
  const build = resolve('dist/ui/browser');
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
    return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
  });
  return context;
}

test('installed administrator sees exact published task-card totals; signed-in preparer sees no tracker data', async ({ browser }, info) => {
  const admin = await actor(browser, 'ADMIN', 1440), staff = await actor(browser, 'STAFF', 390);
  try {
    const page = await admin.newPage(), workspace = page.getByRole('region', { name: 'Task-card totals' });
    const reply = page.waitForResponse(response => response.url() === origin + path && response.request().method() === 'GET');
    await page.goto(origin + pagePath);
    const response = await reply;
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-store');
    const publication = await response.json();
    const { tasks, publishedAtUtc, publicationAgeDays, freshnessWindowDays, completed, completionPercent, active, pending, blocked, isStale } = publication.snapshot;
    expect(publication.snapshot).toMatchObject({ modules: [], auditPhases: [], auditTasks: [] });
    expect(tasks.length).toBeGreaterThan(0);
    await expect(page.getByRole('heading', { name: 'Project task progress' })).toBeVisible();
    await expect(workspace).toContainText(`${completed} / ${tasks.length} (${completionPercent}%) completed · ${active} active or in review · ${pending} pending or reopened · ${blocked} blocked`);
    await expect(workspace).toContainText(`${publishedAtUtc} UTC · ${publicationAgeDays} days old · stale after ${freshnessWindowDays} days.`);
    await expect(workspace.getByRole('alert', { name:'Stale task-card snapshot' })).toHaveCount(isStale ? 1 : 0);
    await expect(page.getByText('No reviewed audit-phase mapping is published.', { exact:true })).toBeVisible();
    await expect(page.getByRole('heading', { name:'Task cards without a reviewed module mapping' })).toBeVisible();
    await expect(page.getByRole('img', { name:'Numbered accounting modules and audit phases: implementation progress not measured' })).toBeVisible();
    await expect(page.getByText(/not a percentage of working software or production readiness/u)).toBeVisible();
    const refresh = page.waitForResponse(r => r.url() === origin + path && r.request().method() === 'GET');
    await page.getByRole('button', { name:'Refresh task progress' }).click();
    expect((await (await refresh).json()).snapshot.tasks).toEqual(tasks);
    await workspace.screenshot({ path:info.outputPath('admin-project-progress-1440.png') });
    await page.setViewportSize({ width:390,height:1000 });
    await workspace.screenshot({ path:info.outputPath('admin-project-progress-390.png') });

    const withheld = await staff.newPage();
    const staffSession = withheld.waitForResponse(r=>r.url()===origin+'/api/ui/session'&&r.request().method()==='GET');
    const rejection = withheld.waitForResponse(r=>r.url()===origin+path&&r.request().method()==='GET');
    await withheld.goto(origin + pagePath);
    expect((await (await staffSession).json()).staff).toBe(true);
    const refusal = await rejection;
    expect(refusal.status()).toBe(403);
    expect(refusal.headers()['cache-control']).toBe('no-store');
    expect(await refusal.json()).toMatchObject({ code:'scope.denied' });
    await expect(withheld.getByRole('heading', { name:'Project task progress' })).toBeVisible();
    await expect(withheld.getByRole('alert').getByText('Only an authorized firm administrator can view the implementation tracker.')).toBeVisible();
    await expect(withheld.getByRole('region', { name:'Task-card totals' })).toHaveCount(0);
    await expect(withheld.getByRole('region', { name:'Task-card filters' })).toHaveCount(0);
    await expect(withheld.getByText(tasks[0].title,{exact:true})).toHaveCount(0);
  } finally {
    await Promise.all([admin.close(), staff.close()]);
  }
});

test('administrator reviews client-scoped grant holders without changing access', async ({ browser }) => {
  const admin = await actor(browser, 'ADMIN', 390);
  try {
    const page = await admin.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('response', response => { if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname); });
    page.on('request', request => { if (request.method() !== 'GET') errors.push(request.method()); });
    await page.goto(origin + '/ui/app/administration/users');
    const changed = page.locator('.user-card').filter({ hasText: 'Changed recipient' });
    const current = page.locator('.user-card').filter({ hasText: 'Current recipient' });
    await expect(changed).toContainText('Review required');
    await expect(changed.getByRole('button', { name: 'Copy invitation link' })).toHaveCount(0);
    await expect(current.getByRole('button', { name: 'Copy invitation link' })).toBeVisible();
    const scheduled = page.locator('.user-card').filter({ hasText: 'Scheduled staff' });
    await expect(scheduled).toContainText(/no access/i);
    await expect(scheduled).toContainText('Scheduled to start');
    await expect(scheduled.getByRole('button', { name: /^Revoke / })).toHaveCount(2);
    await expect(scheduled.getByRole('button', { name: /^Revoke / }).first()).toBeVisible();
    const panel = page.getByRole('region', { name: 'Client offboarding access review' });
    const client = panel.getByRole('combobox', { name: 'Client to review' });
    await expect(client.getByRole('option')).toHaveCount(4);
    const select = async (name: string) => client.selectOption(await client.getByRole('option', { name }).getAttribute('value') ?? '');
    await select('Offboarding grant fixture');
    await expect(panel.getByRole('status')).toContainText('1 user holds current client or engagement grants.');
    await expect(panel.getByRole('status')).toContainText('Unrevoked local portal memberships · 3.');
    await expect(panel).toContainText('Check Microsoft 365 access separately.');
    await expect(panel.getByRole('status')).toContainText('Local staff engagement memberships · 3.');
    await panel.getByText('Review staff memberships by engagement (1)').click();
    const staffRows = panel.locator('details').filter({ hasText: 'Review staff memberships by engagement' }).getByRole('listitem');
    await expect(staffRows).toHaveCount(1);
    await expect(staffRows).toContainText('Staff memberships 3');
    await expect(panel.getByRole('status')).toContainText('Staff with scheduled grants · 2.');
    await panel.getByText('Review staff assignments (2)').click();
    const assignments = panel.locator('details').filter({ hasText: 'Review staff assignments' }).getByRole('listitem');
    await panel.getByText('Review portal memberships by engagement (2)').click();
    const memberships = panel.getByRole('listitem').filter({ hasText: 'Portal review' });
    await expect(memberships).toHaveCount(2);
    await expect(memberships.filter({ hasText: 'Unrevoked memberships 2' })).toHaveCount(1);
    await expect(memberships.filter({ hasText: 'Unrevoked memberships 1' })).toHaveCount(1);
    await expect(assignments).toHaveCount(2);
    await expect(assignments.filter({ hasText: 'Scheduled staff' })).toContainText('Current grants 0 · Scheduled grants 2');
    await expect(assignments.filter({ hasText: 'Disabled account' })).toContainText('Current grants 2 · Scheduled grants 1');
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await select('Offboarding second fixture');
    await expect(memberships).toHaveCount(0);
    await expect(staffRows).toHaveCount(0);
    await expect(panel.getByRole('status')).toContainText('Local staff engagement memberships · 0.');
    await expect(panel.getByRole('status')).toContainText('Staff with scheduled grants · 0.');
    await expect(panel.locator('details')).toHaveCount(0);
    await expect(panel.getByRole('status')).toContainText('Unrevoked local portal memberships · 0.');
    await expect(panel.getByRole('status')).toContainText('0 users hold current client or engagement grants.');
    await select('Offboarding future only');
    await expect(panel.getByRole('status')).toContainText('0 users hold current client or engagement grants.');
    await expect(panel.getByRole('status')).toContainText('Staff with scheduled grants · 26.');
    await panel.getByText('Review staff assignments (26)').click();
    await expect(assignments).toHaveCount(25);
    await panel.getByRole('button', { name: 'Show more staff' }).click();
    await expect(assignments).toHaveCount(26);
    expect(new Set(await assignments.allTextContents()).size).toBe(26);
    await expect(panel.getByRole('button', { name: 'Show more staff' })).toHaveCount(0);
    await panel.getByText('Review staff memberships by engagement (26)').click();
    await expect(staffRows).toHaveCount(25);
    await panel.getByRole('button', { name: 'Show more staff memberships', exact: true }).click();
    await expect(staffRows).toHaveCount(26);
    expect(new Set(await staffRows.allTextContents()).size).toBe(26);
    await client.selectOption('');
    await expect(staffRows).toHaveCount(0);
    await expect(assignments).toHaveCount(0);
    await expect(panel.getByRole('status')).toBeEmpty();
    expect(errors).toEqual([]);
  } finally { await admin.close(); }
});

if (process.env['SITE_STATUS_EXPECTED']) {
  test('Selected-site capability follows the latest probe after reload', async ({ browser }) => {
    const expected = process.env['SITE_STATUS_EXPECTED']!;
    const context = await actor(browser, 'ADMIN', expected === 'VERIFIED' ? 1440 : 390);
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.name));
      page.on('response', response => {
        if (response.url().startsWith(origin + '/api/ui/') && response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname);
      });
      await page.goto(origin + '/ui/app/administration/microsoft365/tenant-connection');
      const row = page.getByRole('table', { name: 'Independent Microsoft capability verification' })
        .getByRole('row').filter({ hasText: 'Sites.Selected' });
      const diagnostic = expected === 'VERIFIED' ? 'exact-resource-and-control-denial' : 'boundary-verification-in-progress';
      await expect(row).toContainText(diagnostic);
      await expect(row.locator('audit-status span')).toHaveAttribute('data-status', expected);
      await page.reload();
      await expect(row).toContainText(diagnostic);
      await expect(row.locator('audit-status span')).toHaveAttribute('data-status', expected);
      expect(errors).toEqual([]);
    } finally { await context.close(); }
  });
}

if (process.env['ARCHIVE_CLOCK_ENGAGEMENT']) {
  test('Partner sees the signature deadline on the released audit', async ({ browser }) => {
    const signedAt = new Date(process.env['ARCHIVE_CLOCK_APPROVAL']!);
    const dueAt = new Date(Date.UTC(signedAt.getUTCFullYear(), signedAt.getUTCMonth(), signedAt.getUTCDate() + 60));
    const context = await actor(browser, 'STAFF', 390);
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.name));
      page.on('console', message => { if (message.type() === 'error') errors.push('console error'); });
      page.on('response', response => {
        if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname);
      });
      await page.goto(origin + '/ui/app/engagements/' + process.env['ARCHIVE_CLOCK_ENGAGEMENT'] + '/completion');
      const records = page.getByRole('region', { name: 'File freeze and activity trail' });
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        if (width === 1440) await page.reload();
        await expect(records.locator('[data-upload-freeze]')).toContainText('Portal uploads frozen');
        await expect(records.getByRole('button', { name: 'Release lock on PORTAL_UPLOADS_FROZEN' })).toHaveCount(0);
        await expect(records.getByRole('button', { name: 'Lock for editing' })).toHaveCount(0);
        if (process.env['ARCHIVE_CLOCK_STAGE'] === 'pending') {
          const pending = records.locator('[data-pending-assembly]');
          await expect(pending).toContainText('Final release is pending');
          await expect(pending.locator('time')).toHaveAttribute('datetime', dueAt.toISOString());
          await expect(pending.getByRole('alert')).toHaveCount(0);
          await expect(page.getByRole('heading', { name: /Early compliance lock/ })).toHaveCount(0);
          continue;
        }
        await expect(records.locator('[data-pending-assembly]')).toHaveCount(0);
        await expect(records).toContainText('Recorded freeze deadline');
        await expect(records.locator('time').first()).toHaveAttribute('datetime', signedAt.toISOString());
        await expect(records.locator('time').nth(1)).toHaveAttribute('datetime', dueAt.toISOString());
        await expect(records.locator('[data-assembly-policy-date] time')).toHaveAttribute('datetime', dueAt.toISOString());
        await expect(records.locator('[data-assembly-date-review]')).toHaveCount(0);
        await expect(records.locator('[data-freeze-overdue]')).toHaveCount(0);
        if (process.env['ARCHIVE_CLOCK_STAGE'] === 'frozen') {
          await expect(records).toContainText('Local freeze recorded at');
          await expect(records.locator('time').nth(2)).toHaveAttribute('datetime', process.env['ARCHIVE_CLOCK_LOCKED_AT']!);
          await expect(records).toContainText('The original archive is terminal');
          await expect(page.getByRole('heading', { name: /Early compliance lock/ })).toHaveCount(0);
        } else {
          await expect(records).not.toContainText('Local freeze recorded at');
          await expect(page.getByRole('heading', { name: /Early compliance lock/ })).toBeVisible();
        }
      }
      expect(errors).toEqual([]);
    } finally { await context.close(); }
  });
}

if (process.env['WORKSPACE_PAGE_TARGET']) {
  for (const width of [1440, 390]) test('Workspace engagement pages at ' + width, async ({ browser }) => {
    const context = await actor(browser, 'ADMIN', width);
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.name));
      page.on('response', response => {
        if (response.url().startsWith(origin + '/api/ui/') && response.status() >= 400)
          errors.push(response.status() + ' ' + new URL(response.url()).pathname);
      });
      await page.goto(origin + '/ui/app/administration');
      const summary = page.getByRole('region', { name: 'Client workspaces', exact: true });
      await expect(summary.locator('dt')).toHaveText(['Ready on the active site', 'Needs attention']);
      await expect(summary.locator('dd')).toHaveText([process.env['WORKSPACE_READY']!, process.env['WORKSPACE_BLOCKED']!]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await summary.getByRole('link', { name: 'Review client workspaces' }).click();
      const more = page.getByRole('button', { name: 'More engagements for Early history' });
      await more.click();
      const pages = page.getByRole('navigation', { name: 'Engagement pages' });
      await expect(pages).toContainText('Engagement page 2');
      const rows = page.getByRole('table', { name: 'Engagement repositories' }).locator('tbody tr');
      await expect(rows).toHaveCount(25);
      await rows.first().getByRole('button', { name: 'Review engagement repository' }).click();
      const review = page.getByRole('region', { name: 'Workspace provisioning review' });
      await expect(review).toContainText(process.env['WORKSPACE_PAGE_TARGET']!);
      await expect(review).toContainText('Workspace provisioning is unavailable for archived clients.');
      await review.getByRole('textbox', { name: 'Reason' }).fill('Review historical repository');
      await review.getByRole('checkbox').check();
      await expect(review.getByRole('button', { name: 'Provision reviewed workspace' })).toBeDisabled();
      await pages.getByRole('button', { name: 'Next engagement page' }).click();
      await expect(pages).toContainText('Engagement page 3');
      await expect(review).toHaveCount(0);
      await pages.getByRole('button', { name: 'Previous engagement page' }).click();
      await expect(pages).toContainText('Engagement page 2');
      await page.getByRole('button', { name: 'Back to client workspaces' }).click();
      await expect(more).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally { await context.close(); }
  });
}

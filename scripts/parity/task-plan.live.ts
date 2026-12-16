import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;

test('Create a reviewed task-only plan and recover its exact saved receipt', async ({ browser }) => {
  test.setTimeout(90_000);
  const origin = process.env['TASK_PLAN_ORIGIN'];
  const engagementId = process.env['TASK_PLAN_ENGAGEMENT_ID'];
  const templateRevisionId = process.env['TASK_PLAN_TEMPLATE_REVISION_ID'];
  const assigneeId = process.env['TASK_PLAN_ASSIGNEE_ID'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
      !engagementId || !uuid.test(engagementId) || !templateRevisionId || !uuid.test(templateRevisionId) ||
      !assigneeId || !uuid.test(assigneeId)) throw new Error('Isolated task-plan fixture is required.');
  const endpoint = origin + '/api/ui/engagements/' + engagementId + '/task-plan';
  const build = resolve('dist/ui/browser');
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', serviceWorkers: 'block' });
  try {
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    page.setDefaultTimeout(9_000);
    const attempts: string[] = [];
    page.on('request', req => {
      if (req.url().startsWith(endpoint) && req.method() === 'POST') attempts.push(req.url());
    });
    await page.goto(origin + '/ui/app/engagements/' + engagementId + '#engagement-task-plan');
    const panel = page.getByRole('region', { name: 'Operational task plan', exact: true });
    await expect(panel).toBeVisible();
    await panel.locator(`input[name="taskPlanTemplate"][value="${templateRevisionId}"]`).check();
    const previewButton = panel.getByRole('button', { name: 'Preview task plan', exact: true });
    const preview = () => page.waitForResponse(res => res.url() === endpoint + '/preview' && res.request().method() === 'POST');
    let pendingPreview = preview();
    await previewButton.click();
    const initialResponse = await pendingPreview;
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json()).value;
    expect(initial.steps).toHaveLength(1);
    expect(initial.steps[0].dependsOnStepKeys).toEqual([]);
    expect(initial.steps[0].evidenceRequirements ?? []).toEqual([]);
    expect(initial.steps[0].pbc ?? null).toBeNull();
    expect(initial.steps[0].dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const assignee = panel.getByRole('combobox', { name: 'Assigned engagement staff', exact: true });
    if (!await assignee.isVisible()) {
      await panel.locator('.plan-steps > li > details > summary').first().click();
    }
    const owners: { stepKey: string; assigneeUserId: string }[] = [];
    if (await assignee.inputValue() !== assigneeId) {
      await assignee.selectOption(assigneeId);
      owners.push({ stepKey: initial.steps[0].stepKey, assigneeUserId: assigneeId });
    }
    pendingPreview = preview();
    await previewButton.click();
    const finalResponse = await pendingPreview;
    expect(finalResponse.status()).toBe(200);
    const final = (await finalResponse.json()).value;
    expect(final).toMatchObject({ engagementId, templateRevisionId, canExecute: true });
    expect(final.previewOnly).not.toBe(true);
    expect(final.previewDigest).toMatch(digest);
    expect(final.steps[0].selectedAssigneeUserId).toBe(assigneeId);

    const execute = panel.getByRole('button', { name: 'Create operational tasks', exact: true });
    await expect(execute).toBeDisabled();
    await panel.getByRole('checkbox', { name: /^I reviewed this exact plan/ }).check();
    let written: { receiptId: string; taskIds: string[]; requestDigest: string; pbcDrafts: unknown[] } | undefined;
    let retainedKey = '';
    // Write once to the real backend; drop only the browser's acknowledgement to exercise retained recovery.
    await page.route(endpoint + '/execute', async route => {
      const body = route.request().postDataJSON();
      expect(body).toEqual({ templateRevisionId, expectedPreviewDigest: final.previewDigest,
        idempotencyKey: expect.stringMatching(uuid), owners, pbcOwners: [], evidenceSelections: [] });
      retainedKey = body.idempotencyKey;
      const saved = await route.fetch({ maxRedirects: 0 });
      expect(saved.status()).toBe(200);
      written = (await saved.json()).value;
      await route.abort();
    }, { times: 1 });
    await execute.click();
    const recover = panel.getByRole('button', { name: 'Recover saved receipt', exact: true });
    await expect(recover).toBeVisible();
    await expect.poll(() => written).toMatchObject({ requestDigest: final.previewDigest, pbcDrafts: [] });
    await expect(recover).toBeEnabled();
    expect(written?.taskIds).toHaveLength(1);
    const recovered = page.waitForResponse(res => res.url() === endpoint + '/receipts/' + retainedKey &&
      res.request().method() === 'GET');
    await recover.click();
    const retained = await recovered;
    expect(retained.status()).toBe(200);
    expect(await retained.json()).toMatchObject({ engagementId, templateRevisionId,
      receiptId: written?.receiptId, taskIds: written?.taskIds, requestDigest: final.previewDigest, pbcDrafts: [] });
    const receipt = panel.getByRole('status', { name: 'Plan receipt confirmed' });
    await expect(receipt).toContainText('1 operational task(s) created');
    await expect(receipt).toContainText(written!.receiptId);
    await expect(receipt).toContainText(written!.taskIds[0]);
    expect(attempts.filter(url => url.endsWith('/execute'))).toHaveLength(1);
    expect(attempts.some(url => url.includes('/pbc'))).toBe(false);
  } finally {
    await context.close();
  }
});

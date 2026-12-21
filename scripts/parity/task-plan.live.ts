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
    await page.setViewportSize({ width: 390, height: 844 });
    const choice = panel.locator(`input[name="taskPlanTemplate"][value="${templateRevisionId}"]`);
    await expect(choice).toHaveAccessibleName(/Browser task-only plan.*Industry · retail/);
    await choice.check();
    const previewButton = panel.getByRole('button', { name: 'Preview task plan', exact: true });
    const preview = () => page.waitForResponse(res => res.url() === endpoint + '/preview' && res.request().method() === 'POST');
    let pendingPreview = preview();
    await previewButton.click();
    const initialResponse = await pendingPreview;
    expect(initialResponse.status()).toBe(200);
    let current = (await initialResponse.json()).value;
    await expect(panel.locator('.preview dd').first()).toHaveText('retail');
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(current.steps).toHaveLength(2);
    expect(current.steps.map((step: { dependsOnStepKeys: string[] }) => step.dependsOnStepKeys)).toEqual([[], ['plan']]);
    const owners: { stepKey: string; assigneeUserId: string }[] = [];
    for (let index = 0; index < 2; index++) {
      const step = current.steps[index];
      if (index === 0) expect(step.evidenceRequirements ?? []).toEqual([]);
      else expect(step.evidenceRequirements).toEqual([expect.objectContaining({
        requirementKey: 'materiality', kind: 'CURRENT_MATERIALITY_APPROVED',
        bindingRequired: false, sourceId: null, sourceState: 'MISSING', satisfied: false,
      })]);
      expect(step.pbc ?? null).toBeNull();
      expect(step.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const details = panel.locator('.plan-steps > li > details').nth(index);
      const assignee = details.getByRole('combobox', { name: 'Assigned engagement staff', exact: true });
      if (!await assignee.isVisible()) await details.locator('summary').first().click();
      if (await assignee.inputValue() !== assigneeId) {
        await assignee.selectOption(assigneeId);
        owners.push({ stepKey: step.stepKey, assigneeUserId: assigneeId });
        const updated = preview();
        await previewButton.click();
        const result = await updated;
        expect(result.status()).toBe(200);
        current = (await result.json()).value;
      }
    }
    pendingPreview = preview();
    await previewButton.click();
    const finalResponse = await pendingPreview;
    expect(finalResponse.status()).toBe(200);
    const final = (await finalResponse.json()).value;
    expect(final).toMatchObject({ engagementId, templateRevisionId, canExecute: true });
    expect(final.previewOnly).not.toBe(true);
    expect(final.previewDigest).toMatch(digest);
    expect(final.steps.map((step: { selectedAssigneeUserId: string }) => step.selectedAssigneeUserId)).toEqual([assigneeId, assigneeId]);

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
    expect(written?.taskIds).toHaveLength(2);
    const recovered = page.waitForResponse(res => res.url() === endpoint + '/receipts/' + retainedKey &&
      res.request().method() === 'GET');
    await recover.click();
    const retained = await recovered;
    expect(retained.status()).toBe(200);
    expect(await retained.json()).toMatchObject({ engagementId, templateRevisionId,
      receiptId: written?.receiptId, taskIds: written?.taskIds, requestDigest: final.previewDigest, pbcDrafts: [] });
    const receipt = panel.getByRole('status', { name: 'Plan receipt confirmed' });
    await expect(receipt).toContainText('2 operational task(s) created');
    await expect(receipt).toContainText(written!.receiptId);
    await expect(receipt).toContainText(written!.taskIds[0]);
    expect(attempts.filter(url => url.endsWith('/execute'))).toHaveLength(1);
    expect(attempts.some(url => url.includes('/pbc'))).toBe(false);
    const [predecessor, successor] = written!.taskIds;
    const workQueueReads: string[] = [];
    page.on('request', request => { if (request.url().startsWith(origin + '/api/ui/work/tasks')) workQueueReads.push(request.url()); });
    const taskLink = receipt.getByRole('link', { name: `Open workflow task ${successor}`, exact: true });
    const taskPath = `/ui/app/engagements/${engagementId}/workflow/tasks/${successor}`;
    await expect(taskLink).toHaveAttribute('href', taskPath);
    await taskLink.click();
    await expect(page).toHaveURL(origin + taskPath);
    const taskPanel = page.getByRole('region', { name: 'Exact workflow task' });
    await expect(taskPanel.getByRole('heading', { name: 'Review the browser scope', exact: true })).toBeVisible();
    await taskPanel.getByRole('button', { name: 'Review task ordering', exact: true }).click();
    const ordering = taskPanel.getByRole('region', { name: 'Task ordering', exact: true });
    await expect(ordering).toContainText('Confirm the browser audit scope');
    await expect(ordering).toContainText('Pinned template edge · Pinned template ordering.');
    const evidenceUrl = origin + `/api/ui/engagements/${engagementId}/workflow/tasks/${successor}/evidence`;
    const checked = page.waitForResponse(res => res.url() === evidenceUrl && res.request().method() === 'GET');
    await taskPanel.getByRole('button', { name: 'Review prerequisites', exact: true }).click();
    const evidenceRead = await checked;
    expect(evidenceRead.status()).toBe(200);
    expect(await evidenceRead.json()).toMatchObject({ engagementId, taskId: successor, rules: [{
      kind: 'CURRENT_MATERIALITY_APPROVED', sourceId: null, sourceState: 'MISSING', satisfied: false,
    }] });
    const prerequisites = taskPanel.getByRole('region', { name: 'Evidence prerequisites', exact: true });
    await expect(prerequisites).toContainText('Current materiality approval');
    await expect(prerequisites).toContainText('Not satisfied');
    await expect(prerequisites).toContainText(/\bmissing\b/i);
    await expect(prerequisites).toContainText('do not grant professional clearance');
    let changeReceipt: { idempotencyKey: string; taskRevision: number } | undefined;
    let writes = 0;
    await page.route(evidenceUrl, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      writes++;
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ kind: 'CURRENT_MATERIALITY_APPROVED', sourceId: null, required: false,
        expectedRevision: 2, reason: 'Review synthetic operational withdrawal.' });
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      changeReceipt = (await response.json()).value;
      await route.abort();
    });
    await prerequisites.getByLabel('Materiality change reason').fill('Review synthetic operational withdrawal.');
    await prerequisites.getByRole('button', { name: 'Review materiality withdrawal' }).click();
    const confirm = prerequisites.getByRole('button', { name: 'Save reviewed prerequisite' });
    await expect(confirm).toBeDisabled();
    await prerequisites.getByRole('checkbox', { name: 'I reviewed this exact prerequisite change.' }).check();
    await confirm.click();
    await expect.poll(() => changeReceipt).toMatchObject({ taskRevision: 3 });
    const recoverChange = prerequisites.getByRole('button', { name: 'Read saved prerequisite change' });
    await expect(recoverChange).toBeEnabled();
    const recovery = page.waitForResponse(r => r.url() === evidenceUrl + '/receipts/' + changeReceipt!.idempotencyKey);
    await recoverChange.click();
    expect((await recovery).status()).toBe(200);
    await expect(prerequisites).toContainText('Prerequisite change confirmed.');
    await expect(prerequisites).toContainText('Withdrawn');
    await expect(ordering).toContainText('Pinned template edge · Pinned template ordering.');
    expect(writes).toBe(1);
    expect(workQueueReads).toEqual([]);

    // Verify the same displayed pin directly through the retained scoped API.
    const pinRead = await context.request.get(origin +
      `/api/ui/engagements/${engagementId}/workflow/tasks/${successor}/dependencies`);
    expect(pinRead.status()).toBe(200);
    expect(await pinRead.json()).toMatchObject({ engagementId, taskId: successor, references: [{
      predecessorTaskId: predecessor, required: true, version: 0, reason: 'Pinned template ordering.',
    }] });
  } finally {
    await context.close();
  }
});

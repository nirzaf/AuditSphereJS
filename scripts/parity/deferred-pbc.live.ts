import { type APIResponse, expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const cookie = (value: string | undefined) => value?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];

test('Explicitly defer one typed PBC task without an unsent draft or dispatch', async ({ browser }) => {
  test.setTimeout(75_000);
  const origin = process.env['DEFERRED_PBC_ORIGIN'];
  const engagementId = process.env['DEFERRED_PBC_ENGAGEMENT_ID'];
  const revision = process.env['DEFERRED_PBC_TEMPLATE_REVISION_ID'];
  const assigneeId = process.env['DEFERRED_PBC_ASSIGNEE_ID'];
  const manager = cookie(process.env['DEFERRED_PBC_MANAGER_COOKIE'] ?? process.env['DEFERRED_PBC_STAFF_COOKIE']);
  const assignee = cookie(process.env['DEFERRED_PBC_ASSIGNEE_COOKIE']);
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !uuid.test(engagementId) ||
      !revision || !uuid.test(revision) || !assigneeId || !uuid.test(assigneeId) || !manager) throw new Error('Local deferred PBC fixture required.');
  const root = resolve('dist/ui/browser');
  const engagementApi = origin + '/api/ui/engagements/' + engagementId;
  const api = engagementApi + '/task-plan';
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', serviceWorkers: 'block' });
  const checker = assignee ? await browser.newContext() : context;
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: manager, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    if (assignee) await checker.addCookies([{ name: 'auditsphere_session', value: assignee, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    const session = await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 });
    expect(session.status()).toBe(200);
    const managerActor = await session.json();
    expect(managerActor.staff).toBe(true);
    expect(managerActor.userId).not.toBe(assigneeId);
    if (assignee) {
      const staffSession = await checker.request.get(origin + '/api/ui/session', { maxRedirects: 0 });
      expect(staffSession.status()).toBe(200);
      expect(await staffSession.json()).toMatchObject({ staff: true, userId: assigneeId, firmId: managerActor.firmId });
    }
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    // Capture the actual server bytes before forwarding them unchanged. A
    // completed Angular request can be evicted from Chromium's CDP buffer.
    const replies: APIResponse[] = [];
    for (const path of ['/preview', '/execute']) await page.route(api + path, async route => {
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
      replies.push(response);
      return route.fulfill({ response });
    });
    const writes: string[] = [];
    page.on('request', req => { if (req.method() === 'POST' && req.url().startsWith(engagementApi)) writes.push(req.url()); });
    await page.goto(origin + '/ui/app/engagements/' + engagementId + '#engagement-task-plan');
    const panel = page.getByRole('region', { name: 'Operational task plan', exact: true });
    await panel.locator(`input[name="taskPlanTemplate"][value="${revision}"]`).check();
    await panel.getByRole('checkbox', { name: /^Defer PBC draft creation/ }).check();
    const preview = async () => {
      const pending = page.waitForResponse(r => r.url() === api + '/preview' && r.request().method() === 'POST');
      await panel.getByRole('button', { name: 'Preview task plan', exact: true }).click();
      const response = await pending;
      expect(response.ok()).toBe(true);
      const actual = replies.shift()!;
      expect(actual.url()).toBe(response.url());
      return { view: (await actual.json()).value, body: response.request().postDataJSON() };
    };
    const initial = await preview();
    expect(initial.body).toMatchObject({ deferPbcDrafts: true, owners: [], pbcOwners: [], evidenceSelections: [] });
    expect(initial.view.steps).toHaveLength(1);
    const stepKey = initial.view.steps[0].stepKey;
    const step = panel.locator('.plan-steps > li > details');
    const picker = step.getByRole('combobox', { name: 'Assigned engagement staff', exact: true });
    if (!await picker.isVisible()) await step.locator('summary').first().click();
    await picker.selectOption(assigneeId);
    const reviewed = await preview();
    expect(reviewed.view).toMatchObject({ engagementId, templateRevisionId: revision, nativeDeferredPbc: true,
      canExecute: true, canCreatePbcDrafts: false, alreadyInstantiated: false, previewDigest: expect.stringMatching(digest), steps: [{
        stepKey, requiredTask: true, selectedAssigneeUserId: assigneeId, dependsOnStepKeys: [],
        pbc: { state: 'OWNERS_REQUIRED', pbcRequestId: null },
      }] });
    if (!await step.getByText(/This task cannot complete before verified acceptance/).isVisible()) await step.locator('summary').first().click();
    await expect(step.getByText(/This task cannot complete before verified acceptance/)).toBeVisible();
    await expect(panel.getByRole('combobox', { name: 'Client owner', exact: true })).toHaveCount(0);
    await expect(panel.getByText(/Queue the selected requests for client delivery/)).toHaveCount(0);
    const execute = panel.getByRole('button', { name: 'Create operational tasks', exact: true });
    await expect(execute).toBeDisabled();
    await panel.getByRole('checkbox', { name: /^I reviewed this exact plan/ }).check();
    const executing = page.waitForResponse(r => r.url() === api + '/execute' && r.request().method() === 'POST');
    await execute.click();
    const result = await executing;
    expect(result.ok()).toBe(true);
    expect(result.request().postDataJSON()).toEqual({ templateRevisionId: revision, expectedPreviewDigest: reviewed.view.previewDigest,
      idempotencyKey: expect.stringMatching(uuid), deferPbcDrafts: true, owners: [{ stepKey, assigneeUserId: assigneeId }],
      pbcOwners: [], evidenceSelections: [] });
    const accepted = replies.shift()!;
    expect(accepted.url()).toBe(result.url());
    const receipt = (await accepted.json()).value;
    expect(receipt).toMatchObject({ taskCount: 1, taskIds: [expect.stringMatching(uuid)], pbcDrafts: [] });
    const taskId = receipt.taskIds[0];
    const confirmed = panel.getByRole('status', { name: 'Plan receipt confirmed' });
    await expect(confirmed).toContainText('1 operational task(s) created');
    await confirmed.getByRole('link', { name: `Open workflow task ${taskId}`, exact: true }).click();
    await expect(page.getByRole('region', { name: 'Exact workflow task' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Exact workflow task' }))
      .toContainText('A draft does not satisfy this task.');
    const taskApi = engagementApi + '/workflow/tasks/' + taskId;
    const task = await checker.request.get(taskApi + '/dependencies');
    expect(task.status()).toBe(200);
    const { taskRevision } = await task.json();
    const csrf = (await checker.cookies(origin)).find(value => value.name === 'XSRF-TOKEN')?.value;
    if (!csrf) throw new Error('Local completion check requires the real session-bound XSRF cookie.');
    const complete = await checker.request.post(taskApi + '/complete', {
      data: { expectedRevision: taskRevision }, headers: { 'X-XSRF-TOKEN': csrf }, maxRedirects: 0,
    });
    expect(complete.status()).toBe(400);
    expect(await complete.json()).toMatchObject({ code: 'gate.blocked' });
    expect(writes).toEqual([api + '/preview', api + '/preview', api + '/execute']);
    if (process.env['RUN_LINKED_PBC_BROWSER'] === '1') {
      const clientOwnerId = process.env['DEFERRED_PBC_CLIENT_OWNER_ID'];
      const reviewerId = process.env['DEFERRED_PBC_REVIEWER_ID'];
      if (!clientOwnerId || !uuid.test(clientOwnerId) || !reviewerId || !uuid.test(reviewerId) ||
          new Set([clientOwnerId, reviewerId, managerActor.userId]).size !== 3) {
        throw new Error('Local linked draft fixture needs distinct client owner, firm owner and reviewer.');
      }
      await page.goto(origin + '/ui/app/engagements/' + engagementId + '#engagement-task-plan');
      await panel.locator(`input[name="taskPlanTemplate"][value="${revision}"]`).check();
      const retained = await preview();
      expect(retained.view).toMatchObject({ nativeDeferredPbc: true, nativeDraftOnly: true, alreadyInstantiated: true,
        canCreatePbcDrafts: false, steps: [{ stepKey, existingTaskId: taskId, pbc: { state: 'OWNERS_REQUIRED', pbcRequestId: null } }] });
      const owner = step.getByRole('combobox', { name: 'Client owner', exact: true });
      if (!await owner.isVisible()) await step.locator('summary').first().click();
      await owner.selectOption(clientOwnerId);
      await step.getByRole('combobox', { name: 'Independent reviewer', exact: true }).selectOption(reviewerId);
      const draftReview = await preview();
      const pbcOwners = [{ stepKey, clientOwnerUserId: clientOwnerId, firmOwnerUserId: managerActor.userId, reviewerUserId: reviewerId }];
      expect(draftReview.body).toEqual({ templateRevisionId: revision, owners: [], pbcOwners, evidenceSelections: [] });
      expect(draftReview.view).toMatchObject({ nativeDraftOnly: true, canCreatePbcDrafts: true, previewDigest: expect.stringMatching(digest),
        steps: [{ stepKey, existingTaskId: taskId, pbc: { state: 'READY_DRAFT', clientOwnerUserId: clientOwnerId,
          firmOwnerUserId: managerActor.userId, reviewerUserId: reviewerId, pbcRequestId: null } }] });
      const usePack = process.env['RUN_REVIEWED_PACK_BROWSER'] === '1';
      const pack = { items: [{ stepKey }], queueForDelivery: false };
      let reviewedDigest = draftReview.view.previewDigest;
      if (usePack) {
        let apiResponse: APIResponse | undefined;
        await page.route(api + '/pbc-pack/preview', async route => {
          expect(route.request().postDataJSON()).toEqual({ templateRevisionId: revision, pbcOwners, pack });
          apiResponse = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          return route.fulfill({ response: apiResponse });
        }, { times: 1 });
        const reviewButton = step.getByRole('button', { name: 'Review unsent one-item pack', exact: true });
        if (!await reviewButton.isVisible()) await step.locator('summary').first().click();
        const done = page.waitForResponse(r => r.url() === api + '/pbc-pack/preview' && r.request().method() === 'POST');
        await reviewButton.click();
        expect((await done).ok()).toBe(true);
        const review = (await apiResponse!.json()).value;
        const pbc = draftReview.view.steps[0].pbc;
        expect(review).toMatchObject({ engagementId, templateRevisionId: revision, queueForDelivery: false,
          reviewDigest: expect.stringMatching(digest), items: [{ ...pbcOwners[0], templateStepId: draftReview.view.steps[0].templateStepId,
            definition: pbc.definition, periodStart: pbc.periodStart, periodEnd: pbc.periodEnd, dueDate: pbc.dueDate, recipientEmail: null }] });
        await expect(step.getByRole('region', { name: 'Reviewed unsent PBC pack', exact: true })).toContainText(review.reviewDigest);
        reviewedDigest = review.reviewDigest;
      }
      const consent = step.getByRole('checkbox', { name: usePack ? 'I reviewed this exact unsent PBC pack.' : 'I reviewed this exact unsent PBC draft.', exact: true });
      if (!await consent.isVisible()) await step.locator('summary').first().click();
      const save = step.getByRole('button', { name: 'Save linked unsent draft', exact: true });
      await expect(save).toBeDisabled();
      await consent.check();
      let draftId = '';
      await page.route(api + '/pbc-drafts', async route => {
        try {
          expect(route.request().postDataJSON()).toEqual({ templateRevisionId: revision,
            expectedPreviewDigest: reviewedDigest, pbcOwners, ...(usePack ? { pack } : {}) });
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const saved = (await response.json()).value;
          expect(saved).toMatchObject({ receiptId: receipt.receiptId, taskCount: 1, taskIds: [taskId],
            pbcDrafts: [{ stepKey, taskId, templateStepId: draftReview.view.steps[0].templateStepId, pbcRequestId: expect.stringMatching(uuid) }] });
          draftId = saved.pbcDrafts[0].pbcRequestId;
        } finally {
          await route.abort();
        }
      }, { times: 1 });
      await save.click();
      await expect(panel.getByText(/Draft save not confirmed/)).toBeVisible();
      expect(draftId).toMatch(uuid);
      const recoveredDraft = await preview();
      expect(recoveredDraft.body).toEqual({ templateRevisionId: revision, owners: [], pbcOwners, evidenceSelections: [] });
      expect(recoveredDraft.view).toMatchObject({ alreadyInstantiated: true, canCreatePbcDrafts: false,
        steps: [{ stepKey, existingTaskId: taskId, pbc: { state: 'LINKED', pbcRequestState: 'DRAFT', pbcRequestId: draftId } }] });
      if (!await step.getByText(/Linked unsent draft/).isVisible()) await step.locator('summary').first().click();
      await expect(step.getByText(/Linked unsent draft/)).toContainText(draftId);
      await expect(panel.getByText(/Queue the selected requests for client delivery/)).toHaveCount(0);
      expect(writes.filter(url => url === api + '/pbc-drafts')).toHaveLength(1);
      expect(writes.filter(url => url.includes('/pbc') && !url.endsWith('/pbc-drafts'))).toEqual(usePack ? [api + '/pbc-pack/preview'] : []);
      const after = await checker.request.get(taskApi + '/dependencies');
      expect(after.status()).toBe(200);
      const afterCompletion = await checker.request.post(taskApi + '/complete', {
        data: { expectedRevision: (await after.json()).taskRevision }, headers: { 'X-XSRF-TOKEN': csrf }, maxRedirects: 0,
      });
      expect(afterCompletion.status()).toBe(400);
      expect(await afterCompletion.json()).toMatchObject({ code: 'gate.blocked' });
    }

  } finally {
    if (checker !== context) await checker.close();
    await context.close();
  }
});

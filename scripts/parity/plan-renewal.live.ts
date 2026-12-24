import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

const amendment = process.env['PLAN_ACTION'] === 'amendment';
const period = process.env['PLAN_ACTION'] === 'period';
const initial = period || process.env['PLAN_ACTION'] === 'approval';
const edit = process.env['PLAN_ACTION'];
const editing = edit === 'scope' || edit === 'deliverables';
const profileCommand = edit === 'profile-create' || edit === 'profile-accept';
const firstSubmission = edit === 'first-submission';
const withdrawing = edit === 'report-withdrawal';
const returning = edit === 'rework' || edit === 'partner-return' || withdrawing;
const returnedDraft = withdrawing ? '2027-02-14' : edit === 'partner-return' ? '2027-02-13' : '2027-02-12';
const procedure = edit?.startsWith('procedure-');
const tailoring = edit === 'procedure-exclude' || edit === 'procedure-restore';
const reviewing = edit === 'procedure-return' || edit === 'procedure-accept';
const letterScope = edit === 'letter-blocked' || edit === 'letter-cleared';
test(letterScope ? 'Partner reviews opportunity clearance ' + edit : edit === 'stale-plan' ? 'Partner sees changed plan before report authorization' : procedure ? 'Staff workprogram ' + edit : firstSubmission ? 'Assigned Partner records completed procedures and sends fieldwork for review'
  : edit === 'currency' ? 'Partner compares engagement currency with the approved scope and trial balance'
  : edit === 'submission' ? 'Assigned Partner sends corrected fieldwork for manager review'
  : withdrawing ? 'Partner withdraws an authorized report before delivery'
  : edit === 'partner-return' ? 'Partner sends work back from Partner approval'
  : edit === 'rework' ? 'Partner returns a changed schedule for rework'
  : edit === 'profile-create' ? 'Partner prepares an audit reporting revision'
  : edit === 'profile-accept' ? 'Partner records the independent decision on the manager revision'
  : edit === 'profile-pending' ? 'Partner sees the reporting profile blocker without approval controls'
  : edit === 'profile-change' ? 'Partner compares the reporting profile against the last approved revision'
  : editing ? 'Partner amends the accepted ' + edit : initial ? 'Partner approves the initial plan and starts fieldwork' : 'Partner reviews changed planning inputs before fieldwork submission', async ({ page }) => {
  const origin = process.env['PLAN_RENEWAL_ORIGIN'], id = process.env['PLAN_RENEWAL_ID'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !id) throw new Error('Local planning fixture required');
  const root = resolve('dist/ui/browser');
  const endpoint = '/api/ui/engagements/' + id + '/audit-plan';
  const proposal = process.env['PLAN_PROPOSAL'];
  const program = '/api/ui/engagements/' + id + '/workprogram';
  const code = tailoring ? 'WF-01-09' : reviewing ? 'WF-01-02' : 'WF-01-01';
  const programTarget = edit === 'procedure-add' ? program + '/procedures/ad-hoc' : (edit === 'procedure-adopt' || edit === 'procedure-template') ? program + '/adopt' :
    program + '/procedures/' + code + (tailoring ? '/applicability' : reviewing ? '/review' : '/submit');
  const target = procedure ? programTarget : firstSubmission || edit === 'submission' ? endpoint + '/submission' : returning ? endpoint + '/rework' : profileCommand ? endpoint + '/reporting-profile' : editing ? '/api/ui/proposals/' + proposal + '/documents/' + process.env['PLAN_LETTER'] + '/amendment' : endpoint + (initial ? '/approval' : '/renewal');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('console', message => { if (message.type() === 'error') errors.push('console error'); });
  page.on('response', response => { if (response.status() >= 400) errors.push(String(response.status()) + ' ' + new URL(response.url()).pathname); });
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() !== 'GET' && !(request.method() === 'POST' && (url.pathname === target || (procedure && url.pathname === program + '/drafts')))) return route.abort();
    if (!url.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(root, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
    return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
  });
  expect((await page.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
  if (letterScope) {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      await page.goto(origin + '/ui/app/practice/proposals/' + proposal);
      await page.locator('#proposal-select-Documents').click();
      const generate = page.getByRole('button', { name: 'Generate engagement letter' });
      await expect(generate).toBeDisabled();
      await page.getByRole('checkbox', { name: /I reviewed this quotation/ }).check();
      const blocker = page.getByText(/record unconditional Partner risk clearance/);
      if (edit === 'letter-blocked') {
        await expect(blocker).toBeVisible();
        await expect(generate).toBeDisabled();
      } else {
        await expect(blocker).toHaveCount(0);
        await expect(generate).toBeEnabled();
      }
    }
    expect(errors).toEqual([]);
    return;
  }
  if (edit === 'stale-plan') {
    await page.goto(origin + '/ui/app/engagements/' + id + '/completion');
    const gate = page.getByRole('row').filter({ hasText: 'Partner plan impact review' });
    await expect(gate).toContainText(/stale/i);
    await expect(gate).toContainText(/engagement scope/i);
    await expect(gate).not.toContainText('Unreviewed service amendment');
    await expect(page.locator('[data-report-signing]')).toContainText('Partner impact review is required');
    await expect(page.locator('[data-record-opinion]')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Assemble five-part bundle (Partner)' })).toBeDisabled();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(gate).toBeVisible();
      expect(await gate.getByRole('cell').first().evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      expect(await page.locator('[data-report-signing]').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    expect(errors).toEqual([]);
    return;
  }
  if (editing) {
    await page.goto(origin + '/ui/app/practice/proposals/' + proposal);
    await page.locator('#proposal-select-Documents').click();
    const form = page.locator('audit-letter-amendment');
    await form.getByText('Amend accepted letter').click();
    const scope = form.getByLabel('Scope of work');
    const exclusions = form.getByLabel('Exclusions');
    const amendedScope = 'Audit with inventory observation';
    await expect(scope).toHaveValue(edit === 'scope' ? 'Audit of Gulf Trading WLL.' : amendedScope);
    await expect(exclusions).toHaveValue(edit === 'scope' ? 'Tax filings' : '');
    const submit = form.getByRole('button', { name: 'Create amended letter' });
    await expect(submit).toBeDisabled();
    if (edit === 'scope') {
      await scope.fill(amendedScope);
      await exclusions.fill('');
      await expect(form).toContainText('Remove this term');
    } else await form.getByLabel('Deliverables').fill('Revised audit report');
    const reason = form.getByLabel('Reason for amendment');
    await reason.fill('Revised inventory responsibilities');
    await form.getByRole('checkbox').check();
    await reason.fill('Revised inventory responsibilities and timing');
    await expect(form.getByRole('checkbox')).not.toBeChecked();
    await expect(submit).toBeDisabled();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await form.locator('details').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await form.getByRole('checkbox').check();
    await expect(submit).toBeEnabled();
    const saved = page.waitForResponse(r => r.url() === origin + target);
    await submit.click();
    const response = await saved;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON().changes).toEqual(edit === 'scope'
      ? { scope: amendedScope, exclusions: '' } : { deliverables: 'Revised audit report' });
    await expect(page.getByRole('region', { name: 'Engagement letter terms workflow' })).toContainText('State: Generated');
    await expect(form).toHaveCount(0);
    expect(errors).toEqual([]);
    return;
  }
  await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
  if (procedure) {
    await page.getByRole('button', { name: 'Open audit workprogram' }).click();
    const editor = page.getByRole('region', { name: 'Audit workprogram' });
    if (edit === 'procedure-adopt') {
      const adopt = editor.getByRole('button', { name: 'Adopt standard audit workprogram' });
      await expect(adopt).toBeDisabled();
      await expect(editor).toContainText('20 areas · 165 procedures');
      const sections = editor.locator('details').filter({ has: page.locator('li') });
      await expect(sections).toHaveCount(20);
      await expect(sections.locator('li')).toHaveCount(165);
      await sections.last().locator('summary').click();
      await expect(sections.last().getByText(/Finalize the auditor's report/)).toBeVisible();
      await editor.getByText('Catalogue digest', { exact: true }).click();
      const digest = await editor.locator('code').innerText();
      await editor.getByRole('checkbox', { name: /I reviewed this version/ }).check();
      await adopt.click();
      await editor.getByText('Adopted catalogue digest', { exact: true }).click();
      await expect(editor.locator('code')).toHaveText(digest);
      await expect(editor).toContainText('165 procedures');
    } else if (edit === 'procedure-template') {
      await page.setViewportSize({ width: 390, height: 844 });
      await editor.getByRole('button', { name: 'Apply firm template' }).click();
      const form = editor.locator('audit-firm-template');
      await form.getByLabel('Firm template version').selectOption('permits-2');
      for (const n of [1, 2]) {
        await expect(form).toContainText('Procedure ' + n + ' of 2');
        await expect(form).toContainText(n === 1 ? 'LOCAL-PERMIT' : 'LOCAL-FILING');
        await form.getByLabel('Audit area').selectOption('WF-20');
        await form.getByLabel('Due phase').selectOption('POST_SIGNING_BEFORE_RELEASE');
        await form.getByLabel('Assertion').fill('Completeness');
        await form.getByLabel(/Engagement instruction/).fill('Check local filing ' + n);
        if (n === 1) await form.getByRole('button', { name: 'Next procedure' }).click();
      }
      await form.getByRole('button', { name: 'Previous procedure' }).click();
      await expect(form.getByLabel(/Engagement instruction/)).toHaveValue('Check local filing 1');
      await form.getByRole('button', { name: 'Next procedure' }).click();
      await form.getByLabel(/Reason for adding/).fill('Local filing requirements apply.');
      const apply = form.getByRole('button', { name: 'Apply complete template' });
      await expect(apply).toBeDisabled();
      await form.getByRole('checkbox').check();
      expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const response = page.waitForResponse(r => r.url() === origin + target);
      await apply.click();
      expect((await response).status()).toBe(200);
      await expect(editor).toContainText('168 procedures');
      await expect(editor).toContainText('Applied the complete firm template.');
      await page.reload();
      await page.getByRole('button', { name: 'Open audit workprogram' }).click();
      await editor.getByRole('combobox').selectOption('ADHOC-FT-168');
      await expect(editor.getByRole('heading', { level: 3 })).toContainText('Check local filing 2');
      await expect(editor).not.toContainText('Inspect the fictional filing register.');
      await editor.getByRole('button', { name: 'Read linked firm procedure' }).click();
      await expect(editor).toContainText('Inspect the fictional filing register.');
    } else if (edit === 'procedure-add') {
      await editor.getByRole('button', { name: 'Add custom procedure' }).click();
      const form = editor.locator('audit-custom-procedure');
      await form.getByLabel('Audit area').selectOption('WF-01');
      await form.getByLabel(/Procedure code/).fill('licence-01');
      await form.getByLabel('Due phase').selectOption('PLANNING_APPROVAL');
      await form.getByLabel('Assertion').fill('Compliance');
      await form.getByLabel(/Procedure instruction/).fill('Inspect the regulatory licence');
      const add = form.getByRole('button', { name: 'Confirm addition' });
      await expect(add).toBeDisabled();
      await form.getByLabel(/Reason for adding/).fill('The new branch requires separate clearance.');
      await form.getByRole('button', { name: 'Link a published firm procedure' }).click();
      await expect(add).toBeDisabled();
      await form.getByLabel('Firm catalogue section').selectOption({ label: 'Local regulation' });
      await form.getByRole('combobox', { name: 'Published procedure', exact: true }).selectOption({ label: 'LOCAL-PERMIT' });
      await expect(form).toContainText('Compare the fictional permit reference');
      await expect(add).toBeDisabled();
      await form.getByRole('checkbox', { name: /I reviewed this published procedure/ }).check();
      const saved = page.waitForResponse(r => r.url() === origin + target);
      await add.click();
      expect((await saved).status()).toBe(200);
      await expect(editor).toContainText('166 procedures');
      await expect(editor.getByRole('heading', { level: 3 })).toContainText('ADHOC-LICENCE-01');
      await page.reload();
      await page.getByRole('button', { name: 'Open audit workprogram' }).click();
      await editor.getByRole('combobox').selectOption('ADHOC-LICENCE-01');
      await expect(editor.getByRole('heading', { level: 3 })).toContainText('Inspect the regulatory licence');
      await expect(editor.getByText('Compliance', { exact: true })).toBeVisible();
      await expect(editor).toContainText('The new branch requires separate clearance.');
      await expect(editor).toContainText('Open · Revision 0');
      await expect(editor).not.toContainText('Compare the fictional permit reference');
      await editor.getByRole('button', { name: 'Read linked firm procedure' }).click();
      await expect(editor).toContainText('Compare the fictional permit reference');
      await editor.getByRole('button', { name: 'Hide firm procedure' }).click();
      await expect(editor).not.toContainText('Compare the fictional permit reference');
    } else if (tailoring) {
      const exclude = edit === 'procedure-exclude';
      await editor.getByRole('combobox').selectOption(code);
      await expect(editor).toContainText(exclude ? 'Open · Revision 0' : 'Not applicable · Revision 1');
      if (!exclude) {
        await expect(editor).toContainText('Covered by the group strategy memorandum');
        await expect(editor.getByLabel(/Work performed/)).toHaveCount(0);
      }
      await editor.getByRole('button', { name: 'Change applicability' }).click();
      const confirm = editor.getByRole('button', { name: exclude ? 'Mark not applicable' : 'Restore procedure' });
      const reason = editor.getByLabel(/Reason for/);
      await reason.fill('Too short');
      await expect(confirm).toBeDisabled();
      const text = exclude ? 'Covered by the group strategy memorandum' : 'Separate strategy required by the revised scope';
      await reason.fill(text);
      await page.getByRole('button', { name: 'Refresh plan', exact: true }).last().click();
      await expect(editor).toContainText('You stayed on the audit plan');
      await expect(reason).toHaveValue(text);
      const saved = page.waitForResponse(r => r.url() === origin + target);
      await confirm.click();
      expect((await saved).status()).toBe(200);
      await expect(editor).toContainText(exclude ? 'Not applicable · Revision 1' : 'Open · Revision 2');
      await expect(editor).toContainText(text);
      await expect(editor.getByLabel(/Work performed/)).toHaveCount(exclude ? 0 : 1);
      const refreshed = page.waitForResponse(r => r.url() === origin + '/api/ui/engagements/' + id + '/fieldwork');
      await editor.getByRole('button', { name: 'Close and refresh plan' }).click();
      expect((await refreshed).status()).toBe(200);
      await expect(page.getByRole('button', { name: 'Open audit workprogram' })).toBeVisible();
    } else {
      await editor.getByRole('searchbox').fill(code);
      await editor.getByRole('combobox').selectOption(code);
      await expect(editor.getByRole('heading', { level: 3 })).toContainText(code);
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 850 });
        expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      const corrected = edit === 'procedure-correct' || edit === 'procedure-accept';
      const save = editor.getByRole('button', { name: reviewing ?
        (corrected ? 'Accept procedure' : 'Return with comments') : 'Submit procedure for review' });
      if (reviewing) {
        await expect(editor).toContainText(corrected ? 'WP-102-A' : 'WP-102');
        await expect(save).toBeDisabled();
        await editor.getByLabel(/Review comments/).fill(corrected ? 'Agreed to revised paper' : 'Please check source');
      } else {
        if (corrected) {
          await expect(editor).toContainText('Add the register cross-reference');
          await expect(editor.getByLabel(/Work performed/)).toHaveValue('Inspected original documentation');
        } else await expect(save).toBeDisabled();
        await editor.getByLabel(/Work performed/).fill(corrected ? 'Inspected register and documents' : 'Inspected original documentation');
        await editor.getByLabel(/Evidence references/).fill(corrected ? 'WP-101\nFile X-1, Box 3' : 'WP-101');
        await editor.getByLabel(/Conclusion/).fill('Documents agree to source');
      }
      await expect(editor).toContainText('Unsaved changes');
      if (edit === 'procedure-correct') {
        const current = page.url();
        await page.locator('[aria-label="Audit plan navigation"]').getByRole('link', { name: 'Program library', exact: true }).dispatchEvent('click');
        await expect(editor).toContainText('You stayed on the audit plan');
        expect(page.url()).toBe(current);
        await expect(editor.getByLabel(/Conclusion/)).toHaveValue('Documents agree to source');
      }
      await expect(editor).toContainText('Private draft saved · Version 1');
      if (edit === 'procedure-correct' || edit === 'procedure-return') {
        await page.reload();
        await page.getByRole('button', { name: 'Open audit workprogram' }).click();
        await editor.getByRole('combobox').selectOption(code);
        await expect(editor).toContainText('Private draft saved · Version 1');
        await expect(editor).not.toContainText('Unsaved changes');
        if (reviewing) await expect(editor.getByLabel(/Review comments/)).toHaveValue('Please check source');
        else {
          await expect(editor.getByLabel(/Work performed/)).toHaveValue('Inspected register and documents');
          await expect(editor.getByLabel(/Evidence references/)).toHaveValue('WP-101\nFile X-1, Box 3');
          await expect(editor.getByLabel(/Conclusion/)).toHaveValue('Documents agree to source');
        }
      }
      const saved = page.waitForResponse(r => r.url() === origin + target);
      await save.click();
      expect((await saved).status()).toBe(200);
      await expect(editor).toContainText('Saved revision ' + ((corrected ? 3 : 1) + (reviewing ? 1 : 0)));
      await expect(editor).toContainText(reviewing ? (corrected ? 'Reviewed · Revision 4' : 'Returned · Revision 2') :
        (corrected ? 'Submitted · Revision 3' : 'Submitted · Revision 1'));
      await expect(editor.getByRole('button', { name: 'Accept procedure' })).toHaveCount(0);
      await expect(editor).not.toContainText('Private draft saved');
      await expect(editor).not.toContainText('Unsaved changes');
    }
    expect(errors).toEqual([]);
    return;
  }
  const panel = page.locator(initial ? '[data-plan-approval]' : '[data-plan-renewal]');
  if (edit === 'currency') {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(panel).toContainText('Engagement currency · USD');
      await expect(panel).toContainText('Previously approved engagement currency · QAR');
      await expect(panel).toContainText('Trial balance currency · QAR');
      await expect(panel).toContainText('No approved reporting framework or edition is attached to this plan.');
      await expect(page.locator('[data-fieldwork-submission]')).toHaveCount(0);
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    expect(errors).toEqual([]);
    return;
  }
  if (firstSubmission || edit === 'submission') {
    const form = page.locator('[data-fieldwork-submission]');
    if (firstSubmission) {
      await expect(form).toContainText('123 procedures ready');
      await expect(form).toContainText('record workprogram submission 1');
      await expect(page.locator('[data-return-reason]')).toHaveCount(0);
    } else {
      await expect(page.locator('[data-return-reason]')).toHaveText('Check the revised draft date');
      await expect(page.getByText('The Partner renewed the plan after this return.')).toBeVisible();
      await expect(form).toContainText('Workprogram submission 2');
    }
    await expect(panel).toHaveCount(0);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(form).toBeVisible();
      expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    const submit = form.getByRole('button', { name: 'Submit for review' });
    await expect(submit).toBeDisabled();
    await form.getByRole('checkbox').check();
    const saved = page.waitForResponse(r => r.url() === origin + target);
    await submit.click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByText('Fieldwork submitted for manager review.')).toBeVisible();
    await expect(page.locator('[data-plan-rework]')).toBeVisible();
    await expect(form).toHaveCount(0);
    await expect(page.locator('[data-return-reason]')).toHaveCount(0);
    expect(errors).toEqual([]);
    return;
  }
  if (returning) {
    const rework = page.locator('[data-plan-rework]');
    await expect(rework).toContainText('Milestone schedule');
    const milestones = page.locator('dl[aria-label="Statutory milestones"]');
    await expect(milestones).toContainText(returnedDraft);
    await expect(milestones).not.toContainText('2027-02-10');
    await expect(milestones).toContainText('2027-04-30');
    await expect(panel).toHaveCount(0);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(milestones).toBeVisible();
      expect(await milestones.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await expect(rework).toBeVisible();
      expect(await rework.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    if (withdrawing) await rework.screenshot({ path: 'dist/parity-screens/report-withdrawal.png' });
    const submit = rework.getByRole('button', { name: withdrawing ? 'Withdraw the report' : 'Return for rework' });
    await expect(submit).toBeDisabled();
    const reason = rework.getByLabel('Reason for rework');
    await reason.fill('Review the dates');
    await rework.getByRole('checkbox').check();
    await expect(submit).toBeEnabled();
    await reason.fill('Check the revised draft date');
    await expect(submit).toBeDisabled();
    await rework.getByRole('checkbox').check();
    const saved = page.waitForResponse(r => r.url() === origin + target);
    await submit.click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByText(withdrawing ? 'The report is withdrawn. The engagement is back in fieldwork.' : 'Returned to fieldwork for corrections.')).toBeVisible();
    await expect(rework).toHaveCount(0);
    await expect(panel).toContainText('Draft report ' + returnedDraft);
    await expect(page.locator('[data-return-reason]')).toHaveText('Check the revised draft date');
    await expect(page.locator('[data-fieldwork-submission]')).toHaveCount(0);
    expect(errors).toEqual([]);
    return;
  }
  if (profileCommand) {
    await page.getByRole('button', { name: 'Manage audit reporting profile' }).click();
    const workspace = page.getByRole('region', { name: 'Audit reporting profile', exact: true });
    await expect(workspace).toContainText('Engagement period 2026-01-01 to 2026-12-31 · QAR');
    const create = edit === 'profile-create';
    const save = workspace.getByRole('button', { name: create ? 'Save reporting revision' : 'Record method-owner approval' });
    if (create) {
      await workspace.getByRole('button', { name: 'Prepare a replacement' }).click();
      await expect(workspace.getByLabel('Edition')).toHaveValue('2026 revised');
      await expect(workspace.getByRole('checkbox')).toBeDisabled();
      await workspace.getByLabel('Edition').fill('Unapproved draft');
    } else {
      await expect(workspace).toContainText('Revision 5');
      await expect(workspace).toContainText('Updated annual audit');
      await workspace.getByLabel('Method-owner evidence reference').fill('Synthetic review reference');
    }
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await workspace.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await expect(save).toBeDisabled();
    await workspace.getByRole('checkbox').check();
    const response = page.waitForResponse(r => r.url() === origin + target && r.request().method() === 'POST');
    await save.click();
    expect((await response).status()).toBe(200);
    await expect(page.getByText(create ? 'Reporting revision 4 saved for independent review.'
      : 'Method-owner approval recorded for revision 5. Review the updated plan.')).toBeVisible();
    await expect(workspace).toHaveCount(0);
    if (create) await expect(page.locator('[data-reporting-blocker]')).toContainText('revision 4');
    else await expect(panel).toContainText('Compared with revision 3');
    expect(errors).toEqual([]);
    return;
  }
  if (edit === 'profile-pending') {
    const notice = page.locator('[data-reporting-blocker]');
    await expect(notice).toContainText('revision 4 needs independent method-owner approval');
    await expect(panel).toHaveCount(0);
    await expect(page.locator('[data-reporting-profile]')).toHaveCount(0);
    await expect(page.getByText('Unapproved draft')).toHaveCount(0);
    expect(errors).toEqual([]);
    return;
  }
  const workprogram = panel.locator('[data-plan-workprogram]');
  await expect(workprogram).toContainText('REV23-STD-AUDIT');
  await expect(workprogram).toContainText('Catalogue version 1');
  await workprogram.locator('summary').click();
  await expect(workprogram.locator('code').first()).toBeVisible();
  await expect(workprogram.locator('code').first()).toHaveText(/^[0-9a-f]{64}$/);
  if (!period && !amendment) {
    await expect(workprogram.locator('li')).toHaveCount(2);
    await expect(workprogram).toContainText('1 linked procedure');
    await expect(workprogram).toContainText('2 linked procedures');
    await expect(workprogram).not.toContainText('Inspect the fictional filing register.');
  }
  await expect(panel).toContainText((period || amendment ? 9 : 10) + ' planning procedures reviewed');
  await expect(panel).toContainText(period || amendment ? 'PBC Reviewer' : 'Reviewer User');
  await expect(panel).toContainText(period || amendment ? 'Workflow Associate' : 'Preparer User');
  await expect(panel).toContainText(period || amendment ? 'Filing cutoff ' + process.env['PLAN_CUTOFF'] : 'Filing cutoff 2027-04-30');
  if (period || amendment) await expect(panel).toContainText('Mapping version 1');
  else await expect(panel).toContainText('Trial balance publication');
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
    if (!period) {
      await expect(panel).toContainText('Engagement currency · QAR');
      await expect(panel).toContainText('Trial balance currency · QAR');
    }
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
      await expect(panel).toContainText('Pat Partner');
      await expect(panel).toContainText('Cash deposits · Existence — Pat Partner');
      await expect(page.locator('[data-risk="Cash deposits"]')).toContainText('Proposed reviewer · Pat Partner');
    } else {
      await page.getByRole('button', { name: 'Manage audit reporting profile' }).click();
      const editor = page.getByRole('region', { name: 'Audit reporting profile', exact: true });
      await expect(editor).toContainText('Engagement period 2026-01-01 to 2026-12-31 · QAR');
      await expect(editor.getByLabel('Edition')).toHaveValue('');
      await expect(editor.getByRole('button', { name: 'Save reporting revision' })).toBeDisabled();
      await editor.getByRole('button', { name: 'Close reporting profile' }).click();
      await expect(editor).toHaveCount(0);
      await expect(panel).toContainText('Financial statement audit · Issued letter and receipted advance');
      await expect(panel).toContainText('Service on the receipted proposal · Annual statutory audit');
      await expect(panel).toContainText('Letter issued ·');
      await expect(panel).toContainText('Proposal revision 1');
      await expect(panel).not.toContainText('Signed PDF reviewed by a Partner');
    }
  } else if (edit === 'profile-change') {
    await expect(panel).toContainText('Compared with revision 3 from the last approved plan.');
    await expect(panel.locator('[data-previous-reporting]')).toHaveText([
      'Previously approved · 2026 revised', 'Previously approved · Synthetic annual audit']);
    await expect(panel).toContainText('2026 final');
    await expect(panel).toContainText('Updated annual audit');
    await expect(panel).not.toContainText('Unapproved draft');
  } else {
    await expect(panel).toContainText('The last approved plan did not include a reporting profile.');
    await expect(panel).toContainText('Engagement service profile · Revised annual audit');
    await expect(panel.locator('[data-reporting-profile] dd')).toHaveText(['Synthetic audit framework', '2026 revised',
      'Annual 2026', 'QAR', 'Accrual', 'Manager then Partner', 'Synthetic annual audit']);
    await expect(panel).toContainText('Previously approved service profile · Not recorded');
    await expect(panel).not.toContainText('Previously approved period');
    await expect(panel).toContainText('Accepted engagement terms');
    await expect(panel.locator('.proposal-terms')).toHaveCount(0);
    await expect(panel).not.toContainText('Annual statutory audit');
    await expect(panel).not.toContainText('Letter issued ·');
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

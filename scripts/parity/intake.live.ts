import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { resolve, sep } from 'node:path';
import { nextClientCode } from '../../apps/api/tests/portal-sign-in.js';

// Hold the first POST before delivery so Chromium can exercise cancellation deterministically.
// Receipt reads and the subsequent explicitly reviewed import reach the real isolated service.
async function cancelReviewedImport(page: Page, panel: Locator, endpoint: string, ledger: boolean) {
  const submit = panel.getByRole('button', { name: ledger ? 'Import reviewed GL file' : 'Import reviewed periods' });
  const check = panel.getByRole('checkbox', ledger ? { name: /reviewed this exact GL file/ } : {});
  const acknowledge = panel.getByRole('button', { name: ledger ? 'I reviewed the persisted GL source' : 'I reviewed the persisted receipts' });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint + '/import', async route => {
    await hold;
    await route.abort('aborted');
  }, { times: 1 });
  try {
    await check.check();
    const sent = page.waitForRequest(r => r.url() === endpoint + '/import' && r.method() === 'POST');
    await submit.click();
    await sent;
    await panel.getByRole('button', { name: 'Cancel import', exact: true }).click();
    await expect(panel.getByText(/Cancellation requested/)).toBeVisible();
    await expect(submit).toBeDisabled();
    await expect(acknowledge).toHaveCount(0);
  } finally {
    release();
  }
  const receipt = page.waitForResponse(r => r.url() === endpoint + '/reconcile');
  await panel.getByRole('button', { name: ledger ? 'Read persisted GL source' : 'Read persisted upload receipts' }).click();
  expect((await receipt).status()).toBe(200);
  await acknowledge.click();
  await expect(check).not.toBeChecked();
  await expect(check).toBeEnabled();
  await expect(submit).toBeDisabled();
}

// Run only from the period-intake integration fixture. Both Angular builds use the same
// isolated NestJS + PostgreSQL service. Only static Angular files are served from disk.
function browserLedgerPart(header: string, part: number) {
  const rows = [header];
  for (let j = (part - 1) * 1000 + 1; j <= part * 1000; j++) {
    const row = (line: number, amounts: string) =>
      `2027,HQ,QAR,STREAM-${j},L-${j}-${line},DOC-${j},2027-01-01,ERP,Accountant,001,${amounts},QA`;
    for (let line = 1; line <= 4; line++) rows.push(row(line, '1.000001,0,QAR,1.000001,1.000001'));
    rows.push(row(5, '0,4.000004,QAR,-4.000004,-4.000004'));
  }
  return rows.join('\n');
}

test('Compare intake and recover a reviewed import in both Angular builds', async ({ browser }, info) => {
  const scale = process.env['RUN_STAGED_GL_BROWSER'] === '1';
  test.setTimeout(scale ? 600_000 : 150_000);
  const origin = process.env['INTAKE_FIXTURE_ORIGIN'];
  const engagementId = process.env['INTAKE_FIXTURE_ID'];
  const source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !engagementId || !source) throw new Error('Local intake fixture required');
  const endpoint = `${origin}/api/ui/engagements/${engagementId}/tb-intake`;
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  const signedIn = await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 });
  expect(signedIn.status()).toBe(302);
  const pages: { page: Page; panel: Locator }[] = [];
  for (const root of [resolve(source), resolve('dist/ui/browser')]) {
    const page = await context.newPage();
    await serveBuild(page, root, origin);
    await page.goto(origin + '/ui/app/engagements/' + engagementId + '/tb-intake');
    const panel = page.getByRole('region', { name: 'Multi-period upload' });
    await expect(panel).toBeVisible({ timeout: 25_000 });
    const picker = page.locator('select[name="dataset"]');
    const memory = page.getByRole('region', { name: 'Mapping memory' });
    await picker.selectOption(process.env['INTAKE_MAPPING_TARGET']!);
    await memory.getByRole('button', { name: 'Propose mapping from history' }).click();
    await expect(memory.getByText('Proposals from approved mapping v1.')).toBeVisible();
    await expect(memory.getByRole('cell', { name: /^reused$/i })).toHaveCount(2);
    await expect(memory.getByRole('row').filter({ hasText: '001' })).toContainText('CASH');
    await picker.selectOption('');
    await expect(memory.getByRole('table')).toHaveCount(0);
    const preview = page.waitForResponse(r => r.url() === endpoint + '/preview');
    const data = ['PeriodCode,Entity,AccountCode,AccountName,Debit,Credit,Currency,MappingCode',
      '2027,HQ,001,Cash,4.000001,0,QAR,=2+2', '2027,HQ,002,Capital,0,4.000001,QAR,'].join('\n');
    await panel.getByLabel('Trial balance file').setInputFiles({ name: 'Export.csv', mimeType: 'text/csv', buffer: Buffer.from(data) });
    expect((await preview).status()).toBe(200);
    await expect(panel.getByRole('cell', { name: 'Not imported' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Import reviewed periods' })).toBeDisabled();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    pages.push({ page, panel });
  }
  for (const width of [390, 1440]) {
    const images = [];
    for (const [index, { page, panel }] of pages.entries()) {
      await page.setViewportSize({ width, height: 2300 });
      await panel.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const png = await panel.screenshot({ animations: 'disabled', path: info.outputPath(`${index ? 'target' : 'reference'}-${width}.png`) });
      images.push(png);
    }
    expect(images[1].equals(images[0])).toBe(true);
  }
  const [reference, target] = pages;
  await cancelReviewedImport(target.page, target.panel, endpoint, false);
  const imported = target.page.waitForResponse(r => r.url() === endpoint + '/import');
  await target.panel.getByRole('checkbox').check();
  await target.panel.getByRole('button', { name: 'Import reviewed periods' }).click();
  expect((await imported).status()).toBe(200);
  await expect(target.panel.getByText(/Every period has a persisted source receipt/)).toBeVisible();
  await reference.panel.getByRole('button', { name: 'Refresh period receipts' }).click();
  await expect(reference.panel.getByText(/Every period has a persisted source receipt/)).toBeVisible();
  await expect(reference.panel.getByRole('table')).toHaveText(await target.panel.getByRole('table').innerText(), { useInnerText: true });
  const id = await target.panel.getByRole('table').locator('tbody td').last().locator('code').first().innerText();
  // Identical split bytes in two new periods cause a real duplicate refusal after the first seal.
  const repeated = ['PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode',
    ...['2021', '2022'].flatMap(year => [year + ',HQ,101,Cash,19.000001,QAR,', year + ',HQ,102,Capital,-19.000001,QAR,'])];
  await target.panel.getByLabel('Trial balance file').setInputFiles({
    name: 'Repeated.csv', mimeType: 'text/csv', buffer: Buffer.from(repeated.join('\n')),
  });
  await expect(target.panel.getByRole('cell', { name: 'Not imported' })).toHaveCount(2);
  const refused = target.page.waitForResponse(r => r.url() === endpoint + '/import');
  await target.panel.getByRole('checkbox').check();
  const submit = target.panel.getByRole('button', { name: 'Import reviewed periods' });
  await submit.click();
  const response = await refused;
  expect(response.status()).toBe(400);
  expect((await response.json()).code).toBe('import.duplicate');
  await expect(target.panel.getByRole('alert')).toContainText('unconfirmed');
  await expect(target.panel.getByRole('table')).toHaveCount(0);
  await target.panel.getByRole('button', { name: 'Read persisted upload receipts' }).click();
  await expect(target.panel.getByRole('row').filter({ hasText: '2021' })).toContainText(/sealed/i);
  await expect(target.panel.getByRole('row').filter({ hasText: '2022' })).toContainText('Not imported');
  await expect(target.panel.getByRole('checkbox')).toBeDisabled();
  await target.panel.getByRole('button', { name: 'I reviewed the persisted receipts' }).click();
  await expect(target.panel.getByRole('checkbox')).toBeEnabled();
  await expect(submit).toBeDisabled();
  for (const { page } of pages) {
    // The reference page was opened before the import. Reload to read the updated dataset list.
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    const picker = page.getByRole('combobox', { name: 'Dataset', exact: true });
    await picker.selectOption(id);
    const panel = page.getByRole('region', { name: 'Imported source records' });
    await expect(panel.getByText('Cash', { exact: true })).toBeVisible();
    await panel.getByLabel('Account code prefix').fill('001');
    const download = panel.getByRole('button', { name: /export.*csv/i });
    await expect(download).toBeDisabled();
    await panel.getByRole('button', { name: 'Apply source filter' }).click();
    await expect(panel.getByText('Capital', { exact: true })).toHaveCount(0);
    await expect(download).toBeEnabled();
    const result = page.waitForEvent('download');
    await download.click();
    const file = await result;
    expect(file.suggestedFilename()).toBe(`auditsphere-tb-${id}-r1.csv`);
    const csv = await readFile(await file.path(), 'utf8');
    expect(csv).toContain('"001","Cash",4.000001,4.000001,0,');
    expect(csv).toContain('"002","Capital",-4.000001,0,4.000001,');
    expect(csv).toContain(`"'=2+2"`);
    await file.delete();
  }
  for (const { page } of pages) {
    const retained = process.env['INTAKE_ACCEPTED_TB'];
    expect(retained).toMatch(/^[0-9a-f-]{36}$/i);
    await expect(page.getByRole('combobox', { name: 'Dataset', exact: true })
      .locator(`option[value="${retained}"]`)).toContainText('2025');
    await page.goto(`${origin}/ui/app/accounting/sources/${retained}/acceptance`);
    const receipt = page.getByRole('region', { name: 'Retained acceptance decision' });
    await expect(receipt).toContainText('Reviewer workpaper 410', { timeout: 20000 });
    await expect(receipt).toContainText('This is the currently selected source.');
    await expect(page.getByLabel('Acceptance evidence reference')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  for (const width of [390, 1440]) {
    const evidence = [];
    for (const [index, { page }] of pages.entries()) {
      await page.setViewportSize({ width, height: 1800 });
      const receipt = page.getByRole('region', { name: 'Retained acceptance decision' });
      await receipt.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      evidence.push(await receipt.screenshot({ animations: 'disabled',
        path: info.outputPath(`receipt-${index ? 'target' : 'reference'}-${width}.png`) }));
    }
    expect(evidence[1].equals(evidence[0])).toBe(true);
  }
  const ledger = origin + '/ui/app/engagements/' + engagementId + '/general-ledger';
  const api = origin + '/api/ui/engagements/' + engagementId + '/general-ledger';
  const data = [
    'PeriodCode,Entity,Currency,JournalId,LineId,DocumentNumber,PostingDate,SourceSystem,SourceUser,AccountCode,Debit,Credit,OriginalCurrency,OriginalAmount,FunctionalAmount,Branch',
    '2027,HQ,QAR,GL-2027,10,D-2027,2027-01-01,ERP,Accountant,001,4.000001,0,QAR,4.000001,4.000001,QA',
    '2027,HQ,QAR,GL-2027,20,D-2027,2027-01-01,ERP,Accountant,001,0,4.000001,QAR,-4.000001,-4.000001,QA',
  ].join('\n');
  for (const { page } of pages) {
    await page.goto(ledger + '/upload');
    const input = page.getByLabel('General ledger CSV file');
    await expect(input).toBeEnabled();
    const response = page.waitForResponse(r => r.url() === api + '/preview');
    await input.setInputFiles({ name: 'Journal.csv', mimeType: 'text/csv', buffer: Buffer.from(data) });
    expect((await response).status()).toBe(200);
    await expect(page.getByRole('region', { name: 'Exact source preview and receipt' })).toContainText('Not imported');
    await expect(page.getByRole('button', { name: 'Import reviewed GL file' })).toBeDisabled();
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  const compareLedger = compareRegions(pages, info);
  await compareLedger('Exact source preview and receipt', 'gl-preview');
  await cancelReviewedImport(target.page, target.page.locator('body'), api, true);
  let retainedId = '';
  for (const { page } of [target, reference]) {
    const submitted = page.waitForResponse(r => r.url() === api + '/import');
    await page.getByRole('checkbox', { name: /reviewed this exact GL file/ }).check();
    await page.getByRole('button', { name: 'Import reviewed GL file' }).click();
    const response = await submitted;
    expect(response.status()).toBe(200);
    await expect(page.getByText(/The exact GL source is sealed and retained/)).toBeVisible();
    const sealed = page.getByRole('region', { name: 'Exact source preview and receipt' })
      .locator('dd').filter({ hasText: / · SEALED$/ });
    await expect(sealed).toHaveText(/^[0-9a-f-]{36} · SEALED$/i);
    const batchId = (await sealed.innerText()).split(' · ')[0]!;
    if (retainedId) expect(batchId).toBe(retainedId);
    retainedId = batchId;
    await page.goto(ledger);
    await page.getByRole('button', { name: 'Inspect ledger ' + retainedId }).click();
    await expect(page.getByText('GL-2027 / 20')).toBeVisible();
    await page.getByLabel('Stable journal ID').fill('GL-2027');
    await page.getByRole('button', { name: 'Apply ledger filters' }).click();
    await page.getByRole('button', { name: 'Inspect journal GL-2027 from line 10' }).click();
    const detail = page.getByRole('region', { name: 'Journal detail', exact: true });
    await expect(detail).toContainText('D-2027');
    await expect(detail).toContainText('All 2 lines in this journal');
    await expect(detail).toContainText('Debit 4.000001');
  }
  await compareLedger('Journal detail', 'gl-journal');
  const acceptedBatch = process.env['INTAKE_ACCEPTED_GL'];
  expect(acceptedBatch).toMatch(/^[0-9a-f-]{36}$/i);
  for (const { page } of pages) {
    await page.goto(`${origin}/ui/app/accounting/gl-sources/${acceptedBatch}/acceptance`);
    const receipt = page.getByRole('region', { name: 'Retained acceptance decision' });
    await expect(receipt).toContainText('Independent GL workpaper 420');
    await expect(receipt).toContainText('This is the currently selected source.');
    await expect(page.getByLabel('Acceptance evidence reference')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Retained acceptance decision', 'gl-decision');
  {
    const page = target.page;
    await page.goto(ledger + '/upload');
    await page.getByText('Multi-part GL upload', { exact: true }).click();
    const parts = scale ? 50 : 2;
    const started = performance.now();
    let bytes = 0;
    await page.getByLabel('Total parts').fill(String(parts));
    await page.getByLabel('Total journals').fill(scale ? '50000' : '2');
    await page.getByLabel('Total posting lines').fill(scale ? '250000' : '4');
    await page.getByRole('button', { name: 'Start multi-part upload' }).click();
    const panel = page.locator('audit-gl-stream');
    const key = await panel.locator('code').first().innerText();
    for (let index = 1; index <= parts; index++) {
      // Earlier single-file and TB cases share this listener. Start each 20-upload window fresh.
      if (scale && (index - 1) % 10 === 0) await delay(60500);
      const buffer = Buffer.from(scale ? browserLedgerPart(data.split('\n')[0]!, index)
        : data.replaceAll('GL-2027,', 'STREAM-' + index + ',P' + index + '-'));
      bytes += buffer.length;
      await panel.getByLabel('CSV part ' + index).setInputFiles({
        name: 'part.csv', mimeType: 'text/csv', buffer,
      });
      await panel.getByRole('button', { name: 'Confirm and save part ' + index }).click();
      await expect(panel).toContainText(index + ' of ' + parts + ' parts saved');
      if (index === parts / 2) {
        await page.reload();
        await page.getByText('Multi-part GL upload', { exact: true }).click();
        await panel.getByLabel('Saved upload ID').fill(key);
        await panel.getByRole('button', { name: 'Resume upload' }).click();
      }
    }
    await panel.getByRole('button', { name: 'Review complete ledger' }).click();
    const amount = scale ? '200000.200000' : '8.000002';
    await expect(panel).toContainText('debit ' + amount + ' / credit ' + amount, { timeout: 32000 });
    const publish = panel.getByRole('button', { name: 'Confirm and publish reviewed ledger' });
    let sealed = '';
    await page.route(api + '/stage/' + key + '/publish', async route => {
      const response = await route.fetch();
      sealed = (await response.json()).value.importBatchId;
      await route.abort();
    }, { times: 1 });
    await publish.click();
    await expect(panel.getByRole('alert')).toContainText('Check saved progress', { timeout: 32000 });
    expect(sealed).toMatch(/^[0-9a-f-]{36}$/i);
    await publish.click();
    await expect(panel).toContainText('Sealed batch ' + sealed);
    if (scale) console.log('AC-48 browser GL', JSON.stringify({ parts, bytes, elapsedMs: Math.round(performance.now() - started) }));
  }
  const complete = process.env['INTAKE_COMPLETE_GL'];
  expect(complete).toMatch(/^[0-9a-f-]{36}$/i);
  for (const { page } of pages) {
    await page.goto(`${origin}/ui/app/accounting/gl-sources/${complete}/completeness`);
    await page.getByRole('button', { name: /Inspect completeness bridge/ }).click();
    const review = page.getByRole('region', { name: 'Independent completeness review' });
    await expect(review).toContainText('APPROVED');
    await expect(review).toContainText('Workpaper GL-510');
    await expect(review).toContainText('10.000001');
    await expect(review).toContainText('0.000000');
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Independent completeness review', 'gl-proof');
  const mapping = process.env['INTAKE_MAPPING_ID'];
  expect(mapping).toMatch(/^[0-9a-f-]{36}$/i);
  for (const { page } of pages) {
    await page.goto(`${origin}/ui/app/accounting/mappings/${mapping}/approval`);
    const panel = page.getByRole('region', { name: 'Exact version and applicability' });
    await expect(panel).toContainText('2 source accounts · 2 complete allocations');
    await expect(panel).toContainText('This version already has its retained approval.');
    await expect(panel).toContainText('tax-v1');
    await expect(panel).not.toContainText('Not yet approved');
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Exact version and applicability', 'mapping-approval');
  for (const { page } of pages) {
    await page.goto(`${origin}/ui/app/accounting/mappings`);
    await expect(page.getByText('2 mapping versions shown · 2 chart-bound')).toBeVisible();
    await page.getByRole('row').filter({ hasText: 'v2 · gen' }).getByRole('link', { name: 'Open mapping' }).click();
    await expect(page.getByRole('region', { name: 'Mapping lineage' }).getByRole('link', { name: 'v1' }))
      .toHaveAttribute('href', new RegExp('/accounting/mappings/' + mapping + '$'));
    await expect(page.getByRole('region', { name: 'Current and prior allocation comparison' })).toContainText('CAP (30.00%); CASH (70.00%)');
    await expect(page.getByRole('region', { name: 'Report impact' })).toContainText('EQUITY');
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Current and prior allocation comparison', 'mapping-comparison');
  await compareLedger('Report impact', 'mapping-impact');
  for (const { page } of pages) {
    await page.goto(`${origin}/ui/app/accounting/mappings/${mapping}/edit`);
    const edit = page.getByRole('button', { name: 'Edit 001' });
    await expect(edit).toBeEnabled();
    await edit.press('F2');
    await expect(page.getByLabel('Destination 1', { exact: true })).toHaveValue('CASH');
    await page.getByLabel('Fraction 1').fill('0.6');
    await page.getByLabel('Rationale 1').fill('Retained share');
    await page.getByRole('button', { name: 'Add destination split' }).click();
    await page.getByLabel('Destination 2', { exact: true }).selectOption('CAP');
    await page.getByLabel('Fraction 2').fill('0.4');
    await page.getByLabel('Rationale 2').fill('Review allocation');
    await page.getByRole('button', { name: 'Stage account change' }).click();
    await expect(page.getByRole('button', { name: 'Review complete mapping batch' })).toBeEnabled();
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Source accounts', 'mapping-editor');
  const editor = target.page;
  await editor.getByRole('button', { name: 'Review complete mapping batch' }).click();
  const after = editor.getByRole('region', { name: 'Exact before and after allocations' });
  await expect(after).toContainText('0.600000');
  await expect(after).toContainText('0.400000');
  const save = editor.getByRole('button', { name: 'Create reviewed mapping version' });
  await expect(save).toBeDisabled();
  await editor.getByRole('checkbox', { name: /reviewed these exact account changes/ }).check();
  let created = '';
  await editor.route(`${origin}/api/ui/accounting/mappings/${mapping}/draft`, async route => {
    const result = await route.fetch();
    expect(result.status()).toBe(200);
    created = (await result.json()).value.mappingId;
    await route.abort('connectionfailed');
  }, { times: 1 });
  await save.click();
  const recover = editor.getByRole('button', { name: 'Read creation receipt' });
  await expect(recover).toBeVisible();
  expect(created).toBeTruthy();
  await editor.reload();
  await recover.click();
  const retained = editor.getByRole('region', { name: 'Retained mapping creation' });
  await expect(retained).toContainText(created);
  await expect(retained).toContainText('Version 3');
  await editor.getByRole('button', { name: 'I reviewed the retained creation' }).click();
  const client = process.env['INTAKE_CLIENT'];
  expect(client).toMatch(/^[0-9a-f-]{36}$/i);
  const layoutPath = `/accounting/clients/${client}/statement-layouts`;
  for (const { page } of pages) {
    await page.goto(origin + '/ui/app' + layoutPath);
    await page.getByRole('button', { name: /Annual accounts · v2 · VALIDATED/ }).click();
    const selected = page.getByRole('region', { name: 'Selected statement layout' });
    await expect(selected).toContainText('Explicit predecessor');
    await expect(selected).toContainText('VALIDATED · 2 lines');
    await expect(page.getByRole('button', { name: 'Publish independently' })).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Selected statement layout', 'layout-selected');
  for (const { page } of pages) {
    const form = page.getByRole('region', { name: 'Typed statement layout editor' });
    await expect(form.getByLabel('Framework', { exact: true })).toBeDisabled();
    await form.getByLabel('Label', { exact: true }).first().fill('Current cash assets');
    await expect(form.getByRole('button', { name: 'Save reviewed draft' })).toBeDisabled();
    await form.getByRole('checkbox', { name: /I reviewed these exact/ }).check();
  }
  await compareLedger('Typed statement layout editor', 'layout-edit');
  let layoutRequest = '';
  const saveUrl = origin + '/api/ui' + layoutPath + '/drafts';
  await editor.route(saveUrl, async route => {
    const result = await route.fetch();
    expect(result.status()).toBe(200);
    layoutRequest = (await result.json()).value.requestId;
    await route.abort();
  }, { times: 1 });
  await Promise.all([
    editor.waitForEvent('requestfailed', request => request.url() === saveUrl && request.method() === 'POST'),
    editor.getByRole('button', { name: 'Save reviewed draft' }).click(),
  ]);
  const checkReceipt = editor.getByRole('button', { name: 'Check retained receipt' });
  await expect(checkReceipt).toBeVisible();
  expect(layoutRequest).toBeTruthy();
  await editor.reload();
  await checkReceipt.click();
  await expect(editor.getByRole('region', { name: 'Retained statement layout result' })).toContainText(layoutRequest);
  await editor.getByRole('button', { name: 'Acknowledge exact retained result' }).click();
  await expect(editor.getByLabel('Label', { exact: true }).first()).toHaveValue('Current cash assets');
  const datasetId = process.env['INTAKE_ACCEPTED_TB'];
  for (const { page } of pages) {
    await page.goto(`${origin}/ui/app/accounting/sources/${datasetId}/journal-draft`);
    const sourceContext = page.getByRole('region', { name: 'Journal creation source context' });
    await expect(sourceContext).toContainText('2025-01-01 to 2025-12-31');
    const form = page.getByRole('region', { name: 'New journal editor' });
    await form.getByLabel('Journal number').fill('AJ-LIVE');
    await form.getByLabel('New journal rationale').fill('Cash reclassification');
    await form.getByLabel('New journal evidence reference').fill('AJ-201');
    await form.getByLabel('New account 1').fill('001');
    await form.getByLabel('New account 2').fill('002');
    await form.getByLabel('New debit 1').fill('5.000001');
    await form.getByLabel('New credit 2').fill('5.000000');
    const preview = form.getByRole('button', { name: 'Preview new journal' });
    await preview.click();
    const panel = page.getByRole('region', { name: 'New journal creation review' });
    await expect(panel).toContainText('Unbalanced journal cannot be posted.');
    await form.getByLabel('New credit 2').fill('5.000001');
    await preview.click();
    await expect(panel).toContainText('debit 5.000001 · credit 5.000001 QAR');
    await expect(panel.getByRole('button', { name: 'Create reviewed journal draft' })).toBeDisabled();
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('New journal creation review', 'journal-preview');
  await editor.getByRole('checkbox', { name: /I reviewed the exact source/ }).check();
  let createdJournal = '';
  await editor.route(`${origin}/api/ui/datasets/${datasetId}/journal-drafts`, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    createdJournal = (await response.json()).value.journalId;
    await route.abort();
  }, { times: 1 });
  await editor.getByRole('button', { name: 'Create reviewed journal draft' }).click();
  const reconcile = editor.getByRole('button', { name: 'Check persisted creation receipt' });
  await expect(reconcile).toBeEnabled();
  expect(createdJournal).toBeTruthy();
  await editor.reload();
  await reconcile.click();
  const savedJournal = editor.getByRole('region', { name: 'Retained journal creation' });
  await expect(savedJournal).toContainText('AJ-201');
  await editor.getByRole('button', { name: 'Acknowledge retained creation receipt' }).click();
  await expect(savedJournal.getByRole('link', { name: 'Open created journal draft' })).toHaveAttribute('href',
    new RegExp('/accounting/journals/' + createdJournal + '$'));
  await savedJournal.getByRole('link', { name: 'Open created journal draft' }).click();
  await reference.page.goto(origin + '/ui/app/accounting/journals');
  await reference.page.getByRole('row').filter({ hasText: 'AJ-LIVE' }).getByRole('link', { name: 'Open journal' }).click();
  for (const { page } of pages) {
    await expect(page.getByRole('region', { name: 'Exact journal context' })).toContainText('AJ-LIVE');
    await expect(page.getByRole('region', { name: 'Current journal lines' })).toContainText('5.000001');
    await page.getByRole('button', { name: /Inspect retained revision/ }).click();
    const evidence = page.getByRole('region', { name: 'Retained journal revision evidence' });
    await expect(evidence).toContainText('Before creation');
    await expect(evidence).toContainText('Cash reclassification · AJ-201');
    await expect(evidence).toContainText('5.000001');
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Retained journal revision evidence', 'journal-history');
  for (const { page } of pages) {
    await page.getByLabel('Journal action', { exact: true }).selectOption('SUBMIT');
    await page.getByRole('button', { name: 'Preview exact journal action' }).click();
    const panel = page.getByRole('region', { name: 'Journal action review' });
    await expect(panel).toContainText('SUBMIT');
    await expect(panel).toContainText('5.000001');
    await expect(panel.getByRole('button', { name: 'Confirm reviewed journal action' })).toBeDisabled();
    await page.mouse.move(0, 0);
  }
  await compareLedger('Journal action review', 'journal-submit');
  const actionPanel = editor.getByRole('region', { name: 'Journal action review' });
  await actionPanel.getByRole('checkbox').check();
  await actionPanel.getByRole('button', { name: 'Confirm reviewed journal action' }).click();
  await expect(editor.getByRole('region', { name: 'Exact journal context' })).toContainText(/submitted/i);
  await reference.page.reload();
  for (const { page } of pages) {
    await expect(page.getByRole('region', { name: 'Journal revision timeline' })).toContainText('SUBMIT');
    await expect(page.getByRole('region', { name: 'Journal action editor' })).toHaveCount(0);
  }
  for (const { page } of pages) {
    await page.goto(origin + '/ui/app/accounting/journals');
    await page.getByRole('row').filter({ has: page.getByText('AJ-001', { exact: true }) }).getByRole('link', { name: 'Open journal' }).click();
    await page.getByRole('link', { name: 'Open linked reversal draft' }).click();
    await expect(page.getByRole('region', { name: 'Exact journal context' })).toContainText('AJ-001-R');
    await page.getByRole('article').filter({ hasText: 'REVERSE' }).getByRole('button', { name: /Inspect retained revision/ }).click();
    const snapshot = page.getByRole('region', { name: 'Retained journal revision evidence' });
    await expect(snapshot).toContainText('Posted revision 2');
    await expect(snapshot).toContainText('Draft revision 1');
    await expect(snapshot).toContainText('10.000002');
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Retained journal revision evidence', 'journal-reversal');
  await context.close();
});

// As in progress.live.ts, keep the natural capture and align only the fractional
// page origin. Additional panels above the region can shift rasterization.
async function alignedCapture(page: Page, region: Locator, path: string) {
  await region.screenshot({ animations: 'disabled', path: path.replace(/\.png$/, '-natural.png') });
  // Use document coordinates because scrolling can move by a whole pixel at the page boundary.
  const bounds = () => region.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y: y + window.scrollY, width, height };
  });
  const before = await bounds();
  const offset = Math.round(before.y) - before.y;
  // Give the region its own paint layer so rounded edges rasterize at the same tile origin.
  const previous = await region.evaluate(element => {
    const style = (element as HTMLElement).style;
    const value = style.willChange;
    style.willChange = 'transform';
    return value;
  });
  const alignment = offset ? await page.addStyleTag({ content: `body { position: relative; top: ${offset}px; }` }) : null;
  try {
    // Wait for the new compositing layer to paint before capturing its border and shadow.
    await region.evaluate(element => {
      element.scrollIntoView({ block: 'center', behavior: 'instant' });
      return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    expect(await bounds()).toEqual({ ...before, y: Math.round(before.y) });
    return await region.screenshot({ animations: 'disabled', path });
  } finally {
    await alignment?.evaluate(tag => { tag.parentNode?.removeChild(tag); });
    await region.evaluate((element, value) => { (element as HTMLElement).style.willChange = value; }, previous);
  }
}

function compareRegions(pages: { page: Page }[], info: TestInfo) {
  return async (name: string, kind: string, sectionHeading = false) => {
    for (const width of [390, 1440]) {
      const images = [];
      for (const [index, { page }] of pages.entries()) {
        await page.setViewportSize({ width, height: 2300 });
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const region = sectionHeading
          ? page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) })
          : page.getByRole('region', { name, exact: true });
        await region.evaluate(async element => {
          element.scrollIntoView({ block: 'center', behavior: 'instant' });
          // Allow the scrolled tiles to paint at the final viewport before clipping the exact region.
          await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        });
        const path = info.outputPath(`${kind}-${index ? 'target' : 'reference'}-${width}.png`);
        images.push((kind.startsWith('journal-') || kind === 'identified-risk') ? await alignedCapture(page, region, path)
          : await region.screenshot({ animations: 'disabled', path }));
      }
      expect(images[1].equals(images[0])).toBe(true);
    }
  };
}

async function serveBuild(page: Page, root: string, origin: string) {
  await page.route('**/ui/**', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
    if (!file.startsWith(root + sep)) return route.abort();
    return route.fulfill({ path: file });
  });
}

test('Compare exact adjustment plan selection, recovery and finalization', async ({ browser }, info) => {
  test.setTimeout(90000);
  const origin = process.env['PLAN_FIXTURE_ORIGIN'];
  const datasetId = process.env['INTAKE_ACCEPTED_TB'];
  const source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !datasetId || !source) throw new Error('Local plan fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
  const pages: { page: Page }[] = [];
  for (const root of [resolve(source), resolve('dist/ui/browser')]) {
    const page = await context.newPage();
    await serveBuild(page, root, origin);
    pages.push({ page });
  }
  const [reference, target] = pages;
  const editor = target.page;
  const compareLedger = compareRegions(pages, info);
  const planPreview = (page: Page) => page.getByRole('region', { name: 'Exact plan command preview' });
  const prepare = async (page: Page, reason: string) => {
    await page.getByLabel('Plan command rationale').fill(reason);
    await page.getByLabel('Plan command evidence reference').fill('PL-201');
    await page.getByRole('button', { name: 'Preview plan command' }).click();
    await expect(planPreview(page)).toContainText(reason);
    await page.mouse.move(0, 0);
  };
  for (const { page } of pages) {
    await page.goto(origin + '/ui/app/accounting/sources/' + datasetId + '/adjustment-plan');
    await page.getByLabel('Include AJ-001 revision 2').check();
    await page.getByLabel('Include AJ-001-R revision 1').check();
    await prepare(page, 'Review original and reversal');
    await expect(planPreview(page)).toContainText('NOT_REFLECTED');
    await expect(planPreview(page).getByRole('button')).toBeDisabled();
  }
  await compareLedger('Exact plan command preview', 'plan-selection');
  await planPreview(editor).getByRole('checkbox').check();
  await editor.route(origin + '/api/ui/datasets/' + datasetId + '/adjustment-plans', async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.abort();
  }, { times: 1 });
  await editor.getByRole('button', { name: 'Create reviewed plan' }).click();
  await expect(editor.getByRole('button', { name: 'Check persisted plan receipt' })).toBeEnabled();
  await editor.reload();
  await editor.getByRole('button', { name: 'Check persisted plan receipt' }).click();
  await editor.getByRole('button', { name: 'Acknowledge retained plan receipt' }).click();
  await editor.getByRole('link', { name: 'Review retained plan' }).click();
  await reference.page.goto(origin + '/ui/app/accounting/adjustment-plans');
  await reference.page.getByRole('link', { name: 'Review plan', exact: true }).first().click();
  for (const { page } of pages) {
    const eligibility = page.getByRole('region', { name: 'Current membership eligibility' });
    await expect(eligibility).toContainText('1 eligible · 1 excluded · 0 blocked');
    await page.getByRole('link', { name: 'Review plan finalization' }).click();
    await prepare(page, 'Confirm adjusted balances');
    await expect(planPreview(page)).toContainText('1 applied revisions');
  }
  await compareLedger('Exact plan command preview', 'plan-final');
  const expectedHash = await planPreview(editor).locator('code').innerText();
  await planPreview(editor).getByRole('checkbox').check();
  await editor.getByRole('button', { name: 'Finalize reviewed calculation' }).click();
  await editor.getByRole('link', { name: 'Review retained plan' }).click();
  const calculationPanel = (page: Page) => page.getByRole('region', { name: 'Retained plan calculation' });
  await expect(calculationPanel(editor)).toContainText(expectedHash);
  await reference.page.goto(editor.url());
  for (const { page } of pages) {
    await expect(calculationPanel(page)).toContainText(expectedHash);
    await expect(page.getByRole('region', { name: 'Retained native plan command history' })).toContainText('PL-201');
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Retained plan calculation', 'plan-retained');
  const retainedId = new URL(editor.url()).pathname.split('/').pop()!;
  for (const { page } of pages) {
    await page.goto(origin + '/ui/app/engagements/' + process.env['INTAKE_FIXTURE_ID'] + '/financial-package');
    const form = page.getByRole('form', { name: 'Financial package build' });
    const mapping = form.getByLabel('Approved mapping');
    const plan = form.getByLabel('Finalized adjustment plan');
    await expect(plan.locator('option')).toHaveCount(1);
    await mapping.selectOption(process.env['INTAKE_MAPPING_ID']!);
    await plan.selectOption(retainedId);
    await form.getByLabel('Reporting period').selectOption(process.env['INTAKE_PERIOD']!);
    await form.getByRole('button', { name: 'Add movement', exact: true }).click();
    await form.getByRole('button', { name: 'Choose source lines', exact: true }).click();
    const picker = form.getByRole('region', { name: 'Accepted source lines' });
    await expect(picker.getByRole('row')).toHaveCount(5);
    const micro = picker.getByRole('row').filter({ hasText: '-0.000001 QAR' });
    await micro.getByRole('button').click();
    await micro.getByRole('button').click();
    await expect(form.getByLabel('Contribution amount', { exact: true })).toHaveValue('-0.000001');
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Accepted source lines', 'package-lines');
  const buildPackage = async (page: Page, linked: boolean) => {
    const form = page.getByRole('form', { name: 'Financial package build' });
    await form.getByLabel('Approved mapping').selectOption(process.env['INTAKE_MAPPING_ID']!);
    await form.getByLabel('Finalized adjustment plan').selectOption(retainedId);
    await form.getByLabel('Reporting period').selectOption(process.env['INTAKE_PERIOD']!);
    if (linked) {
      await form.getByRole('button', { name: 'Add movement', exact: true }).click();
      await form.getByRole('button', { name: 'Choose source lines', exact: true }).click();
      const picker = form.getByRole('region', { name: 'Accepted source lines' });
      await picker.getByRole('row').filter({ hasText: '-0.000001 QAR' }).getByRole('button').click();
      await expect(form.getByLabel('Contribution amount', { exact: true })).toHaveValue('-0.000001');
      await form.getByRole('combobox', { name: 'FX cash-effect assessment', exact: true }).selectOption('ASSESSED_ZERO');
      await form.getByLabel('FX assessment evidence reference').fill('FX-1');
      await form.getByLabel('FX assessment rationale').fill('No exchange movement');
    }
    await form.getByRole('button', { name: 'Add disclosure', exact: true }).click();
    for (const [label, value] of Object.entries({ Framework: 'IFRS', 'Template version': 'native-v1',
      'Opening cash': '9999999999989.999996', 'Closing cash': '9999999999989.999997', 'Cash account codes (comma separated)': '001',
      'Opening cash evidence (comma separated)': 'prior', 'Closing cash evidence (comma separated)': 'bank',
      Description: 'Collections', Amount: '0.000001', 'Movement date': '2025-01-01', 'Activity code': 'receipt',
      'Evidence references (comma separated)': 'J-1', 'Classification rationale': 'Customer receipt',
      Code: 'N1', Response: 'Included' })) await form.getByLabel(label, { exact: true }).fill(value);
    const queued = page.waitForResponse(r => r.url().endsWith('/api/ui/accounting/packages/builds'));
    await form.locator('button[type=submit]').click();
    expect((await queued).status()).toBe(200);
    const built = page.getByRole('link', { name: 'Open built package' });
    await expect(built).toBeVisible({ timeout: 20000 });
    await built.click();
    await expect(page.getByRole('heading', { name: 'Review required' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Validation results' })).toContainText('CASH_FLOW_SOURCE_LINEAGE');
    if (page === editor) await expect(page.getByText(/Cash-flow workings and disclosure responses are included/)).toBeVisible();
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  };
  for (const { page } of pages) {
    await page.getByLabel('Approved mapping').selectOption('');
    await expect(page.getByLabel('Contribution amount', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Finalized adjustment plan')).toHaveValue('');
    await expect(page.getByRole('region', { name: 'Accepted source lines' })).toHaveCount(0);
    await buildPackage(page, false);
    const review = page.getByRole('region', { name: 'Cash-flow source review' });
    await expect(review).toContainText('0 of 1 movements fully allocated to 0 source contribution(s)');
    await expect(review).toContainText('FX cash-effect assessment: Not assessed');
  }
  expect(editor.url()).toBe(reference.page.url());
  await compareLedger('Mapped statement totals', 'package-totals');
  await compareLedger('Validation results', 'package-validations');
  await compareLedger('Cash-flow source review', 'package-cash-unlinked');
  for (const { page } of pages) {
    await page.goto(origin + '/ui/app/engagements/' + process.env['INTAKE_FIXTURE_ID'] + '/financial-package');
    await buildPackage(page, true);
  }
  expect(editor.url()).toBe(reference.page.url());
  await compareLedger('Validation results', 'package-linked-validations');
  const reviewedId = process.env['INTAKE_REVIEWED_PACKAGE'];
  if (!reviewedId) throw new Error('Reviewed package fixture required');
  for (const { page } of pages) {
    const review = page.getByRole('region', { name: 'Cash-flow source review' });
    await expect(review).toContainText('1 of 1 movements fully allocated to 1 source contribution(s)');
    await expect(review).toContainText('FX cash-effect assessment: ASSESSED_ZERO');
    await expect(review).toContainText('Evidence and effect rows reconcile.');
    await expect(review).toContainText('No source review has been recorded');
    await expect(review.getByRole('button', { name: 'Record source decision' })).toHaveCount(0);
  }
  await compareLedger('Cash-flow source review', 'package-cash-pending');
  for (const { page } of pages) {
    await page.goto(new URL(reviewedId, page.url()).href);
    const review = page.getByRole('region', { name: 'Cash-flow source review' });
    await expect(review).toContainText('Not approved for the current accepted general ledger.');
    const decisions = review.locator('tbody tr');
    await expect(decisions).toHaveCount(2);
    await expect(decisions.first()).toContainText('Recheck the evidence');
    await expect(decisions.last()).toContainText('No reason recorded');
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }
  await compareLedger('Cash-flow source review', 'package-cash-returned');
  await context.close();
});

// The parent runs this phase separately with the same development sign-in and a different package preparer.
if (process.env['INTAKE_CASH_PACKAGE']) test('Independent cash review and replay', async ({ browser }, info) => {
  const origin = process.env['PLAN_FIXTURE_ORIGIN'];
  const source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  const id = process.env['INTAKE_CASH_PACKAGE'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source || !id) throw new Error('Local review fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  const endpoint = origin + '/api/ui/accounting/packages/' + id + '/cash-flow-source-review';
  const review = (page: Page) => page.getByRole('region', { name: 'Cash-flow source review' });
  const submit = (page: Page) => review(page).getByRole('button', { name: 'Record source decision' });
  const decide = async (page: Page, status: number) => {
    const result = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST');
    await submit(page).click();
    const response = await result;
    expect(response.status()).toBe(status);
    return response.request().postDataJSON();
  };
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const pages: { page: Page }[] = [];
    for (const root of [resolve(source), resolve('dist/ui/browser')]) {
      const page = await context.newPage();
      await serveBuild(page, root, origin);
      await page.goto(origin + '/ui/app/accounting/packages/' + id);
      await expect(submit(page)).toBeEnabled();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      pages.push({ page });
    }
    const [{ page: reference }, { page: target }] = pages;
    const compare = compareRegions(pages, info);
    await compare('Cash-flow source review', 'independent-ready');
    const approved = 'Approved by an independent reviewer against the current accepted general ledger.';
    // Lose only the acknowledgement after the API commits. Reload must retain the exact original request.
    let original: unknown;
    await target.route(endpoint, async route => {
      original = route.request().postDataJSON();
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    }, { times: 1 });
    await submit(target).click();
    await expect(review(target)).toContainText(approved);
    await target.reload();
    await expect(review(target)).toContainText(approved);
    expect(await decide(target, 200)).toEqual(original);
    await expect(review(target).locator('tbody tr')).toHaveCount(1);
    // The reference tab still has the original decision fence. Its stale approval must not append another row.
    await decide(reference, 409);
    await expect(review(reference)).toContainText(approved);
    // The stale decision and replay leave the pointers over different controls after reflow.
    for (const { page } of pages) await page.mouse.move(0, 0);
    await compare('Cash-flow source review', 'independent-approved');
    await review(target).getByRole('combobox', { name: 'Decision' }).selectOption('RETURNED');
    await decide(target, 400);
    await expect(review(target).locator('tbody tr')).toHaveCount(1);
    await review(target).getByRole('textbox', { name: 'Reason' }).fill('Reconcile the receipt');
    await decide(target, 200);
    for (const { page } of pages) {
      await page.reload();
      await expect(review(page)).toContainText('Not approved for the current accepted general ledger.');
      await expect(review(page).locator('tbody tr')).toHaveCount(2);
      await expect(review(page).locator('tbody tr').first()).toContainText('Reconcile the receipt');
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready.then(() => true));
    }
    await compare('Cash-flow source review', 'independent-returned');
  } finally { await context.close(); }
});

test('Compare specialist calculations and recover a lost schedule receipt', async ({ browser }, info) => {
  const origin = process.env['SPECIALIST_FIXTURE_ORIGIN'];
  const source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  const engagement = process.env['INTAKE_FIXTURE_ID'], period = process.env['INTAKE_PERIOD'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source || !engagement || !period) throw new Error('Local specialist fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  const endpoint = origin + '/api/ui/engagements/' + engagement + '/specialist-preparation';
  const submit = (p: Page) => p.getByRole('button', { name: 'Retain reviewed schedule revision' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const pages: { page: Page }[] = [];
    for (const root of [resolve(source), resolve('dist/ui/browser')]) {
      const page = await context.newPage();
      await serveBuild(page, root, origin);
      await page.goto(origin + '/ui/app/engagements/' + engagement + '/specialists/new?periodId=' + period);
      const selector = page.getByRole('combobox', { name: 'Reporting period' });
      await expect(page.getByText(/2025 · QAR · input generation/)).toBeVisible();
      if (root === resolve(source) && await selector.inputValue() !== period) {
        // cc146bdf displays the first option even when its internal state is 2025. Correct only the reference selection.
        await expect(selector.locator('option:checked')).toContainText('2027');
        await selector.selectOption(period);
      }
      await expect(selector).toHaveValue(period);
      for (const [label, value] of Object.entries({ 'Methodology version': 'SL-3', 'Assumptions SHA-256': 'c'.repeat(64),
        openingAmount: '200', depreciationAmount: '10.000001', managementAmount: '190', 'Depreciation method': 'Straight line',
        'Useful life in months': '48', 'Preparation evidence reference': 'Register 3', 'Reason for preparation': 'Tie out register' }))
        await page.getByLabel(label, { exact: true }).fill(value);
      await page.getByRole('button', { name: 'Preview schedule calculation' }).click();
      await expect(page.getByText('189.999999 QAR', { exact: true })).toBeVisible();
      await expect(page.getByText('-0.000001 QAR', { exact: true })).toBeVisible();
      await expect(submit(page)).toBeDisabled();
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      pages.push({ page });
    }
    const compare = compareRegions(pages, info);
    await compare('Review specialist calculation', 'asset-preview', true);
    const [{ page: reference }, { page: target }] = pages;
    await target.getByRole('checkbox').check();
    await target.route(endpoint, async route => {
      expect(route.request().method()).toBe('POST');
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    }, { times: 1 });
    await submit(target).click();
    await expect(target.getByRole('heading', { name: 'Schedule outcome needs reconciliation' })).toBeVisible();
    await target.reload();
    await target.getByRole('button', { name: 'Check retained receipt' }).click();
    await expect(target.getByRole('heading', { name: 'Retained schedule receipt' })).toBeVisible();
    await expect(target.getByText('Tie out register · 189.999999 QAR')).toBeVisible();
    const inspection = await target.getByRole('link', { name: 'Inspect specialist evidence and independent review' }).getAttribute('href');
    if (!inspection) throw new Error('Missing retained evidence link');
    await target.getByRole('button', { name: 'Acknowledge retained receipt' }).click();
    await reference.getByRole('checkbox').check();
    const stale = reference.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST');
    await submit(reference).click();
    expect((await stale).status()).toBe(409);
    for (const { page } of pages) {
      await page.reload();
      await expect(page.getByRole('table', { name: 'Specialist schedule revision history' }).locator('tbody tr')).toHaveCount(3);
      await page.evaluate(() => document.fonts.ready.then(() => true));
    }
    await compare('Retained schedule revisions', 'asset-revisions', true);
    for (const { page } of pages) {
      await page.goto(new URL(inspection, page.url()).href);
      await expect(page.getByText('189.999999 QAR', { exact: true }).first()).toBeVisible();
      await expect(page.getByText(/A same-engagement audit procedure result/)).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => true));
    }
    await compare('Retained amounts and inputs', 'asset-amounts', true);
    await compare('Source and input provenance', 'asset-provenance', true);
    await compare('Current verification blockers', 'asset-blockers', true);
    for (const { page } of pages) {
      await page.getByRole('link', { name: /Back to accounting evidence/ }).click();
      await expect(page.getByRole('heading', { name: 'Account-area evidence' })).toBeVisible();
      await expect(page.getByText(/1 reviewed result linked/)).toBeVisible();
      await expect(page.getByText('Separate file', { exact: true })).toHaveCount(0);
      await page.getByRole('combobox', { name: 'Rows per page' }).selectOption('10');
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByText('Page 2 of 2')).toBeVisible();
      await page.getByRole('button', { name: 'Refresh queue' }).click();
      await expect(page.getByText('Page 1 of 2')).toBeVisible();
      await page.mouse.move(0, 0);
    }
    await compare('Account-area evidence', 'accounting-evidence');
    for (const { page } of pages) {
      await page.getByRole('combobox', { name: 'Rows per page' }).selectOption('50');
      await page.locator('a[href$="/ANALYTICAL/' + process.env['INTAKE_ANALYTICAL'] + '"]').click();
      await expect(page.getByText('Digest and typed inputs match', { exact: true })).toBeVisible();
      await expect(page.getByText('9999999999999.999999 QAR', { exact: true })).toBeVisible();
      await expect(page.getByText('2.000000 RATIO')).toBeVisible();
      await page.mouse.move(0, 0);
    }
    await compare('Methodology, evidence and rationale', 'analytical-replay', true);
    for (const { page } of pages) {
      await expect(page.getByText('28 complete links · page 1')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Inspect linked workpaper' })).toHaveCount(25);
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByText('28 complete links · page 2')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Inspect linked workpaper' })).toHaveCount(3);
      await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
      await page.mouse.move(0, 0);
    }
    await compare('Audit procedure links', 'analysis-links', true);
    for (const { page } of pages) {
      await page.getByRole('link', { name: 'Link or independently review this evidence' }).click();
      await expect(page.getByText(/1 retained native actions/)).toBeVisible();
      await expect(page.getByText(/A human review is already retained/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Preview exact action' })).toHaveCount(0);
      await page.mouse.move(0, 0);
    }
    await compare('Immutable native action history', 'analytical-history', true);
    for (const { page } of pages) await page.getByRole('link', { name: /Back to exact evidence/ }).click();
    for (const { page } of pages) await page.getByRole('link', { name: /Back to accounting evidence/ }).click();
    for (const { page } of pages) {
      await page.getByRole('combobox', { name: 'Rows per page' }).selectOption('50');
      await page.locator('a[href$="/JOURNAL_RISK/' + process.env['INTAKE_RISK'] + '"]').click();
      await expect(page.getByText('87.123456 SCORE')).toBeVisible();
      await expect(page.getByText(/The flag has no retained source digest/)).toBeVisible();
      await expect(page.getByText(/A journal-risk indicator is not a fraud conclusion/)).toBeVisible();
      await page.mouse.move(0, 0);
    }
    await compare('Methodology, evidence and rationale', 'journal-risk-details', true);
    for (const { page } of pages) await page.getByRole('link', { name: /Back to accounting evidence/ }).click();
    for (const { page } of pages) {
      await page.locator('a[href$="/ECL/' + process.env['INTAKE_ECL'] + '"]').click();
      await expect(page.getByText('13.500000 QAR', { exact: true })).toBeVisible();
    }
    const actionUrl = origin + '/api/ui/accounting/evidence/INVENTORY/' + process.env['INTAKE_STOCK'] + '/actions';
    await target.goto(origin + '/ui/app/accounting/evidence/INVENTORY/' + process.env['INTAKE_STOCK'] + '/actions');
    const candidates = target.getByRole('combobox', { name: 'Procedure result' });
    await expect(candidates).toBeVisible();
    await candidates.selectOption({ index: 1 });
    await target.getByLabel('Reason / human conclusion').fill('Inventory procedure selected');
    await target.getByLabel('Evidence / corroboration reference').fill('WP-INVENTORY');
    await target.getByRole('button', { name: 'Preview exact action' }).click();
    const recordAction = target.getByRole('button', { name: 'Record reviewed action' });
    await expect(recordAction).toBeDisabled();
    await target.getByRole('checkbox', { name: /I reviewed this exact source/ }).check();
    await target.route(actionUrl, async route => {
      expect(route.request().method()).toBe('POST');
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    }, { times: 1 });
    await recordAction.click();
    await target.getByRole('button', { name: 'Check retained receipt' }).click();
    await expect(target.getByRole('heading', { name: 'Retained action receipt' })).toBeVisible();
    await target.getByRole('button', { name: 'Acknowledge retained action' }).click();
    await expect(target.getByText(/1 retained native actions/)).toBeVisible();
    for (const { page } of pages) {
      await page.goto(origin + '/ui/app/accounting/periods/' + period);
      await expect(page.getByRole('link', { name: 'Open mapping', exact: true })).toHaveAttribute('href',
        '/ui/app/accounting/mappings/' + process.env['INTAKE_MAPPING_ID']);
      await expect(page.getByRole('link', { name: 'Open package', exact: true })).toBeVisible();
      const refresh = page.waitForResponse(r => r.url() === origin + '/api/ui/accounting/periods/' + period);
      await page.getByRole('button', { name: 'Refresh period', exact: true }).click();
      expect((await refresh).status()).toBe(200);
      await expect(page.getByRole('heading', { name: 'Workflow handoffs' })).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => true));
    }
    await compare('Workflow handoffs', 'period-handoffs', true);
    for (const { page } of pages) {
      const category = page.getByRole('combobox', { name: 'Evidence category' });
      await expect(category.locator('option')).toHaveCount(9);
      const rows = page.locator('#period-evidence tbody tr');
      await category.selectOption('tasks');
      await expect(rows).toHaveCount(25);
      await page.getByRole('button', { name: 'Next evidence page' }).click();
      await expect(rows).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'Next evidence page' })).toBeDisabled();
      await category.selectOption('pbc');
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText('Confirm bank');
      await category.selectOption('specialist-schedules');
      await expect(rows).toHaveCount(3);
      await category.selectOption('reconciliations');
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText('Cash tie-out v1');
      await expect(rows.first()).toContainText('-0.000001');
      await page.mouse.move(0, 0);
    }
    await compare('Period evidence table scroll area', 'period-proof');
    for (const { page } of pages) {
      await page.getByRole('link', { name: 'Open reconciliation evidence', exact: true }).click();
      await expect(page.getByText(/A distinct independently evidenced control population/)).toBeVisible();
      await expect(page.getByText(/A linked correction journal changed/)).toBeVisible();
      await expect(page.getByText('26 complete items · page 1')).toBeVisible();
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByText('Movement 26', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
      await page.getByRole('button', { name: 'Previous', exact: true }).click();
      await expect(page.getByText('-0.000001 QAR', { exact: true }).first()).toBeVisible();
      await page.mouse.move(0, 0);
    }
    await compare('Evidence reuse blocked', 'reconciliation-blockers', true);
    await compare('Latest retained item proof', 'reconciliation-proof', true);
    for (const kind of ['ECL', 'inventory valuation']) {
      for (const { page } of pages) {
        await page.getByRole('link', { name: 'Prepare ' + kind + ' from this reconciliation' }).click();
        await expect(page.getByRole('heading', { name: 'Preparation blocked' })).toBeVisible();
        await expect(page.getByText('The complete current source/item proof is required.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Preview exact calculation' })).toHaveCount(0);
        await page.mouse.move(0, 0);
      }
      await compare('Exact reconciliation and source', kind === 'ECL' ? 'ecl-state' : 'inventory-state', true);
      for (const { page } of pages) {
        await page.getByRole('link', { name: /Back to exact reconciliation/ }).click();
        await expect(page.getByRole('heading', { name: 'Evidence reuse blocked' })).toBeVisible();
      }
    }
    for (const [kind, id, value] of [['ECL', process.env['INTAKE_ECL'], '13.500000 QAR'],
      ['INVENTORY', process.env['INTAKE_STOCK'], '-0.999998 QAR']] as const) {
      for (const { page } of pages) {
        await page.goto(origin + '/ui/app/accounting/evidence/' + kind + '/' + id);
        await expect(page.getByText(value, { exact: true })).toBeVisible();
        await expect(page.getByText(/distinct independently evidenced control/)).toBeVisible();
        await page.mouse.move(0, 0);
      }
      await compare('Retained amounts and inputs', 'valuation-' + kind, true);
      for (const { page } of pages) {
        await page.getByRole('link', { name: 'Inspect exact reconciliation' }).click();
        await expect(page.getByRole('heading', { name: 'Evidence reuse blocked' })).toBeVisible();
      }
    }
    for (const { page } of pages) {
      const tb = process.env['INTAKE_ACCEPTED_TB'], gl = process.env['INTAKE_ACCEPTED_GL'];
      await page.goto(origin + '/ui/app/engagements/' + engagement + '/reconciliation/new?sourceKind=TRIAL_BALANCE&sourceId=' + tb);
      const select = page.getByRole('combobox', { name: 'Accepted source' });
      await expect(page.getByText('TRIAL_BALANCE', { exact: true })).toBeVisible();
      // cc146bdf displays the first ledger despite loading the requested trial balance.
      if (page === target) await expect(select).toHaveValue('TRIAL_BALANCE:' + tb);
      else await select.selectOption('TRIAL_BALANCE:' + tb);
      await expect(page.getByText(/a selected TB or GL source cannot reconcile itself/)).toBeVisible();
      await select.selectOption('GENERAL_LEDGER:' + gl);
      await expect(select).toHaveValue('GENERAL_LEDGER:' + gl);
      await expect(page.getByText('GENERAL_LEDGER', { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Exact reconciliation inputs' })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Preparation blocked' })).toBeVisible();
      await page.mouse.move(0, 0);
    }
    await compare('Current source and period', 'reconciliation-preparation', true);
  } finally { await context.close(); }
});

test('Workpaper autosave survives reload and exact reviewed submission freezes the saved draft', async ({ browser }, info) => {
  const origin = process.env['WORKPAPER_FIXTURE_ORIGIN'];
  const id = process.env['INTAKE_WORKPAPER'];
  const source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !id || !source) throw new Error('Local workpaper required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const pages: Page[] = [];
    for (const root of [resolve(source), resolve('dist/ui/browser')]) {
      const page = await context.newPage();
      await serveBuild(page, root, origin);
      await page.goto(origin + '/ui/app/audit/workpapers/' + id);
      await expect(page.getByLabel('Linked digital evidence')).toContainText('invoice.pdf');
      await expect(page.getByLabel('Linked physical evidence')).toContainText('Shelf 3');
      await expect(page.getByLabel('Work performed', { exact: true })).toBeEditable();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      pages.push(page);
    }
    const [reference, target] = pages as [Page, Page];
    for (const width of [390, 1440]) {
      const images = [];
      for (const [i, page] of pages.entries()) {
        await page.setViewportSize({ width, height: 950 });
        const region = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Working content' }) });
        images.push(await alignedCapture(page, region, info.outputPath('workpaper-' + i + '-' + width + '.png')));
      }
      expect(images[0].equals(images[1])).toBe(true);
    }
    await reference.getByLabel('Work performed', { exact: true }).fill('Agreed invoice to the ledger');
    await reference.getByLabel('Conclusion', { exact: true }).fill('No exception');
    await expect(reference.getByText(/^Saved at /)).toBeVisible();
    await target.reload();
    await expect(target.getByLabel('Work performed', { exact: true })).toHaveValue('Agreed invoice to the ledger');
    await target.getByRole('button', { name: 'Submit for review' }).click();
    const confirm = target.getByRole('button', { name: 'Confirm reviewed workpaper action' });
    await expect(confirm).toBeDisabled();
    await target.getByRole('checkbox', { name: /I reviewed this exact workpaper/ }).check();
    await confirm.click();
    await expect(target.getByRole('heading', { name: 'Submitted content' })).toBeVisible();
    for (const page of pages) {
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Submitted content' })).toBeVisible();
      const history = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Submission history' }) });
      await expect(history.locator('tbody tr')).toHaveCount(1);
      await expect(history.locator('tbody td').first()).toHaveText('9007199254740994');
      await expect(history.locator('tbody td').last()).toHaveText('No exception');
      await expect(page.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
    }
  } finally { await context.close(); }
});

if (process.env['PLANNING_FIXTURE']) test('Select the reviewed audit planning context', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['INTAKE_FIXTURE_ID']!;
  const mapping = process.env['INTAKE_MAPPING_ID']!, reference = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!reference || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local planning fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const pages: Page[] = [];
    const errors: string[] = [];
    for (const root of [resolve(reference), resolve('dist/ui/browser')]) {
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/engagements/' + id + '/') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, root, origin);
      await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
      const picker = page.locator('select[name="materialityContext"]');
      await expect(picker).toBeVisible({ timeout: 15000 });
      const selected = page.waitForResponse(r => r.url().endsWith('/audit-plan?mappingId=' + mapping));
      await picker.selectOption(mapping);
      expect((await selected).status()).toBe(200);
      await expect(picker).toHaveValue(mapping);
      await expect(page.locator('select[name="option"]')).toContainText('Total assets');
      await expect(page.getByText(/Source: mapping version 1/)).toBeVisible();
      const refreshed = page.waitForResponse(r => r.url().endsWith('/audit-plan?mappingId=' + mapping));
      await page.getByRole('button', { name: 'Refresh plan' }).click();
      expect((await refreshed).status()).toBe(200);
      await expect(picker).toHaveValue(mapping);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      expect(errors).toEqual([]);
      pages.push(page);
    }
    for (const width of [390, 1440]) {
      const images = [];
      for (const [i, page] of pages.entries()) {
        await page.setViewportSize({ width, height: 2300 });
        const picker = page.locator('select[name="materialityContext"]');
        await picker.blur();
        await picker.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const box = await picker.boundingBox();
        if (!box) throw new Error('Context selector not rendered');
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        // Include one pixel of surrounding panel so fractional page offsets cannot crop a border.
        const clip = { x: Math.round(box.x) - 1, y: Math.round(box.y) - 1,
          width: Math.round(box.width) + 2, height: Math.round(box.height) + 2 };
        images.push(await page.screenshot({ clip, animations: 'disabled', path: info.outputPath('context-' + i + '-' + width + '.png') }));
      }
      expect(images[0].equals(images[1])).toBe(true);
    }
    for (const page of pages) {
      await page.locator('select[name="option"]').selectOption('TOTAL_ASSETS|');
      await page.getByLabel('Rationale for the benchmark').fill('Assets for reporting context');
      await page.getByRole('button', { name: 'Preview materiality calculation' }).click();
      const preview = page.getByRole('region', { name: 'Exact planning preview' });
      await expect(preview).toContainText('100000000000.000000 QAR');
      await expect(preview).toContainText(mapping);
      await expect(preview.getByRole('button', { name: 'Confirm reviewed planning action' })).toBeDisabled();
    }
    const target = pages[1]!;
    const review = target.getByRole('region', { name: 'Exact planning preview' });
    await review.getByRole('checkbox').check();
    await review.getByRole('button', { name: 'Confirm reviewed planning action' }).click();
    await expect(target.getByRole('region', { name: 'Verified planning receipt' })).toContainText('CALCULATE_MATERIALITY');
    await target.reload();
    await expect(target.locator('body')).toContainText('Assets for reporting context');
    for (const page of pages) {
      await page.reload();
      await page.getByText('Record an identified risk', { exact: true }).click();
      await page.getByLabel('Account or disclosure area').fill('Cash deposits');
      await page.locator('[name="rs"]').fill('Completeness');
      await page.getByLabel('Risk description').fill('Unrecorded cash receipts');
      await page.getByLabel('Drivers', { exact: true }).fill('Manual entry');
      await page.getByLabel('Planned response').fill('Trace bank deposits');
      await page.getByLabel('Planned response').blur();
    }
    await compareRegions(pages.map(page => ({ page })), info)('Identified risks (§19.3)', 'identified-risk');
    for (const page of pages) {
      await page.getByRole('button', { name: 'Preview identified risk' }).click();
      const proposed = page.getByRole('region', { name: 'Exact planning preview' });
      await expect(proposed).toContainText('Trace bank deposits');
      await expect(proposed.getByRole('button', { name: 'Confirm reviewed planning action' })).toBeDisabled();
    }
    await review.getByRole('checkbox').check();
    await review.getByRole('button', { name: 'Confirm reviewed planning action' }).click();
    await expect(target.getByRole('region', { name: 'Verified planning receipt' })).toContainText('CREATE_RISK');
    await target.reload();
    const recorded = target.getByRole('row').filter({ hasText: 'Unrecorded cash receipts' });
    await expect(recorded).toHaveCount(1);
    await expect(recorded).toContainText('Completeness');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['PLANNING_FIXTURE']) test('Review an account risk band', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['INTAKE_FIXTURE_ID']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local planning fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/ui/engagements/' + id + '/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
    const row = page.locator('article[data-risk="Cash deposits"]');
    const assess = row.getByRole('button', { name: 'Assess band for Cash deposits' });
    await expect(assess).toBeDisabled();
    await row.getByLabel('Band rationale for Cash deposits').fill('Manual valuation estimate');
    await expect(assess).toBeDisabled();
    await row.getByLabel('Trial balance account code').fill('001');
    await row.getByLabel('Critical accounting estimate').check();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 1100 });
      await expect(assess).toBeEnabled();
      const box = await row.boundingBox();
      if (!box) throw new Error('Missing risk controls');
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await row.screenshot({ animations: 'disabled', path: info.outputPath('risk-band-' + width + '.png') });
    }
    await assess.click();
    const review = page.getByRole('region', { name: 'Exact planning preview' });
    await expect(review).toContainText('9999999999999.999999 QAR');
    await expect(review).toContainText('RED');
    const submit = review.getByRole('button', { name: 'Confirm reviewed planning action' });
    await expect(submit).toBeDisabled();
    await review.getByRole('checkbox').check();
    await submit.click();
    await expect(page.getByRole('region', { name: 'Verified planning receipt' })).toContainText('ASSESS_RISK');
    await page.reload();
    await expect(row).toContainText('Partner review required');
    await expect(row).toContainText('Manual valuation estimate');
    await expect(row.getByLabel('Trial balance account code')).toHaveValue('001');
    await expect(row.getByLabel('Critical accounting estimate')).toBeChecked();
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['PLANNING_FIXTURE']) test('Review red risk routing', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['INTAKE_FIXTURE_ID']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local planning fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/ui/engagements/' + id + '/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
    const row = page.locator('article[data-risk="Cash deposits"]');
    const confirm = async (action: string) => {
      const review = page.getByRole('region', { name: 'Exact planning preview' });
      const submit = review.getByRole('button', { name: 'Confirm reviewed planning action' });
      await expect(submit).toBeDisabled();
      await review.getByRole('checkbox').check();
      await submit.click();
      await expect(page.getByRole('region', { name: 'Verified planning receipt' })).toContainText(action);
      await page.reload();
    };
    const bands = page.getByRole('region', { name: 'FSLI Risk Stratification' });
    await expect(bands.locator('tbody tr')).toHaveCount(2);
    await expect(bands.getByLabel('Band RED')).toHaveCount(2);
    await expect(bands).toContainText('Engagement Partner');
    await expect(bands.locator('tbody')).toContainText('critical estimate');
    await expect(page.getByText(/line-item stratification (is|are) unavailable/i)).toHaveCount(0);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(bands).toBeVisible();
      expect(await bands.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await expect(row).toContainText('Partner review required');
    const owner = row.getByLabel('Owner for Cash deposits', { exact: true });
    await expect(owner).toHaveCount(0);
    await row.getByLabel('Partner review note for Cash deposits').fill('Independent estimate review');
    await row.getByRole('button', { name: 'Record Partner review for Cash deposits' }).click();
    await confirm('CLEAR_RISK');
    await expect(row).toContainText('Partner reviewed');
    await owner.selectOption(process.env['PLANNING_OWNER_ID']!);
    await row.getByRole('button', { name: 'Assign owner for Cash deposits' }).click();
    await confirm('ASSIGN_RISK_OWNER');
    await expect(row).toContainText('Owner:');
    await expect(row).toContainText('AuditManager');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['PLANNING_FIXTURE']) test('Review procedure risk links', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['INTAKE_FIXTURE_ID']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local planning fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/ui/engagements/' + id + '/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/engagements/' + id + '/audit-fieldwork');
    const row = page.getByRole('row').filter({ hasText: 'BANK-71' });
    const select = row.getByLabel('Financial-statement risk');
    const preview = row.getByRole('button', { name: 'Preview risk link' });
    await expect(select).toHaveValue('');
    for (const area of ['Cash deposits', 'النقد', '']) {
      await expect(preview).toBeDisabled();
      const option = area ? await select.locator('option').filter({ hasText: area }).getAttribute('value') : '';
      if (option === null) throw new Error('Missing risk');
      await select.selectOption(option);
      await preview.click();
      const review = page.getByRole('region', { name: 'Exact planning preview' });
      await expect(review).toContainText('result revision 0');
      if (area) await expect(review).toContainText(area);
      const submit = review.getByRole('button', { name: 'Confirm reviewed planning action' });
      await expect(submit).toBeDisabled();
      await review.getByRole('checkbox').check();
      await submit.click();
      await expect(page.getByRole('region', { name: 'Verified planning receipt' })).toContainText('LINK_PROCEDURE_RISK');
      await page.reload();
      await expect(select).toHaveValue(option);
      if (area === 'Cash deposits') {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 1000 });
          await expect(row).toBeVisible();
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          for (const control of [select, preview]) {
            const bounds = await control.boundingBox();
            if (!bounds) throw new Error('Risk link control missing');
            expect(bounds.x).toBeGreaterThanOrEqual(0);
            expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
          }
          await page.getByRole('region', { name: 'Procedure risk links' }).screenshot({ path: info.outputPath('link-' + width + '.png') });
        }
      }
      await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
      if (area === 'النقد') {
        const basis = page.getByRole('region', { name: 'FSLI Risk Stratification' });
        await expect(basis).toContainText('Performance materiality 75000000000.000000 QAR');
        await expect(basis).toContainText('Overall materiality 101000000000.000000 QAR');
      }
      const significant = page.locator('article[data-risk="النقد"]');
      const cash = page.locator('article[data-risk="Cash deposits"]');
      await expect(significant).toContainText('Proposed reviewer · Planning Partner');
      await significant.getByText('Planned response for النقد', { exact: true }).click();
      const response = significant.locator('.risk-response');
      await expect(response).toBeVisible();
      expect(await response.textContent()).toBe('مراجعة\r\n\t' + 'ع'.repeat(3991));
      await cash.getByText('Planned response for Cash deposits', { exact: true }).click();
      await expect(cash.locator('.risk-response')).toHaveText('Trace bank deposits');
      expect(await response.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await expect(significant).toContainText(area === 'النقد' ? 'BANK-71' : 'No applicable procedure is linked');
      if (area === 'Cash deposits') await expect(cash).toContainText('BANK-71');
      else await expect(cash).not.toContainText('BANK-71');
      if (area !== 'النقد') await expect(significant).not.toContainText('BANK-71');
      if (area) {
        await expect(page.getByText('BANK-71 — Confirm deposits · PLANNED', { exact: true })).toHaveCount(1);
        if (area === 'Cash deposits') {
          await page.setViewportSize({ width: 390, height: 1000 });
          expect(await response.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          const links = significant.getByRole('link', { name: 'Review procedure risk links' });
          await expect(links).toBeVisible();
          expect(await links.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(390);
          await links.click();
        } else {
          await page.getByRole('link', { name: 'Fieldwork control center', exact: true }).click();
        }
        await expect(select).toHaveValue(option);
      }
    }
    await page.getByRole('link', { name: 'Fieldwork control center', exact: true }).click();
    const planTab = await context.newPage();
    planTab.on('pageerror', e => errors.push(e.name));
    planTab.on('response', r => {
      if (r.url().startsWith(origin + '/api/ui/engagements/' + id + '/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(planTab, resolve('dist/ui/browser'), origin);
    await planTab.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
    const coverage = planTab.locator('article[data-risk="النقد"]');
    await expect(coverage).toContainText('No applicable procedure is linked');
    const nativeRow = page.getByRole('row').filter({ hasText: 'WF-02-01' });
    const nativeSelect = nativeRow.getByLabel('Financial-statement risk');
    const nativeRisk = await nativeSelect.locator('option').filter({ hasText: 'النقد' }).getAttribute('value');
    if (!nativeRisk) throw new Error('Missing native procedure risk');
    await nativeSelect.selectOption(nativeRisk);
    await nativeRow.getByRole('button', { name: 'Preview risk link' }).click();
    const nativeReview = page.getByRole('region', { name: 'Exact planning preview' });
    await expect(nativeReview).toContainText('النقد');
    await nativeReview.getByRole('checkbox').check();
    await nativeReview.getByRole('button', { name: 'Confirm reviewed planning action' }).click();
    await expect(page.getByRole('region', { name: 'Verified planning receipt' })).toContainText('LINK_PROCEDURE_RISK');
    await expect(coverage).not.toContainText('WF-02-01');
    const refreshed = planTab.waitForResponse(r => r.url() === origin + '/api/ui/engagements/' + id + '/fieldwork');
    await planTab.getByRole('button', { name: 'Refresh plan', exact: true }).last().click();
    expect((await refreshed).status()).toBe(200);
    await expect(coverage).toContainText('WF-02-01');
    await expect(coverage).not.toContainText('No applicable procedure is linked');
    await page.reload();
    await expect(nativeSelect).toHaveValue(nativeRisk);
    await expect(select).toHaveValue('');
    await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
    await expect(page.locator('article[data-risk="النقد"]')).toContainText('WF-02-01');
    await expect(page.getByRole('list', { name: 'Authorized procedures and working papers' })).not.toContainText('WF-02-01');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['CURRENCY_FIXTURE_ORIGIN']) test('Compare reviewed currency configuration', async ({ browser }, info) => {
  const origin = process.env['CURRENCY_FIXTURE_ORIGIN']!, source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source) throw new Error('Local currency fixture and reference build required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [], pages: Page[] = [];
    for (const root of [resolve(source), resolve('dist/ui/browser')]) {
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/accounting/currency-configuration') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, root, origin);
      await page.goto(origin + '/ui/app/accounting/currency-configuration');
      await page.getByRole('button', { name: 'Open CHECK-FX' }).click();
      await expect(page.getByRole('cell', { name: '3.700001' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Approve rate set' })).toBeDisabled();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      pages.push(page);
    }
    for (const page of pages) await page.mouse.move(0, 0);
    await compareRegions(pages.map(page => ({ page })), info)('Rate set CHECK-FX · version 1', 'currency', true);
    const target = pages[1]!;
    await target.getByLabel('I independently reviewed this exact rate set', { exact: false }).check();
    await target.getByRole('button', { name: 'Approve rate set' }).click();
    await expect(target.getByRole('button', { name: 'Open CHECK-FX' }).locator('xpath=ancestor::tr')).toContainText(/approved/i);
    await target.getByRole('button', { name: 'New rate set' }).click();
    await target.getByLabel('Code', { exact: true }).fill('BROWSER-FX');
    await target.getByLabel('Rate source').fill('Synthetic daily close');
    const reviewed = target.getByLabel('I reviewed the exact inputs', { exact: false });
    await reviewed.check();
    await target.getByRole('button', { name: 'Create draft' }).click();
    await expect(target.getByRole('heading', { name: /Rate set BROWSER-FX/ })).toBeVisible();
    await target.getByLabel('From currency').fill('USD');
    await target.getByLabel('To currency').fill('QAR');
    await target.getByLabel('Observation date').fill('2026-12-31');
    const add = target.getByRole('button', { name: 'Add observation' });
    await target.getByLabel('Exact DIRECT rate').fill('0.0000001');
    await reviewed.check();
    await expect(add).toBeDisabled();
    await target.getByLabel('Exact DIRECT rate').fill('0.000001');
    await expect(reviewed).not.toBeChecked();
    await reviewed.check();
    await add.click();
    await expect(target.getByRole('cell', { name: '0.000001' })).toBeVisible();
    await target.getByLabel('From currency').fill('USD');
    await target.getByLabel('To currency').fill('QAR');
    await target.getByLabel('Observation date').fill('2026-12-31');
    await target.getByRole('combobox', { name: 'Purpose', exact: true }).selectOption('TRANSACTION', { timeout: 5000 });
    await target.getByLabel('Exact DIRECT rate').fill('0.260000');
    await reviewed.check();
    await add.click();
    await expect(target.getByRole('cell', { name: '2026-12-31 / TRANSACTION' })).toBeVisible();
    await target.reload();
    await target.getByRole('button', { name: 'Open BROWSER-FX' }).click();
    await expect(target.getByRole('cell', { name: '0.000001' })).toBeVisible();
    await expect(target.getByRole('button', { name: 'Approve rate set' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['FX_SNAPSHOT']) test('Compare remeasurement and submit a new workpaper', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source) throw new Error('Local FX fixture and reference build required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [], pages: Page[] = [];
    for (const root of [resolve(source), resolve('dist/ui/browser')]) {
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/accounting/remeasurement') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, root, origin);
      await page.goto(origin + '/ui/app/accounting/remeasurement');
      await page.getByRole('button', { name: 'Open / review' }).click();
      await expect(page.getByRole('heading', { name: 'Workpaper · APPROVED' })).toBeVisible();
      await expect(page.locator('section[aria-labelledby="schedule-heading"]')).toContainText('0.000010 QAR');
      await page.getByLabel('Client period and engagement').selectOption(process.env['INTAKE_PERIOD'] + '|' + process.env['INTAKE_FIXTURE_ID']);
      await expect(page.getByRole('heading', { name: 'Prepare workpaper' })).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
      pages.push(page);
    }
    const compare = compareRegions(pages.map(page => ({ page })), info);
    await compare('Prepare workpaper', 'fx-input', true);
    for (const page of pages) await page.getByRole('button', { name: 'Open / review' }).click();
    await compare('Workpaper · APPROVED', 'fx-approved', true);
    const target = pages[1]!;
    await target.getByLabel('Approved rate set').selectOption({ index: 1 });
    await target.getByLabel('Approved translation policy').selectOption({ index: 1 });
    await target.getByLabel('Stable source reference').fill('Browser FX');
    await target.getByLabel('Evidence snapshot ID').fill(process.env['FX_SNAPSHOT']!);
    await target.getByLabel('Imported GL source line').selectOption({ index: 1 });
    await target.getByLabel('Foreign-currency amount').fill('0.000003');
    await target.getByLabel('Prior functional carrying amount').fill('0.000001');
    const submit = target.getByRole('button', { name: 'Prepare reviewed workpaper' });
    await expect(submit).toBeDisabled();
    await target.getByLabel('I reviewed this exact client').check();
    await submit.click();
    await expect(target.getByRole('heading', { name: 'Workpaper · SUBMITTED' })).toBeVisible();
    await expect(target.getByRole('button', { name: 'Approve independently' })).toHaveCount(0);
    await target.reload();
    await target.getByRole('row').filter({ hasText: /submitted/i }).getByRole('button', { name: 'Open / review' }).click();
    await expect(target.getByRole('table', { name: 'Currency remeasurement item calculations' })).toContainText('Browser FX');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['RUN_OWNERS_BROWSER'] === '1') test('Compare assigned accounting owners and revise the external profile', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source) throw new Error('Local accounting fixture and reference build required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [], pages: Page[] = [];
    const heading = 'Task owners in your assigned engagements';
    for (const root of [resolve(source), resolve('dist/ui/browser')]) {
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/accounting/') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, root, origin);
      await page.goto(origin + '/ui/app/accounting');
      const panel = page.getByRole('region', { name: heading });
      await expect(panel.getByRole('row').filter({ hasText: 'Assigned owner' }).getByRole('cell', { name: '2' })).toBeVisible();
      await expect(page.locator('main')).not.toContainText(/Sibling owner|Disabled owner|Confidential work item|Tie out cash/);
      await page.getByRole('button', { name: 'Export fixture', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Selected client accounting' })).toContainText('DRAFT / 2');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
      pages.push(page);
    }
    await compareRegions(pages.map(page => ({ page })), info)(heading, 'owners');
    const target = pages[1]!;
    const form = target.locator('form').filter({ hasText: 'Revise accounting profile' });
    const save = form.getByRole('button', { name: 'Save profile' });
    await expect(save).toBeDisabled();
    await form.getByLabel('Reason for accounting basis change').fill('Verify unchanged book identity');
    await form.getByRole('checkbox').check();
    await save.click();
    await expect(form).toContainText('revision 3');
    await expect(form.getByRole('checkbox')).not.toBeChecked();
    await target.reload();
    await target.getByRole('button', { name: 'Export fixture', exact: true }).click();
    await expect(form).toContainText('revision 3');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['RUN_GROUP_BROWSER'] === '1') test('Compare consolidation membership and save a legal entity', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source) throw new Error('Local group fixture and reference build required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [];
    const target = await context.newPage(), reference = await context.newPage();
    for (const page of [target, reference]) {
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, page === target ? resolve('dist/ui/browser') : resolve(source), origin);
    }
    const url = origin + '/ui/app/consolidation';
    await target.goto(url);
    await target.locator('[name=groupCode]').fill('TEST-GROUP');
    await target.locator('[name=groupName]').fill('Controlled entities');
    await target.getByRole('button', { name: 'Create accounting group' }).click();
    const heading = 'Legal-entity perimeter';
    const form = target.getByRole('region', { name: heading });
    await form.locator('select[name=clientId]').selectOption({ label: 'Restricted client' });
    await form.locator('[name=effectiveFrom]').fill('2026-01-01');
    await form.locator('[name=ownershipPercent]').fill('75.123456');
    await form.locator('[name=evidenceReference]').fill('Synthetic ownership file');
    await form.getByRole('button', { name: 'Add membership' }).click();
    await expect(form.getByRole('table')).toContainText('75.123456%');
    for (const page of [target, reference]) {
      await page.goto(url);
      await page.reload();
      await page.locator('#perimeter h3').filter({ hasText: 'TEST-GROUP' }).locator('xpath=following-sibling::p[1]').getByRole('button', { name: 'Manage legal-entity perimeter' }).click();
      const panel = page.getByRole('region', { name: heading });
      await expect(panel).toContainText('Group revision 2');
      await expect(panel.getByRole('table')).toContainText('Synthetic ownership file');
      await expect(panel).not.toContainText('Other client');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
    }
    await compareRegions([{ page: reference }, { page: target }], info)(heading, 'groups');
    const scopeHeading = 'Start or roll forward a consolidation scope';
    for (const page of [target, reference]) {
      await page.locator('[name=scopeGroup]').selectOption({ label: 'Controlled entities · TEST-GROUP' });
      await expect(page.locator('[name=scopePeriod] option')).toHaveCount(3);
      await expect(page.locator('[name=scopePeriod]')).not.toContainText('PRE');
      await page.locator('[name=scopePeriod]').selectOption({ index: 1 });
      await page.locator('[name=scopeMethod]').selectOption('FULLY_OWNED_SAME_CURRENCY');
      await page.locator('[name=scopeCurrency]').selectOption('QAR');
      await page.locator('[name=scopeCurrency]').blur();
      await page.mouse.move(0, 0);
    }
    await compareRegions([{ page: reference }, { page: target }], info)(scopeHeading, 'scope-options');
    const second = reference.getByRole('region', { name: heading });
    await second.locator('select[name=clientId]').selectOption({ label: 'New member' });
    await second.locator('[name=effectiveFrom]').fill('2026-03-01');
    await second.locator('[name=evidenceReference]').fill('New control agreement');
    await second.getByRole('button', { name: 'Add membership' }).click();
    await expect(second).toContainText('Group revision 3');
    const stale = target.waitForResponse(r => r.url() === origin + '/api/ui/consolidation/scopes' && r.request().method() === 'POST');
    await target.getByRole('button', { name: 'Create scope version' }).click();
    expect((await stale).status()).toBe(409);
    await expect(target.getByRole('region', { name: scopeHeading })).toContainText('Group revision 3');
    await expect(target.getByText(/The group basis changed/)).toBeVisible();
    await target.locator('[name=scopePeriod]').selectOption({ index: 1 });
    await target.locator('[name=scopeMethod]').selectOption('FULLY_OWNED_SAME_CURRENCY');
    await target.locator('[name=scopeCurrency]').selectOption('QAR');
    await target.getByRole('button', { name: 'Create scope version' }).click();
    await expect(target).toHaveURL(/\/consolidation\/scopes\/[a-f0-9-]+$/);
    await expect(target.getByRole('button', { name: 'Approve perimeter' })).toBeDisabled();
    const interests = target.getByRole('region', { name: 'Ownership relationships' });
    await interests.locator('[name=parent]').selectOption({ index: 1 });
    await interests.locator('[name=child]').selectOption({ index: 2 });
    await interests.locator('[name=from]').fill('2026-03-01');
    await interests.locator('[name=ownership]').fill('82.123456');
    await interests.locator('[name=economic]').fill('80');
    await interests.locator('[name=assessment]').fill('CONTROLLED');
    await interests.locator('[name=method]').fill('DIRECT');
    await interests.locator('[name=evidence]').fill('Synthetic relationship');
    await interests.locator('[name=reviewed]').check();
    await interests.getByRole('button', { name: 'Add immutable ownership relationship' }).click();
    await expect(interests.getByRole('table')).toContainText('82.123456%');
    await reference.goto(target.url());
    await target.reload();
    for (const page of [reference, target]) {
      await expect(page.locator('#ownership table')).toContainText('Synthetic relationship');
      await expect(page.locator('#readiness table')).toContainText('New member');
      await expect(page.locator('#readiness table')).toContainText('Restricted client');
      await expect(page.locator('#scope-approval-blocker')).toContainText('separate reviewer');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
    }
    const compare = compareRegions([{ page: reference }, { page: target }], info);
    await compare('Component readiness', 'readiness');
    await compare('Ownership relationships', 'ownership');
    const openPacks = 'Open external component packs';
    await target.getByRole('button', { name: openPacks }).click();
    const workbench = target.locator('#external-pack-workbench');
    const entity = workbench.locator('select[name=clientId]');
    const chosen = await entity.locator('option').filter({ hasText: 'Restricted client' }).getAttribute('value');
    await entity.selectOption(chosen!);
    await workbench.locator('select[name=engagementId]').selectOption({ index: 1 });
    for (const [name, value] of Object.entries({ periodStart: '2026-07-01', periodEnd: '2026-12-31', framework: 'IFRS',
      currency: 'QAR', periodBasis: 'H2', taxonomy: 'T1', mapping: 'M1', sourceReference: 'Synthetic evidence' }))
      await workbench.locator('[name=' + name + ']').fill(value);
    await workbench.locator('[name=sourceFile]').setInputFiles({ name: 'component.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ lines: [{ taxonomyCode: 'CASH', amount: '12.123456', currency: 'QAR', sourceLineReference: 'ROW-1' }] })) });
    await expect(workbench).toContainText('component.json');
    await workbench.locator('[name=prepareReviewed]').check();
    await workbench.getByRole('button', { name: 'Submit immutable source pack' }).click();
    await expect(workbench.getByRole('button', { name: 'View retained lines and review' })).toBeVisible();
    for (const page of [reference, target]) {
      await page.reload();
      await page.getByRole('button', { name: openPacks }).click();
      await page.getByRole('button', { name: 'View retained lines and review' }).click();
      await expect(page.getByRole('region', { name: 'Selected retained pack' })).toContainText('ROW-1');
      await page.mouse.move(0, 0);
    }
    await compare('Selected retained pack', 'packs');
    const pinnedUrl = url + '/scopes/' + process.env['PIN_SCOPE'];
    await target.goto(pinnedUrl);
    await target.getByRole('button', { name: openPacks }).click();
    await workbench.getByRole('row').filter({ hasText: 'Subsidiary 50%_A' }).getByRole('button', { name: 'View retained lines and review' }).click();
    const submitPin = workbench.getByRole('button', { name: 'Submit external component' });
    await workbench.locator('[name=pinControl]').selectOption('CONTROLLED');
    await workbench.locator('[name=pinOwnership]').fill('99.999999');
    await workbench.locator('[name=pinReviewed]').check();
    await expect(submitPin).toBeDisabled();
    await workbench.locator('[name=pinOwnership]').fill('100');
    await expect(workbench.locator('[name=pinReviewed]')).not.toBeChecked();
    await workbench.locator('[name=pinReviewed]').check();
    await submitPin.click();
    await expect(target.locator('#components table')).toContainText('Subsidiary 50%_A');
    for (const page of [reference, target]) {
      await page.goto(pinnedUrl);
      await expect(page.locator('#components table')).toContainText('Restricted client');
      await expect(page.locator('#components table')).toContainText('Subsidiary 50%_A');
      await page.mouse.move(0, 0);
    }
    await compare('Components & Intake', 'pins');
    await target.goto(url);
    await target.locator('[name=scopeGroup]').selectOption({ label: 'Controlled entities · TEST-GROUP' });
    await expect(target.locator('[name=scopePeriod] option')).toHaveCount(3);
    await target.locator('[name=scopePeriod]').selectOption({ index: 1 });
    await target.locator('[name=scopeMethod]').selectOption('CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1');
    await target.locator('[name=scopeCurrency]').selectOption('USD');
    await target.locator('[name=scopePolicy]').selectOption({ index: 1 });
    await target.locator('[name=scopeRateSet]').selectOption({ index: 1 });
    await target.locator('[name=scopeRateDate]').fill('2026-06-30');
    await target.locator('[name=scopeRateType]').selectOption('AVERAGE');
    const submitScope = target.getByRole('button', { name: 'Create scope version' });
    await submitScope.click();
    await expect(target.getByText(/direct AVERAGE rate from QAR to USD on 2026-06-30/)).toBeVisible();
    await target.locator('[name=scopeRateType]').selectOption('CLOSING');
    await submitScope.click();
    await expect(target).toHaveURL(/\/consolidation\/scopes\/[a-f0-9-]+$/);
    await expect(target.locator('#run-blocker')).toContainText('reviewed component translation results');
    await expect(target.getByRole('button', { name: 'Calculate consolidation run' })).toHaveCount(0);
    expect(errors).toEqual(['409', '400']);
  } finally { await context.close(); }
});

if (process.env['RUN_MATCH_BROWSER'] === '1') test('Compare intercompany history and review a retained match', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source) throw new Error('Local intercompany fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [];
    const target = await context.newPage(), reference = await context.newPage();
    const url = origin + '/ui/app/consolidation/scopes/' + process.env['INTAKE_FIXTURE_ID'];
    for (const page of [target, reference]) {
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, page === target ? resolve('dist/ui/browser') : resolve(source), origin);
    }
    await target.goto(url);
    if (process.env['REVIEW_RUN'] === '1') {
      const runs = target.locator('#runs');
      await runs.getByRole('button', { name: 'Approve run' }).click();
      await expect(runs.getByRole('table', { name: 'Authoritative consolidated report' })).toContainText('Group-only adjustment');
      const response = target.waitForResponse(r => r.url().endsWith('/run') && r.request().method() === 'POST');
      await runs.getByRole('button', { name: 'Calculate consolidation run' }).click();
      expect((await response).status()).toBe(200);
      await expect(runs.getByRole('button', { name: 'Calculate consolidation run' })).toBeEnabled();
      await runs.getByRole('button', { name: 'Build group deliverable' }).click();
      const delivery = runs.getByRole('row').filter({ hasText: 'Download exact artifact' });
      await expect(delivery).toContainText('BUILT');
      for (const [label, button] of [['Authorized release key', 'Issue exact artifact'], ['Archive reason', 'Archive exact artifact']] as const) {
        await delivery.getByRole('textbox', { name: label, exact: true }).fill('Synthetic review');
        const submit = delivery.getByRole('button', { name: button });
        await expect(submit).toBeDisabled();
        await delivery.getByRole('checkbox').check();
        await submit.click();
      }
      await expect(delivery).toContainText('ARCHIVED');
      for (const page of [target, reference]) {
        await page.goto(url);
        await expect(page.locator('#runs')).toContainText('ARCHIVED');
        await expect(page.locator('#runs tbody').first().locator('tr'), JSON.stringify({ target: page === target, errors })).toHaveCount(1);
        await expect(page.getByRole('table', { name: 'Authoritative consolidated report' }).locator('tbody tr')).toHaveCount(4);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await page.mouse.move(0, 0);
      }
      await compareRegions([{ page: reference }, { page: target }], info)('Consolidation runs & reports', 'runs');
      expect(errors).toEqual([]);
      return;
    }
    const panel = target.locator('#intercompany');
    await panel.getByRole('button', { name: 'Unresolved exceptions' }).click();
    const pending = panel.getByRole('row').filter({ hasText: 'IC-3' });
    await pending.locator('summary').click();
    await expect(pending).toContainText('0.123456');
    const approve = pending.getByRole('button', { name: 'Approve match' });
    await expect(approve).toBeDisabled();
    await pending.getByRole('checkbox').check();
    await approve.click();
    await expect(panel).toContainText('No unresolved exceptions found');
    const form = panel.getByRole('form', { name: 'Record intercompany match' });
    await form.locator('[name=intercompanyNature]').selectOption('RECEIVABLE_PAYABLE');
    await form.locator('[name=sellerMember]').selectOption({ label: 'Restricted client' });
    await form.locator('[name=buyerMember]').selectOption({ label: 'Subsidiary' });
    for (const [name, value] of Object.entries({ intercompanyPeriod: 'H1', intercompanyTransaction: 'IC-4',
      sellerExactAmount: '10', buyerExactAmount: '-10', matchedExactAmount: '9.999999', sellerTaxonomy: 'AR',
      buyerTaxonomy: 'AP', intercompanyEvidence: 'Synthetic invoice' })) await form.locator('[name=' + name + ']').fill(value);
    const submit = form.getByRole('button', { name: 'Submit for independent review' });
    await expect(submit).toBeDisabled();
    await form.locator('[name=intercompanyDifferenceReason]').fill('Partial settlement');
    await form.locator('[name=reviewedIntercompanyMatch]').check();
    await submit.click();
    await expect(panel.locator('table')).toContainText('IC-4');
    for (const page of [reference, target]) {
      await page.goto(url);
      const history = page.locator('#intercompany');
      await history.getByRole('button', { name: 'All matches & history' }).click();
      await expect(history.locator('table')).toContainText('IC-1');
      const row = history.getByRole('row').filter({ hasText: 'IC-4' });
      await row.locator('summary').click();
      await expect(row).toContainText('0.000002');
      await expect(row).toContainText('preparers cannot approve');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
    }
    await compareRegions([{ page: reference }, { page: target }], info)('Intercompany matches & exceptions', 'matches');
    const journals = target.locator('#journals');
    const submitted = journals.getByRole('row').filter({ hasText: 'EJ-006' });
    await submitted.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(submitted).toContainText('Approved ');
    await journals.getByText('Create elimination journal', { exact: true }).click();
    await journals.getByPlaceholder('EJ-001').fill('EJ-007');
    await journals.getByPlaceholder('Working paper or agreement ref').fill('Synthetic adjustment');
    await journals.getByLabel('Currency *').fill('QAR');
    for (const row of [1, 2]) {
      await journals.getByLabel('Journal line ' + row + ' taxonomy code').fill(row === 1 ? 'AR' : 'AP');
      await journals.getByLabel('Journal line ' + row + ' description').fill('Settlement ' + row);
    }
    const submitJournal = journals.getByRole('button', { name: 'Submit journal' });
    await journals.getByLabel('Journal line 1 debit amount').fill('1200.123456');
    await expect(submitJournal).toBeDisabled();
    await journals.getByLabel('Journal line 2 credit amount').fill('1200.123456');
    await submitJournal.click();
    await expect(journals.getByRole('row').filter({ hasText: 'EJ-007' })).toContainText('independent review required');
    for (const page of [reference, target]) {
      await page.reload();
      const row = page.locator('#journals').getByRole('row').filter({ hasText: 'EJ-007' });
      await row.locator('summary').click();
      await expect(row).toContainText('Settlement 2');
      await expect(row).toContainText('123456');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
    }
    await compareRegions([{ page: reference }, { page: target }], info)('Elimination journals', 'journals');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['RUN_ADVANCED_BROWSER'] === '1') test('Compare advanced consolidation schedule review and execution', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source) throw new Error('Local advanced fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [];
    const target = await context.newPage(), reference = await context.newPage();
    const url = origin + '/ui/app/consolidation/advanced/' + process.env['INTAKE_FIXTURE_ID'];
    for (const page of [target, reference]) {
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, page === target ? resolve('dist/ui/browser') : resolve(source), origin);
    }
    await target.goto(url);
    await expect(target.locator('[name=manifest]')).toHaveValue(/reviewedJournals/);
    await expect(target.getByRole('button', { name: 'Run verified execution' })).toHaveCount(0);
    await target.getByRole('table', { name: 'Advanced consolidation schedules' }).getByRole('button', { name: 'Approve context' }).click();
    await target.getByRole('button', { name: 'Run verified execution' }).click();
    await expect(target.getByRole('table', { name: 'Advanced consolidation executions' })).toContainText('Comparative');
    for (const page of [target, reference]) {
      await page.goto(url);
      await expect(page.getByRole('status').filter({ hasText: '1 schedules' })).toContainText('1 approved · 1 executions');
      await expect(page.getByRole('table', { name: 'Advanced consolidation executions' })).toContainText('Comparative');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
    }
    const compare = compareRegions([{ page: reference }, { page: target }], info);
    await compare('Schedules', 'schedules');
    await compare('Verified executions', 'executions');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['RUN_INTERNAL_BROWSER'] === '1') test('Compare internal component submission', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source) throw new Error('Local component fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [];
    const target = await context.newPage(), reference = await context.newPage();
    const url = origin + '/ui/app/consolidation/scopes/' + process.env['INTAKE_FIXTURE_ID'];
    for (const page of [target, reference]) {
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, page === target ? resolve('dist/ui/browser') : resolve(source), origin);
    }
    await target.goto(url);
    const selector = target.locator('select[name=selectedPackage]');
    await expect(selector.locator('option')).toHaveCount(2);
    await selector.selectOption({ index: 1 });
    await target.getByRole('button', { name: 'Submit component', exact: true }).click();
    await expect(target.locator('#components tbody')).toContainText('Digest:');
    for (const page of [target, reference]) {
      await page.goto(url);
      await expect(page.locator('#components tbody')).toContainText('Digest:');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
    }
    const compare = compareRegions([{ page: reference }, { page: target }], info);
    await compare('Components & Intake', 'component');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['PRESENTATION_PACKAGE_ID']) test('Compare draft presentation and whole-unit rounding', async ({ browser }, info) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, source = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !source) throw new Error('Local statement fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const id = process.env['PRESENTATION_PACKAGE_ID'];
    const endpoint = origin + '/api/ui/accounting/packages/' + id + '/presentation';
    const revision = process.env['PRESENTATION_PIN'];
    if (revision) {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url() === endpoint + '/pins/' + revision + '/candidate/prepare' && r.status() === 400) return;
        if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
      });
      await serveBuild(page, resolve('dist/ui/browser'), origin);
      await page.goto(origin + '/ui/app/accounting/packages/' + id);
      if (process.env['CONTENT_REVIEW_BROWSER'] === '1') {
        const review = page.getByRole('region', { name: 'Independent content review' });
        await expect(review).toContainText(revision);
        const submit = review.getByRole('button', { name: 'Record content decision' });
        const record = async () => {
          const posted = page.waitForResponse(r => r.url() === endpoint + '/pins/' + revision + '/content-review' &&
            r.request().method() === 'POST');
          await submit.click();
          expect((await posted).status()).toBe(200);
        };
        await review.getByRole('combobox').selectOption('RETURNED');
        await review.getByRole('textbox').fill('Review disclosure evidence');
        await record();
        await expect(review.getByRole('cell', { name: 'Review disclosure evidence' })).toBeVisible();
        await review.getByRole('combobox').selectOption('APPROVED');
        await record();
        await expect(review).toContainText('Approved: the note, disclosure and equity content');
        await page.reload();
        await expect(review).toContainText('Approved: the note, disclosure and equity content');
        await expect(review.getByRole('row')).toHaveCount(3);
        expect(errors).toEqual([]);
        return;
      }
      const save = page.getByRole('button', { name: 'Save pinned draft' });
      await expect(save).toBeVisible();
      const response = page.waitForResponse(r => r.url() === endpoint + '/pins' && r.request().method() === 'POST');
      await save.click();
      const receipt = await response;
      expect(receipt.status()).toBe(200);
      const pin = await receipt.json();
      expect(pin.revisionId).toBe(revision);
      await expect(page.getByText('Pinned unapproved draft ' + revision, { exact: false })).toBeVisible();
      await page.reload();
      await page.getByRole('button', { name: 'View saved snapshot' }).click();
      const saved = page.getByRole('region', { name: 'Saved snapshot body · immutable revision' });
      const content = page.getByRole('region', { name: 'Independent content review' });
      await expect(content).toContainText('Approved: the note, disclosure and equity content');
      await expect(content).toContainText('Source current');
      await expect(content).toContainText(pin.snapshotSha256Hex);
      await expect(content).toContainText('Check note classification');
      await expect(content.getByRole('button', { name: 'Record content decision' })).toHaveCount(0);
      await expect(saved).toContainText(pin.snapshotSha256Hex);
      await expect(saved).toContainText('UNAPPROVED_DRAFT');
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download saved pdf', exact: true }).click();
      const file = await download;
      expect(file.suggestedFilename()).toBe('auditsphere-statement-presentation-' + id + '-' + revision.replaceAll('-', '') + '.pdf');
      expect((await readFile(await file.path())).subarray(0, 5).toString()).toBe('%PDF-');
      for (const format of ['xlsx', 'docx']) {
        const pending = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download saved ' + format, exact: true }).click();
        const office = await pending;
        expect(office.suggestedFilename()).toBe('auditsphere-statement-presentation-' + id + '-' + revision.replaceAll('-', '') + '.' + format);
        expect((await readFile(await office.path())).readUInt32BE()).toBe(0x504b0304);
      }
      await expect(saved).toContainText('10,000,000,000,000');
      const denied = page.waitForResponse(r => r.url() === endpoint + '/pins/' + revision + '/candidate/prepare');
      await page.getByRole('button', { name: 'Promote exact draft to signing candidate' }).click();
      expect((await denied).status()).toBe(400);
      await expect(page.getByText(/Unresolved checks:.*CASH_FLOW_REQUIRED_SECTIONS/)).toBeVisible();
      expect(errors).toEqual([]);
      return;
    }
    const errors: string[] = [];
    const reference = await context.newPage(), target = await context.newPage();
    for (const page of [reference, target]) {
      page.on('pageerror', e => errors.push(e.name));
      page.on('response', r => {
        if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname.replace(/[a-f0-9-]{36}/gi, '{id}'));
      });
      await serveBuild(page, page === target ? resolve('dist/ui/browser') : resolve(source), origin);
      await page.goto(origin + '/ui/app/accounting/packages/' + id);
      const panel = page.getByRole('region', { name: 'Statement presentation (unapproved draft)' });
      await expect(panel.getByRole('table', { name: 'Statement of financial position' })).toContainText('10,000,000,000,000');
      const refresh = page.waitForResponse(r => r.url() === endpoint);
      await panel.getByRole('button', { name: 'Refresh presentation' }).click();
      expect((await refresh).status()).toBe(200);
      await expect(panel.getByRole('table', { name: 'Statement of changes in equity' })).toContainText(
        page === target ? '10,000,000,000,000' : '9,999,999,999,999');
      await panel.getByText('Presentation checks', { exact: true }).click();
      await expect(panel.getByText(/Failed · CASH_FLOW_BRIDGE/)).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Save pinned draft' })).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.mouse.move(0, 0);
    }
    for (const width of [390, 1440]) {
      const images = [];
      for (const page of [reference, target]) {
        await page.setViewportSize({ width, height: 1600 });
        const table = page.getByRole('table', { name: 'Statement of financial position' });
        await table.evaluate(async element => {
          await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          element.scrollIntoView({ block: 'center', behavior: 'instant' });
          await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        });
        images.push(await table.screenshot({ animations: 'disabled', path: info.outputPath('position-' +
          (page === target ? 'target-' : 'reference-') + width + '.png') }));
      }
      expect(images[0].equals(images[1])).toBe(true);
    }
    // Exercise the display boundary only after the unmodified live comparison.
    const excel = target.getByRole('button', { name: 'Download Excel draft' });
    await expect(excel).not.toHaveAttribute('aria-describedby');
    await target.route(endpoint, async route => {
      const response = await route.fetch();
      const draft = await response.json();
      const rows = draft.statements[0].rows as { kind: string; current: string | null }[];
      const line = rows.find(row => row.kind !== 'HEADING' && row.current !== null);
      if (!line) throw new Error('Missing presentation fixture amount');
      line.current = '-9007199254740993.499999';
      await route.fulfill({ response, json: draft });
    }, { times: 1 });
    const refresh = target.getByRole('button', { name: 'Refresh presentation' });
    await refresh.click();
    await expect(excel).toHaveAccessibleDescription(/current period.*Excel may round amounts longer than 15 digits/);
    await expect(target.locator('#draft-excel-precision')).toBeVisible();
    await refresh.click();
    await expect(target.locator('#draft-excel-precision')).toHaveCount(0);
    await expect(excel).toBeVisible();
    await expect(excel).not.toHaveAttribute('aria-describedby');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['CANDIDATE_PACKAGE']) test('Promote a complete statement and reopen its retained PDF', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['CANDIDATE_PACKAGE']!;
  const draftId = process.env['CANDIDATE_DRAFT']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local candidate fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/accounting/packages/' + id);
    const articles = page.getByRole('article', { name: 'Saved statement presentation draft' });
    await expect(articles).toHaveCount(1);
    const promotion = page.waitForResponse(r => r.url() === origin + '/api/ui/accounting/packages/' + id +
      '/presentation/pins/' + draftId + '/candidate' && r.request().method() === 'POST');
    await articles.getByRole('button', { name: 'Promote exact draft to signing candidate' }).click();
    const controls = page.getByRole('group', { name: 'Statement export' });
    const waitReady = async (name: string) => {
      await expect.poll(async () => {
        const progress = controls.getByRole('button', { name: 'Check progress' });
        if (await progress.isVisible() && await progress.isEnabled()) await progress.click();
        return controls.getByRole('button', { name }).isVisible();
      }, { timeout: 15000 }).toBe(true);
    };
    await waitReady('Confirm promotion');
    await controls.getByRole('button', { name: 'Cancel export' }).click();
    await page.reload();
    await expect(articles).toHaveCount(1);
    await articles.getByRole('button', { name: 'Promote exact draft to signing candidate' }).click();
    await waitReady('Confirm promotion');
    await controls.getByRole('button', { name: 'Confirm promotion' }).click();
    const response = await promotion;
    expect(response.status()).toBe(200);
    const candidate = await response.json();
    expect(candidate.predecessorRevisionId).toBe(draftId);
    await expect(articles).toHaveCount(2);
    await page.reload();
    const published = articles.filter({ hasText: candidate.revisionId });
    await expect(published).toContainText('CANDIDATE · sources current');
    await expect(published.getByRole('button', { name: 'Seal candidate PDF, Word and Excel' })).toBeEnabled();
    await expect(articles.filter({ hasText: draftId })).toContainText('UNAPPROVED_DRAFT');
    await published.getByRole('button', { name: 'View saved snapshot' }).click();
    const saved = page.getByRole('region', { name: 'Saved snapshot body · immutable revision' });
    await expect(saved).toContainText(candidate.snapshotSha256Hex);
    await expect(saved).toContainText('CANDIDATE');
    const download = page.waitForEvent('download');
    await published.getByRole('button', { name: 'Download saved pdf' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('auditsphere-statement-presentation-' + id + '-' + candidate.revisionId.replaceAll('-', '') + '.pdf');
    expect((await readFile(await file.path())).subarray(0, 5).toString()).toBe('%PDF-');
    await published.getByRole('button', { name: 'Seal candidate PDF, Word and Excel' }).click();
    await waitReady('Confirm seal');
    await controls.getByRole('button', { name: 'Cancel export' }).click();
    await page.reload();
    await expect(published).not.toContainText('Three-format composition');
    await published.getByRole('button', { name: 'Seal candidate PDF, Word and Excel' }).click();
    await waitReady('Confirm seal');
    await controls.getByRole('button', { name: 'Confirm seal' }).click();
    await expect(published).toContainText('Three-format composition', { timeout: 20000 });
    await page.reload();
    await expect(published).toContainText(/manifest [a-f0-9]{64}/);
    await expect(published.getByRole('button', { name: 'Use this composition for formal review' })).toBeEnabled();
    await expect(published.getByRole('button', { name: 'Seal candidate PDF, Word and Excel' })).toHaveCount(0);
    await published.getByRole('button', { name: 'Use this composition for formal review' }).click();
    const review = page.getByRole('region', { name: 'Package review decisions' });
    await expect(review).toContainText('Formal review is bound to composition');
    await expect(review.getByRole('combobox', { name: 'Stage', exact: true })).toHaveValue('MANAGEMENT_APPROVAL');
    await expect(review.getByRole('combobox', { name: 'Evidence mode' })).toHaveValue('OFFLINE');
    await review.getByLabel('Evidence reference').fill('Signed management acknowledgement 2029');
    await review.getByRole('button', { name: 'Record decision' }).click();
    const approvals = review.getByRole('row').filter({ hasText: 'MANAGEMENT_APPROVAL' });
    const compositionApproval = approvals.filter({ hasText: 'OFFLINE: Signed management acknowledgement 2029' });
    await expect(compositionApproval).toHaveCount(1);
    await page.reload();
    await expect(approvals.filter({ hasText: 'SIGNED_IN: Figures only' })).toHaveCount(1);
    await expect(compositionApproval.getByRole('cell').nth(1)).toHaveText('approved');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['QUEUE_PACKAGE']) test('Review queue previews only authorized pending packages', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['QUEUE_PACKAGE']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local review fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/accounting/reviews');
    const check = page.getByRole('checkbox', { name: 'Select package ' + id });
    const row = page.getByRole('row').filter({ has: check });
    await expect(row).toContainText('Export fixture');
    await expect(row).toContainText('PARTNER_APPROVAL_REQUIRED');
    await check.check();
    await page.getByRole('button', { name: 'Preview selected' }).click();
    await expect(page.getByText(/Preview: 1 selected package\./)).toContainText('No decision was recorded.');
    await page.getByRole('button', { name: 'Save selection in this tab' }).click();
    await expect(page.getByText(/Selection saved in this tab/)).toBeVisible();
    await page.reload();
    await expect(check).not.toBeChecked();
    await page.getByRole('button', { name: 'Restore saved selection' }).click();
    await expect(check).toBeChecked();
    await page.getByRole('button', { name: 'Refresh queue' }).click();
    await expect(check).not.toBeChecked();
    await row.getByRole('link', { name: 'Open package' }).click();
    await expect(page).toHaveURL(origin + '/ui/app/accounting/packages/' + id);
    await expect(page.getByRole('region', { name: 'Package review decisions' })).toContainText('Accounting review 2029');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['CLIENT_PACKAGE']) test('Client reviews sealed package and recovers a lost decision response', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['CLIENT_PACKAGE']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local portal fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    const login = await context.request.post(origin + '/api/v1/portal/auth/login', { headers: { origin },
      data: { email: process.env['SEALED_COMPARATIVE'] === '1' ? 'director@example.test' : 'management@example.test', password: process.env['CLIENT_FIXTURE_PASSWORD'], code: nextClientCode(process.env['CLIENT_FIXTURE_KEY']!) }, maxRedirects: 0 });
    expect(login.status()).toBe(201);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/portal/accounting/packages/' + id);
    const report = page.getByRole('region', { name: 'Report awaiting your approval' });
    await expect(report).toBeVisible();
    const download = page.waitForEvent('download');
    await report.getByRole('button', { name: 'Download the report PDF' }).click();
    const pdf = await download;
    const { createHash } = await import('node:crypto');
    await expect(report).toContainText(createHash('sha256').update(await readFile(await pdf.path())).digest('hex'));
    const save = page.getByRole('button', { name: 'Record decision' });
    await expect(save).toBeDisabled();
    await page.getByLabel('Evidence reference').fill('Reviewed QAR report');
    await page.getByRole('checkbox', { name: /I reviewed this exact report/ }).check();
    let committed = false;
    await page.route(origin + '/api/ui/portal/accounting/packages/' + id + '/decision', async route => {
      const response = await route.fetch();
      committed = response.status() === 200;
      await route.abort('connectionreset');
    }, { times: 1 });
    await save.click();
    await expect(page.getByRole('button', { name: 'Check saved decision' })).toBeVisible();
    expect(committed).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Check saved decision' }).click();
    await expect(page.getByText(/Saved APPROVED decision confirmed/)).toBeVisible();
    await expect(save).toHaveCount(0);
    const logout = page.waitForResponse(r => r.url() === origin + '/api/v1/portal/auth/logout');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    expect((await logout).status()).toBe(201);
    await expect(page.getByRole('heading', { name: 'Access unavailable' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['PACKAGE_TEXT_HASH']) test('Download canonical package text from the staff workspace', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['INTAKE_FIXTURE_ID']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local package fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/accounting/packages/' + id);
    const panel = page.getByRole('region', { name: 'Deterministic package artifact' });
    await expect(panel).toContainText(process.env['PACKAGE_TEXT_HASH']!);
    await panel.getByText('View canonical artifact text').click();
    await expect(panel.locator('pre')).toContainText('Package ID: ' + id);
    const pending = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Download artifact', exact: true }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe('auditsphere-financial-package-' + id + '-r1.txt');
    const bytes = await readFile(await download.path());
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(process.env['PACKAGE_TEXT_HASH']);
    const hashes = JSON.parse(process.env['PACKAGE_EXPORT_HASHES']!) as Record<string, string>;
    for (const [format, name] of [['xlsx', 'Download workbook'], ['xlsx-controlled', 'Download controlled workbook'],
      ['docx', 'Download Word document'], ['pdf', 'Download PDF']] as const) {
      const next = page.waitForEvent('download');
      await panel.getByRole('button', { name, exact: true }).click();
      const file = await next;
      expect(createHash('sha256').update(await readFile(await file.path())).digest('hex')).toBe(hashes[format]);
    }
    await expect(panel.getByRole('status')).toContainText('Artifact download started');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['FIGURES_PACKAGE']) test('Client acknowledges figures before a report is sealed', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['FIGURES_PACKAGE']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local portal fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    const login = await context.request.post(origin + '/api/v1/portal/auth/login', { headers: { origin },
      data: { email: 'figures@example.test', password: process.env['CLIENT_FIXTURE_PASSWORD'], code: nextClientCode(process.env['CLIENT_FIXTURE_KEY']!) }, maxRedirects: 0 });
    expect(login.status()).toBe(201);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/portal/accounting/packages/' + id);
    await expect(page.getByText(/No sealed report has been issued/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download the report PDF' })).toHaveCount(0);
    await expect(page.getByRole('table')).toContainText('ASSETS');
    const save = page.getByRole('button', { name: 'Record decision' });
    await page.getByLabel('Evidence reference').fill('Figures only');
    await expect(save).toBeDisabled();
    await page.getByRole('checkbox', { name: /I reviewed this exact package/ }).check();
    await save.click();
    await expect(page.getByText('Management decision recorded for this exact package.')).toBeVisible();
    await page.reload();
    await expect(page.getByText(/No sealed report has been issued/)).toBeVisible();
    await expect(save).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['PRIOR_PACKAGE']) test('Review comparative package from the staff workspace', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['INTAKE_FIXTURE_ID']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local package fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/accounting/packages/' + id);
    const link = page.getByRole('link', { name: 'Review comparative package and its cash-flow sources' });
    await expect(link).toBeVisible();
    for (const year of ['2029', '2025'])
      await expect(page.getByRole('columnheader', { name: 'As at 31 December ' + year }).first()).toBeVisible();
    const pin = page.getByRole('button', { name: 'Save pinned draft' });
    if (process.env['COMPARATIVE_APPROVED'] === 'true') {
      await pin.click();
      const saved = page.getByRole('article', { name: 'Saved statement presentation draft' });
      await expect(saved).toContainText('sources current');
      await expect(saved).toContainText('comparative basis AS_REPORTED');
      await saved.getByRole('button', { name: 'View saved snapshot' }).click();
      await expect(page.getByText('Saved snapshot hash', { exact: false })).toBeVisible();
    } else await expect(pin).toHaveCount(0);
    await link.click();
    await expect(page).toHaveURL(origin + '/ui/app/accounting/packages/' + process.env['PRIOR_PACKAGE']);
    await expect(link).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['SIBLING_PRIOR']) test('Sibling package access follows both staff grants', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['INTAKE_FIXTURE_ID']!;
  const prior = process.env['SIBLING_PRIOR']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local package fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    const response = page.waitForResponse(r => r.url() === origin + '/api/ui/accounting/packages/' + id);
    await page.goto(origin + '/ui/app/accounting/packages/' + id);
    const link = page.getByRole('link', { name: 'Review comparative package and its cash-flow sources' });
    if (process.env['SIBLING_REVOKED'] === 'true') {
      expect((await response).status()).toBe(403);
      await expect(page.getByRole('alert').first()).toBeVisible();
      await expect(link).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(prior);
      await expect(page.getByRole('button', { name: 'Save pinned draft' })).toHaveCount(0);
    } else {
      expect((await response).status()).toBe(200);
      for (const year of ['2031', '2030'])
        await expect(page.getByRole('columnheader', { name: 'As at 31 December ' + year }).first()).toBeVisible();
      await link.click();
      await expect(page.getByRole('heading', { name: prior })).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['PLANNING_FIXTURE']) test('Native reviewed period materiality receipt', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!, id = process.env['INTAKE_FIXTURE_ID']!;
  const mapping = process.env['INTAKE_MAPPING_ID']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !mapping || !id) throw new Error('Local planning fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('response', response => {
      if (response.url().startsWith(origin + '/api/ui/engagements/' + id + '/') && response.status() >= 400) {
        errors.push(String(response.status()));
      }
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/engagements/' + id + '/audit-plan');
    const picker = page.locator('select[name="materialityContext"]');
    await expect(picker).toBeVisible({ timeout: 15000 });
    const selected = page.waitForResponse(r => r.url().endsWith('/audit-plan?mappingId=' + mapping));
    await picker.selectOption(mapping);
    expect((await selected).status()).toBe(200);
    await expect(picker).toHaveValue(mapping);
    const profit = process.env['RUN_PERIOD_PROFIT'] === '1';
    if (profit) {
      await page.locator('select[name="option"]').selectOption('PROFIT_BEFORE_TAX|');
      await page.locator('input[name="rate"]').fill('5');
      await page.getByRole('button', { name: 'Add one-off profit adjustment' }).click();
      const row = page.getByRole('group', { name: 'One-off profit adjustment 1' });
      await row.getByLabel('Description').fill('Exceptional income');
      await row.getByLabel('Signed amount').fill('-100');
      await row.getByLabel('Reason').fill('Exclude exceptional income');
    } else {
      await page.locator('select[name="option"]').selectOption('TOTAL_ASSETS|');
    }
    await expect(page.getByLabel('Performance materiality (% of overall)')).toHaveValue('75');
    await expect(page.getByLabel('Clearly trivial threshold (% of overall)')).toHaveValue('5');
    await page.getByLabel('Rationale for the benchmark').fill('Native reviewed period context');
    await page.getByRole('button', { name: 'Preview materiality calculation' }).click();
    const preview = page.getByRole('region', { name: 'Exact planning preview' });
    for (const term of ['overall materiality', 'performance materiality', 'clearly trivial threshold']) {
      await expect(preview.getByText('Resulting ' + term, { exact: true })).toBeVisible();
    }
    if (profit) {
      await expect(preview).toContainText('-100.000000 QAR');
      await expect(preview).toContainText('Exclude exceptional income');
      await expect(preview).toContainText('499999999995.000000 QAR');
    } else await expect(preview).toContainText('100000000000.000000 QAR');
    await expect(preview).toContainText(mapping);
    const commit = preview.getByRole('button', { name: 'Confirm reviewed planning action' });
    await expect(commit).toBeDisabled();
    await preview.getByRole('checkbox').check();
    await commit.click();
    await expect(page.getByRole('region', { name: 'Verified planning receipt' })).toContainText('CALCULATE_MATERIALITY');
    await page.reload();
    await expect(page.locator('body')).toContainText('Native reviewed period context');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['STATEMENT_PREPARE_STAGE']) test('Cancel a prepared statement before publication', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local statement fixture required');
  const id = process.env['INTAKE_FIXTURE_ID'];
  const revision = process.env['PRESENTATION_PIN'];
  const save = process.env['STATEMENT_PREPARE_STAGE'] === 'save';
  const ready = save || process.env['STATEMENT_PREPARE_STAGE'] === 'ready';
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: ready ? 390 : 1440, height: 900 } });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    const endpoint = origin + '/api/ui/accounting/packages/' + id + '/presentation/pins/' + revision + '/artifacts';
    page.on('pageerror', e => errors.push(e.name));
    let publications = 0;
    page.on('request', req => { if (req.url() === endpoint) publications++; });
    page.on('response', r => { if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status())); });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/accounting/packages/' + id);
    const pin = page.getByRole('article', { name: 'Saved statement presentation draft' }).filter({ hasText: revision });
    await pin.getByRole('button', { name: 'Render and save xlsx', exact: true }).click();
    const controls = page.getByRole('group', { name: 'Statement export' });
    await expect(controls).toContainText(revision!);
    if (!ready) {
      await expect(page.getByText(/XLSX queued or rendering/)).toBeVisible();
      const poll = page.waitForResponse(r => r.url() === endpoint + '/prepare');
      await controls.getByRole('button', { name: 'Check progress' }).click();
      expect((await poll).status()).toBe(200);
    } else {
      await expect(controls.getByRole('button', { name: 'Save and download' })).toBeVisible();
    }
    expect(publications).toBe(0);
    if (save) {
      const pending = page.waitForEvent('download');
      await controls.getByRole('button', { name: 'Save and download' }).click();
      const file = await pending;
      expect((await readFile(await file.path())).readUInt32BE()).toBe(0x504b0304);
      await expect(pin.getByRole('button', { name: 'Download saved xlsx' })).toBeEnabled();
      expect(publications).toBe(1);
      expect(errors).toEqual([]);
      return;
    }
    await controls.getByRole('button', { name: 'Cancel export' }).click();
    await expect(controls).toHaveCount(0);
    await expect(page.getByText(/Export canceled/)).toBeVisible();
    await expect(pin.getByRole('button', { name: 'Render and save xlsx' })).toBeEnabled();
    expect(publications).toBe(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['LAYOUT_CLIENT']) test('Oversized statement layout stays editable before submission', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local layout fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('response', response => { if (response.status() >= 400) errors.push(String(response.status())); });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/accounting/clients/' + process.env['LAYOUT_CLIENT'] + '/statement-layouts');
    const form = page.getByRole('region', { name: 'Typed statement layout editor' });
    const large = page.getByRole('button', { name: /Large layout · v1 · VALIDATED/ });
    await large.click();
    const lastLabel = form.getByLabel('Label', { exact: true }).last();
    await expect(lastLabel).toHaveValue('POSITION599');
    await lastLabel.fill('Reviewed final balance');
    await form.getByRole('checkbox', { name: /I reviewed these exact/ }).check();
    await form.getByRole('button', { name: 'Save reviewed draft' }).click();
    await expect(page.getByRole('region', { name: 'Retained statement layout result' })).toContainText('Layout draft retained');
    await page.getByRole('button', { name: 'Acknowledge exact retained result' }).click();
    await expect(lastLabel).toHaveValue('Reviewed final balance');
    await page.reload();
    await large.click();
    await expect(lastLabel).toHaveValue('Reviewed final balance');
    await page.getByRole('button', { name: /Annual accounts · v2 · VALIDATED/ }).click();
    await expect(page.getByRole('region', { name: 'Selected statement layout' })).toContainText('VALIDATED · 2 lines');
    await expect(form.getByRole('textbox', { name: 'Code', exact: true }).last()).toHaveValue('TOTAL');
    const references = Array.from({ length: 500 }, (_, i) => String(i).padStart(22, 'A')).join(',');
    for (let i = 0; i < 10; i++) {
      await form.getByRole('button', { name: 'Add typed line' }).click();
      const row = form.getByRole('group', { name: 'Line ' + (i + 3), exact: true });
      await row.getByRole('textbox', { name: 'Code', exact: true }).fill('GROUP' + i);
      await row.getByRole('textbox', { name: 'Label', exact: true }).fill('Group ' + i);
      await row.getByRole('combobox', { name: 'Kind' }).selectOption('SUM_CHILD_LINES');
      await row.getByRole('textbox', { name: /Child line codes/ }).fill(references);
    }
    const review = form.getByRole('checkbox', { name: /I reviewed these exact/ });
    const save = form.getByRole('button', { name: 'Save reviewed draft' });
    await review.check();
    await expect(form.getByRole('alert')).toContainText('120,000-character save limit');
    await expect(save).toBeDisabled();
    await form.getByRole('button', { name: 'Remove line' }).last().click();
    await expect(form.getByRole('alert')).toHaveCount(0);
    await expect(form.getByLabel('Label', { exact: true }).last()).toHaveValue('Group 8');
    await expect(review).not.toBeChecked();
    await review.check();
    await expect(save).toBeEnabled();
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['RUN_TRANSLATION_BROWSER']) test('Translate an approved component', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Expected local consolidation fixture');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [];
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.name));
    page.on('console', message => { if (message.type() === 'error') errors.push('console error'); });
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    await page.goto(origin + '/ui/app/consolidation/scopes/' + process.env['INTAKE_FIXTURE_ID']);
    const reviewRunId = process.env['TRANSLATED_RUN_ID'];
    if (reviewRunId) {
      const runs = page.locator('#runs');
      const report = runs.getByRole('table', { name: 'Authoritative consolidated report' });
      const approve = runs.getByRole('button', { name: 'Approve run' });
      await expect(approve).toBeVisible();
      await expect(report).toHaveCount(0);
      const response = page.waitForResponse(r => r.url().endsWith('/runs/' + reviewRunId + '/approve') && r.request().method() === 'POST');
      await approve.click();
      expect((await response).status()).toBe(200);
      const verifyReport = async (table: Locator) => {
        await expect(table.getByRole('row').filter({ hasText: 'CTA_RESERVE' })).toContainText('-0.207250');
        await expect(table.getByRole('row').filter({ hasText: 'Group-only adjustment' })).toHaveCount(2);
        await expect(table).toContainText('2.747250');
        await expect(table).toContainText('-0.100000');
      };
      await verifyReport(report);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(origin + '/ui/app/consolidation');
      const summary = page.locator('#group-report table').filter({ hasText: 'CTA_RESERVE' });
      await verifyReport(summary);
      await expect(summary.locator('tfoot')).toContainText('0.000000');
      expect(errors).toEqual([]);
      return;
    }
    await page.getByRole('button', { name: 'Open translation' }).click();
    const panel = page.getByRole('region', { name: 'Component translation' });
    const opening = process.env['TRANSLATION_OPENING'];
    if (opening) {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(panel.getByText('Approved prior run', { exact: false })).toContainText(opening);
        const source = process.env['TRANSLATION_SOURCE'];
        if (!source) throw new Error('Missing prior translation digest in fixture.');
        await expect(panel.getByText('Prior translation digest', { exact: false })).toContainText(source);
        await expect(panel.getByText('Prior component', { exact: false })).toContainText('Closing reserve 0.000000 USD');
        await expect(panel).toContainText('Opening reserve 0.000000');
        await expect(panel).toContainText('Closing reserve 0.000000 USD');
        await expect(panel.getByRole('table')).toContainText('0.275000');
        await expect(panel.getByRole('checkbox')).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      }
      if (process.env['RUN_TRANSLATION_BROWSER'] === 'maker') {
        const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Close translation' }) });
        await row.getByRole('button', { name: 'Correct source' }).click();
        await page.getByRole('link', { name: 'Open the authorized new-scope correction handoff' }).click();
        const load = page.getByRole('button', { name: 'Load original translation settings' });
        await expect(load).toBeVisible();
        const handoff = page.url();
        await page.goto(origin + '/ui/app/consolidation');
        await page.locator('[name=scopeGroup]').selectOption(process.env['TRANSLATION_GROUP_ID']!);
        const period = page.locator('[name=scopePeriod]');
        const successor = period.locator('option').filter({ hasText: 'H2-PERIOD' });
        await expect(successor).toHaveCount(1);
        await period.selectOption((await successor.getAttribute('value'))!);
        await page.locator('[name=scopeMethod]').selectOption('CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1');
        await expect(page.locator('[name=scopeCurrency]')).not.toContainText('USD');
        await page.getByRole('button', { name: 'Next policy page' }).click();
        await expect(page.getByRole('button', { name: 'Next policy page' })).toBeDisabled();
        await page.locator('[name=scopeCurrency]').selectOption('USD');
        const policy = page.locator('[name=scopePolicy]');
        const prior = page.locator('[name=priorScope]');
        const original = process.env['TRANSLATION_POLICY_ID']!;
        const set = page.locator('[name=scopeRateSet]');
        await policy.selectOption(original);
        await page.locator('[name=scopeOpeningBasis]').selectOption('PRIOR');
        await prior.selectOption({ index: 1 });
        await expect(page.getByText(opening, { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Next rate set page' }).click();
        await expect(page.getByRole('button', { name: 'Next rate set page' })).toBeDisabled();
        await expect(policy).toHaveValue(original);
        await expect(page.getByText(opening, { exact: true })).toBeVisible();
        await set.selectOption(process.env['TRANSLATION_SET_ID']!);
        await policy.selectOption({ label: 'USD-ALTERNATE · QAR → USD' });
        await expect(page.getByText(opening, { exact: true })).toHaveCount(0);
        await expect(prior.locator('option')).toHaveCount(1);
        await expect(page.getByText('No eligible opening run is available for this period and translation policy.')).toBeVisible();
        await policy.selectOption(original);
        await expect(prior).toHaveValue('');
        await expect(prior.locator('option')).toHaveCount(2);
        await page.getByRole('button', { name: 'Previous policy page' }).click();
        await expect(page.locator('[name=scopeCurrency]')).toHaveValue('');
        await expect(set).toHaveValue(process.env['TRANSLATION_SET_ID']!);
        await page.goto(handoff);
        await page.getByRole('button', { name: 'Load original translation settings' }).click();
        await expect(page.locator('[name=scopeCurrency]')).toHaveValue('USD');
        await expect(page.locator('[name=scopeRateDate]')).toHaveValue('2026-12-31');
        await expect(page.locator('[name=scopeRateType]')).toHaveValue('CLOSING');
        await expect(page.getByText(opening, { exact: true })).toBeVisible();
        await expect(policy).toHaveValue(original);
        await expect(set).toHaveValue(process.env['TRANSLATION_SET_ID']!);
        await expect(policy.locator('option')).toHaveCount(2);
        await expect(set.locator('option')).toHaveCount(2);
        await expect(page.getByRole('button', { name: 'Next policy page' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Next rate set page' })).toHaveCount(0);
        await page.getByRole('button', { name: 'Create scope version' }).click();
        await expect(page).toHaveURL(/\/consolidation\/scopes\/[0-9a-f-]{36}$/i);
        await expect(page.getByRole('link', { name: 'Prior scope', exact: true })).toBeVisible();
        await expect(page.locator('dt', { hasText: 'Correction source scope' })).toBeVisible();
        await page.reload();
        await expect(page.getByText(process.env['INTAKE_FIXTURE_ID']!, { exact: true })).toBeVisible();
        await expect(page.getByText(opening, { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Calculate consolidation run' })).toHaveCount(0);
      }
      expect(errors).toEqual([]);
      return;
    }
    const maker = process.env['RUN_TRANSLATION_BROWSER'] === 'maker';
    if (maker) {
      const calculate = panel.getByRole('button', { name: 'Preview translation' });
      await expect(calculate).toBeDisabled();
      await panel.getByLabel('Historical rate for CAP').selectOption('HISTORICAL/2025-11-01');
      await panel.getByLabel('Evidence for CAP').fill('Share issue date');
      await panel.getByLabel('Transaction or average rate for SALES').selectOption('TRANSACTION/2026-03-31');
      const evidence = panel.getByLabel('Evidence for SALES');
      await evidence.fill('Initial basis');
      await calculate.click();
      await panel.getByRole('checkbox').check();
      await evidence.fill('Invoice issued on 31 March');
      await expect(panel.getByRole('checkbox')).toHaveCount(0);
      await calculate.click();
    }
    await expect(panel).toContainText(maker ? 'Closing reserve -0.167250 USD' : 'Closing reserve -0.207250 USD');
    await expect(panel.getByRole('table')).toContainText(maker ? 'Invoice issued on 31 March' : 'Policy permits average for uniform H1 sales');
    await expect(panel.getByRole('table')).toContainText(maker ? '-1.080000' : '-1.040000');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
    const action = panel.getByRole('button', { name: maker ? 'Submit translation' : 'Approve translation' });
    await expect(action).toBeDisabled();
    await panel.getByRole('checkbox').check();
    await action.click();
    await expect(panel.getByRole('status')).toHaveText(maker ? 'Translation submitted' : 'Translation approved');
    await expect(panel.getByRole('checkbox')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Approve translation' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

if (process.env['NEXT_PERIOD_ID']) test('Roll forward a reviewed group', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN']!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Local group fixture required');
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US' });
  try {
    expect((await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 })).status()).toBe(302);
    const errors: string[] = [];
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.name));
    page.on('response', r => {
      if (r.url().startsWith(origin + '/api/ui/') && r.status() >= 400) errors.push(String(r.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    const correction = process.env['CORRECTION_SOURCE_ID'];
    const groupId = process.env['INTAKE_FIXTURE_ID']!;
    const query = correction ? '?' + new URLSearchParams({ correctionScopeId: correction,
      correctionGroupId: groupId, correctionComponentId: process.env['CORRECTION_PIN_ID']! }) : '';
    const selectInputs = async () => {
      await page.locator('[name=scopePeriod]').selectOption(process.env['NEXT_PERIOD_ID']!);
      await page.locator('[name=scopeMethod]').selectOption('FULLY_OWNED_SAME_CURRENCY');
      await page.locator('[name=scopeCurrency]').selectOption('QAR');
    };
    await page.goto(origin + '/ui/app/consolidation');
    await page.locator('[name=scopeGroup]').selectOption(groupId);
    if (correction) {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('[name=scopePeriod] option')).toHaveCount(501);
      await page.getByRole('button', { name: 'Next period page' }).click();
      await expect(page.getByText('Reporting periods · page 2', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Next period page' })).toBeDisabled();
      await selectInputs();
      await expect(page.getByText(/No matching opening on this page/)).toBeVisible();
      await expect(page.locator('[name=scopeOpeningBasis] option[value=PRIOR]')).toHaveJSProperty('disabled', true);
      await page.getByRole('button', { name: 'Next opening page' }).click();
      await expect(page.getByText('Approved openings · page 2', { exact: true })).toBeVisible();
      await expect(page.locator('[name=scopePeriod]')).toHaveValue(process.env['NEXT_PERIOD_ID']!);
      await expect(page.locator('[name=scopeCurrency]')).toHaveValue('QAR');
      await expect(page.locator('[name=scopeMethod]')).toHaveValue('FULLY_OWNED_SAME_CURRENCY');
      await page.locator('[name=scopeOpeningBasis]').selectOption('PRIOR');
      await page.locator('[name=priorScope]').selectOption(process.env['PRIOR_SCOPE_ID']!);
      await expect(page.getByText(process.env['OPENING_HASH']!, { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Previous period page' }).click();
      await expect(page.getByText('Reporting periods · page 1', { exact: true })).toBeVisible();
      await expect(page.locator('[name=scopePeriod]')).toHaveValue('');
      await expect(page.getByText(process.env['OPENING_HASH']!, { exact: true })).toHaveCount(0);
      await page.goto(origin + '/ui/app/consolidation' + query);
      await expect(page.getByText(/Keep the original opening run/)).toBeVisible();
      await expect(page.locator('[name=scopePeriod] option')).toHaveCount(2);
      await expect(page.getByRole('button', { name: 'Next period page' })).toHaveCount(0);
    }
    await selectInputs();
    await page.locator('[name=scopeOpeningBasis]').selectOption('PRIOR');
    if (correction) await expect(page.locator('[name=priorScope] option:not([value=""])')).toHaveCount(1);
    await page.locator('[name=priorScope]').selectOption(process.env['PRIOR_SCOPE_ID']!);
    const hash = process.env['OPENING_HASH']!;
    await expect(page.getByText(hash, { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    let submitted = 0;
    let committedId = '';
    if (correction) {
      await page.route(origin + '/api/ui/consolidation/scopes', async route => {
        submitted++;
        const response = await route.fetch();
        if (response.status() === 200) committedId = (await response.json()).value;
        await route.abort('connectionreset');
      });
    }
    await page.getByRole('button', { name: 'Create scope version' }).click();
    if (correction) {
      const check = page.getByRole('button', { name: /Re-read this group’s saved scope versions/ });
      await expect(check).toBeVisible();
      expect(committedId).toBeTruthy();
      await check.click();
      await expect(page).toHaveURL(new RegExp('/consolidation/scopes/' + committedId + '$'));
      expect(submitted).toBe(1);
    }
    const link = page.getByRole('link', { name: 'Prior scope', exact: true });
    await expect(link).toHaveAttribute('href', new RegExp('/consolidation/scopes/' + process.env['PRIOR_SCOPE_ID'] + '$'));
    await page.reload();
    await expect(page.getByText(hash, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Calculate consolidation run' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

// The separate statement-candidate fixture supplies the independent reviewer session.
if (process.env['INTERNAL_REVIEW_FIXTURE']) test('Review a selected internal package and enforce independent component approval', async ({ browser }) => {
  const origin = process.env['INTAKE_FIXTURE_ORIGIN'], scope = process.env['INTAKE_FIXTURE_ID'];
  const session = process.env['INTERNAL_REVIEW_FIXTURE']?.split(';')[0]?.split('=')[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !scope || !session) throw new Error('Local review fixture required');
  const approve = process.env['INTERNAL_APPROVE'] === '1';
  const returned = process.env['INTERNAL_RETURNED'] === '1';
  const xsrf = process.env['INTERNAL_REVIEW_FIXTURE']?.split('; ').find(x => x.startsWith('XSRF-TOKEN='))?.slice(11);
  if (!xsrf) throw new Error('Missing synthetic reviewer fixture');
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: session, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'XSRF-TOKEN', value: xsrf, url: origin, sameSite: 'Lax' }]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('response', response => {
      if (response.url().startsWith(origin + '/api/ui/') && (!response.ok() || (!approve || !response.url().endsWith('/approve')) && response.request().method() !== 'GET'))
        errors.push(String(response.status()));
    });
    await serveBuild(page, resolve('dist/ui/browser'), origin);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(origin + '/ui/app/consolidation/scopes/' + scope);
      const report = process.env['INTERNAL_REPORT'];
      if (report?.startsWith('mixed')) {
        const panel = page.locator('#intercompany');
        const summary = panel.locator('summary').filter({ hasText: 'IC-2029' });
        if (report === 'mixed') {
          await summary.click();
          await expect(panel.locator('details[open]').getByText('9.753088', { exact: true })).toBeVisible();
          await expect(panel.getByText(/gross unmatched exposure across 1 matches/)).toContainText('9.753088');
          await expect(panel.getByText('Retained unmatched balance')).toBeVisible();
          await expect(panel.getByRole('button', { name: 'Approve match' })).toHaveCount(0);
        } else {
          await expect(panel.getByText(/Current access to every internal package/)).toBeVisible();
          await expect(summary).toHaveCount(0);
          await expect(panel.getByRole('button', { name: 'All matches & history' })).toHaveCount(0);
        }
        continue;
      }
      if (report) {
        const table = page.getByRole('table', { name: 'Authoritative consolidated report' });
        const archived = page.getByRole('row').filter({ hasText: 'ARCHIVED' });
        await expect(archived).toHaveCount(1);
        const link = archived.getByRole('link', { name: 'Download exact artifact' });
        if (report === 'current') {
          await expect(link).toBeVisible();
          const response = await context.request.get(new URL((await link.getAttribute('href'))!, origin).href);
          expect(response.status()).toBe(200);
          expect((await response.json()).components[0].sourceType).toBe('INTERNAL_PACKAGE');
          await expect(table.getByRole('row').filter({ hasText: 'CASH' })).toContainText('140.00');
          await expect(table.getByRole('row').filter({ hasText: 'SALES' })).toContainText('-40.00');
          await expect(page.getByRole('button', { name: 'Build group deliverable' })).toBeEnabled();
        } else {
          await expect(archived).toContainText('Current access to every internal package');
          await expect(link).toHaveCount(0);
          await expect(page.getByText(/Report evidence is stale/)).toBeVisible();
          await expect(table).toHaveCount(0);
          await expect(page.getByRole('button', { name: 'Build group deliverable' })).toHaveCount(0);
        }
        continue;
      }
      const row = page.locator('#components tbody tr');
      await expect(row).toContainText('Check the current package');
      await row.getByRole('button', { name: 'Check package reviews' }).click();
      await expect(row).toContainText(process.env['INTERNAL_RETURNED'] === '1' ? 'approval of the exact package' : 'reviews are current');
      const button = row.getByRole('button', { name: 'Approve', exact: true });
      if (returned) await expect(button).toBeDisabled();
      else await expect(button).toBeEnabled();
      if (approve && width === 390) {
        await button.click();
        await expect(row).toContainText('Approved ');
        await page.reload();
        await expect(row).toContainText('Approved ');
        await expect(button).toHaveCount(0);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

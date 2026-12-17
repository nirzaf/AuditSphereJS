import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';
import { readFile } from 'node:fs/promises';

test('Record offline partial management evidence once and recover the retained receipt', async ({ browser }) => {
  const origin = process.env['JOURNAL_MANAGEMENT_ORIGIN'];
  const id = process.env['JOURNAL_MANAGEMENT_ID'];
  const cookie = process.env['JOURNAL_MANAGEMENT_STAFF_COOKIE']?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || !cookie) throw new Error('Isolated journal management fixture required.');
  const api = origin + '/api/ui/accounting/journals/' + id + '/management';
  const build = resolve('dist/ui/browser');
  const instructions = api.replace(/\/management$/, '/workspace/instructions');
  const directInstructions=api.replace(/\/management$/,'/instructions');
  const exportRequested = process.env['RUN_JOURNAL_INSTRUCTIONS_BROWSER'] === '1';
  const reason = 'Partially accepted treatment, recorded as offline evidence.';
  const evidence = 'Synthetic offline management meeting reference';
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    const session = await context.request.get(origin + '/api/ui/session', { maxRedirects: 0 });
    expect(session.status()).toBe(200);
    const actor = await session.json();
    expect(actor.staff).toBe(true);
    const initial = await context.request.get(api, { maxRedirects: 0 });
    expect(initial.status()).toBe(200);
    const before = await initial.json();
    expect(before).toMatchObject({ journalId: id, status: 'Draft', evidenceMode: 'OFFLINE', canDecide: true, management: null });
    await context.route('**/*', async route => {
      const request = route.request();
      const address = new URL(request.url());
      if (address.origin !== origin || (request.method() !== 'GET' && (request.method() !== 'POST' ||
          ![api, api + '/preview', ...(exportRequested ? [instructions,directInstructions] : [])].includes(request.url())))) return route.abort();
      if (!address.pathname.startsWith('/ui/')) return route.continue();
      const files = resolve(build, request.isNavigationRequest() ? 'index.html' : address.pathname.slice(4));
      return files.startsWith(build + sep) ? route.fulfill({ path: files }) : route.abort();
    });
    const page = await context.newPage();
    const posts: string[] = [];
    page.on('request', req => { if (req.method() === 'POST' && req.url().startsWith(api)) posts.push(req.url()); });
    await page.goto(origin + '/ui/app/accounting/journals/' + id + '/management');
    await page.getByRole('combobox', { name: 'Management disposition', exact: true }).selectOption('PARTIAL');
    await page.getByLabel('Management response rationale').fill(reason);
    await page.getByLabel('Management response evidence reference').fill(evidence);
    const previewing = page.waitForResponse(r => r.url() === api + '/preview' && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Preview management response' }).click();
    expect((await previewing).ok()).toBe(true);
    const seen = page.getByRole('region', { name: 'Management disposition preview' });
    await expect(seen).toContainText('PARTIAL · OFFLINE');
    await seen.getByRole('checkbox').check();
    let saved: { action: { requestId: string; requestHash: string }; management: { id: string } } | undefined;
    await page.route(api, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      try {
        expect(route.request().postDataJSON()).toMatchObject({ decision: 'PARTIAL', reason, evidenceReference: evidence, reviewed: true,
          reviewBasis: before.reviewBasis });
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        expect(response.ok()).toBe(true);
        saved = (await response.json()).value;
        expect(saved).toMatchObject({
          action: { actorId: actor.userId, oldRevision: before.revision, newRevision: before.revision, oldStatus: 'Draft', newStatus: 'Draft' },
          management: { decision: 'PARTIAL', evidenceMode: 'OFFLINE', journalRevision: before.revision, decidedByUserId: null, evidenceReference: evidence },
        });
      } finally { await route.abort(); }
    });
    await seen.getByRole('button', { name: 'Record reviewed management response' }).click();
    const pending = page.getByRole('region', { name: 'Pending management response' });
    await expect(pending).toBeVisible();
    await expect.poll(() => Boolean(saved)).toBe(true);
    const recovery = page.waitForResponse(r => r.request().method() === 'GET' && r.url() ===
      api + '/receipts/' + saved!.action.requestId + '?requestHash=' + saved!.action.requestHash);
    await pending.getByRole('button', { name: 'Check retained management receipt' }).click();
    expect((await recovery).ok()).toBe(true);
    await expect(page.getByRole('region', { name: 'Recovered management receipt' })).toContainText('PARTIAL · OFFLINE');
    await pending.getByRole('button', { name: 'Acknowledge retained management receipt' }).click();
    await expect(page.getByRole('region', { name: 'Persisted management response' })).toContainText(evidence);
    const after = await context.request.get(api, { maxRedirects: 0 });
    expect(after.status()).toBe(200);
    expect(await after.json()).toMatchObject({ journalId: id, status: 'Draft', revision: before.revision, datasetDigest: before.datasetDigest,
      lines: before.lines, canDecide: false, management: { id: saved!.management.id, decidedByUserId: null } });
    expect(posts).toEqual([api + '/preview', api]);
    if (exportRequested) {
      const workspace = await context.request.get(instructions.replace(/\/instructions$/, '') + '?historyPage=1', { maxRedirects: 0 });
      expect(workspace.status()).toBe(200);
      const current = await workspace.json();
      expect(current).toMatchObject({ journalId: id, revision: before.revision, status: 'Draft',
        managementDecision: { decision: 'PARTIAL', evidenceMode: 'OFFLINE', journalRevision: before.revision } });
      expect(current.reviewBasis).toMatch(/^[0-9a-f]{64}$/);
      await page.goto(origin + '/ui/app/accounting/journals/' + id);
      const expectedInstructions=current.nativeReviewedJournalInstructions===true?directInstructions:instructions;
      let captured: Buffer | undefined;
      let requested = 0;
      await page.route(expectedInstructions, async route => {
        requested++;
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON()).toEqual({ reviewBasis: current.reviewBasis });
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        expect(response.ok()).toBe(true);
        expect(response.headers()).toMatchObject({
          'content-type': expect.stringMatching(/^text\/csv(?:;|$)/i),
          'content-disposition': expect.stringMatching(/^attachment;.*\.csv/i),
          'x-journal-id': id, 'x-journal-revision': String(before.revision), 'x-journal-basis': current.reviewBasis,
        });
        captured = await response.body();
        await route.fulfill({ response });
      });
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download controlled instructions' }).click();
      const downloaded = await downloading;
      expect(downloaded.suggestedFilename()).toMatch(/\.csv$/);
      await expect(downloaded.failure()).resolves.toBeNull();
      const bytes = await readFile(await downloaded.path());
      expect(bytes.equals(captured!)).toBe(true);
      const csv = bytes.toString('utf8');
      const firstLine = csv.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
      const expectedCsvHeader = '"export_type","external_posting_status","journal_id","journal_number","journal_revision","journal_status","base_dataset_id","source_revision","source_kind","source_raw_sha256","source_normalized_digest","source_profile_version","legal_entity","period_id","period_code","period_start","period_end","book_id","book_code","basis","currency","purpose","origin","reason","journal_evidence_reference","management_decision","management_evidence_mode","management_evidence_reference","management_decided_at","account_code","debit","credit"';
      expect(firstLine).toBe(expectedCsvHeader);
      expect(csv).toContain(current.journalNumber);
      expect(requested).toBe(1);
      await expect(page.getByText('Instructions downloaded. This is not proof of external posting or package application.')).toBeVisible();
      expect(posts).toEqual([api + '/preview', api]);
    }

  } finally { await context.close(); }
});

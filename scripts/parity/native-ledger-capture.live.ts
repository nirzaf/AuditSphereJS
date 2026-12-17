import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';
test('Seal verified native TB then GL and recover a lost GL acknowledgement without resending', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_LEDGER_CAPTURE_' + key] ?? '';
  const origin = env('ORIGIN'), company = env('CLIENT_NAME'), client = env('CLIENT_ID'), engagement = env('ENGAGEMENT_ID');
  const period = env('PERIOD_ID'), cutoff = env('AS_OF'), cookie = env('STAFF_COOKIE').match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !company || !client || !engagement || !period || !cutoff || !cookie)
    throw new Error('Isolated native capture fixture required');
  const build = resolve('dist/ui/browser'), base = origin + '/api/ui/accounting/clients/' + client;
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true });
  const writes: string[] = [];
  const proofs = new Map<string, { id: string; hash: string; request: string }>();
  const artifacts = new Set<string>();
  let recovered = false;
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() !== 'GET') {
        const match = /^\/native-(tb|gl)-sources\/(preview|seal)$/.exec(req.url().slice(base.length));
        if (req.method() !== 'POST' || !match) { writes.push('unexpected'); return route.abort(); }
        const [, kind, action] = match, body = req.postDataJSON();
        writes.push(kind + ':' + action);
        expect(body).toMatchObject({ clientId: client, engagementId: engagement, periodLedgerReviewed: true, reviewed: action === 'seal' });
        if (kind === 'tb') expect(body).toMatchObject({ periodId: period, asOfDate: cutoff, allowActivityOnly: false });
        else expect(body).toMatchObject({ trialBalanceDatasetId: proofs.get('tb')?.id, expectedTrialBalanceSourceHash: proofs.get('tb')?.hash });
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        expect(response.ok()).toBe(true);
        if (action === 'seal') {
          const source = (await response.json()).value;
          expect(source).toMatchObject({ clientId: client, engagementId: engagement, periodId: period });
          proofs.set(kind, { id: kind === 'tb' ? source.datasetId : source.importBatchId,
            hash: source.sourceIdentityHash, request: body.requestId });
          if (kind === 'gl') return route.abort();
        }
        return route.fulfill({ response });
      }
      if (req.url() === base + '/native-ledger-capture-requests/' + proofs.get('gl')?.request + '?kind=GL') {
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result.found).toBe(true);
        expect(result.receipt?.value ?? result.receipt).toMatchObject({ importBatchId: proofs.get('gl')?.id, sourceIdentityHash: proofs.get('gl')?.hash });
        recovered = true;
        return route.fulfill({ response });
      }
      const artifact = /^\/native-(tb|gl)-sources\/([a-f0-9-]+)\/artifact$/.exec(req.url().slice(base.length));
      if (artifact) {
        const [, kind, id] = artifact;
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        expect(response.ok()).toBe(true);
        expect(proofs.get(kind)?.id).toBe(id);
        artifacts.add(kind);
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(company); await search.press('Enter');
    await page.getByRole('button', { name: company, exact: true }).click();
    const panel = page.getByRole('region', { name: 'Native ledger capture' });
    await panel.getByRole('button', { name: 'Read eligible native periods' }).click();
    await panel.getByLabel('Native capture period').selectOption(period);
    await panel.getByLabel('Capture date').fill(cutoff);
    await panel.getByLabel('Legal entity key').fill(env('LEGAL_ENTITY_KEY') || 'BROWSER-NATIVE-BOOKS-152');
    await panel.getByLabel('Capture evidence reference').fill('SYNTHETIC-BROWSER-NATIVE-TB-152');
    await panel.getByRole('checkbox', { name: /whole native period ledger/ }).check();
    await panel.getByRole('button', { name: 'Preview native trial balance' }).click();
    const proof = panel.getByRole('region', { name: 'Exact native ledger capture proof' });
    await proof.getByRole('checkbox').check();
    await proof.getByRole('button', { name: 'Seal TB source' }).click();
    await expect(panel.getByText(/Sealed native TB dataset/)).toBeVisible();
    await panel.getByLabel('Capture evidence reference').fill('SYNTHETIC-BROWSER-NATIVE-GL-153');
    await panel.getByRole('button', { name: 'Preview native general ledger' }).click();
    await proof.getByRole('checkbox').check();
    await proof.getByRole('button', { name: 'Seal GL source' }).click();
    await panel.getByRole('button', { name: 'Look up exact capture receipt' }).click();
    await expect(panel.getByText(/Sealed native GL batch/)).toBeVisible();
    for (const [link, button] of [['Read retained TB source and artifact', 'Download generated rows'], ['Read retained GL source and artifact', 'Download exact generated GL rows']]) {
      const href = await panel.getByRole('link', { name: link }).getAttribute('href');
      const view = await context.newPage();
      await view.goto(new URL(href!, page.url()).href);
      const download = view.waitForEvent('download');
      await view.getByRole('button', { name: button, exact: true }).click();
      expect((await download).suggestedFilename()).toMatch(/\.json$/);
      await view.close();
    }
    expect(writes).toEqual(['tb:preview','tb:seal','gl:preview','gl:seal']);
    expect(recovered).toBe(true);
    expect([...artifacts]).toEqual(['tb','gl']);
  } finally { await context.close(); }
});

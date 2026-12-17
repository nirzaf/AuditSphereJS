import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Submit a workpaper-backed native supplemental result, recover its receipt, and review independently', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_PROCEDURE_COMMAND_' + k] ?? '';
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID'), definitionId = env('DEFINITION_ID');
  const code = env('PROCEDURE_CODE') || 'MANUAL-BROWSER-CMD-165';
  const token = (k: string) => env(k).match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const maker = token('PREPARER_COOKIE'), reviewer = token('REVIEWER_COOKIE');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !definitionId || !maker || !reviewer || maker === reviewer)
    throw new Error('Scoped workpaper-backed result fixture required.');
  const base = '/api/ui/procedures/' + definitionId + '/commands', list = '/api/ui/engagements/' + engagementId + '/native-manual-results';
  const build = resolve('dist/ui/browser');
  const reference = 'SYNTHETIC-NATIVE-CMD-165', observation = 'Staff-attested observation only.', structured = 'Typed structured observation.';
  const workPerformed = 'Read exact synthetic procedure values.', conclusion = 'Manual evidence only.';
  const author = await browser.newContext({ serviceWorkers: 'block' }), independent = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let workpaperId = '', resultId = '', requestId = '', hash = '', actorId = '', recovered = false;
  try {
    for (const [context, cookie] of [[author, maker], [independent, reviewer]] as const) {
      await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (request.method() === 'POST') {
          writes.push(url.pathname);
          if (![base + '/preview', base + '/actions'].includes(url.pathname)) return route.abort();
          const body = request.postDataJSON(), action = context === author ? 'SUBMIT_RESULT' : 'REVIEW_RESULT';
          expect(body.action).toBe(action);
          if (context === author) {
            expect(body).toMatchObject({ resultId: null, workPerformed, conclusion, evidenceReferences: [reference],
              evidenceSelections: [{ kind: 'MANUAL_REFERENCE', linkId: null, physicalLinkId: null, manualReference: reference, observation }] });
            expect(JSON.parse(body.structuredResultJson)).toEqual({ observation: structured });
          } else expect(body).toMatchObject({ resultId, decision: 'REVIEWED', evidenceSelections: null, evidenceReferences: null });
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const result = (await response.json()).value;
          if (url.pathname.endsWith('/preview')) expect(result).toMatchObject({ requestId: body.requestId, action, nativeSupplementalOnly: true, canProceed: true });
          else {
            expect(body.reviewed).toBe(true);
            expect(result).toMatchObject({ action, procedureId: definitionId, requestId: body.requestId, requestHash: body.expectedRequestHash });
            if (context === author) {
              workpaperId = result.workpaperId; resultId = result.resultId; requestId = result.requestId; hash = result.requestHash; actorId = result.actorUserId;
              expect(workpaperId).toMatch(/^[0-9a-f-]{36}$/i);
              expect(result.reviewId).toBeNull();
              return route.abort();
            }
            expect(result).toMatchObject({ workpaperId, resultId, decision: 'REVIEWED' });
            expect(result.actorUserId).not.toBe(actorId);
          }
          return route.fulfill({ response });
        }
        if (requestId && url.pathname === base + '/receipts/' + requestId) {
          expect(context === author).toBe(true);
          expect(url.searchParams.get('requestHash')).toBe(hash);
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(await response.json()).toMatchObject({ found: true, receipt: { requestId, requestHash: hash, procedureId: definitionId, workpaperId, resultId } });
          recovered = true;
          return route.fulfill({ response });
        }
        if (url.pathname === list) {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const page = await response.json();
          expect(page).toMatchObject({ engagementId, nativeSupplementalCommands: true });
          if (resultId) expect(page.items).toContainEqual(expect.objectContaining({ definitionId, resultId, nativeWorkpaperCommand: true, workpaperId }));
          return route.fulfill({ response });
        }
        if (!url.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
      });
    }
    const url = origin + '/ui/app/engagements/' + engagementId + '/audit-plan';
    const a = await author.newPage(); await a.goto(url);
    const first = a.getByRole('region', { name: 'Manual supplemental results' });
    const firstRow = first.getByRole('listitem').filter({ has: a.getByRole('heading', { name: code, exact: false }) });
    await firstRow.getByRole('button', { name: 'Prepare workpaper-backed result' }).click();
    const panel = first.getByRole('region', { name: 'Workpaper-backed supplemental command' });
    await panel.getByLabel('Workpaper work performed').fill(workPerformed);
    await panel.getByLabel('Workpaper result conclusion').fill(conclusion);
    await panel.getByLabel('Structured observation').fill(structured);
    await panel.getByLabel('Workpaper manual reference').fill(reference);
    await panel.getByLabel('Workpaper manual observation').fill(observation);
    const confirm = async (p: typeof panel) => {
      await p.getByRole('button', { name: 'Preview workpaper command' }).click();
      const proof = p.getByRole('region', { name: 'Exact workpaper command preview' });
      await proof.getByRole('checkbox').check();
      await proof.getByRole('button', { name: 'Confirm workpaper command' }).click();
    };
    await confirm(panel);
    await panel.getByRole('button', { name: 'Look up workpaper command receipt' }).click();
    await expect(panel.getByRole('link', { name: 'Open retained workpaper' })).toHaveAttribute('href', new RegExp('/app/audit/workpapers/' + workpaperId + '$'));
    await expect(firstRow.getByText('Status: SUBMITTED', { exact: true })).toBeVisible();
    expect(recovered).toBe(true);
    const b = await independent.newPage(); await b.goto(url);
    const second = b.getByRole('region', { name: 'Manual supplemental results' });
    const secondRow = second.getByRole('listitem').filter({ has: b.getByRole('heading', { name: code, exact: false }) });
    await secondRow.getByRole('button', { name: 'Prepare independent workpaper review' }).click();
    await expect(secondRow.getByRole('button', { name: 'Prepare independent result review', exact: true })).toHaveCount(0);
    const review = second.getByRole('region', { name: 'Workpaper-backed supplemental command' });
    await review.getByLabel('Independent workpaper review comment').fill('Independently reviewed the exact retained workpaper.');
    await confirm(review);
    await expect(secondRow.getByText('Status: REVIEWED', { exact: true })).toBeVisible();
    await expect(review.getByText('Verified workpaper command receipt: REVIEW_RESULT.')).toBeVisible();
    expect(writes).toEqual(['/preview', '/actions', '/preview', '/actions'].map(path => base + path));
  } finally { await author.close(); await independent.close(); }
});

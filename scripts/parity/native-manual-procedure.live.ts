import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Draft, independently publish, and explicitly mark one manual supplemental procedure applicable', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_MANUAL_PROCEDURE_' + k] ?? '';
  const origin = env('ORIGIN'), id = env('ENGAGEMENT_ID');
  const cookie = (k: string) => env(k).match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const authorCookie = cookie('AUTHOR_COOKIE'), publisherCookie = cookie('PUBLISHER_COOKIE');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !id || !authorCookie || !publisherCookie || authorCookie === publisherCookie)
    throw new Error('Two isolated supplemental procedure browser actors required.');
  const build = resolve('dist/ui/browser'), base = '/api/ui/engagements/' + id + '/native-manual-procedures';
  const requiredNative = process.env['RUN_NATIVE_SOURCE_APPLICABILITY_BROWSER'] === '1';
  let originalApplicable = false, lostApplicable: { requestId: string; decisionId: string } | null = null, recoveredApplicable = false;
  const code = 'MANUAL-BROWSER-159', title = 'Check supplemental planning record';
  const author = await browser.newContext({ serviceWorkers: 'block' });
  const publisher = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  const proof = new Map<string, { requestId: string; contentHash: string; reviewBasis: string }>();
  let definitionId = '', publicationId = '', authorId = '', recovered = false;
  try {
    for (const [context, value] of [[author, authorCookie], [publisher, publisherCookie]] as const) {
      await context.addCookies([{ name: 'auditsphere_session', value, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (request.method() === 'POST') {
          if (definitionId && url.pathname === '/api/ui/procedures/' + definitionId + '/applicability' && context === publisher) {
            expect(originalApplicable).toBe(true);
            const body = request.postDataJSON();
            expect(body).toMatchObject({ decision: 'APPLICABLE', rationale: 'Applicable to this synthetic engagement only.',
              expectedApplicabilityRevision: 0, expectedDefinitionRevision: 1, proposalDecisionId: null, publicationId,
              commandId: proof.get('APPLICABLE')?.requestId, reviewBasis: proof.get('APPLICABLE')?.reviewBasis, reviewed: true });
            const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
            expect(response.ok()).toBe(true);
            const ack = (await response.json()).value;
            expect(ack).toMatchObject({ auditProcedureId: definitionId, status: 'APPLICABLE', applicabilityRevision: 1, nativeSupplementalOnly: true });
            lostApplicable = { requestId: body.commandId, decisionId: ack.decisionId };
            writes.push('APPLICABLE:original');
            return route.abort();
          }
          const match = /^\/(definitions|decisions)(\/preview)?$/.exec(url.pathname.slice(base.length));
          if (!url.pathname.startsWith(base) || !match) {
            writes.push('unexpected:' + url.pathname); return route.abort();
          }
          const body = request.postDataJSON(), key = body.kind ?? 'AUTHOR';
          expect(context === author ? key === 'AUTHOR' : key !== 'AUTHOR').toBe(true);
          writes.push(key + (match[2] ? ':preview' : ':execute'));
          if (key === 'AUTHOR') expect(body).toMatchObject({ code, title });
          else expect(body).toMatchObject({ definitionId, publicationId: key === 'PUBLISH' ? null : publicationId });
          const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
          expect(response.ok()).toBe(true);
          const result = await response.json();
          if (match[2]) {
            expect(result).toMatchObject({ nativeSupplementalOnly: true, kind: key, engagementId: id, requestId: body.requestId, code, title });
            proof.set(key, result);
          } else {
            expect(body).toMatchObject({ requestId: proof.get(key)?.requestId, reviewBasis: proof.get(key)?.reviewBasis, reviewed: true });
            expect(result).toMatchObject({ action: key, nativeSupplementalOnly: true, engagementId: id,
              requestId: proof.get(key)?.requestId, contentHash: proof.get(key)?.contentHash, reviewBasis: proof.get(key)?.reviewBasis });
            if (key === 'AUTHOR') { definitionId = result.definitionId; authorId = result.actorId; return route.abort(); }
            expect(result.definitionId).toBe(definitionId);
            expect(result.actorId).not.toBe(authorId);
            if (key === 'PUBLISH') publicationId = result.recordId;
          }
          return route.fulfill({ response });
        }
        if (url.pathname === base && context === publisher) {
          const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
          expect(response.ok()).toBe(true);
          originalApplicable = (await response.json()).nativeSourceApplicability === true;
          if (requiredNative) expect(originalApplicable).toBe(true);
          return route.fulfill({ response });
        }
        if (lostApplicable && url.pathname === base + '/receipts/' + lostApplicable.requestId) {
          expect(context === publisher).toBe(true);
          const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
          expect(response.ok()).toBe(true);
          expect(await response.json()).toMatchObject({ found: true, receipt: { action: 'APPLICABLE', definitionId, recordId: lostApplicable.decisionId } });
          recoveredApplicable = true;
          return route.fulfill({ response });
        }
        if (url.pathname === base + '/receipts/' + proof.get('AUTHOR')?.requestId) {
          expect(context === author).toBe(true);
          const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
          expect(response.ok()).toBe(true);
          const result = await response.json();
          expect(result).toMatchObject({ found: true, receipt: { action: 'AUTHOR', definitionId, actorId: authorId } });
          recovered = true;
          return route.fulfill({ response });
        }
        if (!url.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
      });
    }
    const url = origin + '/ui/app/engagements/' + id + '/audit-plan';
    const a = await author.newPage();
    await a.goto(url);
    const authorPanel = a.getByRole('region', { name: 'Manual supplemental procedures' });
    await authorPanel.getByLabel('Manual procedure code').fill(code);
    await authorPanel.getByLabel('Supplemental procedure title').fill(title);
    await authorPanel.getByLabel('Supplemental procedure wording').fill('Read the synthetic planning response.');
    await authorPanel.getByLabel('Author rationale').fill('Supplemental fixture only.');
    await authorPanel.getByRole('button', { name: 'Preview supplemental draft' }).click();
    const confirm = async (panel: typeof authorPanel) => {
      const exact = panel.getByRole('region', { name: 'Exact supplemental review' });
      await exact.getByRole('checkbox').check();
      await exact.getByRole('button', { name: 'Confirm supplemental action' }).click();
    };
    await confirm(authorPanel);
    await authorPanel.getByRole('button', { name: 'Look up supplemental receipt' }).click();
    await expect(authorPanel.getByText('Verified supplemental receipt: AUTHOR.')).toBeVisible();
    expect(recovered).toBe(true);
    const authorRow = authorPanel.getByRole('listitem').filter({ hasText: code });
    await expect(authorRow.getByText('Status: DRAFT', { exact: true })).toBeVisible();
    await expect(authorRow.getByRole('button', { name: 'Preview publication' })).toHaveCount(0);

    const b = await publisher.newPage();
    await b.goto(url);
    const reviewer = b.getByRole('region', { name: 'Manual supplemental procedures' });
    const row = reviewer.getByRole('listitem').filter({ hasText: code });
    await reviewer.getByLabel('Decision rationale').fill('Independent review of exact definition.');
    await row.getByRole('button', { name: 'Preview publication' }).click();
    await confirm(reviewer);
    await expect(row.getByText('Status: PUBLISHED', { exact: true })).toBeVisible();
    await reviewer.getByLabel('Decision rationale').fill('Applicable to this synthetic engagement only.');
    await row.getByRole('button', { name: /^Preview (?:original )?applicability$/ }).click();
    await confirm(reviewer);
    if (originalApplicable) {
      await reviewer.getByRole('button', { name: 'Look up supplemental receipt' }).click();
      await expect.poll(() => recoveredApplicable).toBe(true);
    }
    await expect(row.getByText('Status: APPLICABLE', { exact: true })).toBeVisible();
    await expect(reviewer.getByText(/does not establish completion/)).toBeVisible();
    expect(writes).toEqual(['AUTHOR:preview', 'AUTHOR:execute', 'PUBLISH:preview', 'PUBLISH:execute', 'APPLICABLE:preview', originalApplicable ? 'APPLICABLE:original' : 'APPLICABLE:execute']);
  } finally { await author.close(); await publisher.close(); }
});

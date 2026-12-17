import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Anchor a note using literal UTF-16 position and verify separate author response and reviewer resolution', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_MANUAL_REVIEW_NOTES_' + k] ?? '';
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID'), definitionId = env('DEFINITION_ID'), resultId = env('RESULT_ID');
  const token = (k: string) => env(k).match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const authorCookie = token('PREPARER_COOKIE'), reviewerCookie = token('REVIEWER_COOKIE');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !definitionId || !resultId ||
      !authorCookie || !reviewerCookie || authorCookie === reviewerCookie) throw new Error('Isolated anchored note fixture required.');
  const code = env('PROCEDURE_CODE') || 'MANUAL-FIXTURE-159';
  const base = '/api/ui/engagements/' + engagementId + '/native-manual-results', build = resolve('dist/ui/browser');
  const excerpt = 'synthetic scoped source entries';
  const body = 'Manual anchored browser review note.';
  const responseBody = 'Original preparer browser response.';
  const resolutionBody = 'Independent reviewer browser resolution.';
  const author = await browser.newContext({ serviceWorkers: 'block' }), reviewer = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let noteId = '', readResolution = false;
  try {
    for (const [context, cookie] of [[author, authorCookie], [reviewer, reviewerCookie]] as const) {
      await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (request.method() !== 'GET') {
          writes.push(request.method() + ':' + url.pathname);
          if (request.method() !== 'POST') return route.abort();
          if (url.pathname === '/api/ui/review-notes' && context === reviewer && !noteId) {
            expect(request.postDataJSON()).toEqual({ resultId, field: 'WORK_PERFORMED', excerpt, body });
            const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
            expect(response.ok()).toBe(true);
            noteId = (await response.json()).value;
            expect(noteId).toMatch(/^[a-f0-9-]{36}$/i);
            return route.abort();
          }
          if (noteId && url.pathname === '/api/ui/review-notes/' + noteId + '/events') {
            expect(request.postDataJSON()).toEqual(context === author
              ? { kind: 'RESPONSE', body: responseBody } : { kind: 'RESOLVED', body: resolutionBody });
            const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
            expect(response.ok()).toBe(true);
            expect((await response.json()).value).toBe(true);
            return route.fulfill({ response });
          }
          return route.abort();
        }
        if (url.pathname === base) {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.ok()).toBe(true);
          const result = await response.json();
          expect(result).toMatchObject({ engagementId, nativeManualResultsOnly: true, nativeAnchoredNotes: true });
          const row = result.items.find((r: { definitionId: string }) => r.definitionId === definitionId);
          expect(row).toMatchObject({ resultId, state: 'SUBMITTED', code });
          const note = noteId && row.notes.items.find((n: { id: string }) => n.id === noteId);
          if (note) {
            expect(row.workPerformed).toMatch(/^😀 /);
            expect(note).toMatchObject({ excerpt, field: 'WORK_PERFORMED', start: row.workPerformed.indexOf(excerpt), body });
            if (note.status === 'RESOLVED') {
              expect(note.events.map((event: { kind: string; body: string }) => [event.kind, event.body]))
                .toEqual([['RESPONSE', responseBody], ['RESOLVED', resolutionBody]]);
              expect(note.events[0].actorUserId).not.toBe(note.actorUserId);
              expect(note.events[1].actorUserId).toBe(note.actorUserId);
              readResolution = true;
            }
          }
          return route.fulfill({ response });
        }
        if (!url.pathname.startsWith('/ui/')) return route.continue();
        const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
      });
    }
    const url = origin + '/ui/app/engagements/' + engagementId + '/audit-plan';
    const a = await reviewer.newPage(); await a.goto(url);
    const panel = a.getByRole('region', { name: 'Manual supplemental results' });
    const result = panel.getByRole('listitem').filter({ has: a.getByRole('heading', { name: code, exact: false }) });
    await result.getByRole('button', { name: 'Prepare anchored review note' }).click();
    const action = panel.getByRole('region', { name: 'Review exact note action' });
    await action.getByLabel('Result field').selectOption('WORK_PERFORMED');
    await action.getByLabel('Exact literal excerpt').fill(excerpt);
    await action.getByLabel('Note action text').fill(body);
    await action.getByRole('checkbox').check();
    await action.getByRole('button', { name: 'Confirm exact note action' }).click();
    await panel.getByRole('button', { name: 'Inspect current retained notes' }).click();
    await expect(result.getByText(body, { exact: true })).toBeVisible();
    await expect(result.getByRole('button', { name: 'Prepare independent result review' })).toHaveCount(0);

    const b = await author.newPage(); await b.goto(url);
    const preparerPanel = b.getByRole('region', { name: 'Manual supplemental results' });
    const note = preparerPanel.getByRole('listitem').filter({ has: b.getByText(body, { exact: true }) })
      .filter({ has: b.getByRole('button', { name: 'Prepare note response' }) });
    await note.getByRole('button', { name: 'Prepare note response' }).last().click();
    const response = preparerPanel.getByRole('region', { name: 'Review exact note action' });
    await response.getByLabel('Note action text').fill(responseBody);
    await response.getByRole('checkbox').check();
    await response.getByRole('button', { name: 'Confirm exact note action' }).click();
    await expect(preparerPanel.getByText('RESPONSE · ' + responseBody)).toBeVisible();

    await a.reload();
    const retained = result.getByRole('region', { name: 'Exact result review notes' });
    await expect(retained.getByText('RESPONSE · ' + responseBody)).toBeVisible();
    await retained.getByRole('button', { name: 'Prepare resolution' }).last().click();
    await action.getByLabel('Note action text').fill(resolutionBody);
    await action.getByRole('checkbox').check();
    await action.getByRole('button', { name: 'Confirm exact note action' }).click();
    await expect(retained.getByText('RESOLVED · ' + resolutionBody)).toBeVisible();
    await expect(result.getByRole('button', { name: 'Prepare independent result review' })).toBeVisible();
    expect(readResolution).toBe(true);
    expect(writes).toEqual(['POST:/api/ui/review-notes', 'POST:/api/ui/review-notes/' + noteId + '/events',
      'POST:/api/ui/review-notes/' + noteId + '/events']);
  } finally { await author.close(); await reviewer.close(); }
});

import { expect, test, type Browser, type Page, type Request } from '@playwright/test';
import { createHash } from 'node:crypto';
import { resolve, sep } from 'node:path';

const origin = process.env['TECH_LIBRARY_ORIGIN'] ?? '';
const root = '/api/ui/library';
const library = '/ui/app/library';
const code = 'REHEARSAL-BROWSER';
const title = 'Fictional versioned guidance';
const heading = code + ' — ' + title;
const v1 = 'Synthetic quartzcanary advice.';
const v2 = 'Synthetic ambercanary advice.';
const confidential = 'Synthetic cobaltcanary advice.';
const source = 'Synthetic test fixture only';
const digest = (body: string) => createHash('sha256').update(body).digest('hex');
const observedReplies = new WeakMap<Request, Buffer>();
type Actor = 'AUTHOR' | 'PUBLISHER' | 'READER' | 'FOREIGN';

async function staff(browser: Browser, who: Actor, id: string, width = 1440) {
  const session = process.env['TECH_LIBRARY_' + who + '_TOKEN'] ?? '';
  const xsrf = process.env['TECH_LIBRARY_' + who + '_XSRF'] ?? '';
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !session || !xsrf || !id)
    throw new Error('Expected isolated synthetic loopback staff fixtures.');
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height: 930 } });
  await context.addCookies([
    { name: 'auditsphere_session', value: session, url: origin, httpOnly: true },
    { name: 'XSRF-TOKEN', value: xsrf, url: origin },
  ]);
  const build = resolve('dist/ui/browser');
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/ui/session' || url.pathname === root || url.pathname.startsWith(root + '/')) {
      // Capture the real HTTP response before forwarding identical bytes: an Angular route
      // refresh can cancel an earlier client response before Chromium exposes its body.
      const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
      const body = await upstream.body();
      observedReplies.set(request, body);
      return route.fulfill({ response: upstream, body });
    }
    if (!url.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
    return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
  });
  const page = await context.newPage();
  const sessionResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ui/session' && response.ok());
  await page.goto(origin + library);
  const bytes = observedReplies.get((await sessionResponse).request());
  if (!bytes) throw new Error('Missing actual authenticated staff session response.');
  expect(JSON.parse(bytes.toString('utf8'))).toMatchObject({ userId: id, staff: true });
  return { context, page };
}

async function checkedResponse(page: Page, path: string, method: string, status: number, trigger: () => Promise<unknown>) {
  const response = page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.origin === origin && url.pathname + url.search === path && r.request().method() === method;
  });
  await trigger();
  const res = await response;
  expect(res.status()).toBe(status);
  expect(res.headers()['cache-control']).toBe('no-store');
  const bytes = observedReplies.get(res.request());
  if (!bytes) throw new Error('Missing actual library response for ' + method + ' ' + path);
  return JSON.parse(bytes.toString('utf8'));
}

async function create(page: Page, entryCode: string, entryTitle: string, body: string, audience: 'ALL_STAFF' | 'PARTNERS_MANAGERS') {
  await page.getByText('Add an entry (Manager, Partner or administrator)', { exact: true }).click();
  await page.getByLabel('Code', { exact: true }).fill(entryCode);
  await page.getByLabel('Title', { exact: true }).fill(entryTitle);
  await page.getByRole('combobox', { name: 'Audience', exact: true }).selectOption(audience);
  await page.getByLabel('Content', { exact: true }).fill(body);
  await page.getByLabel('Authoritative source', { exact: true }).fill(source);
  const result = await checkedResponse(page, root, 'POST', 200, () => page.getByRole('button', { name: 'Create draft entry' }).click());
  expect(result.value).toMatch(/^[\da-f-]{36}$/i);
  return result.value as string;
}

async function open(page: Page, id: string, title: string) {
  return checkedResponse(page, root + '/' + id, 'GET', 200,
    () => page.getByRole('list', { name: 'Library catalogue' }).getByRole('link', { name: title, exact: true }).click());
}

async function publish(page: Page, revision: number, id: string, status = 200) {
  return checkedResponse(page, root + '/versions/' + id + '/publish', 'POST', status,
    () => page.getByRole('button', { name: 'Publish v' + revision + ' (second approver)' }).click());
}

async function search(page: Page, term: string) {
  await page.getByLabel('Search', { exact: true }).fill(term);
  return checkedResponse(page, root + '/search?term=' + encodeURIComponent(term), 'GET', 200,
    () => page.getByRole('button', { name: 'Search library' }).click());
}

test('Technical Library retains first publication, rotates search, and enforces exact audience and firm in Chromium', async ({ browser }, info) => {
  test.setTimeout(90_000);
  const id = (a: Actor) => process.env['TECH_LIBRARY_' + a + '_ID'] ?? '';
  expect(new Set((['AUTHOR','PUBLISHER','READER','FOREIGN'] as const).map(id)).size).toBe(4);
  const author = await staff(browser, 'AUTHOR', id('AUTHOR'));
  const publisher = await staff(browser, 'PUBLISHER', id('PUBLISHER'));
  const reader = await staff(browser, 'READER', id('READER'), 390);
  const foreign = await staff(browser, 'FOREIGN', id('FOREIGN'));
  let primaryFailure = false;
  try {
    expect(await search(reader.page, '%_')).toEqual([expect.objectContaining({ code: 'LITERAL-21', version: 1 })]);
    const literalResults = reader.page.getByRole('list', { name: 'Library results' });
    await expect(literalResults.getByRole('link')).toHaveCount(1);
    await expect(literalResults.getByRole('link', { name: 'LITERAL-21 — Fictional %_ marker' })).toBeVisible();
    expect(await search(foreign.page, '%_')).toEqual([]);
    const doc = await create(author.page, code, title, v1, 'ALL_STAFF');
    const initial = await open(author.page, doc, heading);
    expect(initial.version).toMatchObject({ body: v1, status: 'DRAFT', version: 1, contentSha256: digest(v1) });
    expect((await publish(author.page, 1, initial.version.id, 403)).code).toBe('scope.denied');
    expect(await search(reader.page, 'quartzcanary')).toEqual([]);
    await publisher.page.reload();
    await open(publisher.page, doc, heading);
    expect((await publish(publisher.page, 1, initial.version.id)).value).toBe(true);
    await expect(publisher.page.getByRole('link', { name: 'v1 published' })).toBeVisible();
    expect(await search(reader.page, 'quartzcanary')).toEqual([expect.objectContaining({ documentId: doc, version: 1, snippet: v1 })]);

    await author.page.getByText('Prepare a new version', { exact: true }).click();
    const versionForm = author.page.locator('details').filter({ has: author.page.getByText('Prepare a new version', { exact: true }) });
    await versionForm.getByLabel('Content', { exact: true }).fill(v2);
    await versionForm.getByLabel('Source reference', { exact: true }).fill(source);
    await versionForm.getByLabel('Effective from', { exact: true }).fill('2026-01-01');
    const second = await checkedResponse(author.page, root + '/' + doc + '/versions', 'POST', 200,
      () => author.page.getByRole('button', { name: 'Save draft version' }).click());
    expect(await search(reader.page, 'ambercanary')).toEqual([]);
    await publisher.page.reload();
    expect((await publish(publisher.page, 2, second.value)).value).toBe(true);
    await expect(publisher.page.getByRole('link', { name: 'v2 published' })).toBeVisible();

    expect(await search(reader.page, 'quartzcanary')).toEqual([]);
    expect(await search(reader.page, 'ambercanary')).toEqual([expect.objectContaining({ documentId: doc, version: 2, snippet: v2 })]);
    await expect(reader.page.getByRole('list', { name: 'Library results' })).toContainText(v2);
    const current = await checkedResponse(reader.page, root + '/' + doc, 'GET', 200,
      () => reader.page.getByRole('list', { name: 'Library results' }).getByRole('link', { name: heading }).click());
    expect(current.version).toMatchObject({ body: v2, status: 'PUBLISHED', version: 2, contentSha256: digest(v2) });
    expect(current.history.map((v: { version: number; body: unknown }) => [v.version,v.body])).toEqual([[2,null],[1,null]]);
    await expect(reader.page.locator('.library-body')).toHaveText(v2);
    await reader.page.screenshot({ path: info.outputPath('technical-library-current-390.png') });
    const v1response = await checkedResponse(reader.page, root + '/' + doc + '?v=1', 'GET', 200,
      () => reader.page.getByRole('link', { name: 'v1 superseded' }).click());
    expect(v1response.version).toMatchObject({ body: v1, status: 'SUPERSEDED', version: 1, id: initial.version.id, contentSha256: digest(v1) });
    await expect(reader.page.locator('.library-body')).toHaveText(v1);
    await expect(reader.page).toHaveURL(/\?v=1$/);
    await reader.page.reload();
    await expect(reader.page.locator('.library-body')).toHaveText(v1);

    await author.page.goto(origin + library);
    const hiddenTitle = 'REHEARSAL-RESTRICTED — Fictional restricted guidance';
    const hidden = await create(author.page, 'REHEARSAL-RESTRICTED', 'Fictional restricted guidance', confidential, 'PARTNERS_MANAGERS');
    await publisher.page.goto(origin + library);
    const restricted = await open(publisher.page, hidden, hiddenTitle);
    expect((await publish(publisher.page, 1, restricted.version.id)).value).toBe(true);
    expect(await search(publisher.page, 'cobaltcanary')).toEqual([expect.objectContaining({ documentId: hidden, snippet: confidential })]);
    expect(await search(reader.page, 'cobaltcanary')).toEqual([]);
    await expect(reader.page.getByRole('list', { name: 'Library catalogue' }).getByRole('link', { name: hiddenTitle })).toHaveCount(0);
    expect((await checkedResponse(reader.page, root + '/' + hidden, 'GET', 403,
      () => reader.page.goto(origin + library + '/' + hidden))).code).toBe('scope.denied');
    await expect(reader.page.getByText('This library entry is not available to you.')).toBeVisible();
    await expect(reader.page.locator('.library-body')).toHaveCount(0);

    expect(await search(foreign.page, 'ambercanary')).toEqual([]);
    expect((await checkedResponse(foreign.page, root + '/' + doc + '?v=1', 'GET', 403,
      () => foreign.page.goto(origin + library + '/' + doc + '?v=1'))).code).toBe('scope.denied');
    await expect(foreign.page.locator('.library-body')).toHaveCount(0);
    await publisher.page.goto(origin + library);
    await open(publisher.page, doc, heading);
    await expect(publisher.page.locator('.library-body')).toHaveText(v2);
    await publisher.page.screenshot({ path: info.outputPath('technical-library-current-1440.png') });
  } catch (error) { primaryFailure = true; throw error; } finally {
    const cleanup = await Promise.allSettled([author.context, publisher.context, reader.context, foreign.context].map(async context => { await context.unrouteAll({ behavior: 'wait' }); await context.close(); }));
    const failure = cleanup.find(result => result.status === 'rejected');
    if (!primaryFailure && failure?.status === 'rejected') throw failure.reason;
  }
});

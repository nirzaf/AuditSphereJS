import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Associate one physical custody record with an explicitly selected applicable supplemental definition', async ({ browser }) => {
  const env = (k: string) => process.env['NATIVE_PHYSICAL_LINK_' + k] ?? '';
  const origin = env('ORIGIN'), engagementId = env('ENGAGEMENT_ID'), procedureId = env('PROCEDURE_ID');
  const code = env('PROCEDURE_CODE'), itemId = env('ITEM_ID'), fileIndex = env('FILE_INDEX');
  const staff = env('STAFF_COOKIE').match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagementId || !procedureId || !code || !itemId || !fileIndex || !staff)
    throw new Error('Isolated physical procedure association fixture required.');
  const build = resolve('dist/ui/browser'), base = '/api/ui/engagements/' + engagementId;
  const detail = base + '/fieldwork/physical/' + itemId, catalogue = base + '/native-manual-procedures';
  const endpoint = '/api/ui/physical-items/' + itemId + '/link';
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const writes: string[] = [];
  let chose = false, readCatalogue = 0, exactReadAfter = false, linkId = '', initialRevision = '', initialLocation = '';
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: staff, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() !== 'GET') {
        writes.push(req.method() + ':' + url.pathname);
        if (req.method() !== 'POST' || url.pathname !== endpoint || linkId) return route.abort();
        expect(req.postDataJSON()).toEqual({ procedureId });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        linkId = (await response.json()).value;
        expect(linkId).toMatch(/^[0-9a-f-]{36}$/i);
        return route.abort();
      }
      if (url.pathname === catalogue) {
        expect(chose).toBe(true); readCatalogue++;
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect((await response.json()).items).toContainEqual(expect.objectContaining({ id: procedureId, code, status: 'APPLICABLE' }));
        return route.fulfill({ response });
      }
      if (url.pathname === detail) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        expect(result).toMatchObject({ nativePhysicalCustodyOnly: true, nativePhysicalProcedureLinks: true, engagementId, item: { id: itemId, fileIndex } });
        if (!initialRevision) { initialRevision = result.item.revision; initialLocation = result.item.location; }
        if (linkId) {
          expect(result.item).toMatchObject({ revision: initialRevision, location: initialLocation });
          expect(result.procedureLinks).toContainEqual(expect.objectContaining({ id: linkId, procedureId, code }));
          exactReadAfter = true;
        }
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/engagements/' + engagementId + '/physical');
    await page.getByRole('button', { name: 'View history for ' + fileIndex, exact: true }).click();
    const panel = page.getByRole('region', { name: 'Supplemental procedure associations' });
    await expect(panel.getByText('No supplemental procedures linked to this file.')).toBeVisible();
    expect(readCatalogue).toBe(0);
    chose = true;
    await panel.getByRole('button', { name: 'Choose applicable supplemental procedure' }).click();
    await panel.getByRole('combobox', { name: 'Applicable supplemental procedure' }).selectOption(procedureId);
    await panel.getByRole('checkbox').check();
    await panel.getByRole('button', { name: 'Link exact procedure' }).click();
    await expect(page.getByText(/last command could not be confirmed/)).toBeVisible();
    await page.getByRole('button', { name: 'Refresh recorded custody' }).click();
    await expect(panel.getByRole('listitem').getByText(code, { exact: false })).toBeVisible();
    await expect(panel.getByText(/not inspected, moved, or accepted as evidence/)).toBeVisible();
    expect(exactReadAfter).toBe(true);
    expect(readCatalogue).toBe(1);
    expect(writes).toEqual(['POST:' + endpoint]);
  } finally { await context.close(); }
});

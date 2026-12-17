import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Register a physical file through the audit plan and record an exact reviewed move', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_PHYSICAL_CUSTODY_' + key];
  const origin = env('ORIGIN'), engagement = env('ENGAGEMENT_ID'),
    cookie = env('STAFF_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !engagement || !cookie)
    throw new Error('Isolated custody fixture required.');
  const build = resolve('dist/ui/browser'), register = origin + '/api/ui/engagements/' + engagement + '/fieldwork/physical';
  const item = { fileIndex: 'BROWSER-145', boxReference: 'Synthetic Box 145', description: 'Synthetic hard-copy register',
    location: 'Intake cabinet' };
  const toLocation = 'Archive cabinet';
  const writes: string[] = [];
  let id: string | undefined, moved = false, verified = false;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const move = origin + '/api/ui/physical-items/' + id + '/move';
      if (req.method() !== 'GET') {
        writes.push(req.method() + ':' + req.url());
        if (req.method() !== 'POST' || (req.url() !== register && req.url() !== move)) return route.abort();
        expect(req.postDataJSON()).toEqual(req.url() === register ? item : { expectedRevision: '1', toLocation, reviewed: true });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = (await response.json()).value;
        if (req.url() === register) { expect(result).toMatch(/^[a-f\d-]{36}$/i); id = result; }
        else { expect(result).toBe(true); moved = true; }
        return route.fulfill({ response });
      }
      if (id && req.url() === register + '/' + id + '?page=0') {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const data = await response.json();
        expect(data).toMatchObject({ nativePhysicalCustodyOnly: true, engagementId: engagement, page: 0 });
        if (moved) {
          expect(data.item).toMatchObject({ ...item, id, location: toLocation, revision: '2' });
          expect(data.movements).toMatchObject([
            { revision: '2', fromLocation: item.location, toLocation },
            { revision: '1', fromLocation: null, toLocation: item.location },
          ]);
          verified = true;
        }
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/engagements/' + engagement + '/audit-plan');
    await page.getByRole('link', { name: 'Physical custody register', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Physical custody register' })).toBeVisible();
    const create = page.getByRole('region', { name: 'Register a physical file' });
    await create.getByLabel('File index').fill(item.fileIndex);
    await create.getByLabel('Box reference').fill(item.boxReference);
    await create.getByLabel('Description').fill(item.description);
    await create.getByLabel('Location', { exact: true }).fill(item.location);
    await create.getByRole('button', { name: 'Register file' }).click();
    await page.getByRole('button', { name: 'View history for ' + item.fileIndex }).click();
    const history = page.getByRole('region', { name: 'Physical custody history' });
    await expect(history.getByText(/Current recorded location: Intake cabinet · Revision 1/)).toBeVisible();
    await history.getByLabel('New recorded location').fill(toLocation);
    await history.getByRole('button', { name: 'Review recorded move' }).click();
    const review = history.getByRole('region', { name: 'Exact custody move review' });
    await expect(review.getByText('BROWSER-145 · Revision 1 · Intake cabinet → Archive cabinet')).toBeVisible();
    await expect(review.getByRole('button', { name: 'Record reviewed move' })).toBeDisabled();
    await review.getByRole('checkbox').check();
    await review.getByRole('button', { name: 'Record reviewed move' }).click();
    await expect(history.getByText(/Current recorded location: Archive cabinet · Revision 2/)).toBeVisible();
    await expect(history.getByText(/Registered · Initial location → Intake cabinet/)).toBeVisible();
    expect(verified).toBe(true);
    expect(writes).toEqual(['POST:' + register, 'POST:' + origin + '/api/ui/physical-items/' + id + '/move']);
  } finally { await context.close(); }
});

import { writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * Render check for ported Angular screens (docs/parity/handoff/2026-12-20-screen-render-claim.md).
 * Each route opens in the built apps/ui against the seeded NestJS fixture, signed in as the role that may use it.
 * A screen passes when its page heading shows, no error state or page error appears, no UI read answers 5xx or
 * 403, and the page fits a 390 px viewport. Screenshots at 1440 px and 390 px are attached.
 */
type Role = 'admin' | 'partner';
type Route = { path: string; as: Role; heading?: string };
type Fixture = { origin: string; root: string; sessions: Record<Role, { session: string; xsrf: string }>; routes: Route[] };

const fixture = JSON.parse(process.env['SCREEN_FIXTURE'] ?? 'null') as Fixture | null;
const results: { path: string; as: Role; heading: string | null; problems: string[] }[] = [];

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

async function contextFor(browser: import('@playwright/test').Browser, role: Role): Promise<BrowserContext> {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const { session, xsrf } = fixture!.sessions[role];
  await context.addCookies([
    { name: 'auditsphere_session', value: encodeURIComponent(session), url: fixture!.origin, httpOnly: true, sameSite: 'Lax' },
    { name: 'XSRF-TOKEN', value: xsrf, url: fixture!.origin, sameSite: 'Strict' },
  ]);
  return context;
}

test.describe.configure({ mode: 'serial' });
test.afterAll(async () => {
  for (const r of results) console.log(`SCREEN ${r.problems.length ? 'FAIL' : 'PASS'} /${r.path} as ${r.as} | ${r.heading ?? '-'}${r.problems.length ? ' | ' + r.problems.join('; ') : ''}`);
  await writeFile(resolve('dist/parity-screens/summary.json'), JSON.stringify(results, null, 2)).catch(() => undefined);
});

for (const route of fixture?.routes ?? []) {
  test(`renders /${route.path} as ${route.as}`, async ({ browser }, info) => {
    test.setTimeout(60_000);
    const context = await contextFor(browser, route.as);
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', error => problems.push('page error: ' + error.message.slice(0, 160)));
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.pathname.startsWith('/api/ui/') && (response.status() >= 500 || response.status() === 403))
        problems.push(`${response.request().method()} ${url.pathname} answered ${response.status()}`);
    });
    await serveBuild(page, fixture!.root, fixture!.origin);
    await page.goto(fixture!.origin + '/ui/' + route.path);
    const heading = page.locator('main h1, h1').first();
    let text: string | null = null;
    try {
      await expect(heading).toBeVisible({ timeout: 25_000 });
      text = (await heading.innerText()).trim();
      if (route.heading && text !== route.heading) problems.push(`heading "${text}" is not "${route.heading}"`);
    } catch { problems.push('no page heading'); }
    await expect(page.locator('mat-progress-bar')).toHaveCount(0, { timeout: 15_000 }).catch(() => problems.push('still loading after 15 s'));
    for (const message of await page.locator('.state-error').allInnerTexts()) problems.push('error state: ' + message.trim().slice(0, 160));
    if (new URL(page.url()).pathname !== '/ui/' + route.path && !route.path.startsWith('portal')) problems.push('redirected to ' + new URL(page.url()).pathname);
    const name = route.path.replace(/[^a-z0-9]+/gi, '-') || 'root';
    await page.screenshot({ path: info.outputPath(`${name}-1440.png`), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    if (!await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)) problems.push('wider than 390 px');
    await page.screenshot({ path: info.outputPath(`${name}-390.png`), fullPage: true });
    results.push({ path: route.path, as: route.as, heading: text, problems: [...new Set(problems)] });
    await context.close();
    expect.soft([...new Set(problems)], `/${route.path} as ${route.as}`).toEqual([]);
  });
}

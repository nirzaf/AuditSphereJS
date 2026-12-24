import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';

export const screenshots = resolve('dist/parity-screens');

/** Chromium on the built apps/ui, for an API that listens at `origin`. Null where no Chromium is installed, which CI refuses. */
export async function uiBrowser(origin: string) {
  // The CI installer fetches Playwright's headless shell; any installed Chromium build will do.
  const cache = process.env['PLAYWRIGHT_BROWSERS_PATH'] || join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(cache) || !readdirSync(cache).some(entry => entry.startsWith('chromium'))) {
    // Only the CI browser shard installs Chromium; the suites that need it must run there.
    assert.notEqual(process.env['GITHUB_ACTIONS'], 'true', 'Chromium is required for the browser checks in CI');
    console.log('Browser checks skipped: no Chromium in this environment.');
    return null;
  }
  const built = (project: 'ui' | 'web') => {
    const root = resolve('dist', project, 'browser');
    if (!existsSync(join(root, 'index.html')))
      execFileSync(process.execPath, ['--bun', 'node_modules/@angular/cli/bin/ng.js', 'build', project], { stdio: 'inherit', timeout: 600_000 });
    return root;
  };
  const root = built('ui');
  mkdirSync(screenshots, { recursive: true });
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });
  return {
    close: () => browser.close(),
    /** A page that is signed in with the cookies. `problems` collects page errors and UI requests that were refused or failed. */
    async open(cookies: Parameters<BrowserContext['addCookies']>[0], signInPage = false) {
      const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US', viewport: { width: 1440, height: 900 } });
      await context.addCookies(cookies);
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('pageerror', error => problems.push('page error: ' + error.message.slice(0, 160)));
      page.on('response', response => {
        const url = new URL(response.url());
        if (url.pathname.startsWith('/api/ui/') && (response.status() >= 500 || response.status() === 403))
          problems.push(`${response.request().method()} ${url.pathname} answered ${response.status()}`);
      });
      const serve = (path: string, folder: string, base: string) => page.route(path, async handled => {
        const url = new URL(handled.request().url());
        if (url.origin !== origin) return handled.abort();
        if (!url.pathname.startsWith(base) || url.pathname.startsWith('/api/')) return handled.fallback();
        const file = resolve(folder, handled.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(base.length));
        if (!file.startsWith(folder + sep)) return handled.abort();
        return handled.fulfill({ path: file });
      });
      // The page where clients sign in is part of the other application.
      if (signInPage) await serve('**/*', built('web'), '/');
      await serve('**/ui/**', root, '/ui/');
      return { page, problems, close: () => context.close() };
    },
  };
}
export type UiBrowser = NonNullable<Awaited<ReturnType<typeof uiBrowser>>>;

/** Screenshots at 1440 and 390 px. A page that does not fit the phone width is added to the problems. */
export async function photograph(page: Page, name: string, problems: string[]) {
  await page.screenshot({ path: join(screenshots, `${name}-1440.png`), fullPage: true }).catch(() => undefined);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  // The usable width excludes the scrollbar. Comparing with the full 390 px hid a page that wider fonts pushed over the edge in CI.
  if (!await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1).catch(() => true)) {
    // Name the innermost elements that cross the right edge, so a width problem can be traced to its markup.
    const culprits = await page.evaluate(() => {
      const edge = document.documentElement.clientWidth + 1;
      // Content inside a scrolling container may cross the edge without widening the page.
      const scrolls = (el: HTMLElement | null): boolean => !!el && el !== document.body &&
        (getComputedStyle(el).overflowX !== 'visible' || scrolls(el.parentElement));
      const wide = [...document.body.querySelectorAll<HTMLElement>('*')].filter(el => el.getBoundingClientRect().right > edge && !scrolls(el.parentElement));
      return wide.filter(el => !wide.some(other => other !== el && el.contains(other))).slice(0, 4).map(el =>
        `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${[...el.classList].slice(0, 2).map(c => '.' + c).join('')} ${Math.round(el.getBoundingClientRect().right)}px`);
    }).catch(() => [] as string[]);
    problems.push(`wider than 390 px${culprits.length ? ` (${culprits.join(', ')})` : ''}`);
  }
  await page.screenshot({ path: join(screenshots, `${name}-390.png`), fullPage: true }).catch(() => undefined);
}

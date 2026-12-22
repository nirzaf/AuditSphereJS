import assert from 'node:assert/strict';
import { resolve, sep } from 'node:path';
import type { Page } from '@playwright/test';

type UiCookies = { name: string; value: string; url: string; httpOnly?: boolean }[];
type UiCheck = (page: Page, expect: typeof import('@playwright/test').expect) => Promise<void>;

/** Serve the built UI against a disposable Fastify instance. Only the test driver can write. */
export function withReadOnlyUi(origin: string, cookies: UiCookies, check: UiCheck): Promise<void> {
  return withLocalUi(origin, cookies, check);
}

/** Permit exactly one specified command on a disposable loopback API. */
export function withSinglePostUi(origin: string, cookies: UiCookies, path: string, check: UiCheck): Promise<void> {
  assert.match(origin, /^http:\/\/127[.]0[.]0[.]1:[0-9]+$/);
  assert.ok(path.startsWith('/api/ui/'));
  return withLocalUi(origin, cookies, check, path);
}

async function withLocalUi(origin: string, cookies: UiCookies, check: UiCheck, postPath?: string): Promise<void> {
  let posted = false;
  const { chromium, expect } = await import('@playwright/test');
  const browser = await chromium.launch({ headless: true });
  try {
    const root = resolve('dist/ui/browser');
    const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
    await context.addCookies(cookies);
    const page = await context.newPage();
    const failures: string[] = [];
    page.on('pageerror', () => failures.push('page error'));
    page.on('response', response => {
      const path = new URL(response.url()).pathname;
      if (path.startsWith('/api/') && !response.ok()) failures.push(path + ' ' + response.status());
    });
    await context.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (postPath && !posted && request.method() === 'POST' && url.href === origin + postPath) {
        posted = true;
        return route.continue();
      }
      if (url.origin !== origin || request.method() !== 'GET') {
        failures.push('unexpected external or non-read request');
        return route.abort();
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(root, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    await check(page, expect);
    assert.deepEqual(failures, []);
    if (postPath) assert.ok(posted, 'Expected the specified UI command');
  } finally { await browser.close(); }
}

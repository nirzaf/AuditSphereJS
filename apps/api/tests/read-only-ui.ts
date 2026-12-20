import assert from 'node:assert/strict';
import { resolve, sep } from 'node:path';
import type { Page } from '@playwright/test';

/** Serve the built UI against a disposable Fastify instance. Only the test driver can write. */
export async function withReadOnlyUi(origin: string,
  cookies: { name: string; value: string; url: string; httpOnly?: boolean }[],
  check: (page: Page, expect: typeof import('@playwright/test').expect) => Promise<void>,
): Promise<void> {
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
  } finally { await browser.close(); }
}

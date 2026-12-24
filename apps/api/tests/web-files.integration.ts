import 'reflect-metadata';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { serveWebFiles } from '../src/web-files.js';
import { uiBrowser } from './ui-browser.js';

const closing: (() => unknown)[] = [];
after(async () => { for (const step of closing.reverse()) await step(); });

async function serving(root: string) {
  class Empty {}
  Module({})(Empty);
  const app = await NestFactory.create<NestFastifyApplication>(Empty, createFastifyAdapter(), { logger: false });
  closing.push(() => app.close());
  // The headers of a live installation, with its content security policy.
  await configureHttpSecurity(app, { NODE_ENV: 'production', WEB_ORIGIN: 'https://audit.example' });
  await serveWebFiles(app, root);
  await app.listen(0, '127.0.0.1');
  return `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
}

test('the API serves the built interfaces: own pages, exact files, nothing else', async () => {
  const root = mkdtempSync(join(tmpdir(), 'web-files-'));
  closing.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of [['ui/browser/index.html', 'main workspace'], ['ui/browser/main-ABCDEF12.js', 'export {}'], ['ui/browser/media/inter-ABCDEF12.woff2', 'font'], ['web/browser/index.html', 'client sign-in'], ['web/browser/main.js', 'export {}'], ['secret.txt', 'secret']] as const) {
    mkdirSync(join(root, name, '..'), { recursive: true }); writeFileSync(join(root, name), text);
  }
  const origin = await serving(root), get = (path: string) => fetch(origin + path, { redirect: 'manual' });
  for (const [path, text, cache] of [
    ['/ui/', 'main workspace', 'no-cache'], ['/ui/app/engagements/1/completion', 'main workspace', 'no-cache'], ['/ui/setup/microsoft365', 'main workspace', 'no-cache'],
    ['/ui/main-ABCDEF12.js', 'export {}', 'public, max-age=31536000, immutable'], ['/ui/media/inter-ABCDEF12.woff2', 'font', 'public, max-age=31536000, immutable'],
    ['/portal', 'client sign-in', 'no-cache'], ['/workspace', 'client sign-in', 'no-cache'], ['/main.js', 'export {}', 'no-cache'],
  ]) {
    const answer = await get(path!);
    assert.deepEqual([path, answer.status, await answer.text(), answer.headers.get('cache-control')], [path, 200, text, cache]);
    assert.match(answer.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
  }
  assert.match((await get('/ui/main-ABCDEF12.js')).headers.get('content-type') ?? '', /javascript/);
  const entry = await get('/ui');
  assert.deepEqual([entry.status, entry.headers.get('location')], [302, '/ui/']);
  // A missing file is missing, and nothing beside the two folders can be read.
  for (const path of ['/ui/chunk-MISSING1.js', '/ui/../secret.txt', '/ui/%2e%2e/secret.txt', '/ui/%2e%2e%2fsecret.txt', '/ui/..%2f..%2fsecret.txt', '/secret.txt', '/unknown', '/portal/unknown'])
    assert.notEqual(await get(path).then(answer => answer.text()), 'secret', path);
  assert.equal((await get('/ui/chunk-MISSING1.js')).status, 404);
  assert.equal((await get('/unknown')).status, 404);
  // Opening a page loads dozens of files. They do not use up the limit that protects the API.
  for (let i = 0; i < 200; i++) assert.equal((await get('/ui/main-ABCDEF12.js')).status, 200);
  assert.equal((await get('/unknown')).status, 404);
  await assert.rejects(serving(join(root, 'ui')), /WEB_ROOT holds no built interface/);
});

test('the built interfaces run under the security headers of a live installation', { timeout: 290_000 }, async () => {
  const placeholder = 'http://127.0.0.1:1', browser = await uiBrowser(placeholder);
  if (!browser) return;
  closing.push(() => browser.close());
  // The helper builds only what a page needs, so ask for the client sign-in page once.
  await (await browser.open([], true)).close();
  assert.ok(readdirSync('dist/ui/browser').length > 100);
  const origin = await serving(resolve('dist'));
  const { chromium } = await import('@playwright/test');
  const live = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });
  closing.push(() => live.close());
  for (const [path, words] of [['/ui/app', /sign in/i], ['/ui/portal', /sign in/i], ['/portal', /sign in|password/i], ['/workspace', /workspace/i]] as const) {
    const page = await live.newPage(), refused: string[] = [];
    page.on('console', message => { if (/content security policy|refused to/i.test(message.text())) refused.push(message.text().slice(0, 200)); });
    page.on('pageerror', error => refused.push(error.message.slice(0, 200)));
    await page.goto(origin + path);
    await page.getByText(words).first().waitFor();
    // The complete style sheet applies, not only the part inside the page.
    const sheets = await page.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')].map(link => [link.media, (link.sheet?.cssRules.length ?? 0) > 0]));
    assert.deepEqual([path, refused, sheets.length > 0, sheets.every(([media, loaded]) => media !== 'print' && loaded)], [path, [], true, true]);
    await page.close();
  }
});

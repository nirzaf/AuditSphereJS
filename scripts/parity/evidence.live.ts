import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';
import { docx, docxType, png } from '../../apps/api/tests/question-file-fixture.js';

// Only Angular assets come from disk. Every request under /api/ui uses the isolated live service.
test('defer required evidence and later attach the registration certificate without re-answering', async ({ browser }, info) => {
  test.setTimeout(90000);
  const origin = process.env['EVIDENCE_FIXTURE_ORIGIN'];
  const id = process.env['EVIDENCE_FIXTURE_ID'];
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !id) throw new Error('Local evidence fixture required');
  const root = resolve('dist/ui/browser');
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const signIn = await context.request.get(origin + '/auth/sign-in', { maxRedirects: 0 });
  expect(signIn.status()).toBe(302);
  const page = await context.newPage();
  await page.route('**/ui/**', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/ui/')) return route.continue();
    const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
    if (!file.startsWith(root + sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto(`${origin}/ui/app/clients/${id}/assessment`);
  const question = page.getByRole('region', { name: 'CE-001 assessment question' });
  const summary = page.getByRole('region', { name: 'Consolidated evaluation review' });
  await expect(question).toBeVisible({ timeout: 20000 });
  await expect(summary).toHaveCount(1);
  await expect(question).toContainText('Required evidence outstanding');
  // The source requires no document here. The current product permits voluntary evidence.
  const unrequested = page.getByRole('region', { name: 'CE-093 assessment question' });
  await expect(unrequested).toContainText('Optional upload available');
  await expect(unrequested.locator('#CE-093-attachment')).toBeVisible();
  await expect(unrequested).not.toContainText('Required evidence outstanding');
  await expect(unrequested.getByRole('button', { name: 'Skip for now' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'CE-005 assessment question' })).not.toContainText('Required evidence outstanding');
  await page.locator('#CE-001-response-state').selectOption('ANSWERED');
  await page.locator('#CE-001-answer').selectOption('Yes');
  const saved = page.waitForResponse(r => r.url().endsWith('/CE-001/evidence/skip'));
  await question.getByRole('button', { name: 'Skip for now' }).click();
  expect((await saved).status()).toBe(204);
  await expect(question).toContainText('Evidence deferred', { timeout: 15000 });
  await page.reload();
  await expect(question).toContainText('Recorded: Yes', { timeout: 15000 });
  await expect(question).toContainText('Revision 1');
  await expect(question).toContainText('Required evidence outstanding');
  await expect(summary).toContainText('Amber · Partner decision required');
  await expect(summary.getByText('CE-001', { exact: true })).toBeVisible();
  await summary.getByRole('button', { name: 'Return to evidence for CE-001' }).click();
  await expect(page.locator('#CE-001-attachment')).toBeFocused();
  const file = page.locator('#CE-001-attachment');
  const returnButton = summary.getByRole('button', { name: 'Return to evidence for CE-001' });
  const skip = question.getByRole('button', { name: 'Skip for now', exact: true });
  await expect(skip).toHaveAttribute('aria-describedby', 'CE-001-defer-help');
  await expect(skip).toHaveAccessibleDescription(/records a deferral and saves any completed answer/);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 900 : 1000 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    for (const control of [question, file, skip, returnButton]) {
      await control.scrollIntoViewIfNeeded();
      const bounds = await control.evaluate(element => {
        const {left, right} = element.getBoundingClientRect();
        const root = document.documentElement;
        return {left, right, viewport: root.clientWidth, overflow: root.scrollWidth - root.clientWidth};
      });
      expect(bounds.left, 'Evidence control left edge at ' + width).toBeGreaterThanOrEqual(-1);
      expect(bounds.right, 'Evidence control right edge at ' + width).toBeLessThanOrEqual(bounds.viewport + 1);
      expect(bounds.overflow, 'Document horizontal overflow at ' + width).toBeLessThanOrEqual(1);
    }
    await returnButton.focus();
    await page.keyboard.press('Enter');
    await expect(file).toBeFocused();
    await expect(file).toBeInViewport();
    await question.screenshot({ path: info.outputPath('deferred-' + width + '.png') });
  }
  const attach = question.getByRole('button', { name: 'Attach evidence' });
  // Plain legacy Word is now a supported choice. A macro-enabled extension is not.
  await file.setInputFiles({ name: 'unsupported.docm', mimeType: 'application/vnd.ms-word.document.macroEnabled.12', buffer: docx });
  await expect(attach).toBeDisabled();
  await expect(file).toHaveAttribute('aria-describedby', 'CE-001-attachment-error');
  await expect(file).toHaveAccessibleDescription(/Choose a nonempty PDF, Word, JPG or PNG/);
  // A supported filename is not enough: the API must reject a mislabeled payload.
  await file.setInputFiles({ name: 'mislabeled.doc', mimeType: 'application/msword', buffer: docx });
  await expect(file).not.toHaveAttribute('aria-describedby', 'CE-001-attachment-error');
  const invalidUpload = page.waitForResponse(r => r.url().endsWith('/CE-001/evidence') && r.request().method() === 'POST');
  const refreshed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/ui/clients/' + id + '/assessment' && r.request().method() === 'GET');
  await attach.click();
  const refused = await invalidUpload;
  expect(refused.status()).toBe(400);
  expect((await refused.json()).code).toBe('acceptance.evidence.invalid');
  const afterInvalid = await refreshed;
  expect(afterInvalid.status()).toBe(200);
  const unchanged = (await afterInvalid.json()).checklist.questions.find((row: {code: string}) => row.code === 'CE-001');
  expect(unchanged).toMatchObject({ answer: 'Yes', evidenceRevision: '1', attachment: {action: 'SKIPPED'} });
  await expect(question).toContainText('Required evidence outstanding');
  await expect(summary).toContainText('Amber · Partner decision required');
  await file.setInputFiles({ name: 'registration.docx', mimeType: docxType, buffer: docx });
  const uploaded = page.waitForResponse(r => r.url().endsWith('/CE-001/evidence'));
  await attach.click();
  expect((await uploaded).status()).toBe(200);
  await expect(question).toContainText('Evidence attached: registration.docx', { timeout: 15000 });
  await expect(question).toContainText('Recorded: Yes');
  await expect(question).toContainText('Revision 1');
  await expect(question).not.toContainText('Required evidence outstanding');
  await expect(summary).toContainText('Green · Good to proceed');
  await expect(summary).toContainText('Score: 49');
  await expect(summary.getByText('CE-001', { exact: true })).toHaveCount(0);
  await expect(question.getByRole('link', { name: 'Preview evidence for CE-001', exact: true })).toHaveCount(0);

  // Open the separate image view from the actual Angular link, not a hand-built
  // URL. Fetching the ordinary link must still download the original bytes.
  const optional = page.getByRole('region', { name: 'CE-005 assessment question' });
  await page.locator('#CE-005-attachment').setInputFiles({ name: 'support.png', mimeType: 'image/png', buffer: png });
  const imageSaved = page.waitForResponse(r => r.url().endsWith('/CE-005/evidence') && r.request().method() === 'POST');
  await optional.getByRole('button', { name: 'Attach evidence' }).click();
  const imageResponse = await imageSaved;
  expect(imageResponse.status()).toBe(200);
  const imageId = (await imageResponse.json()).id;
  const imagePath = origin + '/api/ui/clients/' + id + '/acceptance/evidence/' + imageId;
  const preview = optional.getByRole('link', { name: 'Preview evidence for CE-005', exact: true });
  await expect(preview).toBeVisible({ timeout: 15000 });
  const opened = context.waitForEvent('page');
  const navigated = context.waitForEvent('response', r => r.url() === imagePath + '?preview=true');
  await preview.click();
  const [imagePage, inlined] = await Promise.all([opened, navigated]);
  expect(inlined.status()).toBe(200);
  expect(inlined.headers()['content-disposition']).toBe('inline');
  expect(inlined.headers()['content-security-policy']).toBe('sandbox');
  expect(inlined.headers()['x-content-type-options']).toBe('nosniff');
  expect(inlined.headers()['cache-control']).toBe('no-store');
  await expect(imagePage).toHaveURL(imagePath + '?preview=true');
  await expect(imagePage.locator('img')).toHaveJSProperty('naturalWidth', 1);
  expect(await imagePage.evaluate(() => window.opener === null)).toBe(true);
  await imagePage.close();
  const download = optional.getByRole('link', { name: 'Download attached evidence for CE-005' });
  await expect(download).toHaveAttribute('href', imagePath.slice(origin.length));
  const original = await context.request.get(imagePath);
  expect(original.status()).toBe(200);
  expect(original.headers()['content-disposition']).toMatch(/^attachment;/);
  expect(await original.body()).toEqual(png);
  await expect(summary).toContainText('Green · Good to proceed');
  await expect(summary).toContainText('Score: 49');

  // Fit the complete calculation below the sticky workspace header for each capture.
  await page.setViewportSize({ width: 1440, height: 2400 });
  const captureReview = async (name: string) => {
    await summary.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const bounds = await summary.boundingBox();
    expect(bounds!.y).toBeGreaterThan(80);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(2400);
    await summary.screenshot({ path: info.outputPath(name + '-review-1440.png') });
  };
  await expect(summary).toContainText('All required evidence is attached.');
  await captureReview('complete');
  const timings: { writeMs: number; readMs: number }[] = [];
  const choose = async (code: string, answer: string, outcome: string) => {
    const row = page.getByRole('region', { name: code + ' assessment question' });
    await page.locator('#' + code + '-answer').selectOption(answer);
    const saved = page.waitForResponse(r => r.url().endsWith('/acceptance/answers/' + code) && r.request().method() === 'POST');
    const save = row.getByRole('button', { name: 'Save response' });
    await expect(summary).not.toContainText(outcome);
    const start = performance.now();
    await save.click();
    expect((await saved).status()).toBe(204);
    await expect(summary).toContainText(outcome, { timeout: 15000 });
    await expect(row).toContainText('Recorded: ' + answer);
    if (process.env['MEASURE_ASSESSMENT_BROWSER'] === '1') {
      // Include Playwright interaction and rendering waits. A successful POST alone is insufficient.
      await expect(summary.getByText(outcome, { exact: true })).toBeVisible();
      const writeMs = performance.now() - start;
      const loaded = page.waitForResponse(r => r.url() === origin + '/api/ui/clients/' + id + '/assessment' && r.request().method() === 'GET');
      const readStart = performance.now();
      await page.reload();
      expect((await loaded).status()).toBe(200);
      await expect(summary.getByText(outcome, { exact: true })).toBeVisible({ timeout: 15000 });
      await expect(row).toContainText('Recorded: ' + answer);
      timings.push({ writeMs: Math.ceil(writeMs), readMs: Math.ceil(performance.now() - readStart) });
    }
  };
  await choose('CE-071', 'Yes', 'Red · Do not continue');
  await expect(summary).toContainText('CE-071: Are there prohibited non-audit services');
  await captureReview('red');
  await choose('CE-071', 'No', 'Green · Good to proceed');
  await choose('CE-005', 'No', 'Amber · Partner decision required');
  await captureReview('amber');
  await choose('CE-005', 'Yes', 'Green · Good to proceed');
  await context.close();
  if (process.env['MEASURE_ASSESSMENT_BROWSER'] === '1') {
    expect(timings).toHaveLength(4);
    console.log('AC-48 assessment browser', JSON.stringify(timings));
  }
});

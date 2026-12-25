import { expect, test } from '@playwright/test';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const total = 50_000;

// The server sends 200 accounts at a time, and the browser draws only the ones in view.
test('[T047] an import of 50,000 accounts stays small in the page and keeps focus and selection while scrolling', async ({ page }) => {
  const asked: number[] = [];
  const created = '2026-10-01T10:00:00.000Z', batch = { id: id(1), status: 'MAPPING_REQUIRED', error: null, rowCount: total, version: 1, createdAt: created };
  await page.route('**/api/v1/identity/config', route => route.fulfill({ json: { provider: 'development' } }));
  await page.route('**/api/v1/engagements/*/taxonomies**', route => route.fulfill({ json: [{ id: id(2), name: 'Lines', version: 1, status: 'APPROVED', createdAt: created, approvedAt: created,
    lines: [{ id: id(3), code: 'Revenue', label: 'Revenue', statementSection: 'INCOME', sortOrder: 0 }, { id: id(4), code: 'Cash', label: 'Cash', statementSection: 'ASSETS', sortOrder: 1 }] }] }));
  await page.route('**/api/v1/engagements/*/imports**', route => route.fulfill({ json: [batch] }));
  await page.route('**/api/v1/engagements/*/imports/*', route => route.fulfill({ json: batch }));
  await page.route('**/api/v1/engagements/*/imports/*/summary', route => route.fulfill({ json: [] }));
  await page.route('**/api/v1/engagements/*/imports/*/rows/*/lease', route => route.fulfill({ json: { available: false, action: 'acquire', reason: 'REDIS_UNAVAILABLE' } }));
  await page.route('**/api/v1/engagements/*/imports/*/rows?**', route => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset'));
    asked.push(offset);
    return route.fulfill({ json: { total, rows: Array.from({ length: 200 }, (_, i) => ({ id: id(1000 + offset + i), code: String(offset + i).padStart(6, '0'), name: `Account ${offset + i}`,
      current: '1.000000', prior: '0.000000', fsli: null, version: 1 })) } });
  });
  await page.goto('/');
  await page.getByLabel('Local development access token').fill('grid-fixture');
  await page.getByRole('button', { name: 'Load imports' }).click();
  await page.getByLabel('Select import').selectOption(id(1));

  const grid = page.getByLabel('Trial Balance accounts', { exact: true }), rows = grid.locator('.grid-row');
  await expect(page.getByText('1–200 of 50000 accounts')).toBeVisible();
  await expect(rows.first()).toContainText('000000');
  expect(asked).toEqual([0]);
  expect(await rows.count()).toBeLessThan(60);

  const choice = grid.getByLabel('FSLI for 000002');
  await choice.focus();
  await choice.selectOption('Cash');
  // The edit lock is checked in between, which switches the list off for a moment.
  await expect(choice).toBeEnabled();
  await expect(choice).toBeFocused();
  await grid.evaluate(element => { element.scrollTop = 72; });
  await expect(choice).toBeFocused();
  await grid.evaluate(element => { element.scrollTop = 72 * 150; });
  await expect(grid.getByLabel('FSLI for 000150')).toBeVisible();
  expect(await rows.count()).toBeLessThan(60);
  // Scrolling inside the page asks the server for nothing.
  expect(asked).toEqual([0]);
  await grid.evaluate(element => { element.scrollTop = 0; });
  await expect(grid.getByLabel('FSLI for 000002')).toHaveValue('Cash');

  // The next 200 accounts come from the server. Unsaved work is not lost on the way.
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('201–400 of 50000 accounts')).toBeVisible();
  await expect.poll(() => asked).toEqual([0, 200]);
  await expect(rows.filter({ hasText: '000200' })).toBeVisible();
  expect(await rows.count()).toBeLessThan(60);
});

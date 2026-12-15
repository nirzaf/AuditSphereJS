import { expect, test } from 'bun:test';
import { affectsUi } from '../scripts/ui-affected.ts';

test('independent workspace and documentation edits leave extra UI coverage unchanged', () => {
  expect(affectsUi(['apps/api/src/main.ts', 'apps/web/src/main.ts', 'docs/setup.md'])).toBe(false);
});

test('UI sources, shared dependencies and unknown paths select the full Angular UI suite', () => {
  for (const path of [
    'apps/ui/src/main.ts',
    'packages/contracts/src/index.ts',
    'bun.lock',
    'angular.json',
    'scripts/ui-affected.ts',
    '.github/workflows/ci.yml',
    'unknown',
  ]) {
    expect(affectsUi(['README.md', path])).toBe(true);
  }
});

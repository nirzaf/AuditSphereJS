import { expect, test } from 'bun:test';
import { affectsUi, uiShard } from '../scripts/ui-affected.ts';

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

test('UI shards cover every file once regardless of directory enumeration order', () => {
  const files = Array.from({ length: 202 }, (_, i) => 'feature/' + i + '.spec.ts');
  const shards = [1, 2, 3].map((index) => uiShard(files, index));
  expect(shards.map((shard) => shard.length)).toEqual([68, 67, 67]);
  expect(shards.flat().sort()).toEqual(files.slice().sort());
  expect(uiShard(files.reverse(), 1)).toEqual(shards[0]);
  expect(() => uiShard(files, 4)).toThrow();
  expect(() => uiShard([], 1)).toThrow();
});

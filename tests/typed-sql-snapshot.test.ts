import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { comparableSnapshot } from '../scripts/typed-sql-snapshot.ts';

test('TypedSQL ignores only line endings and the permutation of generated query exports', () => {
  const a = 'export * from "./sql/account.js"';
  const b = 'export * from "./sql/balance.js"';
  const compare = (text: string) => comparableSnapshot('sql.ts', text);
  const expected = compare([a, b].join('\n\n'));
  assert.equal(compare([b, a].join('\r\n\r\n')), expected);
  for (const changed of [a, [a, a], [a, b, b], [a, b.replace('balance', 'other')], [a, b, 'export const other = true']]) {
    assert.notEqual(compare(typeof changed === 'string' ? changed : changed.join('\n\n')), expected);
  }
  const query = (text: string) => comparableSnapshot('sql/account.ts', text);
  assert.notEqual(query('SELECT 1'), query('SELECT 2'));
  assert.notEqual(query([a, b].join('\n')), query([b, a].join('\n')));
});

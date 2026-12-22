import { expect, test } from 'bun:test';
import { coversOutstandingCases } from '../src/modules/reporting/holding-letter.js';

test('holding letters cover the same cases in any order, never a changed or malformed list', () => {
  const current = ['first', 'second'];
  expect(coversOutstandingCases(['second', 'first'], current)).toBe(true);
  for (const prior of [null, {}, ['first'], ['first', 'third'], ['first', 'first'], [...current, 'third']]) {
    expect(coversOutstandingCases(prior, current)).toBe(false);
  }
});

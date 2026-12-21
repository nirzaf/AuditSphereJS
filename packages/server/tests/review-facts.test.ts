import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { collectReviewFacts, type ReviewPage } from '../src/platform/review-facts.js';

const facts = Array.from({ length: 10_001 }, (_, index) => ({ id: String(index).padStart(5, '0'), verified: index === 0 }));
type Fact = typeof facts[number];
function reader(rows: Fact[]): ReviewPage<Fact> {
  return async (after, take) => {
    const start = after === undefined ? 0 : rows.findIndex(row => row.id === after) + 1;
    assert.ok(after === undefined || start > 0, 'each source needs its own cursor');
    return rows.slice(start, start + take);
  };
}

test('offboarding preserves the ordered inline evidence through the exact 10,000-row boundary', async () => {
  const supported = facts.slice(0, 10_000);
  const result = await collectReviewFacts([reader(supported)], undefined, row => !row.verified);
  assert.deepEqual(result, { count: 9999, facts: supported });
});

test('large reviews hash every fact in order across sources even when verified rows do not count', async () => {
  const pages = [reader(facts.slice(0, 9981)), reader(facts.slice(9981))];
  const result = await collectReviewFacts(pages, undefined, row => !row.verified);
  const sha256 = createHash('sha256').update(facts.map(row => JSON.stringify(row) + '\n').join('')).digest('hex');
  assert.deepEqual(result, { count: 10_000, facts: { count: 10_000, sha256 } });
  assert.deepEqual(await collectReviewFacts([reader(facts)], undefined, row => !row.verified), result);
});

test('a late scope mismatch or unavailable source withholds the entire review', async () => {
  assert.equal(await collectReviewFacts([reader(facts)], row => row.id !== '10000'), null);
  assert.equal(await collectReviewFacts([reader(facts), async () => null]), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateLifecycleRegister } from '../scripts/parity/lifecycle-register.js';

test('lifecycle register covers A–X with existing evidence and rejects gaps or duplicates', () => {
  const rows = validateLifecycleRegister(JSON.parse(readFileSync('docs/parity/lifecycle.json', 'utf8')));
  assert.equal(rows.length, 24);
  assert.throws(() => validateLifecycleRegister(rows.slice(1)));
  assert.throws(() => validateLifecycleRegister(rows.map((r, i) => i === 1 ? { ...r, step: 'A' } : r)));
  assert.throws(() => validateLifecycleRegister(rows, () => false), /Missing lifecycle evidence/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateAdjustmentPlan } from '../src/modules/fieldwork/adjustment-calculation.js';
import { UiError } from '../src/platform/ui-errors.js';

const rows = [{ accountCode: 'a', amount: '-9999999999999.999999' }, { accountCode: 'Å', amount: '0' },
  { accountCode: '001', amount: '9999999999999.999999' }, { accountCode: 'Z', amount: '0' }];
const original = { journalId: 'AJ-001', reflectionState: 'NOT_REFLECTED', lines: [
  { accountCode: '001', debit: '10.000002', credit: '0' }, { accountCode: 'a', debit: '0', credit: '10.000002' }] };
const reversal = { ...original, journalId: 'AJ-001-R', lines: original.lines.map(l => ({ ...l, debit: l.credit, credit: l.debit })) };

test('C11 matches .NET ordinal balance hashes, retains micro-units, and cancels a reversal exactly', () => {
  const raw = calculateAdjustmentPlan(rows, []);
  assert.equal(raw.resultHash, 'aa6b12a3973b12e3838a2fed7719387c1b763d2e1477df63009b35fbf386e858');
  const adjusted = calculateAdjustmentPlan(rows, [original]);
  assert.equal(adjusted.resultHash, '8e2dbaf30132d8337a345cf3908a7cd7d615b3384d6c2aa2f8f0b92035f78920');
  assert.equal(adjusted.debits, '10000000000010.000001');
  assert.equal(adjusted.credits, adjusted.debits);
  assert.deepEqual(calculateAdjustmentPlan([...rows].reverse(), [original, reversal]), { ...raw, appliedCount: 2 });
  assert.equal(rows[0].amount, '-9999999999999.999999');
});

test('C11 excludes already reflected journals and refuses repeated, unresolved or invalid contributions', () => {
  for (const reflectionState of ['REFLECTED', 'NOT_APPLICABLE'])
    assert.deepEqual(calculateAdjustmentPlan(rows, [{ ...original, reflectionState }]), calculateAdjustmentPlan(rows, []));
  for (const reflectionState of ['PARTIALLY_REFLECTED', 'UNKNOWN', 'UNSUPPORTED'])
    assert.throws(() => calculateAdjustmentPlan(rows, [{ ...original, reflectionState }]), UiError);
  assert.throws(() => calculateAdjustmentPlan(rows, [original, original]), UiError);
  assert.throws(() => calculateAdjustmentPlan(rows, Array.from({ length: 101 }, (_, i) => ({ ...original, journalId: String(i) }))), UiError);
  assert.throws(() => calculateAdjustmentPlan(rows, [{ ...original, lines: [original.lines[0], original.lines[0]] }]), UiError);
  assert.throws(() => calculateAdjustmentPlan([...rows, rows[0]], []), UiError);
  assert.throws(() => calculateAdjustmentPlan(rows.slice(1), []), UiError);
  assert.throws(() => calculateAdjustmentPlan([], []), UiError);
});

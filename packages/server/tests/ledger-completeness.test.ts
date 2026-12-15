import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ledgerCompleteness } from '../src/modules/fieldwork/ledger-completeness.js';

const row = (accountCode: string, amount: string) => ({ accountCode, amount });
const period = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
const postingDate = '2025-04-01';

test('C09 v2 retains offsetting differences, ordinal Unicode and unknown opening in both .NET identities', () => {
  const input = {
    ...period, opening: [row('A', '99999999999999.999999'), row('B', '-99999999999999.999999')],
    closing: [row('𐐀', '0'), row('B', '-99999999999999.999998'), row('A', '99999999999999.999998')],
    journals: [{ postingDate, lines: [row('B', '-0.000001'), row('A', '0.000001')] }],
  };
  const result = ledgerCompleteness(input);
  // Reproduce with pwsh -NoProfile -File docs/evidence/C09/completeness-reference.ps1.
  assert.equal(result.accountResidualDigest, '2fc9097193edf72dd73a9f419c2ec8cb55499bc86c6d2a25820a0d4bd0be19b6');
  assert.equal(result.openingMovementResidualDigest, '335148b8cdda788522ce4ba446d3b8d0fde7fe48f3708a067c3b2365257ddaa9');
  assert.equal(result.absoluteResidual, '0.000004');
  assert.equal(result.openingMovementResidual, '0.000004');
  assert.equal(result.matchedAccountCount, 0);
  assert.equal(result.mismatchedAccountCount, 2);
  assert.equal(result.status, 'UNRECONCILED');
  assert.equal(result.completenessDisclosure, 'OPENING_ACCOUNT_COVERAGE_MISSING');
  assert.deepEqual(result.residuals.map(r => r.movementClosingDifference), ['0.000002', '-0.000002', null]);
  assert.deepEqual(result.residuals.map(r => r.openingMovementDifference), ['-0.000002', '0.000002', null]);
  assert.deepEqual(ledgerCompleteness({ ...input, closing: input.closing.toReversed() }), result);
});

test('C09 zero is distinct from missing opening and a balanced result can still have incomplete extraction', () => {
  const closing = [row('Cash', '1.000001'), row('cash', '-1.000001')];
  const opening = [row('Cash', '0'), row('cash', '0')];
  const journals = [{ postingDate, lines: [row('Cash', '0.000001'), row('cash', '-1.000001'), row('Cash', '1')] }];
  const clean = ledgerCompleteness({ ...period, closing, opening, journals });
  assert.equal(clean.status, 'RECONCILED');
  assert.equal(clean.matchedAccountCount, 2);
  assert.equal(clean.incompleteExtract, false);
  const unknown = ledgerCompleteness({ ...period, closing, opening: null, journals });
  assert.equal(unknown.status, 'UNRECONCILED');
  assert.equal(unknown.absoluteResidual, '0.000000');
  assert.equal(unknown.completenessDisclosure, 'OPENING_DATASET_NOT_PROVIDED');
  assert.notEqual(unknown.accountResidualDigest, clean.accountResidualDigest);
  const incomplete = ledgerCompleteness({ ...period, closing, opening, journals: [
    ...journals, { postingDate: period.periodEnd, lines: [row('Cash', '0')] },
  ], expectedCounts: { transactions: 3, lines: 5 } });
  assert.equal(incomplete.status, 'RECONCILED');
  assert.equal(incomplete.incompleteExtract, true);
  assert.equal(incomplete.journalExceptionCount, 1);
  assert.equal(incomplete.completenessDisclosure, 'MALFORMED_JOURNAL_GROUPS;INCOMPLETE_BATCH_COUNTS');
  assert.equal(incomplete.coverageStart, postingDate);
  assert.equal(incomplete.coverageEnd, period.periodEnd);
  assert.throws(() => ledgerCompleteness({ ...period, closing, opening, journals: [] }));
  assert.throws(() => ledgerCompleteness({ ...period, closing, opening, journals, periodEnd: '2025-03-31' }));
});

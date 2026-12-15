import { expect, test } from 'bun:test';
import { packageValidationStatus } from '../src/modules/reporting/package-validation.js';

test('package validation requires one passing result per canonical code and supplementary evidence', () => {
  const hash = 'e'.repeat(64);
  const complete = ['TB_BALANCED', 'MAPPING_COMPLETE', 'ADJUSTMENTS_REPRODUCIBLE', 'PACKAGE_BALANCED',
    'STATEMENT_CROSS_CAST', 'ACCOUNTING_EQUATION', 'EQUITY_ROLLFORWARD', 'EQUITY_PROFIT',
    'COMPARATIVE_CONSISTENCY', 'NOTE_TO_FACE_TOTALS', 'CASH_FLOW_SOURCE_LINEAGE'].map(code => ({ code, passed: true }));
  expect(packageValidationStatus(hash, complete)).toBe('VALIDATED');
  expect(packageValidationStatus(null, complete)).toBe('REVIEW_REQUIRED');
  for (const row of complete) {
    const rest = complete.filter(r => r !== row);
    for (const rows of [rest, [...complete, row], [...rest, { ...row, passed: false }], [...rest, { ...row, passed: 'true' }]])
      expect(packageValidationStatus(hash, rows)).toBe('REVIEW_REQUIRED');
  }
});

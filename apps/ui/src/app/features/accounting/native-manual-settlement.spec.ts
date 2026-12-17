import { describe, expect, it } from 'vitest';
import { retainedNativeSettlement, validateNativeSettlementSetup } from './open-item-allocations';

describe('Native manual settlement draft basis', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const scope = { canPrepare: true, periodId: id, start: '2026-01-01', end: '2026-12-31', currency: 'QAR' };
  const draft = { journalId: id, status: 'DRAFT', revision: '1', journalNumber: 'SYN-DRAFT', description: 'Manual record',
    postingDate: '2026-01-02', lines: [
      { lineNumber: 1, accountCode: '101', accountName: 'Cash', debit: '1.250001', credit: '0.000000' },
      { lineNumber: 2, accountCode: '111', accountName: 'Receivable control', debit: '0.000000', credit: '1.250001' },
    ] };
  it('requires exact native capability and currency', () => {
    expect(validateNativeSettlementSetup(scope, 'QAR')).toEqual(scope);
    expect(() => validateNativeSettlementSetup({ ...scope, canPrepare: false }, 'QAR')).toThrow();
    expect(() => validateNativeSettlementSetup(scope, 'USD')).toThrow();
  });
  it('requires the exact retained journal identity, draft-only state, and balanced exact lines', () => {
    expect(retainedNativeSettlement({ draft }, id).lines[0].debit).toBe('1.250001');
    expect(() => retainedNativeSettlement({ draft: { ...draft, status: 'POSTED' } }, id)).toThrow();
    expect(() => retainedNativeSettlement({ draft: { ...draft, lines: [draft.lines[0], { ...draft.lines[1], credit: '1.250002' }] } }, id)).toThrow();
    expect(() => retainedNativeSettlement({ draft }, scope.start)).toThrow();
  });
});

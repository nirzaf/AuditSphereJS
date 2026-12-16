import { describe, expect, it } from 'vitest';
import { balancedNativeOpening, decodeOpeningSetup } from './native-manual-opening';

describe('First native opening scope', () => {
  const period = { id: '11111111-1111-4111-8111-111111111111', code: 'FIRST', start: '2026-01-01', end: '2026-12-31',
    basis: 'STATUTORY', currency: 'QAR', status: 'DRAFT', revision: '1' };
  const setup = { period, canPrepare: true, canApprove: false };
  it('requires the first draft revision, matching currency, and separate valid capability', () => {
    expect(decodeOpeningSetup(setup, 'QAR')).toEqual(setup);
    expect(() => decodeOpeningSetup({ ...setup, canApprove: true }, 'QAR')).toThrow();
    expect(() => decodeOpeningSetup({ ...setup, period: { ...period, revision: '2' } }, 'QAR')).toThrow();
    expect(() => decodeOpeningSetup(setup, 'USD')).toThrow();
  });
  it('compares amounts at six decimals without accepting repeated or double-sided rows', () => {
    const lines = [{ accountCode: '101', debit: '10.000001', credit: '0' }, { accountCode: '301', debit: '0', credit: '10.000001' }];
    expect(balancedNativeOpening(lines)).toBe(true);
    expect(balancedNativeOpening([{ ...lines[0], debit: '10.000002' }, lines[1]])).toBe(false);
    expect(balancedNativeOpening([lines[0], { ...lines[1], accountCode: '101' }])).toBe(false);
    expect(balancedNativeOpening([{ ...lines[0], credit: '0.000001' }, lines[1]])).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { decodeInvoiceSetup, exactNativeInvoiceAmount, nativeInvoiceRevision } from './native-invoice-drafts';

describe('Native invoice draft entry', () => {
  const scope = { canCreate: true, period: { id: '11111111-1111-4111-8111-111111111111',
    code: 'CURRENT', start: '2026-01-01', end: '2026-12-31', basis: 'STATUTORY', currency: 'QAR', status: 'DRAFT', revision: '1' } };
  it('pins the first real matching-currency period and refuses invalid capability', () => {
    expect(decodeInvoiceSetup(scope, 'QAR')).toEqual(scope);
    expect(() => decodeInvoiceSetup(scope, 'USD')).toThrow();
    expect(() => decodeInvoiceSetup({ ...scope, canCreate: 'true' }, 'QAR')).toThrow();
    expect(() => decodeInvoiceSetup({ ...scope, period: { ...scope.period, start: '2026-02-30' } }, 'QAR')).toThrow();
    expect(() => decodeInvoiceSetup({ ...scope, period: { ...scope.period, revision: '2' } }, 'QAR')).toThrow();
  });
  it('only accepts exact decimal text without commas, exponent, sign, or excess precision', () => {
    for (const value of ['0', '12.50', '1.000001']) expect(exactNativeInvoiceAmount(value)).toBe(true);
    for (const value of ['-1', '+1', '01', '1,234', '1e2', '1.0000001']) expect(exactNativeInvoiceAmount(value)).toBe(false);
  });
  it('validates exact retained int64 revisions and immutable predecessor evidence', () => {
    const previous = '11111111-1111-4111-8111-111111111111';
    expect(nativeInvoiceRevision('1', null)).toBe(true);
    expect(nativeInvoiceRevision('2', previous)).toBe(true);
    expect(nativeInvoiceRevision('2', null)).toBe(false);
    expect(nativeInvoiceRevision('1', previous)).toBe(false);
    expect(nativeInvoiceRevision('9223372036854775807', previous)).toBe(true);
    expect(nativeInvoiceRevision('9223372036854775808', previous)).toBe(false);
  });

});

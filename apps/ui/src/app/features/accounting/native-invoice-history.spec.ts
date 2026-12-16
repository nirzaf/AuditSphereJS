import { describe, expect, it } from 'vitest';
import { nativePurchaseHistory } from './native-invoice-history';

describe('Native retained purchase submissions', () => {
  const id = (n: number) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
  const row = { nativeReturnOnly: true, clientId: id(1), invoiceId: id(2), submissionId: id(3), journalId: id(4),
    supplierId: id(5), makerId: id(6), voucherReference: 'P1', supplierInvoiceReference: 'SUP-001', state: 'SUBMITTED',
    gross: '12.500000', currency: 'QAR', decision: null, decisionReason: null, hasOpenItem: false, openItemCreated: false,
    deliveryState: 'NOT_REQUESTED', issueStatus: 'NOT_REQUESTED' };
  it('retains distinct submissions of one invoice without conflation', () => {
    expect(nativePurchaseHistory([row, { ...row, submissionId: id(7) }], id(1))).toHaveLength(2);
    expect(() => nativePurchaseHistory([row, row], id(1))).toThrow();
  });
  it('refuses foreign rows or outcomes outside native return-only scope', () => {
    expect(() => nativePurchaseHistory([{ ...row, clientId: id(9) }], id(1))).toThrow();
    expect(() => nativePurchaseHistory([{ ...row, hasOpenItem: true }], id(1))).toThrow();
    expect(() => nativePurchaseHistory([{ ...row, state: 'POSTED' }], id(1))).toThrow();
  });
});

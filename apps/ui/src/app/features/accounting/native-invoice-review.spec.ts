import { describe, expect, it } from 'vitest';
import { decodeNativeInvoiceReviewSetup, parseNativeReturnPreview } from './native-invoice-review';

const id = (n: number) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
const lines = [{ lineNumber: 1, accountId: id(1), accountCode: '101', debit: '12.50', credit: '0' },
  { lineNumber: 2, accountId: id(2), accountCode: '211', debit: '0', credit: '12.50' }];
const base = { clientId: id(3), invoiceId: id(4), periodId: id(5), makerId: id(6), submissionId: id(7),
  nativeReturnOnly: true, canReturn: true, canPost: false, digest: 'd'.repeat(64),
  manifest: { draftId: id(8), draftHash: 'a'.repeat(64), sourceReceiptId: null, sourceReceiptHash: null, lines } };
describe('Native invoice return review contracts', () => {
  it('requires a validated distinct actor, exact retained submission, and no posting', () => {
    expect(parseNativeReturnPreview(base, id(3), id(9), 'sales', null, id(7)).submissionId).toBe(id(7));
    expect(() => parseNativeReturnPreview(base, id(3), id(6), 'sales', null, id(7))).toThrow();
    expect(() => parseNativeReturnPreview(base, id(3), id(9), 'sales', null, id(10))).toThrow();
    expect(() => parseNativeReturnPreview({ ...base, canPost: true }, id(3), id(9), 'sales', null, id(7))).toThrow();
  });
  it('rejects malformed scope roles and even a one-micro-unit imbalance', () => {
    expect(decodeNativeInvoiceReviewSetup({ canSubmit: false, canReturn: true, controlRoles: [] }).canReturn).toBe(true);
    expect(() => decodeNativeInvoiceReviewSetup({ canSubmit: true, canReturn: false, controlRoles: [{ role: 'REVENUE' }] })).toThrow();
    expect(() => parseNativeReturnPreview({ ...base, manifest: { ...base.manifest, lines: [lines[0], { ...lines[1], credit: '12.500001' }] } }, id(3), id(9), 'purchase', null, id(7))).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { decodeNativeOpenBalances, decodeNativeOpenReconciliation } from './native-invoice-open-items';

const id = (n: number) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
const scope = { periodId: id(2), currency: 'QAR', start: '2026-01-01', end: '2026-12-31', periodCode: 'FY', canRead: true as const };
const asOfDate = '2026-06-30';
describe('Native open principal reconciliation', () => {
  it('rejects unmarked and settled rows and preserves exact overdue principal', () => {
    const row = { nativeInvoiceOnly: true, kind: 'SALES_INVOICE', openItemId: id(1), sourceDocumentId: id(3), counterpartyId: id(4),
      counterpartyName: 'Synthetic', currency: 'QAR', originalAmount: '10.000001', appliedAmount: '0.000000', openAmount: '10.000001',
      dueDate: '2026-06-29', asOfDate, status: 'OVERDUE' };
    expect(decodeNativeOpenBalances([row], scope, asOfDate)[0].openAmount).toBe('10.000001');
    expect(() => decodeNativeOpenBalances([{ ...row, nativeInvoiceOnly: false }], scope, asOfDate)).toThrow();
    expect(() => decodeNativeOpenBalances([{ ...row, appliedAmount: '0.000001' }], scope, asOfDate)).toThrow();
  });
  it('asserts the explicit no-settlement basis and exact difference identity', () => {
    const account = { accountId: id(5), accountCode: '110', accountName: 'Control', role: 'AR', ledgerBalance: '10.000001',
      openItemBalance: '10.000000', difference: '0.000001', openItemCount: 1, status: 'UNRECONCILED' };
    const report = { clientId: id(1), asOfDate, currency: scope.currency, periodId: scope.periodId, periodCode: scope.periodCode,
      nativeInvoiceOnly: true, ledgerBasis: 'POSTED_NATIVE_CLIENT_JOURNALS_TO_AS_OF_DATE', allocationBasis: 'NO_SETTLEMENTS_SUPPORTED',
      openingDetailStatus: 'NO_APPROVED_OPENING', unlinkedOpenItemCount: 0, accounts: [account], reconciled: false };
    expect(decodeNativeOpenReconciliation(report, id(1), scope, asOfDate).reconciled).toBe(false);
    expect(() => decodeNativeOpenReconciliation({ ...report, accounts: [{ ...account, difference: '0.000002' }] }, id(1), scope, asOfDate)).toThrow();
  });
});

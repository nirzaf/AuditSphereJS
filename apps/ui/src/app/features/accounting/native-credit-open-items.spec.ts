import { describe, expect, it } from 'vitest';
import { decodeNativeOpenBalances, decodeNativeOpenReconciliation } from './native-invoice-open-items';

const id = (n: number) => '10000000-0000-4000-8000-00000000000' + n;
describe('Posted credit principal proof', () => {
  const scope = { periodId: id(1), start: '2026-01-01', end: '2026-12-31', currency: 'QAR', periodCode: 'FY', canRead: true as const };
  const asOfDate = '2026-01-02', flags = { nativeInvoiceAndCreditOnly: true, nativeInvoiceOnly: false };
  const row = { ...flags, counterpartyId: id(2), counterpartyName: 'Synthetic', currency: 'QAR', status: 'OUTSTANDING', asOfDate, appliedAmount: '0.000000' };
  const invoice = { ...row, kind: 'SALES_INVOICE', openItemId: id(3), sourceDocumentId: id(4),
    dueDate: '2026-01-31', openAmount: '12.500000', originalAmount: '12.500000' };
  const credit = { ...row, kind: 'SALES_CREDIT', openItemId: id(5), sourceDocumentId: id(6),
    dueDate: null, openAmount: '1.250001', originalAmount: '1.250001' };
  it('separates retained credits without changing invoice principal', () => {
    expect(decodeNativeOpenBalances([invoice, credit], scope, asOfDate).map(row => [row.credit, row.openAmount]))
      .toEqual([[false, '12.500000'], [true, '1.250001']]);
    expect(() => decodeNativeOpenBalances([invoice], scope, asOfDate)).toThrow();
    expect(() => decodeNativeOpenBalances([invoice, { ...credit, dueDate: '2026-01-31' }], scope, asOfDate)).toThrow();
    expect(() => decodeNativeOpenBalances([invoice, { ...credit, appliedAmount: '0.000001' }], scope, asOfDate)).toThrow();
  });
  it('retains exact net signed control and combined count', () => {
    const account = { role: 'AR', accountId: id(7), accountCode: '111', accountName: 'AR', ledgerBalance: '11.249999',
      openItemBalance: '11.249999', difference: '0.000000', openItemCount: 2, status: 'RECONCILED' };
    const result = { ...flags, clientId: id(8), periodId: scope.periodId, periodCode: scope.periodCode,
      currency: scope.currency, asOfDate, ledgerBasis: 'POSTED_NATIVE_CLIENT_JOURNALS_TO_AS_OF_DATE',
      allocationBasis: 'NO_SETTLEMENTS_SUPPORTED', openingDetailStatus: 'NO_APPROVED_OPENING',
      unlinkedOpenItemCount: 0, reconciled: true, accounts: [account] };
    expect(decodeNativeOpenReconciliation(result, id(8), scope, asOfDate)).toMatchObject({ combined: true, accounts: [account] });
    expect(() => decodeNativeOpenReconciliation({ ...result, accounts: [{ ...account, openItemBalance: '12.500000' }] }, id(8), scope, asOfDate)).toThrow();
  });
});

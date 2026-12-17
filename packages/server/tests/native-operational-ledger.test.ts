import { test, expect } from 'bun:test';
import { decodeNativeLedgerQuery, sumNativeLedgerSides } from '../src/modules/fieldwork/native-operational-ledger.js';

const periodId = '11111111-2222-4333-8444-555555555555';
const scope = { periodId, startDate: new Date('2026-01-01T00:00:00Z'), endDate: new Date('2026-12-31T00:00:00Z') };
const initial = { periodId, page: '0', pageSize: '100' };

test('native ledger normalizes supported filters and bigint snapshot without changing period dates', () => {
  for (const sourceType of ['SALES_INVOICE', 'PURCHASE_INVOICE'] as const)
    expect(decodeNativeLedgerQuery({ ...initial, sourceType }, scope).sourceType).toBe(sourceType);
  expect(decodeNativeLedgerQuery(initial, scope)).toMatchObject({ fromDate: '2026-01-01', toDate: '2026-12-31', page: 0, pageSize: 100 });
  expect(decodeNativeLedgerQuery({ ...initial, sourceType: ' reversal ' }, scope).sourceType).toBe('REVERSAL');
  expect(decodeNativeLedgerQuery({ ...initial, page: '1', postingSnapshotThrough: '9223372036854775807',
    sourceType: ' native_journal ', reference: ' 100%_reference ', includeZeroAccounts: 'false' }, scope)).toMatchObject({
    page: 1, postingSnapshotThrough: 9223372036854775807n, sourceType: 'NATIVE_JOURNAL', reference: '100%_reference',
  });
});

test('native ledger refuses changing scopes, unbounded pagination and unsupported source filters', () => {
  for (const overrides of [
    { page: '1' }, { pageSize: '201' }, { postingSnapshotThrough: '9223372036854775808' }, { postingSnapshotThrough: '-1' },
    { sourceType: 'SALES_CREDIT' }, { sourceType: 'PURCHASE_CREDIT' }, { sourceType:'SALES_RECEIPT' },
    { sourceType:'SUPPLIER_PAYMENT' }, { sourceType:'sales_credit_adjustment' }, { includeZeroAccounts: 'true' }, { counterpartyId: periodId },
    { fromDate: '2025-12-31' }, { toDate: '2027-01-01' }, { fromDate: '2026-02-29' },
    { fromDate: '2026-07-01', toDate: '2026-06-30' }, { accountCodeFrom: 'ZZZ', accountCodeTo: 'AAA' },
    { periodId: '11111111-2222-4333-8444-555555555556' }, { reference: ['one','two'] },
  ]) expect(() => decodeNativeLedgerQuery({ ...initial, ...overrides }, scope)).toThrow();
});

test('native ledger column totals preserve all six places beyond JS and per-line money ranges', () => {
  const a = { openingDebit: '9999999999999.999999', openingCredit: '0', periodDebit: '0.000001',
    periodCredit: '32.345678', closingDebit: '0', closingCredit: '32.345678' };
  expect(sumNativeLedgerSides([a,a])).toEqual({ openingDebit: '19999999999999.999998', openingCredit: '0',
    periodDebit: '0.000002', periodCredit: '64.691356', closingDebit: '0', closingCredit: '64.691356' });
  expect(sumNativeLedgerSides([])).toEqual({ openingDebit: '0', openingCredit: '0', periodDebit: '0', periodCredit: '0', closingDebit: '0', closingCredit: '0' });
});

test('native ledger selects the exact posted invoice and credit source without substituting a principal kind', () => {
  for (const sourceType of ['SALES_INVOICE','PURCHASE_INVOICE','SALES_CREDIT_NOTE','PURCHASE_CREDIT_NOTE'] as const) {
    expect(decodeNativeLedgerQuery({ ...initial, sourceType }, scope).sourceType).toBe(sourceType);
    expect(decodeNativeLedgerQuery({ ...initial, sourceType: ' '+sourceType.toLowerCase()+' ' }, scope).sourceType).toBe(sourceType);
  }
});

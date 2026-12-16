import { expect, test } from 'bun:test';
import { Decimal6 } from '../src/platform/decimal6.js';
import {
  calculateClientOperationalDocument, calculateClientOperationalJournal, clientNativeStoredAmount,
  CLIENT_NATIVE_MAXIMUM_STORED_AMOUNT as maximum,
} from '../src/modules/fieldwork/client-operational-journal-calculator.js';

const debit = (amount: string) => ({ debit: amount, credit: '0' });
const credit = (amount: string) => ({ credit: amount, debit: '0' });

test('preserves exact numeric(19,6) limits, zeros beyond scale, and max-value settlement', () => {
  expect(clientNativeStoredAmount(' 0000.0000010000000000000000 ')?.toString()).toBe('0.000001');
  expect(clientNativeStoredAmount('-0000.0000000')?.toString()).toBe('0.000000');
  const result = calculateClientOperationalJournal([debit(maximum), credit(maximum + '000')]);
  expect([result.valid, result.totalDebit.toString(), result.totalCredit.toString(), result.imbalance.toString(), result.error])
    .toEqual([true, maximum, maximum, '0.000000', null]);
  expect(calculateClientOperationalJournal([debit('0.000001'), credit('0.000001')]).valid).toBe(true);
});

test('rejects numeric overflow, actual fractional excess, negatives and any JS float transport', () => {
  for (const value of ['10000000000000', '79228162514264337593543950335', '-1', '-0.000001',
    '0.0000001', '1.000000000000000001', '1e-6', '1,000', 0.000001, 0, NaN, Infinity,
    null, Decimal6.fromInput('10000000000000'), Decimal6.fromInput('-1')]) {
    expect(clientNativeStoredAmount(value)).toBeNull();
  }
  expect(calculateClientOperationalJournal([debit('0.0000001'), credit('0.0000001')]).totalDebit.toString()).toBe('0.000000');
});

test('requires one positive side and reports the signed exact difference without rounding', () => {
  for (const lines of [null, [debit('1')], [null, credit('1')], [debit('0'), credit('1')],
    [{ debit: '1', credit: '1' }, credit('1')]]) expect(calculateClientOperationalJournal(lines).valid).toBe(false);
  expect(calculateClientOperationalJournal([debit('1'), credit('0.999999')]).imbalance.toString()).toBe('0.000001');
  expect(calculateClientOperationalJournal([debit('0.999999'), credit('1')]).imbalance.toString()).toBe('-0.000001');
});

test('separates the 100-line journal and 101-line document limits; totals can exceed the line maximum', () => {
  const lines = [...Array.from({ length: 50 }, () => debit(maximum)), ...Array.from({ length: 50 }, () => credit(maximum))];
  const result = calculateClientOperationalJournal(lines);
  expect(result.valid).toBe(true);
  expect(result.totalDebit.toString()).toBe('499999999999999.999950');
  const document = Array.from({ length: 100 }, () => debit('1')).concat(credit('100'));
  expect(calculateClientOperationalJournal(document).error).toBe('A journal needs 2 to 100 substantive lines.');
  expect(calculateClientOperationalDocument(document).valid).toBe(true);
  expect(calculateClientOperationalDocument([...document, credit('1')]).error).toBe('A journal needs 2 to 101 substantive lines.');
});

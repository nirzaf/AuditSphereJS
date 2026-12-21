import { expect, test } from 'bun:test';
import { isLedgerCalendarDate } from '../src/modules/practice/ledger-calendar-date.js';

test('firm ledger calendar date matches .NET DateOnly without normalizing bad input', () => {
  const cases: [string, boolean][] = [
    ['0000-02-29', false], ['0001-01-01', true], ['0004-02-29', true], ['2026-02-30', false],
    ['2028-02-29', true], ['2026-12-05', true], ['9999-12-31', true],
  ];
  expect(cases.map(([date]) => [date, isLedgerCalendarDate(date)])).toEqual(cases);
});

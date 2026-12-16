import { expect, test } from 'bun:test';
import { supportsAccountRole } from '../src/modules/fieldwork/account-role-types.js';

test('native receivables and payables reserve only asset and liability accounts respectively', () => {
  const roles = ['TAX_RECOVERABLE','TAX_PAYABLE','PURCHASE_ASSET','PURCHASE_EXPENSE','RETAINED_EARNINGS',
    'REVENUE','ROUNDING','FX','AR','AP','toString'];
  const eligible = (kind: string) => roles.filter(role => supportsAccountRole(role, kind));
  expect(eligible('ASSET')).toEqual(['TAX_RECOVERABLE','PURCHASE_ASSET','AR']);
  expect(eligible('LIABILITY')).toEqual(['TAX_PAYABLE','AP']);
  expect(eligible('EQUITY')).toEqual(['RETAINED_EARNINGS']);
  expect(eligible('INCOME')).toEqual(['REVENUE','ROUNDING','FX']);
  expect(eligible('EXPENSE')).toEqual(['PURCHASE_EXPENSE','ROUNDING','FX']);
  expect(eligible('REVENUE')).toEqual([]);
});

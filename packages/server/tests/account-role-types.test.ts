import { expect, test } from 'bun:test';
import { supportsAccountRole } from '../src/modules/fieldwork/account-role-types.js';

test('the supported native roles cannot designate receivables or payables control accounts', () => {
  const roles = ['TAX_RECOVERABLE','TAX_PAYABLE','PURCHASE_ASSET','PURCHASE_EXPENSE','RETAINED_EARNINGS',
    'REVENUE','ROUNDING','FX','AR','AP','toString'];
  const eligible = (kind: string) => roles.filter(role => supportsAccountRole(role, kind));
  expect(eligible('ASSET')).toEqual(['TAX_RECOVERABLE','PURCHASE_ASSET']);
  expect(eligible('LIABILITY')).toEqual(['TAX_PAYABLE']);
  expect(eligible('EQUITY')).toEqual(['RETAINED_EARNINGS']);
  expect(eligible('INCOME')).toEqual(['REVENUE','ROUNDING','FX']);
  expect(eligible('EXPENSE')).toEqual(['PURCHASE_EXPENSE','ROUNDING','FX']);
  expect(eligible('REVENUE')).toEqual([]);
});

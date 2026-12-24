import { expect, test } from 'bun:test';
import { Prisma } from '../src/generated/prisma/client.js';
import { suggestedAccountType } from '../src/modules/fieldwork/client-chart.js';

test('the number and the side of the balance suggest the type of an account', () => {
  const of = (code: string, balance: string) => suggestedAccountType(code, new Prisma.Decimal(balance));
  expect(of('1000', '55000')).toEqual({ accountType: 'ASSET', sure: true });
  expect(of('4000', '-380000.5')).toEqual({ accountType: 'INCOME', sure: true });
  expect(of('6000', '0')).toEqual({ accountType: 'EXPENSE', sure: true });
  // An overdraft under a bank number, and a code without a number, are for a person to decide.
  expect(of('1010', '-1')).toEqual({ accountType: 'ASSET', sure: false });
  expect(of('CASH', '5')).toEqual({ accountType: 'ASSET', sure: false });
  expect(of('LOAN', '-5')).toEqual({ accountType: 'LIABILITY', sure: false });
});

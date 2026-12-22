import { expect, test } from 'bun:test';
import { Prisma } from '../src/generated/prisma/client.js';
import { matchesFeeSplit } from '../src/modules/commercial/quotation-evidence.js';

function matches(fee: string, advance: string, balance: string, percent = '50') {
  return matchesFeeSplit({ agreedFee: new Prisma.Decimal(fee), advancePercent: new Prisma.Decimal(percent),
    milestones: [{ kind: 'BALANCE', amount: new Prisma.Decimal(balance) }, { kind: 'ADVANCE', amount: new Prisma.Decimal(advance) }] });
}

test('the advance rounds half-even once and the balance retains the exact remainder', () => {
  expect(matches('100.01', '50.00', '50.01')).toBe(true);
  expect(matches('100.03', '50.02', '50.01')).toBe(true);
  expect(matches('100.030001', '50.02', '50.010001')).toBe(true);
  expect(matches('100.01', '50.01', '50.00')).toBe(false);
  expect(matches('100.030001', '50.02', '50.01')).toBe(false);
  expect(matches('100.01', '50.00', '50.01', '49.9999')).toBe(false);
  expect(matches('0.01', '0', '0.01')).toBe(false);
});

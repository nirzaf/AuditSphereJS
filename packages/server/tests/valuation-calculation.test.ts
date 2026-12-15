import { UiError } from '../src/platform/ui-errors.js';
import { expect, test } from 'bun:test';
import { valuationAmounts, valuationIntent, valuationRequest } from '../src/modules/fieldwork/valuation-calculation.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const common = { methodologyVersion: 'v1', assumptionsHash: 'a'.repeat(64), reason: 'Test & tie', evidenceReference: 'R' };
const ecl = { ...common, method: 'PROVISION_MATRIX_V1', probabilityOfDefault: '0.25', lossGivenDefault: '0.5',
  managementOverlay: '1', managementExpectedLoss: '3', bookedAmount: '10' };
const inventory = { ...common, method: 'LOWER_COST_NRV_V1', quantity: '2.000001', unitCost: '3', nrvPerUnit: '2.5',
  obsolescenceReserve: '0.000001', bookAmount: '6' };
const parse = (fields: object, kind = 'ECL') => valuationRequest(kind, { requestId: id, reviewBasis: 'b'.repeat(64), fields }, false);

test('ECL rounds the final provision and binds the ordered .NET intent', () => {
  const request = parse(ecl);
  expect(valuationIntent({ firmId: id, userId: id, generation: '0' }, 'ECL', id, request))
    .toBe('4a195d5c3e971477f90d4e85610f18eb5d6fcb464430565f9e3a51a2ff46d7a4');
  expect(valuationAmounts('100.000001', request.fields)).toEqual({ eligibleExposure: '100.000001',
    calculatedAmount: '13.500000', bookedAmount: '10.000000', difference: '3.500000' });
  expect(valuationAmounts('-1', request.fields).calculatedAmount).toBe('1.000000');
  for (const [total, probabilityOfDefault, lossGivenDefault, managementOverlay, result] of [
    ['0.000001', '0.5', '1', '0.000001', '0.000002'],
    ['0.000003', '0.5', '0.5', '0', '0.000001'],
    ['9999999999999.999999', '0.999999', '0.999999', '0', '9999980000009.999999'],
  ] as const) {
    const f = parse({ ...ecl, probabilityOfDefault, lossGivenDefault, managementOverlay }).fields;
    expect(valuationAmounts(total, f).calculatedAmount).toBe(result);
  }
});

test('inventory uses the lower unit value then deducts reserve before half-even normalization', () => {
  for (const [quantity, unitCost, nrvPerUnit, obsolescenceReserve, result] of [
    ['2.000001', '3', '2.5', '0.000001', '5.000002'],
    ['0.000001', '0.5', '1', '0.000001', '0.000000'],
    ['0', '1', '1', '4', '-4.000000'],
  ] as const) {
    const f = parse({ ...inventory, quantity, unitCost, nrvPerUnit, obsolescenceReserve }, 'INVENTORY').fields;
    expect(valuationAmounts('0', f).calculatedAmount).toBe(result);
  }
});

test('reject mixed methods, invalid inputs and amount or difference overflow', () => {
  for (const value of ['1.000001', '-0.1', '0.0000001', '1e-1', ' ', 0.1, null])
    expect(() => parse({ ...ecl, probabilityOfDefault: value })).toThrow(UiError);
  expect(() => parse({ ...ecl, quantity: '0' })).toThrow();
  expect(() => parse(inventory)).toThrow();
  expect(() => parse({ ...inventory, reason: ' ' }, 'INVENTORY')).toThrow();
  for (const extra of [{ quantity: '9999999999999' }, { quantity: '0', obsolescenceReserve: '9999999999999' }])
    expect(() => valuationAmounts('0', parse({ ...inventory, ...extra }, 'INVENTORY').fields)).toThrow();
});

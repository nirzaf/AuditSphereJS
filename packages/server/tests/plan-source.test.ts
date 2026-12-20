import { expect, test } from 'bun:test';
import { priorSourceForComparison } from '../src/modules/governance/plan-source.js';

const prior = Object.freeze({ periodId: 'same-period', mappingId: 'approved-mapping' });
const current = { ...prior, basis: 'Accrual' };

test('a historical source can recover the immutable basis of its exact reporting period', () => {
  expect(priorSourceForComparison(prior, current)).toEqual(current);
  expect(prior).not.toHaveProperty('basis');
  expect(priorSourceForComparison(prior, { ...current, periodId: 'same-dates' })).toBe(prior);
  const publication = { publicationId: 'publication' };
  expect(priorSourceForComparison(publication, current)).toBe(publication);
});

test('explicit basis and mapping differences survive comparison', () => {
  for (const source of [{ ...prior, basis: 'Statutory' }, { ...prior, basis: null }, { ...prior, mappingId: 'other' }])
    expect(priorSourceForComparison(source, current)).not.toEqual(current);
});

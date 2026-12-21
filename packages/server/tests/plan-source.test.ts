import { expect, test } from 'bun:test';
import { planningScope, priorSourceForComparison } from '../src/modules/governance/plan-source.js';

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

test('currency is bound for new reviews without inventing the currency of an older plan', () => {
  const historical = Object.freeze({ engagementId: 'same', periodEnd: '2026-12-31' });
  const qar = { ...historical, currency: 'QAR' };
  const usd = { ...historical, currency: 'USD' };
  expect(planningScope(usd, historical)).toEqual(planningScope(historical));
  expect(planningScope({ ...usd, periodEnd: '2027-12-31' }, historical)).not.toEqual(planningScope(historical));
  expect(planningScope(qar)).not.toEqual(planningScope(usd));
  expect(planningScope(usd, qar)).not.toEqual(planningScope(qar));
  expect(planningScope(usd, { ...historical, currency: null })).not.toEqual(planningScope(historical));
  expect(historical).not.toHaveProperty('currency');
});

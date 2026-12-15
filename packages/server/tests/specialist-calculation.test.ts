import { expect, test } from 'bun:test';
import { specialistAmounts, specialistRequest } from '../src/modules/fieldwork/specialist-calculation.js';

import { Prisma } from '../src/generated/prisma/client.js';
import { specialistFacts } from '../src/modules/fieldwork/specialist-inspection.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const common = { clientId: id, engagementId: id, periodId: id, methodologyVersion: '2025', assumptionsHash: 'a'.repeat(64),
  evidenceReference: 'EV', openingAmount: '10', additionsAmount: '2', disposalsAmount: '1', depreciationAmount: '0.000001',
  impairmentAmount: '0.5', interestAmount: '1', currentPortion: '4', nonCurrentPortion: '8', capitalMovement: '1',
  dividends: '2', taxPaid: '0', managementAmount: '10' };
function calculate(area: string, extra: object) {
  return specialistAmounts(specialistRequest({ requestId: id, reviewBasis: 'b'.repeat(64), reason: 'Tie out', reviewed: false,
    supersedesScheduleId: null, fields: { ...common, area, ...extra } }).fields);
}

test('specialist profiles reconcile all seven areas at six places', () => {
  expect(calculate('ASSETS', { depreciationMethod: 'straight line', usefulLifeMonths: 60 }))
    .toEqual({ calculatedAmount: '10.499999', managementAmount: '10.000000', difference: '0.499999' });
  expect(calculate('PAYROLL', { payrollGrossAmount: '11', payrollDeductionsAmount: '2', payrollNetAmount: '9',
    payrollContractReference: 'C', payrollBankPaymentReference: 'B' }).calculatedAmount).toBe('9.000000');
  expect(calculate('LOANS', { loanMaturityDate: '2027-02-28', loanRepaymentAmount: '1', loanCovenantReference: 'L' }).calculatedAmount).toBe('12.000000');
  expect(calculate('EQUITY', { equityProfitOrLossAmount: '-6', equityOciAmount: '1', relatedPartyDisclosureReference: 'D' }).calculatedAmount).toBe('4.000000');
  expect(calculate('RELATED_PARTIES', { relatedPartyDisclosureReference: 'R' }).calculatedAmount).toBe('11.000000');
  const tax = { taxJurisdiction: 'QA', taxRuleVersion: '1', taxRate: '0.5', taxReturnEvidenceReference: 'R',
    taxPaymentEvidenceReference: 'P', taxCorrespondenceReference: 'C' };
  expect(calculate('TAX', { ...tax, taxBaseAmount: '0.000001' }).calculatedAmount).toBe('0.000000');
  expect(calculate('TAX', { ...tax, taxBaseAmount: '0.000003' }).calculatedAmount).toBe('0.000002');
  expect(calculate('FORECAST', { forecastOwner: 'Management', forecastHorizonEnd: '2027-12-31', forecastCashInputAmount: '3',
    forecastDebtInputAmount: '5', forecastSensitivityReference: 'S', forecastSensitivityResult: 'Shortfall' }).calculatedAmount).toBe('-2.000000');
});

test('reject missing profile evidence, imbalances, invalid precision and result overflow', () => {
  for (const area of ['ASSETS','PAYROLL','LOANS','EQUITY','RELATED_PARTIES','TAX','FORECAST','OTHER'])
    expect(() => calculate(area, {})).toThrow();
  expect(() => calculate('ASSETS', { depreciationMethod: 'SL', usefulLifeMonths: 12, impairmentAmount: '11' })).toThrow();
  expect(() => calculate('PAYROLL', { payrollGrossAmount: '11', payrollDeductionsAmount: '2', payrollNetAmount: '9.000001',
    payrollContractReference: 'C', payrollBankPaymentReference: 'B' })).toThrow();
  expect(() => calculate('LOANS', { loanMaturityDate: '2027-02-28', loanRepaymentAmount: '2', loanCovenantReference: 'L' })).toThrow();
  for (const openingAmount of ['0.0000001', '9999999999999.999999', 10, '1e6'])
    expect(() => calculate('RELATED_PARTIES', { openingAmount, relatedPartyDisclosureReference: 'R' })).toThrow();
});

test('inspection distinguishes a tax ratio from money and flags a one-micro-unit discrepancy', () => {
  const fields = { ...common, area: 'TAX', taxJurisdiction: 'QA', taxRuleVersion: '1', taxRate: '0.5',
    taxBaseAmount: '20', taxReturnEvidenceReference: 'R', taxPaymentEvidenceReference: 'P', taxCorrespondenceReference: 'C' };
  const row = { ...fields, fields, managementAmount: new Prisma.Decimal(10),
    calculatedAmount: new Prisma.Decimal(10), difference: new Prisma.Decimal(0) };
  const facts = specialistFacts(row);
  expect(facts.blockers).toEqual([]);
  expect(facts.amounts.find(a => a.key === 'TAX_RATE')).toMatchObject({ unit: 'RATIO', value: '0.500000' });
  expect(specialistFacts({ ...row, difference: new Prisma.Decimal('0.000001') }).blockers).toHaveLength(1);
  expect(() => specialistFacts({ ...row, area: 'ASSETS' })).toThrow();
});

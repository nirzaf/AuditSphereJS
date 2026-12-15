import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';

const id = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const hash = z.string().regex(/^[a-f0-9]{64}$/i);
const text = (limit: number) => z.string().max(limit).trim().min(1).refine(v => !v.includes('\0'));
const amount = z.string().regex(/^-?\d{1,13}(?:\.\d{1,6})?$/);
const optional = amount.nullish();
const reference = text(2000).nullish();
const date = z.iso.date().refine(v => !v.startsWith('0000')).nullish();
export const specialistArea = z.string().trim().toUpperCase().pipe(z.enum([
  'ASSETS', 'PAYROLL', 'LOANS', 'EQUITY', 'RELATED_PARTIES', 'TAX', 'FORECAST',
]));
export const specialistFields = z.strictObject({
  clientId: id, engagementId: id, periodId: id, area: specialistArea, methodologyVersion: text(100),
  openingAmount: amount, additionsAmount: amount, disposalsAmount: amount, depreciationAmount: amount,
  impairmentAmount: amount, interestAmount: amount, currentPortion: amount, nonCurrentPortion: amount,
  capitalMovement: amount, dividends: amount, taxPaid: amount, managementAmount: amount,
  assumptionsHash: hash.toLowerCase(), evidenceReference: text(2000),
  depreciationMethod: reference, usefulLifeMonths: z.int32().nullish(),
  payrollGrossAmount: optional, payrollDeductionsAmount: optional, payrollNetAmount: optional,
  payrollContractReference: reference, payrollBankPaymentReference: reference,
  loanRepaymentAmount: optional, loanMaturityDate: date, loanCovenantReference: reference,
  equityProfitOrLossAmount: optional, equityOciAmount: optional, relatedPartyDisclosureReference: reference,
  taxJurisdiction: reference, taxRuleVersion: reference, taxBaseAmount: optional, taxRate: optional,
  taxReturnEvidenceReference: reference, taxPaymentEvidenceReference: reference, taxCorrespondenceReference: reference,
  forecastOwner: reference, forecastHorizonEnd: date, forecastCashInputAmount: optional, forecastDebtInputAmount: optional,
  forecastSensitivityReference: reference, forecastSensitivityResult: text(4000).nullish(),
});
const command = z.strictObject({ requestId: id, reviewBasis: hash, fields: specialistFields, supersedesScheduleId: id.nullable(),
  reason: text(4000), reviewed: z.boolean() });
const invalid = (message: string) => new UiError(400, 'accounting.reconciliation-rejected', message);
export function specialistRequest(body: unknown) {
  const result = command.safeParse(body);
  if (!result.success) throw invalid('Provide an approved specialist profile, exact inputs, assumptions, evidence and reason.');
  return result.data;
}

const money = Decimal6.fromInput;
function required(value: string | null | undefined, signed = false) {
  if (!value || (!signed && money(value).minor < 0n)) throw invalid('Provide the required amounts for this schedule.');
  return money(value);
}
type Fields = z.infer<typeof specialistFields>;
function calculate(f: Fields) {
  const opening = money(f.openingAmount), additions = money(f.additionsAmount);
  switch (f.area) {
    case 'ASSETS': {
      if (!f.depreciationMethod || !f.usefulLifeMonths || f.usefulLifeMonths < 1)
        throw invalid('Asset schedules need a depreciation method and positive useful life.');
      const closing = opening.add(additions).subtract(money(f.disposalsAmount)).subtract(money(f.depreciationAmount)).subtract(money(f.impairmentAmount));
      if (closing.minor < 0n) throw invalid('An asset closing balance cannot be negative.');
      return closing;
    }
    case 'PAYROLL': {
      if (!f.payrollContractReference || !f.payrollBankPaymentReference) throw invalid('Provide contract and bank-payment evidence.');
      const net = required(f.payrollGrossAmount).subtract(required(f.payrollDeductionsAmount));
      if (!net.equals(required(f.payrollNetAmount))) throw invalid('Payroll net pay must equal gross pay less deductions.');
      return net;
    }
    case 'LOANS': {
      if (!f.loanMaturityDate || !f.loanCovenantReference) throw invalid('Provide loan maturity and covenant evidence.');
      const closing = opening.add(additions).subtract(required(f.loanRepaymentAmount)).add(money(f.interestAmount));
      if (!closing.equals(required(f.currentPortion).add(required(f.nonCurrentPortion))))
        throw invalid('Loan current and non-current portions must reconcile to the calculated closing balance.');
      return closing;
    }
    case 'EQUITY':
      if (!f.relatedPartyDisclosureReference) throw invalid('Provide the related-party disclosure reference.');
      return opening.add(required(f.equityProfitOrLossAmount, true)).add(required(f.equityOciAmount, true))
        .add(money(f.capitalMovement)).subtract(money(f.dividends));
    case 'RELATED_PARTIES':
      if (!f.relatedPartyDisclosureReference) throw invalid('Provide the related-party disclosure reference.');
      return opening.add(additions).subtract(money(f.disposalsAmount));
    case 'TAX':
      if (!f.taxJurisdiction || !f.taxRuleVersion || !f.taxReturnEvidenceReference || !f.taxPaymentEvidenceReference || !f.taxCorrespondenceReference)
        throw invalid('Provide the jurisdiction, tax rule, return, payment and correspondence evidence.');
      return required(f.taxBaseAmount).multiply(required(f.taxRate));
    case 'FORECAST':
      if (!f.forecastOwner || !f.forecastHorizonEnd || !f.forecastSensitivityReference || !f.forecastSensitivityResult)
        throw invalid('Provide the forecast owner, horizon and sensitivity evidence and result.');
      return required(f.forecastCashInputAmount).subtract(required(f.forecastDebtInputAmount));
  }
}

export function specialistAmounts(f: Fields) {
  const calculated = calculate(f), management = money(f.managementAmount), difference = calculated.subtract(management);
  if ([calculated, difference].some(v => v.abs().minor >= 10n ** 19n)) throw invalid('Schedule results exceed the supported precision.');
  return { calculatedAmount: calculated.toFixed(), managementAmount: management.toFixed(), difference: difference.toFixed() };
}

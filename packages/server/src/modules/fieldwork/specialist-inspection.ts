import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import type { SpecialistSchedule } from '../../generated/prisma/client.js';
import { specialistAmounts, specialistFields } from './specialist-calculation.js';
import { requireIntakeScope } from './period-ui.js';
import { accountingGeneration } from './period-acceptance.js';
import { denied, digest } from './period-journal.js';

type RetainedProfile = Pick<SpecialistSchedule, 'fields' | 'area' | 'engagementId' | 'clientId' | 'periodId' | 'methodologyVersion'>;

export function retainedProfile(row: RetainedProfile) {
  const parsed = specialistFields.safeParse(row.fields);
  if (!parsed.success) throw denied();
  const f = parsed.data;
  if (f.area !== row.area || f.engagementId !== row.engagementId || f.clientId !== row.clientId ||
      f.periodId !== row.periodId || f.methodologyVersion !== row.methodologyVersion) throw denied();
  return f;
}

export function specialistFacts(row: RetainedProfile & Pick<SpecialistSchedule, 'calculatedAmount' | 'managementAmount' | 'difference'>) {
  const f = retainedProfile(row);
  const calculatedAmount = row.calculatedAmount.toFixed(6);
  const managementAmount = row.managementAmount.toFixed(6);
  const difference = row.difference.toFixed(6);
  const replay = specialistAmounts(f);
  const blockers: string[] = [];
  if (replay.calculatedAmount !== calculatedAmount || replay.managementAmount !== managementAmount || replay.difference !== difference)
    blockers.push('The retained specialist amounts do not match the schedule inputs.');
  const amounts: { key: string; label: string; value: string | null; unit: string }[] = [];
  const details: { key: string; label: string; value: string }[] = [];
  function amount(key: string, label: string, v: string | null | undefined, unit = 'REPORTING_CURRENCY') {
    amounts.push({ key, label, value: v == null ? null : Decimal6.fromInput(v).toFixed(), unit });
  }
  function text(key: string, label: string, v?: string | number | null) {
    details.push({ key, label, value: String(v ?? '') });
  }
  text('METHODOLOGY', 'Methodology version', f.methodologyVersion);
  text('EVIDENCE', 'Evidence reference', f.evidenceReference);
  text('CONCLUSION', 'Retained reviewer conclusion', '');
  amount('MANAGEMENT', 'Management amount', managementAmount);
  amount('CALCULATED', 'Retained calculated amount', calculatedAmount);
  amount('CLOSING', 'Retained closing amount', calculatedAmount);
  amount('DIFFERENCE', 'Retained difference', difference);
  switch (f.area) {
    case 'ASSETS':
      text('DEPRECIATION_METHOD', 'Declared depreciation method', f.depreciationMethod);
      text('USEFUL_LIFE', 'Useful life in months', f.usefulLifeMonths);
      amount('OPENING', 'Opening amount', f.openingAmount);
      amount('ADDITIONS', 'Additions', f.additionsAmount);
      amount('DISPOSALS', 'Disposals', f.disposalsAmount);
      amount('DEPRECIATION', 'Depreciation', f.depreciationAmount);
      amount('IMPAIRMENT', 'Impairment', f.impairmentAmount);
      break;
    case 'PAYROLL':
      amount('GROSS', 'Gross amount', f.payrollGrossAmount);
      amount('DEDUCTIONS', 'Deductions', f.payrollDeductionsAmount);
      amount('NET', 'Net amount', f.payrollNetAmount);
      text('CONTRACT', 'Contract reference', f.payrollContractReference);
      text('PAYMENT', 'Bank payment evidence', f.payrollBankPaymentReference);
      break;
    case 'LOANS':
      amount('OPENING', 'Opening amount', f.openingAmount);
      amount('ADDITIONS', 'Additions', f.additionsAmount);
      amount('REPAYMENT', 'Repayments', f.loanRepaymentAmount);
      amount('INTEREST', 'Interest', f.interestAmount);
      amount('CURRENT', 'Current portion', f.currentPortion);
      amount('NON_CURRENT', 'Non-current portion', f.nonCurrentPortion);
      text('MATURITY', 'Maturity date', f.loanMaturityDate);
      text('COVENANT', 'Covenant evidence', f.loanCovenantReference);
      break;
    case 'EQUITY':
      amount('OPENING', 'Opening amount', f.openingAmount);
      amount('PROFIT', 'Profit or loss', f.equityProfitOrLossAmount);
      amount('OCI', 'Other comprehensive income', f.equityOciAmount);
      amount('CAPITAL', 'Capital movement', f.capitalMovement);
      amount('DIVIDENDS', 'Dividends', f.dividends);
      text('DISCLOSURE', 'Related-party disclosure', f.relatedPartyDisclosureReference);
      break;
    case 'RELATED_PARTIES':
      amount('OPENING', 'Opening amount', f.openingAmount);
      amount('ADDITIONS', 'Additions', f.additionsAmount);
      amount('DISPOSALS', 'Disposals', f.disposalsAmount);
      text('DISCLOSURE', 'Related-party disclosure', f.relatedPartyDisclosureReference);
      break;
    case 'TAX':
      text('JURISDICTION', 'Tax jurisdiction', f.taxJurisdiction);
      text('TAX_RULE', 'Tax rule version', f.taxRuleVersion);
      amount('TAX_BASE', 'Tax base', f.taxBaseAmount);
      amount('TAX_RATE', 'Tax rate', f.taxRate, 'RATIO');
      amount('TAX_PAID', 'Tax paid', f.taxPaid);
      text('RETURN', 'Return evidence', f.taxReturnEvidenceReference);
      text('PAYMENT', 'Payment evidence', f.taxPaymentEvidenceReference);
      text('CORRESPONDENCE', 'Correspondence', f.taxCorrespondenceReference);
      break;
    case 'FORECAST':
      text('OWNER', 'Management owner', f.forecastOwner);
      text('HORIZON', 'Forecast horizon', f.forecastHorizonEnd);
      amount('CASH', 'Cash input', f.forecastCashInputAmount);
      amount('DEBT', 'Debt input', f.forecastDebtInputAmount);
      text('SENSITIVITY', 'Sensitivity evidence', f.forecastSensitivityReference);
      text('SENSITIVITY_RESULT', 'Sensitivity result', f.forecastSensitivityResult);
      break;
  }
  return { amounts, details, assumptionsDigest: f.assumptionsHash, blockers };
}

export async function authorizeEvidence(actor: Actor, engagementId: string, clientId?: string) {
  if (!actor.staff) throw denied();
  await requireStaffSession(db, actor);
  const scope = await requireIntakeScope(db, actor, engagementId, false);
  if ((clientId !== undefined && scope.clientId !== clientId) || !(await hasCapability(db, actor.userId, 'ADJUSTMENT_MANAGE', scope) ||
    await hasCapability(db, actor.userId, 'ADJUSTMENT_POST', scope))) throw denied();
  return scope;
}

async function inspect(actor: Actor, id: string, page: number) {
  const row = await db.specialistSchedule.findFirst({ where: { id, firmId: actor.firmId },
    include: { period: { select: { periodCode: true, basis: true, currency: true, status: true, revision: true } },
      engagement: { select: { name: true, serviceRoute: true, client: { select: { name: true } } } } } });
  if (!row) throw denied();
  const { clientId, engagementId, periodId, area, createdAt, engagement } = row;
  const scope = await authorizeEvidence(actor, engagementId, clientId);
  const { inputGeneration: currentGeneration } = await accountingGeneration(db, scope);
  const inputGeneration = Number(row.inputGeneration);
  const currentChecksPass = inputGeneration > 0 && inputGeneration === currentGeneration;
  const facts = specialistFacts(row);
  if (!currentChecksPass) facts.blockers.push('The retained input generation is missing or differs from the current client generation. Historical review is not current input proof.');
  const inputsCurrent = !facts.blockers.length;
  // Preparation currently retains no procedure links. Never infer independent review from a receipt.
  facts.blockers.push('A same-engagement audit procedure result with an independent current-generation review is not linked.');
  return { id, kind: 'SPECIALIST', clientId, clientName: engagement.client.name, engagementId,
    engagementName: engagement.serviceRoute || engagement.name, periodId, periodCode: row.period.periodCode,
    basis: row.period.basis, currency: row.period.currency, area, status: 'DRAFT',
    version: null, inputGeneration, currentGeneration, inputsCurrent, ...facts,
    source: { kind: 'GENERATION_BOUND', id: null, reconciliationId: null, retainedDigest: null, currentDigest: null,
      currentChecksPass, description: 'This record retains period and client-generation inputs. It does not retain an exact TB or GL source identity.' },
    replayDigest: null, replayMatchesInputs: null, proposedJournalId: null, createdByUserId: row.actorId,
    createdAt: createdAt.toISOString(), reviewedByUserId: null, reviewedAt: null, links: [], linkCount: 0,
    page, hasMore: false, hasCurrentReviewedProcedure: false,
    reviewBasis: digest({ actor: actor.userId, epoch: actor.generation, row, currentGeneration, page }) };
}

export async function inspectSpecialist(actor: Actor, id: string, page: unknown = '0') {
  if (!actor.staff) throw denied();
  if (typeof page !== 'string' || !/^(?:[0-9]|1[0-9])$/.test(page))
    throw new UiError(400, 'accounting.reconciliation-rejected', 'Select a supported evidence identity and link page.');
  const first = await inspect(actor, id, Number(page));
  const second = await inspect(actor, id, Number(page));
  if (first.reviewBasis !== second.reviewBasis)
    throw new UiError(409, 'revision.stale', 'The evidence or its inputs changed during inspection. Refresh before review.');
  await authorizeEvidence(actor, second.engagementId, second.clientId);
  return second;
}

import { createHash } from 'node:crypto';

export const WORKPROGRAM_CATALOG_CODE = 'REV23-STD-AUDIT' as const;
export const WORKPROGRAM_CATALOG_VERSION = 1 as const;

export const WORKPROGRAM_DUE_PHASES = [
  'PLANNING_APPROVAL',
  'FIELDWORK_SUBMISSION',
  'PRE_SIGNING_REVIEW',
  'POST_SIGNING_BEFORE_RELEASE',
] as const;

export type WorkprogramDuePhase = typeof WORKPROGRAM_DUE_PHASES[number];
export type WorkprogramApplicability = 'APPLICABLE' | 'NOT_APPLICABLE';
export type WorkprogramProcedureStatus = 'OPEN' | 'SUBMITTED' | 'REVIEWED' | 'RETURNED' | 'NOT_APPLICABLE';

export interface WorkprogramAreaDefinition {
  readonly code: string;
  readonly title: string;
  readonly owners: readonly string[];
  readonly completionEvidence: string;
  readonly procedureCount: number;
}

export interface WorkprogramProcedureDefinition {
  readonly code: string;
  readonly areaCode: string;
  readonly ordinal: number;
  readonly title: string;
  readonly duePhase: WorkprogramDuePhase;
}

export const WORKPROGRAM_AREAS: readonly WorkprogramAreaDefinition[] = [
  { code: 'WF-01', title: 'Planning & Risk Assessment', owners: ['M2', 'M3'], completionEvidence: 'Accepted source, opening-balance tie-out, risk/assertion response and approved plan.', procedureCount: 9 },
  { code: 'WF-02', title: 'Cash & Bank', owners: ['M3'], completionEvidence: 'Bank/ledger/statement/confirmation reconciliation with reviewed reconciling items.', procedureCount: 8 },
  { code: 'WF-03', title: 'Trade Receivables', owners: ['M3'], completionEvidence: 'Ageing tie-out, responses/alternatives, subsequent receipts, cut-off and ECL evidence.', procedureCount: 9 },
  { code: 'WF-04', title: 'Inventory', owners: ['M3'], completionEvidence: 'Count/valuation/NRV/cut-off workpaper; client inventory listing remains the source.', procedureCount: 8 },
  { code: 'WF-05', title: 'Revenue / Sales', owners: ['M3'], completionEvidence: 'Revenue population, risk-based selections, source documents, credit notes and cut-off.', procedureCount: 8 },
  { code: 'WF-06', title: 'Purchases & Trade Payables', owners: ['M3'], completionEvidence: 'Payables reconciliation, confirmations, subsequent payments and unrecorded-liability search.', procedureCount: 8 },
  { code: 'WF-07', title: 'Fixed Assets', owners: ['M3'], completionEvidence: 'Asset roll-forward, additions/disposals, depreciation, capitalization and impairment review.', procedureCount: 9 },
  { code: 'WF-08', title: 'Expenses', owners: ['M3'], completionEvidence: 'Expense reconciliation, analytics, approvals, classifications and cut-off tests.', procedureCount: 9 },
  { code: 'WF-09', title: 'Payroll', owners: ['M3'], completionEvidence: 'Payroll testing on client records; contracts, recalculations and payments, without payroll execution.', procedureCount: 8 },
  { code: 'WF-10', title: 'Loans & Borrowings', owners: ['M3'], completionEvidence: 'Loan roll-forward, confirmations, terms, interest, classification and covenant evidence.', procedureCount: 9 },
  { code: 'WF-11', title: 'Equity / Share Capital', owners: ['M3', 'M4'], completionEvidence: 'Equity movements, authorized capital/dividends and retained-earnings reconciliation.', procedureCount: 7 },
  { code: 'WF-12', title: 'Related Parties', owners: ['M2', 'M3', 'M4'], completionEvidence: 'Related-party completeness, balances/transactions and disclosure review.', procedureCount: 7 },
  { code: 'WF-13', title: 'Tax & Statutory Liabilities', owners: ['M3', 'M4'], completionEvidence: 'Tax source computations, liabilities, payments and disclosures; no external tax filing.', procedureCount: 7 },
  { code: 'WF-14', title: 'Journal Entries & Fraud', owners: ['M3'], completionEvidence: 'Complete journal population, unusual entries, authorization and fraud/override conclusions.', procedureCount: 8 },
  { code: 'WF-15', title: 'Analytical Review', owners: ['M3'], completionEvidence: 'Comparative analytics and ratios with supported explanations and defined denominators.', procedureCount: 8 },
  { code: 'WF-16', title: 'Going Concern', owners: ['M3', 'M4'], completionEvidence: 'Management assessment, forecast/assumption evidence and dated auditor conclusion.', procedureCount: 9 },
  { code: 'WF-17', title: 'Subsequent Events', owners: ['M3', 'M4'], completionEvidence: 'Dated post-year-end coverage and adjustment/disclosure disposition before report.', procedureCount: 8 },
  { code: 'WF-18', title: 'Financial Statements & Disclosures', owners: ['M4'], completionEvidence: 'All primary statements, comparatives, notes, policies and mathematical cross-checks.', procedureCount: 9 },
  { code: 'WF-19', title: 'Audit Differences & Adjustments', owners: ['M3', 'M4'], completionEvidence: 'Adjustment disposition, management response, posting evidence and unadjusted differences.', procedureCount: 7 },
  { code: 'WF-20', title: 'Final Completion & Audit Report', owners: ['M3', 'M4'], completionEvidence: 'Current completion evidence, cleared reviews, representations, approvals and signed output.', procedureCount: 10 },
];

type SeedSpec = readonly [areaCode: string, duePhase: WorkprogramDuePhase, titles: readonly string[]];

const AREA_SEEDS: readonly SeedSpec[] = [
  ['WF-01', 'PLANNING_APPROVAL', [
    'Obtain company registration documents and basic company information.',
    'Obtain prior-year audited financial statements and audit report.',
    'Obtain current-year Trial Balance and draft financial statements.',
    'Agree opening balances with prior-year audited balances.',
    'Understand the nature of business, major revenue streams and accounting system.',
    'Identify significant account balances and transaction classes.',
    'Identify significant audit risks, fraud risks and areas involving management judgement.',
    'Determine materiality and performance materiality.',
    'Prepare the audit strategy and audit program.',
  ]],
  ['WF-02', 'FIELDWORK_SUBMISSION', [
    'Obtain bank reconciliation for all bank accounts at year-end.',
    'Agree bank ledger balances with the Trial Balance.',
    'Agree bank reconciliation balances with year-end bank statements.',
    'Obtain direct bank confirmations and reconcile confirmed balances.',
    'Check outstanding cheques, deposits and other reconciling items.',
    'Investigate old or unusual outstanding items.',
    'Test selected bank transactions to supporting documents.',
    'Review subsequent bank statements for unusual transactions.',
  ]],
  ['WF-03', 'FIELDWORK_SUBMISSION', [
    'Obtain the year-end receivable ageing report.',
    'Agree total receivables and ageing to the GL/TB.',
    'Review significant and overdue customer balances.',
    'Send customer balance confirmations and investigate differences.',
    'Perform alternative procedures for non-confirmed balances.',
    'Test selected sales invoices to delivery documents and ledger.',
    'Check subsequent customer collections through bank statements.',
    'Perform/recalculate ECL and assess adequacy of provision.',
    'Test sales and receivable cut-off around year-end.',
  ]],
  ['WF-04', 'FIELDWORK_SUBMISSION', [
    'Obtain the year-end inventory listing and agree it to the GL.',
    'Attend/observe physical inventory count where applicable.',
    'Perform auditor test counts and reconcile differences.',
    'Check inventory quantities against count sheets/final listing.',
    'Test inventory costs to purchase invoices or supporting records.',
    'Review slow-moving, damaged and obsolete inventory.',
    'Compare cost with NRV where applicable.',
    'Test purchases and goods received around year-end for cut-off.',
  ]],
  ['WF-05', 'FIELDWORK_SUBMISSION', [
    'Obtain sales listing and reconcile total revenue to GL/TB.',
    'Perform analytical review of monthly and annual sales.',
    'Select sales samples based on value and risk.',
    'Check invoices to customer orders/delivery documents.',
    'Verify quantity, price, calculation and accounting entry.',
    'Check selected subsequent receipts where relevant.',
    'Review significant credit notes after year-end.',
    'Perform revenue cut-off testing before and after year-end.',
  ]],
  ['WF-06', 'FIELDWORK_SUBMISSION', [
    'Obtain supplier ageing and reconcile it to the GL/TB.',
    'Review significant, old and unusual supplier balances.',
    'Obtain supplier confirmations and investigate differences.',
    "Compare supplier statements with the company's payable ledger.",
    'Test selected purchases to invoices, GRNs and purchase orders.',
    'Check subsequent payments to identify outstanding liabilities.',
    'Perform search for unrecorded liabilities.',
    'Test purchase and payable cut-off around year-end.',
  ]],
  ['WF-07', 'FIELDWORK_SUBMISSION', [
    'Obtain the fixed asset register and reconcile it to the GL.',
    'Agree opening balances with prior-year audited balances.',
    'Test additions to invoices, payment records and approvals.',
    'Determine whether expenditure is correctly capitalized.',
    'Physically verify significant additions/assets where appropriate.',
    'Test disposals to disposal documents and sale proceeds.',
    'Recalculate depreciation for selected assets.',
    'Check useful lives and depreciation method.',
    'Review assets for impairment, damage or obsolescence.',
  ]],
  ['WF-08', 'FIELDWORK_SUBMISSION', [
    'Obtain detailed expense listing and reconcile to GL/TB.',
    'Perform analytical review against prior year and budget where available.',
    'Identify significant and unusual expense movements.',
    'Select samples based on value and risk.',
    'Check invoices and supporting documentation.',
    'Check management approval and payment evidence.',
    'Verify correct accounting classification.',
    'Check whether any capital expenditure has been incorrectly expensed.',
    'Perform expense cut-off testing.',
  ]],
  ['WF-09', 'FIELDWORK_SUBMISSION', [
    'Obtain annual/monthly payroll summary and reconcile to GL.',
    'Select employees for detailed testing.',
    'Check employment contracts and salary details.',
    'Recalculate gross salary, allowances and deductions.',
    'Agree selected salary payments to bank statements.',
    'Test new employees and supporting employment documents.',
    'Check terminated employees and final payments.',
    'Review unusual changes in payroll or employee numbers.',
  ]],
  ['WF-10', 'FIELDWORK_SUBMISSION', [
    'Obtain loan/borrowing schedule and agree it to GL.',
    'Agree opening balances to prior-year financial statements.',
    'Obtain bank/financier confirmation.',
    'Check new loans against agreements and bank receipts.',
    'Check repayments against bank statements.',
    'Recalculate interest expense and accrued interest.',
    'Check current and non-current classification.',
    'Review loan terms, security and covenant requirements where applicable.',
    'Check subsequent repayments.',
  ]],
  ['WF-11', 'FIELDWORK_SUBMISSION', [
    'Obtain share capital and equity movement schedule.',
    'Agree opening balances with prior-year audited FS.',
    'Agree share capital to company/CR records.',
    'Check additions, transfers or changes in shareholding.',
    'Check dividend declarations and payments.',
    'Reconcile retained earnings movement with profit/loss.',
    'Agree closing equity balances to financial statements.',
  ]],
  ['WF-12', 'FIELDWORK_SUBMISSION', [
    "Obtain management's related-party listing.",
    'Check directors, shareholders and key management records.',
    'Review related-party transactions during the year.',
    'Review significant related-party balances.',
    'Confirm significant balances where appropriate.',
    'Check whether transactions are properly recorded.',
    'Verify required related-party disclosures in the financial statements.',
  ]],
  ['WF-13', 'FIELDWORK_SUBMISSION', [
    'Obtain tax returns and tax computations.',
    'Reconcile tax balances with the GL/TB.',
    'Check tax payments against bank statements.',
    'Review outstanding tax liabilities and penalties.',
    'Review correspondence with tax authorities.',
    'Check tax provisions and current-year tax expense.',
    'Check relevant tax disclosures in the financial statements.',
  ]],
  ['WF-14', 'FIELDWORK_SUBMISSION', [
    'Obtain journal entry listing for the audit period.',
    'Identify unusual, manual and high-value journal entries.',
    'Focus on journals posted close to year-end.',
    'Select samples based on risk.',
    'Check supporting documents and authorization.',
    'Review unusual journals affecting revenue, expenses or reserves.',
    'Check reversed or unusual post-year-end journals.',
    'Document any fraud indicators or management override concerns.',
  ]],
  ['WF-15', 'FIELDWORK_SUBMISSION', [
    'Compare current-year results with prior year.',
    'Analyse monthly revenue and expense trends.',
    'Compare gross profit and net profit margins.',
    'Analyse significant movements in major accounts.',
    'Calculate relevant ratios and key performance indicators.',
    'Review receivable, payable and inventory days where applicable.',
    'Investigate significant or unexpected fluctuations.',
    'Obtain management explanations and supporting evidence.',
  ]],
  ['WF-16', 'PRE_SIGNING_REVIEW', [
    "Obtain management's going-concern assessment.",
    'Review current financial position and working capital.',
    'Review cash flow forecasts.',
    'Check expected cash inflows and major payments.',
    'Review loan repayments and financing facilities.',
    'Review losses, negative cash flows and overdue liabilities.',
    'Assess significant assumptions used in forecasts.',
    'Consider subsequent trading performance.',
    "Document the auditor's conclusion.",
  ]],
  ['WF-17', 'PRE_SIGNING_REVIEW', [
    'Review post-year-end bank statements and transactions.',
    'Review significant sales, purchases and payments after year-end.',
    'Review board/management meeting minutes.',
    'Check new loans, investments or major asset purchases.',
    'Review litigation and significant legal developments.',
    'Discuss significant events with management.',
    'Determine whether events require adjustment or disclosure.',
    'Ensure relevant events are reflected in the financial statements.',
  ]],
  ['WF-18', 'PRE_SIGNING_REVIEW', [
    'Agree final financial statements to the audited Trial Balance.',
    'Check statement of financial position and profit/loss.',
    'Check cash flow statement and statement of changes in equity.',
    'Review accounting policies and significant estimates.',
    'Check comparative figures with prior-year audited FS.',
    'Check note disclosures and supporting schedules.',
    'Check related-party, tax and going-concern disclosures.',
    'Check subsequent-event disclosures.',
    'Perform final financial statement consistency and mathematical review.',
  ]],
  ['WF-19', 'PRE_SIGNING_REVIEW', [
    'Record all identified audit differences.',
    "Obtain management's response to proposed adjustments.",
    'Recalculate the financial statement impact of each difference.',
    'Update the adjusted and unadjusted misstatement schedule.',
    'Compare total unadjusted differences with materiality.',
    'Assess whether remaining differences affect the audit conclusion.',
    'Ensure all agreed adjustments are posted and reflected in the final TB.',
  ]],
];

const WF20_PRE_SIGNING: readonly string[] = [
  'Ensure all audit sections are completed and cross-referenced.',
  'Ensure all review points have been cleared.',
  'Confirm all significant risks have been addressed.',
  'Review audit differences and final materiality assessment.',
  'Complete going-concern and subsequent-event procedures.',
  'Complete financial statement disclosure checklist.',
  'Obtain signed management representation letter.',
  'Perform final analytical review.',
  'Complete senior/manager/partner review.',
];

const WF20_10_TITLE = "Finalize the auditor's report and signed financial statements.";

export const WORKPROGRAM_PROCEDURES: readonly WorkprogramProcedureDefinition[] = (() => {
  const list: WorkprogramProcedureDefinition[] = [];
  let ordinal = 1;
  for (const [areaCode, duePhase, titles] of AREA_SEEDS) {
    titles.forEach((title, index) => {
      list.push({
        code: `${areaCode}-${String(index + 1).padStart(2, '0')}`,
        areaCode,
        ordinal: ordinal++,
        title,
        duePhase,
      });
    });
  }
  WF20_PRE_SIGNING.forEach((title, index) => {
    list.push({
      code: `WF-20-${String(index + 1).padStart(2, '0')}`,
      areaCode: 'WF-20',
      ordinal: ordinal++,
      title,
      duePhase: 'PRE_SIGNING_REVIEW',
    });
  });
  list.push({
    code: 'WF-20-10',
    areaCode: 'WF-20',
    ordinal: ordinal++,
    title: WF20_10_TITLE,
    duePhase: 'POST_SIGNING_BEFORE_RELEASE',
  });
  return Object.freeze(list);
})();

export interface WorkprogramCatalogSpec {
  readonly code: string;
  readonly version: number;
  readonly procedures: readonly WorkprogramProcedureDefinition[];
}

export function workprogramCatalogDigest(catalog?: WorkprogramCatalogSpec): string {
  const code = catalog?.code ?? WORKPROGRAM_CATALOG_CODE;
  const version = catalog?.version ?? WORKPROGRAM_CATALOG_VERSION;
  const procedures = catalog?.procedures ?? WORKPROGRAM_PROCEDURES;
  return createHash('sha256')
    .update(JSON.stringify({
      catalogCode: code,
      catalogVersion: version,
      areas: WORKPROGRAM_AREAS,
      procedures,
    }))
    .digest('hex');
}

const standardDigest = workprogramCatalogDigest();

/** Rebuild the pinned digest in catalogue order, excluding separately reviewed
 * engagement additions. Storage rows must be ordered by ordinal. */
export function matchesWorkprogramCopy(
  adoption: { catalogCode: string; catalogVersion: number; catalogSha256: string; procedureCount: number },
  rows: readonly { procedureCode: string; areaCode: string; ordinal: number; title: string; duePhase: string; isAdHoc: boolean }[],
): boolean {
  const baseline = rows.filter(row => !row.isAdHoc);
  if (baseline.length !== adoption.procedureCount || baseline.length < WORKPROGRAM_PROCEDURES.length) return false;
  if (adoption.catalogCode === WORKPROGRAM_CATALOG_CODE && adoption.catalogVersion === WORKPROGRAM_CATALOG_VERSION &&
      adoption.catalogSha256 !== standardDigest) return false;
  const byCode = new Map(baseline.map(row => [row.procedureCode, row]));
  if (WORKPROGRAM_PROCEDURES.some(required => {
    const row = byCode.get(required.code);
    return !row || row.areaCode !== required.areaCode || row.duePhase !== required.duePhase;
  })) return false;
  const procedures = baseline.map(row => ({
    code: row.procedureCode, areaCode: row.areaCode, ordinal: row.ordinal, title: row.title,
    duePhase: row.duePhase as WorkprogramDuePhase,
  }));
  return workprogramCatalogDigest({ code: adoption.catalogCode, version: adoption.catalogVersion, procedures }) === adoption.catalogSha256;
}

export interface EvaluatedProcedureState {
  readonly code: string;
  readonly duePhase: WorkprogramDuePhase;
  readonly applicability: WorkprogramApplicability;
  readonly status: WorkprogramProcedureStatus;
}

export interface PhaseReadinessSummary {
  readonly duePhase: WorkprogramDuePhase;
  readonly totalCount: number;
  readonly applicableCount: number;
  readonly notApplicableCount: number;
  readonly submittedOrReviewedCount: number;
  readonly reviewedCount: number;
  readonly openCount: number;
  readonly returnedCount: number;
  readonly submissionReady: boolean;
  readonly reviewReady: boolean;
}

/**
 * Evaluates pure Revision 2.3 phase readiness across Planning (9), Fieldwork (113),
 * Pre-Signing (42), and Post-Signing/Pre-Release (1) procedures without touching I/O or DB.
 */
export function evaluatePhaseReadiness(procedures: readonly EvaluatedProcedureState[], matchesCatalogue = true) {
  const byPhase = {} as Record<WorkprogramDuePhase, PhaseReadinessSummary>;
  for (const phase of WORKPROGRAM_DUE_PHASES) {
    const items = procedures.filter((p) => p.duePhase === phase);
    const notApplicableCount = items.filter((p) => p.applicability === 'NOT_APPLICABLE').length;
    const applicable = items.filter((p) => p.applicability === 'APPLICABLE');
    const submittedOrReviewedCount = applicable.filter((p) => p.status === 'SUBMITTED' || p.status === 'REVIEWED').length;
    const reviewedCount = applicable.filter((p) => p.status === 'REVIEWED').length;
    const openCount = applicable.filter((p) => p.status === 'OPEN').length;
    const returnedCount = applicable.filter((p) => p.status === 'RETURNED').length;
    byPhase[phase] = {
      duePhase: phase,
      totalCount: items.length,
      applicableCount: applicable.length,
      notApplicableCount,
      submittedOrReviewedCount,
      reviewedCount,
      openCount,
      returnedCount,
      submissionReady: matchesCatalogue && submittedOrReviewedCount === applicable.length,
      reviewReady: matchesCatalogue && reviewedCount === applicable.length,
    };
  }
  const totalCount = procedures.length;
  const releaseAccountedCount = procedures.filter((p) => p.applicability === 'NOT_APPLICABLE' || p.status === 'REVIEWED').length;
  return {
    totalCount,
    releaseAccountedCount,
    releaseReady: matchesCatalogue && totalCount > 0 && releaseAccountedCount === totalCount,
    phases: byPhase,
  };
}

const ASSERTION_WORDS: readonly (readonly [string, RegExp])[] = [
  ['Existence', /confirm|physical|count|bank statements?|subsequent (customer )?(collections|receipts|payments)|supporting (documents|records)|delivery documents|occurr/i],
  ['Completeness', /agree|reconcile|listing|unrecorded|complete|roll-forward|movement/i],
  ['Valuation', /\bECL\b|\bNRV\b|provision|\bcosts?\b|depreciat|impair|recalculat|interest|obsolete|price|calculation|slow-moving|alternative procedures/i],
  ['Ownership', /ownership|title|deeds?|contracts?|agreements?|authori[sz]|approv/i],
  ['Cut-off', /cut-off|(around|before and after|after) year-end/i],
  ['Presentation', /disclos|classif|current and non-current|presentation/i],
];
/**
 * The assertions that a standard procedure helps to answer, read from its wording (CURRENT 4.3.2, docs/parity D-P107). It is a hint for the
 * team; the risk and the auditor decide.
 */
export const suggestedAssertions = (title: string) => ASSERTION_WORDS.filter(([, words]) => words.test(title)).map(([name]) => name);

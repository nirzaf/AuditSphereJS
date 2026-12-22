import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: process.env['RUN_CLIENT_ARCHIVE_BROWSER'] === '1' && process.env['CLIENT_ARCHIVE_ORIGIN'] ? 'client-archive.live.ts' :
    process.env['RUN_PLAN_RENEWAL_BROWSER'] === '1' && process.env['PLAN_RENEWAL_ORIGIN'] ? 'plan-renewal.live.ts' :
    process.env['RUN_NATIVE_INDEPENDENT_CATALOGUE_BROWSER'] === '1' && process.env['NATIVE_INDEPENDENT_CATALOGUE_ORIGIN'] ? 'native-independent-catalogue.live.ts' :
    process.env['RUN_NATIVE_BOOKED_SOURCE_BROWSER'] === '1' && process.env['NATIVE_BOOKED_SOURCE_ORIGIN'] ? 'native-bank-booked-source.live.ts' :
    process.env['RUN_NATIVE_BANK_SCHEDULES_BROWSER'] === '1' && process.env['NATIVE_BANK_ORIGIN'] ? 'native-bank-schedules.live.ts' :
    process.env['RUN_NATIVE_BANK_RECONCILIATION_BROWSER'] === '1' && process.env['NATIVE_BANK_ORIGIN'] ? 'native-bank-reconciliation.live.ts' :
    process.env['RUN_NATIVE_TASK_DUE_EXECUTIONS_BROWSER'] === '1' && process.env['NATIVE_TASK_DUE_EXECUTIONS_ORIGIN'] ? 'native-task-due-executions.live.ts' :
    process.env['RUN_NATIVE_GL_CUTOFF_BROWSER'] === '1' && process.env['NATIVE_GL_CUTOFF_ORIGIN'] ? 'native-gl-cutoff.live.ts' :
    process.env['RUN_NATIVE_REPRESENTATION_SCAN_BROWSER'] === '1' && process.env['NATIVE_REPRESENTATION_SCAN_ORIGIN'] ? 'native-representation-scan.live.ts' :
    process.env['RUN_NATIVE_UNSIGNED_REPRESENTATION_BROWSER'] === '1' && process.env['NATIVE_UNSIGNED_REPRESENTATION_ORIGIN'] ? 'native-unsigned-representation.live.ts' :
    process.env['RUN_NATIVE_MANAGEMENT_LETTER_BROWSER'] === '1' && process.env['NATIVE_MANAGEMENT_LETTER_ORIGIN'] ? 'native-management-letter.live.ts' :
    process.env['RUN_NATIVE_TB_ITEM_LIMITATION_BROWSER'] === '1' && process.env['NATIVE_TB_ITEM_LIMITATION_ORIGIN'] ? 'native-tb-item-limitation.live.ts' :
    process.env['RUN_NATIVE_TB_SELECTION_REVIEW_BROWSER'] === '1' && process.env['NATIVE_TB_SELECTION_REVIEW_ORIGIN'] ? 'native-tb-selection-review.live.ts' :
    process.env['RUN_NATIVE_TB_SAMPLING_BROWSER'] === '1' && process.env['NATIVE_TB_SAMPLING_ORIGIN'] ? 'native-tb-account-sampling.live.ts' :
    process.env['RUN_NATIVE_DIFFERENCE_AREA_SUMMARY_BROWSER'] === '1' && process.env['NATIVE_DIFFERENCE_AREA_SUMMARY_ORIGIN'] ? 'native-difference-area-summary.live.ts' :
    process.env['RUN_NATIVE_UNCORRECTED_DIFFERENCES_BROWSER'] === '1' && process.env['NATIVE_UNCORRECTED_DIFFERENCES_ORIGIN'] ? 'native-uncorrected-differences.live.ts' :
    process.env['RUN_NATIVE_EXTERNAL_PERIOD_MAINTENANCE_BROWSER'] === '1' && process.env['NATIVE_EXTERNAL_PERIOD_MAINTENANCE_ORIGIN'] ? 'native-external-period-maintenance.live.ts' :
    process.env['RUN_NATIVE_SIMULATED_TASK_APPLICABILITY_BROWSER'] === '1' && process.env['NATIVE_SIMULATED_TASK_APPLICABILITY_ORIGIN'] ? 'native-simulated-task-applicability.live.ts' :
    process.env['RUN_NATIVE_SIMULATED_PBC_REVIEW_BROWSER'] === '1' && process.env['NATIVE_SIMULATED_PBC_REVIEW_ORIGIN'] ? 'native-simulated-pbc-review.live.ts' :
    process.env['RUN_NATIVE_PORTAL_PBC_DELEGATION_BROWSER'] === '1' && process.env['NATIVE_PORTAL_PBC_DELEGATION_ORIGIN'] ? 'native-portal-pbc-delegation.live.ts' :
    process.env['RUN_NATIVE_JOURNAL_INSTRUCTIONS_BROWSER'] === '1' && process.env['NATIVE_JOURNAL_INSTRUCTIONS_ORIGIN'] ? 'native-journal-instructions.live.ts' :
    process.env['RUN_NATIVE_PRESENTATION_EXPORT_BROWSER'] === '1' && process.env['NATIVE_PRESENTATION_EXPORT_ORIGIN'] ? 'native-presentation-export.live.ts' :
    process.env['RUN_NATIVE_STATEMENT_EXPORT_BROWSER'] === '1' && process.env['NATIVE_STATEMENT_EXPORT_ORIGIN'] ? 'native-statement-export.live.ts' :
    process.env['RUN_NATIVE_PORTAL_PBC_UPLOAD_BROWSER'] === '1' && process.env['NATIVE_PORTAL_PBC_UPLOAD_ORIGIN'] ? 'native-portal-pbc-upload.live.ts' :
    process.env['RUN_NATIVE_PORTAL_PBC_BROWSER'] === '1' && process.env['NATIVE_PORTAL_PBC_ORIGIN'] ? 'native-portal-text-pbc.live.ts' :
    process.env['RUN_NATIVE_SUPPLEMENTAL_REVIEW_POINT_BROWSER'] === '1' && process.env['NATIVE_SUPPLEMENTAL_REVIEW_POINT_ORIGIN'] ? 'native-supplemental-review-point.live.ts' :
    process.env['RUN_NATIVE_PORTAL_JOURNAL_BROWSER'] === '1' && process.env['NATIVE_PORTAL_JOURNAL_ORIGIN'] ? 'native-portal-journal.live.ts' :
    process.env['RUN_NATIVE_PORTAL_PACKAGE_WORKSPACE_BROWSER'] === '1' && process.env['NATIVE_PORTAL_PACKAGE_WORKSPACE_ORIGIN'] ? 'native-portal-workspace.live.ts' :
    process.env['RUN_NATIVE_QUALITATIVE_RISK_BROWSER'] === '1' && process.env['NATIVE_QUALITATIVE_RISK_ORIGIN'] ? 'native-qualitative-risk.live.ts' :
    process.env['RUN_NATIVE_PORTAL_ACCOUNT_BROWSER'] === '1' && process.env['NATIVE_PORTAL_ACCOUNT_ORIGIN'] ? 'native-portal-account.live.ts' :
    process.env['RUN_NATIVE_INVESTIGATIONS_BROWSER'] === '1' && process.env['NATIVE_INVESTIGATIONS_ORIGIN'] ? 'native-investigations.live.ts' :
    process.env['RUN_NATIVE_PROCEDURE_INBOX_BROWSER'] === '1' && process.env['NATIVE_PROCEDURE_INBOX_ORIGIN'] ? 'native-procedure-inbox.live.ts' :
    process.env['RUN_NATIVE_PROCEDURE_COMMAND_BROWSER'] === '1' && process.env['NATIVE_PROCEDURE_COMMAND_ORIGIN'] ? 'native-procedure-command.live.ts' :
    process.env['RUN_NATIVE_PHYSICAL_LINK_BROWSER'] === '1' && process.env['NATIVE_PHYSICAL_LINK_ORIGIN'] ? 'native-physical-link.live.ts' :
    process.env['RUN_NATIVE_ANCHORED_NOTES_BROWSER'] === '1' && process.env['NATIVE_MANUAL_REVIEW_NOTES_ORIGIN'] ? 'native-anchored-notes.live.ts' :
    process.env['RUN_NATIVE_VARIANCE_BROWSER'] === '1' && process.env['NATIVE_VARIANCE_ORIGIN'] ? 'native-variance.live.ts' :
    process.env['RUN_NATIVE_GOING_CONCERN_BROWSER'] === '1' && process.env['NATIVE_GOING_CONCERN_ORIGIN'] ? 'native-going-concern.live.ts' :
    process.env['RUN_NATIVE_MANUAL_RESULTS_BROWSER'] === '1' && process.env['NATIVE_MANUAL_RESULTS_ORIGIN'] ? 'native-manual-results.live.ts' :
    process.env['RUN_NATIVE_MANUAL_PROCEDURE_BROWSER'] === '1' && process.env['NATIVE_MANUAL_PROCEDURE_ORIGIN'] ? 'native-manual-procedure.live.ts' :
    process.env['RUN_NATIVE_PERIOD_READINESS_BROWSER'] === '1' && process.env['NATIVE_PERIOD_READINESS_ORIGIN'] ? 'native-period-readiness.live.ts' :
    process.env['RUN_NATIVE_WORKPAPER_RESERVATION_BROWSER'] === '1' && process.env['NATIVE_WORKPAPER_RESERVATION_ORIGIN'] ? 'native-workpaper-reservation.live.ts' :
    process.env['RUN_NATIVE_ENGAGEMENT_WORKFLOW_BROWSER'] === '1' && process.env['NATIVE_ENGAGEMENT_WORKFLOW_ORIGIN'] ? 'native-engagement-workflow.live.ts' :
    process.env['RUN_NATIVE_ACTIVITY_BROWSER'] === '1' && process.env['NATIVE_ACTIVITY_ORIGIN'] ? 'native-engagement-activity.live.ts' :
    process.env['RUN_NATIVE_INVOICE_BROWSER'] === '1' && process.env['NATIVE_INVOICE_ORIGIN'] ? 'native-invoice-drafts.live.ts' :
    process.env['RUN_NATIVE_OPENING_BALANCES_BROWSER'] === '1' && process.env['NATIVE_OPENING_BALANCES_ORIGIN'] ? 'native-opening-balances.live.ts' :
    process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_BROWSER'] === '1' && process.env['NATIVE_BOOKKEEPING_JOURNAL_ORIGIN'] ? 'native-bookkeeping-journal.live.ts' :
    process.env['RUN_BOOKKEEPING_ROLES_BROWSER'] === '1' && process.env['BOOKKEEPING_ROLES_ORIGIN'] ? 'bookkeeping-roles.live.ts' :
    process.env['RUN_BOOKKEEPING_PARTIES_BROWSER'] === '1' && process.env['BOOKKEEPING_PARTIES_ORIGIN'] ? 'bookkeeping-parties.live.ts' :
    process.env['RUN_BOOKKEEPING_PROFILE_BROWSER'] === '1' && process.env['BOOKKEEPING_PROFILE_ORIGIN'] ? 'native-bookkeeping-profile.live.ts' :
    process.env['RUN_STATEMENT_BASIS_BROWSER'] === '1' && process.env['STATEMENT_BASIS_ORIGIN'] ? 'statement-basis.live.ts' :
    (process.env['RUN_JOURNAL_RISK_BROWSER'] === '1' || process.env['RUN_JOURNAL_RISK_FLAG_BROWSER'] === '1') && process.env['JOURNAL_RISK_ORIGIN'] ? 'journal-risk.live.ts' :
    process.env['RUN_ANALYTICAL_PREPARATION_BROWSER'] === '1' && process.env['ANALYTICAL_PREPARATION_ORIGIN'] ? 'analytical-preparation.live.ts' :
    process.env['RUN_JOURNAL_MANAGEMENT_BROWSER'] === '1' && process.env['JOURNAL_MANAGEMENT_ORIGIN'] ? 'journal-management.live.ts' :
    process.env['RUN_NATIVE_PRACTICE_FORECAST_BROWSER'] === '1' && process.env['NATIVE_PRACTICE_FORECAST_ORIGIN'] ? 'native-practice-forecast.live.ts' : process.env['RUN_NATIVE_ALLOCATION_BROWSER'] === '1' && process.env['NATIVE_ALLOCATION_ORIGIN'] ? 'native-open-item-allocations.live.ts' : process.env['RUN_NATIVE_MANUAL_SETTLEMENT_BROWSER'] === '1' && process.env['NATIVE_MANUAL_SETTLEMENT_ORIGIN'] ? 'native-manual-settlement.live.ts' : process.env['RUN_NATIVE_LEDGER_CAPTURE_BROWSER'] === '1' && process.env['NATIVE_LEDGER_CAPTURE_ORIGIN'] ? 'native-ledger-capture.live.ts' : process.env['RUN_NATIVE_CREDIT_BROWSER'] === '1' && process.env['NATIVE_CREDIT_ORIGIN'] ? 'native-credit-notes.live.ts' : process.env['RUN_NATIVE_PHYSICAL_CUSTODY_BROWSER'] === '1' && process.env['NATIVE_PHYSICAL_CUSTODY_ORIGIN'] ? 'native-physical-custody.live.ts' : process.env['RUN_NATIVE_CONFIRMATIONS_BROWSER'] === '1' && process.env['NATIVE_CONFIRMATIONS_ORIGIN'] ? 'native-confirmations.live.ts' : process.env['RUN_NATIVE_POPULATIONS_BROWSER'] === '1' && process.env['NATIVE_POPULATIONS_ORIGIN'] ? 'native-populations.live.ts' : process.env['RUN_NATIVE_FINDINGS_BROWSER'] === '1' && process.env['NATIVE_FINDINGS_ORIGIN'] ? 'native-findings.live.ts' : process.env['RUN_OPENING_BALANCES_BROWSER'] === '1' && process.env['OPENING_BALANCES_ORIGIN'] ? 'opening-balances.live.ts' : process.env['RUN_SUBSEQUENT_EVENTS_BROWSER'] === '1' && process.env['SUBSEQUENT_EVENTS_ORIGIN'] ? 'subsequent-events.live.ts' : process.env['RUN_NATIVE_PORTFOLIO_BROWSER'] === '1' && process.env['NATIVE_PORTFOLIO_ORIGIN'] ? 'native-portfolio.live.ts' : process.env['RUN_COMMUNICATIONS_BROWSER'] === '1' && process.env['COMMUNICATIONS_ORIGIN'] ? 'communications.live.ts' : process.env['RUN_DEFERRED_PBC_BROWSER'] === '1' && process.env['DEFERRED_PBC_ORIGIN'] ? 'deferred-pbc.live.ts' : process.env['RUN_PBC_DRAFT_BROWSER'] === '1' && process.env['PBC_DRAFT_ORIGIN'] ? 'pbc-draft.live.ts' : process.env['RUN_NATIVE_TIME_BROWSER'] === '1' && process.env['NATIVE_TIME_ORIGIN'] ? 'native-time.live.ts' : process.env['RUN_NATIVE_QUEUE_BROWSER'] === '1' && process.env['NATIVE_QUEUE_ORIGIN'] ? 'native-queue.live.ts' : process.env['RUN_TASK_PLAN_BROWSER'] === '1' && process.env['TASK_PLAN_ORIGIN'] ? 'task-plan.live.ts' : process.env['DIMENSION_CLIENT_ID'] ? 'dimension-review.live.ts' : process.env['PROGRESS_FIXTURE_ID'] ? 'progress.live.ts' : process.env['EVIDENCE_FIXTURE_ID'] ? 'evidence.live.ts' : (process.env['INTAKE_FIXTURE_ID'] || process.env['CURRENCY_FIXTURE_ORIGIN']) ? 'intake.live.ts' : process.env['ACTIVATION_FIXTURE_ID'] ? 'activation.live.ts' : 'acceptance.visual.ts',
  outputDir: process.env['RUN_CLIENT_ARCHIVE_BROWSER'] === '1' && process.env['CLIENT_ARCHIVE_ORIGIN'] ? '../../dist/parity-client-archive' :
    process.env['RUN_PLAN_RENEWAL_BROWSER'] === '1' && process.env['PLAN_RENEWAL_ORIGIN'] ? '../../dist/parity-plan-renewal' :
    process.env['RUN_NATIVE_INDEPENDENT_CATALOGUE_BROWSER'] === '1' && process.env['NATIVE_INDEPENDENT_CATALOGUE_ORIGIN'] ? '../../dist/parity-native-independent-catalogue' :
    process.env['RUN_NATIVE_BOOKED_SOURCE_BROWSER'] === '1' && process.env['NATIVE_BOOKED_SOURCE_ORIGIN'] ? '../../dist/parity-native-bank-booked-source' :
    process.env['RUN_NATIVE_BANK_SCHEDULES_BROWSER'] === '1' && process.env['NATIVE_BANK_ORIGIN'] ? '../../dist/parity-native-bank-schedules' :
    process.env['RUN_NATIVE_BANK_RECONCILIATION_BROWSER'] === '1' && process.env['NATIVE_BANK_ORIGIN'] ? '../../dist/parity-native-bank-reconciliation' :
    process.env['RUN_NATIVE_TASK_DUE_EXECUTIONS_BROWSER'] === '1' && process.env['NATIVE_TASK_DUE_EXECUTIONS_ORIGIN'] ? '../../dist/parity-native-task-due-executions' :
    process.env['RUN_NATIVE_GL_CUTOFF_BROWSER'] === '1' && process.env['NATIVE_GL_CUTOFF_ORIGIN'] ? '../../dist/parity-native-gl-cutoff' :
    process.env['RUN_NATIVE_REPRESENTATION_SCAN_BROWSER'] === '1' && process.env['NATIVE_REPRESENTATION_SCAN_ORIGIN'] ? '../../dist/parity-native-representation-scan' :
    process.env['RUN_NATIVE_UNSIGNED_REPRESENTATION_BROWSER'] === '1' && process.env['NATIVE_UNSIGNED_REPRESENTATION_ORIGIN'] ? '../../dist/parity-native-unsigned-representation' :
    process.env['RUN_NATIVE_MANAGEMENT_LETTER_BROWSER'] === '1' && process.env['NATIVE_MANAGEMENT_LETTER_ORIGIN'] ? '../../dist/parity-native-management-letter' :
    process.env['RUN_NATIVE_TB_ITEM_LIMITATION_BROWSER'] === '1' && process.env['NATIVE_TB_ITEM_LIMITATION_ORIGIN'] ? '../../dist/parity-native-tb-item-limitation' :
    process.env['RUN_NATIVE_TB_SELECTION_REVIEW_BROWSER'] === '1' && process.env['NATIVE_TB_SELECTION_REVIEW_ORIGIN'] ? '../../dist/parity-native-tb-selection-review' :
    process.env['RUN_NATIVE_TB_SAMPLING_BROWSER'] === '1' && process.env['NATIVE_TB_SAMPLING_ORIGIN'] ? '../../dist/parity-native-tb-account-sampling' :
    process.env['RUN_NATIVE_DIFFERENCE_AREA_SUMMARY_BROWSER'] === '1' && process.env['NATIVE_DIFFERENCE_AREA_SUMMARY_ORIGIN'] ? '../../dist/parity-native-difference-area-summary' :
    process.env['RUN_NATIVE_UNCORRECTED_DIFFERENCES_BROWSER'] === '1' && process.env['NATIVE_UNCORRECTED_DIFFERENCES_ORIGIN'] ? '../../dist/parity-native-uncorrected-differences' :
    process.env['RUN_NATIVE_EXTERNAL_PERIOD_MAINTENANCE_BROWSER'] === '1' && process.env['NATIVE_EXTERNAL_PERIOD_MAINTENANCE_ORIGIN'] ? '../../dist/parity-native-external-period-maintenance' :
    process.env['RUN_NATIVE_SIMULATED_TASK_APPLICABILITY_BROWSER'] === '1' && process.env['NATIVE_SIMULATED_TASK_APPLICABILITY_ORIGIN'] ? '../../dist/parity-native-simulated-task-applicability' :
    process.env['RUN_NATIVE_SIMULATED_PBC_REVIEW_BROWSER'] === '1' && process.env['NATIVE_SIMULATED_PBC_REVIEW_ORIGIN'] ? '../../dist/parity-native-simulated-pbc-review' :
    process.env['RUN_NATIVE_PORTAL_PBC_DELEGATION_BROWSER'] === '1' && process.env['NATIVE_PORTAL_PBC_DELEGATION_ORIGIN'] ? '../../dist/parity-native-portal-pbc-delegation' :
    process.env['RUN_NATIVE_JOURNAL_INSTRUCTIONS_BROWSER'] === '1' && process.env['NATIVE_JOURNAL_INSTRUCTIONS_ORIGIN'] ? '../../dist/parity-native-journal-instructions' :
    process.env['RUN_NATIVE_PRESENTATION_EXPORT_BROWSER'] === '1' && process.env['NATIVE_PRESENTATION_EXPORT_ORIGIN'] ? '../../dist/parity-native-presentation-export' :
    process.env['RUN_NATIVE_STATEMENT_EXPORT_BROWSER'] === '1' && process.env['NATIVE_STATEMENT_EXPORT_ORIGIN'] ? '../../dist/parity-native-statement-export' :
    process.env['RUN_NATIVE_PORTAL_PBC_UPLOAD_BROWSER'] === '1' && process.env['NATIVE_PORTAL_PBC_UPLOAD_ORIGIN'] ? '../../dist/parity-native-portal-pbc-upload' :
    process.env['RUN_NATIVE_PORTAL_PBC_BROWSER'] === '1' && process.env['NATIVE_PORTAL_PBC_ORIGIN'] ? '../../dist/parity-native-portal-text-pbc' :
    process.env['RUN_NATIVE_SUPPLEMENTAL_REVIEW_POINT_BROWSER'] === '1' && process.env['NATIVE_SUPPLEMENTAL_REVIEW_POINT_ORIGIN'] ? '../../dist/parity-native-supplemental-review-point' :
    process.env['RUN_NATIVE_PORTAL_JOURNAL_BROWSER'] === '1' && process.env['NATIVE_PORTAL_JOURNAL_ORIGIN'] ? '../../dist/parity-native-portal-journal' :
    process.env['RUN_NATIVE_PORTAL_PACKAGE_WORKSPACE_BROWSER'] === '1' && process.env['NATIVE_PORTAL_PACKAGE_WORKSPACE_ORIGIN'] ? '../../dist/parity-native-portal-workspace' :
    process.env['RUN_NATIVE_QUALITATIVE_RISK_BROWSER'] === '1' && process.env['NATIVE_QUALITATIVE_RISK_ORIGIN'] ? '../../dist/parity-native-qualitative-risk' :
    process.env['RUN_NATIVE_PORTAL_ACCOUNT_BROWSER'] === '1' && process.env['NATIVE_PORTAL_ACCOUNT_ORIGIN'] ? '../../dist/parity-native-portal-account' :
    process.env['RUN_NATIVE_INVESTIGATIONS_BROWSER'] === '1' && process.env['NATIVE_INVESTIGATIONS_ORIGIN'] ? '../../dist/parity-native-investigations' :
    process.env['RUN_NATIVE_PROCEDURE_INBOX_BROWSER'] === '1' && process.env['NATIVE_PROCEDURE_INBOX_ORIGIN'] ? '../../dist/parity-native-procedure-inbox' :
    process.env['RUN_NATIVE_PROCEDURE_COMMAND_BROWSER'] === '1' && process.env['NATIVE_PROCEDURE_COMMAND_ORIGIN'] ? '../../dist/parity-native-procedure-command' :
    process.env['RUN_NATIVE_PHYSICAL_LINK_BROWSER'] === '1' && process.env['NATIVE_PHYSICAL_LINK_ORIGIN'] ? '../../dist/parity-native-physical-link' :
    process.env['RUN_NATIVE_ANCHORED_NOTES_BROWSER'] === '1' && process.env['NATIVE_MANUAL_REVIEW_NOTES_ORIGIN'] ? '../../dist/parity-native-anchored-notes' :
    process.env['RUN_NATIVE_VARIANCE_BROWSER'] === '1' && process.env['NATIVE_VARIANCE_ORIGIN'] ? '../../dist/parity-native-variance' :
    process.env['RUN_NATIVE_GOING_CONCERN_BROWSER'] === '1' && process.env['NATIVE_GOING_CONCERN_ORIGIN'] ? '../../dist/parity-native-going-concern' :
    process.env['RUN_NATIVE_MANUAL_RESULTS_BROWSER'] === '1' && process.env['NATIVE_MANUAL_RESULTS_ORIGIN'] ? '../../dist/parity-native-manual-results' :
    process.env['RUN_NATIVE_MANUAL_PROCEDURE_BROWSER'] === '1' && process.env['NATIVE_MANUAL_PROCEDURE_ORIGIN'] ? '../../dist/parity-native-manual-procedure' :
    process.env['RUN_NATIVE_PERIOD_READINESS_BROWSER'] === '1' && process.env['NATIVE_PERIOD_READINESS_ORIGIN'] ? '../../dist/parity-native-period-readiness' :
    process.env['RUN_NATIVE_WORKPAPER_RESERVATION_BROWSER'] === '1' && process.env['NATIVE_WORKPAPER_RESERVATION_ORIGIN'] ? '../../dist/parity-native-workpaper-reservation' :
    process.env['RUN_NATIVE_ENGAGEMENT_WORKFLOW_BROWSER'] === '1' && process.env['NATIVE_ENGAGEMENT_WORKFLOW_ORIGIN'] ? '../../dist/parity-native-engagement-workflow' :
    process.env['RUN_NATIVE_ACTIVITY_BROWSER'] === '1' && process.env['NATIVE_ACTIVITY_ORIGIN'] ? '../../dist/parity-native-engagement-activity' :
    process.env['RUN_NATIVE_INVOICE_BROWSER'] === '1' && process.env['NATIVE_INVOICE_ORIGIN'] ? '../../dist/parity-native-invoice-drafts' :
    process.env['RUN_NATIVE_OPENING_BALANCES_BROWSER'] === '1' && process.env['NATIVE_OPENING_BALANCES_ORIGIN'] ? '../../dist/parity-native-opening-balances' :
    process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_BROWSER'] === '1' && process.env['NATIVE_BOOKKEEPING_JOURNAL_ORIGIN'] ? '../../dist/parity-native-bookkeeping-journal' :
    process.env['RUN_BOOKKEEPING_ROLES_BROWSER'] === '1' && process.env['BOOKKEEPING_ROLES_ORIGIN'] ? '../../dist/parity-bookkeeping-roles' :
    process.env['RUN_BOOKKEEPING_PARTIES_BROWSER'] === '1' && process.env['BOOKKEEPING_PARTIES_ORIGIN'] ? '../../dist/parity-bookkeeping-parties' :
    process.env['RUN_BOOKKEEPING_PROFILE_BROWSER'] === '1' && process.env['BOOKKEEPING_PROFILE_ORIGIN'] ? '../../dist/parity-bookkeeping-profile' :
    process.env['RUN_STATEMENT_BASIS_BROWSER'] === '1' && process.env['STATEMENT_BASIS_ORIGIN'] ? '../../dist/parity-statement-basis' :
    (process.env['RUN_JOURNAL_RISK_BROWSER'] === '1' || process.env['RUN_JOURNAL_RISK_FLAG_BROWSER'] === '1') && process.env['JOURNAL_RISK_ORIGIN'] ? '../../dist/parity-journal-risk' :
    process.env['RUN_ANALYTICAL_PREPARATION_BROWSER'] === '1' && process.env['ANALYTICAL_PREPARATION_ORIGIN'] ? '../../dist/parity-analytical-preparation' :
    process.env['RUN_JOURNAL_MANAGEMENT_BROWSER'] === '1' && process.env['JOURNAL_MANAGEMENT_ORIGIN'] ? '../../dist/parity-journal-management' :
    process.env['RUN_NATIVE_PRACTICE_FORECAST_BROWSER'] === '1' && process.env['NATIVE_PRACTICE_FORECAST_ORIGIN'] ? '../../dist/parity-native-practice-forecast' : process.env['RUN_NATIVE_ALLOCATION_BROWSER'] === '1' && process.env['NATIVE_ALLOCATION_ORIGIN'] ? '../../dist/parity-native-open-item-allocations' : process.env['RUN_NATIVE_MANUAL_SETTLEMENT_BROWSER'] === '1' && process.env['NATIVE_MANUAL_SETTLEMENT_ORIGIN'] ? '../../dist/parity-native-manual-settlement' : process.env['RUN_NATIVE_LEDGER_CAPTURE_BROWSER'] === '1' && process.env['NATIVE_LEDGER_CAPTURE_ORIGIN'] ? '../../dist/parity-native-ledger-capture' : process.env['RUN_NATIVE_CREDIT_BROWSER'] === '1' && process.env['NATIVE_CREDIT_ORIGIN'] ? '../../dist/parity-native-credit-notes' : process.env['RUN_NATIVE_PHYSICAL_CUSTODY_BROWSER'] === '1' && process.env['NATIVE_PHYSICAL_CUSTODY_ORIGIN'] ? '../../dist/parity-native-physical-custody' : process.env['RUN_NATIVE_CONFIRMATIONS_BROWSER'] === '1' && process.env['NATIVE_CONFIRMATIONS_ORIGIN'] ? '../../dist/parity-native-confirmations' : process.env['RUN_NATIVE_POPULATIONS_BROWSER'] === '1' && process.env['NATIVE_POPULATIONS_ORIGIN'] ? '../../dist/parity-native-populations' : process.env['RUN_NATIVE_FINDINGS_BROWSER'] === '1' && process.env['NATIVE_FINDINGS_ORIGIN'] ? '../../dist/parity-native-findings' : process.env['RUN_OPENING_BALANCES_BROWSER'] === '1' && process.env['OPENING_BALANCES_ORIGIN'] ? '../../dist/parity-opening-balances' : process.env['RUN_SUBSEQUENT_EVENTS_BROWSER'] === '1' && process.env['SUBSEQUENT_EVENTS_ORIGIN'] ? '../../dist/parity-subsequent-events' : process.env['RUN_NATIVE_PORTFOLIO_BROWSER'] === '1' && process.env['NATIVE_PORTFOLIO_ORIGIN'] ? '../../dist/parity-native-portfolio' : process.env['RUN_COMMUNICATIONS_BROWSER'] === '1' && process.env['COMMUNICATIONS_ORIGIN'] ? '../../dist/parity-communications' : process.env['RUN_DEFERRED_PBC_BROWSER'] === '1' && process.env['DEFERRED_PBC_ORIGIN'] ? '../../dist/parity-deferred-pbc' : process.env['RUN_PBC_DRAFT_BROWSER'] === '1' && process.env['PBC_DRAFT_ORIGIN'] ? '../../dist/parity-pbc-draft' : process.env['RUN_NATIVE_TIME_BROWSER'] === '1' && process.env['NATIVE_TIME_ORIGIN'] ? '../../dist/parity-native-time' : process.env['RUN_NATIVE_QUEUE_BROWSER'] === '1' && process.env['NATIVE_QUEUE_ORIGIN'] ? '../../dist/parity-native-queue' : process.env['RUN_TASK_PLAN_BROWSER'] === '1' && process.env['TASK_PLAN_ORIGIN'] ? '../../dist/parity-task-plan' : process.env['DIMENSION_CLIENT_ID'] ? '../../dist/parity-dimension-review' : process.env['PROGRESS_GROUPED'] === '1' ? '../../dist/parity-progress-grouped' : process.env['PROGRESS_CLIENT_ID'] ? '../../dist/parity-progress-lists' : process.env['PROGRESS_FIXTURE_ID'] ? '../../dist/parity-progress' : process.env['EVIDENCE_FIXTURE_ID'] ? '../../dist/parity-evidence' : (process.env['INTAKE_FIXTURE_ID'] || process.env['CURRENCY_FIXTURE_ORIGIN']) ? '../../dist/parity-intake' : process.env['ACTIVATION_FIXTURE_ID'] ? '../../dist/parity-activation' : '../../dist/parity-screenshots',
  workers: 1, use: { browserName: 'chromium', locale: 'en-US', timezoneId: 'UTC' },
});

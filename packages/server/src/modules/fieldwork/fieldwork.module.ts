import { Module } from '@nestjs/common';
import { AccountingMaintenanceAndSuccessorsUiController } from './accounting-maintenance-successors-ui-controller.js';
import { AdjustmentController } from './adjustments-controller.js';
import { AnalyticalPreparationUiController } from './analytical-preparation-ui-controller.js';
import { FieldworkController } from './controller.js';
import { DocumentLinksController } from './document-links-controller.js';
import { FieldworkProceduresAndIntakeUiController } from './fieldwork-procedures-intake-ui-controller.js';
import { FindingsUiController } from './findings-ui-controller.js';
import { ManualConfirmationsUiController } from './manual-confirmations-ui-controller.js';
import { NativeAuditDifferencesUiController } from './native-audit-differences-ui-controller.js';
import { NativeBankScheduleUiController, NativeBankReconciliationUiController } from './native-bank-controls-ui-controller.js';
import { NativeBookedBankSourceUiController } from './native-booked-bank-source-ui-controller.js';
import { NativeControlledCatalogueUiController } from './native-controlled-catalogue-ui-controller.js';
import { NativeDifferenceAggregateUiController } from './native-difference-aggregate-ui-controller.js';
import { NativeDifferencesAreaUiController } from './native-differences-area-ui-controller.js';
import { NativeGlCutOffUiController } from './native-gl-cutoff-ui-controller.js';
import { NativeGoingConcernUiController } from './native-going-concern-ui-controller.js';
import { NativeInvestigationUiController } from './native-investigation-ui-controller.js';
import { NativeManagementLetterStaffUiController, NativeManagementLetterArtifactController, NativeManagementLetterPortalController } from './native-management-letter-ui-controller.js';
import { NativeManualNoteUiController } from './native-manual-note-ui-controller.js';
import { NativeManualProcedureUiController } from './native-manual-procedure-ui-controller.js';
import { NativeManualResultUiController } from './native-manual-result-ui-controller.js';
import { NativePortalJournalPublicationController, NativePortalJournalController } from './native-portal-journal-controller.js';
import { NativeQualitativeRiskUiController } from './native-qualitative-risk-ui-controller.js';
import { NativeRepresentationScanStaffUiController, NativeRepresentationScanPortalUiController, NativeRepresentationScanDownloadController } from './native-representation-scan-ui-controller.js';
import { NativeRepresentationStaffUiController, NativeRepresentationPortalUiController } from './native-representation-ui-controller.js';
import { NativeSupplementalCommandUiController } from './native-supplemental-command-ui-controller.js';
import { NativeSupplementalReviewPointOriginController, NativeSupplementalReviewPointController } from './native-supplemental-review-point-controller.js';
import { NativeSupplementalReviewUiController } from './native-supplemental-review-ui-controller.js';
import { NativeTbAccountSchedulesUiController } from './native-tb-account-schedules-ui-controller.js';
import { NativeTbItemLimitationUiController } from './native-tb-item-limitation-ui-controller.js';
import { NativeTbSelectionReviewUiController } from './native-tb-selection-review-ui-controller.js';
import { NativeVarianceUiController } from './native-variance-ui-controller.js';
import { OpeningBalancesUiController } from './opening-balances-ui-controller.js';
import { PERIOD_UI_CONTROLLERS } from './period-ui-controllers.js';
import { PhysicalCustodyUiController } from './physical-custody-ui-controller.js';
import { PublicationController } from './publication-controller.js';
import { ReviewNoteController } from './review-notes-controller.js';
import { FieldworkServicesModule } from './fieldwork-services.module.js';
import { AuditSamplesUiController } from './audit-samples-ui-controller.js';
import { StatementLinesUiController } from './statement-lines-ui-controller.js';
import { SubsequentEventsUiController } from './subsequent-events-ui-controller.js';
import { TaxonomyController } from './taxonomy-controller.js';
import { WorkprogramUiController, FieldworkProgramUiController } from './workprogram-ui-controller.js';

@Module({ imports: [FieldworkServicesModule], controllers: [
  StatementLinesUiController,
  AuditSamplesUiController,
  NativeRepresentationScanStaffUiController,
  NativeRepresentationScanPortalUiController,
  NativeRepresentationScanDownloadController,
  NativeRepresentationStaffUiController,
  NativeRepresentationPortalUiController,
  FieldworkController,
  ...PERIOD_UI_CONTROLLERS,
  DocumentLinksController,
  PublicationController,
  TaxonomyController,
  SubsequentEventsUiController,
  OpeningBalancesUiController,
  FindingsUiController,
  ManualConfirmationsUiController,
  PhysicalCustodyUiController,
  NativeSupplementalCommandUiController,
  NativeSupplementalReviewUiController,
  NativeInvestigationUiController,
  NativeQualitativeRiskUiController,
  NativePortalJournalPublicationController,
  NativePortalJournalController,
  NativeSupplementalReviewPointOriginController,
  NativeSupplementalReviewPointController,
  NativeManualNoteUiController,
  NativeVarianceUiController,
  NativeGoingConcernUiController,
  NativeManualResultUiController,
  NativeManualProcedureUiController,
  NativeAuditDifferencesUiController,
  NativeDifferenceAggregateUiController,
  NativeDifferencesAreaUiController,
  NativeTbAccountSchedulesUiController,
  NativeTbSelectionReviewUiController,
  NativeTbItemLimitationUiController,
  NativeManagementLetterStaffUiController,
  NativeManagementLetterArtifactController,
  NativeManagementLetterPortalController,
  NativeBankScheduleUiController,
  NativeControlledCatalogueUiController,
  NativeBookedBankSourceUiController,
  NativeBankReconciliationUiController,
  NativeGlCutOffUiController,
  AnalyticalPreparationUiController,
  ReviewNoteController,
  AdjustmentController,
  WorkprogramUiController,
  FieldworkProgramUiController,
  FieldworkProceduresAndIntakeUiController,
  AccountingMaintenanceAndSuccessorsUiController,
] })
export class FieldworkModule {}

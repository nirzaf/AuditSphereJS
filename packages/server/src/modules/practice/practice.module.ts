import { Module } from '@nestjs/common';
import { BudgetUiController } from './budget-ui-controller.js';
import { CommunicationRegisterUiController } from './communication-register-ui-controller.js';
import { FinanceUiController } from './finance-ui-controller.js';
import { PracticeFirmController } from './firm-controller.js';
import { InvoiceIncomeUiController } from './invoice-income-ui-controller.js';
import { PracticeLedgerController } from './ledger-controller.js';
import { NativeLocalTaskRemindersUiController } from './native-local-task-reminders-ui-controller.js';
import { NativePbcDraftUiController } from './native-pbc-draft-ui-controller.js';
import { NativePbcPdfPortalController, NativePbcPdfTransferController, NativePbcPdfStaffController } from './native-pbc-pdf-controller.js';
import { NativePbcDelegationPermitController, NativePbcTextDelegationController } from './native-pbc-text-delegation-controller.js';
import { NativePracticeForecastUiController } from './native-practice-forecast-ui-controller.js';
import { NativeSharedPbcStaffController, NativeSharedPbcPortalController } from './native-shared-pbc-controller.js';
import { NativeSimulatedTaskApplicabilityUiController } from './native-simulated-task-applicability-ui-controller.js';
import { NativeTimeUiController } from './native-time-ui-controller.js';
import { NativeVerifiedPbcTransferUiController } from './native-verified-pbc-transfer-ui-controller.js';
import { PortfolioUiController } from './portfolio-ui-controller.js';
import { PracticeAnalyticsUiController } from './practice-analytics-ui-controller.js';
import { PracticePreviewPolicyUiController } from './practice-preview-policy-ui-controller.js';
import { PracticeRatesController } from './rates-controller.js';
import { ResourcePlanningUiController } from './resource-planning-ui-controller.js';
import { StaffGradesUiController } from './staff-grades-ui-controller.js';
import { StatutoryMilestonesUiController } from './statutory-milestones-ui-controller.js';
import { TechnicalLibraryUiController } from './technical-library-ui-controller.js';
import { PracticeTimeEntryController } from './time-entry-controller.js';
import { WorkflowEvidenceSourcesController } from './workflow-evidence-sources-controller.js';
import { WorkflowReminderRulesUiController } from './workflow-reminder-rules-ui-controller.js';
import { WorkflowTasksUiController, WorkflowTaskQueueUiController } from './workflow-tasks-ui-controller.js';
import { EngagementWorkflowPlanUiController, WorkflowTemplatesUiController } from './workflow-templates-ui-controller.js';
import { PracticeServicesModule } from './practice-services.module.js';

@Module({ imports: [PracticeServicesModule], controllers: [
  NativeSharedPbcStaffController,
  NativeSharedPbcPortalController,
  NativePbcPdfPortalController,
  NativePbcPdfTransferController,
  NativePbcPdfStaffController,
  NativePbcDelegationPermitController,
  NativePbcTextDelegationController,
  NativeVerifiedPbcTransferUiController,
  NativeSimulatedTaskApplicabilityUiController,
  NativePracticeForecastUiController,
  PracticeAnalyticsUiController,
  PracticePreviewPolicyUiController,
  PracticeLedgerController,
  PracticeRatesController,
  StaffGradesUiController,
  PracticeFirmController,
  PracticeTimeEntryController,
  PortfolioUiController,
  FinanceUiController,
  InvoiceIncomeUiController,
  EngagementWorkflowPlanUiController,
  WorkflowTemplatesUiController,
  WorkflowReminderRulesUiController,
  NativeLocalTaskRemindersUiController,
  ResourcePlanningUiController,
  WorkflowTasksUiController,
  WorkflowTaskQueueUiController,
  NativeTimeUiController,
  NativePbcDraftUiController,
  WorkflowEvidenceSourcesController,
  StatutoryMilestonesUiController,
  BudgetUiController,
  TechnicalLibraryUiController,
  CommunicationRegisterUiController,
] })
export class PracticeModule {}

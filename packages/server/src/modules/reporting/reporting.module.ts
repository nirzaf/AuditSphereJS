import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { AuditCompletionUiController } from './audit-completion-ui-controller.js';
import { AuditDeliverablesAndAmendmentsUiController, DeliverableBundlesDownloadController } from './audit-deliverables-amendments-ui-controller.js';
import { StatementLayoutController } from './layout-controller.js';
import { FinancialPackageController } from './package-controller.js';
import { PortalPackageController } from './portal-package-controller.js';
import { QualityReviewsUiController } from './quality-reviews-ui-controller.js';
import { RecordsArchiveCopiesUiController } from './records-archive-copies-ui-controller.js';
import { RecordsArchiveUiController } from './records-archive-ui-controller.js';
import { ReportSignersController } from './report-signers-controller.js';
import { ReportSignersService } from './report-signers.js';

@Module({ imports: [DataModule], providers: [ReportSignersService], controllers: [
  StatementLayoutController,
  FinancialPackageController,
  PortalPackageController,
  RecordsArchiveUiController,
  AuditCompletionUiController,
  AuditDeliverablesAndAmendmentsUiController,
  DeliverableBundlesDownloadController,
  RecordsArchiveCopiesUiController,
  QualityReviewsUiController,
  ReportSignersController,
] })
export class ReportingModule {}

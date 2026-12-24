import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { ExternalSystemsModule } from '../../platform/external-systems.module.js';
import { BillingAdjustmentService } from './billing-adjustments.js';
import { BillingEntryService } from './billing-entries.js';
import { ExpenseReceiptService } from './expense-receipts.js';
import { InvoicePolicyService } from './invoice-policy.js';
import { StaffGradeService } from './staff-grades.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule, ExternalSystemsModule],
  providers: [ExpenseReceiptService, InvoicePolicyService, BillingAdjustmentService, BillingEntryService, StaffGradeService],
  exports: [ExpenseReceiptService, InvoicePolicyService, BillingAdjustmentService, BillingEntryService, StaffGradeService],
})
export class PracticeServicesModule {}

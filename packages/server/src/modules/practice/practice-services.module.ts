import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { ExternalSystemsModule } from '../../platform/external-systems.module.js';
import { ExpenseReceiptService } from './expense-receipts.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule, ExternalSystemsModule],
  providers: [ExpenseReceiptService],
  exports: [ExpenseReceiptService],
})
export class PracticeServicesModule {}

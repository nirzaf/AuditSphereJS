import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { EarlyLockService } from './early-lock.js';
import { OverdueFeeService } from './overdue-fees.js';
import { PublicInterestService } from './public-interest.js';
import { ServiceIndependenceService } from './service-independence.js';
import { FirmSettingsService } from './firm-settings-service.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule],
  providers: [FirmSettingsService, EarlyLockService, OverdueFeeService, PublicInterestService, ServiceIndependenceService],
  exports: [FirmSettingsService, EarlyLockService, OverdueFeeService, PublicInterestService, ServiceIndependenceService],
})
export class GovernanceServicesModule {}

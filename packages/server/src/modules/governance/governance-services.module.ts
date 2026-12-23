import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { EarlyLockService } from './early-lock.js';
import { PublicInterestService } from './public-interest.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule],
  providers: [EarlyLockService, PublicInterestService],
  exports: [EarlyLockService, PublicInterestService],
})
export class GovernanceServicesModule {}

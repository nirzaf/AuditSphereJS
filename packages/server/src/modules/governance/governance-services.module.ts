import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { EarlyLockService } from './early-lock.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule],
  providers: [EarlyLockService],
  exports: [EarlyLockService],
})
export class GovernanceServicesModule {}

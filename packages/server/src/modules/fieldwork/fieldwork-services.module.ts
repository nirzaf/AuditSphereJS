import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { ExternalSystemsModule } from '../../platform/external-systems.module.js';
import { StatementLineService } from './statement-lines.js';
import { UploadSweepService } from './uploads.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule, ExternalSystemsModule],
  providers: [UploadSweepService, StatementLineService],
  exports: [UploadSweepService, StatementLineService],
})
export class FieldworkServicesModule {}

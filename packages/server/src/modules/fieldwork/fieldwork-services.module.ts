import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { ExternalSystemsModule } from '../../platform/external-systems.module.js';
import { UploadSweepService } from './uploads.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule, ExternalSystemsModule],
  providers: [UploadSweepService],
  exports: [UploadSweepService],
})
export class FieldworkServicesModule {}

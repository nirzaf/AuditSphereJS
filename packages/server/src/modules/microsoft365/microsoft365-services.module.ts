import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { ExternalSystemsModule } from '../../platform/external-systems.module.js';
import { AccessReviewService } from './access-review.js';
import { ArchiveLibraryService } from './archive-library.js';
import { WorkspaceProvisioningService } from './workspace-provisioning.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule, ExternalSystemsModule],
  providers: [AccessReviewService, ArchiveLibraryService, WorkspaceProvisioningService],
  exports: [AccessReviewService, ArchiveLibraryService, WorkspaceProvisioningService],
})
export class Microsoft365ServicesModule {}

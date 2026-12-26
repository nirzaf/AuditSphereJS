import { Module } from '@nestjs/common';
import { AccessReviewController } from './access-review-controller.js';
import { AdminDirectoryGroupsM365UiController } from './admin-directory-groups-m365-ui-controller.js';
import { AdministrationController } from './administration-controller.js';
import { ArchiveLibraryUiController } from './archive-library-ui-controller.js';
import { InstallationSetupController } from './installation-controller.js';
import { Microsoft365ServicesModule } from './microsoft365-services.module.js';
import { SelectedResourcesUiController } from './selected-resources-controller.js';
import { TenantConsentCallbackController } from './tenant-consent-controller.js';
import { TenantAdministrationUiController } from './tenant-ui-controller.js';

@Module({ imports: [Microsoft365ServicesModule], controllers: [
  AccessReviewController,
  InstallationSetupController,
  AdministrationController,
  TenantAdministrationUiController,
  SelectedResourcesUiController,
  ArchiveLibraryUiController,
  TenantConsentCallbackController,
  AdminDirectoryGroupsM365UiController,
] })
export class Microsoft365Module {}

import { Module } from '@nestjs/common';
import { AdminDirectoryGroupsM365UiController } from './admin-directory-groups-m365-ui-controller.js';
import { AdministrationController } from './administration-controller.js';
import { InstallationSetupController } from './installation-controller.js';
import { SelectedResourcesUiController } from './selected-resources-controller.js';
import { TenantConsentCallbackController } from './tenant-consent-controller.js';
import { TenantAdministrationUiController } from './tenant-ui-controller.js';

@Module({ controllers: [
  InstallationSetupController,
  AdministrationController,
  TenantAdministrationUiController,
  SelectedResourcesUiController,
  TenantConsentCallbackController,
  AdminDirectoryGroupsM365UiController,
] })
export class Microsoft365Module {}

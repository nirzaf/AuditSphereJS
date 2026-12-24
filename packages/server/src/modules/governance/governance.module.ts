import { Module } from '@nestjs/common';
import { GovernanceController } from './controller.js';
import { EarlyLockUiController } from './early-lock-ui-controller.js';
import { MaterialityController } from './materiality-controller.js';
import { OverdueFeesUiController } from './overdue-fees-ui-controller.js';
import { PlanningUiController } from './planning-ui-controller.js';
import { PublicInterestUiController } from './public-interest-ui-controller.js';
import { RiskController } from './risk-controller.js';
import { ServiceIndependenceUiController } from './service-independence-ui-controller.js';
import { GovernanceServicesModule } from './governance-services.module.js';
import { FirmSettingsController } from './firm-settings-controller.js';

@Module({ imports: [GovernanceServicesModule], controllers: [
  FirmSettingsController,
  MaterialityController,
  PlanningUiController,
  RiskController,
  GovernanceController,
  EarlyLockUiController,
  PublicInterestUiController,
  ServiceIndependenceUiController,
  OverdueFeesUiController,
] })
export class GovernanceModule {}

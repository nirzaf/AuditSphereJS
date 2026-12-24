import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { BalanceTriggerService } from './balance-trigger.js';
import { ClientDataPlaceService } from './client-data-place.js';
import { ClientLoginMailService } from './client-login-mail.js';
import { ClientLoginService } from './client-logins.js';
import { CommercialMailDeliveryService } from './commercial-mail-delivery.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule],
  providers: [BalanceTriggerService, ClientDataPlaceService, ClientLoginMailService, ClientLoginService, CommercialMailDeliveryService],
  exports: [BalanceTriggerService, ClientDataPlaceService, ClientLoginMailService, ClientLoginService, CommercialMailDeliveryService],
})
export class CommercialServicesModule {}

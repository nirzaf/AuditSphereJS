import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { BalanceTriggerService } from './balance-trigger.js';
import { ClientDataPlaceService } from './client-data-place.js';
import { ClientLoginMailService } from './client-login-mail.js';
import { ClientLoginService } from './client-logins.js';
import { CommercialMailDeliveryService } from './commercial-mail-delivery.js';
import { PortalTermsService } from './portal-terms.js';
import { FirmSetupService } from './firm-setup.js';
import { FeeInvoiceOrderService } from './fee-invoice-order.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule],
  providers: [FirmSetupService, PortalTermsService, FeeInvoiceOrderService, BalanceTriggerService, ClientDataPlaceService, ClientLoginMailService, ClientLoginService, CommercialMailDeliveryService],
  exports: [FirmSetupService, PortalTermsService, FeeInvoiceOrderService, BalanceTriggerService, ClientDataPlaceService, ClientLoginMailService, ClientLoginService, CommercialMailDeliveryService],
})
export class CommercialServicesModule {}

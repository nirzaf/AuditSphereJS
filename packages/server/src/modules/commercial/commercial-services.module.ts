import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { CommercialMailDeliveryService } from './commercial-mail-delivery.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule],
  providers: [CommercialMailDeliveryService],
  exports: [CommercialMailDeliveryService],
})
export class CommercialServicesModule {}

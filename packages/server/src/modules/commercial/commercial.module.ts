import { Module } from '@nestjs/common';
import { BalanceTriggerController } from './balance-trigger-controller.js';
import { ClientDataPlaceController } from './client-data-place-controller.js';
import { PortalTermsController } from './portal-terms-controller.js';
import { ClientLoginsController } from './client-logins-controller.js';
import { CommercialController } from './commercial-controller.js';
import { CommercialDocumentDownloadController } from './commercial-document-download-controller.js';
import { CommercialServicesModule } from './commercial-services.module.js';
import { PortalBrandingController } from './portal-branding-controller.js';
import { PortalFinanceController } from './portal-finance-controller.js';
import { PortalProposalController } from './portal-proposal-controller.js';
import { WorkspaceUiController } from './workspace-ui-controller.js';
import { FirmSetupController } from './firm-setup-controller.js';
import { FeeInvoiceOrderController } from './fee-invoice-order-controller.js';

@Module({ imports: [CommercialServicesModule], controllers: [
  FirmSetupController,
  FeeInvoiceOrderController,
  BalanceTriggerController,
  ClientDataPlaceController,
  PortalTermsController,
  ClientLoginsController,
  PortalProposalController,
  PortalFinanceController,
  PortalBrandingController,
  CommercialController,
  WorkspaceUiController,
  CommercialDocumentDownloadController,
] })
export class CommercialModule {}

import { Module } from '@nestjs/common';
import { CommercialController } from './commercial-controller.js';
import { CommercialDocumentDownloadController } from './commercial-document-download-controller.js';
import { PortalBrandingController } from './portal-branding-controller.js';
import { PortalFinanceController } from './portal-finance-controller.js';
import { PortalProposalController } from './portal-proposal-controller.js';
import { WorkspaceUiController } from './workspace-ui-controller.js';

@Module({ controllers: [
  PortalProposalController,
  PortalFinanceController,
  PortalBrandingController,
  CommercialController,
  WorkspaceUiController,
  CommercialDocumentDownloadController,
] })
export class CommercialModule {}

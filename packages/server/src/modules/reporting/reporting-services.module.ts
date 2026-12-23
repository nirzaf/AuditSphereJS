import { Module } from '@nestjs/common';
import { DataModule } from '../../platform/data.module.js';
import { renderStatementDraftPdf } from './statement-pdf.js';
import { STATEMENT_PDF_RENDERER, StatementRenderService } from './statement-render-worker.js';

/** Injectable services of this domain, with no controller, so the worker can import them too. */
@Module({
  imports: [DataModule],
  providers: [StatementRenderService, { provide: STATEMENT_PDF_RENDERER, useValue: renderStatementDraftPdf }],
  exports: [StatementRenderService],
})
export class ReportingServicesModule {}

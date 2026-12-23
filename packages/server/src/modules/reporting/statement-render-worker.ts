import { renderStatementDocx } from './statement-docx.js';
import { renderStatementXlsx } from './statement-xlsx.js';
import { z } from 'zod';
import { renderStatementDraftPdf } from './statement-pdf.js';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.object({ packageId: z.uuid(), layoutId: z.uuid(), periodId: z.uuid(), bookId: z.uuid().nullable(),
  snapshotHash: digest, layoutHash: digest, sourceHash: digest, packageCalculationHash: digest,
  basis: z.string(), periodStart: z.iso.date(), taxonomyVersion: z.string(), templateVersion: z.string(),
  calculationEngineVersion: z.string(), rendererVersion: z.enum(['auditspherejs.statement-pdf.v1', 'auditspherejs.statement-pdf-xlsx.v1', 'auditspherejs.statement-office.v1']) });

/** The browser-based PDF renderer; a test supplies its own. */
export const STATEMENT_PDF_RENDERER = Symbol('STATEMENT_PDF_RENDERER');
export type StatementPdfRenderer = typeof renderStatementDraftPdf;

/** Renders queued statement drafts, one request per pass. */
@Injectable()
export class StatementRenderService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(STATEMENT_PDF_RENDERER) private readonly renderPdf: StatementPdfRenderer,
  ) {}

  // Only the request row stays locked during rendering. A crashed worker releases it for another pass.
  async renderNext() {
    return this.database.$transaction(async tx => {
      const [job] = await tx.$queryRaw<{ id: string; format: string; identity: unknown }[]>`
        SELECT id, format, identity FROM "StatementRender" WHERE state = 'QUEUED'
        AND identity->>'rendererVersion' IN ('auditspherejs.statement-pdf.v1', 'auditspherejs.statement-pdf-xlsx.v1', 'auditspherejs.statement-office.v1')
        ORDER BY "createdAt", id LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!job) return false;
      const [source] = await tx.$queryRaw<{ snapshot: Uint8Array }[]>`
        SELECT snapshot FROM pending_statement_snapshots WHERE id = ${job.id}::uuid`;
      if (!source) throw new Error('Missing queued statement snapshot');
      let result;
      try {
        const input = identity.parse(job.identity);
        if (job.format === 'docx') result = renderStatementDocx(source.snapshot, input);
        else if (job.format === 'xlsx') result = renderStatementXlsx(source.snapshot, input);
        else if (job.format === 'pdf') {
          const pdf = await this.renderPdf(source.snapshot, input);
          result = { ...pdf, provenance: { ...pdf.provenance, pageCount: pdf.pageCount } };
        } else throw new Error('Invalid statement format');
      } catch {
        await tx.statementRender.updateMany({ where: { id: job.id, state: 'QUEUED' }, data: { state: 'FAILED' } });
        return true;
      }
      await tx.statementRender.updateMany({ where: { id: job.id, state: 'QUEUED' }, data: { state: 'COMPLETED',
        bytes: new Uint8Array(result.bytes), digest: result.sha256, provenance: result.provenance } });
      return true;
    }, { timeout: 45000 });
  }
}

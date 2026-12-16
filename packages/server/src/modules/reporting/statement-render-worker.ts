import { renderStatementDocx } from './statement-docx.js';
import { renderStatementXlsx } from './statement-xlsx.js';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { renderStatementDraftPdf } from './statement-pdf.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.object({ packageId: z.uuid(), layoutId: z.uuid(), periodId: z.uuid(), bookId: z.uuid().nullable(),
  snapshotHash: digest, layoutHash: digest, sourceHash: digest, packageCalculationHash: digest,
  basis: z.string(), periodStart: z.iso.date(), taxonomyVersion: z.string(), templateVersion: z.string(),
  calculationEngineVersion: z.string(), rendererVersion: z.enum(['auditspherejs.statement-pdf.v1', 'auditspherejs.statement-pdf-xlsx.v1', 'auditspherejs.statement-office.v1']) });

// Only the request row stays locked during rendering. A crashed worker releases it for another pass.
export async function renderPendingStatement() {
  return db.$transaction(async tx => {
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
        const pdf = await renderStatementDraftPdf(source.snapshot, input);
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

import { DOCX_CONTENT_TYPE } from '../../platform/docx.js';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork } from '../fieldwork/public.js';
import { packageReviewContext } from './cash-review.js';
import { invalidPackage } from './package-request.js';
import { presentationContext } from './package-presentation.js';
import { currentStatementPin, rendererVersion } from './statement-pins.js';

const request = z.strictObject({ format: z.string().trim().toLowerCase().pipe(z.enum(['pdf', 'xlsx', 'docx'])) });
const stale = () => new UiError(409, 'revision.stale', 'This statement draft cannot be rendered from the current sources.');

export async function statementArtifact(actor: StaffSessionActor, packageId: string, pinId: string, body: unknown) {
  const parsed = request.safeParse(body);
  if (!parsed.success) throw invalidPackage('Choose PDF, Word or Excel for this draft.');
  const { format } = parsed.data;
  const resolve = (completedId?: string) => db.$transaction(async tx => {
    const { scope } = await packageReviewContext(actor, packageId, tx);
    await lockPeriodWork(tx, actor, scope);
    const pin = await tx.statementPin.findFirst({ where: { id: pinId, packageId, package: { build: scope } } });
    if (!pin) throw new UiError(403, 'scope.denied');
    const saved = await tx.statementArtifact.findUnique({ where: { pinId_format: { pinId, format } } });
    // A previously saved file remains historical evidence. Never regenerate it on a stale source.
    if (saved) return { saved: saved.renderId };
    const c = await presentationContext(tx, actor, packageId, { layoutVersionId: pin.layoutId });
    const compatible = pin.rendererVersion === rendererVersion ||
      (format !== 'docx' && pin.rendererVersion === 'auditspherejs.statement-pdf-xlsx.v1') ||
      (format === 'pdf' && pin.rendererVersion === 'auditspherejs.statement-pdf.v1');
    if (!compatible || !currentStatementPin(c, pin)) throw stale();
    const existing = await tx.statementRender.findFirst({ where: { pinId, format, state: { not: 'FAILED' } },
      select: { id: true, state: true, digest: true } });
    if (completedId && existing?.id !== completedId) throw stale();
    if (existing?.state === 'COMPLETED') {
      await tx.statementArtifact.create({ data: { renderId: existing.id, pinId, format } });
      await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
        action: 'STATEMENT_ARTIFACT_SAVED', payload: { pinId, packageId, format, renderId: existing.id, digest: existing.digest } } });
      return { saved: existing.id };
    }
    if (existing) return { pending: existing.id };
    const id = randomUUID();
    await tx.statementRender.create({ data: { id, actorId: actor.userId, pinId, format, identity: {
      ...c.metadata, rendererVersion: pin.rendererVersion, snapshotHash: pin.snapshotHash, layoutId: pin.layoutId,
      layoutHash: pin.layoutHash, sourceHash: pin.sourceHash } }, select: { id: true } });
    return { pending: id };
  }, { timeout: 15000 });

  let result = await resolve();
  const deadline = Date.now() + 45000;
  while (result.pending && Date.now() < deadline) {
    await delay(300);
    const job = await db.statementRender.findUniqueOrThrow({ where: { id: result.pending }, select: { state: true } });
    if (job.state === 'FAILED') throw invalidPackage('The worker could not render the saved draft. Retry the request.');
    if (job.state === 'COMPLETED') result = await resolve(result.pending);
  }
  if (!result.saved) throw new UiError(503, 'render.pending');
  const file = await db.statementRender.findFirstOrThrow({ where: { id: result.saved, state: 'COMPLETED', pinId, format },
    select: { bytes: true, digest: true } });
  if (!file.bytes || !file.digest || createHash('sha256').update(file.bytes).digest('hex') !== file.digest) throw stale();
  await packageReviewContext(actor, packageId);
  return { bytes: Buffer.from(file.bytes), digest: file.digest,
    contentType: format === 'docx' ? DOCX_CONTENT_TYPE : format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    name: 'auditsphere-statement-presentation-' + packageId + '-' + pinId.replaceAll('-', '') + '.' + format };
}

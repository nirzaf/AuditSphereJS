import { reviewedChecks } from './statement-readiness.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork } from '../fieldwork/public.js';
import { packageReviewContext } from './cash-review.js';
import { invalidPackage } from './package-request.js';
import { presentationContext } from './package-presentation.js';
import { currentStatementPin } from './statement-pins.js';
import type { Prisma } from '../../generated/prisma/client.js';

const intent = z.strictObject({
  decision: z.string().trim().toUpperCase().pipe(z.enum(['APPROVED', 'RETURNED'])),
  reason: z.string().trim().max(2000).refine(v => !v.includes('\0')).nullish(),
  requestId: z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000'),
  expectedSnapshotSha256Hex: z.string().trim().toLowerCase().regex(/^[a-f0-9]{64}$/),
  expectedPreviousReviewId: z.uuid().toLowerCase().nullable(),
});
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'revision.stale', 'Reload the draft and its latest content decision before reviewing.');

async function authorized(tx: Prisma.TransactionClient, userId: string, scope: Scope) {
  return await hasCapability(tx, userId, 'ADJUSTMENT_POST', scope) && !!await tx.engagement.findFirst({
    where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId,
      state: { in: ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW'] }, holds: { none: { releasedAt: null } },
      client: { status: { not: 'ARCHIVED' } } }, select: { id: true } });
}

export async function contentReview(actor: Actor, packageId: string, pinId: string) {
  const { scope } = await packageReviewContext(actor, packageId);
  const pin = await db.statementPin.findFirst({ where: { id: pinId, packageId, predecessorId: null, package: { build: scope } },
    include: { contentReviews: { take: 50, orderBy: { sequence: 'desc' }, select: {
      id: true, decision: true, reason: true, actorId: true, reviewedAt: true, snapshotHash: true } } } });
  if (!pin) throw denied();
  const c = await presentationContext(db, actor, packageId, { layoutVersionId: pin.layoutId });
  const sourceIsCurrent = currentStatementPin(c, pin);
  const canReview = sourceIsCurrent && pin.actorId !== actor.userId && await authorized(db, actor.userId, scope);
  const latest = pin.contentReviews[0];
  await packageReviewContext(actor, packageId);
  return { financialPackageId: packageId, presentationRevisionId: pinId, snapshotSha256Hex: pin.snapshotHash,
    approved: latest?.decision === 'APPROVED' && latest.snapshotHash === pin.snapshotHash,
    sourceIsCurrent, canReview, latestReviewId: latest?.id ?? null, reviewedChecks,
    reviews: pin.contentReviews.map(r => ({ id: r.id, decision: r.decision, reason: r.reason,
      reviewedByUserId: r.actorId, reviewedAt: r.reviewedAt.toISOString(), snapshotSha256Hex: r.snapshotHash })) };
}

export async function decideContentReview(actor: Actor, packageId: string, pinId: string, body: unknown) {
  const input = intent.safeParse(body);
  if (!input.success || input.data.decision === 'RETURNED' && !input.data.reason)
    throw invalidPackage('Identify the exact draft snapshot. Give a reason for returning it.');
  const { decision, requestId, expectedSnapshotSha256Hex: snapshotHash, expectedPreviousReviewId: previousId } = input.data;
  const reason = input.data.reason ?? '';
  const requestHash = createHash('sha256').update(['statement-content-review-intent.v1', decision, reason,
    snapshotHash, previousId ?? ''].join('\u001f')).digest('hex');
  const actorId = actor.userId;
  return db.$transaction(async tx => {
    const { scope } = await packageReviewContext(actor, packageId, tx);
    await lockPeriodWork(tx, actor, scope);
    if (!await authorized(tx, actorId, scope)) throw denied();
    const pin = await tx.statementPin.findFirst({ where: { id: pinId, packageId, predecessorId: null, package: { build: scope } } });
    if (!pin) throw denied();
    if (pin.actorId === actorId) throw new UiError(400, 'gate.blocked', 'The preparer who pinned this draft cannot review its content.');
    const prior = await tx.statementContentReview.findUnique({ where: { pinId_requestId: { pinId, requestId } } });
    if (prior) {
      if (prior.actorId !== actorId || prior.requestHash !== requestHash) throw new UiError(409, 'idempotency.conflict');
      return { value: prior.id };
    }
    if (pin.snapshotHash !== snapshotHash) throw stale();
    const c = await presentationContext(tx, actor, packageId, { layoutVersionId: pin.layoutId });
    if (!currentStatementPin(c, pin)) throw stale();
    const latest = await tx.statementContentReview.findFirst({ where: { pinId }, orderBy: { sequence: 'desc' },
      select: { id: true, sequence: true } });
    if ((latest?.id ?? null) !== previousId) throw stale();
    const id = randomUUID();
    await tx.statementContentReview.create({ data: { id, pinId, sequence: (latest?.sequence ?? 0) + 1,
      previousId, snapshotHash, decision, reason, actorId, requestId, requestHash } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId,
      action: 'STATEMENT_CONTENT_' + decision, payload: { id, packageId, pinId, snapshotHash, previousId } } });
    await requireStaffSession(tx, actor);
    if (!await authorized(tx, actorId, scope) || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) throw denied();
    return { value: id };
  }, { timeout: 20000 });
}

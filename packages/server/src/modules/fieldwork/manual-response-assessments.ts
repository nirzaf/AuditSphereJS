import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { matchesFieldworkReceipt } from '../../platform/fieldwork-receipt.js';
import { UiError } from '../../platform/ui-errors.js';
import { hasIssuedAuditRelease } from '../reporting/public.js';
import { blocked, denied, stale, type CompletionActor, type CompletionAuthority, type CompletionTx } from './completion-authority.js';

const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !/[\p{Cs}\p{Cc}]/u.test(value.replace(/[\r\n\t]/g, '')));
const evidenceFields = {
  original: z.strictObject({ documentVersionId: z.uuid().toLowerCase(), sha256: z.string().regex(/^[a-f0-9]{64}$/i).toLowerCase() }).optional(),
  alternative: z.strictObject({ procedure: text(2000).refine(value => value.length >= 5), reference: text(500) }).optional(),
  reminder: z.strictObject({ sentOn: z.iso.date(), channel: text(40), reference: text(500) }).optional(),
  origin: z.enum(['DIRECT', 'FORWARDED', 'NO_RESPONSE']), channel: text(40),
  reference: text(500), dispatchReference: text(500), assessment: text(2000).refine(value => value.length >= 5),
};
const evidence = z.strictObject({ ...evidenceFields, caseRevision: z.string().regex(/^\d+$/) });
const basis = { reviewToken: z.string().regex(/^[a-f0-9]{64}$/), revision: z.int().nonnegative(), reviewed: z.literal(true) };
export const assessmentCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...basis, action: z.literal('OBSERVE'), ...evidenceFields,
    confirmedAmount: z.string().regex(/^-?\d{1,13}(?:\.\d{1,6})?$/).nullable() }),
  z.strictObject({ ...basis, action: z.literal('ASSESS_ALTERNATIVE'), sufficient: z.boolean(), conclusion: text(2000).refine(value => value.length >= 5) }),
  z.strictObject({ ...basis, action: z.literal('ASSESS'), reliable: z.boolean(), conclusion: text(2000).refine(value => value.length >= 5) }),
]);

type Access = { canPrepare: boolean; canReview: boolean };
type RequestState = { revision: string; status: string; critical: boolean };
function latest(tx: CompletionTx, ctx: CompletionAuthority, caseId: string) {
  return tx.nativeConfirmationResponseReview.findFirst({
    where: { ...ctx.scope, caseId }, orderBy: { revision: 'desc' },
  });
}

export async function assessmentView(tx: CompletionTx, actor: CompletionActor, ctx: CompletionAuthority,
  caseId: string, current: RequestState, access: Access) {
  if (!access.canPrepare && !access.canReview) return null;
  const [row, ...previous] = await tx.nativeConfirmationResponseReview.findMany({
    where: { ...ctx.scope, caseId }, orderBy: { revision: 'desc' }, take: 12,
  });
  const source = row?.responseEvidence ? evidence.parse(row.responseEvidence) : null;
  const editable = ctx.prepare && !ctx.obstacle && current.status === 'APPROVED' && !await hasIssuedAuditRelease(tx, ctx.scope);
  return {
    hasOlder: previous.length > 10,
    history: previous.slice(0, 10).map(entry => ({
      revision: entry.revision, recordedAt: entry.recordedAt.toISOString(), outcome: entry.outcome,
      preparerId: entry.preparerId, reviewerId: entry.reviewerId,
      source: entry.responseEvidence ? evidence.parse(entry.responseEvidence) : null,
      confirmedAmount: entry.confirmedAmount?.toFixed(6) ?? null,
      differenceAmount: entry.differenceAmount?.toFixed(6) ?? null,
      conclusion: entry.reviewerId && entry.responseEvidence ? entry.rationale : null,
    })),
    revision: row?.revision ?? 0, outcome: row?.outcome ?? null, source,
    recordedAt: row?.recordedAt.toISOString() ?? null, preparerId: row?.preparerId ?? null, reviewerId: row?.reviewerId ?? null,
    confirmedAmount: row?.confirmedAmount?.toFixed(6) ?? null, differenceAmount: row?.differenceAmount?.toFixed(6) ?? null,
    conclusion: row?.reviewerId && source ? row.rationale : null,
    canPrepare: editable && access.canPrepare,
    canReview: editable && access.canReview && (row?.outcome === 'PENDING_REVIEW' ||
      (row?.outcome === 'NO_RESPONSE' && !row.reviewerId && !!source?.alternative && !current.critical)) &&
      row.preparerId !== actor.userId && source?.caseRevision === current.revision,
  };
}

export async function appendAssessment(tx: CompletionTx, actor: CompletionActor, ctx: CompletionAuthority,
  item: { id: string; bookedAmount: Prisma.Decimal }, current: RequestState, input: z.infer<typeof assessmentCommand>) {
  const { firmId, clientId, engagementId } = ctx.scope;
  const observing = input.action === 'OBSERVE';
  if (current.status !== 'APPROVED' || await hasIssuedAuditRelease(tx, ctx.scope)) throw blocked();
  await tx.$queryRaw`SELECT 1 FROM public.lock_native_confirmation_write(
    ${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, ${actor.userId}::uuid,
    ${BigInt(actor.generation)}::bigint, ${observing ? 'PREPARE' : 'APPROVE'})`;
  const prior = await latest(tx, ctx, item.id);
  if ((prior?.revision ?? 0) !== input.revision) throw stale();
  let data;
  if (observing) {
    const { origin, channel, reference, dispatchReference, assessment, confirmedAmount } = input;
    if (input.original && origin === 'NO_RESPONSE') throw new UiError(400, 'request.invalid');
    if (input.original && !await matchesFieldworkReceipt(tx, ctx.scope, actor.userId, input.original))
      throw blocked('Check the finalized fieldwork upload version and SHA-256.');
    if (input.alternative && origin !== 'NO_RESPONSE') throw new UiError(400, 'request.invalid');
    if (input.alternative && current.critical) throw blocked('Alternative procedures require a non-critical case.');
    if (input.reminder && input.reminder.sentOn > new Date().toISOString().slice(0, 10))
      throw new UiError(400, 'request.invalid', 'A recorded reminder cannot be in the future.');
    if (origin === 'NO_RESPONSE' && confirmedAmount !== null) throw new UiError(400, 'request.invalid');
    const amount = confirmedAmount === null ? null : new Prisma.Decimal(confirmedAmount);
    const difference = amount?.minus(item.bookedAmount) ?? null;
    if (difference && difference.abs().gte('10000000000000')) throw new UiError(400, 'request.invalid', 'Difference exceeds the supported precision.');
    data = { outcome: origin === 'NO_RESPONSE' ? 'NO_RESPONSE' : 'PENDING_REVIEW', reliable: false,
      preparerId: actor.userId, reviewerId: null, confirmedAmount: amount, differenceAmount: difference,
      alternativeEvidenceRef: input.alternative?.reference ?? null,
      rationale: assessment, responseEvidence: { origin, channel, reference, dispatchReference, assessment,
        ...(input.original ? { original: input.original } : {}),
        ...(input.alternative ? { alternative: input.alternative } : {}),
        ...(input.reminder ? { reminder: input.reminder } : {}), caseRevision: current.revision } };
  } else {
    const alternative = input.action === 'ASSESS_ALTERNATIVE';
    if (!prior || prior.reviewerId || prior.outcome !== (alternative ? 'NO_RESPONSE' : 'PENDING_REVIEW') ||
        !prior.responseEvidence) throw stale();
    if (prior.preparerId === actor.userId) throw denied();
    const source = evidence.parse(prior.responseEvidence);
    if (source.caseRevision !== current.revision) throw stale();
    if (source.original && !await matchesFieldworkReceipt(tx, ctx.scope, prior.preparerId, source.original))
      throw blocked('The original upload receipt no longer matches.');
    if (alternative) {
      if (current.critical || source.origin !== 'NO_RESPONSE' || !source.alternative ||
          prior.alternativeEvidenceRef !== source.alternative.reference) throw blocked();
      data = { outcome: input.sufficient ? 'ALTERNATIVE_PROCEDURES_REVIEWED' : 'NO_RESPONSE',
        reliable: false, preparerId: prior.preparerId, reviewerId: actor.userId,
        alternativeEvidenceRef: source.alternative.reference, rationale: input.conclusion, responseEvidence: source };
    } else {
      if (input.reliable && source.origin !== 'DIRECT') throw blocked('A forwarded copy cannot establish a direct response.');
      const difference = prior.differenceAmount;
      data = { outcome: !input.reliable ? 'RETURNED_UNRELIABLE' :
        difference && !difference.isZero() ? 'DIFFERENCE_REVIEWED' : 'RETURNED_RELIABLE',
        reliable: input.reliable, preparerId: prior.preparerId, reviewerId: actor.userId,
        confirmedAmount: prior.confirmedAmount, differenceAmount: difference,
        rationale: input.conclusion, responseEvidence: source };
    }
  }
  const record = await tx.nativeConfirmationResponseReview.create({
    data: { id: randomUUID(), ...ctx.scope, caseId: item.id, revision: input.revision + 1, ...data },
  });
  await tx.auditEvent.create({ data: { engagementId, actorId: actor.userId,
    action: observing ? 'CONFIRMATION_RESPONSE_OBSERVED' : 'CONFIRMATION_RESPONSE_REVIEWED',
    payload: { caseId: item.id, reviewId: record.id, previousId: prior?.id ?? null, revision: record.revision,
      outcome: record.outcome, reliable: record.reliable, critical: current.critical } } });
  return true;
}

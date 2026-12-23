import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, planningCapability, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { requireAssemblyWindow } from './assembly-window.js';
import { hasIssuedAuditRelease } from '../reporting/public.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const decimal6 = z.string().regex(/^-?\d{1,13}(?:\.\d{1,6})?$/);

export const CONFIRMATION_RESPONSE_OUTCOMES = [
  'NO_RESPONSE',
  'RETURNED_RELIABLE',
  'RETURNED_UNRELIABLE',
  'DIFFERENCE_REVIEWED',
  'ALTERNATIVE_PROCEDURES_REVIEWED',
] as const;

export const recordConfirmationResponseReviewSchema = z.strictObject({
  outcome: z.enum(CONFIRMATION_RESPONSE_OUTCOMES),
  reliable: z.boolean(),
  confirmedAmount: decimal6.nullable().optional(),
  differenceAmount: decimal6.nullable().optional(),
  alternativeEvidenceRef: z.string().trim().min(1).max(500).nullable().optional(),
  rationale: z.string().trim().min(5).max(2000),
});

export type RecordConfirmationResponseReviewInput = z.infer<typeof recordConfirmationResponseReviewSchema>;

const REVIEWED_OUTCOMES = new Set<string>([
  'RETURNED_RELIABLE',
  'DIFFERENCE_REVIEWED',
  'ALTERNATIVE_PROCEDURES_REVIEWED',
]);

/**
 * Records an append-only confirmation response reliability assessment, difference review,
 * or non-critical alternative-procedure resolution against a registered confirmation case.
 *
 * Holds the D05 safe interim boundary: a critical confirmation cannot be cleared through
 * alternative procedures, and every reviewed outcome requires an independent reviewer.
 */
export async function recordConfirmationResponseReview(
  preparer: string,
  reviewer: string | null,
  engagementId: string,
  caseId: string,
  input: unknown,
) {
  const parsedPreparer = uuid.safeParse(preparer);
  const parsedReviewer = uuid.nullable().safeParse(reviewer);
  const parsedEng = uuid.safeParse(engagementId);
  const parsedCase = uuid.safeParse(caseId);
  const parsed = recordConfirmationResponseReviewSchema.safeParse(input);
  if (!parsedPreparer.success || !parsedReviewer.success || !parsedEng.success || !parsedCase.success || !parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.success ? 'Invalid confirmation identifier' : parsed.error.issues.map((i) => i.message).join('; '));
  }
  const preparerId = parsedPreparer.data;
  const reviewerId = parsedReviewer.data;
  const body = parsed.data;
  const requiresReviewer = REVIEWED_OUTCOMES.has(body.outcome);
  if (requiresReviewer) {
    if (!reviewerId) {
      throw new UiError(403, 'access.denied', 'An independent reviewer is required for reviewed confirmation outcomes');
    }
    if (reviewerId === preparerId) {
      throw new UiError(403, 'access.denied', 'The preparer cannot independently review their own confirmation assessment');
    }
  }
  if (body.outcome === 'ALTERNATIVE_PROCEDURES_REVIEWED' && !body.alternativeEvidenceRef) {
    throw new UiError(400, 'request.invalid', 'Alternative procedures require a non-empty evidence reference');
  }
  if (body.outcome === 'RETURNED_RELIABLE' && !body.reliable) {
    throw new UiError(400, 'request.invalid', 'RETURNED_RELIABLE requires reliable=true');
  }
  if ((body.outcome === 'NO_RESPONSE' || body.outcome === 'RETURNED_UNRELIABLE') && body.reliable) {
    throw new UiError(400, 'request.invalid', `${body.outcome} cannot be marked reliable`);
  }

  return db.$transaction(async (tx) => {
    // Serialize the current response evidence with Partner clearance and final issue.
    const [engagement] = await tx.$queryRaw<{ id: string; firmId: string; clientId: string; state: string }[]>`
      SELECT id, "firmId", "clientId", state FROM "Engagement" WHERE id = ${parsedEng.data}::uuid FOR UPDATE`;
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };

    const preparerMember = await tx.membership.findFirst({
      where: { ...scope, userId: preparerId, user: { active: true } },
      select: { userId: true },
    });
    if (!preparerMember || !await hasCapability(tx, preparerId, 'ENGAGEMENT_READ', scope) ||
        !await planningCapability(tx, preparerId, 'NATIVE_CONFIRMATION_PREPARE', scope)) {
      throw new UiError(403, 'access.denied', 'Preparer must hold active engagement access and confirmation preparation permission');
    }
    if (reviewerId) {
      const reviewerMember = await tx.membership.findFirst({
        where: { ...scope, userId: reviewerId, role: { in: ['REVIEWER', 'APPROVER'] }, user: { active: true } },
        select: { userId: true },
      });
      if (!reviewerMember || !await hasCapability(tx, reviewerId, 'ENGAGEMENT_READ', scope) ||
          !await planningCapability(tx, reviewerId, 'NATIVE_CONFIRMATION_APPROVE', scope)) {
        throw new UiError(403, 'access.denied', 'Reviewer must hold an active REVIEWER or APPROVER engagement role and confirmation approval permission');
      }
    }

    // Re-read after taking the same engagement lock as issue. Later evidence
    // belongs to the amendment workflow, never the released case revision.
    if (engagement.state === 'COMPLIANCE_COUNTDOWN' || engagement.state === 'ARCHIVED_READ_ONLY' || await hasIssuedAuditRelease(tx, scope)) {
      throw new UiError(409, 'CONFIRMATION_REVIEW_FROZEN');
    }

    await tx.$queryRaw`
      SELECT id FROM "NativeManualConfirmationCase"
      WHERE ("firmId", "clientId", "engagementId", id) = (${engagement.firmId}::uuid, ${engagement.clientId}::uuid, ${engagement.id}::uuid, ${parsedCase.data}::uuid)
      FOR UPDATE`;

    const confCase = await tx.nativeManualConfirmationCase.findFirst({
      where: { ...scope, id: parsedCase.data },
      select: {
        id: true, criticalByDefault: true,
        actions: { orderBy: { revision: 'desc' }, take: 1, select: { snapshot: true, critical: true } },
      },
    });
    if (!confCase) throw new UiError(404, 'not.found', 'Confirmation case not found');
    const latestSnapshot = confCase.actions[0]?.snapshot;
    const isCritical = typeof latestSnapshot === 'object' && latestSnapshot !== null && !Array.isArray(latestSnapshot)
      ? Boolean((latestSnapshot as Record<string, unknown>)['critical'])
      : confCase.criticalByDefault;

    // D05 safe interim boundary: critical confirmations cannot be resolved by alternative procedures.
    if (isCritical && body.outcome === 'ALTERNATIVE_PROCEDURES_REVIEWED') {
      throw new UiError(
        409,
        'CRITICAL_ALTERNATIVE_FORBIDDEN',
        'Critical confirmations cannot be cleared via alternative procedures under the approved D05 interim boundary',
      );
    }

    if (isCritical && body.reliable && (body.outcome === 'RETURNED_RELIABLE' || body.outcome === 'DIFFERENCE_REVIEWED')
        && (latestSnapshot as Record<string, unknown>)['status'] !== 'APPROVED') {
      throw new UiError(409, 'state.conflict', 'Approve the critical confirmation request before reviewing a reliable response');
    }

    const latestReview = await tx.nativeConfirmationResponseReview.findFirst({
      where: { ...scope, caseId: confCase.id },
      orderBy: { revision: 'desc' },
      select: { revision: true },
    });
    const revision = (latestReview?.revision ?? 0) + 1;

    const client = await tx.client.findFirst({
      where: { firmId: engagement.firmId, id: engagement.clientId }, select: { status: true },
    });
    if (!client || client.status === 'ARCHIVED') {
      throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
    }
    if (await tx.engagementHold.findFirst({ where: { ...scope, releasedAt: null }, select: { id: true } })) {
      throw new UiError(409, 'ENGAGEMENT_HELD', 'Resolve active engagement holds before recording a confirmation assessment');
    }
    await requireAssemblyWindow(tx, scope, engagement.state);
    const record = await tx.nativeConfirmationResponseReview.create({
      data: {
        id: randomUUID(),
        ...scope,
        caseId: confCase.id,
        revision,
        outcome: body.outcome,
        reliable: body.reliable,
        confirmedAmount: body.confirmedAmount !== undefined && body.confirmedAmount !== null
          ? new Prisma.Decimal(body.confirmedAmount) : null,
        differenceAmount: body.differenceAmount !== undefined && body.differenceAmount !== null
          ? new Prisma.Decimal(body.differenceAmount) : null,
        alternativeEvidenceRef: body.alternativeEvidenceRef ?? null,
        rationale: body.rationale,
        preparerId,
        reviewerId: requiresReviewer ? reviewerId : null,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId: record.reviewerId ?? record.preparerId,
        action: 'CONFIRMATION_RESPONSE_REVIEWED',
        payload: {
          caseId: confCase.id,
          reviewId: record.id,
          revision,
          outcome: body.outcome,
          reliable: body.reliable,
          critical: isCritical,
        },
      },
    });

    return {
      id: record.id,
      caseId: record.caseId,
      revision: record.revision,
      outcome: record.outcome,
      reliable: record.reliable,
      confirmedAmount: record.confirmedAmount?.toFixed(6) ?? null,
      differenceAmount: record.differenceAmount?.toFixed(6) ?? null,
      alternativeEvidenceRef: record.alternativeEvidenceRef,
      rationale: record.rationale,
      preparerId: record.preparerId,
      reviewerId: record.reviewerId,
      critical: isCritical,
      recordedAt: record.recordedAt.toISOString(),
    };
  });
}

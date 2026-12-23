import { completionFailure } from '../../platform/observability/completion.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { freezeReviewedArchivesForEngagement, requireCommittedAuditFreeze } from '../reporting/public.js';
import { scheduleDeadline } from '../../platform/scheduler.js';
import { applyLifecycleCommand, COMPLIANCE_ARCHIVE_LOCK_EVENT } from './lifecycle.js';
import { archiveEnforcementAttempt, archiveRetryClock, complianceArchiveDeadlineView, retainedArchiveDueAt } from './compliance-archive-deadline.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');
const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().regex(/^[a-f0-9]{64}$/);

export const executeEarlyLockSchema = z.strictObject({
  expectedRevision: z.union([z.string().regex(/^\d+$/), z.number().int().min(1)]),
  partnerConfirmed: z.literal(true),
  rationale: z.string().trim().min(1).max(2000),
  archiveReadinessDigest: sha,
});

/**
 * AC-34: an authorized Engagement Partner may rearm a terminal FAILED 60-day compliance archive
 * deadline. The failed deadline stays as append-only history. A new ENFORCEMENT deadline
 * retains the elapsed deadline so a retry cannot reset the overdue duration.
 */
export const rearmComplianceArchiveDeadlineSchema = z.strictObject({
  expectedRevision: z.union([z.string().regex(/^\d+$/), z.number().int().min(1)]),
  rationale: z.string().trim().min(1).max(2000),
  requestKey: uuid,
});

/** Partner early lock of the compliance archive and recovery of its failed deadline. */
@Injectable()
export class EarlyLockService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Evaluates early-lock readiness for an assigned Engagement Partner in COMPLIANCE_COUNTDOWN
   * matching the `archiveReadiness` decoder in `apps/ui/src/app/features/audit/completion.ts`.
   */
  async readiness(actorId: string, engagementId: string, at: Date = this.clock.now()) {
    const idParsed = uuid.safeParse(engagementId);
    if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

    return this.database.$transaction(async (tx) => {
      const engagement = await tx.engagement.findUnique({
        where: { id: idParsed.data },
        select: { id: true, firmId: true, clientId: true, state: true, version: true },
      });
      if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');

      const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
      const now = at;
      const [membership, partner, hasCap] = await Promise.all([
        tx.membership.findFirst({
          where: { ...scope, userId: actorId, role: 'APPROVER', user: { active: true, role: 'APPROVER' } },
          select: { userId: true },
        }),
        partnerAssignmentAt(tx, scope, actorId, now),
        hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope, now),
      ]);
      if (!membership || !partner || !hasCap) {
        throw new UiError(403, 'access.denied', 'Only the Engagement Partner in scope can review archive readiness for an early lock.');
      }

      const [openHolds, deadline, releaseTransition] = await Promise.all([
        tx.engagementHold.count({ where: { ...scope, releasedAt: null } }),
        archiveEnforcementAttempt(tx, scope),
        tx.engagementTransition.findFirst({
          where: {
            engagementId: engagement.id,
            command: 'RELEASE_FINAL_PACKAGE',
            fromState: 'DELIVERABLE_RELEASE',
            toState: 'COMPLIANCE_COUNTDOWN',
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, evidence: true },
        }),
      ]);

      const blockers: string[] = [];
      if (engagement.state === 'ARCHIVED_READ_ONLY') {
        await requireCommittedAuditFreeze(tx, scope);
        blockers.push('The audit file is already locked read-only.');
      } else if (engagement.state !== 'COMPLIANCE_COUNTDOWN') {
        blockers.push('The engagement is not currently in COMPLIANCE_COUNTDOWN.');
      }
      if (!releaseTransition) {
        blockers.push('Final package release transition has not been recorded.');
      }
      if (!deadline) {
        blockers.push('60-day compliance archive deadline has not been scheduled.');
      }
      if (openHolds > 0) {
        blockers.push('Resolve all active legal or engagement holds before early locking.');
      }

      const freezeId = deadline?.id ?? engagement.id;
      const target = deadline?.dueAt ?? retainedArchiveDueAt(releaseTransition?.evidence);
      if (!target) throw new UiError(409, 'COMPLIANCE_DEADLINE_MISSING', 'No verified archive deadline is available.');
      const dueAt = target.toISOString();
      const frozen = engagement.state === 'ARCHIVED_READ_ONLY';
      const deadlineView = complianceArchiveDeadlineView(deadline, {
        now, frozen, engagementState: engagement.state, openHolds, fallbackDueAt: target,
      });
      const archiveReadinessDigest = blockers.length === 0
        ? sha256Hex(JSON.stringify({
          engagementId: engagement.id,
          revision: engagement.version,
          freezeId,
          dueAt,
          deadlineState: deadlineView.deadlineState,
          overdue: deadlineView.overdue,
        }))
        : null;

      return {
        freezeId,
        revision: engagement.version,
        state: frozen ? 'FROZEN' : deadlineView.overdue ? 'OVERDUE' : deadline ? 'SCHEDULED' : 'NOT_SCHEDULED',
        dueAt,
        archiveReadinessDigest,
        blockers,
        ...deadlineView,
      };
    });
  }

  /**
   * Applies Partner early compliance lock after verifying expected revision and readiness digest,
   * transitioning COMPLIANCE_COUNTDOWN -> ARCHIVED_READ_ONLY and freezing any REVIEWED archives.
   */
  async lock(actorId: string, engagementId: string, input: unknown) {
    const parsed = executeEarlyLockSchema.safeParse(input);
    if (!parsed.success) {
      throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
    }
    const body = parsed.data;
    const readiness = await this.readiness(actorId, engagementId);

    if (
      readiness.blockers.length > 0 ||
      !readiness.archiveReadinessDigest ||
      String(readiness.revision) !== String(body.expectedRevision) ||
      readiness.archiveReadinessDigest !== body.archiveReadinessDigest
    ) {
      throw new UiError(409, 'generation.stale', 'Archive readiness changed; refresh before locking.');
    }

    const locked = await applyLifecycleCommand(engagementId, actorId, {
      command: 'LOCK_ARCHIVE',
      expectedVersion: readiness.revision,
      idempotencyKey: randomUUID(),
      reason: body.rationale,
    });

    const frozenArchives = await this.database.$transaction(async (tx) => {
      const engagement = await tx.engagement.findUniqueOrThrow({
        where: { id: engagementId },
        select: { firmId: true, clientId: true },
      });
      const transition = await tx.engagementTransition.findFirst({
        where: { engagementId, command: 'LOCK_ARCHIVE', version: readiness.revision },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { evidence: true },
      });
      const alreadyFrozen =
        transition?.evidence &&
        typeof transition.evidence === 'object' &&
        !Array.isArray(transition.evidence) &&
        typeof (transition.evidence as Record<string, unknown>)['frozenArchives'] === 'number'
          ? ((transition.evidence as Record<string, unknown>)['frozenArchives'] as number)
          : 0;
      const extraFrozen = await freezeReviewedArchivesForEngagement(tx, {
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId,
      });
      return alreadyFrozen + extraFrozen;
    }).catch(error => completionFailure('post-lock', error));

    const lockedObj = (locked && typeof locked === 'object' && !Array.isArray(locked) ? locked : {}) as Record<string, unknown>;
    return {
      ...lockedObj,
      frozenArchives,
    };
  }

  async rearm(actorId: string, engagementId: string, input: unknown) {
    const parsed = rearmComplianceArchiveDeadlineSchema.safeParse(input);
    if (!parsed.success) {
      throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
    }
    const body = parsed.data;
    const idParsed = uuid.safeParse(engagementId);
    if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

    return this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
      const engagement = await tx.engagement.findUnique({
        where: { id: idParsed.data },
        select: { id: true, firmId: true, clientId: true, state: true, version: true },
      });
      if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
      const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
      const now = this.clock.now();
      const [membership, partner, hasCap] = await Promise.all([
        tx.membership.findFirst({
          where: { ...scope, userId: actorId, role: 'APPROVER', user: { active: true, role: 'APPROVER' } },
          select: { userId: true },
        }),
        partnerAssignmentAt(tx, scope, actorId, now),
        hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope, now),
      ]);
      if (!membership || !partner || !hasCap) {
        throw new UiError(403, 'access.denied', 'Only the Engagement Partner in scope can rearm a failed compliance archive deadline.');
      }
      if (engagement.state !== 'COMPLIANCE_COUNTDOWN') {
        throw new UiError(409, 'state.conflict', 'Only an engagement in COMPLIANCE_COUNTDOWN can rearm the compliance archive deadline.');
      }
      if (String(engagement.version) !== String(body.expectedRevision)) {
        throw new UiError(409, 'generation.stale', 'Engagement changed; refresh before rearming the compliance archive deadline.');
      }
      const latest = await archiveEnforcementAttempt(tx, scope);
      if (!latest) throw new UiError(409, 'COMPLIANCE_DEADLINE_MISSING', 'No compliance archive deadline is recorded to rearm.');
      const idempotencyKey = `compliance-archive-lock-60d:${engagement.id}:rearm:${body.requestKey}`;
      const existing = await tx.scheduledDeadline.findUnique({
        where: { firmId_clientId_engagementId_idempotencyKey: { ...scope, idempotencyKey } },
      });
      if (existing) {
        const receipt = z.object({
          engagementId: uuid, finalReleaseTransitionId: uuid, requestKey: uuid, rationale: z.string(), rearmOf: uuid,
        }).safeParse(existing.payload);
        const conflict = () => new UiError(409, 'idempotency.conflict', 'This rearm request key was already used with different content');
        if (!receipt.success || existing.eventType !== COMPLIANCE_ARCHIVE_LOCK_EVENT || existing.classification !== 'ENFORCEMENT'
            || existing.dueAt.getTime() !== latest.dueAt.getTime() || receipt.data.engagementId !== engagement.id
            || receipt.data.finalReleaseTransitionId !== latest.releaseTransitionId || receipt.data.requestKey !== body.requestKey
            || receipt.data.rationale !== body.rationale || receipt.data.rearmOf === existing.id) throw conflict();

        // The response attests a failed predecessor. Legacy attempts can predate release IDs.
        const previous = await tx.scheduledDeadline.findFirst({
          where: { ...scope, id: receipt.data.rearmOf, state: 'FAILED', eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT,
            classification: 'ENFORCEMENT' },
          select: { payload: true },
        });
        const link = z.object({ finalReleaseTransitionId: z.literal(latest.releaseTransitionId).optional() }).safeParse(previous?.payload);
        if (!link.success) throw conflict();
        return {
          deadlineId: existing.id, state: existing.state, dueAt: existing.dueAt.toISOString(),
          previousDeadlineId: receipt.data.rearmOf, previousState: 'FAILED', replayed: true,
        };
      }
      if (latest.state !== 'FAILED') {
        throw new UiError(409, 'COMPLIANCE_DEADLINE_NOT_FAILED',
          `Only a terminal FAILED compliance archive deadline can be rearmed (current: ${latest.state}).`);
      }
      if (!latest.releaseTransitionId) {
        throw new UiError(409, 'state.conflict', 'A recorded final package release transition is required to rearm the archive deadline.');
      }
      const release = await tx.engagementTransition.findFirst({
        where: { id: latest.releaseTransitionId, engagementId: engagement.id, command: 'RELEASE_FINAL_PACKAGE' },
        select: { evidence: true },
      });
      const clock = archiveRetryClock(release?.evidence, latest.dueAt);
      if (!clock) {
        throw new UiError(409, 'state.conflict', 'The archive deadline does not match the signed release evidence.');
      }
      const rearmed = await scheduleDeadline(tx, {
        firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id,
        idempotencyKey, eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT, classification: 'ENFORCEMENT',
        dueAt: latest.dueAt,
        payload: {
          engagementId: engagement.id,
          finalReleaseTransitionId: latest.releaseTransitionId,
          ...clock,
          rearmOf: latest.id,
          requestKey: body.requestKey,
          rationale: body.rationale,
        },
      });
      await tx.auditEvent.create({
        data: {
          engagementId: engagement.id,
          actorId,
          action: 'COMPLIANCE_ARCHIVE_DEADLINE_REARMED',
          payload: {
            previousDeadlineId: latest.id,
            previousState: latest.state,
            deadlineId: rearmed.id,
            dueAt: rearmed.dueAt.toISOString(),
            rationale: body.rationale,
          },
        },
      });
      return {
        deadlineId: rearmed.id, state: rearmed.state, dueAt: rearmed.dueAt.toISOString(),
        previousDeadlineId: latest.id, previousState: latest.state, replayed: false,
      };
    });
  }
}

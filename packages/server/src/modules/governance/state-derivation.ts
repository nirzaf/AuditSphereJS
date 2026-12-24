import { localArchiveCopyStatus } from './archive-copy-status.js';
import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { retainedArchiveDueAt, archiveEnforcementAttempt, complianceArchiveDeadlineView, type ComplianceArchiveDeadlineView } from './compliance-archive-deadline.js';
import { evaluateEvidence, terminalOutcome, type LifecycleCommand } from './lifecycle.js';

export const CANONICAL_AUDIT_STATES = [
  'LEAD_INGESTION',
  'PROPOSAL_GENERATION',
  'DUAL_KEY_PENDING',
  'ADVANCE_BILLING',
  'PORTAL_ACTIVE_PLANNING',
  'FIELDWORK_EXECUTION',
  'MANAGERIAL_REVIEW',
  'PARTNER_APPROVAL',
  'DELIVERABLE_RELEASE',
  'COMPLIANCE_COUNTDOWN',
  'ARCHIVED_READ_ONLY',
] as const;

export type CanonicalAuditState = (typeof CANONICAL_AUDIT_STATES)[number];

type DerivationClient = typeof db | Prisma.TransactionClient;

const FORWARD_TRANSITIONS: Readonly<
  Partial<Record<CanonicalAuditState, { readonly command: LifecycleCommand; readonly toState: CanonicalAuditState }>>
> = Object.freeze({
  LEAD_INGESTION: { command: 'OPEN_PROPOSAL', toState: 'PROPOSAL_GENERATION' },
  PROPOSAL_GENERATION: { command: 'DISPATCH_PROPOSAL', toState: 'DUAL_KEY_PENDING' },
  DUAL_KEY_PENDING: { command: 'ISSUE_ENGAGEMENT_LETTER', toState: 'ADVANCE_BILLING' },
  ADVANCE_BILLING: { command: 'ACTIVATE_PORTAL', toState: 'PORTAL_ACTIVE_PLANNING' },
  PORTAL_ACTIVE_PLANNING: { command: 'START_FIELDWORK', toState: 'FIELDWORK_EXECUTION' },
  FIELDWORK_EXECUTION: { command: 'SUBMIT_FOR_REVIEW', toState: 'MANAGERIAL_REVIEW' },
  MANAGERIAL_REVIEW: { command: 'APPROVE_MANAGER_REVIEW', toState: 'PARTNER_APPROVAL' },
  PARTNER_APPROVAL: { command: 'AUTHORIZE_FINAL_REPORT', toState: 'DELIVERABLE_RELEASE' },
  DELIVERABLE_RELEASE: { command: 'RELEASE_FINAL_PACKAGE', toState: 'COMPLIANCE_COUNTDOWN' },
  COMPLIANCE_COUNTDOWN: { command: 'LOCK_ARCHIVE', toState: 'ARCHIVED_READ_ONLY' },
});

export type CanonicalStateEvaluation = {
  state: CanonicalAuditState;
  exitCommand: LifecycleCommand | null;
  targetState: CanonicalAuditState | null;
  transitionRecorded: boolean;
  exitSatisfied: boolean;
  unmet: { code: string; message: string }[];
};

export type CanonicalStateDerivationResult = {
  engagementId: string;
  storedState: string;
  derivedState: CanonicalAuditState;
  terminalOutcome: 'PROSPECT_REJECTED' | null;
  driftDetected: boolean;
  secondarySharePointObservation: {
    status: string;
    inferredFromTimer: false;
  };
  archiveLock: {
    locked: boolean;
    frozenArchiveCount: number;
    unfrozenArchiveCount: number;
    amendmentCount: number;
    deadline: ComplianceArchiveDeadlineView | null;
  };
  states: CanonicalStateEvaluation[];
};

/**
 * Evaluates all eleven canonical audit states directly from authoritative database evidence
 * and committed EngagementTransition records. Never advances derivedState from a bare stored
 * column, the 60-day timer expiry, or an unobserved secondary SharePoint copy.
 */
export async function evaluateCanonicalStateDerivation(
  client: DerivationClient,
  engagementId: string,
  actorId?: string,
  now = new Date(),
): Promise<CanonicalStateDerivationResult> {
  const engagement = await client.engagement.findUnique({
    where: { id: engagementId },
    select: {
      id: true,
      firmId: true,
      clientId: true,
      state: true,
      serviceRoute: true,
      serviceProfileId: true,
      currency: true,
      periodStart: true,
      periodEnd: true,
    },
  });
  if (!engagement) throw new NotFoundException('Engagement not found');
  const scope = {
    firmId: engagement.firmId,
    clientId: engagement.clientId,
    engagementId: engagement.id,
  };

  const [outcome, transitions, archives, secondaryCopy, amendmentCount, deadline, openHolds] = await Promise.all([
    terminalOutcome(client, engagement.id),
    client.engagementTransition.findMany({
      where: { engagementId: engagement.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, command: true, version: true, fromState: true, toState: true, createdAt: true },
    }),
    client.recordsArchive.findMany({
      where: scope,
      select: { id: true, status: true },
    }),
    client.recordsArchiveCopyOperation.findFirst({
      where: scope,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { operationStatus: true, operationResultDigest: true },
    }),
    client.auditArchiveAmendment.count({ where: scope }),
    archiveEnforcementAttempt(client, scope),
    client.engagementHold.count({ where: { ...scope, releasedAt: null } }),
  ]);

  const frozenArchiveCount = archives.filter((a) => a.status === 'FROZEN').length;
  const unfrozenArchiveCount = archives.length - frozenArchiveCount;
  const latestLock = transitions.findLast(
    (t) => t.command === 'LOCK_ARCHIVE' && t.fromState === 'COMPLIANCE_COUNTDOWN' && t.toState === 'ARCHIVED_READ_ONLY',
  );
  const latestRelease = transitions.findLast(
    (t) => t.command === 'RELEASE_FINAL_PACKAGE' && t.fromState === 'DELIVERABLE_RELEASE' && t.toState === 'COMPLIANCE_COUNTDOWN',
  );

  // Keep the historical transition visible, but never borrow a lock from another release.
  const committedLock = !!latestRelease && !!latestLock && latestLock.version > latestRelease.version &&
    !!await client.engagementTransition.findFirst({
      where: { id: latestLock.id, engagementId, evidence: { path: ['finalReleaseTransitionId'], equals: latestRelease.id } },
      select: { id: true },
    });
  const archiveLocked = committedLock && unfrozenArchiveCount === 0;
  const fallbackDueAt = latestRelease && !deadline ? retainedArchiveDueAt((await client.engagementTransition.findUnique({
    where: { id: latestRelease.id }, select: { evidence: true },
  }))?.evidence) : null;

  // A return to fieldwork reopens the later stages: only transitions recorded after it count for them.
  const returnedAt = transitions.findLast(t => t.command === 'RETURN_FOR_REWORK')?.version ?? -1;
  const reopened: readonly CanonicalAuditState[] = ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'];

  const states: CanonicalStateEvaluation[] = [];
  let derivedState: CanonicalAuditState = 'LEAD_INGESTION';
  let chainOpen = true;

  for (const state of CANONICAL_AUDIT_STATES) {
    const forward = FORWARD_TRANSITIONS[state];
    if (!forward) {
      states.push({
        state,
        exitCommand: null,
        targetState: null,
        transitionRecorded: false,
        exitSatisfied: archiveLocked,
        unmet: archiveLocked ? [] : [{ code: 'ARCHIVE_LOCK_REQUIRED', message: 'Committed archive lock and frozen local archives are required.' }],
      });
      continue;
    }

    const transitionRecorded = transitions.some(
      (t) => t.command === forward.command && t.fromState === state && t.toState === forward.toState &&
        (!reopened.includes(state) || t.version > returnedAt),
    );

    let unmet: { code: string; message: string }[];
    let exitSatisfied: boolean;
    if (state === 'COMPLIANCE_COUNTDOWN') {
      unmet = [];
      if (!committedLock) {
        unmet.push({
          code: 'ARCHIVE_DEADLINE_OR_PARTNER_LOCK_REQUIRED',
          message: 'A committed LOCK_ARCHIVE transition for the current release is required to enter ARCHIVED_READ_ONLY (never inferred from the 60-day timer or secondary SharePoint observation).',
        });
      }
      if (unfrozenArchiveCount > 0) {
        unmet.push({
          code: 'ARCHIVE_UNFROZEN_CONTAINER',
          message: `${unfrozenArchiveCount} local archive container(s) remain unfrozen.`,
        });
      }
      exitSatisfied = archiveLocked;
    } else {
      // Pass locked = true so APPROVE_MANAGER_REVIEW evaluates native completion predicates accurately.
      const evaluation = await evaluateEvidence(client, engagement, forward.command, actorId, true);
      unmet = evaluation.unmet;
      exitSatisfied = unmet.length === 0;
    }

    states.push({
      state,
      exitCommand: forward.command,
      targetState: forward.toState,
      transitionRecorded,
      exitSatisfied,
      unmet,
    });

    if (chainOpen && !outcome && exitSatisfied && transitionRecorded) {
      derivedState = forward.toState;
    } else {
      chainOpen = false;
    }
  }

  return {
    engagementId: engagement.id,
    storedState: engagement.state,
    derivedState,
    terminalOutcome: outcome,
    driftDetected: engagement.state !== derivedState,
    secondarySharePointObservation: {
      status: secondaryCopy ? localArchiveCopyStatus(secondaryCopy) ?? 'BLOCKED_EXTERNAL' : 'NOT_CONFIGURED',
      inferredFromTimer: false,
    },
    archiveLock: {
      locked: archiveLocked,
      frozenArchiveCount,
      unfrozenArchiveCount,
      amendmentCount,
      deadline: (latestRelease || deadline)
        ? complianceArchiveDeadlineView(deadline, {
            now,
            frozen: archiveLocked,
            engagementState: engagement.state,
            openHolds,
            fallbackDueAt,
          })
        : null,
    },
    states,
  };
}

export function canonicalStateDerivation(engagementId: string, actorId?: string, now = new Date()) {
  return evaluateCanonicalStateDerivation(db, engagementId, actorId, now);
}

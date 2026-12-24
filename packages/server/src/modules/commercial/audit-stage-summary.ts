import type { Prisma } from '../../generated/prisma/client.js';
import { archiveEnforcementAttempt, localArchiveCopyStatus, workflowEvidenceGate } from '../governance/public.js';

type Scope = { firmId: string; clientId: string; engagementId: string };
type Stage = { label: string; index: number; role: string; page: string };

/** The stages an audit reaches after planning, with the person whose turn it is and the page where the work happens. */
const stages: Readonly<Record<string, Stage>> = {
  FIELDWORK_EXECUTION: { label: 'Fieldwork Execution', index: 6, role: 'SeniorAuditor', page: 'audit-fieldwork' },
  MANAGERIAL_REVIEW: { label: 'Managerial Review', index: 7, role: 'AuditManager', page: 'audit-fieldwork' },
  PARTNER_APPROVAL: { label: 'Partner Approval & Signing', index: 8, role: 'EngagementPartner', page: 'completion' },
  DELIVERABLE_RELEASE: { label: 'Deliverable Release', index: 9, role: 'EngagementPartner', page: 'completion' },
  COMPLIANCE_COUNTDOWN: { label: 'Compliance Countdown', index: 10, role: 'EngagementPartner', page: 'completion' },
  ARCHIVED_READ_ONLY: { label: 'Archived (Read-Only)', index: 11, role: 'None', page: 'archive' },
};
export const isAuditStage = (state: string) => state in stages;
const dayLength = 86_400_000;

/**
 * One later stage of an audit, read from the recorded step into it and the evidence that is still open. A stage name
 * without that recorded step proves nothing, so it has no summary. A due date alone never archives a file.
 */
export async function auditStageSummary(tx: Prisma.TransactionClient, scope: Scope, state: string, userId: string, at: Date) {
  const stage = stages[state];
  const step = await tx.engagementTransition.findFirst({ where: { engagementId: scope.engagementId },
    orderBy: [{ version: 'desc' }, { createdAt: 'desc' }], select: { toState: true } });
  if (!stage || step?.toState !== state) return null;
  const closing = state === 'COMPLIANCE_COUNTDOWN' || state === 'ARCHIVED_READ_ONLY';
  // Only the assigned Partner can authorize the report. Everybody else would read that rule instead of the open evidence.
  const partner = closing ? null : await tx.engagementStaffAssignment.findFirst({ where: { ...scope, staffingLevel: 'ENGAGEMENT_PARTNER',
    assignedAt: { lte: at }, OR: [{ revokedAt: null }, { revokedAt: { gt: at } }] }, orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], select: { userId: true } });
  const [deadline, copy, archive, gate] = await Promise.all([
    closing ? archiveEnforcementAttempt(tx, scope) : null,
    closing ? tx.recordsArchiveCopyOperation.findFirst({ where: scope, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { operationStatus: true, operationResultDigest: true } }) : null,
    closing ? tx.recordsArchive.findFirst({ where: { ...scope, status: 'FROZEN' }, select: { id: true } }) : null,
    closing ? null : workflowEvidenceGate(tx, scope, partner?.userId ?? userId),
  ]);
  const overdue = state === 'COMPLIANCE_COUNTDOWN' && !!deadline && deadline.dueAt <= at;
  return {
    canonicalStage: state, stageLabel: stage.label, stageIndex: stage.index,
    blockedReasons: (gate?.unmet ?? []).slice(0, 48),
    responsibleRole: stage.role, deepLink: `/app/engagements/${scope.engagementId}/${stage.page}`,
    complianceCountdownDays: state === 'COMPLIANCE_COUNTDOWN' && deadline ? Math.max(0, Math.ceil((deadline.dueAt.getTime() - at.getTime()) / dayLength)) : null,
    isArchived: state === 'ARCHIVED_READ_ONLY', isLegacyUnverified: false,
    complianceWarning: overdue ? 'The time to complete the file is over, but the file is not closed yet. The Engagement Partner must look at the archive lock.' : null,
    localArchiveState: archive || state === 'ARCHIVED_READ_ONLY' ? 'FROZEN' : deadline ? 'SCHEDULED' : null,
    providerProtectionState: closing ? (copy ? localArchiveCopyStatus(copy) : null) ?? 'NOT_REQUESTED' : null,
  };
}

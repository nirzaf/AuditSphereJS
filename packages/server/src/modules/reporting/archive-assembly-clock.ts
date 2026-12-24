import { archiveDeadline, complianceArchiveDeadlineView } from '../governance/public.js';

type ReportBasis = { id: string; reportDigest: string };
type ApprovalBasis = { opinionRecordId: string; reportSha256: string; reportDate: Date | null; approvedAt: Date };
type Deadline = Parameters<typeof complianceArchiveDeadlineView>[0];

/** An advisory projection; neither a draft report nor a previous approval can start an enforcement timer. */
export function archiveAssemblyClock(input: {
  opinion: ReportBasis | null;
  approval: ApprovalBasis | null;
  deadline: Deadline;
  now: Date;
  frozen: boolean;
  lockedAt: Date | null;
  engagementState: string;
  openHolds: number;
  rules: { fileTargetDays: string; keepYears: string };
}) {
  const { opinion, approval, deadline, now, frozen, engagementState, openHolds } = input;
  const signed = opinion && approval?.opinionRecordId === opinion.id && approval.reportSha256 === opinion.reportDigest
    ? approval : null;
  const signedAt = signed?.approvedAt ?? null;
  const policyDueAt = signed ? archiveDeadline(signed) : null;
  if (!signedAt && !deadline && !frozen) return null;
  // The firm's own target, before the deadline of the requirements (docs/parity D-P80).
  const target = signed && !frozen ? archiveDeadline(signed, Number(input.rules.fileTargetDays)) : null;

  const deadlineView = complianceArchiveDeadlineView(deadline, { now, frozen, engagementState, openHolds });
  return {
    state: frozen ? 'FROZEN' as const : deadlineView.overdue ? 'OVERDUE' as const : deadline ? 'SCHEDULED' as const : 'NOT_SCHEDULED' as const,
    reportDate: signed?.reportDate?.toISOString().slice(0, 10) ?? null,
    reportSignedAt: signedAt?.toISOString() ?? null,
    dueAt: deadline?.dueAt.toISOString() ?? null,
    signaturePolicyDueAt: policyDueAt?.toISOString() ?? null,
    policyDueBeforeScheduled: !!policyDueAt && !!deadline && policyDueAt.getTime() < deadline.dueAt.getTime(),
    targetAt: target?.toISOString() ?? null, targetPassed: !!target && target <= now, keepYears: Number(input.rules.keepYears),
    // Job completion can follow a manual lock, or record a no-op. Only the linked lock dates the freeze.
    frozenAt: frozen ? input.lockedAt?.toISOString() ?? null : null,
    externalReadOnly: frozen ? 'BLOCKED_EXTERNAL' as const : deadline ? 'SCHEDULED' as const : 'NOT_OBSERVED' as const,
    daysRemaining: deadline ? Math.max(0, Math.ceil((deadline.dueAt.getTime() - now.getTime()) / 86_400_000)) : 0,
    ...deadlineView,
  };
}

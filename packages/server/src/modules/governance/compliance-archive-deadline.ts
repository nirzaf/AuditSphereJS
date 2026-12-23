import { ConflictException } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { AccountingDate, deadlineAfterCalendarDays } from '../../platform/clock.js';

/**
 * AC-34 / M4-08: final release schedules the deadline anchored to the signed report approval.
 * Expiry only *requests* a freeze: COMPLIANCE_COUNTDOWN and ARCHIVED_READ_ONLY stay the canonical
 * lifecycle states. Overdue is an explanatory read condition, never a new lifecycle state, and it
 * persists until a committed local freeze exists. A terminal FAILED schedule stays visible as
 * overdue and must be rearmed by an authorized Engagement Partner.
 */
export const COMPLIANCE_ARCHIVE_LOCK_EVENT = 'compliance.archive_lock_60d';
export const COMPLIANCE_ARCHIVE_LOCK_DAYS = 60;

/** R23-D02: once the final package is released, assembly is administrative. New audit work is refused. */
export function requireAuditWorkOpen(state: string) {
  if (state === 'COMPLIANCE_COUNTDOWN' || state === 'ARCHIVED_READ_ONLY')
    throw new ConflictException('AUDIT_WORK_CLOSED: The report was released; only administrative assembly or a linked addendum is allowed');
}

export type ReportClock = { reportDate: Date | null; approvedAt: Date };

/**
 * R23-D02: the file closes 60 days after the earlier of the report date and the signature date, both
 * read as Doha days. Approvals recorded before the report date existed keep their UTC signature clock.
 */
export function archiveDeadline({ reportDate, approvedAt }: ReportClock): Date {
  if (!reportDate) return deadlineAfterCalendarDays(AccountingDate.fromUtcInstant(approvedAt), COMPLIANCE_ARCHIVE_LOCK_DAYS);
  const report = AccountingDate.fromUtcInstant(reportDate), signed = AccountingDate.fromDohaInstant(approvedAt);
  return (report.isBefore(signed) ? report : signed).addDays(COMPLIANCE_ARCHIVE_LOCK_DAYS).startOfDohaDay();
}

// Missing scheduler rows cannot authorize locking. Only use the retained release
// evidence to explain the original deadline, never the time of this read.
export function retainedArchiveDueAt(evidence: unknown): Date | null {
  if (!evidence || typeof evidence !== 'object' || !('archiveDueAt' in evidence) ||
      typeof evidence.archiveDueAt !== 'string' || !('reportSignedAt' in evidence) ||
      typeof evidence.reportSignedAt !== 'string') return null;
  const signedAt = new Date(evidence.reportSignedAt);
  if (!Number.isFinite(signedAt.getTime()) || signedAt.toISOString() !== evidence.reportSignedAt) return null;
  const recorded = 'reportDate' in evidence ? z.iso.date().safeParse(evidence.reportDate) : null;
  if (recorded && !recorded.success) return null;
  const expected = archiveDeadline({ reportDate: recorded ? new Date(recorded.data) : null, approvedAt: signedAt });
  return expected.toISOString() === evidence.archiveDueAt ? expected : null;
}

const signatureClock = z.object({
  signatureApprovalId: z.uuid(), reportSignedAt: z.string(), archiveDueAt: z.string(),
  // Absent on clocks recorded before R23-D02.
  reportDate: z.iso.date().optional(),
});
const signedDeadline = signatureClock.extend({ finalReleaseTransitionId: z.uuid(), engagementId: z.uuid() });

function hasSignatureClock(value: object) {
  return 'signatureApprovalId' in value || 'reportSignedAt' in value || 'archiveDueAt' in value || 'reportDate' in value;
}

// Copy only the committed clock fields. A partial clock cannot become an unsigned retry.
export function archiveRetryClock(evidence: unknown, dueAt: Date) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return null;
  if (!hasSignatureClock(evidence)) return {};
  const clock = signatureClock.safeParse(evidence);
  return clock.success && retainedArchiveDueAt(clock.data)?.getTime() === dueAt.getTime() ? clock.data : null;
}

// Legacy and Partner-rearmed jobs may omit the signature clock. If supplied,
// the complete clock must agree with the scheduled instant before any deferral or freeze.
export function consistentArchiveSchedule(payload: unknown, engagementId: string, dueAt: Date) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if ('engagementId' in payload && payload.engagementId !== engagementId) return false;
  if (!hasSignatureClock(payload)) return true;
  const signed = signedDeadline.safeParse(payload);
  return signed.success && retainedArchiveDueAt(signed.data)?.getTime() === dueAt.getTime();
}

const enforcement = { eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT, classification: 'ENFORCEMENT' };

// Legacy deadline objects can predate release references. An explicit
// reference must match the same release used by archive readiness and retry.
const currentReleaseId = Prisma.sql`(
    SELECT t.id::text FROM "EngagementTransition" t
    WHERE t."engagementId" = d."engagementId" AND t.command = 'RELEASE_FINAL_PACKAGE'
      AND t."fromState" = 'DELIVERABLE_RELEASE' AND t."toState" = 'COMPLIANCE_COUNTDOWN'
    ORDER BY t."createdAt" DESC, t.id DESC LIMIT 1
  )`;
const currentRelease = Prisma.sql`jsonb_typeof(d.payload) = 'object' AND
  (NOT (d.payload ? 'finalReleaseTransitionId') OR d.payload->>'finalReleaseTransitionId' = ${currentReleaseId})`;

/** The Partner has authorized a specific signed report but the package may not
 * have been released yet. Resolve only that approval for already scoped rows. */
export async function pendingReleaseCutoffs(client: Prisma.TransactionClient, firmId: string,
  engagements: readonly { id: string; state: string }[]) {
  const ids = engagements.filter(e => e.state === 'DELIVERABLE_RELEASE').map(e => Prisma.sql`${e.id}::uuid`);
  if (!ids.length) return new Map<string, Date>();
  // An approval ID is unique, so each engagement has at most one matching row.
  const approvals = await client.$queryRaw<({ id: string } & ReportClock)[]>`
    SELECT e.id, a."approvedAt", a."reportDate"
      FROM "Engagement" e
      JOIN "EngagementTransition" t ON t."engagementId" = e.id AND t.version = e.version - 1
      JOIN "AuditReportSignatureApproval" a
        ON (a."firmId", a."clientId", a."engagementId") = (e."firmId", e."clientId", e.id)
       AND a.id::text = t.evidence->>'signatureApprovalId'
       AND a."opinionRecordId"::text = t.evidence->>'opinionRecordId'
       AND a."reportSha256" = t.evidence->>'reportDigest'
       AND a."signedReportSha256" = t.evidence->>'signedReportSha256'
     WHERE e."firmId" = ${firmId}::uuid AND e.id IN (${Prisma.join(ids)})
       AND e.state = 'DELIVERABLE_RELEASE' AND t.command = 'AUTHORIZE_FINAL_REPORT'
       AND t."fromState" = 'PARTNER_APPROVAL' AND t."toState" = e.state`;
  const cutoffs = new Map<string, Date>();
  for (const approval of approvals) {
    const due = archiveDeadline(approval), known = cutoffs.get(approval.id);
    if (!known || due < known) cutoffs.set(approval.id, due);
  }
  return cutoffs;
}

/** Batch both assembly stages for an already authorized engagement list. */
export async function archiveContentCutoffs(client: Prisma.TransactionClient, firmId: string,
  engagements: readonly { id: string; clientId: string; state: string }[]) {
  const cutoffs = await pendingReleaseCutoffs(client, firmId, engagements);
  const pairs = engagements.filter(e => e.state === 'COMPLIANCE_COUNTDOWN')
    .map(e => Prisma.sql`(${e.clientId}::uuid, ${e.id}::uuid)`);
  if (!pairs.length) return cutoffs;
  const rows = await client.$queryRaw<{ id: string; dueAt: Date }[]>`
    SELECT d."engagementId" AS id, min(d."dueAt") AS "dueAt"
    FROM scheduled_deadlines d
    WHERE d."firmId" = ${firmId}::uuid AND (d."clientId", d."engagementId") IN (${Prisma.join(pairs)})
      AND d."eventType" = ${enforcement.eventType} AND d.classification = ${enforcement.classification}
      AND ${currentRelease}
    GROUP BY d."engagementId"`;
  for (const row of rows) cutoffs.set(row.id, row.dueAt);
  return cutoffs;
}

export function projectedArchiveContentState(engagement: { state: string }, at: Date, dueAt: Date | undefined) {
  if (engagement.state === 'ARCHIVED_READ_ONLY') return 'ARCHIVED';
  if (engagement.state !== 'COMPLIANCE_COUNTDOWN' && engagement.state !== 'DELIVERABLE_RELEASE') return 'WRITABLE';
  if (!dueAt) return 'UNVERIFIED';
  return dueAt <= at ? 'OVERDUE' : 'WRITABLE';
}

/**
 * Call after authorization and, for writes, after locking the engagement and
 * resolving any existing receipt. A deferred or failed job cannot reopen editing.
 * The deadline restricts content only. It never proves that a freeze committed.
 */
export async function archiveContentState(client: Prisma.TransactionClient,
  scope: { firmId: string; clientId: string; engagementId: string }, at?: Date) {
  const { firmId, clientId, engagementId } = scope;
  const engagement = await client.engagement.findFirst({
    where: { id: engagementId, firmId, clientId }, select: { state: true },
  });
  if (!engagement) return 'UNVERIFIED';
  const cutoffs = await archiveContentCutoffs(client, firmId, [{ id: engagementId, clientId, state: engagement.state }]);
  return projectedArchiveContentState(engagement, at ?? new Date(), cutoffs.get(engagementId));
}

export type ComplianceDeadlineRecord = {
  releaseTransitionId: string | null;
  id: string;
  state: string;
  dueAt: Date;
  failedAt: Date | null;
  completedAt: Date | null;
};

/** Read the original enforcement cutoff and the latest attempt in one snapshot.
 * A release-specific workflow must never borrow evidence from another transition. */
export async function archiveEnforcementAttempt(client: Prisma.TransactionClient,
  scope: { firmId: string; clientId: string; engagementId: string }, releaseTransitionId?: string) {
  const release = releaseTransitionId === undefined
    ? currentRelease : Prisma.sql`d.payload->>'finalReleaseTransitionId' = ${releaseTransitionId}`;
  const [attempt] = await client.$queryRaw<ComplianceDeadlineRecord[]>`
    SELECT id, state, "failedAt", "completedAt", min("dueAt") OVER () AS "dueAt",
           ${currentReleaseId} AS "releaseTransitionId"
      FROM scheduled_deadlines d
     WHERE "firmId" = ${scope.firmId}::uuid AND "clientId" = ${scope.clientId}::uuid
       AND "engagementId" = ${scope.engagementId}::uuid
       AND "eventType" = ${enforcement.eventType} AND classification = ${enforcement.classification}
       AND ${release}
     ORDER BY "createdAt" DESC, id DESC
     LIMIT 1`;
  return attempt ?? null;
}

export type ComplianceArchiveDeadlineView = {
  overdue: boolean;
  daysOverdue: number;
  deadlineId: string | null;
  deadlineState: string | null;
  deadlineFailedAt: string | null;
  deadlineCompletedAt: string | null;
  rearmable: boolean;
  holdDeferred: boolean;
  escalation: string | null;
};

const DAY_MS = 86_400_000;

export function complianceArchiveDeadlineView(
  deadline: ComplianceDeadlineRecord | null,
  options: {
    now: Date;
    frozen: boolean;
    engagementState: string;
    openHolds: number;
    fallbackDueAt?: Date | null;
  },
): ComplianceArchiveDeadlineView {
  const dueAt = deadline?.dueAt ?? options.fallbackDueAt ?? null;
  const overdue = !options.frozen && dueAt !== null && options.now.getTime() >= dueAt.getTime();
  const daysOverdue = overdue && dueAt ? Math.max(0, Math.ceil((options.now.getTime() - dueAt.getTime()) / DAY_MS)) : 0;
  const holdDeferred = overdue && options.openHolds > 0;
  const failed = !options.frozen && deadline?.state === 'FAILED';
  const rearmable = failed && options.engagementState === 'COMPLIANCE_COUNTDOWN' && !!deadline.releaseTransitionId;
  const completedUnfrozen = !options.frozen && options.engagementState === 'COMPLIANCE_COUNTDOWN' && deadline?.state === 'COMPLETED';
  const escalation = completedUnfrozen
    ? 'The archive job completed without a committed freeze. Ask the Records owner to verify the final package release and lock history.'
    : failed
    ? !deadline.releaseTransitionId
      ? 'The automatic freeze failed. The final package release transition is missing. Refer this to the Records owner before retrying.'
      : 'The 60-day compliance archive deadline is overdue and its automatic freeze FAILED. An authorized Engagement Partner must rearm the deadline.'
    : overdue
      ? holdDeferred
        ? 'The 60-day compliance archive deadline is overdue; the automatic freeze is deferred by an active engagement hold.'
        : 'The 60-day compliance archive deadline is overdue and no committed local freeze exists yet.'
      : null;
  return {
    overdue,
    daysOverdue,
    deadlineId: deadline?.id ?? null,
    deadlineState: deadline?.state ?? null,
    deadlineFailedAt: deadline?.failedAt?.toISOString() ?? null,
    deadlineCompletedAt: deadline?.completedAt?.toISOString() ?? null,
    rearmable,
    holdDeferred,
    escalation,
  };
}

import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { nativeBankCompletionEvidence } from './completion-bank-evidence.js';
import { criticalConfirmation, criticalityRationale, latestConfirmationEvidence, outstandingConfirmation } from './completion-confirmations-evidence.js';
import { nativeDifferenceCompletionEvidence } from './completion-difference-evidence.js';
import { unresolvedReviewNotes } from './review-note-evidence.js';

export type FieldworkCompletionConfirmationItem = {
  caseId: string;
  type: string;
  respondent: string;
  bookedAmount: string;
  currency: string;
  status: string;
  monitoring: string;
  daysSinceDispatch: number | null;
  critical: boolean;
  criticalityRationale: string | null;
};

export type FieldworkCompletionSnapshot = {
  applicableProcedures: number;
  proceduresNeedingReview: number;
  itemTestsNeedingReview: number;
  selectionsNeedingReview: number;
  unresolvedReviewThreads: number;
  confirmationListTruncated: boolean;
  openConfirmations: number;
  outstandingConfirmationIds: string[];
  bankReconciliationsNeedingApproval: number;
  unevaluatedDifferences: number;
  confirmations: FieldworkCompletionConfirmationItem[];
  representations: {
    id: string;
    code: string;
    title: string;
    narrative: string;
    obtained: boolean;
    obtainedAt: string | null;
    signatoryName: string | null;
  }[];
  signedLetters: {
    id: string;
    deliverableId: string;
    version: number;
    managementSignatory: string;
    contentSha256: string;
    uploadedAt: string;
    verified: boolean;
    current: boolean;
  }[];
  sharedLetters: {
    title: string;
    openComments: { id: string; body: string }[];
  }[];
  managementLetterDeliverables: {
    id: string;
    title: string;
    version: number;
    contentSha256: string;
    createdAt: string;
  }[];
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Computes a read-only transactional snapshot of fieldwork progress, review threads,
 * confirmations, bank reconciliations, audit differences, management letters, and LOR scans
 * so Manager review and Completion workspace reads respect module boundaries cleanly.
 */
export async function fieldworkCompletionSnapshot(
  tx: Prisma.TransactionClient,
  scope: Scope,
): Promise<FieldworkCompletionSnapshot> {
  const { firmId, clientId, engagementId } = scope;
  const latestAdoption = await tx.auditWorkprogramAdoption.findFirst({
    where: scope,
    orderBy: [{ version: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });

  let applicableProcedures = 0;
  let proceduresNeedingReview = 0;
  if (latestAdoption) {
    const procStates = await tx.$queryRaw<{ applicability: string | null; status: string | null }[]>`
      SELECT
        COALESCE(e.applicability, 'APPLICABLE') AS applicability,
        COALESCE(e.status, 'OPEN') AS status
      FROM "AuditWorkprogramProcedure" p
      LEFT JOIN LATERAL (
        SELECT ev.applicability, ev.status
        FROM "AuditWorkprogramProcedureEvent" ev
        WHERE ev."procedureId" = p.id
        ORDER BY ev.revision DESC
        LIMIT 1
      ) e ON true
      WHERE p."adoptionId" = ${latestAdoption.id}::uuid`;
    for (const row of procStates) {
      if (row.applicability === 'NOT_APPLICABLE') continue;
      applicableProcedures += 1;
      if (row.status !== 'REVIEWED' && row.status !== 'APPROVED') {
        proceduresNeedingReview += 1;
      }
    }
  }

  const [itemTestsNeedingReview, selectionCounts, unresolvedThreads, bankEv, diffEv] = await Promise.all([
    tx.nativeManualProcedureResult.count({ where: { ...scope, review: { is: null } } }),
    tx.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM "NativeTbScheduleEvent" s
      WHERE (s."firmId", s."clientId", s."engagementId", s.action) =
            (${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid, 'CREATE')
        AND NOT EXISTS (
          SELECT 1 FROM "NativeTbSelectionReview" r
          WHERE (r."firmId", r."clientId", r."engagementId", r."selectionId") =
                (s."firmId", s."clientId", s."engagementId", s."selectionId")
        )`,
    unresolvedReviewNotes(tx, scope),
    nativeBankCompletionEvidence(tx, scope),
    nativeDifferenceCompletionEvidence(tx, scope, false),
  ]);

  const selectionsNeedingReview = selectionCounts[0]?.count ?? 0;
  const bankReconciliationsNeedingApproval =
    bankEv.state === 'NATIVE_RECONCILIATIONS' ? bankEv.pending + bankEv.stale : 0;
  const unevaluatedDifferences = diffEv.state === 'CURRENT_REVIEW_REQUIRED' ? 1 : 0;

  const confirmationRows = await tx.$queryRaw<{
    caseId: string;
    areaCode: string;
    respondent: string;
    bookedAmount: string;
    currency: string;
    status: string;
    critical: boolean;
    outstanding: boolean;
    openCount: number;
    truncated: boolean;
    rationale: string | null;
    createdAt: Date;
  }[]>`
    SELECT cases.*, (count(*) FILTER (WHERE outstanding) OVER ())::int AS "openCount",
           count(*) OVER () > 2000 AS truncated
    FROM (
      SELECT c.id AS "caseId", c.ordinal, c."areaCode", c.respondent, c."bookedAmount"::text AS "bookedAmount",
        c.currency, COALESCE(a.snapshot->>'status', 'DRAFT') AS status,
        ${criticalConfirmation} AS critical,
        ${outstandingConfirmation} AS outstanding,
        ${criticalityRationale} AS rationale, c."createdAt"
      FROM "NativeManualConfirmationCase" c
      ${latestConfirmationEvidence}
      WHERE (c."firmId", c."clientId", c."engagementId") =
            (${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid)
    ) cases
    ORDER BY ordinal ASC, "caseId" ASC
    LIMIT 2000`;
  // Window counts cover the full scope before the dashboard limit. Notices still require every case ID.
  const confirmationListTruncated = confirmationRows[0]?.truncated ?? false;

  const nowMs = Date.now();
  const outstandingConfirmationIds: string[] = [];
  const confirmations: FieldworkCompletionConfirmationItem[] = confirmationRows.map((row) => {
    const isResolved = !row.outstanding;
    if (!isResolved) outstandingConfirmationIds.push(row.caseId);
    const days = Math.max(0, Math.floor((nowMs - row.createdAt.getTime()) / 86_400_000));
    return {
      caseId: row.caseId,
      type: row.areaCode,
      respondent: row.respondent,
      bookedAmount: row.bookedAmount,
      currency: row.currency,
      status: row.status,
      monitoring: isResolved ? 'CLEARED' : 'AWAITING_RESPONSE',
      // Manual critical cases have no authoritative provider dispatch timestamp.
      daysSinceDispatch: row.critical || row.status === 'DRAFT' ? null : days,
      critical: row.critical,
      criticalityRationale: row.rationale,
    };
  });

  const repDrafts = await tx.nativeRepresentationDraft.findMany({
    where: scope,
    orderBy: [{ version: 'desc' }, { id: 'desc' }],
    take: 50,
    select: { id: true, version: true, sourceModel: true, createdAt: true },
  });
  const repDisclosures = repDrafts.length
    ? await tx.nativeRepresentationDisclosure.findMany({
        where: { ...scope, draftId: { in: repDrafts.map((d) => d.id) } },
        select: { id: true, draftId: true },
      })
    : [];
  const disclosureByDraft = new Map(repDisclosures.map((d) => [d.draftId, d.id]));
  const repAcks = repDisclosures.length
    ? await tx.nativeRepresentationAcknowledgement.findMany({
        where: { ...scope, reviewId: { in: repDisclosures.map((d) => d.id) } },
        select: { reviewId: true, createdAt: true },
      })
    : [];
  const ackByReview = new Map(repAcks.map((a) => [a.reviewId, a.createdAt]));

  const scans = await tx.nativeRepresentationScan.findMany({
    where: scope,
    orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
    take: 100,
    select: {
      id: true,
      deliverableId: true,
      signatory: true,
      scanSha256: true,
      uploadedAt: true,
      acknowledgementId: true,
    },
  });
  const scanVerifications = scans.length
    ? await tx.nativeRepresentationScanVerification.findMany({
        where: { ...scope, scanId: { in: scans.map((s) => s.id) } },
        select: { scanId: true, reviewed: true },
      })
    : [];
  const verifiedScanIds = new Set(scanVerifications.filter((v) => v.reviewed).map((v) => v.scanId));
  const returnedScans = new Map((scans.length
    ? await tx.nativeRepresentationScanReturn.findMany({ where: { ...scope, scanId: { in: scans.map((s) => s.id) } }, select: { scanId: true, reason: true } })
    : []).map((row) => [row.scanId, row.reason]));

  const latestDraftId = repDrafts[0]?.id ?? null;
  const signedLetters = scans.map((s, idx) => ({
    id: s.id,
    deliverableId: s.deliverableId,
    version: scans.length - idx,
    managementSignatory: s.signatory,
    contentSha256: s.scanSha256,
    uploadedAt: s.uploadedAt.toISOString(),
    verified: verifiedScanIds.has(s.id),
    returnReason: returnedScans.get(s.id) ?? null,
    current: latestDraftId !== null ? s.deliverableId === latestDraftId : idx === 0,
  }));

  const latestVerifiedScan = signedLetters.find((s) => s.verified) ?? signedLetters[0] ?? null;
  const representations = repDrafts.map((d) => {
    const model = asRecord(d.sourceModel);
    const reviewId = disclosureByDraft.get(d.id);
    const ackAt = reviewId ? ackByReview.get(reviewId) ?? null : null;
    const obtained = Boolean(ackAt || verifiedScanIds.size > 0);
    return {
      id: d.id,
      code: `LOR-V${d.version}`,
      title: typeof model['title'] === 'string' ? model['title'] : `Letter of Representation v${d.version}`,
      narrative:
        typeof model['summary'] === 'string'
          ? model['summary']
          : 'Management written representations covering financial statements and completeness.',
      obtained,
      obtainedAt: ackAt?.toISOString() ?? (obtained ? d.createdAt.toISOString() : null),
      signatoryName: latestVerifiedScan?.managementSignatory ?? null,
    };
  });

  const mgmtDrafts = await tx.nativeManagementLetterDraft.findMany({
    where: scope,
    orderBy: [{ version: 'desc' }, { id: 'desc' }],
    take: 50,
    select: { id: true, version: true, sha256: true, fileName: true, createdAt: true },
  });
  const sharedLetters: { title: string; openComments: { id: string; body: string }[] }[] = [];
  if (mgmtDrafts.length > 0) {
    const disclosures = await tx.nativeManagementLetterDisclosure.findMany({
      where: { ...scope, draftId: { in: mgmtDrafts.map((d) => d.id) }, action: 'SHARE' },
      select: {
        id: true,
        draftId: true,
        comments: {
          where: { resolutions: { none: {} } },
          select: { id: true, body: true },
          take: 500,
        },
      },
    });
    const draftMap = new Map(mgmtDrafts.map((d) => [d.id, d]));
    for (const disc of disclosures) {
      const draft = draftMap.get(disc.draftId);
      if (!draft) continue;
      sharedLetters.push({
        title: `Management Letter v${draft.version}`,
        openComments: disc.comments.map((c) => ({ id: c.id, body: c.body })),
      });
    }
  }

  return {
    applicableProcedures,
    proceduresNeedingReview,
    itemTestsNeedingReview,
    selectionsNeedingReview,
    unresolvedReviewThreads: unresolvedThreads.length,
    confirmationListTruncated,
    openConfirmations: confirmationRows[0]?.openCount ?? 0,
    outstandingConfirmationIds,
    bankReconciliationsNeedingApproval,
    unevaluatedDifferences,
    confirmations,
    representations,
    signedLetters,
    sharedLetters,
    managementLetterDeliverables: mgmtDrafts.map((d) => ({
      id: d.id,
      title: d.fileName || `Management Letter v${d.version}`,
      version: d.version,
      contentSha256: d.sha256,
      createdAt: d.createdAt.toISOString(),
    })),
  };
}

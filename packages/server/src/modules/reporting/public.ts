import { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

/** A committed release stays frozen even if later evidence no longer matches its opinion. */
export async function hasIssuedAuditRelease(tx: Prisma.TransactionClient, scope: Scope) {
  return !!await tx.auditDeliverableRelease.findFirst({ where: scope, select: { id: true } });
}

type Header = { packageId: string; clientId: string; engagementId: string; clientLegalName: string;
  periodBasis: string; taxonomyVersion: string; mappingVersion: string; currency: string; calculationHash: string;
  periodId: string; periodStart: string; periodEnd: string; framework: string | null };

export async function componentPackages(tx: Prisma.TransactionClient, scope: { firmId: string; groupId: string;
  period: { startDate: Date; endDate: Date } }, page: number, options: { packageId?: string; excludePackageId?: string | null; engagementIds?: string[] } = {}) {
  const { packageId, excludePackageId, engagementIds } = options;
  const filter = Prisma.sql`FROM validated_component_packages p WHERE p."firmId" = ${scope.firmId}::uuid
    ${packageId ? Prisma.sql`AND p."packageId" = ${packageId}::uuid` : Prisma.empty}
    ${excludePackageId ? Prisma.sql`AND p."packageId" <> ${excludePackageId}::uuid` : Prisma.empty}
    ${engagementIds ? Prisma.sql`AND p."engagementId" = ANY(${engagementIds}::uuid[])` : Prisma.empty}
    AND EXISTS (SELECT FROM "ConsolidationMember" m WHERE m."firmId" = p."firmId"
      AND m."groupId" = ${scope.groupId}::uuid AND m."clientId" = p."clientId"
      AND m."effectiveFrom" <= ${scope.period.endDate}
      AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= ${scope.period.startDate}))`;
  const [row] = await tx.$queryRaw<{ totalCount: number; items: Header[] }[]>`
    WITH eligible AS (SELECT p.* ${filter})
    SELECT count(*)::int AS "totalCount", ARRAY(SELECT to_jsonb(e) - 'firmId' - 'createdAt' FROM eligible e
      ORDER BY "createdAt" DESC, "packageId" DESC LIMIT 100 OFFSET ${(page - 1) * 100})::jsonb[] AS items FROM eligible`;
  if (!row) throw new Error('Package page unavailable');
  return { ...row, page, pageSize: 100 };
}
export { comparativeOptions } from './package-comparative.js';
export { externalDraftPackagePins, visibleExternalPackageApprovalBlocker } from './external-package-pins.js';
export { auditFinalReleaseEvidence, auditReportAuthorizationEvidence } from './audit-release.js';
export { reportEvidenceBlockers } from './report-evidence.js';
export { auditManagerReviewEvidence, auditWorkprogramSubmissionEvidence, prepareWorkprogramSubmission, submitAuditWorkprogram } from './audit-completion.js';
export { freezeReviewedArchivesForEngagement, offboardingArchivePage, nativeWorkflowPostReleaseSummary, hasCommittedAuditFreeze, requireCommittedAuditFreeze } from './records-archive.js';
export { eqrSigningEvidence } from './eqr-applicability.js';
export { confirmationOpinionBlocker } from './confirmation-opinion.js';
export { componentReviewDecision } from './final-statement-export.js';
export { reviewedPackageLines } from './component-balances.js';
export { reviewScope as packageReviewScope } from './package-review-queue.js';

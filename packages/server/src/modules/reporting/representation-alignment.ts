import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import type { db } from '../../platform/db.js';
import { nativeDifferenceCompletionEvidence } from '../fieldwork/public.js';
import { opinionsSinceReturn } from './partner-return.js';

type ReleaseClient = typeof db | Prisma.TransactionClient;

/**
 * The Partner-verified signed scan of the engagement's current representation letter (source
 * AuditDeliverableService.Bundle: the scan must be of the latest representation letter deliverable and carry its
 * exact content hash). A newer letter version replaces the old one, so an earlier verified scan no longer counts.
 */
export type RepresentationAlignmentResult =
  | { ok: true; verificationId: string; scanId: string; scanSha256: string; letterId: string; artifactDate: string }
  | { ok: false; code: 'SIGNED_LOR_MISSING' | 'REPRESENTATION_DIFFERENCES_CHANGED' | 'REPRESENTATION_DATE_INVALID' | 'REPRESENTATION_PERIOD_MISMATCH'; message: string };

const utcIsoDate = (date: Date) => date.toISOString().slice(0, 10);

export async function validateRepresentationAlignment(
  client: ReleaseClient,
  scope: Scope,
  options?: { reportDate?: Date | null },
): Promise<RepresentationAlignmentResult> {
  const [verification, letter, engagement] = await Promise.all([
    client.nativeRepresentationScanVerification.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId, reviewed: true },
      orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, scanId: true, scanSha256: true, letterSha256: true },
    }),
    client.nativeRepresentationDraft.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: [{ version: 'desc' }, { id: 'desc' }],
      select: { id: true, artifactSha256: true, artifactDate: true, sourceModel: true },
    }),
    client.engagement.findUnique({
      where: { id: scope.engagementId },
      select: { periodStart: true, periodEnd: true },
    }),
  ]);
  const scan = verification ? await client.nativeRepresentationScan.findUnique({
    where: { id: verification.scanId },
    select: { id: true, firmId: true, clientId: true, engagementId: true, deliverableId: true, scanSha256: true, letterSha256: true },
  }) : null;
  const current = Boolean(verification && scan && letter &&
    scan.firmId === scope.firmId && scan.clientId === scope.clientId && scan.engagementId === scope.engagementId &&
    scan.scanSha256 === verification.scanSha256 && scan.letterSha256 === verification.letterSha256 &&
    scan.deliverableId === letter.id && scan.letterSha256 === letter.artifactSha256);
  if (!current || !verification || !scan || !letter) {
    return {
      ok: false,
      code: 'SIGNED_LOR_MISSING',
      message: 'A current engagement-matched verified signed representation is required',
    };
  }
  const sourceModel = letter.sourceModel && typeof letter.sourceModel === 'object' && !Array.isArray(letter.sourceModel)
    ? letter.sourceModel as Record<string, unknown>
    : null;
  if (sourceModel && engagement) {
    const modelStart = typeof sourceModel['periodStart'] === 'string' ? sourceModel['periodStart'] : null;
    const modelEnd = typeof sourceModel['periodEnd'] === 'string' ? sourceModel['periodEnd'] : null;
    if ((modelStart && engagement.periodStart && modelStart !== utcIsoDate(engagement.periodStart)) ||
        (modelEnd && engagement.periodEnd && modelEnd !== utcIsoDate(engagement.periodEnd))) {
      return {
        ok: false,
        code: 'REPRESENTATION_PERIOD_MISMATCH',
        message: 'Management representation letter period does not match the engagement reporting period',
      };
    }
  }
  // Management signs for the uncorrected misstatements the letter lists. A later one needs a new letter.
  if (sourceModel && Object.hasOwn(sourceModel, 'uncorrectedCount')) {
    const evidence = await nativeDifferenceCompletionEvidence(client, scope);
    const listed = typeof sourceModel['differencePopulationHash'] === 'string' ? sourceModel['differencePopulationHash'] : null;
    if (evidence.state === 'CURRENT_REVIEW' ? evidence.review.populationHash !== listed : evidence.state === 'NO_NATIVE_DIFFERENCES' && listed !== null) {
      return {
        ok: false,
        code: 'REPRESENTATION_DIFFERENCES_CHANGED',
        message: 'The uncorrected misstatements changed after management signed. Prepare a new representation letter',
      };
    }
  }
  const signed = options?.reportDate ? null : await client.auditReportSignatureApproval.findFirst({
    where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId, opinionRecord: await opinionsSinceReturn(client, scope) },
    orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
    select: { reportDate: true, approvedAt: true },
  });
  const reportDate = options?.reportDate ?? signed?.reportDate ?? signed?.approvedAt ?? null;
  if (reportDate && utcIsoDate(letter.artifactDate) > utcIsoDate(reportDate)) {
    return {
      ok: false,
      code: 'REPRESENTATION_DATE_INVALID',
      message: `Management representation letter date (${utcIsoDate(letter.artifactDate)}) cannot be later than the auditor report date (${utcIsoDate(reportDate)})`,
    };
  }
  return {
    ok: true,
    verificationId: verification.id,
    scanId: scan.id,
    scanSha256: scan.scanSha256,
    letterId: letter.id,
    artifactDate: utcIsoDate(letter.artifactDate),
  };
}

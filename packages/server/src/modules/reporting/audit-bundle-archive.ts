import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { buildDeterministicZip } from '../../platform/zip-writer.js';

// Downloads and completion checksums must use the same release-bound PDF and opinion.
export const auditBundleSelection = {
  id: true, firmId: true, clientId: true, engagementId: true,
  signatureApprovalId: true, representationScanVerificationId: true, finalInvoiceId: true, balanceInvoiceId: true,
  bundleManifestJson: true, bundleManifestSha256: true, portalUploadsFrozenAt: true,
  issuedByUserId: true, issuedAt: true,
  documents: { orderBy: { ordinal: 'asc' }, select: { fileName: true, content: true } },
  signatureApproval: {
    select: {
      signedReportBytes: true, signedReportSha256: true, reportSha256: true,
      opinionRecord: { select: { opinionType: true } },
    },
  },
} satisfies Prisma.AuditDeliverableReleaseSelect;

export type AuditBundleSource = Prisma.AuditDeliverableReleaseGetPayload<{ select: typeof auditBundleSelection }>;

const jsonBytes = (value: unknown): Buffer => Buffer.from(JSON.stringify(value, null, 2), 'utf8');

/**
 * The five parts of the final bundle, as the files that were stored with the release (docs/parity D-P104).
 * A release from before those files existed keeps its first form, so that its checksum stays the same:
 *  1. Signed Auditor's Report PDF (`01-auditors-report-and-statements.pdf`)
 *  2. Management Letter & correspondence disclosure summary (`02-management-letter.json`)
 *  3. Verified Letter of Representation summary (`03-representation-letter.json`)
 *  4. Management correspondence audit trail (`04-correspondence-audit-trail.json`)
 *  5. Final balance fee note reference (`05-final-balance-fee-note.json`)
 */
export function buildAuditBundleZip(source: AuditBundleSource): {
  bytes: Buffer;
  sha256: string;
  fileName: string;
} {
  const manifest =
    source.bundleManifestJson && typeof source.bundleManifestJson === 'object' && !Array.isArray(source.bundleManifestJson)
      ? (source.bundleManifestJson as Record<string, unknown>)
      : {};

  const bytes = buildDeterministicZip(source.documents.length ? source.documents.map(file => ({ name: file.fileName, bytes: Buffer.from(file.content) })) : [
    {
      name: '01-auditors-report-and-statements.pdf',
      bytes: source.signatureApproval.signedReportBytes,
    },
    {
      name: '02-management-letter.json',
      bytes: jsonBytes({
        bundleId: source.id,
        engagementId: source.engagementId,
        bundleManifestSha256: source.bundleManifestSha256,
        part: 'MANAGEMENT_LETTER',
        opinionType: source.signatureApproval.opinionRecord.opinionType ?? manifest['opinionType'] ?? null,
        managementLetterRefs: manifest['managementLetterRefs'] ?? manifest['part2ManagementLetter'] ?? [],
      }),
    },
    {
      name: '03-representation-letter.json',
      bytes: jsonBytes({
        bundleId: source.id,
        engagementId: source.engagementId,
        representationScanVerificationId: source.representationScanVerificationId,
        reportSha256: source.signatureApproval.reportSha256,
        signedReportSha256: source.signatureApproval.signedReportSha256,
        signatureApprovalId: source.signatureApprovalId,
      }),
    },
    {
      name: '04-correspondence-audit-trail.json',
      bytes: jsonBytes({
        bundleId: source.id,
        engagementId: source.engagementId,
        portalUploadsFrozenAt: source.portalUploadsFrozenAt.toISOString(),
        issuedByUserId: source.issuedByUserId,
        issuedAt: source.issuedAt.toISOString(),
        bundleManifestSha256: source.bundleManifestSha256,
        manifest,
      }),
    },
    {
      name: '05-final-balance-fee-note.json',
      bytes: jsonBytes({
        bundleId: source.id,
        engagementId: source.engagementId,
        finalInvoiceId: source.finalInvoiceId ?? source.balanceInvoiceId,
        milestone: 'FINAL_50',
        ...(manifest['feeNoteKind'] === 'BALANCE_INVOICE' && { invoiceNumber: manifest['finalInvoiceNumber'] }),
        ...(manifest['balanceInvoiceClause'] ? { invoicedUnderClause: manifest['balanceInvoiceClause'] } : {}),
      }),
    },
  ]);

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    bytes,
    sha256,
    fileName: `audit-final-bundle-${source.id}.zip`,
  };
}

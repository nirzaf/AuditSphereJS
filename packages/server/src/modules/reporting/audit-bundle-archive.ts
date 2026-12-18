import { createHash } from 'node:crypto';
import { buildDeterministicZip } from '../../platform/zip-writer.js';

export type AuditBundleSource = {
  id: string;
  firmId: string;
  clientId: string;
  engagementId: string;
  signatureApprovalId: string;
  representationScanVerificationId: string;
  finalInvoiceId: string;
  bundleManifestJson: unknown;
  bundleManifestSha256: string;
  portalUploadsFrozenAt: Date;
  issuedByUserId: string;
  issuedAt: Date;
  signedReportBytes: Uint8Array;
  signedReportSha256: string;
  reportSha256: string;
  opinionType?: string;
};

const jsonBytes = (value: unknown): Buffer => Buffer.from(JSON.stringify(value, null, 2), 'utf8');

/**
 * Deterministically assembles the canonical five-part final audit deliverable bundle ZIP:
 *  1. Signed Auditor's Report & financial statement reference (`01-auditors-report-and-statements.bin`)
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

  const bytes = buildDeterministicZip([
    {
      name: '01-auditors-report-and-statements.bin',
      bytes: source.signedReportBytes,
    },
    {
      name: '02-management-letter.json',
      bytes: jsonBytes({
        bundleId: source.id,
        engagementId: source.engagementId,
        bundleManifestSha256: source.bundleManifestSha256,
        part: 'MANAGEMENT_LETTER',
        opinionType: source.opinionType ?? manifest['opinionType'] ?? null,
        managementLetterRefs: manifest['managementLetterRefs'] ?? manifest['part2ManagementLetter'] ?? [],
      }),
    },
    {
      name: '03-representation-letter.json',
      bytes: jsonBytes({
        bundleId: source.id,
        engagementId: source.engagementId,
        representationScanVerificationId: source.representationScanVerificationId,
        reportSha256: source.reportSha256,
        signedReportSha256: source.signedReportSha256,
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
        finalInvoiceId: source.finalInvoiceId,
        milestone: 'FINAL_50',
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

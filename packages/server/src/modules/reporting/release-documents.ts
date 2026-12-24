import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { feeNoteSections, firmDocument, type FinalFeeNote } from '../commercial/public.js';
import { checkedRepresentation, confirmationResults, sharedManagementLetter } from '../fieldwork/public.js';
import { clientRequestHistory } from '../practice/public.js';

const FILE_NAMES = ['1-auditors-report.pdf', '1-financial-statements.pdf', '2-management-letter.docx', '3-representation-letter.pdf', '4-correspondence.docx', '5-fee-note.docx'] as const;
type FileName = (typeof FILE_NAMES)[number];
type Tx = Prisma.TransactionClient;
type Release = { id: string; issuedAt: Date; signatureApprovalId: string; representationScanVerificationId: string };

/** The statements that management approved last, as the PDF they read. */
async function approvedStatements(tx: Tx, scope: Scope) {
  const decision = await tx.packageDecision.findFirst({ where: { stage: 'MANAGEMENT_APPROVAL', decision: 'APPROVED', compositionId: { not: null }, package: { build: scope } },
    orderBy: [{ package: { createdAt: 'desc' } }, { sequence: 'desc' }],
    select: { composition: { select: { pin: { select: { artifacts: { where: { format: 'pdf' }, take: 1, select: { render: { select: { bytes: true } } } } } } } } } });
  const bytes = decision?.composition?.pin.artifacts[0]?.render.bytes;
  return bytes ? Buffer.from(bytes) : null;
}

const day = (iso: string) => iso.slice(0, 10);
const dash = (text: string) => text.trim() || '-';

/**
 * The five parts of the deliverables bundle as files that the client can read (CURRENT 4.4.2, docs/parity D-P104). They are written once, with
 * the release, so that a later download gives the same files.
 */
export async function storeReleaseDocuments(tx: Tx, scope: Scope, release: Release, feeNote: FinalFeeNote) {
  const { firmId, engagementId } = scope;
  const { signedReportBytes } = await tx.auditReportSignatureApproval.findUniqueOrThrow({ where: { id: release.signatureApprovalId }, select: { signedReportBytes: true } });
  const engagement = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { periodEnd: true, client: { select: { name: true, legalName: true } } } });
  const client = engagement.client.legalName?.trim() || engagement.client.name, year = engagement.periodEnd ? `Period ended ${day(engagement.periodEnd.toISOString())}` : engagementId;
  const letter = await sharedManagementLetter(tx, scope), confirmations = await confirmationResults(tx, scope), requests = await clientRequestHistory(tx, scope);
  const write = (title: string, reference: string, sections: Parameters<typeof firmDocument>[2]['sections']) =>
    firmDocument(tx, firmId, { title, reference, date: release.issuedAt, addressedTo: `Those charged with governance, ${client}`, sections });
  const fee = await feeNoteSections(tx, firmId, feeNote);
  const files: Record<FileName, Buffer | null> = {
    '1-auditors-report.pdf': Buffer.from(signedReportBytes),
    '1-financial-statements.pdf': await approvedStatements(tx, scope),
    '2-management-letter.docx': await write('Management letter', year, letter
      ? [{ heading: 'Purpose', paragraphs: ['During our audit we noted the points below. Our audit was not designed to find every weakness in internal control.'] },
        ...letter.findings.map((finding, index) => ({ heading: `${index + 1}. ${finding.findingType}`, paragraphs: [`Impact: ${finding.impact}`, `Recommendation: ${finding.recommendation}`,
          `Response of management: ${finding.managementResponse ?? 'No response was given before this letter was issued.'}`] }))]
      : [{ heading: 'No points to report', paragraphs: ['We have no points about internal control to report in writing for this audit. Our audit was not designed to find every weakness in internal control.'] }]),
    '3-representation-letter.pdf': await checkedRepresentation(tx, scope, release.representationScanVerificationId),
    '4-correspondence.docx': await write('Correspondence during the audit', year, [
      { heading: 'Requests to you', paragraphs: requests.length ? [] : ['No requests were sent through the client portal.'],
        table: requests.length ? { header: ['Sent', 'Request', 'Messages', 'Result'], rightAligned: [2], rows: requests.map(row => [day(row.sentAt), row.objective, String(row.messages), row.result]) } : null },
      { heading: 'Confirmations from third parties', paragraphs: confirmations.length ? [] : ['No confirmations were asked for.'],
        table: confirmations.length ? { header: ['Date', 'Respondent', 'Amount in the books', 'Result'], rightAligned: [2],
          rows: confirmations.map(row => [row.date, dash(row.respondent), `${row.amount} ${row.currency}`, row.open ? 'Open' : 'Resolved']) } : null }]),
    '5-fee-note.docx': await write('Final fee note', fee.reference, fee.sections),
  };
  const stored = FILE_NAMES.flatMap(fileName => { const content = files[fileName]; return content ? [{ fileName, content, sha256: createHash('sha256').update(content).digest('hex') }] : []; });
  await tx.auditReleaseDocument.createMany({ data: stored.map((file, index) => ({ ...file, content: new Uint8Array(file.content), ordinal: index + 1, releaseId: release.id,
    firmId, clientId: scope.clientId, engagementId })) });
  return stored.map(({ fileName, sha256 }) => ({ fileName, sha256 }));
}

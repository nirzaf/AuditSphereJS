import { completionFailure } from '../../platform/observability/completion.js';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { z } from 'zod';
import type { AuditOpinionRecord, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { AccountingDate } from '../../platform/clock.js';
import { currentCorrelationId } from '../../platform/observability/correlation.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import { unresolvedReviewNotes } from '../fieldwork/public.js';
import { confirmationOpinionBlocker } from './confirmation-opinion.js';
import { opinionsSinceReturn } from './partner-return.js';
import { partnerAssignmentAt, planningBasis, requireCurrentCompletionPlan, serviceIndependenceBlockers } from '../governance/public.js';
import { finalFeeNote } from '../commercial/public.js';
import { eqrSigningEvidence } from './eqr-applicability.js';
import { reportCertificateEvidence, reportSigningSourceFromEnv, resolveReportSigning, verifyReportSignature } from '../../platform/report-signing.js';
import { signPdf } from '../../platform/pdf-signature-field.js';
import { ReportSignatureError, checkReportSignature, issuedBy, type ReportSignatureEvidence } from '../../platform/report-signature-check.js';
import { SignedPdfChangeError, requireOnlySignatureAdded } from '../../platform/signed-pdf-changes.js';
import { settingsAt } from '../../platform/firm-settings.js';
import { UiError } from '../../platform/ui-errors.js';
import { ReportTextError, layoutAuditReport, renderAuditReportPdf, type AuditReportPdfInput, type ReportSignatureBlock } from './audit-report-pdf.js';
import { acceptedAuthorities, currentSigner, reportSigningMethod } from './report-signers.js';
import { createRoutedNotification, type AuthorizedContact } from '../../platform/notifications.js';

type ReleaseClient = typeof db | Prisma.TransactionClient;

/**
 * The Partner-verified signed scan of the engagement's current representation letter (source
 * AuditDeliverableService.Bundle: the scan must be of the latest representation letter deliverable and carry its
 * exact content hash). A newer letter version replaces the old one, so an earlier verified scan no longer counts.
 */
export type RepresentationAlignmentResult =
  | { ok: true; verificationId: string; scanId: string; scanSha256: string; letterId: string; artifactDate: string }
  | { ok: false; code: 'SIGNED_LOR_MISSING' | 'REPRESENTATION_DATE_INVALID' | 'REPRESENTATION_PERIOD_MISMATCH'; message: string };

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

async function currentVerifiedRepresentation(client: ReleaseClient, scope: Scope, reportDate?: Date | null) {
  const result = await validateRepresentationAlignment(client, scope, { reportDate });
  return result.ok ? { verificationId: result.verificationId, scanId: result.scanId, scanSha256: result.scanSha256 } : null;
}

/** The current MANAGING_DIRECTOR contacts on the client COMMERCIAL routing for DELIVERABLES. */
async function currentReleaseDeliveryContacts(tx: Prisma.TransactionClient, scope: Scope, now: Date): Promise<AuthorizedContact[]> {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const routings = await tx.clientContactRouting.findMany({
    where: {
      firmId: scope.firmId, clientId: scope.clientId, purpose: 'COMMERCIAL', revokedAt: null,
      contact: { firmId: scope.firmId, clientId: scope.clientId, role: 'MANAGING_DIRECTOR', isActive: true },
      AND: [
        { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: day } }] },
        { OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] },
        { OR: [{ contact: { validFrom: null } }, { contact: { validFrom: { lte: now } } }] },
        { OR: [{ contact: { validTo: null } }, { contact: { validTo: { gte: now } } }] },
      ],
    },
    select: { contact: { select: { id: true, email: true } } },
    orderBy: [{ isPrimaryForPurpose: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const seen = new Set<string>();
  const contacts: AuthorizedContact[] = [];
  for (const routing of routings) {
    const email = routing.contact.email.trim().toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    // In this contact model an active, current COMMERCIAL routing for a MANAGING_DIRECTOR contact is the
    // authority basis (there are no separate legacy verified/opted-in flags). Dispatch re-reads exactly these
    // contact, validity and routing rows through recipientSnapshotsCurrent before any provider call.
    contacts.push({ id: routing.contact.id, role: 'MD_GM', email, active: true, emailVerified: true, externalCommunicationAllowed: true });
  }
  return contacts;
}

const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().regex(/^[a-f0-9]{64}$/);

export const recordAuditOpinionSchema = z.strictObject({
  opinionType: z.enum(['UNMODIFIED', 'QUALIFIED', 'ADVERSE', 'DISCLAIMER']),
  basisOfOpinion: z.string().trim().min(10).max(4000),
});

export const approveReportSignatureSchema = z.strictObject({
  opinionRecordId: uuid,
  expectedReportSha256: sha,
  requestKey: uuid,
  /** Doha calendar day; the signing day when the Partner does not choose an earlier one. */
  reportDate: z.iso.date().optional(),
});

export const issueAuditReleaseSchema = z.strictObject({
  signatureApprovalId: uuid,
  expectedSignedReportSha256: sha,
  requestKey: uuid,
});

async function requireActiveAuditPartner(tx: Prisma.TransactionClient, scope: Scope, actorId: string, action: string, at: Date) {
  await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
  await requireStaffRole(tx, actorId, ['APPROVER'], action, scope);
  const [user, partner] = await Promise.all([
    tx.user.findUnique({ where: { id: actorId }, select: { active: true, role: true } }),
    partnerAssignmentAt(tx, scope, actorId, at),
  ]);
  if (!user?.active || user.role !== 'APPROVER' || !partner) {
    throw new ConflictException('REPORT_PARTNER_AUTHORITY_REQUIRED: An active Engagement Partner assignment and APPROVER role are required');
  }
  return partner;
}

async function lockAuditEngagement(tx: Prisma.TransactionClient, engagementId: string) {
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid FOR UPDATE`;
  const engagement = await tx.engagement.findUnique({
    where: { id: engagementId },
    select: { id: true, firmId: true, clientId: true, serviceRoute: true, serviceProfileId: true,
      currency: true, periodStart: true, periodEnd: true, state: true, version: true, client: { select: { status: true, name: true, legalName: true, firm: { select: { name: true } } } } },
  });
  if (!engagement) throw new NotFoundException('Engagement not found');
  if (engagement.serviceRoute !== 'FinancialStatementAudit') {
    throw new ConflictException('AUDIT_SERVICE_ROUTE_REQUIRED: This command requires the financial-statement audit route');
  }
  if (engagement.client.status === 'ARCHIVED') {
    throw new ConflictException('CLIENT_ARCHIVED: An active client record is required');
  }
  const holds = await tx.engagementHold.count({
    where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, releasedAt: null },
  });
  if (holds > 0) throw new ConflictException('ENGAGEMENT_HELD: Resolve the active engagement hold before continuing');
  return { ...engagement, serviceRoute: 'FinancialStatementAudit' as const };
}

/**
 * Record an engagement-type-specific audit opinion bound to the current approved materiality
 * and deterministic canonical report bytes.
 */
export async function recordAuditOpinion(actorId: string, engagementId: string, input: unknown) {
  const parsed = recordAuditOpinionSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const now = new Date();
    await requireActiveAuditPartner(tx, scope, actorId, 'RECORD_AUDIT_OPINION', now);

    if (engagement.state !== 'PARTNER_APPROVAL') {
      throw new ConflictException(`Recording an audit opinion requires PARTNER_APPROVAL state (current: ${engagement.state})`);
    }
    await requireCurrentCompletionPlan(tx, engagement, actorId);
    const openNotes = await unresolvedReviewNotes(tx, scope);
    if (openNotes.length > 0) {
      throw new ConflictException('OPEN_REVIEW_NOTES: Resolve all review notes independently before recording the audit opinion');
    }
    // R23-D05: a missing Critical reply allows only the modified opinion the Partner recorded for it.
    const confirmations = await confirmationOpinionBlocker(tx, scope, body.opinionType);
    if (confirmations) throw new ConflictException(`CRITICAL_CONFIRMATIONS_PENDING: ${confirmations}`);
    const plan = await planningBasis(tx, engagement.id);
    if (!plan.assessment || !plan.independent) {
      throw new ConflictException('APPROVED_MATERIALITY_MISSING: Current independently approved materiality is required');
    }
    if (!plan.current) {
      throw new ConflictException('MATERIALITY_STALE: Recalculate and approve materiality against the current source before recording the opinion');
    }

    const latest = await tx.auditOpinionRecord.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;
    let reportBytes: Uint8Array<ArrayBuffer>;
    try {
      reportBytes = new Uint8Array(renderAuditReportPdf(reportInput(engagement, { version, ...body, materialityAssessmentId: plan.assessment.id })));
    } catch (error) {
      if (error instanceof ReportTextError) throw new UiError(400, 'report.text-unsupported', error.message);
      throw error;
    }
    const reportDigest = sha256Hex(reportBytes);

    const record = await tx.auditOpinionRecord.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        serviceRoute: engagement.serviceRoute,
        opinionType: body.opinionType,
        basisOfOpinion: body.basisOfOpinion,
        materialityAssessmentId: plan.assessment.id,
        reportDigest,
        reportBytes,
        recordedByUserId: actorId,
        recordedAt: now,
        version,
      },
      select: {
        id: true, version: true, opinionType: true, materialityAssessmentId: true,
        reportDigest: true, recordedAt: true,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_OPINION_RECORDED',
        payload: {
          opinionRecordId: record.id,
          version: record.version,
          opinionType: record.opinionType,
          materialityAssessmentId: record.materialityAssessmentId,
          reportDigest: record.reportDigest,
        },
      },
    });

    return record;
  });
}

/**
 * R23-D02 / R23-D09, ISA 700: the report is dated no later than it is signed, and no earlier than the
 * Partner clearance and any required quality review were complete. All days are read in Doha.
 */
async function resolveReportDate(tx: Prisma.TransactionClient, scope: Scope, chosen: string | undefined, signedAt: Date, concurredAt: Date | null) {
  const today = AccountingDate.fromDohaInstant(signedAt);
  const date = chosen ? AccountingDate.fromISO(chosen) : today;
  if (date.isAfter(today)) throw new ConflictException('REPORT_DATE_INVALID: The report date cannot be later than the signing day in Doha');
  if (concurredAt && date.isBefore(AccountingDate.fromDohaInstant(concurredAt)))
    throw new ConflictException('REPORT_DATE_INVALID: The report cannot be dated before the engagement quality review was completed');
  const clearance = await tx.auditPartnerClearance.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { clearedAt: true } });
  if (clearance && date.isBefore(AccountingDate.fromDohaInstant(clearance.clearedAt)))
    throw new ConflictException('REPORT_DATE_INVALID: The report cannot be dated before the Partner clearance was recorded');
  const representation = await validateRepresentationAlignment(tx, scope, { reportDate: date.startOfUtcDay() });
  if (!representation.ok && representation.code === 'REPRESENTATION_DATE_INVALID')
    throw new ConflictException(`${representation.code}: ${representation.message}`);
  return date;
}

type AuditedEngagement = Awaited<ReturnType<typeof lockAuditEngagement>>;
const reportInput = (engagement: AuditedEngagement, opinion: Pick<AuditReportPdfInput, 'version' | 'opinionType' | 'basisOfOpinion' | 'materialityAssessmentId'>): AuditReportPdfInput => {
  if (!engagement.periodStart || !engagement.periodEnd) throw new UiError(400, 'report.period-missing', 'Record the accounting period of the engagement first.');
  return {
  engagementId: engagement.id, clientName: engagement.client.legalName ?? engagement.client.name, firmName: engagement.client.firm.name,
  periodStart: utcIsoDate(engagement.periodStart), periodEnd: utcIsoDate(engagement.periodEnd),
  version: opinion.version, opinionType: opinion.opinionType, basisOfOpinion: opinion.basisOfOpinion, materialityAssessmentId: opinion.materialityAssessmentId,
  };
};

/**
 * The reviewed report with its date and signature block added. The unsigned version must reproduce exactly first, so
 * the block is the only difference between what a quality reviewer read and what the Partner signs.
 */
function signedReport(engagement: AuditedEngagement, opinion: AuditOpinionRecord, signature: ReportSignatureBlock) {
  const input = reportInput(engagement, { ...opinion, opinionType: recordAuditOpinionSchema.shape.opinionType.parse(opinion.opinionType) });
  if (sha256Hex(renderAuditReportPdf(input)) !== opinion.reportDigest)
    throw new ConflictException('REPORT_OPINION_STALE: Record the opinion again; its report was produced by an earlier format or for another client name');
  try { return layoutAuditReport({ ...input, signature }); } catch (error) {
    if (error instanceof ReportTextError) throw new UiError(400, 'report.text-unsupported', error.message);
    throw error;
  }
}

function signingFailure(stage: 'configuration' | 'signing' | 'verification') {
  // Only emit fixed categories. Provider exceptions can contain credential locations or certificate details.
  console.error(JSON.stringify({ event: 'report.signing_failed', owner: 'application-operations',
    stage, correlationId: currentCorrelationId() }));
}

/** What the Partner brings besides the click: the file signed with their certificate, or where the paper original is. */
export type ReportSignatureProof =
  | { kind: 'CERTIFICATE'; preparedSha256: string; signed: Uint8Array<ArrayBuffer>; evidence: ReportSignatureEvidence }
  | { kind: 'PAPER_ORIGINAL'; reference: string };

/** Everything that must hold before the Partner may sign this report on this date, and the report as it will be signed. */
async function signingBasis(tx: Prisma.TransactionClient, engagement: AuditedEngagement, actorId: string,
  body: { opinionRecordId: string; expectedReportSha256: string; reportDate?: string }, now: Date) {
  const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
  if (engagement.state !== 'PARTNER_APPROVAL') {
    throw new ConflictException(`Approving the report signature requires PARTNER_APPROVAL state (current: ${engagement.state})`);
  }
  await requireCurrentCompletionPlan(tx, engagement, actorId);
  const opinion = await tx.auditOpinionRecord.findFirst({ where: { ...scope, ...await opinionsSinceReturn(tx, scope) }, orderBy: { version: 'desc' } });
  if (!opinion || opinion.id !== body.opinionRecordId || opinion.reportDigest !== body.expectedReportSha256) {
    throw new ConflictException('REPORT_OPINION_MISSING: Current audit opinion matching the expected report digest is required');
  }
  // R23-D05: the replies may have changed since the opinion was recorded.
  const confirmations = await confirmationOpinionBlocker(tx, scope, opinion.opinionType);
  if (confirmations) throw new ConflictException(`CRITICAL_CONFIRMATIONS_PENDING: ${confirmations}`);
  // Revision 2.3 M2-03 / AC-10: a required engagement quality review concurs with this exact report first.
  const eqr = await eqrSigningEvidence(tx, scope, opinion.reportDigest);
  if (eqr.unmet) throw new ConflictException(`${eqr.unmet.code}: ${eqr.unmet.message}`);
  // R23-D03: no report is signed while another service to this client impairs the firm's independence.
  const independence = await serviceIndependenceBlockers(tx, scope);
  if (independence.length) throw new ConflictException(`SERVICE_INDEPENDENCE_UNRESOLVED: ${independence.map(item => item.message).join(' ')}`);
  const reportDate = await resolveReportDate(tx, scope, body.reportDate, now, eqr.concurredAt);

  const [specimen, seal, signer, user, method] = await Promise.all([
    tx.signatureSpecimen.findFirst({ where: { firmId: scope.firmId, userId: actorId, revokedAt: null }, orderBy: { registeredAt: 'desc' }, select: { id: true, sha256: true, pngContent: true } }),
    tx.firmSealSpecimen.findFirst({ where: { firmId: scope.firmId }, orderBy: { version: 'desc' }, select: { id: true, sha256: true, version: true, pngContent: true } }),
    currentSigner(tx, scope.firmId, actorId),
    tx.user.findUniqueOrThrow({ where: { id: actorId }, select: { displayName: true, email: true } }),
    reportSigningMethod(tx, scope.firmId),
  ]);
  const report = () => {
    if (!specimen || !seal) throw new ConflictException('PARTNER_IMAGE_APPROVAL_MISSING: Active Partner signature specimen and firm seal specimen are required');
    return signedReport(engagement, opinion, {
      reportDate: reportDate.toISO(), partnerName: signer?.name ?? user.displayName ?? user.email, registryNumber: signer?.registryNumber ?? null,
      signaturePng: specimen.pngContent, sealPng: seal.pngContent, method: method === 'PAPER_ORIGINAL' ? method : method === 'IMAGE' ? 'IMAGE' : 'CERTIFICATE',
    });
  };
  return { scope, opinion, reportDate, specimen, seal, signer, method, report };
}

const signerMissing = (certificate: boolean) => new UiError(400, 'report-signing.signer-missing',
  `Record your name and auditors' registry number${certificate ? ' with your certificate' : ''} under Commercial settings, and have another person confirm it.`);

/** The report for the Partner to sign with their own certificate, outside this application. */
export async function reportToSign(actorId: string, engagementId: string, input: { opinionRecordId: string; expectedReportSha256: string; reportDate: string }) {
  return db.$transaction(async tx => {
    const engagement = await lockAuditEngagement(tx, engagementId), now = new Date();
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireActiveAuditPartner(tx, scope, actorId, 'APPROVE_REPORT_SIGNATURE', now);
    const basis = await signingBasis(tx, engagement, actorId, input, now);
    if (basis.method !== 'CERTIFICATE') throw new UiError(400, 'report-signing.refused', 'The firm does not sign reports with personal certificates yet.');
    if (!basis.signer?.certificate) throw signerMissing(true);
    const { bytes, occupied } = basis.report();
    return { bytes, occupied, certificate: new X509Certificate(basis.signer.certificate), authorities: await acceptedAuthorities(tx, engagement.firmId), opinionRecordedAt: basis.opinion.recordedAt,
      signedFileHours: Number((await settingsAt(tx, scope.firmId, 'QUALITY', now)).signedFileHours),
      fileName: `auditors-report-v${basis.opinion.version}-to-sign.pdf` };
  });
}

/** Checks the file that the Partner signed with their certificate and records it as the signed report. */
export async function approveSignedReport(actorId: string, engagementId: string, input: { opinionRecordId: string; expectedReportSha256: string; reportDate: string }, signed: Uint8Array) {
  const digest = sha256Hex(signed);
  // The same file is recorded once, however often it is sent.
  const requestKey = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const file = new Uint8Array(signed), prepared = await reportToSign(actorId, engagementId, input);
  let evidence: ReportSignatureEvidence;
  try {
    requireOnlySignatureAdded(prepared.bytes, file, prepared.occupied);
    // The provider is asked outside any transaction.
    evidence = await checkReportSignature({ signed: file, certificate: prepared.certificate, authorities: prepared.authorities, now: new Date() });
    const at = new Date(evidence.timestampAt), day = AccountingDate.fromDohaInstant(at);
    // A trusted timestamp counts whole seconds, so a file signed in the same second as the opinion is not older than it.
    if (at.getTime() + 1000 <= prepared.opinionRecordedAt.getTime()) throw new ReportSignatureError('The file was signed before the opinion was recorded.');
    if (AccountingDate.fromISO(input.reportDate).isAfter(day)) throw new ReportSignatureError('The report date is later than the day of the signature.');
    if (Date.now() - at.getTime() > prepared.signedFileHours * 60 * 60_000) throw new ReportSignatureError(`The file was signed more than ${prepared.signedFileHours} hours ago. Sign the report again.`);
  } catch (error) {
    if (!(error instanceof ReportSignatureError || error instanceof SignedPdfChangeError)) throw error;
    signingFailure('verification');
    throw new UiError(400, 'report-signing.refused', error.message);
  }
  return approveReportSignature(actorId, engagementId, { ...input, requestKey }, { kind: 'CERTIFICATE', preparedSha256: sha256Hex(prepared.bytes), signed: file, evidence });
}

/**
 * The Partner signs the report, bound to its exact bytes, the active signature specimen and the latest firm seal. In
 * live use the signature is the Partner's own certificate, or the paper original until the first certificate is
 * confirmed (R23-D06, docs/parity D-P77).
 */
export async function approveReportSignature(actorId: string, engagementId: string, input: unknown, proof: ReportSignatureProof | null = null) {
  const parsed = approveReportSignatureSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;
  const recorded = {
    id: true, opinionRecordId: true, reportSha256: true, partnerUserId: true,
    signatureSpecimenId: true, signatureSpecimenSha256: true,
    firmSealSpecimenId: true, firmSealSha256: true,
    signedReportSha256: true, reportDate: true, approvedAt: true,
  } as const;

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditEngagement(tx, engagementId);
    const now = new Date();
    const partner = await requireActiveAuditPartner(tx, { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id }, actorId, 'APPROVE_REPORT_SIGNATURE', now);

    const existing = await tx.auditReportSignatureApproval.findUnique({
      where: { firmId_engagementId_requestKey: { firmId: engagement.firmId, engagementId: engagement.id, requestKey: body.requestKey } }, select: recorded,
    });
    if (existing) {
      if (existing.opinionRecordId !== body.opinionRecordId || existing.reportSha256 !== body.expectedReportSha256 || existing.partnerUserId !== actorId ||
          (body.reportDate !== undefined && existing.reportDate?.toISOString().slice(0, 10) !== body.reportDate)) {
        throw new ConflictException('Idempotency key reused for report signature approval');
      }
      return existing;
    }

    const { opinion, reportDate, specimen, seal, signer, method, report } = await signingBasis(tx, engagement, actorId, body, now);
    // M4-05 / AC-30: a required, missing or unusable certificate fails closed rather than falling back to an image.
    if (method === 'CERTIFICATE' && proof?.kind !== 'CERTIFICATE')
      throw new UiError(400, 'report-signing.certificate-required', 'REPORT_SIGNING_CERTIFICATE_INVALID: Certificate signing is required. Download the report, sign it with your certificate and upload the signed file.');
    if (method === 'PAPER_ORIGINAL' && proof?.kind !== 'PAPER_ORIGINAL') {
      signingFailure('configuration');
      throw new ConflictException('REPORT_SIGNING_CERTIFICATE_INVALID: Certificate signing is required, but the certificate is not live yet. Sign and stamp a paper original and record where it is kept');
    }
    if (proof && proof.kind !== method) throw new UiError(400, 'report-signing.refused', 'Reports are not signed this way. Refresh the page.');
    if (proof && !signer) throw signerMissing(proof.kind === 'CERTIFICATE');
    const signingSource = reportSigningSourceFromEnv();
    const signing = method === 'IMAGE' || method === 'FIRM_FILE' ? resolveReportSigning(signingSource, now) : { ok: true as const, credential: null };
    if (!signing.ok) {
      signingFailure('configuration');
      throw new ConflictException(`REPORT_SIGNING_CERTIFICATE_INVALID: ${signing.message}`);
    }
    const { bytes } = report();
    if (!specimen || !seal) throw new Error('unreachable');

    const certificate = signing.credential ? reportCertificateEvidence(signing.credential.certificate) : proof?.kind === 'CERTIFICATE' ? proof.evidence : null;
    let signedReportBytes: Uint8Array<ArrayBuffer> = new Uint8Array(bytes);
    let signatureVerification: ReturnType<typeof verifyReportSignature> | null = null;
    if (proof?.kind === 'CERTIFICATE') {
      if (sha256Hex(bytes) !== proof.preparedSha256) throw new ConflictException('REPORT_OPINION_STALE: The report changed while it was being signed. Download and sign it again');
      const valid = signer!.thumbprintSha256 === proof.evidence.thumbprintSha256
        && (await acceptedAuthorities(tx, engagement.firmId)).some(authority => issuedBy(new X509Certificate(signer!.certificate!), authority));
      if (!valid) throw new ConflictException('REPORT_SIGNING_CERTIFICATE_INVALID: Your recorded certificate changed while the report was being signed');
    }
    if (certificate) {
      let stage: 'signing' | 'verification' = 'signing';
      try {
        signedReportBytes = proof?.kind === 'CERTIFICATE' ? proof.signed : new Uint8Array(signPdf(signedReportBytes, signing.credential!, {
          signingTime: now, signerName: certificate.subject, reason: "Independent auditor's report", location: '',
        }));
        stage = 'verification';
        signatureVerification = verifyReportSignature(signedReportBytes);
        if (signatureVerification.state !== 'VALID' || signatureVerification.thumbprintSha256 !== certificate.thumbprintSha256) {
          throw new ConflictException('REPORT_SIGNING_VALIDATION_FAILED: The certificate-signed report could not be verified after signing');
        }
      } catch (error) {
        signingFailure(stage);
        throw error;
      }
    }
    const signedReportSha256 = sha256Hex(signedReportBytes);

    const approval = await tx.auditReportSignatureApproval.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        opinionRecordId: opinion.id,
        reportSha256: opinion.reportDigest,
        partnerUserId: actorId,
        partnerStaffAssignmentId: partner.id,
        signatureSpecimenId: specimen.id,
        signatureSpecimenSha256: specimen.sha256,
        firmSealSpecimenId: seal.id,
        firmSealSha256: seal.sha256,
        signedReportBytes,
        signedReportSha256,
        reportDate: reportDate.startOfUtcDay(),
        signatureMethod: signing.credential ? 'FIRM_FILE' : proof?.kind ?? 'IMAGE',
        ...(signer && { signerId: signer.id }),
        ...(proof?.kind === 'CERTIFICATE' && { certificateEvidence: proof.evidence }),
        ...(proof?.kind === 'PAPER_ORIGINAL' && { paperOriginal: proof.reference }),
        approvedAt: now,
        requestKey: body.requestKey,
      },
      select: recorded,
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_REPORT_SIGNATURE_APPROVED',
        payload: {
          signatureApprovalId: approval.id,
          opinionRecordId: approval.opinionRecordId,
          reportSha256: approval.reportSha256,
          signatureSpecimenId: approval.signatureSpecimenId,
          firmSealSpecimenId: approval.firmSealSpecimenId,
          signedReportSha256: approval.signedReportSha256,
          reportDate: reportDate.toISO(),
          signatureKind: certificate ? 'CERTIFICATE' : 'VISUAL',
          signatureMethod: signing.credential ? 'FIRM_FILE' : proof?.kind ?? 'IMAGE',
          reportSigningRequired: method === 'CERTIFICATE' || method === 'PAPER_ORIGINAL' || signingSource.required,
          certificateSubject: certificate?.subject ?? null,
          certificateIssuer: certificate?.issuer ?? null,
          certificateSerialNumber: certificate?.serialNumber ?? null,
          certificateThumbprintSha256: certificate?.thumbprintSha256 ?? null,
          certificateNotAfter: certificate?.notAfter ?? null,
          timestampAt: proof?.kind === 'CERTIFICATE' ? proof.evidence.timestampAt : null,
          paperOriginal: proof?.kind === 'PAPER_ORIGINAL' ? proof.reference : null,
          signatureValidation: signatureVerification
            ? { state: signatureVerification.state, subject: signatureVerification.subject, thumbprintSha256: signatureVerification.thumbprintSha256 }
            : { state: 'NOT_CERTIFICATE_SIGNED' },
        },
      },
    });

    return approval;
  });
}

// Multiple approvals can exist for one opinion. Only the approval recorded on entry
// to DELIVERABLE_RELEASE may supply the delivered bytes and the assembly clock.
const authorizationEvidence = z.object({
  signatureApprovalId: z.uuid(), opinionRecordId: z.uuid(),
  reportDigest: z.string().regex(/^[a-f0-9]{64}$/), signedReportSha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export async function authorizedReportFilter(client: ReleaseClient, scope: Scope) {
  const engagement = await client.engagement.findFirst({
    where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId },
    select: {
      state: true, version: true,
      transitions: {
        where: { toState: 'DELIVERABLE_RELEASE' },
        orderBy: { version: 'desc' }, take: 2,
        select: { version: true, command: true, fromState: true, evidence: true },
      },
    },
  });
  const [entry, prior] = engagement?.transitions ?? [];
  if (!engagement || !entry || entry.version === prior?.version ||
      entry.command !== 'AUTHORIZE_FINAL_REPORT' || entry.fromState !== 'PARTNER_APPROVAL') return null;
  // Canonical state derivation also rechecks this gate after release and archive lock.
  if (engagement.state === 'DELIVERABLE_RELEASE' && entry.version !== engagement.version - 1) return null;
  const evidence = authorizationEvidence.safeParse(entry.evidence);
  if (!evidence.success) return null;
  const { signatureApprovalId, opinionRecordId, reportDigest, signedReportSha256 } = evidence.data;
  return { id: signatureApprovalId, opinionRecordId, reportSha256: reportDigest, signedReportSha256 };
}

async function matchesReportAuthorization(client: ReleaseClient, scope: Scope,
  approval: { id: string; opinionRecordId: string; reportSha256: string; signedReportSha256: string }) {
  const pin = await authorizedReportFilter(client, scope);
  return pin !== null && pin.id === approval.id && pin.opinionRecordId === approval.opinionRecordId &&
    pin.reportSha256 === approval.reportSha256 && pin.signedReportSha256 === approval.signedReportSha256;
}

/**
 * Assemble and freeze the final deliverable release bundle after report authorization,
 * verified signed management representation, and final 50% invoice evidence.
 */
export async function issueAuditRelease(actorId: string, engagementId: string, input: unknown, transaction?: Prisma.TransactionClient) {
  const parsed = issueAuditReleaseSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;

  const issue = async (tx: Prisma.TransactionClient) => {
    const engagement = await lockAuditEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const now = new Date();
    await requireActiveAuditPartner(tx, scope, actorId, 'ISSUE_AUDIT_RELEASE', now);

    const existing = await tx.auditDeliverableRelease.findUnique({
      where: { firmId_engagementId_requestKey: { firmId: engagement.firmId, engagementId: engagement.id, requestKey: body.requestKey } },
      select: {
        id: true, signatureApprovalId: true, representationScanVerificationId: true,
        finalInvoiceId: true, balanceInvoiceId: true, bundleManifestSha256: true, portalUploadsFrozenAt: true, issuedAt: true, issuedByUserId: true,
      },
    });
    if (existing) {
      if (existing.signatureApprovalId !== body.signatureApprovalId || existing.issuedByUserId !== actorId) {
        throw new ConflictException('Idempotency key reused for audit deliverable release');
      }
      return existing;
    }

    if (engagement.state !== 'DELIVERABLE_RELEASE') {
      throw new ConflictException(`Issuing final deliverables requires DELIVERABLE_RELEASE state (current: ${engagement.state})`);
    }
    await requireCurrentCompletionPlan(tx, engagement, actorId);
    const openNotes = await unresolvedReviewNotes(tx, scope);
    if (openNotes.length > 0) {
      throw new ConflictException('OPEN_REVIEW_NOTES: Resolve all review notes before releasing final deliverables');
    }
    const latestOpinion = await tx.auditOpinionRecord.findFirst({
      where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { id: true, version: true, reportDigest: true, opinionType: true },
    });
    const confirmations = await confirmationOpinionBlocker(tx, scope, latestOpinion?.opinionType ?? null);
    if (confirmations) throw new ConflictException({ code: 'CRITICAL_CONFIRMATIONS_PENDING', message: confirmations });
    const approval = latestOpinion ? await tx.auditReportSignatureApproval.findUnique({
      where: { id: body.signatureApprovalId },
      select: {
        id: true, firmId: true, clientId: true, engagementId: true, opinionRecordId: true,
        reportSha256: true, signedReportSha256: true, reportDate: true, approvedAt: true,
      },
    }) : null;
    if (!latestOpinion || !approval || approval.firmId !== engagement.firmId || approval.clientId !== engagement.clientId ||
        approval.engagementId !== engagement.id || approval.opinionRecordId !== latestOpinion.id ||
        approval.reportSha256 !== latestOpinion.reportDigest || approval.signedReportSha256 !== body.expectedSignedReportSha256 ||
        !await matchesReportAuthorization(tx, scope, approval)) {
      throw new ConflictException('FINAL_BUNDLE_MISSING: Current signed report approval is required before release');
    }

    const representation = await validateRepresentationAlignment(tx, scope, { reportDate: approval.reportDate ?? approval.approvedAt });
    if (!representation.ok) {
      throw new ConflictException(`${representation.code}: ${representation.message}`);
    }

    // AC-25: When a final financial statement package exists for the engagement, it must be
    // management-approved before final bundle release.
    const latestPackage = await tx.financialPackage.findFirst({
      where: { build: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        packageDecisions: {
          where: { stage: 'MANAGEMENT_APPROVAL' },
          orderBy: [{ sequence: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { decision: true },
        },
      },
    });
    if (latestPackage) {
      const mgmt = latestPackage.packageDecisions[0];
      if (!mgmt || !['APPROVE', 'APPROVED'].includes(mgmt.decision)) {
        throw new ConflictException(
          `STATEMENTS_NOT_MANAGEMENT_APPROVED: Final financial package ${latestPackage.id} lacks current management approval`,
        );
      }
    }

    const invoice = await finalFeeNote(tx, scope);
    if (!invoice) {
      throw new ConflictException('FINAL_INVOICE_MISSING: Finance must post the balance invoice before the final bundle goes to the client');
    }

    const feeNote = { finalInvoiceId: invoice.kind === 'EARLIER_INVOICE' ? invoice.id : null, balanceInvoiceId: invoice.kind === 'BALANCE_INVOICE' ? invoice.id : null,
      balanceTriggerId: invoice.kind === 'LETTER_TRIGGER' ? invoice.id : null };
    const bundleManifest = {
      schemaVersion: 'audit-release-bundle.v1',
      firmId: engagement.firmId,
      clientId: engagement.clientId,
      engagementId: engagement.id,
      opinionRecordId: latestOpinion.id,
      opinionVersion: latestOpinion.version,
      reportDigest: latestOpinion.reportDigest,
      signatureApprovalId: approval.id,
      signedReportSha256: approval.signedReportSha256,
      representationScanVerificationId: representation.verificationId,
      representationScanId: representation.scanId,
      representationScanSha256: representation.scanSha256,
      ...feeNote,
      feeNoteKind: invoice.kind,
      finalInvoiceNumber: invoice.number,
      ...(invoice.clause && { balanceInvoiceClause: invoice.clause }),
      portalUploadsFrozenAt: now.toISOString(),
    };
    const bundleManifestSha256 = sha256Hex(JSON.stringify(bundleManifest));

    const release = await tx.auditDeliverableRelease.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        signatureApprovalId: approval.id,
        representationScanVerificationId: representation.verificationId,
        ...feeNote,
        bundleManifestJson: bundleManifest,
        bundleManifestSha256,
        portalUploadsFrozenAt: now,
        issuedByUserId: actorId,
        issuedAt: now,
        requestKey: body.requestKey,
      },
      select: {
        id: true, signatureApprovalId: true, representationScanVerificationId: true,
        finalInvoiceId: true, balanceInvoiceId: true, bundleManifestSha256: true, portalUploadsFrozenAt: true, issuedAt: true,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_DELIVERABLE_RELEASED',
        payload: {
          releaseId: release.id,
          signatureApprovalId: release.signatureApprovalId,
          representationScanVerificationId: release.representationScanVerificationId,
          ...feeNote,
          bundleManifestSha256: release.bundleManifestSha256,
          portalUploadsFrozenAt: release.portalUploadsFrozenAt.toISOString(),
        },
      },
    });

    // AC-32: the release is not complete as a delivery until a client-portal notice is queued. The notice
    // carries a portal link and bundle identity only; the immutable ZIP stays behind the authorized download
    // route (never a large attachment). A missing MD_GM contact is not invented: no outbound intent is queued.
    const deliveryContacts = await currentReleaseDeliveryContacts(tx, scope, now);
    if (deliveryContacts.length > 0) {
      const portalLink = `${(process.env.WEB_ORIGIN ?? '').replace(/\/+$/, '')}/portal`;
      await createRoutedNotification(tx, {
        scope, actorId, eventKey: `release-bundle-delivery:${release.id}`, eventType: 'DELIVERABLES',
        contacts: deliveryContacts, inAppUserIds: [],
        title: 'Final audit bundle released',
        body: `The final audit bundle ${release.id} is available in the client portal.`,
        subject: 'Final audit bundle released — client portal',
        textBody: [
          `The final audit bundle for engagement ${engagement.id} is available in the client portal.`,
          '',
          `Portal: ${portalLink}`,
          `Bundle: ${release.id}`,
          `Manifest SHA-256: ${bundleManifestSha256}`,
          '',
          'Sign in to the client portal to download the five-part bundle and acknowledge receipt. The bundle is not attached to this email.',
        ].join('\n'),
      });
    }

    return release;
  };
  return (transaction ? issue(transaction) : db.$transaction(issue)).catch(error => completionFailure('bundle', error));
}

/**
 * Governance facade read for `AUTHORIZE_FINAL_REPORT`: checks latest opinion against
 * the current approved materiality assessment and verifies an active D08 image-signature
 * approval bound to that exact opinion's report digest.
 */
export async function auditReportAuthorizationEvidence(
  client: ReleaseClient,
  scope: Scope,
  expectedMaterialityAssessmentId?: string,
) {
  const opinion = await client.auditOpinionRecord.findFirst({
    where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId, ...await opinionsSinceReturn(client, scope) },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, reportDigest: true, materialityAssessmentId: true, opinionType: true },
  });
  if (!opinion || (expectedMaterialityAssessmentId && opinion.materialityAssessmentId !== expectedMaterialityAssessmentId)) {
    return { opinion: null, signatureApproval: null };
  }

  const approval = await client.auditReportSignatureApproval.findFirst({
    where: {
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
      opinionRecordId: opinion.id,
      reportSha256: opinion.reportDigest,
    },
    orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      partnerUserId: true,
      partnerStaffAssignmentId: true,
      signatureSpecimenId: true,
      signatureSpecimenSha256: true,
      firmSealSpecimenId: true,
      firmSealSha256: true,
      signedReportSha256: true,
      reportDate: true,
      approvedAt: true,
      signatureSpecimen: { select: { userId: true, revokedAt: true, sha256: true } },
      firmSealSpecimen: { select: { sha256: true } },
    },
  });

  if (!approval) {
    return { opinion, signatureApproval: null };
  }

  const specimenValid =
    approval.signatureSpecimen.userId === approval.partnerUserId &&
    approval.signatureSpecimen.sha256 === approval.signatureSpecimenSha256 &&
    (approval.signatureSpecimen.revokedAt === null || approval.signatureSpecimen.revokedAt > approval.approvedAt);
  const sealValid = approval.firmSealSpecimen.sha256 === approval.firmSealSha256;
  const partnerActive = await hasCapability(client, approval.partnerUserId, 'LIFECYCLE_COMMAND', scope, approval.approvedAt);

  if (!specimenValid || !sealValid || !partnerActive) {
    return { opinion, signatureApproval: null };
  }

  return {
    opinion,
    signatureApproval: {
      id: approval.id,
      signedReportSha256: approval.signedReportSha256,
      signatureSpecimenId: approval.signatureSpecimenId,
      firmSealSpecimenId: approval.firmSealSpecimenId,
      reportDate: approval.reportDate?.toISOString().slice(0, 10) ?? null,
    },
  };
}

/**
 * Governance facade read for `RELEASE_FINAL_PACKAGE`: checks verified signed LOR
 * and a matching deliverable release bundle + portal upload freeze.
 */
export async function auditFinalReleaseEvidence(client: ReleaseClient, scope: Scope) {
  const [representation, latestOpinion] = await Promise.all([
    currentVerifiedRepresentation(client, scope),
    client.auditOpinionRecord.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: { version: 'desc' },
      select: { id: true, reportDigest: true },
    }),
  ]);
  const hasVerifiedRepresentation = representation !== null;

  const release = latestOpinion ? await client.auditDeliverableRelease.findFirst({
    where: {
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
      signatureApproval: { opinionRecordId: latestOpinion.id, reportSha256: latestOpinion.reportDigest },
    },
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      signatureApproval: { select: { id: true, reportDate: true, approvedAt: true, opinionRecordId: true, reportSha256: true, signedReportSha256: true } },
      representationScanVerificationId: true,
      finalInvoiceId: true,
      balanceInvoiceId: true,
      bundleManifestSha256: true,
      portalUploadsFrozenAt: true,
    },
  }) : null;

  if (!release || (representation && release.representationScanVerificationId !== representation.verificationId) ||
      !await matchesReportAuthorization(client, scope, release.signatureApproval)) {
    return { hasVerifiedRepresentation, release: null };
  }
  const { id, reportDate, approvedAt } = release.signatureApproval;
  return { hasVerifiedRepresentation, release: { ...release, signatureApproval: { id, reportDate, approvedAt } } };
}

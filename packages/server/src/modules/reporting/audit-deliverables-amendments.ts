import { requireCommittedAuditFreeze } from './records-archive.js';
import { coversOutstandingCases, holdingNoticeDigest } from './holding-letter.js';
import { hasIssuedAuditRelease } from './public.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import { portalReleasedBundleSnapshot } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { fieldworkCompletionSnapshot, requireAssemblyWindow } from '../fieldwork/public.js';
import { partnerAssignmentAt } from '../governance/public.js';
import { auditBundleSelection, buildAuditBundleZip } from './audit-bundle-archive.js';
import { requireConfirmedIdentity } from '../../platform/identity-confirmation.js';
import { approveReportSignature, approveSignedReport, authorizedReportFilter, issueAuditRelease, reportToSign } from './audit-release.js';
import { verifyReportSignature } from '../../platform/report-signing.js';

const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');

export const assembleAuditBundleSchema = z.strictObject({
  statementsReviewed: z.literal(true),
});

export const signAuditDeliverableSchema = z.strictObject({
  reportDate: z.iso.date().optional(),
  /** Until the certificate is live: the Partner signed and stamped a paper original, and says where it is kept. */
  paperOriginal: z.strictObject({ signedAndStamped: z.literal(true), reference: z.string().trim().min(5).max(500) }).optional(),
});

export const dispatchHoldingLetterSchema = z.strictObject({
  requestKey: uuid.optional(),
});

export const acknowledgePortalBundleSchema = z.strictObject({
  contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  received: z.literal(true),
});

export const requestArchiveAmendmentSchema = z.strictObject({
  reason: z.string().trim().min(5).max(2000),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

/**
 * Signs an audit opinion deliverable using D08 Partner signature and firm seal specimens.
 */
export async function signAuditDeliverable(actor: { userId: string; sessionId: string }, deliverableId: string, input?: unknown) {
  const { opinion, body } = await reportOpinion(deliverableId, signAuditDeliverableSchema, input ?? {});
  const { reportDate, paperOriginal } = body;
  if (paperOriginal) await requireConfirmedIdentity(db, actor.sessionId);
  return approveReportSignature(actor.userId, opinion.engagementId, {
    opinionRecordId: opinion.id,
    expectedReportSha256: opinion.reportDigest,
    requestKey: randomUUID(),
    ...(reportDate && { reportDate }),
  }, paperOriginal ? { kind: 'PAPER_ORIGINAL', reference: paperOriginal.reference } : null);
}

async function reportOpinion<T>(deliverableId: string, schema: z.ZodType<T>, input: unknown) {
  const id = uuid.safeParse(deliverableId);
  if (!id.success) throw new UiError(400, 'request.invalid', 'Invalid deliverable ID');
  const body = parseOrThrow(schema, input);
  const opinion = await db.auditOpinionRecord.findUnique({ where: { id: id.data }, select: { id: true, firmId: true, engagementId: true, reportDigest: true } });
  if (!opinion) throw new UiError(404, 'not.found', 'Audit report deliverable not found');
  return { opinion, body };
}
const signedFileSchema = z.strictObject({ reportDate: z.iso.date() });

/** The dated report that the Partner signs with their own certificate. */
export async function downloadReportToSign(actorId: string, deliverableId: string, input: unknown) {
  const { opinion, body } = await reportOpinion(deliverableId, signedFileSchema, input);
  return reportToSign(actorId, opinion.engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, reportDate: body.reportDate });
}
/** Takes the file that the Partner signed with their own certificate. */
export async function uploadSignedReport(actor: { userId: string; sessionId: string }, deliverableId: string, input: unknown, file: Uint8Array) {
  const { opinion, body } = await reportOpinion(deliverableId, signedFileSchema, input);
  await requireConfirmedIdentity(db, actor.sessionId);
  return approveSignedReport(actor.userId, opinion.engagementId, { opinionRecordId: opinion.id, expectedReportSha256: opinion.reportDigest, reportDate: body.reportDate }, file);
}

/**
 * Verifies the stored signed report bytes and D08 signature/seal specimen hashes matching
 * `decodeSignatureCheck` in `apps/ui/src/app/features/audit/completion.ts`.
 */
export async function verifyAuditDeliverableSignature(actorId: string, deliverableId: string) {
  const idParsed = uuid.safeParse(deliverableId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid deliverable ID');

  return db.$transaction(async (tx) => {
    const opinion = await tx.auditOpinionRecord.findUnique({
      where: { id: idParsed.data },
      select: { id: true, firmId: true, clientId: true, engagementId: true, reportDigest: true, reportBytes: true },
    });
    if (!opinion) throw new UiError(404, 'not.found', 'Audit report deliverable not found');

    const scope: Scope = { firmId: opinion.firmId, clientId: opinion.clientId, engagementId: opinion.engagementId };
    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, user: { active: true } },
      select: { userId: true },
    });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Engagement read access is required to verify report signatures.');
    }

    const approval = await tx.auditReportSignatureApproval.findFirst({
      where: {
        firmId: opinion.firmId,
        clientId: opinion.clientId,
        engagementId: opinion.engagementId,
        opinionRecordId: opinion.id,
      },
      orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
      include: {
        signatureSpecimen: { select: { sha256: true, revokedAt: true } },
        firmSealSpecimen: { select: { sha256: true } },
      },
    });
    if (!approval) {
      throw new UiError(409, 'PARTNER_IMAGE_APPROVAL_MISSING', 'No Partner signature approval exists for this deliverable.');
    }

    const reportValid = sha256Hex(opinion.reportBytes) === opinion.reportDigest && approval.reportSha256 === opinion.reportDigest;
    const signedValid = sha256Hex(approval.signedReportBytes) === approval.signedReportSha256;
    const specimenValid =
      approval.signatureSpecimen.sha256 === approval.signatureSpecimenSha256 &&
      approval.firmSealSpecimen.sha256 === approval.firmSealSha256;
    const verification = verifyReportSignature(approval.signedReportBytes);
    const signatureKind = verification.state === 'NOT_CERTIFICATE_SIGNED' ? 'VISUAL' as const : 'CERTIFICATE' as const;

    if (!reportValid || !signedValid || !specimenValid || verification.state === 'ALTERED' || verification.state === 'UNREADABLE') {
      return {
        signatureKind,
        state: 'ALTERED' as const,
        subject: verification.state === 'VALID' ? verification.subject : null,
        thumbprintSha256: approval.signedReportSha256,
        message: reportValid && signedValid && specimenValid
          ? 'The signed report signature failed validation: the document is not unchanged since it was certificate-signed.'
          : 'Stored deliverable bytes or specimen hashes no longer match the recorded signature approval.',
      };
    }

    if (verification.state === 'VALID') {
      return {
        signatureKind: 'CERTIFICATE' as const,
        state: 'VALID' as const,
        subject: verification.subject,
        thumbprintSha256: verification.thumbprintSha256,
        message: approval.signatureMethod === 'CERTIFICATE' ? `${verification.message} Its trusted timestamp is ${(approval.certificateEvidence as { timestampAt: string }).timestampAt}.` : verification.message,
      };
    }

    return {
      signatureKind: 'VISUAL' as const,
      state: 'NOT_CERTIFICATE_SIGNED' as const,
      subject: null,
      thumbprintSha256: approval.signatureSpecimenSha256,
      message: approval.paperOriginal ? `The stored file is unchanged. The signed and stamped paper original is the legal copy: ${approval.paperOriginal}` : 'D08 image signature, firm seal, and canonical report bytes verified intact (visual image approval; no PAdES certificate configured).',
    };
  });
}

/**
 * Assembles the final five-part deliverable release bundle from the signature authorized by the Partner.
 */
export async function assembleAuditBundle(actorId: string, engagementId: string, input: unknown) {
  parseOrThrow(assembleAuditBundleSchema, input);
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

  const engagement = await db.engagement.findUnique({
    where: { id: idParsed.data },
    select: { firmId: true, clientId: true },
  });
  const approval = engagement ? await authorizedReportFilter(db, { ...engagement, engagementId: idParsed.data }) : null;
  if (!approval) {
    throw new UiError(409, 'PARTNER_IMAGE_APPROVAL_MISSING', 'Sign the audit report before assembling the final five-part bundle.');
  }

  return issueAuditRelease(actorId, idParsed.data, {
    signatureApprovalId: approval.id,
    expectedSignedReportSha256: approval.signedReportSha256,
    requestKey: randomUUID(),
  });
}

async function lockArchivedEngagement(tx: Prisma.TransactionClient, engagementId: string) {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
  const engagement = await tx.engagement.findUnique({
    where: { id: idParsed.data },
    select: { id: true, firmId: true, clientId: true, state: true },
  });
  if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
  if (engagement.state !== 'ARCHIVED_READ_ONLY') {
    throw new UiError(409, 'state.conflict', `Supplementary archive amendments require ARCHIVED_READ_ONLY state (current: ${engagement.state})`);
  }
  return engagement;
}

/**
 * Creates a linked post-archive supplementary record request without mutating the frozen original archive.
 */
export async function requestArchiveAmendment(actorId: string, engagementId: string, input: unknown) {
  const body = parseOrThrow(requestArchiveAmendmentSchema, input);

  return db.$transaction(async (tx) => {
    const engagement = await lockArchivedEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    try {
      await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
      await requireStaffRole(tx, actorId, ['REVIEWER', 'APPROVER'], 'REQUEST_ARCHIVE_AMENDMENT', scope);
    } catch (err) {
      throw new UiError(403, 'access.denied', err instanceof Error ? err.message : 'Authorization failed');
    }

    await requireCommittedAuditFreeze(tx, scope);
    const amendment = await tx.auditArchiveAmendment.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        reason: body.reason,
        requestedByUserId: actorId,
      },
      select: { id: true, engagementId: true, reason: true, requestedByUserId: true, requestedAt: true },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_ARCHIVE_AMENDMENT_REQUESTED',
        payload: { amendmentId: amendment.id, reason: amendment.reason },
      },
    });

    return amendment;
  });
}

async function requireAmendmentPartner(tx: Prisma.TransactionClient, amendmentId: string, actorId: string, action: string) {
  const idParsed = uuid.safeParse(amendmentId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid amendment ID');
  const existing = await tx.auditArchiveAmendment.findUnique({
    where: { id: idParsed.data },
    select: { id: true, firmId: true, clientId: true, engagementId: true, requestedByUserId: true },
  });
  if (!existing) throw new UiError(404, 'not.found', 'Archive amendment request not found');
  await lockArchivedEngagement(tx, existing.engagementId);

  const scope: Scope = { firmId: existing.firmId, clientId: existing.clientId, engagementId: existing.engagementId };
  const now = new Date();
  try {
    await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope, now);
    await requireStaffRole(tx, actorId, ['APPROVER'], action, scope);
  } catch (err) {
    throw new UiError(403, 'access.denied', err instanceof Error ? err.message : 'Authorization failed');
  }
  const [user, partner] = await Promise.all([
    tx.user.findUnique({ where: { id: actorId }, select: { active: true, role: true } }),
    partnerAssignmentAt(tx, scope, actorId, now),
  ]);
  if (!user?.active || user.role !== 'APPROVER' || !partner) {
    throw new UiError(403, 'access.denied', 'An active Engagement Partner assignment is required.');
  }
  const freeze = await requireCommittedAuditFreeze(tx, scope);
  return { ...existing, freeze };
}

/**
 * Independently approves a post-archive supplementary record request by an Engagement Partner
 * distinct from the requester (`M4-08`).
 */
export async function approveArchiveAmendment(actorId: string, amendmentId: string) {
  return db.$transaction(async (tx) => {
    const amendment = await requireAmendmentPartner(tx, amendmentId, actorId, 'APPROVE_ARCHIVE_AMENDMENT');
    if (amendment.requestedByUserId === actorId) {
      throw new UiError(409, 'AMENDMENT_SELF_APPROVAL_FORBIDDEN', 'Archive amendment approval must be independent of the requester.');
    }
    const existingEvents = await tx.auditArchiveAmendmentEvent.findMany({
      where: { amendmentId: amendment.id },
      select: { kind: true },
    });
    if (existingEvents.some((e) => e.kind === 'APPROVED')) {
      throw new UiError(409, 'state.conflict', 'This supplementary record request is already approved.');
    }

    const event = await tx.auditArchiveAmendmentEvent.create({
      data: {
        id: randomUUID(),
        firmId: amendment.firmId,
        clientId: amendment.clientId,
        engagementId: amendment.engagementId,
        amendmentId: amendment.id,
        kind: 'APPROVED',
        actorUserId: actorId,
      },
      select: { id: true, amendmentId: true, kind: true, actorUserId: true, occurredAt: true },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: amendment.engagementId,
        actorId,
        action: 'AUDIT_ARCHIVE_AMENDMENT_APPROVED',
        payload: { amendmentId: amendment.id, eventId: event.id },
      },
    });

    return event;
  });
}

/**
 * Closes an approved post-archive supplementary record request while leaving the original archive immutable.
 */
export async function closeArchiveAmendment(actorId: string, amendmentId: string) {
  return db.$transaction(async (tx) => {
    const amendment = await requireAmendmentPartner(tx, amendmentId, actorId, 'CLOSE_ARCHIVE_AMENDMENT');
    const existingEvents = await tx.auditArchiveAmendmentEvent.findMany({
      where: { amendmentId: amendment.id },
      select: { kind: true },
    });
    if (!existingEvents.some((e) => e.kind === 'APPROVED')) {
      throw new UiError(409, 'state.conflict', 'Approve the supplementary record request before closing it.');
    }
    if (existingEvents.some((e) => e.kind === 'CLOSED')) {
      throw new UiError(409, 'state.conflict', 'This supplementary record request is already closed.');
    }

    const event = await tx.auditArchiveAmendmentEvent.create({
      data: {
        id: randomUUID(),
        firmId: amendment.firmId,
        clientId: amendment.clientId,
        engagementId: amendment.engagementId,
        amendmentId: amendment.id,
        kind: 'CLOSED',
        actorUserId: actorId,
      },
      select: { id: true, amendmentId: true, kind: true, actorUserId: true, occurredAt: true },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: amendment.engagementId,
        actorId,
        action: 'AUDIT_ARCHIVE_AMENDMENT_CLOSED',
        payload: { amendmentId: amendment.id, eventId: event.id },
      },
    });

    return event;
  });
}

const supplementaryDocumentSchema = z.strictObject({
  kind: z.enum(['SUPPLEMENTARY', 'REISSUED']),
  title: z.string().trim().min(3).max(200),
  originalArtifactId: uuid,
  originalArtifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
  documentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  byteSize: z.number().int().positive(),
  note: z.string().trim().min(5).max(2000),
});

/**
 * Records a linked supplementary or reissued document reference against an independently
 * approved post-archive amendment while preserving the original frozen archive untouched (`AC-35`).
 */
export async function recordSupplementaryArchiveDocument(
  actorId: string,
  amendmentId: string,
  input: unknown,
) {
  const body = parseOrThrow(supplementaryDocumentSchema, input);
  return db.$transaction(async (tx) => {
    const amendment = await requireAmendmentPartner(tx, amendmentId, actorId, 'ISSUE_SUPPLEMENTARY_DOCUMENT');
    const existingEvents = await tx.auditArchiveAmendmentEvent.findMany({
      where: { amendmentId: amendment.id },
      select: { kind: true },
    });
    if (!existingEvents.some((e) => e.kind === 'APPROVED')) {
      throw new UiError(409, 'state.conflict', 'Approve the archive amendment before issuing a supplementary or reissued document.');
    }
    if (existingEvents.some((e) => e.kind === 'CLOSED')) {
      throw new UiError(409, 'state.conflict', 'Cannot attach documents to a closed archive amendment.');
    }
    if (body.originalArtifactId !== amendment.freeze.releaseId ||
        body.originalArtifactSha256 !== amendment.freeze.bundleManifestSha256) {
      throw new UiError(409, 'archive.original-mismatch', 'Reference the verified frozen release and its manifest digest.');
    }
    const documentId = randomUUID();
    const auditEvent = await tx.auditEvent.create({
      data: {
        engagementId: amendment.engagementId,
        actorId,
        action: 'AUDIT_ARCHIVE_SUPPLEMENTARY_ISSUED',
        payload: {
          amendmentId: amendment.id,
          documentId,
          kind: body.kind,
          title: body.title,
          originalArtifactId: body.originalArtifactId,
          originalArtifactSha256: body.originalArtifactSha256,
          documentSha256: body.documentSha256,
          byteSize: body.byteSize,
          note: body.note,
        },
      },
      select: { id: true, createdAt: true },
    });
    return {
      documentId,
      auditEventId: auditEvent.id,
      amendmentId: amendment.id,
      engagementId: amendment.engagementId,
      kind: body.kind,
      title: body.title,
      originalArtifactId: body.originalArtifactId,
      originalArtifactSha256: body.originalArtifactSha256,
      documentSha256: body.documentSha256,
      byteSize: body.byteSize,
      issuedAt: auditEvent.createdAt.toISOString(),
    };
  });
}

/**
 * Records an append-only Audit Holding Letter notice summarizing unresolved external
 * confirmation cases for an engagement (`POST /api/ui/engagements/:id/holding-letter/dispatch`).
 */
export async function dispatchHoldingLetter(actorId: string, engagementId: string, input: unknown = {}): Promise<string> {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
  const body = parseOrThrow(dispatchHoldingLetterSchema, input ?? {});
  const requestKey = body.requestKey ?? randomUUID();

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
    const engagement = await tx.engagement.findUnique({
      where: { id: idParsed.data },
      select: {
        id: true, firmId: true, clientId: true, serviceRoute: true, state: true,
        client: { select: { status: true } },
      },
    });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    if (engagement.serviceRoute !== 'FinancialStatementAudit') {
      throw new UiError(409, 'AUDIT_SERVICE_ROUTE_REQUIRED', 'Holding letters require the financial-statement audit route');
    }
    if (engagement.client.status === 'ARCHIVED') {
      throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
    }

    const holds = await tx.engagementHold.count({
      where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, releasedAt: null },
    });
    if (holds > 0) {
      throw new UiError(409, 'ENGAGEMENT_HELD', 'Resolve active engagement holds before recording a holding letter');
    }

    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    try {
      await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
      await requireStaffRole(tx, actorId, ['REVIEWER', 'APPROVER'], 'DISPATCH_HOLDING_LETTER', scope);
    } catch (err) {
      throw new UiError(403, 'access.denied', err instanceof Error ? err.message : 'Authorization failed');
    }

    const existing = await tx.auditHoldingLetter.findUnique({
      where: { firmId_engagementId_requestKey: { firmId: engagement.firmId, engagementId: engagement.id, requestKey } },
      select: { id: true, issuedByUserId: true },
    });
    if (existing) {
      if (existing.issuedByUserId !== actorId) {
        throw new UiError(409, 'idempotency.conflict', 'Holding letter request key belongs to a different user.');
      }
      return existing.id;
    }

    if (engagement.state === 'COMPLIANCE_COUNTDOWN' || engagement.state === 'ARCHIVED_READ_ONLY' ||
        await hasIssuedAuditRelease(tx, scope)) {
      throw new UiError(409, 'HOLDING_LETTER_FROZEN', 'Holding letters cannot be recorded after release.');
    }
    const snapshot = await fieldworkCompletionSnapshot(tx, scope);
    if (snapshot.confirmationListTruncated) throw new UiError(409, 'HOLDING_LETTER_INCOMPLETE');
    if (snapshot.openConfirmations === 0) {
      throw new UiError(409, 'HOLDING_LETTER_NOT_REQUIRED', 'No outstanding external confirmations require a holding letter.');
    }

    // The engagement lock serializes unkeyed retries. Explicit request keys retain their own receipts.
    if (!body.requestKey) {
      const latest = await tx.auditHoldingLetter.findFirst({
        where: scope, orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        select: { id: true, confirmationCaseIds: true },
      });
      if (latest && coversOutstandingCases(latest.confirmationCaseIds, snapshot.outstandingConfirmationIds)) return latest.id;
    }
    await requireAssemblyWindow(tx, scope, engagement.state);
    const contentSha256 = holdingNoticeDigest(engagement.id, snapshot.outstandingConfirmationIds);

    const letter = await tx.auditHoldingLetter.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        deliverableId: randomUUID(),
        outstandingCount: snapshot.openConfirmations,
        confirmationCaseIds: snapshot.outstandingConfirmationIds,
        contentSha256,
        issuedByUserId: actorId,
        requestKey,
      },
      select: { id: true },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_HOLDING_LETTER_RECORDED',
        payload: {
          holdingLetterId: letter.id,
          outstandingCount: snapshot.openConfirmations,
          contentSha256,
        },
      },
    });

    return letter.id;
  });
}

async function loadReleaseBundleArchive(tx: Prisma.TransactionClient, bundleId: string) {
  const release = await tx.auditDeliverableRelease.findUnique({
    where: { id: bundleId },
    select: auditBundleSelection,
  });
  if (!release) throw new UiError(404, 'not.found', 'Deliverable bundle not found.');

  const built = buildAuditBundleZip(release);
  return { release, built };
}

/**
 * Downloads the deterministic five-part final audit deliverable ZIP bundle for an
 * authorized staff member (`ENGAGEMENT_READ` on the bundle's engagement).
 */
export async function downloadDeliverableBundleForStaff(actorId: string, bundleId: string) {
  const idParsed = uuid.safeParse(bundleId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid bundle ID');

  return db.$transaction(async (tx) => {
    const { release, built } = await loadReleaseBundleArchive(tx, idParsed.data);
    const scope: Scope = { firmId: release.firmId, clientId: release.clientId, engagementId: release.engagementId };
    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, user: { active: true } },
      select: { userId: true },
    });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Deliverable bundle is outside your authorized scope.');
    }
    return built;
  });
}

/**
 * Downloads the deterministic five-part final audit deliverable ZIP bundle for an
 * authenticated portal user with an active grant on the bundle's engagement.
 */
export async function downloadDeliverableBundleForPortal(portalToken: string, bundleId: string) {
  const idParsed = uuid.safeParse(bundleId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid bundle ID');

  return portalReleasedBundleSnapshot(portalToken, async (tx, grants) => {
    const { release, built } = await loadReleaseBundleArchive(tx, idParsed.data);
    const grant = grants.find(
      (g) => g.firmId === release.firmId && g.clientId === release.clientId && g.engagementId === release.engagementId,
    );
    if (!grant) {
      throw new UiError(403, 'scope.denied', 'Deliverable bundle is unavailable for this portal session.');
    }
    return built;
  });
}

/**
 * Records a portal user's receipt acknowledgment against exact ZIP + manifest SHA-256 hashes
 * (`POST /api/ui/portal/bundles/:id/acknowledge`).
 */
export async function acknowledgePortalBundle(portalToken: string, bundleId: string, input: unknown): Promise<string> {
  const idParsed = uuid.safeParse(bundleId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid bundle ID');
  const body = parseOrThrow(acknowledgePortalBundleSchema, input);

  return portalReleasedBundleSnapshot(portalToken, async (tx, grants, session) => {
    const { release, built } = await loadReleaseBundleArchive(tx, idParsed.data);
    const grant = grants.find(
      (g) => g.firmId === release.firmId && g.clientId === release.clientId && g.engagementId === release.engagementId,
    );
    if (!grant) {
      throw new UiError(403, 'scope.denied', 'Bundle acknowledgment is unavailable for this portal session.');
    }

    if (built.sha256 !== body.contentSha256 || release.bundleManifestSha256 !== body.manifestSha256) {
      throw new UiError(409, 'revision.stale', 'Bundle hashes do not match the current released deliverable bundle.');
    }

    const existing = await tx.portalBundleAcknowledgment.findUnique({
      where: {
        firmId_bundleId_portalUserId: {
          firmId: release.firmId,
          bundleId: release.id,
          portalUserId: session.portalUserId,
        },
      },
      select: { id: true, contentSha256: true, manifestSha256: true },
    });
    if (existing) {
      if (existing.contentSha256 !== body.contentSha256 || existing.manifestSha256 !== body.manifestSha256) {
        throw new UiError(409, 'idempotency.conflict', 'This bundle has already been acknowledged with different hashes.');
      }
      return existing.id;
    }

    const ack = await tx.portalBundleAcknowledgment.create({
      data: {
        id: randomUUID(),
        firmId: release.firmId,
        clientId: release.clientId,
        engagementId: release.engagementId,
        bundleId: release.id,
        portalUserId: session.portalUserId,
        contentSha256: body.contentSha256,
        manifestSha256: body.manifestSha256,
      },
      select: { id: true },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: release.engagementId,
        actorKind: 'PORTAL',
        actorId: session.portalUserId,
        action: 'PORTAL_BUNDLE_ACKNOWLEDGED',
        payload: {
          bundleId: release.id,
          acknowledgmentId: ack.id,
          contentSha256: body.contentSha256,
          manifestSha256: body.manifestSha256,
        },
      },
    });

    return ack.id;
  });
}

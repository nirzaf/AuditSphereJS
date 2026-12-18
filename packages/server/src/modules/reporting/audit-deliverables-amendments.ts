import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { partnerAssignmentAt } from '../governance/public.js';
import { approveReportSignature, issueAuditRelease } from './audit-release.js';

const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');

export const assembleAuditBundleSchema = z.strictObject({
  statementsReviewed: z.literal(true),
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
export async function signAuditDeliverable(actorId: string, deliverableId: string) {
  const idParsed = uuid.safeParse(deliverableId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid deliverable ID');

  const opinion = await db.auditOpinionRecord.findUnique({
    where: { id: idParsed.data },
    select: { id: true, engagementId: true, reportDigest: true },
  });
  if (!opinion) throw new UiError(404, 'not.found', 'Audit report deliverable not found');

  return approveReportSignature(actorId, opinion.engagementId, {
    opinionRecordId: opinion.id,
    expectedReportSha256: opinion.reportDigest,
    requestKey: randomUUID(),
  });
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

    if (!reportValid || !signedValid || !specimenValid) {
      return {
        signatureKind: 'VISUAL' as const,
        state: 'ALTERED' as const,
        subject: null,
        thumbprintSha256: approval.signedReportSha256,
        message: 'Stored deliverable bytes or specimen hashes no longer match the recorded signature approval.',
      };
    }

    return {
      signatureKind: 'VISUAL' as const,
      state: 'NOT_CERTIFICATE_SIGNED' as const,
      subject: null,
      thumbprintSha256: approval.signatureSpecimenSha256,
      message: 'D08 image signature, firm seal, and canonical report bytes verified intact (visual image approval; no PAdES certificate configured).',
    };
  });
}

/**
 * Assembles the final five-part deliverable release bundle from the latest verified Partner signature approval.
 */
export async function assembleAuditBundle(actorId: string, engagementId: string, input: unknown) {
  parseOrThrow(assembleAuditBundleSchema, input);
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

  const approval = await db.auditReportSignatureApproval.findFirst({
    where: { engagementId: idParsed.data },
    orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, signedReportSha256: true },
  });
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
  return existing;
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

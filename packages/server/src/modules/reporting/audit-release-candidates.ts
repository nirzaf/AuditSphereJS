import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { partnerAssignmentAt, requireCurrentCompletionPlan } from '../governance/public.js';
import { criticalConfirmationCompletionEvidence } from '../fieldwork/public.js';
import { issueAuditRelease } from './audit-release.js';

const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const MAX_RELEASE_CHECKPOINT_BYTES = 7_000_000;

export const createReleaseCandidateSchema = z.strictObject({
  packageId: uuid,
});

export const verifyReleaseCheckpointSchema = z.strictObject({
  expectedCandidateRevision: z.number().int().min(1),
  authorizedReleaseKey: z.string().trim().min(1).max(200),
  manifestDigest: sha,
  manifestBytesBase64: z.string().min(1),
});

export const issueReleaseCandidateSchema = z.strictObject({
  expectedRevision: z.number().int().min(1),
  manifestDigest: sha,
  releaseKey: z.string().trim().min(1).max(200),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

/**
 * Prepares a persistent release candidate bound to an engagement's reviewed FinancialPackage
 * (`POST /api/ui/engagements/:id/completion/release-candidate`).
 */
export async function createReleaseCandidate(actorId: string, engagementId: string, input: unknown): Promise<string> {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
  const body = parseOrThrow(createReleaseCandidateSchema, input);

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
    const engagement = await tx.engagement.findUnique({
      where: { id: idParsed.data },
      select: {
        id: true, firmId: true, clientId: true, serviceRoute: true, state: true,
        currency: true, periodStart: true, periodEnd: true, serviceProfileId: true,
        client: { select: { status: true } },
      },
    });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    if (engagement.serviceRoute !== 'FinancialStatementAudit') {
      throw new UiError(409, 'AUDIT_SERVICE_ROUTE_REQUIRED', 'Release candidates require the financial-statement audit route');
    }
    if (engagement.client.status === 'ARCHIVED') {
      throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
    }
    const holds = await tx.engagementHold.count({
      where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, releasedAt: null },
    });
    if (holds > 0) {
      throw new UiError(409, 'ENGAGEMENT_HELD', 'Resolve active engagement holds before preparing a release candidate');
    }

    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    try {
      await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
      await requireStaffRole(tx, actorId, ['REVIEWER', 'APPROVER'], 'CREATE_RELEASE_CANDIDATE', scope);
    } catch (err) {
      throw new UiError(403, 'access.denied', err instanceof Error ? err.message : 'Authorization failed');
    }

    const pkg = await tx.financialPackage.findFirst({
      where: { id: body.packageId, build: scope },
      select: {
        id: true,
        calculationHash: true,
        packageDecisions: { orderBy: [{ sequence: 'desc' }], take: 1, select: { sequence: true } },
      },
    });
    if (!pkg) {
      throw new UiError(404, 'not.found', 'Financial package not found in engagement scope.');
    }

    await requireCurrentCompletionPlan(tx, engagement, actorId);
    const targetRevision = pkg.packageDecisions[0]?.sequence ?? 1;
    const [opinion, sigApproval, scanVerif] = await Promise.all([
      tx.auditOpinionRecord.findFirst({
        where: scope,
        orderBy: [{ version: 'desc' }],
        select: { id: true, reportDigest: true, version: true },
      }),
      tx.auditReportSignatureApproval.findFirst({
        where: scope,
        orderBy: [{ approvedAt: 'desc' }],
        select: { id: true, signedReportSha256: true },
      }),
      tx.nativeRepresentationScanVerification.findFirst({
        where: { ...scope, reviewed: true },
        orderBy: [{ verifiedAt: 'desc' }],
        select: { id: true, scanSha256: true },
      }),
    ]);

    const manifestPayload = {
      schemaVersion: 'release-candidate-manifest.v1',
      firmId: engagement.firmId,
      clientId: engagement.clientId,
      engagementId: engagement.id,
      packageId: pkg.id,
      targetRevision,
      calculationHash: pkg.calculationHash,
      opinionId: opinion?.id ?? null,
      reportDigest: opinion?.reportDigest ?? null,
      signatureApprovalId: sigApproval?.id ?? null,
      signedReportSha256: sigApproval?.signedReportSha256 ?? null,
      scanVerificationId: scanVerif?.id ?? null,
    };
    const manifestDigest = sha256Hex(JSON.stringify(manifestPayload));
    const preflightReady = Boolean(opinion && sigApproval && scanVerif);

    const candidate = await tx.auditReleaseCandidate.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        financialPackageId: pkg.id,
        targetKind: 'FINANCIAL_PACKAGE',
        targetRevision,
        revision: 1,
        status: 'READY',
        manifestDigest,
        preflightReady,
        createdByUserId: actorId,
      },
      select: { id: true },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_RELEASE_CANDIDATE_CREATED',
        payload: {
          candidateId: candidate.id,
          packageId: pkg.id,
          manifestDigest,
          preflightReady,
        },
      },
    });

    return candidate.id;
  });
}

/**
 * Reads a persisted release candidate matching `decodeRelease` in
 * `apps/ui/src/app/features/audit/records.ts`.
 */
export async function getReleaseCandidate(actorId: string, candidateId: string) {
  const idParsed = uuid.safeParse(candidateId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid release candidate ID');

  return db.$transaction(async (tx) => {
    const candidate = await tx.auditReleaseCandidate.findUnique({
      where: { id: idParsed.data },
      include: { checkpoints: { orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }], take: 1 } },
    });
    if (!candidate) throw new UiError(404, 'not.found', 'Release candidate not found.');

    const scope: Scope = {
      firmId: candidate.firmId,
      clientId: candidate.clientId,
      engagementId: candidate.engagementId,
    };
    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, user: { active: true } },
      select: { userId: true },
    });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'The release candidate is not available in your authorized scope.');
    }

    const [sigApproval, scanVerif, confirmations] = await Promise.all([
      tx.auditReportSignatureApproval.findFirst({
        where: scope,
        orderBy: [{ approvedAt: 'desc' }],
        select: { id: true, signedReportSha256: true },
      }),
      tx.nativeRepresentationScanVerification.findFirst({
        where: { ...scope, reviewed: true },
        orderBy: [{ verifiedAt: 'desc' }],
        select: { id: true },
      }),
      candidate.status === 'ISSUED' ? null : criticalConfirmationCompletionEvidence(tx, scope),
    ]);

    const latestCheckpoint = candidate.checkpoints[0] ?? null;
    const checkpointMatches = Boolean(latestCheckpoint && latestCheckpoint.manifestDigest === candidate.manifestDigest);

    return {
      id: candidate.id,
      status: candidate.status,
      targetKind: candidate.targetKind,
      targetRevision: candidate.targetRevision,
      revision: candidate.revision,
      manifestDigest: candidate.manifestDigest,
      createdAt: candidate.createdAt.toISOString(),
      checkpoint: checkpointMatches
        ? { state: 'VERIFIED', detail: `Checkpoint verified against ${candidate.manifestDigest.slice(0, 12)}.` }
        : { state: 'PENDING', detail: 'Verify the exact release manifest bytes and authorize the checkpoint.' },
      attestation: scanVerif
        ? { state: 'VERIFIED', detail: 'Verified signed Letter of Representation in place.' }
        : { state: 'PENDING', detail: 'Signed Letter of Representation verification is still pending.' },
      lineage: sigApproval
        ? { state: 'VERIFIED', detail: `Signed report ${sigApproval.signedReportSha256.slice(0, 12)} linked to financial package.` }
        : { state: 'PENDING', detail: 'Partner signature approval is required to bind lineage.' },
      preflightReady: Boolean(candidate.preflightReady && sigApproval && scanVerif && !confirmations?.unresolvedCriticalCount),
    };
  });
}

/**
 * Verifies exact manifest bytes against the candidate digest and records an append-only
 * `AuditReleaseCheckpoint` (`POST /api/ui/releases/:id/checkpoint`), returning the checkpoint ID.
 */
export async function verifyReleaseCheckpoint(actorId: string, candidateId: string, input: unknown): Promise<string> {
  const idParsed = uuid.safeParse(candidateId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid release candidate ID');
  const body = parseOrThrow(verifyReleaseCheckpointSchema, input);

  const decodedBytes = Buffer.from(body.manifestBytesBase64, 'base64');
  if (decodedBytes.byteLength < 1 || decodedBytes.byteLength > MAX_RELEASE_CHECKPOINT_BYTES) {
    throw new UiError(400, 'request.invalid', 'Manifest bytes are empty or exceed the 7 MB limit.');
  }
  const actualDigest = sha256Hex(decodedBytes);
  if (actualDigest !== body.manifestDigest) {
    throw new UiError(409, 'CHECKPOINT_DIGEST_MISMATCH', 'Uploaded manifest bytes do not match the declared SHA-256 digest.');
  }

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "AuditReleaseCandidate" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
    const candidate = await tx.auditReleaseCandidate.findUnique({
      where: { id: idParsed.data },
    });
    if (!candidate) throw new UiError(404, 'not.found', 'Release candidate not found.');
    if (candidate.status !== 'READY') {
      throw new UiError(409, 'state.conflict', `Release candidate is already ${candidate.status}.`);
    }
    if (candidate.revision !== body.expectedCandidateRevision) {
      throw new UiError(409, 'revision.stale', 'Release candidate revision is stale; refresh before recording a checkpoint.');
    }
    if (candidate.manifestDigest !== actualDigest) {
      throw new UiError(409, 'CHECKPOINT_DIGEST_MISMATCH', 'Uploaded manifest bytes do not match the release candidate manifest digest.');
    }

    const scope: Scope = { firmId: candidate.firmId, clientId: candidate.clientId, engagementId: candidate.engagementId };
    const now = new Date();
    try {
      await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope, now);
      await requireStaffRole(tx, actorId, ['APPROVER'], 'VERIFY_RELEASE_CHECKPOINT', scope);
    } catch (err) {
      throw new UiError(403, 'access.denied', err instanceof Error ? err.message : 'Authorization failed');
    }
    const partner = await partnerAssignmentAt(tx, scope, actorId, now);
    if (!partner) {
      throw new UiError(403, 'access.denied', 'An active Engagement Partner assignment is required to authorize checkpoints.');
    }

    const requestKey = randomUUID();
    const checkpoint = await tx.auditReleaseCheckpoint.create({
      data: {
        id: randomUUID(),
        firmId: candidate.firmId,
        clientId: candidate.clientId,
        engagementId: candidate.engagementId,
        candidateId: candidate.id,
        candidateRevision: candidate.revision,
        manifestDigest: actualDigest,
        manifestByteCount: decodedBytes.byteLength,
        state: 'VERIFIED',
        authorizedByUserId: actorId,
        requestKey,
      },
      select: { id: true },
    });

    await tx.auditReleaseCandidate.update({
      where: { id: candidate.id },
      data: {
        revision: candidate.revision + 1,
        preflightReady: true,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: candidate.engagementId,
        actorId,
        action: 'AUDIT_RELEASE_CHECKPOINT_VERIFIED',
        payload: {
          candidateId: candidate.id,
          checkpointId: checkpoint.id,
          manifestDigest: actualDigest,
          byteCount: decodedBytes.byteLength,
          authorizedReleaseKey: body.authorizedReleaseKey,
        },
      },
    });

    return checkpoint.id;
  });
}

/**
 * Issues a verified release candidate into the authoritative `AuditDeliverableRelease` gate
 * (`POST /api/ui/releases/:id/issue`), returning the release ID.
 */
export async function issueReleaseCandidate(actorId: string, candidateId: string, input: unknown): Promise<string> {
  const idParsed = uuid.safeParse(candidateId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid release candidate ID');
  const body = parseOrThrow(issueReleaseCandidateSchema, input);

  const preflight = await db.$transaction(async (tx) => {
    const candidate = await tx.auditReleaseCandidate.findUnique({
      where: { id: idParsed.data },
      include: { checkpoints: { orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }], take: 1 } },
    });
    if (!candidate) throw new UiError(404, 'not.found', 'Release candidate not found.');
    const scope: Scope = { firmId: candidate.firmId, clientId: candidate.clientId, engagementId: candidate.engagementId };
    try {
      await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
      await requireStaffRole(tx, actorId, ['APPROVER'], 'ISSUE_RELEASE_CANDIDATE', scope);
    } catch (err) {
      throw new UiError(403, 'access.denied', err instanceof Error ? err.message : 'Authorization failed');
    }

    if (candidate.status === 'ISSUED' && candidate.releaseId) {
      return { alreadyIssuedReleaseId: candidate.releaseId, candidate, scope, approval: null, existingRelease: null };
    }
    if (candidate.status !== 'READY') {
      throw new UiError(409, 'state.conflict', `Release candidate is in state ${candidate.status}.`);
    }
    if (candidate.revision !== body.expectedRevision) {
      throw new UiError(409, 'revision.stale', 'Release candidate revision is stale; refresh before issuing.');
    }
    if (candidate.manifestDigest !== body.manifestDigest) {
      throw new UiError(409, 'CHECKPOINT_DIGEST_MISMATCH', 'Manifest digest does not match the release candidate.');
    }
    const checkpoint = candidate.checkpoints[0] ?? null;
    if (!checkpoint || checkpoint.state !== 'VERIFIED' || checkpoint.manifestDigest !== candidate.manifestDigest) {
      throw new UiError(409, 'CHECKPOINT_NOT_VERIFIED', 'Verify and read back a release checkpoint before issuing.');
    }

    const [approval, existingRelease] = await Promise.all([
      tx.auditReportSignatureApproval.findFirst({
        where: scope,
        orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
        select: { id: true, signedReportSha256: true },
      }),
      tx.auditDeliverableRelease.findFirst({
        where: scope,
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      }),
    ]);

    return { alreadyIssuedReleaseId: null, candidate, scope, approval, existingRelease };
  });

  if (preflight.alreadyIssuedReleaseId) return preflight.alreadyIssuedReleaseId;

  let resolvedReleaseId = preflight.existingRelease?.id ?? null;
  if (!resolvedReleaseId) {
    if (!preflight.approval) {
      throw new UiError(409, 'PARTNER_IMAGE_APPROVAL_MISSING', 'Sign the audit report before issuing a release.');
    }
    const released = await issueAuditRelease(actorId, preflight.candidate.engagementId, {
      signatureApprovalId: preflight.approval.id,
      expectedSignedReportSha256: preflight.approval.signedReportSha256,
      requestKey: randomUUID(),
    });
    resolvedReleaseId = released.id;
  }

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "AuditReleaseCandidate" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
    const latest = await tx.auditReleaseCandidate.findUnique({
      where: { id: idParsed.data },
      select: { id: true, revision: true, status: true, engagementId: true },
    });
    if (!latest || latest.status !== 'READY' || latest.revision !== body.expectedRevision) {
      throw new UiError(409, 'revision.stale', 'Release candidate changed concurrently; refresh and retry.');
    }
    await tx.auditReleaseCandidate.update({
      where: { id: latest.id },
      data: {
        status: 'ISSUED',
        revision: latest.revision + 1,
        releaseId: resolvedReleaseId,
        issuedAt: new Date(),
      },
    });
    await tx.auditEvent.create({
      data: {
        engagementId: latest.engagementId,
        actorId,
        action: 'AUDIT_RELEASE_CANDIDATE_ISSUED',
        payload: {
          candidateId: latest.id,
          releaseId: resolvedReleaseId,
          releaseKey: body.releaseKey,
        },
      },
    });
  });

  return resolvedReleaseId;
}

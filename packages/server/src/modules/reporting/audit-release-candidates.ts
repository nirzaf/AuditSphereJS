import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { completionPlan, partnerAssignmentAt, requireCurrentCompletionPlan } from '../governance/public.js';
import { confirmationOpinionBlocker } from './confirmation-opinion.js';
import { authorizedReportFilter, issueAuditRelease } from './audit-release.js';
import { opinionsSinceReturn } from './partner-return.js';
import { statementsApprovalBlocker } from './report-evidence.js';

const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const releaseKeySchema = z.string().trim().min(1).max(200).refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value));
const MAX_RELEASE_CHECKPOINT_BYTES = 7_000_000;

export const createReleaseCandidateSchema = z.strictObject({
  packageId: uuid,
});

export const verifyReleaseCheckpointSchema = z.strictObject({
  expectedCandidateRevision: z.number().int().min(1),
  authorizedReleaseKey: releaseKeySchema,
  manifestDigest: sha,
  manifestBytesBase64: z.string().min(1),
});

export const issueReleaseCandidateSchema = z.strictObject({
  expectedRevision: z.number().int().min(1),
  manifestDigest: sha,
  releaseKey: releaseKeySchema,
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

// Keep the v1 property order stable. The checkpoint authenticates the serialized bytes.
async function currentManifest(tx: Prisma.TransactionClient, scope: Scope, stage: string) {
  const pkg = await tx.financialPackage.findFirst({
    where: { build: scope },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      calculationHash: true,
      packageDecisions: { orderBy: [{ sequence: 'desc' }], take: 1, select: { sequence: true } },
    },
  });
  if (!pkg) return null;

  const targetRevision = pkg.packageDecisions[0]?.sequence ?? 1;
  const authorized = stage === 'DELIVERABLE_RELEASE' ? await authorizedReportFilter(tx, scope) : {};
  const sinceReturn = await opinionsSinceReturn(tx, scope);
  const [opinion, sigApproval, scanVerif] = await Promise.all([
    tx.auditOpinionRecord.findFirst({
      where: { ...scope, ...sinceReturn },
      orderBy: [{ version: 'desc' }],
      select: { id: true, reportDigest: true, version: true },
    }),
    authorized ? tx.auditReportSignatureApproval.findFirst({
      where: { ...scope, opinionRecord: sinceReturn, ...authorized },
      orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, opinionRecordId: true, reportSha256: true, signedReportSha256: true },
    }) : null,
    tx.nativeRepresentationScanVerification.findFirst({
      where: { ...scope, reviewed: true },
      orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, scanSha256: true },
    }),
  ]);

  const manifestPayload = {
    schemaVersion: 'release-candidate-manifest.v1',
    firmId: scope.firmId,
    clientId: scope.clientId,
    engagementId: scope.engagementId,
    packageId: pkg.id,
    targetRevision,
    calculationHash: pkg.calculationHash,
    opinionId: opinion?.id ?? null,
    reportDigest: opinion?.reportDigest ?? null,
    signatureApprovalId: sigApproval?.id ?? null,
    signedReportSha256: sigApproval?.signedReportSha256 ?? null,
    scanVerificationId: scanVerif?.id ?? null,
  };
  const manifestText = JSON.stringify(manifestPayload), manifestDigest = sha256Hex(manifestText);
  const preflightReady = Boolean(opinion && sigApproval && scanVerif && !await statementsApprovalBlocker(tx, scope) &&
    sigApproval.opinionRecordId === opinion.id && sigApproval.reportSha256 === opinion.reportDigest);

  return { pkg, targetRevision, manifestText, manifestDigest, preflightReady, sigApproval, scanVerif };
}

async function lockEngagement(tx: Prisma.TransactionClient, scope: Scope) {
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${scope.engagementId}::uuid FOR UPDATE`;
  return tx.engagement.findUniqueOrThrow({ where: { id: scope.engagementId } });
}

function requireManifest(manifest: Awaited<ReturnType<typeof currentManifest>>, digest: string) {
  if (!manifest || manifest.manifestDigest !== digest) {
    throw new UiError(409, 'CHECKPOINT_DIGEST_MISMATCH', 'Release evidence changed. Prepare a new candidate.');
  }
  return manifest;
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

    await requireCurrentCompletionPlan(tx, engagement, actorId);
    const manifest = await currentManifest(tx, scope, engagement.state);
    if (!manifest || manifest.pkg.id !== body.packageId) {
      throw new UiError(404, 'not.found', 'Current financial package not found in engagement scope.');
    }
    const { pkg, targetRevision, manifestDigest, preflightReady } = manifest;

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
      include: {
        checkpoints: { orderBy: { candidateRevision: 'desc' }, take: 1 },
        release: { select: { representationScanVerificationId: true, signatureApproval: { select: { signedReportSha256: true } } } },
      },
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

    const issued = candidate.status === 'ISSUED';
    const engagement = issued ? null : await tx.engagement.findUniqueOrThrow({ where: { id: scope.engagementId } });
    const opinion = issued ? null : await tx.auditOpinionRecord.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { opinionType: true } });
    const [manifest, confirmations, plan] = await Promise.all([
      engagement ? currentManifest(tx, scope, engagement.state) : null,
      issued ? null : confirmationOpinionBlocker(tx, scope, opinion?.opinionType ?? null),
      engagement ? completionPlan(tx, engagement, actorId) : null,
    ]);
    const current = issued || (!plan?.blocked && manifest?.manifestDigest === candidate.manifestDigest);
    const sigApproval = issued ? candidate.release?.signatureApproval : manifest?.sigApproval;
    const scanVerif = issued ? candidate.release?.representationScanVerificationId : manifest?.scanVerif;

    const latestCheckpoint = candidate.checkpoints[0] ?? null;
    const checkpointMatches = Boolean(latestCheckpoint?.state === 'VERIFIED' &&
      latestCheckpoint.candidateRevision === candidate.revision - (issued ? 2 : 1) &&
      latestCheckpoint.manifestDigest === candidate.manifestDigest);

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
      lineage: !current
        ? { state: 'PENDING', detail: 'Review current plan and release evidence before issuing.' }
        : sigApproval
        ? { state: 'VERIFIED', detail: `Signed report ${sigApproval.signedReportSha256.slice(0, 12)} linked to financial package.` }
        : { state: 'PENDING', detail: 'Partner signature approval is required to bind lineage.' },
      preflightReady: Boolean(candidate.preflightReady && current && (issued ? sigApproval && scanVerif : manifest?.preflightReady) && !confirmations),
    };
  });
}

/** The exact manifest a Partner reviews and authorizes: which statements, report, signature and letter leave the firm together. */
export async function releaseCandidateManifest(actorId: string, candidateId: string) {
  const { manifestDigest } = await getReleaseCandidate(actorId, candidateId);
  return db.$transaction(async tx => {
    const { firmId, clientId, engagementId } = await tx.auditReleaseCandidate.findUniqueOrThrow({ where: { id: candidateId }, select: { firmId: true, clientId: true, engagementId: true } });
    const scope: Scope = { firmId, clientId, engagementId };
    const { state } = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { state: true } });
    const manifest = await currentManifest(tx, scope, state);
    if (manifest?.manifestDigest !== manifestDigest) throw new UiError(400, 'revision.stale', 'The statements, the report or the letter changed. Prepare a new release candidate.');
    return { text: manifest.manifestText, digest: manifestDigest };
  }, { isolationLevel: 'RepeatableRead' });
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

    const engagement = await lockEngagement(tx, scope);
    await requireCurrentCompletionPlan(tx, engagement, actorId);
    const manifest = requireManifest(await currentManifest(tx, scope, engagement.state), actualDigest);
    const authorizedKeyDigest = sha256Hex(body.authorizedReleaseKey);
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
        authorizedKeyDigest,
        authorizedByUserId: actorId,
        requestKey,
      },
      select: { id: true },
    });

    await tx.auditReleaseCandidate.update({
      where: { id: candidate.id },
      data: {
        revision: candidate.revision + 1,
        preflightReady: manifest.preflightReady,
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
          authorizedKeyDigest,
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

  const digest = sha256Hex(body.releaseKey);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "AuditReleaseCandidate" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
    const candidate = await tx.auditReleaseCandidate.findUnique({
      where: { id: idParsed.data },
      include: { checkpoints: { orderBy: { candidateRevision: 'desc' }, take: 1 } },
    });
    if (!candidate) throw new UiError(404, 'not.found', 'Release candidate not found.');
    const scope: Scope = { firmId: candidate.firmId, clientId: candidate.clientId, engagementId: candidate.engagementId };
    try {
      await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
      await requireStaffRole(tx, actorId, ['APPROVER'], 'ISSUE_RELEASE_CANDIDATE', scope);
    } catch (err) {
      throw new UiError(403, 'access.denied', err instanceof Error ? err.message : 'Authorization failed');
    }

    const engagement = await lockEngagement(tx, scope);
    if (!await partnerAssignmentAt(tx, scope, actorId, new Date())) {
      throw new UiError(403, 'access.denied', 'An active Engagement Partner assignment is required.');
    }
    const issued = candidate.status === 'ISSUED';
    if (!issued && candidate.status !== 'READY') {
      throw new UiError(409, 'state.conflict', 'This candidate is unavailable for issue.');
    }
    if (candidate.revision !== body.expectedRevision + (issued ? 1 : 0)) {
      throw new UiError(409, 'revision.stale', 'Release candidate revision is stale.');
    }
    if (candidate.manifestDigest !== body.manifestDigest) {
      throw new UiError(409, 'CHECKPOINT_DIGEST_MISMATCH', 'Manifest digest does not match the release candidate.');
    }
    const checkpoint = candidate.checkpoints[0];
    if (!checkpoint || checkpoint.state !== 'VERIFIED' || checkpoint.manifestDigest !== candidate.manifestDigest ||
        checkpoint.candidateRevision !== body.expectedRevision - 1) {
      throw new UiError(409, 'CHECKPOINT_NOT_VERIFIED', 'Verify the current release checkpoint before issuing.');
    }

    // Pre-migration evidence is immutable. Compare inside PostgreSQL without returning historical keys.
    const authorized = checkpoint.authorizedKeyDigest !== null
      ? checkpoint.authorizedKeyDigest === digest
      : (await tx.$queryRaw<{ ok: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM "AuditEvent"
            WHERE "engagementId" = ${scope.engagementId}::uuid AND action = 'AUDIT_RELEASE_CHECKPOINT_VERIFIED'
              AND payload->>'candidateId' = ${candidate.id} AND payload->>'checkpointId' = ${checkpoint.id}
              AND payload->>'manifestDigest' = ${candidate.manifestDigest}
              AND encode(sha256(convert_to(payload->>'authorizedReleaseKey', 'UTF8')), 'hex') = ${digest}) AS ok`)[0]?.ok;
    const conflict = () => new UiError(409, 'state.conflict', 'Release key is unavailable or does not match the checkpoint.');
    if (!authorized) throw conflict();
    if (issued && candidate.issuedKeyDigest !== null) {
      if (!candidate.releaseId || candidate.issuedKeyDigest !== digest) throw conflict();
      return candidate.releaseId;
    }
    const historical = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM "AuditReleaseCandidate" c JOIN "AuditEvent" e ON e."engagementId" = c."engagementId"
      WHERE c."firmId" = ${scope.firmId}::uuid AND c.status = 'ISSUED' AND c."issuedKeyDigest" IS NULL
        AND e.action = 'AUDIT_RELEASE_CANDIDATE_ISSUED' AND e.payload->>'candidateId' = c.id::text
        AND e.payload->>'releaseId' = c."releaseId"::text
        AND encode(sha256(convert_to(e.payload->>'releaseKey', 'UTF8')), 'hex') = ${digest} LIMIT 2`;
    if (issued) {
      if (!candidate.releaseId || historical.length !== 1 || historical[0]?.id !== candidate.id) throw conflict();
      return candidate.releaseId;
    }

    if (historical.length) throw conflict();
    const manifest = requireManifest(await currentManifest(tx, scope, engagement.state), candidate.manifestDigest);
    if (!manifest.sigApproval) {
      throw new UiError(409, 'PARTNER_IMAGE_APPROVAL_MISSING', 'Sign the audit report before issuing a release.');
    }
    if (await tx.auditDeliverableRelease.findFirst({ where: scope, select: { id: true } })) {
      throw new UiError(409, 'state.conflict', 'A release already exists outside this candidate.');
    }
    const release = await issueAuditRelease(actorId, candidate.engagementId, {
      signatureApprovalId: manifest.sigApproval.id,
      expectedSignedReportSha256: manifest.sigApproval.signedReportSha256,
      requestKey: randomUUID(),
    }, tx);
    if (release.representationScanVerificationId !== manifest.scanVerif?.id) {
      throw new UiError(409, 'CHECKPOINT_DIGEST_MISMATCH', 'Representation evidence changed.');
    }
    try {
      await tx.auditReleaseCandidate.update({
        where: { id: candidate.id },
        data: {
          status: 'ISSUED', revision: candidate.revision + 1, releaseId: release.id,
          issuedAt: release.issuedAt, issuedKeyDigest: digest,
        },
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P2002') throw conflict();
      throw error;
    }
    await tx.auditEvent.create({
      data: {
        engagementId: candidate.engagementId,
        actorId,
        action: 'AUDIT_RELEASE_CANDIDATE_ISSUED',
        payload: { candidateId: candidate.id, releaseId: release.id, issuedKeyDigest: digest },
      },
    });
    return release.id;
  });
}

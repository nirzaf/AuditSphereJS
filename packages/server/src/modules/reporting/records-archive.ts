import { workingPapers } from './archive-records.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  localArchiveCopyStatus,
  archiveEnforcementAttempt,
  complianceArchiveDeadlineView,
} from '../governance/public.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { z } from 'zod';
import { authorizedReportFilter } from './audit-release.js';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { opinionsSinceReturn } from './partner-return.js';

const APPROVED_RECORDS_PROFILE = { profileId: 'FSA_STATUTORY_ARCHIVE', profileVersion: 1 } as const;
const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const releaseEvidence = z.object({ releaseId: uuid, bundleManifestSha256: sha, portalUploadsFrozenAt: z.iso.datetime() });
const lockEvidence = z.object({ finalReleaseTransitionId: uuid });

const createArchiveBodySchema = z.strictObject({
  clientId: uuid,
  engagementId: uuid,
  profileId: z.string().trim().min(1).max(64),
  profileVersion: z.number().int().positive(),
});

const buildManifestBodySchema = z.strictObject({
  commercialBundleId: uuid.nullable(),
  requestKey: uuid,
});

const reviewManifestBodySchema = z.strictObject({
  manifestId: uuid,
  manifestVersion: z.number().int().positive(),
  manifestDigest: sha,
  requestKey: uuid,
});

const exportFileSchema = z.strictObject({
  schemaVersion: z.literal('records-archive-export.v1'),
  firmId: uuid,
  clientId: uuid,
  engagementId: uuid,
  archiveId: uuid,
  releaseId: uuid,
  profileId: z.string().min(1),
  profileVersion: z.number().int().positive(),
  manifestId: uuid,
  manifestVersion: z.number().int().positive(),
  manifestDigest: sha,
  reviewId: uuid,
  reviewedByUserId: uuid,
  reviewedAt: z.string().min(1),
  entries: z.array(z.strictObject({
    ordinal: z.number().int().positive(),
    entryKind: z.string().min(1),
    relativeName: z.string().min(1),
    contentHash: sha,
    byteCount: z.number().int().positive(),
    payloadBase64: z.string().min(1),
  })).min(1),
});

function manifestDigestFor(params: {
  archiveId: string;
  firmId: string;
  clientId: string;
  engagementId: string;
  manifestVersion: number;
  releaseId: string;
  commercialBundleId: string | null;
  entries: readonly { ordinal: number; entryKind: string; relativeName: string; contentHash: string; byteCount: number }[];
}) {
  return sha256Hex(JSON.stringify({
    schemaVersion: 'records-manifest.v1',
    archiveId: params.archiveId,
    firmId: params.firmId,
    clientId: params.clientId,
    engagementId: params.engagementId,
    manifestVersion: params.manifestVersion,
    releaseId: params.releaseId,
    commercialBundleId: params.commercialBundleId,
    entries: params.entries.map((entry) => ({
      ordinal: entry.ordinal,
      entryKind: entry.entryKind,
      relativeName: entry.relativeName,
      contentHash: entry.contentHash,
      byteCount: entry.byteCount,
    })),
  }));
}

function forbidden() {
  return new UiError(403, 'scope.denied', 'The archive is not available in the current scope.');
}

async function authorizeEngagementRead(tx: Prisma.TransactionClient, actor: StaffSessionActor, engagementId: string) {
  const parsedId = uuid.safeParse(engagementId);
  if (!parsedId.success) throw new UiError(400, 'request.invalid', 'Provide a valid engagement ID.');
  const engagement = await tx.engagement.findUnique({
    where: { id: parsedId.data },
    select: { id: true, firmId: true, clientId: true, serviceRoute: true, state: true },
  });
  if (!engagement || engagement.firmId !== actor.firmId) throw forbidden();
  const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
  const [membership, canRead, canLifecycle] = await Promise.all([
    tx.membership.findUnique({
      where: { userId_engagementId: { userId: actor.userId, engagementId: engagement.id } },
      select: { firmId: true, clientId: true, role: true },
    }),
    hasCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope),
    hasCapability(tx, actor.userId, 'LIFECYCLE_COMMAND', scope),
  ]);
  if (!membership || membership.firmId !== actor.firmId || membership.clientId !== engagement.clientId || !canRead) {
    throw forbidden();
  }
  const canManageArchive = canLifecycle && (membership.role === 'APPROVER' || membership.role === 'REVIEWER');
  return { engagement, scope, membership, canManageArchive };
}

async function authorizeArchiveScope(tx: Prisma.TransactionClient, actor: StaffSessionActor, archiveId: string) {
  const parsedId = uuid.safeParse(archiveId);
  if (!parsedId.success) throw new UiError(400, 'request.invalid', 'Provide a valid archive ID.');
  const archive = await tx.recordsArchive.findUnique({
    where: { id: parsedId.data },
    select: { id: true, firmId: true, clientId: true, engagementId: true, releaseId: true, profileId: true, profileVersion: true, status: true, createdAt: true },
  });
  if (!archive || archive.firmId !== actor.firmId) throw forbidden();
  const auth = await authorizeEngagementRead(tx, actor, archive.engagementId);
  return { archive, ...auth };
}

/**
 * Engagement archive handoff read (`GET /api/ui/engagements/:id/archive`).
 * Only released engagements with both a persisted deliverable release and a
 * `RELEASE_FINAL_PACKAGE` transition permit preparing an archive.
 */
export async function getEngagementArchiveHandoff(actor: StaffSessionActor, engagementId: string) {
  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);
    const { engagement, canManageArchive } = await authorizeEngagementRead(tx, actor, engagementId);
    const [archives, release, releaseTransition] = await Promise.all([
      tx.recordsArchive.findMany({
        where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, profileId: true, profileVersion: true, status: true },
      }),
      tx.auditDeliverableRelease.findFirst({
        where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id },
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      }),
      tx.engagementTransition.findFirst({
        where: { engagementId: engagement.id, command: 'RELEASE_FINAL_PACKAGE', fromState: 'DELIVERABLE_RELEASE', toState: 'COMPLIANCE_COUNTDOWN' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      }),
    ]);

    const released = Boolean(release && releaseTransition);
    const mappedArchives = archives.map((row) => ({
      archiveId: row.id,
      profileId: row.profileId,
      profileVersion: row.profileVersion,
      status: row.status === 'BUILT' ? 'MANIFEST_BUILT' : row.status,
    }));

    const hasProfileArchive = archives.some(
      (row) => row.profileId === APPROVED_RECORDS_PROFILE.profileId && row.profileVersion === APPROVED_RECORDS_PROFILE.profileVersion,
    );
    let blockedReason: string | null = null;
    if (!released) {
      blockedReason = 'Complete final deliverable release before preparing a records archive.';
    } else if (!canManageArchive && mappedArchives.length === 0) {
      blockedReason = 'An authorized reviewer or partner is required to prepare a records archive.';
    }

    const canCreate = released && canManageArchive && !hasProfileArchive;
    await requireStaffSession(tx, actor);
    return {
      engagementId: engagement.id,
      clientId: engagement.clientId,
      archives: mappedArchives,
      profiles: canCreate ? [{ ...APPROVED_RECORDS_PROFILE }] : [],
      canCreate,
      blockedReason,
    };
  });
}

/**
 * Create an engagement records archive (`POST /api/ui/records/archives`) bound to the
 * actual released deliverable bundle.
 */
export async function createRecordsArchive(actor: StaffSessionActor, body: unknown) {
  const parsed = createArchiveBodySchema.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Provide a valid archive creation request.');
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    await lockStaffSession(tx, actor);
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${input.engagementId}::uuid FOR UPDATE`;
    const { engagement, canManageArchive } = await authorizeEngagementRead(tx, actor, input.engagementId);
    if (engagement.clientId !== input.clientId || !canManageArchive) throw forbidden();

    if (input.profileId !== APPROVED_RECORDS_PROFILE.profileId || input.profileVersion !== APPROVED_RECORDS_PROFILE.profileVersion) {
      throw new UiError(409, 'gate.blocked', 'Select an approved records profile for this engagement.');
    }

    const [release, releaseTransition] = await Promise.all([
      tx.auditDeliverableRelease.findFirst({
        where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id },
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      }),
      tx.engagementTransition.findFirst({
        where: { engagementId: engagement.id, command: 'RELEASE_FINAL_PACKAGE', fromState: 'DELIVERABLE_RELEASE', toState: 'COMPLIANCE_COUNTDOWN' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      }),
    ]);
    if (!release || !releaseTransition) {
      throw new UiError(409, 'gate.blocked', 'A completed final deliverable release is required before preparing a records archive.');
    }

    const existing = await tx.recordsArchive.findUnique({
      where: {
        firmId_engagementId_profileId_profileVersion: {
          firmId: engagement.firmId,
          engagementId: engagement.id,
          profileId: input.profileId,
          profileVersion: input.profileVersion,
        },
      },
      select: { id: true },
    });
    if (existing) {
      return { archiveId: existing.id, created: false };
    }

    const created = await tx.recordsArchive.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        releaseId: release.id,
        profileId: input.profileId,
        profileVersion: input.profileVersion,
        status: 'OPEN',
        createdByUserId: actor.userId,
        createdAt: new Date(),
      },
      select: { id: true },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId: actor.userId,
        action: 'RECORDS_ARCHIVE_CREATED',
        payload: {
          archiveId: created.id,
          releaseId: release.id,
          profileId: input.profileId,
          profileVersion: input.profileVersion,
        },
      },
    });

    return { archiveId: created.id, created: true };
  });
}

/**
 * Paginated archive detail read (`GET /api/ui/records/archives/:id`).
 */
export async function getRecordsArchive(actor: StaffSessionActor, archiveId: string, afterOrdinalRaw?: string) {
  let afterOrdinal = 0;
  if (afterOrdinalRaw !== undefined) {
    if (!/^(0|[1-9][0-9]*)$/.test(afterOrdinalRaw)) throw new UiError(400, 'request.invalid', 'Invalid ordinal cursor.');
    afterOrdinal = Number(afterOrdinalRaw);
  }

  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);
    const { archive, canManageArchive } = await authorizeArchiveScope(tx, actor, archiveId);
    const [latestManifest, activeHoldCount, latestCopy] = await Promise.all([
      tx.recordsArchiveManifest.findFirst({
        where: { archiveId: archive.id },
        orderBy: { manifestVersion: 'desc' },
        include: { reviews: { take: 1 } },
      }),
      tx.engagementHold.count({
        where: { firmId: archive.firmId, clientId: archive.clientId, engagementId: archive.engagementId, releasedAt: null },
      }),
      tx.recordsArchiveCopyOperation.findFirst({
        where: { archiveId: archive.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    ]);

    const entries = latestManifest ? await tx.recordsArchiveManifestEntry.findMany({
      where: { manifestId: latestManifest.id, ordinal: { gt: afterOrdinal } },
      orderBy: { ordinal: 'asc' },
      take: 100,
      select: { ordinal: true, entryKind: true, relativeName: true, contentHash: true, byteCount: true },
    }) : [];

    const totalEntryCount = latestManifest?.entryCount ?? 0;
    const lastReturnedOrdinal = entries.at(-1)?.ordinal ?? null;
    const remainingAfter = latestManifest ? await tx.recordsArchiveManifestEntry.count({
      where: { manifestId: latestManifest.id, ordinal: { gt: lastReturnedOrdinal ?? afterOrdinal } },
    }) : 0;
    const nextOrdinal = remainingAfter > 0 ? lastReturnedOrdinal : null;

    const review = latestManifest?.reviews[0] ?? null;
    const manifestStatus = latestManifest ? (review ? 'REVIEWED' : latestManifest.status) : null;
    const uiStatus = archive.status === 'BUILT' ? 'MANIFEST_BUILT' : archive.status;

    const canBuild = canManageArchive && (!latestManifest || latestManifest.completenessStatus === 'INCOMPLETE');
    const canReview = Boolean(
      canManageArchive &&
      uiStatus === 'MANIFEST_BUILT' &&
      latestManifest &&
      !review &&
      manifestStatus === 'BUILT' &&
      latestManifest.completenessStatus === 'COMPLETE' &&
      latestManifest.builtByUserId !== actor.userId,
    );
    const canExport = Boolean(
      latestManifest &&
      review &&
      manifestStatus === 'REVIEWED' &&
      latestManifest.completenessStatus === 'COMPLETE',
    );

    await requireStaffSession(tx, actor);
    return {
      id: archive.id,
      engagementId: archive.engagementId,
      status: uiStatus,
      createdAt: archive.createdAt.toISOString(),
      profileId: archive.profileId,
      profileVersion: archive.profileVersion,
      manifestVersion: latestManifest?.manifestVersion ?? null,
      manifestId: latestManifest?.id ?? null,
      manifestStatus,
      manifestDigest: latestManifest?.digest ?? null,
      completenessStatus: latestManifest?.completenessStatus ?? null,
      completenessException: latestManifest?.completenessException ?? null,
      canBuild,
      canPrepareCopy: canManageArchive && canExport,
      canReview,
      canExport,
      entries,
      totalEntryCount,
      nextOrdinal,
      activeHoldCount,
      observedProtection: null,
      desiredLabel: null,
      observedLabel: null,
      actionState: null,
      externalReference: null,
      secondarySharePointCopy: latestCopy
        ? {
          state: localArchiveCopyStatus(latestCopy) ?? 'BLOCKED_EXTERNAL',
          operationId: latestCopy.id,
          targetRevision: latestCopy.targetRevision,
          manifestVersion: latestCopy.manifestVersion,
          manifestSha256: latestCopy.manifestSha256,
          latestFileReadBackAt: null,
          permissionReadBackAt: null,
          note: localArchiveCopyStatus(latestCopy)
            ? 'The list of files with their checksums is ready. AuditSphere does not upload them: copy the files to the second library and compare them with the list.'
            : 'The stored copy result lacks verified file and permission receipts. Review the operation before relying on this copy.',
        }
        : null,
    };
  });
}

/**
 * Commercial bundle list for archive build (`GET /api/ui/records/archives/:id/commercial-bundles`).
 */
export async function listArchiveCommercialBundles(actor: StaffSessionActor, archiveId: string, pageRaw?: string) {
  let page = 0;
  if (pageRaw !== undefined) {
    if (!/^(0|[1-9][0-9]*)$/.test(pageRaw)) throw new UiError(400, 'request.invalid', 'Provide a valid page number.');
    page = Number(pageRaw);
  }
  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);
    const { archive, canManageArchive } = await authorizeArchiveScope(tx, actor, archiveId);
    if (!canManageArchive) throw forbidden();
    await requireStaffSession(tx, actor);
    return { archiveId: archive.id, engagementId: archive.engagementId, page, hasMore: false, bundles: [] };
  });
}

/**
 * Build a versioned, SHA-256-verified archive manifest from the engagement's immutable
 * opinion report, D08 signed report, verified representation scan, and release bundle.
 */
export async function buildArchiveManifest(actor: StaffSessionActor, archiveId: string, body: unknown) {
  const parsed = buildManifestBodySchema.safeParse(body);
  if (!parsed.success || parsed.data.commercialBundleId !== null) {
    throw new UiError(400, 'records-manifest.request.invalid', 'Provide a valid archive manifest build request.');
  }
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    await lockStaffSession(tx, actor);
    const parsedArchiveId = uuid.safeParse(archiveId);
    if (!parsedArchiveId.success) throw new UiError(400, 'records-manifest.request.invalid', 'Provide a valid archive ID.');
    await tx.$queryRaw`SELECT id FROM "RecordsArchive" WHERE id = ${parsedArchiveId.data}::uuid FOR UPDATE`;

    const { archive, canManageArchive } = await authorizeArchiveScope(tx, actor, parsedArchiveId.data);
    if (!canManageArchive) throw forbidden();

    const replay = await tx.recordsArchiveManifest.findUnique({
      where: { archiveId_requestKey: { archiveId: archive.id, requestKey: input.requestKey } },
      select: {
        id: true, archiveId: true, manifestVersion: true, status: true,
        digest: true, entryCount: true, completenessStatus: true, commercialBundleId: true, builtByUserId: true,
      },
    });
    if (replay) {
      if (replay.builtByUserId !== actor.userId || replay.commercialBundleId !== input.commercialBundleId) {
        throw new UiError(409, 'idempotency.conflict', 'Idempotency key reused for archive manifest build.');
      }
      return {
        value: {
          archiveId: replay.archiveId,
          manifestId: replay.id,
          manifestVersion: replay.manifestVersion,
          status: replay.status,
          digest: replay.digest,
          entryCount: replay.entryCount,
          completenessStatus: replay.completenessStatus,
        },
      };
    }

    const existing = await tx.recordsArchiveManifest.findFirst({
      where: { archiveId: archive.id },
      orderBy: { manifestVersion: 'desc' },
      select: { manifestVersion: true, completenessStatus: true },
    });
    if (existing && existing.completenessStatus === 'COMPLETE') {
      throw new UiError(409, 'state.conflict', 'A complete archive manifest already exists for this archive.');
    }

    const release = await tx.auditDeliverableRelease.findUnique({
      where: { id: archive.releaseId },
      include: {
        signatureApproval: {
          include: { opinionRecord: true },
        },
      },
    });
    const scanVerification = release ? await tx.nativeRepresentationScanVerification.findUnique({
      where: { id: release.representationScanVerificationId },
      select: { id: true, scanId: true, scanSha256: true, letterSha256: true, reviewed: true },
    }) : null;
    const scan = scanVerification ? await tx.nativeRepresentationScan.findUnique({
      where: { id: scanVerification.scanId },
      select: { id: true, content: true, scanSha256: true, letterSha256: true },
    }) : null;

    if (!release || !scanVerification?.reviewed || !scan ||
        sha256Hex(release.signatureApproval.opinionRecord.reportBytes) !== release.signatureApproval.opinionRecord.reportDigest ||
        sha256Hex(release.signatureApproval.signedReportBytes) !== release.signatureApproval.signedReportSha256 ||
        sha256Hex(scan.content) !== scan.scanSha256 || scan.scanSha256 !== scanVerification.scanSha256) {
      throw new UiError(409, 'gate.blocked', 'Released deliverable bytes failed integrity verification before manifest build.');
    }

    const documents = await tx.auditReleaseDocument.findMany({ where: { releaseId: release.id }, orderBy: { ordinal: 'asc' }, select: { fileName: true, content: true } });
    const papers = await workingPapers(tx, { firmId: archive.firmId, clientId: archive.clientId, engagementId: archive.engagementId });
    const bundleManifestBytes = Buffer.from(JSON.stringify(release.bundleManifestJson), 'utf8');
    const rawEntries = [
      {
        ordinal: 1,
        entryKind: 'AUDIT_OPINION',
        relativeName: 'opinion/audit-opinion-report.pdf',
        payloadBytes: Buffer.from(release.signatureApproval.opinionRecord.reportBytes),
      },
      {
        ordinal: 2,
        entryKind: 'SIGNED_REPORT',
        relativeName: 'report/d08-signed-audit-report.pdf',
        payloadBytes: Buffer.from(release.signatureApproval.signedReportBytes),
      },
      {
        ordinal: 3,
        entryKind: 'REPRESENTATION_SCAN',
        relativeName: 'representation/signed-management-representation.pdf',
        payloadBytes: Buffer.from(scan.content),
      },
      {
        ordinal: 4,
        entryKind: 'RELEASE_BUNDLE_MANIFEST',
        relativeName: 'release/deliverable-release-bundle.json',
        payloadBytes: bundleManifestBytes,
      },
      ...[...documents.map(file => ({ entryKind: 'CLIENT_DOCUMENT', relativeName: `client-bundle/${file.fileName}`, payloadBytes: Buffer.from(file.content) })), ...papers]
        .map((item, index) => ({ ...item, ordinal: index + 5 })),
    ].map((item) => ({
      ...item,
      contentHash: sha256Hex(item.payloadBytes),
      byteCount: item.payloadBytes.byteLength,
    }));

    const manifestVersion = (existing?.manifestVersion ?? 0) + 1;
    const digest = manifestDigestFor({
      archiveId: archive.id,
      firmId: archive.firmId,
      clientId: archive.clientId,
      engagementId: archive.engagementId,
      manifestVersion,
      releaseId: archive.releaseId,
      commercialBundleId: null,
      entries: rawEntries,
    });

    const manifestId = randomUUID();
    const manifest = await tx.recordsArchiveManifest.create({
      data: {
        id: manifestId,
        firmId: archive.firmId,
        clientId: archive.clientId,
        engagementId: archive.engagementId,
        archiveId: archive.id,
        manifestVersion,
        commercialBundleId: null,
        status: 'BUILT',
        completenessStatus: 'COMPLETE',
        completenessException: null,
        digest,
        entryCount: rawEntries.length,
        builtByUserId: actor.userId,
        builtAt: new Date(),
        requestKey: input.requestKey,
      },
    });

    await tx.recordsArchiveManifestEntry.createMany({
      data: rawEntries.map((entry) => ({
        id: randomUUID(),
        manifestId: manifest.id,
        ordinal: entry.ordinal,
        entryKind: entry.entryKind,
        relativeName: entry.relativeName,
        contentHash: entry.contentHash,
        byteCount: entry.byteCount,
        payloadBytes: entry.payloadBytes,
      })),
    });

    await tx.recordsArchive.update({
      where: { id: archive.id },
      data: { status: 'BUILT' },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: archive.engagementId,
        actorId: actor.userId,
        action: 'RECORDS_ARCHIVE_MANIFEST_BUILT',
        payload: {
          archiveId: archive.id,
          manifestId: manifest.id,
          manifestVersion: manifest.manifestVersion,
          digest: manifest.digest,
          entryCount: manifest.entryCount,
        },
      },
    });

    return {
      value: {
        archiveId: archive.id,
        manifestId: manifest.id,
        manifestVersion: manifest.manifestVersion,
        status: 'BUILT',
        digest: manifest.digest,
        entryCount: manifest.entryCount,
        completenessStatus: 'COMPLETE',
      },
    };
  });
}

/**
 * Independent review of the exact built manifest (`POST /api/ui/records/archives/:id/review`).
 * Re-verifies every stored payload SHA-256 and recomputes the manifest digest before approving.
 */
export async function reviewArchiveManifest(actor: StaffSessionActor, archiveId: string, body: unknown) {
  const parsed = reviewManifestBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'records-manifest.request.invalid', 'Provide a valid archive manifest review request.');
  }
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    await lockStaffSession(tx, actor);
    const parsedArchiveId = uuid.safeParse(archiveId);
    if (!parsedArchiveId.success) throw new UiError(400, 'records-manifest.request.invalid', 'Provide a valid archive ID.');
    await tx.$queryRaw`SELECT id FROM "RecordsArchive" WHERE id = ${parsedArchiveId.data}::uuid FOR UPDATE`;

    const { archive, canManageArchive } = await authorizeArchiveScope(tx, actor, parsedArchiveId.data);
    if (!canManageArchive) throw forbidden();

    const replay = await tx.recordsArchiveManifestReview.findUnique({
      where: { archiveId_requestKey: { archiveId: archive.id, requestKey: input.requestKey } },
      include: { manifest: { select: { entryCount: true, completenessStatus: true } } },
    });
    if (replay) {
      if (replay.manifestId !== input.manifestId || replay.manifestVersion !== input.manifestVersion ||
          replay.manifestDigest !== input.manifestDigest || replay.reviewedByUserId !== actor.userId) {
        throw new UiError(409, 'idempotency.conflict', 'Idempotency key reused for archive manifest review.');
      }
      return {
        value: {
          archiveId: replay.archiveId,
          manifestId: replay.manifestId,
          manifestVersion: replay.manifestVersion,
          status: 'REVIEWED',
          digest: replay.manifestDigest,
          entryCount: replay.manifest.entryCount,
          completenessStatus: replay.manifest.completenessStatus,
        },
      };
    }

    const latest = await tx.recordsArchiveManifest.findFirst({
      where: { archiveId: archive.id },
      orderBy: { manifestVersion: 'desc' },
      include: {
        entries: { orderBy: { ordinal: 'asc' } },
        reviews: { take: 1 },
      },
    });

    if (!latest || latest.id !== input.manifestId || latest.manifestVersion !== input.manifestVersion ||
        latest.digest !== input.manifestDigest || latest.completenessStatus !== 'COMPLETE') {
      throw new UiError(409, 'revision.stale', 'The archive manifest changed or is incomplete. Refresh before reviewing.');
    }
    if (latest.reviews.length > 0) {
      throw new UiError(409, 'state.conflict', 'This manifest has already been reviewed.');
    }
    if (latest.builtByUserId === actor.userId) {
      throw new UiError(409, 'gate.blocked', 'An independent reviewer distinct from the manifest builder must review the archive manifest.');
    }

    for (const entry of latest.entries) {
      if (entry.byteCount !== entry.payloadBytes.byteLength || sha256Hex(entry.payloadBytes) !== entry.contentHash) {
        throw new UiError(409, 'gate.blocked', 'Stored manifest entry bytes failed SHA-256 verification.');
      }
    }
    const recomputedDigest = manifestDigestFor({
      archiveId: archive.id,
      firmId: archive.firmId,
      clientId: archive.clientId,
      engagementId: archive.engagementId,
      manifestVersion: latest.manifestVersion,
      releaseId: archive.releaseId,
      commercialBundleId: latest.commercialBundleId,
      entries: latest.entries,
    });
    if (recomputedDigest !== latest.digest) {
      throw new UiError(409, 'gate.blocked', 'Manifest digest verification failed.');
    }

    const review = await tx.recordsArchiveManifestReview.create({
      data: {
        id: randomUUID(),
        firmId: archive.firmId,
        clientId: archive.clientId,
        engagementId: archive.engagementId,
        archiveId: archive.id,
        manifestId: latest.id,
        manifestVersion: latest.manifestVersion,
        manifestDigest: latest.digest,
        reviewedByUserId: actor.userId,
        reviewedAt: new Date(),
        requestKey: input.requestKey,
      },
    });

    await tx.recordsArchive.update({
      where: { id: archive.id },
      data: { status: 'REVIEWED' },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: archive.engagementId,
        actorId: actor.userId,
        action: 'RECORDS_ARCHIVE_MANIFEST_REVIEWED',
        payload: {
          archiveId: archive.id,
          manifestId: latest.id,
          manifestVersion: latest.manifestVersion,
          manifestDigest: latest.digest,
          reviewId: review.id,
        },
      },
    });

    return {
      value: {
        archiveId: archive.id,
        manifestId: latest.id,
        manifestVersion: latest.manifestVersion,
        status: 'REVIEWED',
        digest: latest.digest,
        entryCount: latest.entryCount,
        completenessStatus: latest.completenessStatus,
      },
    };
  });
}

/**
 * Read-only verified export of a reviewed, complete records archive (`GET /api/ui/records/archives/:id/export`).
 */
export async function exportRecordsArchive(actor: StaffSessionActor, archiveId: string) {
  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);
    const { archive } = await authorizeArchiveScope(tx, actor, archiveId);
    const latest = await tx.recordsArchiveManifest.findFirst({
      where: { archiveId: archive.id },
      orderBy: { manifestVersion: 'desc' },
      include: {
        entries: { orderBy: { ordinal: 'asc' } },
        reviews: { take: 1 },
      },
    });
    const review = latest?.reviews[0];
    if (!latest || !review || !hasVerifiedArchiveReview(archive, latest)) {
      throw new UiError(409, 'gate.blocked', 'An independently reviewed complete archive manifest is required before export.');
    }

    for (const entry of latest.entries) {
      if (entry.byteCount !== entry.payloadBytes.byteLength || sha256Hex(entry.payloadBytes) !== entry.contentHash) {
        throw new UiError(409, 'gate.blocked', 'Archive entry payload failed SHA-256 integrity check.');
      }
    }
    const payload = {
      schemaVersion: 'records-archive-export.v1' as const,
      firmId: archive.firmId,
      clientId: archive.clientId,
      engagementId: archive.engagementId,
      archiveId: archive.id,
      releaseId: archive.releaseId,
      profileId: archive.profileId,
      profileVersion: archive.profileVersion,
      manifestId: latest.id,
      manifestVersion: latest.manifestVersion,
      manifestDigest: latest.digest,
      reviewId: review.id,
      reviewedByUserId: review.reviewedByUserId,
      reviewedAt: review.reviewedAt.toISOString(),
      entries: latest.entries.map((entry) => ({
        ordinal: entry.ordinal,
        entryKind: entry.entryKind,
        relativeName: entry.relativeName,
        contentHash: entry.contentHash,
        byteCount: entry.byteCount,
        payloadBase64: Buffer.from(entry.payloadBytes).toString('base64'),
      })),
    };
    const bytes = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
    await requireStaffSession(tx, actor);
    return {
      bytes,
      sha256: sha256Hex(bytes),
      fileName: `records-archive-${archive.id}-v${latest.manifestVersion}.json`,
    };
  });
}

/**
 * Isolated restore verifier for an exported records archive package.
 * Verifies firm, archive identity, every entry SHA-256, and the manifest digest
 * BEFORE creating or writing any file in `targetDir`.
 */
export function verifyAndRestoreArchiveExport(
  exportBytes: Uint8Array,
  expected: { firmId: string; archiveId: string },
  targetDir: string,
) {
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(Buffer.from(exportBytes).toString('utf8'));
  } catch {
    throw new Error('Archive export is not valid UTF-8 JSON');
  }
  const parsed = exportFileSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new Error('Archive export schema validation failed');
  }
  const doc = parsed.data;
  if (doc.firmId !== expected.firmId || doc.archiveId !== expected.archiveId) {
    throw new Error('Archive export firm or archive identity mismatch');
  }

  const root = resolve(targetDir);
  const decodedEntries: { targetPath: string; relativeName: string; bytes: Buffer; contentHash: string }[] = [];

  for (const entry of doc.entries) {
    const cleanRel = posix.normalize(entry.relativeName);
    if (!cleanRel || cleanRel.startsWith('/') || cleanRel.startsWith('..') || cleanRel.includes('\\')) {
      throw new Error(`Unsafe archive entry path: ${entry.relativeName}`);
    }
    const bytes = Buffer.from(entry.payloadBase64, 'base64');
    if (bytes.byteLength !== entry.byteCount || sha256Hex(bytes) !== entry.contentHash) {
      throw new Error(`Entry hash or byte count mismatch for ${entry.relativeName}`);
    }
    const targetPath = resolve(root, cleanRel);
    if (!targetPath.startsWith(root + '/') && targetPath !== root) {
      throw new Error(`Path escapes restore directory: ${entry.relativeName}`);
    }
    decodedEntries.push({ targetPath, relativeName: cleanRel, bytes, contentHash: entry.contentHash });
  }

  const recomputedDigest = manifestDigestFor({
    archiveId: doc.archiveId,
    firmId: doc.firmId,
    clientId: doc.clientId,
    engagementId: doc.engagementId,
    manifestVersion: doc.manifestVersion,
    releaseId: doc.releaseId,
    commercialBundleId: null,
    entries: doc.entries,
  });
  if (recomputedDigest !== doc.manifestDigest) {
    throw new Error('Archive export manifest digest verification failed');
  }

  for (const item of decodedEntries) {
    mkdirSync(dirname(item.targetPath), { recursive: true });
    writeFileSync(item.targetPath, item.bytes);
  }

  return {
    archiveId: doc.archiveId,
    manifestId: doc.manifestId,
    manifestVersion: doc.manifestVersion,
    manifestDigest: doc.manifestDigest,
    restoredFiles: decodedEntries.map((item) => ({
      relativeName: item.relativeName,
      contentHash: item.contentHash,
      byteCount: item.bytes.byteLength,
    })),
  };
}

/**
 * Transitions reviewed RecordsArchive containers for a locked engagement from REVIEWED -> FROZEN.
 * Keeps RecordsArchive table ownership inside reporting while callable from governance's 60-day lock.
 */
export async function freezeReviewedArchivesForEngagement(
  tx: Prisma.TransactionClient,
  scope: { firmId: string; clientId: string; engagementId: string },
): Promise<number> {
  const result = await tx.recordsArchive.updateMany({
    where: {
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
      status: 'REVIEWED',
    },
    data: { status: 'FROZEN' },
  });
  return result.count;
}

/** Local review metadata only. Export independently verifies the payload bytes. */
export const archiveReviewSelect = {
  id: true, firmId: true, clientId: true, engagementId: true, manifestVersion: true, digest: true,
  commercialBundleId: true, completenessStatus: true, entryCount: true, builtByUserId: true,
  entries: { orderBy: { ordinal: 'asc' }, select: {
    id: true, ordinal: true, entryKind: true, relativeName: true, contentHash: true, byteCount: true,
  } },
  reviews: { take: 1, select: { id: true, firmId: true, clientId: true, engagementId: true,
    archiveId: true, manifestVersion: true, manifestDigest: true, reviewedByUserId: true } },
} as const satisfies Prisma.RecordsArchiveManifestSelect;

export function hasVerifiedArchiveReview(
  { id, firmId, clientId, engagementId, releaseId, status }: Scope & { id: string; releaseId: string; status: string },
  latest: Prisma.RecordsArchiveManifestGetPayload<{ select: typeof archiveReviewSelect }> | null | undefined,
) {
  const review = latest?.reviews[0];
  return (status === 'REVIEWED' || status === 'FROZEN') && !!latest && !!review &&
    latest.firmId === firmId && latest.clientId === clientId && latest.engagementId === engagementId &&
    review.firmId === firmId && review.clientId === clientId && review.engagementId === engagementId &&
    review.archiveId === id && review.manifestVersion === latest.manifestVersion &&
    review.reviewedByUserId !== latest.builtByUserId && review.manifestDigest === latest.digest &&
    latest.completenessStatus === 'COMPLETE' && latest.entryCount > 0 && latest.entries.length === latest.entryCount &&
    latest.digest === manifestDigestFor({ archiveId: id, firmId, clientId, engagementId, releaseId,
      manifestVersion: latest.manifestVersion, commercialBundleId: latest.commercialBundleId, entries: latest.entries });
}

/** Evaluate local review receipts for an already authorized full-client assessment.
 * This is not provider attestation or export-time payload verification. */
export async function offboardingArchivePage(tx: Prisma.TransactionClient, firmId: string, clientId: string,
  after: string | undefined, take: number) {
  const rows = await tx.recordsArchive.findMany({
    where: { firmId, clientId, ...(after && { id: { gt: after } }) }, orderBy: { id: 'asc' }, take,
    select: { id: true, engagementId: true, releaseId: true, status: true,
      manifests: { orderBy: { manifestVersion: 'desc' }, take: 1, select: archiveReviewSelect },
    },
  });
  return rows.map(({ id, engagementId, releaseId, status, manifests }) => {
    const latest = manifests[0];
    const review = latest?.reviews[0];
    const verified = hasVerifiedArchiveReview({ id, firmId, clientId, engagementId, releaseId, status }, latest);
    return { id, engagementId, status, verified, manifestId: latest?.id ?? null, reviewId: review?.id ?? null };
  });
}

const latestRecordsOrder = [{ createdAt: 'desc' }, { id: 'desc' }] as const;

async function committedWorkflowRelease(tx: Prisma.TransactionClient, scope: Scope, archived: boolean) {
  const [releaseTransition, archiveLockTransition] = await Promise.all([
    tx.engagementTransition.findFirst({
      where: { engagementId: scope.engagementId, command: 'RELEASE_FINAL_PACKAGE', fromState: 'DELIVERABLE_RELEASE', toState: 'COMPLIANCE_COUNTDOWN' },
      orderBy: [...latestRecordsOrder],
      select: { id: true, version: true, evidence: true },
    }),
    archived ? tx.engagementTransition.findFirst({
      where: { engagementId: scope.engagementId, command: 'LOCK_ARCHIVE', fromState: 'COMPLIANCE_COUNTDOWN', toState: 'ARCHIVED_READ_ONLY' },
      orderBy: [...latestRecordsOrder],
      select: { version: true, evidence: true, createdAt: true },
    }) : null,
  ]);
  const releasePin = releaseEvidence.safeParse(releaseTransition?.evidence);
  if (!releaseTransition || !releasePin.success) return null;
  if (archived) {
    if (!archiveLockTransition || archiveLockTransition.version <= releaseTransition.version) return null;
    const lockPin = lockEvidence.safeParse(archiveLockTransition.evidence);
    if (!lockPin.success || lockPin.data.finalReleaseTransitionId !== releaseTransition.id) return null;
  }
  return { transitionId: releaseTransition.id, lockedAt: archiveLockTransition?.createdAt ?? null, ...releasePin.data };
}

function matchesWorkflowRelease(release: { bundleManifestSha256: string; portalUploadsFrozenAt: Date } | null,
  pin: z.infer<typeof releaseEvidence>): boolean {
  return release !== null && release.bundleManifestSha256 === pin.bundleManifestSha256 &&
    release.portalUploadsFrozenAt.toISOString() === pin.portalUploadsFrozenAt;
}

/** Resolve a signed report independently of the paged list of recent bundles. */
export async function completionSignature(tx: Prisma.TransactionClient, scope: Scope, stage: string) {
  let lockedAt: Date | null = null;
  let filter: Prisma.AuditReportSignatureApprovalWhereInput = {};
  if (stage === 'DELIVERABLE_RELEASE') {
    const authorized = await authorizedReportFilter(tx, scope);
    if (!authorized) return null;
    filter = authorized;
  } else if (stage === 'COMPLIANCE_COUNTDOWN' || stage === 'ARCHIVED_READ_ONLY') {
    const pin = await committedWorkflowRelease(tx, scope, stage === 'ARCHIVED_READ_ONLY');
    if (!pin) return null;
    lockedAt = pin.lockedAt;
    filter = { releases: { some: { ...scope, id: pin.releaseId, bundleManifestSha256: pin.bundleManifestSha256,
      portalUploadsFrozenAt: new Date(pin.portalUploadsFrozenAt) } } };
  }
  const approval = await tx.auditReportSignatureApproval.findFirst({
    where: { ...scope, opinionRecord: await opinionsSinceReturn(tx, scope), ...filter },
    orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true, opinionRecordId: true, reportSha256: true, signedReportBytes: true, signedReportSha256: true,
      reportDate: true, approvedAt: true, opinionRecord: { select: { id: true, reportDigest: true } },
    },
  });
  return approval && { ...approval, lockedAt };
}

/** Read-only file-freeze evidence for an already authorized caller. Never consult dates or a provider. */
async function committedAuditFreeze(tx: Prisma.TransactionClient, scope: Scope) {
  const archived = await tx.engagement.findFirst({
    where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId, state: 'ARCHIVED_READ_ONLY' },
    select: { id: true },
  });
  if (!archived) return null;
  const pin = await committedWorkflowRelease(tx, scope, true);
  if (!pin) return null;
  const release = await tx.auditDeliverableRelease.findFirst({
    where: { ...scope, id: pin.releaseId },
    select: { bundleManifestSha256: true, portalUploadsFrozenAt: true },
  });
  return matchesWorkflowRelease(release, pin) ? pin : null;
}

export async function hasCommittedAuditFreeze(tx: Prisma.TransactionClient, scope: Scope): Promise<boolean> {
  return !!await committedAuditFreeze(tx, scope);
}

/** Call after checking the reader or amendment actor in this engagement. */
export async function requireCommittedAuditFreeze(tx: Prisma.TransactionClient, scope: Scope) {
  const pin = await committedAuditFreeze(tx, scope);
  if (!pin) {
    throw new UiError(409, 'archive.freeze-unverified',
      'The file remains read-only. Ask Records to verify the archive lock against the final release.');
  }
  return pin;
}

/**
 * Authoritative read-only post-signoff workflow summary for DELIVERABLE_RELEASE,
 * COMPLIANCE_COUNTDOWN and ARCHIVED_READ_ONLY. Returns null if the required
 * underlying evidence for that stage is absent (never infers state from bare column).
 * After delivery, the committed transition identifies the release, not the latest
 * available bundle. Its retained approval, archive, and deadline are distinct evidence.
 */
export async function nativeWorkflowPostReleaseSummary(
  tx: Prisma.TransactionClient,
  scope: Scope,
  stage: string,
  now = new Date(),
) {
  const delivering = stage === 'DELIVERABLE_RELEASE';
  const pin = delivering ? null : await committedWorkflowRelease(tx, scope, stage === 'ARCHIVED_READ_ONLY');
  if (!delivering && !pin) return null;

  const authorized = delivering ? await authorizedReportFilter(tx, scope) : null;
  // Historical imports can retain a bundle without an authorization transition.
  // Only expose a unique receipt. Never use it to override invalid transition evidence.
  const legacy = delivering && !authorized;
  if (legacy && await tx.engagementTransition.findFirst({
    where: { engagementId: scope.engagementId, OR: [{ command: 'AUTHORIZE_FINAL_REPORT' }, { toState: 'DELIVERABLE_RELEASE' }] },
    select: { id: true },
  })) return null;
  const [authorizedSignature, releases, deadline, openHolds, amendments] =
    await Promise.all([
      authorized ? tx.auditReportSignatureApproval.findFirst({
        where: { ...scope, ...authorized },
        select: { signedReportSha256: true },
      }) : null,
      tx.auditDeliverableRelease.findMany({
        where: { ...scope, ...(pin ? { id: pin.releaseId } : authorized ? { signatureApprovalId: authorized.id } : {}) },
        take: legacy ? 2 : 1,
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true, bundleManifestSha256: true, portalUploadsFrozenAt: true,
          signatureApproval: { select: { signedReportSha256: true } },
        },
      }),
      pin ? archiveEnforcementAttempt(tx, scope, pin.transitionId) : null,
      tx.engagementHold.count({ where: { ...scope, releasedAt: null } }),
      tx.auditArchiveAmendment.findMany({
        where: scope,
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          events: { orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], select: { kind: true } },
        },
      }),
    ]);

  if (authorized && !authorizedSignature) return null;
  if (legacy && releases.length !== 1) return null;
  const release = releases[0] ?? null;
  if (pin && !matchesWorkflowRelease(release, pin)) return null;

  const archive = release ? await tx.recordsArchive.findFirst({
    where: { ...scope, releaseId: release.id },
    orderBy: [...latestRecordsOrder],
    select: { id: true, status: true, manifests: {
      orderBy: { manifestVersion: 'desc' }, take: 1,
      select: { id: true, manifestVersion: true, digest: true },
    } },
  }) : null;
  const manifest = archive?.manifests[0];
  const secondaryCopy = release && archive && manifest ? await tx.recordsArchiveCopyOperation.findFirst({
    where: { ...scope, releaseId: release.id, archiveId: archive.id, manifestId: manifest.id,
      manifestVersion: manifest.manifestVersion, manifestSha256: manifest.digest },
    orderBy: [...latestRecordsOrder],
    select: { operationStatus: true, operationResultDigest: true },
  }) : null;

  const latestAmendment = amendments[0];
  const latestAmendmentStatus = !latestAmendment
    ? null
    : latestAmendment.events.some((e) => e.kind === 'CLOSED')
      ? 'CLOSED'
      : latestAmendment.events.some((e) => e.kind === 'APPROVED')
        ? 'APPROVED'
        : 'REQUESTED';

  return {
    signedReportSha256: (authorizedSignature ?? release?.signatureApproval)?.signedReportSha256 ?? null,
    releaseId: release?.id ?? null,
    bundleManifestSha256: release?.bundleManifestSha256 ?? null,
    portalUploadsFrozenAt: release?.portalUploadsFrozenAt.toISOString() ?? null,
    archiveDeadline: !delivering
      ? complianceArchiveDeadlineView(deadline, {
          now,
          frozen: stage === 'ARCHIVED_READ_ONLY',
          engagementState: stage,
          openHolds,
        })
      : null,
    localArchiveStatus: archive?.status ?? null,
    localManifestSha256: manifest?.digest ?? null,
    secondarySharePointStatus: secondaryCopy ? localArchiveCopyStatus(secondaryCopy) ?? 'BLOCKED_EXTERNAL' : 'NOT_CONFIGURED',
    amendmentCount: amendments.length,
    latestAmendmentStatus,
    readOnly: stage === 'ARCHIVED_READ_ONLY',
  };
}

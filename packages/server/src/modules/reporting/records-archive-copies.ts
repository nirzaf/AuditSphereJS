import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma, type RecordsArchive, type RecordsArchiveCopyTarget } from '../../generated/prisma/client.js';
import { hasCapability, roleCapabilityAllowed, type Scope } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { verifiedArchiveResource } from '../microsoft365/public.js';
import { localArchiveCopyStatus } from '../governance/public.js';
import { archiveReviewSelect, hasVerifiedArchiveReview } from './records-archive.js';

const NIL = '00000000-0000-0000-0000-000000000000';
const uuid = z.string().trim().pipe(z.guid()).transform((v) => v.toLowerCase()).refine((v) => v !== NIL, 'Non-nil UUID required.');
const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Control characters are not allowed.');
const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

const createTargetSchema = z.strictObject({
  clientId: uuid,
  tenantId: uuid,
  siteId: trimmed(1, 500),
  driveId: trimmed(1, 500),
  libraryRootItemId: trimmed(1, 500),
  staffGroupId: trimmed(1, 200),
  reviewed: z.literal(true).optional(),
});

const createCopyOperationSchema = z.strictObject({
  archiveId: uuid,
  targetRevisionId: uuid.optional(),
  reviewed: z.literal(true).optional(),
});

type CopyPlanFile = {
  sourceKind: string;
  sourceKeySha256: string;
  sourceId: string | null;
  manifestEntryId: string | null;
  sourceVersion: string;
  sourceSha256: string;
  sourceByteCount: number;
  relativePath: string;
};

/** Derive a deterministic RFC-4122-shaped non-nil UUID when a profile identifier is a symbolic code. */
function deterministicUuid(seed: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seed) && seed.toLowerCase() !== NIL) {
    return seed.toLowerCase();
  }
  const hex = sha256Hex(`auditsphere:uuid:${seed}`).slice(0, 32);
  const chars = hex.split('');
  chars[12] = '5';
  chars[16] = ['8', '9', 'a', 'b'][Number.parseInt(chars[16]!, 16) % 4]!;
  const s = chars.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

async function isFirmAdmin(tx: Prisma.TransactionClient, actor: StaffSessionActor): Promise<boolean> {
  const now = new Date();
  const [identity, grant] = await Promise.all([
    tx.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    tx.roleGrant.findFirst({
      where: {
        firmId: actor.firmId,
        userId: actor.userId,
        clientId: null,
        engagementId: null,
        grantedAt: { lte: now },
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { id: true },
    }),
  ]);
  return Boolean(identity?.active && identity.role === 'ADMIN' && grant);
}

/** Source ArchiveCopyService.UsesKnownWorkingDrive: this is a local refusal,
 * not proof that an unrecognized drive is approved for independent custody. */
async function rejectKnownWorkingDrive(tx: Prisma.TransactionClient, firmId: string, driveId: string) {
  const where = { firmId, driveId };
  const select = { id: true };
  if (await tx.clientWorkspace.findFirst({ where, select }) ||
      await tx.m365FirmWorkspaceConfiguration.findFirst({ where, select }) ||
      await tx.m365RepositoryBinding.findFirst({ where, select })) {
    throw new UiError(409, 'archive.copy-target-working-library',
      'Choose a secondary archive library separate from the known working libraries.');
  }
}

type Destination = Pick<RecordsArchiveCopyTarget, 'tenantId' | 'siteId' | 'driveId' | 'libraryRootItemId' | 'staffGroupId'>;

function destination({ tenantId, siteId, driveId, libraryRootItemId, staffGroupId }: Destination) {
  return { tenantId, siteId, driveId, libraryRootItemId, staffGroupId };
}

async function lockArchiveFirm(tx: Prisma.TransactionClient, firmId: string) {
  await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR SHARE`;
}

async function requireActivation(tx: Prisma.TransactionClient, firmId: string, target: Destination, id?: string) {
  const activation = await verifiedArchiveResource(tx, firmId, target, id);
  if (!activation) throw new UiError(409, 'archive.copy-resource-unverified',
    'Verify and activate the exact secondary archive library, then register a new target revision.');
  return activation;
}

function configurationDigest(firmId: string, clientId: string, targetRevision: number, target: Destination, archiveResourceId: string) {
  return sha256Hex(JSON.stringify({ firmId, clientId, targetRevision, archiveResourceId, ...destination(target) }));
}

async function currentTarget(tx: Prisma.TransactionClient, { firmId, clientId }: RecordsArchive, revisionId?: string) {
  await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR SHARE`;
  const target = await tx.recordsArchiveCopyTarget.findFirst({ where: { firmId, clientId }, orderBy: { targetRevision: 'desc' } });
  if (!target) throw new UiError(409, 'archive.copy-target-missing', 'Register an approved archive copy target before requesting a secondary SharePoint copy.');
  if (!target.archiveResourceId || (revisionId && revisionId !== target.id) ||
      configurationDigest(firmId, clientId, target.targetRevision, target, target.archiveResourceId) !== target.targetConfigurationSha256) {
    throw new UiError(409, 'archive.copy-target-stale', 'Review the current secondary archive destination before requesting a new copy.');
  }
  await rejectKnownWorkingDrive(tx, firmId, target.driveId);
  await requireActivation(tx, firmId, target, target.archiveResourceId);
  return target;
}

// A local membership alone cannot establish an Entra identity for an archive permission plan.
async function copyPermissions(tx: Prisma.TransactionClient, archive: RecordsArchive, target: Destination) {
  const { firmId, clientId, engagementId } = archive;
  const now = new Date();
  const memberships = await tx.membership.findMany({
    where: { firmId, clientId, engagementId, role: { in: ['PREPARER', 'REVIEWER', 'APPROVER'] },
      user: { active: true, grants: { some: { firmId, clientId, engagementId, capability: 'ENGAGEMENT_READ',
        grantedAt: { lte: now }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } } } },
    select: { role: true, user: { select: { role: true, tenantId: true, entraObjectId: true } } },
    take: 201,
  });
  const staffIdentities: string[] = [];
  const unavailable = () => new UiError(409, 'archive.copy-staff-unverified', 'Review the assigned staff and their tenant identities before requesting a secondary copy.');
  if (!memberships.length || memberships.length > 200) throw unavailable();
  for (const { role, user } of memberships) {
    if (!roleCapabilityAllowed(role, 'ENGAGEMENT_READ', user.role) || user.tenantId !== target.tenantId.toLowerCase() ||
        !user.entraObjectId || user.entraObjectId === NIL) throw unavailable();
    staffIdentities.push(user.entraObjectId.toLowerCase());
  }
  if (new Set(staffIdentities).size !== staffIdentities.length) throw unavailable();
  const authorizedStaffSha256 = sha256Hex(JSON.stringify({ firmId, engagementId, staffIdentities: staffIdentities.sort() }));
  const expectedPermissionsSha256 = sha256Hex(JSON.stringify({ ...destination(target), authorizedStaffSha256, uniquePermissionScope: true }));
  return { authorizedStaffSha256, expectedPermissionsSha256 };
}

async function authorizeArchiveRead(tx: Prisma.TransactionClient, actor: StaffSessionActor, archiveId: string) {
  const archive = await tx.recordsArchive.findUnique({ where: { id: archiveId } });
  if (!archive || archive.firmId !== actor.firmId) {
    throw new UiError(403, 'scope.denied', 'The archive is not available in the current scope.');
  }
  const scope: Scope = { firmId: archive.firmId, clientId: archive.clientId, engagementId: archive.engagementId };
  const [membership, canRead, canLifecycle] = await Promise.all([
    tx.membership.findUnique({
      where: { userId_engagementId: { userId: actor.userId, engagementId: archive.engagementId } },
      select: { firmId: true, clientId: true, role: true },
    }),
    hasCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope),
    hasCapability(tx, actor.userId, 'LIFECYCLE_COMMAND', scope),
  ]);
  if (!membership || membership.firmId !== actor.firmId || membership.clientId !== archive.clientId || !canRead) {
    throw new UiError(403, 'scope.denied', 'The archive is not available in the current scope.');
  }
  const canManage = canLifecycle && (membership.role === 'APPROVER' || membership.role === 'REVIEWER');
  return { archive, canManage };
}

/** What an administrator chooses from: the activated archive libraries, the staff groups and the clients with their present destination. */
export async function archiveCopyDestinations(actor: StaffSessionActor) {
  return db.$transaction(async (tx) => {
    const { firmId } = actor;
    await lockArchiveFirm(tx, firmId);
    await requireStaffSession(tx, actor);
    if (!(await isFirmAdmin(tx, actor))) throw new UiError(403, 'scope.denied', 'Current firm-wide Administrator access is required.');
    const activated = await tx.m365SecondaryArchiveResource.findMany({ where: { firmId }, orderBy: [{ activatedAt: 'desc' }, { id: 'desc' }], take: 100 });
    const place = (row: { tenantId: string; siteId: string; driveId: string; root: string }) => JSON.stringify([row.tenantId.toLowerCase(), row.siteId, row.driveId, row.root]);
    const resources = new Map<string, { id: string; displayUrl: string; tenantId: string; siteId: string; driveId: string; rootFolderId: string; activatedAt: string; blocker: string | null }>();
    for (const row of activated) {
      const { id, displayUrl, tenantId, siteId, driveId, rootFolderId } = row, key = place({ tenantId, siteId, driveId, root: rootFolderId });
      if (resources.has(key)) continue;
      let blocker: string | null = null;
      try {
        await rejectKnownWorkingDrive(tx, firmId, driveId);
        await requireActivation(tx, firmId, { tenantId, siteId, driveId, libraryRootItemId: rootFolderId, staffGroupId: '' });
      } catch (error) {
        if (!(error instanceof UiError) || error.getStatus() !== 409) throw error;
        const draft = await tx.m365SetupDraft.findFirst({ where: { firmId, id: row.draftId }, select: { state: true } });
        blocker = (error.getResponse() as { code: string }).code === 'archive.copy-target-working-library' ? 'This library is used for daily work now.'
          // One setup record serves the installation. Once the daily library is active, a second one cannot be checked again.
          : draft?.state === 'ACTIVE' ? 'The library for the daily work is active, and AuditSphere cannot check a second one beside it yet.'
            : 'The last check of this library is older than a day or no longer fits. Verify and activate it again.';
      }
      resources.set(key, { id, displayUrl, tenantId, siteId, driveId, rootFolderId, activatedAt: row.activatedAt.toISOString(), blocker });
    }
    const groups = await tx.m365ManagedGroup.findMany({ where: { firmId, retirement: { is: null } }, orderBy: [{ displayName: 'asc' }, { id: 'asc' }], take: 500,
      select: { groupObjectId: true, tenantId: true, displayName: true } });
    const clients = await tx.client.findMany({ where: { firmId }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 2001, select: { id: true, name: true } });
    if (clients.length > 2000) throw new UiError(409, 'gate.blocked', 'More than 2,000 clients cannot be listed here.');
    const targets = await tx.recordsArchiveCopyTarget.findMany({ where: { firmId, clientId: { not: null } }, distinct: ['clientId'], orderBy: [{ clientId: 'asc' }, { targetRevision: 'desc' }] });
    const people = new Map((await tx.user.findMany({ where: { id: { in: targets.map(row => row.createdByUserId) } }, select: { id: true, displayName: true } })).map(row => [row.id, row.displayName]));
    return {
      resources: [...resources.values()], groups, clients,
      targets: targets.map(row => {
        const resource = resources.get(place({ tenantId: row.tenantId, siteId: row.siteId, driveId: row.driveId, root: row.libraryRootItemId }));
        return { clientId: row.clientId!, revision: row.targetRevision, displayUrl: resource?.displayUrl ?? null, staffGroupId: row.staffGroupId,
          chosenBy: people.get(row.createdByUserId) ?? 'Administrator', chosenAt: row.createdAt.toISOString(),
          blocker: !resource || row.archiveResourceId !== resource.id ? 'The library was activated again or is unknown. Choose the destination again.' : resource.blocker };
      }),
    };
  });
}

/**
 * Register a versioned immutable SharePoint destination target for secondary archive copies
 * (`POST /api/ui/records/archive-copy-targets`).
 */
export async function createArchiveCopyTarget(actor: StaffSessionActor, body: unknown) {
  const parsed = createTargetSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide valid clientId, tenantId, siteId, driveId, libraryRootItemId, and staffGroupId.');
  }
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    await lockArchiveFirm(tx, actor.firmId);
    await lockStaffSession(tx, actor);
    if (!(await isFirmAdmin(tx, actor))) {
      throw new UiError(403, 'scope.denied', 'Current firm-wide Administrator access is required to register archive copy targets.');
    }

    const { clientId } = input;
    const clients = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client"
      WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!clients.length) throw new UiError(403, 'scope.denied', 'The client is unavailable for archive configuration.');
    await rejectKnownWorkingDrive(tx, actor.firmId, input.driveId);
    const archiveResourceId = await requireActivation(tx, actor.firmId, input);
    const latest = await tx.recordsArchiveCopyTarget.findFirst({
      where: { firmId: actor.firmId, clientId },
      orderBy: { targetRevision: 'desc' },
      select: { targetRevision: true },
    });
    const targetRevision = (latest?.targetRevision ?? 0) + 1;
    const targetConfigurationSha256 = configurationDigest(actor.firmId, clientId, targetRevision, input, archiveResourceId);

    const now = new Date();
    const id = randomUUID();
    await tx.recordsArchiveCopyTarget.create({
      data: {
        id,
        firmId: actor.firmId,
        clientId,
        archiveResourceId,
        targetRevision,
        tenantId: input.tenantId,
        siteId: input.siteId,
        driveId: input.driveId,
        libraryRootItemId: input.libraryRootItemId,
        staffGroupId: input.staffGroupId,
        targetConfigurationSha256,
        createdByUserId: actor.userId,
        createdAt: now,
      },
    });

    return {
      value: {
        targetRevisionId: id,
        firmId: actor.firmId,
        clientId,
        targetRevision,
        tenantId: input.tenantId,
        siteId: input.siteId,
        driveId: input.driveId,
        libraryRootItemId: input.libraryRootItemId,
        staffGroupId: input.staffGroupId,
        targetConfigurationSha256,
        createdAt: now.toISOString(),
      },
    };
  });
}

// The UI contract accepts at most 1,000 files. Read one extra to detect overflow.
const maxPlanFiles = 1000;

async function reviewedCopyPlan(tx: Prisma.TransactionClient, archive: RecordsArchive, manifestId?: string) {
  const latestManifest = await tx.recordsArchiveManifest.findFirst({
    where: { archiveId: archive.id, ...(manifestId ? { id: manifestId } : {}) },
    orderBy: { manifestVersion: 'desc' },
    select: {
      ...archiveReviewSelect,
      entries: { ...archiveReviewSelect.entries, take: maxPlanFiles + 1 },
    },
  });
  if (latestManifest && latestManifest.entries.length > maxPlanFiles) {
    throw new UiError(409, 'archive.copy-plan-too-large', 'A secondary copy plan supports at most 1,000 files.');
  }
  if (!latestManifest || !hasVerifiedArchiveReview(archive, latestManifest)) {
    throw new UiError(409, 'archive.manifest-not-reviewed', 'Build and independently review a COMPLETE archive manifest before requesting a secondary copy.');
  }

  const files: CopyPlanFile[] = latestManifest.entries.map((entry) => ({
    sourceKind: entry.entryKind,
    sourceKeySha256: sha256Hex(`${archive.id}:${latestManifest.id}:${entry.ordinal}:${entry.relativeName}`),
    sourceId: archive.id,
    manifestEntryId: entry.id,
    sourceVersion: `v${latestManifest.manifestVersion}`,
    sourceSha256: entry.contentHash,
    sourceByteCount: entry.byteCount,
    relativePath: entry.relativeName,
  }));

  return { manifest: latestManifest, files };
}

async function sourceReferences(tx: Prisma.TransactionClient, archive: RecordsArchive, manifestId: string) {
  const workspace = await tx.clientWorkspace.findUnique({
    where: { firmId_clientId_purpose: { firmId: archive.firmId, clientId: archive.clientId, purpose: 'PRIMARY' } },
    select: { id: true },
  });
  // The archive has a composite FK to this exact release. These identifiers are
  // deterministic local references, never remote artifact or read-back evidence.
  return {
    recordsProfileId: deterministicUuid(archive.profileId),
    recordsProfileVersion: archive.profileVersion,
    releaseId: archive.releaseId,
    releasedArtifactId: deterministicUuid(`released-artifact:${archive.releaseId}`),
    checkpointId: deterministicUuid(`checkpoint:${archive.id}:${manifestId}`),
    clientSharePointSiteId: workspace?.id ?? null,
  };
}

function requireLocalCopy(op: { operationStatus: string; operationResultDigest: string | null }) {
  if (!localArchiveCopyStatus(op)) {
    throw new UiError(409, 'archive.copy-result-unverified', 'The stored copy result lacks verified file and permission receipts.');
  }
}

/**
 * Request an immutable secondary SharePoint archive copy operation and build its deterministic
 * verification plan (`POST /api/ui/records/archive-copies`).
 */
export async function createArchiveCopyOperation(actor: StaffSessionActor, body: unknown) {
  const parsed = createCopyOperationSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide a valid archiveId and optional targetRevisionId.');
  }
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    await lockArchiveFirm(tx, actor.firmId);
    await lockStaffSession(tx, actor);
    const { archive, canManage } = await authorizeArchiveRead(tx, actor, input.archiveId);
    const admin = await isFirmAdmin(tx, actor);
    if (!canManage && !admin) {
      throw new UiError(403, 'scope.denied', 'Reviewer, Approver, or Administrator authority is required to request archive copies.');
    }

    const { manifest: latestManifest, files } = await reviewedCopyPlan(tx, archive);

    const target = await currentTarget(tx, archive, input.targetRevisionId);
    const { authorizedStaffSha256, expectedPermissionsSha256 } = await copyPermissions(tx, archive, target);
    const source = await sourceReferences(tx, archive, latestManifest.id);
    const operationId = randomUUID();
    const operationStatus = 'BLOCKED_EXTERNAL';
    const now = new Date();

    await tx.recordsArchiveCopyOperation.create({
      data: {
        id: operationId,
        firmId: archive.firmId,
        clientId: archive.clientId,
        engagementId: archive.engagementId,
        archiveId: archive.id,
        manifestId: latestManifest.id,
        manifestVersion: latestManifest.manifestVersion,
        manifestSha256: latestManifest.digest,
        ...source,
        targetRevisionId: target.id,
        targetRevision: target.targetRevision,
        targetConfigurationSha256: target.targetConfigurationSha256,
        authorizedStaffSha256,
        destinationTenantId: target.tenantId,
        destinationSiteId: target.siteId,
        destinationDriveId: target.driveId,
        destinationLibraryRootItemId: target.libraryRootItemId,
        staffGroupId: target.staffGroupId,
        expectedPermissionsSha256,
        operationStatus,
        operationResultDigest: null,
        filesJson: files as unknown as Prisma.InputJsonValue,
        requestedByUserId: actor.userId,
        createdAt: now,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: archive.engagementId,
        actorId: actor.userId,
        action: 'RECORDS_ARCHIVE_COPY_REQUESTED',
        payload: {
          operationId,
          archiveId: archive.id,
          manifestId: latestManifest.id,
          targetRevisionId: target.id,
          targetRevision: target.targetRevision,
          operationStatus,
          fileCount: files.length,
        },
      },
    });

    return {
      value: {
        operationId,
        archiveId: archive.id,
        manifestId: latestManifest.id,
        manifestVersion: latestManifest.manifestVersion,
        manifestSha256: latestManifest.digest,
        targetRevisionId: target.id,
        targetRevision: target.targetRevision,
        operationStatus,
        fileCount: files.length,
        createdAt: now.toISOString(),
      },
    };
  });
}

/**
 * Read observed secondary archive copy evidence (`GET /api/ui/records/archive-copies/:operationId/evidence`).
 * Matches `decodeArchiveCopyEvidence` in `apps/ui/src/app/features/audit/records.ts`.
 */
export async function getArchiveCopyEvidence(actor: StaffSessionActor, operationIdRaw: string) {
  const parsedId = uuid.safeParse(operationIdRaw);
  if (!parsedId.success) throw new UiError(400, 'request.invalid', 'Valid operationId is required.');

  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);
    const op = await tx.recordsArchiveCopyOperation.findUnique({ where: { id: parsedId.data } });
    if (!op || op.firmId !== actor.firmId) {
      throw new UiError(404, 'archive-copy.not-found', 'Archive copy operation not found in your current scope.');
    }
    await authorizeArchiveRead(tx, actor, op.archiveId);
    requireLocalCopy(op);

    return {
      operationId: op.id,
      firmId: op.firmId,
      clientId: op.clientId,
      engagementId: op.engagementId,
      operationStatus: op.operationStatus,
      operationResultDigest: op.operationResultDigest,
      result: null,
      fileReceipts: [],
      permissionObservations: [],
    };
  });
}

/**
 * Read the deterministic verification plan for a secondary archive copy operation
 * (`GET /api/ui/records/archive-copies/:operationId/verification-plan`).
 * Matches `decodeArchiveCopyVerificationPlan` in `apps/ui/src/app/features/audit/records.ts`.
 */
export async function getArchiveCopyVerificationPlan(actor: StaffSessionActor, operationIdRaw: string) {
  const parsedId = uuid.safeParse(operationIdRaw);
  if (!parsedId.success) throw new UiError(400, 'request.invalid', 'Valid operationId is required.');

  return db.$transaction(async (tx) => {
    await lockArchiveFirm(tx, actor.firmId);
    await requireStaffSession(tx, actor);
    const op = await tx.recordsArchiveCopyOperation.findUnique({ where: { id: parsedId.data } });
    if (!op || op.firmId !== actor.firmId) {
      throw new UiError(404, 'archive-copy.not-found', 'Archive copy operation not found in your current scope.');
    }
    const { archive } = await authorizeArchiveRead(tx, actor, op.archiveId);
    requireLocalCopy(op);
    const target = await currentTarget(tx, archive, op.targetRevisionId);
    const permissions = await copyPermissions(tx, archive, target);
    if (op.targetRevision !== target.targetRevision || op.targetConfigurationSha256 !== target.targetConfigurationSha256 ||
        op.destinationTenantId !== target.tenantId || op.destinationSiteId !== target.siteId ||
        op.destinationDriveId !== target.driveId || op.destinationLibraryRootItemId !== target.libraryRootItemId ||
        op.staffGroupId !== target.staffGroupId || op.authorizedStaffSha256 !== permissions.authorizedStaffSha256 ||
        op.expectedPermissionsSha256 !== permissions.expectedPermissionsSha256) {
      throw new UiError(409, 'archive.copy-permissions-stale', 'The destination or staff permissions differ from the retained copy plan.');
    }
    const { manifest, files } = await reviewedCopyPlan(tx, archive, op.manifestId);
    const source = await sourceReferences(tx, archive, manifest.id);
    if (op.clientId !== archive.clientId || op.engagementId !== archive.engagementId ||
        op.recordsProfileId !== source.recordsProfileId || op.recordsProfileVersion !== source.recordsProfileVersion ||
        op.releaseId !== source.releaseId || op.releasedArtifactId !== source.releasedArtifactId ||
        op.checkpointId !== source.checkpointId || op.clientSharePointSiteId !== source.clientSharePointSiteId ||
        op.manifestVersion !== manifest.manifestVersion || op.manifestSha256 !== manifest.digest ||
        !isDeepStrictEqual(op.filesJson, files)) {
      throw new UiError(409, 'archive.copy-plan-invalid', 'The stored copy plan does not match the reviewed archive.');
    }

    return {
      schemaVersion: 1,
      operationId: op.id,
      firmId: op.firmId,
      tenantId: op.destinationTenantId,
      clientId: op.clientId,
      engagementId: op.engagementId,
      archiveId: op.archiveId,
      manifestId: op.manifestId,
      manifestVersion: op.manifestVersion,
      manifestSha256: op.manifestSha256,
      recordsProfileId: op.recordsProfileId,
      recordsProfileVersion: op.recordsProfileVersion,
      releaseId: op.releaseId,
      releasedArtifactId: op.releasedArtifactId,
      checkpointId: op.checkpointId,
      clientSharePointSiteId: op.clientSharePointSiteId,
      targetRevisionId: op.targetRevisionId,
      targetRevision: op.targetRevision,
      targetConfigurationSha256: op.targetConfigurationSha256,
      authorizedStaffSha256: op.authorizedStaffSha256,
      destinationTenantId: op.destinationTenantId,
      destinationSiteId: op.destinationSiteId,
      destinationDriveId: op.destinationDriveId,
      destinationLibraryRootItemId: op.destinationLibraryRootItemId,
      staffGroupId: op.staffGroupId,
      expectedPermissionsSha256: op.expectedPermissionsSha256,
      files,
    };
  });
}

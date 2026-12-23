import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession } from '../../platform/staff-session-lock.js';
import { lockConnection, lockDraft, selectedResourceProof } from './selected-resources.js';
import { directoryTenant } from './administration.js';
import { UiError } from '../../platform/ui-errors.js';
import {
  addEvent,
  currentAdministrator,
  fingerprint,
  parseRevision,
  tenantOptions,
  type TenantActor,
} from './tenant-administration.js';

const NIL = '00000000-0000-0000-0000-000000000000';
const guid = z.string().trim().pipe(z.guid()).transform((v) => v.toLowerCase()).refine((v) => v !== NIL, 'Non-nil UUID required.');
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/i).transform((v) => v.toLowerCase());
const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Control characters are not allowed.');

const clientSiteRequestSchema = z.strictObject({
  reviewToken: sha256Hex,
  reconcileOnly: z.boolean(),
  reason: trimmed(1, 1000),
  reviewed: z.literal(true),
});

const resumeOperationSchema = z.strictObject({
  reviewed: z.literal(true),
});

const enrollMailEvidenceSchema = z.strictObject({
  canonicalPayloadBase64: z.string().min(1).max(1_500_000),
  detachedCmsBase64: z.string().min(1).max(100_000),
  reviewed: z.literal(true),
});

const activateArchiveResourceSchema = z.strictObject({
  draftId: guid,
  expectedRevision: z.string().min(1).max(32),
  connectionRevisionId: guid,
  capabilityVerificationId: guid,
  tenantId: guid,
  siteId: trimmed(1, 500),
  driveId: trimmed(1, 500),
  rootFolderId: trimmed(1, 500),
  displayUrl: trimmed(1, 2048),
  accessProfile: trimmed(1, 32),
  reviewed: z.literal(true),
});

async function requireAdmin(actor: TenantActor) {
  if (!(await currentAdministrator(actor))) {
    throw new UiError(403, 'scope.denied', 'Current firm-wide Administrator access is required.');
  }
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function decodeStrictBase64(value: string, label: string): Uint8Array {
  const cleaned = value.trim();
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new UiError(400, 'request.invalid', `Invalid base64 encoding for ${label}.`);
  }
  const bytes = Uint8Array.from(Buffer.from(cleaned, 'base64'));
  if (Buffer.from(bytes).toString('base64') !== cleaned) {
    throw new UiError(400, 'request.invalid', `Non-canonical base64 encoding for ${label}.`);
  }
  return bytes;
}

/**
 * Mirrors `MailAuthorizationRuntimeGate.ComputeAttestationDigest` and `apps/ui/src/app/features/admin/tenant.ts`:
 * big-endian Int32 lengths frame each byte segment.
 */
export function computeMailAttestationDigest(payload: Uint8Array, cms: Uint8Array): string {
  const envelope = Buffer.alloc(8 + payload.byteLength + cms.byteLength);
  envelope.writeInt32BE(payload.byteLength, 0);
  Buffer.from(payload).copy(envelope, 4);
  const cmsOffset = 4 + payload.byteLength;
  envelope.writeInt32BE(cms.byteLength, cmsOffset);
  Buffer.from(cms).copy(envelope, cmsOffset + 4);
  return sha256Bytes(envelope);
}

/**
 * Operator review for dedicated client SharePoint site provisioning or staff-only reconciliation
 * (`GET /api/ui/administration/microsoft365/client-sites/:id/review` and `.../staff-review`).
 * Matches `clientSiteOperatorReview` in `apps/ui/src/app/features/admin/workspace-contracts.ts`.
 */
export async function reviewClientSiteIntent(actor: StaffSessionActor, clientIdRaw: string, reconcileOnly: boolean) {
  return db.$transaction(tx => clientSiteReview(tx, actor, clientIdRaw, reconcileOnly), { isolationLevel: 'RepeatableRead' });
}

async function clientSiteReview(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientIdRaw: string, reconcileOnly: boolean, confirming = false) {
  if (!await currentAdministrator(actor, tx)) throw new UiError(403, 'scope.denied');
  const maxStaff = 500;
  const parsedId = guid.safeParse(clientIdRaw);
  if (!parsedId.success) throw new UiError(400, 'request.invalid', 'Valid client ID is required.');
  const clientId = parsedId.data;

  if (confirming) {
    // Archive and restore lock the same client before advancing its lifecycle revision.
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  }
  const client = await tx.client.findFirst({
    where: { firmId: actor.firmId, id: clientId },
    select: { status: true, createdAt: true,
      lifecycleEvents: { orderBy: { revision: 'desc' }, take: 1, select: { revision: true } } },
  });
  if (!client) throw new UiError(404, 'client.not-found', 'The current client-site intent is unavailable in the authenticated firm scope.');

  const [workspace, connection, staff] = await Promise.all([
    tx.clientWorkspace.findFirst({
      where: { firmId: actor.firmId, clientId, purpose: 'PRIMARY' },
      select: { id: true, state: true, connectionRevisionId: true, tenantId: true, siteId: true, driveId: true, rootFolderId: true, remoteItemId: true },
    }),
    tx.m365ConnectionRevision.findFirst({
      where: { firmId: actor.firmId },
      orderBy: { revision: 'desc' },
      select: { id: true, tenantId: true },
    }),
    tx.user.findMany({
      where: {
        active: true,
        memberships: { some: { firmId: actor.firmId, clientId, role: { in: ['PREPARER', 'REVIEWER', 'APPROVER'] } } },
      },
      select: { tenantId: true, entraObjectId: true },
      orderBy: { id: 'asc' },
      take: maxStaff + 1,
    }),
  ]);

  const tenantId = tenantOptions().tenantId || connection?.tenantId?.toLowerCase() || 'UNCONFIGURED';
  if (workspace?.state === 'READY' && workspace.tenantId?.toLowerCase() !== tenantId) {
    throw new UiError(409, 'client-site.tenant-mismatch', 'Verify the client workspace tenant before review.');
  }
  if (staff.length > maxStaff) {
    throw new UiError(409, 'client-site.staff-limit', 'The complete client-site roster exceeds the review limit.');
  }
  const staffObjectIds = staff.map(person => {
    if (!person.tenantId || person.tenantId.toLowerCase() !== tenantId || !person.entraObjectId || person.entraObjectId === NIL) {
      throw new UiError(409, 'client-site.staff-unverified', 'Verify all active staff identities in the configured tenant before review.');
    }
    return person.entraObjectId.toLowerCase();
  }).sort();

  const latestOp = tenantId === 'UNCONFIGURED' ? null : await tx.m365ExternalOperation.findFirst({
    where: { firmId: actor.firmId, tenantId, clientId, kind: { in: ['PROVISION_CLIENT_SITE', 'RECONCILE_CLIENT_SITE_STAFF'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, state: true },
  });

  const staffAuthorizationDigest = fingerprint('client-site-staff', actor.firmId, clientId, ...staffObjectIds);
  const dedicatedEnabled = process.env.M365_CLIENT_SITES_ENABLED === 'true';
  const state = workspace?.state ?? 'NOT_PROVISIONED';
  const membershipState = staffObjectIds.length > 0 ? 'PENDING_RECONCILIATION' : 'NOT_APPLICABLE';
  const archived = client.status === 'ARCHIVED';
  const eligible = !archived && dedicatedEnabled && (!reconcileOnly || state === 'READY');
  const requiredAction = archived
    ? 'This client is archived. Site provisioning and staff reconciliation are unavailable.'
    : !dedicatedEnabled
    ? 'Dedicated client SharePoint sites are disabled (D-P59); clients remain on the selected working site.'
    : reconcileOnly && state !== 'READY'
      ? 'Provision and verify the dedicated client site before reconciling staff membership.'
      : reconcileOnly
        ? 'Review staff membership digest and queue staff-only reconciliation for the isolated client-sites worker.'
        : 'Review dedicated client site parameters and queue provisioning for the isolated client-sites worker.';

  const reviewToken = fingerprint(
    'client-site-review',
    actor.firmId,
    clientId,
    tenantId,
    client.status, String(client.lifecycleEvents[0]?.revision ?? 0n),
    reconcileOnly ? 'STAFF' : 'SITE',
    state,
    JSON.stringify([connection?.id, workspace?.id, workspace?.connectionRevisionId, workspace?.tenantId,
      workspace?.siteId, workspace?.driveId, workspace?.rootFolderId, workspace?.remoteItemId]),
    staffAuthorizationDigest,
    latestOp?.id ?? '',
    latestOp?.state ?? '',
  );

  return {
    clientId,
    tenantId,
    createdAt: client.createdAt.toISOString(),
    rolloutBoundary: null,
    url: null,
    ownershipMarker: workspace ? `auditsphere:${actor.firmId}:${clientId}` : null,
    reviewToken,
    staffAuthorizationDigest,
    staffObjectIds,
    eligible,
    requiredAction,
    state,
    membershipState,
    operationId: latestOp?.id ?? null,
    operationState: latestOp?.state ?? null,
    receiptState: latestOp ? 'RECORDED' : 'NONE',
    publishedReceipt: null,
  };
}

/**
 * Queue a reviewed dedicated client-site or staff-reconciliation intent
 * (`POST /api/ui/administration/microsoft365/client-sites/:id/request`).
 * Matches `clientSiteIntentReceipt` in `apps/ui/src/app/features/admin/workspace-contracts.ts`.
 */
export async function requestClientSiteIntent(actor: StaffSessionActor, clientIdRaw: string, body: unknown) {
  await requireAdmin(actor);
  const parsedBody = clientSiteRequestSchema.safeParse(body);
  if (!parsedBody.success) {
    throw new UiError(400, 'request.invalid', 'Provide a valid reviewToken, reconcileOnly flag, reason, and review confirmation.');
  }
  const { reviewToken, reconcileOnly, reason } = parsedBody.data;
  return db.$transaction(async (tx) => {
    // Serialize confirmation before reading the latest receipt, using the same lock order as archive activation.
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
    await lockStaffSession(tx, actor);
    const current = await clientSiteReview(tx, actor, clientIdRaw, reconcileOnly, true);

    if (current.reviewToken !== reviewToken) {
      throw new UiError(409, 'revision.stale', 'Client-site review state changed since preview. Refresh and review again.');
    }
    if (!current.eligible) {
      throw new UiError(409, 'client-site.ineligible', current.requiredAction);
    }
    const tenantId = current.tenantId !== 'UNCONFIGURED' ? current.tenantId : NIL;
    if (tenantId === NIL) {
      throw new UiError(409, 'external.unconfigured', 'BLOCKED_EXTERNAL: Configure the Microsoft 365 tenant before requesting client-site operations.');
    }

    const now = new Date();
    const operationId = randomUUID();
    const correlationId = randomUUID();
    const kind = reconcileOnly ? 'RECONCILE_CLIENT_SITE_STAFF' : 'PROVISION_CLIENT_SITE';
    const state = 'BLOCKED_EXTERNAL';
    const message = 'BLOCKED_EXTERNAL: Isolated client-sites worker certificate is not configured in this environment.';

    await tx.m365ExternalOperation.create({
      data: {
        id: operationId,
        firmId: actor.firmId,
        kind,
        state,
        tenantId,
        target: current.url ?? `client:${current.clientId}`,
        objectId: null,
        role: null,
        scopeKind: 'CLIENT',
        clientId: current.clientId,
        engagementId: null,
        managedGroupId: null,
        reason,
        requestedByUserId: actor.userId,
        idempotencyKey: null,
        correlationId,
        reconciliation: message,
        boundUserId: null,
        roleGrantId: null,
        createdAt: now,
      },
    });

    await addEvent(tx, actor, kind, now, {
      oldState: current.state,
      newState: state,
      reason,
      result: state,
      targetTenantId: tenantId,
      providerCorrelationId: correlationId,
    });

    return {
      clientId: current.clientId,
      state,
      operationId,
    };
  });
}

async function scopedOperation(client: Prisma.TransactionClient, firmId: string, id: string) {
  const tenantId = await directoryTenant(firmId, client);
  const operation = tenantId && await client.m365ExternalOperation.findFirst({ where: { firmId, tenantId, id } });
  if (!operation) throw new UiError(404, 'operation.not-found', 'Microsoft operation was not found in this firm.');
  return operation;
}

/**
 * Inspect a persisted Microsoft external operation (`GET /api/ui/administration/microsoft365/operations/:id`).
 * Matches `operationReview` in `apps/ui/src/app/features/admin/operations-contracts.ts`.
 */
export async function getExternalOperation(actor: StaffSessionActor, operationIdRaw: string) {
  await requireAdmin(actor);
  const parsedId = guid.safeParse(operationIdRaw);
  if (!parsedId.success) throw new UiError(400, 'request.invalid', 'Valid operation ID is required.');

  const op = await scopedOperation(db, actor.firmId, parsedId.data);

  return {
    operationId: op.id,
    kind: op.kind,
    state: op.state,
    tenantId: op.tenantId.toLowerCase(),
    target: op.target,
    objectId: op.objectId?.toLowerCase() ?? null,
    role: op.role,
    scopeKind: op.scopeKind,
    clientId: op.clientId,
    engagementId: op.engagementId,
    managedGroupId: op.managedGroupId,
    reason: op.reason,
    requestedByUserId: op.requestedByUserId,
    correlationId: op.correlationId,
    reconciliation: op.reconciliation,
  };
}

/**
 * Reconcile/resume a persisted Microsoft external operation (`POST /api/ui/administration/microsoft365/operations/:id/resume`).
 * Never blindly repeats creation/invitation and never returns `temporaryPassword` (always `null`).
 * Matches `externalOperationResult` in `apps/ui/src/app/features/admin/operations-contracts.ts`.
 */
export async function resumeExternalOperation(actor: StaffSessionActor, operationIdRaw: string, body: unknown) {
  await requireAdmin(actor);
  const parsedId = guid.safeParse(operationIdRaw);
  const parsedBody = resumeOperationSchema.safeParse(body);
  if (!parsedId.success || !parsedBody.success) {
    throw new UiError(400, 'request.invalid', 'Review the persisted operation before reconciling.');
  }

  return db.$transaction(async (tx) => {
    await lockStaffSession(tx, actor);
    if (!await currentAdministrator(actor, tx)) throw new UiError(403, 'scope.denied');
    const op = await scopedOperation(tx, actor.firmId, parsedId.data);

    const now = new Date();
    const message = op.state === 'BLOCKED_EXTERNAL'
      ? 'BLOCKED_EXTERNAL: Reconciliation cannot observe Microsoft state without configured Graph credentials. No repeat dispatch was sent.'
      : `Observed persisted operation ${op.id} in state ${op.state}. No blind repeat dispatch was sent.`;

    await addEvent(tx, actor, 'EXTERNAL_OPERATION_RECONCILE_REVIEWED', now, {
      oldState: op.state,
      newState: op.state,
      reason: `Administrator reviewed reconciliation for ${op.kind} (${op.id}).`,
      result: op.state,
      targetTenantId: op.tenantId,
      targetObjectId: op.objectId,
      providerCorrelationId: op.correlationId,
    });

    return {
      operationId: op.id,
      state: op.state,
      message,
      boundUserId: op.boundUserId,
      roleGrantId: op.roleGrantId,
      temporaryPassword: null,
      correlationId: op.correlationId,
    };
  });
}

/**
 * Enroll signed mail authorization evidence (`POST /api/ui/administration/microsoft365/mail-authorization-evidence/enroll`).
 * Returns a single UUID `receiptId` wrapped in `{ value }` (matching `decode(guid, result.value)` in `tenant.ts:225`).
 */
export async function enrollMailAuthorizationEvidence(actor: StaffSessionActor, body: unknown): Promise<string> {
  await requireAdmin(actor);
  const parsed = enrollMailEvidenceSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide valid base64 canonical payload, detached CMS signature, and review confirmation.');
  }

  const payloadBytes = decodeStrictBase64(parsed.data.canonicalPayloadBase64, 'canonicalPayloadBase64');
  const cmsBytes = decodeStrictBase64(parsed.data.detachedCmsBase64, 'detachedCmsBase64');
  if (payloadBytes.byteLength < 1 || payloadBytes.byteLength > 1_048_576) {
    throw new UiError(400, 'request.invalid', 'Canonical payload must be between 1 and 1,048,576 bytes.');
  }
  if (cmsBytes.byteLength < 1 || cmsBytes.byteLength > 65_536) {
    throw new UiError(400, 'request.invalid', 'Detached CMS signature must be between 1 and 65,536 bytes.');
  }

  const payloadSha256 = sha256Bytes(payloadBytes);
  const detachedCmsSha256 = sha256Bytes(cmsBytes);
  const attestationSha256 = computeMailAttestationDigest(payloadBytes, cmsBytes);

  return db.$transaction(async (tx) => {
    const now = new Date();
    const id = randomUUID();
    await tx.m365MailAuthorizationEvidence.create({
      data: {
        id,
        firmId: actor.firmId,
        payloadSha256,
        detachedCmsSha256,
        attestationSha256,
        payloadByteCount: payloadBytes.byteLength,
        cmsByteCount: cmsBytes.byteLength,
        status: 'ENROLLED_PENDING_EXTERNAL_VERIFICATION',
        enrolledByUserId: actor.userId,
        enrolledAt: now,
      },
    });

    await addEvent(tx, actor, 'MAIL_AUTHORIZATION_EVIDENCE_ENROLLED', now, {
      oldState: 'NOT_ENROLLED',
      newState: 'ENROLLED_PENDING_EXTERNAL_VERIFICATION',
      reason: `Enrolled signed mail authorization evidence (${payloadBytes.byteLength}B payload, ${cmsBytes.byteLength}B CMS, attestation ${attestationSha256.slice(0, 16)}).`,
      result: 'ENROLLED',
      targetTenantId: tenantOptions().tenantId || null,
    });

    return id;
  });
}

/**
 * Activate a verified secondary SharePoint archive resource
 * (`POST /api/ui/administration/microsoft365/resources/activate-archive`).
 */
export async function activateSecondaryArchiveResource(actor: StaffSessionActor, body: unknown) {
  await requireAdmin(actor);
  const parsed = activateArchiveResourceSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide all exact verified secondary archive resource fields and review confirmation.');
  }
  const input = parsed.data;
  const expectedRevision = parseRevision(input.expectedRevision);
  if (expectedRevision === null) {
    throw new UiError(400, 'request.invalid', 'Provide a valid positive expectedRevision.');
  }

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
    await lockStaffSession(tx, actor);
    if (!await currentAdministrator(actor, tx)) throw new UiError(403, 'scope.denied');
    const draft = await lockDraft(tx, actor.firmId, input.draftId);
    if (!draft) throw new UiError(404, 'draft.not-found', 'The selected setup draft was not found in this firm.');
    if (draft.revision !== expectedRevision) {
      throw new UiError(409, 'revision.stale', 'The setup draft revision changed. Refresh and review again.');
    }
    if (
      draft.connectionRevisionId !== input.connectionRevisionId ||
      draft.expectedTenantId?.toLowerCase() !== input.tenantId ||
      draft.siteId !== input.siteId ||
      draft.driveId !== input.driveId ||
      draft.rootFolderId !== input.rootFolderId ||
      draft.siteUrl !== input.displayUrl ||
      draft.accessProfile !== input.accessProfile
    ) {
      throw new UiError(409, 'revision.stale', 'Submitted archive resource parameters do not match the current verified draft.');
    }

    const connection = await lockConnection(tx, actor.firmId, input.connectionRevisionId);
    const now = new Date();
    if (!connection || await selectedResourceProof(tx, actor.firmId, draft, connection, now) !== input.capabilityVerificationId) {
      throw new UiError(409, 'verification.required', 'A current verified selected-resource capability check is required before activating the secondary archive resource.');
    }
    const where = { firmId: actor.firmId, driveId: input.driveId };
    const select = { id: true };
    if (await tx.m365FirmWorkspaceConfiguration.findFirst({ where, select }) ||
        await tx.clientWorkspace.findFirst({ where, select }) || await tx.m365RepositoryBinding.findFirst({ where, select })) {
      throw new UiError(409, 'archive.copy-target-working-library', 'Choose an archive library separate from working libraries.');
    }
    const id = randomUUID();
    await tx.m365SecondaryArchiveResource.create({
      data: {
        id,
        firmId: actor.firmId,
        draftId: draft.id,
        draftRevision: draft.revision,
        connectionRevisionId: input.connectionRevisionId,
        capabilityVerificationId: input.capabilityVerificationId,
        tenantId: input.tenantId,
        siteId: input.siteId,
        driveId: input.driveId,
        rootFolderId: input.rootFolderId,
        displayUrl: input.displayUrl,
        accessProfile: input.accessProfile,
        activatedByUserId: actor.userId,
        activatedAt: now,
      },
    });

    await addEvent(tx, actor, 'SECONDARY_ARCHIVE_RESOURCE_ACTIVATED', now, {
      oldState: 'VERIFIED_DRAFT',
      newState: 'ARCHIVE_RESOURCE_ACTIVE',
      reason: `Activated secondary SharePoint archive resource ${input.displayUrl} (draft revision ${draft.revision.toString()}).`,
      result: 'ACTIVATED',
      targetTenantId: input.tenantId,
    });

    return {
      id,
      draftId: draft.id,
      draftRevision: draft.revision.toString(),
      connectionRevisionId: input.connectionRevisionId,
      capabilityVerificationId: input.capabilityVerificationId,
      tenantId: input.tenantId,
      siteId: input.siteId,
      driveId: input.driveId,
      rootFolderId: input.rootFolderId,
      displayUrl: input.displayUrl,
      accessProfile: input.accessProfile,
      activatedAt: now.toISOString(),
    };
  });
}

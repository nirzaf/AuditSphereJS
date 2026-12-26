import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { selectedSiteConfig, sharePointSiteUrl } from '../../platform/selected-site-config.js';
import { uuidv7 } from '../../platform/uuid.js';
import {
  CLIENT_WORKSPACE, ENGAGEMENT_WORKSPACE, defaultManifest, steManifest, validateFolderTemplate,
} from './folder-templates.js';
import { SelectedSiteBlocked, SelectedSiteThrottled, probeBoundary, type ProbeDependencies } from './selected-site-probe.js';
import { archiveLibraryUsable } from './archive-library.js';
import { SELECTED_SITE_PROOF, TenantRefusal, addEvent, currentAdministrator, currentConsentAttemptId, denied,
  fingerprint, lockActor, matchesSelectedSiteProof, tenantOptions, type TenantActor } from './tenant-administration.js';

/**
 * Selected SharePoint resources and folder templates (source SelectedResourceAdministrationQuery,
 * Microsoft365ConfigurationService.SaveSelectedResourceAsync, SaveFolderTemplateAsync, ApproveFolderTemplateAsync,
 * ActivateSelectedResourceAsync and ActivateConnectionAsync, and SelectedSiteBoundaryVerificationService; docs/parity C03
 * and D-P57). Saving, approving and activating change local records only. Only the boundary check calls Microsoft, and it
 * only reads.
 */
type Client = Prisma.TransactionClient | typeof db;
const PROTECTED = ['ACTIVE', 'SUSPENDED', 'BLOCKED'];
/**
 * Staff open files through the application only (R23-D08). The source also had DIRECT_STAFF_COLLABORATION, which gives staff
 * a right on the site itself; a record saved with it stays readable but can no longer be saved, verified or activated.
 */
const ACCESS_PROFILES = ['APP_MEDIATED'];
const PENDING_PROOF = 'boundary-verification-in-progress';
const ARCHIVE_ACTIVATION = 'SELECTED_ARCHIVE_RESOURCE_ACTIVATED';
const PROOF_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const blocked = (message: string) => new TenantRefusal('gate.blocked', message);
const stale = (message: string) => new TenantRefusal('revision.stale', message);
const BOUNDARY_BLOCKED = 'BLOCKED_EXTERNAL: verify Microsoft consent, the selected-site grant, exact resource IDs and the approved unrelated-site denial control.';
const THROTTLED = 'Microsoft temporarily limited the check. Refresh persisted verification status before requesting it again.';

async function administrator(actor: TenantActor, client: Client = db) {
  if (!(await currentAdministrator(actor, client))) throw denied();
}

/** Source IsActivatedArchiveDriveAsync: a library already activated as the secondary archive never becomes a working library. */
async function activatedArchiveDrive(client: Client, firmId: string, driveId: string): Promise<boolean> {
  if (await client.m365SecondaryArchiveResource.findFirst({ where: { firmId, driveId }, select: { id: true } })) return true;
  const rows = await client.$queryRaw<{ found: number }[]>`
    SELECT 1 AS "found" FROM "M365SetupDraft" d JOIN "M365ConnectionRevision" c ON c."id" = d."connectionRevisionId"
    WHERE d."firmId" = ${firmId}::uuid AND c."firmId" = ${firmId}::uuid AND d."driveId" = ${driveId}
      AND d."state" = 'ACTIVE' AND c."state" = 'ACTIVE'
      AND EXISTS (SELECT 1 FROM "M365AdministrationEvent" e WHERE e."firmId" = ${firmId}::uuid AND e."operation" = ${ARCHIVE_ACTIVATION}
        AND e."targetObjectId" = d."id"::text AND e."result" = c."id"::text AND e."targetTenantId" = c."tenantId"
        AND e."actorUserId" = c."approvedByUserId" AND e."createdAt" = c."activatedAt" AND e."oldState" = 'VERIFIED' AND e."newState" = 'ACTIVE')
    LIMIT 1`;
  return rows.length > 0;
}

// ---- Workspace read (source SelectedResourceAdministrationQuery.GetAsync) ----

export async function selectedResourceWorkspace(actor: TenantActor, env: NodeJS.ProcessEnv = process.env) {
  await administrator(actor);
  const draft = await db.m365SetupDraft.findFirst({ where: { firmId: actor.firmId }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }] });
  const connection = draft?.connectionRevisionId ? await db.m365ConnectionRevision.findFirst({ where: { firmId: actor.firmId, id: draft.connectionRevisionId } }) : null;
  const templates = [];
  for (const purpose of [CLIENT_WORKSPACE, ENGAGEMENT_WORKSPACE]) {
    const rows = await db.m365FolderTemplateVersion.findMany({ where: { firmId: actor.firmId, purpose }, orderBy: { version: 'desc' }, take: 50 });
    templates.push(...rows.map(row => ({
      id: row.id, purpose: row.purpose, version: row.version.toString(), manifestJson: row.manifestJson, manifestDigest: row.manifestDigest,
      createdAt: row.createdAt, approvedAt: row.approvedAt,
    })));
  }
  const latest = draft?.expectedTenantId ? await db.m365TenantCapabilityVerification.findFirst({
    where: { firmId: actor.firmId, tenantId: draft.expectedTenantId, capability: 'SELECTED_SITE' }, orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
  }) : null;
  const mismatch = latest?.state === 'VERIFIED' && (!draft?.connectionRevisionId || latest.connectionRevisionId !== draft.connectionRevisionId);
  const invalidProof = latest?.state === 'VERIFIED' && !mismatch && !matchesSelectedSiteProof(latest,
    await currentConsentAttemptId(db, actor.firmId, latest.tenantId, latest.connectionRevisionId), new Date());
  const verification = latest ? {
    state: mismatch || invalidProof ? 'BLOCKED_EXTERNAL' : latest.state,
    diagnosticCode: mismatch ? 'selected-resource-connection-mismatch' :
      invalidProof ? 'selected-resource-verification-mismatch' : latest.diagnosticCode,
    observedAt: latest.observedAt, verificationId: latest.id,
  } : null;
  let probeConfigured = false;
  try { probeConfigured = selectedSiteConfig(env) !== null; } catch { probeConfigured = false; }
  await administrator(actor);
  return {
    probeConfigured,
    workspace: {
      draft: draft ? {
        id: draft.id, revision: draft.revision.toString(), state: draft.state, tenantId: draft.expectedTenantId, siteUrl: draft.siteUrl,
        siteId: draft.siteId, driveId: draft.driveId, rootFolderId: draft.rootFolderId, accessProfile: draft.accessProfile,
        connectionRevisionId: draft.connectionRevisionId, connectionState: connection?.state ?? null, consentState: connection?.consentState ?? null,
      } : null,
      templates,
      clientDefaultManifest: defaultManifest(CLIENT_WORKSPACE), engagementDefaultManifest: defaultManifest(ENGAGEMENT_WORKSPACE),
      clientSteManifest: steManifest(CLIENT_WORKSPACE), engagementSteManifest: steManifest(ENGAGEMENT_WORKSPACE),
      verification,
    },
  };
}

// ---- Saving the selected resource (source SaveSelectedResourceAsync) ----

export type ResourceDraft = { draftId: string; expectedRevision: bigint; siteUrl: string; siteId: string; driveId: string; rootFolderId: string; accessProfile: string };

/** Local metadata only. An edit invalidates any selected-site pass; earlier evidence stays as it was. */
export async function saveSelectedResource(actor: TenantActor, input: ResourceDraft, now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<string> {
  await administrator(actor);
  const configured = tenantOptions(env).tenantId;
  if (input.expectedRevision < 1n || !configured || !sharePointSiteUrl(input.siteUrl)
    || [input.siteId, input.driveId, input.rootFolderId].some(value => value.trim() === '' || value.length > 500 || CONTROL.test(value))
    || !ACCESS_PROFILES.includes(input.accessProfile))
    throw new TenantRefusal('m365.setup.invalid', 'Provide the exact HTTPS SharePoint site, library, root and supported access profile.');
  return db.$transaction(async tx => {
    await lockActor(tx, actor);
    const [draft] = await tx.$queryRaw<{ id: string; revision: bigint; state: string; expectedTenantId: string | null; connectionRevisionId: string | null;
      siteUrl: string | null; siteId: string | null; driveId: string | null; rootFolderId: string | null; accessProfile: string }[]>`
      SELECT "id", "revision", "state", "expectedTenantId", "connectionRevisionId", "siteUrl", "siteId", "driveId", "rootFolderId", "accessProfile"
      FROM "M365SetupDraft" WHERE "id" = ${input.draftId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!draft || draft.expectedTenantId !== configured) throw denied();
    if (draft.revision !== input.expectedRevision) throw stale('Reload and review the current draft revision.');
    if (PROTECTED.includes(draft.state)) throw new TenantRefusal('protected-state.denied', 'This configuration is protected. Prepare a separately reviewed replacement draft.');
    if (draft.connectionRevisionId && await tx.m365ConnectionRevision.count({ where: { firmId: actor.firmId, id: draft.connectionRevisionId, state: 'ACTIVE' } }) > 0)
      throw new TenantRefusal('protected-state.denied', 'An active connection cannot be edited in place.');
    const previous = fingerprint(draft.siteUrl, draft.siteId, draft.driveId, draft.rootFolderId, draft.accessProfile);
    const saved = await tx.m365SetupDraft.update({ where: { id: draft.id }, data: {
      siteUrl: input.siteUrl.trim(), siteId: input.siteId.trim(), driveId: input.driveId.trim(), rootFolderId: input.rootFolderId.trim(),
      accessProfile: input.accessProfile, state: draft.connectionRevisionId ? 'VALIDATING' : 'DRAFT', revision: { increment: 1 }, updatedAt: now,
    } });
    await tx.m365TenantCapabilityVerification.create({ data: {
      id: uuidv7(), firmId: actor.firmId, tenantId: configured, connectionRevisionId: draft.connectionRevisionId, capability: 'SELECTED_SITE',
      permission: 'Sites.Selected', state: 'BLOCKED_EXTERNAL', diagnosticCode: 'selected-resource-draft-edited', observedAt: now, observedByUserId: actor.userId,
    } });
    await addEvent(tx, actor, 'SELECTED_RESOURCE_DRAFT_SAVED', now, {
      oldState: previous, newState: fingerprint(saved.siteUrl, saved.siteId, saved.driveId, saved.rootFolderId, saved.accessProfile),
      reason: 'Administrator reviewed exact selected site, library, root and access profile', result: draft.id, targetTenantId: configured,
    });
    await administrator(actor, tx);
    return draft.id;
  });
}

// ---- Folder templates (source SaveFolderTemplateAsync and ApproveFolderTemplateAsync) ----

export type FolderTemplateResult = { id: string; purpose: string; version: number; manifestJson: string; manifestDigest: string; nodeCount: number };

export async function saveFolderTemplate(actor: TenantActor, input: { purpose: string; manifestJson: string; expectedVersion: bigint },
  now = new Date()): Promise<FolderTemplateResult> {
  const check = validateFolderTemplate(input.purpose, input.manifestJson);
  if (!check.ok) throw new TenantRefusal('m365.template.invalid', check.message);
  if (input.expectedVersion < 0n) throw new TenantRefusal('m365.template.invalid', 'The expected template version is invalid.');
  await administrator(actor);
  const template = check.value;
  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`auditsphere.m365.template:${actor.firmId}:${template.purpose}`}, 0))`;
    const [current] = await tx.$queryRaw<{ id: string; version: bigint; manifestJson: string; manifestDigest: string }[]>`
      SELECT "id", "version", "manifestJson", "manifestDigest" FROM "M365FolderTemplateVersion"
      WHERE "firmId" = ${actor.firmId}::uuid AND "purpose" = ${template.purpose} ORDER BY "version" DESC LIMIT 1 FOR UPDATE`;
    if (input.expectedVersion !== (current?.version ?? 0n)) throw stale('The template changed; reload the current version before saving.');
    if (current && current.manifestDigest === template.manifestDigest)
      return { id: current.id, purpose: template.purpose, version: Number(current.version), manifestJson: current.manifestJson, manifestDigest: current.manifestDigest, nodeCount: template.nodeCount };
    const created = await tx.m365FolderTemplateVersion.create({ data: {
      id: uuidv7(), firmId: actor.firmId, purpose: template.purpose, version: (current?.version ?? 0n) + 1n, manifestJson: template.canonicalManifestJson,
      manifestDigest: template.manifestDigest, createdByUserId: actor.userId, createdAt: now,
    } });
    await addEvent(tx, actor, 'FOLDER_TEMPLATE_SAVED', now, {
      oldState: current?.manifestDigest ?? 'NONE', newState: created.manifestDigest, reason: 'Administrator saved a reviewed folder manifest', result: created.id,
    });
    await administrator(actor, tx);
    return { id: created.id, purpose: created.purpose, version: Number(created.version), manifestJson: created.manifestJson, manifestDigest: created.manifestDigest, nodeCount: template.nodeCount };
  });
}

/** The template must be one the administrator can see in the workspace, with the exact digest they reviewed. */
export async function approveFolderTemplate(actor: TenantActor, templateId: string, expectedDigest: string, now = new Date()): Promise<true> {
  const workspace = await selectedResourceWorkspace(actor);
  const template = workspace.workspace.templates.find(row => row.id === templateId);
  if (!template) throw new TenantRefusal('scope.denied', 'The template is unavailable.');
  if (template.manifestDigest !== expectedDigest) throw stale('Review the exact template digest before approval.');
  await administrator(actor);
  await db.$transaction(async tx => {
    const [row] = await tx.$queryRaw<{ id: string; approvedAt: Date | null }[]>`
      SELECT "id", "approvedAt" FROM "M365FolderTemplateVersion" WHERE "id" = ${templateId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!row) throw new TenantRefusal('scope.denied', 'The template is unavailable.');
    if (row.approvedAt) return;
    await tx.m365FolderTemplateVersion.update({ where: { id: row.id }, data: { approvedAt: now, approvedByUserId: actor.userId } });
    await addEvent(tx, actor, 'FOLDER_TEMPLATE_APPROVED', now, {
      oldState: 'UNAPPROVED', newState: 'APPROVED', reason: 'Administrator reviewed the immutable folder manifest', result: row.id,
    });
    await administrator(actor, tx);
  });
  return true;
}

// ---- Boundary check (source SelectedSiteBoundaryVerificationService.VerifyDraftAsync) ----

type DraftLock = { accessProfile: string; id: string; revision: bigint; state: string; expectedTenantId: string | null; connectionRevisionId: string | null;
  siteUrl: string | null; siteId: string | null; driveId: string | null; rootFolderId: string | null };
type ConnectionLock = { id: string; tenantId: string; state: string; consentState: string; runtimeCredentialReference: string };

async function lockFirmShared(tx: Prisma.TransactionClient, actor: TenantActor) {
  const firm = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Firm" WHERE "id" = ${actor.firmId}::uuid FOR SHARE`;
  if (firm.length !== 1) throw new SelectedSiteBlocked('selected-resource-firm-unavailable');
  await administrator(actor, tx);
}
const DRAFT_COLUMNS = Prisma.sql`"id", "revision", "state", "expectedTenantId", "connectionRevisionId", "accessProfile", "siteUrl", "siteId", "driveId", "rootFolderId"`;
const CONNECTION_COLUMNS = Prisma.sql`"id", "tenantId", "state", "consentState", "runtimeCredentialReference"`;
export const lockDraft = async (tx: Prisma.TransactionClient, firmId: string, draftId: string) => (await tx.$queryRaw<DraftLock[]>`
  SELECT ${DRAFT_COLUMNS} FROM "M365SetupDraft" WHERE "firmId" = ${firmId}::uuid AND "id" = ${draftId}::uuid FOR UPDATE`)[0];
export const lockConnection = async (tx: Prisma.TransactionClient, firmId: string, connectionId: string) => (await tx.$queryRaw<ConnectionLock[]>`
  SELECT ${CONNECTION_COLUMNS} FROM "M365ConnectionRevision" WHERE "firmId" = ${firmId}::uuid AND "id" = ${connectionId}::uuid FOR UPDATE`)[0];

/** Both activation paths lock the draft and connection first. Select the newest
 * observations before checking the result, so a later refusal supersedes a pass.
 * Compare timestamps in PostgreSQL to retain sub-millisecond precision. */
export async function selectedResourceProof(tx: Prisma.TransactionClient, firmId: string,
  draft: DraftLock, connection: ConnectionLock, now: Date): Promise<string | null> {
  if (draft.state !== 'VERIFIED' || connection.state !== 'VERIFIED' || connection.consentState !== 'VERIFIED' ||
      draft.connectionRevisionId !== connection.id || draft.expectedTenantId !== connection.tenantId ||
      !draft.siteId || !draft.driveId || !draft.rootFolderId || !draft.siteUrl || !sharePointSiteUrl(draft.siteUrl) ||
      !ACCESS_PROFILES.includes(draft.accessProfile)) return null;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    WITH latest AS (
      SELECT * FROM "M365TenantCapabilityVerification"
      WHERE "firmId" = ${firmId}::uuid AND "tenantId" = ${connection.tenantId}::uuid AND capability = 'SELECTED_SITE'
      ORDER BY "observedAt" DESC, id DESC LIMIT 1
    ), evidence AS (
      SELECT DISTINCT ON ("resourceKind") * FROM "M365IntegrationVerificationEvidence"
      WHERE "firmId" = ${firmId}::uuid AND "setupDraftId" = ${draft.id}::uuid
        AND "resourceKind" IN ('SITE', 'DRIVE', 'ROOT')
      ORDER BY "resourceKind", "observedAt" DESC, id DESC
    )
    SELECT v.id FROM latest v
    JOIN "M365TenantConsentAttempt" c ON c.id = v."consentAttemptId" AND c."firmId" = v."firmId"
      AND c."setupDraftId" = ${draft.id}::uuid AND c."expectedTenantId" = v."tenantId"
      AND c.state = 'CONSENT_VERIFIED' AND c."consentVerifiedAt" <= v."observedAt"
    WHERE v."connectionRevisionId" = ${connection.id}::uuid AND v.permission = 'Sites.Selected'
      AND v.state = 'VERIFIED' AND v."diagnosticCode" = ${SELECTED_SITE_PROOF}
      AND v."observedAt" BETWEEN ${new Date(now.getTime() - PROOF_MAX_AGE_MS)} AND ${now}
      AND EXISTS (SELECT 1 FROM "M365IntegrationVerificationEvidence" t
        WHERE t."firmId" = v."firmId" AND t."setupDraftId" = c."setupDraftId" AND t."connectionRevisionId" = v."connectionRevisionId"
          AND t."resourceKind" = 'TENANT' AND t."resourceId" = v."tenantId"::text AND t.operation = 'CONSENT' AND t.result = 'PASS'
          AND t."observedAt" = c."consentVerifiedAt" AND t."identityReference" = c."consentingObjectId"::text)
      AND (SELECT count(*) FROM evidence e WHERE e."connectionRevisionId" = v."connectionRevisionId"
        AND e."observedAt" = v."observedAt" AND e.operation = 'GRAPH_BOUNDARY_READ' AND e.result = 'PASS'
        AND e."identityReference" = ${connection.runtimeCredentialReference}
        AND e."resourceId" = CASE e."resourceKind" WHEN 'SITE' THEN ${draft.siteId}
          WHEN 'DRIVE' THEN ${draft.driveId} WHEN 'ROOT' THEN ${draft.rootFolderId} END) = 3`;
  return rows[0]?.id ?? null;
}

/**
 * Records exact-revision selected-site evidence only after the positive resource read and the unrelated-site denial both
 * succeed. A pending row is committed before any Microsoft call, so a failed retry cannot leave an older pass usable.
 */
export async function verifySelectedResource(actor: TenantActor, draftId: string, expectedRevision: bigint,
  env: NodeJS.ProcessEnv = process.env, dependencies: ProbeDependencies = {}): Promise<true> {
  await administrator(actor);
  const workspace = await selectedResourceWorkspace(actor, env);
  const shown = workspace.workspace.draft;
  if (!shown || shown.id !== draftId) throw new TenantRefusal('scope.denied', 'The resource draft is unavailable.');
  if (shown.revision !== expectedRevision.toString()) throw stale('Reload the exact resource draft before verification.');
  try {
    const pendingId = uuidv7();
    await db.$transaction(async tx => {
      await lockFirmShared(tx, actor);
      const draft = await lockDraft(tx, actor.firmId, draftId);
      const connection = draft?.connectionRevisionId ? await lockConnection(tx, actor.firmId, draft.connectionRevisionId) : undefined;
      await administrator(actor, tx);
      if (!draft || !connection || connection.consentState !== 'VERIFIED' || connection.state === 'ACTIVE' || draft.expectedTenantId !== connection.tenantId)
        throw new SelectedSiteBlocked('selected-resource-consent-unverified');
      if (draft.revision !== expectedRevision) throw new SelectedSiteBlocked('selected-resource-draft-changed');
      await tx.m365TenantCapabilityVerification.create({ data: {
        id: pendingId, firmId: actor.firmId, connectionRevisionId: connection.id, tenantId: connection.tenantId, capability: 'SELECTED_SITE',
        permission: 'Sites.Selected', state: 'BLOCKED_EXTERNAL', diagnosticCode: PENDING_PROOF, observedByUserId: actor.userId, observedAt: new Date(),
      } });
    });

    // Source ProbeDraftAsync: the target is the saved draft and its connection, read again from the database.
    const draft = await db.m365SetupDraft.findFirst({ where: { id: draftId, firmId: actor.firmId } });
    const connection = draft?.connectionRevisionId ? await db.m365ConnectionRevision.findFirst({ where: { id: draft.connectionRevisionId, firmId: actor.firmId } }) : null;
    const live = ['CONSENT_REQUIRED', 'VALIDATING', 'VERIFIED'];
    if (!draft || !connection || !live.includes(draft.state) || !live.includes(connection.state) || connection.tenantId !== draft.expectedTenantId
      || !connection.runtimeCredentialReference.trim() || !draft.siteId?.trim() || !draft.driveId?.trim() || !draft.rootFolderId?.trim()
      || !draft.siteUrl || !sharePointSiteUrl(draft.siteUrl) || !ACCESS_PROFILES.includes(draft.accessProfile))
      throw new SelectedSiteBlocked('selected-resource-binding-unverified');
    const config = selectedSiteConfig(env);
    if (!config) throw new SelectedSiteBlocked('selected-resource-negative-control-invalid');
    const observed = { revision: draft.revision, connectionId: connection.id, tenantId: connection.tenantId, siteUrl: draft.siteUrl,
      siteId: draft.siteId, driveId: draft.driveId, rootFolderId: draft.rootFolderId };
    await probeBoundary(config, { tenantId: observed.tenantId, credentialReference: connection.runtimeCredentialReference, siteUrl: observed.siteUrl,
      siteId: observed.siteId, driveId: observed.driveId, rootFolderId: observed.rootFolderId }, dependencies);

    await db.$transaction(async tx => {
      await lockFirmShared(tx, actor);
      const current = await lockDraft(tx, actor.firmId, draftId);
      const connectionNow = await lockConnection(tx, actor.firmId, observed.connectionId);
      if (!current || !connectionNow || current.revision !== observed.revision || current.connectionRevisionId !== connectionNow.id
        || connectionNow.consentState !== 'VERIFIED' || connectionNow.state === 'ACTIVE' || current.expectedTenantId !== observed.tenantId
        || connectionNow.tenantId !== observed.tenantId || current.siteId !== observed.siteId || current.driveId !== observed.driveId
        || current.rootFolderId !== observed.rootFolderId || current.siteUrl !== observed.siteUrl)
        throw new SelectedSiteBlocked('selected-resource-draft-changed');
      const consent = await tx.m365TenantConsentAttempt.findFirst({
        where: { firmId: actor.firmId, setupDraftId: draftId, expectedTenantId: observed.tenantId, state: 'CONSENT_VERIFIED' },
        orderBy: [{ consentVerifiedAt: 'desc' }, { id: 'desc' }], select: { id: true },
      });
      if (!consent) throw new SelectedSiteBlocked('selected-resource-consent-unverified');
      const latest = await tx.m365TenantCapabilityVerification.findFirst({
        where: { firmId: actor.firmId, tenantId: observed.tenantId, capability: 'SELECTED_SITE' }, orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
      });
      if (!latest || latest.id !== pendingId || latest.connectionRevisionId !== connectionNow.id || latest.state !== 'BLOCKED_EXTERNAL'
        || latest.diagnosticCode !== PENDING_PROOF || latest.observedByUserId !== actor.userId)
        throw new SelectedSiteBlocked('selected-resource-verification-superseded');
      const now = new Date();
      for (const [kind, id] of [['SITE', observed.siteId], ['DRIVE', observed.driveId], ['ROOT', observed.rootFolderId]] as const) {
        await tx.m365IntegrationVerificationEvidence.create({ data: {
          id: uuidv7(), firmId: actor.firmId, setupDraftId: draftId, connectionRevisionId: connectionNow.id, resourceKind: kind, resourceId: id,
          operation: 'GRAPH_BOUNDARY_READ', identityReference: connectionNow.runtimeCredentialReference, result: 'PASS',
          evidenceReference: `Exact resource read; denied synthetic control ${config.negativeControlSiteUrl}`, observedAt: now,
        } });
      }
      await tx.m365TenantCapabilityVerification.create({ data: {
        id: uuidv7(), firmId: actor.firmId, connectionRevisionId: connectionNow.id, consentAttemptId: consent.id, tenantId: observed.tenantId,
        capability: 'SELECTED_SITE', permission: 'Sites.Selected', state: 'VERIFIED', diagnosticCode: SELECTED_SITE_PROOF, observedByUserId: actor.userId, observedAt: now,
      } });
      await tx.m365ConnectionRevision.update({ where: { id: connectionNow.id }, data: { state: 'VERIFIED', verifiedAt: now } });
      await tx.m365SetupDraft.update({ where: { id: current.id }, data: { state: 'VERIFIED', revision: { increment: 1 }, updatedAt: now } });
      await addEvent(tx, actor, 'SELECTED_RESOURCE_BOUNDARY_VERIFIED', now, {
        oldState: 'UNVERIFIED', newState: 'VERIFIED', reason: 'Administrator requested exact resource and unrelated-site denial checks',
        result: SELECTED_SITE_PROOF, targetTenantId: observed.tenantId,
      });
    });
  } catch (error) {
    if (error instanceof SelectedSiteThrottled) throw blocked(THROTTLED);
    if (error instanceof SelectedSiteBlocked) throw blocked(BOUNDARY_BLOCKED);
    throw error;
  }
  await administrator(actor);
  return true;
}

// ---- Activation (source ActivateSelectedResourceAsync and ActivateConnectionAsync) ----

/**
 * Activates the verified working site with an approved client template as the default for future client workspaces. It
 * creates the local binding only; folders are created when engagements are provisioned (C03 step 4).
 */
export async function activateSelectedResource(actor: TenantActor, draftId: string, expectedRevision: bigint, templateId: string): Promise<string> {
  await administrator(actor);
  const draft = await db.m365SetupDraft.findFirst({ where: { firmId: actor.firmId, id: draftId } });
  if (!draft) throw denied();
  if (draft.revision !== expectedRevision) throw stale('Reload the exact resource draft before activation.');
  const request = { connectionRevisionId: draft.connectionRevisionId ?? '', siteId: draft.siteId ?? '', driveId: draft.driveId ?? '',
    rootFolderId: draft.rootFolderId ?? '', displayUrl: draft.siteUrl ?? '', accessProfile: draft.accessProfile };
  if (!request.connectionRevisionId || !request.siteId.trim() || !request.driveId.trim() || !request.rootFolderId.trim()
    || !sharePointSiteUrl(request.displayUrl) || !ACCESS_PROFILES.includes(request.accessProfile))
    throw new TenantRefusal('m365.activation.invalid', 'A verified site, library, root, HTTPS URL, template and access profile are required.');

  return db.$transaction(async tx => {
    await lockActor(tx, actor);
    const locked = await lockDraft(tx, actor.firmId, draftId);
    const connection = await lockConnection(tx, actor.firmId, request.connectionRevisionId);
    const template = await tx.m365FolderTemplateVersion.findFirst({ where: { id: templateId, firmId: actor.firmId, purpose: CLIENT_WORKSPACE } });
    await administrator(actor, tx);
    if (!locked || !connection || !template || locked.connectionRevisionId !== connection.id)
      throw new TenantRefusal('scope.denied', 'The activation records are unavailable.');
    if (locked.revision !== expectedRevision) throw stale('The setup draft changed; reload before activation.');
    if (connection.state !== 'VERIFIED' || connection.consentState !== 'VERIFIED' || !template.approvedAt)
      throw blocked('Connection evidence and an approved client template are required before activation.');
    if (locked.expectedTenantId !== connection.tenantId || locked.siteId !== request.siteId || locked.driveId !== request.driveId
      || locked.rootFolderId !== request.rootFolderId || locked.siteUrl !== request.displayUrl)
      throw stale('The activation binding does not match the verified draft.');
    if (await activatedArchiveDrive(tx, actor.firmId, request.driveId)) throw blocked('An activated secondary archive library cannot become a working library.');

    const now = new Date();
    if (!await selectedResourceProof(tx, actor.firmId, locked, connection, now))
      throw blocked('A current provider-verified selected-site boundary is required before activation.');

    const existing = await tx.m365FirmWorkspaceConfiguration.findFirst({ where: { firmId: actor.firmId, connectionRevisionId: connection.id }, select: { id: true } });
    if (existing) return existing.id;
    await tx.m365FirmWorkspaceConfiguration.updateMany({ where: { firmId: actor.firmId, defaultForFutureClients: true }, data: { defaultForFutureClients: false } });
    const workspace = await tx.m365FirmWorkspaceConfiguration.create({ data: {
      id: uuidv7(), firmId: actor.firmId, connectionRevisionId: connection.id, tenantId: connection.tenantId, siteId: request.siteId,
      driveId: request.driveId, rootFolderId: request.rootFolderId, displayUrl: request.displayUrl.trim(), accessProfile: request.accessProfile,
      folderTemplateVersionId: template.id, defaultForFutureClients: true, createdAt: now,
    } });
    await addEvent(tx, actor, 'SELECTED_WORKSPACE_ACTIVATED', now, {
      oldState: connection.state, newState: 'ACTIVE', reason: 'Administrator reviewed the exact selected resource and approved template',
      result: workspace.id, targetTenantId: connection.tenantId,
    });
    await tx.m365ConnectionRevision.update({ where: { id: connection.id }, data: { state: 'ACTIVE', approvedByUserId: actor.userId, activatedAt: now } });
    const saved = await tx.m365SetupDraft.update({ where: { id: locked.id }, data: { state: 'ACTIVE', revision: { increment: 1 }, updatedAt: now }, select: { setupSessionId: true } });
    // The setup session already records when it was claimed (D-P55); activation moves it to ACTIVE only (D-P57).
    await tx.m365SetupSession.updateMany({ where: { id: saved.setupSessionId, firmId: actor.firmId }, data: { state: 'ACTIVE', revision: { increment: 1 } } });
    return workspace.id;
  });
}

/** Caller holds a shared firm lock. Resolve once at registration, then recheck
 * the pinned activation without substituting another resource. A library from the archive's own setup record needs its
 * newest check to pass (D-P119); one activated from the daily setup draft needs exactly the check it was activated with. */
export async function verifiedArchiveResource(tx: Prisma.TransactionClient, firmId: string,
  target: { tenantId: string; siteId: string; driveId: string; libraryRootItemId: string }, id?: string) {
  const resource = await tx.m365SecondaryArchiveResource.findFirst({
    where: { firmId, ...(id ? { id } : {}), tenantId: target.tenantId, siteId: target.siteId,
      driveId: target.driveId, rootFolderId: target.libraryRootItemId },
    orderBy: [{ activatedAt: 'desc' }, { id: 'desc' }],
  });
  if (!resource) return null;
  if (await tx.m365ArchiveLibrary.findFirst({ where: { firmId, id: resource.draftId }, select: { id: true } }))
    return await archiveLibraryUsable(tx, firmId, resource.draftId) ? resource.id : null;
  // Everyday work with the API's login, which may not lock setup rows itself.
  const [lock] = await tx.$queryRaw<{ held: boolean }[]>`
    SELECT public.lock_m365_setup(${firmId}::uuid, ${resource.draftId}::uuid, ${resource.connectionRevisionId}::uuid) AS held`;
  if (!lock?.held) return null;
  const [draft] = await tx.$queryRaw<DraftLock[]>`SELECT ${DRAFT_COLUMNS} FROM "M365SetupDraft" WHERE "firmId" = ${firmId}::uuid AND "id" = ${resource.draftId}::uuid`;
  if (!draft || draft.revision !== resource.draftRevision || draft.expectedTenantId !== resource.tenantId ||
      draft.connectionRevisionId !== resource.connectionRevisionId || draft.siteId !== resource.siteId ||
      draft.driveId !== resource.driveId || draft.rootFolderId !== resource.rootFolderId ||
      draft.siteUrl !== resource.displayUrl || draft.accessProfile !== resource.accessProfile) return null;
  const [connection] = await tx.$queryRaw<ConnectionLock[]>`SELECT ${CONNECTION_COLUMNS} FROM "M365ConnectionRevision" WHERE "firmId" = ${firmId}::uuid AND "id" = ${resource.connectionRevisionId}::uuid`;
  if (!connection || await selectedResourceProof(tx, firmId, draft, connection, new Date()) !== resource.capabilityVerificationId)
    return null;
  return resource.id;
}

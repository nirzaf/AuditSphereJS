import { createHash, randomBytes } from 'node:crypto';
import { Prisma, type M365TenantCapabilityVerification } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { SELECTED_SITE_CREDENTIAL_REFERENCE } from '../../platform/selected-site-config.js';
import { approvedSetupIdentity, installationOptions } from '../../platform/setup-identity.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { tenantConsentConfig } from '../../platform/tenant-consent-config.js';
import { uuidv7 } from '../practice/firm-ledger.js';
import { firmAdministrator } from '../practice/resource-planning.js';

/**
 * Microsoft 365 tenant administration (source TenantAdministrationWorkspaceQuery, TenantConnectionQuery,
 * TenantCapabilityService, Microsoft365SetupProgressQuery, Microsoft365InstallationService.PrepareTenantAsync,
 * Microsoft365ConfigurationService.PrepareConnectionRevisionAsync and TenantSetupMetadataWorkspace; docs/parity C03 and
 * D-P56). Everything here reads or writes local records only; nothing calls Microsoft.
 */
type Client = Prisma.TransactionClient | typeof db;
export type TenantActor = Pick<StaffSessionActor, 'userId' | 'firmId' | 'generation'>;
export class TenantRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SETUP_WINDOW_MS = 30 * 60 * 1000;
const INT64_MAX = 9223372036854775807n;
const PROTECTED = ['ACTIVE', 'SUSPENDED', 'BLOCKED'];
export const denied = () => new TenantRefusal('scope.denied', 'Access denied.');
const installationDenied = () => new TenantRefusal('scope.denied', 'Initial installation setup is not available to this identity.');

/** Source Microsoft365PermissionMatrix rows, in their order. No capability ships without a row. */
const SELECTED_SITE_PERMISSION = 'Sites.Selected';
export const SELECTED_SITE_PROOF = 'exact-resource-and-control-denial';
export const PERMISSION_MATRIX = [
  { capability: 'SIGN_IN', displayName: 'Sign-in', permission: 'openid profile email' },
  { capability: 'DIRECTORY_READ', displayName: 'Microsoft directory', permission: 'User.Read.All' },
  { capability: 'SELECTED_SITE', displayName: 'Selected SharePoint site', permission: SELECTED_SITE_PERMISSION },
  { capability: 'OUTBOUND_MAIL', displayName: 'Outbound mail', permission: 'Mail.Send' },
  { capability: 'TENANT_USER_PROVISIONING', displayName: 'Create Microsoft 365 users', permission: 'User.Create' },
  { capability: 'GUEST_INVITATION', displayName: 'Guest invitations', permission: 'User.Invite.All' },
  { capability: 'GROUP_MEMBERSHIP', displayName: 'Managed group membership', permission: 'GroupMember.ReadWrite.All' },
] as const;
export type Capability = typeof PERMISSION_MATRIX[number]['capability'];

/**
 * Source TenantAdministrationOptions as this deployment sets them. Sign-in and the selected site are always on; outbound
 * mail follows NOTIFICATION_PROVIDER=graph. Directory reading, user creation, guest invitations and group membership are
 * not offered here, so they stay off (D-P56).
 */
export type TenantOptions = { tenantId: string; outboundMailEnabled: boolean; maxAgeMs: number };
export function tenantOptions(env: NodeJS.ProcessEnv = process.env): TenantOptions {
  const tenant = env.M365_TENANT_ID ?? '';
  return { tenantId: UUID.test(tenant) ? tenant.toLowerCase() : '', outboundMailEnabled: env.NOTIFICATION_PROVIDER === 'graph', maxAgeMs: 24 * 60 * 60 * 1000 };
}
export const capabilityEnabled = (options: TenantOptions, capability: string) =>
  capability === 'SIGN_IN' || capability === 'SELECTED_SITE' || (capability === 'OUTBOUND_MAIL' && options.outboundMailEnabled);

/** Source TenantAdministration.IsCurrentAdministratorAsync: the firm-wide Administrator. */
export const currentAdministrator = (actor: TenantActor, client: Client = db) => firmAdministrator(actor, client);

/** Source TenantAdministration.Fingerprint: SHA-256 hex over the parts joined by the unit separator. */
export const fingerprint = (...parts: (string | null | undefined)[]) =>
  createHash('sha256').update(parts.map(part => part ?? '').join('\u001f'), 'utf8').digest('hex');
const clip = (value: string, max: number) => !value ? '-' : value.length <= max ? value : value.slice(0, max);

/** Source TenantAdministration.AddEvent. */
export async function addEvent(client: Client, actor: TenantActor, operation: string, now: Date, event: {
  oldState: string; newState: string; reason: string; result: string; targetTenantId?: string | null; targetObjectId?: string | null;
  roleScopeChange?: string | null; providerCorrelationId?: string | null;
}) {
  await client.m365AdministrationEvent.create({ select: { id: true }, data: {
    id: uuidv7(), firmId: actor.firmId, actorUserId: actor.userId, operation,
    targetTenantId: event.targetTenantId ?? null, targetObjectId: event.targetObjectId ?? null,
    roleScopeChange: event.roleScopeChange ? clip(event.roleScopeChange, 600) : null,
    providerCorrelationId: event.providerCorrelationId ? clip(event.providerCorrelationId, 200) : null,
    oldState: clip(event.oldState, 300), newState: clip(event.newState, 300),
    reason: clip(event.reason.trim() || '-', 1000), result: clip(event.result, 60), createdAt: now,
  } });
}

export type CapabilityStatus = {
  capability: string; displayName: string; permission: string; enabled: boolean; state: string;
  lastVerifiedAt: Date | null; stale: boolean; diagnosticCode: string; authorizationEvidence: null;
};

/** Source TenantCapabilityService.CurrentConnectionIdAsync: the newest connection revision for the tenant. */
export async function currentConnectionId(client: Client, firmId: string, tenantId: string): Promise<string | null> {
  if (!tenantId) return null;
  const row = await client.m365ConnectionRevision.findFirst({ where: { firmId, tenantId }, orderBy: { revision: 'desc' }, select: { id: true } });
  return row?.id ?? null;
}

/** Source CurrentConsentAttemptIdAsync: the verified consent for the one draft bound to the current connection. */
export async function currentConsentAttemptId(client: Client, firmId: string, tenantId: string, connectionId: string | null): Promise<string | null> {
  if (!connectionId) return null;
  const connection = await client.m365ConnectionRevision.findFirst({
    where: { firmId, id: connectionId, tenantId }, select: { consentState: true, state: true, createdAt: true },
  });
  if (!connection || connection.consentState !== 'VERIFIED' || connection.state === 'SUSPENDED' || connection.state === 'BLOCKED') return null;
  const drafts = await client.m365SetupDraft.findMany({ where: { firmId, expectedTenantId: tenantId, connectionRevisionId: connectionId }, select: { id: true }, take: 2 });
  if (drafts.length !== 1) return null;
  const attempt = await client.m365TenantConsentAttempt.findFirst({
    where: { firmId, setupDraftId: drafts[0]!.id, expectedTenantId: tenantId, state: 'CONSENT_VERIFIED', consentVerifiedAt: { not: null, gte: connection.createdAt } },
    orderBy: [{ consentVerifiedAt: 'desc' }, { id: 'desc' }], select: { id: true },
  });
  return attempt?.id ?? null;
}

export function matchesSelectedSiteProof(
  row: Pick<M365TenantCapabilityVerification, 'consentAttemptId' | 'permission' | 'diagnosticCode' | 'observedAt'>,
  consentAttemptId: string | null, now: Date,
): boolean {
  return !!consentAttemptId && row.consentAttemptId === consentAttemptId && row.permission === SELECTED_SITE_PERMISSION &&
    row.diagnosticCode === SELECTED_SITE_PROOF && row.observedAt <= now;
}

/**
 * Source TenantCapabilityService.StatusesAsync. Outbound mail stays unverified until signed authorization evidence is
 * enrolled (C03 step 6); a Mail.Send role alone proves neither the sender boundary nor the delivery path.
 */
export async function capabilityStatuses(client: Client, firmId: string, options: TenantOptions, now: Date): Promise<CapabilityStatus[]> {
  const tenantId = options.tenantId;
  const connectionId = await currentConnectionId(client, firmId, tenantId);
  const consentAttemptId = await currentConsentAttemptId(client, firmId, tenantId, connectionId);
  // Selected-site edits and pending probes invalidate a pass before a new consent-bound
  // result exists. Choose the latest observation first, as the activation gate does.
  type Observation = Pick<M365TenantCapabilityVerification, 'capability' | 'permission' | 'state' | 'observedAt' |
    'diagnosticCode' | 'connectionRevisionId' | 'consentAttemptId'>;
  const rows = connectionId && consentAttemptId ? await client.$queryRaw<Observation[]>`
    SELECT DISTINCT ON (capability) capability, permission, state, "observedAt", "diagnosticCode",
      "connectionRevisionId", "consentAttemptId"
    FROM "M365TenantCapabilityVerification"
    WHERE "firmId" = ${firmId}::uuid AND "tenantId" = ${tenantId}::uuid
      AND (capability = 'SELECTED_SITE' OR
        ("connectionRevisionId" = ${connectionId}::uuid AND "consentAttemptId" = ${consentAttemptId}::uuid))
    ORDER BY capability, "observedAt" DESC, id DESC` : [];
  return PERMISSION_MATRIX.map(row => {
    const base = { capability: row.capability, displayName: row.displayName, permission: row.permission, authorizationEvidence: null };
    const enabled = capabilityEnabled(options, row.capability);
    const latest = rows.find(candidate => candidate.capability === row.capability);
    if (row.capability === 'SIGN_IN') return { ...base, enabled: true, state: tenantId ? 'VERIFIED' : 'BLOCKED_EXTERNAL', lastVerifiedAt: null, stale: false,
      diagnosticCode: tenantId ? 'sign-in-configured' : 'tenant-not-configured' };
    if (!enabled) return { ...base, enabled: false, state: 'DISABLED', lastVerifiedAt: latest?.observedAt ?? null, stale: false, diagnosticCode: 'capability-disabled' };
    if (row.capability === 'OUTBOUND_MAIL') return { ...base, enabled: true, state: 'NOT_VERIFIED', lastVerifiedAt: null, stale: false,
      diagnosticCode: 'mail-authorization-bound-evidence-required' };
    if (!latest) return { ...base, enabled: true, state: 'NOT_VERIFIED', lastVerifiedAt: null, stale: false, diagnosticCode: 'not-verified' };
    if (row.capability === 'SELECTED_SITE' && (latest.connectionRevisionId !== connectionId ||
        latest.state === 'VERIFIED' && !matchesSelectedSiteProof(latest, consentAttemptId, now)))
      return { ...base, enabled: true, state: 'BLOCKED_EXTERNAL', lastVerifiedAt: latest.observedAt, stale: false,
        diagnosticCode: 'selected-resource-verification-mismatch' };
    const stale = latest.observedAt.getTime() < now.getTime() - options.maxAgeMs;
    return { ...base, enabled: true, state: stale && latest.state === 'VERIFIED' ? 'STALE' : latest.state, lastVerifiedAt: latest.observedAt, stale,
      diagnosticCode: latest.diagnosticCode };
  });
}

/** Source TenantConnectionQuery: the newest draft, its connection, its newest consent attempt and directory check. */
async function connectionSnapshot(client: Client, firmId: string, now: Date) {
  const draft = await client.m365SetupDraft.findFirst({ where: { firmId }, orderBy: { updatedAt: 'desc' } });
  const connection = draft?.connectionRevisionId
    ? await client.m365ConnectionRevision.findFirst({ where: { id: draft.connectionRevisionId, firmId } }) : null;
  const attempt = draft ? await client.m365TenantConsentAttempt.findFirst({ where: { firmId, setupDraftId: draft.id }, orderBy: { createdAt: 'desc' } }) : null;
  const directory = draft && connection ? await client.m365IntegrationVerificationEvidence.findFirst({
    where: { firmId, setupDraftId: draft.id, connectionRevisionId: connection.id, resourceKind: 'DIRECTORY', operation: 'EXACT_USER_READ', resourceId: connection.tenantId },
    orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
  }) : null;
  const directoryState = !directory ? 'NOT_VERIFIED' : directory.result !== 'PASS' ? 'BLOCKED'
    : directory.observedAt.getTime() < now.getTime() - 15 * 60 * 1000 ? 'STALE' : 'VERIFIED_RECENT';
  return { draft, connection, view: {
    draftId: draft?.id ?? null, expectedTenantId: draft?.expectedTenantId ?? null, draftState: draft?.state ?? null,
    connectionState: connection?.state ?? null, consentState: connection?.consentState ?? null,
    lastAttemptState: attempt?.state ?? null, lastAttemptAt: attempt ? attempt.returnedAt ?? attempt.createdAt : null,
    directoryCapabilityState: directoryState, directoryLastCheckedAt: directory?.observedAt ?? null,
  } };
}

/** Source Microsoft365SetupProgressQuery. */
async function setupProgress(client: Client, firmId: string, draft: NonNullable<Awaited<ReturnType<typeof connectionSnapshot>>['draft']>) {
  const connection = draft.connectionRevisionId && draft.expectedTenantId ? await client.m365ConnectionRevision.findFirst({
    where: { id: draft.connectionRevisionId, firmId, tenantId: draft.expectedTenantId },
  }) : null;
  const evidence = connection ? await client.m365IntegrationVerificationEvidence.findMany({
    where: { firmId, setupDraftId: draft.id, connectionRevisionId: connection.id, result: 'PASS' },
    select: { resourceKind: true, resourceId: true, operation: true },
  }) : [];
  const consent = evidence.some(row => row.resourceKind === 'TENANT' && row.operation === 'CONSENT' && row.resourceId === draft.expectedTenantId);
  const consentVerified = connection?.consentState === 'VERIFIED' && (await client.m365TenantConsentAttempt.count({
    where: { firmId, setupDraftId: draft.id, expectedTenantId: draft.expectedTenantId ?? undefined, state: 'CONSENT_VERIFIED' },
  })) > 0;
  const resources = ([['SITE', draft.siteId], ['DRIVE', draft.driveId], ['ROOT', draft.rootFolderId]] as const)
    .every(([kind, id]) => !!id && id.trim() !== '' && evidence.some(row => row.resourceKind === kind && row.resourceId === id));
  const clientTemplateApproved = (await client.m365FolderTemplateVersion.count({
    where: { firmId, purpose: 'CLIENT_WORKSPACE', approvedAt: { not: null } },
  })) > 0;
  const workspaceActivated = connection?.state === 'ACTIVE' && !!draft.siteId && !!draft.driveId && !!draft.rootFolderId
    && (await client.m365FirmWorkspaceConfiguration.count({ where: {
      firmId, connectionRevisionId: connection.id, tenantId: connection.tenantId, siteId: draft.siteId, driveId: draft.driveId, rootFolderId: draft.rootFolderId,
    } })) > 0;
  return {
    tenantRecorded: !!draft.expectedTenantId, siteUrlRecorded: !!draft.siteUrl?.trim(), connectionPrepared: connection !== null,
    consentEvidenceRecorded: consent, consentVerified, selectedResourcesEvidenceRecorded: resources,
    clientTemplateApproved, workspaceActivated,
  };
}

/** Source GET /administration/microsoft365: the workspace plus the deployment facts the page needs. */
export async function tenantWorkspace(actor: TenantActor, now = new Date(), env: NodeJS.ProcessEnv = process.env) {
  if (!(await currentAdministrator(actor))) throw denied();
  const options = tenantOptions(env);
  const snapshot = await connectionSnapshot(db, actor.firmId, now);
  const capabilities = await capabilityStatuses(db, actor.firmId, options, now);
  let progress = null, identity = null, draftRevision: string | null = null, metadata = null;
  if (snapshot.draft) {
    const draft = snapshot.draft;
    draftRevision = draft.revision.toString();
    metadata = { tenantDisplayName: draft.tenantDisplayName, mailState: draft.mailState, recordsState: draft.recordsState };
    progress = await setupProgress(db, actor.firmId, draft);
    const verified = options.tenantId ? await db.m365TenantConsentAttempt.findFirst({
      where: { firmId: actor.firmId, setupDraftId: draft.id, expectedTenantId: options.tenantId, state: 'CONSENT_VERIFIED',
        consentingTenantId: { not: null }, consentingObjectId: { not: null } },
      orderBy: [{ consentVerifiedAt: 'desc' }, { id: 'desc' }],
    }) : null;
    if (verified) identity = { tenantId: verified.consentingTenantId!, objectId: verified.consentingObjectId!, verifiedAt: verified.consentVerifiedAt };
  }
  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { tenantId: true, entraObjectId: true } });
  if (!(await currentAdministrator(actor))) throw denied();
  return {
    workspace: { connection: snapshot.view, capabilities, setupProgress: progress, consentingAdministrator: identity, draftRevision, setupMetadata: metadata },
    consentConfigured: tenantConsentConfig(env) !== null,
    directoryConfigured: false,
    configuredTenantId: options.tenantId || null,
    preparationConfigured: approvedSetupIdentity(installationOptions(env), user?.tenantId ?? '', user?.entraObjectId ?? ''),
    simulation: false,
    mailAuthorizationEnrollmentAvailable: false,
  };
}

/** Source UiTenantPreparation.ExpectedRevision: digits only, a positive Int64. */
export function parseRevision(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^[0-9]{1,19}$/.test(value)) return null;
  const revision = BigInt(value);
  return revision >= 1n && revision <= INT64_MAX ? revision : null;
}

/** Source credential references: a name for where a credential lives, never the credential itself. */
const credentialReference = (value: string) => {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 500 && !/[\r\n]/.test(trimmed) && !/BEGIN |password|client_secret/i.test(trimmed);
};
export const LOGIN_REFERENCE = 'configuration:ENTRA_WEB_CLIENT_ID';
/** The selected-site check signs in with this same application (D-P57). */
export const RUNTIME_REFERENCE = SELECTED_SITE_CREDENTIAL_REFERENCE;

/**
 * Source Microsoft365InstallationService.PrepareTenantAsync, with its resume of the bound setup session, its draft save
 * and PrepareConnectionRevisionAsync, in one transaction. Only the approved installation administrator, signed in to the
 * configured tenant, may prepare; it records the tenant and a consent-required connection and grants nothing.
 */
export async function prepareTenant(actor: TenantActor, input: { draftId: string; expectedRevision: bigint; reviewed: boolean },
  now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const options = installationOptions(env), configured = tenantOptions(env).tenantId;
  if (!options || actor.firmId !== options.firmId || !(await currentAdministrator(actor))) throw installationDenied();
  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { tenantId: true, entraObjectId: true } });
  if (!user?.tenantId || !user.entraObjectId || !approvedSetupIdentity(options, user.tenantId, user.entraObjectId)
    || !configured || user.tenantId.toLowerCase() !== configured) throw installationDenied();
  if (!input.reviewed) throw new TenantRefusal('review.required', 'Review the configured tenant and setup revision before preparing it.');
  if (!credentialReference(LOGIN_REFERENCE) || !credentialReference(RUNTIME_REFERENCE)) throw new TenantRefusal('m365.connection.invalid', 'A deployment-approved credential reference and public-cloud profile are required.');

  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`auditsphere.m365.setup:${options.firmId}`}, 0))`;
    const [draft] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "M365SetupDraft" WHERE "id" = ${input.draftId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!draft) throw installationDenied();
    const current = await tx.m365SetupDraft.findUniqueOrThrow({ where: { id: draft.id } });
    if (current.revision !== input.expectedRevision) throw new TenantRefusal('revision.stale', 'The setup draft changed. Refresh and review it again.');
    if (PROTECTED.includes(current.state)) throw new TenantRefusal('protected-state.denied', 'This setup revision is protected. A separately reviewed configuration draft is required.');
    if (current.expectedTenantId && current.expectedTenantId !== configured) throw installationDenied();

    // Resume the bound setup session (source ClaimAsync with the authenticated administrator).
    const [session] = await tx.$queryRaw<{ id: string; state: string; claimedByUserId: string | null; consumedAt: Date | null; expiresAt: Date }[]>`
      SELECT "id", "state", "claimedByUserId", "consumedAt", "expiresAt" FROM "M365SetupSession"
      WHERE "firmId" = ${options.firmId}::uuid AND "installationId" = ${options.installationId} FOR UPDATE`;
    if (!session || session.claimedByUserId === null)
      throw new TenantRefusal('m365.setup.denied', 'The setup proof is invalid or expired.');
    if (session.claimedByUserId !== actor.userId || !['CLAIMED', 'ACTIVE'].includes(session.state) || session.id !== current.setupSessionId)
      throw new TenantRefusal('m365.setup.consumed', 'Initial setup has already been claimed; resume requires the bound Microsoft identity.');
    if (!(await currentAdministrator(actor, tx))) throw new TenantRefusal('m365.setup.denied', 'Current administrator access is required to resume setup.');
    const expiresAt = session.expiresAt <= now ? new Date(now.getTime() + SETUP_WINDOW_MS) : session.expiresAt;
    await tx.m365SetupSession.update({ where: { id: session.id }, data: {
      expiresAt, capabilityHash: createHash('sha256').update(randomBytes(32).toString('base64'), 'utf8').digest('hex'), revision: { increment: 1 },
    } });
    // Source SaveDraftAsync: only a claimed, unexpired session saves the configured tenant into its draft.
    if (session.state !== 'CLAIMED') throw new TenantRefusal('m365.setup.denied', 'The setup authorization is invalid or expired.');
    const saved = await tx.m365SetupDraft.update({ where: { id: current.id }, data: { expectedTenantId: configured, revision: { increment: 1 }, updatedAt: now } });

    // Source PrepareConnectionRevisionAsync for the saved revision.
    if (saved.connectionRevisionId) {
      const existing = await tx.m365ConnectionRevision.findFirst({ where: { id: saved.connectionRevisionId, firmId: actor.firmId } });
      if (existing && existing.loginClientIdReference === LOGIN_REFERENCE && existing.runtimeCredentialReference === RUNTIME_REFERENCE
        && existing.cloudProfile === 'PUBLIC') return existing.id;
    }
    const latest = await tx.m365ConnectionRevision.findFirst({ where: { firmId: actor.firmId }, orderBy: { revision: 'desc' }, select: { revision: true } });
    const connection = await tx.m365ConnectionRevision.create({ data: {
      id: uuidv7(), firmId: actor.firmId, revision: (latest?.revision ?? 0n) + 1n, tenantId: configured,
      loginClientIdReference: LOGIN_REFERENCE, runtimeCredentialReference: RUNTIME_REFERENCE, cloudProfile: 'PUBLIC',
      state: 'CONSENT_REQUIRED', consentState: 'REQUIRED', createdByUserId: actor.userId, createdAt: now,
    } });
    await tx.m365SetupDraft.update({ where: { id: saved.id }, data: {
      connectionRevisionId: connection.id, state: 'CONSENT_REQUIRED', revision: { increment: 1 }, updatedAt: now,
    } });
    return connection.id;
  });
}

// ---- Local setup labels (source TenantSetupMetadataWorkspace) ----

const METADATA_OPERATION = 'TENANT_SETUP_METADATA_SAVED';
export type SetupFields = { tenantDisplayName: string | null; mailState: string; recordsState: string };
export type SetupEdit = { requestId: string; draftId: string; expectedRevision: string; fields: SetupFields; reviewed: boolean;
  requestHash: string | null; reviewBasis: string | null };
const reviewRefusal = () => new TenantRefusal('m365.setup.review', 'A matching exact setup review or receipt reference is required.');
const hex64 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Source Normalize: a non-empty request, a positive editable revision and the two fixed states; the label is trimmed. */
export function normalizeEdit(input: SetupEdit): SetupEdit | null {
  const revision = parseRevision(input.expectedRevision);
  const { tenantDisplayName: label, mailState, recordsState } = input.fields;
  if (!UUID.test(input.requestId) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(input.requestId) || !UUID.test(input.draftId)
    || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(input.draftId) || revision === null || revision === INT64_MAX
    || (label !== null && (label.length > 300 || CONTROL.test(label)))
    || !['CONFIGURED', 'NOT_CONFIGURED'].includes(mailState) || !['CONFIGURED', 'NOT_CONFIGURED'].includes(recordsState)) return null;
  return { ...input, requestId: input.requestId.toLowerCase(), draftId: input.draftId.toLowerCase(), expectedRevision: revision.toString(),
    fields: { tenantDisplayName: label === null || label.trim() === '' ? null : label.trim(), mailState, recordsState } };
}

type DraftRow = { id: string; revision: bigint; state: string; expectedTenantId: string | null; tenantDisplayName: string | null;
  mailState: string; recordsState: string; connectionRevisionId: string | null };
const basis = (draft: DraftRow, connectionState: string | null) => fingerprint(draft.id, draft.revision.toString(), draft.expectedTenantId,
  draft.tenantDisplayName, draft.mailState, draft.recordsState, draft.state, draft.connectionRevisionId, connectionState);
const intentHash = (actor: TenantActor, input: SetupEdit) => fingerprint(actor.firmId, actor.userId, actor.generation, input.requestId,
  input.draftId, input.expectedRevision, input.fields.tenantDisplayName, input.fields.mailState, input.fields.recordsState);

/** Source LockActorAsync: the firm and the actor are locked, then the actor must still be the firm-wide Administrator. */
export async function lockActor(tx: Prisma.TransactionClient, actor: TenantActor) {
  const firm = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Firm" WHERE "id" = ${actor.firmId}::uuid FOR UPDATE`;
  const user = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "User" WHERE "id" = ${actor.userId}::uuid FOR UPDATE`;
  if (firm.length !== 1 || user.length !== 1 || !(await currentAdministrator(actor, tx))) throw denied();
}

async function currentDraft(tx: Prisma.TransactionClient, actor: TenantActor, input: SetupEdit, configured: string) {
  const [draft] = await tx.$queryRaw<DraftRow[]>`
    SELECT "id", "revision", "state", "expectedTenantId", "tenantDisplayName", "mailState", "recordsState", "connectionRevisionId"
    FROM "M365SetupDraft" WHERE "firmId" = ${actor.firmId}::uuid AND "id" = ${input.draftId}::uuid FOR UPDATE`;
  if (!draft || !configured || draft.expectedTenantId !== configured) throw denied();
  const [connection] = draft.connectionRevisionId ? await tx.$queryRaw<{ tenantId: string; state: string }[]>`
    SELECT "tenantId", "state" FROM "M365ConnectionRevision" WHERE "firmId" = ${actor.firmId}::uuid AND "id" = ${draft.connectionRevisionId}::uuid FOR UPDATE` : [];
  if (draft.connectionRevisionId && (!connection || connection.tenantId !== configured)) throw denied();
  if (PROTECTED.includes(draft.state) || (connection && PROTECTED.includes(connection.state)))
    throw new TenantRefusal('protected-state.denied', 'Protected setup cannot be edited in place. Prepare a separately reviewed replacement draft.');
  if (draft.revision.toString() !== input.expectedRevision || draft.revision === INT64_MAX)
    throw new TenantRefusal('revision.stale', 'Reload the current setup revision before review.');
  return { draft, connectionState: connection?.state ?? null };
}

type Receipt = { id: string; requestId: string; draftId: string; requestHash: string; appliedRevision: string;
  previousFingerprint: string; appliedFingerprint: string; recordedAt: Date };
async function receipt(client: Client, actor: TenantActor, requestId: string, requestHash: string): Promise<{ found: boolean; receipt: Receipt | null }> {
  const rows = await client.m365AdministrationEvent.findMany({
    where: { firmId: actor.firmId, actorUserId: actor.userId, operation: METADATA_OPERATION, setupRequestId: requestId }, take: 2,
  });
  if (rows.length === 0) return { found: false, receipt: null };
  const event = rows[0]!;
  if (rows.length !== 1 || !event.setupDraftId || event.setupRequestHash !== requestHash || !hex64(event.oldState) || !hex64(event.newState)
    || event.setupRevisionAfter === null || event.setupRevisionAfter < 2n) throw reviewRefusal();
  return { found: true, receipt: { id: event.id, requestId, draftId: event.setupDraftId, requestHash,
    appliedRevision: event.setupRevisionAfter.toString(), previousFingerprint: event.oldState, appliedFingerprint: event.newState, recordedAt: event.createdAt } };
}

export async function previewSetup(actor: TenantActor, raw: SetupEdit, env: NodeJS.ProcessEnv = process.env) {
  const input = normalizeEdit(raw);
  if (!input) throw reviewRefusal();
  const configured = tenantOptions(env).tenantId;
  return db.$transaction(async tx => {
    await lockActor(tx, actor);
    const { draft, connectionState } = await currentDraft(tx, actor, input, configured);
    const preview = { requestId: input.requestId, draftId: draft.id, expectedRevision: input.expectedRevision,
      requestHash: intentHash(actor, input), reviewBasis: basis(draft, connectionState),
      before: { tenantDisplayName: draft.tenantDisplayName, mailState: draft.mailState, recordsState: draft.recordsState }, fields: input.fields };
    if (!(await currentAdministrator(actor, tx))) throw denied();
    return preview;
  });
}

export async function saveSetup(actor: TenantActor, raw: SetupEdit, now = new Date(), env: NodeJS.ProcessEnv = process.env) {
  const input = normalizeEdit(raw);
  if (!input || !raw.reviewed || !hex64(raw.requestHash) || !hex64(raw.reviewBasis)) throw reviewRefusal();
  if (intentHash(actor, input) !== input.requestHash) throw reviewRefusal();
  const configured = tenantOptions(env).tenantId;
  return db.$transaction(async tx => {
    await lockActor(tx, actor);
    const existing = await receipt(tx, actor, input.requestId, input.requestHash!);
    if (existing.receipt) {
      if (existing.receipt.draftId !== input.draftId || existing.receipt.previousFingerprint !== input.reviewBasis) throw reviewRefusal();
      if (!(await currentAdministrator(actor, tx))) throw denied();
      return existing.receipt;
    }
    const { draft, connectionState } = await currentDraft(tx, actor, input, configured);
    const before = basis(draft, connectionState);
    if (before !== input.reviewBasis) throw new TenantRefusal('revision.stale', 'Setup changed. Refresh and review the exact current values.');
    const next = draft.revision + 1n;
    const changed = await tx.m365SetupDraft.updateMany({ where: { id: draft.id, firmId: actor.firmId, revision: draft.revision }, data: {
      tenantDisplayName: input.fields.tenantDisplayName, mailState: input.fields.mailState, recordsState: input.fields.recordsState, revision: next, updatedAt: now,
    } });
    if (changed.count !== 1) throw new TenantRefusal('revision.stale', 'Setup changed. Refresh before reviewing another action.');
    const after = fingerprint(draft.id, next.toString(), draft.expectedTenantId, input.fields.tenantDisplayName, input.fields.mailState, input.fields.recordsState);
    await tx.m365AdministrationEvent.create({ data: {
      id: uuidv7(), firmId: actor.firmId, actorUserId: actor.userId, operation: METADATA_OPERATION, targetTenantId: draft.expectedTenantId,
      oldState: before, newState: after, setupRequestId: input.requestId, setupRequestHash: input.requestHash, setupDraftId: draft.id,
      setupRevisionAfter: next, reason: 'Administrator reviewed local setup metadata. No Microsoft permission or AuditSphere role changed.',
      result: 'SAVED_LOCAL_METADATA', createdAt: now,
    } });
    const persisted = await receipt(tx, actor, input.requestId, input.requestHash!);
    if (!persisted.receipt) throw reviewRefusal();
    if (!(await currentAdministrator(actor, tx))) throw denied();
    return persisted.receipt;
  });
}

export async function lookupSetupReceipt(actor: TenantActor, requestId: string, requestHash: string) {
  if (!UUID.test(requestId) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(requestId) || !hex64(requestHash)) throw reviewRefusal();
  return db.$transaction(async tx => {
    // Same lock as a save: an in-flight write must finish before absence can be established.
    await lockActor(tx, actor);
    const result = await receipt(tx, actor, requestId.toLowerCase(), requestHash);
    if (!(await currentAdministrator(actor, tx))) throw denied();
    return result;
  });
}

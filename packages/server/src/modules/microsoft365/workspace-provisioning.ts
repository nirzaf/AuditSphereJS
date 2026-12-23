import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { selectedSiteConfig, type SelectedSiteConfig } from '../../platform/selected-site-config.js';
import { uuidv7 } from '../../platform/uuid.js';
import { CLIENT_WORKSPACE, ENGAGEMENT_WORKSPACE } from './folder-templates.js';
import {
  SelectedSiteDrive, SelectedSiteUnavailable, type RemoteCapabilityTest, type RemoteFolder,
} from './selected-site-drive.js';
import { SelectedSiteBlocked, SelectedSiteThrottled } from './selected-site-probe.js';
import { addEvent, fingerprint, type TenantActor } from './tenant-administration.js';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { MICROSOFT_GRAPH } from '../../platform/microsoft-graph.js';
import type { MicrosoftGraph } from '../../platform/microsoft-graph.js';

/**
 * Automatic Microsoft 365 folder provisioning when the Partner activates an engagement (source
 * EngagementWorkspaceProvisioningHandler, EngagementWorkspaceDiscovery and PbcRepositoryProvisioningService; docs/parity C03
 * and D-P58). It creates the client folder and the engagement tree from the firm's approved templates inside the selected
 * SharePoint library, tests the PBC intake folder with a disposable upload and read-back, and records the client workspace and
 * the engagement repository binding. Folder creation is get-or-create, so a retry or an uncertain outcome is reconciled by
 * running the same steps again and never produces a second tree.
 */
export const PROVISION_WORKSPACE = 'ProvisionEngagementWorkspace.v1';
export const PBC_NODE_KEY = 'pbc';
export const ENGAGEMENTS_NODE_KEY = 'engagements';
const REASON = 'Provisioned automatically on Partner engagement activation';
/** Source SafeRetryException(TimeSpan.FromMinutes(5)): a claimed operation is retried after this lease runs out. */
export const RETRY_AFTER_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const DISCOVERY_BATCH = 25;
type Client = Prisma.TransactionClient | Database;

/** A refusal the operation cannot outlive (source OperationBlockedException). */
export class ProvisioningRefused extends Error {
  constructor(readonly code: string) { super(code); }
}
/** The working site is not ready yet; the operation waits (source SafeRetryException). */
class ProvisioningWaits extends Error {
  constructor(readonly code: string) { super(code); }
}

// ---- Folder names (source PbcRepositoryProvisioningService.FolderName, SteClientName and SteEngagementName) ----

const INVALID = new Set(['"', '*', ':', '<', '>', '?', '/', '\\', '|', '#', '%', '~', '&', '{', '}']);
const control = (character: string) => /[\u0000-\u001f\u007f-\u009f]/.test(character);

function clean(display: string): string {
  const replaced = [...display].map(character => INVALID.has(character) || control(character) ? ' ' : character).join('');
  let value = replaced.split(' ').filter(Boolean).join(' ').replace(/^[. ]+|[. ]+$/g, '');
  if (value.length > 80) value = value.slice(0, 80).replace(/[. ]+$/, '');
  return value;
}

/** SharePoint-safe, stable folder name: display text plus a short immutable ID suffix. */
export function folderName(display: string, id: string): string {
  const value = clean(display);
  return `${value.length === 0 ? 'Folder' : value} (${id.replaceAll('-', '').slice(0, 8).toLowerCase()})`;
}

export type NamedClient = { id: string; name: string; legalName: string | null; commercialName: string | null };
export type NamedEngagement = { id: string; serviceRoute: string | null; periodEnd: Date | null; createdAt: Date };
export const displayName = (client: NamedClient) => client.commercialName ?? client.legalName ?? client.name;
export const periodEndText = (engagement: { periodEnd: Date | null }) => engagement.periodEnd ? engagement.periodEnd.toISOString().slice(0, 10) : '';

/** Exact client folder name from the display name with unsafe path characters removed. */
export function steClientName(client: NamedClient): string {
  const value = clean(displayName(client));
  return value.length === 0 ? folderName('Client', client.id) : value;
}

function yearOf(engagement: { periodEnd: Date | null }): string {
  const text = periodEndText(engagement);
  return text.length >= 4 && /^\d{4}/.test(text) ? text.slice(0, 4) : 'Engagement';
}

/**
 * The engagement year of the period end. The first-created engagement of a year keeps the plain year; a later engagement of
 * the same client and year is disambiguated by service route, then by id, deterministically. Engagements without a period end
 * share the "Engagement" year with each other only (D-P58), so they are never merged into one folder.
 */
export function steEngagementName(engagement: NamedEngagement, siblings: NamedEngagement[]): string {
  const year = yearOf(engagement);
  const earlier = (other: NamedEngagement) => other.createdAt < engagement.createdAt
    || (other.createdAt.getTime() === engagement.createdAt.getTime() && other.id < engagement.id);
  const sameYear = siblings.filter(other => other.id !== engagement.id && yearOf(other) === year);
  if (!sameYear.some(earlier)) return year;
  const route = folderName(engagement.serviceRoute ?? '', engagement.id).slice(0, -11).trim();
  const named = `${year} - ${route.length === 0 ? 'Engagement' : route}`;
  const routeKey = (engagement.serviceRoute ?? '').toLowerCase();
  return sameYear.some(other => earlier(other) && (other.serviceRoute ?? '').toLowerCase() === routeKey)
    ? `${named} (${engagement.id.replaceAll('-', '').slice(0, 8).toLowerCase()})` : named;
}

// ---- Templates (source FindNode and EnsureTreeAsync) ----

type TemplateNode = { key: string; name: string; children?: TemplateNode[] };
const nodesOf = (manifestJson: string): TemplateNode[] => (JSON.parse(manifestJson) as { nodes: TemplateNode[] }).nodes ?? [];

export function findNode(manifestJson: string, key: string): string | null {
  const find = (nodes: TemplateNode[]): string | null => {
    for (const node of nodes) {
      if (node.key === key) return node.name;
      const found = node.children ? find(node.children) : null;
      if (found) return found;
    }
    return null;
  };
  return find(nodesOf(manifestJson));
}

/** Template name placeholders are accepted by the editor but never filled in by the source (D-P58): provisioning refuses them. */
export const hasPlaceholder = (manifestJson: string): boolean => {
  const walk = (nodes: TemplateNode[]): boolean => nodes.some(node => /\{\{/.test(node.name) || (node.children ? walk(node.children) : false));
  return walk(nodesOf(manifestJson));
};

export async function ensureTree(drive: SelectedSiteDrive, parentItemId: string, manifestJson: string): Promise<Map<string, RemoteFolder>> {
  const created = new Map<string, RemoteFolder>();
  const walk = async (nodes: TemplateNode[], parent: string) => {
    for (const node of nodes) {
      const folder = await drive.ensureFolder(parent, node.name);
      created.set(node.key, folder);
      if (node.children) await walk(node.children, folder.itemId);
    }
  };
  await walk(nodesOf(manifestJson), parentItemId);
  return created;
}

// ---- Plan (source PlanAsync and ActiveSiteAsync) ----

export type ActiveSite = {
  config: { id: string; tenantId: string; siteId: string; driveId: string; rootFolderId: string; accessProfile: string };
  connection: { id: string; tenantId: string; runtimeCredentialReference: string };
  clientTemplate: { id: string; manifestJson: string; manifestDigest: string };
};

/** The active, consent-verified working-site connection with an approved client template, or null. */
export async function activeSite(client: Client, firmId: string): Promise<ActiveSite | null> {
  const connection = await client.m365ConnectionRevision.findFirst({
    where: { firmId, state: 'ACTIVE', consentState: 'VERIFIED' }, orderBy: { revision: 'desc' },
    select: { id: true, tenantId: true, runtimeCredentialReference: true },
  });
  const config = connection ? await client.m365FirmWorkspaceConfiguration.findFirst({
    where: { firmId, connectionRevisionId: connection.id, tenantId: connection.tenantId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, tenantId: true, siteId: true, driveId: true, rootFolderId: true, accessProfile: true, folderTemplateVersionId: true },
  }) : null;
  const template = config ? await client.m365FolderTemplateVersion.findFirst({
    where: { firmId, id: config.folderTemplateVersionId, purpose: CLIENT_WORKSPACE, approvedAt: { not: null } },
    select: { id: true, manifestJson: true, manifestDigest: true },
  }) : null;
  if (!connection || !config || !template || !connection.runtimeCredentialReference.trim() || config.accessProfile !== 'APP_MEDIATED') return null;
  return {
    config: { id: config.id, tenantId: config.tenantId, siteId: config.siteId, driveId: config.driveId, rootFolderId: config.rootFolderId, accessProfile: config.accessProfile },
    connection, clientTemplate: template,
  };
}

// Drive and item IDs alone cannot identify the credential or workspace that was tested.
export function matchesBindingScope(
  binding: { clientWorkspaceId: string; connectionRevisionId: string; tenantId: string; siteId: string; driveId: string },
  target: Pick<BindingInput, 'workspaceId' | 'connectionId' | 'tenantId' | 'siteId' | 'driveId'>,
): boolean {
  return binding.clientWorkspaceId === target.workspaceId && binding.connectionRevisionId === target.connectionId
    && binding.tenantId === target.tenantId && binding.siteId === target.siteId && binding.driveId === target.driveId;
}

type Plan = ActiveSite & {
  engagement: NamedEngagement & { firmId: string; clientId: string; version: number };
  client: NamedClient;
  workspace: { id: string; state: string; acceptanceDecisionId: string; remoteItemId: string | null; driveId: string | null };
  activation: { actorId: string };
  engagementTemplate: { id: string; manifestJson: string; manifestDigest: string };
  ste: boolean;
  siblings: NamedEngagement[];
};

async function plan(client: Client, firmId: string, engagementId: string): Promise<Plan> {
  const engagement = await client.engagement.findFirst({ where: { firmId, id: engagementId },
    select: { id: true, firmId: true, clientId: true, serviceRoute: true, periodEnd: true, createdAt: true, version: true } });
  if (!engagement) throw new ProvisioningRefused('engagement-not-found');
  const activation = await client.engagementActivation.findFirst({ where: { firmId, engagementId }, select: { actorId: true } });
  if (!activation) throw new ProvisioningRefused('engagement-not-activated');
  const owner = await client.client.findFirstOrThrow({ where: { firmId, id: engagement.clientId },
    select: { id: true, name: true, legalName: true, commercialName: true, status: true } });
  if (owner.status === 'ARCHIVED') throw new ProvisioningRefused('workspace-provisioning-authority-changed');
  const workspace = await client.clientWorkspace.findFirst({ where: { firmId, clientId: owner.id, purpose: 'PRIMARY' },
    select: { id: true, state: true, acceptanceDecisionId: true, remoteItemId: true, driveId: true } });
  if (!workspace) throw new ProvisioningRefused('client-workspace-missing');
  const accepted = await client.clientAcceptanceDecision.findFirst({
    where: { firmId, clientId: owner.id, id: workspace.acceptanceDecisionId, decision: 'Accepted' }, select: { id: true },
  });
  if (!accepted) throw new ProvisioningRefused('client-not-accepted');
  const active = await activeSite(client, firmId);
  if (!active) throw new ProvisioningWaits('workspace-site-not-active');
  const binding = await client.m365RepositoryBinding.findFirst({ where: {
    firmId, clientId: owner.id, engagementId, classification: 'working', capabilityProfile: 'selected-site',
  }, select: { clientWorkspaceId: true, connectionRevisionId: true, tenantId: true, siteId: true, driveId: true } });
  if (binding && !matchesBindingScope(binding, { ...active.config, workspaceId: workspace.id, connectionId: active.connection.id }))
    throw new ProvisioningRefused('pbc.binding-conflict');
  const engagementTemplate = await client.m365FolderTemplateVersion.findFirst({
    where: { firmId, purpose: ENGAGEMENT_WORKSPACE, approvedAt: { not: null } }, orderBy: { version: 'desc' },
    select: { id: true, manifestJson: true, manifestDigest: true },
  });
  if (!engagementTemplate || findNode(engagementTemplate.manifestJson, PBC_NODE_KEY) === null)
    throw new ProvisioningRefused('engagement-template-missing-pbc-node');
  if (hasPlaceholder(active.clientTemplate.manifestJson) || hasPlaceholder(engagementTemplate.manifestJson))
    throw new ProvisioningRefused('folder-template-placeholder-unsupported');
  const siblings = await client.engagement.findMany({ where: { firmId, clientId: owner.id, id: { not: engagementId } },
    select: { id: true, serviceRoute: true, periodEnd: true, createdAt: true } });
  return { ...active, engagement, client: owner, workspace, activation, engagementTemplate,
    ste: findNode(active.clientTemplate.manifestJson, ENGAGEMENTS_NODE_KEY) === null, siblings };
}

const planDigest = (current: Plan) => fingerprint(current.connection.id, current.config.tenantId, current.config.siteId, current.config.driveId,
  current.config.rootFolderId, current.clientTemplate.id, current.clientTemplate.manifestDigest, current.engagementTemplate.id,
  current.engagementTemplate.manifestDigest, current.connection.runtimeCredentialReference, current.client.legalName ?? current.client.name,
  current.client.commercialName, current.engagement.id, String(current.engagement.version), periodEndText(current.engagement),
  current.engagement.serviceRoute, current.engagement.createdAt.toISOString(), steEngagementName(current.engagement, current.siblings),
  current.workspace.acceptanceDecisionId);

async function folderOwnedByAnotherClient(client: Client, current: Plan, remoteItemId: string): Promise<boolean> {
  return (await client.clientWorkspace.count({ where: {
    tenantId: current.config.tenantId, driveId: current.config.driveId, remoteItemId, clientId: { not: current.client.id },
  } })) > 0;
}

// ---- Microsoft work (source ExecuteEffectAsync) ----

export type RemoteResult = {
  clientFolderId: string; clientFolderName: string; engagementFolderId: string; pbcFolderId: string;
  testPassed: boolean; diagnostic: string; correlationId: string | null; planDigest: string;
};

// ---- Publication (source PublishAsync and ApplyEngagementBindingAsync) ----

/** Source RepositoryBindingDigest.Compute: any change to the tested target invalidates its test. */
export function bindingDigest(binding: {
  firmId: string; clientId: string; engagementId: string; id: string; tenantId: string; siteId: string; driveId: string;
  rootFolderId: string; classification: string; desiredAccess: string; observedAccess: string; capabilityProfile: string;
}): string {
  return createHash('sha256').update(JSON.stringify({
    FirmId: binding.firmId, ClientId: binding.clientId, EngagementId: binding.engagementId, Id: binding.id, TenantId: binding.tenantId,
    SiteId: binding.siteId, DriveId: binding.driveId, RootFolderId: binding.rootFolderId, Classification: binding.classification,
    DesiredAccess: binding.desiredAccess, ObservedAccess: binding.observedAccess, CapabilityProfile: binding.capabilityProfile,
  }), 'utf8').digest('hex');
}

/** Serialize ownership publication of one exact library without holding anything during the Microsoft calls. */
export async function lockPublication(tx: Prisma.TransactionClient, tenantId: string, driveId: string) {
  const key = JSON.stringify([tenantId, driveId]);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 137921))`;
}

export type BindingResult = { workspaceId: string; bindingId: string; healthStatus: 'VERIFIED' | 'FAILED' };

/**
 * Publishes a Microsoft result in one local transaction: the plan is read again under the library lock and must be unchanged,
 * the client folder must not belong to another client, then the client workspace becomes READY and the engagement binding
 * records the tested PBC folder. Shared by the automatic operation and the administrator's manual provisioning.
 */
export async function publishResult(tx: Prisma.TransactionClient, firmId: string, engagementId: string, remote: RemoteResult,
  now: Date, actorOverride?: TenantActor): Promise<BindingResult> {
  let current = await plan(tx, firmId, engagementId);
  await lockPublication(tx, current.config.tenantId, current.config.driveId);
  current = await plan(tx, firmId, engagementId);
  if (!await activationAuthorityCurrent(tx, firmId, engagementId, now)) throw new ProvisioningRefused('workspace-provisioning-authority-changed');
  if (remote.planDigest !== planDigest(current)) throw new ProvisioningRefused('workspace-provider-binding-changed');
  if (await folderOwnedByAnotherClient(tx, current, remote.clientFolderId)) throw new ProvisioningRefused('workspace-client-folder-already-owned');
  const actor: TenantActor = actorOverride ?? { userId: current.activation.actorId, firmId, generation: '0' };
  const workspace = await tx.clientWorkspace.findFirstOrThrow({ where: { firmId, id: current.workspace.id },
    select: { id: true, state: true, remoteItemId: true, driveId: true } });
  if (workspace.state !== 'READY' || workspace.remoteItemId !== remote.clientFolderId || workspace.driveId !== current.config.driveId) {
    await tx.clientWorkspace.update({ where: { id: workspace.id }, select: { id: true }, data: {
      state: 'READY', connectionRevisionId: current.connection.id, folderTemplateVersionId: current.clientTemplate.id,
      tenantId: current.config.tenantId, siteId: current.config.siteId, driveId: current.config.driveId,
      rootFolderId: current.config.rootFolderId, remoteItemId: remote.clientFolderId, lastErrorCode: null, lastVerifiedAt: now,
      revision: { increment: 1 },
    } });
    await addEvent(tx, actor, 'CLIENT_WORKSPACE_PROVISIONED', now, {
      oldState: workspace.state, newState: 'READY', reason: actorOverride ? 'Provisioned by an administrator' : REASON, result: 'READY',
      targetTenantId: current.config.tenantId, targetObjectId: workspace.id,
    });
  }
  const binding = await applyEngagementBinding(tx, actor, {
    firmId, clientId: current.client.id, engagementId, workspaceId: workspace.id, connectionId: current.connection.id,
    tenantId: current.config.tenantId, siteId: current.config.siteId, driveId: current.config.driveId,
    engagementFolderId: remote.engagementFolderId, pbcFolderId: remote.pbcFolderId, passed: remote.testPassed,
    diagnostic: remote.diagnostic, correlationId: remote.correlationId, reason: actorOverride ? 'Provisioned by an administrator' : REASON, now,
  });
  return { workspaceId: workspace.id, ...binding };
}

export type BindingInput = {
  firmId: string; clientId: string; engagementId: string; workspaceId: string; connectionId: string; tenantId: string; siteId: string;
  driveId: string; engagementFolderId: string; pbcFolderId: string; passed: boolean; diagnostic: string; correlationId: string | null;
  reason: string; now: Date;
};

/**
 * Records the engagement's working binding and its evidence from a real remote test (source ApplyEngagementBindingAsync).
 * Shared by the automatic operation and the administrator's action so both write identical evidence; the caller owns the
 * transaction and the library lock.
 */
export async function applyEngagementBinding(tx: Prisma.TransactionClient, actor: TenantActor, input: BindingInput)
  : Promise<{ bindingId: string; healthStatus: 'VERIFIED' | 'FAILED' }> {
  const existing = await tx.m365RepositoryBinding.findFirst({ where: {
    firmId: input.firmId, clientId: input.clientId, engagementId: input.engagementId, classification: 'working', capabilityProfile: 'selected-site',
  } });
  if (existing && (!matchesBindingScope(existing, input) || existing.engagementFolderId !== input.engagementFolderId
      || existing.rootFolderId !== input.pbcFolderId))
    throw new ProvisioningRefused('pbc.binding-conflict');
  const observedAccess = input.passed ? 'read-write' : 'none';
  const healthStatus = input.passed ? 'VERIFIED' as const : 'FAILED' as const;
  const identity = existing ?? {
    id: uuidv7(), firmId: input.firmId, clientId: input.clientId, engagementId: input.engagementId, tenantId: input.tenantId,
    siteId: input.siteId, driveId: input.driveId, rootFolderId: input.pbcFolderId, classification: 'working', desiredAccess: 'read-write',
    capabilityProfile: 'selected-site',
  };
  const testedPermissions = {
    bindingSha256: bindingDigest({ ...identity, observedAccess }),
    operations: input.passed ? ['PBC_UPLOAD', 'PBC_READBACK'] : [],
    diagnostic: input.diagnostic, correlationId: input.correlationId,
  };
  if (existing) {
    await tx.m365RepositoryBinding.update({ where: { id: existing.id }, data: {
      observedAccess, healthStatus, testedAt: input.now, testedPermissions,
    } });
  } else {
    await tx.m365RepositoryBinding.create({ data: {
      ...identity, clientWorkspaceId: input.workspaceId, connectionRevisionId: input.connectionId, engagementFolderId: input.engagementFolderId,
      observedAccess, healthStatus, testedAt: input.now, testedPermissions, createdAt: input.now,
    } });
  }
  await addEvent(tx, actor, input.passed ? 'PBC_REPOSITORY_VERIFIED' : 'PBC_REPOSITORY_TEST_FAILED', input.now, {
    oldState: '-', newState: healthStatus, reason: input.reason, result: input.diagnostic,
    targetTenantId: input.tenantId, targetObjectId: input.engagementId, providerCorrelationId: input.correlationId,
    roleScopeChange: `CLIENT ${input.clientId}; ENGAGEMENT ${input.engagementId}`,
  });
  return { bindingId: identity.id, healthStatus };
}

/** Whether a Microsoft failure may clear on its own (throttling, an unavailable service or a token that could not be fetched). */
export const retryableProviderFault = (error: unknown) => error instanceof SelectedSiteThrottled || error instanceof SelectedSiteUnavailable
  || error instanceof ProvisioningWaits || (error instanceof SelectedSiteBlocked && error.code === 'selected-resource-token-rejected');
export const refusalCode = (error: unknown): string | null => error instanceof ProvisioningRefused || error instanceof SelectedSiteBlocked ? error.code : null;

// ---- Durable operation (source DurableOperation with EngagementWorkspaceDiscovery) ----

type Claim = { id: string; firmId: string; engagementId: string; attemptCount: number; operatorRevision: bigint };

/** The operation is still this attempt's: queued, with the attempt count the claim set. */
async function ownClaim(tx: Prisma.TransactionClient, claimed: Claim): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"::text AS "id" FROM background_operations
    WHERE "id" = ${claimed.id}::uuid AND "state" = 'QUEUED' AND "attemptCount" = ${claimed.attemptCount}
      AND "operatorRevision" = ${claimed.operatorRevision} FOR UPDATE`;
  return rows.length === 1;
}

/**
 * The activation's authority must still be current when its queued provisioning operation publishes.
 * Activation required both Partner capabilities on this exact engagement; after a role or identity
 * revocation a resumed worker must not publish a new workspace or repository binding. Folders an
 * earlier attempt already created in Microsoft stay for the administrator's reconciliation.
 */
async function activationAuthorityCurrent(client: Client, firmId: string, engagementId: string, at: Date): Promise<boolean> {
  const activation = await client.engagementActivation.findFirst({
    where: { firmId, engagementId }, select: { actorId: true, clientId: true },
  });
  if (!activation) return false;
  const scope = { firmId, clientId: activation.clientId, engagementId };
  return await hasCapability(client, activation.actorId, 'RISK_PARTNER_CLEAR', scope, at)
    && await hasCapability(client, activation.actorId, 'LIFECYCLE_COMMAND', scope, at);
}

export type ProvisioningPass = { queued: number; completed: number; failed: number; retried: number };

/** Automatic Microsoft 365 folders and bindings for activated engagements. */
@Injectable()
export class WorkspaceProvisioningService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MICROSOFT_GRAPH) private readonly graph: MicrosoftGraph,
  ) {}

  private async execute(current: Plan, siteConfig: SelectedSiteConfig): Promise<RemoteResult> {
    const drive = new SelectedSiteDrive(siteConfig, {
      tenantId: current.config.tenantId, siteId: current.config.siteId, driveId: current.config.driveId,
      credentialReference: current.connection.runtimeCredentialReference,
    }, this.graph);
    const display = displayName(current.client);
    let clientName = current.ste ? steClientName(current.client) : folderName(display, current.client.id);
    let clientFolder = await drive.ensureFolder(current.config.rootFolderId, clientName);
    if (current.ste && await folderOwnedByAnotherClient(this.database, current, clientFolder.itemId)) {
      // Another client already owns a folder of this name: use the stable disambiguated name instead of merging clients.
      clientName = folderName(display, current.client.id);
      clientFolder = await drive.ensureFolder(current.config.rootFolderId, clientName);
    }
    await ensureTree(drive, clientFolder.itemId, current.clientTemplate.manifestJson);
    let parent = clientFolder.itemId;
    if (!current.ste) parent = (await drive.ensureFolder(clientFolder.itemId, findNode(current.clientTemplate.manifestJson, ENGAGEMENTS_NODE_KEY)!)).itemId;
    const label = [periodEndText(current.engagement), current.engagement.serviceRoute ?? ''].filter(part => part.trim()).join(' ');
    const engagementName = current.ste ? steEngagementName(current.engagement, current.siblings)
      : folderName(label.length > 0 ? label : 'Engagement', current.engagement.id);
    const engagementFolder = await drive.ensureFolder(parent, engagementName);
    const created = await ensureTree(drive, engagementFolder.itemId, current.engagementTemplate.manifestJson);
    const pbc = created.get(PBC_NODE_KEY)!;
    const test: RemoteCapabilityTest = await drive.testReadWrite(pbc.itemId);
    return {
      clientFolderId: clientFolder.itemId, clientFolderName: clientName, engagementFolderId: engagementFolder.itemId, pbcFolderId: pbc.itemId,
      testPassed: test.passed, diagnostic: test.diagnosticCode, correlationId: test.correlationId, planDigest: planDigest(current),
    };
  }

  /** Runs the Microsoft work for one engagement from a fresh plan; refusals and waits are raised, never swallowed. */
  async folders(firmId: string, engagementId: string, siteConfig: SelectedSiteConfig): Promise<RemoteResult> {
    return this.execute(await plan(this.database, firmId, engagementId), siteConfig);
  }

  /**
   * Queues one operation for each activated engagement that has none and no working binding, while the firm has an active
   * working site. The unique operation index makes a concurrent pass harmless.
   */
  async discover(now = this.clock.now()): Promise<number> {
    const queued = await this.database.$queryRaw<{ id: string }[]>`
      INSERT INTO background_operations ("id", "firmId", "clientId", "engagementId", "type", "state", "startedAt", "updatedAt")
      SELECT gen_random_uuid(), a."firmId", a."clientId", a."engagementId", ${PROVISION_WORKSPACE}, 'QUEUED', ${now}, ${now}
      FROM "EngagementActivation" a
      WHERE NOT EXISTS (SELECT 1 FROM background_operations o WHERE o."firmId" = a."firmId" AND o."engagementId" = a."engagementId" AND o."type" = ${PROVISION_WORKSPACE})
        AND NOT EXISTS (SELECT 1 FROM "M365RepositoryBinding" b WHERE b."firmId" = a."firmId" AND b."engagementId" = a."engagementId"
          AND b."classification" = 'working' AND b."capabilityProfile" = 'selected-site')
        AND EXISTS (SELECT 1 FROM "M365ConnectionRevision" c JOIN "M365FirmWorkspaceConfiguration" f ON f."connectionRevisionId" = c."id" AND f."tenantId" = c."tenantId"
          WHERE c."firmId" = a."firmId" AND c."state" = 'ACTIVE' AND c."consentState" = 'VERIFIED')
      ORDER BY a."activatedAt", a."id"
      LIMIT ${DISCOVERY_BATCH}
      ON CONFLICT ("firmId", "engagementId") WHERE "type" = 'ProvisionEngagementWorkspace.v1' DO NOTHING
      RETURNING "id"::text AS "id"`;
    return queued.length;
  }

  /** Claims one queued operation whose lease has run out; the claim itself is the attempt. */
  private async claim(now: Date): Promise<Claim | null> {
    return this.database.$transaction(async tx => {
      const [row] = await tx.$queryRaw<Claim[]>`
        SELECT o."id"::text AS "id", o."firmId"::text AS "firmId", o."engagementId"::text AS "engagementId", o."attemptCount" AS "attemptCount", o."operatorRevision"
        FROM background_operations o
        WHERE o."type" = ${PROVISION_WORKSPACE} AND o."state" = 'QUEUED'
          AND (o."providerRetryAt" IS NULL OR o."providerRetryAt" <= ${now})
          AND (o."attemptCount" = 0 OR o."updatedAt" <= ${new Date(now.getTime() - RETRY_AFTER_MS)})
          AND NOT EXISTS (SELECT 1 FROM "ClientWorkspace" w
            WHERE w."firmId" = o."firmId" AND w."clientId" = o."clientId"
              AND w."purpose" = 'PRIMARY' AND w."manualRetryAt" > ${now})
          -- A firm in recovery quarantine makes no provider calls until its restart is approved (D-P68).
          AND NOT EXISTS (SELECT 1 FROM "FirmOperationSafety" s WHERE s."firmId" = o."firmId" AND s."operatingMode" <> 'LOCAL_ONLY')
        ORDER BY o."updatedAt", o."id" LIMIT 1 FOR UPDATE OF o SKIP LOCKED`;
      if (!row) return null;
      await tx.$executeRaw`UPDATE background_operations SET "attemptCount" = "attemptCount" + 1, "providerRetryAt" = NULL, "updatedAt" = ${now} WHERE "id" = ${row.id}::uuid`;
      return { ...row, attemptCount: row.attemptCount + 1 };
    });
  }

  private async fail(claimed: Claim, code: string, now: Date, providerRetryAt: Date | null = null) {
    await this.database.$transaction(async tx => {
      if (!await ownClaim(tx, claimed)) return;
      await tx.backgroundOperation.update({ where: { id: claimed.id }, data: { state: 'FAILED', errorCode: code, failedAt: now, providerRetryAt } });
      await tx.clientWorkspace.updateMany({ where: { firmId: claimed.firmId, purpose: 'PRIMARY',
        client: { engagements: { some: { id: claimed.engagementId } } } }, data: { lastErrorCode: code } });
    });
  }

  /** One worker pass: queue newly activated engagements, then provision up to five of them. */
  async provisionPending(env: NodeJS.ProcessEnv = process.env): Promise<ProvisioningPass> {
    const clock = () => this.clock.now();
    const pass: ProvisioningPass = { queued: 0, completed: 0, failed: 0, retried: 0 };
    const siteConfig = selectedSiteConfig(env);
    if (!siteConfig) return pass;
    pass.queued = await this.discover(clock());
    for (let index = 0; index < 5; index++) {
      const claimed = await this.claim(clock());
      if (!claimed) break;
      try {
        if (!await activationAuthorityCurrent(this.database, claimed.firmId, claimed.engagementId, clock())) {
          await this.fail(claimed, 'workspace-provisioning-authority-changed', clock());
          pass.failed++;
          continue;
        }
        const remote = await this.folders(claimed.firmId, claimed.engagementId, siteConfig);
        const published = await this.database.$transaction(async tx => {
          if (!await ownClaim(tx, claimed)) return false;
          const now = clock();
          await publishResult(tx, claimed.firmId, claimed.engagementId, remote, now);
          await tx.backgroundOperation.update({ where: { id: claimed.id }, data: {
            state: 'COMPLETED', completedAt: now, result: remote as unknown as Prisma.InputJsonValue,
          } });
          return true;
        }, { timeout: 30_000 });
        if (published) pass.completed++;
      } catch (error) {
        const code = refusalCode(error);
        if (code !== null && !retryableProviderFault(error)) {
          await this.fail(claimed, code, clock());
          pass.failed++;
        } else if (claimed.attemptCount >= MAX_ATTEMPTS) {
          const now = clock();
          await this.fail(claimed, 'workspace-provisioning-retries-exhausted', now,
            error instanceof SelectedSiteThrottled ? error.retryAt(now, RETRY_AFTER_MS) : null);
          pass.failed++;
        } else if (error instanceof SelectedSiteThrottled) {
          const now = clock();
          // A late response must not defer a successor or an operator-rearmed attempt.
          const deferred = await this.database.backgroundOperation.updateMany({
            where: { id: claimed.id, firmId: claimed.firmId, state: 'QUEUED',
              attemptCount: claimed.attemptCount, operatorRevision: claimed.operatorRevision },
            data: { updatedAt: now, providerRetryAt: error.retryAt(now, RETRY_AFTER_MS) },
          });
          pass.retried += deferred.count;
        } else if (retryableProviderFault(error)) {
          pass.retried++;
        } else {
          throw error;
        }
      }
    }
    return pass;
  }
}

import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { selectedSiteConfig, type SelectedSiteConfig } from '../../platform/selected-site-config.js';
import { ENGAGEMENT_WORKSPACE } from './folder-templates.js';
import { SelectedSiteDrive, SelectedSiteUnavailable, type RemoteCapabilityTest, type RemoteFolder } from './selected-site-drive.js';
import { SelectedSiteBlocked, SelectedSiteThrottled, type ProbeDependencies } from './selected-site-probe.js';
import { TenantRefusal, addEvent, currentAdministrator, denied, fingerprint, type TenantActor } from './tenant-administration.js';
import {
  ENGAGEMENTS_NODE_KEY, PBC_NODE_KEY, PROVISION_WORKSPACE, RETRY_AFTER_MS, ProvisioningRefused, activeSite, applyEngagementBinding, displayName, ensureTree, findNode,
  folderName, hasPlaceholder, lockPublication, matchesBindingScope, periodEndText, steClientName, steEngagementName, type ActiveSite,
} from './workspace-provisioning.js';

/**
 * The administrator's Microsoft 365 workspace page (source WorkspaceProvisioningAdministration, PbcRepositoryProvisioningQuery and
 * PbcRepositoryProvisioningService.ProvisionClientWorkspaceAsync / ProvisionEngagementRepositoryAsync; docs/parity C03 and D-P58).
 * Every target is reviewed against its exact local inputs; the browser supplies only the target id, the review token and a
 * reason, never a tenant, site, library or folder. A provision re-reviews under the library lock before anything is recorded.
 */
type Client = Prisma.TransactionClient | typeof db;
const PAGE_SIZE = 25;
const ENGAGEMENTS_PER_CLIENT = 25;

export type EngagementRepositoryRow = { engagementId: string; label: string; bindingState: string; testedAt: Date | null };
export type ClientWorkspaceRow = {
  clientId: string; clientName: string; workspaceState: string; lastErrorCode: string | null; lastVerifiedAt: Date | null;
  hasMoreEngagements: boolean; engagements: EngagementRepositoryRow[];
};
export type WorkspaceAdministrationPage = { page: number; hasMore: boolean; clients: ClientWorkspaceRow[] };
export type WorkspaceTargetReview = {
  targetId: string; kind: 'CLIENT' | 'ENGAGEMENT'; name: string; currentState: string; reviewToken: string; eligible: boolean;
  requiredAction: string; tenantId: string | null; siteId: string | null; driveId: string | null; rootFolderId: string | null;
  clientTemplateId: string | null; engagementTemplateId: string | null;
};
export type WorkspaceProvisioningResult = { workspaceOrBindingId: string; state: string; message: string; diagnosticCode: string | null };

const configured = (env: NodeJS.ProcessEnv): SelectedSiteConfig | null => {
  try { return selectedSiteConfig(env); } catch { return null; }
};
const engagementLabel = (engagement: { id: string; serviceRoute: string | null; periodEnd: Date | null }) => {
  const label = [engagement.serviceRoute ?? '', periodEndText(engagement)].filter(part => part.trim()).join(' ');
  return label.length > 0 ? label : `Engagement ${engagement.id.slice(0, 8)}`;
};
async function administrator(actor: TenantActor, client: Client = db) {
  if (!(await currentAdministrator(actor, client))) throw denied();
}

const workspaceTarget = { id: true, state: true, remoteItemId: true, connectionRevisionId: true, tenantId: true,
  siteId: true, driveId: true, rootFolderId: true } as const;
const bindingTarget = { clientWorkspaceId: true, connectionRevisionId: true, tenantId: true, siteId: true, driveId: true,
  healthStatus: true, testedAt: true } as const;
type Workspace = Prisma.ClientWorkspaceGetPayload<{ select: typeof workspaceTarget }>;
type Binding = Prisma.M365RepositoryBindingGetPayload<{ select: typeof bindingTarget }>;

function activeLocation({ connection, config }: ActiveSite) {
  return { connectionRevisionId: connection.id, tenantId: config.tenantId, siteId: config.siteId,
    driveId: config.driveId, rootFolderId: config.rootFolderId };
}

// Count the same primary targets shown in the review, even during concurrent provisioning.
export async function workspaceReadiness(firmId: string) {
  return db.$transaction(async tx => {
    const active = await activeSite(tx, firmId);
    const where = { firmId, purpose: 'PRIMARY' };
    const total = await tx.clientWorkspace.count({ where });
    const ready = active ? await tx.clientWorkspace.count({
      where: { ...where, ...activeLocation(active), state: 'READY', remoteItemId: { not: '' } },
    }) : 0;
    return { readyClientWorkspaces: ready, blockedClientWorkspaces: total - ready };
  }, { isolationLevel: 'RepeatableRead' });
}

// Retain historical test dates and failures, but never present a previous target's success as current.
function workspaceStatus(workspace: Workspace, active: ActiveSite | null) {
  if (workspace.state !== 'READY') return workspace.state;
  if (!active || !workspace.remoteItemId) return 'STALE';
  const location = activeLocation(active);
  return (Object.keys(location) as (keyof typeof location)[]).every(key => workspace[key] === location[key]) ? 'READY' : 'STALE';
}

function repositoryStatus(binding: Binding | null | undefined, workspace: Workspace, active: ActiveSite | null) {
  if (!binding) return 'NOT_PROVISIONED';
  if (binding.healthStatus !== 'VERIFIED') return binding.healthStatus;
  return active && workspaceStatus(workspace, active) === 'READY'
    && matchesBindingScope(binding, { ...active.config, workspaceId: workspace.id, connectionId: active.connection.id })
    ? 'VERIFIED' : 'STALE';
}

/** One bounded page of primary client workspaces with their engagement repositories. */
export async function workspaceAdministration(actor: TenantActor, page: number, env: NodeJS.ProcessEnv = process.env, clientId?: string)
  : Promise<{ workspace: WorkspaceAdministrationPage; providerConfigured: boolean }> {
  await administrator(actor);
  if (!Number.isSafeInteger(page) || page < 0 || page > 100_000) throw new TenantRefusal('request.invalid', 'Use a bounded workspace page.');
  const workspaces = await db.clientWorkspace.findMany({
    where: { firmId: actor.firmId, purpose: 'PRIMARY', clientId },
    orderBy: [{ client: { legalName: { sort: 'asc', nulls: 'last' } } }, { client: { name: 'asc' } }, { clientId: 'asc' }],
    skip: clientId ? 0 : page * PAGE_SIZE, take: clientId ? 1 : PAGE_SIZE + 1,
    select: { ...workspaceTarget, clientId: true, lastErrorCode: true, lastVerifiedAt: true,
      client: { select: { id: true, name: true, legalName: true, commercialName: true } } },
  });
  if (clientId && !workspaces.length) throw denied();
  const clientIds = workspaces.slice(0, PAGE_SIZE).map(workspace => workspace.clientId);
  // Each client gets its own lookahead. A large history must not crowd another client out of the page.
  const engagements = clientIds.length === 0 ? [] : await db.$queryRaw<{
    id: string; clientId: string; serviceRoute: string | null; periodEnd: Date | null;
  }[]>`
    SELECT e.id, e."clientId", e."serviceRoute", e."periodEnd"
    FROM unnest(ARRAY[${Prisma.join(clientIds)}]::uuid[]) AS c(id)
    CROSS JOIN LATERAL (
      SELECT id, "clientId", "serviceRoute", "periodEnd", "createdAt"
      FROM "Engagement"
      WHERE "firmId" = ${actor.firmId}::uuid AND "clientId" = c.id
      ORDER BY "createdAt", id
      LIMIT ${ENGAGEMENTS_PER_CLIENT + 1} OFFSET ${clientId ? page * ENGAGEMENTS_PER_CLIENT : 0}
    ) e
    ORDER BY e."clientId", e."createdAt", e.id`;
  const bindings = engagements.length === 0 ? [] : await db.m365RepositoryBinding.findMany({
    where: { firmId: actor.firmId, clientId: { in: clientIds }, engagementId: { in: engagements.map(engagement => engagement.id) },
      classification: 'working', capabilityProfile: 'selected-site' },
    select: { ...bindingTarget, engagementId: true },
  });
  const active = workspaces.length ? await activeSite(db, actor.firmId) : null;
  await administrator(actor);
  const byEngagement = new Map(bindings.map(binding => [binding.engagementId, binding]));
  const clients = workspaces.slice(0, PAGE_SIZE).map(workspace => {
    const rows = engagements.filter(row => row.clientId === workspace.clientId);
    return {
      clientId: workspace.clientId, clientName: displayName(workspace.client), workspaceState: workspaceStatus(workspace, active),
      lastErrorCode: workspace.lastErrorCode, lastVerifiedAt: workspace.lastVerifiedAt,
      hasMoreEngagements: rows.length > ENGAGEMENTS_PER_CLIENT,
      engagements: rows.slice(0, ENGAGEMENTS_PER_CLIENT).map(engagement => {
        const binding = byEngagement.get(engagement.id);
        return { engagementId: engagement.id, label: engagementLabel(engagement), bindingState: repositoryStatus(binding, workspace, active),
          testedAt: binding?.testedAt ?? null };
      }),
    };
  }).sort((a, b) => a.clientName < b.clientName ? -1 : a.clientName > b.clientName ? 1 : 0);
  const hasMore = clientId ? engagements.length > ENGAGEMENTS_PER_CLIENT : workspaces.length > PAGE_SIZE;
  return { workspace: { page, hasMore, clients }, providerConfigured: configured(env) !== null };
}

type Reviewed = {
  view: WorkspaceTargetReview;
  workspace: Workspace & { revision: bigint };
  client: { id: string; name: string; legalName: string | null; commercialName: string | null };
  engagement: { id: string; clientId: string; serviceRoute: string | null; periodEnd: Date | null; createdAt: Date } | null;
  siblings: { id: string; serviceRoute: string | null; periodEnd: Date | null; createdAt: Date }[];
  active: ActiveSite | null;
  engagementTemplate: { id: string; manifestJson: string; manifestDigest: string } | null;
};

const waitMessage = (until: Date) => `Wait until ${until.toISOString()} before retrying SharePoint provisioning.`;

async function review(client: Client, actor: TenantActor, targetId: string, engagement: boolean, now = new Date()): Promise<Reviewed> {
  await administrator(actor, client);
  const firmId = actor.firmId;
  const target = engagement ? await client.engagement.findFirst({ where: { firmId, id: targetId },
    select: { id: true, clientId: true, serviceRoute: true, periodEnd: true, createdAt: true, version: true } }) : null;
  if (engagement && !target) throw denied();
  const clientId = target?.clientId ?? targetId;
  const owner = await client.client.findFirst({ where: { firmId, id: clientId }, select: {
    id: true, name: true, legalName: true, commercialName: true, status: true,
    lifecycleEvents: { orderBy: { revision: 'desc' }, take: 1, select: { revision: true } },
  } });
  const workspace = await client.clientWorkspace.findFirst({ where: { firmId, clientId, purpose: 'PRIMARY' },
    select: { ...workspaceTarget, revision: true, manualRetryAt: true, acceptanceDecisionId: true } });
  if (!owner || !workspace) throw denied();
  const accepted = (await client.clientAcceptanceDecision.count({ where: {
    firmId, clientId, id: workspace.acceptanceDecisionId, decision: 'Accepted' } })) > 0;
  const active = await activeSite(client, firmId);
  const template = engagement ? await client.m365FolderTemplateVersion.findFirst({
    where: { firmId, purpose: ENGAGEMENT_WORKSPACE, approvedAt: { not: null } }, orderBy: { version: 'desc' },
    select: { id: true, manifestJson: true, manifestDigest: true },
  }) : null;
  const binding = target ? await client.m365RepositoryBinding.findFirst({ where: {
    firmId, engagementId: target.id, classification: 'working', capabilityProfile: 'selected-site' },
    select: { ...bindingTarget, id: true, rootFolderId: true, observedAccess: true } }) : null;
  const conflict = binding && active && !matchesBindingScope(binding, {
    ...active.config, workspaceId: workspace.id, connectionId: active.connection.id,
  });
  // Literal-name templates only (D-P58): the source accepts {{…}} names but never fills them in.
  const placeholders = (active !== null && hasPlaceholder(active.clientTemplate.manifestJson)) || (template !== null && hasPlaceholder(template.manifestJson));
  const waiting = await client.backgroundOperation.findFirst({
    where: { firmId, clientId, type: PROVISION_WORKSPACE, providerRetryAt: { gt: now },
      ...(target ? { engagementId: target.id } : {}) },
    orderBy: { providerRetryAt: 'desc' }, select: { providerRetryAt: true },
  });
  const until = workspace.manualRetryAt && workspace.manualRetryAt > (waiting?.providerRetryAt ?? now)
    ? workspace.manualRetryAt : waiting?.providerRetryAt;
  const workspaceState = workspaceStatus(workspace, active);
  const eligible = owner.status !== 'ARCHIVED' && !conflict && !until && accepted && active !== null && !placeholders && (!engagement || (workspaceState === 'READY' && template !== null
    && findNode(template.manifestJson, PBC_NODE_KEY) !== null));
  const requiredAction = owner.status === 'ARCHIVED' ? 'Workspace provisioning is unavailable for archived clients.'
    : !accepted ? 'Complete an Accepted client decision before provisioning.'
    : until ? waitMessage(until)
    : active === null ? 'An active, consent-verified working-site connection with an approved client template is required.'
      : conflict ? 'A different working repository binding already exists for this engagement. Review it before provisioning.'
      : placeholders ? 'Approve folder templates whose folder names are literal text; name placeholders are not filled in.'
        : engagement && workspaceState !== 'READY' ? 'Provision the client workspace first.'
          : !eligible ? 'Review the active connection and approve an engagement template containing a PBC folder.'
            : 'Review this exact target and resource binding before provisioning. Folder names are idempotent; a lost response requires persisted-state review.';
  const siblings = target ? await client.engagement.findMany({ where: { firmId, clientId, id: { not: targetId } },
    select: { id: true, serviceRoute: true, periodEnd: true, createdAt: true } }) : [];
  const targetFolderName = target ? steEngagementName(target, siblings) : null;
  const config = active?.config ?? null, connection = active?.connection ?? null, clientTemplate = active?.clientTemplate ?? null;
  const reviewToken = fingerprint(firmId, targetId, engagement ? 'True' : 'False', workspace.id, workspace.revision.toString(),
    owner.status, String(owner.lifecycleEvents[0]?.revision ?? 0n),
    workspace.connectionRevisionId, workspace.tenantId, workspace.siteId, workspace.driveId, workspace.rootFolderId,
    workspace.acceptanceDecisionId, accepted ? 'True' : 'False', workspace.remoteItemId, workspace.state, owner.legalName ?? owner.name,
    owner.commercialName, target ? String(target.version) : null, target ? periodEndText(target) : null, target?.serviceRoute,
    target?.createdAt.toISOString(), targetFolderName, connection?.id, connection ? 'ACTIVE' : null, connection ? 'VERIFIED' : null,
    connection?.runtimeCredentialReference, config?.id, config?.tenantId, config?.siteId, config?.driveId, config?.rootFolderId,
    config?.accessProfile, clientTemplate?.id, clientTemplate?.manifestDigest, template?.id, template?.manifestDigest, binding?.id,
    binding?.rootFolderId, binding?.observedAccess, binding?.healthStatus, binding?.testedAt?.toISOString());
  await administrator(actor, client);
  const name = target ? [displayName(owner), target.serviceRoute ?? '', periodEndText(target)].filter(part => part.trim()).join(' · ') : displayName(owner);
  return {
    view: {
      targetId, kind: engagement ? 'ENGAGEMENT' : 'CLIENT', name, currentState: engagement ? repositoryStatus(binding, workspace, active) : workspaceState,
      reviewToken, eligible, requiredAction, tenantId: config?.tenantId ?? null, siteId: config?.siteId ?? null, driveId: config?.driveId ?? null,
      rootFolderId: config?.rootFolderId ?? null, clientTemplateId: clientTemplate?.id ?? null, engagementTemplateId: template?.id ?? null,
    },
    workspace, client: owner, engagement: target, siblings, active, engagementTemplate: template,
  };
}

/** The exact inputs of one client workspace or engagement repository and whether they can be provisioned now. */
export async function reviewWorkspaceTarget(actor: TenantActor, targetId: string, engagement: boolean, now = new Date()): Promise<WorkspaceTargetReview> {
  return (await review(db, actor, targetId, engagement, now)).view;
}

/** Microsoft failures that end the request; anything else is a defect and is not reported as a provider answer. */
const providerFault = (error: unknown) => error instanceof SelectedSiteBlocked || error instanceof SelectedSiteUnavailable;
const providerCode = (error: unknown) => error instanceof SelectedSiteBlocked ? error.code : 'provider-request-failed';

/** Locks the workspace row and confirms the review the administrator saw still holds, under the library lock. */
async function stillReviewed(tx: Prisma.TransactionClient, actor: TenantActor, reviewed: Reviewed, engagement: boolean, token: string, now: Date) {
  await lockPublication(tx, reviewed.active!.config.tenantId, reviewed.active!.config.driveId);
  await administrator(actor, tx);
  await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${reviewed.client.id}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  const [locked] = await tx.$queryRaw<{ revision: bigint }[]>`
    SELECT "revision" FROM "ClientWorkspace" WHERE "id" = ${reviewed.workspace.id}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  if (!locked || locked.revision !== reviewed.workspace.revision) return false;
  const current = await review(tx, actor, engagement ? reviewed.engagement!.id : reviewed.client.id, engagement, now);
  return current.view.reviewToken === token && current.view.eligible;
}

const ownedByAnotherClient = async (client: Client, active: ActiveSite, clientId: string, remoteItemId: string) =>
  (await client.clientWorkspace.count({ where: {
    tenantId: active.config.tenantId, driveId: active.config.driveId, remoteItemId, clientId: { not: clientId } } })) > 0;

async function provisionClient(actor: TenantActor, reviewed: Reviewed, token: string, reason: string, siteConfig: SelectedSiteConfig,
  dependencies: ProbeDependencies, now: Date): Promise<WorkspaceProvisioningResult> {
  const { workspace, client: owner } = reviewed, active = reviewed.active!;
  if (workspaceStatus(workspace, active) === 'READY')
    return { workspaceOrBindingId: workspace.id, state: workspace.state, message: 'The client workspace is already provisioned.', diagnosticCode: null };
  const drive = new SelectedSiteDrive(siteConfig, { tenantId: active.config.tenantId, siteId: active.config.siteId, driveId: active.config.driveId,
    credentialReference: active.connection.runtimeCredentialReference }, dependencies);
  let clientFolder: RemoteFolder;
  try {
    const ste = findNode(active.clientTemplate.manifestJson, ENGAGEMENTS_NODE_KEY) === null;
    clientFolder = await drive.ensureFolder(active.config.rootFolderId, ste ? steClientName(owner) : folderName(displayName(owner), owner.id));
    if (ste && await ownedByAnotherClient(db, active, owner.id, clientFolder.itemId))
      clientFolder = await drive.ensureFolder(active.config.rootFolderId, folderName(displayName(owner), owner.id));
    await ensureTree(drive, clientFolder.itemId, active.clientTemplate.manifestJson);
  } catch (error) {
    if (!providerFault(error)) throw error;
    const code = providerCode(error);
    const recorded = await db.$transaction(async tx => {
      if (!await stillReviewed(tx, actor, reviewed, false, token, now)) return false;
      await tx.clientWorkspace.update({ where: { id: workspace.id }, data: {
        state: 'BLOCKED_CONFIGURATION', lastErrorCode: code, revision: { increment: 1 } } });
      await addEvent(tx, actor, 'CLIENT_WORKSPACE_PROVISION_FAILED', now, {
        oldState: workspace.state, newState: 'BLOCKED_CONFIGURATION', reason, result: code,
        targetTenantId: active.config.tenantId, targetObjectId: workspace.id, roleScopeChange: `CLIENT ${owner.id}`,
      });
      return true;
    }, { timeout: 30_000 });
    if (!recorded) throw new TenantRefusal('revision.stale', 'The workspace changed while the provider request was in flight. Refresh persisted state.');
    throw new TenantRefusal('gate.blocked', 'SharePoint did not accept the client workspace. Check the selected-site grant and try again.');
  }
  await db.$transaction(async tx => {
    if (!await stillReviewed(tx, actor, reviewed, false, token, now))
      throw new TenantRefusal('revision.stale', 'The workspace or selected resource changed during provisioning. Refresh before reconciliation.');
    if (await ownedByAnotherClient(tx, active, owner.id, clientFolder.itemId))
      throw new TenantRefusal('revision.stale', 'The folder is unavailable to this client. Refresh and reconcile using its stable identity.');
    await tx.clientWorkspace.update({ where: { id: workspace.id }, data: {
      state: 'READY', connectionRevisionId: active.connection.id, folderTemplateVersionId: active.clientTemplate.id,
      tenantId: active.config.tenantId, siteId: active.config.siteId, driveId: active.config.driveId, rootFolderId: active.config.rootFolderId,
      remoteItemId: clientFolder.itemId, lastErrorCode: null, lastVerifiedAt: now, revision: { increment: 1 },
    } });
    await addEvent(tx, actor, 'CLIENT_WORKSPACE_PROVISIONED', now, {
      oldState: workspace.state, newState: 'READY', reason, result: 'READY', targetTenantId: active.config.tenantId,
      targetObjectId: workspace.id, roleScopeChange: `CLIENT ${owner.id}`,
    });
  }, { timeout: 30_000 });
  return { workspaceOrBindingId: workspace.id, state: 'READY', message: 'Client workspace created in the approved SharePoint site.', diagnosticCode: null };
}

async function provisionEngagement(actor: TenantActor, reviewed: Reviewed, token: string, reason: string, siteConfig: SelectedSiteConfig,
  dependencies: ProbeDependencies, now: Date): Promise<WorkspaceProvisioningResult> {
  const { workspace, client: owner } = reviewed, active = reviewed.active!, engagement = reviewed.engagement!;
  const template = reviewed.engagementTemplate!;
  const drive = new SelectedSiteDrive(siteConfig, { tenantId: active.config.tenantId, siteId: active.config.siteId, driveId: active.config.driveId,
    credentialReference: active.connection.runtimeCredentialReference }, dependencies);
  let engagementFolder: RemoteFolder, pbc: RemoteFolder, test: RemoteCapabilityTest;
  try {
    const engagementsNode = findNode(active.clientTemplate.manifestJson, ENGAGEMENTS_NODE_KEY);
    let parent = workspace.remoteItemId!;
    if (engagementsNode !== null) parent = (await drive.ensureFolder(parent, engagementsNode)).itemId;
    const label = [periodEndText(engagement), engagement.serviceRoute ?? ''].filter(part => part.trim()).join(' ');
    const name = engagementsNode === null ? steEngagementName(engagement, reviewed.siblings)
      : folderName(label.length > 0 ? label : 'Engagement', engagement.id);
    engagementFolder = await drive.ensureFolder(parent, name);
    pbc = (await ensureTree(drive, engagementFolder.itemId, template.manifestJson)).get(PBC_NODE_KEY)!;
    test = await drive.testReadWrite(pbc.itemId);
  } catch (error) {
    if (!providerFault(error)) throw error;
    throw new TenantRefusal('gate.blocked', `SharePoint did not accept the engagement repository (${providerCode(error)}).`);
  }
  const binding = await db.$transaction(async tx => {
    if (!await stillReviewed(tx, actor, reviewed, true, token, now))
      throw new TenantRefusal('revision.stale', 'The workspace, templates or resource binding changed during provisioning. Refresh before reconciliation.');
    try {
      return await applyEngagementBinding(tx, actor, {
        firmId: actor.firmId, clientId: owner.id, engagementId: engagement.id, workspaceId: workspace.id, connectionId: active.connection.id,
        tenantId: active.config.tenantId, siteId: active.config.siteId, driveId: active.config.driveId, engagementFolderId: engagementFolder.itemId,
        pbcFolderId: pbc.itemId, passed: test.passed, diagnostic: test.diagnosticCode, correlationId: test.correlationId, reason, now,
      });
    } catch (error) {
      if (error instanceof ProvisioningRefused && error.code === 'pbc.binding-conflict')
        throw new TenantRefusal('pbc.binding-conflict', 'A different working repository binding already exists for this engagement; review it before provisioning.');
      throw error;
    }
  }, { timeout: 30_000 });
  return test.passed
    ? { workspaceOrBindingId: binding.bindingId, state: 'VERIFIED', diagnosticCode: null,
      message: 'Engagement PBC repository created and verified with a disposable upload and exact read-back.' }
    : { workspaceOrBindingId: binding.bindingId, state: 'FAILED', diagnosticCode: test.diagnosticCode,
      message: 'The engagement folders exist, but the upload/read-back test failed; PBC uploads stay blocked.' };
}

/**
 * Provisions a reviewed client workspace or engagement repository. The review token must still match the current inputs and
 * the target must be eligible; the Microsoft calls run outside any transaction and the outcome is recorded only after the same
 * review holds again under the library lock.
 */
export async function provisionWorkspaceTarget(actor: TenantActor, input: { targetId: string; engagement: boolean; reviewToken: string; reason: string },
  env: NodeJS.ProcessEnv = process.env, dependencies: ProbeDependencies = {}, at?: Date): Promise<WorkspaceProvisioningResult> {
  const now = at ?? new Date();
  await administrator(actor);
  if (!input.reason.trim() || input.reason.length > 1000 || !/^[0-9a-f]{64}$/i.test(input.reviewToken))
    throw new TenantRefusal('review.required', 'Review the exact target and provide a bounded reason.');
  const reviewed = await review(db, actor, input.targetId, input.engagement, now);
  if (reviewed.view.reviewToken !== input.reviewToken.toLowerCase())
    throw new TenantRefusal('revision.stale', 'The workspace, resource binding or templates changed. Refresh and review again.');
  if (!reviewed.view.eligible) throw new TenantRefusal('gate.blocked', reviewed.view.requiredAction);
  const siteConfig = configured(env);
  if (!siteConfig) throw new TenantRefusal('gate.blocked', 'The selected-site credential is not configured on this server.');
  const reason = input.reason.trim();
  try {
    return input.engagement
      ? await provisionEngagement(actor, reviewed, reviewed.view.reviewToken, reason, siteConfig, dependencies, now)
      : await provisionClient(actor, reviewed, reviewed.view.reviewToken, reason, siteConfig, dependencies, now);
  } catch (error) {
    if (!(error instanceof SelectedSiteThrottled)) throw error;
    const receivedAt = at ?? new Date();
    const until = error.retryAt(receivedAt, RETRY_AFTER_MS);
    await db.$transaction(async tx => {
      if (!await stillReviewed(tx, actor, reviewed, input.engagement, reviewed.view.reviewToken, receivedAt))
        throw new TenantRefusal('revision.stale', 'The workspace changed during provisioning. Refresh before reconciliation.');
      // A temporary refusal changes eligibility, not the last verified binding.
      await tx.clientWorkspace.update({ where: { id: reviewed.workspace.id }, data: {
        manualRetryAt: until, revision: { increment: 1 },
      } });
      await addEvent(tx, actor, 'WORKSPACE_PROVISION_DEFERRED', receivedAt, {
        oldState: reviewed.view.currentState, newState: reviewed.view.currentState, reason, result: until.toISOString(),
        targetTenantId: reviewed.active!.config.tenantId, targetObjectId: reviewed.engagement?.id ?? reviewed.workspace.id,
        roleScopeChange: `CLIENT ${reviewed.client.id}`,
      });
    }, { timeout: 30_000 });
    throw new TenantRefusal('gate.blocked', waitMessage(until));
  }
}

export type ClientSiteAdministrationView = {
  enabled: boolean; policyState: string; configuredRolloutBoundary: Date | null; effectiveRolloutBoundary: Date | null;
  eligibleClientCount: number; existingClientsOutsideRollout: number; tenantConsentState: string; workerReadiness: string;
  workerDiagnosticCode: string | null; workerLastSeenAt: Date | null; microsoftPermissionState: string;
  microsoftPermissionVerifiedAt: Date | null; clients: never[];
};

/**
 * The dedicated client-site panel (source ClientSharePointSiteQuery.GetAdministrationAsync with the policy disabled; D-P59).
 * Dedicated per-client SharePoint sites are not provided here: they need tenant-wide site and group write permissions that the
 * least-privilege setup does not grant. Every client stays in the selected working site, and the panel says so.
 */
export async function clientSiteAdministration(actor: TenantActor): Promise<ClientSiteAdministrationView> {
  await administrator(actor);
  const latest = await db.m365ConnectionRevision.findFirst({ where: { firmId: actor.firmId }, orderBy: { revision: 'desc' },
    select: { state: true, consentState: true } });
  const clients = await db.client.count({ where: { firmId: actor.firmId } });
  await administrator(actor);
  return {
    enabled: false, policyState: 'DISABLED', configuredRolloutBoundary: null, effectiveRolloutBoundary: null, eligibleClientCount: 0,
    existingClientsOutsideRollout: clients, tenantConsentState: latest?.consentState ?? 'REQUIRED', workerReadiness: 'DISABLED',
    workerDiagnosticCode: 'client-site-policy-disabled', workerLastSeenAt: null,
    microsoftPermissionState: latest?.state === 'ACTIVE' && latest.consentState === 'VERIFIED' ? 'NOT_YET_VERIFIED' : 'BLOCKED_TENANT_CONSENT',
    microsoftPermissionVerifiedAt: null, clients: [],
  };
}

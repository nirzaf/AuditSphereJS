import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { currentAdministrator, tenantOptions, tenantWorkspace, type TenantActor } from './tenant-administration.js';
import { workspaceReadiness } from './workspace-administration.js';
import { selectedResourceWorkspace } from './selected-resources.js';
import { invitationState, latestInvitations } from './access-invitation-state.js';

export const catalogue = ['Administrator', 'Partner', 'Manager', 'Senior', 'Staff', 'RelationshipManager',
  'FinanceManager', 'FinanceReviewer', 'QualityPartner', 'AccountingPreparer', 'AccountingReviewer', 'ClientUser'] as const;

export async function administratorRead<T>(actor: TenantActor, read: () => Promise<T>): Promise<T> {
  if (!await currentAdministrator(actor)) throw new UiError(403, 'scope.denied');
  const result = await read();
  if (!await currentAdministrator(actor)) throw new UiError(403, 'scope.denied');
  return result;
}

export function runtime(firmId: string, env: NodeJS.ProcessEnv = process.env,
  safety: { operatingMode: string; deploymentEpoch: bigint } | null = null) {
  const environment = env.NODE_ENV === 'production' ? 'Production' : env.NODE_ENV === 'test' ? 'Test'
    : env.NODE_ENV === 'development' ? 'Development' : 'CUSTOM';
  // Report only the persisted firm safety state (D-P68). Never infer a safe operating mode when none is recorded.
  return { firmId, environment, safetyStateRecorded: !!safety, operatingMode: safety?.operatingMode ?? null,
    deploymentEpoch: safety?.deploymentEpoch.toString() ?? null,
    externalEffectsEnabled: env.NOTIFICATION_PROVIDER === 'graph' || env.STORAGE_PROVIDER === 'graph' || env.AUTH_PROVIDER === 'entra',
    simulationAdaptersAllowed: environment !== 'Production' && env.DEV_AUTH_ENABLED === 'true' };
}

export async function directoryTenant(firmId: string, client: Pick<typeof db, 'm365ConnectionRevision'> = db) {
  const fromEnv = tenantOptions().tenantId;
  if (fromEnv) return fromEnv;
  const revision = await client.m365ConnectionRevision.findFirst({
    where: { firmId },
    orderBy: { revision: 'desc' },
    select: { tenantId: true },
  });
  if (revision?.tenantId) return revision.tenantId.toLowerCase();
  return null;
}

export async function access(firmId: string, now = new Date()) {
  const tenantId = await directoryTenant(firmId);
  const [users, clients, engagements, clientGroups, revoked, portal, groups, receipts] = await db.$transaction([
    db.user.findMany({ where: { OR: [{ grants: { some: { firmId } } }, { firmIdentityBindings: { some: { firmId } } }] },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }], take: 2001,
      select: { id: true, displayName: true, email: true, active: true, role: true, tenantId: true, entraObjectId: true,
        grants: { where: { firmId }, orderBy: [{ grantedAt: 'asc' }, { id: 'asc' }], take: 501 },
        firmIdentityBindings: { where: { firmId }, orderBy: [{ boundAt: 'asc' }, { id: 'asc' }], take: 1,
          select: { boundAt: true, boundByUserId: true } } } }),
    db.client.findMany({ where: { firmId }, select: { id: true, name: true }, orderBy: { id: 'asc' }, take: 2001 }),
    // Local staff memberships can outlive grants. Count assignments without disclosing member identities.
    db.engagement.findMany({ where: { firmId }, select: { id: true, name: true, clientId: true,
      _count: { select: { memberships: true } } }, orderBy: { id: 'asc' }, take: 5001 }),
    db.consolidationGroup.findMany({ where: { firmId }, select: { id: true, name: true }, orderBy: { id: 'asc' }, take: 2001 }),
    db.securityEvent.findMany({ where: { action: 'ACCESS_GRANT_REVOKED', detail: { path: ['firmId'], equals: firmId } },
      select: { detail: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 4000 }),
    // A disabled account or archived engagement does not itself revoke a membership.
    // Aggregate in PostgreSQL so the review never loads portal identities or credentials.
    db.portalMembership.groupBy({ by: ['clientId', 'engagementId'], where: { firmId, revokedAt: null }, _count: true }),
    db.m365ManagedGroup.findMany({
      where: { firmId, ...(tenantId ? { tenantId } : { id: { in: [] } }), retirement: null },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }], take: 2001,
      select: { id: true, displayName: true, groupObjectId: true, purpose: true, approvedAt: true, approvedByUserId: true },
    }),
    db.m365ExternalOperation.findMany({
      where: { firmId, ...(tenantId ? { tenantId } : { id: { in: [] } }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
      select: { id: true, kind: true, state: true, target: true, reason: true, correlationId: true,
        reconciliation: true, requestedByUserId: true, createdAt: true },
    }),
  ], { isolationLevel: 'RepeatableRead' });
  if (users.length > 2000 || users.some(u => u.grants.length > 500) || clients.length > 2000 ||
      engagements.length > 5000 || clientGroups.length > 2000 || groups.length > 2000) throw new UiError(409, 'access.limit', 'Access records exceed the review window.');
  const actors = new Map(users.map(u => [u.id, u.displayName || u.email]));
  const name = (id: string | null) => id && actors.get(id) || 'Unavailable';
  const invitations = await latestInvitations(firmId, users.map(u => u.id));
  const rows = users.map(user => {
    const grant = user.grants[0], bound = user.firmIdentityBindings[0];
    const first = grant && (!bound || grant.grantedAt <= bound.boundAt)
      ? { by: grant.grantedBy, at: grant.grantedAt } : { by: bound!.boundByUserId, at: bound!.boundAt };
    const access = user.grants.filter(g => !g.revokedAt && (!g.expiresAt || g.expiresAt > now)).map(g => ({
      grantId: g.id, role: user.role + ' · ' + g.capability, scopeKind: g.engagementId ? 'ENGAGEMENT' : g.clientId ? 'CLIENT' : 'FIRM_WIDE',
      clientId: g.clientId, engagementId: g.engagementId, groupId: null, grantedAt: g.grantedAt, expiresAt: g.expiresAt, groupGrant: false,
    }));
    // Scheduled grants remain visible for history and revocation, but confer no current access.
    const current = access.filter(g => g.grantedAt <= now);
    const invitation = invitations.get(user.id);
    const scheduled = access.some(g => g.grantId === invitation?.roleGrantId && g.grantedAt > now);
    return { userId: user.id, displayName: user.displayName || user.email, microsoftIdentity: user.email,
      tenantId: user.tenantId ?? 'Unbound', objectId: user.entraObjectId ?? 'Unbound', accountType: 'Staff (' + user.role + ')',
      directoryStatus: 'NOT_VERIFIED', auditSphereStatus: !user.active ? 'DISABLED' : current.length ? 'ACTIVE' : 'NO_ACCESS',
      access, ...invitationState(invitation, current.map(a => a.grantId), scheduled, user), lastMicrosoftVerification: null, lastAuditSphereAccess: null,
      createdBy: name(first.by), createdDate: first.at, revoked: user.grants.some(g => g.revokedAt) };
  });
  const revocationReasons = new Map<string, string>();
  for (const { detail } of revoked) {
    if (detail && typeof detail === 'object' && !Array.isArray(detail) &&
        typeof detail.grantId === 'string' && typeof detail.reason === 'string')
      revocationReasons.set(detail.grantId, detail.reason);
  }
  const evidence = users.flatMap(u => u.grants.flatMap(g => {
    const role = g.capability;
    const target = name(u.id);
    return [{ target, grantId: g.id, at: g.grantedAt, action: 'GRANTED', priorRole: 'None', newRole: role,
      reason: g.reason, actor: name(g.grantedBy), source: 'RoleGrant' },
    ...(g.revokedAt ? [{ target, grantId: g.id, at: g.revokedAt, action: 'REVOKED', priorRole: role, newRole: 'None',
      reason: revocationReasons.get(g.id) ?? null, actor: name(g.revokedBy), source: 'RoleGrant' }] : [])];
  })).sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 4000);
  const grantHistory = evidence.map(({ target: _target, ...grant }) => grant);
  // These immutable local receipts have no separate update time or provider result object.
  const operations = receipts.map(({ requestedByUserId, ...receipt }) => ({
    ...receipt, requestedBy: name(requestedByUserId), updatedAt: receipt.createdAt, resultObjectId: null, resultCode: null,
  }));
  const history = [
    ...evidence.slice(0, 300).map(g => ({
      at: g.at, operation: 'ROLE_' + g.action, target: g.target,
      change: g.priorRole + ' → ' + g.newRole, reason: g.reason || g.source, actor: g.actor,
      result: g.source, microsoftOperation: null,
    })),
    ...operations.map(op => ({
      at: op.createdAt, operation: op.kind, target: op.target, change: op.state, reason: op.reason,
      actor: op.requestedBy, result: op.state, microsoftOperation: op.id,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 400);
  // Source UserAccessWorkspaceQuery: every enabled identity is listed; the second view adds disabled, unassigned and revoked.
  // Count grant holders, not sessions or grants. Disabled users can still have
  // unrevoked assignments that need explicit disposition during offboarding.
  const staffCounts = new Map<string, number>();
  for (const row of engagements) staffCounts.set(row.clientId, (staffCounts.get(row.clientId) ?? 0) + row._count.memberships);
  const portalCounts = new Map<string, number>();
  const byEngagement = new Map<string, number>();
  for (const row of portal) {
    portalCounts.set(row.clientId, (portalCounts.get(row.clientId) ?? 0) + row._count);
    byEngagement.set(row.engagementId, row._count);
  }
  const holders = new Map(clients.map(client => [client.id, { current: new Set<string>(), scheduled: new Set<string>() }]));
  const parents = new Map(engagements.map(e => [e.id, e.clientId]));
  for (const user of users) {
    for (const grant of user.grants) {
      if (grant.revokedAt || (grant.expiresAt && grant.expiresAt <= now)) continue;
      const clientId = grant.engagementId ? parents.get(grant.engagementId) : grant.clientId;
      if (clientId) holders.get(clientId)?.[grant.grantedAt > now ? 'scheduled' : 'current'].add(user.id);
    }
  }
  const shown = rows.map(({ revoked: _revoked, ...row }) => row);
  return { offboarding: { assessedAt: now.toISOString(),
    clients: clients.map(c => ({ clientId: c.id, holders: holders.get(c.id)!.current.size, scheduledHolders: holders.get(c.id)!.scheduled.size,
      staffMemberships: staffCounts.get(c.id) ?? 0, unrevokedPortalMemberships: portalCounts.get(c.id) ?? 0 })) },
    users: shown.filter(u => u.auditSphereStatus !== 'DISABLED'),
    disabledOrRevoked: shown.filter((u, i) => u.auditSphereStatus !== 'ACTIVE' || rows[i]!.revoked), grantHistory,
    clients: clients.map(c => ({ ...c, parentId: null })), clientGroups: clientGroups.map(c => ({ ...c, parentId: null })),
    engagements: engagements.map(e => ({ id: e.id, name: e.name, parentId: e.clientId, staffMemberships: e._count.memberships,
      unrevokedPortalMemberships: byEngagement.get(e.id) ?? 0 })),
    operations, history, groups: groups.map(({ approvedByUserId, ...group }) => ({ ...group, approvedBy: name(approvedByUserId) })) };
}

export async function overview(actor: TenantActor) {
  const { firmId } = actor;
  const tenant = await tenantWorkspace(actor);
  const { workspace: resources } = await selectedResourceWorkspace(actor);
  const { capabilities, setupProgress: p, connection, setupMetadata } = tenant.workspace;
  const draft = resources.draft;
  if ((draft?.id ?? null) !== connection.draftId || (draft?.revision ?? null) !== tenant.workspace.draftRevision)
    throw new UiError(409, 'revision.stale');
  const counts = await workspaceReadiness(firmId);
  const site = capabilities.find(c => c.capability === 'SELECTED_SITE')!;
  const email = capabilities.find(c => c.capability === 'OUTBOUND_MAIL')!;
  const verified = site.state === 'VERIFIED' && resources.verification?.state === 'VERIFIED';
  const sender = process.env.M365_NOTIFICATION_SENDER;
  const mail = { senderIdentity: sender || 'Not configured', transportState: !email.enabled ? 'DISABLED'
    : sender && setupMetadata?.mailState === 'CONFIGURED' ? 'CONFIGURED' : 'NOT_CONFIGURED',
    permissionState: email.state, lastVerification: email.lastVerifiedAt,
    lastFailure: email.enabled && email.state !== 'VERIFIED' ? email.diagnosticCode : null };
  const sharePoint = { siteUrl: draft?.siteUrl ?? null, siteId: draft?.siteId ?? null, driveId: draft?.driveId ?? null,
    rootFolderId: draft?.rootFolderId ?? null, accessProfile: draft?.accessProfile ?? 'Not configured',
    tenantAuthentication: connection.connectionState ?? 'NOT_CONFIGURED', applicationConsent: connection.consentState ?? 'NOT_VERIFIED',
    selectedSitePermission: verified ? 'VERIFIED' : resources.verification?.state === 'VERIFIED' ? site.state : resources.verification?.state ?? 'NOT_VERIFIED',
    libraryAccess: verified && p?.selectedResourcesEvidenceRecorded ? 'VERIFIED' : 'NOT_VERIFIED',
    workspaceConfiguration: p?.workspaceActivated ? 'ACTIVE' : 'NOT_CONFIGURED',
    clientTemplate: p?.clientTemplateApproved ? 'APPROVED' : 'PENDING', ...counts, lastVerification: resources.verification?.observedAt ?? null };
  const cards = capabilities.map(c => ({ key: c.capability, title: c.displayName, state: c.state, value: c.permission, detail: c.diagnosticCode }));
  const steps = [
    ['tenant', 'Tenant connected', p?.connectionPrepared, 'Prepare the configured tenant.'],
    ['consent', 'Consent verified', p?.consentVerified, 'Connect Microsoft 365 and verify consent.'],
    ['sharepoint', 'SharePoint access', verified && p?.selectedResourcesEvidenceRecorded, 'Verify the selected site and library.'],
    ['template', 'Client template', p?.clientTemplateApproved, 'Approve the client workspace template.'],
    ['workspace', 'Workspace configuration', p?.workspaceActivated, 'Activate the verified workspace.'],
  ] as const;
  const progress = steps.map(([key, title, done, action]) => ({ key, title, state: done ? 'DONE' : 'PENDING',
    detail: done ? title : action, whyBlocked: null, requiredAction: done ? null : action,
    requiredAuthority: done ? null : 'Administrator', lastVerification: key === 'sharepoint' ? sharePoint.lastVerification : null }));
  const securityWarnings = capabilities.filter(c => c.enabled && c.state !== 'VERIFIED').map(c => c.displayName + ': ' + c.diagnosticCode);
  const endpoints: Record<string, string> = { SIGN_IN: 'OpenID Connect', DIRECTORY_READ: '/users', SELECTED_SITE: '/sites',
    OUTBOUND_MAIL: '/users/{id}/sendMail', TENANT_USER_PROVISIONING: '/users', GUEST_INVITATION: '/invitations', GROUP_MEMBERSHIP: '/groups/{id}/members' };
  const permissionMatrix = capabilities.map(c => ({ capability: c.capability, displayName: c.displayName, permission: c.permission,
    graphEndpoint: endpoints[c.capability]!, permissionType: c.capability === 'SIGN_IN' ? 'Delegated' : 'Application',
    whyRequired: c.displayName, adminConsent: c.capability === 'SIGN_IN' ? 'Tenant policy' : 'Required',
    requiredEntraRole: c.capability === 'SIGN_IN' ? 'Tenant policy' : 'Privileged Role Administrator', optional: !c.enabled }));
  return { tenantId: tenant.configuredTenantId, cards, progress, capabilities, sharePoint, mail, securityWarnings, permissionMatrix };
}

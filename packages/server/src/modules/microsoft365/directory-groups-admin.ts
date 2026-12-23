import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { db } from '../../platform/db.js';
import { mailAddress } from '../../platform/mail-address.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { addEvent, currentAdministrator, tenantOptions, type TenantActor } from './tenant-administration.js';
import { catalogue, directoryTenant } from './administration.js';

const NIL = '00000000-0000-0000-0000-000000000000';
const guid = z.string().trim().pipe(z.guid()).transform((v) => v.toLowerCase()).refine((v) => v !== NIL, 'Non-nil UUID required.');
const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Control characters are not allowed.');
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

const directorySearchSchema = z.strictObject({
  prefix: z.string().max(80).default(''),
  domain: z.string().max(253).default(''),
  browse: z.boolean().default(false),
  pageToken: z.string().max(20_000).nullable().optional(),
});

const directoryBindSchema = z.strictObject({
  objectId: guid,
  guest: z.boolean(),
  reviewed: z.literal(true),
  tenantId: guid.optional(),
});

const createDirectoryUserSchema = z.strictObject({
  request: z.strictObject({
    idempotencyKey: trimmed(4, 128),
    displayName: trimmed(1, 256),
    userPrincipalName: trimmed(3, 320),
    mailNickname: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9'._!#^~-]+$/),
    accountEnabled: z.literal(true),
    role: z.string().trim().min(1).max(64),
    scopeKind: z.enum(['FIRM_WIDE', 'CLIENT', 'ENGAGEMENT']),
    clientId: guid.nullable(),
    engagementId: guid.nullable(),
    reason: trimmed(5, 1000),
  }),
  reviewed: z.literal(true),
  reviewedPasswordHandling: z.literal(true),
});

const inviteDirectoryGuestSchema = z.strictObject({
  request: z.strictObject({
    idempotencyKey: trimmed(4, 128),
    email: trimmed(3, 320),
    clientId: guid,
    engagementId: guid.nullable(),
    reason: trimmed(5, 1000),
  }),
  reviewed: z.literal(true),
  reviewedPasswordHandling: z.boolean().optional(),
});

const approveGroupSchema = z.strictObject({
  groupObjectId: guid,
  purpose: trimmed(1, 300),
  reason: trimmed(5, 1000),
  reviewed: z.literal(true),
  displayName: trimmed(1, 200).optional(),
});

const retireGroupSchema = z.strictObject({
  reason: trimmed(5, 1000),
  reviewed: z.literal(true),
});

const groupMembersSchema = z.strictObject({
  pageToken: z.string().max(2048).nullable().optional(),
});

const groupPreviewSchema = z.strictObject({
  userId: guid,
});

const groupChangeSchema = z.strictObject({
  request: z.strictObject({
    idempotencyKey: trimmed(4, 128),
    managedGroupId: guid,
    userId: guid,
    add: z.boolean(),
    reason: trimmed(5, 1000),
    expectedExistingMembership: z.boolean(),
  }),
  reviewed: z.literal(true),
});

async function requireAdmin(actor: TenantActor) {
  if (!(await currentAdministrator(actor))) {
    throw new UiError(403, 'scope.denied', 'Current firm-wide Administrator access is required.');
  }
}

async function resolveConfiguredTenant(firmId: string, override?: string): Promise<string> {
  const tenant = await directoryTenant(firmId);
  if (tenant && override && tenant !== override) {
    throw new UiError(409, 'directory.tenant-mismatch', 'Refresh the configured directory before reviewing this identity.');
  }
  if (tenant) return tenant;
  throw new UiError(409, 'external.unconfigured', 'BLOCKED_EXTERNAL: No Microsoft 365 tenant is configured for this firm.');
}

function externalGraphDirectoryConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    tenantOptions(env).tenantId &&
    env.M365_DIRECTORY_CLIENT_ID &&
    env.M365_DIRECTORY_CLIENT_SECRET,
  );
}

/**
 * Inspect current local identity binding state (`GET /api/ui/administration/directory/binding`).
 * Matches `decodeDirectoryBinding` in `apps/ui/src/app/features/admin/directory.ts`.
 */
export async function getDirectoryBinding(actor: StaffSessionActor, query: unknown) {
  await requireAdmin(actor);
  const raw = query && typeof query === 'object' ? (query as Record<string, unknown>) : {};
  const parsedTenant = guid.safeParse(raw.tenantId);
  const parsedObject = guid.safeParse(raw.objectId);
  if (!parsedTenant.success || !parsedObject.success) {
    throw new UiError(400, 'request.invalid', 'Valid tenantId and objectId query parameters are required.');
  }
  const tenantId = await resolveConfiguredTenant(actor.firmId, parsedTenant.data);
  const objectId = parsedObject.data;

  const binding = await db.firmIdentityBinding.findFirst({
    where: { firmId: actor.firmId, tenantId, objectId },
    orderBy: [{ boundAt: 'desc' }, { id: 'desc' }],
    include: { user: { select: { id: true, active: true, role: true } } },
  });

  if (!binding) {
    const user = await db.user.findFirst({
      where: { tenantId, entraObjectId: objectId, grants: { some: { firmId: actor.firmId } } },
      select: {
        id: true,
        active: true,
        role: true,
        grants: { where: { firmId: actor.firmId }, orderBy: { grantedAt: 'asc' }, take: 1, select: { grantedAt: true } },
      },
    });
    if (!user) {
      return {
        tenantId,
        objectId,
        bound: false,
        userId: null,
        userKind: null,
        localDisabled: null,
        verificationStartedAt: null,
        directoryEnabledState: null,
        directoryUserType: null,
      };
    }
    const isClient = user.role === 'CLIENT';
    return {
      tenantId,
      objectId,
      bound: true,
      userId: user.id,
      userKind: isClient ? 'Client' : 'Staff',
      localDisabled: !user.active,
      verificationStartedAt: user.grants[0]?.grantedAt.toISOString() ?? null,
      directoryEnabledState: user.active ? 'ENABLED' : 'DISABLED',
      directoryUserType: isClient ? 'Guest' : 'Member',
    };
  }

  const isClient = binding.user.role === 'CLIENT';
  return {
    tenantId,
    objectId,
    bound: true,
    userId: binding.user.id,
    userKind: isClient ? 'Client' : 'Staff',
    localDisabled: !binding.user.active,
    verificationStartedAt: binding.boundAt.toISOString(),
    directoryEnabledState: binding.user.active ? 'ENABLED' : 'DISABLED',
    directoryUserType: isClient ? 'Guest' : 'Member',
  };
}

/**
 * Search Microsoft directory identities (`POST /api/ui/administration/directory/search`).
 * Fails closed when no tenant is configured or in production without Graph directory credentials.
 * In local/test verification with a configured tenant, returns bounded matching tenant identities.
 */
export async function searchDirectory(actor: StaffSessionActor, body: unknown, sessionSecret: string) {
  await requireAdmin(actor);
  const parsed = directorySearchSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Enter valid directory search parameters.');
  }
  const prefix = parsed.data.prefix.trim();
  const domain = parsed.data.domain.trim().replace(/^@+/, '').toLowerCase();
  const browse = parsed.data.browse;
  if (!browse && (prefix.length < 2 || /[\u0000-\u001f\u007f]/.test(prefix))) {
    throw new UiError(400, 'request.invalid', 'Enter at least two prefix characters when searching the directory.');
  }
  if (domain && (domain.length > 253 || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.') || /[^a-z0-9.-]/.test(domain))) {
    throw new UiError(400, 'request.invalid', 'Enter a valid UPN domain filter.');
  }

  const tenantId = await resolveConfiguredTenant(actor.firmId);
  if (process.env.NODE_ENV === 'production' && !externalGraphDirectoryConfigured()) {
    throw new UiError(409, 'external.unconfigured', 'BLOCKED_EXTERNAL: Microsoft Graph User.Read.All directory credentials are not configured.');
  }

  const scope = JSON.stringify(['directory.v1', actor.firmId, actor.userId, actor.generation, tenantId, browse, prefix, domain]);
  const mac = (body: string) => createHmac('sha256', sessionSecret).update(scope).update(body).digest('base64url');
  const token = parsed.data.pageToken;
  let anchor: string | undefined;
  if (token != null) {
    const match = /^([0-9a-f-]{36})\.(\d{13})\.([\w-]{43})$/i.exec(token);
    if (!match || !guid.safeParse(match[1]).success || Number(match[2]) <= Date.now() ||
        !timingSafeEqual(Buffer.from(match[3]), Buffer.from(mac(match[1] + '.' + match[2])))) {
      throw new UiError(400, 'request.invalid', 'Restart the directory search.');
    }
    anchor = match[1];
  }

  // Prisma translates startsWith to LIKE. Treat directory input as literal text.
  const startsWith = prefix.replace(/[\\%_]/g, '\\$&');
  const users = await db.user.findMany({
    where: {
      tenantId,
      entraObjectId: { not: null },
      ...(browse ? { active: true } : { AND: [{ OR: [
        { displayName: { startsWith, mode: 'insensitive' } },
        { email: { startsWith, mode: 'insensitive' } },
      ] }] }),
      ...(domain && { email: { endsWith: '@' + domain, mode: 'insensitive' } }),
      OR: [
        { grants: { some: { firmId: actor.firmId } } },
        { firmIdentityBindings: { some: { firmId: actor.firmId } } },
      ],
    },
    orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
    ...(anchor && { cursor: { tenantId_entraObjectId: { tenantId, entraObjectId: anchor } } }),
    take: anchor ? 27 : 26,
    select: { tenantId: true, entraObjectId: true, displayName: true, email: true, active: true, role: true },
  });
  if (anchor && users.shift()?.entraObjectId !== anchor) {
    throw new UiError(409, 'scope.changed', 'Directory results changed. Restart the search.');
  }
  const filtered = users.slice(0, 25).map((u) => ({
    tenantId: u.tenantId!.toLowerCase(),
    objectId: u.entraObjectId!.toLowerCase(),
    displayName: (u.displayName || u.email).trim(),
    userPrincipalName: u.email.trim(),
    accountEnabled: u.active,
    userType: u.role === 'CLIENT' ? 'Guest' : 'Member',
  }));
  let nextPageToken: string | null = null;
  if (users.length > 25) {
    const body = users[24].entraObjectId + '.' + (Date.now() + 10 * 60_000);
    nextPageToken = body + '.' + mac(body);
  }
  return { users: filtered, nextPageToken };
}

/**
 * Bind an immutable Microsoft identity locally without granting any AuditSphere role (`POST /api/ui/administration/directory/bind`).
 * Returns the bound local `userId` UUID (matching `decode(guid, result.value)` in `directory.ts`).
 */
export async function bindDirectoryIdentity(actor: StaffSessionActor, body: unknown): Promise<string> {
  await requireAdmin(actor);
  const parsed = directoryBindSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Review the exact Microsoft objectId and account type before binding.');
  }
  const { objectId, guest } = parsed.data;
  const tenantId = await resolveConfiguredTenant(actor.firmId, parsed.data.tenantId);

  return db.$transaction(async (tx) => {
    const now = new Date();
    const existing = await tx.user.findFirst({
      where: { tenantId, entraObjectId: objectId },
      select: { id: true, email: true, displayName: true, role: true, active: true },
    });
    if (existing?.id === actor.userId) {
      throw new UiError(400, 'roles.self-admin-change', 'Another administrator must bind your identity.');
    }
    let userId: string;
    let email: string;
    let displayName: string;
    let created = false;
    if (existing) {
      const existingGuest = existing.role === 'CLIENT';
      if (existingGuest !== guest) {
        throw new UiError(409, 'roles.identity-conflict', 'The existing local identity kind does not match the requested directory userType.');
      }
      userId = existing.id;
      email = existing.email;
      displayName = existing.displayName || existing.email;
    } else {
      email = `entra-${objectId}@bound.auditsphere.local`;
      displayName = guest ? `Guest ${objectId.slice(0, 8)}` : `Member ${objectId.slice(0, 8)}`;
      const createdUser = await tx.user.create({
        data: {
          email,
          displayName,
          role: guest ? 'CLIENT' : 'PREPARER',
          tenantId,
          entraObjectId: objectId,
          active: true,
        },
        select: { id: true },
      });
      userId = createdUser.id;
      created = true;
    }

    await tx.firmIdentityBinding.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        userId,
        tenantId,
        objectId,
        email,
        displayName,
        source: 'VERIFIED_SIGN_IN',
        created,
        boundByUserId: actor.userId,
        boundAt: now,
      },
    });

    await addEvent(tx, actor, 'DIRECTORY_IDENTITY_BOUND', now, {
      oldState: created ? 'UNBOUND' : 'EXISTING',
      newState: 'BOUND_LOCAL',
      reason: `Bound Microsoft identity ${objectId} (${guest ? 'Guest' : 'Member'}) without granting local access.`,
      result: 'BOUND',
      targetTenantId: tenantId,
      targetObjectId: objectId,
    });
    await recordSecurityEvent(tx, {
      actorId: actor.userId,
      action: 'DIRECTORY_IDENTITY_BOUND',
      detail: { firmId: actor.firmId, targetUserId: userId, tenantId, objectId, guest, created },
    });
    return userId;
  });
}

async function verifyProvisioningScope(
  tx: Prisma.TransactionClient,
  firmId: string,
  scopeKind: 'FIRM_WIDE' | 'CLIENT' | 'ENGAGEMENT',
  clientId: string | null,
  engagementId: string | null,
) {
  if (scopeKind === 'FIRM_WIDE') {
    if (clientId !== null || engagementId !== null) {
      throw new UiError(400, 'request.invalid', 'FIRM_WIDE scope cannot specify clientId or engagementId.');
    }
    return;
  }
  if (!clientId) {
    throw new UiError(400, 'request.invalid', 'CLIENT and ENGAGEMENT scopes require clientId.');
  }
  const client = await tx.client.findFirst({ where: { firmId, id: clientId }, select: { id: true } });
  if (!client) throw new UiError(404, 'client.not-found', 'The selected client was not found in this firm.');
  if (scopeKind === 'CLIENT') {
    if (engagementId !== null) throw new UiError(400, 'request.invalid', 'CLIENT scope cannot specify engagementId.');
    return;
  }
  if (!engagementId) throw new UiError(400, 'request.invalid', 'ENGAGEMENT scope requires engagementId.');
  const engagement = await tx.engagement.findFirst({
    where: { firmId, clientId, id: engagementId },
    select: { id: true },
  });
  if (!engagement) throw new UiError(404, 'engagement.not-found', 'The selected engagement was not found under the selected client.');
}

/**
 * Create a Microsoft 365 tenant user (`POST /api/ui/administration/directory/create`).
 * Records an immutable idempotent external operation; fails closed honestly (`BLOCKED_EXTERNAL`)
 * when live Graph User.Create credentials are unavailable and never fabricates a provider user.
 */
export async function createDirectoryUser(actor: StaffSessionActor, body: unknown) {
  await requireAdmin(actor);
  const parsed = createDirectoryUserSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide a complete reviewed tenant user creation request.');
  }
  const req = parsed.data.request;
  if (mailAddress(req.userPrincipalName) !== req.userPrincipalName) {
    throw new UiError(400, 'request.invalid', 'Enter a valid user principal name.');
  }
  if (req.role === 'ClientUser' || !(catalogue as readonly string[]).includes(req.role)) {
    throw new UiError(400, 'request.invalid', 'Select a valid staff AuditSphere role.');
  }
  const tenantId = await resolveConfiguredTenant(actor.firmId);

  return db.$transaction(async (tx) => {
    await verifyProvisioningScope(tx, actor.firmId, req.scopeKind, req.clientId, req.engagementId);

    const replay = await tx.m365ExternalOperation.findUnique({
      where: { firmId_idempotencyKey: { firmId: actor.firmId, idempotencyKey: req.idempotencyKey } },
    });
    if (replay) {
      if (
        replay.kind !== 'CREATE_TENANT_USER' ||
        replay.tenantId !== tenantId || replay.requestedByUserId !== actor.userId || replay.reason !== req.reason ||
        replay.target.toLowerCase() !== req.userPrincipalName.toLowerCase() ||
        replay.role !== req.role ||
        replay.scopeKind !== req.scopeKind ||
        replay.clientId !== req.clientId ||
        replay.engagementId !== req.engagementId
      ) {
        throw new UiError(409, 'idempotency.conflict', 'This idempotency key was already used for a different tenant provisioning request.');
      }
      return {
        operationId: replay.id,
        state: replay.state,
        message: replay.reconciliation ?? 'Recorded external provisioning intent.',
        boundUserId: replay.boundUserId,
        roleGrantId: replay.roleGrantId,
        temporaryPassword: null,
        correlationId: replay.correlationId,
      };
    }

    const now = new Date();
    const operationId = randomUUID();
    const correlationId = randomUUID();
    const message = 'BLOCKED_EXTERNAL: Microsoft Graph User.Create application credentials are not configured; no tenant user was created or bound.';

    await tx.m365ExternalOperation.create({
      data: {
        id: operationId,
        firmId: actor.firmId,
        kind: 'CREATE_TENANT_USER',
        state: 'BLOCKED_EXTERNAL',
        tenantId,
        target: req.userPrincipalName,
        objectId: null,
        role: req.role,
        scopeKind: req.scopeKind,
        clientId: req.clientId,
        engagementId: req.engagementId,
        managedGroupId: null,
        reason: req.reason,
        requestedByUserId: actor.userId,
        idempotencyKey: req.idempotencyKey,
        correlationId,
        reconciliation: message,
        boundUserId: null,
        roleGrantId: null,
        createdAt: now,
      },
    });

    await addEvent(tx, actor, 'DIRECTORY_CREATE_USER', now, {
      oldState: 'NONE',
      newState: 'BLOCKED_EXTERNAL',
      reason: req.reason,
      result: 'BLOCKED_EXTERNAL',
      targetTenantId: tenantId,
      roleScopeChange: `${req.role}:${req.scopeKind}`,
      providerCorrelationId: correlationId,
    });

    return {
      operationId,
      state: 'BLOCKED_EXTERNAL',
      message,
      boundUserId: null,
      roleGrantId: null,
      temporaryPassword: null,
      correlationId,
    };
  });
}

/**
 * Invite a Microsoft B2B guest (`POST /api/ui/administration/directory/invite`).
 * Records an immutable idempotent external operation; fails closed honestly (`BLOCKED_EXTERNAL`)
 * when live Graph User.Invite.All credentials are unavailable.
 */
export async function inviteDirectoryGuest(actor: StaffSessionActor, body: unknown) {
  await requireAdmin(actor);
  const parsed = inviteDirectoryGuestSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide a complete reviewed Microsoft guest invitation request.');
  }
  const req = parsed.data.request;
  if (mailAddress(req.email) !== req.email) {
    throw new UiError(400, 'request.invalid', 'Enter a valid guest email address.');
  }
  const scopeKind = req.engagementId ? 'ENGAGEMENT' : 'CLIENT';
  const tenantId = await resolveConfiguredTenant(actor.firmId);

  return db.$transaction(async (tx) => {
    await verifyProvisioningScope(tx, actor.firmId, scopeKind, req.clientId, req.engagementId);

    const replay = await tx.m365ExternalOperation.findUnique({
      where: { firmId_idempotencyKey: { firmId: actor.firmId, idempotencyKey: req.idempotencyKey } },
    });
    if (replay) {
      if (
        replay.kind !== 'INVITE_GUEST' ||
        replay.tenantId !== tenantId || replay.requestedByUserId !== actor.userId || replay.reason !== req.reason ||
        replay.target.toLowerCase() !== req.email.toLowerCase() ||
        replay.clientId !== req.clientId ||
        replay.engagementId !== req.engagementId
      ) {
        throw new UiError(409, 'idempotency.conflict', 'This idempotency key was already used for a different guest invitation request.');
      }
      return {
        operationId: replay.id,
        state: replay.state,
        message: replay.reconciliation ?? 'Recorded external guest invitation intent.',
        boundUserId: replay.boundUserId,
        roleGrantId: replay.roleGrantId,
        temporaryPassword: null,
        correlationId: replay.correlationId,
      };
    }

    const now = new Date();
    const operationId = randomUUID();
    const correlationId = randomUUID();
    const message = 'BLOCKED_EXTERNAL: Microsoft Graph User.Invite.All application credentials are not configured; no B2B guest invitation was dispatched.';

    await tx.m365ExternalOperation.create({
      data: {
        id: operationId,
        firmId: actor.firmId,
        kind: 'INVITE_GUEST',
        state: 'BLOCKED_EXTERNAL',
        tenantId,
        target: req.email,
        objectId: null,
        role: 'ClientUser',
        scopeKind,
        clientId: req.clientId,
        engagementId: req.engagementId,
        managedGroupId: null,
        reason: req.reason,
        requestedByUserId: actor.userId,
        idempotencyKey: req.idempotencyKey,
        correlationId,
        reconciliation: message,
        boundUserId: null,
        roleGrantId: null,
        createdAt: now,
      },
    });

    await addEvent(tx, actor, 'DIRECTORY_INVITE_GUEST', now, {
      oldState: 'NONE',
      newState: 'BLOCKED_EXTERNAL',
      reason: req.reason,
      result: 'BLOCKED_EXTERNAL',
      targetTenantId: tenantId,
      roleScopeChange: `ClientUser:${scopeKind}`,
      providerCorrelationId: correlationId,
    });

    return {
      operationId,
      state: 'BLOCKED_EXTERNAL',
      message,
      boundUserId: null,
      roleGrantId: null,
      temporaryPassword: null,
      correlationId,
    };
  });
}

/**
 * Approve an allowlisted Microsoft managed group (`POST /api/ui/administration/groups/approve`).
 */
export async function approveManagedGroup(actor: StaffSessionActor, body: unknown) {
  await requireAdmin(actor);
  const parsed = approveGroupSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide a valid groupObjectId, purpose, reason, and review confirmation.');
  }
  const { groupObjectId, purpose, reason, displayName } = parsed.data;
  const tenantId = await resolveConfiguredTenant(actor.firmId);

  return db.$transaction(async (tx) => {
    const existing = await tx.m365ManagedGroup.findUnique({
      where: { firmId_groupObjectId: { firmId: actor.firmId, groupObjectId } },
      select: { id: true },
    });
    if (existing) {
      throw new UiError(409, 'group.already-approved', 'This Microsoft group object ID is already on the firm allowlist.');
    }
    const now = new Date();
    const id = randomUUID();
    const resolvedName = displayName ?? `Managed Group ${groupObjectId.slice(0, 8)}`;

    await tx.m365ManagedGroup.create({
      data: {
        id,
        firmId: actor.firmId,
        tenantId,
        groupObjectId,
        displayName: resolvedName,
        purpose,
        reason,
        approvedByUserId: actor.userId,
        approvedAt: now,
      },
    });

    await addEvent(tx, actor, 'MANAGED_GROUP_APPROVED', now, {
      oldState: 'NOT_ALLOWLISTED',
      newState: 'ALLOWLISTED',
      reason,
      result: 'APPROVED',
      targetTenantId: tenantId,
      targetObjectId: groupObjectId,
    });

    return {
      id,
      tenantId,
      groupObjectId,
      displayName: resolvedName,
      purpose,
      approvedAt: now.toISOString(),
    };
  });
}

/**
 * Retire an allowlisted managed group (`POST /api/ui/administration/groups/:id/retire`).
 * Append-only: preserves Microsoft memberships and stops future AuditSphere management.
 */
export async function retireManagedGroup(actor: StaffSessionActor, groupIdRaw: string, body: unknown) {
  await requireAdmin(actor);
  const parsedId = guid.safeParse(groupIdRaw);
  const parsedBody = retireGroupSchema.safeParse(body);
  if (!parsedId.success || !parsedBody.success) {
    throw new UiError(400, 'request.invalid', 'Provide a valid managed group ID, retirement reason, and review confirmation.');
  }
  const managedGroupId = parsedId.data;
  const { reason } = parsedBody.data;

  return db.$transaction(async (tx) => {
    const group = await tx.m365ManagedGroup.findFirst({
      where: { firmId: actor.firmId, id: managedGroupId },
      include: { retirement: true },
    });
    if (!group) throw new UiError(404, 'group.not-found', 'Managed group not found in this firm.');
    if (group.retirement) {
      throw new UiError(409, 'group.already-retired', 'This managed group allowlist entry is already retired.');
    }
    const now = new Date();
    const id = randomUUID();
    await tx.m365ManagedGroupRetirement.create({
      data: {
        id,
        firmId: actor.firmId,
        managedGroupId: group.id,
        reason,
        retiredByUserId: actor.userId,
        retiredAt: now,
      },
    });

    await addEvent(tx, actor, 'MANAGED_GROUP_RETIRED', now, {
      oldState: 'ALLOWLISTED',
      newState: 'RETIRED',
      reason,
      result: 'RETIRED',
      targetTenantId: group.tenantId,
      targetObjectId: group.groupObjectId,
    });

    return { id, managedGroupId: group.id, retiredAt: now.toISOString() };
  });
}

/**
 * Read observed members of an active managed group (`POST /api/ui/administration/groups/:id/members`).
 * Matches `groupMembers` in `apps/ui/src/app/features/admin/operations-contracts.ts`.
 */
export async function listManagedGroupMembers(actor: StaffSessionActor, groupIdRaw: string, body: unknown) {
  await requireAdmin(actor);
  const parsedId = guid.safeParse(groupIdRaw);
  const parsedBody = groupMembersSchema.safeParse(body ?? {});
  if (!parsedId.success || !parsedBody.success) {
    throw new UiError(400, 'request.invalid', 'Provide a valid managed group ID and pagination cursor.');
  }
  const group = await db.m365ManagedGroup.findFirst({
    where: { firmId: actor.firmId, id: parsedId.data, tenantId: await resolveConfiguredTenant(actor.firmId) },
    include: { retirement: true },
  });
  if (!group) throw new UiError(404, 'group.not-found', 'Managed group not found in this firm.');
  if (group.retirement) throw new UiError(409, 'group.retired', 'Retired managed groups cannot be administered.');

  throw membershipUnavailable();
}

function membershipUnavailable() {
  return new UiError(409, 'external.unconfigured',
    'BLOCKED_EXTERNAL: Microsoft group membership could not be verified. Check membership in Microsoft Entra.');
}

async function groupIdentity(client: Prisma.TransactionClient, firmId: string, tenantId: string, userId: string) {
  const binding = await client.firmIdentityBinding.findFirst({
    where: { firmId, tenantId, userId },
    orderBy: [{ boundAt: 'desc' }, { id: 'desc' }],
    select: { objectId: true, email: true },
  });
  if (binding) return binding;
  const user = await client.user.findFirst({
    where: { id: userId, tenantId, entraObjectId: { not: null }, grants: { some: { firmId } } },
    select: { entraObjectId: true, email: true },
  });
  if (!user?.entraObjectId) {
    throw new UiError(409, 'user.unbound', 'The selected user must have a Microsoft identity in this firm and group tenant.');
  }
  return { objectId: user.entraObjectId, email: user.email };
}

/**
 * Preview a managed group membership change (`POST /api/ui/administration/groups/:id/preview`).
 * Matches `groupMembershipPreview` in `apps/ui/src/app/features/admin/operations-contracts.ts`.
 */
export async function previewManagedGroupChange(actor: StaffSessionActor, groupIdRaw: string, body: unknown) {
  await requireAdmin(actor);
  const parsedId = guid.safeParse(groupIdRaw);
  const parsedBody = groupPreviewSchema.safeParse(body);
  if (!parsedId.success || !parsedBody.success) {
    throw new UiError(400, 'request.invalid', 'Provide a valid managed group ID and bound userId.');
  }
  const group = await db.m365ManagedGroup.findFirst({
    where: { firmId: actor.firmId, id: parsedId.data, tenantId: await resolveConfiguredTenant(actor.firmId) },
    include: { retirement: true },
  });
  if (!group) throw new UiError(404, 'group.not-found', 'Managed group not found in this firm.');
  if (group.retirement) throw new UiError(409, 'group.retired', 'Retired managed groups cannot be administered.');

  await groupIdentity(db, actor.firmId, group.tenantId, parsedBody.data.userId);
  throw membershipUnavailable();
}

/**
 * Apply a reviewed managed group membership change (`POST /api/ui/administration/groups/change`).
 * Matches `groupChangeResult` in `apps/ui/src/app/features/admin/operations-contracts.ts`.
 */
export async function changeManagedGroupMembership(actor: StaffSessionActor, body: unknown) {
  await requireAdmin(actor);
  const parsed = groupChangeSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide a complete reviewed group membership change request.');
  }
  const req = parsed.data.request;
  const tenantId = await resolveConfiguredTenant(actor.firmId);

  return db.$transaction(async (tx) => {
    const group = await tx.m365ManagedGroup.findFirst({
      where: { firmId: actor.firmId, tenantId, id: req.managedGroupId },
      include: { retirement: true },
    });
    if (!group) throw new UiError(404, 'group.not-found', 'Managed group not found in this firm.');
    if (group.retirement) throw new UiError(409, 'group.retired', 'Retired managed groups cannot be administered.');

    const { objectId: userObjectId, email: targetEmail } = await groupIdentity(tx, actor.firmId, group.tenantId, req.userId);
    const expectation = req.expectedExistingMembership ? 'MEMBER' : 'NOT_MEMBER';
    const oldState = 'UNVERIFIED_EXPECTED_' + expectation;
    const kind = req.add ? 'ADD_GROUP_MEMBER' : 'REMOVE_GROUP_MEMBER';
    const replay = await tx.m365ExternalOperation.findUnique({
      where: { firmId_idempotencyKey: { firmId: actor.firmId, idempotencyKey: req.idempotencyKey } },
    });
    if (replay) {
      // The restricted API can read the immutable receipt but cannot inspect raw audit history.
      let matches = replay.reconciliation?.endsWith('[' + oldState + ']') ?? false;
      if (!matches && replay.correlationId && !replay.reconciliation?.includes('[UNVERIFIED_EXPECTED_')) {
        const [access] = await tx.$queryRaw<{ allowed: boolean }[]>`
          SELECT has_table_privilege(current_user, '"M365AdministrationEvent"', 'SELECT') AS allowed`;
        if (access?.allowed) {
          const events = await tx.m365AdministrationEvent.findMany({
            where: { firmId: actor.firmId, actorUserId: actor.userId, operation: kind, providerCorrelationId: replay.correlationId,
              targetTenantId: group.tenantId, targetObjectId: userObjectId, newState: 'BLOCKED_EXTERNAL' },
            select: { oldState: true }, take: 2,
          });
          matches = events.length === 1 && [oldState, expectation].includes(events[0].oldState);
        }
      }
      if (replay.kind !== kind || replay.managedGroupId !== group.id || replay.objectId !== userObjectId.toLowerCase() ||
          replay.tenantId !== group.tenantId || replay.boundUserId !== req.userId || replay.requestedByUserId !== actor.userId ||
          replay.reason !== req.reason || !matches) {
        throw new UiError(409, 'idempotency.conflict', 'This idempotency key was already used for a different group membership change.');
      }
      return {
        operationId: replay.id,
        state: replay.state,
        existingMembership: req.expectedExistingMembership,
        message: replay.reconciliation ?? 'Recorded group membership change intent.',
        correlationId: replay.correlationId,
      };
    }

    const now = new Date();
    const operationId = randomUUID();
    const correlationId = randomUUID();
    const message = 'BLOCKED_EXTERNAL: Microsoft group membership was neither verified nor modified. The recorded expectation came from the request. [' + oldState + ']';

    await tx.m365ExternalOperation.create({
      data: {
        id: operationId,
        firmId: actor.firmId,
        kind,
        state: 'BLOCKED_EXTERNAL',
        tenantId: group.tenantId,
        target: targetEmail,
        objectId: userObjectId.toLowerCase(),
        role: null,
        scopeKind: null,
        clientId: null,
        engagementId: null,
        managedGroupId: group.id,
        reason: req.reason,
        requestedByUserId: actor.userId,
        idempotencyKey: req.idempotencyKey,
        correlationId,
        reconciliation: message,
        boundUserId: req.userId,
        roleGrantId: null,
        createdAt: now,
      },
    });

    await addEvent(tx, actor, kind, now, {
      oldState,
      newState: 'BLOCKED_EXTERNAL',
      reason: req.reason,
      result: 'BLOCKED_EXTERNAL',
      targetTenantId: group.tenantId,
      targetObjectId: userObjectId.toLowerCase(),
      providerCorrelationId: correlationId,
    });

    return {
      operationId,
      state: 'BLOCKED_EXTERNAL',
      existingMembership: req.expectedExistingMembership,
      message,
      correlationId,
    };
  });
}

export const directoryAdminDigest = sha256;

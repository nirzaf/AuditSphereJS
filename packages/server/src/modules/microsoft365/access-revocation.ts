import type { Prisma } from '../../generated/prisma/client.js';
import { z } from 'zod';
import { recordSecurityEvent } from '../../platform/audit.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { currentAdministrator } from './tenant-administration.js';

export const revocation = z.object({
  grantId: z.guid().toLowerCase(), reviewed: z.literal(true), groupGrant: z.literal(false),
  reason: z.string().trim().min(5).max(1000),
}).strict();

export async function revokeAccess(actor: StaffSessionActor, body: unknown) {
  const parsed = revocation.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'review.required', 'Review one local grant and record a reason.');
  const { firmId, userId } = actor;
  const { grantId, reason } = parsed.data;
  const deny = () => new UiError(403, 'scope.denied');
  const target = await db.roleGrant.findFirst({ where: { firmId, id: grantId }, select: { userId: true } });
  if (!target) throw deny();
  return withGrantLock(actor, target.userId, async tx => {
    const grant = await tx.roleGrant.findFirst({ where: { firmId, id: grantId } });
    if (!grant) throw deny();
    // The current independent administrator must remain in place after the write.
    if (grant.userId === userId) throw new UiError(400, 'roles.self-admin-change', 'Another administrator must revoke your access.');
    if (grant.engagementId) throw new UiError(400, 'roles.team-review', 'Use engagement team review for this assignment.');
    if (grant.revokedAt) return true;
    const now = new Date();
    const sessionFirm = () => tx.roleGrant.findFirst({ where: { userId: grant.userId, firmId: { not: null }, revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, orderBy: [{ grantedAt: 'asc' }, { id: 'asc' }], select: { firmId: true } });
    const previous = await sessionFirm();
    const result = await tx.roleGrant.updateMany({ where: { id: grantId, firmId, revokedAt: null }, data: { revokedAt: now, revokedBy: userId } });
    if (result.count !== 1) throw new UiError(409, 'revision.stale');
    // Session resolution chooses the earliest active firm grant. Do not let an existing
    // session silently move to a different firm when the selected grant disappears.
    if (previous?.firmId === firmId && (await sessionFirm())?.firmId !== firmId)
      await tx.staffSession.updateMany({ where: { userId: grant.userId, revokedAt: null,
      expiresAt: { gt: now } }, data: { revokedAt: now } });
    await recordSecurityEvent(tx, { actorId: userId, action: 'ACCESS_GRANT_REVOKED',
      detail: { firmId, grantId, targetUserId: grant.userId, clientId: grant.clientId, capability: grant.capability, reason } });
    return true;
  });
}

const leaving = z.strictObject({ userId: z.guid().toLowerCase(), reviewed: z.literal(true), reason: z.string().trim().min(5).max(1000) });

/** Ends every right of one person at once, also those from engagement teams, for the day somebody leaves (docs/parity D-P87). */
export function endAccess(actor: StaffSessionActor, body: unknown) {
  const parsed = leaving.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'review.required', 'Review the person and record a reason.');
  const { userId, reason } = parsed.data, { firmId } = actor;
  if (userId === actor.userId) throw new UiError(400, 'roles.self-admin-change', 'Another administrator must end your access.');
  return withGrantLock(actor, userId, async tx => {
    const now = new Date();
    const grants = await tx.roleGrant.findMany({ where: { firmId, userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true, clientId: true, capability: true } });
    if (!grants.length && !await tx.roleGrant.findFirst({ where: { firmId, userId }, select: { id: true } })) throw new UiError(403, 'scope.denied');
    await tx.roleGrant.updateMany({ where: { firmId, id: { in: grants.map(grant => grant.id) }, revokedAt: null }, data: { revokedAt: now, revokedBy: actor.userId } });
    await tx.staffSession.updateMany({ where: { userId, revokedAt: null, expiresAt: { gt: now } }, data: { revokedAt: now } });
    for (const grant of grants) await recordSecurityEvent(tx, { actorId: actor.userId, action: 'ACCESS_GRANT_REVOKED',
      detail: { firmId, grantId: grant.id, targetUserId: userId, clientId: grant.clientId, capability: grant.capability, reason } });
    return { ended: grants.length };
  });
}

export async function withGrantLock<T>(actor: StaffSessionActor, targetId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  const { firmId, userId, sessionId } = actor;
  const deny = () => new UiError(403, 'scope.denied');
  if (!await currentAdministrator(actor)) throw deny();
  return db.$transaction(async tx => {
    // Serialize administrator changes, including mutually concurrent revocations.
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "User" u WHERE id IN (${userId}::uuid, ${targetId}::uuid)
      AND (EXISTS (SELECT 1 FROM "RoleGrant" g WHERE g."userId" = u.id AND g."firmId" = ${firmId}::uuid)
        OR EXISTS (SELECT 1 FROM "FirmIdentityBinding" b WHERE b."userId" = u.id AND b."firmId" = ${firmId}::uuid))
      ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "firmId" = ${firmId}::uuid
      AND ("userId" = ${userId}::uuid OR "userId" = ${targetId}::uuid) ORDER BY id FOR UPDATE`;
    const session = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "StaffSession" WHERE id = ${sessionId}::uuid
      AND "userId" = ${userId}::uuid AND "revokedAt" IS NULL AND "expiresAt" > clock_timestamp() FOR UPDATE`;
    const latest = await tx.identitySessionRevocation.findFirst({ where: { userId }, orderBy: { revokedBefore: 'desc' } });
    if (!session.length || String(latest?.revokedBefore.getTime() ?? 0) !== actor.generation)
      throw new UiError(401, 'session.unavailable');
    if (!await currentAdministrator(actor, tx)) throw deny();
    return work(tx);
  });
}

import type { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

// A staff cookie may have been revoked while a preview was parsed or a row lock was pending.
export async function requireIntakeSession(tx: Prisma.TransactionClient, actor: StaffSessionActor) {
  const session = await tx.staffSession.findFirst({
    where: { userId: actor.userId, id: actor.sessionId, revokedAt: null, expiresAt: { gt: new Date() } }, select: { createdAt: true },
  });
  const last = await tx.identitySessionRevocation.findFirst({ where: { userId: actor.userId }, orderBy: { revokedBefore: 'desc' } });
  if (!session || (last && session.createdAt < last.revokedBefore) || String(last?.revokedBefore.getTime() ?? 0) !== actor.generation)
    throw new UiError(401, 'session.unavailable');
}

export async function lockIntakeSession(tx: Prisma.TransactionClient, actor: StaffSessionActor) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "StaffSession" WHERE id = ${actor.sessionId}::uuid AND "userId" = ${actor.userId}::uuid FOR SHARE`;
  await requireIntakeSession(tx, actor);
}

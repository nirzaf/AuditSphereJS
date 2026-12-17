import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

/** An unresolved thread on any revision blocks handover. A resolved label alone
 * cannot establish independent, authorized resolution. */
export async function unresolvedReviewNotes(tx: Prisma.TransactionClient, scope: Scope) {
  const notes = await tx.reviewNote.findMany({ where: scope, select: {
    id: true, status: true, raisedBy: true, resolvedBy: true, resolvedAt: true, resolution: true,
  } });
  const blocked: string[] = [];
  for (const note of notes) {
    if (note.status !== 'RESOLVED' || !note.resolvedBy || note.resolvedBy === note.raisedBy ||
        !note.resolvedAt || !note.resolution?.trim()) {
      blocked.push(note.id);
      continue;
    }
    const { firmId, clientId, engagementId } = scope;
    const grant = await tx.roleGrant.findFirst({ where: { firmId, userId: note.resolvedBy,
      capability: 'REVIEW_RESOLVE', grantedAt: { lte: note.resolvedAt },
      OR: [{ clientId: null, engagementId: null }, { clientId, engagementId: null }, { clientId, engagementId }],
      AND: [{ OR: [{ revokedAt: null }, { revokedAt: { gte: note.resolvedAt } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: note.resolvedAt } }] }] },
      select: { id: true } });
    if (!grant) blocked.push(note.id);
  }
  return blocked;
}

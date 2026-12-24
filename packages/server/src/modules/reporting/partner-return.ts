import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

/**
 * CTRL-01 / M2-07: once the Partner returns an engagement to fieldwork, or withdraws its authorized report, an opinion recorded before that return is
 * history. The Partner records and signs the opinion again on the reworked file.
 */
export async function opinionsSinceReturn(client: Pick<Prisma.TransactionClient, 'engagementTransition'>, scope: Scope) {
  const returned = await client.engagementTransition.findFirst({
    where: { engagementId: scope.engagementId, command: 'RETURN_FOR_REWORK', fromState: { in: ['PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'] } },
    orderBy: { version: 'desc' }, select: { createdAt: true },
  });
  return returned ? { recordedAt: { gt: returned.createdAt } } : {};
}

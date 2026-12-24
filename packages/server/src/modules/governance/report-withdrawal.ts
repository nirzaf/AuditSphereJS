import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { archiveContentState } from './compliance-archive-deadline.js';

/**
 * M2-07, docs/parity D-P79: an authorized report can be withdrawn only while it is still in the firm's hands. Once its
 * bundle is issued the client has it, and once the time to complete the file is over the file cannot change.
 */
export async function reportWithdrawable(client: Prisma.TransactionClient, scope: Scope, at?: Date) {
  const { firmId, clientId, engagementId } = scope;
  return !await client.auditDeliverableRelease.findFirst({ where: { firmId, clientId, engagementId }, select: { id: true } }) &&
    await archiveContentState(client, { firmId, clientId, engagementId }, at) !== 'OVERDUE';
}

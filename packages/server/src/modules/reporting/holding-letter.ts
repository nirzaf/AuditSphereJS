import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';

/** Stored notices cover a set of cases. Query order is not part of that set. */
export function coversOutstandingCases(recorded: unknown, current: readonly string[]): boolean {
  if (!Array.isArray(recorded) || recorded.length !== current.length) return false;
  const ids = new Set(recorded);
  return ids.size === current.length && current.every(id => ids.has(id));
}

export function latestHoldingNotice(tx: Prisma.TransactionClient, scope: Scope) {
  return tx.auditHoldingLetter.findFirst({
    where: scope, orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    select: { deliverableId: true, issuedAt: true, outstandingCount: true, confirmationCaseIds: true, contentSha256: true },
  });
}

// Keep the original key and array order for notices written before review copies.
export function holdingNoticeDigest(engagementId: string, outstandingConfirmationIds: readonly string[]) {
  return createHash('sha256').update(JSON.stringify({
    engagementId, outstandingConfirmationIds, outstandingCount: outstandingConfirmationIds.length,
  })).digest('hex');
}

export function verifiedHoldingNotice(engagementId: string,
  notice: { outstandingCount: number; confirmationCaseIds: unknown; contentSha256: string },
  snapshot: { confirmationListTruncated: boolean; outstandingConfirmationIds: readonly string[] }) {
  const ids = notice.confirmationCaseIds;
  return !snapshot.confirmationListTruncated && Array.isArray(ids) && ids.length > 0 &&
    notice.outstandingCount === ids.length && coversOutstandingCases(ids, snapshot.outstandingConfirmationIds) &&
    holdingNoticeDigest(engagementId, ids) === notice.contentSha256;
}

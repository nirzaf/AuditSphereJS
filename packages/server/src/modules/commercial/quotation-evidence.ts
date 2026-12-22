import type { Prisma } from '../../generated/prisma/client.js';
import type { db } from '../../platform/db.js';

type Client = Prisma.TransactionClient | typeof db;

/** The accepted 50/50 split applies at agreement creation, activation and planning. */
export const DEFAULT_ADVANCE_PERCENT = 50;

/** Quotation states (source QuotationStates). */
export const QUOTATION_DRAFT = 'DRAFT';
export const QUOTATION_PENDING = 'PENDING_APPROVAL';
export const QUOTATION_APPROVED = 'APPROVED';
export const QUOTATION_SUPERSEDED = 'SUPERSEDED';

/** One approval the matrix required when the version was calculated (source RequiredApproval, stored as JSON). */
export type StoredRequirement = { ruleKey: string; role: string; reason: string };

/** Source ReadRequired: the requirements stored on the version. Anything malformed fails closed as unreadable. */
export function storedRequirements(value: Prisma.JsonValue): StoredRequirement[] {
  if (!Array.isArray(value)) throw new Error('Stored quotation approvals are unreadable.');
  return value.map(item => {
    const row = item as Record<string, unknown> | null;
    if (!row || typeof row.ruleKey !== 'string' || typeof row.role !== 'string' || typeof row.reason !== 'string')
      throw new Error('Stored quotation approvals are unreadable.');
    return { ruleKey: row.ruleKey, role: row.role, reason: row.reason };
  });
}

/** Source RequiredApprovalsStandAsync: every required rule key has an approval that no revocation has withdrawn. */
export async function requiredApprovalsStand(client: Client, firmId: string, versionId: string, required: readonly StoredRequirement[]): Promise<boolean> {
  if (required.length === 0) return true;
  const standing = await client.quotationApproval.findMany({
    where: { firmId, quotationVersionId: versionId, revocation: null }, select: { ruleKey: true },
  });
  const keys = new Set(standing.map(row => row.ruleKey));
  return required.every(rule => keys.has(rule.ruleKey));
}

/** The proposal's newest quotation revision (source orders by revision, then id). */
export function latestQuotation(client: Client, firmId: string, proposalId: string) {
  return client.quotationVersion.findFirst({
    where: { firmId, proposalId }, orderBy: [{ revision: 'desc' }, { id: 'desc' }],
    select: { id: true, revision: true, status: true, fee: true, validUntil: true, requiredApprovals: true, currency: true },
  });
}

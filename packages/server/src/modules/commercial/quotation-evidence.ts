import { Prisma } from '../../generated/prisma/client.js';
import type { db } from '../../platform/db.js';

type Client = Prisma.TransactionClient | typeof db;

/** The accepted 50/50 split applies at agreement creation, activation and planning. */
export const DEFAULT_ADVANCE_PERCENT = 50;

type OfferPrice = { fee: Prisma.Decimal; currency: string };

export function matchesOfferPrice(quotation: OfferPrice, proposal: OfferPrice): boolean {
  return quotation.fee.equals(proposal.fee) && quotation.currency.toUpperCase() === proposal.currency.toUpperCase();
}

const CURRENCY_SCALE = 2;
/** Source MoneyPolicy.Normalize(fee * 50 / 100, CurrencyScale): banker's rounding to the currency scale. */
export const advanceAmount = (fee: Prisma.Decimal) =>
  fee.mul(DEFAULT_ADVANCE_PERCENT).div(100).toDecimalPlaces(CURRENCY_SCALE, Prisma.Decimal.ROUND_HALF_EVEN);

export type FeeSplit = { agreedFee: Prisma.Decimal; advancePercent: Prisma.Decimal;
  milestones: readonly { kind: string; amount: Prisma.Decimal }[] };

export function matchesFeeSplit({ agreedFee, advancePercent, milestones }: FeeSplit) {
  if (!advancePercent.equals(DEFAULT_ADVANCE_PERCENT) || milestones.length !== 2) return false;
  const advance = advanceAmount(agreedFee);
  const balance = agreedFee.minus(advance);
  return advance.gt(0) && balance.gt(0) &&
    milestones.some(row => row.kind === 'ADVANCE' && row.amount.equals(advance)) &&
    milestones.some(row => row.kind === 'BALANCE' && row.amount.equals(balance));
}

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

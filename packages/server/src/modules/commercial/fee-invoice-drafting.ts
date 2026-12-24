import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { feeInvoiceAutomationPolicy } from '../../platform/fee-invoice-automation-config.js';
import type { FeeInvoiceAutomationPolicy } from '../../platform/fee-invoice-automation-config.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { BillingRefusal, financeAuthority, isUniqueViolation } from '../practice/public.js';
import { balanceMayBeInvoiced } from './balance-trigger.js';
import { hasAcceptedTermsForFeeAgreement } from './engagement-letter-terms-ui.js';
import { draftFeeMilestoneInvoice, isCurrentlyPaid } from './fee-agreements-ui.js';

/**
 * Automatic fee invoice drafts (source AutomaticFeeInvoiceHandler and AutomaticFeeInvoiceDiscovery, docs/parity D-P16
 * and D-P22). Off by default. When the policy is switched on, discovery queues one durable operation per undrafted
 * milestone whose agreement has accepted Engagement Letter terms (and, for the balance, a linked engagement, a currently
 * paid advance and an issued financial-package release), keyed by the milestone and the standing authority. The runner
 * then drafts the milestone's invoice exactly as Finance would, under the captured firm-wide finance manager, in one
 * transaction with the operation's completion. Drafts only: review, posting and mail stay with people.
 *
 * The source's standing authority is a FinanceManager approved by an Administrator; the operational ADMIN role holds no
 * business authority here (D-P10), so the approval is a firm-wide Partner's (D-P22). Both are rechecked when queuing and
 * again before drafting; a lost authority, a changed policy or a stale prerequisite blocks the operation with a reason.
 */
export const FEE_INVOICE_DRAFT_STATES = ['QUEUED', 'COMPLETED', 'AUTHORIZATION_BLOCKED', 'BLOCKED', 'DEAD_LETTER'] as const;
const DISCOVERY_BATCH = 25;
const MAXIMUM_ATTEMPTS = 5;

type EnabledPolicy = Extract<FeeInvoiceAutomationPolicy, { enabled: true }>;
type Client = Prisma.TransactionClient | typeof db;

/** A refusal that ends an operation: authorization blocks are kept apart from other blockers, as in the source. */
class DraftBlocked extends Error {
  constructor(readonly code: string, readonly authorization: boolean) { super(code); }
}

const standingActor = (policy: EnabledPolicy): StaffSessionActor => ({
  sessionId: '', userId: policy.financeUserId, firmId: policy.firmId, generation: '', staff: true, displayName: null, email: '',
});

/** The captured finance manager and approving Partner still hold firm-wide authority. */
async function standingAuthority(policy: EnabledPolicy, client: Client = db): Promise<boolean> {
  return await financeAuthority({ userId: policy.financeUserId, firmId: policy.firmId }, 'MANAGER', null, client)
    && await firmPartnerAuthority({ userId: policy.approverUserId, firmId: policy.firmId }, true, new Date(), client);
}

/** Source FeeAgreementService.HasFinancialPackageReleaseAsync: the report is released and the letter sets no other day (R23-D01). */
async function hasFinancialPackageRelease(client: Client, agreement: { firmId: string; id: string; engagementId: string | null }): Promise<boolean> {
  const { released, letterClause } = await balanceMayBeInvoiced(client as Prisma.TransactionClient, agreement);
  return released && letterClause === null;
}

type Discovery = { after: { createdAt: Date; id: string } | null; upper: { createdAt: Date; id: string } | null };

/** A finite keyset scan cycle (source AutomaticFeeInvoiceDiscovery): wraps to revisit skipped milestones; restarts begin a new cycle. */
export function feeInvoiceDiscovery(): { enqueue(policy?: FeeInvoiceAutomationPolicy): Promise<number> } {
  const state: Discovery = { after: null, upper: null };
  let running: Promise<number> | undefined;
  return { enqueue: (policy = feeInvoiceAutomationPolicy()) => running ??= enqueueBatch(state, policy).finally(() => { running = undefined; }) };
}

async function enqueueBatch(state: Discovery, policy: FeeInvoiceAutomationPolicy): Promise<number> {
  if (!policy.enabled || !(await standingAuthority(policy))) return 0;
  const candidates = async (where: Prisma.Sql, order: Prisma.Sql, take: number) => db.$queryRaw<{ id: string; createdAt: Date }[]>`
    SELECT m.id, m."createdAt" FROM "FeeMilestone" m
    WHERE m."firmId" = ${policy.firmId}::uuid AND m."invoiceId" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "FeeInvoiceDraftOperation" o WHERE o."firmId" = m."firmId" AND o."milestoneId" = m.id
        AND o.status NOT IN ('AUTHORIZATION_BLOCKED', 'BLOCKED', 'DEAD_LETTER'))
      AND ${where}
    ORDER BY ${order} LIMIT ${take}`;
  if (state.upper === null) {
    const newest = await candidates(Prisma.sql`TRUE`, Prisma.sql`m."createdAt" DESC, m.id DESC`, 1);
    if (newest.length === 0) return 0;
    state.upper = { createdAt: newest[0]!.createdAt, id: newest[0]!.id };
  }
  const boundary = state.upper;
  const cursor = state.after;
  const window = Prisma.sql`(m."createdAt" < ${boundary.createdAt} OR (m."createdAt" = ${boundary.createdAt} AND m.id <= ${boundary.id}::uuid))
    AND ${cursor ? Prisma.sql`(m."createdAt" > ${cursor.createdAt} OR (m."createdAt" = ${cursor.createdAt} AND m.id > ${cursor.id}::uuid))` : Prisma.sql`TRUE`}`;
  const batch = await candidates(window, Prisma.sql`m."createdAt" ASC, m.id ASC`, DISCOVERY_BATCH);
  if (batch.length === 0) { state.after = null; state.upper = null; return 0; }
  let queued = 0;
  for (const { id } of batch) {
    const milestone = await db.feeMilestone.findFirst({ where: { firmId: policy.firmId, id } });
    if (!milestone || milestone.invoiceId !== null) continue;
    const agreement = await db.engagementFeeAgreement.findFirst({ where: { firmId: policy.firmId, id: milestone.agreementId }, include: { milestones: true } });
    if (!agreement || !(await hasAcceptedTermsForFeeAgreement(db, agreement))) continue;
    if (milestone.kind === 'BALANCE') {
      const advance = agreement.milestones.find(m => m.kind === 'ADVANCE');
      if (agreement.engagementId === null || !advance || !(await isCurrentlyPaid(db, agreement, advance)) || !(await hasFinancialPackageRelease(db, agreement))) continue;
    }
    const now = new Date();
    try {
      await db.feeInvoiceDraftOperation.create({ data: {
        id: randomUUID(), firmId: policy.firmId, clientId: agreement.practiceClientId, engagementId: agreement.engagementId, agreementId: agreement.id,
        milestoneId: milestone.id, kind: milestone.kind, financeUserId: policy.financeUserId, approverUserId: policy.approverUserId,
        idempotencyKey: `auto-fee:${milestone.id}:${policy.financeUserId}:${policy.approverUserId}`, createdAt: now, updatedAt: now,
      }, select: { id: true } });
      queued++;
    } catch (error) {
      // The operation identity owns deduplication: this milestone and standing authority already have an operation.
      if (!isUniqueViolation(error)) throw error;
    }
  }
  const last = batch[batch.length - 1]!;
  if (batch.length < DISCOVERY_BATCH || last.id === boundary.id) { state.after = null; state.upper = null; }
  else state.after = { createdAt: last.createdAt, id: last.id };
  return queued;
}

async function lockQueued(tx: Prisma.TransactionClient, firmId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "FeeInvoiceDraftOperation" WHERE id = ${id}::uuid AND "firmId" = ${firmId}::uuid AND status = 'QUEUED' FOR UPDATE`;
  return rows.length === 1 ? tx.feeInvoiceDraftOperation.findFirst({ where: { firmId, id } }) : null;
}

/** Source LockTargetAsync and PublishAsync for one operation, inside the transaction that completes it. */
async function draftOne(policy: EnabledPolicy, operationId: string): Promise<'completed' | 'skipped'> {
  return db.$transaction(async tx => {
    const firm = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Firm" WHERE id = ${policy.firmId}::uuid FOR UPDATE`;
    if (firm.length !== 1) throw new DraftBlocked('fee-invoice-firm-unavailable', false);
    const operation = await lockQueued(tx, policy.firmId, operationId);
    if (!operation) return 'skipped';
    if (operation.financeUserId !== policy.financeUserId || operation.approverUserId !== policy.approverUserId || !(await standingAuthority(policy, tx)))
      throw new DraftBlocked('fee-invoice-standing-authority-revoked', true);
    const milestone = (await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "FeeMilestone" WHERE id = ${operation.milestoneId}::uuid AND "firmId" = ${policy.firmId}::uuid FOR UPDATE`).length === 1
      ? await tx.feeMilestone.findFirst({ where: { firmId: policy.firmId, id: operation.milestoneId } }) : null;
    const agreement = await tx.engagementFeeAgreement.findFirst({
      where: { firmId: policy.firmId, id: operation.agreementId, practiceClientId: operation.clientId, engagementId: operation.engagementId },
      include: { milestones: true },
    });
    if (!milestone || !agreement || milestone.agreementId !== agreement.id || milestone.kind !== operation.kind)
      throw new DraftBlocked('fee-invoice-scope-mismatch', true);
    if (!(await hasAcceptedTermsForFeeAgreement(tx, agreement))) throw new DraftBlocked('fee-invoice-letter-approval-stale', false);
    if (operation.kind === 'BALANCE' && !(await hasFinancialPackageRelease(tx, agreement))) throw new DraftBlocked('fee-invoice-final-package-not-released', false);
    let invoiceId: string;
    try {
      invoiceId = await draftFeeMilestoneInvoice(tx, standingActor(policy), agreement.id, operation.kind === 'BALANCE' ? 'BALANCE' : 'ADVANCE');
    } catch (error) {
      const code = error instanceof BillingRefusal ? error.code
        : error instanceof HttpException ? (error.getResponse() as { code?: string }).code : undefined;
      if (code === undefined) throw error;
      throw new DraftBlocked('fee-invoice-draft-gate-blocked', code === 'scope.denied');
    }
    const now = new Date();
    await tx.feeInvoiceDraftOperation.update({
      where: { id: operation.id }, data: { status: 'COMPLETED', invoiceId, attemptCount: operation.attemptCount + 1, completedAt: now, updatedAt: now }, select: { id: true },
    });
    return 'completed';
  });
}

/** Records the outcome of a failed attempt in its own transaction, once the attempt's own work has rolled back. */
async function recordFailure(firmId: string, operationId: string, error: unknown): Promise<'blocked' | 'retry'> {
  return db.$transaction(async tx => {
    const operation = await lockQueued(tx, firmId, operationId);
    if (!operation) return 'retry';
    const attemptCount = operation.attemptCount + 1;
    const now = new Date();
    if (error instanceof DraftBlocked || attemptCount >= MAXIMUM_ATTEMPTS) {
      const status = error instanceof DraftBlocked ? (error.authorization ? 'AUTHORIZATION_BLOCKED' : 'BLOCKED') : 'DEAD_LETTER';
      const blockedCode = error instanceof DraftBlocked ? error.code : 'fee-invoice-attempts-exhausted';
      await tx.feeInvoiceDraftOperation.update({ where: { id: operation.id }, data: { status, blockedCode, attemptCount, completedAt: now, updatedAt: now }, select: { id: true } });
      return 'blocked';
    }
    await tx.feeInvoiceDraftOperation.update({ where: { id: operation.id }, data: { attemptCount, updatedAt: now }, select: { id: true } });
    return 'retry';
  });
}

/** Drafts the oldest queued operations of the policy's firm, one transaction each. */
export async function runFeeInvoiceDrafts(policy: FeeInvoiceAutomationPolicy = feeInvoiceAutomationPolicy(), limit = 10):
  Promise<{ completed: number; blocked: number; retried: number }> {
  const result = { completed: 0, blocked: 0, retried: 0 };
  if (!policy.enabled) return result;
  const queued = await db.feeInvoiceDraftOperation.findMany({
    where: { firmId: policy.firmId, status: 'QUEUED' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: limit, select: { id: true },
  });
  for (const { id } of queued) {
    try {
      if ((await draftOne(policy, id)) === 'completed') result.completed++;
    } catch (error) {
      if ((await recordFailure(policy.firmId, id, error)) === 'blocked') result.blocked++;
      else result.retried++;
    }
  }
  return result;
}

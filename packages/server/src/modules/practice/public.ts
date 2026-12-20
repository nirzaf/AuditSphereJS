import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';

type PracticeReadClient = typeof db | Prisma.TransactionClient;

export type AdvanceInvoiceEvidence = {
  invoiceId: string;
  proposalId: string;
  proposalRevision: number;
  contractFee: string;
  currency: string;
  settled: boolean;
  amount: string;
  paidToDate: string;
  receiptId: string | null;
};

/** Practice-owned advance invoice evidence for the Governance portal-activation gate. */
export async function advanceInvoiceEvidence(client: PracticeReadClient, engagementId: string): Promise<AdvanceInvoiceEvidence | null> {
  const invoices = await client.engagementInvoice.findMany({
    where: { engagementId, kind: 'ADVANCE_50', status: { not: 'VOID' } },
    orderBy: { number: 'asc' }, take: 2,
    select: { id: true, status: true, proposalId: true, proposalRevision: true, contractFee: true, currency: true, amount: true, payments: { select: { amount: true } }, receipt: { select: { id: true } } },
  });
  if (invoices.length !== 1) return null;
  const [invoice] = invoices;
  const fee = Decimal6.from(invoice.contractFee.toString());
  const expected = fee.multiplyRound2(Decimal6.from('0.5')).roundQar();
  if (!expected.isPositive() || expected.compare(Decimal6.from(invoice.amount.toString())) !== 0) return null;
  return {
    invoiceId: invoice.id,
    proposalId: invoice.proposalId,
    proposalRevision: invoice.proposalRevision,
    contractFee: fee.toFixed(2),
    currency: invoice.currency,
    settled: invoice.status === 'PAID',
    amount: Decimal6.from(invoice.amount.toString()).toFixed(2),
    paidToDate: Decimal6.sum(invoice.payments.map(payment => Decimal6.from(payment.amount.toString()))).toFixed(2),
    receiptId: invoice.receipt?.id ?? null,
  };
}

export type FinalInvoiceEvidence = { invoiceId: string; number: number; status: string };

/** Practice-owned final invoice evidence for the Reporting release gate. */
export async function finalInvoiceEvidence(client: PracticeReadClient, engagementId: string): Promise<FinalInvoiceEvidence | null> {
  const invoice = await client.engagementInvoice.findFirst({
    where: { engagementId, kind: 'FINAL_50', status: { not: 'VOID' } },
    orderBy: { number: 'asc' },
    select: { id: true, number: true, status: true },
  });
  return invoice ? { invoiceId: invoice.id, number: invoice.number, status: invoice.status } : null;
}

/** The STE charge-out baseline role for a name (source SteChargeOutRateBaseline.CanonicalRole), for quotation rate lookup. */
export { steCanonicalRole } from './rate-cards-ui.js';

// Billing (source BillingService): owners that bill through Practice draft and read invoices only through these.
export {
  BillingRefusal, billingAccountForClient, createInvoiceDraft, creditedOnInvoice, ensureBillingAccount, FEE_MILESTONE_SOURCE, financeAuthority,
  invoiceForSource, invoiceSummary, netAppliedToInvoice, normalizeMoney, exactMoney, isUniqueViolation, INVOICE_POSTED, INVOICE_SENT, INVOICE_DRAFT, INVOICE_REVIEW_REQUIRED, INVOICE_APPROVED,
} from './billing.js';
export type { BillingInvoiceSummary, FinanceRole, InvoiceLineRequest } from './billing.js';
export { allocateReceiptIn, receiptIntentHash, recordReceiptIn } from './billing-commands.js';
export {
  billingAccountById, billingDecimal, deriveRequestId, invoiceOnAccount, invoicePayments, invoiceSourceBindings, otherReceiptWithReference,
  receiptAllocations, receiptAppliedToInvoice, receiptById, receiptsByReference, recordReceiptOutcome, recorderCommandReceipts, RECORD_RECEIPT,
} from './fee-milestone-billing.js';
export type { InvoicePayment, InvoiceSourceBinding } from './fee-milestone-billing.js';
export { offboardingFinance } from './offboarding-finance.js';
export { portalMilestoneBilling } from './portal-billing.js';

/** Job grade supplements the caller's scoped permission. Assignment end dates are exclusive. */
export async function isAuditManagerAt(tx: PracticeReadClient, firmId: string, userId: string, instant: Date) {
  const day = new Date(instant.toISOString().slice(0, 10) + 'T00:00:00Z');
  const assignments = await tx.practiceStaffGradeAssignment.findMany({
    where: { firmId, userId, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }] },
    select: { grade: true }, take: 2,
  });
  return assignments.length === 1 && assignments[0]?.grade === 'AUDIT_MANAGER';
}

export { planningStaff } from './planning-staff.js';

/** Practice-owned milestone, authority and calendar reads used by commercial annual preparation (D-P49). */
export { engagementMilestones, milestoneRevision, type MilestonePlanView } from './statutory-milestones.js';
export { annualTaskPlanReferences, isCurrentAnnualTemplate, lockAnnualTemplateRoot, type AnnualTemplateReference } from './annual-task-plan-references.js';
export { READ_ROLES, WORK_ROLES, canReadEngagement, canWorkOnEngagement, holdsEngagementAuthority, type EngagementScope } from './engagement-authority.js';
export { MAX_DAY, dayOf, isoDay } from './resource-planning.js';
export { nativeEngagementProgress } from './engagement-progress-query.js';

export { engagementCommunicationTimeline, engagementActivity } from './engagement-communication-kernel.js';
export { issuedNativeRequests, nativeSharedPbcHint, nativeSharedPbcPortalWorkspace } from './native-shared-pbc.js';
export { nativePbcDelegatedSummaries } from './native-pbc-text-delegation.js';

/** Published, audience-qualified technical-library entries for staff search. */
export { searchLibrary } from './technical-library.js';

/** Only for a caller with client-wide read and work grants and complete engagement coverage.
 * Never treat a client-only task as covered by an engagement grant. */
export async function offboardingTasks(tx: Prisma.TransactionClient, firmId: string, clientId: string, engagementIds: string[]) {
  const tasks = await tx.workTask.findMany({
    where: { firmId, clientId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
    select: { id: true, engagementId: true, status: true }, orderBy: { id: 'asc' }, take: 10001,
  });
  const covered = new Set(engagementIds);
  return tasks.length > 10000 || tasks.some(task => task.engagementId !== null && !covered.has(task.engagementId)) ? null : tasks;
}

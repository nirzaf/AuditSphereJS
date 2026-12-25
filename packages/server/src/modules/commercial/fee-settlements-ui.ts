import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { isActive } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import {
  creditedOnInvoice, FEE_MILESTONE_SOURCE, financeAuthority, INVOICE_APPROVED, INVOICE_DRAFT, INVOICE_POSTED, INVOICE_REVIEW_REQUIRED,
  INVOICE_SENT, netAppliedToInvoice, normalizeMoney,
} from '../practice/public.js';
import { balanceMayBeInvoiced, balanceTriggerView } from './balance-trigger.js';
import { advancePreparation, balanceDraftBlocker, isCurrentlyPaid } from './fee-agreements-ui.js';
import type { AdvanceInvoicePreparation, Agreement, FeeAgreementWorkspace, FeeMilestoneItem, Milestone } from './fee-agreements-ui.js';

/**
 * Finance fee settlements (source FeeSettlementWorkspaceQuery): the finance-only reads behind `/app/finance/fee-agreements`.
 * They open existing fee agreements to a Finance Manager or Finance Reviewer of the agreement's client, or of the whole
 * firm (D-P17: a user whose role permits PRACTICE_MANAGE or PRACTICE_POST with a current grant naming the client, or no
 * client, and no engagement). Commercial proposal authority stays separate and is not needed here.
 *
 * The detail read checks the milestones against their exact FEE_MILESTONE source allocation, invoice line and invoice,
 * as the source does, and answers gate.blocked "Fee milestones require reconciliation." for anything inconsistent.
 * releaseRecorded says that the Engagement Partner released the signed report (R23-D01).
 */
export type FeeSettlementRow = { agreementId: string; clientId: string; clientName: string; fee: string; currency: string; createdAt: string };
export type FeeSettlementPage = { page: number; hasMore: boolean; rows: FeeSettlementRow[] };

type Client = Prisma.TransactionClient | typeof db;
type FinanceScope = { firmWide: true } | { firmWide: false; clientIds: string[] };

const PAGE_SIZE = 20;
const MAXIMUM_PAGE = 10_000;
const MAXIMUM_CLIENT_SCOPES = 1_000;
const FINANCE_CAPABILITIES = ['PRACTICE_MANAGE', 'PRACTICE_POST'] as const;
const UNAVAILABLE = 'Fee agreement unavailable.';
const RECONCILIATION = 'Fee milestones require reconciliation.';
const OPEN_INVOICE_STATES = new Set([INVOICE_DRAFT, INVOICE_REVIEW_REQUIRED, INVOICE_APPROVED, INVOICE_POSTED, INVOICE_SENT]);
const ORPHAN_ADVANCE_MESSAGE = 'A retained advance invoice awaits milestone reconciliation; prepare or recover the advance invoice to restore its exact '
  + 'source link. Its existing review and posting state is preserved.';

/** The source ReadAsync maps scope.denied to 403 and every other refusal here to 400. */
const refuse = (code: string, message: string) => new UiError(code === 'scope.denied' ? 403 : 400, code, message);
const unavailable = () => refuse('scope.denied', UNAVAILABLE);
const reconciliation = () => refuse('gate.blocked', RECONCILIATION);
const clientFinance = (actor: StaffSessionActor, clientId: string, client: Client = db) => financeAuthority(actor, 'BILLING', clientId, client);

/** Source ResolveFinanceScopeAsync: firm-wide finance authority, else every client a current finance grant names and authorizes. */
export async function financeScope(actor: StaffSessionActor, client: Client = db): Promise<FinanceScope> {
  if (await financeAuthority(actor, 'BILLING', null, client)) return { firmWide: true };
  const at = new Date();
  const grants = await client.roleGrant.findMany({
    where: {
      userId: actor.userId, firmId: actor.firmId, capability: { in: [...FINANCE_CAPABILITIES] }, grantedAt: { lte: at }, revokedAt: null, engagementId: null,
      clientId: { not: null }, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }],
    },
    select: { clientId: true, revokedAt: true, expiresAt: true },
  });
  const clientIds = [...new Set(grants.filter(grant => isActive(grant, at)).map(grant => grant.clientId!))].sort();
  if (clientIds.length > MAXIMUM_CLIENT_SCOPES) throw refuse('scope.limit', 'Finance client scope exceeds the supported workspace limit.');
  const authorized: string[] = [];
  for (const clientId of clientIds) if (await clientFinance(actor, clientId, client)) authorized.push(clientId);
  if (authorized.length === 0) throw unavailable();
  return { firmWide: false, clientIds: authorized };
}

/** The source binds `int? page`: absent reads 0; anything but one whole number in range is refused. */
function pageOf(raw: unknown): number {
  if (raw === undefined) return 0;
  const page = typeof raw === 'string' && /^[+-]?\d{1,10}$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isSafeInteger(page) || page < 0 || page > MAXIMUM_PAGE) throw refuse('request.invalid', 'Invalid fee agreement page.');
  return page;
}

/** GET /finance/fee-agreements?page= (source FeeSettlementWorkspaceQuery.ListAsync): 20 agreements a page, newest first. */
export async function feeSettlementPage(actor: StaffSessionActor, rawPage: unknown): Promise<FeeSettlementPage> {
  const page = pageOf(rawPage);
  const scope = await financeScope(actor);
  const candidates = await db.engagementFeeAgreement.findMany({
    where: { firmId: actor.firmId, ...(scope.firmWide ? {} : { practiceClientId: { in: scope.clientIds } }) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: page * PAGE_SIZE,
    take: PAGE_SIZE + 1,
    select: {
      id: true, practiceClientId: true, agreedFee: true, currency: true, createdAt: true,
      practiceClient: { select: { name: true, legalName: true } },
    },
  });
  if (page === MAXIMUM_PAGE && candidates.length > PAGE_SIZE)
    throw refuse('page.limit', 'The fee settlement page limit was reached; narrow the authorized client scope.');
  const rows = candidates.slice(0, PAGE_SIZE);
  // Authority is rechecked for every client on the page, or for the scope itself when the page is empty.
  if (rows.length === 0) await financeScope(actor);
  else for (const clientId of new Set(rows.map(row => row.practiceClientId))) if (!(await clientFinance(actor, clientId))) throw unavailable();
  return {
    page,
    hasMore: candidates.length > PAGE_SIZE,
    rows: rows.map(row => ({
      agreementId: row.id, clientId: row.practiceClientId, clientName: row.practiceClient.legalName ?? row.practiceClient.name,
      fee: row.agreedFee.toFixed(6), currency: row.currency, createdAt: row.createdAt.toISOString(),
    })),
  };
}

type SourceInvoice = { id: string; invoiceNumber: string; status: string; tax: Prisma.Decimal; total: Prisma.Decimal };
type SourceAllocation = { id: string; invoiceLineId: string; sourceKind: string; sourceId: string; sourceRevision: bigint; quantity: Prisma.Decimal; amount: Prisma.Decimal };

/**
 * Source ResolveSourceInvoiceAsync: the milestone's one FEE_MILESTONE allocation at revision 1, its invoice line and its
 * invoice must all carry exactly the milestone, for quantity 1 and the milestone amount, on an account of the agreement's
 * client in the agreement's currency. Anything else is null.
 */
async function sourceInvoice(client: Client, agreement: Agreement, milestone: Milestone, allocation: SourceAllocation,
  expectedInvoiceId: string | null): Promise<SourceInvoice | null> {
  if (allocation.sourceKind !== FEE_MILESTONE_SOURCE || allocation.sourceId !== milestone.id || allocation.sourceRevision !== 1n ||
      !allocation.quantity.equals(1) || !allocation.amount.equals(milestone.amount)) return null;
  const line = await client.billingInvoiceLine.findFirst({ where: { firmId: agreement.firmId, id: allocation.invoiceLineId } });
  if (!line || (expectedInvoiceId !== null && line.invoiceId !== expectedInvoiceId) || line.sourceKind !== FEE_MILESTONE_SOURCE ||
      line.sourceId !== milestone.id || line.sourceRevision !== 1n || !line.quantity.equals(1) || !line.lineTotal.equals(milestone.amount)) return null;
  const invoice = await client.billingInvoice.findFirst({ where: { firmId: agreement.firmId, id: line.invoiceId } });
  if (!invoice) return null;
  const account = await client.billingAccount.findFirst({ where: { firmId: agreement.firmId, id: invoice.billingAccountId } });
  const currency = agreement.currency.toUpperCase();
  if (!account || account.clientId !== agreement.practiceClientId || !invoice.subtotal.equals(milestone.amount) ||
      invoice.currency.toUpperCase() !== currency || account.currency.toUpperCase() !== currency) return null;
  return { id: invoice.id, invoiceNumber: invoice.invoiceNumber, status: invoice.status, tax: invoice.tax, total: invoice.total };
}

/** Source GetAsync's milestone loop: reconciles each milestone with its source invoice and projects current settlement. */
async function settlementMilestones(tx: Prisma.TransactionClient, agreement: Agreement): Promise<{ items: FeeMilestoneItem[]; orphanAdvanceInvoice: boolean }> {
  const ordered = [...agreement.milestones].sort((a, b) => (a.kind === 'ADVANCE' ? 0 : 1) - (b.kind === 'ADVANCE' ? 0 : 1));
  const items: FeeMilestoneItem[] = [];
  let orphanAdvanceInvoice = false;
  for (const milestone of ordered) {
    if (milestone.firmId !== agreement.firmId || milestone.agreementId !== agreement.id || milestone.amount.lte(0)) throw reconciliation();
    const allocations = await tx.billingSourceAllocation.findMany({
      where: { firmId: agreement.firmId, sourceId: milestone.id }, orderBy: [{ sourceRevision: 'asc' }, { id: 'asc' }], take: 2,
    });
    let invoice: SourceInvoice | null = null;
    if (milestone.invoiceId === null) {
      if (allocations.length > 1) throw reconciliation();
      if (allocations.length === 1) {
        // An advance draft whose milestone link was never recorded: shown, but advance preparation reports the gap.
        if (milestone.kind !== 'ADVANCE' || milestone.state !== 'PLANNED') throw reconciliation();
        invoice = await sourceInvoice(tx, agreement, milestone, allocations[0]!, null);
        if (!invoice || !OPEN_INVOICE_STATES.has(invoice.status)) throw reconciliation();
        orphanAdvanceInvoice = true;
      } else if (milestone.state !== 'PLANNED') throw reconciliation();
    } else {
      if (allocations.length !== 1 || allocations[0]!.sourceRevision !== 1n || (milestone.state !== 'INVOICED' && milestone.state !== 'PAID'))
        throw reconciliation();
      invoice = await sourceInvoice(tx, agreement, milestone, allocations[0]!, milestone.invoiceId);
      if (!invoice) throw reconciliation();
    }

    let outstanding = milestone.amount;
    if (invoice) {
      const applied = await netAppliedToInvoice(tx, agreement.firmId, invoice.id);
      outstanding = milestone.kind === 'ADVANCE'
        ? normalizeMoney(Prisma.Decimal.max(0, invoice.total.minus(applied)))
        : normalizeMoney(invoice.total.minus(applied).minus(await creditedOnInvoice(tx, agreement.firmId, invoice.id)));
    }
    // A retained PAID marker is history; the view shows whether cash still covers the milestone.
    const state = milestone.state === 'PAID' && !(await isCurrentlyPaid(tx, agreement, milestone)) ? 'INVOICED' : milestone.state;
    items.push({
      id: milestone.id, kind: milestone.kind, amount: milestone.amount.toFixed(6), state, invoiceId: milestone.invoiceId,
      invoiceNumber: invoice?.invoiceNumber ?? null, invoiceStatus: invoice?.status ?? null,
      tax: (invoice?.tax ?? new Prisma.Decimal(0)).toFixed(6), allocated: (invoice?.total ?? milestone.amount).minus(outstanding).toFixed(6), outstanding: outstanding.toFixed(6), paidAt: milestone.paidAt?.toISOString() ?? null,
    });
  }
  return { items, orphanAdvanceInvoice };
}

/** GET /finance/fee-agreements/{id} (source FeeSettlementWorkspaceQuery.GetAsync): one agreement's finance workspace. */
export async function feeSettlementWorkspace(actor: StaffSessionActor, agreementId: string): Promise<FeeAgreementWorkspace> {
  const scope = await financeScope(actor);
  const view = await db.$transaction(tx => feeSettlementSnapshot(tx, actor, agreementId, scope),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!(await clientFinance(actor, view.clientId))) throw unavailable();
  return view;
}

/** Reuse the exact invoice reconciliation inside a larger client assessment snapshot. */
export async function feeSettlementSnapshot(tx: Prisma.TransactionClient, actor: StaffSessionActor, agreementId: string,
  scope: FinanceScope): Promise<FeeAgreementWorkspace & { clientId: string; agreementId: string }> {
  const agreement = await tx.engagementFeeAgreement.findFirst({
    where: { firmId: actor.firmId, id: agreementId, ...(scope.firmWide ? {} : { practiceClientId: { in: scope.clientIds } }) },
    include: { milestones: { orderBy: [{ kind: 'asc' }, { id: 'asc' }], take: 3 } },
  });
  if (!agreement || !(await clientFinance(actor, agreement.practiceClientId, tx))) throw unavailable();
  const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: agreement.practiceClientId }, select: { name: true, legalName: true } });
  if (!client) throw unavailable();
  if (agreement.engagementId !== null && !(await tx.engagement.findFirst({
    where: { firmId: actor.firmId, id: agreement.engagementId, clientId: agreement.practiceClientId }, select: { id: true },
  }))) throw reconciliation();
  if (agreement.milestones.length !== 2 || !['ADVANCE', 'BALANCE'].every(kind => agreement.milestones.filter(m => m.kind === kind).length === 1) ||
      agreement.currency.trim() === '') throw reconciliation();

  const { items, orphanAdvanceInvoice } = await settlementMilestones(tx, agreement);
  let preparation: AdvanceInvoicePreparation = await advancePreparation(tx, agreement, items.find(item => item.kind === 'ADVANCE')?.invoiceStatus ?? null);
  if (orphanAdvanceInvoice) preparation = { state: 'BLOCKED', message: ORPHAN_ADVANCE_MESSAGE, reconciliationRequired: true };
  return {
    proposalId: agreement.proposalId, agreementId: agreement.id, clientId: agreement.practiceClientId, engagementId: agreement.engagementId,
    fee: agreement.agreedFee.toFixed(6), currency: agreement.currency, advancePercent: agreement.advancePercent.toFixed(4),
    canCreate: false, canFinance: true, releaseRecorded: (await balanceMayBeInvoiced(tx, agreement)).released, creationBlockers: [], milestones: items, engagements: [],
    advancePreparation: preparation, balanceDraftBlocker: await balanceDraftBlocker(tx, agreement, items), balanceTrigger: await balanceTriggerView(tx, agreement.firmId, agreement.id),
    clientName: client.legalName ?? client.name,
  } satisfies FeeAgreementWorkspace;
}

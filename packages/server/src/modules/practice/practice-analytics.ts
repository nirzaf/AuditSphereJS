import { staffRoles } from '@auditsphere/contracts';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { workprogramReviewTiming } from '../fieldwork/public.js';
import { calculateContractContribution } from './analytics.js';
import { practicePreviewPolicy } from './practice-preview-policy.js';
import { BUDGET_APPROVED } from './engagement-budgets.js';
import { FEE_MILESTONE_SOURCE, INVOICE_POSTED, INVOICE_SENT, financeAuthority, normalizeMoney, refusal } from './billing.js';
import { dailyCapacityMinutes, dayOf, dayOfWeek, firmAdministrator, firmPlanner } from './resource-planning.js';
import { WORKFLOW_TASK_PHASES } from './workflow-tasks.js';

/**
 * GET /practice/analytics (source PracticeAnalyticsQuery.GetAsync and its paging partial): a read-only, firm-wide
 * observation of engagement economics, department utilization, task due-date performance, review turnaround and client
 * wait for one period of at most 801 days. It creates no accounting records and is never recognized revenue or profit.
 *
 * D-P66 mappings:
 * - Authority is the source Partner/Administrator/FinanceManager with RequireFirmWide: a firm-wide Partner (D-P30), the
 *   firm-wide Administrator, or a firm-wide finance manager (D-P17).
 * - Priced time (PracticeTimeEntry) has no approval step (D-P23): every retained entry is approved billable time and an
 *   entry replaced by a correction drops out. Independently approved non-billable time is held in
 *   NativePracticeTimeEntry (billable = false) and counts in approved actual hours without a standard value.
 * - No staff cost rate is recorded here, so the source's empty rate table applies: any period time leaves recorded staff
 *   cost, billed less staff cost and its margin unavailable.
 * - Review turnaround reads immutable work-program decisions against their exact preceding submit revision. It also
 *   includes the separate manual procedure reviews, whose result creation is its submission and every decision is REVIEWED.
 * - No provider-accepted PBC email send is recorded, so client wait is reported unavailable rather than as zero.
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const DAY_MS = 86_400_000;
const POSTED = [INVOICE_POSTED, INVOICE_SENT];
const TASK_COMPLETED = 'COMPLETED', TASK_CANCELLED = 'CANCELLED';
const UNASSIGNED_PHASE = 'UNASSIGNED_PHASE';
const STAFF_ROLES: readonly string[] = staffRoles;
const CLIENT_WAIT_UNAVAILABLE = 'Client wait needs provider-accepted PBC email sends, which this workspace does not record yet.';

export const PRACTICE_ANALYTICS_DEFINITIONS: readonly string[] = [
  'Contract contribution = agreed contract fee − lifetime approved-time standard value, in the contract currency. This lifetime basis is separate from the period\'s billed less recorded staff cost and from firm ledger profit; missing rates or mixed currencies make it unavailable.',
  'Standard value = approved billable minutes × captured charge-out rate ÷ 60. Approved non-billable and no-charge time counts in actual hours and actual cost and has no charge-out value; it is shown separately. Billable time without a captured rate still makes the value unavailable.',
  'Actual cost = approved minutes × staff cost rate effective on the work date ÷ 60 (charge-out rates are not costs). Missing or conflicting latest effective rates make recorded staff cost, billed less recorded staff cost and its margin unavailable.',
  'Billed = posted invoice lines sourced from the engagement\'s approved time or fee milestones (credit notes deducted), engagement to date at the time of the query rather than limited to the selected work dates. It is not recognized revenue.',
  'Collected = receipt allocations to those invoices net of approved reversals, pro rata to the engagement\'s share of each invoice, engagement to date. It is not cash received within the selected period.',
  'Existing billing realization compares billed to date against standard value in the selected work dates; collection ratio = collected ÷ billed; billed-less-staff-cost margin = (billed − recorded staff cost) ÷ billed. Billed less recorded staff cost excludes overheads and is not firm accounting profit. Ratios are per engagement and are never averaged into a firm ratio.',
  'Contract realization = agreed contract fee ÷ lifetime approved billable standard value in the contract currency. Missing or zero standard value leaves the percentage unavailable.',
  'To-date billing realization preview = engagement-to-date billed ÷ lifetime approved billable standard value. It requires a single contract, the same known currency and a positive standard value with complete captured rates. It does not change the existing finance policy or use collections as billed revenue.',
  'Budget hours remaining / overrun = current approved budget minutes − approved actual minutes in the selected work dates; a negative value is an overrun, and an engagement without an approved budget has no budget minutes.',
  'Engagement financial figures are available only when approved time, the current approved budget and posted invoices use one known currency; no foreign-exchange conversion is implied.',
  'Recorded staff cost and billed less recorded staff cost are unavailable when an effective staff cost rate is missing or uses a different currency from the approved time entry.',
  'Utilization = approved billable minutes ÷ (weekly capacity × weeks − recorded unavailability); approved non-billable and no-charge time is in approved actual hours but not in this numerator; the weekly resource grid uses the same basis. Task completion = due-date tasks completed ÷ non-cancelled tasks due in the selected period; tasks without a due date are not applicable. On-time = tasks completed by their due date ÷ tasks due in the period.',
  'Workload = non-cancelled tasks due in the selected period, grouped by assigned staff member. Open includes overdue tasks; overdue is also shown separately. Unassigned and unavailable staff assignments have separate buckets. This is a task count, not a capacity or effort measure.',
  'Phase task performance = non-cancelled tasks due in the selected period grouped by their current workflow phase binding. Tasks without a workflow binding appear separately as unassigned phase. Completion is task status plus persisted completion timestamp; these operational counts do not establish phase or audit-gate readiness.',
  'Review turnaround = average elapsed hours from submission of the exact procedure-result revision to each append-only review decision created in the selected period. Both REVIEWED and CHANGES_REQUIRED decisions are included; result-revision mismatches and decisions before submission are excluded and counted. This is an operational duration, not a review-quality or audit-clearance measure.',
  'Client wait = intervals beginning with the first provider-accepted PBC email send while no prior client response is outstanding, and ending at the first recorded client message, acknowledgement/resubmission action, or client upload initiation. The selected period filters interval starts; later client actions are observed through query time. Queued, failed, uncertain and reminder emails do not start or reset a wait. Provider acceptance is not proof of inbox delivery. Open intervals are shown only for requests still in a client-waiting state; terminal requests without a recorded response are excluded. Large samples return unavailable and require a narrower period instead of a partial result.',
];

const PHASE_LABELS: Record<string, string> = {
  CLIENT_ONBOARDING: 'Client Onboarding', AUDIT_PLANNING: 'Audit Planning', AUDIT_FIELDWORK: 'Audit Fieldwork', MANAGER_REVIEW: 'Manager Review',
  PARTNER_SIGNOFF: 'Partner Sign-off', REPORT_DELIVERY: 'Report Delivery', ARCHIVE_CLOSE: 'Archive and Close',
};

export type PracticeAnalyticsQuery = { from?: unknown; to?: unknown; afterEngagementId?: unknown; engagementPageSize?: unknown };

const single = (value: unknown) => Array.isArray(value) ? value[0] : value;
const iso = (value: Date) => value.toISOString().slice(0, 10);
const money = (value: Prisma.Decimal) => normalizeMoney(value).toFixed(6);
/** Source Math.Round(value, 1): banker's rounding to one decimal place. */
const tenth = (value: Prisma.Decimal) => value.toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_EVEN).toString();
const percent = (part: Prisma.Decimal | number, whole: Prisma.Decimal | number) => tenth(new Prisma.Decimal(part).mul(100).div(whole));
const sum = (values: Iterable<Prisma.Decimal>) => { let total = new Prisma.Decimal(0); for (const value of values) total = total.plus(value); return total; };
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function dateOf(value: unknown): string | null {
  const text = single(value);
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith('0000')) return null;
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || iso(parsed) !== text ? null : text;
}

/** Source endpoint binding, then PracticeAnalyticsQuery.GetAsync's page and period checks, in that order. */
export function practiceAnalyticsRequest(query: PracticeAnalyticsQuery) {
  const from = dateOf(query.from), to = dateOf(query.to);
  if (from === null || to === null) throw refusal('request.invalid', 'Choose a from and to date.');
  const invalidPage = () => refusal('analytics.invalid-page', 'Choose an engagement page size from 1 to 100 and a valid cursor.');
  const after = single(query.afterEngagementId), size = single(query.engagementPageSize);
  let afterEngagementId: string | null = null;
  if (after !== undefined && after !== '') {
    if (typeof after !== 'string' || !GUID.test(after) || after === EMPTY_GUID) throw invalidPage();
    afterEngagementId = after.toLowerCase();
  }
  let pageSize = 50;
  if (size !== undefined && size !== '') {
    if (typeof size !== 'string' || !/^[+-]?\d{1,10}$/.test(size.trim())) throw invalidPage();
    pageSize = Number(size.trim());
  }
  if (pageSize < 1 || pageSize > 100) throw invalidPage();
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
  if (days < 0 || days > 800) throw refusal('analytics.invalid', 'Choose a period of up to about two years.');
  return { from, to, afterEngagementId, pageSize };
}

/** Source AuthorizeReadAsync: Partner, Administrator or FinanceManager, internal and firm-wide. */
export async function practiceAnalyticsReader(actor: Pick<StaffSessionActor, 'userId' | 'firmId'>): Promise<boolean> {
  return (await firmPlanner(actor)) || (await firmAdministrator(actor)) || (await financeAuthority(actor, 'MANAGER', null));
}

const normalizeCurrency = (currency: string | null | undefined) => {
  const trimmed = currency?.trim() ?? '';
  return trimmed.length === 3 ? trimmed.toUpperCase() : null;
};

export async function practiceAnalytics(actor: StaffSessionActor, query: PracticeAnalyticsQuery = {}) {
  const request = practiceAnalyticsRequest(query);
  if (!await practiceAnalyticsReader(actor)) throw refusal('scope.denied', 'Access denied.');
  const firmId = actor.firmId;
  const reportingPreviewPolicy = await practicePreviewPolicy(db, firmId);
  const fromDate = new Date(`${request.from}T00:00:00Z`), toDate = new Date(`${request.to}T00:00:00Z`);
  const endExclusive = new Date(toDate.getTime() + DAY_MS);
  const retained = { correctionOriginal: { is: null } } satisfies Prisma.PracticeTimeEntryWhereInput;
  const postedInvoice = { firmId, status: { in: POSTED }, postedAt: { not: null } } satisfies Prisma.BillingInvoiceWhereInput;

  // Source SelectEconomicsPageAsync: approved period time ∪ fee agreements ∪ time-billed ∪ milestone-billed engagements.
  const time = await db.practiceTimeEntry.findMany({
    where: { firmId, workDate: { gte: fromDate, lte: toDate }, ...retained },
    select: { engagementId: true, staffUserId: true, minutes: true, currency: true, hourlyRateSnapshot: true },
  });
  // Migration 108 keeps independently approved non-billable time in the native time ledger. Its
  // CHECK (NOT "billable") makes every row non-billable; only the current APPROVED status counts,
  // so superseded originals and drafts are excluded. It has no captured rate and no standard value.
  const nativeTime = await db.nativePracticeTimeCurrent.findMany({
    where: { firmId, status: 'APPROVED', workDate: { gte: fromDate, lte: toDate } },
    select: { engagementId: true, durationMinutes: true },
  });
  const allAgreements = await db.engagementFeeAgreement.findMany({ where: { firmId, engagementId: { not: null } }, select: { engagementId: true } });
  const postedInvoiceIds = (await db.billingInvoice.findMany({ where: postedInvoice, select: { id: true } })).map(invoice => invoice.id);
  const sourceLines = postedInvoiceIds.length === 0 ? [] : await db.billingInvoiceLine.findMany({
    where: { firmId, invoiceId: { in: postedInvoiceIds }, sourceKind: { in: ['TIME', FEE_MILESTONE_SOURCE] }, sourceId: { not: null } },
    select: { invoiceId: true, sourceKind: true, sourceId: true },
  });
  const timeSourceIds = [...new Set(sourceLines.filter(line => line.sourceKind === 'TIME').map(line => line.sourceId!))];
  const milestoneSourceIds = [...new Set(sourceLines.filter(line => line.sourceKind === FEE_MILESTONE_SOURCE).map(line => line.sourceId!))];
  const timeEngagement = new Map((timeSourceIds.length === 0 ? [] : await db.practiceTimeEntry.findMany({
    where: { firmId, id: { in: timeSourceIds } }, select: { id: true, engagementId: true },
  })).map(entry => [entry.id, entry.engagementId]));
  const milestoneEngagement = new Map<string, string>();
  if (milestoneSourceIds.length > 0)
    for (const milestone of await db.feeMilestone.findMany({ where: { firmId, id: { in: milestoneSourceIds } }, select: { id: true, agreement: { select: { firmId: true, engagementId: true } } } }))
      if (milestone.agreement.firmId === firmId && milestone.agreement.engagementId) milestoneEngagement.set(milestone.id, milestone.agreement.engagementId);
  const lineEngagement = (line: { sourceKind: string; sourceId: string | null }) => line.sourceId === null ? undefined
    : line.sourceKind === 'TIME' ? timeEngagement.get(line.sourceId) : line.sourceKind === FEE_MILESTONE_SOURCE ? milestoneEngagement.get(line.sourceId) : undefined;
  const candidates = new Set<string>([...time.map(entry => entry.engagementId), ...nativeTime.map(entry => entry.engagementId),
    ...allAgreements.map(agreement => agreement.engagementId!)]);
  for (const line of sourceLines) { const engagement = lineEngagement(line); if (engagement) candidates.add(engagement); }
  const page = candidates.size === 0 ? [] : await db.engagement.findMany({
    where: { firmId, id: { in: [...candidates], ...(request.afterEngagementId ? { gt: request.afterEngagementId } : {}) } },
    orderBy: { id: 'asc' }, take: request.pageSize + 1, select: { id: true },
  });
  const hasMore = page.length > request.pageSize;
  const engagementIds = page.slice(0, request.pageSize).map(engagement => engagement.id);
  const selected = new Set(engagementIds);
  const nextEngagementId = hasMore ? engagementIds[engagementIds.length - 1] : null;

  // Source SelectEconomicsInvoiceIdsAsync and the joined invoice lines of those invoices.
  const selectedInvoiceIds = [...new Set(sourceLines.filter(line => { const engagement = lineEngagement(line); return engagement !== undefined && selected.has(engagement); })
    .map(line => line.invoiceId))];
  const invoices = new Map((selectedInvoiceIds.length === 0 ? [] : await db.billingInvoice.findMany({
    where: { ...postedInvoice, id: { in: selectedInvoiceIds } }, select: { id: true, total: true, currency: true, billingAccountId: true },
  })).map(invoice => [invoice.id, invoice]));
  const lines = invoices.size === 0 ? [] : await db.billingInvoiceLine.findMany({
    where: { firmId, invoiceId: { in: [...invoices.keys()] } }, select: { invoiceId: true, sourceKind: true, sourceId: true, lineTotal: true },
  });
  const billedLines = lines.map(line => ({ line, invoice: invoices.get(line.invoiceId)!, engagement: lineEngagement(line) }))
    .filter(row => row.engagement !== undefined && selected.has(row.engagement));
  const invoiceIds = [...new Set(billedLines.map(row => row.invoice.id))];
  const billingAccountIds = [...new Set(billedLines.map(row => row.invoice.billingAccountId))];
  const [agreements, lifetimeTime, accounts, allocations, reversals, credits, engagements, budgets] = engagementIds.length === 0
    ? [[], [], [], [], [], [], [], []] as const
    : await Promise.all([
      db.engagementFeeAgreement.findMany({ where: { firmId, engagementId: { in: engagementIds } }, select: { engagementId: true, agreedFee: true, currency: true } }),
      db.practiceTimeEntry.findMany({ where: { firmId, engagementId: { in: engagementIds }, ...retained }, select: { engagementId: true, minutes: true, hourlyRateSnapshot: true, currency: true } }),
      billingAccountIds.length === 0 ? [] : db.billingAccount.findMany({ where: { id: { in: billingAccountIds } }, select: { id: true, currency: true } }),
      invoiceIds.length === 0 ? [] : db.billingReceiptAllocation.findMany({ where: { firmId, invoiceId: { in: invoiceIds } }, select: { id: true, invoiceId: true, amount: true } }),
      invoiceIds.length === 0 ? [] : db.billingReceiptAllocationReversal.findMany({ where: { firmId, status: 'APPROVED' }, select: { receiptAllocationId: true, amount: true } }),
      invoiceIds.length === 0 ? [] : db.billingCreditNote.findMany({ where: { firmId, invoiceId: { in: invoiceIds } }, select: { invoiceId: true, amount: true } }),
      db.engagement.findMany({ where: { firmId, id: { in: engagementIds } },
        select: { id: true, serviceRoute: true, periodEnd: true, client: { select: { name: true, legalName: true, commercialName: true } } } }),
      db.engagementBudget.findMany({ where: { firmId, engagementId: { in: engagementIds }, status: BUDGET_APPROVED }, select: { id: true, engagementId: true, version: true, currency: true } }),
    ]);
  const billingCurrencies = new Map(accounts.map(account => [account.id, account.currency]));
  const allocationInvoice = new Map(allocations.map(allocation => [allocation.id, allocation.invoiceId]));
  const byInvoice = (rows: readonly { invoiceId: string; amount: Prisma.Decimal }[]) => {
    const totals = new Map<string, Prisma.Decimal>();
    for (const row of rows) totals.set(row.invoiceId, (totals.get(row.invoiceId) ?? new Prisma.Decimal(0)).plus(row.amount));
    return totals;
  };
  const allocated = byInvoice(allocations), credited = byInvoice(credits);
  const reversed = byInvoice(reversals.flatMap(reversal => {
    const invoiceId = allocationInvoice.get(reversal.receiptAllocationId);
    return invoiceId ? [{ invoiceId, amount: reversal.amount }] : [];
  }));
  const labels = new Map(engagements.map(engagement => {
    const client = engagement.client.commercialName ?? engagement.client.legalName ?? engagement.client.name;
    return [engagement.id, engagement.serviceRoute !== null && engagement.periodEnd
      ? `${client} · ${engagement.serviceRoute} ${iso(engagement.periodEnd)}` : 'Engagement'];
  }));
  const budgetIds = budgets.map(budget => budget.id);
  const budgetLines = budgetIds.length === 0 ? [] : await db.budgetLine.findMany({
    where: { firmId, budgetId: { in: budgetIds } }, select: { budgetId: true, forecastMinutes: true, forecastCost: true },
  });

  const zero = new Prisma.Decimal(0);
  const rows = engagementIds.map(id => {
    const mine = time.filter(entry => entry.engagementId === id);
    const nativeMinutes = nativeTime.filter(entry => entry.engagementId === id).reduce((total, entry) => total + entry.durationMinutes, 0);
    const budget = budgets.filter(candidate => candidate.engagementId === id).sort((a, b) => a.version > b.version ? -1 : a.version < b.version ? 1 : 0)[0];
    const bl = budget ? budgetLines.filter(line => line.budgetId === budget.id) : [];
    const currencyInputs: (string | null)[] = [];
    if (budget) currencyInputs.push(normalizeCurrency(budget.currency));
    // D-P23: every retained PracticeTimeEntry is approved billable time; a missing captured rate below
    // makes the standard value unavailable instead of zero.
    const valued = mine;
    currencyInputs.push(...valued.map(entry => normalizeCurrency(entry.currency)));
    const engagementInvoices = new Map(billedLines.filter(row => row.engagement === id).map(row => [row.invoice.id, row.invoice]));
    currencyInputs.push(...[...engagementInvoices.values()].map(invoice => normalizeCurrency(invoice.currency ?? billingCurrencies.get(invoice.billingAccountId))));
    const known = [...new Set(currencyInputs.filter((currency): currency is string => currency !== null))];
    const currency = known.length > 1 ? 'MIXED' : currencyInputs.length === 0 || currencyInputs.some(currency => currency === null) ? 'UNAVAILABLE' : known[0];
    const currencyIsSafe = currency !== 'MIXED' && currency !== 'UNAVAILABLE';
    // No staff cost rate is recorded (D-P66): every approved entry's cost is unavailable, as with the source's empty table.
    const costs: (Prisma.Decimal | null)[] = [...mine, ...nativeTime.filter(entry => entry.engagementId === id)].map(() => null);
    let billed = zero, collected = zero;
    for (const [invoiceId, invoice] of engagementInvoices) {
      const share = sum(billedLines.filter(row => row.engagement === id && row.invoice.id === invoiceId).map(row => row.line.lineTotal));
      const ratio = invoice.total.isZero() ? zero : share.div(invoice.total);
      billed = billed.plus(share.minus((credited.get(invoiceId) ?? zero).mul(ratio)));
      collected = collected.plus(Prisma.Decimal.max(zero, (allocated.get(invoiceId) ?? zero).minus(reversed.get(invoiceId) ?? zero)).mul(ratio));
    }
    // A billable entry without a captured charge-out rate makes the standard value unavailable rather than zero.
    const standard = currencyIsSafe && valued.every(entry => entry.hourlyRateSnapshot !== null)
      ? normalizeMoney(sum(valued.map(entry => new Prisma.Decimal(entry.minutes).mul(entry.hourlyRateSnapshot!).div(60)))) : null;
    const costComplete = currencyIsSafe && costs.every(cost => cost !== null);
    const cost = costComplete ? normalizeMoney(sum(costs as Prisma.Decimal[])) : null;
    billed = normalizeMoney(billed); collected = normalizeMoney(collected);
    const safeBilled = currencyIsSafe ? billed : null, safeCollected = currencyIsSafe ? collected : null;
    const budgetMinutes = bl.reduce((total, line) => total + line.forecastMinutes, 0);
    const budgetValue = budget && currencyIsSafe ? normalizeMoney(sum(bl.map(line => line.forecastCost))) : null;
    const profit = safeBilled !== null && cost !== null ? safeBilled.minus(cost) : null;
    const contracts = agreements.filter(agreement => agreement.engagementId === id);
    // Ambiguous contract revisions are unavailable, never silently summed.
    const contract = contracts.length === 1 ? contracts[0] : null;
    const contribution = contract === null ? null : calculateContractContribution(Decimal6.from(contract.agreedFee.toFixed(6)), contract.currency,
      lifetimeTime.filter(entry => entry.engagementId === id).map(entry => ({
        minutes: entry.minutes,
        capturedRate: entry.hourlyRateSnapshot === null ? null : Decimal6.from(entry.hourlyRateSnapshot.toFixed(6)),
        currency: entry.currency,
      })));
    // D07 comparison only: both operands cover the engagement to date. Do not replace the retained reporting basis.
    const lifetimeStandard = contribution === null ? null : new Prisma.Decimal(contribution.lifetimeStandardValue.toFixed(6));
    const billingRealizationToDatePreviewPercent =
      reportingPreviewPolicy.mode === 'SHOW_PREVIEW' && lifetimeStandard !== null && lifetimeStandard.greaterThan(0) && safeBilled !== null && contract?.currency === currency
        ? percent(safeBilled, lifetimeStandard) : null;
    const actualMinutes = mine.reduce((total, entry) => total + entry.minutes, 0) + nativeMinutes;
    return {
      engagementId: id, label: labels.get(id) ?? 'Engagement', currency, budgetMinutes,
      budgetValue: budgetValue === null ? null : money(budgetValue), actualMinutes,
      standardValue: standard === null ? null : money(standard), actualCost: cost === null ? null : money(cost),
      billed: safeBilled === null ? null : money(safeBilled), collected: safeCollected === null ? null : money(safeCollected),
      realizationPercent: standard !== null && standard.greaterThan(0) && safeBilled !== null ? percent(safeBilled, standard) : null,
      contractRealizationPercent: contract && lifetimeStandard?.greaterThan(0) ? percent(contract.agreedFee, lifetimeStandard) : null,
      billingRealizationToDatePreviewPercent,
      collectionPercent: safeBilled !== null && safeBilled.greaterThan(0) && safeCollected !== null ? percent(safeCollected, safeBilled) : null,
      profit: profit === null ? null : money(profit),
      marginPercent: safeBilled !== null && safeBilled.greaterThan(0) && profit !== null ? percent(profit, safeBilled) : null,
      budgetVarianceMinutes: budgetMinutes - actualMinutes, costComplete,
      contractedFee: contract ? money(contract.agreedFee) : null, contractCurrency: contract?.currency ?? null,
      lifetimeStandardValue: contribution ? contribution.lifetimeStandardValue.toFixed(6) : null,
      contractedFeeLessStandardValue: contribution ? contribution.feeLessStandardValue.toFixed(6) : null,
      nonChargeableMinutes: nativeMinutes,
    };
  });

  // Department utilization over the same period, on the resource grid's working-day capacity basis.
  const [profiles, availability] = await Promise.all([
    db.staffProfile.findMany({ where: { firmId }, select: { userId: true, department: true, weeklyCapacityMinutes: true, targetUtilizationPercent: true } }),
    db.staffAvailability.findMany({ where: { firmId, endDate: { gte: fromDate }, startDate: { lte: toDate } }, select: { userId: true, startDate: true, endDate: true, minutesPerDay: true } }),
  ]);
  const firstDay = dayOf(fromDate), lastDay = dayOf(toDate);
  const departmentNames = [...new Set(profiles.map(profile => profile.department))].sort(ordinal);
  const departments = departmentNames.map(department => {
    const members = profiles.filter(profile => profile.department === department);
    let capacity = 0, chargeable = 0;
    for (const profile of members) {
      const away = availability.filter(entry => entry.userId === profile.userId);
      for (let day = firstDay; day <= lastDay; day++) {
        const perDay = dailyCapacityMinutes(profile.weeklyCapacityMinutes, dayOfWeek(day));
        if (perDay === 0) continue;
        const unavailable = away.filter(entry => dayOf(entry.startDate) <= day && dayOf(entry.endDate) >= day).reduce((total, entry) => total + entry.minutesPerDay, 0);
        capacity += Math.max(0, perDay - Math.min(perDay, unavailable));
      }
      chargeable += time.filter(entry => entry.staffUserId === profile.userId).reduce((total, entry) => total + entry.minutes, 0);
    }
    return {
      department, capacityMinutes: capacity, chargeableMinutes: chargeable,
      utilizationPercent: capacity > 0 ? percent(chargeable, capacity) : null,
      targetPercent: members.length > 0 ? tenth(sum(members.map(profile => profile.targetUtilizationPercent)).div(members.length)) : null,
    };
  });

  // Milestone (task due date) performance, workload and phase performance.
  const today = dayOf(new Date());
  const tasks = await db.workTask.findMany({
    where: { firmId, dueDate: { not: null, gte: fromDate, lte: toDate }, status: { not: TASK_CANCELLED } },
    select: { id: true, status: true, assigneeUserId: true, dueDate: true, completedAt: true },
  });
  const due = (task: typeof tasks[number]) => dayOf(task.dueDate!);
  const isCompleted = (task: typeof tasks[number]) => task.status === TASK_COMPLETED && task.completedAt !== null;
  const isOverdue = (task: typeof tasks[number]) => task.completedAt === null && due(task) < today;
  const onTime = tasks.filter(task => task.completedAt !== null && dayOf(task.completedAt) <= due(task)).length;
  const late = tasks.filter(task => task.completedAt !== null && dayOf(task.completedAt) > due(task)).length;
  const completed = tasks.filter(isCompleted).length;
  const milestones = {
    due: tasks.length, completed, completedOnTime: onTime, completedLate: late, overdue: tasks.filter(isOverdue).length,
    completionPercent: tasks.length > 0 ? percent(completed, tasks.length) : null,
    onTimePercent: tasks.length > 0 ? percent(onTime, tasks.length) : null,
  };
  const assigneeIds = [...new Set(tasks.flatMap(task => task.assigneeUserId ? [task.assigneeUserId] : []))];
  // Source Users with the firm's FirmId and UserKind Staff: a staff role holding any grant in the firm.
  const staffNames = new Map((assigneeIds.length === 0 ? [] : await db.user.findMany({
    where: { id: { in: assigneeIds }, role: { in: [...STAFF_ROLES] }, grants: { some: { firmId } } }, select: { id: true, displayName: true },
  })).map(user => [user.id, user.displayName && user.displayName.trim() ? user.displayName : 'Staff member']));
  const groups = new Map<string, { name: string; tasks: typeof tasks }>();
  for (const task of tasks) {
    const valid = task.assigneeUserId !== null && staffNames.has(task.assigneeUserId) ? task.assigneeUserId : null;
    const key = task.assigneeUserId !== null && valid === null ? 'unavailable' : valid?.replaceAll('-', '').toLowerCase() ?? 'unassigned';
    const name = key === 'unavailable' ? 'Unavailable staff assignment' : valid ? staffNames.get(valid)! : 'Unassigned';
    const group = groups.get(key) ?? { name, tasks: [] };
    group.tasks.push(task);
    groups.set(key, group);
  }
  const bucket = (key: string) => key === 'unassigned' || key === 'unavailable' ? 1 : 0;
  const upper = (value: string) => value.toUpperCase();
  const workload = [...groups].map(([key, group]) => {
    const groupCompleted = group.tasks.filter(isCompleted).length;
    return { assigneeKey: key, assigneeName: group.name, due: group.tasks.length, completed: groupCompleted, open: group.tasks.length - groupCompleted,
      overdue: group.tasks.filter(isOverdue).length };
  }).sort((a, b) => bucket(a.assigneeKey) - bucket(b.assigneeKey) || ordinal(upper(a.assigneeName), upper(b.assigneeName)));
  const phaseByTask = new Map((tasks.length === 0 ? [] : await db.workflowTaskBinding.findMany({
    where: { firmId, workTaskId: { in: tasks.map(task => task.id) } }, select: { workTaskId: true, phase: true },
  })).map(binding => [binding.workTaskId, binding.phase]));
  const phaseWorkload = [...WORKFLOW_TASK_PHASES, UNASSIGNED_PHASE].map(phase => {
    const phaseTasks = tasks.filter(task => (phaseByTask.get(task.id) ?? UNASSIGNED_PHASE) === phase);
    const phaseCompleted = phaseTasks.filter(isCompleted).length;
    return { phase, label: PHASE_LABELS[phase] ?? 'Unassigned phase', due: phaseTasks.length, completed: phaseCompleted, open: phaseTasks.length - phaseCompleted,
      overdue: phaseTasks.filter(isOverdue).length, completionPercent: phaseTasks.length > 0 ? percent(phaseCompleted, phaseTasks.length) : null };
  });

  // These two review histories are disjoint. Keep returned attempts even if a later revision is accepted.
  const [manualReviews, programme] = await Promise.all([
    db.nativeManualProcedureResultReview.findMany({
      where: { firmId, createdAt: { gte: fromDate, lt: endExclusive } }, select: { createdAt: true, result: { select: { createdAt: true } } },
    }),
    workprogramReviewTiming(firmId, fromDate, endExclusive),
  ]);
  const manualMeasured = manualReviews.filter(review => review.createdAt.getTime() >= review.result.createdAt.getTime());
  const manualMilliseconds = sum(manualMeasured.map(review => new Prisma.Decimal(review.createdAt.getTime() - review.result.createdAt.getTime())));
  const reviewed = manualReviews.length + programme.reviewed;
  const decisions = reviewed + programme.changesRequired, measured = manualMeasured.length + programme.measured;
  const reviewTurnaround = {
    decisions, reviewed, changesRequired: programme.changesRequired, measured, excluded: decisions - measured,
    averageHours: measured === 0 ? null : tenth(manualMilliseconds.plus(programme.elapsedSeconds.mul(1_000)).div(new Prisma.Decimal(3_600_000).mul(measured))),
  };
  const clientWait = { intervals: 0, completed: 0, open: 0, excluded: 0, averageCompletedHours: null, averageOpenHours: null, available: false, unavailableReason: CLIENT_WAIT_UNAVAILABLE };

  return {
    from: request.from, to: request.to, engagements: rows, departments, milestones, workload, phaseWorkload, reviewTurnaround, clientWait,
    reportingPreviewPolicy,
    definitions: PRACTICE_ANALYTICS_DEFINITIONS, engagementPageSize: request.pageSize, hasMoreEngagements: hasMore, nextEngagementId,
  };
}

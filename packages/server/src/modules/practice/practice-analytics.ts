import { staffRoles } from '@auditsphere/contracts';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { practiceAnalyticsPage, practiceAnalyticsPageBilling } from '../../typed-sql/generated/sql.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { workprogramReviewTiming } from '../fieldwork/public.js';
import { calculateContractContribution, standardChargeOutValue } from './analytics.js';
import { practicePreviewPolicy } from './practice-preview-policy.js';
import { BUDGET_APPROVED } from './engagement-budgets.js';
import { financeAuthority, normalizeMoney, refusal } from './billing.js';
import { dailyCapacityMinutes, dayOf, dayOfWeek, firmPlanner } from './resource-planning.js';
import { firmAdministrator } from '../../platform/authorization.js';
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
const TASK_COMPLETED = 'COMPLETED', TASK_CANCELLED = 'CANCELLED';
const UNASSIGNED_PHASE = 'UNASSIGNED_PHASE';
const STAFF_ROLES: readonly string[] = staffRoles;
const CLIENT_WAIT_UNAVAILABLE = 'Client wait needs provider-accepted PBC email sends, which this workspace does not record yet.';

export const PRACTICE_ANALYTICS_DEFINITIONS: readonly string[] = [
  'Contract contribution = agreed contract fee − lifetime approved-time standard value, in the contract currency. This lifetime basis is separate from the period\'s billed less recorded staff cost and from firm ledger profit; missing rates or mixed currencies make it unavailable.',
  'Standard value = approved billable minutes × captured charge-out rate ÷ 60. Approved non-billable and no-charge time counts in actual hours and actual cost and has no charge-out value; it is shown separately. Billable time without a captured rate still makes the value unavailable.',
  'Actual cost = approved minutes × staff cost rate effective on the work date ÷ 60 (charge-out rates are not costs). Missing or conflicting latest effective rates make recorded staff cost, billed less recorded staff cost and its margin unavailable. Only Partners and finance managers see these figures.',
  'Billed = posted invoice lines sourced from the engagement\'s approved time or fee milestones (credit notes deducted), engagement to date at the time of the query rather than limited to the selected work dates. It is not recognized revenue.',
  'Collected = receipt allocations to those invoices net of approved reversals, pro rata to the engagement\'s share of each invoice, engagement to date. It is not cash received within the selected period.',
  'Existing billing realization compares billed to date against standard value in the selected work dates; collection ratio = collected ÷ billed; billed-less-staff-cost margin = (billed − recorded staff cost) ÷ billed. Billed less recorded staff cost excludes overheads and is not firm accounting profit. Ratios are per engagement and are never averaged into a firm ratio.',
  'Contract realization = agreed contract fee ÷ lifetime approved billable standard value in the contract currency. Missing or zero standard value leaves the percentage unavailable. Approved no-charge hours are shown beside it; only a Partner can approve them.',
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
  return (await staffCostReader(actor)) || (await firmAdministrator(actor));
}
/** Staff cost and margin are for Partners and finance only (R23-D07, docs/parity D-P75). */
const staffCostReader = async (actor: Pick<StaffSessionActor, 'userId' | 'firmId'>) => (await firmPlanner(actor)) || (await financeAuthority(actor, 'MANAGER', null));

const normalizeCurrency = (currency: string | null | undefined) => {
  const trimmed = currency?.trim() ?? '';
  return trimmed.length === 3 ? trimmed.toUpperCase() : null;
};

export async function practiceAnalytics(actor: StaffSessionActor, query: PracticeAnalyticsQuery = {}) {
  const request = practiceAnalyticsRequest(query);
  if (!await practiceAnalyticsReader(actor)) throw refusal('scope.denied', 'Access denied.');
  const firmId = actor.firmId, staffCostVisible = await staffCostReader(actor);
  const reportingPreviewPolicy = await practicePreviewPolicy(db, firmId);
  const fromDate = new Date(`${request.from}T00:00:00Z`), toDate = new Date(`${request.to}T00:00:00Z`);
  const endExclusive = new Date(toDate.getTime() + DAY_MS);
  const retained = { correctionOriginal: { is: null } } satisfies Prisma.PracticeTimeEntryWhereInput;

  // Department utilization still needs the firm-wide approved work for the selected period.
  const time = await db.practiceTimeEntry.findMany({
    where: { firmId, workDate: { gte: fromDate, lte: toDate }, ...retained },
    select: { engagementId: true, staffUserId: true, minutes: true, currency: true, hourlyRateSnapshot: true },
  });
  // Keep the life-to-date billing eligibility separate from the period-wide work measures.
  // The database pages matching engagement identities before financial rows cross into Bun.
  const page = await db.$queryRawTyped(practiceAnalyticsPage(firmId, request.from, request.to,
    request.afterEngagementId ?? '', request.pageSize + 1));
  const hasMore = page.length > request.pageSize;
  const engagementIds = page.slice(0, request.pageSize).map(engagement => engagement.id);
  const nextEngagementId = hasMore ? engagementIds[engagementIds.length - 1] : null;

  // The eligibility query already considered approved no-charge time for the whole firm. Now
  // aggregate only the selected engagements: the department numerator is billable-only, and no
  // other result uses individual native time rows. Current APPROVED excludes drafts and superseded entries.
  const nativeTime = engagementIds.length === 0 ? [] : await db.nativePracticeTimeCurrent.groupBy({
    by: ['engagementId'],
    where: { firmId, engagementId: { in: engagementIds }, status: 'APPROVED', workDate: { gte: fromDate, lte: toDate } },
    _sum: { durationMinutes: true },
  });
  const lifetimeNative = engagementIds.length === 0 ? [] : await db.nativePracticeTimeCurrent.groupBy({
    by: ['engagementId'], where: { firmId, engagementId: { in: engagementIds }, status: 'APPROVED' }, _sum: { durationMinutes: true },
  });
  const lifetimeNoCharge = new Map(lifetimeNative.map(row => [row.engagementId, row._sum.durationMinutes ?? 0]));
  const nativeMinutesByEngagement = new Map(nativeTime.map(row => [row.engagementId, row._sum.durationMinutes ?? 0]));

  const pageBilling = engagementIds.length ? await db.$queryRawTyped(practiceAnalyticsPageBilling(firmId, engagementIds.join(','))) : [];
  const billedLines = pageBilling.map(row => ({
    engagement: row.engagementId, line: { lineTotal: row.lineTotal },
    invoice: { id: row.invoiceId, billingAccountId: row.billingAccountId, currency: row.currency, total: row.total },
  }));
  const invoiceIds = [...new Set(billedLines.map(row => row.invoice.id))];
  const billingAccountIds = [...new Set(billedLines.map(row => row.invoice.billingAccountId))];
  const [agreements, lifetimeTime, accounts, settlements, engagements, budgets] = engagementIds.length === 0
    ? [[], [], [], [], [], []] as const
    : await Promise.all([
      db.engagementFeeAgreement.findMany({ where: { firmId, engagementId: { in: engagementIds } }, select: { engagementId: true, agreedFee: true, currency: true } }),
      db.practiceTimeEntry.findMany({ where: { firmId, engagementId: { in: engagementIds }, ...retained }, select: { engagementId: true, minutes: true, hourlyRateSnapshot: true, currency: true } }),
      billingAccountIds.length === 0 ? [] : db.billingAccount.findMany({ where: { id: { in: billingAccountIds } }, select: { id: true, currency: true } }),
      // Source groups lifetime movements only for selected invoices, not for every invoice in the firm or within the work dates.
      // Separately aggregating allocations and reversals keeps an allocation from being counted twice when it has two reviews.
      invoiceIds.length === 0 ? [] : db.$queryRaw<{
        invoiceId: string; allocated: Prisma.Decimal; reversed: Prisma.Decimal; credited: Prisma.Decimal;
      }[]>`
        WITH selected AS (SELECT unnest(ARRAY[${Prisma.join(invoiceIds)}]::uuid[]) AS id), allocations AS (
          SELECT a.id, a."firmId", a."invoiceId", a.amount FROM selected s
          JOIN "BillingReceiptAllocation" a ON a."invoiceId" = s.id AND a."firmId" = ${firmId}::uuid
        ), movements AS (
          SELECT "invoiceId", SUM(amount) AS allocated, 0::numeric AS reversed, 0::numeric AS credited
          FROM allocations GROUP BY "invoiceId"
          UNION ALL
          SELECT a."invoiceId", 0::numeric, SUM(v.amount), 0::numeric FROM allocations a
          JOIN "BillingReceiptAllocationReversal" v ON (v."firmId", v."receiptAllocationId") = (a."firmId", a.id)
          WHERE v.status = 'APPROVED' GROUP BY a."invoiceId"
          UNION ALL
          SELECT c."invoiceId", 0::numeric, 0::numeric, SUM(c.amount) FROM selected s
          JOIN "BillingCreditNote" c ON c."invoiceId" = s.id AND c."firmId" = ${firmId}::uuid
          GROUP BY c."invoiceId"
        )
        SELECT "invoiceId", SUM(allocated) AS allocated, SUM(reversed) AS reversed, SUM(credited) AS credited
        FROM movements GROUP BY "invoiceId"`,
      db.engagement.findMany({ where: { firmId, id: { in: engagementIds } },
        select: { id: true, serviceRoute: true, periodEnd: true, client: { select: { name: true, legalName: true, commercialName: true } } } }),
      db.engagementBudget.findMany({ where: { firmId, engagementId: { in: engagementIds }, status: BUDGET_APPROVED }, select: { id: true, engagementId: true, version: true, currency: true } }),
    ]);
  const billingCurrencies = new Map(accounts.map(account => [account.id, account.currency]));
  const settlementByInvoice = new Map(settlements.map(row => [row.invoiceId, row]));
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
    const nativeMinutes = nativeMinutesByEngagement.get(id) ?? 0;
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
    let billed = zero, collected = zero;
    for (const [invoiceId, invoice] of engagementInvoices) {
      const share = sum(billedLines.filter(row => row.engagement === id && row.invoice.id === invoiceId).map(row => row.line.lineTotal));
      const ratio = invoice.total.isZero() ? zero : share.div(invoice.total);
      const settlement = settlementByInvoice.get(invoiceId);
      billed = billed.plus(share.minus((settlement?.credited ?? zero).mul(ratio)));
      collected = collected.plus(Prisma.Decimal.max(zero, (settlement?.allocated ?? zero).minus(settlement?.reversed ?? zero)).mul(ratio));
    }
    // Use the exact weighted sum, not independently rounded snapshots. A missing captured rate remains unavailable.
    const capturedValue = currencyIsSafe ? standardChargeOutValue(valued.map(entry => ({ minutes: entry.minutes,
      capturedRate: entry.hourlyRateSnapshot === null ? null : Decimal6.from(entry.hourlyRateSnapshot.toFixed(6)),
    }))) : null;
    const standard = capturedValue === null ? null : new Prisma.Decimal(capturedValue.toFixed(6));
    // No staff cost rate is recorded (D-P66). With approved work the source's empty rate table yields
    // unavailable cost. Only an empty period with a known currency has a complete zero cost.
    const costComplete = staffCostVisible && currencyIsSafe && mine.length === 0 && !nativeMinutesByEngagement.has(id);
    const cost = costComplete ? zero : null;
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
      nonChargeableMinutes: nativeMinutes, lifetimeNonChargeableMinutes: lifetimeNoCharge.get(id) ?? 0,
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
    reportingPreviewPolicy, staffCostVisible,
    definitions: PRACTICE_ANALYTICS_DEFINITIONS, engagementPageSize: request.pageSize, hasMoreEngagements: hasMore, nextEngagementId,
  };
}

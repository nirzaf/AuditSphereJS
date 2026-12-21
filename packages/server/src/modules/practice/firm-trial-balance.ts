import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { financeAuthority, refusal } from './billing.js';
import { YEAR_END_CLOSING_PURPOSE } from './firm-ledger.js';

/**
 * GET /finance/books/trial-balance and POST /finance/books/trial-balance/export (source FirmExpenseService
 * TrialBalanceAsync and ExportTrialBalanceAsync): the firm trial balance for a YYYY-MM period range with opening,
 * movement and closing balances, the operating profit and loss of the range (year-end closing, opening-balance and
 * reversals of closing postings excluded), a monthly series with prior-year comparatives, and paged profit-and-loss
 * activity. Totals, series, activity and the report identity are read in one repeatable-read snapshot; access is
 * checked again after it ends. Firm-wide finance managers and reviewers and firm-wide Partners may read it; the
 * operational ADMIN role holds no business authority here (D-P10).
 */
export const TRIAL_BALANCE_ACTIVITY_PAGE_SIZE = 100;
export const MAX_TRIAL_BALANCE_EXPORT_ACTIVITY_ROWS = 5000;
export const MAX_MONTHLY_PROFIT_LOSS_MONTHS = 1200;

type Decimal = Prisma.Decimal;
// A numeric(19,6) posting fits the default 20 digits, but totals across postings need more headroom.
// Keep it local to this report: its six-place output, persisted values and other workflows do not change.
const ReportDecimal = Prisma.Decimal.clone({ precision: 40 });
const zero = () => new ReportDecimal(0);
const money = (value: Decimal) => value.toFixed(6);
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const sum = (values: Decimal[]) => values.reduce((total, value) => total.plus(value), zero());
const ignoreCase = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

export type FirmTrialBalanceRow = {
  accountId: string; code: string; name: string; accountType: string; openingDebit: string; openingCredit: string;
  movementDebit: string; movementCredit: string; closingDebit: string; closingCredit: string;
};
export type FirmProfitLossActivity = {
  lineId: string; postingId: string; journalId: string; periodCode: string; postedAt: string; journalNumber: string;
  postingPurpose: string; accountId: string; accountCode: string; accountName: string; description: string;
  revenueActivity: string; expenseActivity: string;
};
export type FirmProfitLossMonth = {
  periodCode: string; revenue: string; expenses: string; profit: string;
  priorYearRevenue: string | null; priorYearExpenses: string | null; priorYearProfit: string | null;
};
export type FirmTrialBalanceView = {
  fromPeriod: string; toPeriod: string; rows: FirmTrialBalanceRow[]; totalDebit: string; totalCredit: string; balanced: boolean;
  revenue: string; expenses: string; profit: string; cumulativeProfit: string; assets: string; liabilities: string; equity: string;
  positionReconciles: boolean; currency: string | null; activityPage: number; activityPageSize: number; totalActivityCount: number;
  hasMoreActivity: boolean; profitLossActivity: FirmProfitLossActivity[]; monthlyProfitLoss: FirmProfitLossMonth[]; reportIdentity: string;
};

/** Source IsPeriod: a real yyyy-MM month (years 0001 to 9999). */
export const isTrialBalancePeriod = (value: string) => /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value) && value.slice(0, 4) !== '0000';

const monthIndex = (code: string) => Number(code.slice(0, 4)) * 12 + Number(code.slice(5, 7)) - 1;
const monthCode = (index: number) => `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`;

const unavailable = () => refusal('scope.denied', 'Access denied.');

async function canRead(actor: StaffSessionActor, client: Prisma.TransactionClient | typeof db = db): Promise<boolean> {
  return await financeAuthority(actor, 'BILLING', null, client) || await firmPartnerAuthority(actor, true, new Date(), client);
}

/** Source TrialBalanceAsync. includeAllActivities serves the export (every activity line up to its limit). */
export async function firmBooksTrialBalance(actor: StaffSessionActor, fromPeriod: string, toPeriod: string, activityPage = 1,
  includeAllActivities = false, expectedReportIdentity: string | null = null): Promise<FirmTrialBalanceView> {
  if (!isTrialBalancePeriod(fromPeriod) || !isTrialBalancePeriod(toPeriod) || ordinal(fromPeriod, toPeriod) > 0 ||
      !Number.isSafeInteger(activityPage) || activityPage < 1 || activityPage > 100_000)
    throw refusal('ledger.invalid', 'Choose a valid YYYY-MM period range and activity page.');
  if (!await canRead(actor)) throw unavailable();
  if ((activityPage > 1 || includeAllActivities) && !expectedReportIdentity?.trim())
    throw refusal('generation.stale', 'Reload the first report page before continuing or exporting it.');
  const view = await db.$transaction(tx => snapshot(tx, actor, fromPeriod, toPeriod, activityPage, includeAllActivities),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 });
  // The snapshot has ended, so a concurrent withdrawal of access is seen here.
  if (!await canRead(actor)) throw unavailable();
  if (expectedReportIdentity !== null && expectedReportIdentity !== view.reportIdentity)
    throw refusal('generation.stale', 'The firm-books report changed. Reload the first page before continuing or exporting it.');
  return view;
}

async function snapshot(tx: Prisma.TransactionClient, actor: StaffSessionActor, fromPeriod: string, toPeriod: string,
  activityPage: number, includeAllActivities: boolean): Promise<FirmTrialBalanceView> {
  const firmId = actor.firmId;
  const periods = (await tx.firmPeriod.findMany({ where: { firmId, periodCode: { lte: toPeriod } }, select: { id: true, periodCode: true } }))
    .filter(p => ordinal(p.periodCode, toPeriod) <= 0);
  // The monthly series is bounded by the stored reporting span, not by the requested dates.
  const reportingCodes = periods.map(p => p.periodCode).filter(code => ordinal(code, fromPeriod) >= 0).sort(ordinal);
  if (reportingCodes.length > 0 && monthIndex(reportingCodes.at(-1)!) - monthIndex(reportingCodes[0]) + 1 > MAX_MONTHLY_PROFIT_LOSS_MONTHS)
    throw refusal('finance.report-limit', `The monthly report exceeds ${MAX_MONTHLY_PROFIT_LOSS_MONTHS} months. Choose a narrower period range.`);
  const openingIds = new Set(periods.filter(p => ordinal(p.periodCode, fromPeriod) < 0).map(p => p.id));
  const periodIds = periods.map(p => p.id);
  const periodCodes = new Map(periods.map(p => [p.id, p.periodCode]));

  // Prisma's Date is sufficient for the existing presentation, but drops persisted fractional
  // milliseconds. Keep the database's exact instant for activity order and the snapshot identity.
  const postings = periodIds.length === 0 ? [] : await tx.$queryRaw<{
    id: string; periodId: string; journalId: string; currency: string; reversalOfPostingId: string | null;
    postedAt: Date; postedAtMicros: bigint;
  }[]>`
    SELECT "id", "periodId", "journalId", "currency", "reversalOfPostingId", "postedAt",
      (EXTRACT(EPOCH FROM "postedAt") * 1000000)::bigint AS "postedAtMicros"
    FROM "FirmPosting" WHERE "firmId" = ${firmId}::uuid
      AND "periodId" IN (${Prisma.join(periodIds.map(id => Prisma.sql`${id}::uuid`))})`;
  const postingIds = postings.map(p => p.id);
  const journalIds = [...new Set(postings.map(p => p.journalId))];
  const [postingLines, journals, journalLines, accounts] = await Promise.all([
    postingIds.length === 0 ? [] : tx.firmPostingLine.findMany({ where: { firmId, postingId: { in: postingIds } },
      select: { id: true, postingId: true, firmAccountId: true, debit: true, credit: true } }),
    journalIds.length === 0 ? [] : tx.firmJournal.findMany({ where: { firmId, id: { in: journalIds } },
      select: { id: true, journalNumber: true, postingPurpose: true } }),
    journalIds.length === 0 ? [] : tx.firmJournalLine.findMany({ where: { firmId, journalId: { in: journalIds } },
      select: { id: true, journalId: true, firmAccountId: true, debit: true, credit: true, description: true } }),
    tx.firmAccount.findMany({ where: { firmId }, select: { id: true, code: true, name: true, accountType: true, normalSide: true, postingAllowed: true } }),
  ]);
  accounts.sort((a, b) => ordinal(a.code, b.code) || ordinal(a.id, b.id));
  journalLines.sort((a, b) => ordinal(a.journalId, b.journalId) || ordinal(a.id, b.id));
  const postingById = new Map(postings.map(p => [p.id, p]));
  const journalById = new Map(journals.map(j => [j.id, j]));
  const lines = postingLines.map(line => {
    const posting = postingById.get(line.postingId)!;
    const journal = journalById.get(posting.journalId)!;
    return { lineId: line.id, firmAccountId: line.firmAccountId, debit: line.debit, credit: line.credit, postingId: posting.id,
      reversalOfPostingId: posting.reversalOfPostingId, periodId: posting.periodId, currency: posting.currency, journalId: journal.id,
      postedAt: posting.postedAt, postedAtMicros: posting.postedAtMicros,
      journalNumber: journal.journalNumber, postingPurpose: journal.postingPurpose };
  });

  const currencyValues = [...new Set(lines.map(x => x.currency))]
    .sort((a, b) => ordinal(a.toUpperCase(), b.toUpperCase()) || ordinal(a, b));
  const currencies = currencyValues.filter((value, index) => currencyValues.findIndex(other => ignoreCase(other, value)) === index);
  if (currencies.length > 1)
    throw refusal('ledger.currency-mixed', 'This report contains posted amounts in more than one currency. Filter or translate each currency separately before reconciling it.');
  const currency = currencies[0] ?? (await tx.firmFinanceProfile.findFirst({ where: { firmId, approved: true },
    orderBy: { approvedAt: 'desc' }, select: { functionalCurrency: true } }))?.functionalCurrency ?? null;

  const net = (debit: Decimal, credit: Decimal): [Decimal, Decimal] => debit.gte(credit) ? [debit.minus(credit), zero()] : [zero(), credit.minus(debit)];
  const byAccount = new Map<string, typeof lines>();
  for (const line of lines) byAccount.set(line.firmAccountId, [...(byAccount.get(line.firmAccountId) ?? []), line]);
  const balances = accounts.map(account => {
    const mine = byAccount.get(account.id) ?? [];
    const opening = mine.filter(x => openingIds.has(x.periodId));
    const movement = mine.filter(x => !openingIds.has(x.periodId));
    const [openingDebit, openingCredit] = net(sum(opening.map(x => x.debit)), sum(opening.map(x => x.credit)));
    const movementDebit = sum(movement.map(x => x.debit));
    const movementCredit = sum(movement.map(x => x.credit));
    const [closingDebit, closingCredit] = net(openingDebit.plus(movementDebit), openingCredit.plus(movementCredit));
    return { account, openingDebit, openingCredit, movementDebit, movementCredit, closingDebit, closingCredit };
  }).filter(r => !r.openingDebit.plus(r.openingCredit).plus(r.movementDebit).plus(r.movementCredit).isZero());
  const totalDebit = sum(balances.map(r => r.closingDebit));
  const totalCredit = sum(balances.map(r => r.closingCredit));
  const balance = (type: string, debitNormal: boolean) => sum(balances.filter(r => r.account.accountType === type)
    .map(r => debitNormal ? r.closingDebit.minus(r.closingCredit) : r.closingCredit.minus(r.closingDebit)));

  // Operating activity in every loaded period: the range totals and the monthly series read this one set.
  const closingPostingIds = new Set(lines.filter(x => ignoreCase(x.postingPurpose, YEAR_END_CLOSING_PURPOSE)).map(x => x.postingId));
  const operatingAll = lines.filter(x => !ignoreCase(x.postingPurpose, YEAR_END_CLOSING_PURPOSE) && !ignoreCase(x.postingPurpose, 'OPENING_BALANCE') &&
    (x.reversalOfPostingId === null || !closingPostingIds.has(x.reversalOfPostingId)));
  const operating = operatingAll.filter(x => !openingIds.has(x.periodId));
  const accountById = new Map(accounts.map(a => [a.id, a]));
  const revenueIds = new Set(accounts.filter(a => a.accountType === 'REVENUE').map(a => a.id));
  const expenseIds = new Set(accounts.filter(a => a.accountType === 'EXPENSE').map(a => a.id));
  const revenueOf = (set: typeof lines) => sum(set.filter(x => revenueIds.has(x.firmAccountId)).map(x => x.credit.minus(x.debit)));
  const expensesOf = (set: typeof lines) => sum(set.filter(x => expenseIds.has(x.firmAccountId)).map(x => x.debit.minus(x.credit)));
  const revenue = revenueOf(operating);
  const expenses = expensesOf(operating);

  const byMonth = new Map<string, typeof lines>();
  for (const line of operatingAll) {
    const code = periodCodes.get(line.periodId)!;
    byMonth.set(code, [...(byMonth.get(code) ?? []), line]);
  }
  const activityByMonth = new Map([...byMonth].map(([code, set]) => [code, { revenue: revenueOf(set), expenses: expensesOf(set) }]));
  const knownMonths = new Set(periodCodes.values());
  const monthlyProfitLoss: FirmProfitLossMonth[] = [];
  // From the first to the last stored period inside the range; a month without a period or activity shows zero.
  if (reportingCodes.length > 0) {
    for (let index = monthIndex(reportingCodes[0]); index <= monthIndex(reportingCodes.at(-1)!); index++) {
      const code = monthCode(index);
      const current = activityByMonth.get(code) ?? { revenue: zero(), expenses: zero() };
      const priorCode = index >= 24 ? monthCode(index - 12) : null;
      const prior = priorCode !== null && knownMonths.has(priorCode) ? activityByMonth.get(priorCode) ?? { revenue: zero(), expenses: zero() } : null;
      monthlyProfitLoss.push({ periodCode: code, revenue: money(current.revenue), expenses: money(current.expenses),
        profit: money(current.revenue.minus(current.expenses)), priorYearRevenue: prior ? money(prior.revenue) : null,
        priorYearExpenses: prior ? money(prior.expenses) : null, priorYearProfit: prior ? money(prior.revenue.minus(prior.expenses)) : null });
    }
  }

  // Profit-and-loss activity lines: the source's database filter compares purposes exactly.
  const activity = lines.filter(x => !openingIds.has(x.periodId) && x.postingPurpose !== YEAR_END_CLOSING_PURPOSE &&
      x.postingPurpose !== 'OPENING_BALANCE' && !(x.reversalOfPostingId !== null && closingPostingIds.has(x.reversalOfPostingId)) &&
      (revenueIds.has(x.firmAccountId) || expenseIds.has(x.firmAccountId)))
    .map(x => ({ ...x, periodCode: periodCodes.get(x.periodId)! }))
    .sort((a, b) => ordinal(a.periodCode, b.periodCode) ||
      (a.postedAtMicros < b.postedAtMicros ? -1 : a.postedAtMicros > b.postedAtMicros ? 1 : 0) ||
      ordinal(a.journalNumber, b.journalNumber) || ordinal(a.firmAccountId, b.firmAccountId) || ordinal(a.lineId, b.lineId));
  const totalActivityCount = activity.length;
  if (includeAllActivities && totalActivityCount > MAX_TRIAL_BALANCE_EXPORT_ACTIVITY_ROWS)
    throw refusal('ledger.export.limit', `This report has more than ${MAX_TRIAL_BALANCE_EXPORT_ACTIVITY_ROWS} profit-and-loss journal lines. Narrow the period range before exporting.`);
  const offset = (activityPage - 1) * TRIAL_BALANCE_ACTIVITY_PAGE_SIZE;
  const pageRows = includeAllActivities ? activity : activity.slice(offset, offset + TRIAL_BALANCE_ACTIVITY_PAGE_SIZE);
  const hasMoreActivity = !includeAllActivities && totalActivityCount > offset + TRIAL_BALANCE_ACTIVITY_PAGE_SIZE;
  const linesByJournal = new Map<string, typeof journalLines>();
  for (const line of journalLines) linesByJournal.set(line.journalId, [...(linesByJournal.get(line.journalId) ?? []), line]);
  const profitLossActivity = pageRows.map(x => {
    const account = accountById.get(x.firmAccountId)!;
    const description = (linesByJournal.get(x.journalId) ?? []).find(j => j.firmAccountId === x.firmAccountId &&
      j.debit.equals(x.debit) && j.credit.equals(x.credit))?.description ?? x.postingPurpose;
    return { lineId: x.lineId, postingId: x.postingId, journalId: x.journalId, periodCode: x.periodCode, postedAt: x.postedAt.toISOString(),
      journalNumber: x.journalNumber, postingPurpose: x.postingPurpose, accountId: account.id, accountCode: account.code,
      accountName: account.name, description,
      revenueActivity: money(account.accountType === 'REVENUE' ? x.credit.minus(x.debit) : zero()),
      expenseActivity: money(account.accountType === 'EXPENSE' ? x.debit.minus(x.credit) : zero()) };
  });

  // The identity covers the whole snapshot and not the requested page, so every page and the export compare one population.
  const reportIdentity = createHash('sha256').update(JSON.stringify({
    firmId, identityVersion: 'firm-trial-balance/v2', fromPeriod, toPeriod, currency,
    periods: [...periods].sort((a, b) => ordinal(a.periodCode, b.periodCode) || ordinal(a.id, b.id)).map(p => [p.id, p.periodCode]),
    accounts: accounts.map(a => [a.id, a.code, a.name, a.accountType, a.normalSide, a.postingAllowed]),
    postedLines: [...lines].sort((a, b) => ordinal(a.periodId, b.periodId) || ordinal(a.postingId, b.postingId) || ordinal(a.lineId, b.lineId))
      .map(x => [x.lineId, x.firmAccountId, money(x.debit), money(x.credit), x.postingId, x.reversalOfPostingId, x.periodId, x.currency,
        x.journalId, x.postedAtMicros.toString(), x.journalNumber, x.postingPurpose]),
    journalLines: journalLines.map(x => [x.id, x.journalId, x.firmAccountId, money(x.debit), money(x.credit), x.description]),
  })).digest('hex');

  const assets = balance('ASSET', true);
  const liabilities = balance('LIABILITY', false);
  const equity = balance('EQUITY', false);
  const cumulativeProfit = balance('REVENUE', false).minus(balance('EXPENSE', true));
  return {
    fromPeriod, toPeriod,
    rows: balances.map(r => ({ accountId: r.account.id, code: r.account.code, name: r.account.name, accountType: r.account.accountType,
      openingDebit: money(r.openingDebit), openingCredit: money(r.openingCredit), movementDebit: money(r.movementDebit),
      movementCredit: money(r.movementCredit), closingDebit: money(r.closingDebit), closingCredit: money(r.closingCredit) })),
    totalDebit: money(totalDebit), totalCredit: money(totalCredit), balanced: totalDebit.equals(totalCredit),
    revenue: money(revenue), expenses: money(expenses), profit: money(revenue.minus(expenses)), cumulativeProfit: money(cumulativeProfit),
    assets: money(assets), liabilities: money(liabilities), equity: money(equity),
    positionReconciles: assets.equals(liabilities.plus(equity).plus(cumulativeProfit)),
    currency, activityPage, activityPageSize: TRIAL_BALANCE_ACTIVITY_PAGE_SIZE, totalActivityCount, hasMoreActivity,
    profitLossActivity, monthlyProfitLoss, reportIdentity,
  };
}

/** Source SafeText: a leading formula character (after white space) is neutralised with an apostrophe. */
const safeText = (value: string | null) => {
  const text = value ?? '';
  return /^\s*[=+\-@]/.test(text) ? `'${text}` : text;
};
const cell = (value: string | null) => `"${(value ?? '').replaceAll('"', '""')}"`;

export type FirmTrialBalanceCsvExport = { fileName: string; currency: string; csv: string; reportIdentity: string };

/** Source ExportTrialBalanceAsync: the whole report as CSV, refused unless it still matches the first page's identity. */
export async function exportFirmBooksTrialBalance(actor: StaffSessionActor, fromPeriod: string, toPeriod: string,
  expectedReportIdentity: string | null): Promise<FirmTrialBalanceCsvExport> {
  const value = await firmBooksTrialBalance(actor, fromPeriod, toPeriod, 1, true, expectedReportIdentity);
  const range = [value.fromPeriod, value.toPeriod, safeText(value.currency)];
  const blank = (count: number) => Array<string>(count).fill('');
  const rows: string[][] = [
    ['PROFIT_LOSS_SUMMARY', ...range, ...blank(13), value.revenue, value.expenses, value.profit],
    ...value.monthlyProfitLoss.map(m => ['PROFIT_LOSS_MONTH', ...range, ...blank(8), m.periodCode, ...blank(4), m.revenue, m.expenses, m.profit]),
    ...value.rows.map(r => ['TRIAL_BALANCE', ...range, safeText(r.code), safeText(r.name), r.openingDebit, r.openingCredit, r.movementDebit,
      r.movementCredit, r.closingDebit, r.closingCredit, ...blank(8)]),
    ...value.profitLossActivity.map(a => ['PROFIT_LOSS_ACTIVITY', ...range, safeText(a.accountCode), safeText(a.accountName), ...blank(6),
      a.periodCode, a.postedAt, safeText(a.journalNumber), safeText(a.postingPurpose), safeText(a.description), a.revenueActivity, a.expenseActivity, '']),
  ];
  const header = 'record_type,from_period,to_period,currency,account_code,account_name,opening_debit,opening_credit,movement_debit,movement_credit,closing_debit,closing_credit,period,posted_at,journal_number,posting_purpose,description,revenue_activity,expense_activity,profit';
  const csv = [header, ...rows.map(row => row.map(cell).join(','))].map(line => `${line}\r\n`).join('');
  return { fileName: `firm-trial-balance-${value.fromPeriod}-${value.toPeriod}.csv`, currency: value.currency ?? '', csv, reportIdentity: value.reportIdentity };
}

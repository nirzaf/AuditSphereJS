import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6, roundHalfEvenDiv } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { readableUiScope, uiDate } from '../../platform/ui-scope.js';
import { requireIntakeScope } from './period-ui.js';

type Tx = Prisma.TransactionClient;
const limit = 20_000;
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const exceeded = () => new UiError(400, 'window.exceeded', 'The authorized source exceeds the interactive account window. Use a bounded source review.');
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x, (_, v) => typeof v === 'bigint' ? v.toString() : v)).digest('hex');
const threshold = z.string().trim().regex(/^\d{1,14}(\.\d{1,6})?$/);
const input = z.object({
  presentation: z.string().trim().regex(/^[A-Za-z]{3}$/).toUpperCase(),
  percent: threshold.default('10'), amount: threshold.default('0'),
});
const select = { id: true, firmId: true, clientId: true, engagementId: true, periodId: true, importedAt: true, currency: true,
  revision: true, importState: true, normalizedDatasetDigest: true, period: true } as const;

async function closingRate(tx: Tx, firmId: string, from: string, to: string, date: Date) {
  const rateDate = uiDate(date);
  const base = { fromCurrency: from, toCurrency: to, direction: 'DIRECT', rateDate };
  if (from === to) return { ...base, rateType: 'IDENTITY', rate: '1', source: 'Same currency', setVersion: 0,
    rateSetId: null, observationId: null, setCode: null, effectiveFrom: null, effectiveTo: null };
  // Pick the latest approved observation before checking validity; do not fall back to a superseded rate.
  // The JS currency store represents only direct observations (no inverse or cross-rate calculation).
  const row = await tx.currencyObservation.findFirst({
    where: { fromCurrency: from, toCurrency: to, rateDate: date, rateType: 'CLOSING',
      configuration: { firmId, kind: 'SET', approval: { isNot: null } } },
    orderBy: [{ configuration: { approval: { approvedAt: 'desc' } } }, { configuration: { version: 'desc' } },
      { configurationId: 'desc' }],
    select: { id: true, rate: true, configuration: { select: {
      id: true, code: true, version: true, source: true, effectiveFrom: true, effectiveTo: true,
    } } },
  });
  const set = row?.configuration;
  if (!row || !set || !set.version || !set.source || !row.rate.gt(0))
    throw blocked(`No valid approved DIRECT closing rate ${from}→${to} is available for ${rateDate}. Review the rate set, effective dates, direction and positive observation; conversion is refused.`);
  const bounds = !set.effectiveFrom || !set.effectiveTo ? await tx.currencyObservation.aggregate({
    where: { configurationId: set.id }, _min: { rateDate: true }, _max: { rateDate: true },
  }) : null;
  const start = set.effectiveFrom ?? bounds?._min.rateDate, end = set.effectiveTo ?? bounds?._max.rateDate;
  if (!start || !end || start > date || end < date)
    throw blocked(`No valid approved DIRECT closing rate ${from}→${to} is available for ${rateDate}. Review the rate set, effective dates, direction and positive observation; conversion is refused.`);
  return { ...base, rateType: 'CLOSING', rate: row.rate.toFixed(6), source: set.source, setVersion: set.version, rateSetId: set.id,
    observationId: row.id, setCode: set.code, effectiveFrom: uiDate(start), effectiveTo: uiDate(end) };
}

async function basis(tx: Tx, actor: StaffSessionActor, id: string, target: string) {
  const current = await tx.periodDataset.findFirst({ where: { id, firmId: actor.firmId }, select });
  if (!current) throw denied();
  const scope = await requireIntakeScope(tx, actor, current.engagementId, false);
  if (scope.clientId !== current.clientId) throw denied();
  if (current.importState !== 'SEALED') throw blocked('Finish sealing the source dataset before requesting currency review.');
  const { period } = current;
  const currentRate = await closingRate(tx, scope.firmId, current.currency, target, period.endDate);
  let prior: typeof current | null = null;
  if (period.priorPeriodId) {
    const readable = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), scope.clientId, tx);
    const allowed = readable?.engagements.map(row => row.id) ?? [];
    prior = await tx.periodDataset.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, periodId: period.priorPeriodId,
        engagementId: { in: allowed }, importState: 'SEALED' },
      orderBy: [{ importedAt: 'desc' }, { id: 'desc' }], select,
    });
  }
  const priorRate = prior ? await closingRate(tx, scope.firmId, prior.currency, target, prior.period.endDate) : null;
  return { current, currentRate, prior, priorRate };
}

async function balances(tx: Tx, datasetId: string) {
  const rows = await tx.periodDatasetRow.groupBy({ by: ['accountCode'], where: { datasetId },
    _min: { accountName: true }, _sum: { amount: true }, orderBy: { accountCode: 'asc' }, take: limit + 1 });
  if (rows.length > limit) throw exceeded();
  return new Map(rows.map(row => [row.accountCode, { name: row._min.accountName ?? '', value: Decimal6.from(row._sum.amount?.toFixed(6) ?? '0') }]));
}

type Balance = Awaited<ReturnType<typeof balances>>;
function comparison(current: Balance, prior: Balance | null, rate: Decimal6, oldRate: Decimal6 | null, pct: Decimal6, absolute: Decimal6) {
  const codes = [...new Set([...current.keys(), ...(prior?.keys() ?? [])])].sort();
  if (codes.length > limit) throw exceeded();
  return codes.map(accountCode => {
    const now = current.get(accountCode), old = prior?.get(accountCode);
    const sourceAmount = now?.value ?? Decimal6.zero();
    const translated = sourceAmount.multiplyRound2(rate);
    const priorTranslated = old && oldRate ? old.value.multiplyRound2(oldRate) : null;
    const variance = prior ? translated.subtract(priorTranslated ?? Decimal6.zero()) : null;
    // Divide once at the target tenth-of-a-percent scale; no double rounding.
    const percent = variance && priorTranslated && !priorTranslated.isZero()
      ? Decimal6.from(roundHalfEvenDiv(variance.minor * 1000n, priorTranslated.abs().minor)).divide(Decimal6.from(10n)) : null;
    if ([translated, priorTranslated, variance].some(v => v && v.abs().minor >= 10n ** 28n))
      throw blocked('Amounts exceed the supported currency calculation range; review the source and rate inputs.');
    const highlightReason = !prior ? null : !now ? 'Account not in the current period' : !priorTranslated ? 'New account this period'
      : variance && !variance.isZero() && variance.abs().compare(absolute) >= 0 && (!percent || percent.abs().compare(pct) >= 0)
        ? percent ? 'Movement exceeds both configured review thresholds'
          : 'Absolute movement exceeds the threshold; percentage is undefined for a zero prior balance'
        : null;
    return { accountCode, accountName: now?.name ?? old?.name ?? '', sourceAmount: sourceAmount.toFixed(6),
      translatedAmount: translated.toFixed(2), priorTranslatedAmount: priorTranslated?.toFixed(2) ?? null,
      variance: variance?.toFixed(2) ?? null, variancePercent: percent?.toFixed(1) ?? null,
      highlighted: highlightReason !== null, highlightReason };
  });
}

/** A read-only closing comparison, never a currency translation, source acceptance, or posting. */
export async function readTrialBalanceCurrencyReview(actor: StaffSessionActor, id: string, query: Record<string, unknown>) {
  const parsed = input.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid', 'Choose a three-letter presentation currency and non-negative thresholds.');
  const { presentation, percent, amount } = parsed.data;
  const options = { isolationLevel: 'RepeatableRead' as const, timeout: 25_000 };
  const { saved, lines } = await db.$transaction(async tx => {
    const saved = await basis(tx, actor, id, presentation);
    const current = await balances(tx, id), prior = saved.prior ? await balances(tx, saved.prior.id) : null;
    const lines = comparison(current, prior, Decimal6.from(saved.currentRate.rate),
      saved.priorRate ? Decimal6.from(saved.priorRate.rate) : null, Decimal6.from(percent), Decimal6.from(amount));
    return { saved, lines };
  }, options);
  const currentBasis = await db.$transaction(tx => basis(tx, actor, id, presentation), options);
  if (hash(saved) !== hash(currentBasis)) throw new UiError(409, 'revision.stale', 'Source or rate inputs changed. Request a fresh currency review.');
  const { current, currentRate, prior, priorRate } = saved;
  return { datasetId: id, clientId: current.clientId, engagementId: current.engagementId, periodId: current.periodId,
    sourceCurrency: current.currency, presentationCurrency: presentation, periodEnd: uiDate(current.period.endDate),
    currentRate, priorDatasetId: prior?.id ?? null, priorPeriodEnd: prior ? uiDate(prior.period.endDate) : null, priorRate,
    thresholdPercent: percent, thresholdAmount: amount, method: 'UPLOAD_CLOSING_COMPARISON', rounding: 'Two decimal places; midpoint to even',
    revision: hash({ firmId: actor.firmId, userId: actor.userId, epoch: actor.generation, saved, percent, amount, lines }), lines };
}

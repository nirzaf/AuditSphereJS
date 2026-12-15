import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { dotnetJsonHash, jsonText } from '../../platform/dotnet-json.js';
import { UiError } from '../../platform/ui-errors.js';

const date = z.iso.date().refine(d => !d.startsWith('0000-'));
const currency = z.string().trim().regex(/^[a-zA-Z]{3}$/).toUpperCase();
const amount = z.string().regex(/^-?\d{1,14}(\.\d{1,6})?$/);
const digest = z.string().regex(/^[a-fA-F0-9]{64}$/).toLowerCase();
const id = z.uuid().toLowerCase();
export const remeasurementInput = z.strictObject({
  asOfDate: date, functionalCurrency: currency, policyId: id, rateSetId: id,
  items: z.array(z.strictObject({
    reference: z.string().trim().min(1).max(200), snapshotId: id, sourceLineId: id,
    currency, isMonetary: z.boolean(), historicalRateDate: date.nullish(),
    foreignAmount: amount, priorCarrying: amount,
  })).min(1).max(500),
});

type Sources = {
  snapshots: ReadonlyMap<string, string>;
  lines: ReadonlyMap<string, { currency: string; digest: string }>;
  rates: readonly { id: string; configurationId: string; fromCurrency: string; toCurrency: string;
    rateDate: string; rateType: string; rate: string }[];
};
const invalid = () => new UiError(400, 'gate.blocked', 'Check the source lines, evidence, exact rates and amounts.');
function stored(value: Decimal6) {
  // The reference UI permits 14 whole digits but numeric(19,6) can only retain 13.
  if (value.minor <= -(10n ** 19n) || value.minor >= 10n ** 19n) throw invalid();
  return value.toFixed();
}

/** Sources must come from the scoped transaction, including only sealed lines and approved direct rates. */
export function calculateRemeasurement(input: z.input<typeof remeasurementInput>, sources: Sources) {
  const parsed = remeasurementInput.safeParse(input);
  if (!parsed.success) throw invalid();
  const { asOfDate, functionalCurrency, policyId, rateSetId, items } = parsed.data;
  if (new Set(items.map(i => i.reference)).size !== items.length ||
      new Set(items.map(i => i.sourceLineId)).size !== items.length) throw invalid();
  const rates = new Map<string, Sources['rates'][number]>();
  for (const rate of sources.rates) {
    if (rate.configurationId !== rateSetId || rate.toCurrency !== functionalCurrency) continue;
    const key = [rate.fromCurrency, rate.rateDate, rate.rateType].join('/');
    if (rates.has(key)) throw invalid();
    rates.set(key, rate);
  }
  let total = Decimal6.zero();
  const rows = items.sort((a, b) => a.reference < b.reference ? -1 : a.reference > b.reference ? 1 : 0).map(item => {
    const line = sources.lines.get(item.sourceLineId);
    const evidence = digest.safeParse(sources.snapshots.get(item.snapshotId));
    const source = digest.safeParse(line?.digest);
    const day = item.isMonetary ? asOfDate : item.historicalRateDate;
    const basis = item.isMonetary ? 'CLOSING' : 'HISTORICAL';
    if (!day || day > asOfDate || !source.success || !evidence.success ||
        line?.currency.toUpperCase() !== item.currency || item.currency === functionalCurrency) throw invalid();
    const observation = rates.get([item.currency, day, basis].join('/'));
    if (!observation || !id.safeParse(observation.id).success ||
        !/^\d{1,12}(\.\d{1,6})?$/.test(observation.rate)) throw invalid();
    const rate = Decimal6.from(observation.rate);
    if (rate.minor <= 0n) throw invalid();
    const foreign = Decimal6.from(item.foreignAmount);
    const prior = Decimal6.from(item.priorCarrying);
    const remeasured = foreign.multiply(rate);
    const adjustment = item.isMonetary ? remeasured.subtract(prior) : Decimal6.zero();
    total = total.add(adjustment);
    // Preserve System.Text.Json property order and exact fixed-scale strings for HashInputs.
    return {
      Reference: item.reference, EvidenceSnapshotId: item.snapshotId, SourceEvidenceSha256: evidence.data,
      SourceGeneralLedgerLineId: item.sourceLineId, SourceGlLineDigest: source.data,
      IsMonetary: item.isMonetary, Currency: item.currency, ForeignCurrencyAmount: stored(foreign),
      PriorFunctionalCarryingAmount: stored(prior), RateDate: day, RateType: basis,
      RateSetVersionId: rateSetId, ExchangeRateId: observation.id.toLowerCase(), AppliedRate: rate.toFixed(),
      RemeasuredAmount: stored(remeasured), ForeignExchangeAdjustment: stored(adjustment),
      // The residual is at most half a micro-unit, which itself rounds to even zero.
      RoundingAdjustment: '0.000000',
    };
  });
  return { items: rows, totalForeignExchangeAdjustment: stored(total),
    inputHash: dotnetJsonHash({ asOfDate, FunctionalCurrency: functionalCurrency, policyVersionId: policyId, Items: rows }) };
}

/** Source numeric(…,6) values are JSON numbers with trailing zeros, never IEEE-754 conversions. */
export function remeasurementLineDigest(line: {
  id: string; batchId: string; journalId: string; stableLineId: string; accountCode: string;
  debit: string; credit: string; originalCurrency: string; originalAmount: string; functionalAmount: string;
  journal: { stableJournalId: string; postingDate: Date; batch: { normalizedDatasetDigest: string } };
}) {
  const { journal } = line;
  const fixed = (value: string) => Decimal6.from(amount.parse(value)).toFixed();
  const canonical = '{"BatchDigest":' + jsonText(digest.parse(journal.batch.normalizedDatasetDigest)) +
    ',"Id":' + jsonText(id.parse(line.id)) + ',"ImportBatchId":' + jsonText(id.parse(line.batchId)) +
    ',"TransactionId":' + jsonText(id.parse(line.journalId)) + ',"StableJournalId":' + jsonText(journal.stableJournalId) +
    ',"PostingDate":' + jsonText(journal.postingDate.toISOString().slice(0, 10)) +
    ',"StableLineId":' + jsonText(line.stableLineId.trim()) + ',"AccountCode":' + jsonText(line.accountCode.trim()) +
    ',"Debit":' + fixed(line.debit) + ',"Credit":' + fixed(line.credit) +
    ',"Currency":' + jsonText(currency.parse(line.originalCurrency)) +
    ',"OriginalAmount":' + fixed(line.originalAmount) + ',"FunctionalAmount":' + fixed(line.functionalAmount) + '}';
  return createHash('sha256').update(canonical).digest('hex');
}

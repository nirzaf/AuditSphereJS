import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';

const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const day = (date: Date) => date.toISOString().slice(0, 10);
type Observation = { id: string; rateType: string; rateDate: Date; rate: { toFixed(scale: number): string } };
type Source = { id: string; taxonomyCode: string; amount: string; sourceLineReference: string };
type Selection = { lineId: string; purpose?: 'TRANSACTION' | undefined; rateDate: string; evidence: string };

export function translationPurpose(section: string | undefined) {
  const purpose = section === 'ASSETS' || section === 'LIABILITIES' ? 'CLOSING' :
    section === 'EQUITY' || section === 'OCI' ? 'HISTORICAL' :
    section === 'INCOME' || section === 'EXPENSE' ? 'AVERAGE' : null;
  if (!purpose) throw blocked('Each component line requires an approved taxonomy section.');
  return purpose;
}

// Only initial or evidenced zero openings reach this calculation. Round each translated
// line once, then compare it with that same line translated at closing.
export function componentBridge(source: Source[], sections: Map<string, string>, closing: Observation,
  observations: Observation[], selections: Selection[], start: string) {
  const end = day(closing.rateDate);
  const selected = new Map(selections.map(s => [s.lineId, s]));
  const rates = new Map(observations.map(r => [r.rateType + '/' + day(r.rateDate), r]));
  const closingRate = Decimal6.from(closing.rate.toFixed(6));
  if (closing.rateType !== 'CLOSING' || !closingRate.isPositive() || selected.size !== selections.length ||
    !source.length || new Set(source.map(l => l.id)).size !== source.length)
    throw blocked('A positive closing rate and unique component lines and selections are required.');
  let equity = Decimal6.zero(), profit = Decimal6.zero();
  const lines = source.map(line => {
    const section = sections.get(line.taxonomyCode);
    const standard = translationPurpose(section);
    const choice = selected.get(line.id);
    if (choice?.purpose && standard !== 'AVERAGE')
      throw blocked('Transaction dates are available only for income and expense lines.');
    const purpose = choice?.purpose ?? standard;
    let observation = closing;
    if (purpose !== 'CLOSING') {
      if (!choice?.evidence.trim() || choice.rateDate > end || (standard === 'AVERAGE' && choice.rateDate < start))
        throw blocked('Select a valid ' + purpose + ' date and document the policy basis for each applicable line.');
      const rate = rates.get(purpose + '/' + choice.rateDate);
      if (!rate) throw blocked('Missing approved direct ' + purpose + ' rate on ' + choice.rateDate + '.');
      observation = rate;
      selected.delete(line.id);
    }
    const rate = Decimal6.from(observation.rate.toFixed(6));
    if (!rate.isPositive()) throw blocked('Translation rates must be positive.');
    const amount = Decimal6.from(line.amount);
    const translated = amount.multiply(rate), atClosing = amount.multiply(closingRate);
    const difference = atClosing.subtract(translated);
    if (purpose === 'HISTORICAL') equity = equity.add(difference);
    if (standard === 'AVERAGE') profit = profit.add(difference);
    return { ...line, section, purpose, observationId: observation.id, rateDate: day(observation.rateDate),
      rate: rate.toString(), evidence: choice?.evidence ?? null, translated: translated.toString(),
      atClosing: atClosing.toString(), difference: difference.toString() };
  });
  if (selected.size) throw blocked('Unexpected rate selection for a closing or unknown source line.');
  const movement = equity.add(profit);
  const functionalTotal = Decimal6.sum(lines.map(l => Decimal6.from(l.amount)));
  const translatedTotal = Decimal6.sum(lines.map(l => Decimal6.from(l.translated))).add(movement);
  if (!functionalTotal.isZero() || !translatedTotal.isZero())
    throw blocked('The source and translated component must balance without an unexplained adjustment.');
  return { lines, functionalTotal: functionalTotal.toString(), translatedTotal: translatedTotal.toString(),
    equityDifference: equity.toString(), profitDifference: profit.toString(), openingReserve: '0.000000',
    reserveMovement: movement.toString(), closingReserve: movement.toString() };
}

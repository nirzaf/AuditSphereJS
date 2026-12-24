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

export type Carried = { functional: string; translated: string };
export type Opening = {
  reserve: string; closing: Observation;
  // Last year's equity and OCI by code, and last year's income and expenses in total.
  equity: { taxonomyCode: string; section: string; functional: string; translated: string }[];
  result: Carried;
};
export type OpeningChoice = { resultLineId?: string | undefined; ociLineId?: string | undefined };

// Give each prior balance to one current equity line. Nothing may be left out or counted twice.
function placeOpening(source: Source[], sections: Map<string, string>, opening: Opening, choice: OpeningChoice) {
  const placed = new Map<string, { functional: Decimal6; translated: Decimal6 }>();
  const equityLine = (l: Source) => translationPurpose(sections.get(l.taxonomyCode)) === 'HISTORICAL';
  const add = (line: Source, value: Carried) => {
    const held = placed.get(line.id) ?? { functional: Decimal6.zero(), translated: Decimal6.zero() };
    placed.set(line.id, { functional: held.functional.add(Decimal6.from(value.functional)),
      translated: held.translated.add(Decimal6.from(value.translated)) });
  };
  const empty = (value: Carried) => Decimal6.from(value.functional).isZero() && Decimal6.from(value.translated).isZero();
  const chosen = (id: string | undefined, what: string) => {
    const line = source.find(l => l.id === id);
    if (!line || sections.get(line.taxonomyCode) !== 'EQUITY')
      throw blocked('Select the equity line that received ' + what + '.');
    return line;
  };
  if (!empty(opening.result)) add(chosen(choice.resultLineId, 'the prior period result'), opening.result);
  else if (choice.resultLineId) throw blocked('The prior period has no result to carry forward.');
  let moved = false;
  for (const prior of opening.equity) {
    if (empty(prior)) continue;
    if (prior.section === 'OCI' && choice.ociLineId) {
      add(chosen(choice.ociLineId, 'the prior other comprehensive income'), prior);
      moved = true;
      continue;
    }
    // Later lines with the same code hold only movements of this period.
    const line = source.find(l => l.taxonomyCode === prior.taxonomyCode && equityLine(l));
    if (!line) throw blocked('Add an equity line for ' + prior.taxonomyCode + ' to the component pack. It had a balance in the prior period.');
    add(line, prior);
  }
  if (choice.ociLineId && !moved) throw blocked('The prior period has no other comprehensive income to carry forward.');
  return placed;
}

// Round each translated line once, then compare it with that same line translated at closing.
// With an opening, each equity line keeps the amount translated in earlier periods and only the
// movement of this period uses a dated rate, so the reserve continues from the approved balance.
export function componentBridge(source: Source[], sections: Map<string, string>, closing: Observation,
  observations: Observation[], selections: Selection[], start: string, opening?: Opening, openingChoice: OpeningChoice = {}) {
  const end = day(closing.rateDate);
  const selected = new Map(selections.map(s => [s.lineId, s]));
  const rates = new Map(observations.map(r => [r.rateType + '/' + day(r.rateDate), r]));
  const closingRate = Decimal6.from(closing.rate.toFixed(6));
  if (closing.rateType !== 'CLOSING' || !closingRate.isPositive() || selected.size !== selections.length ||
    !source.length || new Set(source.map(l => l.id)).size !== source.length)
    throw blocked('A positive closing rate and unique component lines and selections are required.');
  const placed = opening && placeOpening(source, sections, opening, openingChoice);
  const priorClosing = opening && Decimal6.from(opening.closing.rate.toFixed(6));
  let equity = Decimal6.zero(), profit = Decimal6.zero(), carried = Decimal6.zero();
  const lines = source.map(line => {
    const section = sections.get(line.taxonomyCode);
    const standard = translationPurpose(section);
    const choice = selected.get(line.id);
    if (choice?.purpose && standard !== 'AVERAGE')
      throw blocked('Transaction dates are available only for income and expense lines.');
    const amount = Decimal6.from(line.amount), atClosing = amount.multiply(closingRate);
    const balance = opening && standard === 'HISTORICAL'
      ? placed?.get(line.id) ?? { functional: Decimal6.zero(), translated: Decimal6.zero() } : null;
    const movement = balance ? amount.subtract(balance.functional) : amount;
    const unmoved = !!balance && movement.isZero();
    if (unmoved && choice) throw blocked(line.taxonomyCode + ' (' + line.sourceLineReference + ') did not change in this period. Remove its rate.');
    const purpose = unmoved ? 'OPENING' as const : choice?.purpose ?? standard;
    let observation = unmoved && opening ? opening.closing : closing;
    if (purpose !== 'CLOSING' && purpose !== 'OPENING') {
      if (balance && !choice) throw blocked(line.taxonomyCode + ' (' + line.sourceLineReference + ') changed by ' + movement.toString() +
        ' in this period. Select the historical rate of that change.');
      if (!choice?.evidence.trim() || choice.rateDate > end || ((standard === 'AVERAGE' || balance) && choice.rateDate < start))
        throw blocked('Select a valid ' + purpose + ' date and document the policy basis for each applicable line.');
      const rate = rates.get(purpose + '/' + choice.rateDate);
      if (!rate) throw blocked('Missing approved direct ' + purpose + ' rate on ' + choice.rateDate + '.');
      observation = rate;
      selected.delete(line.id);
    }
    const rate = Decimal6.from(observation.rate.toFixed(6));
    if (!rate.isPositive()) throw blocked('Translation rates must be positive.');
    const moved = unmoved ? Decimal6.zero() : movement.multiply(rate);
    const translated = balance ? balance.translated.add(moved) : moved;
    const difference = atClosing.subtract(translated);
    if (balance && priorClosing) {
      carried = carried.add(balance.functional.multiply(closingRate).subtract(balance.functional.multiply(priorClosing)));
      equity = equity.add(movement.multiply(closingRate).subtract(moved));
    } else if (purpose === 'HISTORICAL') equity = equity.add(difference);
    if (standard === 'AVERAGE') profit = profit.add(difference);
    return { ...line, section, purpose, observationId: observation.id, rateDate: day(observation.rateDate),
      rate: rate.toString(), evidence: choice?.evidence ?? null, translated: translated.toString(),
      atClosing: atClosing.toString(), difference: difference.toString(),
      ...(balance && { openingAmount: balance.functional.toString(), openingTranslated: balance.translated.toString(),
        movement: movement.toString() }) };
  });
  if (selected.size) throw blocked('Unexpected rate selection for a closing or unknown source line.');
  const openingReserve = opening ? Decimal6.from(opening.reserve) : Decimal6.zero();
  const movement = carried.add(equity).add(profit), closingReserve = openingReserve.add(movement);
  const functionalTotal = Decimal6.sum(lines.map(l => Decimal6.from(l.amount)));
  // The reserve is built from the exchange differences and is never a balancing figure.
  const translatedTotal = Decimal6.sum(lines.map(l => Decimal6.from(l.translated))).add(closingReserve);
  if (!functionalTotal.isZero() || !translatedTotal.isZero())
    throw blocked('The source and translated component must balance without an unexplained adjustment.');
  return { lines, functionalTotal: functionalTotal.toString(), translatedTotal: translatedTotal.toString(),
    equityDifference: equity.toString(), profitDifference: profit.toString(), openingReserve: openingReserve.toString(),
    ...(opening && { openingDifference: carried.toString() }),
    reserveMovement: movement.toString(), closingReserve: closingReserve.toString() };
}

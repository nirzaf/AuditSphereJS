import { expect, test } from 'bun:test';
import { componentBridge } from '../src/modules/fieldwork/component-bridge.js';
import { Decimal6 } from '../src/platform/decimal6.js';

const start = '2026-01-01';
const closing = { id: 'close', rateType: 'CLOSING', rateDate: new Date('2026-12-31'), rate: Decimal6.from('0.5') };
const historical = { id: 'old', rateType: 'HISTORICAL', rateDate: new Date('2025-03-01'), rate: Decimal6.from('0.7') };
const sections = new Map([['A', 'ASSETS'], ['L', 'LIABILITIES'], ['O', 'OCI'], ['E', 'EXPENSE']]);
const line = (id: string, amount: string) => ({ id, taxonomyCode: id, amount, sourceLineReference: id });
const choice = { lineId: 'O', rateDate: '2025-03-01', evidence: 'Prior issue' };

test('[AC-38] half-even per line and historical OCI explain the reserve without a plug', () => {
  const source = [line('A', '0.000005'), line('O', '-0.000005')];
  const result = componentBridge(source, sections, closing, [historical], [choice], start);
  expect(result.lines.map(l => l.translated)).toEqual(['0.000002', '-0.000004']);
  expect(result.equityDifference).toBe('0.000002');
  expect(result.profitDifference).toBe('0.000000');
  expect(result.reserveMovement).toBe('0.000002');
  expect(result.translatedTotal).toBe('0.000000');
});

test('[AC-38] never absorb unbalanced inputs or closing-rate rounding residuals into CTA', () => {
  const run = (rows: ReturnType<typeof line>[]) => componentBridge(rows, sections, closing, [], [], start);
  expect(() => run([line('L', '-1')])).toThrow(/balance/);
  const three = [line('A', '0.000001'), line('L', '0.000001'), { ...line('L', '-0.000002'), id: 'L2' }];
  expect(() => run(three)).toThrow(/balance/);
  expect(() => run([line('UNKNOWN', '0')])).toThrow(/taxonomy/);
  expect(() => run([line('L', '-1'), line('L', '1')])).toThrow(/unique/);
});

test('[AC-38] historical and average dates and positive rates are mandatory even for zero values', () => {
  const source = [line('O', '0')];
  const run = (rate: typeof historical, date: string) =>
    componentBridge(source, sections, closing, [rate], [{ ...choice, rateDate: date }], start);
  expect(() => run({ ...historical, rate: Decimal6.zero() }, choice.rateDate)).toThrow(/positive/);
  expect(() => run(historical, '2027-01-01')).toThrow(/HISTORICAL/);
  expect(() => componentBridge([line('E', '0')], sections, closing, [{ ...historical, rateType: 'AVERAGE' }],
    [{ ...choice, lineId: 'E' }], start)).toThrow(/AVERAGE/);
});

test('transaction evidence applies only to in-period profit lines and never substitutes a same-day average', () => {
  const tx = { ...historical, id: 'transaction', rateType: 'TRANSACTION', rateDate: new Date(start) };
  const average = { ...tx, id: 'average', rateType: 'AVERAGE', rate: Decimal6.from('0.6') };
  const selected = { lineId: 'E', purpose: 'TRANSACTION' as const, rateDate: start, evidence: 'Invoice on period start' };
  const source = [line('A', '-1'), line('E', '1')];
  const result = componentBridge(source, sections, closing, [average, tx], [selected], start);
  expect(result.lines[1]?.observationId).toBe(tx.id);
  expect(result.profitDifference).toBe('-0.200000');
  expect(result.translatedTotal).toBe('0.000000');
  expect(() => componentBridge(source, sections, closing, [average], [selected], start)).toThrow(/TRANSACTION/);
  expect(() => componentBridge(source, sections, closing, [tx], [{ ...selected, evidence: ' ' }], start)).toThrow(/TRANSACTION/);
  expect(() => componentBridge(source, sections, closing, [tx], [selected], '2026-01-02')).toThrow(/TRANSACTION/);
  expect(() => componentBridge([line('O', '0')], sections, closing, [tx], [{ ...selected, lineId: 'O' }], start)).toThrow(/income/);
});

const equity = new Map([['CASH', 'ASSETS'], ['CAP', 'EQUITY'], ['RE', 'EQUITY'], ['FV', 'OCI'], ['SALES', 'INCOME']]);
const rate = (id: string, rateType: string, date: string, value: string) =>
  ({ id, rateType, rateDate: new Date(date), rate: Decimal6.from(value) });
const firstClose = rate('close-1', 'CLOSING', '2026-12-31', '4.00');
const secondClose = rate('close-2', 'CLOSING', '2027-12-31', '4.20');
const issued = rate('issue', 'HISTORICAL', '2026-01-01', '3.80');
const secondYear = '2027-01-01';
// Year one: capital 1,000 at 3.80, profit 200 at 3.90 and fair value gains 50 at 3.95, closing at 4.00.
function yearOne() {
  const result = componentBridge([line('CASH', '1250'), line('CAP', '-1000'), line('FV', '-50'), line('SALES', '-200')], equity,
    firstClose, [issued, rate('gain', 'HISTORICAL', '2026-06-30', '3.95'), rate('avg-1', 'AVERAGE', '2026-12-31', '3.90')], [
      { lineId: 'CAP', rateDate: '2026-01-01', evidence: 'Issue' }, { lineId: 'FV', rateDate: '2026-06-30', evidence: 'Valuation' },
      { lineId: 'SALES', rateDate: '2026-12-31', evidence: 'Average' }], start);
  const carried = (code: string) => result.lines.filter(l => l.taxonomyCode === code).map(l => ({ taxonomyCode: code,
    section: l.section ?? '', functional: l.amount, translated: l.translated }));
  const sales = result.lines.find(l => l.id === 'SALES')!;
  return { result, opening: { reserve: result.closingReserve, closing: firstClose, equity: [...carried('CAP'), ...carried('FV')],
    result: { functional: sales.amount, translated: sales.translated } } };
}
const yearTwoRates = [rate('dividend', 'HISTORICAL', '2027-05-01', '4.10'), rate('avg-2', 'AVERAGE', '2027-12-31', '4.10'), issued];
const yearTwoLines = [line('CASH', '1450'), line('CAP', '-1000'), line('RE', '-120'), line('FV', '-50'), line('SALES', '-280')];
const yearTwoChoices = [{ lineId: 'RE', rateDate: '2027-05-01', evidence: 'Dividend of 80' },
  { lineId: 'SALES', rateDate: '2027-12-31', evidence: 'Average' }];

test('[AC-38] the reserve of a foreign component continues from the approved prior period', () => {
  const { result: first, opening } = yearOne();
  // 1,000 x 0.20 + 50 x 0.05 + 200 x 0.10, as a credit.
  expect(first.closingReserve).toBe('-222.500000');
  const second = componentBridge(yearTwoLines, equity, secondClose, yearTwoRates, yearTwoChoices, secondYear, opening, { resultLineId: 'RE' });
  const row = (id: string) => second.lines.find(l => l.id === id);
  // Capital and fair value gains keep their earlier amounts. Retained earnings take last year's profit less the dividend.
  expect(row('CAP')).toMatchObject({ purpose: 'OPENING', translated: '-3800.000000', evidence: null, observationId: 'close-1', movement: '0.000000' });
  expect(row('FV')).toMatchObject({ purpose: 'OPENING', translated: '-197.500000' });
  expect(row('RE')).toMatchObject({ purpose: 'HISTORICAL', openingAmount: '-200.000000', openingTranslated: '-780.000000',
    movement: '80.000000', translated: '-452.000000' });
  // Opening net assets 1,250 x 0.20, dividend 80 x 0.10, profit 280 x 0.10.
  expect([second.openingReserve, second.openingDifference, second.equityDifference, second.profitDifference]).toEqual(
    ['-222.500000', '-250.000000', '8.000000', '-28.000000']);
  expect([second.reserveMovement, second.closingReserve, second.translatedTotal]).toEqual(['-270.000000', '-492.500000', '0.000000']);
  // Independent proof: closing net assets at closing less equity and profit at their own rates.
  const of = (amount: string, at: string) => [Decimal6.from(amount), Decimal6.from(at)] as const;
  expect(Decimal6.sumProducts([of('1450', '4.2'), of('-1000', '3.8'), of('-50', '3.95'), of('-200', '3.9'), of('80', '4.1'),
    of('-280', '4.1')]).toString()).toBe('492.500000');
});

test('[AC-38] a carried opening is complete, placed once and changes only at a rate of this period', () => {
  const { opening } = yearOne();
  const run = (rows = yearTwoLines, choices = yearTwoChoices, where: { resultLineId?: string; ociLineId?: string } = { resultLineId: 'RE' }) =>
    componentBridge(rows, equity, secondClose, yearTwoRates, choices, secondYear, opening, where);
  expect(() => run(yearTwoLines, yearTwoChoices, {})).toThrow(/prior period result/);
  expect(() => run(yearTwoLines, yearTwoChoices, { resultLineId: 'SALES' })).toThrow(/prior period result/);
  expect(() => run(yearTwoLines, yearTwoChoices, { resultLineId: 'FV' })).toThrow(/prior period result/);
  expect(() => run(yearTwoLines, yearTwoChoices.slice(1))).toThrow(/RE \(RE\) changed by 80\.000000/);
  expect(() => run(yearTwoLines, [...yearTwoChoices, { lineId: 'CAP', rateDate: '2026-01-01', evidence: 'Issue' }])).toThrow(/did not change/);
  expect(() => run(yearTwoLines, [{ ...yearTwoChoices[0]!, rateDate: '2026-01-01' }, yearTwoChoices[1]!])).toThrow(/HISTORICAL/);
  expect(() => run(yearTwoLines.filter(l => l.id !== 'FV').map(l => l.id === 'RE' ? { ...l, amount: '-170' } : l))).toThrow(/equity line for FV/);
  // Prior other comprehensive income can move to an equity line; the FV line then holds this year's gains only.
  const moved = run(yearTwoLines.map(l => l.id === 'RE' ? { ...l, amount: '-170' } : l.id === 'FV' ? { ...l, amount: '0' } : l),
    yearTwoChoices, { resultLineId: 'RE', ociLineId: 'RE' });
  expect(moved.closingReserve).toBe('-492.500000');
  expect(moved.lines.find(l => l.id === 'RE')).toMatchObject({ openingAmount: '-250.000000', openingTranslated: '-977.500000' });
  // A second line with the same code holds a movement, and does not receive the opening again.
  const split = run([...yearTwoLines.map(l => l.id === 'CASH' ? { ...l, amount: '1550' } : l), { ...line('CAP', '-100'), id: 'CAP-2' }],
    [...yearTwoChoices, { lineId: 'CAP-2', rateDate: '2027-05-01', evidence: 'New shares' }]);
  expect(split.lines.find(l => l.id === 'CAP-2')).toMatchObject({ openingAmount: '0.000000', translated: '-410.000000' });
  expect(split.closingReserve).toBe('-502.500000');
  const without = { ...opening, result: { functional: '0.000000', translated: '0.000000' } };
  expect(() => componentBridge(yearTwoLines, equity, secondClose, yearTwoRates, yearTwoChoices, secondYear, without, { resultLineId: 'RE' })).toThrow(/no result/);
});

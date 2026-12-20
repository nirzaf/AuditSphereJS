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

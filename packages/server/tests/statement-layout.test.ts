import { layoutInputLimit, layoutSaveJson } from '@auditsphere/contracts/layout-receipt';
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { Decimal6 } from '../src/platform/decimal6.js';
import { evaluateLayout, layoutHash, layoutLines, presentationReady, validateLayout } from '../src/modules/reporting/statement-layout.js';

const cash = { lineCode: 'cash', label: 'Cash', order: 1, section: 'financial_position', kind: 'mapped_taxonomy_balance', taxonomyNodeCode: 'A' };
const liabilities = { ...cash, lineCode: 'L', order: 2, taxonomyNodeCode: 'B', displaySign: 'INVERTED' };
const total = { ...cash, lineCode: 'T', order: 3, kind: 'SUM_CHILD_LINES', taxonomyNodeCode: null, childLineCodes: ['cash', 'L'] };
const ratio = { ...cash, lineCode: 'R', order: 4, kind: 'RATIO', referencedLineCodes: ['cash'], denominatorLineCode: 'L' };
const codes = (rows: unknown[]) => validateLayout(layoutLines.parse(rows)).map(e => e.code);

test('statement layouts distinguish unsupported definitions, repairable references and duplicate contributions', () => {
  assert.throws(() => layoutLines.parse([]));
  assert.throws(() => layoutLines.parse(Array(501).fill(cash)));
  assert.throws(() => layoutLines.parse([{ ...cash, displaySign: 'CUSTOM' }]));
  assert.deepEqual(codes([cash, cash]), ['layout.duplicate-code', 'layout.duplicate-order']);
  assert.deepEqual(codes([cash, total]), ['line.unknown-child']);
  assert.deepEqual(codes([cash, { ...ratio, denominatorLineCode: 'R' }]), ['line.cycle']);
  assert.deepEqual(codes([cash, liabilities, total, { ...total, lineCode: 'ALL', order: 4, childLineCodes: ['T', 'CASH'] }]),
    ['line.double-count']);
  assert.deepEqual(codes([cash, liabilities, { ...ratio, referencedLineCodes: ['CASH', 'L'] }]), ['line.numerator-count']);
  assert.deepEqual(codes([cash, liabilities, total, ratio]), []);
  assert.equal(presentationReady(layoutLines.parse([cash, liabilities, total, ratio])), false);
  assert.equal(presentationReady(layoutLines.parse([{ ...cash, section: 'NOTES' }])), false);
});

test('layout digest retains every reviewed field and is stable across normalization and JSONB key order', () => {
  const lines = layoutLines.parse([cash, liabilities, total, ratio]);
  const digest = layoutHash(lines);
  assert.equal(layoutHash(layoutLines.parse([ratio, total, liabilities, { ...cash, lineCode: ' CASH ' }])), digest);
  for (const patch of [{ label: 'Retitled' }, { isSubtotal: true }, { zeroDenominatorYieldsZero: true }])
    assert.notEqual(layoutHash(layoutLines.parse([cash, liabilities, total, { ...ratio, ...patch }])), digest);
});

test('canonical amounts preserve signed totals, signed ratios, presentation and explicit divide-by-zero policy', () => {
  const diff = { ...total, kind: 'TOTAL_REFERENCED_LINES', childLineCodes: null,
    referencedLineCodes: ['L', 'CASH'], operations: ['ADD', 'SUBTRACT'], displaySign: 'ABSOLUTE' };
  const lines = layoutLines.parse([cash, liabilities, diff, ratio]);
  const balances = new Map([['A', Decimal6.from('1')], ['B', Decimal6.from('-6')]]);
  assert.deepEqual(evaluateLayout(lines, balances).map(l => [l.canonical, l.display]),
    [['1.000000', '1.000000'], ['-6.000000', '6.000000'], ['-7.000000', '7.000000'], ['-0.166667', '-0.166667']]);
  assert.throws(() => evaluateLayout(lines, new Map()), /zero denominator/);
  assert.equal(evaluateLayout(layoutLines.parse([cash, liabilities, { ...ratio, zeroDenominatorYieldsZero: true }]), new Map()).at(-1)?.canonical, '0.000000');
  assert.equal(Decimal6.from('0.000005').divide(Decimal6.from('-2')).toFixed(), '-0.000002');
});

test('repeated subtotal paths remain bounded for the full 500-line draft', () => {
  const rows: unknown[] = [cash];
  for (let i = 1; i < 500; i++) {
    const child = i === 1 ? 'cash' : String(i - 1);
    rows.push({ ...total, lineCode: String(i), order: i + 1, childLineCodes: [child, child] });
  }
  assert.equal(codes(rows).length, 499);
});

test('receipt replay preserves legacy bytes and restores all optional layout semantics at 500 lines', () => {
  const input = { layoutVersionId: null, expectedLayoutHash: null, reviewed: true,
    draft: { supersedesLayoutId: null, lines: layoutLines.parse([cash, liabilities, total, {
      ...ratio, operations: ['ADD'], zeroDenominatorYieldsZero: true, isSubtotal: true,
    }]) } };
  const full = () => JSON.stringify({ action: 'SAVE', input });
  assert.equal(layoutSaveJson(input), full());
  const padding = Array.from({ length: 496 }, (_, i) => ({ ...cash, lineCode: 'X' + i, order: i + 5,
    label: 'رصيد ' + i, taxonomyNodeCode: 'T' + i }));
  input.draft.lines = layoutLines.parse([...input.draft.lines, ...padding]);
  assert.ok(full().length > layoutInputLimit);
  const saved = layoutSaveJson(input);
  assert.ok(saved.length <= layoutInputLimit);
  const restored = JSON.parse(saved).input;
  restored.draft.lines = layoutLines.parse(restored.draft.lines);
  assert.deepEqual(restored, input);
  assert.equal(layoutHash(restored.draft.lines), layoutHash(input.draft.lines));
  assert.equal(layoutSaveJson(restored), saved);
  assert.throws(() => layoutLines.parse([...input.draft.lines, cash]));
  const large = input.draft.lines.map(line => ({ ...line, label: 'x'.repeat(300) }));
  assert.ok(layoutSaveJson({ draft: { lines: large } }).length > layoutInputLimit);
});

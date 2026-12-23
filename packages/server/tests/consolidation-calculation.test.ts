import { test, expect } from 'bun:test';
import { calculateGroup, reportLines, type Balance, type Elimination } from '../src/modules/fieldwork/consolidation-calculation.js';

const id = (n: number) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const scope = { reportingCurrency: 'QAR', method: 'FULLY_OWNED_SAME_CURRENCY', openingBasis: 'INITIAL_CONSOLIDATION', groupRevision: 4 };
const ar: Balance = { componentId: id(1), sourceLineId: id(11), taxonomyCode: 'AR', amount: '1200.123456', currency: 'QAR',
  packageHash: 'a'.repeat(64), periodBasis: 'H1', taxonomyVersion: 'T1', mappingVersion: 'M1' };
const ap = { ...ar, componentId: id(2), sourceLineId: id(12), taxonomyCode: 'AP', amount: '-1200.123456', packageHash: 'b'.repeat(64) };
const seller: Elimination = { id: id(3), kind: 'RECEIVABLE_PAYABLE', currency: 'QAR', journalId: null,
  intercompanyMatchId: id(3), side: 'SELLER', taxonomyCode: 'AR', amount: '-1200.000000' };
const journal: Elimination = { ...seller, id: id(4), kind: 'GROUP_JOURNAL', journalId: id(6), intercompanyMatchId: null,
  side: '', amount: '-0.123456' };
const adjustments: Elimination[] = [seller, { ...seller, side: 'BUYER', taxonomyCode: 'AP', amount: '1200.000000' },
  journal, { ...journal, id: id(5), taxonomyCode: 'AP', amount: '0.123456' }];

test('matches the .NET consolidation manifest and signed totals at a4bbafa0', () => {
  const run = calculateGroup(scope, [ar, ap], adjustments);
  expect(run.runHash).toBe('136139f9733a2721919113338db773a8a568fe11327f3cb1f5e28bdfcf5e6156');
  expect(calculateGroup(scope, [ap, ar], [...adjustments].reverse()).runHash).toBe(run.runHash);
  expect(calculateGroup({ ...scope, groupRevision: 5 }, [ar, ap], adjustments).runHash).not.toBe(run.runHash);
  expect(calculateGroup(scope, [{ ...ar, packageHash: 'c'.repeat(64) }, ap], adjustments).runHash).not.toBe(run.runHash);
  const rows = reportLines(run.lines, new Map([[id(1), 'A'], [id(2), 'B']]));
  expect(rows.map(r => r.consolidatedAmount)).toEqual(['1200.123456', '-1200.123456', '1200.123456', '-1200.123456']);
});

test('blocks ambiguous, duplicate, unbalanced and unsupported inputs', () => {
  for (const patch of [{ amount: '1200.1234561' }, { amount: '1200.123455' }, { currency: 'USD' }, { taxonomyCode: 'a|b' }])
    expect(() => calculateGroup(scope, [{ ...ar, ...patch }, ap], adjustments)).toThrow();
  expect(() => calculateGroup(scope, [ar, ap, ar, ap], [])).toThrow();
  expect(() => calculateGroup(scope, [ar, ap], [...adjustments, ...adjustments])).toThrow();
  expect(() => calculateGroup(scope, [], [])).toThrow();
  expect(() => calculateGroup({ ...scope, method: 'FX' }, [ar, ap], [])).toThrow();
});

test('[AC-38] translated runs bind approved rate evidence even for a zero reserve', () => {
  const translated = { ...scope, method: 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1' };
  const translation = { digest: 'd'.repeat(64), fromCurrency: 'USD', observationId: id(21),
    rateDate: '2026-06-30', rate: '3.640000', purpose: 'CLOSING' };
  const rows = [ar, ap].map(row => ({ ...row, translation }));
  const base = calculateGroup(translated, rows, []);
  const sameComponent = { ...ap, componentId: ar.componentId, packageHash: ar.packageHash };
  const otherRate = { ...translation, observationId: id(22), purpose: 'AVERAGE', rate: '3.630000' };
  const first = { ...ar, translation };
  expect(calculateGroup(translated, [first, { ...sameComponent, translation: otherRate }], []).signedTotal).toBe('0.000000');
  for (const second of [sameComponent, { ...sameComponent, translation: { ...otherRate, digest: 'e'.repeat(64) } },
    { ...sameComponent, translation: { ...otherRate, fromCurrency: 'EUR' } }]) {
    expect(() => calculateGroup(translated, [first, second], [])).toThrow(/translation/);
    expect(() => calculateGroup(translated, [second, first], [])).toThrow(/translation/);
  }
  expect(calculateGroup(translated, [first, { ...ap, translation: { ...otherRate, digest: 'e'.repeat(64) } }], []).signedTotal).toBe('0.000000');
  const prior = { ...translated, openingBasis: 'APPROVED_PRIOR_SCOPE', priorScopeVersionId: id(10), openingRunHash: 'a'.repeat(64) };
  const carried = calculateGroup(prior, rows, []);
  expect(carried.engineVersion).toBe('auditsphere.consolidation-engine.fx.opening.v1');
  expect(carried.runHash).not.toBe(base.runHash);
  expect(carried.lines).toEqual(base.lines);
  expect(calculateGroup({ ...prior, openingRunHash: 'b'.repeat(64) }, rows, []).runHash).not.toBe(carried.runHash);
  expect(() => calculateGroup({ ...prior, openingRunHash: null }, rows, [])).toThrow(/opening/);
  expect(base.signedTotal).toBe('0.000000');
  expect(calculateGroup(translated, [...rows].reverse(), []).runHash).toBe(base.runHash);
  for (const patch of [{ observationId: id(22) }, { digest: 'e'.repeat(64) }, { rate: '3.640001' }]) {
    const changed = rows.map(row => ({ ...row, translation: { ...translation, ...patch } }));
    expect(calculateGroup(translated, changed, []).runHash).not.toBe(base.runHash);
  }
  expect(() => calculateGroup(scope, rows, [])).toThrow();
  expect(() => calculateGroup(translated, [ar, ap], [])).toThrow();
  for (const patch of [{ rate: '0.000000' }, { purpose: 'INVERSE' }, { fromCurrency: 'QAR' }, { digest: '' }])
    expect(() => calculateGroup(translated, [{ ...ar, translation: { ...translation, ...patch } }, ap], [])).toThrow();
});

test('approved domestic opening binds prior scope and run without rebooking old eliminations', () => {
  const opening = { ...scope, openingBasis: 'APPROVED_PRIOR_SCOPE', priorScopeVersionId: id(9), openingRunHash: 'c'.repeat(64) };
  const calculate = (basis: typeof opening) => calculateGroup(basis, [ar, ap], []);
  const result = calculate(opening);
  expect(result.lines).toEqual([ar, ap]);
  expect(result.inputManifest.split('\n')[5]).toBe('PRIOR|' + id(9) + '|' + opening.openingRunHash);
  expect(calculate({ ...opening, openingRunHash: 'd'.repeat(64) }).runHash).not.toBe(result.runHash);
  expect(calculate({ ...opening, priorScopeVersionId: id(8) }).runHash).not.toBe(result.runHash);
  expect(() => calculate({ ...opening, openingRunHash: '' })).toThrow(/opening/);
  expect(() => calculate({ ...opening, openingBasis: 'INITIAL_CONSOLIDATION' })).toThrow(/opening/);
});

test('reports distinct component identities even when their labels or the adjustment label are shared', () => {
  const sameCode = { ...ap, taxonomyCode: 'AR' };
  const more = { ...ar, sourceLineId: id(17), amount: '0.000001' };
  const distinct = { ...sameCode, componentId: id(8), sourceLineId: id(18), amount: '2.000000' };
  const names = new Map([[id(1), 'Shared name'], [id(2), 'Shared name'], [id(8), 'Group-only adjustment']]);
  const input = [ar, sameCode, more, distinct, seller];
  const rows = reportLines(input, names);
  expect(rows.map(l => [l.component, l.componentAmount, l.eliminationAmount])).toEqual([
    ['Group-only adjustment', '0.000000', '-1200.000000'],
    [`Group-only adjustment [component ${id(8)}]`, '2.000000', '0.000000'],
    [`Shared name [component ${id(1)}]`, '1200.123457', '0.000000'],
    [`Shared name [component ${id(2)}]`, '-1200.123456', '0.000000'],
  ]);
  expect(reportLines([...input].reverse(), new Map([...names].reverse()))).toEqual(rows);
  expect(() => reportLines([ar], new Map([[id(1), '']]))).toThrow('Missing component name.');
});

test('[AC-38] a rate observation retains one identity and one calendar date across components', () => {
  const translated = { ...scope, method: 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1' };
  const fx = { digest: 'a'.repeat(64), fromCurrency: 'USD', observationId: id(21),
    rateDate: '2024-02-29', rate: '3.640000', purpose: 'CLOSING' };
  const first = { ...ar, translation: fx };
  const second = { ...ap, translation: { ...fx, digest: 'b'.repeat(64) } };
  expect(calculateGroup(translated, [first, second], []).signedTotal).toBe('0.000000');
  for (const patch of [{ rate: '3.640001' }, { purpose: 'AVERAGE' }, { rateDate: '2024-02-28' },
    { fromCurrency: 'EUR' }, { observationId: id(22) }]) {
    const changed = { ...second, translation: { ...second.translation, ...patch } };
    expect(() => calculateGroup(translated, [first, changed], [])).toThrow(/observation/);
    expect(() => calculateGroup(translated, [changed, first], [])).toThrow(/observation/);
  }
  for (const patch of [{ rateDate: '2025-02-29' }, { rateDate: '2024-02-30' }, { observationId: id(0) }, { observationId: 'missing' }])
    expect(() => calculateGroup(translated, [{ ...ar, translation: { ...fx, ...patch } }, ap], [])).toThrow(/translation/);
});

test('[AC-37] overall balance cannot conceal incomplete or inconsistent match pairs', () => {
  const buyer = adjustments[1]!;
  const otherSeller = { ...seller, id: id(7), intercompanyMatchId: id(7) };
  const otherBuyer = { ...buyer, id: id(7), intercompanyMatchId: id(7) };
  for (const lines of [
    [seller, otherBuyer],
    [seller, { ...buyer, kind: 'DIVIDEND' }],
    [seller, { ...buyer, amount: '1200.000001' }, otherSeller, { ...otherBuyer, amount: '1199.999999' }],
  ]) {
    for (const order of [lines, [...lines].reverse()])
      expect(() => calculateGroup(scope, [ar, ap], order)).toThrow(/match pair/);
  }
  const matchId = 'abcdefab-0000-4000-8000-000000000001';
  const repeated = [matchId, matchId.toUpperCase()].flatMap(value =>
    [seller, buyer].map(line => ({ ...line, id: value, intercompanyMatchId: value })));
  expect(() => calculateGroup(scope, [ar, ap], repeated)).toThrow(/duplicate elimination/);
  const zero = [buyer, seller].map(line => ({ ...line, amount: '0.000000' }));
  expect(calculateGroup(scope, [ar, ap], zero).signedTotal).toBe('0.000000');
  expect(calculateGroup(scope, [ar, ap], [otherBuyer, seller, buyer, otherSeller]).signedTotal).toBe('0.000000');
});

test('[AC-38] UUID spelling cannot duplicate a source or split one component across translation approvals', () => {
  const componentId = 'abcdefab-0000-4000-8000-000000000001';
  const sourceLineId = 'abcdefab-0000-4000-8000-000000000002';
  const first = { ...ar, componentId, sourceLineId };
  const second = { ...first, amount: ap.amount, sourceLineId: sourceLineId.toUpperCase() };
  expect(() => calculateGroup(scope, [first, second], [])).toThrow(/unique source/);
  expect(() => calculateGroup(scope, [first, { ...second, componentId: componentId.toUpperCase() }], [])).toThrow(/unique source/);
  expect(calculateGroup(scope, [first, { ...second, componentId: ap.componentId }], []).signedTotal).toBe('0.000000');

  const translation = { digest: 'a'.repeat(64), fromCurrency: 'USD', observationId: id(21),
    rateDate: '2026-12-31', rate: '3.640000', purpose: 'CLOSING' };
  const foreign = { ...scope, method: 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1' };
  expect(() => calculateGroup(foreign, [{ ...first, translation }, { ...second, componentId: componentId.toUpperCase(),
    sourceLineId: ap.sourceLineId, translation: { ...translation, digest: 'b'.repeat(64) } }], [])).toThrow(/translation/);
});

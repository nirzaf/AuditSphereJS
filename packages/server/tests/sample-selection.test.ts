import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkStrata, decimalText, drawGroup, drawSample, evaluateSample, monetaryUnit, systematic, toMicro, type Stratum, type Unit } from '../src/modules/fieldwork/sample-selection.js';

// Hand-calculated in 2026-10, independent of this code.
const golden = JSON.parse(readFileSync('docs/decisions/T003-methodology-golden.json', 'utf8')).sampling;
const units = (rows: [string, string][]): Unit[] => rows.map(([id, amount]) => ({ id, amount: toMicro(amount) }));
const ids = (rows: { id: string }[]) => rows.map(row => row.id);
const plain = (count: number, amount = '1') => units(Array.from({ length: count }, (_, index) => [`u${index}`, amount]));

describe('samples of ledger entries', () => {
  it('draws the hand-calculated monetary unit sample and leaves out credits and zeros', () => {
    const { population, interval, expectedSelectedIds, expectedSelectedAbsoluteTotal, expectedEligibleDebitTotal } = golden.mus;
    const sample = drawSample(units(population), 'DEBIT', { method: 'MONETARY_UNIT', interval: toMicro(interval) }, 'any');
    expect(ids(sample.items)).toEqual(expectedSelectedIds);
    expect([sample.eligibleTotal, sample.items.reduce((total, item) => total + item.amount, 0n)]).toEqual([toMicro(expectedEligibleDebitTotal), toMicro(expectedSelectedAbsoluteTotal)]);
    expect([sample.opposite, sample.zero, sample.populationCount]).toEqual([{ count: 1, total: toMicro('-250') }, 1, 12]);
    expect(sample.items.find(item => item.id === 'row-04')!.reason).toBe('Larger than one interval, always tested');
    // The credit side is its own population.
    expect(ids(drawSample(units(population), 'CREDIT', { method: 'MONETARY_UNIT', interval: toMicro('100') }, 'any').items)).toEqual(['credit-01']);
    expect(() => monetaryUnit(units([['a', '1']]), 0n)).toThrow('greater than zero');
    expect(() => drawSample(units([['a', '5']]), 'DEBIT', { method: 'MONETARY_UNIT', interval: toMicro('6') }, 'any')).toThrow('nothing would be tested');
  });

  it('draws the hand-calculated systematic sample and refuses impossible sizes', () => {
    const { orderedIds, sampleSize, start, expectedSelectedIds } = golden.systematicRandom;
    const rows = units(orderedIds.map((id: string) => [id, '1']));
    expect(ids(systematic(rows, sampleSize, toMicro(start)))).toEqual(expectedSelectedIds);
    expect(ids(systematic(rows, 10, 0n))).toEqual(orderedIds);
    for (const size of [0, 11]) expect(() => drawSample(rows, 'DEBIT', { method: 'SYSTEMATIC', size }, 'any')).toThrow('between 1 and 10');
    expect(() => systematic(rows, 3, toMicro('3.333334'))).toThrow('first interval');
    expect(() => drawSample([], 'DEBIT', { method: 'SYSTEMATIC', size: 1 }, 'any')).toThrow('no entries');
    // Any start of the first interval gives different items, and the same data give the same ones.
    const many = plain(997), draw = (seed: string) => drawSample(many, 'DEBIT', { method: 'SYSTEMATIC', size: 60 }, seed);
    expect(new Set(ids(draw('a').items)).size).toBe(60);
    expect(draw('a')).toEqual(draw('a'));
    expect(ids(draw('a').items)).not.toEqual(ids(draw('b').items));
  });

  it('draws the hand-calculated groups and refuses gaps and overlaps', () => {
    for (const { populationIds, sampleSize, seed, expectedSelectedIds } of golden.stratifiedAttribute.strata)
      expect(ids(drawGroup(units(populationIds.map((id: string) => [id, '1'])), sampleSize ?? null, BigInt(seed ?? 0)))).toEqual(expectedSelectedIds);
    const group = (name: string, from: string, below: string | null, size: number | null = 2): Stratum => ({ name, from: toMicro(from), below: below === null ? null : toMicro(below), size });
    const strata = [group('Large', '100', null, null), group('Small', '0', '100')];
    const rows = units([['a', '99.999999'], ['b', '100'], ['c', '5'], ['d', '250'], ['e', '7'], ['f', '-3']]);
    const sample = drawSample(rows, 'DEBIT', { method: 'STRATIFIED', strata }, 'any');
    expect(sample.strata.map(row => [row.name, row.count, row.selected])).toEqual([['Small', 3, 2], ['Large', 2, 2]]);
    expect(sample.strata.reduce((total, row) => total + row.count, 0)).toBe(sample.eligibleCount);
    expect(sample.items.filter(item => item.stratum === 'Large').map(item => item.id)).toEqual(['b', 'd']);
    for (const [wrong, message] of [[[group('A', '0', '50'), group('B', '60', null)], 'gap'], [[group('A', '0', '60'), group('B', '50', null)], 'overlap'], [[group('A', '0', null), group('B', '50', null)], 'overlap'],
      [[group('A', '1', null)], 'starts at 0'], [[group('A', '0', '50')], 'no upper end'], [[group('A', '0', '50'), group('A', '50', null)], 'own name'], [[], 'own name']] as const)
      expect(() => checkStrata(wrong)).toThrow(message);
  });

  it('projects what the sample found', () => {
    const item = (amount: string, audited: string | null, stratum: string | null = null) => ({ amount: toMicro(amount), audited: audited === null ? null : toMicro(audited), deviation: audited !== null, stratum });
    // 40 of 200 is wrong, so a fifth of the interval of 1,000. The unit of 1,500 stands for itself.
    const monetary = evaluateSample({ method: 'MONETARY_UNIT', interval: toMicro('1000') }, toMicro('20000'), [item('200', '160'), item('1500', '1400'), item('300', null)]);
    expect([monetary.known, monetary.projected, monetary.deviations].map(value => typeof value === 'bigint' ? decimalText(value) : value)).toEqual(['140', '300', 1 + 1]);
    // 10 of 400 tested, of 10,000 in all.
    expect(decimalText(evaluateSample({ method: 'SYSTEMATIC', size: 2 }, toMicro('10000'), [item('100', '90'), item('300', null)]).projected!)).toBe('250');
    // Understatements reduce the net estimate and are not hidden.
    expect(decimalText(evaluateSample({ method: 'SYSTEMATIC', size: 1 }, toMicro('300'), [item('100', '101')]).projected!)).toBe('-3');
    const strata: Stratum[] = [{ name: 'A', from: 0n, below: null, size: 3 }];
    const attributes = evaluateSample({ method: 'STRATIFIED', strata }, toMicro('9'), [item('1', '0', 'A'), item('1', null, 'A'), item('1', null, 'A')]);
    expect([attributes.projected, attributes.strata]).toEqual([null, [{ name: 'A', tested: 3, deviations: 1, ratePercent: '33.333333' }]]);
  });

  it('keeps six decimals', () => {
    for (const text of ['0', '1', '-1.5', '0.000001', '99999999999999.999999']) expect(decimalText(toMicro(text))).toBe(text);
    for (const text of ['', '1e3', '1.0000001', '1,5']) expect(() => toMicro(text)).toThrow();
  });
});

import { createHash } from 'node:crypto';
import { drawIndexesFrom } from './sampling.js';

/**
 * How a sample is drawn and what it shows (docs/decisions/T003-methodology-defaults.md, D06). The hand-calculated examples of that
 * record are the test. Amounts are whole millionths, so nothing is rounded on the way.
 */
export const sampleMethods = ['MONETARY_UNIT', 'SYSTEMATIC', 'STRATIFIED'] as const;
export type SampleMethod = (typeof sampleMethods)[number];
export type Unit = { id: string; amount: bigint };
/** A stratum holds the units from `from` up to, but not including, `below`. Without `below` it is open upwards. Without `size` every unit is tested. */
export type Stratum = { name: string; from: bigint; below: bigint | null; size: number | null };
export type SamplePlan = { method: 'MONETARY_UNIT'; interval: bigint } | { method: 'SYSTEMATIC'; size: number } | { method: 'STRATIFIED'; strata: readonly Stratum[] };
export type Selected = { id: string; amount: bigint; stratum: string | null; reason: string };
export type Selection = {
  populationCount: number; eligibleCount: number; eligibleTotal: bigint;
  /** Units that the method leaves out. They are named and never netted against the others. */
  opposite: { count: number; total: bigint }; zero: number;
  start: string | null; seed: string; items: Selected[];
  strata: { name: string; count: number; total: bigint; selected: number }[];
};

export class SamplePlanError extends Error {}
const MICRO = 1_000_000n;
const abs = (value: bigint) => value < 0n ? -value : value;
const sum = (rows: readonly { amount: bigint }[]) => rows.reduce((total, row) => total + row.amount, 0n);
/** At most six decimals, without trailing zeros. */
export const decimalText = (value: bigint) => {
  const digits = abs(value).toString().padStart(7, '0'), fraction = digits.slice(-6).replace(/0+$/, '');
  return (value < 0n ? '-' : '') + digits.slice(0, -6) + (fraction && `.${fraction}`);
};
export const toMicro = (text: string) => {
  const match = /^(-?)(\d{1,14})(?:\.(\d{1,6}))?$/.exec(text);
  if (!match) throw new SamplePlanError('An amount has at most six decimals.');
  const value = BigInt(match[2]!) * MICRO + BigInt((match[3] ?? '').padEnd(6, '0'));
  return match[1] ? -value : value;
};

/** The chance follows from the data and the plan. Nobody chooses it, and the same data and plan always give the same sample. */
export const sampleSeed = (...parts: readonly string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const seedNumber = (seed: string, part = '') => BigInt('0x' + createHash('sha256').update(seed + part).digest('hex'));

/** The unit that contains each full interval of the running total is tested. A unit of at least one interval is therefore always tested. */
export function monetaryUnit(units: readonly Unit[], interval: bigint): Selected[] {
  if (interval <= 0n) throw new SamplePlanError('The interval must be greater than zero.');
  const items: Selected[] = [];
  let total = 0n;
  for (const unit of units) {
    const before = total / interval;
    total += unit.amount;
    const crossings = total / interval - before;
    if (crossings > 0n) items.push({ ...unit, stratum: null, reason: unit.amount >= interval ? 'Larger than one interval, always tested'
      : `Contains amount ${decimalText((before + 1n) * interval)} of the running total` });
  }
  return items;
}

/** Positions floor(start + k × N/n). The start lies in the first interval and has six decimals. */
export function systematic(units: readonly Unit[], size: number, start: bigint): Selected[] {
  const count = BigInt(units.length), n = BigInt(size);
  if (size < 1 || size > units.length) throw new SamplePlanError(`Choose between 1 and ${units.length} items.`);
  if (start < 0n || start * n >= count * MICRO) throw new SamplePlanError('The start must lie in the first interval.');
  return Array.from({ length: size }, (_, k) => {
    const position = Number((start * n + BigInt(k) * count * MICRO) / (MICRO * n));
    return { ...units[position]!, stratum: null, reason: `Item ${position + 1} of ${units.length}` };
  });
}

/** Strata cover every unit once. A gap or an overlap is refused before anything is drawn. */
export function checkStrata(strata: readonly Stratum[]) {
  if (!strata.length || new Set(strata.map(stratum => stratum.name)).size !== strata.length) throw new SamplePlanError('Give every group its own name.');
  const ordered = [...strata].sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0);
  if (ordered[0]!.from !== 0n) throw new SamplePlanError('The first group starts at 0, otherwise small amounts are in no group.');
  ordered.forEach((stratum, index) => {
    const next = ordered[index + 1];
    if (stratum.below !== null && stratum.below <= stratum.from) throw new SamplePlanError(`Group "${stratum.name}" ends before it starts.`);
    if (!next && stratum.below !== null) throw new SamplePlanError(`Group "${stratum.name}" needs no upper end, otherwise large amounts are in no group.`);
    if (next && (stratum.below === null || stratum.below > next.from)) throw new SamplePlanError(`Groups "${stratum.name}" and "${next.name}" overlap.`);
    if (next && stratum.below! < next.from) throw new SamplePlanError(`There is a gap between groups "${stratum.name}" and "${next.name}".`);
  });
  return ordered;
}

/** Without putting back, separately in each group, in the order of the ledger. */
export function drawGroup(units: readonly Unit[], size: number | null, seed: bigint): Unit[] {
  if (size === null || size >= units.length) return [...units];
  return drawIndexesFrom(units.map((_, index) => index), size, Number(seed)).map(index => units[index]!);
}

/** `side` is the direction in which the account normally moves. What moves the other way is named, not netted. */
export function drawSample(rows: readonly Unit[], side: 'DEBIT' | 'CREDIT', plan: SamplePlan, seed: string): Selection {
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw new SamplePlanError('An entry appears twice in the ledger.');
  const turned = rows.map(row => ({ id: row.id, amount: side === 'DEBIT' ? row.amount : -row.amount }));
  const opposite = turned.filter(row => row.amount < 0n), units = turned.filter(row => row.amount > 0n);
  if (!units.length) throw new SamplePlanError('This account has no entries on the chosen side.');
  const base = { populationCount: rows.length, eligibleCount: units.length, eligibleTotal: sum(units), seed, start: null, strata: [],
    opposite: { count: opposite.length, total: sum(opposite) }, zero: turned.length - opposite.length - units.length };
  if (plan.method === 'MONETARY_UNIT') {
    const items = monetaryUnit(units, plan.interval);
    if (!items.length) throw new SamplePlanError('The interval is larger than all entries together, so nothing would be tested.');
    return { ...base, items };
  }
  if (plan.method === 'SYSTEMATIC') {
    if (plan.size < 1 || plan.size > units.length) throw new SamplePlanError(`Choose between 1 and ${units.length} items.`);
    const start = seedNumber(seed) % (BigInt(units.length) * MICRO / BigInt(plan.size));
    return { ...base, start: decimalText(start), items: systematic(units, plan.size, start) };
  }
  const chosen = new Map<string, Selected>();
  const strata = checkStrata(plan.strata).map(stratum => {
    const members = units.filter(unit => unit.amount >= stratum.from && (stratum.below === null || unit.amount < stratum.below));
    const drawn = drawGroup(members, stratum.size, seedNumber(seed, stratum.name) % 9_007_199_254_740_991n);
    for (const unit of drawn) chosen.set(unit.id, { ...unit, stratum: stratum.name, reason: drawn.length === members.length ? 'Every item of this group' : `${drawn.length} of ${members.length} by chance` });
    return { name: stratum.name, count: members.length, total: sum(members), selected: drawn.length };
  });
  return { ...base, strata, items: units.flatMap(unit => chosen.get(unit.id) ?? []) };
}

export type Tested = { amount: bigint; stratum: string | null; deviation: boolean; audited: bigint | null };
export type Evaluation = { tested: number; deviations: number; known: bigint;
  /** ISA 530 asks to project what the sample found. It is an estimate without a confidence level; the reviewer judges it. */
  projected: bigint | null; strata: { name: string; tested: number; deviations: number; ratePercent: string }[] };

/** Division that rounds half away from zero, once, at the end. */
const divide = (value: bigint, by: bigint) => { const doubled = abs(value) * 2n + by, result = doubled / (by * 2n); return value < 0n ? -result : result; };

export function evaluateSample(plan: SamplePlan, eligibleTotal: bigint, items: readonly Tested[]): Evaluation {
  const difference = (item: Tested) => item.audited === null ? 0n : item.amount - item.audited;
  const known = items.reduce((total, item) => total + difference(item), 0n);
  const sampled = items.reduce((total, item) => total + item.amount, 0n);
  const projected = plan.method === 'STRATIFIED' ? null
    // A small unit stands for its whole interval. A unit of at least one interval stands for itself.
    : plan.method === 'MONETARY_UNIT' ? items.reduce((total, item) => total + (item.amount >= plan.interval ? difference(item) : divide(difference(item) * plan.interval, item.amount)), 0n)
      : sampled ? divide(known * eligibleTotal, sampled) : 0n;
  const names = plan.method === 'STRATIFIED' ? plan.strata.map(stratum => stratum.name) : [];
  return { tested: items.length, deviations: items.filter(item => item.deviation).length, known, projected,
    strata: names.map(name => {
      const group = items.filter(item => item.stratum === name), deviations = group.filter(item => item.deviation).length;
      return { name, tested: group.length, deviations, ratePercent: group.length ? decimalText(divide(BigInt(deviations) * 100n * MICRO, BigInt(group.length))) : '0' };
    }) };
}

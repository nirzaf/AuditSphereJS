import { Decimal6 } from '../../platform/decimal6.js';
import type { Allocation, Destination, MappingAccount } from './mapping-plan.js';

type Line = Pick<Allocation, 'sourceAccountCode' | 'destinationCode' | 'fraction' | 'statementSection' | 'rationale'>;

function byAccount(lines: readonly Line[]) {
  const result = new Map<string, Line[]>();
  for (const line of lines) {
    const group = result.get(line.sourceAccountCode) ?? [];
    group.push(line);
    result.set(line.sourceAccountCode, group);
  }
  return result;
}

// .NET's custom 0.00 percentage format rounds positive midpoint labels up.
// Fractions are nonnegative millionths. One percentage hundredth is 100 such units.
function percent(fraction: string) {
  const hundredths = (Decimal6.fromInput(fraction).minor + 50n) / 100n;
  return `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')}%`;
}

function summary(lines: Line[] | undefined) {
  return lines?.slice().sort((a, b) => a.destinationCode < b.destinationCode ? -1 : a.destinationCode > b.destinationCode ? 1 : 0)
    .map(line => `${line.destinationCode} (${percent(line.fraction)})`).join('; ') ?? '—';
}

function tokens(name: string) {
  return new Set(name.split(/[ /\-_.,:;()]/).filter(word => word.length >= 3).map(word => word.toUpperCase()));
}

// Index posting names once. A suggestion is never used as an allocation.
function suggest(unmapped: readonly MappingAccount[], destinations: readonly Destination[]) {
  if (!unmapped.length) return [];
  const index = new Map<string, string[]>();
  const names = new Map(destinations.map(d => [d.code, d.name]));
  for (const { code, name } of destinations) {
    for (const word of tokens(name)) {
      const codes = index.get(word) ?? [];
      codes.push(code);
      index.set(word, codes);
    }
  }
  return unmapped.flatMap(({ accountCode, accountName }) => {
    const scores = new Map<string, number>();
    for (const word of tokens(accountName)) {
      for (const code of index.get(word) ?? []) scores.set(code, (scores.get(code) ?? 0) + 1);
    }
    if (!scores.size) return [];
    const best = Math.max(...scores.values());
    const candidates = [...scores.keys()].filter(code => scores.get(code) === best).sort().slice(0, 5)
      .map(code => ({ code, name: names.get(code)! }));
    return [{ accountCode, accountName, candidates, state: candidates.length > 1 ? 'AMBIGUOUS · REVIEW' : 'CANDIDATE · REVIEW' }];
  });
}

// Workbench impact rounds once
// per destination, unlike the package calculation which conserves each source balance.
export function mappingReport(accounts: readonly MappingAccount[], destinations: readonly Destination[],
  allocations: readonly Line[], previous: readonly Line[] | null) {
  const current = byAccount(allocations);
  const before = byAccount(previous ?? []);
  const amounts = new Map(accounts.map(a => [a.accountCode, Decimal6.fromInput(a.amount)]));
  const unmapped = accounts.filter(a => !current.has(a.accountCode) && !amounts.get(a.accountCode)!.isZero());
  const groups = new Map<string, Line[]>();
  for (const line of allocations) {
    const key = JSON.stringify([line.destinationCode, line.statementSection]);
    const group = groups.get(key) ?? [];
    group.push(line);
    groups.set(key, group);
  }
  const impacts = [...groups.values()].map(lines => {
    const { destinationCode, statementSection } = lines[0]!;
    const amount = Decimal6.sumProducts(lines.map(line => [amounts.get(line.sourceAccountCode)!, Decimal6.fromInput(line.fraction)]));
    return { destinationCode, statementSection, amount: amount.toFixed(), sourceCount: new Set(lines.map(l => l.sourceAccountCode)).size };
  }).sort((a, b) => a.destinationCode < b.destinationCode ? -1 : a.destinationCode > b.destinationCode ? 1 : 0);
  const splits = [...current].filter(([, rows]) => rows.length > 1).map(([accountCode, rows]) => ({
    accountCode, destinationCount: new Set(rows.map(l => l.destinationCode.toUpperCase())).size,
    totalFraction: rows.reduce((sum, l) => sum.add(Decimal6.fromInput(l.fraction)), Decimal6.zero()).toFixed(),
  }));
  const comparison = previous ? [...new Set([...before.keys(), ...current.keys()])].sort().map(sourceAccountCode => {
    const prior = summary(before.get(sourceAccountCode));
    const next = summary(current.get(sourceAccountCode));
    return { sourceAccountCode, prior, current: next,
      status: prior === '—' ? 'NEW' : next === '—' ? 'REMOVED' : prior === next ? 'UNCHANGED' : 'CHANGED' };
  }) : [];
  return { sourceAccountCount: accounts.length, unmapped, suggestions: suggest(unmapped, destinations), splits, impacts, comparison };
}

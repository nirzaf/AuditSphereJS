import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';

type Balance = Readonly<{ accountCode: string; amount: string }>;
type Journal = Readonly<{ postingDate: string; lines: readonly Balance[] }>;
type Population = Readonly<{
  closing: readonly Balance[];
  opening: readonly Balance[] | null;
  journals: readonly Journal[];
  periodStart: string;
  periodEnd: string;
  expectedCounts?: Readonly<{ transactions: number; lines: number }>;
}>;

function aggregate(rows: readonly Balance[]) {
  const totals = new Map<string, Decimal6>();
  for (const row of rows) {
    if (!row.accountCode.trim()) throw new Error('Blank account in sealed source.');
    const previous = totals.get(row.accountCode) ?? Decimal6.zero();
    totals.set(row.accountCode, previous.add(Decimal6.fromInput(row.amount)));
  }
  return totals;
}

function total(values: Iterable<Decimal6>) {
  let sum = Decimal6.zero();
  for (const value of values) sum = sum.add(value);
  return sum.toFixed();
}

// The v2 identity uses UTF-16 code-unit lengths and ordinal order. The two proofs have opposite signs.
export function ledgerCompleteness(input: Population) {
  const { closing, opening, journals, expectedCounts } = input;
  const tb = aggregate(closing);
  const gl = aggregate(journals.flatMap(j => j.lines));
  const prior = aggregate(opening ?? []);
  if (!tb.size || !gl.size || !journals.length) throw new Error('Both sources must contain at least one account and the GL batch must contain a journal.');
  const dates = journals.map(j => j.postingDate).sort();
  const coverageStart = dates[0]!, coverageEnd = dates[dates.length - 1]!;
  if (coverageStart < input.periodStart || coverageEnd > input.periodEnd)
    throw new Error('The GL batch extends outside the selected reporting period.');
  const codes = [...new Set([...tb.keys(), ...gl.keys(), ...prior.keys()])].sort();
  const accountHash = createHash('sha256').update('calculationVersion=2');
  const movementHash = createHash('sha256').update('calculationVersion=2');
  let absolute = Decimal6.zero(), matched = 0, mismatched = 0;
  const residuals = codes.map(accountCode => {
    const end = tb.get(accountCode) ?? Decimal6.zero();
    const movement = gl.get(accountCode) ?? Decimal6.zero();
    const start = prior.get(accountCode);
    const difference = start?.add(movement).subtract(end);
    if (difference) {
      if (difference.isZero()) matched++;
      else mismatched++;
      absolute = absolute.add(difference.abs());
    }
    const prefix = `\n${accountCode.length}:${accountCode}:${start?.toFixed() ?? 'UNKNOWN'}:${movement.toFixed()}:${end.toFixed()}:`;
    accountHash.update(prefix).update(difference?.toFixed() ?? 'UNKNOWN');
    movementHash.update(prefix).update(difference?.negate().toFixed() ?? 'UNKNOWN');
    return { accountCode, opening: start?.toFixed() ?? null, movement: movement.toFixed(), closing: end.toFixed(),
      movementClosingDifference: difference?.toFixed() ?? null, openingMovementDifference: difference?.negate().toFixed() ?? null };
  });
  let journalExceptionCount = 0, lineCount = 0;
  for (const j of journals) {
    lineCount += j.lines.length;
    let balance = Decimal6.zero();
    for (const l of j.lines) balance = balance.add(Decimal6.fromInput(l.amount));
    if (j.lines.length < 2 || !balance.isZero()) journalExceptionCount++;
  }
  const disclosure = [];
  if (opening === null) disclosure.push('OPENING_DATASET_NOT_PROVIDED');
  else {
    if (!prior.size) disclosure.push('OPENING_DATASET_EMPTY');
    if (prior.size !== codes.length) disclosure.push('OPENING_ACCOUNT_COVERAGE_MISSING');
  }
  if (journalExceptionCount) disclosure.push('MALFORMED_JOURNAL_GROUPS');
  if (expectedCounts && expectedCounts.transactions > 0 &&
      (expectedCounts.transactions !== journals.length || expectedCounts.lines !== lineCount))
    disclosure.push('INCOMPLETE_BATCH_COUNTS');
  return {
    residuals, calculationVersion: 2, accountResidualDigest: accountHash.digest('hex'),
    openingMovementResidualDigest: movementHash.digest('hex'), trialBalanceAccountCount: tb.size,
    generalLedgerAccountCount: gl.size, matchedAccountCount: matched, mismatchedAccountCount: mismatched,
    openingMovementMismatchedAccountCount: mismatched, journalExceptionCount, openingAmount: total(prior.values()),
    movementAmount: total(gl.values()), closingAmount: total(tb.values()), openingMovementResidual: absolute.toFixed(),
    absoluteResidual: absolute.toFixed(), coverageStart, coverageEnd,
    status: matched === codes.length ? 'RECONCILED' : 'UNRECONCILED',
    incompleteExtract: disclosure.length > 0, completenessDisclosure: disclosure.join(';'),
  };
}

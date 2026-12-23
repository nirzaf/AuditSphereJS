import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';

type Balance = Readonly<{ accountCode: string; amount: string }>;
type Journal = Readonly<{ postingDate: string; lines: readonly Balance[] }>;
type Population = Readonly<{
  closing: readonly Balance[];
  opening: readonly Balance[] | null;
  journals: readonly Journal[] | JournalTotals;
  periodStart: string;
  periodEnd: string;
  expectedCounts?: Readonly<{ transactions: number; lines: number }>;
}>;

function addAmount(totals: Map<string, Decimal6>, row: Balance) {
  if (!row.accountCode.trim()) throw new Error('Blank account in sealed source.');
  const amount = Decimal6.fromInput(row.amount);
  totals.set(row.accountCode, (totals.get(row.accountCode) ?? Decimal6.zero()).add(amount));
  return amount;
}

function aggregate(rows: readonly Balance[]) {
  const totals = new Map<string, Decimal6>();
  for (const row of rows) addAmount(totals, row);
  return totals;
}

// Each journal arrives complete. Only account totals and proof statistics survive a page.
export class JournalTotals {
  readonly movements = new Map<string, Decimal6>();
  journalCount = 0;
  lineCount = 0;
  journalExceptionCount = 0;
  coverageStart = '';
  coverageEnd = '';

  add({ postingDate, lines }: Journal) {
    if (!this.journalCount || postingDate < this.coverageStart) this.coverageStart = postingDate;
    if (!this.journalCount || postingDate > this.coverageEnd) this.coverageEnd = postingDate;
    this.journalCount++;
    this.lineCount += lines.length;
    let balance = Decimal6.zero();
    for (const line of lines) balance = balance.add(addAmount(this.movements, line));
    if (lines.length < 2 || !balance.isZero()) this.journalExceptionCount++;
  }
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
  const totals = journals instanceof JournalTotals ? journals : new JournalTotals();
  if (!(journals instanceof JournalTotals)) for (const journal of journals) totals.add(journal);
  const { movements: gl, journalCount, lineCount, journalExceptionCount, coverageStart, coverageEnd } = totals;
  const prior = aggregate(opening ?? []);
  if (!tb.size || !gl.size || !journalCount) throw new Error('Both sources must contain at least one account and the GL batch must contain a journal.');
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
  const disclosure = [];
  if (opening === null) disclosure.push('OPENING_DATASET_NOT_PROVIDED');
  else {
    if (!prior.size) disclosure.push('OPENING_DATASET_EMPTY');
    if (prior.size !== codes.length) disclosure.push('OPENING_ACCOUNT_COVERAGE_MISSING');
  }
  if (journalExceptionCount) disclosure.push('MALFORMED_JOURNAL_GROUPS');
  if (expectedCounts && expectedCounts.transactions > 0 &&
      (expectedCounts.transactions !== journalCount || expectedCounts.lines !== lineCount))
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

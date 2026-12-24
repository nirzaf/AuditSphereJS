import { Decimal6 } from '../../platform/decimal6.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { invalidPackage, type Schedules } from './package-request.js';

type LedgerLine = { id: string; journalId: string; journal: string; postingDate: string; accountCode: string; amount: string };
type Ledger = { batchId: string; sourceHash: string; currency: string; lines: LedgerLine[]; events: { journalId: string; amount: string }[] };
const money = Decimal6.fromInput;

export function cashLineage(schedules: Pick<Schedules, 'cashAccountCodes' | 'cashFlowLines'>, ledger: Ledger) {
  const cash = new Set(schedules.cashAccountCodes);
  const lines = new Map(ledger.lines.map(l => [l.id, l]));
  const effects = new Map(ledger.events.map(e => [e.journalId, money(e.amount)]));
  const used = new Map<string, Decimal6>();
  const projected = new Map<string, Decimal6>();
  const contributions = schedules.cashFlowLines.map(m => (m.sourceAllocations ?? []).map(a => {
    const line = lines.get(a.generalLedgerLineId);
    if (!line || cash.has(line.accountCode)) throw invalidPackage('Select an accepted noncash counterpart line for this period.');
    if (m.isNonCash === effects.has(line.journalId)) throw invalidPackage('The journal cash legs do not match the movement classification.');
    const value = money(a.signedAmount), amount = money(line.amount);
    const allocated = (used.get(line.id) ?? Decimal6.zero()).add(value);
    if (value.isPositive() !== amount.isPositive() || allocated.abs().compare(amount.abs()) > 0)
      throw invalidPackage('A source line exceeds its signed balance across the package.');
    used.set(line.id, allocated);
    if (!m.isNonCash) projected.set(line.journalId, (projected.get(line.journalId) ?? Decimal6.zero()).subtract(value));
    const sourceLineHash = dotnetJsonHash({ Version: 'cash-flow-gl-line.v1', Source: ledger.sourceHash, Batch: ledger.batchId,
      Line: line.id, Transaction: line.journalId, Journal: line.journal, Account: line.accountCode, Amount: amount.toTrimmed(),
      PostingDate: line.postingDate, Currency: ledger.currency });
    return { generalLedgerLineId: line.id, transactionId: line.journalId, sourceLineHash, signedAmount: value.toFixed() };
  }));
  const unexplained = [...effects].filter(([id, value]) => !value.isZero() && !projected.get(id)?.equals(value)).length;
  const movements = contributions.map((links, index) => {
    const movement = schedules.cashFlowLines[index];
    const total = Decimal6.sum(links.map(l => money(l.signedAmount)));
    const complete = movement.isNonCash || links.every(l => projected.get(l.transactionId)?.equals(effects.get(l.transactionId)!));
    // A kind of activity the client did not have is stated with an amount of zero. No ledger entry can stand behind it (D-P91).
    const none = !links.length && !movement.scheduleSourceAllocations?.length && money(movement.amount).isZero();
    return { links, resolved: none || !!links.length && complete && (movement.isNonCash ? total : total.negate()).equals(money(movement.amount)) };
  });
  const resolved = movements.filter(m => m.resolved).length;
  return { movements, unexplained, resolved, passed: resolved === movements.length && unexplained === 0 };
}

export function cashReviewIntentHash(decision: 'APPROVED' | 'RETURNED', reason: string, linkDigest: string, previousId: string | null) {
  return dotnetJsonHash({ Version: 'cash-flow-source-review-intent.v2', Decision: decision, Reason: reason,
    LinkDigest: linkDigest, ExpectedPreviousReviewId: previousId });
}

import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';
import { checkJournalLines } from './journal-lines.js';

type Balance = { accountCode: string; amount: string };
type Contribution = {
  journalId: string;
  reflectionState: string;
  lines: { accountCode: string; debit: string; credit: string }[];
};

const blocked = (message: string) => new UiError(400, 'gate.blocked', message);

/** Only accepted posted revisions enter here. Rebuild from the original source on every preview and finalization. */
export function calculateAdjustmentPlan(rows: readonly Balance[], journals: readonly Contribution[]) {
  const accounts = new Set(rows.map(r => r.accountCode));
  if (!rows.length || rows.length > 20000 || accounts.size !== rows.length)
    throw blocked('The exact source has missing, duplicate or oversized account balances.');
  if (journals.length > 100 || new Set(journals.map(j => j.journalId)).size !== journals.length)
    throw blocked('Select up to 100 distinct posted journals.');
  const values = new Map(rows.map(r => [r.accountCode, Decimal6.fromInput(r.amount)]));
  let appliedCount = 0, lineCount = 0;
  for (const journal of journals) {
    if (['REFLECTED', 'NOT_APPLICABLE'].includes(journal.reflectionState)) continue;
    if (journal.reflectionState !== 'NOT_REFLECTED') throw blocked('Resolve source reflection before calculating.');
    lineCount += journal.lines.length;
    if (lineCount > 20000) throw blocked('Journal lines exceed the interactive calculation limit.');
    const checked = checkJournalLines(accounts, journal.lines);
    if (checked.errors.length) throw blocked(checked.errors[0]);
    for (const line of checked.lines) {
      const delta = Decimal6.fromInput(line.debit).subtract(Decimal6.fromInput(line.credit));
      values.set(line.accountCode, values.get(line.accountCode)!.add(delta));
    }
    appliedCount++;
  }
  const debits = Decimal6.sum([...values.values()].filter(v => v.isPositive()));
  const credits = Decimal6.sum([...values.values()].filter(v => !v.isPositive())).negate();
  if (!debits.equals(credits)) throw blocked('The calculated adjusted balances are unbalanced.');
  const balances = [...accounts].sort().map(accountCode => ({ accountCode, amount: values.get(accountCode)!.toFixed() }));
  const canonical = balances.map(r => r.accountCode + '|' + r.amount).join('\n');
  return { balances, debits: debits.toFixed(), credits: credits.toFixed(), appliedCount,
    resultHash: createHash('sha256').update(canonical).digest('hex') };
}

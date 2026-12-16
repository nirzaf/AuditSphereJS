// AuditSphere .NET 68b736788a1b960d3b3ad8da80909b102e636d7d:
// ClientOperationalJournalCalculator.cs + ClientNativeAmountRules.cs. No authority or posting.
import { Decimal6 } from '../../platform/decimal6.js';

export const CLIENT_NATIVE_MAXIMUM_STORED_AMOUNT = '9999999999999.999999';
const maximumStored = Decimal6.fromInput(CLIENT_NATIVE_MAXIMUM_STORED_AMOUNT);
const exactNumeric = /^(-?)(\d+)(?:\.(\d+))?$/;

export type ClientOperationalJournalLineAmount = { readonly debit: string | Decimal6; readonly credit: string | Decimal6 };
export type ClientOperationalJournalCalculation = {
  valid: boolean; totalDebit: Decimal6; totalCredit: Decimal6; imbalance: Decimal6; error: string | null;
};

/** Exact invariant decimal text (never float), or an already-authoritative Decimal6 value. */
export function clientNativeStoredAmount(value: unknown): Decimal6 | null {
  if (value instanceof Decimal6) return value.minor >= 0n && value.compare(maximumStored) <= 0 ? value : null;
  if (typeof value !== 'string') return null;
  const match = exactNumeric.exec(value.trim());
  if (!match || match[2] === undefined) return null;
  const whole = match[2].replace(/^0+(?=\d)/, '');
  const rawFraction = match[3] ?? '';
  if (rawFraction.length > 6 && /[^0]/.test(rawFraction.slice(6))) return null;
  const fraction = rawFraction.slice(0, 6).replace(/0+$/, '');
  // .NET checks decimal.Round(value, 6) == value, so trailing zeros beyond scale six are allowed.
  // Strip only zeros. Never call Decimal6.from on an input it would round.
  if (whole.length > 13 || (match[1] === '-' && (whole !== '0' || fraction !== ''))) return null;
  const amount = Decimal6.fromInput(whole + (fraction ? '.' + fraction : ''));
  return amount.compare(maximumStored) <= 0 ? amount : null;
}

function calculate(lines: readonly (ClientOperationalJournalLineAmount | null)[] | null | undefined,
  maximumLines: 100 | 101): ClientOperationalJournalCalculation {
  const invalid = (error: string): ClientOperationalJournalCalculation => ({
    valid: false, totalDebit: Decimal6.zero(), totalCredit: Decimal6.zero(), imbalance: Decimal6.zero(), error,
  });
  if (!Array.isArray(lines) || lines.length < 2 || lines.length > maximumLines)
    return invalid(`A journal needs 2 to ${maximumLines} substantive lines.`);
  let totalDebit = Decimal6.zero(), totalCredit = Decimal6.zero();
  for (const line of lines) {
    const debit = clientNativeStoredAmount(line?.debit);
    const credit = clientNativeStoredAmount(line?.credit);
    if (debit === null || credit === null || debit.isZero() === credit.isZero())
      return invalid('Each line needs one positive debit or credit within numeric(19,6), without rounding.');
    totalDebit = totalDebit.add(debit);
    totalCredit = totalCredit.add(credit);
  }
  const imbalance = totalDebit.subtract(totalCredit);
  return { valid: imbalance.isZero(), totalDebit, totalCredit, imbalance,
    error: imbalance.isZero() ? null : 'Exact total debits must equal total credits.' };
}

export function calculateClientOperationalJournal(lines: Parameters<typeof calculate>[0]): ClientOperationalJournalCalculation {
  return calculate(lines, 100);
}
export function calculateClientOperationalDocument(lines: Parameters<typeof calculate>[0]): ClientOperationalJournalCalculation {
  return calculate(lines, 101);
}

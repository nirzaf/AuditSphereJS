import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';

const required = (limit: number) => z.string().max(limit).refine(v => !!v.trim() && !v.includes('\0'));
const id = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const amount = /^(0|[1-9][0-9]{0,12})(\.[0-9]{1,6})?$/;
const input = z.object({
  requestId: id, reviewBasis: z.string().regex(/^[a-f0-9]{64}$/),
  journalNumber: required(32),
  purpose: z.enum(['REPORTING_ADJUSTMENT', 'PRESENTATION_RECLASSIFICATION', 'CLIENT_BOOK_CORRECTION']),
  origin: z.enum(['AUDIT_PROPOSED', 'CLIENT_REQUESTED', 'MANAGEMENT_PROVIDED', 'IMPORTED']),
  reason: required(4000), evidenceReference: required(2000), supersedesId: id.nullable().default(null),
  supersedesRevision: z.int().positive().nullable().default(null),
  lines: z.array(z.object({ accountCode: z.string().max(128), debit: z.string().max(64), credit: z.string().max(64) })).min(2).max(500),
  reviewed: z.boolean(),
}).refine(r => !!r.supersedesId === !!r.supersedesRevision);

export function readJournalDraft(value: unknown) {
  const result = input.safeParse(value);
  if (!result.success) throw new UiError(400, 'journal.invalid', 'Provide a bounded journal number, purpose, origin, rationale, evidence and exact lines.');
  return result.data;
}

export function checkJournalLines(accounts: ReadonlySet<string>, rows: ReturnType<typeof readJournalDraft>['lines']) {
  const errors: string[] = [];
  const lines: { accountCode: string; debit: string; credit: string }[] = [];
  let debit = Decimal6.zero(), credit = Decimal6.zero();
  for (const [index, row] of rows.entries()) {
    const accountCode = row.accountCode.trim();
    if (!accountCode || row.accountCode.length > 32 || !accounts.has(accountCode))
      errors.push(`Line ${index + 1}: choose an account in this exact source.`);
    else if (!amount.test(row.debit) || !amount.test(row.credit))
      errors.push(`Line ${index + 1}: use nonnegative plain decimals with at most six fractional digits.`);
    else {
      const dr = Decimal6.fromInput(row.debit), cr = Decimal6.fromInput(row.credit);
      if (dr.isPositive() === cr.isPositive()) {
        errors.push(`Line ${index + 1}: enter a positive amount on exactly one side.`);
        continue;
      }
      debit = debit.add(dr);
      credit = credit.add(cr);
      lines.push({ accountCode, debit: dr.toFixed(), credit: cr.toFixed() });
    }
  }
  if (rows.length < 2) errors.push('A journal needs at least two lines.');
  if (!errors.length && !debit.equals(credit)) errors.push('Unbalanced journal cannot be posted.');
  return { lines, errors, totalDebit: debit.toFixed(), totalCredit: credit.toFixed() };
}

const intent = z.object({
  requestId: id, reviewBasis: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(['UPDATE', 'SUBMIT', 'RETURN', 'POST', 'REVERSE']),
  reason: required(4000), evidenceReference: required(2000), reversalNumber: z.string().max(32).refine(s => !s.includes('\0')),
  lines: z.array(input.shape.lines.element).max(500), reviewed: z.boolean(),
}).refine(r => r.action === 'UPDATE' || !r.lines.length)
  .refine(r => r.action === 'REVERSE' ? !!r.reversalNumber.trim() : r.reversalNumber === '');
const reflection = z.object({
  requestId: id, reviewBasis: z.string().regex(/^[a-f0-9]{64}$/),
  state: z.enum(['NOT_REFLECTED', 'REFLECTED', 'PARTIALLY_REFLECTED', 'NOT_APPLICABLE']),
  evidence: z.string().trim().max(2000).refine(s => !s.includes('\0')),
}).refine(r => !['REFLECTED', 'PARTIALLY_REFLECTED'].includes(r.state) || !!r.evidence);

export function readIntent(body: unknown) {
  const result = intent.safeParse(body);
  if (!result.success) throw new UiError(400, 'journal.invalid', 'Choose a supported action, exact review, reason, evidence and bounded lines.');
  return result.data;
}

export function readReflection(body: unknown) {
  const result = reflection.safeParse(body);
  if (!result.success) throw new UiError(400, 'journal.invalid', 'Provide the reflection state and source posting evidence.');
  return result.data;
}

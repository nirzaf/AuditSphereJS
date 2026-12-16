import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { jsonText } from '../../platform/dotnet-json.js';
import { UiError } from '../../platform/ui-errors.js';

export const invalid = () => new UiError(400, 'request.invalid', 'Check the exact event, dates, amount, classification and review.');
export const id = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i).toLowerCase()
  .refine(value => value !== '00000000-0000-0000-0000-000000000000');
export const hash = z.string().regex(/^[0-9a-f]{64}$/);
const revision = z.string().regex(/^(?:0|[1-9][0-9]{0,18})$/).refine(v => v.length < 19 || v <= '9223372036854775807');
const date = z.iso.date().refine(value => !value.startsWith('0000-') && value !== '0001-01-01');
const text = (size: number) => z.string().trim().max(size)
  .refine(value => value.length <= size && !value.includes(String.fromCharCode(0)) && !/[\uD800-\uDFFF]/u.test(value));
const nullable = (size: number) => text(size).nullish().transform(value => value || null);
const amount = z.string().regex(/^[+-]?[0-9]{1,13}(?:\.[0-9]{1,6})?$/)
  .transform(value => Decimal6.from(value.replace(/^\+/, '')).toFixed(6));
const references = z.array(text(20000)).max(5000).transform(values => values.filter(Boolean))
  .refine(values => values.map(jsonText).join(',').length + 2 <= 20_000);

/** Manual references are retained as text. They neither point at nor approve an audit procedure. */
const fields = z.strictObject({
  procedureId: z.null().optional().default(null),
  periodEndDate: date, eventDate: date, description: text(4000).refine(Boolean),
  classification: text(40).transform(value => value.toUpperCase())
    .pipe(z.enum(['PENDING_ASSESSMENT', 'ADJUSTING', 'NON_ADJUSTING'])),
  adjustmentRequired: z.boolean(), disclosureRequired: z.boolean(),
  disclosureReference: nullable(200), rationale: nullable(4000),
  currency: text(3).transform(value => value.toUpperCase()).pipe(z.string().regex(/^[A-Z]{3}$/)),
  financialEffect: amount.nullish().transform(value => value ?? null),
  evidenceReferences: references,
}).refine(f => f.eventDate >= f.periodEndDate && (!f.disclosureRequired || !!f.disclosureReference) &&
    (f.classification === 'PENDING_ASSESSMENT' || !!f.rationale && f.adjustmentRequired === (f.classification === 'ADJUSTING')));

const command = z.strictObject({
  requestId: id, expectedRevision: revision, reviewBasis: hash,
  fields: fields.nullish().transform(value => value ?? null),
  selectedRecordId: id.nullish().transform(value => value ?? null),
  expectedRequestHash: hash.nullish().transform(value => value ?? null),
  reviewed: z.boolean().optional().default(false),
});
export type EventCommand = z.infer<typeof command>;
export type EventFields = z.infer<typeof fields>;
export const listQuery = z.strictObject({ skip: z.string().regex(/^\d{1,6}$/).optional().transform(value => Number(value ?? 0))
  .refine(value => value <= 100000) });
export const stateQuery = z.strictObject({ selectedRecordId: id.optional().transform(value => value ?? null) });
export const receiptQuery = z.strictObject({ requestHash: hash });

export function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalid();
  return parsed.data;
}
export function decodeEventCommand(raw: unknown, reviewId: string | null, execute: boolean) {
  const body = checked(command, raw);
  if (execute ? !body.reviewed || !body.expectedRequestHash : body.reviewed || body.expectedRequestHash !== null) throw invalid();
  if (reviewId ? body.fields !== null || body.selectedRecordId !== reviewId : !body.fields) throw invalid();
  if (body.expectedRevision === '9223372036854775807') throw invalid();
  return body;
}

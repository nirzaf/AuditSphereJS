import { z } from 'zod';
import { UiError } from '../../platform/ui-errors.js';

const text = (limit: number, required = false) => z.string().refine(value => !value.includes('\0') && Buffer.from(value, 'utf8').toString('utf8') === value)
  .transform(value => value.trim()).pipe(z.string().min(required ? 1 : 0).max(limit));
const detail = (limit: number) => text(limit).nullish().transform(value => value ?? '');
const roles = z.enum(['CUSTOMER', 'SUPPLIER', 'BOTH']);
const mutable = {
  displayName: text(300, true), address: detail(2000), taxIdentifier: detail(200),
  contactDetails: detail(1000), paymentTerms: detail(500),
};
const party = z.strictObject({
  ...mutable, legalName: text(300, true), role: text(32, true).pipe(z.string().toUpperCase().pipe(roles)),
  country: text(2, true).pipe(z.string().regex(/^[a-zA-Z]{2}$/).toUpperCase()),
  defaultCurrency: detail(3).pipe(z.string().regex(/^(?:[a-zA-Z]{3})?$/).toUpperCase()),
  externalSystem: detail(100), externalReference: detail(200),
}).refine(row => !!row.externalSystem === !!row.externalReference);
const create = z.strictObject({ reviewed: z.literal(true), party });
const revision = z.string().regex(/^[0-9]{1,19}$/).transform(value => BigInt(value))
  .refine(value => value > 0n && value <= 9223372036854775807n);
const command = { reviewed: z.literal(true), expectedRevision: revision, reason: text(2000, true) };
const propose = z.strictObject({ ...command, ...mutable }).refine(row => row.expectedRevision < 9223372036854775807n);
const review = z.strictObject({ ...command, decision: z.enum(['APPROVE', 'REJECT']) }).refine(row => row.expectedRevision > 1n);
const pages = {
  page: z.string().regex(/^\d{1,5}$/).default('0').transform(Number).refine(n => n <= 10_000),
  pageSize: z.string().regex(/^\d{1,3}$/).default('25').transform(Number).refine(n => n > 0 && n <= 100),
};
const catalogue = z.strictObject({ ...pages, role: roles.optional() });
const history = z.strictObject(pages);

const normalized = (value: string) => value.normalize('NFKC').toUpperCase();
const invalid = () => new UiError(400, 'mapping.invalid');
const requestInvalid = () => new UiError(400, 'request.invalid');
export function counterpartyPage(input: unknown, detailView: boolean) {
  const parsed = (detailView ? history : catalogue).safeParse(input);
  if (!parsed.success) throw invalid();
  return { page: parsed.data.page, pageSize: parsed.data.pageSize,
    role: 'role' in parsed.data && typeof parsed.data.role === 'string' ? parsed.data.role : null };
}

export function counterpartyCommand(kind: 'create' | 'propose' | 'review', input: unknown) {
  if (!input || typeof input !== 'object' || !('reviewed' in input) || input.reviewed !== true) throw requestInvalid();
  if (kind === 'create') {
    if (!('party' in input) || !input.party) throw requestInvalid();
    const parsed = create.safeParse(input);
    if (!parsed.success) throw invalid();
    const value = parsed.data.party;
    const normalizedLegalName = normalized(value.legalName);
    if (!normalizedLegalName || normalizedLegalName.length > 300) throw invalid();
    return { kind, data: { ...value, normalizedLegalName,
      normalizedExternalSystem: value.externalSystem ? normalized(value.externalSystem) : null,
      normalizedExternalReference: value.externalReference ? normalized(value.externalReference) : null,
    } } as const;
  }
  if (!('expectedRevision' in input) || !revision.safeParse(input.expectedRevision).success) throw requestInvalid();
  if (kind === 'review') {
    const parsed = review.safeParse(input);
    if (!parsed.success) throw invalid();
    return { kind, ...parsed.data } as const;
  }
  const parsed = propose.safeParse(input);
  if (!parsed.success) throw invalid();
  const { expectedRevision, reviewed: _reviewed, ...data } = parsed.data;
  return { kind, expectedRevision, data } as const;
}

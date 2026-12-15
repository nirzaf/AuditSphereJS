import { Prisma } from '../../generated/prisma/client.js';
import { BillingRefusal, refusal } from './billing.js';
import { MAX_EXPENSE_EVIDENCE_BYTES, type FirmExpenseRequest } from './firm-books.js';
import type { JournalUploadRequest } from './firm-ledger-input.js';

/**
 * Request decoding for the firm books routes (source UiEndpoints.FirmBooks). The expense form carries its ten named
 * fields and one "evidence" file; any other part refuses the request (the source's form reader ignores them, D-P25),
 * and bytes past the evidence limit are never kept.
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Source TryDecimal: an optional sign, digits and one decimal point, invariant culture, no white space. */
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const EXPENSE_FIELDS = ['expenseDate', 'amount', 'expenseAccountId', 'paymentAccountId', 'requestId', 'requestHash', 'category', 'payee', 'description', 'currency'] as const;
/** Each text field is far below this; a longer value is refused rather than truncated. */
const MAX_EXPENSE_FIELD_BYTES = 64 * 1024;

/** Source TryDate: exactly yyyy-MM-dd and a real calendar day. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const formInvalid = () => refusal('request.invalid', 'Send the expense as a form with its source document.');
const referenceInvalid = () => refusal('request.invalid', 'Date, amount, both accounts and the exact expense request reference are required.');
const evidenceInvalid = () => refusal('request.invalid', 'Attach a source document up to 5 MB.');

/** Source POST /finance/books/expenses: the expense fields and its source document from one multipart form. */
export async function readExpenseForm(request: JournalUploadRequest): Promise<FirmExpenseRequest> {
  if (!request.isMultipart()) throw formInvalid();
  const fields = new Map<string, string>();
  let evidence: { fileName: string; contentType: string; content: Buffer } | null = null;
  try {
    for await (const part of request.parts({
      limits: { fileSize: MAX_EXPENSE_EVIDENCE_BYTES, fieldSize: MAX_EXPENSE_FIELD_BYTES, files: 1, fields: EXPENSE_FIELDS.length, parts: EXPENSE_FIELDS.length + 1 },
      throwFileSizeLimit: false,
    })) {
      if (part.type === 'field') {
        if (!(EXPENSE_FIELDS as readonly string[]).includes(part.fieldname) || fields.has(part.fieldname) ||
            typeof part.value !== 'string' || part.valueTruncated) throw formInvalid();
        fields.set(part.fieldname, part.value);
        continue;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of part.file) {
        size += chunk.byteLength;
        if (part.fieldname === 'evidence' && size <= MAX_EXPENSE_EVIDENCE_BYTES) chunks.push(Buffer.from(chunk));
      }
      if (part.fieldname !== 'evidence') throw formInvalid();
      if (!part.file.truncated && size > 0 && size <= MAX_EXPENSE_EVIDENCE_BYTES)
        evidence = {
          fileName: part.filename.split('/').at(-1) ?? '',
          contentType: part.mimetype?.trim() ? part.mimetype : 'application/octet-stream',
          content: Buffer.concat(chunks, size),
        };
    }
  } catch (error) {
    if (error instanceof BillingRefusal) throw error;
    throw formInvalid();
  }
  const value = (name: (typeof EXPENSE_FIELDS)[number]) => fields.get(name) ?? '';
  const amount = value('amount');
  if (!isCalendarDate(value('expenseDate')) || !DECIMAL.test(amount) || !GUID.test(value('expenseAccountId')) ||
      !GUID.test(value('paymentAccountId')) || !GUID.test(value('requestId')) || !value('requestHash').trim())
    throw referenceInvalid();
  if (!evidence) throw evidenceInvalid();
  return {
    expenseDate: value('expenseDate'), category: value('category'), payee: value('payee'), description: value('description'),
    amount: new Prisma.Decimal(amount), currency: value('currency'), expenseAccountId: value('expenseAccountId').toLowerCase(),
    paymentAccountId: value('paymentAccountId').toLowerCase(), evidenceFileName: evidence.fileName, evidenceContentType: evidence.contentType,
    evidenceContent: evidence.content, requestId: value('requestId').toLowerCase(), requestHash: value('requestHash'),
  };
}

/** Source FirmExpenseReviewInput(Approve, Comment). Field names match case-insensitively; a wrong type refuses the request. */
export function expenseReviewInput(body: unknown): { approve: boolean; comment: string | null } {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw refusal('request.invalid', 'The request is invalid.');
  const fields = new Map(Object.entries(body as Record<string, unknown>).map(([key, v]) => [key.toLowerCase(), v]));
  const approve = fields.get('approve');
  const comment = fields.get('comment');
  if ((approve !== undefined && typeof approve !== 'boolean') || (comment !== undefined && comment !== null && typeof comment !== 'string'))
    throw refusal('request.invalid', 'The request is invalid.');
  return { approve: approve ?? false, comment: (comment as string | null | undefined) ?? null };
}

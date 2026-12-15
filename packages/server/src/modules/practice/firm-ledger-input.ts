import { Prisma } from '../../generated/prisma/client.js';
import { BillingRefusal, refusal } from './billing.js';
import { MAX_JOURNAL_EVIDENCE_BYTES, type JournalDraftRequest, type JournalEvidence, type JournalLineRequest } from './firm-ledger.js';

/**
 * Request decoding for the firm ledger routes (source UiEndpoints.Finance input records and their JSON binding). Field
 * names match case-insensitively, as the source's web JSON options do; a missing or null string is empty, a missing
 * guid is the empty guid, and a value of the wrong JSON type refuses the request.
 */
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Source TryDecimal: an optional sign, digits and one decimal point, invariant culture, no white space. */
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;

class InputError extends Error {}
type Fields = Map<string, unknown>;

function fieldsOf(body: unknown): Fields {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new InputError();
  return new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
}
function str(fields: Fields, name: string): string | null {
  const value = fields.get(name.toLowerCase());
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new InputError();
  return value;
}
const text = (fields: Fields, name: string) => str(fields, name) ?? '';
function guidField(fields: Fields, name: string): string {
  const value = str(fields, name);
  if (value === null) return EMPTY_GUID;
  if (!GUID.test(value)) throw new InputError();
  return value.toLowerCase();
}
function bool(fields: Fields, name: string, fallback: boolean): boolean {
  const value = fields.get(name.toLowerCase());
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new InputError();
  return value;
}

function decode<T>(body: unknown, read: (fields: Fields) => T, message = 'The request is invalid.'): T {
  try {
    return read(fieldsOf(body));
  } catch (error) {
    if (error instanceof InputError) throw refusal('request.invalid', message);
    throw error;
  }
}

/** Source FirmAccountInput(Code, Name, AccountType, NormalSide, PostingAllowed = true). */
export const firmAccountInput = (body: unknown) => decode(body, fields => ({
  code: text(fields, 'code'), name: text(fields, 'name'), accountType: text(fields, 'accountType'),
  normalSide: text(fields, 'normalSide'), postingAllowed: bool(fields, 'postingAllowed', true),
}));
/** Source FirmPeriodInput(PeriodCode). */
export const firmPeriodInput = (body: unknown) => decode(body, fields => text(fields, 'periodCode'));
/** Source FirmJournalActionInput(Confirmed). */
export const journalActionInput = (body: unknown) => decode(body, fields => bool(fields, 'confirmed', false));
/** Source FiscalCloseInput(Reason). */
export const reasonInput = (body: unknown) => decode(body, fields => text(fields, 'reason'));
/** Source ReversePostingInput(PeriodId, Reason). */
export const reversePostingInput = (body: unknown) => decode(body, fields => ({ periodId: guidField(fields, 'periodId'), reason: text(fields, 'reason') }));

type JournalLineInput = { firmAccountId: string; description: string; debit: string | null; credit: string | null } | null;
type JournalInput = { periodId: string; journalNumber: string; sourceKey: string; postingPurpose: string; currency: string; lines: JournalLineInput[] | null };

function journalInput(json: string): JournalInput | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw refusal('request.invalid', 'The journal details are invalid.');
  }
  if (parsed === null) return null;
  return decode(parsed, fields => {
    const lines = fields.get('lines');
    if (lines !== undefined && lines !== null && !Array.isArray(lines)) throw new InputError();
    return {
      periodId: guidField(fields, 'periodId'), journalNumber: text(fields, 'journalNumber'), sourceKey: text(fields, 'sourceKey'),
      postingPurpose: text(fields, 'postingPurpose'), currency: text(fields, 'currency'),
      lines: Array.isArray(lines) ? lines.map(line => line === null ? null : (() => {
        const lineFields = fieldsOf(line);
        return { firmAccountId: guidField(lineFields, 'firmAccountId'), description: text(lineFields, 'description'), debit: str(lineFields, 'debit'), credit: str(lineFields, 'credit') };
      })()) : null,
    };
  }, 'The journal details are invalid.');
}

const amount = (value: string | null) => value !== null && DECIMAL.test(value) ? new Prisma.Decimal(value) : null;

type FilePart = { type: 'file'; fieldname: string; filename: string; mimetype?: string; file: AsyncIterable<Buffer | Uint8Array> & { truncated?: boolean } };
type FieldPart = { type: 'field'; fieldname: string; value: unknown; valueTruncated?: boolean };
export type JournalUploadRequest = {
  isMultipart(): boolean;
  parts(options?: { limits?: { fileSize?: number; fieldSize?: number; files?: number; fields?: number; parts?: number }; throwFileSizeLimit?: boolean }): AsyncIterableIterator<FilePart | FieldPart>;
};
/** The "journal" form field may carry 200 lines; the source's form reader takes values far larger than this. */
const MAX_JOURNAL_FIELD_BYTES = 1024 * 1024;

/**
 * Source POST /finance/journals: the "journal" JSON field and an optional "evidence" file from one multipart form,
 * decoded to a manual journal draft request (source kind MANUAL, revision 1). The form carries those two parts only (the
 * source's form reader ignores any others; here they refuse the request), and bytes past the evidence limit are never kept.
 */
export async function readJournalForm(request: JournalUploadRequest): Promise<JournalDraftRequest> {
  if (!request.isMultipart()) throw refusal('request.invalid', 'Send the journal details and supporting document as a multipart form.');
  let journal = '';
  let evidenceSeen = false;
  let evidence: JournalEvidence | null = null;
  try {
    for await (const part of request.parts({
      limits: { fileSize: MAX_JOURNAL_EVIDENCE_BYTES, fieldSize: MAX_JOURNAL_FIELD_BYTES, files: 1, fields: 1, parts: 2 }, throwFileSizeLimit: false,
    })) {
      if (part.type === 'field') {
        if (part.fieldname !== 'journal' || typeof part.value !== 'string' || part.valueTruncated)
          throw refusal('request.invalid', 'The journal details are invalid.');
        journal = part.value;
        continue;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of part.file) {
        size += chunk.byteLength;
        if (part.fieldname === 'evidence' && size <= MAX_JOURNAL_EVIDENCE_BYTES) chunks.push(Buffer.from(chunk));
      }
      if (part.fieldname !== 'evidence') throw refusal('request.invalid', 'The supporting document must be between 1 byte and 5 MB.');
      evidenceSeen = true;
      if (!part.file.truncated && size > 0 && size <= MAX_JOURNAL_EVIDENCE_BYTES)
        evidence = {
          fileName: part.filename.replaceAll('\\', '/').split('/').at(-1) ?? '',
          contentType: part.mimetype?.trim() ? part.mimetype : 'application/octet-stream',
          content: Buffer.concat(chunks, size),
        };
    }
  } catch (error) {
    if (error instanceof BillingRefusal) throw error;
    throw refusal('request.invalid', 'Send the journal details and supporting document as a multipart form.');
  }
  const input = journalInput(journal);
  if (!input) throw refusal('request.invalid', 'Journal details are required.');
  if (evidenceSeen && !evidence) throw refusal('request.invalid', 'The supporting document must be between 1 byte and 5 MB.');
  if (!input.lines || input.lines.length < 2 || input.lines.length > 200) throw refusal('request.invalid', 'A journal needs 2 to 200 reviewed lines.');
  const lines: JournalLineRequest[] = [];
  for (const line of input.lines) {
    const debit = line ? amount(line.debit) : null;
    const credit = line ? amount(line.credit) : null;
    if (!line || !debit || !credit) throw refusal('request.invalid', 'Enter each debit and credit as an exact decimal amount.');
    lines.push({ firmAccountId: line.firmAccountId, description: line.description, debit, credit });
  }
  return {
    periodId: input.periodId, journalNumber: input.journalNumber, sourceKind: 'MANUAL', sourceKey: input.sourceKey, sourceRevision: 1,
    postingPurpose: input.postingPurpose, currency: input.currency, lines, evidence,
  };
}

import { Prisma } from '../../generated/prisma/client.js';
import { BillingRefusal, refusal } from './billing.js';
import type { EndOfServiceAccrualRequest, EndOfServiceTreatmentRequest } from './firm-end-of-service.js';
import type { JournalUploadRequest } from './firm-ledger-input.js';
import { MAX_JOURNAL_EVIDENCE_BYTES } from './firm-ledger.js';
import { isLedgerCalendarDate } from './ledger-calendar-date.js';

/**
 * Request decoding for the end-of-service routes (source UiEndpoints.EndOfService). JSON field names match
 * case-insensitively and a value of the wrong type refuses the request, as the source's binder does. The accrual form
 * carries its eight named fields and one optional "evidence" file; any other part refuses the request (D-P27), and bytes
 * past the evidence limit are never kept.
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Source TryDecimal: an optional sign, digits and one decimal point, invariant culture, no white space. */
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const ACCRUAL_FIELDS = ['periodId', 'requestId', 'amount', 'calculationDate', 'method', 'inputs', 'reason', 'reviewed'] as const;
/** The longest text field is 4000 characters; a longer value is refused rather than truncated. */
const MAX_ACCRUAL_FIELD_BYTES = 64 * 1024;

const invalid = () => refusal('request.invalid', 'The request is invalid.');

function fieldsOf(body: unknown): Map<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  return new Map(Object.entries(body as Record<string, unknown>).map(([key, v]) => [key.toLowerCase(), v]));
}

function optionalText(fields: Map<string, unknown>, name: string): string {
  const value = fields.get(name);
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalid();
  return value;
}

function reviewed(fields: Map<string, unknown>): boolean {
  const value = fields.get('reviewed');
  if (value !== undefined && typeof value !== 'boolean') throw invalid();
  return value === true;
}

/** Source EndOfServiceTreatmentInput(MeasurementTreatment, AccountantName, AccountantCredential, ProvisionAccountId, ExpenseAccountId, ExpectedVersion, Reviewed). */
export function treatmentInput(body: unknown): EndOfServiceTreatmentRequest {
  const fields = fieldsOf(body);
  const provisionAccountId = fields.get('provisionaccountid');
  const expenseAccountId = fields.get('expenseaccountid');
  const expectedVersion = fields.get('expectedversion');
  if (typeof provisionAccountId !== 'string' || !GUID.test(provisionAccountId) ||
      typeof expenseAccountId !== 'string' || !GUID.test(expenseAccountId) ||
      (expectedVersion !== undefined && (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion))))
    throw invalid();
  const request = {
    measurementTreatment: optionalText(fields, 'measurementtreatment'), accountantName: optionalText(fields, 'accountantname'),
    accountantCredential: optionalText(fields, 'accountantcredential'), provisionAccountId: provisionAccountId.toLowerCase(),
    expenseAccountId: expenseAccountId.toLowerCase(), expectedVersion: (expectedVersion as number | undefined) ?? 0,
  };
  if (!reviewed(fields)) throw refusal('request.invalid', 'Confirm that you reviewed the treatment before recording it.');
  return request;
}

/** Source EndOfServiceConfirmationInput(Note, Reviewed). */
export function confirmationInput(body: unknown): string {
  const fields = fieldsOf(body);
  const note = optionalText(fields, 'note');
  if (!reviewed(fields)) throw refusal('request.invalid', 'Confirm that you reviewed the treatment before confirming it.');
  return note;
}

const formInvalid = () => refusal('request.invalid', 'Send the accrual and any supporting document as a multipart form.');
const fieldsInvalid = () => refusal('request.invalid', 'Period, amount, calculation date, request reference and the reviewed confirmation are required.');
const evidenceInvalid = () => refusal('request.invalid', 'The supporting document must be between 1 byte and 5 MB.');

/** Source POST /finance/end-of-service/accruals: the accrual fields and an optional supporting document from one multipart form. */
export async function readAccrualForm(request: JournalUploadRequest): Promise<EndOfServiceAccrualRequest> {
  if (!request.isMultipart()) throw formInvalid();
  const fields = new Map<string, string>();
  let evidence: EndOfServiceAccrualRequest['evidence'] = null;
  let evidenceSent = false;
  try {
    for await (const part of request.parts({
      limits: { fileSize: MAX_JOURNAL_EVIDENCE_BYTES, fieldSize: MAX_ACCRUAL_FIELD_BYTES, files: 1, fields: ACCRUAL_FIELDS.length, parts: ACCRUAL_FIELDS.length + 1 },
      throwFileSizeLimit: false,
    })) {
      if (part.type === 'field') {
        if (!(ACCRUAL_FIELDS as readonly string[]).includes(part.fieldname) || fields.has(part.fieldname) ||
            typeof part.value !== 'string' || part.valueTruncated) throw formInvalid();
        fields.set(part.fieldname, part.value);
        continue;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of part.file) {
        size += chunk.byteLength;
        if (part.fieldname === 'evidence' && size <= MAX_JOURNAL_EVIDENCE_BYTES) chunks.push(Buffer.from(chunk));
      }
      if (part.fieldname !== 'evidence') throw formInvalid();
      evidenceSent = true;
      if (!part.file.truncated && size > 0 && size <= MAX_JOURNAL_EVIDENCE_BYTES)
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
  const value = (name: (typeof ACCRUAL_FIELDS)[number]) => fields.get(name) ?? '';
  if (!GUID.test(value('periodId')) || !GUID.test(value('requestId')) || !DECIMAL.test(value('amount')) ||
      !isLedgerCalendarDate(value('calculationDate')) || value('reviewed') !== 'true')
    throw fieldsInvalid();
  if (evidenceSent && !evidence) throw evidenceInvalid();
  return {
    periodId: value('periodId').toLowerCase(), requestId: value('requestId').toLowerCase(), amount: new Prisma.Decimal(value('amount')),
    calculationDate: value('calculationDate'), method: value('method'), inputs: value('inputs'), reason: value('reason'), evidence,
  };
}

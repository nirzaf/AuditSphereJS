// Instruction-only file renderer. Authorization, currentness and consent are owned by the route.
export type JournalInstructionInput = Readonly<{
  journalId: string;
  journalNumber: string;
  journalRevision: number;
  journalStatus: 'Draft' | 'Submitted' | 'Posted';
  baseDatasetId: string;
  sourceRevision: number;
  sourceKind: 'Raw';
  sourceRawSha256: string;
  sourceNormalizedDigest: string;
  sourceProfileVersion: string;
  legalEntity: string;
  periodId: string;
  periodCode: string;
  periodStart: string;
  periodEnd: string;
  bookId: string | null;
  bookCode: string | null;
  basis: string;
  currency: string;
  purpose: 'REPORTING_ADJUSTMENT' | 'PRESENTATION_RECLASSIFICATION' | 'CLIENT_BOOK_CORRECTION';
  origin: 'AUDIT_PROPOSED' | 'CLIENT_REQUESTED' | 'MANAGEMENT_PROVIDED' | 'IMPORTED';
  reason: string;
  journalEvidenceReference: string;
  managementDecision: 'ACCEPTED' | 'PARTIAL';
  managementEvidenceMode: 'OFFLINE';
  managementEvidenceReference: string;
  managementDecidedAt: string;
  lines: readonly Readonly<{ accountCode: string; debit: string; credit: string }>[];
}>;

export const JOURNAL_INSTRUCTIONS_MAX_BYTES = 8 * 1024 * 1024;
const maxRows = 500;
const header = [
  'export_type', 'external_posting_status', 'journal_id', 'journal_number', 'journal_revision', 'journal_status',
  'base_dataset_id', 'source_revision', 'source_kind', 'source_raw_sha256', 'source_normalized_digest',
  'source_profile_version', 'legal_entity', 'period_id', 'period_code', 'period_start', 'period_end',
  'book_id', 'book_code', 'basis', 'currency', 'purpose', 'origin', 'reason', 'journal_evidence_reference',
  'management_decision', 'management_evidence_mode', 'management_evidence_reference', 'management_decided_at',
  'account_code', 'debit', 'credit',
] as const;
const sha = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const nil = '00000000-0000-0000-0000-000000000000';
const amount = /^(0|[1-9][0-9]{0,12})(?:\.([0-9]{1,6}))?$/;
const spreadsheetFormula = /^[\s\p{Cc}\p{Cf}]*[=+@-]/u;
const leadingControl = /^\p{Cc}/u;
const invalid = () => new RangeError('Invalid retained journal instruction data.');
const validId = (value: string) => uuid.test(value) && value !== nil;
const positiveSafe = (value: number) => Number.isSafeInteger(value) && value > 0;
function bounded(value: string, max: number) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !value.includes('\0');
}

function day(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), date = Number(match[3]);
  if (!year || month < 1 || month > 12 || date < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return date <= days;
}

function utcTimestamp(value: string) {
  const parts = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,7}))?(?:Z|\+00:00)$/.exec(value);
  if (!parts || !day(parts[1])) throw invalid();
  return `${parts[1]}T${parts[2]}.${(parts[3] ?? '').padEnd(7, '0')}+00:00`;
}

function cell(raw: string) {
  const value = spreadsheetFormula.test(raw) || leadingControl.test(raw) ? "'" + raw : raw;
  return '"' + value.replaceAll('"', '""') + '"';
}

function money(value: string) {
  const parsed = typeof value === "string" ? amount.exec(value) : null;
  if (!parsed) throw invalid();
  const [, whole, digits = ''] = parsed;
  const fraction = digits.replace(/0+$/, '');
  return { text: fraction ? whole + '.' + fraction : whole, units: BigInt(whole) * 1000000n + BigInt(digits.padEnd(6, '0')) };
}

export function renderJournalInstructions(input: JournalInstructionInput): { bytes: Uint8Array; fileName: string } {
  if (!validId(input.journalId) || !validId(input.baseDatasetId) || !validId(input.periodId) ||
    !positiveSafe(input.journalRevision) || !positiveSafe(input.sourceRevision) || !bounded(input.journalNumber, 32) ||
    !['Draft', 'Submitted', 'Posted'].includes(input.journalStatus) || input.sourceKind !== 'Raw' ||
    !sha.test(input.sourceRawSha256) || !sha.test(input.sourceNormalizedDigest) || !bounded(input.sourceProfileVersion, 100) ||
    !bounded(input.legalEntity, 32) || !bounded(input.periodCode, 50) || !day(input.periodStart) || !day(input.periodEnd) ||
    input.periodStart > input.periodEnd || (input.bookId === null) !== (input.bookCode === null) ||
    (input.bookId !== null && (!validId(input.bookId) || input.bookCode === null || !bounded(input.bookCode, 50))) ||
    !bounded(input.basis, 50) || !/^[A-Z]{3}$/.test(input.currency) ||
    !['REPORTING_ADJUSTMENT', 'PRESENTATION_RECLASSIFICATION', 'CLIENT_BOOK_CORRECTION'].includes(input.purpose) ||
    !['AUDIT_PROPOSED', 'CLIENT_REQUESTED', 'MANAGEMENT_PROVIDED', 'IMPORTED'].includes(input.origin) ||
    !bounded(input.reason, 4000) || !bounded(input.journalEvidenceReference, 2000) ||
    !['ACCEPTED', 'PARTIAL'].includes(input.managementDecision) || input.managementEvidenceMode !== 'OFFLINE' ||
    !bounded(input.managementEvidenceReference, 2000) || input.lines.length < 2 || input.lines.length > maxRows) throw invalid();

  const prefix = [
    cell('ADJUSTMENT_INSTRUCTION'), cell('NOT_PROOF_OF_EXTERNAL_POSTING'), cell(input.journalId), cell(input.journalNumber),
    String(input.journalRevision), cell(input.journalStatus), cell(input.baseDatasetId), String(input.sourceRevision),
    cell(input.sourceKind), cell(input.sourceRawSha256), cell(input.sourceNormalizedDigest), cell(input.sourceProfileVersion),
    cell(input.legalEntity), cell(input.periodId), cell(input.periodCode), cell(input.periodStart), cell(input.periodEnd),
    cell(input.bookId ?? ''), cell(input.bookCode ?? ''), cell(input.basis), cell(input.currency), cell(input.purpose),
    cell(input.origin), cell(input.reason), cell(input.journalEvidenceReference), cell(input.managementDecision),
    cell(input.managementEvidenceMode), cell(input.managementEvidenceReference), cell(utcTimestamp(input.managementDecidedAt)),
  ].join(',');
  const encoder = new TextEncoder();
  const chunks = [encoder.encode(header.map(cell).join(',') + '\n')];
  let byteCount = chunks[0].length, debitTotal = 0n, creditTotal = 0n;
  for (const line of input.lines) {
    if (!bounded(line.accountCode, 32)) throw invalid();
    const debit = money(line.debit), credit = money(line.credit);
    if ((debit.units === 0n) === (credit.units === 0n)) throw invalid();
    debitTotal += debit.units;
    creditTotal += credit.units;
    const row = encoder.encode(prefix + ',' + cell(line.accountCode) + ',' + debit.text + ',' + credit.text + '\n');
    byteCount += row.length;
    if (byteCount > JOURNAL_INSTRUCTIONS_MAX_BYTES) throw new RangeError('Journal instructions exceed the export byte limit.');
    chunks.push(row);
  }
  if (debitTotal !== creditTotal || debitTotal === 0n) throw invalid();
  const bytes = new Uint8Array(byteCount);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const safeNumber = input.journalNumber.replace(/[^a-z0-9]/gi, '-').replace(/^-+|-+$/g, '') || 'journal';
  return { bytes, fileName: `auditsphere-adjustment-${safeNumber}-r${input.journalRevision}.csv` };
}

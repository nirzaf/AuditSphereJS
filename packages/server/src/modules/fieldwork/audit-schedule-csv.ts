import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { Decimal6 } from '../../platform/decimal6.js';

/** Parser-only support. A caller must independently verify and authorize the source bytes. */
export const AUDIT_SCHEDULE_CSV_PROFILE = 'audit-client-listing-csv.v1';
const MAX_BYTES = 10_000_000;
const MAX_DATA_ROWS = 20_000;
const MAX_COLUMNS = 256;
const MAX_ORIGINAL_CHARACTERS = 20_000;
const MAX_ORIGINAL_BYTES = 8 * 1024 * 1024;
const MAX_CONTROL = Decimal6.from('9999999999999.999999');
// Loose preflight bound, before token allocation: doubled CSV quotes plus separators
// cannot outgrow this envelope when a row (including its header keys) fits the evidence limit.
const MAX_PHYSICAL_LINE = 2 * MAX_ORIGINAL_CHARACTERS + 4 * MAX_COLUMNS;
const required = ['accountCode', 'description', 'signedAmount', 'currency'] as const;
const optional = ['stableRowId', 'transactionDate', 'postingDate', 'deliveryDate', 'serviceDate'] as const;
type Mapping = Record<(typeof required)[number], string> & Partial<Record<(typeof optional)[number], string>>;
type Settings = { currency: string; columns: Mapping };

export class AuditScheduleCsvError extends Error {}
const fail = (reason: string, line?: number): never => {
  throw new AuditScheduleCsvError(line === undefined ? reason : 'CSV line ' + line + ': ' + reason);
};

function decodeLine(line: string, physical: number): string[] {
  if (line.length > MAX_PHYSICAL_LINE) fail('Record is too long.', physical);
  let rows: string[][];
  try {
    // One physical line is one record. A quoted newline therefore fails rather
    // than changing source-line attribution or joining evidence across records.
    rows = parse(line, { columns: false, relax_column_count: false, max_record_size: MAX_PHYSICAL_LINE });
  } catch {
    return fail('Invalid CSV record or quoting.', physical);
  }
  const cells = rows[0];
  if (rows.length !== 1 || !cells || cells.every(cell => !cell.trim()) || cells.length > MAX_COLUMNS)
    return fail('A nonblank, bounded record is required.', physical);
  return cells;
}

function amountOf(source: string, line: number) {
  const parts = /^([+-]?)([0-9]+)(\.[0-9]{1,6})?$/.exec(source);
  if (!parts) return fail('Amount requires exact signed decimal text, at most six places.', line);
  // Normalize leading zeroes before bigint conversion, never round source amounts.
  const whole = parts[2].replace(/^0+(?=\d)/, '');
  if (whole.length > 13) return fail('Amount exceeds the schedule range.', line);
  return Decimal6.from((parts[1] === '-' ? '-' : '') + whole + (parts[3] ?? ''));
}

function openListing(fileName: string, bytes: Uint8Array) {
  if (!/\.csv$/i.test(fileName) || bytes.length === 0 || bytes.length > MAX_BYTES)
    return fail('A nonempty CSV of at most 10,000,000 bytes is required.');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return fail('CSV must be valid UTF-8.'); }
  if (text.includes('\0')) return fail('CSV cannot contain NUL.');
  // Splitting lazily retains a real physical line number and accepts CRLF, LF and CR.
  const lines = text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g);
  const next = (): string | undefined => {
    const physical = lines.next().value?.[0];
    // matchAll emits a terminal zero-length match, distinct from a blank line containing a delimiter.
    return physical ? physical.replace(/(?:\r\n|\r|\n)$/, '') : undefined;
  };
  const header = next();
  if (!header) return fail('CSV headers and data are required.');
  const originalHeaders = decodeLine(header, 1);
  const headers = originalHeaders.map(cell => cell.trim());
  const indexes = new Map(headers.map((cell, i) => [cell, i]));
  if (indexes.has('') || indexes.size !== headers.length) return fail('Headers must be distinct and nonempty after trimming.', 1);
  function* readRecords() {
    let count = 0;
    for (let line = next(); line !== undefined; line = next()) {
      if (++count > MAX_DATA_ROWS) fail('CSV row count exceeds 20,000.');
      const sourceLineNumber = count + 1;
      const originalCells = decodeLine(line, sourceLineNumber);
      if (originalCells.length !== originalHeaders.length) fail('Cell count differs from the header.', sourceLineNumber);
      yield { sourceLineNumber, originalCells };
    }
    if (!count) fail('At least one data record is required.');
  }
  return { originalHeaders, headers, indexes, readRecords };
}

/** Header selection is lexical: validate every record but never guess account, date or currency columns. */
export function discoverAuditScheduleHeaders(fileName: string, bytes: Uint8Array): readonly string[] {
  const { headers, readRecords } = openListing(fileName, bytes);
  for (const record of readRecords()) void record;
  return headers;
}

export function parseAuditScheduleCsv(fileName: string, bytes: Uint8Array, settings: Settings) {
  if (!/^[A-Z]{3}$/.test(settings.currency)) return fail('Expected one explicit uppercase currency.');
  const { originalHeaders, indexes, readRecords } = openListing(fileName, bytes);
  const sourceSha256 = createHash('sha256').update(bytes).digest('hex');
  const mapping = settings.columns;
  const selected = [...required, ...optional].map(key => mapping[key]).filter((v): v is string => v !== undefined);
  if (required.some(key => !mapping[key]) || selected.some(name => !indexes.has(name)) || new Set(selected).size !== selected.length)
    return fail('Each mapped field needs a different exact header.', 1);

  const ids = new Set<string>();
  let evidenceBytes = 0, signedTotal = Decimal6.zero();
  function readRow(originalCells: string[], sourceLineNumber: number) {
    // Budget original evidence, including header keys, not just the mapped subset.
    const originalJson = JSON.stringify(Object.fromEntries(originalHeaders.map((h, i) => [h, originalCells[i]])));
    evidenceBytes += Buffer.byteLength(originalJson);
    if (originalJson.length > MAX_ORIGINAL_CHARACTERS || evidenceBytes > MAX_ORIGINAL_BYTES)
      return fail('Original cell evidence exceeds its storage budget.', sourceLineNumber);
    const get = (key: keyof Mapping): string => {
      const column = mapping[key];
      return column === undefined ? '' : originalCells[indexes.get(column)!]!.trim();
    };
    const nonempty = (key: keyof Mapping, max: number): string => {
      const value = get(key);
      if (!value || value.length > max) return fail('Invalid ' + key + '.', sourceLineNumber);
      return value;
    };
    const date = (key: keyof Mapping): string | null => {
      const value = get(key);
      if (!value) return null;
      const parsed = new Date(value + 'T00:00:00Z');
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000-') ||
          Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
        return fail('Invalid ISO ' + key + '.', sourceLineNumber);
      return value;
    };
    const stableRowId = mapping.stableRowId === undefined
      ? 'technical:sha256:' + sourceSha256 + ':record:' + sourceLineNumber
      : nonempty('stableRowId', 200);
    if (ids.has(stableRowId)) return fail('Duplicate row identity.', sourceLineNumber);
    ids.add(stableRowId);
    const currency = get('currency');
    if (currency !== settings.currency) return fail('Unexpected row currency.', sourceLineNumber);
    const signedAmount = amountOf(get('signedAmount'), sourceLineNumber);
    signedTotal = signedTotal.add(signedAmount);
    return { stableRowId, sourceLineNumber, originalCells, accountCode: nonempty('accountCode', 100),
      description: nonempty('description', 1000), signedAmount, currency, transactionDate: date('transactionDate'),
      postingDate: date('postingDate'), deliveryDate: date('deliveryDate'), serviceDate: date('serviceDate') };
  }

  const rows: ReturnType<typeof readRow>[] = [];
  for (const record of readRecords()) rows.push(readRow(record.originalCells, record.sourceLineNumber));
  if (signedTotal.abs().compare(MAX_CONTROL) > 0) return fail('Signed control total exceeds the schedule range.');
  return { profile: AUDIT_SCHEDULE_CSV_PROFILE, sourceSha256, originalHeaders, currency: settings.currency, rows, signedTotal };
}

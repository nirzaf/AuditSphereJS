import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { Decimal6 } from '../../platform/decimal6.js';

// Source MultiPeriodTrialBalanceService and TrialBalanceCsvImporter. Call only in a worker.
// This is a different input contract from the existing code/name/current/prior workbook.
const MAX_BYTES = 10_000_000;
const MAX_ROWS = 20_000;
const MAX_PERIODS = 24;
const maximum = Decimal6.from('9999999999999.999999');
export const DIGEST_VERSION = 'tb-csv-normalized.v3';
type Layout = 'DEBIT_CREDIT' | 'SIGNED_NET';
type PeriodRow = {
  entity: string; accountCode: string; accountName: string; currency: string; mappingCode: string | null;
  amount: string; sourceDebit: string | null; sourceCredit: string | null;
};
type ParsedPeriod = {
  periodCode: string; canonicalCsv: string; rawFileSha256Hex: string; normalizedDatasetDigest: string;
  rows: PeriodRow[]; currency: string; netTotal: string; layout: Layout; importProfileVersion: string;
};
export type PeriodResult = { periodCode: string; error: string; parsed: null } | { periodCode: string; error: null; parsed: ParsedPeriod };

export class IntakeRefusal extends Error {}
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const profile = (layout: Layout) => layout === 'DEBIT_CREDIT' ? 'tb-debit-credit.v1' : 'tb-signed-net.v1';
const ordinal = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;

const shortLengths = Array.from({ length: 128 }, (_, size) => Buffer.from([size]));

/** BinaryWriter.Write(string) prefixes the UTF-8 byte length using 7 bits per byte. */
export function periodDatasetDigest(rows: PeriodRow[], layout: Layout) {
  const hash = createHash('sha256');
  const write = (s: string) => {
    let size = Buffer.byteLength(s);
    if (size < 128) {
      hash.update(shortLengths[size]).update(s);
      return;
    }
    const prefix: number[] = [];
    while (size >= 128) {
      prefix.push((size & 127) | 128);
      size >>>= 7;
    }
    prefix.push(size);
    hash.update(Buffer.from(prefix)).update(s);
  };
  write(DIGEST_VERSION);
  write(profile(layout));
  write(layout);
  const length = Buffer.alloc(4);
  length.writeInt32LE(rows.length);
  hash.update(length);
  // Entity + account is unique, so the reference's later tie-breakers never apply.
  for (const row of [...rows].sort((a, b) => ordinal(a.entity, b.entity) || ordinal(a.accountCode, b.accountCode))) {
    write(row.entity);
    write(row.accountCode);
    write(row.accountName);
    write(row.amount);
    for (const side of [row.sourceDebit, row.sourceCredit]) {
      hash.update(Buffer.from([side === null ? 0 : 1]));
      if (side !== null) write(side);
    }
    write(row.currency);
    write(row.mappingCode ?? '');
  }
  return hash.digest('hex');
}

function readAmount(value: string, row: number, side: boolean) {
  if (value.startsWith('=')) throw new IntakeRefusal(`Row ${row}: formula cells are rejected; supply literal values.`);
  if (/^(?:nan|[+-]?infinity)$/i.test(value)) throw new IntakeRefusal(`Row ${row}: non-finite amounts are rejected.`);
  const parts = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d*))?([+-]?)$/.exec(value);
  if (!parts || (!parts[2] && !parts[3]) || (parts[1] && parts[4]))
    throw new IntakeRefusal(`Row ${row}: amount '${value.slice(0, 80)}' is not a valid invariant-culture decimal.`);
  const whole = (parts[2] || '0').replaceAll(',', '').replace(/^0+(?=\d)/, '');
  const fraction = parts[3] ?? '';
  if (fraction.length > 6) throw new IntakeRefusal(`Row ${row}: amount exceeds 6 decimal places; no silent rounding.`);
  const range = () => new IntakeRefusal(`Row ${row}: amount exceeds the supported storage range.`);
  if (whole.length > 13) throw range();
  const amount = Decimal6.from((parts[1] === '-' || parts[4] === '-' ? '-' : '') + whole + (fraction ? '.' + fraction : ''));
  if (amount.abs().compare(maximum) > 0) throw range();
  if (side && amount.minor < 0n) throw new IntakeRefusal(`Row ${row}: debit and credit source amounts must be nonnegative.`);
  return amount;
}
const csv = (cells: string[]) => cells.map(c => /[,"\r\n]/.test(c) ? '"' + c.replaceAll('"', '""') + '"' : c).join(',') + '\n';

function parsePeriod(periodCode: string, header: string[], records: string[][]): ParsedPeriod {
  const columns = header.map(h => h.toLowerCase());
  const dual = columns.includes('debit');
  const layout = dual ? 'DEBIT_CREDIT' : 'SIGNED_NET';
  const required = ['AccountCode', 'AccountName', ...(dual ? ['Debit', 'Credit'] : ['NetClosingBalance']), 'Currency', 'Entity', 'MappingCode'];
  for (const key of required) {
    if (!columns.includes(key.toLowerCase())) throw new IntakeRefusal(`Trial-balance file is missing column '${key}'.`);
  }
  const rows: PeriodRow[] = [];
  const seen = new Set<string>();
  let net = Decimal6.zero();
  let currency = '';
  const lines = [csv(header)];
  let canonicalBytes = Buffer.byteLength(lines[0]);
  for (const record of records) {
    const n = rows.length + 1;
    // Missing trailing cells are empty in the split evidence. Count their separators before allocating them.
    if (canonicalBytes <= MAX_BYTES) {
      const line = csv(record);
      const missing = header.length - record.length;
      canonicalBytes += Buffer.byteLength(line) + missing;
      if (canonicalBytes <= MAX_BYTES) lines.push(missing ? line.slice(0, -1) + ','.repeat(missing) + '\n' : line);
    }
    const field = (key: string) => record[columns.indexOf(key)]?.trim() ?? '';
    const entity = field('entity'), accountCode = field('accountcode'), accountName = field('accountname');
    if (!accountCode || accountCode.length > 32) throw new IntakeRefusal(`Row ${n}: account code is required (max 32 characters).`);
    if (/^[=+@]/.test(accountCode)) throw new IntakeRefusal(`Row ${n}: account code looks like a formula and is rejected.`);
    if (/^[=+@]/.test(accountName)) throw new IntakeRefusal(`Row ${n}: account name looks like a formula and is rejected.`);
    if (!entity || entity.length > 32) throw new IntakeRefusal(`Row ${n}: entity is required (max 32 characters).`);
    const rowCurrency = field('currency').toUpperCase();
    if (!/^[A-Z]{3}$/.test(rowCurrency)) throw new IntakeRefusal(`Row ${n}: currency must be a 3-letter code.`);
    if (!currency) currency = rowCurrency;
    if (currency !== rowCurrency) throw new IntakeRefusal('Mixed currencies are never summed: one file, one currency.');
    const key = JSON.stringify([entity, accountCode]);
    if (seen.has(key)) throw new IntakeRefusal(`Row ${n}: duplicate entity/account '${entity}/${accountCode}'.`);
    seen.add(key);
    const debit = dual ? readAmount(field('debit'), n, true) : null;
    const credit = dual ? readAmount(field('credit'), n, true) : null;
    const amount = debit && credit ? debit.subtract(credit) : readAmount(field('netclosingbalance'), n, false);
    net = net.add(amount);
    rows.push({ entity, accountCode, accountName, currency, mappingCode: field('mappingcode') || null, amount: amount.toFixed(),
      sourceDebit: debit?.toFixed() ?? null, sourceCredit: credit?.toFixed() ?? null });
  }
  if (canonicalBytes > MAX_BYTES) throw new IntakeRefusal('Trial-balance file exceeds the 10 MB intake limit.');
  const canonicalCsv = lines.join('');
  return { periodCode, canonicalCsv, rawFileSha256Hex: sha(canonicalCsv), normalizedDatasetDigest: periodDatasetDigest(rows, layout),
    rows, currency, netTotal: net.toFixed(), layout, importProfileVersion: profile(layout) };
}

function periodGroups(header: string[]) {
  const names = header.map(item => item.trim());
  const keys = names.map(item => item.toLowerCase());
  const period = keys.indexOf('periodcode');
  if (period < 0) throw new IntakeRefusal("The file needs a 'PeriodCode' column to split periods.");
  const named = keys.filter(Boolean);
  if (new Set(named).size !== named.length) throw new IntakeRefusal('Trial-balance column names must be unique.');
  const keep = names.map((_, i) => i).filter(i => names[i] && i !== period);
  const groups = new Map<string, string[][] | null>();
  function add(row: string[]) {
    if (!row.some(c => c.trim())) return;
    const code = row[period]?.trim().toUpperCase();
    if (!code) throw new IntakeRefusal('Every row needs a period code.');
    if (code.length > 100) throw new IntakeRefusal('A period code must not exceed 100 characters.');
    if (row.some((c, i) => c.trim() && !names[i])) throw new IntakeRefusal('Values without a column name cannot be imported.');
    let group = groups.get(code);
    if (group === null) return;
    if (!group) {
      if (groups.size >= MAX_PERIODS) throw new IntakeRefusal('A multi-period file is limited to 24 periods.');
      group = [];
      groups.set(code, group);
    }
    if (group.length === MAX_ROWS) {
      groups.set(code, null);
      return;
    }
    // The caller supplies an owned row. Ascending indices keep unread cells intact.
    let length = 0;
    for (const i of keep) {
      if (i >= row.length) break;
      row[length++] = row[i] ?? '';
    }
    row.length = length;
    group.push(row);
  }
  function finish(): PeriodResult[] {
    if (!groups.size) throw new IntakeRefusal('The file has no data rows.');
    return [...groups.keys()].sort().map(periodCode => {
      const records = groups.get(periodCode);
      groups.delete(periodCode);
      try {
        if (!records) throw new IntakeRefusal('Trial-balance file exceeds the 20,000-row intake limit.');
        return { periodCode, error: null, parsed: parsePeriod(periodCode, keep.map(i => names[i]), records) };
      } catch (error) {
        if (!(error instanceof IntakeRefusal)) throw error;
        return { periodCode, error: error.message, parsed: null };
      }
    });
  }
  return { add, finish };
}

export function splitIntake(header: string[], rows: string[][]): PeriodResult[] {
  const groups = periodGroups(header);
  for (const row of rows) groups.add(row.slice());
  return groups.finish();
}

export function parseIntakeCsv(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_BYTES) throw new IntakeRefusal('Trial-balance file exceeds the 10 MB intake limit.');
  let records: string[][];
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    records = parse(text, { relax_column_count: true, skip_empty_lines: true, max_record_size: MAX_BYTES,
      to: MAX_ROWS * MAX_PERIODS + 2 }) as string[][];
  } catch {
    throw new IntakeRefusal('The trial-balance CSV contains invalid UTF-8 or malformed quoted fields.');
  }
  if (records.length > MAX_ROWS * MAX_PERIODS + 1) throw new IntakeRefusal('Trial-balance intake exceeds the row limit.');
  if (records.length < 2) throw new IntakeRefusal('The file has no data rows.');
  const groups = periodGroups(records[0]);
  for (let i = 1; i < records.length; i++) groups.add(records[i]);
  records.length = 0;
  return { fileSha256: sha(bytes), periods: groups.finish() };
}

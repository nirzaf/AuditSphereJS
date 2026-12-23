import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { jsonText } from '../../platform/dotnet-json.js';

// External audit-client ledger only. The firm's practice journals use a different chart and authority.
export const GL_STREAM_FLAGS = 'gl-stream-v2-attested';
export const GL_PROFILE = 'gl-csv-v1';
export const GL_EXPLICIT_FLAGS = 'gl-csv-v1-explicit-journal-metadata.v1';
export const GL_COLUMNS = 'PeriodCode,Entity,Currency,JournalId,LineId,DocumentNumber,PostingDate,SourceSystem,SourceUser,AccountCode,Debit,Credit,OriginalCurrency,OriginalAmount,FunctionalAmount';
const required = GL_COLUMNS.split(',');
const optional = ['BookCode', 'DocumentDate', 'ServiceDate', 'ReversalReference', 'IsManual', 'IsYearEnd',
  'PartyIdentifier', 'Branch', 'CostCentre', 'Department', 'Project', 'IntercompanyCounterparty'];
const supported = new Set([...required, ...optional]);
const maxLines = 5000;
const maxJournals = 1000;
export class LedgerRefusal extends Error {}
function reject(message: string): never { throw new LedgerRefusal(message); }

// Bound cells and columns during scanning. A 10 MB string of commas must not allocate millions of cells.
function* records(text: string) {
  let row: string[] = [], cell = '', quoted = false, closed = false;
  function end() {
    if (row.length >= supported.size) reject('The GL CSV contains too many columns.');
    row.push(cell);
    cell = '';
    closed = false;
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === ',') end();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      end();
      if (row.some(Boolean)) yield row;
      row = [];
    } else if (c === '"' && !cell && !closed) quoted = true;
    else {
      if (c === '"' || closed) reject('Malformed CSV quoting. Correct the file before preview.');
      cell += c;
    }
    if (cell.length > 1000) reject('A GL CSV cell exceeds its supported length.');
  }
  if (quoted) reject('An unterminated CSV quote blocks import.');
  end();
  if (row.some(Boolean)) yield row;
}

type Line = {
  stableLineId: string; accountCode: string; debit: string; credit: string; originalCurrency: string;
  originalAmount: string; functionalAmount: string; partyIdentifier: string; branch: string; costCentre: string;
  department: string; project: string; intercompanyCounterparty: string;
};
type Journal = {
  stableJournalId: string; documentNumber: string; postingDate: string; documentDate: string | null;
  serviceDate: string | null; sourceUser: string; sourceSystem: string; reversalReference: string | null;
  isManual: boolean; isYearEnd: boolean; lines: Line[];
};
type Identity = { periodCode: string; bookCode: string; entity: string; currency: string };
export type LedgerFile = Identity & { explicitRiskMetadata: boolean; transactions: Journal[]; fileSha256: string; chunkDigest: string; normalizedDatasetDigest: string };
const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

function decodeRow(row: string[], columns: Map<string, number>, n: number) {
  if (row.length !== columns.size) reject(`CSV row ${n} has an unexpected number of cells.`);
  function cell(key: string, max = 100) {
    const value = (row[columns.get(key) ?? -1] ?? '').trim();
    if (value.length > max || /\p{Cc}/u.test(value)) reject(`CSV row ${n}, ${key}: unsupported text or length.`);
    return value;
  }
  function take(key: string, max = 100) {
    return cell(key, max) || reject(`CSV row ${n}, ${key}: a value is required.`);
  }
  function amount(key: string) {
    const text = take(key, 24);
    if (!/^-?\d{1,14}(?:\.\d{1,6})?$/.test(text))
      reject(`CSV row ${n}, ${key}: use an exact decimal with at most six decimal places; no exponent or separators.`);
    // Preserve the input scale for the System.Text.Json decimal fingerprint.
    return Decimal6.fromInput(text).toFixed(text.split('.')[1]?.length ?? 0);
  }
  function date(key: string, mandatory = false) {
    const raw = cell(key);
    if (!raw && !mandatory) return null;
    const d = new Date(raw + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || raw.startsWith('0000') || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw)
      reject(`CSV row ${n}, ${key}: use a real ISO date.`);
    return raw;
  }
  function flag(key: string) {
    const value = cell(key);
    if (value && value !== 'true' && value !== 'false') reject(`CSV row ${n}, ${key}: use true or false.`);
    return value === 'true';
  }
  const identity = { periodCode: take('PeriodCode'), bookCode: cell('BookCode'), entity: take('Entity', 200), currency: take('Currency', 3).toUpperCase() };
  const stableJournalId = take('JournalId', 200);
  const line = { stableLineId: take('LineId', 200), accountCode: take('AccountCode'), debit: amount('Debit'), credit: amount('Credit'),
    originalCurrency: take('OriginalCurrency', 3).toUpperCase(), originalAmount: amount('OriginalAmount'), functionalAmount: amount('FunctionalAmount'),
    partyIdentifier: cell('PartyIdentifier', 200), branch: cell('Branch'), costCentre: cell('CostCentre'), department: cell('Department'),
    project: cell('Project'), intercompanyCounterparty: cell('IntercompanyCounterparty', 200) };
  const header = { stableJournalId, documentNumber: take('DocumentNumber', 200), postingDate: date('PostingDate', true)!,
    documentDate: date('DocumentDate'), serviceDate: date('ServiceDate'), sourceUser: take('SourceUser', 200), sourceSystem: take('SourceSystem'),
    reversalReference: cell('ReversalReference', 200) || null, isManual: flag('IsManual'), isYearEnd: flag('IsYearEnd') };
  return { identity, header, line };
}

// Approximate ordinal ignore-case without locale-specific comparison or multi-letter expansions.
export function codeKey(value: string) {
  return Array.from(value, ch => {
    const upper = ch.toUpperCase();
    return ch === 'ı' || upper.length !== ch.length ? ch : upper;
  }).join('');
}
function ordered<T>(values: T[], id: (value: T) => string) {
  return [...values].sort((a, b) => id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0);
}

// Match ComputeGeneralLedgerChunkDigest, including ordinal order and unquoted decimal tokens.
// All four amounts have already passed the exact decimal grammar and scale checks.
function fingerprint(currency: string, journals: Journal[]) {
  const q = jsonText;
  const nullable = (s: string | null) => s === null ? 'null' : q(s);
  function line(l: Line) {
    return `{"StableLineId":${q(l.stableLineId)},"AccountCode":${q(l.accountCode)},"Debit":${l.debit},"Credit":${l.credit},` +
      `"OriginalCurrency":${q(l.originalCurrency)},"OriginalAmount":${l.originalAmount},"FunctionalAmount":${l.functionalAmount},` +
      `"PartyIdentifier":${q(l.partyIdentifier)},"Branch":${q(l.branch)},"CostCentre":${q(l.costCentre)},` +
      `"Department":${q(l.department)},"Project":${q(l.project)},"IntercompanyCounterparty":${q(l.intercompanyCounterparty)}}`;
  }
  // Feed the canonical JSON in order without retaining a second, escaped copy of every posting.
  const hash = createHash('sha256').update(`gl-import.chunk.v2\n{"Currency":${q(currency)},"Transactions":[`);
  for (const [index, j] of ordered(journals, j => j.stableJournalId).entries()) {
    if (index) hash.update(',');
    hash.update(`{"StableJournalId":${q(j.stableJournalId)},"DocumentNumber":${q(j.documentNumber)},"PostingDate":${q(j.postingDate)},` +
      `"DocumentDate":${nullable(j.documentDate)},"ServiceDate":${nullable(j.serviceDate)},"SourceUser":${q(j.sourceUser)},` +
      `"SourceSystem":${q(j.sourceSystem)},"ReversalReference":${nullable(j.reversalReference)},` +
      `"IsManual":${j.isManual},"IsYearEnd":${j.isYearEnd},"Lines":[`);
    for (const [position, posting] of ordered(j.lines, l => l.stableLineId).entries()) {
      if (position) hash.update(',');
      hash.update(line(posting));
    }
    hash.update(']}');
  }
  const chunkDigest = hash.update(']}').digest('hex');
  return { chunkDigest, normalizedDatasetDigest: digest('gl-import.single.v2\n' + chunkDigest) };
}

export const maxLedgerBytes = 10_000_000;
export function parseLedgerCsv(name: string, bytes: Uint8Array): LedgerFile {
  if (!/\.csv$/i.test(name) || !bytes.length || bytes.length > maxLedgerBytes)
    reject('Choose a GL CSV file up to 10,000,000 bytes. Other file profiles require a separately supported importer.');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF+/, ''); }
  catch { return reject('The GL CSV must be valid UTF-8 with supported exact values.'); }
  const rows = records(text);
  const header = rows.next().value;
  const countError = 'The GL CSV must contain 1 to 5,000 data rows.';
  if (!header) reject(countError);
  const columns = new Map(header.map((key, i) => [key, i]));
  if (columns.size !== header.length || !required.every(key => columns.has(key)) || !header.every(key => supported.has(key)))
    reject('Use the exact GL CSV v1 columns. Missing, duplicate or unsupported columns are refused.');
  const groups = new Map<string, Journal>();
  // Missing metadata remains valid for ordinary GL intake. It is never evidence
  // of a negative answer to either analysis question.
  const manual = columns.get('IsManual'), yearEnd = columns.get('IsYearEnd');
  let explicitRiskMetadata = manual !== undefined && yearEnd !== undefined;
  let scope: Identity | undefined;
  let n = 1;
  for (const row of rows) {
    if (++n > maxLines + 1) reject(countError);
    const { identity, header: info, line } = decodeRow(row, columns, n);
    if (manual === undefined || yearEnd === undefined || !row[manual].trim() || !row[yearEnd].trim()) explicitRiskMetadata = false;
    if (scope && JSON.stringify(scope) !== JSON.stringify(identity))
      reject(`CSV row ${n}: one file must describe one exact period, book, entity and functional currency.`);
    scope ??= identity;
    const key = codeKey(info.stableJournalId);
    const prior = groups.get(key);
    if (prior) {
      const { lines, ...metadata } = prior;
      if (JSON.stringify(metadata) !== JSON.stringify(info)) reject(`CSV row ${n}: journal metadata differs between its lines.`);
      lines.push(line);
    } else {
      if (groups.size >= maxJournals) reject('The interactive GL CSV profile supports at most 1,000 journals. Use the approved chunk importer for larger sources.');
      groups.set(key, { ...info, lines: [line] });
    }
  }
  if (!scope) reject(countError);
  const transactions = [...groups.values()];
  return { ...scope, explicitRiskMetadata, transactions, fileSha256: digest(bytes), ...fingerprint(scope.currency, transactions) };
}

export const ledgerDimensions = {
  branch: 'BRANCH', costCentre: 'COST_CENTRE', department: 'DEPARTMENT', project: 'PROJECT',
  intercompanyCounterparty: 'INTERCOMPANY_COUNTERPARTY',
} as const;
type Dimension = typeof ledgerDimensions[keyof typeof ledgerDimensions];
export type LedgerContext = {
  period: { code: string; startDate: string; endDate: string; currency: string; status: string };
  book: { code: string; status: string } | null;
  chart: {
    status: string; effectiveFrom: string; effectiveTo: string | null;
    accounts: readonly { code: string; isPosting: boolean; status: string }[];
  } | null;
  dimensions: readonly { type: Dimension; code: string; status: string }[];
};

// Call with the authorized client's current period, book, latest applicable chart and dimensions.
// The context is resolved by the service, never supplied as part of the incoming file.
export function validateLedgerFile(file: LedgerFile, context: LedgerContext) {
  const { period, book, chart } = context;
  if (period.code !== file.periodCode || !['ACTIVE', 'DRAFT'].includes(period.status))
    reject('The reporting period is closed or unavailable.');
  if ((book?.code ?? '') !== file.bookCode || (book && !['ACTIVE', 'DRAFT'].includes(book.status)))
    reject('The reporting book is closed or unavailable.');
  if (file.currency !== period.currency || !/^[A-Z]{3}$/.test(file.currency))
    reject('The GL currency does not match the selected reporting period.');
  if (chart?.status !== 'APPROVED' || chart.effectiveFrom > period.endDate || (chart.effectiveTo && chart.effectiveTo < period.startDate))
    reject('A published client chart is required before GL import.');
  const accounts = new Set<string>();
  for (const a of chart.accounts) {
    const key = codeKey(a.code);
    if (accounts.has(key)) reject('The client chart contains ambiguous account codes.');
    accounts.add(key);
  }
  const posting = new Set(chart.accounts.filter(a => a.isPosting && a.status === 'ACTIVE').map(a => codeKey(a.code)));
  const active = new Set(context.dimensions.filter(d => d.status === 'ACTIVE').map(d => d.type + ':' + codeKey(d.code)));
  const ids = new Set<string>();
  const lines = file.transactions.flatMap(j => j.lines);
  for (const line of lines) {
    const key = codeKey(line.stableLineId);
    if (ids.has(key)) reject('GL journal and line identities must be unique and non-empty.');
    ids.add(key);
  }
  for (const line of lines) {
    if (!posting.has(codeKey(line.accountCode)))
      reject(`GL line '${line.stableLineId}' references account '${line.accountCode}' that is missing, nonposting, or inactive in the selected client chart.`);
  }
  for (const journal of file.transactions) {
    if (journal.postingDate < period.startDate || journal.postingDate > period.endDate || !journal.lines.length)
      reject('Every GL journal must be populated and inside the selected period.');
    let balance = 0n;
    for (const l of journal.lines) {
      const debit = Decimal6.fromInput(l.debit).minor, credit = Decimal6.fromInput(l.credit).minor;
      const amount = Decimal6.fromInput(l.functionalAmount).minor, original = Decimal6.fromInput(l.originalAmount).minor;
      if (debit < 0n || credit < 0n || (debit > 0n && credit > 0n) || !/^[A-Z]{3}$/.test(l.originalCurrency) ||
          amount !== debit - credit || (l.originalCurrency === file.currency && original !== amount) ||
          (original !== 0n && (amount === 0n || (original < 0n) !== (amount < 0n))))
        reject('GL lines need valid original currency, normalized amounts, and signed functional value equal to the debit/credit posting.');
      balance += amount;
    }
    if (balance !== 0n) reject(`Journal ${journal.stableJournalId} is not balanced.`);
  }
  for (const line of lines) {
    for (const key of Object.keys(ledgerDimensions) as (keyof typeof ledgerDimensions)[]) {
      const code = line[key];
      if (code && !active.has(ledgerDimensions[key] + ':' + codeKey(code)))
        reject(`GL line '${line.stableLineId}' references an unavailable ${ledgerDimensions[key]} code '${code}'.`);
    }
  }
  return lines.length;
}

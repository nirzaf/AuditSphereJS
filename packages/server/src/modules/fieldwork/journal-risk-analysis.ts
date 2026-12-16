// Source: AuditSphere 68b7367 AccountingAnalysisService.JournalRisk and UiEndpoints.AccountingRecords.
import { Decimal6, MAX_INTEGER_DIGITS } from '../../platform/decimal6.js';

export type JournalRiskAnalysis = Readonly<{
  clientId: string; importBatchId: string; yearEnd: string; highValueThreshold: string; yearEndWindowDays: number;
}>;
export type JournalRiskTransaction = Readonly<{
  transactionId: string; stableJournalId: string; postingDate: string; isManual: boolean | null; isYearEnd: boolean | null;
  sourceUser: string | null; sourceSystem: string | null; reversalReference: string | null;
  /** Exact SUM of native scoped debit lines, not net balance, rounded amount, or a caller-supplied total. */
  debitTotal: string;
}>;
export type JournalRiskRule = 'MANUAL_ENTRY' | 'YEAR_END_ENTRY' | 'HIGH_VALUE_ENTRY' | 'REVERSAL_ENTRY' | 'MISSING_SOURCE_ORIGIN';
export type JournalRiskCandidate = Readonly<{
  criteriaVersion: 'journal-risk.v1'; transactionId: string; stableJournalId: string; postingDate: string;
  ruleCode: JournalRiskRule; reason: string; score: string; sourceOriginAvailable: boolean; absoluteAmount: string;
}>;
export class JournalRiskInputError extends Error {
  constructor(readonly code: 'request.invalid' | 'import.rejected' | 'gate.blocked', message: string) { super(message); }
}
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const zero = '00000000-0000-0000-0000-000000000000';
const maxTransactions = 5000;
const dayMillis = 86400000;
const dotnetDecimalMax = 79_228_162_514_264_337_593_543_950_335n;
const requestError = () => new JournalRiskInputError('request.invalid', 'The journal risk analysis parameters are invalid.');
const sourceError = () => new JournalRiskInputError('gate.blocked', 'The current sealed journal risk inputs are incomplete or invalid.');
const inputKeys = ['clientId','importBatchId','yearEnd','highValueThreshold','yearEndWindowDays'];
function guid(value: unknown): string | null {
  return typeof value === 'string' && uuid.test(value) && value !== zero ? value.toLowerCase() : null;
}
function day(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? date.valueOf() / dayMillis : null;
}
function exactDebit(value: unknown): Decimal6 | null {
  if (typeof value !== 'string' || !new RegExp('^[0-9]{1,' + String(MAX_INTEGER_DIGITS) + '}(?:\\.[0-9]{1,6})?$').test(value)) return null;
  return Decimal6.fromInput(value);
}
export function decodeJournalRiskAnalysis(body: unknown): JournalRiskAnalysis {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !inputKeys.includes(key))) throw requestError();
  const r: Record<string, unknown> = Object.fromEntries(Object.entries(body));
  const clientId = guid(r.clientId), importBatchId = guid(r.importBatchId), yearEnd = r.yearEnd;
  const yearEndWindowDays = r.yearEndWindowDays === undefined ? 5 : r.yearEndWindowDays;
  // Exact fixed-scale string input; tolerate .NET's explicit plus and redundant trailing zeroes only.
  const threshold = r.highValueThreshold;
  if (!clientId || !importBatchId || typeof yearEnd !== 'string' || day(yearEnd) === null ||
      typeof yearEndWindowDays !== 'number' || !Number.isInteger(yearEndWindowDays) || yearEndWindowDays < 0 || yearEndWindowDays > 90 ||
      typeof threshold !== 'string' || threshold.length > 32 || !/^\+?(?:\d+\.?\d*|\.\d+)$/.test(threshold)) throw requestError();
  const [whole, rawFraction = ''] = threshold.replace(/^\+/, '').split('.');
  const fraction = rawFraction.replace(/0+$/, '');
  const significantWhole = (whole || '0').replace(/^0+(?=\d)/, '');
  if (significantWhole.length > 29 || fraction.length > 6 || BigInt(significantWhole + fraction) > dotnetDecimalMax) throw requestError();
  const highValue = Decimal6.from(significantWhole + (fraction ? '.' + fraction : ''));
  if (!highValue.isPositive()) throw requestError();
  return { clientId, importBatchId, yearEnd, highValueThreshold: highValue.toFixed(), yearEndWindowDays };
}
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const present = (v: string | null) => !!v?.trim();

/** Invoke only after checking exact scope, selected sealed batch currentness and strict explicit-metadata provenance. */
export function analyzeJournalRisk(input: JournalRiskAnalysis, transactions: readonly JournalRiskTransaction[],
  period: { startDate: string; endDate: string }): JournalRiskCandidate[] {
  const baseDay = day(input.yearEnd), startDay = day(period.startDate), endDay = day(period.endDate);
  if (baseDay === null || startDay === null || endDay === null || baseDay < startDay || baseDay > endDay)
    throw new JournalRiskInputError('request.invalid', 'The analysis year-end is outside the imported reporting period.');
  if (transactions.length > maxTransactions)
    throw new JournalRiskInputError('import.rejected', 'Journal risk analysis is bounded; select a smaller sealed batch.');
  const threshold = /^\d{1,29}\.\d{6}$/.test(input.highValueThreshold) ? Decimal6.from(input.highValueThreshold) : null;
  if (!threshold?.isPositive()) throw requestError();
  const ids = new Set<string>();
  const records = transactions.map(record => {
    if (typeof record.isManual !== 'boolean' || typeof record.isYearEnd !== 'boolean')
      throw new JournalRiskInputError('gate.blocked', 'Journal risk analysis requires recorded manual and year-end flags. Unknown native metadata cannot be treated as false.');
    const id = guid(record.transactionId), d = day(record.postingDate), debit = exactDebit(record.debitTotal);
    if (!id || ids.has(id) || d === null || d < startDay || d > endDay || !debit || typeof record.stableJournalId !== 'string' ||
      !record.stableJournalId.trim() || record.stableJournalId.length > 200 ||
      [record.sourceUser, record.sourceSystem, record.reversalReference].some(v => v !== null && typeof v !== 'string')) throw sourceError();
    ids.add(id);
    return { ...record, transactionId: id, d, debit };
  });
  records.sort((a, b) => a.d - b.d || compare(a.stableJournalId, b.stableJournalId) || compare(a.transactionId, b.transactionId));
  const results: JournalRiskCandidate[] = [];
  for (const r of records) {
    const sourceOriginAvailable = present(r.sourceUser) && present(r.sourceSystem);
    const absoluteAmount = r.debit.toFixed();
    const add = (ruleCode: JournalRiskRule, reason: string, score: string) => results.push({
      criteriaVersion: 'journal-risk.v1', transactionId: r.transactionId, stableJournalId: r.stableJournalId,
      postingDate: r.postingDate, ruleCode, reason, score, sourceOriginAvailable, absoluteAmount,
    });
    if (r.isManual) add('MANUAL_ENTRY', 'Review indicator: manual journal requires corroboration; it is not a fraud conclusion.', '70');
    if (r.isYearEnd || Math.abs(r.d - baseDay) <= input.yearEndWindowDays)
      add('YEAR_END_ENTRY', 'Review indicator: posting is within the configured year-end window; it is not a fraud conclusion.', '60');
    if (r.debit.compare(threshold) >= 0)
      add('HIGH_VALUE_ENTRY', 'Review indicator: debit amount ' + r.debit.toFixed(2) + ' meets the configured threshold; it is not a fraud conclusion.', '80');
    if (present(r.reversalReference))
      add('REVERSAL_ENTRY', 'Review indicator: journal has a reversal reference and requires linkage review; it is not a fraud conclusion.', '50');
    if (!sourceOriginAvailable)
      add('MISSING_SOURCE_ORIGIN', 'Review indicator: source user or source system is unavailable; origin could not be corroborated.', '90');
  }
  return results;
}

const flagKeys = ['clientId', 'importBatchId', 'transactionId', 'ruleCode', 'reason', 'score',
  'evidenceReference', 'selectedForTesting', 'managementExplanation', 'corroborationReference'];
// The source command records a person's judgment. It does not accept a clearance,
// a provider receipt or a claim that an analysis was reproduced on the server.
export function decodeJournalRiskFlag(body: unknown) {
  const reject = (): never => { throw new JournalRiskInputError('request.invalid',
    'A journal indicator requires an exact import and journal, bounded rule, reason, score and evidence.'); };
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !flagKeys.includes(k))) return reject();
  const r: Record<string, unknown> = Object.fromEntries(Object.entries(body));
  const clientId = guid(r.clientId), importBatchId = guid(r.importBatchId), transactionId = guid(r.transactionId);
  const text = (value: unknown, max: number, optional = false) => {
    if (optional && (value === undefined || value === null)) return '';
    if (typeof value !== 'string' || value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)) return reject();
    const normalized = value.trim();
    if ((!optional && !normalized) || normalized.length > max) return reject();
    return normalized;
  };
  const ruleCode = text(r.ruleCode, 100).toUpperCase();
  const selectedForTesting = r.selectedForTesting === undefined ? false : r.selectedForTesting;
  if (!clientId || !importBatchId || !transactionId || ruleCode.length > 100 || typeof selectedForTesting !== 'boolean' ||
      typeof r.score !== 'string' || r.score.length > 32 || !/^\+?(?:\d+\.?\d*|\.\d+)$/.test(r.score)) return reject();
  const [whole, decimals = ''] = r.score.replace(/^\+/, '').split('.');
  const fraction = decimals.replace(/0+$/, '');
  const integral = (whole || '0').replace(/^0+(?=\d)/, '');
  if (fraction.length > 6 || BigInt(integral) > 100n || (integral === '100' && fraction)) return reject();
  return { clientId, importBatchId, transactionId, ruleCode, selectedForTesting,
    score: Decimal6.from(integral + (fraction ? '.' + fraction : '')).toFixed(),
    reason: text(r.reason, 2000), evidenceReference: text(r.evidenceReference, 2000),
    managementExplanation: text(r.managementExplanation, 4000, true),
    corroborationReference: text(r.corroborationReference, 2000, true) };
}

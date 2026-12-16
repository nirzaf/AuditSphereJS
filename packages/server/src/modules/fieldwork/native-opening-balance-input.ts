// Source: .NET 68b7367 AuditOpeningBalanceWorkspace and AuditPlanningCompletionService.
import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { jsonText } from '../../platform/dotnet-json.js';

export type OpeningBalanceAction = 'PREPARE' | 'REVIEW';
export type OpeningBalanceFields = {
  procedureId: null; priorPeriodId: null; priorReference: string; asOfDate: string; currency: string;
  openingSignedTotal: string; agreedSignedTotal: string; accountingPoliciesConsistent: boolean;
  rationale: string; evidenceReferences: string[];
};
export type OpeningBalanceCommand = {
  requestId: string; expectedRevision: string; reviewBasis: string; fields: OpeningBalanceFields | null;
  expectedVerificationId: string | null; comment: string | null; expectedRequestHash: string | null; reviewed: boolean;
};

export class OpeningBalanceInputError extends Error {
  constructor(readonly code: 'mapping.invalid' | 'scope.denied', message: string) { super(message); }
}

const limit = Decimal6.fromInput('9999999999999.999999');
const maxRevision = 9_223_372_036_854_775_807n;
const hash = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const zero = '00000000-0000-0000-0000-000000000000';
const invalid = () => new OpeningBalanceInputError('mapping.invalid', 'Use bounded evidence, exact figures and the current opening-balance identity and revision.');
const plainText = (value: string) => !/[\u0000\ud800-\udfff]/u.test(value);
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const props = Object.entries(value);
  if (props.some(([key]) => !keys.includes(key))) throw invalid();
  return Object.fromEntries(props);
}
function exactId(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value) || value === zero) throw invalid();
  return value.toLowerCase();
}
function string(value: unknown, max: number, required = false): string {
  if (typeof value !== 'string' || !plainText(value) || value.length > max || (required && !value)) throw invalid();
  return value;
}
export function decodeOpeningBalanceDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) throw invalid();
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw invalid();
  return value;
}
function amount(value: unknown): Decimal6 {
  if (typeof value !== 'string' || value.length > 22 || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value)) throw invalid();
  const [whole = '', rawFraction = ''] = value.replace(/^[+-]/, '').split('.');
  const fraction = rawFraction.replace(/0+$/, '');
  if (fraction.length > 6) throw invalid();
  const decimal = Decimal6.fromInput((value.startsWith('-') ? '-' : '') + (whole || '0') + (fraction ? '.' + fraction : ''));
  if (decimal.abs().compare(limit) > 0) throw invalid();
  return decimal;
}
export function calculateOpeningBalance(openingSignedTotal: string, agreedSignedTotal: string, accountingPoliciesConsistent: boolean) {
  const difference = amount(openingSignedTotal).subtract(amount(agreedSignedTotal));
  if (difference.abs().compare(limit) > 0) throw invalid();
  const comparisonResolved = difference.isZero();
  const conclusion = !comparisonResolved ? 'DIFFERENCES_UNRESOLVED' : accountingPoliciesConsistent ? 'AGREED' : 'DIFFERENCES_RESOLVED';
  return { differenceAmount: difference.toTrimmed(), conclusion, comparisonResolved } as const;
}
export function decodeOpeningBalanceFields(value: unknown): OpeningBalanceFields {
  const f = record(value, ['procedureId', 'priorPeriodId', 'priorReference', 'asOfDate', 'currency', 'openingSignedTotal',
    'agreedSignedTotal', 'accountingPoliciesConsistent', 'rationale', 'evidenceReferences']);
  if (f.procedureId != null) exactId(f.procedureId);
  if (f.priorPeriodId != null) exactId(f.priorPeriodId);
  if (f.procedureId != null || f.priorPeriodId != null) {
    throw new OpeningBalanceInputError('scope.denied', 'Linked procedure or reporting period is not supported by manual opening-balance verification.');
  }
  const priorReference = string(typeof f.priorReference === 'string' ? f.priorReference.trim() : f.priorReference, 200, true);
  const asOfDate = decodeOpeningBalanceDate(f.asOfDate);
  const currency = typeof f.currency === 'string' ? f.currency.trim() : '';
  if (!/^[A-Za-z]{3}$/.test(currency) || typeof f.accountingPoliciesConsistent !== 'boolean' || !Array.isArray(f.evidenceReferences)) throw invalid();
  const rationale = string(typeof f.rationale === 'string' ? f.rationale.trim() : f.rationale, 2000, true);
  const evidenceReferences = f.evidenceReferences.flatMap((item: unknown) => item === null ? [] :
    [string(typeof item === 'string' ? item.trim() : item, 20_000)]).filter(Boolean);
  if (!evidenceReferences.length || evidenceReferences.map(jsonText).join(',').length + 2 > 20_000) throw invalid();
  const openingSignedTotal = amount(f.openingSignedTotal).toTrimmed();
  const agreedSignedTotal = amount(f.agreedSignedTotal).toTrimmed();
  return { procedureId: null, priorPeriodId: null, priorReference, asOfDate, currency: currency.toUpperCase(),
    openingSignedTotal, agreedSignedTotal, accountingPoliciesConsistent: f.accountingPoliciesConsistent, rationale, evidenceReferences };
}
export function decodeOpeningBalanceCommand(value: unknown, action: OpeningBalanceAction): OpeningBalanceCommand {
  const r = record(value, ['requestId','expectedRevision','reviewBasis','fields','expectedVerificationId','comment','expectedRequestHash','reviewed']);
  const requestId = exactId(r.requestId);
  const { expectedRevision, reviewBasis } = r;
  if (typeof expectedRevision !== 'string' || !/^(?:0|[1-9]\d{0,18})$/.test(expectedRevision) ||
      BigInt(expectedRevision) >= maxRevision || typeof reviewBasis !== 'string' || !hash.test(reviewBasis)) throw invalid();
  const expectedVerificationId = r.expectedVerificationId == null ? null : exactId(r.expectedVerificationId);
  if ((expectedVerificationId === null) !== (expectedRevision === '0') ||
      (action === 'REVIEW' && (expectedVerificationId === null || r.fields != null)) ||
      (action === 'PREPARE' && r.comment != null)) throw invalid();
  const comment = r.comment == null ? null : string(r.comment, 2000).trim();
  const expectedRequestHash = r.expectedRequestHash ?? null;
  if ((expectedRequestHash !== null && (typeof expectedRequestHash !== 'string' || !hash.test(expectedRequestHash))) ||
      (r.reviewed !== undefined && typeof r.reviewed !== 'boolean')) throw invalid();
  const fields = action === 'PREPARE' ? decodeOpeningBalanceFields(r.fields) : null;
  return { requestId, expectedRevision, reviewBasis, fields, expectedVerificationId, comment, expectedRequestHash, reviewed: r.reviewed === true };
}

const sourceJson = (value: unknown) => JSON.stringify(value).replace(/"(?:[^"\\]|\\.)*"/g, token => jsonText(JSON.parse(token)));
export function openingBalanceCommandHash(
  actor: { firmId: string; userId: string; sessionEpoch: bigint }, engagementId: string,
  action: OpeningBalanceAction, r: OpeningBalanceCommand,
): string {
  const input = sourceJson({ expectedRevision: r.expectedRevision, reviewBasis: r.reviewBasis,
    expectedVerificationId: r.expectedVerificationId, fields: r.fields, comment: r.comment });
  const body = '{"schema":"opening-balance-command-v1","firmId":' + jsonText(actor.firmId) +
    ',"userId":' + jsonText(actor.userId) + ',"sessionEpoch":' + actor.sessionEpoch.toString() +
    ',"engagementId":' + jsonText(engagementId) + ',"action":' + jsonText(action) +
    ',"requestId":' + jsonText(r.requestId) + ',"input":' + jsonText(input) + '}';
  return createHash('sha256').update(body).digest('hex');
}

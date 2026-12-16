// AuditSphere 68b7367: AnalyticalReviewPreparationWorkspace and AccountingAnalysisService.AnalyticalReview.
import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { jsonText } from '../../platform/dotnet-json.js';

type Phase = 'preview' | 'execute';
export type AnalyticalPreparationFields = Readonly<{
  periodId: string; comparisonPeriodId: string | null; area: string; measure: string;
  currentAmount: string; priorAmount: string; budgetAmount: string | null; denominatorBasis: string;
  formulaVersion: string; explanation: string; seasonalityExplanation: string;
}>;
export type AnalyticalPreparationCommand = Readonly<{
  requestId: string; reviewBasis: string; fields: AnalyticalPreparationFields;
  reason: string; evidenceReference: string; reviewed: boolean;
}>;
export type AnalyticalPreparationScope = Readonly<{ clientId: string; engagementId: string; currency: string }>;
export class AnalyticalPreparationInputError extends Error {
  readonly code = 'request.invalid';
  constructor(message = 'Enter bounded analytical fields, exact six-decimal amounts, a reason and an evidence reference.') { super(message); }
}
const zero = '00000000-0000-0000-0000-000000000000';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const money = /^-?[0-9]{1,13}(?:\.[0-9]{1,6})?$/;
const limit = Decimal6.fromInput('9999999999999.999999');
const bad = () => new AnalyticalPreparationInputError();
function obj(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw bad();
  return Object.fromEntries(Object.entries(value));
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value) || value === zero) throw bad();
  return value.toLowerCase();
}
function text(value: unknown, max: number, required = true): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()) ||
      /[\u0000\ud800-\udfff]/u.test(value)) throw bad();
  return value;
}
function amount(value: unknown): string {
  if (typeof value !== 'string' || !money.test(value)) throw bad();
  return value;
}
export function analyticalPreparationDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) throw bad();
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw bad();
  return value;
}

export function decodeAnalyticalPreparation(body: unknown, phase: Phase): AnalyticalPreparationCommand {
  const r = obj(body, ['requestId','reviewBasis','fields','reason','evidenceReference','reviewed']);
  if (typeof r.reviewBasis !== 'string' || !/^[0-9a-f]{64}$/.test(r.reviewBasis) ||
      (r.reviewed !== undefined && typeof r.reviewed !== 'boolean') || (phase === 'execute' && r.reviewed !== true)) throw bad();
  const f = obj(r.fields, ['periodId','comparisonPeriodId','area','measure','currentAmount','priorAmount','budgetAmount',
    'denominatorBasis','formulaVersion','explanation','seasonalityExplanation','reason','evidenceReference']);
  const reason = text(r.reason, 4000).trim(), evidenceReference = text(r.evidenceReference, 2000).trim();
  if ((Object.hasOwn(f, 'reason') && text(f.reason, 4000).trim() !== reason) ||
      (Object.hasOwn(f, 'evidenceReference') && text(f.evidenceReference, 2000).trim() !== evidenceReference)) throw bad();
  const budget = f.budgetAmount;
  const budgetAmount = budget == null ? null : typeof budget === 'string' && budget.length <= 21 && !budget.trim() ? budget : amount(budget);
  const fields = Object.freeze({ periodId: id(f.periodId), comparisonPeriodId: f.comparisonPeriodId == null ? null : id(f.comparisonPeriodId),
    area: text(f.area, 80), measure: text(f.measure, 100), currentAmount: amount(f.currentAmount),
    priorAmount: amount(f.priorAmount), budgetAmount, denominatorBasis: text(f.denominatorBasis, 200),
    formulaVersion: text(f.formulaVersion, 100), explanation: text(f.explanation, 4000),
    seasonalityExplanation: text(f.seasonalityExplanation, 2000, false) });
  return Object.freeze({ requestId: id(r.requestId), reviewBasis: r.reviewBasis, fields, reason, evidenceReference, reviewed: r.reviewed === true });
}

const json = (value: unknown): string => JSON.stringify(value).replace(/"(?:[^"\\]|\\.)*"/g, token => jsonText(JSON.parse(token)));
const hash = (encoded: string) => createHash('sha256').update(encoded).digest('hex');

export function analyticalPreparationRequestHash(actor: { firmId: string; userId: string; sessionEpoch: bigint },
  engagementId: string, command: AnalyticalPreparationCommand): string {
  const f = command.fields;
  const fields = { PeriodId: f.periodId, ComparisonPeriodId: f.comparisonPeriodId, Area: f.area, Measure: f.measure,
    CurrentAmount: f.currentAmount, PriorAmount: f.priorAmount, BudgetAmount: f.budgetAmount, DenominatorBasis: f.denominatorBasis,
    FormulaVersion: f.formulaVersion, Explanation: f.explanation, SeasonalityExplanation: f.seasonalityExplanation };
  return hash('{"FirmId":' + json(id(actor.firmId)) + ',"UserId":' + json(id(actor.userId)) +
    ',"SessionEpoch":' + actor.sessionEpoch.toString() + ',"engagementId":' + json(id(engagementId)) +
    ',"RequestId":' + json(command.requestId) + ',"ReviewBasis":' + json(command.reviewBasis) +
    ',"Fields":' + json(fields) + ',"Reason":' + json(command.reason) + ',"EvidenceReference":' + json(command.evidenceReference) + '}');
}
function sourceNumber(raw: string, value: Decimal6): string {
  // .NET decimal preserves valid input scale <= 6 even when fewer digits would represent the value.
  return value.toFixed(raw.split('.')[1]?.length ?? 0);
}

/** Call only after verifying the scope, period chronology, current generation, grants and hold/freeze inside the owner. */
export function projectAnalyticalPreparation(scope: AnalyticalPreparationScope, fields: AnalyticalPreparationFields) {
  const clientId = id(scope.clientId), engagementId = id(scope.engagementId), currency = scope.currency;
  if (!/^[A-Z]{3}$/.test(currency)) throw bad();
  const { periodId, comparisonPeriodId } = fields;
  if (periodId === comparisonPeriodId) throw bad();
  const current = Decimal6.fromInput(amount(fields.currentAmount)), prior = Decimal6.fromInput(amount(fields.priorAmount));
  const budget = fields.budgetAmount?.trim() ? Decimal6.fromInput(amount(fields.budgetAmount)) : null;
  const ratio = prior.isZero() ? null : current.subtract(prior).divide(prior.abs());
  if (ratio && ratio.abs().compare(limit) > 0) throw new AnalyticalPreparationInputError('Analytical comparison exceeds supported monetary precision.');
  const area = fields.area.trim().toUpperCase(), measure = fields.measure.trim(), denominatorBasis = fields.denominatorBasis.trim();
  if (area.length > 80) throw bad();
  const formulaVersion = fields.formulaVersion.trim(), explanation = fields.explanation.trim();
  const seasonalityExplanation = fields.seasonalityExplanation.trim();
  const flags = [...(current.minor < 0n || prior.minor < 0n ? ['NEGATIVE_BALANCE'] : []),
    ...(seasonalityExplanation ? ['SEASONAL_MOVEMENT'] : [])];
  if (!flags.length) flags.push('NONE');
  const inputSnapshotJson =
    '{"ClientId":' + json(clientId) + ',"EngagementId":' + json(engagementId) +
    ',"PeriodId":' + json(periodId) + ',"ComparisonPeriodId":' + json(comparisonPeriodId) +
    ',"Area":' + json(area) + ',"Measure":' + json(measure) +
    ',"CurrentAmount":' + sourceNumber(fields.currentAmount, current) + ',"PriorAmount":' + sourceNumber(fields.priorAmount, prior) +
    ',"BudgetAmount":' + (budget && fields.budgetAmount !== null ? sourceNumber(fields.budgetAmount, budget) : 'null') +
    ',"Currency":' + json(currency) + ',"DenominatorBasis":' + json(denominatorBasis) + ',"FormulaVersion":' + json(formulaVersion) +
    ',"MovementFlags":' + json(flags) + ',"SeasonalityExplanation":' + json(seasonalityExplanation) + ',"Explanation":' + json(explanation) + '}';
  if (inputSnapshotJson.length > 64_000) throw bad();
  return { clientId, engagementId, periodId, comparisonPeriodId, area, measure, currency, denominatorBasis,
    formulaVersion, explanation, seasonalityExplanation, movementFlags: flags.join(','), inputSnapshotJson, inputHash: hash(inputSnapshotJson),
    currentAmount: current.toFixed(), priorAmount: prior.toFixed(), budgetAmount: budget?.toFixed() ?? null, ratio: ratio?.toFixed() ?? null,
    status: ratio ? 'DRAFT' : 'INSUFFICIENT_DATA', reviewConclusion: '', reviewedByUserId: null, reviewedAt: null } as const;
}

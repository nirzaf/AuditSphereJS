import { createHash } from 'node:crypto';
import type { Scope } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { TransactionClient as Tx } from '../../platform/unit-of-work.js';
import type { planningSources } from '../fieldwork/public.js';
import { calculateMateriality, deriveBenchmark, materialityBenchmarks, materialityPolicyVersion, validateMateriality, type MaterialityRanges } from './materiality.js';

type PeriodAdjustment = { description: string; amount: string; reason: string };

export function periodAmount(base: string | null, kind: string, items?: PeriodAdjustment[]) {
  if (!base || !Decimal6.from(base).isPositive()) return null;
  if (items == null) return Decimal6.from(base);
  if (kind !== 'PROFIT_BEFORE_TAX' || !items.length) return null;
  const amount = Decimal6.from(base).add(Decimal6.sum(items.map(item => Decimal6.from(item.amount))));
  return amount.isPositive() && amount.toFixed(6).split('.')[0]!.length <= 22 ? amount : null;
}

const labels = {
  REVENUE: 'Revenue (income section)',
  PROFIT_BEFORE_TAX: 'Profit before tax (mapped balances before adjustments, excluding tax)',
  TOTAL_ASSETS: 'Total assets', NET_ASSETS: 'Equity / net assets (assets less liabilities)',
};

export function sourceView(selected: Awaited<ReturnType<typeof planningSources>>['selected']) {
  if (!selected) return null;
  const { mappingId, ...metadata } = selected.context;
  const lines = selected.lines.map(l => ({ ...l, amount: Decimal6.from(l.amount) }));
  const options = materialityBenchmarks.map(kind => {
    const derived = deriveBenchmark(kind, lines);
    return { kind, destinationCode: null, label: labels[kind], amount: derived?.amount.toFixed(6) ?? null, lineCount: derived?.lineCount ?? 0 };
  });
  return { ...metadata, mappingVersionId: mappingId, options };
}

type Selection = NonNullable<Parameters<typeof sourceView>[0]>;
type Input = { periodAdjustments?: PeriodAdjustment[]; benchmarkKind: string; ratePercent: string; performancePercent: string; trivialPercent: string;
  rationale: string; qualitativeConsiderations: string | null; mappingId: string | null };
type Fixed = { toFixed(scale: number): string };
type Fingerprint = { periodAdjustments?: PeriodAdjustment[]; periodMappingId: string | null; mappingVersion: number | null; datasetId: string | null;
  datasetDigest: string | null; explicitContext: boolean | null; taxonomyVersionId: string; benchmarkKind: string;
  benchmarkRationale: string | null; qualitativeConsiderations: string | null; sourceLineCount: number; currency: string;
  benchmarkAmount: Fixed; ratePercent: Fixed; performancePercent: Fixed; trivialPercent: Fixed; planningMateriality: Fixed };

export function periodHash(input: Fingerprint) {
  return createHash('sha256').update(JSON.stringify(['period.materiality.v1', materialityPolicyVersion,
    input.periodMappingId, input.mappingVersion, input.datasetId, input.datasetDigest, input.explicitContext,
    input.taxonomyVersionId, input.benchmarkKind, input.benchmarkRationale, input.qualitativeConsiderations,
    input.sourceLineCount, input.currency, input.benchmarkAmount.toFixed(6), input.ratePercent.toFixed(6),
    input.performancePercent.toFixed(6), input.trivialPercent.toFixed(6), input.planningMateriality.toFixed(6),
    ...(input.periodAdjustments == null ? [] : [input.periodAdjustments])])).digest('hex');
}

export function periodProposal(source: NonNullable<ReturnType<typeof sourceView>>, input: Input, ranges: MaterialityRanges) {
  const option = source.options.find(o => o.kind === input.benchmarkKind);
  const rate = Decimal6.from(input.ratePercent), performance = Decimal6.from(input.performancePercent), trivial = Decimal6.from(input.trivialPercent);
  const error = validateMateriality(input.benchmarkKind, rate, performance, trivial, ranges);
  if (error) return { error };
  if (!option?.amount || !Decimal6.from(option.amount).isPositive()) return { error: 'Select a positive mapped benchmark.' };
  const amount = periodAmount(option.amount, input.benchmarkKind, input.periodAdjustments);
  if (!amount) return { error: 'Adjusted profit must be positive and within the supported amount range.' };
  const figures = calculateMateriality(amount, option.lineCount, rate, performance, trivial);
  if (!figures.sadThreshold.isPositive()) return { error: 'The calculated thresholds must be positive.' };
  return { figures };
}

export async function savePeriodAssessment(tx: Tx, scope: Scope, actorId: string, input: Input,
  selection: Selection, figures: NonNullable<ReturnType<typeof periodProposal>['figures']>) {
  const c = selection.context;
  const lineage = { ...(input.periodAdjustments && { periodAdjustments: input.periodAdjustments }), periodMappingId: c.mappingId, mappingVersion: c.mappingVersion, datasetId: c.datasetId,
    datasetDigest: c.datasetDigest, explicitContext: !!input.mappingId, taxonomyVersionId: selection.taxonomyId,
    benchmarkKind: input.benchmarkKind, benchmarkRationale: input.rationale, qualitativeConsiderations: input.qualitativeConsiderations,
    sourceLineCount: figures.sourceLineCount, currency: c.currency };
  const inputHash = periodHash({ ...lineage, benchmarkAmount: figures.benchmarkAmount, planningMateriality: figures.planningMateriality,
    ratePercent: Decimal6.from(input.ratePercent), performancePercent: Decimal6.from(input.performancePercent),
    trivialPercent: Decimal6.from(input.trivialPercent) });
  const head = await tx.materialityAssessment.aggregate({ where: scope, _max: { calculatedAt: true } });
  const assessment = await tx.materialityAssessment.create({ data: { ...scope, ...lineage, inputHash,
    calculatedBy: actorId, calculatedAt: new Date(Math.max(Date.now(), (head._max.calculatedAt?.getTime() ?? 0) + 1)),
    policyVersion: materialityPolicyVersion, ratePercent: input.ratePercent, performancePercent: input.performancePercent,
    trivialPercent: input.trivialPercent, benchmarkAmount: figures.benchmarkAmount.toFixed(6),
    rawPlanningMateriality: figures.rawPlanningMateriality.toFixed(6), planningMateriality: figures.planningMateriality.toFixed(6),
    tolerableError: figures.tolerableError.toFixed(6), sadThreshold: figures.sadThreshold.toFixed(6) } });
  const assessmentId = assessment.id;
  await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId, action: 'MATERIALITY_CALCULATED',
    payload: { assessmentId, inputHash, benchmarkKind: input.benchmarkKind, mappingId: c.mappingId, mappingVersion: c.mappingVersion,
      datasetId: c.datasetId, datasetDigest: c.datasetDigest, explicitContext: !!input.mappingId } } });
  return { assessmentId };
}

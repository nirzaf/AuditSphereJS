import { createHash } from 'node:crypto';
import { Prisma, type RetainedAnalyticalReview } from '../../generated/prisma/client.js';
import { db as root } from '../../platform/db.js';
import type { Prisma as Database } from '../../generated/prisma/client.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { accountingGeneration } from './period-acceptance.js';
import { denied, digest } from './period-journal.js';
import { authorizeEvidence } from './specialist-inspection.js';

export function validateAnalyticalInputs(a: RetainedAnalyticalReview, hash: string | null) {
  const raw = a.inputSnapshotJson;
  if (!hash || !raw || raw.length > 64000 || createHash('sha256').update(raw).digest('hex') !== hash) return false;
  // Bun supplies each numeric token's original text, including digits beyond binary64 precision.
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(raw, (_key: string, value: unknown, context?: { source?: string }) =>
      typeof value === 'number' && context?.source ? new Prisma.Decimal(context.source) : value);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) return false;
    throw error;
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  const amount = (v: unknown, expected: Prisma.Decimal | null) => expected === null ? v === null :
    v instanceof Prisma.Decimal && v.eq(expected);
  const guid = (v: unknown, expected: string | null) => expected === null ? v === null :
    typeof v === 'string' && v.toLowerCase() === expected;
  const prior = Decimal6.fromInput(a.priorAmount.toFixed(6));
  const current = Decimal6.fromInput(a.currentAmount.toFixed(6));
  const ratio = prior.minor === 0n ? null : current.subtract(prior).divide(prior.abs()).toFixed();
  return guid(p.ClientId, a.clientId) && guid(p.EngagementId, a.engagementId) && guid(p.PeriodId, a.periodId) &&
    guid(p.ComparisonPeriodId, a.comparisonPeriodId) && p.Area === a.area && p.Measure === a.measure &&
    p.Currency === a.currency && p.DenominatorBasis === a.denominatorBasis && p.FormulaVersion === a.formulaVersion &&
    p.SeasonalityExplanation === a.seasonalityExplanation && p.Explanation === a.explanation &&
    amount(p.CurrentAmount, a.currentAmount) && amount(p.PriorAmount, a.priorAmount) && amount(p.BudgetAmount, a.budgetAmount) &&
    Array.isArray(p.MovementFlags) && p.MovementFlags.every(x => typeof x === 'string' && !x.includes(',')) &&
    p.MovementFlags.join(',') === a.movementFlags && ratio === (a.ratio?.toFixed(6) ?? null) &&
    !!a.measure && !!a.denominatorBasis && !!a.formulaVersion;
}

async function read(actor: StaffSessionActor, id: string, page: number, db: Database.TransactionClient) {
  const a = await db.retainedAnalyticalReview.findFirst({ where: { id, firmId: actor.firmId },
    include: { period: { select: { currency: true, periodCode: true, basis: true, revision: true, status: true } },
      comparison: { select: { currency: true, periodCode: true } },
      engagement: { select: { serviceRoute: true, name: true, client: { select: { name: true } } } } } });
  if (!a) throw denied();
  const { clientId, engagementId, periodId, engagement, period, area, status, createdAt, createdByUserId, reviewedAt, reviewedByUserId } = a;
  const scope = await authorizeEvidence(actor, engagementId, clientId, db);
  const { inputGeneration: currentGeneration } = await accountingGeneration(db, scope);
  const inputGeneration = Number(a.inputGeneration);
  const replayDigest = /^[a-f0-9]{64}$/i.test(a.inputHash) ? a.inputHash.toLowerCase() : null;
  const replayMatchesInputs = validateAnalyticalInputs(a, replayDigest);
  const blockers: string[] = [];
  if (!replayMatchesInputs) blockers.push('The replay digest or typed analytical input snapshot does not match the retained inputs. No replay is inferred.');
  if (!a.ratio) blockers.push('The prior amount does not provide a denominator. Insufficient data is retained explicitly; no zero ratio is supplied.');
  if (a.currency !== period.currency) blockers.push('The analytical currency differs from the exact reporting period.');
  if (a.comparison && a.comparison.currency !== a.currency) blockers.push('The comparison currency differs from the retained analytical currency.');
  if (status === 'STALE') blockers.push('This evidence is explicitly stale. Prepare a new revision before relying on it.');
  const currentChecksPass = inputGeneration > 0 && inputGeneration === currentGeneration;
  if (!currentChecksPass) blockers.push('The retained input generation is missing or differs from the current client generation. Historical review is not current input proof.');
  const inputsCurrent = !blockers.length;
  if (['APPROVED', 'CLEARED', 'NOT_AN_ISSUE'].includes(status) && (!reviewedAt || !reviewedByUserId || reviewedByUserId === createdByUserId))
    blockers.push('An independent retained reviewer decision is unavailable. No current approval is inferred.');
  const details = [
    ['MEASURE', 'Measure', a.measure], ['DENOMINATOR', 'Denominator basis', a.denominatorBasis],
    ['FORMULA', 'Declared formula version', a.formulaVersion], ['MOVEMENT', 'Movement indicators', a.movementFlags],
    ['SEASONALITY', 'Seasonality explanation', a.seasonalityExplanation], ['EXPLANATION', 'Preparer explanation', a.explanation],
    ['CONCLUSION', 'Retained reviewer conclusion', a.reviewConclusion],
  ];
  if (a.comparison) details.push(['COMPARISON', 'Comparison period', a.comparison.periodCode]);
  const amount = (key: string, label: string, v: Prisma.Decimal | null) =>
    ({ key, label, value: v?.toFixed(6) ?? null, unit: key === 'RATIO' ? 'RATIO' : 'REPORTING_CURRENCY' });
  return { id, kind: 'ANALYTICAL', clientId, clientName: engagement.client.name, engagementId,
    engagementName: engagement.serviceRoute || engagement.name, periodId, periodCode: period.periodCode, basis: period.basis,
    currency: period.currency, area, status, version: null, inputGeneration, currentGeneration, inputsCurrent,
    source: { kind: 'GENERATION_BOUND', id: null, reconciliationId: null, retainedDigest: null, currentDigest: null,
      currentChecksPass, description: 'This record retains period and client-generation inputs. It does not retain an exact TB or GL source identity.' },
    assumptionsDigest: null, replayDigest, replayMatchesInputs, proposedJournalId: null, createdAt, createdByUserId, reviewedAt, reviewedByUserId,
    amounts: [amount('CURRENT', 'Current amount', a.currentAmount), amount('PRIOR', 'Prior amount', a.priorAmount),
      amount('BUDGET', 'Budget amount', a.budgetAmount), amount('RATIO', 'Retained movement ratio', a.ratio)],
    details: details.map(([key, label, value]) => ({ key, label, value })), blockers,
    page,   reviewBasis: digest({ actor: actor.userId, epoch: actor.generation, a, currentGeneration, page }) };
}

export async function inspectAnalytical(actor: StaffSessionActor, id: string, page: unknown = '0', db: Database.TransactionClient = root) {
  if (!actor.staff) throw denied();
  if (typeof page !== 'string' || !/^(?:[0-9]|1[0-9])$/.test(page))
    throw new UiError(400, 'accounting.reconciliation-rejected', 'Select a supported evidence identity and link page.');
  const first = await read(actor, id, Number(page), db);
  const current = await read(actor, id, Number(page), db);
  if (first.reviewBasis !== current.reviewBasis) throw new UiError(409, 'revision.stale');
  await authorizeEvidence(actor, current.engagementId, current.clientId, db);
  return current;
}

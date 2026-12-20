import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { reviewedPackageLines } from '../reporting/public.js';
import { foreignMethod, replayTranslation } from './component-translation-evidence.js';
import { translationObservation } from './consolidation-translation.js';
import { fitsMatchAmounts, matchSource } from './intercompany-exposure.js';
import { advancedMethods } from './advanced-calculation.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { ConsolidationRun, ConsolidationScope, Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { verify } from './pack-integrity.js';
import { calculateGroup, consolidationClientName, reportLines, type Balance, type Elimination } from './consolidation-calculation.js';
import { readComponentPeriodBlocker } from './consolidation-period-alignment.js';

type Tx = Prisma.TransactionClient;
type Scope = ConsolidationScope & { approval: { scopeId: string } | null };
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const stale = () => new UiError(409, 'generation.stale', 'The consolidation inputs changed. Rebuild the run.');
export const GROUPED_MATCH_BLOCKER = 'Every row in a grouped intercompany match must be reviewed before the group run.';
const value = z.string().regex(/^\d{1,13}\.\d{6}$/);
const journalLines = z.array(z.object({ id: z.uuid(), taxonomyCode: z.string().min(1), debit: value, credit: value,
  intercompanyMatchId: z.uuid().nullable() })).min(2).max(500);

async function translationRunBlocker(tx: Tx, scope: Scope) {
  const result = await translationObservation(tx, scope);
  if (result.blocker) return result.blocker;
  const foreign = { scopeId: scope.id, pack: { reportingCurrency: { not: scope.reportingCurrency } } };
  const count = await tx.componentPin.count({ where: foreign });
  if (count && count === await tx.componentPin.count({ where: { ...foreign,
    approval: { translation: { approval: { isNot: null } } } } }))
    return scope.method === foreignMethod && scope.approval ? null : 'An approved translated perimeter is required before calculation.';
  return 'The selected direct rate is available. Independently reviewed component translation results are still required.';
}

export async function buildRun(tx: Tx, scope: Scope, actor: Actor) {
  if (!scope.approval && !scope.exchangeRateSetVersionId) throw blocked('An approved perimeter is required before calculation.');
  const { id: scopeId, firmId, groupId } = scope;
  if (1 + await tx.consolidationMember.count({ where: { firmId, groupId } }) !== scope.groupRevision) throw stale();
  if (scope.exchangeRateSetVersionId) {
    const reason = await translationRunBlocker(tx, scope);
    if (reason) throw blocked(reason);
  }
  const period = await tx.clientReportingPeriod.findUnique({ where: { id: scope.periodId },
    select: { startDate: true, endDate: true, basis: true } });
  if (!period) throw stale();
  const periodBlocker = await readComponentPeriodBlocker(tx, scopeId, period);
  if (periodBlocker) throw blocked(periodBlocker);
  if (await tx.intercompanyMatch.findFirst({ where: { scopeId, matchMode: 'GROUPED', approval: null }, select: { id: true } }))
    throw blocked(GROUPED_MATCH_BLOCKER);
  const pins = await tx.componentPin.findMany({ where: { scopeId }, orderBy: { id: 'asc' },
    include: { client: { select: { legalName: true, name: true } },
      approval: { include: { translation: { include: { approval: true } } } }, pack: { include: { decisions: true } } } });
  if (pins.some(pin => pin.packageId)) {
    const [row] = await tx.$queryRaw<{ valid: boolean }[]>`
      SELECT internal_perimeter_current("scopeId", "acceptanceId") AS valid FROM "PerimeterApproval" WHERE "scopeId" = ${scopeId}::uuid`;
    if (!row?.valid) throw stale();
  }
  const balances: Balance[] = [], eliminations: Elimination[] = [];
  const names = new Map<string, string>();
  for (const pin of pins) {
    const label = consolidationClientName(pin.client);
    if (pin.packageId) {
      if (scope.method !== 'FULLY_OWNED_SAME_CURRENCY' || actor.firmId !== firmId || pin.packId ||
          !pin.approval?.partnerDecisionId || pin.approval.actorId === pin.submittedByUserId ||
          !pin.ownershipPercent.eq(100) || !pin.periodBasis || !pin.mappingVersion || !pin.taxonomyVersion ||
          pin.currency !== scope.reportingCurrency) throw stale();
      const lines = await reviewedPackageLines(tx, actor, pin.clientId, pin.packageId, pin.approval.partnerDecisionId, pin.packageHash);
      if (!lines) throw stale();
      names.set(pin.id, label);
      for (const line of lines) balances.push({ ...line, componentId: pin.id, packageHash: pin.packageHash,
        periodBasis: pin.periodBasis, taxonomyVersion: pin.taxonomyVersion, mappingVersion: pin.mappingVersion });
      continue;
    }
    const p = pin.pack;
    if (!p || !pin.approval || pin.approval.actorId === pin.submittedByUserId || p.firmId !== firmId || p.groupId !== groupId ||
        p.scopeId !== scopeId || pin.clientId !== p.clientId || p.packDigest !== pin.packageHash ||
        !p.decisions.some(d => d.action === 'APPROVE') || !p.decisions.some(d => d.action === 'RECONCILE')) throw stale();
    names.set(pin.id, label);
    const base = { componentId: pin.id, packageHash: pin.packageHash, periodBasis: p.periodBasis,
      taxonomyVersion: p.taxonomyVersion, mappingVersion: p.mappingVersion, currency: scope.reportingCurrency };
    if (p.reportingCurrency === scope.reportingCurrency) {
      for (const l of verify(p)) balances.push({ ...base, sourceLineId: l.id, taxonomyCode: l.taxonomyCode, amount: l.amount });
      continue;
    }
    const row = pin.approval.translation;
    if (scope.method !== foreignMethod || !row?.approval || row.approval.digest !== row.digest ||
      row.approval.actorId === row.createdByUserId) throw stale();
    const result = await replayTranslation(tx, { ...scope, period }, p, row);
    const evidence = { digest: row.digest, fromCurrency: result.fromCurrency };
    for (const l of result.lines) balances.push({ ...base, sourceLineId: l.id, taxonomyCode: l.taxonomyCode,
      amount: l.translated, translation: { ...evidence, observationId: l.observationId,
        rateDate: l.rateDate, rate: l.rate, purpose: l.purpose } });
    if (result.closingReserve !== '0.000000') {
      balances.push({ ...base, sourceLineId: 'CTA:' + row.digest, taxonomyCode: 'CTA_RESERVE',
        amount: result.closingReserve, translation: { ...evidence, observationId: result.closingObservationId,
          rateDate: result.closingDate, rate: result.closingRate, purpose: 'CLOSING' } });
    }
  }
  const matches = await tx.intercompanyMatch.findMany({ where: { scopeId, firmId, groupId, outsidePerimeterReview: false,
    approval: { isNot: null } }, orderBy: { id: 'asc' }, include: { reservation: true } });
  const owners = new Map<string, string>();
  const limits = new Map<string, Decimal6>();
  const sources = new Set<string>();
  for (const m of matches) {
    const source = JSON.stringify(matchSource(scopeId, m));
    if (sources.has(source)) throw blocked('Multiple approved matches claim the same source transaction.');
    sources.add(source);
    if (m.reservation) {
      owners.set(m.id, m.reservation.journalId);
      limits.set(m.id, Decimal6.from(m.matchedAmount.toFixed(6)));
      continue;
    }
    const amount = Decimal6.from(m.matchedAmount.toFixed(6));
    for (const side of ['SELLER', 'BUYER'] as const) {
      const seller = side === 'SELLER';
      const balance = seller ? m.sellerAmount : m.buyerAmount;
      eliminations.push({ id: m.id, taxonomyCode: seller ? m.sellerTaxonomyCode : m.buyerTaxonomyCode, currency: m.currency,
        amount: (balance.isPositive() ? amount.negate() : amount).toString(), side, kind: m.accountNature,
        journalId: null, intercompanyMatchId: m.id });
    }
  }
  const journals = await tx.groupJournal.findMany({ where: { scopeId, reviews: { some: { action: 'APPROVE' } } },
    orderBy: { id: 'asc' }, include: { reservations: true } });
  const consumed = new Set<string>();
  for (const j of journals) {
    const parsed = journalLines.safeParse(j.lines);
    if (!parsed.success || !fitsMatchAmounts(parsed.data, limits)) throw stale();
    let debit = Decimal6.zero(), credit = Decimal6.zero();
    for (const l of parsed.data) {
      if (l.intercompanyMatchId) {
        if (owners.get(l.intercompanyMatchId) !== j.id) throw stale();
        consumed.add(l.intercompanyMatchId);
      }
      const dr = Decimal6.from(l.debit), cr = Decimal6.from(l.credit);
      debit = debit.add(dr);
      credit = credit.add(cr);
      eliminations.push({ id: l.id, taxonomyCode: l.taxonomyCode, currency: j.currency, amount: dr.subtract(cr).toString(),
        side: '', kind: 'GROUP_JOURNAL', journalId: j.id, intercompanyMatchId: l.intercompanyMatchId });
    }
    if (debit.compare(credit) !== 0 || debit.toString() !== j.total.toFixed(6) ||
        j.reservations.some(r => !consumed.has(r.matchId) || owners.get(r.matchId) !== j.id)) throw stale();
  }
  if (owners.size !== consumed.size) throw stale();
  const calculation = calculateGroup(scope, balances, eliminations);
  return { calculation, report: reportLines(calculation.lines, names) };
}

// Read-only run-screen preflight: the same input reasons buildRun enforces, without building the run.
export async function runInputBlocker(tx: Tx, scope: Scope, period: { startDate: Date; endDate: Date; basis: string }): Promise<string | null> {
  const currentGroupRevision = 1 + await tx.consolidationMember.count({ where: { firmId: scope.firmId, groupId: scope.groupId } });
  if (scope.groupRevision !== currentGroupRevision)
    return 'The group perimeter changed; create a new scope version before calculating a run.';
  if (scope.exchangeRateSetVersionId) {
    const reason = await translationRunBlocker(tx, scope);
    if (reason) return reason;
  }
  const periodBlocker = await readComponentPeriodBlocker(tx, scope.id, period);
  if (periodBlocker) return periodBlocker;
  if (await tx.intercompanyMatch.findFirst({ where: { scopeId: scope.id, matchMode: 'GROUPED', approval: null }, select: { id: true } }))
    return GROUPED_MATCH_BLOCKER;
  return null;
}

export async function verifyRun(tx: Tx, scope: Scope, run: ConsolidationRun, actor: Actor) {
  const { calculation, report } = await buildRun(tx, scope, actor);
  if (run.scopeId !== scope.id || run.runHash !== calculation.runHash || run.inputManifest !== calculation.inputManifest ||
      run.engineVersion !== calculation.engineVersion || !run.signedTotal.isZero() || !isDeepStrictEqual(run.lines, calculation.lines))
    throw stale();
  return report;
}

const newest = [{ createdAt: 'desc' }, { id: 'desc' }] as const;
export async function latestReport(tx: Tx, scope: Scope, actor: Actor) {
  const run = await tx.consolidationRun.findFirst({ where: { scopeId: scope.id }, orderBy: [...newest], include: { approval: true } });
  const info = { scopeVersionId: scope.id, runId: run?.id ?? null, runHash: null, approvedAt: run?.approval?.approvedAt ?? null, lines: [] };
  if (advancedMethods.some(m => m === scope.method)) return { ...info, state: 'ADVANCED_PROFILE' };
  if (!run) return { ...info, state: 'NO_RUN' };
  if (!run.approval || !scope.approval) return { ...info, state: 'REVIEW_REQUIRED' };
  try {
    const lines = await verifyRun(tx, scope, run, actor);
    return { ...info, state: 'CURRENT_APPROVED', runHash: run.runHash, lines };
  } catch (error) {
    if (error instanceof UiError && [400, 409].includes(error.getStatus())) return { ...info, state: 'STALE' };
    throw error;
  }
}

export async function runPage(tx: Tx, scopeId: string, page: number) {
  const totalCount = await tx.consolidationRun.count({ where: { scopeId } });
  const rows = await tx.consolidationRun.findMany({ where: { scopeId }, orderBy: [...newest], skip: (page - 1) * 100, take: 100,
    omit: { lines: true, inputManifest: true, scopeId: true }, include: { approval: true } });
  return { totalCount, page, pageSize: 100, items: rows.map(({ approval, signedTotal, ...r }) => ({ ...r,
    signedTotal: signedTotal.toFixed(6), status: approval ? 'APPROVED' : 'SUBMITTED',
    approvedByUserId: approval?.actorId ?? null, approvedAt: approval?.approvedAt ?? null })) };
}

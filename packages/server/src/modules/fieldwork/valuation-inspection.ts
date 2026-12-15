import type { RetainedValuation } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { denied, digest } from './period-journal.js';
import { inspectReconciliation } from './reconciliation-inspection.js';
import { authorizeEvidence } from './specialist-inspection.js';
import { valuationAmounts, valuationHash, valuationInputs, valuationKind } from './valuation-calculation.js';

const hash = (value: string) => valuationHash.safeParse(value).success ? value.toLowerCase() : null;

function facts(row: RetainedValuation, total: string) {
  const ecl = row.kind === 'ECL';
  const amounts: { key: string; label: string; value: string; unit: string }[] = [];
  function amount(key: string, label: string, value: RetainedValuation['quantity'], unit = 'REPORTING_CURRENCY') {
    if (value === null) throw denied();
    const exact = value.toFixed(6);
    amounts.push({ key, label, value: exact, unit });
    return exact;
  }
  const inputs = ecl ? {
    eligibleExposure: amount('EXPOSURE', 'Eligible exposure', row.eligibleExposure),
    probabilityOfDefault: amount('PD', 'Probability of default', row.probabilityOfDefault, 'RATIO'),
    lossGivenDefault: amount('LGD', 'Loss given default', row.lossGivenDefault, 'RATIO'),
    managementOverlay: amount('OVERLAY', 'Management overlay', row.managementOverlay),
    calculatedAmount: amount('CALCULATED', 'Retained expected loss', row.calculatedAmount),
    managementExpectedLoss: amount('MANAGEMENT', 'Management expected loss', row.managementExpectedLoss),
    bookedAmount: amount('BOOKED', 'Booked amount', row.bookedAmount),
  } : {
    quantity: amount('QUANTITY', 'Quantity', row.quantity, 'QUANTITY'),
    unitCost: amount('COST', 'Unit cost', row.unitCost),
    nrvPerUnit: amount('NRV', 'Net realizable value per unit', row.nrvPerUnit),
    obsolescenceReserve: amount('RESERVE', 'Obsolescence reserve', row.obsolescenceReserve),
    bookAmount: amount('BOOKED', 'Book amount', row.bookedAmount),
    calculatedAmount: amount('CALCULATED', 'Retained valuation', row.calculatedAmount),
  };
  const difference = amount('DIFFERENCE', 'Retained difference', row.difference);
  const { eligibleExposure, calculatedAmount, ...values } = inputs;
  const parsed = valuationInputs.safeParse({ method: row.method, methodologyVersion: row.methodologyVersion,
    assumptionsHash: row.assumptionsHash, ...values });
  let matches = false;
  if (parsed.success) {
    try {
      const replay = valuationAmounts(total, parsed.data);
      matches = (!ecl || replay.eligibleExposure === eligibleExposure) && replay.calculatedAmount === calculatedAmount &&
        replay.difference === difference;
    } catch (error) {
      if (!(error instanceof UiError) || error.getStatus() !== 400) throw error;
    }
  }
  const blockers = matches ? [] : [ecl
    ? 'The retained ECL method, assumptions or exact amounts do not match the supported provision-matrix inputs. No substitute calculation is supplied.'
    : 'The retained inventory methodology, assumptions or exact amounts do not match the supported cost/NRV inputs. No substitute calculation is supplied.'];
  return { amounts, blockers, details: [
    { key: 'METHOD', label: 'Method', value: ecl ? row.method : 'LOWER_OF_COST_AND_NRV' },
    { key: 'METHODOLOGY', label: 'Methodology version', value: row.methodologyVersion },
    { key: 'AS_OF', label: 'As of', value: uiDate(row.asOfDate) },
  ] };
}

export async function inspectValuation(actor: Actor, id: string, kind: string, page: unknown = '0') {
  if (!actor.staff || !valuationKind.safeParse(kind).success) throw denied();
  if (typeof page !== 'string' || !/^(?:[0-9]|1[0-9])$/.test(page))
    throw new UiError(400, 'accounting.reconciliation-rejected', 'Select a supported evidence identity and link page.');
  const row = await db.retainedValuation.findFirst({ where: { id, firmId: actor.firmId, kind } });
  if (!row) throw denied();
  // Both retained records are immutable. The reconciliation reader rechecks scope and the live source.
  const rec = await inspectReconciliation(actor, row.reconciliationId);
  const { clientId, clientName, engagementId, engagementName, periodId, periodCode, basis, currency, area, currentGeneration } = rec;
  const { status, version, createdByUserId, createdAt, reviewedByUserId, reviewedAt } = row;
  const { proposedJournalId } = row;
  if (proposedJournalId && rec.sourceKind === 'TRIAL_BALANCE' && !rec.sourceId) throw denied();
  const journal = proposedJournalId && await db.adjustmentJournal.findFirst({
    where: { firmId: actor.firmId, clientId, engagementId, id: proposedJournalId,
      status: { notIn: ['VOID', 'Void'] },
      ...(rec.sourceKind === 'TRIAL_BALANCE' && rec.sourceId ? { periodSource: { decision: { datasetId: rec.sourceId } } } : {}) },
    select: { id: true, status: true, version: true } });
  if (proposedJournalId && !journal) throw denied();
  if (journal) await authorizeEvidence(actor, engagementId, clientId);
  const inputGeneration = Number(row.inputGeneration);
  const { amounts, details, blockers } = facts(row, rec.sourceTotal);
  if (status === 'STALE') blockers.push('This evidence is explicitly stale. Prepare a new revision before relying on it.');
  if (!inputGeneration || inputGeneration !== currentGeneration)
    blockers.push('The retained input generation is missing or differs from the current client generation. Historical review is not current input proof.');
  const retainedDigest = hash(row.reconciliationSourceHash);
  const currentChecksPass = rec.sourceAvailable && !rec.isStale && !!rec.latestProof?.matchesCurrentInputs &&
    rec.latestProof.isReconciled && ['RECONCILED', 'APPROVED'].includes(rec.status) && !!retainedDigest &&
    retainedDigest === rec.currentSourceHash && inputGeneration === currentGeneration;
  if (!currentChecksPass) blockers.push(rec.blockers[0] ?? 'The retained reconciliation, complete proof, source digest or generation no longer passes current checks. Prepare new source-bound evidence.');
  const inputsCurrent = !blockers.length && currentChecksPass;
  blockers.push('A same-engagement audit procedure result with an independent current-generation review is not linked.');
  if (['APPROVED', 'CLEARED', 'NOT_AN_ISSUE'].includes(status) && (!reviewedAt || !reviewedByUserId || reviewedByUserId === createdByUserId))
    blockers.push('An independent retained reviewer decision is unavailable. No current approval is inferred.');
  return { id, kind, clientId, clientName, engagementId, engagementName, periodId, periodCode, basis, currency, area,
    status, version, inputGeneration, currentGeneration, inputsCurrent, amounts, details, blockers,
    source: { kind: rec.sourceKind === 'UNBOUND' ? 'UNAVAILABLE' : rec.sourceKind, id: rec.sourceId, reconciliationId: rec.id, retainedDigest, currentDigest: rec.currentSourceHash,
      currentChecksPass, description: 'The retained valuation source is compared with the exact reconciliation, complete item proof and current accepted/sealed source.' },
    assumptionsDigest: hash(row.assumptionsHash), replayDigest: null, replayMatchesInputs: null, proposedJournalId,
    createdByUserId, createdAt, reviewedByUserId, reviewedAt, links: [], linkCount: 0, page: Number(page), hasMore: false,
    hasCurrentReviewedProcedure: false, reviewBasis: digest({ reconciliation: rec.reviewBasis, row, journal, page }) };
}

import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { accountingGeneration } from './period-acceptance.js';
import { denied, digest } from './period-journal.js';
import { authorizeEvidence } from './specialist-inspection.js';

async function read(actor: StaffSessionActor, id: string, page: number) {
  const flag = await db.retainedJournalRisk.findFirst({ where: { id, batch: { firmId: actor.firmId } },
    include: { batch: { select: { id: true, clientId: true, engagementId: true, periodId: true, currency: true,
      importState: true, normalizedDatasetDigest: true, period: { select: { currency: true, periodCode: true,
        basis: true, revision: true, status: true } },
      engagement: { select: { serviceRoute: true, name: true, client: { select: { name: true } } } } } } } });
  if (!flag) throw denied();
  const { batch, ruleCode, status, createdAt, createdByUserId, reviewedAt, reviewedByUserId } = flag;
  const { clientId, engagementId, periodId, period, engagement } = batch;
  const scope = await authorizeEvidence(actor, engagementId, clientId);
  const { inputGeneration: currentGeneration } = await accountingGeneration(db, scope);
  const line = await db.clientLedgerLine.findFirst({ where: { id: flag.transactionId, batchId: batch.id },
    select: { id: true, stableLineId: true, functionalAmount: true } });
  const blockers: string[] = [];
  if (flag.score.lt(0) || flag.score.gt(100) || !ruleCode || !flag.reason || !flag.evidenceReference)
    blockers.push('The retained journal-risk indicator has incomplete or unsupported inputs.');
  if (status === 'STALE') blockers.push('This evidence is explicitly stale. Prepare a new revision before relying on it.');
  blockers.push('The retained input generation is missing or differs from the current client generation. Historical review is not current input proof.',
    'The flag has no retained source digest or input generation. Revalidate it before relying on the historical disposition.');
  // Ledger line functional amounts use the batch currency. Original currency can differ for FX.
  if (!line || batch.importState !== 'SEALED' || batch.currency !== period.currency)
    blockers.push('The exact sealed GL batch and flagged transaction are unavailable or differ from the reporting currency.');
  blockers.push('A same-engagement audit procedure result with an independent current-generation review is not linked.');
  if (['APPROVED', 'CLEARED', 'NOT_AN_ISSUE'].includes(status) &&
      (!createdByUserId || !reviewedAt || !reviewedByUserId || reviewedByUserId === createdByUserId))
    blockers.push('An independent retained reviewer decision is unavailable. No current approval is inferred.');
  const details = [
    ['RULE', 'Rule code', ruleCode], ['REASON', 'Indicator reason', flag.reason],
    ['SELECTED', 'Selected for testing', flag.selectedForTesting ? 'Yes' : 'No'],
    ['EXPLANATION', 'Management explanation', flag.managementExplanation],
    ['CORROBORATION', 'Corroboration reference', flag.corroborationReference],
    ['DISPOSITION', 'Retained human disposition', flag.disposition], ['EVIDENCE', 'Evidence reference', flag.evidenceReference],
    ['AUTHORITY', 'Decision authority', 'A journal-risk indicator is not a fraud conclusion or an autonomous audit opinion.'],
  ].map(([key, label, value]) => ({ key, label, value }));
  return { id, kind: 'JOURNAL_RISK', clientId, clientName: engagement.client.name, engagementId,
    engagementName: engagement.serviceRoute || engagement.name, periodId, periodCode: period.periodCode,
    currency: period.currency, basis: period.basis, area: ruleCode, status, version: null, inputGeneration: null,
    currentGeneration, inputsCurrent: false, createdAt, createdByUserId, reviewedAt, reviewedByUserId,
    source: { kind: 'GENERAL_LEDGER', id: batch.id, reconciliationId: null, retainedDigest: null,
      currentDigest: /^[a-f0-9]{64}$/i.test(batch.normalizedDatasetDigest) ? batch.normalizedDatasetDigest.toLowerCase() : null,
      currentChecksPass: false, description: 'This legacy flag retains a batch and transaction identity, but no original source digest or input generation. Current batch contents cannot prove its original input binding.' },
    assumptionsDigest: null, replayDigest: null, replayMatchesInputs: null, proposedJournalId: null,
    amounts: [{ key: 'SCORE', label: 'Indicator score', value: flag.score.toFixed(6), unit: 'SCORE' }], details, blockers,
    links: [], linkCount: 0, page, hasMore: false, hasCurrentReviewedProcedure: false,
    reviewBasis: digest({ actor: actor.userId, epoch: actor.generation, flag, line, currentGeneration, page }) };
}

export async function inspectJournalRisk(actor: StaffSessionActor, id: string, page: unknown = '0') {
  if (!actor.staff) throw denied();
  if (typeof page !== 'string' || !/^(?:[0-9]|1[0-9])$/.test(page))
    throw new UiError(400, 'accounting.reconciliation-rejected', 'Select a supported evidence identity and link page.');
  const first = await read(actor, id, Number(page));
  const current = await read(actor, id, Number(page));
  if (first.reviewBasis !== current.reviewBasis) throw new UiError(409, 'revision.stale');
  await authorizeEvidence(actor, current.engagementId, current.clientId);
  return current;
}

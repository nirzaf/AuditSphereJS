import { db as root } from '../../platform/db.js';
import type { Prisma as Database } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { accountingGeneration, selectedLedger } from './period-acceptance.js';
import { denied, digest } from './period-journal.js';
import { authorizeEvidence } from './specialist-inspection.js';

async function read(actor: StaffSessionActor, id: string, page: number, db: Database.TransactionClient) {
  const flag = await db.retainedJournalRisk.findFirst({ where: { id, batch: { firmId: actor.firmId } },
    include: { batch: { select: { id: true, clientId: true, engagementId: true, periodId: true, currency: true,
      importState: true, normalizedDatasetDigest: true, period: { select: { currency: true, periodCode: true,
        basis: true, revision: true, status: true } },
      engagement: { select: { serviceRoute: true, name: true, client: { select: { name: true } } } } } } } });
  if (!flag) throw denied();
  const { batch, ruleCode, status, createdAt, createdByUserId, reviewedAt, reviewedByUserId } = flag;
  const { clientId, engagementId, periodId, period, engagement } = batch;
  const scope = await authorizeEvidence(actor, engagementId, clientId, db);
  const { inputGeneration: currentGeneration } = await accountingGeneration(db, scope);
  // Legacy transaction identities denoted ledger lines. Only a retained native
  // preparation proves the complete journal and its original accepted source.
  const native = await db.nativeJournalRiskFlagPreparation.findFirst({ where: { ...scope, evidenceId: id } });
  const line = native ? null : await db.clientLedgerLine.findFirst({ where: { id: flag.transactionId, batchId: batch.id },
    select: { id: true, stableLineId: true, functionalAmount: true } });
  const journal = native ? await db.clientLedgerJournal.findFirst({ where: { id: flag.transactionId, batchId: batch.id },
    select: { id: true, stableJournalId: true } }) : null;
  const selected = native ? await selectedLedger(db, scope, periodId, currentGeneration) : null;
  const inputGeneration = native ? Number(native.inputGeneration) : null;
  if (native && (!journal || !Number.isSafeInteger(inputGeneration) ||
      native.transactionId !== journal.id || native.batchId !== batch.id || native.periodId !== periodId ||
      native.actorId !== createdByUserId || native.createdAt.getTime() !== createdAt.getTime() ||
      ruleCode !== native.ruleCode || flag.reason !== native.reason || !flag.score.equals(native.score) ||
      flag.selectedForTesting !== native.selectedForTesting || flag.evidenceReference !== native.evidenceReference ||
      flag.managementExplanation !== native.managementExplanation || flag.corroborationReference !== native.corroborationReference ||
      status !== 'OPEN' || reviewedAt || reviewedByUserId || flag.disposition)) throw denied();
  const nativeJournalOrigin = native && journal ? { transactionId: journal.id, stableJournalId: journal.stableJournalId,
    sourceDecisionId: native.sourceDecisionId } : undefined;
  const currentDigest = native ? selected?.sourceIdentityHash ?? null :
    /^[a-f0-9]{64}$/i.test(batch.normalizedDatasetDigest) ? batch.normalizedDatasetDigest.toLowerCase() : null;
  const sourceCurrent = !!native && inputGeneration === currentGeneration && native.periodRevision === period.revision &&
    selected?.decisionId === native.sourceDecisionId && selected.importBatchId === batch.id &&
    currentDigest === native.sourceIdentityHash && batch.normalizedDatasetDigest === native.sourceIdentityHash &&
    batch.importState === 'SEALED' && batch.currency === period.currency;
  const blockers: string[] = [];
  if (flag.score.lt(0) || flag.score.gt(100) || !ruleCode || !flag.reason || !flag.evidenceReference)
    blockers.push('The retained journal-risk indicator has incomplete or unsupported inputs.');
  if (status === 'STALE') blockers.push('This evidence is explicitly stale. Prepare a new revision before relying on it.');
  if (native && !sourceCurrent) blockers.push('The accepted ledger, reporting period or client inputs have changed since this indicator was recorded.');
  if (!native) blockers.push('The retained input generation is missing or differs from the current client generation. Historical review is not current input proof.',
    'The flag has no retained source digest or input generation. Revalidate it before relying on the historical disposition.');
  // Ledger line functional amounts use the batch currency. Original currency can differ for FX.
  if (!(native ? journal : line) || batch.importState !== 'SEALED' || batch.currency !== period.currency)
    blockers.push('The exact sealed GL batch and flagged transaction are unavailable or differ from the reporting currency.');
  if (['APPROVED', 'CLEARED', 'NOT_AN_ISSUE'].includes(status) &&
      (!createdByUserId || !reviewedAt || !reviewedByUserId || reviewedByUserId === createdByUserId))
    blockers.push('An independent retained reviewer decision is unavailable. No current approval is inferred.');
  const details = [
    ...(nativeJournalOrigin ? [['JOURNAL', 'Source journal', nativeJournalOrigin.stableJournalId],
      ['ORIGIN', 'Recorded by staff', 'This observation is a staff judgment, not independent review or a verified calculation.']] : []),
    ['RULE', 'Rule code', ruleCode], ['REASON', 'Indicator reason', flag.reason],
    ['SELECTED', 'Selected for testing', flag.selectedForTesting ? 'Yes' : 'No'],
    ['EXPLANATION', 'Management explanation', flag.managementExplanation],
    ['CORROBORATION', 'Corroboration reference', flag.corroborationReference],
    ['DISPOSITION', 'Retained human disposition', flag.disposition], ['EVIDENCE', 'Evidence reference', flag.evidenceReference],
    ['AUTHORITY', 'Decision authority', 'A journal-risk indicator is not a fraud conclusion or an autonomous audit opinion.'],
  ].map(([key, label, value]) => ({ key, label, value }));
  return { id, kind: 'JOURNAL_RISK', clientId, clientName: engagement.client.name, engagementId,
    engagementName: engagement.serviceRoute || engagement.name, periodId, periodCode: period.periodCode,
    currency: period.currency, basis: period.basis, area: ruleCode, status, version: null, inputGeneration, nativeJournalOrigin,
    currentGeneration, inputsCurrent: sourceCurrent, createdAt, createdByUserId, reviewedAt, reviewedByUserId,
    source: { kind: 'GENERAL_LEDGER', id: batch.id, reconciliationId: null, retainedDigest: native?.sourceIdentityHash ?? null,
      currentDigest, currentChecksPass: sourceCurrent,
      description: native ? 'Staff-recorded indicator bound to the original accepted journal and input generation. Source currency and identity do not validate the recorded judgment.' :
        'This legacy flag retains a batch and transaction identity, but no original source digest or input generation. Current batch contents cannot prove its original input binding.' },
    assumptionsDigest: null, replayDigest: null, replayMatchesInputs: null, proposedJournalId: null,
    amounts: [{ key: 'SCORE', label: 'Indicator score', value: flag.score.toFixed(6), unit: 'SCORE' }], details, blockers,
     page,
    reviewBasis: digest({ actor: actor.userId, epoch: actor.generation, flag, line, currentGeneration, page,
      native: native ? { native, journal, selected } : undefined }) };
}

export async function inspectJournalRisk(actor: StaffSessionActor, id: string, page: unknown = '0', db: Database.TransactionClient = root) {
  if (!actor.staff) throw denied();
  if (typeof page !== 'string' || !/^(?:[0-9]|1[0-9])$/.test(page))
    throw new UiError(400, 'accounting.reconciliation-rejected', 'Select a supported evidence identity and link page.');
  const first = await read(actor, id, Number(page), db);
  const current = await read(actor, id, Number(page), db);
  if (first.reviewBasis !== current.reviewBasis) throw new UiError(409, 'revision.stale');
  await authorizeEvidence(actor, current.engagementId, current.clientId, db);
  return current;
}

import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, conflict, denied } from './period-journal.js';
import { inspectReconciliation } from './reconciliation-inspection.js';
import { authorizeEvidence } from './specialist-inspection.js';
import { valuationAmounts, valuationHash, valuationId, valuationIntent, valuationKind, valuationRequest } from './valuation-calculation.js';

const stale = () => new UiError(409, 'revision.stale', 'Refresh the exact source and preview its current basis.');

export async function valuationState(actor: Actor, id: string, kind: string) {
  if (!valuationKind.safeParse(kind).success) throw denied();
  const context = await inspectReconciliation(actor, id);
  const { clientId, engagementId, periodId, bookId, latestProof } = context;
  const scope = { firmId: actor.firmId, clientId };
  const status = { in: ['DRAFT', 'ACTIVE'] };
  const periodOpen = !!await db.clientReportingPeriod.count({ where: { ...scope, id: periodId, status } });
  const bookOpen = !bookId || !!await db.clientReportingBook.count({ where: { ...scope, periodId, id: bookId, status } });
  const freezes = (await db.engagementHold.findMany({ where: { ...scope, engagementId, releasedAt: null },
    orderBy: { id: 'asc' }, select: { id: true } })).map(h => h.id);
  const blockers = new Set(context.blockers);
  if (context.status !== 'RECONCILED') blockers.add('Preparation requires a reconciled schedule. An approved historical schedule must be revised through the reconciliation workflow.');
  if (!latestProof?.matchesCurrentInputs) blockers.add('The complete current source/item proof is required.');
  if (!latestProof?.isReconciled) blockers.add('An unexplained residual blocks valuation preparation.');
  if (!periodOpen || !bookOpen || freezes.length) blockers.add('The reporting period/book is closed or the engagement file is frozen.');
  if ((await inspectReconciliation(actor, id)).reviewBasis !== context.reviewBasis) throw stale();
  const reviewBasis = dotnetJsonHash({ kind, ReviewBasis: context.reviewBasis, periodOpen, bookOpen, freezes });
  return { kind, context, reviewBasis, canPrepare: blockers.size === 0, blockers: [...blockers] };
}

async function retained(actor: Actor, id: string, kind: string, requestId: string, requestHash: string) {
  const row = await db.retainedValuationPreparation.findUnique({ where: { firmId_actorId_requestId: {
    firmId: actor.firmId, actorId: actor.userId, requestId } }, omit: { firmId: true } });
  if (row && (row.reconciliationId !== id || row.kind !== kind || row.requestHash !== requestHash)) throw conflict();
  return row;
}

export async function valuationLookup(actor: Actor, id: string, kind: string, requestId: string, hash: string) {
  if (!valuationKind.safeParse(kind).success || !valuationId.safeParse(requestId).success || !valuationHash.safeParse(hash).success) throw denied();
  const context = await inspectReconciliation(actor, id);
  const receipt = await retained(actor, id, kind, requestId, hash);
  await authorizeEvidence(actor, context.engagementId, context.clientId);
  return { found: !!receipt, receipt };
}

export async function prepareValuation(actor: Actor, id: string, kind: string, body: unknown, save: boolean) {
  const request = valuationRequest(kind, body, save);
  const state = await valuationState(actor, id, kind);
  const requestHash = valuationIntent(actor, kind, id, request);
  if (save) {
    const receipt = await retained(actor, id, kind, request.requestId, requestHash);
    if (receipt) {
      await authorizeEvidence(actor, state.context.engagementId, state.context.clientId);
      return { value: receipt };
    }
  }
  if (state.reviewBasis !== request.reviewBasis) throw stale();
  const amounts = valuationAmounts(state.context.sourceTotal, request.fields);
  const final = await valuationState(actor, id, kind);
  if (final.reviewBasis !== state.reviewBasis) throw stale();
  // The source-only reconciliation contract cannot supply the independent control needed for publication.
  if (save) throw blocked(final.blockers[0] ?? 'An independent control population is required.');
  return { value: { kind, reconciliationId: id, reviewBasis: state.reviewBasis, requestHash,
    method: request.fields.method, ...amounts, currency: state.context.currency, canProceed: final.canPrepare, blockers: final.blockers } };
}

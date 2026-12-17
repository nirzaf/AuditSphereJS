import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { instructionsFor } from './journal-verified-source.js';
import type { NativeJournalManagementDecision, PeriodJournalAction, PeriodJournalCreation, Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';
import { denied, digest, receipt, source, stale } from './period-journal.js';

type Tx = Prisma.TransactionClient;
export function actionReceipt(event: PeriodJournalAction) {
  const { id, requestId, requestHash, journalId, action, actorId, reason, evidenceReference, createdAt,
    oldRevision, newRevision, oldStatus, newStatus } = event;
  return { id, requestId, requestHash, journalId, resultJournalId: journalId, actorId, action, reason, evidenceReference,
    oldRevision, newRevision, oldStatus, newStatus, createdAt: createdAt.toISOString() };
}

export function managementReceipt(row: NativeJournalManagementDecision) {
  const { id, journalRevision, decision, evidenceMode, evidenceReference, journalId, actionId, actorId,
    requestId, requestHash, reason } = row;
  const createdAt = row.createdAt.toISOString();
  const management = { id, journalRevision, decision, evidenceMode, evidenceReference,
    decidedByUserId: null, decidedAt: createdAt };
  const action = { id: actionId, requestId, requestHash, journalId, resultJournalId: journalId, actorId,
    action: 'MANAGEMENT', oldRevision: journalRevision, newRevision: journalRevision,
    oldStatus: 'Draft', newStatus: 'Draft', reason, evidenceReference, createdAt };
  return { action, management };
}

export function reversalReceipt(row: PeriodJournalCreation, original: { id: string; version: number }) {
  return { ...receipt(row), journalId: original.id, action: 'REVERSE', oldRevision: original.version, oldStatus: 'Posted' };
}

async function snapshot(tx: Tx, row: PeriodJournalCreation, revision: number, status: string) {
  const { journalId } = row;
  if (!revision) return { journalId, revision, status, reason: '', evidenceReference: '', lines: [] };
  const edit = revision === 1 ? row : await tx.periodJournalAction.findFirstOrThrow({
    where: { journalId, newRevision: revision, action: 'UPDATE' },
  });
  const saved = await tx.adjustmentJournalLine.findMany({ where: { journalId, draftRevision: revision },
    orderBy: { position: 'asc' }, take: 501, select: { accountCode: true, debit: true, credit: true } });
  const lines = saved.map(l => ({ accountCode: l.accountCode, debit: l.debit.toFixed(6), credit: l.credit.toFixed(6) }));
  if (lines.length < 2 || lines.length > 500 || (revision === 1 && !isDeepStrictEqual(lines, row.originalLines))) throw stale();
  return { journalId, revision, status, lines, reason: edit.reason, evidenceReference: edit.evidenceReference };
}

export async function review(tx: Tx, actor: Actor, journalId: string, historyPage = 1) {
  const row = await tx.periodJournalCreation.findFirst({ where: { journalId, firmId: actor.firmId },
    include: { decision: { select: { datasetId: true } }, journal: { select: { id: true, reference: true, version: true, status: true, createdAt: true, createdBy: true,
        reverses: { select: { id: true, version: true } }, reversedBy: { select: { periodSource: true } } } },
      reflections: { orderBy: { sequence: 'desc' }, take: 1 }, actions: { orderBy: { sequence: 'desc' }, take: 1000 } } });
  if (!row) throw denied();
  const { value, scope, manage, post, stateBlocker } = await source(tx, actor, row.decision.datasetId);
  const { clientId, engagementId, datasetId, datasetRevision, datasetDigest, periodId, periodStart, periodEnd, bookId, currency } = value;
  const head = row.actions[0], reflection = row.reflections[0];
  const revision = row.journal.version, status = head?.newStatus ?? 'Draft';
  if ((head?.newRevision ?? 1) !== revision || (status === 'Posted' ? 'POSTED' : 'DRAFT') !== row.journal.status) throw stale();
  const reversal = row.journal.reversedBy?.periodSource;
  const original = row.journal.reverses;
  const evidence = await tx.nativeJournalManagementDecision.findFirst({ where: {
    ...scope, journalId, journalRevision: revision, sourceDecisionId: row.decisionId,
  } });
  const recorded = evidence ? managementReceipt(evidence) : null;
  const timeline = row.actions.map(actionReceipt);
  if (recorded) {
    // A decision can only follow the last edit and precedes all technical transitions.
    // It never occupies a technical action sequence or substitutes for review.
    const editIndex = timeline.findIndex(event => event.action === 'UPDATE');
    timeline.splice(editIndex < 0 ? timeline.length : editIndex, 0, recorded.action);
  }
  timeline.push(original ? reversalReceipt(row, original) : receipt(row));
  if (reversal) timeline.unshift(reversalReceipt(reversal, row.journal));
  const historyCount = timeline.length;
  if (historyPage > Math.ceil(historyCount / 25)) throw new UiError(400, 'journal.invalid');
  const history = timeline.slice((historyPage - 1) * 25, historyPage * 25);
  const current = await snapshot(tx, row, revision, status);
  const blocker = stateBlocker ?? (historyCount >= 1000 ? 'The journal history limit has been reached.' : null);
  const canSubmit = !blocker && manage && ['Draft', 'Returned'].includes(status);
  const independent = post && actor.userId !== row.actorId && !row.actions.some(e =>
    (e.action === 'UPDATE' || e.action === 'SUBMIT') && e.actorId === actor.userId && e.newRevision === revision);
  const canReturn = !blocker && independent && status === 'Submitted';
  const postBlocker = row.purpose === 'CLIENT_BOOK_CORRECTION' ? 'Posting client-book corrections is not supported by offline evidence.' : null;
  const reviewBasis = digest({ source: value.reviewBasis, current, creation: row.requestHash, head: head?.id, reversal: reversal?.id, reflection: reflection?.id,
    management: evidence?.id });
  const view = { ...current, clientId, engagementId, journalNumber: row.journal.reference, reviewBasis,
    datasetId, datasetRevision, datasetDigest, periodId, periodStart, periodEnd, bookId, currency, purpose: row.purpose, origin: row.origin,
    returnReason: status === 'Returned' ? row.actions.find(e => e.action === 'RETURN')?.reason ?? null : null,
    preparerId: row.actorId, supersedesId: row.supersedesId, reversalOfId: original?.id ?? null,
    totalDebit: Decimal6.sum(current.lines.map(l => Decimal6.fromInput(l.debit))).toFixed(),
    totalCredit: Decimal6.sum(current.lines.map(l => Decimal6.fromInput(l.credit))).toFixed(),
    blocker, canEdit: canSubmit && !original && !recorded, canSubmit, canPost: canReturn && !postBlocker, canReturn,
    canReverse: !blocker && manage && status === 'Posted' && !row.journal.reversedBy,
    canReconcileReflection: !blocker && independent && status === 'Posted',
    historyCount, historyPage, history, managementDecision: recorded?.management ?? null, postBlocker,
    sourceReflection: reflection ? { state: reflection.state, evidence: reflection.evidence, reviewedByUserId: reflection.actorId,
      reviewedAt: reflection.createdAt.toISOString(), isExactRevision: reflection.revision === revision } : null };
  return { scope, view, manage, post, createdAt: row.journal.createdAt, createdBy: row.journal.createdBy, decisionId: row.decisionId,
    technicalSequence: (head?.sequence ?? 0) + 1, reflectionSequence: reflection?.sequence ?? 0, sourceBasis: value.reviewBasis };
}

export async function journalWorkspace(actor: Actor, journalId: string, page: string) {
  if (!/^[1-9][0-9]?$/.test(page)) throw new UiError(400, 'journal.invalid');
  const inspect = () => db.$transaction(async tx => {
    const current = await review(tx, actor, journalId, Number(page));
    const canExport = !!await instructionsFor(tx, actor, current);
    return canExport ? { ...current.view, canExport, nativeReviewedJournalInstructions: true as const } :
      { ...current.view, canExport };
  }, { isolationLevel: 'RepeatableRead' });
  const first = await inspect();
  const last = await inspect();
  if (first.reviewBasis !== last.reviewBasis || first.canExport !== last.canExport) throw stale();
  return last;
}

export async function downloadJournalInstructions(actor: Actor, journalId: string, body: unknown) {
  const parsed = z.strictObject({ reviewBasis: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Use the reviewed journal workspace basis.');
  const { reviewBasis } = parsed.data;
  const inspect = () => db.$transaction(async tx => {
    const current = await review(tx, actor, journalId);
    if (current.view.reviewBasis !== reviewBasis) throw stale();
    const csv = await instructionsFor(tx, actor, current, true);
    if (!csv) throw new UiError(409, 'gate.blocked', 'This revision is not eligible for instruction export.');
    return { ...csv, reviewBasis, revision: current.view.revision };
  }, { isolationLevel: 'RepeatableRead' });
  const first = await inspect();
  const last = await inspect();
  if (!isDeepStrictEqual(first, last)) throw stale();
  return last;
}

// The legacy read exposes only current, retained native audit adjustments. The richer
// workspace remains the owner of the write rules and native review capability.
export async function journalDetail(actor: Actor, journalId: string) {
  const inspect = () => db.$transaction(async tx => {
    const current = await review(tx, actor, journalId);
    const { scope, view, createdAt, createdBy } = current;
    const [manage, post] = await Promise.all([
      planningCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope),
      planningCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope),
    ]);
    if (!manage && !post) throw denied();
    if (createdBy !== view.preparerId) throw stale();
    return { view, createdAt: createdAt.toISOString(), createdBy, post, canExport: !!await instructionsFor(tx, actor, current) };
  }, { isolationLevel: 'RepeatableRead' });
  const first = await inspect();
  const last = await inspect();
  if (first.view.reviewBasis !== last.view.reviewBasis || first.post !== last.post || first.canExport !== last.canExport ||
      first.createdAt !== last.createdAt || first.createdBy !== last.createdBy) throw stale();
  const { view } = last;
  // Keep the canonical decimal strings, not IEEE-754 JSON numbers.
  const lines = view.lines.toSorted((a, b) => a.accountCode < b.accountCode ? -1 : a.accountCode > b.accountCode ? 1 : 0);
  return { id: view.journalId, journalNumber: view.journalNumber, status: view.status, revision: view.revision,
    baseDatasetId: view.datasetId, createdAt: last.createdAt, createdByUserId: last.createdBy,
    lines, totalDebit: view.totalDebit, totalCredit: view.totalCredit,
    managementDecision: view.managementDecision?.decision ?? null,
    managementEvidenceMode: view.managementDecision?.evidenceMode ?? null,
    managementJournalRevision: view.managementDecision?.journalRevision ?? null,
    canPost: last.post && view.canPost, canExport: last.canExport };
}

export async function journalHistory(actor: Actor, journalId: string, eventId: string) {
  const row = await db.periodJournalCreation.findFirst({ where: { journalId, firmId: actor.firmId },
    include: { decision: { select: { datasetId: true } }, actions: { where: { id: eventId } } } });
  if (!row) throw denied();
  await source(db, actor, row.decision.datasetId);
  const reversal = await db.periodJournalCreation.findFirst({ where: { id: eventId, firmId: actor.firmId,
    decisionId: row.decisionId, journal: { reversesJournalId: { not: null } } },
    include: { journal: { select: { reverses: { select: { id: true, version: true, periodSource: true } } } } } });
  const original = reversal?.journal.reverses;
  if (reversal && original?.periodSource && original.periodSource.decisionId === row.decisionId &&
    (journalId === original.id || journalId === reversal.journalId)) {
    const before = await snapshot(db, original.periodSource, original.version, 'Posted');
    const after = await snapshot(db, reversal, 1, 'Draft');
    await source(db, actor, row.decision.datasetId);
    return { receipt: reversalReceipt(reversal, original), management: null, before, after };
  }
  const recorded = await db.nativeJournalManagementDecision.findFirst({ where: {
    firmId: actor.firmId, clientId: row.clientId, engagementId: row.engagementId, journalId,
    actionId: eventId, sourceDecisionId: row.decisionId,
  } });
  if (recorded) {
    const { action, management } = managementReceipt(recorded);
    const unchanged = await snapshot(db, row, recorded.journalRevision, 'Draft');
    await source(db, actor, row.decision.datasetId);
    return { receipt: action, management, before: unchanged, after: unchanged };
  }
  const event = row.actions[0] ? actionReceipt(row.actions[0]) : receipt(row);
  if (event.id !== eventId) throw denied();
  const before = await snapshot(db, row, event.oldRevision, event.oldStatus);
  const after = await snapshot(db, row, event.newRevision, event.newStatus);
  await source(db, actor, row.decision.datasetId);
  return { receipt: event, management: null, before, after };
}

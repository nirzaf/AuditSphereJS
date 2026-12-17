import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork } from './period-ui.js';
import { blocked, conflict, denied, digest, source, stale } from './period-journal.js';
import { UnitOfWork } from '../../platform/unit-of-work.js';
import { createLinkedReversal } from './adjustments.js';
import { actionReceipt, review, reversalReceipt } from './journal-review.js';
import { checkJournalLines, readIntent, readReflection } from './journal-lines.js';

type Tx = Prisma.TransactionClient;
type Intent = ReturnType<typeof readIntent>;
type Review = Awaited<ReturnType<typeof review>>;
const hash = (journalId: string, intent: Intent | ReturnType<typeof readReflection>) =>
  digest({ journalId, ...intent, reviewed: undefined });

async function preview(tx: Tx, current: Review, intent: Intent) {
  const { view } = current;
  const { action, reviewBasis } = intent;
  if (reviewBasis !== view.reviewBasis) throw stale();
  const accounts = await tx.periodDatasetRow.findMany({ where: { datasetId: view.datasetId }, select: { accountCode: true }, take: 20001 });
  if (accounts.length > 20000) throw blocked('The source exceeds the interactive account limit.');
  const lines = action === 'REVERSE' ? view.lines.map(l => ({ accountCode: l.accountCode, debit: l.credit, credit: l.debit }))
    : action === 'UPDATE' ? intent.lines : view.lines;
  const checked = checkJournalLines(new Set(accounts.map(r => r.accountCode)), lines);
  if (action === 'REVERSE' && await tx.adjustmentJournal.findFirst({ where: { ...current.scope, reference: intent.reversalNumber.trim() } }))
    checked.errors.push('This journal number already exists in the engagement.');
  if (action === 'RETURN' && intent.reason.trim().length > 2000) checked.errors.push('A return reason is bounded to 2000 characters.');
  const enabled = { UPDATE: view.canEdit, SUBMIT: view.canSubmit, RETURN: view.canReturn, POST: view.canPost, REVERSE: view.canReverse }[action];
  const blocker = view.blocker ?? (action === 'POST' ? view.postBlocker : null) ??
    (enabled ? null : 'This action is unavailable for your current authority and journal state. An independent reviewer is required for review.');
  return { action, reviewBasis, requestHash: hash(view.journalId, intent), canProceed: enabled && !checked.errors.length, blocker, ...checked };
}

export async function previewAction(actor: Actor, journalId: string, body: unknown) {
  const intent = readIntent(body);
  const value = await preview(db, await review(db, actor, journalId), intent);
  if ((await review(db, actor, journalId)).view.reviewBasis !== intent.reviewBasis) throw stale();
  return { value };
}

async function lookup(tx: Tx, actor: Actor, journalId: string, requestId: string, requestHash: string) {
  const where = { firmId: actor.firmId, actorId: actor.userId, requestId };
  const event = await tx.periodJournalAction.findFirst({ where });
  if (!event) {
    const draft = await tx.periodJournalCreation.findFirst({ where,
      include: { journal: { select: { reverses: { select: { id: true, version: true } } } } } });
    if (draft) {
      if (draft.journal.reverses?.id !== journalId || draft.requestHash !== requestHash) throw conflict();
      if (draft.actorEpoch !== actor.generation) throw stale();
      return reversalReceipt(draft, draft.journal.reverses);
    }
    if (await tx.journalReflection.findFirst({ where }) || await tx.nativeJournalManagementDecision.findFirst({ where })) throw conflict();
    return null;
  }
  if (event.journalId !== journalId || event.requestHash !== requestHash) throw conflict();
  if (event.actorEpoch !== actor.generation) throw stale();
  return actionReceipt(event);
}

export async function actionLookup(actor: Actor, journalId: string, requestId: string, requestHash: string) {
  if (typeof requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(requestHash)) throw new UiError(400, 'journal.invalid');
  await review(db, actor, journalId);
  const receipt = await lookup(db, actor, journalId, requestId, requestHash);
  await review(db, actor, journalId);
  return { found: !!receipt, receipt };
}

export async function lockedJournal<T>(actor: Actor, journalId: string, requestId: string, apply: (tx: Tx, current: Review) => Promise<T>) {
  const { scope } = await review(db, actor, journalId);
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, scope);
    const key = `journal:${actor.firmId}:${actor.userId}:${requestId}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS locked`;
    await tx.$queryRaw`SELECT id FROM "AdjustmentJournal" WHERE id = ${journalId}::uuid FOR UPDATE`;
    const current = await review(tx, actor, journalId);
    const result = await apply(tx, current);
    if ((await source(tx, actor, current.view.datasetId)).value.reviewBasis !== current.sourceBasis) throw stale();
    return result;
  }, { timeout: 15000 });
}

export async function executeAction(actor: Actor, journalId: string, body: unknown, expectedRequestHash?: string) {
  const intent = readIntent(body);
  if (!intent.reviewed) throw blocked('Preview and explicitly review this exact journal action.');
  const { action, requestId, reviewBasis } = intent;
  return lockedJournal(actor, journalId, requestId, async (tx, current) => {
    if (['POST', 'RETURN'].includes(action) ? !current.post : !current.manage) throw denied();
    const requestHash = hash(journalId, intent);
    const prior = await lookup(tx, actor, journalId, requestId, requestHash);
    if (expectedRequestHash !== undefined && expectedRequestHash !== requestHash) throw stale();
    if (prior) return { value: prior };
    const proof = await preview(tx, current, intent);
    if (!proof.canProceed) throw blocked(proof.errors[0] ?? proof.blocker ?? 'Journal action unavailable.');
    const { scope, view } = current;
    const { revision: oldRevision, status: oldStatus } = view;
    if (action === 'REVERSE') {
      const reason = intent.reason.trim(), actorId = actor.userId;
      const draft = await createLinkedReversal(actorId, scope.engagementId, {
        reference: intent.reversalNumber.trim(), memo: reason.slice(0, 500), lines: proof.lines,
      }, new UnitOfWork(tx), journalId);
      const row = await tx.periodJournalCreation.create({ data: {
        ...scope, journalId: draft.journalId, id: randomUUID(), decisionId: current.decisionId, actorId, actorEpoch: actor.generation,
        requestId, requestHash: proof.requestHash, reviewBasis, purpose: view.purpose, origin: view.origin, reason,
        evidenceReference: intent.evidenceReference.trim(), originalLines: proof.lines, createdAt: new Date(),
      } });
      await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId, action: 'JOURNAL_REVERSAL_DRAFTED',
        payload: { journalId, oldRevision, reversalId: draft.journalId, eventId: row.id } } });
      return { value: reversalReceipt(row, { id: journalId, version: oldRevision }) };
    }
    const newRevision = action === 'UPDATE' ? oldRevision + 1 : oldRevision;
    const newStatus = { UPDATE: oldStatus, SUBMIT: 'Submitted', RETURN: 'Returned', POST: 'Posted' }[action];
    const reason = intent.reason.trim(), createdAt = new Date(), actorId = actor.userId;
    if (action === 'UPDATE') {
      await tx.adjustmentJournalLine.createMany({ data: proof.lines.map((line, position) => ({ ...line, position, journalId, draftRevision: newRevision })) });
      await tx.adjustmentJournal.update({ where: { id: journalId, version: oldRevision }, data: { version: newRevision, memo: reason.slice(0, 500) } });
    } else if (action === 'POST') {
      await tx.adjustmentJournal.update({ where: { id: journalId, version: oldRevision }, data: { status: 'POSTED', postedBy: actorId, postedAt: createdAt } });
    }
    const event = await tx.periodJournalAction.create({ data: {
      ...scope, journalId, id: randomUUID(), sequence: current.technicalSequence, actorId, actorEpoch: actor.generation, action, requestId,
      requestHash: proof.requestHash, reviewBasis, oldRevision, newRevision, oldStatus, newStatus, reason,
      evidenceReference: intent.evidenceReference.trim(), createdAt,
    } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId, action: 'JOURNAL_' + action,
      payload: { journalId, eventId: event.id, oldRevision, newRevision, oldStatus, newStatus } } });
    return { value: actionReceipt(event) };
  });
}

const directPostInput = z.strictObject({
  requestId: z.uuid(), reviewBasis: z.string().regex(/^[a-f0-9]{64}$/),
  expectedRequestHash: z.string().regex(/^[a-f0-9]{64}$/), reason: z.string().max(4000),
  evidenceReference: z.string().max(2000), reviewed: z.literal(true),
});

export async function postReviewedJournal(actor: Actor, journalId: string, body: unknown) {
  const parsed = directPostInput.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'journal.invalid');
  const { expectedRequestHash, ...fields } = parsed.data;
  const intent = readIntent({ ...fields, action: 'POST', reversalNumber: '', lines: [] });
  // Never regenerate assent or use a new request key. Same intent goes through canonical
  // review, locking, live publication protection and exact actor-bound replay.
  await executeAction(actor, journalId, intent, expectedRequestHash);
  return { value: true };
}

export async function reconcileJournal(actor: Actor, journalId: string, body: unknown) {
  const intent = readReflection(body);
  const { requestId, state, evidence, reviewBasis } = intent;
  return lockedJournal(actor, journalId, requestId, async (tx, { scope, post, view, reflectionSequence }) => {
    if (!post) throw denied();
    const where = { firmId: actor.firmId, actorId: actor.userId, requestId };
    const requestHash = hash(journalId, intent);
    const prior = await tx.journalReflection.findFirst({ where });
    if (prior?.requestHash === requestHash && prior.journalId === journalId) return { value: true };
    if (prior || await tx.periodJournalCreation.findFirst({ where }) || await tx.periodJournalAction.findFirst({ where }) ||
        await tx.nativeJournalManagementDecision.findFirst({ where })) throw conflict();
    if (reviewBasis !== view.reviewBasis) throw stale();
    if (!view.canReconcileReflection) throw blocked(view.blocker ?? 'Only an independent reviewer can reconcile a posted journal.');
    const id = randomUUID();
    await tx.journalReflection.create({ data: { ...scope, ...where, id, journalId, sequence: reflectionSequence + 1,
      revision: view.revision, requestHash, state, evidence, createdAt: new Date() } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId, action: 'JOURNAL_REFLECTION',
      payload: { journalId, id, revision: view.revision, state } } });
    return { value: true };
  });
}

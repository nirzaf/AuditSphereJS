import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, conflict, denied, digest } from './period-journal.js';
import { lockPeriodWork, requireIntakeScope } from './period-ui.js';
import { reserved, workpaperReservationView } from './workpaper-reservations.js';
import { loadPaper, revision } from './workpaper-record.js';

type Tx = Prisma.TransactionClient;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const uuid = z.uuid().toLowerCase();
const editor = (limit: number) => z.string().trim().max(limit).refine(s =>
  !Array.from(s).some(c => c.charCodeAt(0) === 127 || (c.charCodeAt(0) < 32 && !'\n\r\t'.includes(c))));
const fields = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('SAVE_DRAFT'), save: z.strictObject({
    expectedDraftRevision: z.union([z.literal('0'), revision]), baseWorkpaperRevision: revision,
    baseInputGeneration: revision, basePolicyGeneration: revision, workPerformed: editor(100000), conclusion: editor(20000),
  }), submit: z.null(), discard: z.null() }),
  z.strictObject({ action: z.literal('DISCARD_DRAFT'), save: z.null(), submit: z.null(),
    discard: z.strictObject({ expectedDraftRevision: revision }) }),
  z.strictObject({ action: z.literal('SUBMIT'), save: z.null(), discard: z.null(), submit: z.strictObject({
    expectedRevision: revision, expectedDraftRevision: revision, draftSaveId: uuid,
    workPerformed: editor(100000).min(1), conclusion: editor(20000).min(1),
  }) }),
]);
const request = z.strictObject({ requestId: uuid, fields, reviewBasis: hash.nullish(), expectedRequestHash: hash.nullish(),
  reviewed: z.boolean().default(false) });
const stale = () => new UiError(409, 'revision.stale', 'The workpaper or draft changed. Reload before continuing.');
const invalid = () => new UiError(400, 'draft.conflict', 'Provide the exact workpaper intent and review the final action.');
const max = '9223372036854775807';

async function state(tx: Tx, actor: Actor, id: string) {
  const { workpaper, changed, procedureStatus } = await loadPaper(actor, id, tx);
  const blockers: string[] = [];
  try { await requireIntakeScope(tx, actor, workpaper.engagementId, true, 'workpaper'); }
  catch (e) {
    if (!(e instanceof UiError) || ![400, 403].includes(e.getStatus())) throw e;
    blockers.push('Professional work is blocked.');
  }
  if (workpaper.status === 'WORKING' && !['PLANNED', 'IN_PROGRESS', 'CHANGES_REQUIRED'].includes(procedureStatus))
    blockers.push('The linked procedure is no longer open for preparation.');
  const d = workpaper.draft;
  const reservation=await workpaperReservationView(tx,actor,{
    firmId:actor.firmId,clientId:workpaper.clientId,engagementId:workpaper.engagementId,
  },id,!blockers.length && workpaper.status==='WORKING');
  if (reservation.writeBlocked) blockers.push('This workpaper is currently reserved for editing.');
  const working = !blockers.length && workpaper.status === 'WORKING';
  const active = working && d?.lifecycle === 'ACTIVE';
  const reviewBasis = digest({ firmId: actor.firmId, actor: actor.userId, epoch: actor.generation, workpaper, blockers });
  return { workpaper, reviewBasis, blockers, reservation, canSaveDraft: working && d?.lifecycle !== 'CONSUMED' && d?.draftRevision !== max,
    canDiscardDraft: active, canSubmit: active && !changed && workpaper.revision !== max };
}

export function workpaperState(actor: Actor, id: string) {
  return db.$transaction(tx => state(tx, actor, id), { isolationLevel: 'ReadCommitted' });
}

async function original(tx: Tx, actor: Actor, id: string, requestId: string, requestHash: string) {
  const row = await tx.workpaperCommand.findUnique({ where: { firmId_actorId_requestId: {
    firmId: actor.firmId, actorId: actor.userId, requestId } } });
  if (!row) return { found: false, receipt: null };
  if (row.actorEpoch !== actor.generation) throw denied();
  if (row.workpaperId !== id || row.requestHash !== requestHash) throw conflict();
  return { found: true, receipt: row.receipt };
}

async function locked<T>(actor: Actor, id: string, run: (tx: Tx) => Promise<T>) {
  const w = await db.retainedWorkpaper.findFirst({ where: { id, procedure: { firmId: actor.firmId } },
    select: { procedure: { select: { clientId: true, engagementId: true } } } });
  if (!actor.staff || !w) throw denied();
  await requireIntakeScope(db, actor, w.procedure.engagementId, false);
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, { firmId: actor.firmId, ...w.procedure });
    return run(tx);
  }, { timeout: 20000, isolationLevel: 'ReadCommitted' });
}

export function workpaperLookup(actor: Actor, id: string, requestId: string, requestHash: string) {
  if (!hash.safeParse(requestHash).success) throw invalid();
  return locked(actor, id, async tx => {
    await loadPaper(actor, id, tx);
    return original(tx, actor, id, requestId, requestHash);
  });
}

function pascal(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [
    key[0]!.toUpperCase() + key.slice(1), v && typeof v === 'object' ? pascal(v) : v]));
}

type DirectAction = z.infer<typeof fields>['action'];
const assent = { reviewBasis: hash, expectedRequestHash: hash, reviewed: z.literal(true) };
const directKey = uuid.refine(value => value !== '00000000-0000-0000-0000-000000000000');
const reviewedSave = fields.options[0].shape.save.extend({ ...assent, saveId: directKey });
const reviewedDiscard = fields.options[1].shape.discard.extend({ ...assent, requestId: directKey });
const reviewedSubmit = fields.options[2].shape.submit.extend({ ...assent, requestId: directKey });
const directInvalid = () => new UiError(400, 'request.invalid', 'Use a reviewed workpaper request with the exact current revisions.');

// Direct clients must first use the same state and command preview as the editor.
// Reparse here so strict field and length checks cannot drift between transports.
export function reviewedWorkpaperAction(actor: Actor, id: string, action: DirectAction, body: unknown, query: unknown) {
  if (!z.strictObject({}).safeParse(query).success) throw directInvalid();
  if (action === 'SAVE_DRAFT') {
    const parsed = reviewedSave.safeParse(body);
    if (!parsed.success) throw directInvalid();
    const { saveId: requestId, reviewBasis, expectedRequestHash, reviewed, ...save } = parsed.data;
    return workpaperCommand(actor, id, { requestId, reviewBasis, expectedRequestHash, reviewed,
      fields: { action, save, discard: null, submit: null } }, 'actions', action);
  }
  const parsed = (action === 'SUBMIT' ? reviewedSubmit : reviewedDiscard).safeParse(body);
  if (!parsed.success) throw directInvalid();
  const { requestId, reviewBasis, expectedRequestHash, reviewed, ...input } = parsed.data;
  return workpaperCommand(actor, id, { requestId, reviewBasis, expectedRequestHash, reviewed,
    fields: { action, save: null, discard: action === 'DISCARD_DRAFT' ? input : null,
      submit: action === 'SUBMIT' ? input : null } }, 'actions', action);
}

const directReceipt = z.object({ workpaperId: uuid, action: z.enum(['SAVE_DRAFT', 'DISCARD_DRAFT', 'SUBMIT']),
  directReviewBasis: hash, commandEvent: z.object({ after: z.object({ workpaperId: uuid, index: z.string(),
    title: z.string(), revision, status: z.string(), draft: z.object({ id: uuid, lifecycle: z.string(),
      lastSaveId: uuid, lastSavedAt: z.string(), draftRevision: revision, baseWorkpaperRevision: revision,
      baseInputGeneration: revision, basePolicyGeneration: revision, workPerformed: z.string(), conclusion: z.string() }) }) }) });

// Project the immutable command snapshot, never a subsequent draft. Run before
// the transaction commits, including when replaying the actor's original key.
function directResult(receipt: unknown, id: string, action: DirectAction, basis?: string | null) {
  const parsed = directReceipt.safeParse(receipt);
  if (!parsed.success || parsed.data.action !== action || parsed.data.workpaperId !== id ||
    parsed.data.directReviewBasis !== basis) throw conflict();
  const { workpaperId, index, title, status, revision, draft } = parsed.data.commandEvent.after;
  if (workpaperId !== id) throw conflict();
  if (action === 'DISCARD_DRAFT') {
    if (draft.lifecycle !== 'DISCARDED') throw conflict();
    return { value: true };
  }
  if (action === 'SUBMIT') {
    if (status !== 'SUBMITTED_SNAPSHOT' || draft.lifecycle !== 'CONSUMED') throw conflict();
    return { value: { workpaperId, index, title, status, revision, nativeReviewedCommandOnly: true } };
  }
  if (draft.lifecycle !== 'ACTIVE') throw conflict();
  const { id: draftId, ...data } = draft;
  return { value: { workpaperId, draftId, ...data, nativeReviewedCommandOnly: true } };
}

export async function workpaperCommand(actor: Actor, id: string, body: unknown,
  mode: 'prepare-save' | 'preview' | 'recover' | 'actions', direct?: DirectAction) {
  const parsed = request.safeParse(body);
  if (!parsed.success) throw invalid();
  const { requestId, fields: f, reviewBasis, expectedRequestHash, reviewed } = parsed.data;
  const { action, save, submit, discard } = f;
  if (direct && (mode !== 'actions' || direct !== action || !reviewed || !reviewBasis)) throw directInvalid();
  const { firmId, userId: actorId, generation: actorEpoch } = actor;
  if (!Number.isSafeInteger(Number(actorEpoch))) throw denied();
  if ((mode === 'prepare-save' && !save) || (mode === 'preview' && save) || (!save && !reviewBasis) ||
    (mode === 'actions' && (!expectedRequestHash || (!save && !reviewed)))) throw invalid();
  const run = async (tx: Tx) => {
    const current = await state(tx, actor, id);
    const { workpaper: before } = current;
    const { engagementId, clientId, draft: d } = before;
    const requestHash = dotnetJsonHash({ Version: 1, FirmId: firmId, UserId: actorId, SessionEpoch: Number(actorEpoch),
      ClientId: clientId, EngagementId: engagementId, WorkpaperId: id, RequestId: requestId, Fields: pascal(f),
      ReviewBasis: save ? null : reviewBasis, Legacy: false });
    if (mode === 'recover') return { value: await original(tx, actor, id, requestId, requestHash) };
    if (mode === 'actions') {
      if (expectedRequestHash !== requestHash) throw conflict();
      const prior = await original(tx, actor, id, requestId, requestHash);
      if (prior.found) return direct ? directResult(prior.receipt, id, direct, reviewBasis) : { value: prior.receipt };
    }
    if (current.reservation.writeBlocked) throw reserved();
    if (direct && reviewBasis !== current.reviewBasis) throw stale();
    const intent = { requestId, requestHash, canonicalInput: f };
    const active = d?.lifecycle === 'ACTIVE';
    if (save) {
      if (!current.canSaveDraft) throw blocked('This draft cannot be saved.');
      if (save.baseWorkpaperRevision !== before.revision || save.baseInputGeneration !== before.inputGeneration ||
        save.basePolicyGeneration !== before.policyGeneration || (active && (d.draftRevision !== save.expectedDraftRevision ||
        d.baseWorkpaperRevision !== before.revision || d.baseInputGeneration !== before.inputGeneration ||
        d.basePolicyGeneration !== before.policyGeneration)) || (!active && save.expectedDraftRevision !== '0' &&
        (d || save.expectedDraftRevision !== '1'))) throw stale();
      if (mode === 'prepare-save') return { value: intent };
    } else {
      if (reviewBasis !== current.reviewBasis || !active || d.draftRevision !== (submit ?? discard).expectedDraftRevision ||
        (submit && (submit.expectedRevision !== before.revision || submit.draftSaveId !== d.lastSaveId ||
        submit.workPerformed !== d.workPerformed || submit.conclusion !== d.conclusion || d.baseWorkpaperRevision !== before.revision ||
        d.baseInputGeneration !== before.inputGeneration || d.basePolicyGeneration !== before.policyGeneration))) throw stale();
    }
    const canProceed = submit ? current.canSubmit : current.canDiscardDraft;
    const blockers = [...current.blockers];
    if (!canProceed && !blockers.length) blockers.push('The current workpaper or owned draft cannot accept this final action.');
    const preview = save ? null : { ...intent, reviewBasis: current.reviewBasis, before, canProceed, blockers,
      summary: submit ? 'Freeze the exact acknowledged work performed and conclusion into an immutable submission.' :
        'Discard this exact owned draft revision; its original content remains retained.' };
    if (mode === 'preview') return { value: preview };
    if (preview && !canProceed) throw blocked(blockers[0]!);
    await requireIntakeScope(tx, actor, engagementId, true, 'workpaper');
    const createdAt = new Date().toISOString();
    const draft = save ? { draftId: d?.id ?? randomUUID(), lifecycle: 'ACTIVE', lastSavedAt: createdAt, lastSaveId: requestId,
      draftRevision: String(BigInt(d?.draftRevision ?? '0') + 1n), baseWorkpaperRevision: before.revision,
      baseInputGeneration: before.inputGeneration, basePolicyGeneration: before.policyGeneration,
      workPerformed: save.workPerformed, conclusion: save.conclusion } :
      { draftId: d!.id, baseWorkpaperRevision: d!.baseWorkpaperRevision, baseInputGeneration: d!.baseInputGeneration,
        basePolicyGeneration: d!.basePolicyGeneration, draftRevision: d!.draftRevision, workPerformed: d!.workPerformed,
        conclusion: d!.conclusion, lastSavedAt: d!.lastSavedAt, lastSaveId: d!.lastSaveId, lifecycle: submit ? 'CONSUMED' : 'DISCARDED' };
    const submission = submit ? { revision: String(BigInt(before.revision) + 1n), submittedAt: createdAt,
      workPerformed: submit.workPerformed, conclusion: submit.conclusion } : undefined;
    const { draftId, ...rest } = draft;
    const after = { ...before, ...submission, status: submit ? 'SUBMITTED_SNAPSHOT' : before.status, draft: { id: draftId, ...rest } };
    const event = { id: randomUUID(), actorId, actorEpoch, action, createdAt, before, after };
    const receipt = { id: randomUUID(), workpaperId: id, actorId, actorEpoch, requestId, requestHash, action, createdAt,
      preview, commandEvent: event, ...(direct ? { directReviewBasis: current.reviewBasis } : {}) };
    const previous = await tx.workpaperCommand.findFirst({ where: { workpaperId: id }, orderBy: { sequence: 'desc' }, select: { sequence: true } });
    await tx.workpaperCommand.create({ data: { workpaperId: id, sequence: (previous?.sequence ?? 0n) + 1n,
      firmId, actorId, actorEpoch, actorSessionId: actor.sessionId, requestId, requestHash, action, draft, ...(submission ? { submission } : {}), receipt } });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'WORKPAPER_' + action,
      payload: { workpaperId: id, receiptId: receipt.id, eventId: event.id, requestHash, requestId } } });
    return direct ? directResult(receipt, id, direct, reviewBasis) : { value: receipt };
  };
  if (mode === 'preview' || mode === 'prepare-save') return db.$transaction(run, { isolationLevel: 'ReadCommitted' });
  try { return await locked(actor, id, run); }
  catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'P2002') throw conflict();
    throw e;
  }
}

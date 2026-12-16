import { randomUUID } from 'node:crypto';
import type { NativeSubsequentEvent as Event, NativeSubsequentEventRevision as Revision } from '../../generated/prisma/client.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { blocked, completionRead, completionWrite, conflict, denied, stale,
  type CompletionActor, type CompletionAuthority, type CompletionTx } from './completion-authority.js';
import { checked, decodeEventCommand, id, invalid, listQuery, receiptQuery, stateQuery,
  type EventCommand, type EventFields } from './subsequent-event-input.js';

type Context = CompletionAuthority;
const atDate = (day: string) => new Date(day + 'T00:00:00Z');
const includeHead = { revisions: { orderBy: { revision: 'desc' }, take: 1 } } as const;
const includeRevision = { revision: { include: { event: true } } } as const;
const messages = {
  PREPARE: 'Prepare this exact subsequent event and its professional assessment.',
  REVIEW: 'Independently review this exact subsequent-event revision.',
};

function snapshot(record: Event, row: Revision | undefined) {
  if (!row || row.eventId !== record.id) throw blocked('The retained assessment is incomplete.');
  return {
    id: record.id, clientId: record.clientId, engagementId: record.engagementId, procedureId: null,
    periodEndDate: row.periodEndDate.toISOString().slice(0, 10), eventDate: record.eventDate.toISOString().slice(0, 10),
    description: record.description, classification: row.classification, adjustmentRequired: row.adjustmentRequired,
    disclosureRequired: row.disclosureRequired, disclosureReference: row.disclosureReference, rationale: row.rationale,
    currency: row.currency, financialEffect: row.financialEffect?.toFixed(6) ?? null, evidenceReferences: row.evidenceReferences,
    revision: String(row.revision), recordedByUserId: record.recordedByUserId,
    reviewedByUserId: row.reviewedByUserId, recordedAt: row.recordedAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null, reviewedRevision: row.reviewedRevision?.toString() ?? null,
  };
}

export function listEvents(actor: CompletionActor, engagement: string, raw: unknown) {
  const { skip } = checked(listQuery, raw);
  return completionRead(actor, checked(id, engagement), async (tx, { scope }) => {
    const events = await tx.nativeSubsequentEvent.findMany({ where: scope, include: includeHead,
      orderBy: [{ eventDate: 'asc' }, { id: 'asc' }], skip, take: 101 });
    return { nativeManualEvents: true, records: events.slice(0, 100).map(e => snapshot(e, e.revisions[0])), hasMore: events.length > 100 };
  });
}

async function state(tx: CompletionTx, context: Context, actor: CompletionActor, selectedRecordId: string | null) {
  const { scope, prepare, review, obstacle } = context;
  const current = selectedRecordId ? await tx.nativeSubsequentEvent.findFirst({
    where: { ...scope, id: selectedRecordId }, include: includeHead,
  }) : null;
  if (selectedRecordId && !current) throw denied();
  const record = current && snapshot(current, current.revisions[0]);
  const own = record?.recordedByUserId === actor.userId;
  const pending = record?.classification === 'PENDING_ASSESSMENT';
  const alreadyReviewed = !!record?.reviewedByUserId;
  const matchesPeriod = !record || record.periodEndDate === context.periodEnd && record.currency === context.currency;
  const canPrepare = prepare && !obstacle && (!record || own);
  const canReview = review && !obstacle && !!record && !own && !alreadyReviewed && !pending && matchesPeriod;
  const blockers: string[] = [];
  if (obstacle) blockers.push(obstacle);
  if (record) {
    if (!own) blockers.push('Only the recording auditor may revise this assessment.');
    if (alreadyReviewed) blockers.push('A reviewed assessment must be revised against a new current basis.');
    if (pending) blockers.push('A classified event is required before independent review.');
    if (own) blockers.push('The preparer cannot independently review this assessment.');
    if (!matchesPeriod) blockers.push('The assessment no longer matches the audit period or currency.');
  }
  return {
    nativeManualEvents: true, engagementId: scope.engagementId, clientId: scope.clientId, selectedRecordId,
    expectedRevision: record?.revision ?? '0',
    reviewBasis: dotnetJsonHash(['native-subsequent-event.basis.v1', context.basis, selectedRecordId, record]),
    record, canPrepare, canReview, blockers,
  };
}

export function eventState(actor: CompletionActor, engagement: string, raw: unknown) {
  const { selectedRecordId } = checked(stateQuery, raw);
  return completionRead(actor, checked(id, engagement), (tx, ctx) => state(tx, ctx, actor, selectedRecordId));
}

async function preview(tx: CompletionTx, ctx: Context, actor: CompletionActor, body: EventCommand) {
  const { fields, requestId, reviewBasis, expectedRevision, selectedRecordId } = body;
  const current = await state(tx, ctx, actor, selectedRecordId);
  if (current.reviewBasis !== reviewBasis || current.expectedRevision !== expectedRevision) throw stale();
  const currentRecord = current.record;
  if (fields) {
    if (fields.periodEndDate !== ctx.periodEnd || fields.currency !== ctx.currency) throw invalid();
    if (currentRecord) {
      if (currentRecord.eventDate !== fields.eventDate || currentRecord.description !== fields.description) throw stale();
    } else if (await tx.nativeSubsequentEvent.findFirst({
      where: { ...ctx.scope, eventDate: atDate(fields.eventDate), description: fields.description }, select: { id: true },
    })) throw stale();
  }
  const action = fields ? 'PREPARE' as const : 'REVIEW' as const;
  const canProceed = fields ? current.canPrepare : current.canReview;
  const blockers = canProceed ? [] : current.blockers.length ? current.blockers :
    [fields ? 'Current exact-scope preparation authority is required.' : 'Current independent review authority is required.'];
  const requestHash = dotnetJsonHash(['native-subsequent-event.command.v1', ctx.scope, actor.userId, actor.generation,
    requestId, action, selectedRecordId, expectedRevision, reviewBasis, fields, fields?.evidenceReferences ?? currentRecord?.evidenceReferences]);
  return { requestId, action, requestHash, reviewBasis, expectedRevision, canProceed, blockers, currentRecord, summary: messages[action] };
}

type Preview = Awaited<ReturnType<typeof preview>>;
async function receipt(tx: CompletionTx, ctx: Context, actor: CompletionActor, requestId: string, hash: string,
  command?: { action: Preview['action']; inputJson: string; expectedRevision: string; reviewBasis: string }) {
  const row = await tx.nativeSubsequentEventReceipt.findUnique({ where: { firmId_actorId_requestId: {
    firmId: actor.firmId, actorId: actor.userId, requestId,
  } }, include: includeRevision });
  if (!row) return null;
  if (String(row.actorEpoch) !== actor.generation) throw stale();
  if (row.engagementId !== ctx.scope.engagementId || row.clientId !== ctx.scope.clientId || row.requestHash !== hash ||
      command && (row.action !== command.action || row.inputJson !== command.inputJson ||
        String(row.expectedRevision) !== command.expectedRevision || row.reviewBasis !== command.reviewBasis)) throw conflict();
  // Return only the exact retained revision, never the latest projection or arbitrary historical JSON.
  const previous = row.expectedRevision === 0n ? null : await tx.nativeSubsequentEventRevision.findFirst({
    where: { ...ctx.scope, eventId: row.eventId, revision: row.expectedRevision },
  });
  if (!previous && row.expectedRevision !== 0n) throw blocked('The prior assessment revision is unavailable.');
  const action = row.action === 'REVIEW' ? 'REVIEW' : 'PREPARE';
  const retained = { requestId, action, requestHash: row.requestHash, reviewBasis: row.reviewBasis,
    expectedRevision: String(row.expectedRevision), canProceed: true, blockers: [],
    currentRecord: previous && snapshot(row.revision.event, previous), summary: messages[action] };
  if (row.previewJson !== JSON.stringify(retained)) throw blocked('The retained preview does not match its revision.');
  return { id: row.id, engagementId: row.engagementId, subsequentEventReviewId: row.eventId,
    actorId: row.actorId, actorEpoch: String(row.actorEpoch), requestId, requestHash: row.requestHash,
    action, createdAt: row.createdAt.toISOString(), preview: retained, result: snapshot(row.revision.event, row.revision) };
}

export function eventReceipt(actor: CompletionActor, engagement: string, key: string, raw: unknown) {
  const { requestHash } = checked(receiptQuery, raw), requestId = checked(id, key);
  return completionRead(actor, checked(id, engagement), async (tx, ctx) => {
    const saved = await receipt(tx, ctx, actor, requestId, requestHash);
    return { found: !!saved, receipt: saved };
  });
}

function assessment(fields: EventFields | NonNullable<Preview['currentRecord']>) {
  return {
    periodEndDate: atDate(fields.periodEndDate), classification: fields.classification,
    adjustmentRequired: fields.adjustmentRequired, disclosureRequired: fields.disclosureRequired,
    disclosureReference: fields.disclosureReference, rationale: fields.rationale, currency: fields.currency,
    financialEffect: fields.financialEffect, evidenceReferences: fields.evidenceReferences,
  };
}
export function commandEvent(actor: CompletionActor, engagement: string, reviewId: string | null, raw: unknown, execute: boolean) {
  const engagementId = checked(id, engagement);
  const body = decodeEventCommand(raw, reviewId === null ? null : checked(id, reviewId), execute);
  if (!execute) return completionRead(actor, engagementId, (tx, ctx) => preview(tx, ctx, actor, body));
  return completionWrite(actor, engagementId, async (tx, ctx) => {
    const { scope } = ctx;
    const { requestId, fields, selectedRecordId, expectedRevision, reviewBasis, expectedRequestHash } = body;
    if (!expectedRequestHash) throw invalid();
    if (ctx.obstacle) throw blocked(ctx.obstacle);
    if (fields ? !ctx.prepare : !ctx.review) throw blocked();
    const inputJson = JSON.stringify({ selectedRecordId, fields });
    const retained = await receipt(tx, ctx, actor, requestId, expectedRequestHash, {
      inputJson, expectedRevision, reviewBasis, action: fields ? 'PREPARE' : 'REVIEW',
    });
    if (retained) return retained;

    const reviewed = await preview(tx, ctx, actor, body);
    if (reviewed.requestHash !== expectedRequestHash) throw conflict();
    if (!reviewed.canProceed) throw blocked(reviewed.blockers[0]);
    const record = reviewed.currentRecord;
    const eventId = selectedRecordId ?? randomUUID(), now = new Date();
    const revision = BigInt(expectedRevision) + 1n;
    if (fields && !record) {
      await tx.nativeSubsequentEvent.create({ data: { ...scope, id: eventId, createdAt: now,
        description: fields.description, eventDate: atDate(fields.eventDate), recordedByUserId: actor.userId } });
    }
    const input = fields ?? record;
    if (!input) throw invalid();
    await tx.nativeSubsequentEventRevision.create({ data: { ...scope, eventId, revision, action: reviewed.action,
      ...assessment(input), recordedAt: record && !fields ? new Date(record.recordedAt) : now,
      reviewedByUserId: fields ? null : actor.userId, reviewedAt: fields ? null : now,
      reviewedRevision: fields ? null : BigInt(expectedRevision),
    } });
    await tx.nativeSubsequentEventReceipt.create({ data: { ...scope, id: randomUUID(), eventId, actorId: actor.userId,
      actorEpoch: BigInt(actor.generation), requestId, requestHash: expectedRequestHash, reviewBasis, action: reviewed.action,
      expectedRevision: BigInt(expectedRevision), resultRevision: revision, inputJson, previewJson: JSON.stringify(reviewed),
    } });
    const saved = await receipt(tx, ctx, actor, requestId, expectedRequestHash);
    if (!saved) throw blocked('The exact written assessment is unavailable.');
    return saved;
  });
}

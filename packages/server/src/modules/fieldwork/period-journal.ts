import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Decimal6 } from '../../platform/decimal6.js';
import { readableUiScope } from '../../platform/ui-scope.js';
import type { PeriodJournalCreation, Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { UnitOfWork } from '../../platform/unit-of-work.js';
import { adjustmentEditableStates, createAdjustmentJournal } from './adjustments.js';
import { checkJournalLines, readJournalDraft } from './journal-lines.js';
import { lockPeriodWork, requireIntakeScope } from './period-ui.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Draft = ReturnType<typeof readJournalDraft>;
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'revision.stale', 'Refresh the exact source before preparing this journal.');
const conflict = () => new UiError(409, 'idempotency.conflict');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v)).digest('hex');

async function source(tx: Tx, actor: Actor, datasetId: string) {
  await requireStaffSession(tx, actor);
  const dataset = await tx.periodDataset.findFirst({ where: { id: datasetId, firmId: actor.firmId, importState: 'SEALED' },
    select: { engagementId: true, clientId: true, decision: true, period: true, book: true, currency: true, revision: true,
      normalizedDatasetDigest: true, rows: { orderBy: { sourceLine: 'asc' }, take: 1, select: { entity: true } } } });
  if (!actor.staff || !dataset?.rows[0]) throw denied();
  const { engagementId, clientId, period, book, currency, decision, normalizedDatasetDigest: datasetDigest } = dataset;
  const scope = await requireIntakeScope(tx, actor, engagementId, false);
  if (scope.clientId !== clientId) throw denied();
  const manage = await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope);
  if (!manage && !await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope)) throw denied();
  const entity = dataset.rows[0].entity;
  const current = await tx.periodSourceDecision.findFirst({ where: { ...scope, periodId: period.id, currency, entity,
    dataset: { bookId: book?.id ?? null } }, orderBy: { generation: 'desc' }, select: { id: true } });
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: engagementId, firmId: actor.firmId, clientId },
    select: { state: true, version: true, client: { select: { status: true } },
      holds: { where: { releasedAt: null }, select: { id: true }, orderBy: { id: 'asc' } } } });
  let blocker: string | null = null;
  if (!manage) blocker = 'Current scoped preparer authority is required.';
  else if (!adjustmentEditableStates.includes(engagement.state) || engagement.client.status === 'ARCHIVED' || engagement.holds.length)
    blocker = 'The engagement is not open for client audit adjustments.';
  else if (!decision || decision.id !== current?.id || decision.sourceIdentityHash !== datasetDigest)
    blocker = 'Use the currently selected, independently accepted trial balance.';
  else if (period.currency !== currency || !['ACTIVE', 'DRAFT'].includes(period.status) ||
    book && (book.currency !== currency || book.basis.toUpperCase() !== period.basis.toUpperCase() || !['ACTIVE', 'DRAFT'].includes(book.status)))
    blocker = 'The reporting period or book is closed or unavailable.';
  const value = { datasetId, clientId, engagementId, datasetRevision: Number(dataset.revision), datasetDigest,
    periodId: period.id, periodCode: period.periodCode, periodStart: period.startDate.toISOString().slice(0, 10),
    periodEnd: period.endDate.toISOString().slice(0, 10), bookId: book?.id ?? null, bookCode: book?.code ?? '',
    currency, basis: period.basis, entity, canCreate: blocker === null, blocker };
  const reviewBasis = digest({ ...scope, userId: actor.userId, generation: actor.generation, value, engagement,
    periodRevision: period.revision, bookRevision: book?.revision, current, decision: decision?.id });
  return { scope, decision, manage, value: { ...value, reviewBasis } };
}

export async function journalSource(actor: Actor, datasetId: string) {
  const first = await source(db, actor, datasetId);
  const last = await source(db, actor, datasetId);
  if (first.value.reviewBasis !== last.value.reviewBasis) throw stale();
  return last.value;
}

function purpose(actor: Actor, datasetId: string, draft: Draft) {
  return digest({ firmId: actor.firmId, userId: actor.userId, datasetId, ...draft, reviewed: undefined });
}

async function preview(tx: Tx, actor: Actor, datasetId: string, draft: Draft) {
  const { scope, decision, value } = await source(tx, actor, datasetId);
  if (draft.reviewBasis !== value.reviewBasis) throw stale();
  const accounts = await tx.periodDatasetRow.findMany({ where: { datasetId }, select: { accountCode: true }, take: 20001 });
  if (accounts.length > 20000) throw blocked('The source exceeds the interactive account limit.');
  const checked = checkJournalLines(new Set(accounts.map(a => a.accountCode)), draft.lines);
  if (await tx.adjustmentJournal.findFirst({ where: { ...scope, reference: draft.journalNumber.trim() } }))
    checked.errors.push('This journal number already exists in the engagement.');
  if (draft.supersedesId && !await tx.adjustmentJournal.findFirst({ where: { ...scope, id: draft.supersedesId,
    version: draft.supersedesRevision!, status: 'POSTED', periodSource: { decision: { periodId: value.periodId,
      currency: value.currency, entity: value.entity, dataset: { bookId: value.bookId } } } } })) throw denied();
  const final = await source(tx, actor, datasetId);
  if (final.value.reviewBasis !== value.reviewBasis) throw stale();
  return { scope, decision, value: { action: 'CREATE', reviewBasis: value.reviewBasis, requestHash: purpose(actor, datasetId, draft),
    canProceed: value.canCreate && !checked.errors.length, blocker: value.blocker, ...checked } };
}

export async function previewJournal(actor: Actor, datasetId: string, body: unknown) {
  return { value: (await preview(db, actor, datasetId, readJournalDraft(body))).value };
}

function receipt(row: PeriodJournalCreation) {
  const { id, requestId, requestHash, journalId, actorId, reason, evidenceReference, createdAt } = row;
  return { id, requestId, requestHash, journalId, resultJournalId: journalId, actorId, reason, evidenceReference,
    action: 'CREATE', oldRevision: 0, newRevision: 1, oldStatus: 'NOT_CREATED', newStatus: 'Draft', createdAt: createdAt.toISOString() };
}

async function lookup(tx: Tx, actor: Actor, datasetId: string, requestId: string, requestHash: string) {
  const row = await tx.periodJournalCreation.findFirst({ where: { firmId: actor.firmId, actorId: actor.userId, requestId },
    include: { decision: { select: { datasetId: true } } } });
  if (!row) return null;
  if (row.requestHash !== requestHash || row.decision.datasetId !== datasetId) throw conflict();
  if (row.actorEpoch !== actor.generation) throw stale();
  return receipt(row);
}

export async function journalReceipt(actor: Actor, datasetId: string, requestId: string, requestHash: string) {
  if (typeof requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(requestHash)) throw new UiError(400, 'journal.invalid');
  await source(db, actor, datasetId);
  const prior = await lookup(db, actor, datasetId, requestId, requestHash);
  await source(db, actor, datasetId);
  return { found: !!prior, receipt: prior };
}

export async function createPeriodJournal(actor: Actor, datasetId: string, body: unknown) {
  const draft = readJournalDraft(body);
  if (!draft.reviewed) throw new UiError(400, 'journal.invalid', 'Preview and explicitly review this exact new journal.');
  const { scope } = await source(db, actor, datasetId);
  const { requestId, reason, evidenceReference, reviewBasis, origin, supersedesId, supersedesRevision } = draft;
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, scope);
    const key = `journal:${actor.firmId}:${actor.userId}:${requestId}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS locked`;
    if (!(await source(tx, actor, datasetId)).manage) throw denied();
    const prior = await lookup(tx, actor, datasetId, requestId, purpose(actor, datasetId, draft));
    if (prior) return { value: prior };
    const { decision, value } = await preview(tx, actor, datasetId, draft);
    if (!decision || !value.canProceed) throw blocked(value.errors[0] ?? value.blocker ?? 'The source is unavailable.');
    const journal = await createAdjustmentJournal(actor.userId, scope.engagementId,
      { reference: draft.journalNumber.trim(), memo: reason.trim().slice(0, 500), lines: value.lines }, new UnitOfWork(tx));
    const row = await tx.periodJournalCreation.create({ data: {
      ...scope, id: randomUUID(), journalId: journal.journalId, decisionId: decision.id, actorId: actor.userId,
      actorEpoch: actor.generation, requestId, requestHash: value.requestHash, reviewBasis, purpose: draft.purpose, origin,
      reason: reason.trim(), evidenceReference: evidenceReference.trim(), supersedesId, supersedesRevision,
      originalLines: value.lines, createdAt: new Date(),
    } });
    if ((await source(tx, actor, datasetId)).value.reviewBasis !== reviewBasis) throw stale();
    return { value: receipt(row) };
  }, { timeout: 15000 });
}

async function journalAccess(actor: Actor) {
  if (!actor.staff) throw denied();
  await requireStaffSession(db, actor);
  const now = new Date();
  const permitted = new Set<string>();
  for (const capability of ['ADJUSTMENT_MANAGE', 'ADJUSTMENT_POST'] as const) {
    const access = await readableUiScope(actor, capability, now);
    for (const e of access?.engagements ?? []) permitted.add(e.id);
  }
  const readable = await readableUiScope(actor, 'ENGAGEMENT_READ', now);
  const allowed = new Map(readable?.engagements.filter(e => permitted.has(e.id)).map(e => [e.id, e]));
  if (!allowed.size) throw denied();
  return allowed;
}

export async function journalQueue(actor: Actor) {
  const allowed = await journalAccess(actor);
  const rows = await db.periodJournalCreation.findMany({
    where: { firmId: actor.firmId, engagementId: { in: [...allowed.keys()] } },
    select: { journalId: true, purpose: true, engagementId: true, clientId: true,
      journal: { select: { reference: true, status: true, version: true } },
      decision: { select: { currency: true, dataset: { select: { period: { select: { periodCode: true } } } } } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 1000,
  });
  const current = await journalAccess(actor);
  return rows.map(r => {
    const engagement = current.get(r.engagementId);
    if (engagement?.clientId !== r.clientId) throw denied();
    return { id: r.journalId, journalNumber: r.journal.reference, clientName: engagement.clientName, engagementName: engagement.name,
      purpose: r.purpose, periodCode: r.decision.dataset.period.periodCode, currency: r.decision.currency,
      status: r.journal.status === 'DRAFT' ? 'Draft' : r.journal.status, revision: r.journal.version };
  });
}

async function retainedCreation(actor: Actor, journalId: string) {
  const row = await db.periodJournalCreation.findFirst({ where: { firmId: actor.firmId, journalId },
    include: { decision: { select: { datasetId: true } }, journal: { select: { reference: true, status: true, version: true,
      lines: { orderBy: { position: 'asc' }, take: 501, select: { accountCode: true, debit: true, credit: true } } } } } });
  if (!row) throw denied();
  const context = await journalSource(actor, row.decision.datasetId);
  const lines = row.journal.lines.map(l => ({ accountCode: l.accountCode, debit: l.debit.toFixed(6), credit: l.credit.toFixed(6) }));
  if (row.journal.version !== 1 || row.journal.status !== 'DRAFT' || lines.length > 500 ||
    !isDeepStrictEqual(lines, row.originalLines)) throw stale();
  return { row, context, lines };
}

export async function journalWorkspace(actor: Actor, journalId: string, page: string) {
  if (page !== '1') throw new UiError(400, 'journal.invalid');
  const { row, context, lines } = await retainedCreation(actor, journalId);
  const { clientId, engagementId, datasetId, datasetRevision, datasetDigest, periodId, periodStart, periodEnd, bookId, currency } = context;
  return { journalId, clientId, engagementId, journalNumber: row.journal.reference, status: 'Draft', revision: row.journal.version,
    reviewBasis: digest({ source: context.reviewBasis, journalId, revision: row.journal.version, request: row.requestHash }),
    datasetId, datasetRevision, datasetDigest, periodId, periodStart, periodEnd, bookId, currency, purpose: row.purpose, origin: row.origin,
    reason: row.reason, evidenceReference: row.evidenceReference, returnReason: null, preparerId: row.actorId,
    supersedesId: row.supersedesId, reversalOfId: null, lines,
    totalDebit: Decimal6.sum(lines.map(l => Decimal6.fromInput(l.debit))).toFixed(),
    totalCredit: Decimal6.sum(lines.map(l => Decimal6.fromInput(l.credit))).toFixed(),
    blocker: 'The retained creation is available for inspection. Independent journal actions are not available yet.',
    canEdit: false, canSubmit: false, canPost: false, canReturn: false, canReverse: false, canReconcileReflection: false,
    historyCount: 1, historyPage: 1, history: [receipt(row)], managementDecision: null, sourceReflection: null, postBlocker: null };
}

export async function journalHistory(actor: Actor, journalId: string, eventId: string) {
  const { row, lines } = await retainedCreation(actor, journalId);
  if (row.id !== eventId) throw denied();
  return { receipt: receipt(row), management: null,
    before: { journalId, revision: 0, status: 'NOT_CREATED', reason: '', evidenceReference: '', lines: [] },
    after: { journalId, revision: 1, status: 'Draft', reason: row.reason, evidenceReference: row.evidenceReference, lines } };
}

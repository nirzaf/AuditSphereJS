import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { accountingGeneration } from './period-acceptance.js';
import { lockIntake, requireIntakeScope, type IntakeScope } from './period-ui.js';
import { ledgerContext } from './ledger-source.js';
import { BUILD_PROOF } from './ledger-proof-worker.js';
import { canEditTrialBalance } from './trial-balance-state.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Query = Record<string, unknown>;
const deny = () => new UiError(403, 'scope.denied', 'Access denied.');
const stale = () => new UiError(409, 'revision.stale', 'The source context changed. Refresh completeness.');
const invalid = () => new UiError(400, 'import.rejected', 'The source page is invalid.');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const guid = z.uuid().transform(v => v.toLowerCase());
const selection = z.object({ trialBalanceId: guid, openingId: guid.nullish() });
const confirmed = z.object({ revision: z.string().regex(/^[0-9a-f]{64}$/), reviewed: z.literal(true) });
const prepare = selection.extend({ ...confirmed.shape, evidenceReference: z.string().trim().min(1).max(2000).refine(v => !v.includes('\0')) });
const decide = confirmed.extend({ approve: z.boolean() });

function pageNumber(field: unknown, size: number) {
  if (field === undefined) return 1;
  if (typeof field !== 'string' || !/^\d{1,10}$/.test(field)) throw invalid();
  const page = Number(field);
  if (!page || (page - 1) * size > 2147483647) throw invalid();
  return page;
}

async function locate(actor: Actor, id: string, byProof: boolean) {
  const where = { id, firmId: actor.firmId };
  const batch = byProof ? await db.clientLedgerProof.findFirst({ where, select: { batchId: true } }) : { batchId: id };
  if (!batch) throw deny();
  const scope = await db.clientLedgerBatch.findFirst({ where: { firmId: actor.firmId, id: batch.batchId, importState: 'SEALED' },
    select: { firmId: true, clientId: true, engagementId: true } });
  if (!scope) throw deny();
  await authorize(db, actor, scope);
  return { scope, batchId: batch.batchId };
}
async function authorize(tx: Tx, actor: Actor, scope: IntakeScope) {
  const current = await requireIntakeScope(tx, actor, scope.engagementId, false);
  if (current.clientId !== scope.clientId || current.firmId !== scope.firmId) throw deny();
  await requireStaffSession(tx, actor);
}

async function contextFor(tx: Tx, actor: Actor, scope: IntakeScope, batchId: string) {
  await authorize(tx, actor, scope);
  const { firmId, clientId, engagementId } = scope;
  const source = await ledgerContext(tx, scope, batchId);
  const { inputGeneration, client } = await accountingGeneration(tx, scope);
  const period = await tx.clientReportingPeriod.findFirstOrThrow({ where: { firmId, clientId, id: source.periodId } });
  const engagement = await tx.engagement.findFirstOrThrow({ where: { firmId, clientId, id: engagementId },
    select: { state: true, version: true, holds: { where: { releasedAt: null }, select: { id: true }, orderBy: { id: 'asc' } } } });
  const book = source.bookId ? await tx.clientReportingBook.findFirstOrThrow({ where: { firmId, clientId, id: source.bookId, periodId: period.id } }) : null;
  const selected = await tx.periodSourceDecision.findFirst({ where: { ...scope, periodId: period.id, currency: source.currency,
    entity: source.entity, dataset: { bookId: source.bookId } }, orderBy: { generation: 'desc' } });
  const selectedTrialBalance = selected ? { decisionId: selected.id, sourceKind: 'TB', trialBalanceDatasetId: selected.datasetId,
    importBatchId: null, sourceIdentityHash: selected.sourceIdentityHash, acceptedByUserId: selected.acceptedByUserId,
    acceptedAt: selected.createdAt.toISOString(), inputGeneration } : null;
  const allowed = await hasCapability(tx, actor.userId, 'FIELDWORK_WRITE', scope);
  const blocker = !allowed || !canEditTrialBalance(engagement.state) || client.status === 'ARCHIVED'
    ? 'Current scoped preparer authority and an unblocked engagement are required.'
    : !['DRAFT', 'ACTIVE'].includes(period.status) ? 'The reporting period is closed.'
    : book && !['DRAFT', 'ACTIVE'].includes(book.status) ? 'The reporting book is unavailable or closed.'
    : engagement.holds.length ? 'The engagement file is frozen. An approved amendment is required.' : null;
  const view = { source, nativeOpening: null, periodStatus: period.status, basis: period.basis, startDate: uiDate(period.startDate),
    endDate: uiDate(period.endDate), priorPeriodId: period.priorPeriodId, bookCode: book?.code ?? null,
    inputGeneration, selectedTrialBalance, canPrepare: !blocker, blocker };
  const revision = digest({ firmId, userId: actor.userId, epoch: actor.generation, engagement, periodRevision: String(period.revision),
    bookRevision: book ? String(book.revision) : null, view });
  return { ...view, revision };
}
type Context = Awaited<ReturnType<typeof contextFor>>;

function compatible(scope: IntakeScope, context: Context, opening: boolean): Prisma.PeriodDatasetWhereInput {
  const s = context.source;
  if (opening && (!context.priorPeriodId || !context.bookCode)) return { id: { in: [] } };
  return { ...scope, currency: s.currency, importState: 'SEALED', period: { basis: context.basis },
    rows: { some: { entity: s.entity }, every: { entity: s.entity } },
    operation: { state: 'COMPLETED', type: 'ValidateTrialBalance.v1', AND: [
      { result: { path: ['validationStatus'], equals: 'Accepted' } }, { result: { path: ['balanced'], equals: true } },
    ] },
    ...(opening ? { periodId: context.priorPeriodId!, book: { code: context.bookCode!, basis: context.basis, currency: s.currency } }
      : { periodId: s.periodId, bookId: s.bookId }),
  };
}
const fields = { id: true, periodId: true, bookId: true, revision: true, normalizedDatasetDigest: true,
  importedAt: true, period: { select: { periodCode: true } } } as const;
function describe(row: Prisma.PeriodDatasetGetPayload<{ select: typeof fields }>) {
  return { id: row.id, periodId: row.periodId, periodCode: row.period.periodCode, bookId: row.bookId, revision: Number(row.revision),
    sourceHash: row.normalizedDatasetDigest, importedAt: row.importedAt.toISOString() };
}
async function sources(tx: Tx, where: Prisma.PeriodDatasetWhereInput, page: number) {
  const pageSize = 20;
  const rows = await tx.periodDataset.findMany({ where, select: fields, orderBy: [{ importedAt: 'desc' }, { id: 'asc' }],
    skip: (page - 1) * pageSize, take: pageSize });
  return { items: rows.map(describe), page, pageSize, totalCount: await tx.periodDataset.count({ where }) };
}

async function snapshot<T>(actor: Actor, id: string, byProof: boolean,
  read: (tx: Tx, scope: IntakeScope, context: Context) => Promise<T>) {
  const { scope, batchId } = await locate(actor, id, byProof);
  const { response, revision } = await db.$transaction(async tx => {
    const context = await contextFor(tx, actor, scope, batchId);
    return { response: await read(tx, scope, context), revision: context.revision };
  }, { isolationLevel: 'RepeatableRead', timeout: 30000 });
  if ((await contextFor(db, actor, scope, batchId)).revision !== revision) throw stale();
  return response;
}

export function proofWorkspace(actor: Actor, id: string, query: Query) {
  return snapshot(actor, id, false, async (tx, scope, context) => {
    const closingSources = await sources(tx, compatible(scope, context, false), pageNumber(query['page'], 20));
    const openingSources = await sources(tx, compatible(scope, context, true), pageNumber(query['openingPage'], 20));
    const rows = await tx.$queryRaw<{
      id: string; trialBalanceDatasetId: string; openingTrialBalanceDatasetId: string | null; calculationVersion: number;
      status: string; incompleteExtract: boolean; absoluteResidual: string; createdAt: Date;
    }[]>`SELECT p.id, p."closingId" AS "trialBalanceDatasetId", p."openingId" AS "openingTrialBalanceDatasetId",
      p."calculationVersion", CASE WHEN r.approve THEN 'APPROVED' WHEN NOT r.approve THEN 'REJECTED' ELSE o.result->>'status' END AS status,
      (o.result->>'incompleteExtract')::boolean AS "incompleteExtract", o.result->>'absoluteResidual' AS "absoluteResidual",
      o."completedAt" AS "createdAt" FROM "ClientLedgerProof" p
      JOIN background_operations o ON p."operationId" = o.id LEFT JOIN "ClientLedgerProofReview" r ON r."proofId" = p.id
      WHERE p."firmId" = ${scope.firmId}::uuid AND p."clientId" = ${scope.clientId}::uuid
        AND p."engagementId" = ${scope.engagementId}::uuid AND p."batchId" = ${id}::uuid AND o.state = 'COMPLETED'
      ORDER BY o."completedAt" DESC, p."calculationVersion", p.id LIMIT 21`;
    return { context, closingSources, openingSources, bridges: rows.slice(0, 20).map(r => ({ ...r,
      createdAt: r.createdAt.toISOString() })), moreBridges: rows.length > 20 };
  });
}

async function plan(tx: Tx, scope: IntakeScope, context: Context, input: z.infer<typeof selection>) {
  const { trialBalanceId, openingId } = input;
  const candidate = async (id: string, prior: boolean) => {
    const row = await tx.periodDataset.findFirst({ where: { id, AND: [compatible(scope, context, prior)] }, select: fields });
    if (!row) throw deny();
    return describe(row);
  };
  const closing = await candidate(trialBalanceId, false);
  const opening = openingId ? await candidate(openingId, true) : null;
  const existing = await tx.clientLedgerProof.findFirst({
    where: { ...scope, batchId: context.source.batchId, closingId: trialBalanceId, calculationVersion: 2 },
    include: { operation: { select: { state: true } } },
  });
  const existingBridgeId = existing?.operation.state === 'COMPLETED' ? existing.id : null;
  const operations = existing ? [{ id: existing.operationId, status: existing.operation.state, calculationVersion: 2,
    originatorId: existing.createdByUserId, evidenceReference: existing.evidenceReference,
    openingTrialBalanceDatasetId: existing.openingId, resultIdentity: existingBridgeId, createdAt: existing.createdAt.toISOString() }] : [];
  const blocker = context.blocker ?? (existingBridgeId ? 'This source pair already has a retained version 2 completeness bridge.'
    : existing ? 'A prior version 2 operation for this pair must be reviewed through Operations. Do not enqueue a duplicate.' : null);
  const revision = digest({ context: context.revision, closing, opening, existingBridgeId, operations, blocker });
  return { context, closing, opening, existingBridgeId, operations, revision, canPrepare: !blocker, blocker };
}

export function proofPlan(actor: Actor, id: string, query: Query) {
  const parsed = selection.safeParse(query);
  if (!parsed.success) throw invalid();
  return snapshot(actor, id, false, (tx, scope, context) => plan(tx, scope, context, parsed.data));
}

async function change<T>(actor: Actor, id: string, byProof: boolean,
  mutate: (tx: Tx, scope: IntakeScope, context: Context) => Promise<T>) {
  const { scope, batchId } = await locate(actor, id, byProof);
  const check = async (tx: Tx) => {
    await authorize(tx, actor, scope);
    if (!await hasCapability(tx, actor.userId, byProof ? 'FIELDWORK_FINALIZE' : 'FIELDWORK_WRITE', scope)) throw deny();
  };
  await check(db);
  return db.$transaction(async tx => {
    await lockIntake(tx, actor, scope);
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "userId" = ${actor.userId}::uuid AND "firmId" = ${actor.firmId}::uuid
      AND capability IN ('ENGAGEMENT_READ','FIELDWORK_FINALIZE') AND "revokedAt" IS NULL FOR SHARE`;
    await check(tx);
    const context = await contextFor(tx, actor, scope, batchId);
    const response = await mutate(tx, scope, context);
    await check(tx);
    return response;
  }, { timeout: 30000 });
}

export function prepareProof(actor: Actor, id: string, body: unknown) {
  const parsed = prepare.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  return change(actor, id, false, async (tx, scope, context) => {
    const current = await plan(tx, scope, context, parsed.data);
    if (current.revision !== parsed.data.revision) throw stale();
    if (current.blocker) throw blocked(current.blocker);
    const operationId = randomUUID(), proofId = randomUUID();
    await tx.backgroundOperation.create({ data: { ...scope, id: operationId, type: BUILD_PROOF } });
    await tx.clientLedgerProof.create({ data: { ...scope, id: proofId, operationId, batchId: id, closingId: current.closing.id,
      openingId: current.opening?.id ?? null, evidenceReference: parsed.data.evidenceReference, reviewRevision: current.revision,
      createdAt: new Date(), createdByUserId: actor.userId } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId, resourceType: 'ClientLedgerProof',
      resourceId: proofId, resourceVersion: 1, action: 'LEDGER_PROOF_QUEUED', payload: { operationId, batchId: id,
        closingId: current.closing.id, openingId: current.opening?.id ?? null, revision: current.revision,
        evidenceHash: digest(parsed.data.evidenceReference) } } });
    return { value: operationId };
  });
}

type Result = ReturnType<typeof import('./ledger-completeness.js').ledgerCompleteness>;
type Retained = Omit<Result, 'residuals'> & {
  id: string; trialBalanceHash: string; generalLedgerHash: string; openingTrialBalanceHash: string;
};

async function review(tx: Tx, actor: Actor, scope: IntakeScope, context: Context, id: string, page: number) {
  const { source } = context;
  const proof = await tx.clientLedgerProof.findFirst({ where: { ...scope, id, batchId: source.batchId },
    include: { decision: true, closing: { select: { normalizedDatasetDigest: true } }, opening: { select: { normalizedDatasetDigest: true } } } });
  if (!proof) throw deny();
  const pageSize = 50;
  // Never send the full residual population to the API process. Revisions are page-independent.
  const [retained] = await tx.$queryRaw<{
    summary: Retained; totalCount: number; items: Result['residuals']; completedAt: Date;
  }[]>`SELECT o.result - 'residuals' AS summary, jsonb_array_length(o.result->'residuals') AS "totalCount", o."completedAt",
    COALESCE((SELECT jsonb_agg(v.item ORDER BY v.ord) FROM (
      SELECT item, ord FROM jsonb_array_elements(o.result->'residuals') WITH ORDINALITY AS t(item, ord)
      ORDER BY ord LIMIT 50 OFFSET ${(page - 1) * pageSize}
    ) v), '[]'::jsonb) AS items
    FROM background_operations o WHERE o.id = ${proof.operationId}::uuid AND o.type = ${BUILD_PROOF}
      AND o.state = 'COMPLETED' AND o."firmId" = ${scope.firmId}::uuid AND o."clientId" = ${scope.clientId}::uuid
      AND o."engagementId" = ${scope.engagementId}::uuid`;
  if (!retained) throw deny();
  const { summary, totalCount, items, completedAt } = retained;
  if (summary.id !== id || summary.generalLedgerHash !== source.sourceHash ||
    summary.trialBalanceHash !== proof.closing.normalizedDatasetDigest ||
    summary.openingTrialBalanceHash !== (proof.opening?.normalizedDatasetDigest ?? '')) throw blocked('A source digest changed after preparation.');
  const decision = proof.decision;
  const bridge = { ...summary, ...scope, periodId: source.periodId, bookId: source.bookId, trialBalanceDatasetId: proof.closingId,
    importBatchId: source.batchId, openingTrialBalanceDatasetId: proof.openingId,
    status: decision ? decision.approve ? 'APPROVED' : 'REJECTED' : summary.status, evidenceReference: proof.evidenceReference,
    createdByUserId: proof.createdByUserId, createdAt: completedAt.toISOString(),
    reviewedByUserId: decision?.reviewedByUserId ?? null, reviewedAt: decision?.reviewedAt.toISOString() ?? null };
  const authority = await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope);
  const reviewBlocker = context.blocker ?? (!authority ? 'Current independent reviewer authority is required.'
    : proof.createdByUserId === actor.userId ? 'The completeness preparer cannot review the same bridge.'
    : decision ? 'This bridge already has a retained review decision.' : null);
  const replaced = (context.selectedTrialBalance && context.selectedTrialBalance.trialBalanceDatasetId !== proof.closingId)
    || (source.selected && source.selected.importBatchId !== source.batchId);
  const approvalBlocker = reviewBlocker ?? (replaced ? 'The current selected source pair differs from this historical bridge. Prepare the current pair.'
    : bridge.status !== 'RECONCILED' || bridge.absoluteResidual !== '0.000000' || bridge.mismatchedAccountCount
      ? 'Account-exact residuals are not reconciled.'
    : bridge.incompleteExtract || !proof.openingId || bridge.matchedAccountCount !== totalCount
      ? 'Opening evidence or extract completeness is missing. Unknown opening is never zero.'
    : bridge.openingMovementResidual !== '0.000000' || bridge.openingMovementMismatchedAccountCount || bridge.journalExceptionCount
      ? 'Opening/movement residuals or malformed journals block approval.' : null);
  const revision = digest({ context: context.revision, bridge, approvalBlocker, reviewBlocker });
  return { context, bridge, residuals: { items, page, pageSize, totalCount }, revision,
    canApprove: !approvalBlocker, canReject: !reviewBlocker, approvalBlocker, reviewBlocker };
}

export function proofReview(actor: Actor, id: string, query: Query) {
  return snapshot(actor, id, true, (tx, scope, context) => review(tx, actor, scope, context, id, pageNumber(query['page'], 50)));
}

export function decideProof(actor: Actor, id: string, body: unknown) {
  const parsed = decide.safeParse(body);
  if (!parsed.success) throw stale();
  return change(actor, id, true, async (tx, scope, context) => {
    const current = await review(tx, actor, scope, context, id, 1);
    if (current.bridge.createdByUserId === actor.userId) throw deny();
    if (current.revision !== parsed.data.revision) throw stale();
    const { approve } = parsed.data;
    const reason = approve ? current.approvalBlocker : current.reviewBlocker;
    if (reason) throw blocked(reason);
    const decisionId = randomUUID();
    await tx.clientLedgerProofReview.create({ data: { id: decisionId, proofId: id, approve,
      reviewedByUserId: actor.userId, reviewedAt: new Date(), reviewRevision: current.revision } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId, resourceType: 'ClientLedgerProof',
      resourceId: id, resourceVersion: 2, action: approve ? 'LEDGER_PROOF_APPROVED' : 'LEDGER_PROOF_REJECTED',
      payload: { decisionId, revision: current.revision, accountResidualDigest: current.bridge.accountResidualDigest } } });
    return { value: true };
  });
}

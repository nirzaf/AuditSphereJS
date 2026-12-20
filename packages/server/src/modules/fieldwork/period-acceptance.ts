import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, PeriodSourceDecision, ClientLedgerDecision } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { VALIDATE_PERIOD } from './period-ui.js';
import { canEditTrialBalance } from './trial-balance-state.js';

type Tx = Prisma.TransactionClient;
type Scope = { firmId: string; clientId: string; engagementId: string };
const forbidden = () => new UiError(403, 'scope.denied', 'Access denied.');
const stale = () => new UiError(409, 'revision.stale', 'The source, selected pointer or authority changed. Refresh and review again.');
const reviewed = z.object({ reviewed: z.literal(true), revision: z.string().regex(/^[0-9a-f]{64}$/), evidenceReference: z.unknown() });
const evidence = z.string().trim().min(1).max(2000).refine(value => !value.includes('\0'));
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data, (_, v) => typeof v === 'bigint' ? v.toString() : v)).digest('hex');

async function readable(tx: Tx, actor: StaffSessionActor, scope: Scope) {
  if (!actor.staff || actor.firmId !== scope.firmId || !await hasCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope)) throw forbidden();
  await requireStaffSession(tx, actor);
}

const receipt = (r: PeriodSourceDecision | ClientLedgerDecision) => ({
  id: r.id, firmId: r.firmId, clientId: r.clientId, engagementId: r.engagementId, sourceKind: 'batchId' in r ? 'GL' : 'TB',
  trialBalanceDatasetId: 'datasetId' in r ? r.datasetId : null, importBatchId: 'batchId' in r ? r.batchId : null, sourceIdentityHash: r.sourceIdentityHash, decision: 'ACCEPTED',
  evidenceReference: r.evidenceReference, acceptedByUserId: r.acceptedByUserId, createdAt: r.createdAt.toISOString(),
});

// Both accounting streams advance the review generation. Commercial risk approval keeps its own inputs.
export async function accountingGeneration(tx: Tx, scope: Scope) {
  const { firmId, clientId } = scope;
  const client = await tx.client.findFirstOrThrow({ where: { id: clientId, firmId }, select: { inputGeneration: true, status: true } });
  const latest = { where: { firmId, clientId }, orderBy: { generation: 'desc' }, select: { generation: true } } as const;
  const tbGeneration = (await tx.periodSourceDecision.findFirst(latest))?.generation ?? 0n;
  const glGeneration = (await tx.clientLedgerDecision.findFirst(latest))?.generation ?? 0n;
  const approvals = await tx.periodMappingReview.count({ where: { mapping: { firmId, clientId } } });
  const inputGeneration = Number(client.inputGeneration + tbGeneration + glGeneration + BigInt(approvals));
  if (!Number.isSafeInteger(inputGeneration)) throw new UiError(400, 'gate.blocked', 'Input generation exceeds the supported range.');
  return { client, inputGeneration, tbGeneration, glGeneration };
}

export async function selectedLedger(tx: Tx, scope: Scope, periodId: string, inputGeneration: number) {
  const active = await tx.clientLedgerDecision.findFirst({ where: { ...scope, periodId }, orderBy: { generation: 'desc' } });
  return active ? {
    decisionId: active.id, sourceKind: 'GL', trialBalanceDatasetId: null, importBatchId: active.batchId,
    sourceIdentityHash: active.sourceIdentityHash, acceptedByUserId: active.acceptedByUserId,
    acceptedAt: active.createdAt.toISOString(), inputGeneration,
  } : null;
}

async function reviewLedger(tx: Tx, actor: StaffSessionActor, scope: Scope, batchId: string) {
  await readable(tx, actor, scope);
  const batch = await tx.clientLedgerBatch.findFirst({ where: { ...scope, id: batchId, importState: 'SEALED' },
    include: { period: true, decision: true } });
  if (!batch) throw forbidden();
  const { firmId, clientId, engagementId } = scope;
  const { period, decision, importedByUserId, normalizedDatasetDigest: sourceHash, rawFileSha256 } = batch;
  const { client, inputGeneration, glGeneration } = await accountingGeneration(tx, scope);
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: engagementId, clientId, firmId },
    select: { state: true, version: true, holds: { where: { releasedAt: null }, select: { id: true }, orderBy: { id: 'asc' } } } });
  const selected = await selectedLedger(tx, scope, period.id, inputGeneration);
  const authorized = await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope);
  let blocker: string | null = null;
  if (decision) blocker = 'This source already has a retained acceptance decision. It will not be accepted again.';
  else if (!authorized || !canEditTrialBalance(engagement.state) || engagement.holds.length || client.status === 'ARCHIVED')
    blocker = 'Current scoped reviewer authority and an unblocked engagement are required.';
  else if (importedByUserId === actor.userId) blocker = 'A reviewer other than the source importer must accept this revision.';
  else if (![sourceHash, rawFileSha256].every(value => /^[a-f0-9]{64}$/.test(value)))
    blocker = 'The sealed source has no valid immutable identity digest.';
  else if (!['DRAFT', 'ACTIVE'].includes(period.status)) blocker = 'The source reporting period is unavailable or closed.';
  const value = {
    importBatchId: batchId, originKind: 'EXTERNAL', clientId, engagementId, periodId: period.id, periodCode: period.periodCode,
    bookId: batch.bookId, currency: batch.currency, entity: batch.entity, importState: 'SEALED', rowCount: batch.rowCount, rawFileSha256,
    sourceHash, profileVersion: batch.profileVersion, parserVersion: batch.parserVersion, importedByUserId,
    importedAt: batch.importedAt.toISOString(), inputGeneration, receipt: decision ? receipt(decision) : null,
    selected, canAccept: blocker === null, blocker,
  };
  const revision = hash({ firmId, userId: actor.userId, epoch: actor.generation, client, engagement, period, authorized, value });
  return { authorized, generation: glGeneration, value: { ...value, revision } };
}

async function review(tx: Tx, actor: StaffSessionActor, scope: Scope, datasetId: string) {
  const { firmId, clientId, engagementId } = scope;
  await readable(tx, actor, scope);
  const dataset = await tx.periodDataset.findFirst({ where: { ...scope, id: datasetId, importState: 'SEALED' },
    select: { period: true, bookId: true, currency: true, importedAt: true, importedByUserId: true, revision: true, normalizedDatasetDigest: true,
      operation: { select: { result: true, state: true } }, decision: true,
      rows: { select: { entity: true }, take: 1, orderBy: { sourceLine: 'asc' } } } });
  if (!dataset?.rows[0]) throw forbidden();
  const { currency, importedByUserId, period, decision, operation, normalizedDatasetDigest: sourceHash } = dataset;
  const entity = dataset.rows[0].entity;
  const { client, inputGeneration, tbGeneration: generation } = await accountingGeneration(tx, scope);
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: engagementId, clientId, firmId },
    select: { state: true, version: true, holds: { where: { releasedAt: null }, select: { id: true }, orderBy: { id: 'asc' } } } });
  const active = await tx.periodSourceDecision.findFirst({
    where: { ...scope, periodId: period.id, currency, entity, dataset: { bookId: dataset.bookId } }, orderBy: { generation: 'desc' },
  });
  const selected = active ? {
    decisionId: active.id, sourceKind: 'TB', trialBalanceDatasetId: active.datasetId, importBatchId: null,
    sourceIdentityHash: active.sourceIdentityHash, acceptedByUserId: active.acceptedByUserId,
    acceptedAt: active.createdAt.toISOString(), inputGeneration,
  } : null;
  const validated = operation.state === 'COMPLETED' && operation.result && typeof operation.result === 'object' &&
    !Array.isArray(operation.result) && operation.result['datasetId'] === datasetId && operation.result['revision'] === String(dataset.revision)
    ? operation.result : null;
  const validationStatus = validated?.['validationStatus'] === 'Accepted' ? 'Accepted' :
    validated?.['validationStatus'] === 'Rejected' ? 'Rejected' : 'Pending';
  const balanced = validated?.['balanced'] === true;
  const authorized = await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope);
  let blocker: string | null = null;
  if (decision) blocker = 'This source already has a retained acceptance decision. It will not be accepted again.';
  else if (!authorized || !canEditTrialBalance(engagement.state) || engagement.holds.length || client.status === 'ARCHIVED')
    blocker = 'Current scoped reviewer authority and an unblocked engagement are required.';
  else if (importedByUserId === actor.userId) blocker = 'A reviewer other than the source importer must accept this revision.';
  else if (!balanced || validationStatus !== 'Accepted')
    blocker = 'Worker validation must accept a balanced, sealed source before independent source acceptance.';
  else if (!/^[0-9a-f]{64}$/.test(sourceHash)) blocker = 'The sealed source has no valid immutable identity digest.';
  else if (!['DRAFT', 'ACTIVE'].includes(period.status)) blocker = 'The source reporting period is unavailable or closed.';
  const value = {
    datasetId, clientId, engagementId, periodId: period.id, periodCode: period.periodCode, sourceRevision: Number(dataset.revision),
    currency, entity, importState: 'SEALED', validationStatus, balanced, sourceHash, importedByUserId,
    importedAt: dataset.importedAt.toISOString(), inputGeneration, receipt: decision ? receipt(decision) : null,
    selected, canAccept: blocker === null, blocker,
  };
  const revision = hash({ firmId, userId: actor.userId, epoch: actor.generation, client, engagement, period, authorized, value });
  return { authorized, generation, value: { ...value, revision } };
}

/** Existing no-book trial-balance selection, not a planning or period-state transition. */
export async function lifecycleTrialBalanceAccepted(tx: Tx, actor: StaffSessionActor, scope: Scope, startDate: Date, endDate: Date) {
  await readable(tx, actor, scope);
  return acceptedPeriodBalance(tx, scope, startDate, endDate);
}

/** Domain evidence for an already scoped caller. An explicit dataset must still be the current decision. */
export async function acceptedPeriodBalance(tx: Tx, scope: Scope, startDate: Date, endDate: Date,
  reviewed?: { datasetId: string; periodId?: string }) {
  const [period, duplicate] = await tx.clientReportingPeriod.findMany({
    where: { firmId: scope.firmId, clientId: scope.clientId, startDate, endDate, ...(reviewed?.periodId ? { id: reviewed.periodId } : {}) },
    select: { id: true, currency: true, status: true }, take: 2,
  });
  if (!period || duplicate || !['DRAFT', 'ACTIVE'].includes(period.status)) return false;

  const datasets = { ...scope, periodId: period.id };
  const first = await tx.periodDataset.findFirst({
    where: datasets, orderBy: { id: 'asc' },
    select: { rows: { select: { entity: true }, orderBy: { sourceLine: 'asc' }, take: 1 } },
  });
  const entity = first?.rows[0]?.entity;
  if (!entity?.trim()) return false;
  // Confirm one context across all datasets for the exact period, not merely the
  // accepted ones. Do not select an arbitrary context or materialize account rows.
  if (await tx.periodDataset.findFirst({
    where: { ...datasets, OR: [
      { bookId: { not: null } }, { currency: { not: period.currency } },
      { rows: { none: {} } }, { rows: { some: { OR: [{ entity: { not: entity } }, { currency: { not: period.currency } }] } } },
    ] }, select: { id: true },
  })) return false;

  const selected = await tx.periodSourceDecision.findFirst({
    where: { ...datasets, currency: period.currency, entity, dataset: { bookId: null } },
    orderBy: { generation: 'desc' },
    select: { datasetId: true, sourceIdentityHash: true, acceptedByUserId: true,
      dataset: { select: { firmId: true, clientId: true, engagementId: true, periodId: true, importState: true, currency: true,
        revision: true, rowCount: true, importedByUserId: true, normalizedDatasetDigest: true,
        operation: { select: { type: true, state: true, result: true } } } } },
  });
  if (!selected || (reviewed && selected.datasetId !== reviewed.datasetId)) return false;
  const d = selected.dataset;
  if (d.firmId !== scope.firmId || d.clientId !== scope.clientId || d.engagementId !== scope.engagementId || d.periodId !== period.id ||
      d.currency !== period.currency || d.importState !== 'SEALED' || d.rowCount < 1 || d.revision < 1n ||
      d.importedByUserId === selected.acceptedByUserId || !/^[0-9a-f]{64}$/.test(d.normalizedDatasetDigest) ||
      d.normalizedDatasetDigest !== selected.sourceIdentityHash || d.operation.type !== VALIDATE_PERIOD || d.operation.state !== 'COMPLETED')
    return false;

  const r = d.operation.result;
  if (!r || typeof r !== 'object' || Array.isArray(r) || r['datasetId'] !== selected.datasetId ||
      r['revision'] !== d.revision.toString() || r['controlTotal'] !== '0.000000' ||
      r['balanced'] !== true || r['validationStatus'] !== 'Accepted' || !Array.isArray(r['issues']) || r['issues'].length !== 0)
    return false;
  // Match the existing exact ValidateTrialBalance.v1 worker evidence envelope.
  return r['digest'] === hash({ datasetId: r['datasetId'], revision: r['revision'], controlTotal: r['controlTotal'],
    balanced: r['balanced'], validationStatus: r['validationStatus'], issues: r['issues'] });
}

type Kind = 'TB' | 'GL';
async function locate(tx: Tx, actor: StaffSessionActor, id: string, kind: Kind) {
  const query = { where: { id, firmId: actor.firmId, importState: 'SEALED' },
    select: { firmId: true, clientId: true, engagementId: true } } as const;
  const scope = kind === 'TB' ? await tx.periodDataset.findFirst(query) : await tx.clientLedgerBatch.findFirst(query);
  if (!scope) throw forbidden();
  return scope;
}

export async function readAcceptance(actor: StaffSessionActor, sourceId: string, kind: Kind = 'TB') {
  const scope = await locate(db, actor, sourceId, kind);
  const inspect = kind === 'TB' ? review : reviewLedger;
  const first = await inspect(db, actor, scope, sourceId);
  const second = await inspect(db, actor, scope, sourceId);
  if (first.value.revision !== second.value.revision) throw stale();
  return second.value;
}

export async function acceptPeriodSource(actor: StaffSessionActor, sourceId: string, body: unknown, kind: Kind = 'TB') {
  const parsed = reviewed.safeParse(body);
  if (!parsed.success) throw stale();
  const ref = evidence.safeParse(parsed.data.evidenceReference);
  if (!ref.success) throw new UiError(400, 'import.rejected', 'A source acceptance needs an engagement scope and an evidence reference.');
  const scope = await locate(db, actor, sourceId, kind);
  const { userId, firmId } = actor;
  const { clientId, engagementId } = scope;
  await readable(db, actor, scope);
  if (!await hasCapability(db, userId, 'FIELDWORK_FINALIZE', scope)) throw forbidden();
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "StaffSession" WHERE id = ${actor.sessionId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "userId" = ${userId}::uuid AND "engagementId" = ${engagementId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "userId" = ${userId}::uuid AND "firmId" = ${firmId}::uuid AND "revokedAt" IS NULL
      AND capability IN ('ENGAGEMENT_READ','FIELDWORK_FINALIZE') FOR SHARE`;

    const inspect = kind === 'TB' ? review : reviewLedger;
    const { value, generation, authorized } = await inspect(tx, actor, scope, sourceId);
    if (!authorized || value.importedByUserId === userId) throw forbidden();
    if (value.receipt) throw new UiError(400, 'idempotency.conflict', kind === 'TB' ? 'This trial-balance revision was already accepted.' : 'This GL batch was already accepted.');
    if (value.revision !== parsed.data.revision) throw stale();
    if (!value.canAccept) throw new UiError(400, 'gate.blocked', value.blocker ?? undefined);
    if (value.inputGeneration === Number.MAX_SAFE_INTEGER) throw new UiError(400, 'gate.blocked');
    const id = randomUUID();
    const data = { ...scope, id, periodId: value.periodId, sourceIdentityHash: value.sourceHash,
      reviewRevision: value.revision, evidenceReference: ref.data, acceptedByUserId: userId, createdAt: new Date(),
      generation: generation + 1n };
    if (kind === 'TB') {
      await tx.periodSourceDecision.create({ data: { ...data, datasetId: sourceId, currency: value.currency, entity: value.entity } });
    } else {
      await tx.clientLedgerDecision.create({ data: { ...data, batchId: sourceId } });
    }
    await tx.auditEvent.create({ data: { engagementId, actorId: userId,
      action: kind === 'TB' ? 'PERIOD_SOURCE_ACCEPTED' : 'CLIENT_LEDGER_ACCEPTED',
      resourceType: kind === 'TB' ? 'PeriodSourceDecision' : 'ClientLedgerDecision', resourceId: id, resourceVersion: 1,
      payload: { ...(kind === 'TB' ? { datasetId: sourceId } : { batchId: sourceId }),
        periodId: value.periodId, sourceHash: value.sourceHash, previousDecisionId: value.selected?.decisionId ?? null,
        reviewRevision: value.revision, evidenceHash: hash(ref.data) } } });
    await readable(tx, actor, scope);
    if (!await hasCapability(tx, userId, 'FIELDWORK_FINALIZE', scope)) throw forbidden();
    return { value: id };
  }, { timeout: 15000 });
}

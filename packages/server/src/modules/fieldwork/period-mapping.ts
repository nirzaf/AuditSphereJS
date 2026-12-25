import { mappingReport } from './mapping-workbench.js';
import { canEditTrialBalance } from './trial-balance-state.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { readableUiScope } from '../../platform/ui-scope.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { accountingGeneration } from './period-acceptance.js';
import { lockPeriodWork, requireIntakeScope } from './period-ui.js';
import { allocationError, editorPage, mappingDigest, mappingPurpose, planMapping, readIntent, reviewedMapping, type Allocation } from './mapping-plan.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const stale = () => new UiError(409, 'revision.stale', 'Reload the current mapping inputs.');
const ordinal = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;

async function locate(tx: Tx, actor: StaffSessionActor, id: string) {
  await requireStaffSession(tx, actor);
  const dataset = await tx.periodDataset.findFirst({
    where: { id, firmId: actor.firmId }, select: { engagementId: true, clientId: true, importState: true },
  });
  if (!dataset) throw denied();
  const scope = await requireIntakeScope(tx, actor, dataset.engagementId, false);
  if (scope.clientId !== dataset.clientId || !await hasCapability(tx, actor.userId, 'FIELDWORK_WRITE', scope)
    && !await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope)) throw denied();
  if (dataset.importState !== 'SEALED') throw blocked('Finish sealing the source before requesting mapping proposals.');
  return scope;
}

async function mappingAccess(tx: Tx, actor: StaffSessionActor, clientId?: string) {
  const permitted = new Set<string>();
  for (const capability of ['FIELDWORK_WRITE', 'FIELDWORK_FINALIZE'] as const) {
    const scope = await readableUiScope(actor, capability, new Date(), clientId, tx);
    for (const engagement of scope?.engagements ?? []) permitted.add(engagement.id);
  }
  const readable = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), clientId, tx);
  return new Map(readable?.engagements.filter(e => permitted.has(e.id)).map(e => [e.id, e]));
}

/** Whether the list of mappings opens for this person. */
export const mappingReader = async (actor: StaffSessionActor) => (await mappingAccess(db, actor)).size > 0;

export async function mappingRecords(actor: StaffSessionActor) {
  await requireStaffSession(db, actor);
  const access = await mappingAccess(db, actor);
  if (!access.size) throw denied();
  const rows = await db.periodMapping.findMany({
    where: { firmId: actor.firmId, engagementId: { in: [...access.keys()] } },
    select: { id: true, clientId: true, engagementId: true, generation: true, version: true,
      review: { select: { mappingId: true } }, decision: { select: { dataset: { select: { period: true } } } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 1000,
  });
  const current = await mappingAccess(db, actor);
  if (!current.size) throw denied();
  return rows.map(m => {
    const engagement = current.get(m.engagementId);
    if (engagement?.clientId !== m.clientId) throw denied();
    const period = m.decision.dataset.period;
    return { id: m.id, clientName: engagement.clientName, engagementName: engagement.name,
      periodStart: period.startDate.toISOString().slice(0, 10), periodEnd: period.endDate.toISOString().slice(0, 10),
      version: m.version, generation: Number(m.generation) + (m.review ? 1 : 0), hasChart: true, status: m.review ? 'APPROVED' : 'DRAFT' };
  });
}

async function proposals(tx: Tx, actor: StaffSessionActor, datasetId: string) {
  const { firmId, clientId } = await locate(tx, actor, datasetId);
  const allowed = [...(await mappingAccess(tx, actor, clientId)).keys()];
  const prior = await tx.periodMapping.findFirst({
    where: { firmId, clientId, engagementId: { in: allowed }, decision: { datasetId: { not: datasetId } }, review: { isNot: null } },
    orderBy: [{ review: { reviewedAt: 'desc' } }, { version: 'desc' }, { id: 'asc' }],
    select: { id: true, version: true, engagementId: true, decision: { select: { datasetId: true } },
      allocations: { take: 5001, orderBy: [{ sourceAccountCode: 'asc' }, { destinationCode: 'asc' }] } },
  });
  const names = async (id: string) => {
    const rows = await tx.periodDatasetRow.groupBy({ by: ['accountCode'], where: { datasetId: id },
      _min: { accountName: true }, orderBy: { accountCode: 'asc' }, take: 20001 });
    if (rows.length > 20000) throw new UiError(400, 'window.exceeded');
    return new Map(rows.map(r => [r.accountCode, r._min.accountName ?? '']));
  };
  const current = await names(datasetId);
  const previous = prior ? await names(prior.decision.datasetId) : new Map<string, string>();
  const groups = new Map<string, Allocation[]>();
  if (prior) {
    if (prior.allocations.length > 5000) throw new UiError(400, 'window.exceeded');
    for (const { sourceAccountCode, destinationCode, statementSection, fraction, auditArea, residualPolicy } of prior.allocations) {
      const lines = groups.get(sourceAccountCode) ?? [];
      lines.push({ sourceAccountCode, destinationCode, statementSection, fraction: fraction.toFixed(6), auditArea,
        residualPolicy, rationale: 'Reused from approved mapping v' + prior.version });
      groups.set(sourceAccountCode, lines);
    }
    const priorScope = await locate(tx, actor, prior.decision.datasetId);
    if (priorScope.clientId !== clientId || priorScope.engagementId !== prior.engagementId) throw denied();
  }
  await locate(tx, actor, datasetId);
  return { datasetId, sourceMappingVersionId: prior?.id ?? null, sourceMappingVersion: prior?.version ?? null,
    proposals: [...current].sort(([a], [b]) => ordinal(a, b)).map(([accountCode, accountName]) => {
      const priorAccountName = previous.get(accountCode) ?? null;
      const allocations = (groups.get(accountCode) ?? []).sort((a, b) => ordinal(a.destinationCode, b.destinationCode));
      const status = !allocations.length ? 'NEW_ACCOUNT' :
        priorAccountName?.trim().toUpperCase() === accountName.trim().toUpperCase() ? 'REUSED' : 'NAME_CHANGED';
      return { accountCode, accountName, priorAccountName, allocations, status };
    }) };
}

export const mappingMemory = (actor: StaffSessionActor, datasetId: string) => proposals(db, actor, datasetId);

const input = z.object({
  taxonomyVersion: z.string().trim().min(1).max(100), chartId: z.uuid().optional(),
  allocations: z.array(z.object({ accountCode: z.string().min(1).max(100),
    destination: z.string().trim().min(1).max(100).toUpperCase(), section: z.string().trim().min(1).max(100).toUpperCase() })).max(5000),
});

export async function createPeriodMapping(actor: StaffSessionActor, datasetId: string, body: unknown) {
  const parsed = input.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid');
  const { taxonomyVersion, chartId, allocations: overrides } = parsed.data;
  const scope = await locate(db, actor, datasetId);
  const { firmId, clientId, engagementId } = scope;
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, scope);
    await requireIntakeScope(tx, actor, engagementId, true);
    const dataset = await tx.periodDataset.findFirstOrThrow({ where: { ...scope, id: datasetId },
      select: { period: true, book: true, decision: true, bookId: true, currency: true, normalizedDatasetDigest: true } });
    const { period, book, decision } = dataset;
    if (!decision || decision.sourceIdentityHash !== dataset.normalizedDatasetDigest ||
        !['ACTIVE', 'DRAFT'].includes(period.status) || book && !['ACTIVE', 'DRAFT'].includes(book.status))
      throw blocked('Select an independently accepted trial balance in an open reporting period and book.');
    const selected = await tx.periodSourceDecision.findFirst({ where: { ...scope, periodId: period.id, currency: dataset.currency,
      entity: decision.entity, dataset: { bookId: dataset.bookId } }, orderBy: { generation: 'desc' } });
    if (selected?.id !== decision.id) throw stale();
    const charts = await tx.clientLedgerChart.findMany({ where: { firmId, clientId, status: 'APPROVED',
      ...(chartId && { id: chartId }), effectiveFrom: { lte: period.startDate },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: period.endDate } }] }, take: 2 });
    const chart = charts[0];
    if (!chart || charts.length !== 1) throw blocked('Select one approved chart effective throughout the period.');
    const versions = await tx.taxonomyVersion.findMany({ where: { firmId, name: taxonomyVersion, status: 'APPROVED' },
      select: { id: true }, take: 2 });
    const taxonomy = versions[0];
    if (!taxonomy || versions.length !== 1) throw blocked('Select one approved taxonomy version.');
    const lines = await tx.taxonomyLine.findMany({ where: { taxonomyVersionId: taxonomy.id }, take: 5001 });
    const rows = await tx.periodDatasetRow.findMany({ where: { datasetId }, take: 20001,
      select: { accountCode: true, accountName: true, currency: true, amount: true } });
    const accounts = rows.map(r => ({ ...r, amount: Decimal6.fromInput(r.amount.toFixed(6)).toFixed() }));
    const destinations = lines.map(l => ({ code: l.code, name: l.label, statementSection: l.statementSection }));
    const memory = await proposals(tx, actor, datasetId);
    const replacements = new Map(overrides.map(o => [o.accountCode, o]));
    if (replacements.size !== overrides.length) throw new UiError(400, 'mapping.invalid');
    const allocations = memory.proposals.flatMap(p => {
      const entry = replacements.get(p.accountCode);
      if (!entry) {
        if (!p.allocations.length) throw new UiError(400, 'mapping.incomplete', 'Map every new account before creating the draft.');
        return p.allocations;
      }
      replacements.delete(p.accountCode);
      return [{ sourceAccountCode: p.accountCode, destinationCode: entry.destination, statementSection: entry.section,
        fraction: '1.000000', rationale: 'Mapped at intake', auditArea: null, residualPolicy: 'LAST_DESTINATION' }];
    });
    if (replacements.size || !allocations.length) throw new UiError(400, 'mapping.invalid');
    const { inputGeneration } = await accountingGeneration(tx, scope);
    const context = { ...scope, decisionId: decision.id, chartId: chart.id, taxonomyId: taxonomy.id,
      generation: BigInt(inputGeneration), createdByUserId: actor.userId };
    const requestHash = mappingDigest({ ...context, generation: inputGeneration, source: memory.sourceMappingVersionId, allocations });
    const error = allocationError({ ...context, userId: actor.userId, baseMappingId: datasetId, revision: requestHash,
      accounts, destinations, allocations, blocker: null }, allocations);
    if (error) throw new UiError(400, 'mapping.incomplete', error);
    const latest = await tx.periodMapping.findFirst({ where: scope, orderBy: { version: 'desc' } });
    if (latest?.requestHash === requestHash) return { value: latest.id };
    const version = (latest?.version ?? 0) + 1;
    const id = randomUUID();
    await tx.periodMapping.create({ data: { ...context, id, version, requestId: randomUUID(), requestHash,
      reviewRevision: mappingDigest({ requestHash, version }), createdAt: new Date(), allocationCount: allocations.length } });
    await tx.periodMappingAllocation.createMany({ data: allocations.map(a => ({ ...a, mappingId: id })) });
    await tx.auditEvent.create({ data: { engagementId, actorId: actor.userId, action: 'PERIOD_MAPPING_CREATED',
      resourceType: 'PeriodMapping', resourceId: id, resourceVersion: version, payload: { datasetId, requestHash,
        decisionId: decision.id, sourceMappingVersionId: memory.sourceMappingVersionId, chartId: chart.id, taxonomyId: taxonomy.id } } });
    await requireIntakeScope(tx, actor, engagementId, true);
    return { value: id };
  }, { timeout: 15000 });
}

async function approvalView(tx: Tx, actor: StaffSessionActor, mappingId: string) {
  const m = await tx.periodMapping.findFirst({
    where: { id: mappingId, firmId: actor.firmId },
    include: { decision: { include: { dataset: { select: { period: true, book: true, rowCount: true, normalizedDatasetDigest: true } } } },
      chart: true, taxonomy: true, review: true },
  });
  if (!m) throw denied();
  const { decision, chart, taxonomy, review, clientId, engagementId } = m;
  const { period, book, rowCount, normalizedDatasetDigest } = decision.dataset;
  const scope = await locate(tx, actor, decision.datasetId);
  const { inputGeneration, client } = await accountingGeneration(tx, scope);
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: engagementId, clientId, firmId: actor.firmId },
    select: { state: true, version: true, holds: { where: { releasedAt: null }, select: { id: true }, orderBy: { id: 'asc' } } } });
  const authorized = await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope);
  const latest = await tx.periodSourceDecision.findFirst({ where: { ...scope, periodId: period.id,
    currency: decision.currency, entity: decision.entity, dataset: { bookId: book?.id ?? null } }, orderBy: { generation: 'desc' } });
  let blocker: string | null = null;
  if (review) blocker = 'This version already has its retained approval.';
  else if (m.generation !== BigInt(inputGeneration) || latest?.id !== decision.id || decision.sourceIdentityHash !== normalizedDatasetDigest)
    blocker = 'Source inputs changed after this mapping was prepared. Create and review a new mapping version.';
  else if (actor.userId === m.createdByUserId) blocker = 'The mapping preparer cannot approve the same version.';
  else if (!authorized) blocker = 'Current reviewer authority is required.';
  else if (!canEditTrialBalance(engagement.state) || engagement.holds.length || client.status === 'ARCHIVED')
    blocker = 'The engagement is not open for mapping approval.';
  else if (!['DRAFT', 'ACTIVE'].includes(period.status) || book && !['DRAFT', 'ACTIVE'].includes(book.status))
    blocker = 'The reporting period or book is closed.';
  else if (taxonomy.status !== 'APPROVED' || chart.status !== 'APPROVED' || chart.effectiveFrom > period.startDate ||
    chart.effectiveTo && chart.effectiveTo < period.endDate) blocker = 'The chart or taxonomy is no longer applicable.';
  const value = { mappingId, clientId, engagementId, datasetId: decision.datasetId, version: m.version,
    status: review ? 'APPROVED' : 'DRAFT', mappingGeneration: Number(m.generation) + (review ? 1 : 0), inputGeneration,
    taxonomyVersion: taxonomy.name, chartVersionId: chart.id, periodStart: period.startDate.toISOString().slice(0, 10),
    periodEnd: period.endDate.toISOString().slice(0, 10), sourceAccountCount: rowCount, allocationCount: m.allocationCount,
    preparerId: m.createdByUserId, reviewerId: review?.reviewedByUserId ?? null, reviewedAt: review?.reviewedAt.toISOString() ?? null,
    canApprove: blocker === null, blocker };
  const revision = mappingDigest({ value, firmId: actor.firmId, userId: actor.userId, epoch: actor.generation,
    engagement, source: decision.sourceIdentityHash, mapping: m.reviewRevision, chart: chart.publicationDigest,
    taxonomyId: taxonomy.id, periodRevision: String(period.revision), bookId: book?.id ?? null });
  return { scope, value: { ...value, revision } };
}

export async function readMappingApproval(actor: StaffSessionActor, id: string) {
  const first = await approvalView(db, actor, id);
  const final = await approvalView(db, actor, id);
  if (first.value.revision !== final.value.revision) throw stale();
  return final.value;
}

export async function approveMappingVersion(actor: StaffSessionActor, id: string, body: unknown) {
  const parsed = z.object({ version: z.number().int().positive() }).safeParse(body);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid');
  await approveMapping(actor, id, body, parsed.data.version);
  return { value: true };
}

export async function approveMapping(actor: StaffSessionActor, id: string, body: unknown, version?: number) {
  const assent = z.object({ reviewed: z.literal(true), revision: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(body);
  if (!assent.success) throw stale();
  const { scope } = await approvalView(db, actor, id);
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, scope);
    const { value } = await approvalView(tx, actor, id);
    if (actor.userId === value.preparerId || !await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope)) throw denied();
    if (value.revision !== assent.data.revision || version !== undefined && value.version !== version) throw stale();
    if (value.blocker) throw blocked(value.blocker);
    await tx.periodMappingReview.create({ data: { mappingId: id, reviewedByUserId: actor.userId,
      reviewRevision: value.revision, reviewedAt: new Date() } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
      action: 'PERIOD_MAPPING_APPROVED', resourceType: 'PeriodMapping', resourceId: id, resourceVersion: value.version,
      payload: { reviewRevision: value.revision, datasetId: value.datasetId, inputGeneration: value.inputGeneration } } });
    const result = await approvalView(tx, actor, id);
    if (!await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope)) throw denied();
    return { value: result.value };
  }, { timeout: 15000 });
}

async function mappingScope(tx: Tx, actor: StaffSessionActor, id: string) {
  const record = await tx.periodMapping.findFirst({ where: { id, firmId: actor.firmId },
    select: { decision: { select: { datasetId: true } } } });
  if (!record) throw denied();
  return locate(tx, actor, record.decision.datasetId);
}

// The version and generation are monotonic. Re-read the context after assembling the bounded
// source so a concurrent source selection or draft cannot leave a stale editor marked editable.
async function draftBase(tx: Tx, actor: StaffSessionActor, id: string) {
  const scope = await mappingScope(tx, actor, id);
  const { firmId, clientId, engagementId } = scope;
  const m = await tx.periodMapping.findFirstOrThrow({ where: { ...scope, id },
    include: { chart: true, taxonomy: true, review: true, decision: { include: { dataset: { select: {
      book: true, period: true, normalizedDatasetDigest: true, currency: true,
    } } } }, allocations: { take: 5001, orderBy: [{ sourceAccountCode: 'asc' }, { destinationCode: 'asc' }] } } });
  const { chart, taxonomy, decision } = m;
  const { datasetId, dataset, entity } = decision;
  const { book, period } = dataset;
  const context = async () => {
    const { client, inputGeneration } = await accountingGeneration(tx, scope);
    const latest = await tx.periodMapping.findFirstOrThrow({ where: scope, orderBy: { version: 'desc' }, select: { version: true } });
    const active = await tx.periodSourceDecision.findFirst({ where: { ...scope, periodId: period.id, currency: dataset.currency,
      entity, dataset: { bookId: book?.id ?? null } }, orderBy: { generation: 'desc' }, select: { id: true } });
    const engagement = await tx.engagement.findFirstOrThrow({ where: { firmId, clientId, id: engagementId },
      select: { state: true, version: true, holds: { where: { releasedAt: null }, select: { id: true }, orderBy: { id: 'asc' } } } });
    const write = await hasCapability(tx, actor.userId, 'FIELDWORK_WRITE', scope);
    let blocker: string | null = null;
    if (!write || !canEditTrialBalance(engagement.state) || client.status === 'ARCHIVED' || engagement.holds.length)
      blocker = 'Current preparer authority and an open engagement are required.';
    else if (active?.id !== decision.id || dataset.normalizedDatasetDigest !== decision.sourceIdentityHash)
      blocker = 'The mapping no longer refers to the selected trial balance.';
    else if (!['DRAFT', 'ACTIVE'].includes(period.status) || book && !['DRAFT', 'ACTIVE'].includes(book.status))
      blocker = 'The reporting period or book is closed.';
    else if (chart.status !== 'APPROVED' || taxonomy.status !== 'APPROVED' || chart.effectiveFrom > period.startDate ||
      chart.effectiveTo && chart.effectiveTo < period.endDate) blocker = 'The chart or taxonomy is no longer applicable.';
    const revision = mappingDigest({ ...scope, userId: actor.userId, epoch: actor.generation, id, inputGeneration,
      base: m.reviewRevision, selection: active?.id, latest, engagement, blocker, taxonomy: taxonomy.id,
      chart: chart.publicationDigest, period: String(period.revision), book: book?.id ?? null });
    return { revision, inputGeneration, latest: latest.version, blocker };
  };
  const initial = await context();
  const rows = await tx.periodDatasetRow.findMany({ where: { datasetId }, orderBy: { accountCode: 'asc' }, take: 20001,
    select: { accountCode: true, accountName: true, amount: true, currency: true } });
  const lines = await tx.taxonomyLine.findMany({ where: { taxonomyVersionId: taxonomy.id }, orderBy: { code: 'asc' }, take: 5001 });
  const current = await context();
  if (initial.revision !== current.revision) throw stale();
  await locate(tx, actor, datasetId);
  const accounts = rows.map(row => ({ ...row, amount: row.amount.toFixed(6) }));
  const allocations = m.allocations.map(({ sourceAccountCode, destinationCode, statementSection, fraction, rationale, auditArea, residualPolicy }) =>
    ({ sourceAccountCode, destinationCode, statementSection, fraction: fraction.toFixed(6), rationale, auditArea, residualPolicy }));
  const destinations = lines.map(l => ({ code: l.code, name: l.label, statementSection: l.statementSection }));
  const base = { ...scope, userId: actor.userId, baseMappingId: id, ...current, accounts, allocations, destinations };
  const details = { clientId, engagementId, datasetId, baseMappingId: id, baseVersion: m.version,
    inputGeneration: current.inputGeneration, taxonomyVersion: taxonomy.name, chartVersionId: chart.id,
    periodStart: period.startDate.toISOString().slice(0, 10), periodEnd: period.endDate.toISOString().slice(0, 10) };
  return { base, details, decisionId: m.decisionId, taxonomyId: m.taxonomyId, chart,
    generation: Number(m.generation) + (m.review ? 1 : 0), status: m.review ? 'APPROVED' : 'DRAFT' };
}

export async function mappingWorkbench(actor: StaffSessionActor, id: string) {
  const { base, details, chart, generation, status } = await draftBase(db, actor, id);
  const { clientId, engagementId, datasetId, periodStart, periodEnd, baseVersion, taxonomyVersion } = details;
  const prior = await db.periodMapping.findFirst({
    where: { firmId: actor.firmId, clientId, engagementId, version: { lt: baseVersion } },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, review: { select: { mappingId: true } },
      allocations: { take: 5001, orderBy: [{ sourceAccountCode: 'asc' }, { destinationCode: 'asc' }] } },
  });
  if (base.accounts.length > 20000 || base.allocations.length > 5000 || base.destinations.length > 5000 ||
    prior && prior.allocations.length > 5000) throw blocked('The mapping exceeds the interactive workbench limit.');
  const allocations = base.allocations.map(({ sourceAccountCode, destinationCode, statementSection, fraction, rationale }) =>
    ({ sourceAccountCode, destinationCode, statementSection, fraction, rationale }));
  const previous = prior?.allocations.map(l => ({ ...l, fraction: l.fraction.toFixed(6) })) ?? null;
  const report = mappingReport(base.accounts, base.destinations, allocations, previous);
  await mappingScope(db, actor, id);
  return { id, status, datasetId, chartLabel: `v${chart.version} · ${chart.sourceScope} · ${chart.status}`,
    taxonomyVersion, taxonomyScope: 'BASE · base none', periodStart, periodEnd, version: baseVersion, generation,
    priorMappingId: prior?.id ?? null, priorVersion: prior?.version ?? null, priorStatus: prior ? prior.review ? 'APPROVED' : 'DRAFT' : null,
    priorAllocationCount: previous?.length ?? 0, ...report, allocations };
}

export async function mappingEditor(actor: StaffSessionActor, id: string, query: Record<string, unknown>) {
  const parsed = z.object({ page: z.string().regex(/^\d{1,4}$/).default('1'), search: z.string().max(80).default('') }).safeParse(query);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid');
  const { base, details } = await draftBase(db, actor, id);
  return { ...details, ...editorPage(base, Number(parsed.data.page), parsed.data.search) };
}

export async function previewMapping(actor: StaffSessionActor, id: string, body: unknown) {
  const { base } = await draftBase(db, actor, id);
  return { value: planMapping(base, body).preview };
}

async function retainedDraft(tx: Tx, actor: StaffSessionActor, id: string, requestId: string) {
  const stored = await tx.periodMapping.findFirst({
    where: { firmId: actor.firmId, createdByUserId: actor.userId, requestId },
    select: { id: true, baseMappingId: true, version: true, requestHash: true, reviewRevision: true, createdAt: true,
      review: { select: { mappingId: true } } },
  });
  if (!stored) return null;
  if (stored.baseMappingId !== id) throw new UiError(409, 'idempotency.conflict');
  return { revision: stored.reviewRevision, receipt: { baseMappingId: id, requestId, mappingId: stored.id,
    version: stored.version, status: stored.review ? 'APPROVED' : 'DRAFT', requestHash: stored.requestHash,
    createdBy: actor.userId, createdAt: stored.createdAt.toISOString() } };
}

export async function mappingReceipt(actor: StaffSessionActor, id: string, requestId: string) {
  await mappingScope(db, actor, id);
  const stored = await retainedDraft(db, actor, id, requestId);
  await mappingScope(db, actor, id);
  return stored?.receipt ?? null;
}

export async function submitMapping(actor: StaffSessionActor, id: string, body: unknown) {
  const scope = await mappingScope(db, actor, id);
  const parsed = z.object({ reviewed: z.literal(true), revision: z.string().regex(/^[0-9a-f]{64}$/), intent: z.unknown() }).safeParse(body);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid');
  const intent = readIntent(parsed.data.intent);
  const { requestId } = intent;
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, scope);
    await requireIntakeScope(tx, actor, scope.engagementId, true);
    await mappingScope(tx, actor, id);
    // A request ID is unique per firm and author, including across different client locks.
    const key = `mapping:${actor.firmId}:${actor.userId}:${requestId.toLowerCase()}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS locked`;
    const existing = await retainedDraft(tx, actor, id, requestId);
    if (existing) {
      const hash = mappingPurpose({ firmId: actor.firmId, userId: actor.userId, baseMappingId: id }, intent);
      if (existing.revision !== parsed.data.revision || existing.receipt.requestHash !== hash)
        throw new UiError(409, 'idempotency.conflict');
      return { value: existing.receipt };
    }
    const { base, details, decisionId, taxonomyId } = await draftBase(tx, actor, id);
    const { allocations, preview } = reviewedMapping(base, parsed.data);
    const mappingId = randomUUID();
    const version = base.latest + 1;
    await tx.periodMapping.create({ data: { ...scope, id: mappingId, version, decisionId, taxonomyId, chartId: details.chartVersionId,
      baseMappingId: id, generation: BigInt(base.inputGeneration), requestId, requestHash: preview.requestHash,
      reviewRevision: preview.revision, createdByUserId: actor.userId, createdAt: new Date(), allocationCount: allocations.length } });
    await tx.periodMappingAllocation.createMany({ data: allocations.map(a => ({ ...a, mappingId })) });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId, action: 'PERIOD_MAPPING_CREATED',
      resourceType: 'PeriodMapping', resourceId: mappingId, resourceVersion: version, payload: { baseMappingId: id,
        requestHash: preview.requestHash, reviewRevision: preview.revision, changedAccountCount: preview.changedAccountCount } } });
    await requireIntakeScope(tx, actor, scope.engagementId, true);
    const stored = await retainedDraft(tx, actor, id, requestId);
    if (!stored) throw stale();
    return { value: stored.receipt };
  }, { timeout: 15000 });
}

/** The statement lines that the client's latest approved mapping uses, in the order of the firm's list. */
export async function mappedStatementLines(tx: Prisma.TransactionClient, scope: { firmId: string; clientId: string }) {
  const mapping = await tx.periodMapping.findFirst({ where: { firmId: scope.firmId, clientId: scope.clientId, review: { isNot: null } },
    orderBy: [{ review: { reviewedAt: 'desc' } }, { version: 'desc' }, { id: 'desc' }], select: { id: true, taxonomyId: true } });
  if (!mapping) return [];
  const used = await tx.periodMappingAllocation.findMany({ where: { mappingId: mapping.id }, distinct: ['destinationCode'], select: { destinationCode: true } });
  const lines = await tx.taxonomyLine.findMany({ where: { taxonomyVersionId: mapping.taxonomyId, code: { in: used.map(row => row.destinationCode) } }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] });
  return lines.map(line => ({ code: line.code, label: line.label, section: line.statementSection }));
}

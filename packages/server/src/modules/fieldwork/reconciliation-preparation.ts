import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { accountingGeneration } from './period-acceptance.js';
import { blocked, conflict, denied, digest } from './period-journal.js';
import type { IntakeScope } from './period-ui.js';
import { authorizeEvidence } from './specialist-inspection.js';
import { canEditTrialBalance } from './trial-balance-state.js';

const independentControl = 'A distinct independently evidenced control population is missing; a selected TB or GL source cannot reconcile itself.';
const uuid = z.uuid().toLowerCase().refine(id => id !== '00000000-0000-0000-0000-000000000000');
const hash = z.string().regex(/^[a-f0-9]{64}$/i);
const sourceKind = z.enum(['TRIAL_BALANCE', 'GENERAL_LEDGER']);
const text = (limit: number) => z.string().max(limit).trim().min(1);
const command = z.strictObject({
  requestId: uuid, reviewBasis: hash, reviewed: z.boolean().default(false), reason: text(4000), evidenceReference: text(2000),
  fields: z.strictObject({ sourceId: uuid, sourceKind, periodId: uuid, bookId: uuid.nullable(), area: text(80),
    asOfDate: z.iso.date().refine(v => v !== '0001-01-01' && !v.startsWith('0000')),
    accountCodes: z.array(text(100)).min(1).max(100).refine(codes => new Set(codes).size === codes.length),
    agingBasis: z.string().max(30).default(''), agingBucketRuleVersion: z.string().max(60).default('') }),
});
const accepted = { importState: 'SEALED', operation: { state: 'COMPLETED', type: 'ValidateTrialBalance.v1',
  result: { path: ['validationStatus'], equals: 'Accepted' } } };
const sourceFields = { id: true, periodId: true, bookId: true, currency: true, normalizedDatasetDigest: true } as const;
function sourceHash(normalized: string, fallback = '') {
  return (hash.safeParse(normalized).success ? normalized : hash.safeParse(fallback).success ? fallback : '').toLowerCase();
}
function revision(value: bigint) {
  if (value < 0n || !Number.isSafeInteger(Number(value))) throw blocked('The retained revision cannot be displayed exactly.');
  return Number(value);
}

async function read<T>(actor: Actor, engagementId: string,
  project: (tx: Prisma.TransactionClient, scope: IntakeScope) => Promise<T>) {
  const scope = await authorizeEvidence(actor, engagementId);
  const result = await db.$transaction(tx => project(tx, scope), { isolationLevel: 'RepeatableRead', timeout: 15000 });
  await authorizeEvidence(actor, engagementId, scope.clientId);
  return result;
}

async function workspace(tx: Prisma.TransactionClient, scope: IntakeScope) {
  const { engagementId, firmId, clientId } = scope;
  const e = await tx.engagement.findFirst({ where: { id: engagementId, firmId, clientId },
    select: { name: true, serviceRoute: true, periodEnd: true, state: true, client: { select: { name: true, status: true } },
      holds: { where: { releasedAt: null }, take: 1, select: { id: true } } } });
  if (!e) throw denied();
  return { identity: { engagementId, clientId, clientName: e.client.name,
    engagementName: e.serviceRoute && e.periodEnd ? e.serviceRoute + ' ' + uiDate(e.periodEnd) : e.name },
    state: e.state, archived: e.client.status === 'ARCHIVED', frozen: !!e.holds.length };
}

export function reconciliationContext(actor: Actor, engagementId: string) {
  return read(actor, engagementId, async (tx, scope) => {
    const { identity } = await workspace(tx, scope);
    const periods = await tx.clientReportingPeriod.findMany({ where: { firmId: scope.firmId, clientId: scope.clientId },
      orderBy: [{ endDate: 'desc' }, { id: 'desc' }], take: 100 });
    const map = new Map(periods.map(p => [p.id, p]));
    const tb = await tx.periodDataset.findMany({ where: { ...scope, ...accepted, periodId: { in: [...map.keys()] } },
      select: { ...sourceFields, rawFileSha256Hex: true, importedAt: true },
      orderBy: [{ importedAt: 'desc' }, { id: 'asc' }], take: 100 });
    const counts = tb.length ? await tx.$queryRaw<{ id: string; count: number }[]>`
      SELECT "datasetId" AS id, count(DISTINCT "accountCode")::int AS count FROM "PeriodDatasetRow"
      WHERE "datasetId" IN (${Prisma.join(tb.map(r => Prisma.sql`${r.id}::uuid`))}) GROUP BY "datasetId"` : [];
    const byId = new Map(counts.map(row => [row.id, row.count]));
    const gl = await tx.clientLedgerBatch.findMany({ where: { ...scope, importState: 'SEALED' },
      select: { ...sourceFields, rowCount: true, importedAt: true },
      orderBy: [{ importedAt: 'desc' }, { id: 'asc' }], take: 100 });
    const sources = [
      ...tb.map(({ normalizedDatasetDigest, rawFileSha256Hex, ...row }) => ({ ...row, kind: 'TRIAL_BALANCE',
        rowCount: byId.get(row.id) ?? 0, sourceHash: sourceHash(normalizedDatasetDigest, rawFileSha256Hex) })),
      ...gl.map(({ normalizedDatasetDigest, ...row }) => ({ ...row, kind: 'GENERAL_LEDGER',
        sourceHash: sourceHash(normalizedDatasetDigest) })),
    ].flatMap(row => {
      const p = map.get(row.periodId);
      return p ? [{ ...row, periodCode: p.periodCode, basis: p.basis }] : [];
    }).sort((a, b) => b.importedAt.getTime() - a.importedAt.getTime() || a.id.localeCompare(b.id));
    return { ...identity, sources, periods: periods.map(p => ({ id: p.id, code: p.periodCode,
      startDate: uiDate(p.startDate), endDate: uiDate(p.endDate), currency: p.currency, basis: p.basis,
      status: p.status, revision: revision(p.revision) })) };
  });
}

export function reconciliationState(actor: Actor, engagementId: string, id: unknown, kind: unknown) {
  const parsed = z.object({ id: uuid, kind: sourceKind }).safeParse({ id, kind });
  if (!parsed.success) throw denied();
  const { id: sourceId, kind: sourceKindValue } = parsed.data;
  return read(actor, engagementId, async (tx, scope) => {
    const context = await workspace(tx, scope);
    const source = sourceKindValue === 'TRIAL_BALANCE'
      ? await tx.periodDataset.findFirst({ where: { ...scope, ...accepted, id: sourceId },
        select: { ...sourceFields, rawFileSha256Hex: true, importedAt: true } })
      : await tx.clientLedgerBatch.findFirst({ where: { ...scope, id: sourceId, importState: 'SEALED' },
        select: { ...sourceFields, importedAt: true } });
    if (!source) throw denied();
    const { periodId, bookId, currency } = source;
    const p = await tx.clientReportingPeriod.findFirst({ where: { firmId: scope.firmId, clientId: scope.clientId, id: periodId } });
    const { importedAt } = source;
    const retainedHash = sourceHash(source.normalizedDatasetDigest, 'rawFileSha256Hex' in source && typeof source.rawFileSha256Hex === 'string' ? source.rawFileSha256Hex : '');
    if (!p || p.currency !== currency || !retainedHash) throw blocked('The exact source and reporting context are unavailable.');
    const { inputGeneration } = await accountingGeneration(tx, scope);
    const blockers = [];
    if (!canEditTrialBalance(context.state) || context.archived) blockers.push('The engagement is not active.');
    if (!['DRAFT', 'ACTIVE'].includes(p.status)) blockers.push('The reporting period is closed.');
    if (context.frozen) blockers.push('The engagement file is frozen.');
    if (importedAt.getTime() > Date.now() + 300000) blockers.push('The source import timestamp is invalid.');
    blockers.push(independentControl);
    const reviewBasis = digest({ scope, actor: actor.userId, epoch: actor.generation, context, p, sourceKindValue,
      sourceId, bookId, currency, retainedHash, importedAt, inputGeneration });
    return { ...context.identity, periodId, periodCode: p.periodCode, bookId, currency, basis: p.basis,
      sourceKind: sourceKindValue, sourceId, sourceHash: retainedHash, inputGeneration, reviewBasis, canPrepare: false, blockers };
  });
}

export async function prepareReconciliation(actor: Actor, engagementId: string, body: unknown, save: boolean) {
  const request = command.safeParse(body);
  if (!request.success || (save && !request.data.reviewed))
    throw new UiError(400, 'accounting.reconciliation-rejected', save ? 'Preview and explicitly confirm the exact reconciliation intent.'
      : 'Choose a supported sealed source, explicit accounts, a date, reason and evidence reference.');
  const { sourceId, sourceKind } = request.data.fields;
  await reconciliationState(actor, engagementId, sourceId, sourceKind);
  // The source contract accepts only one population. No independent control is available for either command.
  throw blocked(independentControl);
}

export function reconciliationLookup(actor: Actor, engagementId: string, requestId: string, requestHash: unknown) {
  if (!uuid.safeParse(requestId).success || !hash.safeParse(requestHash).success) throw denied();
  return read(actor, engagementId, async (tx, scope) => {
    const row = await tx.retainedReconciliationPreparation.findUnique({ where: { firmId_actorId_requestId: {
      firmId: scope.firmId, actorId: actor.userId, requestId } }, include: { reconciliation: true } });
    if (!row) return { found: false, receipt: null };
    const r = row.reconciliation;
    if (r.clientId !== scope.clientId || r.engagementId !== engagementId || row.requestHash !== requestHash) throw conflict();
    const { id, actorId, reason, evidenceReference, createdAt, reconciliationId } = row;
    return { found: true, receipt: { id, requestId, requestHash, reconciliationId, actorId, reason, evidenceReference, createdAt,
      result: { reconciliationId, revision: revision(r.revision), supersedesId: r.supersedesReconciliationId, status: r.status,
        sourceTotal: r.sourceTotal.toFixed(6), glTotal: r.glTotal.toFixed(6), residual: r.residual.toFixed(6),
        sourceHash: r.sourceHash, actorId, createdAt: r.createdAt } } };
  });
}

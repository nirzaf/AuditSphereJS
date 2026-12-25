import { comparativeOptions } from '../reporting/public.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { requireIntakeScope } from './period-ui.js';
import { accountingGeneration } from './period-acceptance.js';
import { blocked, denied, digest, stale } from './period-journal.js';

const date = (d: Date) => d.toISOString().slice(0, 10);

/** Who prepares the accounts of an engagement: packages, reconciliations and specialist schedules. */
export async function packageScope(actor: Actor, engagementId: string) {
  if (!actor.staff) throw denied();
  await requireStaffSession(db, actor);
  const scope = await requireIntakeScope(db, actor, engagementId, false);
  if (!await hasCapability(db, actor.userId, 'ADJUSTMENT_MANAGE', scope) &&
    !await hasCapability(db, actor.userId, 'ADJUSTMENT_POST', scope)) throw denied();
  return scope;
}

async function options(actor: Actor, engagementId: string) {
  const scope = await packageScope(actor, engagementId);
  const { firmId, clientId } = scope;
  const mappings = await db.periodMapping.findMany({ where: { ...scope, review: { isNot: null },
    chart: { status: 'APPROVED' }, taxonomy: { status: 'APPROVED' } },
    orderBy: [{ version: 'desc' }, { id: 'asc' }], take: 100,
    select: { id: true, version: true, decision: { select: { datasetId: true } } } });
  // The review screen retains obsolete calculations. A build may only offer current evidence.
  const plans = await db.$queryRaw<{ id: string; baseDatasetId: string; resultHash: string }[]>`
    SELECT p.id, d."datasetId" AS "baseDatasetId", s."resultHash"
    FROM "AdjustmentPlan" p JOIN "AdjustedSnapshot" s ON s."planId" = p.id
    JOIN "PeriodSourceDecision" d ON d.id = p."decisionId"
    JOIN "PeriodDataset" b ON b.id = d."datasetId"
    WHERE p."firmId" = ${firmId}::uuid AND p."clientId" = ${clientId}::uuid AND p."engagementId" = ${engagementId}::uuid
      AND b."importState" = 'SEALED' AND b."normalizedDatasetDigest" = d."sourceIdentityHash"
      AND NOT EXISTS (SELECT FROM "PeriodSourceDecision" newer JOIN "PeriodDataset" n ON n.id = newer."datasetId"
        WHERE newer."engagementId" = d."engagementId" AND newer."periodId" = d."periodId"
          AND newer.entity = d.entity AND newer.currency = d.currency AND n."bookId" IS NOT DISTINCT FROM b."bookId"
          AND newer.generation > d.generation)
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(p.members) m WHERE (m->>'reflectionId')::uuid IS DISTINCT FROM
        (SELECT r.id FROM "JournalReflection" r WHERE r."journalId" = (m->>'journalId')::uuid ORDER BY r.sequence DESC LIMIT 1))
    ORDER BY p.id LIMIT 100`;
  const periods = await db.clientReportingPeriod.findMany({ where: { firmId, clientId },
    orderBy: [{ endDate: 'desc' }, { id: 'asc' }], take: 100,
    select: { id: true, periodCode: true, startDate: true, endDate: true, currency: true, basis: true } });
  return { engagementId, mappings: mappings.map(m => ({ id: m.id, version: m.version, datasetId: m.decision.datasetId })),
    plans, periods: periods.map(p => ({ ...p, startDate: date(p.startDate), endDate: date(p.endDate) })), comparatives: await comparativeOptions(db, actor.userId, scope) };
}

export async function packageInputs(actor: Actor, engagementId: string) {
  const before = await options(actor, engagementId);
  const after = await options(actor, engagementId);
  if (digest(before) !== digest(after)) throw stale();
  await packageScope(actor, engagementId);
  return after;
}

async function selectedSource(actor: Actor, engagementId: string, periodId: string, mappingId?: string) {
  const scope = await packageScope(actor, engagementId);
  const { firmId, clientId } = scope;
  const period = await db.clientReportingPeriod.findFirst({ where: { firmId, clientId, id: periodId } });
  if (!period) throw denied();
  const mapping = mappingId ? await db.periodMapping.findFirst({ where: { ...scope, id: mappingId },
    select: { review: true, decision: { include: { dataset: { select: { bookId: true, book: true } } } } } }) : null;
  if (mappingId && !mapping) throw denied();
  if (mapping && !mapping.review) throw blocked('An approved mapping is required to resolve the package reporting context.');
  const book = mapping?.decision.dataset.book;
  if (mapping && (mapping.decision.periodId !== periodId || mapping.decision.currency !== period.currency ||
    book && (book.periodId !== periodId || book.basis.toUpperCase() !== period.basis.toUpperCase() || book.currency !== period.currency)))
    throw blocked('The mapping base dataset does not match this reporting period, currency and basis.');
  const selected = await db.clientLedgerDecision.findFirst({ where: { ...scope, periodId,
    batch: { ...scope, periodId, ...(mapping && { bookId: mapping.decision.dataset.bookId }) } },
    orderBy: { generation: 'desc' }, include: { batch: true } });
  if (!selected) throw blocked('Independently accept the general ledger for this engagement before inspecting schedule sources.');
  const { batch } = selected;
  if (batch.importState !== 'SEALED' || batch.currency !== period.currency || batch.normalizedDatasetDigest !== selected.sourceIdentityHash ||
    mapping && mapping.decision.entity !== batch.entity)
    throw blocked('The selected accepted GL must match this period, currency and sealed source identity.');
  const { inputGeneration } = await accountingGeneration(db, scope);
  return { period, batchId: batch.id, acceptanceId: selected.id, bookId: batch.bookId,
    currency: batch.currency, sourceHash: selected.sourceIdentityHash, inputGeneration };
}

export async function scheduleSources(actor: Actor, engagementId: string, periodId: string, raw: string, mappingId?: string) {
  if (!/^[1-9][0-9]{0,3}$/.test(raw) || Number(raw) > 1000) throw blocked('Choose a source page between 1 and 1000.');
  const page = Number(raw);
  const first = await selectedSource(actor, engagementId, periodId, mappingId);
  const { period, ...context } = first;
  const rows = await db.clientLedgerLine.findMany({ where: { batchId: context.batchId,
    journal: { postingDate: { gte: period.startDate, lte: period.endDate } } }, include: { journal: true },
    orderBy: [{ journal: { postingDate: 'asc' } }, { journalId: 'asc' }, { id: 'asc' }], skip: (page - 1) * 25, take: 26 });
  const lines = rows.slice(0, 25).map(line => ({ lineId: line.id, transactionId: line.journalId, journal: line.journal.stableJournalId,
    accountCode: line.accountCode, postingDate: date(line.journal.postingDate), currency: context.currency,
    signedAmount: line.functionalAmount.toFixed(6).replace(/\.?0+$/, ''),
    lineHash: digest({ version: 'schedule-gl-line.js.v1', source: context.sourceHash, periodId, bookId: context.bookId, line }) }));
  if (digest(first) !== digest(await selectedSource(actor, engagementId, periodId, mappingId))) throw stale();
  return { ...context, periodId, page, hasMore: rows.length > 25, lines, specialistSources: [] };
}

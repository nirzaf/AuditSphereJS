import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';
import { packageLines } from './mapping-plan.js';

type Tx = Prisma.TransactionClient;
const overflow = () => new UiError(400, 'gate.blocked', 'Narrow the approved reporting contexts before planning.');
const date = (value: Date) => value.toISOString().slice(0, 10);

// Called inside the authorized planning transaction. A newer acceptance invalidates the
// previous mapping even when the replacement mapping has not yet been reviewed.
async function candidates(tx: Tx, scope: Scope) {
  const rows = await tx.periodMapping.findMany({
    where: { ...scope, review: { isNot: null }, decision: { ...scope, dataset: { ...scope, importState: 'SEALED' } } },
    orderBy: [{ review: { reviewedAt: 'desc' } }, { version: 'desc' }, { id: 'desc' }], take: 4097,
    select: { id: true, version: true, taxonomyId: true, allocationCount: true, review: { select: { reviewRevision: true } },
      taxonomy: { select: { status: true } }, chart: { select: { status: true } },
      decision: { select: { id: true, entity: true, sourceIdentityHash: true, periodId: true, currency: true,
        dataset: { select: { id: true, periodId: true, revision: true, rowCount: true, currency: true, normalizedDatasetDigest: true,
          bookId: true, book: { select: { status: true, basis: true, currency: true } },
          period: { select: { basis: true, startDate: true, endDate: true, currency: true, status: true } } } } } } },
  });
  if (rows.length > 4096) throw overflow();
  const contexts = new Map<string, typeof rows[number]>();
  for (const row of rows) {
    const { entity, dataset: d } = row.decision;
    const key = JSON.stringify([date(d.period.startDate), date(d.period.endDate), d.periodId, d.bookId, d.period.basis, d.currency, entity]);
    if (!contexts.has(key)) contexts.set(key, row);
    if (contexts.size > 16) throw overflow();
  }
  return [...contexts.keys()].sort().map(key => contexts.get(key)!);
}

async function mapped(tx: Tx, scope: Scope, userId: string, m: Awaited<ReturnType<typeof candidates>>[number]) {
  const { entity, currency, periodId, dataset: d } = m.decision;
  const { period, book } = d;
  const open = ['DRAFT', 'ACTIVE'];
  if (!m.review || m.chart.status !== 'APPROVED' || m.taxonomy.status !== 'APPROVED' ||
      d.periodId !== periodId || d.currency !== currency || period.currency !== currency ||
      d.normalizedDatasetDigest !== m.decision.sourceIdentityHash || !open.includes(period.status) ||
      book && (!open.includes(book.status) || book.currency !== currency || book.basis.toUpperCase() !== period.basis.toUpperCase()) ||
      d.rowCount < 1 || d.rowCount > 20000 || m.allocationCount > 5000) return null;
  const latest = await tx.periodSourceDecision.findFirst({ where: { ...scope, entity, currency, periodId, dataset: { bookId: d.bookId } },
    orderBy: { generation: 'desc' }, select: { id: true } });
  if (latest?.id !== m.decision.id) return null;
  const rows = await tx.periodDatasetRow.findMany({ where: { datasetId: d.id, entity, currency }, take: d.rowCount + 1,
    select: { accountCode: true, accountName: true, amount: true, currency: true } });
  if (rows.length !== d.rowCount || !Decimal6.sum(rows.map(r => Decimal6.from(r.amount.toFixed(6)))).isZero()) return null;
  const allocations = await tx.periodMappingAllocation.findMany({ where: { mappingId: m.id }, take: 5001 });
  if (allocations.length !== m.allocationCount) return null;
  const destinations = await tx.taxonomyLine.findMany({ where: { taxonomyVersionId: m.taxonomyId }, take: 5001 });
  if (destinations.length > 5000) return null;
  try {
    const lines = packageLines({ firmId: scope.firmId, userId, baseMappingId: m.id, revision: m.review.reviewRevision, blocker: null,
      accounts: rows.map(r => ({ ...r, amount: r.amount.toFixed(6) })),
      allocations: allocations.map(a => ({ ...a, fraction: a.fraction.toFixed(6) })),
      destinations: destinations.map(t => ({ code: t.code, name: t.label, statementSection: t.statementSection })) });
    const areas = new Map(allocations.map(a => [JSON.stringify([a.sourceAccountCode, a.destinationCode]), a.auditArea]));
    return lines.map(line => ({ ...line,
      auditArea: areas.get(JSON.stringify([line.sourceAccountCode, line.destinationCode])) ?? null }));
  } catch (error) {
    if (error instanceof UiError && error.getStatus() === 400) return null;
    throw error;
  }
}

export async function planningSources(tx: Tx, scope: Scope, userId: string, mappingId?: string, mode: 'select' | 'replay' = 'select') {
  const rows = await candidates(tx, scope);
  // D18 reserves engagement-wide reliance for a single active finalized trial balance.
  const activeImport = rows.length && await tx.tbImport.findFirst({ where: { firmId: scope.firmId, clientId: scope.clientId,
    engagementId: scope.engagementId, status: 'FINALIZED' }, select: { id: true } });
  const contexts = [];
  let selected = null;
  for (const m of rows) {
    const { entity, dataset: d } = m.decision;
    const datasetRevision = Number(d.revision);
    if (!Number.isSafeInteger(datasetRevision)) throw overflow();
    const lines = activeImport ? null : await mapped(tx, scope, userId, m);
    const context = { mappingId: m.id, mappingVersion: m.version, datasetId: d.id, datasetRevision, periodId: d.periodId,
      bookId: d.bookId, periodStart: date(d.period.startDate), periodEnd: date(d.period.endDate), basis: d.period.basis,
      currency: d.currency, legalEntityKey: entity, datasetDigest: d.normalizedDatasetDigest };
    contexts.push({ ...context, eligible: !!lines, blocker: activeImport ? 'An active finalized trial balance already governs this engagement.'
      : lines ? null : 'The selected source does not satisfy current reporting validation.' });
    if (lines && (mappingId ? m.id === mappingId : rows.length === 1)) selected = { context, lines, taxonomyId: m.taxonomyId };
  }
  if (mode === 'select' && mappingId && !selected) {
    if (!await tx.periodMapping.findFirst({ where: { ...scope, id: mappingId }, select: { id: true } })) throw new UiError(403, 'scope.denied');
    throw new UiError(409, 'revision.stale', 'The selected mapping or its source is no longer current.');
  }
  return { contexts, selected };
}

import type { Prisma } from '../../generated/prisma/client.js';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import { adjustmentEditableStates } from './adjustments.js';
import { planMembers } from './adjustment-plan.js';
import { calculateFromJournals } from './plan-commands.js';
import { accountingGeneration } from './period-acceptance.js';
import { blocked, denied } from './period-journal.js';
import { packageLines } from './mapping-plan.js';

type Tx = Prisma.TransactionClient;
type Selection = { mappingVersionId: string; adjustmentPlanId: string; periodStart: string; periodEnd: string };

export async function packageContext(tx: Tx, scope: Scope, actorId: string, selection: Selection) {
  const { firmId, clientId, engagementId } = scope;
  if (!await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope) ||
    !await hasCapability(tx, actorId, 'ADJUSTMENT_MANAGE', scope)) throw denied();
  const engagement = await tx.engagement.findFirst({ where: { id: engagementId, firmId, clientId,
    client: { status: { not: 'ARCHIVED' } } }, select: { state: true } });
  const hold = await tx.engagementHold.findFirst({ where: { engagementId, releasedAt: null }, select: { id: true } });
  if (hold || !engagement || !adjustmentEditableStates.includes(engagement.state)) throw blocked('The engagement is closed to package preparation.');
  const mapping = await tx.periodMapping.findFirst({ where: { ...scope, id: selection.mappingVersionId },
    select: { review: true, taxonomy: { select: { status: true, name: true } }, chart: { select: { status: true } },
      version: true, taxonomyId: true, allocationCount: true, decision: { include: { dataset: { select: {
        period: true, book: true, currency: true, normalizedDatasetDigest: true, importState: true } } } } } });
  const plan = await tx.adjustmentPlan.findFirst({ where: { ...scope, id: selection.adjustmentPlanId },
    select: { id: true, decisionId: true, members: true, snapshot: { select: { resultHash: true } } } });
  if (!mapping || !plan || plan.decisionId !== mapping.decision.id) throw denied();
  if (!mapping.review || !plan.snapshot || mapping.chart.status !== 'APPROVED' || mapping.taxonomy.status !== 'APPROVED')
    throw blocked('Select a reviewed mapping and finalized plan with an approved chart and taxonomy.');
  const { dataset, periodId, currency, entity } = mapping.decision;
  const { period, book } = dataset;
  const available = ['DRAFT', 'ACTIVE'];
  if (dataset.importState !== 'SEALED' || dataset.normalizedDatasetDigest !== mapping.decision.sourceIdentityHash ||
    dataset.currency !== currency || period.currency !== currency || !available.includes(period.status) ||
    period.startDate.toISOString().slice(0, 10) !== selection.periodStart || period.endDate.toISOString().slice(0, 10) !== selection.periodEnd ||
    book && (book.currency !== currency || book.basis.toUpperCase() !== period.basis.toUpperCase() || !available.includes(book.status)))
    throw blocked('Use the exact open reporting period, book and currency of the sealed source.');
  const latest = await tx.periodSourceDecision.findFirst({ where: { ...scope, periodId, currency, entity,
    dataset: { bookId: book?.id ?? null } }, orderBy: { generation: 'desc' }, select: { id: true } });
  const changes = await tx.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM "AdjustmentPlan" p WHERE p.id = ${plan.id}::uuid
    AND EXISTS (SELECT FROM jsonb_array_elements(p.members) m WHERE (m->>'reflectionId')::uuid IS DISTINCT FROM
      (SELECT r.id FROM "JournalReflection" r WHERE r."journalId" = (m->>'journalId')::uuid ORDER BY r.sequence DESC LIMIT 1))`;
  if (latest?.id !== mapping.decision.id || changes.length) throw blocked('The plan is no longer current for this source.');
  const { inputGeneration } = await accountingGeneration(tx, scope);
  return { mapping, plan, resultHash: plan.snapshot.resultHash, generation: BigInt(inputGeneration) };
}

export async function packageStatement(tx: Tx, scope: Scope, actorId: string, selection: Selection) {
  const { mapping, plan, resultHash, generation } = await packageContext(tx, scope, actorId, selection);
  const { datasetId, currency, periodId, dataset: { period, book } } = mapping.decision;
  const calculated = await calculateFromJournals(tx, { datasetId, journals: planMembers.parse(plan.members).map(m => ({
    journalId: m.journalId, journalRevision: m.revision, reflectionState: m.state,
  })) });
  if (calculated.resultHash !== resultHash) throw blocked('The finalized calculation cannot be reproduced.');
  const allocationRows = await tx.periodMappingAllocation.findMany({ where: { mappingId: selection.mappingVersionId }, take: 5001 });
  if (allocationRows.length !== mapping.allocationCount) throw blocked('The reviewed mapping is incomplete.');
  const taxonomy = await tx.taxonomyLine.findMany({ where: { taxonomyVersionId: mapping.taxonomyId }, take: 5001 });
  const lines = packageLines({ firmId: scope.firmId, userId: actorId, baseMappingId: selection.mappingVersionId,
    revision: mapping.review!.reviewRevision, blocker: null,
    accounts: calculated.balances.map(b => ({ ...b, currency, accountName: b.accountCode })),
    allocations: allocationRows.map(a => ({ ...a, fraction: a.fraction.toFixed(6) })),
    destinations: taxonomy.map(t => ({ code: t.code, name: t.label, statementSection: t.statementSection })) });
  return { version: mapping.version, taxonomy: mapping.taxonomy.name, resultHash, periodId, bookId: book?.id ?? null,
    basis: period.basis, currency, entity: mapping.decision.entity, balances: calculated.balances, lines, generation };
}

type LedgerSelection = { periodId: string; bookId: string | null; currency: string; entity: string };

export async function selectedPackageLedger(tx: Tx, scope: Scope, source: LedgerSelection) {
  const { periodId, bookId, currency, entity } = source;
  const selected = await tx.clientLedgerDecision.findFirst({ where: { ...scope, periodId, batch: { ...scope, periodId, bookId } },
    orderBy: { generation: 'desc' }, select: { batchId: true, sourceIdentityHash: true, batch: {
      select: { entity: true, currency: true, importState: true, normalizedDatasetDigest: true } } } });
  if (!selected || selected.batch.entity !== entity || selected.batch.currency !== currency || selected.batch.importState !== 'SEALED' ||
    selected.batch.normalizedDatasetDigest !== selected.sourceIdentityHash) return null;
  return { batchId: selected.batchId, sourceHash: selected.sourceIdentityHash, currency };
}

export async function packageLedger(tx: Tx, scope: Scope, source: LedgerSelection, cashAccounts: string[], ids: string[]) {
  const selected = await selectedPackageLedger(tx, scope, source);
  if (!selected) throw blocked('Use the accepted ledger for the exact package book and period.');
  const { batchId } = selected;
  const period = await tx.clientReportingPeriod.findFirstOrThrow({ where: { id: source.periodId, firmId: scope.firmId, clientId: scope.clientId },
    select: { startDate: true, endDate: true } });
  const journal = { postingDate: { gte: period.startDate, lte: period.endDate } };
  const rows = await tx.clientLedgerLine.findMany({ where: { batchId, journal, id: { in: [...new Set(ids)] } },
    select: { id: true, accountCode: true, functionalAmount: true, journalId: true, journal: { select: { postingDate: true, stableJournalId: true } } } });
  // Unreferenced cash events also block completeness. Aggregate the entire accepted period in PostgreSQL.
  const events = await tx.clientLedgerLine.groupBy({ by: ['journalId'], where: { batchId, journal, accountCode: { in: cashAccounts } },
    _sum: { functionalAmount: true } });
  return { ...selected, lines: rows.map(l => ({ id: l.id, journalId: l.journalId, journal: l.journal.stableJournalId,
    postingDate: l.journal.postingDate.toISOString().slice(0, 10), accountCode: l.accountCode, amount: l.functionalAmount.toFixed(6) })),
    events: events.map(e => ({ journalId: e.journalId, amount: e._sum.functionalAmount!.toFixed(6) })) };
}

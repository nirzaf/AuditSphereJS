import type { Prisma } from '../../generated/prisma/client.js';
import { db as root } from '../../platform/db.js';
import type { Prisma as Database } from '../../generated/prisma/client.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { accountingGeneration } from './period-acceptance.js';
import { blocked, denied, digest } from './period-journal.js';
import { validation } from './period-source.js';
import { authorizeEvidence } from './specialist-inspection.js';

const hash = (value: string) => /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null;
function exactInteger(value: bigint) {
  if (value < 1n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw blocked('The retained revision or generation cannot be displayed exactly.');
  return Number(value);
}

async function project(tx: Prisma.TransactionClient, actor: Actor, id: string, page: number, engagementId: string, clientId: string) {
  const scope = { firmId: actor.firmId, engagementId, clientId };
  const r = await tx.retainedReconciliation.findFirst({ where: { id, ...scope }, include: {
    engagement: { select: { name: true, serviceRoute: true, client: { select: { name: true } } } },
    period: true, proofs: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
  } });
  if (!r) throw denied();
  const { period, periodId, bookId, engagement, trialBalanceDatasetId, importBatchId } = r;
  const book = bookId ? await tx.clientReportingBook.findFirst({ where: { id: bookId, firmId: actor.firmId, clientId, periodId } }) : null;
  if (bookId && !book) throw denied();
  const matches = !book || (book.currency === period.currency && book.basis === period.basis);
  const { inputGeneration: currentGeneration } = await accountingGeneration(tx, scope);
  const inputGeneration = exactInteger(r.inputGeneration);
  let sourceKind = 'UNBOUND', sourceId: string | null = null, currentSourceHash: string | null = null, sourceAvailable = false;
  if (trialBalanceDatasetId && !importBatchId) {
    sourceKind = 'TRIAL_BALANCE';
    const source = await tx.periodDataset.findFirst({ where: { ...scope, periodId, bookId, id: trialBalanceDatasetId },
      select: { id: true, revision: true, normalizedDatasetDigest: true, rawFileSha256Hex: true, importState: true,
        currency: true, operation: { select: { state: true, result: true } } } });
    if (source) {
      sourceId = source.id;
      currentSourceHash = hash(source.normalizedDatasetDigest.length === 64 ? source.normalizedDatasetDigest : source.rawFileSha256Hex);
      sourceAvailable = matches && source.importState === 'SEALED' && source.currency === period.currency &&
        !!currentSourceHash && validation(source).validationStatus === 'Accepted';
    }
  } else if (importBatchId && !trialBalanceDatasetId) {
    sourceKind = 'GENERAL_LEDGER';
    const source = await tx.clientLedgerBatch.findFirst({ where: { ...scope, periodId, bookId, id: importBatchId },
      select: { id: true, normalizedDatasetDigest: true, importState: true, currency: true } });
    if (source) {
      sourceId = source.id;
      currentSourceHash = hash(source.normalizedDatasetDigest);
      sourceAvailable = matches && source.importState === 'SEALED' && source.currency === period.currency && !!currentSourceHash;
    }
  }
  // Reduce the complete ordered manifest in PostgreSQL. Only the requested page needs item text.
  const [summary] = await tx.$queryRaw<{ count: number; manifest: string; invalid: boolean; changed: boolean }[]>`
    WITH bounded AS (
      SELECT id, "signedAmount", "linkedJournalId", "linkedJournalRevision", currency, "itemDate"
      FROM "RetainedReconciliationItem" WHERE "reconciliationId" = ${id}::uuid ORDER BY id LIMIT 20001
    )
    SELECT count(*)::int AS count,
      encode(sha256(convert_to(coalesce(string_agg(concat(i.id, '|', i."signedAmount", '|', i."linkedJournalId", '|',
        i."linkedJournalRevision"), chr(10) ORDER BY i.id), ''), 'UTF8')), 'hex') AS manifest,
      coalesce(bool_or(i.currency <> ${period.currency} OR i."itemDate" > ${r.asOfDate}::date), false) AS invalid,
      coalesce(bool_or(i."linkedJournalId" IS NOT NULL AND
        (j.id IS NULL OR j.version IS DISTINCT FROM i."linkedJournalRevision")), false) AS changed
    FROM bounded i LEFT JOIN "AdjustmentJournal" j ON j.id = i."linkedJournalId"
      AND j."firmId" = ${actor.firmId}::uuid AND j."clientId" = ${clientId}::uuid AND j."engagementId" = ${engagementId}::uuid`;
  if (!summary || summary.count > 20000) throw blocked('The complete item set exceeds the supported inspection bound. No partial proof is shown.');
  const rows = await tx.retainedReconciliationItem.findMany({ where: { reconciliationId: id },
    orderBy: { id: 'asc' }, take: 25, skip: page * 25, omit: { reconciliationId: true } });
  const items = rows.map(x => ({ ...x, signedAmount: x.signedAmount.toFixed(6), itemDate: x.itemDate && uiDate(x.itemDate),
    settlementDate: x.settlementDate && uiDate(x.settlementDate),
    linkedJournalRevision: x.linkedJournalRevision === null ? null : exactInteger(x.linkedJournalRevision) }));
  const p = r.proofs[0], sourceHash = hash(r.sourceHash);
  // The retained contract identifies one source. A zero residual cannot establish an independent control population.
  const blockers = ['A distinct independently evidenced control population is not retained; this source-only reconciliation cannot support current readiness.'];
  if (!sourceAvailable) blockers.push('The exact accepted and sealed source is unavailable or no longer matches the reporting context.');
  if (!sourceHash || currentSourceHash !== sourceHash) blockers.push('The retained source digest differs from the current exact source. Prepare new source-bound evidence.');
  if (inputGeneration !== currentGeneration) blockers.push('The client input generation changed or is unavailable. Retained approval cannot be reused.');
  blockers.push('A retained proof of the complete current item set and source is required. Historical amounts are not current proof.');
  if (summary.changed) blockers.push('A linked correction journal changed revision or is unavailable; refresh the link and recalculate proof.');
  if (p && !p.isReconciled) blockers.push('The retained proof has an unexplained residual.');
  if (r.status === 'STALE') blockers.push('This reconciliation is explicitly stale.');
  if (summary.invalid) blockers.push('A retained item has a different currency or a date after the reconciliation. Current reuse is blocked.');
  if (r.status === 'APPROVED' && (!r.reviewedByUserId || !r.reviewedAt || r.reviewedByUserId === r.createdByUserId))
    blockers.push('An independent retained approval is unavailable.');
  const latestProof = p ? { id: p.id, formulaVersion: p.formulaVersion, sourceTotal: p.sourceTotal.toFixed(6),
    glTotal: p.glTotal.toFixed(6), itemsSignedTotal: p.itemsSignedTotal.toFixed(6), residual: p.residual.toFixed(6),
    isReconciled: p.isReconciled, itemCount: p.itemCount, itemManifestDigest: hash(p.itemManifestDigest),
    sourceHash: hash(p.sourceHash), inputGeneration: exactInteger(p.inputGeneration), createdByUserId: p.createdByUserId,
    createdAt: p.createdAt, matchesCurrentInputs: false } : null;
  const view = { id, clientId, clientName: engagement.client.name, engagementId, engagementName: engagement.serviceRoute || engagement.name,
    periodId, periodCode: period.periodCode, bookId, bookCode: book?.code ?? null, basis: period.basis, currency: period.currency,
    area: r.area, accountSelection: r.accountSelection, asOfDate: uiDate(r.asOfDate), agingBasis: r.agingBasis,
    agingBucketRuleVersion: r.agingBucketRuleVersion, status: r.status, revision: exactInteger(r.revision),
    supersedesReconciliationId: r.supersedesReconciliationId, createdByUserId: r.createdByUserId, createdAt: r.createdAt,
    reviewedByUserId: r.reviewedByUserId, reviewedAt: r.reviewedAt, sourceKind, sourceId, sourceHash, currentSourceHash,
    sourceAvailable, inputGeneration, currentGeneration, isStale: true, canReuseApprovedEvidence: false,
    sourceTotal: r.sourceTotal.toFixed(6), glTotal: r.glTotal.toFixed(6), residual: r.residual.toFixed(6),
    latestProof, blockers, items, itemCount: summary.count, page, hasMore: summary.count > (page + 1) * 25 };
  return { ...view, reviewBasis: digest({ ...scope, actor: actor.userId, epoch: actor.generation, view,
    manifest: summary.manifest, revision: period.revision, status: period.status, bookRevision: book?.revision, bookStatus: book?.status }) };
}

export async function inspectReconciliation(actor: Actor, id: string, raw: unknown = '0', db: Database.TransactionClient = root) {
  if (!actor.staff || typeof raw !== 'string' || !/^\d{1,3}$/.test(raw) || Number(raw) >= 800) throw denied();
  const header = await db.retainedReconciliation.findFirst({ where: { firmId: actor.firmId, id },
    select: { engagementId: true, clientId: true } });
  if (!header) throw denied();
  const { engagementId, clientId } = header;
  await authorizeEvidence(actor, engagementId, clientId, db);
  const inspect = () => db !== root ? project(db, actor, id, Number(raw), engagementId, clientId) : root.$transaction(tx => project(tx, actor, id, Number(raw), engagementId, clientId),
    { isolationLevel: 'RepeatableRead', timeout: 15000 });
  const first = await inspect(), current = await inspect();
  await authorizeEvidence(actor, engagementId, clientId, db);
  if (first.reviewBasis !== current.reviewBasis) throw new UiError(409, 'generation.stale');
  return current;
}

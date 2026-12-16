import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { denied, digest, stale } from './period-journal.js';
import { VALIDATE_PERIOD } from './period-ui.js';
import type { review } from './journal-review.js';
import { renderJournalInstructions } from './journal-instructions.js';

type Tx = Prisma.TransactionClient;
type Current = Awaited<ReturnType<typeof review>>;

export async function authority(tx: Tx, actor: Actor, scope: Scope) {
  const userId = actor.userId;
  const identity = await tx.user.findFirst({ where: { id: userId, active: true,
    role: { in: ['PREPARER', 'REVIEWER', 'APPROVER'] } }, select: { role: true } });
  if (!identity || !await tx.membership.findFirst({ where: { ...scope, userId, role: identity.role }, select: { userId: true } }))
    throw denied();
  const now = new Date();
  const [read, manage, post, record] = await Promise.all([
    planningCapability(tx, userId, 'ENGAGEMENT_READ', scope, now),
    planningCapability(tx, userId, 'ADJUSTMENT_MANAGE', scope, now),
    planningCapability(tx, userId, 'ADJUSTMENT_POST', scope, now),
    planningCapability(tx, userId, 'ADJUSTMENT_MANAGEMENT_EVIDENCE', scope, now),
  ]);
  if (!read || (!manage && !post)) throw denied();
  return manage && record;
}

// Both the staff evidence writer and the export reader require the same immutable,
// independently accepted file and completed validation, not a summary total.
export async function retainedSource(tx: Tx, { view, scope, decisionId }: Pick<Current, 'view' | 'scope' | 'decisionId'>) {
  const { datasetId, datasetRevision, datasetDigest } = view;
  const dataset = await tx.periodDataset.findFirst({ where: { ...scope, id: datasetId, importState: 'SEALED' },
    select: { rawFileSha256Hex: true, importProfileVersion: true, normalizedDatasetDigest: true,
      period: { select: { periodCode: true, basis: true } }, book: { select: { code: true } },
      importedByUserId: true, revision: true, operation: { select: { type: true, state: true, result: true } },
      decision: { select: { id: true, entity: true, acceptedByUserId: true, sourceIdentityHash: true } } } });
  if (!dataset || dataset.decision?.id !== decisionId || !Number.isSafeInteger(datasetRevision) ||
      dataset.revision !== BigInt(datasetRevision) || dataset.normalizedDatasetDigest !== datasetDigest) throw stale();
  const validation = { datasetId, revision: String(dataset.revision), controlTotal: '0.000000',
    balanced: true, validationStatus: 'Accepted', issues: [] };
  const validated = dataset.operation.type === VALIDATE_PERIOD && dataset.operation.state === 'COMPLETED' &&
    isDeepStrictEqual(dataset.operation.result, { ...validation, digest: digest(validation) }) &&
    dataset.decision.acceptedByUserId !== dataset.importedByUserId && dataset.decision.sourceIdentityHash === datasetDigest;
  return { validated, dataset, legalEntity: dataset.decision.entity };
}

// Generate the exact, size-checked artifact even for capability decisions. A valid
// disposition alone never enables a download if lineage, state or CSV shape fails.
export async function instructionsFor(tx: Tx, actor: Actor, current: Current, required = false) {
  const { scope, view } = current;
  const { journalId, journalNumber, revision, status, datasetId, datasetRevision, periodId, periodStart, periodEnd,
    bookId, currency, purpose, origin, reason, evidenceReference, managementDecision: management } = view;
  if (!required && !management) return null;
  if (!await authority(tx, actor, scope)) {
    if (required) throw denied();
    return null;
  }
  if (view.blocker || !management || management.journalRevision !== revision ||
      management.evidenceMode !== 'OFFLINE' || management.decidedByUserId !== null ||
      (management.decision !== 'ACCEPTED' && management.decision !== 'PARTIAL') ||
      (status !== 'Draft' && status !== 'Submitted' && status !== 'Posted') ||
      (purpose !== 'REPORTING_ADJUSTMENT' && purpose !== 'PRESENTATION_RECLASSIFICATION' && purpose !== 'CLIENT_BOOK_CORRECTION') ||
      (origin !== 'AUDIT_PROPOSED' && origin !== 'CLIENT_REQUESTED' && origin !== 'MANAGEMENT_PROVIDED' && origin !== 'IMPORTED') ||
      view.sourceReflection || view.reversalOfId) return null;
  const { validated, dataset, legalEntity } = await retainedSource(tx, current);
  if (!validated) return null;
  const lines = await tx.adjustmentJournalLine.findMany({ where: { journalId, draftRevision: revision },
    orderBy: { id: 'asc' }, take: 501, select: { accountCode: true, debit: true, credit: true } });
  const [stamp] = await tx.$queryRaw<{ time: string }[]>`
    SELECT to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time
    FROM "NativeJournalManagementDecision" WHERE id=${management.id}::uuid AND "firmId"=${scope.firmId}::uuid
      AND "clientId"=${scope.clientId}::uuid AND "engagementId"=${scope.engagementId}::uuid
      AND "journalId"=${journalId}::uuid AND "journalRevision"=${revision}`;
  if (!stamp || lines.length !== view.lines.length) throw stale();
  try {
    return renderJournalInstructions({ journalId, journalNumber, journalRevision: revision, journalStatus: status,
      baseDatasetId: datasetId, sourceRevision: datasetRevision, sourceKind: 'Raw', sourceRawSha256: dataset.rawFileSha256Hex,
      sourceNormalizedDigest: dataset.normalizedDatasetDigest, sourceProfileVersion: dataset.importProfileVersion,
      legalEntity, periodId, periodCode: dataset.period.periodCode, periodStart, periodEnd,
      bookId, bookCode: dataset.book?.code ?? null, basis: dataset.period.basis, currency, purpose, origin, reason,
      journalEvidenceReference: evidenceReference, managementDecision: management.decision, managementEvidenceMode: 'OFFLINE',
      managementEvidenceReference: management.evidenceReference, managementDecidedAt: stamp.time,
      lines: lines.map(line => ({ accountCode: line.accountCode, debit: line.debit.toFixed(6), credit: line.credit.toFixed(6) })) });
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

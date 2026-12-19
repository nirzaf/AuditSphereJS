import { Prisma } from '../../generated/prisma/client.js';
import { procedureStages } from './procedure-workpaper.js';

type Scope = { firmId: string; clientId: string; engagementId: string };
type LatestResult = {
  procedureId: string; id: string; revision: number; inputGeneration: bigint; status: string;
  preparedByUserId: string; reviewedByUserId: string | null; reviewedAt: Date | null;
};
type ObservedProcedure = {
  sourceState: string; message: string; sourceRevision: number | null; inputGeneration: number | null;
  fingerprint: string;
};

/**
 * For an already-authorized engagement preview. An imported REVIEWED label cannot
 * establish the independent decision, program definition, planning basis or note
 * checks of the source evaluator. In particular, a submitted paper is not a review.
 */
export async function observeWorkflowProcedures(tx: Prisma.TransactionClient, scope: Scope, ids: string[], generation: bigint) {
  const observed = new Map<string, ObservedProcedure>();
  if (!ids.length) return observed;
  const stages = await procedureStages(tx, scope, ids);
  if (!stages.size) return observed;
  const rows = await tx.$queryRaw<LatestResult[]>`
    SELECT DISTINCT ON ("procedureId") "procedureId", id, revision, "inputGeneration", status,
      "preparedByUserId", "reviewedByUserId", "reviewedAt"
    FROM "RetainedProcedureResult"
    WHERE "procedureId" IN (${Prisma.join([...stages.keys()].map(id => Prisma.sql`${id}::uuid`))})
    ORDER BY "procedureId", revision DESC`;
  const results = new Map(rows.map(result => [result.procedureId, result]));
  for (const [id, stage] of stages) {
    const latest = results.get(id);
    const [sourceState, message] = stage.workpaperSubmitted
      ? ['WORKPAPER_SUBMITTED', 'A submitted workpaper is not an independent procedure review.']
      : !latest
      ? ['MISSING_RESULT', 'Submit and independently review the current procedure result.']
      : latest.inputGeneration !== generation
      ? ['STALE_GENERATION', 'Resubmit the procedure against the current planning generation.']
      : stage.currentResultRevision !== BigInt(latest.revision)
      ? ['STALE_RESULT', "The latest submitted result is not the procedure's current result revision."]
      : latest.preparedByUserId === latest.reviewedByUserId
      ? ['SELF_REVIEW', 'Independently review the current submitted result in fieldwork.']
      : stage.status !== 'REVIEWED' || latest.status !== 'REVIEWED' || !latest.reviewedByUserId || !latest.reviewedAt
      ? ['REVIEW_REQUIRED', 'Independently review the current submitted result in fieldwork.']
      : ['REVIEW_PROVENANCE_UNVERIFIED', 'The retained review cannot prove all current approval checks. Verify this procedure in the original AuditSphere.'];
    observed.set(id, {
      sourceState, message, sourceRevision: latest?.revision ?? null,
      inputGeneration: latest ? Number(generation) : null,
      fingerprint: JSON.stringify([id, stage.status, String(stage.currentResultRevision), stage.workpaperSubmitted,
        String(generation), latest?.id, latest?.revision, latest?.status, latest?.inputGeneration.toString(),
        latest?.preparedByUserId, latest?.reviewedByUserId, latest?.reviewedAt, sourceState]),
    });
  }
  return observed;
}

/** Narrow, immutable request facts for an already-authorized engagement preview. */
export async function retainedWorkflowRequests(tx: Prisma.TransactionClient, scope: Scope, ids: string[]) {
  const rows = ids.length ? await tx.retainedPbcRequest.findMany({
    where: { ...scope, id: { in: ids } },
    select: { id: true, state: true, revision: true, updatedAt: true },
  }) : [];
  return new Map(rows.map(row => [row.id, row]));
}

/** Full engagement read coverage is required before calling. Native drafts
 * need event reconciliation and must never be counted as resolved by absence. */
export async function unresolvedClientRequests(tx: Prisma.TransactionClient, firmId: string, clientId: string) {
  const scope = { firmId, clientId };
  if (await tx.nativePbcDraft.findFirst({ where: scope, select: { id: true } })) return null;
  const rows = await tx.retainedPbcRequest.findMany({
    where: { ...scope, state: { notIn: ['ACCEPTED', 'CLOSED'] } },
    select: { id: true, engagementId: true, state: true, revision: true }, orderBy: { id: 'asc' }, take: 10001,
  });
  return rows.length > 10000 ? null : rows.map(row => ({ ...row, revision: row.revision.toString() }));
}

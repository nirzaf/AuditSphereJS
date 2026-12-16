import { procedureStages } from './procedure-workpaper.js';
import { db as root } from '../../platform/db.js';
import type { Prisma as Database } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import type { RetainedProcedureResult } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, digest } from './period-journal.js';
import { inspectAnalytical } from './analytical-inspection.js';
import { inspectJournalRisk } from './journal-risk-inspection.js';
import { inspectValuation } from './valuation-inspection.js';
import { authorizeEvidence, inspectSpecialist } from './specialist-inspection.js';

function independent(r: RetainedProcedureResult) {
  return r.status === 'REVIEWED' && !!r.reviewedAt && !!r.reviewedByUserId && r.reviewedByUserId !== r.preparedByUserId;
}

export async function inspectAnalysis(actor: StaffSessionActor, kind: string, id: string, raw: unknown = '0', db: Database.TransactionClient = root) {
  const v = await (kind === 'ANALYTICAL' ? inspectAnalytical(actor, id, raw, db) :
    kind === 'JOURNAL_RISK' ? inspectJournalRisk(actor, id, raw, db) :
    kind === 'SPECIALIST' ? inspectSpecialist(actor, id, raw, db) : inspectValuation(actor, id, kind, raw, db));
  const { clientId, engagementId, currentGeneration, page } = v;
  const complete = await db.retainedAccountingLink.findMany({
    where: { evidenceKind: kind, evidenceId: id, result: { workpaper: { procedure: { firmId: actor.firmId, clientId, engagementId } } } },
    include: { result: { include: { workpaper: { include: { procedure: true } } } } }, orderBy: { id: 'asc' }, take: 501 });
  if (complete.length > 500) throw blocked('The complete audit-link set exceeds the supported inspection bound. No partial eligibility is shown.');
  const stages = await procedureStages(db, { firmId: actor.firmId, clientId, engagementId },
    [...new Set(complete.map(link => link.result.procedureId))]);
  // Keep outstanding review hashes valid for unchanged imported procedures.
  const advanced = [...stages.values()].filter(stage => stage.workpaperSubmitted);
  const all = complete.map(({ id, resultId, result, linkedByUserId, linkedAt }) => {
    const { status, workpaperId } = result;
    const procedure = stages.get(result.procedureId);
    const inputGeneration = Number(result.inputGeneration);
    return { id, resultId, workpaperId, status, inputGeneration, linkedByUserId, linkedAt,
      isCurrentReviewedResult: independent(result) && inputGeneration === currentGeneration &&
        procedure?.status === 'REVIEWED' && procedure.currentResultRevision === BigInt(result.revision) };
  });
  const hasCurrentReviewedProcedure = all.some(x => x.isCurrentReviewedResult);
  if (!hasCurrentReviewedProcedure) v.blockers.push('A same-engagement audit procedure result with an independent current-generation review is not linked.');
  await authorizeEvidence(actor, engagementId, clientId, db);
  const review = await db.accountingEvidenceAction.findFirst({ where: { firmId: actor.firmId, clientId, engagementId,
    kind, evidenceId: id, action: 'REVIEW' }, select: { actorId: true, createdAt: true, decision: true, reason: true, evidenceReference: true } });
  const details = v.details.map(d => {
    if (!review) return d;
    if (d.key === 'CONCLUSION' || d.key === 'DISPOSITION' || (kind === 'JOURNAL_RISK' && !v.source.retainedDigest && d.key === 'EXPLANATION'))
      return { ...d, value: review.reason };
    if (kind === 'JOURNAL_RISK' && !v.source.retainedDigest && d.key === 'CORROBORATION') return { ...d, value: review.evidenceReference };
    return d;
  });
  if (review && kind === 'JOURNAL_RISK' && v.source.retainedDigest)
    details.push({ key: 'ESCALATION_REFERENCE', label: 'Escalation evidence reference', value: review.evidenceReference });
  return { ...v, details, status: review?.decision ?? v.status, reviewedByUserId: review?.actorId ?? v.reviewedByUserId,
    reviewedAt: review?.createdAt ?? v.reviewedAt, links: all.slice(page * 25, (page + 1) * 25), linkCount: all.length,
    hasMore: all.length > (page + 1) * 25, hasCurrentReviewedProcedure, reviewBasis: digest({ basis: v.reviewBasis, complete, stages: advanced.length ? advanced : undefined, review }) };
}

export async function procedureResults(actor: StaffSessionActor, kind: string, id: string, raw: unknown = '0', db: Database.TransactionClient = root) {
  if (typeof raw !== 'string' || !/^(?:[0-9]|1[0-9])$/.test(raw))
    throw new UiError(400, 'accounting.reconciliation-rejected', 'Choose a bounded procedure page.');
  const page = Number(raw);
  const view = await inspectAnalysis(actor, kind, id, '0', db);
  const { clientId, engagementId, currentGeneration, reviewBasis } = view;
  const select = () => eligibleResults(db, actor, kind, id, view);
  const eligible = await select();
  if (eligible.length > 500) throw blocked('The eligible result set exceeds the supported selection bound.');
  const rows = eligible.slice(page * 25, (page + 1) * 25).map(r => ({
    resultId: r.id, workpaperId: r.workpaperId, procedureId: r.procedureId, procedureCode: r.procedureCode,
    status: r.status, revision: r.revision, inputGeneration: currentGeneration, currentIndependentReview: independent(r),
    alreadyLinked: r.alreadyLinked, resultBasis: resultBasis(actor, kind, id, r) }));
  if ((await inspectAnalysis(actor, kind, id, '0', db)).reviewBasis !== reviewBasis || digest(eligible) !== digest(await select()))
    throw new UiError(409, 'revision.stale', 'The evidence or eligible result set changed during selection.');
  await authorizeEvidence(actor, engagementId, clientId, db);
  return { kind, evidenceId: id, reviewBasis, page, count: eligible.length, hasMore: eligible.length > (page + 1) * 25, rows };
}

export function resultBasis(actor: StaffSessionActor, kind: string, id: string, r: unknown) {
  return digest({ actor: actor.userId, epoch: actor.generation, kind, id, r });
}

export function eligibleResults(db: Database.TransactionClient, actor: StaffSessionActor, kind: string, id: string,
  view: Awaited<ReturnType<typeof inspectAnalysis>>) {
  const { clientId, engagementId, currentGeneration } = view;
  return db.$queryRaw<(RetainedProcedureResult & { procedureCode: string; alreadyLinked: boolean })[]>`
    SELECT r.*, p."procedureCode", EXISTS (
      SELECT 1 FROM "RetainedAccountingLink" l WHERE l."resultId" = r.id AND l."evidenceKind" = ${kind}
      AND l."evidenceId" = ${id}::uuid
    ) AS "alreadyLinked"
    FROM "RetainedProcedureResult" r JOIN "RetainedWorkpaper" w ON w.id = r."workpaperId" AND w."procedureId" = r."procedureId"
    JOIN "CurrentAuditProcedure" p ON p.id = w."procedureId"
    WHERE p."firmId" = ${actor.firmId}::uuid AND p."clientId" = ${clientId}::uuid AND p."engagementId" = ${engagementId}::uuid
      AND r."inputGeneration" = ${currentGeneration} AND r.status IN ('SUBMITTED','REVIEWED')
      AND NOT p."workpaperSubmitted" AND p.status = r.status AND p."currentResultRevision" = r.revision ORDER BY r.id LIMIT 501`;
}

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, conflict, denied } from './period-journal.js';
import { lockPeriodWork } from './period-ui.js';
import { eligibleResults, inspectAnalysis, resultBasis } from './procedure-links.js';
import { authorizeEvidence } from './specialist-inspection.js';
import { valuationHash, valuationId } from './valuation-calculation.js';

type Tx = Prisma.TransactionClient;
type View = Awaited<ReturnType<typeof inspectAnalysis>>;
const invalid = (message: string) => new UiError(400, 'accounting.reconciliation-rejected', message);
const stale = () => new UiError(409, 'revision.stale', 'Refresh the evidence and preview its current basis before writing.');
const common = { requestId: valuationId, reviewBasis: valuationHash, reviewed: z.boolean().default(false),
  reason: z.string().max(4000).refine(v => !!v.trim()), evidenceReference: z.string().max(2000).refine(v => !!v.trim()) };
const command = z.discriminatedUnion('action', [
  z.strictObject({ ...common, action: z.literal('LINK'), resultId: valuationId, resultBasis: valuationHash, decision: z.literal('') }),
  z.strictObject({ ...common, action: z.literal('REVIEW'), resultId: z.null(), resultBasis: z.null(),
    decision: z.enum(['APPROVED', 'CHANGES_REQUIRED', 'REJECTED', 'ESCALATED']) }),
]);
const receipt = { id: true, requestId: true, requestHash: true, kind: true, evidenceId: true, action: true, actorId: true,
  resultId: true, linkId: true, decision: true, reason: true, evidenceReference: true, createdAt: true } as const;

async function permissions(tx: Tx, actor: Actor, v: View) {
  const { clientId, engagementId, periodId } = v;
  const scope = { firmId: actor.firmId, clientId, engagementId };
  const open = { in: ['ACTIVE', 'DRAFT'] };
  const source = v.source.reconciliationId
    ? await tx.retainedReconciliation.findFirstOrThrow({ where: { ...scope, periodId, id: v.source.reconciliationId }, select: { bookId: true } })
    : v.kind === 'JOURNAL_RISK' && v.source.id
      ? await tx.clientLedgerBatch.findFirstOrThrow({ where: { ...scope, periodId, id: v.source.id }, select: { bookId: true } }) : null;
  const period = { firmId: actor.firmId, clientId, status: open };
  const mutable = !!await tx.clientReportingPeriod.count({ where: { ...period, id: periodId } }) &&
    (!source?.bookId || !!await tx.clientReportingBook.count({ where: { ...period, periodId, id: source.bookId } })) &&
    !await tx.engagementHold.count({ where: { ...scope, releasedAt: null } });
  const reviewer = await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope);
  const canLink = mutable && !v.reviewedAt && v.linkCount < 500;
  const independent = reviewer && mutable && !v.reviewedAt && !!v.createdByUserId && v.createdByUserId !== actor.userId;
  const decisions = !independent ? [] : v.kind === 'JOURNAL_RISK' ? ['ESCALATED'] : !v.inputsCurrent ? [] :
    [...(v.hasCurrentReviewedProcedure ? ['APPROVED'] : []), 'CHANGES_REQUIRED', 'REJECTED'];
  const blockers: string[] = [];
  if (!mutable) blockers.push('The exact reporting period/book is closed or the engagement file is frozen. An approved amendment is required before new actions.');
  if (v.reviewedAt) blockers.push('A human review is already retained. Prepare new evidence instead of overwriting that decision.');
  if (v.kind === 'JOURNAL_RISK') blockers.push(v.source.retainedDigest ?
    'An independently recorded escalation is available. A source-bound indicator does not establish clearance.' :
    'The legacy flag lacks original source digest/generation. Only a human escalation can be recorded; clearance requires new source-bound evidence.');
  else if (!v.inputsCurrent) blockers.push(...v.blockers);
  if (!v.hasCurrentReviewedProcedure) blockers.push('Approval requires a linked independently reviewed current procedure result.');
  if (!independent && !v.reviewedAt) blockers.push('Review requires an authorized reviewer other than the evidence preparer.');
  return { scope, mutable, reviewer, canLink, canReview: decisions.length > 0, decisions, blockers: [...new Set(blockers)] };
}

export async function evidenceState(actor: Actor, kind: string, id: string, raw: unknown = '0') {
  if (typeof raw !== 'string' || !/^(?:[0-9]|[123][0-9])$/.test(raw)) throw invalid('Choose a bounded history page.');
  const page = Number(raw);
  const v = await inspectAnalysis(actor, kind, id);
  const { scope, canLink, canReview, decisions, blockers } = await permissions(db, actor, v);
  const history = await db.accountingEvidenceAction.findMany({ where: { ...scope, kind, evidenceId: id }, select: receipt,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1001 });
  if (history.length > 1000) throw blocked('The retained history exceeds the interactive bound.');
  if ((await inspectAnalysis(actor, kind, id)).reviewBasis !== v.reviewBasis) throw stale();
  return { kind, evidenceId: id, reviewBasis: v.reviewBasis, canLink, canReview, decisions, blockers,
    page, count: history.length, hasMore: history.length > (page + 1) * 25, history: history.slice(page * 25, (page + 1) * 25) };
}

async function prior(tx: Tx, actor: Actor, kind: string, id: string, requestId: string, requestHash: string) {
  const row = await tx.accountingEvidenceAction.findUnique({ where: { firmId_actorId_requestId: {
    firmId: actor.firmId, actorId: actor.userId, requestId } }, select: receipt });
  if (row && (row.kind !== kind || row.evidenceId !== id || row.requestHash !== requestHash)) throw conflict();
  return row;
}

export async function evidenceLookup(actor: Actor, kind: string, id: string, requestId: string, hash: string) {
  if (!valuationId.safeParse(requestId).success || !valuationHash.safeParse(hash).success) throw invalid('Use the exact retained request reference.');
  const view = await inspectAnalysis(actor, kind, id);
  const saved = await prior(db, actor, kind, id, requestId, hash);
  await authorizeEvidence(actor, view.engagementId, view.clientId);
  return { found: !!saved, receipt: saved };
}

export async function evidenceCommand(actor: Actor, kind: string, id: string, body: unknown, save: boolean) {
  const parsed = command.safeParse(body);
  if (!parsed.success || (save && !parsed.data.reviewed)) throw invalid(save ? 'Preview and explicitly confirm this exact action.' :
    'Use a supported exact intent, reason and evidence reference.');
  const r = parsed.data;
  if (kind === 'JOURNAL_RISK' && r.reason.trim().length > 2000) throw invalid('A retained journal-risk disposition is bounded to 2000 characters.');
  const { firmId, userId: actorId } = actor;
  const epoch = Number(actor.generation);
  if (!Number.isSafeInteger(epoch)) throw denied();
  const requestHash = dotnetJsonHash({ FirmId: firmId, UserId: actorId, SessionEpoch: epoch, kind, id, RequestId: r.requestId,
    ReviewBasis: r.reviewBasis, Action: r.action, ResultId: r.resultId, ResultBasis: r.resultBasis, Decision: r.decision,
    Reason: r.reason, EvidenceReference: r.evidenceReference });
  const outside = await inspectAnalysis(actor, kind, id);
  const run = async (tx: Tx) => {
    if (save) await lockPeriodWork(tx, actor, { firmId, clientId: outside.clientId, engagementId: outside.engagementId });
    const v = await inspectAnalysis(actor, kind, id, '0', tx);
    const access = await permissions(tx, actor, v);
    if (save) {
      if (r.action === 'REVIEW' && !access.reviewer) throw denied();
      const previous = await prior(tx, actor, kind, id, r.requestId, requestHash);
      if (previous) return { value: previous };
    }
    if (r.reviewBasis !== v.reviewBasis) throw stale();
    const blockers: string[] = [];
    if (r.action === 'REVIEW') {
      if (!access.decisions.includes(r.decision)) blockers.push('The chosen decision is blocked by authority, retained review, current inputs or procedure review.');
    } else {
      if (!access.canLink) blockers.push('Links cannot be added to reviewed evidence or outside current preparation authority.');
      const results = await eligibleResults(tx, actor, kind, id, v);
      if (results.length > 500) throw blocked('The eligible result set exceeds the supported selection bound.');
      const selected = results.find(x => x.id === r.resultId);
      if (!selected) throw denied();
      if (resultBasis(actor, kind, id, selected) !== r.resultBasis) throw stale();
      if (selected.alreadyLinked) blockers.push('This exact result is already linked. Inspect the retained link instead.');
    }
    if (!save) {
      if ((await inspectAnalysis(actor, kind, id)).reviewBasis !== r.reviewBasis) throw stale();
      return { value: { kind, evidenceId: id, action: r.action, reviewBasis: r.reviewBasis, requestHash,
        canProceed: !blockers.length, blockers } };
    }
    if (blockers.length) throw blocked(blockers[0]!);
    const createdAt = new Date();
    const linkId = r.action === 'LINK' ? randomUUID() : null;
    if (linkId && r.resultId) await tx.retainedAccountingLink.create({ data: { id: linkId, evidenceKind: kind, evidenceId: id,
      resultId: r.resultId, linkedByUserId: actorId, linkedAt: createdAt } });
    const saved = await tx.accountingEvidenceAction.create({ data: { ...access.scope, id: randomUUID(), kind, evidenceId: id,
      actorId, actorEpoch: actor.generation, requestId: r.requestId, requestHash, reviewBasis: r.reviewBasis, action: r.action,
      resultId: r.resultId, linkId, decision: r.decision, reason: r.reason.trim(), evidenceReference: r.evidenceReference.trim(),
      beforeJson: JSON.stringify(v), createdAt }, select: receipt });
    const after = await inspectAnalysis(actor, kind, id, '0', tx);
    const final = await permissions(tx, actor, after);
    if (!final.mutable || (r.action === 'REVIEW' && (!final.reviewer || after.reviewedByUserId !== actorId || after.status !== r.decision)) ||
      (linkId && after.linkCount !== v.linkCount + 1)) throw stale();
    await tx.auditEvent.create({ data: { engagementId: v.engagementId, actorId, action: 'ACCOUNTING_EVIDENCE_' + r.action,
      payload: { receiptId: saved.id, requestHash, evidenceId: id, kind, linkId, decision: r.decision, before: v.reviewBasis, after: JSON.stringify(after) } } });
    return { value: saved };
  };
  if (!save) return run(db);
  for (let attempt = 0; ; attempt++) {
    try { return await db.$transaction(run, { isolationLevel: 'Serializable', timeout: 20000 }); }
    catch (error) {
      if (!(error instanceof Error) || !('code' in error) || !['P2034', 'P2002'].includes(String(error.code))) throw error;
      if (attempt >= 2) throw stale();
    }
  }
}

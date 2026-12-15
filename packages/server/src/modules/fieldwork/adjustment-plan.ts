import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AdjustmentPlan, AdjustedSnapshot, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { blocked, denied, digest, journalAccess, source, stale } from './period-journal.js';

type Tx = Prisma.TransactionClient;
const members = z.array(z.object({ journalId: z.uuid(), revision: z.int().positive(), reflectionId: z.uuid(),
  state: z.enum(['NOT_REFLECTED', 'REFLECTED', 'NOT_APPLICABLE']) })).max(100);

function pageIndex(raw: string, maximum = 40) {
  if (!/^(0|[1-9][0-9]{0,4})$/.test(raw) || Number(raw) > maximum) throw blocked('Use a valid bounded journal page.');
  return Number(raw);
}

export async function planQueue(actor: Actor, raw: string) {
  const page = pageIndex(raw, 10000);
  const access = await journalAccess(actor);
  const rows = await db.adjustmentPlan.findMany({ where: { firmId: actor.firmId, engagementId: { in: [...access.keys()] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: page * 25, take: 26,
    select: { id: true, engagementId: true, clientId: true, createdAt: true, decision: { select: { datasetId: true } },
      snapshot: { select: { id: true } } } });
  const current = await journalAccess(actor);
  const items = rows.slice(0, 25).map(r => {
    const engagement = current.get(r.engagementId);
    if (engagement?.clientId !== r.clientId) throw denied();
    return { id: r.id, datasetId: r.decision.datasetId, clientName: engagement.clientName, engagementName: engagement.name,
      status: r.snapshot ? 'Finalized' : 'Draft', createdAt: r.createdAt.toISOString() };
  });
  return { page, items, hasMore: rows.length > 25 };
}

export async function catalogue(tx: Tx, actor: Actor, datasetId: string) {
  const context = await source(tx, actor, datasetId);
  const { scope, decision, value } = context;
  const records = await tx.periodJournalCreation.findMany({ where: { ...scope, journal: { status: 'POSTED' },
    decision: { periodId: value.periodId, currency: value.currency, entity: value.entity, dataset: { bookId: value.bookId } } },
    select: { journalId: true, purpose: true, decisionId: true, journal: { select: { reference: true, version: true } },
      reflections: { take: 1, orderBy: { sequence: 'desc' } } }, take: 1001, orderBy: { journal: { reference: 'asc' } } });
  if (records.length > 1000) throw blocked('This source context exceeds the bounded interactive journal catalogue.');
  const entries = records.map(r => {
    const revision = r.journal.version;
    const reflection = r.decisionId === decision?.id && r.reflections[0]?.revision === revision ? r.reflections[0] : null;
    const reflectionState = reflection?.state ?? 'UNKNOWN';
    const blocker = !['NOT_REFLECTED', 'REFLECTED', 'NOT_APPLICABLE'].includes(reflectionState)
      ? 'An authorized reviewer must resolve unknown or partial source reflection before planning.' : null;
    return { reflection, option: { journalId: r.journalId, journalNumber: r.journal.reference, revision,
      purpose: r.purpose, layer: 'REPORTING', reflectionState, canInclude: !blocker, blocker } };
  });
  const reviewBasis = digest({ source: value.reviewBasis, entries: entries.map(e => [e.option, e.reflection?.id]) });
  return { context, entries, reviewBasis };
}

export async function planOptions(actor: Actor, datasetId: string, raw: string) {
  const page = pageIndex(raw);
  const first = await catalogue(db, actor, datasetId);
  const last = await catalogue(db, actor, datasetId);
  if (first.reviewBasis !== last.reviewBasis) throw stale();
  return { source: last.context.value, reviewBasis: last.reviewBasis, journals: last.entries.slice(page * 25, page * 25 + 25).map(e => e.option),
    page, hasMore: last.entries.length > (page + 1) * 25 };
}

export function planReceipt(row: AdjustmentPlan | Omit<AdjustedSnapshot, 'balances'>, datasetId: string) {
  const { id, actorId, requestId, requestHash, reason, evidenceReference, createdAt } = row;
  const final = 'planId' in row ? row : null;
  return { id, actorId, requestId, requestHash, reason, evidenceReference, createdAt: createdAt.toISOString(), datasetId,
    action: final ? 'FINALIZE' : 'CREATE', status: final ? 'Finalized' : 'Draft', planId: final?.planId ?? row.id,
    resultHash: final?.resultHash ?? null, debits: final?.debits.toFixed(6) ?? null, credits: final?.credits.toFixed(6) ?? null,
    appliedCount: final?.appliedCount ?? null };
}

export async function planRecord(tx: Tx, actor: Actor, id: string) {
  const row = await tx.adjustmentPlan.findFirst({ where: { id, firmId: actor.firmId },
    include: { decision: { select: { datasetId: true } }, snapshot: { omit: { balances: true } } } });
  if (!row) throw denied();
  return row;
}

export async function planHistory(actor: Actor, id: string, raw: string) {
  const page = pageIndex(raw, 10000);
  const row = await planRecord(db, actor, id);
  const { datasetId } = row.decision;
  await source(db, actor, datasetId);
  const items = [planReceipt(row, datasetId)];
  if (row.snapshot) items.unshift(planReceipt(row.snapshot, datasetId));
  return { items: page ? [] : items, page, hasMore: false };
}

export async function planContext(tx: Tx, actor: Actor, id: string) {
  const plan = await planRecord(tx, actor, id);
  const { datasetId } = plan.decision;
  const { context, entries } = await catalogue(tx, actor, datasetId);
  const { value, stateBlocker } = context;
  const journals = members.parse(plan.members).map(m => {
    const entry = entries.find(e => e.option.journalId === m.journalId && e.option.revision === m.revision);
    if (!entry) throw stale();
    const { option, reflection } = entry;
    const { journalNumber, revision: journalRevision, layer, reflectionState, journalId } = option;
    const [classification, reasonCode] = !option.canInclude ? ['BLOCKED', 'reflection.unresolved']
      : reflection?.id !== m.reflectionId || reflectionState !== m.state ? ['BLOCKED', 'reflection.changed-since-plan']
      : reflectionState === 'REFLECTED' ? ['EXCLUDED', 'reflection.already-in-source']
      : reflectionState === 'NOT_APPLICABLE' ? ['EXCLUDED', 'reflection.not-applicable'] : ['ELIGIBLE', ''];
    return { journalNumber, journalRevision, layer, technicalStatus: 'Posted', reflectionState, classification, reasonCode,
      plannedReflectionState: m.state, journalId, evidence: reflection?.evidence ?? '', reviewedByUserId: reflection?.actorId ?? null,
      reviewedAt: reflection?.createdAt.toISOString() ?? null };
  }).sort((a, b) => a.journalNumber < b.journalNumber ? -1 : a.journalNumber > b.journalNumber ? 1 : 0);
  const count = (name: string) => journals.filter(j => j.classification === name).length;
  const blockedCount = count('BLOCKED');
  const blockers = stateBlocker ? [stateBlocker] : [];
  if (blockedCount) blockers.push('Resolve blocked membership and create a replacement plan after a changed reflection decision.');
  // Match System.Text.Json's default escaping and property order in AdjustmentEligibilityQuery.
  const canonical = JSON.stringify(journals.map(j => ({
    JournalNumber: j.journalNumber, JournalRevision: j.journalRevision, Layer: j.layer, TechnicalStatus: j.technicalStatus,
    PlannedReflectionState: j.plannedReflectionState, ReflectionState: j.reflectionState, Classification: j.classification, ReasonCode: j.reasonCode,
  }))).replace(/\\"|[<>&'+`\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(c.length - 1).toString(16).toUpperCase().padStart(4, '0'));
  const membershipDigest = createHash('sha256').update(canonical).digest('hex');
  const final = plan.snapshot;
  const reviewBasis = digest({ source: value.reviewBasis, plan: plan.requestHash, id, journals, membershipDigest, final: final?.id });
  const { clientId, engagementId, periodId, periodCode, periodStart, periodEnd, bookId, bookCode, currency, basis } = value;
  const view = { id, clientId, engagementId, datasetId, sourceRevision: value.datasetRevision, sourceDigest: value.datasetDigest,
    periodId, periodCode, periodStart, periodEnd, bookId, bookCode, basis, currency, status: final ? 'Finalized' : 'Draft',
    createdByUserId: plan.actorId, createdAt: plan.createdAt.toISOString(), resultHash: final?.resultHash ?? null,
    retainedDebits: final?.debits.toFixed(6) ?? '0.000000', retainedCredits: final?.credits.toFixed(6) ?? '0.000000',
    retainedAppliedCount: final?.appliedCount ?? 0, membershipDigest, reviewBasis,
    eligibleCount: count('ELIGIBLE'), excludedCount: count('EXCLUDED'), blockedCount, blockers, journals };
  return { context, view };
}

export async function planReview(actor: Actor, id: string, raw: string) {
  const page = pageIndex(raw);
  const first = await planContext(db, actor, id);
  const { view } = await planContext(db, actor, id);
  if (first.view.reviewBasis !== view.reviewBasis) throw stale();
  return { ...view, journals: view.journals.slice(page * 25, page * 25 + 25), page, hasMore: view.journals.length > (page + 1) * 25 };
}

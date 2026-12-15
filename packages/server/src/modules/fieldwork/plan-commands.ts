import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { lockPeriodWork } from './period-ui.js';
import { blocked, conflict, denied, digest, source, stale } from './period-journal.js';
import { catalogue, planContext, planReceipt, planRecord } from './adjustment-plan.js';
import { calculateAdjustmentPlan } from './adjustment-calculation.js';

type Tx = Prisma.TransactionClient;
type Action = 'CREATE' | 'FINALIZE';
const id = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const required = (length: number) => z.string().max(length).refine(s => !!s.trim() && !s.includes('\0'));
const command = z.object({
  requestId: id, action: z.enum(['CREATE', 'FINALIZE']), reviewBasis: z.string().regex(/^[a-f0-9]{64}$/),
  reason: required(4000), evidenceReference: required(2000), reviewed: z.boolean(),
  journals: z.array(z.object({ journalId: id, revision: z.int().positive() })).max(100),
}).refine(c => (c.action === 'CREATE' || !c.journals.length) && new Set(c.journals.map(j => j.journalId)).size === c.journals.length);
type Intent = z.infer<typeof command>;

function parse(action: Action, body: unknown) {
  const result = command.safeParse(body);
  if (!result.success || result.data.action !== action) throw blocked('Provide exact reviewed context, bounded journal revisions, rationale and evidence.');
  return result.data;
}

const requestDigest = (actor: Actor, target: string, intent: Intent) => digest({ firm: actor.firmId, actor: actor.userId, target,
  ...intent, reviewed: undefined, journals: [...intent.journals].sort((a, b) => a.journalId.localeCompare(b.journalId)) });

export async function calculateFromJournals(tx: Tx, view: { datasetId: string;
  journals: { journalId: string; journalRevision: number; reflectionState: string }[] }) {
  const rows = await tx.periodDatasetRow.findMany({ where: { datasetId: view.datasetId }, take: 20001,
    select: { accountCode: true, amount: true } });
  const selected = view.journals.filter(j => j.reflectionState === 'NOT_REFLECTED');
  const lines = selected.length ? await tx.adjustmentJournalLine.findMany({
    where: { OR: selected.map(j => ({ journalId: j.journalId, draftRevision: j.journalRevision })) },
    orderBy: [{ journalId: 'asc' }, { position: 'asc' }], take: 20001,
    select: { journalId: true, accountCode: true, debit: true, credit: true } }) : [];
  if (lines.length > 20000) throw blocked('Journal lines exceed the interactive calculation limit.');
  return calculateAdjustmentPlan(rows.map(r => ({ accountCode: r.accountCode, amount: r.amount.toFixed(6) })),
    view.journals.map(j => ({ journalId: j.journalId, reflectionState: j.reflectionState,
      lines: lines.filter(l => l.journalId === j.journalId).map(l => ({
        accountCode: l.accountCode, debit: l.debit.toFixed(6), credit: l.credit.toFixed(6),
      })) })));
}

async function preview(tx: Tx, actor: Actor, target: string, intent: Intent) {
  const { action, reviewBasis } = intent;
  const requestHash = requestDigest(actor, target, intent);
  const empty = { debits: null, credits: null, appliedCount: null, resultHash: null };
  if (action === 'CREATE') {
    const c = await catalogue(tx, actor, target);
    if (reviewBasis !== c.reviewBasis) throw stale();
    const selected = intent.journals.map(j => {
      const entry = c.entries.find(e => e.option.journalId === j.journalId && e.option.revision === j.revision);
      if (!entry) throw denied();
      return entry;
    });
    const journals = selected.map(e => e.option);
    const blocker = c.context.value.blocker ?? journals.find(j => !j.canInclude)?.blocker ?? null;
    if ((await catalogue(tx, actor, target)).reviewBasis !== reviewBasis) throw stale();
    const members = selected.map(({ option, reflection }) => ({ journalId: option.journalId,
      revision: option.revision, state: option.reflectionState, reflectionId: reflection?.id ?? null }));
    return { members, calculation: null, value: { action, reviewBasis, requestHash, journals, blocker, canProceed: !blocker, ...empty } };
  }
  const { context, view } = await planContext(tx, actor, target);
  if (reviewBasis !== view.reviewBasis) throw stale();
  const blocker = !context.manage ? 'Current scoped preparer authority is required.' :
    view.status !== 'Draft' ? 'Only a draft plan can be finalized. Retained results require a replacement plan.' : view.blockers[0] ?? null;
  const calculation = blocker ? null : { ...await calculateFromJournals(tx, view), membershipDigest: view.membershipDigest };
  if ((await planContext(tx, actor, target)).view.reviewBasis !== reviewBasis) throw stale();
  const { debits, credits, appliedCount, resultHash } = calculation ?? empty;
  return { members: null, calculation, value: { action, reviewBasis, requestHash, journals: [], blocker, canProceed: !blocker,
    debits, credits, appliedCount, resultHash } };
}

export async function previewPlan(actor: Actor, target: string, action: Action, body: unknown) {
  return { value: (await preview(db, actor, target, parse(action, body))).value };
}

async function lookup(tx: Tx, actor: Actor, target: string, datasetId: string, action: Action, requestId: string, requestHash: string) {
  const where = { firmId: actor.firmId, actorId: actor.userId, requestId };
  const draft = await tx.adjustmentPlan.findFirst({ where, include: { decision: { select: { datasetId: true } } } });
  const final = await tx.adjustedSnapshot.findFirst({ where, omit: { balances: true } });
  const row = draft ?? final;
  if (!row) return null;
  if (row.requestHash !== requestHash || (action === 'CREATE' ? draft?.decision.datasetId !== target : final?.planId !== target)) throw conflict();
  if (row.actorEpoch !== actor.generation) throw stale();
  return planReceipt(row, datasetId);
}

export async function lookupPlan(actor: Actor, target: string, action: Action, requestId: string, hash: string) {
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw blocked('Use the exact pending request identity.');
  const datasetId = action === 'CREATE' ? target : (await planRecord(db, actor, target)).decision.datasetId;
  await source(db, actor, datasetId);
  const receipt = await lookup(db, actor, target, datasetId, action, requestId, hash);
  await source(db, actor, datasetId);
  return { found: !!receipt, receipt };
}

export async function executePlan(actor: Actor, target: string, action: Action, body: unknown) {
  const intent = parse(action, body);
  if (!intent.reviewed) throw blocked('Preview and explicitly review the exact plan command.');
  const datasetId = action === 'CREATE' ? target : (await planRecord(db, actor, target)).decision.datasetId;
  const { scope } = await source(db, actor, datasetId);
  const { requestId, reviewBasis } = intent;
  const requestHash = requestDigest(actor, target, intent);
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, scope);
    const key = `adjustment-plan:${actor.firmId}:${actor.userId}:${requestId}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS locked`;
    const context = await source(tx, actor, datasetId);
    if (!context.manage || !context.decision) throw denied();
    const prior = await lookup(tx, actor, target, datasetId, action, requestId, requestHash);
    if (prior) return { value: prior };
    const proof = await preview(tx, actor, target, intent);
    if (!proof.value.canProceed) throw blocked(proof.value.blocker ?? 'The plan is unavailable.');
    const data = { ...scope, id: randomUUID(), actorId: actor.userId, actorEpoch: actor.generation, requestId,
      requestHash, reviewBasis, reason: intent.reason.trim(), evidenceReference: intent.evidenceReference.trim(), createdAt: new Date() };
    if (!proof.members && !proof.calculation) throw blocked('Calculation unavailable.');
    const row = proof.members ? await tx.adjustmentPlan.create({ data: { ...data, decisionId: context.decision.id, members: proof.members } })
      : await tx.adjustedSnapshot.create({ data: { ...data, planId: target, ...proof.calculation! } });
    const value = planReceipt(row, datasetId);
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId, action: 'ADJUSTMENT_PLAN_' + action,
      payload: { planId: value.planId, datasetId, receiptId: data.id, resultHash: value.resultHash } } });
    if ((await source(tx, actor, datasetId)).value.reviewBasis !== context.value.reviewBasis) throw stale();
    return { value };
  }, { timeout: 20000 });
}

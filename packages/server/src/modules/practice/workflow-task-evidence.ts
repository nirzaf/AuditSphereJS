import { archiveContentState } from '../governance/public.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { denied, lockClient, lockFirm, refusal } from './billing.js';
import { uuidv7 } from '../../platform/uuid.js';
import type { workflowEvidenceChangeInput } from './workflow-tasks-input.js';
import { canManageEngagement, canWorkOnEngagement, type EngagementActor } from './engagement-authority.js';
import { currentTaskMateriality } from './workflow-plan-evidence.js';

type Scope = { firmId: string; clientId: string; engagementId: string };
type Tx = Prisma.TransactionClient;
const MAX_RULES = 500; // One scoped materiality declaration per task, never a partial evaluation.
const zero = '00000000-0000-0000-0000-000000000000';
const incomplete = () => refusal('gate.blocked', 'The task evidence history is incomplete or unsupported. Review the original plan.');

type EvidenceRule = {
  id: string; kind: string; sourceId: string | null; state: string; version: number;
  satisfied: boolean; sourceState: string; message: string; sourceRevision: number | null;
  inputGeneration: number | null; reason: string; occurredAt: string; templateRequirementId: string | null;
  templateRequirementKey: string | null; evaluatedSourceId: string | null;
};

type EffectiveHead = {
  id: string; workflowTaskBindingId: string; workTaskId: string; templateOriginId: string | null;
  templateRequirementId: string | null; ruleKey: string; kind: string; sourceId: string; version: number;
  state: string; taskRevision: bigint; reason: string; occurredAt: Date;
};

/** A withdrawal supersedes the template head; filtering withdrawn heads out of the
 * view would incorrectly bring back the original required rule. */
async function effectiveHeads(tx: Tx, scope: Scope) {
  return tx.$queryRaw<EffectiveHead[]>`
    SELECT id, "workflowTaskBindingId", "workTaskId", "templateOriginId", "templateRequirementId",
      "ruleKey", kind, "sourceId", version, state, "taskRevision", reason, "occurredAt"
    FROM "WorkflowTaskEffectiveEvidenceRule"
    WHERE "firmId" = ${scope.firmId}::uuid AND "clientId" = ${scope.clientId}::uuid
      AND "engagementId" = ${scope.engagementId}::uuid
    LIMIT ${MAX_RULES + 1}`;
}

/** Reconcile the whole bounded origin set, including potentially missing declarations.
 * A receipt, completed task, or once-approved assessment is never an approval cache.
 * The caller owns the scoped read snapshot or the serialized command transaction. */
export async function workflowTaskEvidence(tx: Tx, scope: Scope) {
  const [items, rules, heads] = await Promise.all([
    tx.workflowTaskPlanReceiptItem.findMany({ where: scope, take: MAX_RULES + 1, select: {
      receiptId: true, templateRevisionId: true, templateStepId: true, workflowTaskBindingId: true, workTaskId: true,
      receipt: { select: { pbcDraftsDeferred: true } },
    } }),
    tx.workflowTaskPlanEvidenceRule.findMany({ where: scope, take: MAX_RULES + 1 }),
    effectiveHeads(tx, scope),
  ]);
  if (items.length > MAX_RULES || rules.length > items.length || heads.length > MAX_RULES || heads.length < rules.length) throw incomplete();
  const views = new Map<string, EvidenceRule[]>();
  const unmet = new Set<string>();
  // A typed deferred request contributes a separate unmet prerequisite. It is
  // neither an amendable evidence rule nor a received/accepted document.
  const deferred = new Set(items.filter(i => i.receipt.pbcDraftsDeferred).map(i => i.workflowTaskBindingId));
  function result() {
    const counts = new Map<string, number>();
    for (const id of unmet) counts.set(id, 1);
    for (const id of deferred) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      unmet.add(id);
    }
    return { views, unmet, counts, deferred };
  }
  const revisionIds = [...new Set(items.map(item => item.templateRevisionId))];
  const declarations = revisionIds.length ? await tx.workflowTemplateEvidenceRequirement.findMany({
    where: { firmId: scope.firmId, templateRevisionId: { in: revisionIds } }, take: MAX_RULES + 1,
    select: { id: true, kind: true, requirementKey: true, templateStepId: true, templateRevisionId: true },
  }) : [];
  if (rules.length !== declarations.length) throw incomplete();
  if (!heads.length) return result();
  const requirements = new Map(declarations.map(row => [row.id, row]));
  const origins = new Map(items.map(item => [item.workflowTaskBindingId, item]));
  const pinned = new Map<string, { rule: typeof rules[number]; requirementKey: string }>();
  for (const row of rules) {
    const item = origins.get(row.workflowTaskBindingId), declaration = requirements.get(row.templateRequirementId);
    if (!item || !declaration || item.receiptId !== row.receiptId || item.workTaskId !== row.workTaskId ||
        item.templateStepId !== row.templateStepId || item.templateRevisionId !== row.templateRevisionId ||
        declaration.templateStepId !== item.templateStepId || declaration.templateRevisionId !== item.templateRevisionId ||
        declaration.kind !== row.kind || row.kind !== 'CURRENT_MATERIALITY_APPROVED' || row.sourceId !== zero ||
        row.version !== 1 || row.state !== 'REQUIRED' || row.taskRevision !== 2n || pinned.has(row.workflowTaskBindingId))
      throw incomplete();
    requirements.delete(declaration.id);
    pinned.set(row.workflowTaskBindingId, { rule: row, requirementKey: declaration.requirementKey });
  }
  if (requirements.size) throw incomplete();
  const current = await currentTaskMateriality(tx, scope);
  for (const row of heads) {
    const origin = pinned.get(row.workflowTaskBindingId);
    if (views.has(row.workflowTaskBindingId) || row.kind !== 'CURRENT_MATERIALITY_APPROVED' || row.sourceId !== zero ||
        (row.state !== 'REQUIRED' && row.state !== 'WITHDRAWN') || row.version < 1 ||
        (origin?.rule.id ?? null) !== row.templateOriginId ||
        (origin?.rule.templateRequirementId ?? null) !== row.templateRequirementId ||
        (origin && (origin.rule.workTaskId !== row.workTaskId || origin.rule.ruleKey !== row.ruleKey ||
          (row.version === 1 && origin.rule.id !== row.id)))) throw incomplete();
    pinned.delete(row.workflowTaskBindingId);
    if (row.state === 'REQUIRED' && !current.satisfied) unmet.add(row.workflowTaskBindingId);
    views.set(row.workflowTaskBindingId, [{
      id: row.id, kind: row.kind, sourceId: null, state: row.state, version: row.version,
      satisfied: current.satisfied, sourceState: current.sourceState, message: current.message,
      sourceRevision: current.sourceRevision, inputGeneration: current.inputGeneration,
      reason: row.reason, occurredAt: row.occurredAt.toISOString(),
      templateRequirementId: row.templateRequirementId, templateRequirementKey: origin?.requirementKey ?? null,
      evaluatedSourceId: current.sourceId,
    }]);
  }
  if (pinned.size) throw incomplete();
  return result();
}

async function taskScope(tx: Tx, actor: EngagementActor, engagementId: string, taskId: string, managerOnly = false) {
  const row = await tx.workflowTaskBinding.findFirst({
    where: { firmId: actor.firmId, engagementId, workTaskId: taskId },
    select: { id: true, clientId: true, revision: true },
  });
  if (!row) throw denied();
  const scope = { firmId: actor.firmId, clientId: row.clientId, engagementId };
  const manager = await canManageEngagement(tx, actor, scope);
  if (managerOnly ? !manager : !await canWorkOnEngagement(tx, actor, scope)) throw denied();
  const task = await tx.workTask.findFirst({ where: { ...scope, id: taskId }, select: { status: true } });
  if (!task) throw denied();
  const canManage = manager && (task.status === 'OPEN' || task.status === 'IN_PROGRESS') &&
    await archiveContentState(tx, scope) === 'WRITABLE';
  if (row.revision < 1n || row.revision > BigInt(Number.MAX_SAFE_INTEGER)) throw incomplete();
  return { scope, bindingId: row.id, revision: row.revision, canManage };
}

/** Source WorkflowTaskEvidenceQuery.GetAsync: reauthorize independently after evaluating live evidence. */
export async function workflowEvidenceWorkspace(actor: EngagementActor, engagementId: string, taskId: string) {
  const result = await db.$transaction(async tx => {
    const selected = await taskScope(tx, actor, engagementId, taskId);
    const evaluated = await workflowTaskEvidence(tx, selected.scope);
    return { ...selected, rules: evaluated.views.get(selected.bindingId) ?? [] };
  }, { isolationLevel: 'RepeatableRead' });
  const current = await db.$transaction(tx => taskScope(tx, actor, engagementId, taskId), { isolationLevel: 'RepeatableRead' });
  if (current.scope.clientId !== result.scope.clientId || current.bindingId !== result.bindingId) throw denied();
  if (current.revision !== result.revision) throw refusal('revision.stale', 'The selected task changed. Review the latest evidence.');
  return { engagementId, taskId, taskRevision: Number(result.revision), canManage: result.canManage && current.canManage, rules: result.rules };
}

type History = {
  id: string; engagementId: string; workTaskId: string; workflowTaskBindingId: string;
  idempotencyKey: string; requestDigest: string; taskRevision: bigint;
};

async function authoredChange(tx: Tx, actor: EngagementActor, idempotencyKey: string) {
  const where = { firmId: actor.firmId, actorUserId: actor.userId, idempotencyKey };
  const select = { id: true, engagementId: true, workTaskId: true, workflowTaskBindingId: true,
    idempotencyKey: true, taskRevision: true, requestDigest: true };
  // The private trigger-managed registry enforces one identity across both stores;
  // the API only reads individually authorized history, not its owner-only key table.
  const [origin, amendment] = await Promise.all([
    tx.workflowTaskPlanEvidenceRule.findFirst({ where, select }),
    tx.workflowTaskEvidenceAmendment.findFirst({ where, select }),
  ]);
  if (origin && amendment) throw incomplete();
  return amendment ?? origin;
}

function receipt(row: History) {
  return { engagementId: row.engagementId, taskId: row.workTaskId, idempotencyKey: row.idempotencyKey,
    ruleRevisionId: row.id, taskRevision: Number(row.taskRevision) };
}

export async function workflowEvidenceReceipt(actor: EngagementActor, engagementId: string, taskId: string, key: string) {
  const result = await db.$transaction(async tx => {
    const selected = await taskScope(tx, actor, engagementId, taskId, true);
    const row = await authoredChange(tx, actor, key);
    if (!row || row.workflowTaskBindingId !== selected.bindingId || row.workTaskId !== taskId || row.engagementId !== engagementId)
      throw refusal('gate.blocked', 'No saved change receipt was found. Keep the request key and review the task before another action.');
    return row;
  }, { isolationLevel: 'RepeatableRead' });
  const current = await db.$transaction(tx => taskScope(tx, actor, engagementId, taskId, true), { isolationLevel: 'RepeatableRead' });
  if (current.bindingId !== result.workflowTaskBindingId) throw denied();
  return receipt(result);
}

const protectedState = (message: string) => refusal('protected-state.denied', message);

/** Source PracticeTimeService.ChangeWorkflowEvidenceAsync. A rule edit never
 * changes materiality, its approval, the template, or a prior task completion. */
export async function changeWorkflowEvidence(actor: EngagementActor, engagementId: string, taskId: string,
  request: ReturnType<typeof workflowEvidenceChangeInput>) {
  const { reason, required, idempotencyKey, expectedRevision, kind } = request;
  return db.$transaction(async tx => {
    const { firmId } = actor;
    await lockFirm(tx, firmId);
    const engagement = (await tx.$queryRaw<{ clientId: string }[]>`
      SELECT "clientId" FROM "Engagement" WHERE "firmId" = ${firmId}::uuid AND id = ${engagementId}::uuid FOR UPDATE`)[0];
    if (!engagement) throw denied();
    const scope = { firmId, clientId: engagement.clientId, engagementId };
    await lockClient(tx, firmId, scope.clientId);
    if (!await canManageEngagement(tx, actor, scope)) throw denied();
    await tx.$queryRaw`SELECT id FROM "WorkTask" WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${scope.clientId}::uuid
      AND "engagementId" = ${engagementId}::uuid AND id = ${taskId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "WorkflowTaskBinding" WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${scope.clientId}::uuid
      AND "engagementId" = ${engagementId}::uuid AND "workTaskId" = ${taskId}::uuid FOR UPDATE`;
    const binding = await taskScope(tx, actor, engagementId, taskId, true);
    if (binding.scope.clientId !== scope.clientId) throw denied();
    const requestDigest = dotnetJsonHash({
      engagementId, taskId, Kind: kind, SourceId: null, Required: required, reason, ExpectedRevision: expectedRevision,
    });
    const replay = await authoredChange(tx, actor, idempotencyKey);
    if (replay) {
      if (replay.workflowTaskBindingId !== binding.bindingId || replay.requestDigest !== requestDigest)
        throw refusal('idempotency.conflict', 'This evidence change key was used for different reviewed content.');
      return receipt(replay);
    }
    if (binding.revision !== BigInt(expectedRevision))
      throw refusal('revision.stale', 'The task changed. Refresh and review its prerequisites again.');
    if (!binding.canManage) throw protectedState('Prerequisites cannot be changed for a closed task or read-only archive.');
    if (expectedRevision === Number.MAX_SAFE_INTEGER) throw protectedState('The task revision cannot advance further.');
    const heads = await effectiveHeads(tx, scope);
    const previous = heads.find(row => row.workflowTaskBindingId === binding.bindingId);
    if (heads.length > MAX_RULES || (!previous && heads.length >= MAX_RULES)) throw incomplete();
    if (!previous && !required) throw refusal('gate.blocked', 'Only an existing rule can be withdrawn.');
    if (previous && (previous.workTaskId !== taskId || previous.kind !== kind || previous.sourceId !== zero))
      throw incomplete();
    const state = required ? 'REQUIRED' : 'WITHDRAWN';
    if (previous?.state === state || previous?.version === 2_147_483_647)
      throw protectedState('This prerequisite already has the requested state or cannot advance further.');
    if (previous?.ruleKey === idempotencyKey) throw refusal('request.invalid', 'Use a fresh request key.');
    const id = uuidv7(), activityId = uuidv7(), occurredAt = new Date();
    const taskRevision = binding.revision + 1n;
    const identity = { ...scope, workTaskId: taskId, workflowTaskBindingId: binding.bindingId, actorUserId: actor.userId, taskRevision, occurredAt };
    await tx.workflowTaskBinding.update({ where: { id: binding.bindingId }, data: { revision: taskRevision } });
    await tx.workflowTaskActivity.create({ data: { ...identity, id: activityId, kind: 'TASK_EVIDENCE_RULE_CHANGED' } });
    const amendment = await tx.workflowTaskEvidenceAmendment.create({ data: {
      ...identity, id, activityId, templateOriginId: previous?.templateOriginId ?? null,
      ruleKey: previous?.ruleKey ?? uuidv7(), kind, sourceId: zero, version: (previous?.version ?? 0) + 1,
      state, idempotencyKey, requestDigest, reason,
    } });
    if (!await canManageEngagement(tx, actor, scope)) throw denied();
    return receipt(amendment);
  });
}

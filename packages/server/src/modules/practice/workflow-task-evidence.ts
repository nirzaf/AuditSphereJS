import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { denied, refusal } from './billing.js';
import { canWorkOnEngagement, type EngagementActor } from './engagement-authority.js';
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

/** Reconcile the whole bounded origin set, including potentially missing declarations.
 * A receipt, completed task, or once-approved assessment is never an approval cache.
 * The caller owns the scoped read snapshot or the serialized command transaction. */
export async function workflowTaskEvidence(tx: Tx, scope: Scope) {
  const [items, rules] = await Promise.all([
    tx.workflowTaskPlanReceiptItem.findMany({ where: scope, take: MAX_RULES + 1, select: {
      receiptId: true, templateRevisionId: true, templateStepId: true, workflowTaskBindingId: true, workTaskId: true,
    } }),
    tx.workflowTaskPlanEvidenceRule.findMany({ where: scope, take: MAX_RULES + 1 }),
  ]);
  if (items.length > MAX_RULES || rules.length > items.length) throw incomplete();
  const views = new Map<string, EvidenceRule[]>();
  const unmet = new Set<string>();
  const revisionIds = [...new Set(items.map(item => item.templateRevisionId))];
  const declarations = revisionIds.length ? await tx.workflowTemplateEvidenceRequirement.findMany({
    where: { firmId: scope.firmId, templateRevisionId: { in: revisionIds } }, take: MAX_RULES + 1,
    select: { id: true, kind: true, requirementKey: true, templateStepId: true, templateRevisionId: true },
  }) : [];
  if (rules.length !== declarations.length) throw incomplete();
  if (!rules.length) return { views, unmet };
  const requirements = new Map(declarations.map(row => [row.id, row]));
  const origins = new Map(items.map(item => [item.workflowTaskBindingId, item]));
  const current = await currentTaskMateriality(tx, scope);
  for (const row of rules) {
    const item = origins.get(row.workflowTaskBindingId), declaration = requirements.get(row.templateRequirementId);
    if (!item || !declaration || item.receiptId !== row.receiptId || item.workTaskId !== row.workTaskId ||
        item.templateStepId !== row.templateStepId || item.templateRevisionId !== row.templateRevisionId ||
        declaration.templateStepId !== item.templateStepId || declaration.templateRevisionId !== item.templateRevisionId ||
        declaration.kind !== row.kind || row.kind !== 'CURRENT_MATERIALITY_APPROVED' || row.sourceId !== zero ||
        row.version !== 1 || row.state !== 'REQUIRED' || row.taskRevision !== 2n || views.has(row.workflowTaskBindingId))
      throw incomplete();
    requirements.delete(declaration.id);
    if (!current.satisfied) unmet.add(row.workflowTaskBindingId);
    views.set(row.workflowTaskBindingId, [{
      id: row.id, kind: row.kind, sourceId: null, state: row.state, version: row.version,
      satisfied: current.satisfied, sourceState: current.sourceState, message: current.message,
      sourceRevision: current.sourceRevision, inputGeneration: current.inputGeneration,
      reason: row.reason, occurredAt: row.occurredAt.toISOString(),
      templateRequirementId: declaration.id, templateRequirementKey: declaration.requirementKey,
      evaluatedSourceId: current.sourceId,
    }]);
  }
  if (requirements.size) throw incomplete();
  return { views, unmet };
}

async function taskScope(tx: Tx, actor: EngagementActor, engagementId: string, taskId: string) {
  const row = await tx.workflowTaskBinding.findFirst({
    where: { firmId: actor.firmId, engagementId, workTaskId: taskId },
    select: { id: true, clientId: true, revision: true },
  });
  if (!row) throw denied();
  const scope = { firmId: actor.firmId, clientId: row.clientId, engagementId };
  if (!await canWorkOnEngagement(tx, actor, scope) || !await tx.workTask.findFirst({
    where: { ...scope, id: taskId }, select: { id: true },
  })) throw denied();
  if (row.revision < 1n || row.revision > BigInt(Number.MAX_SAFE_INTEGER)) throw incomplete();
  return { scope, bindingId: row.id, revision: row.revision };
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
  return { engagementId, taskId, taskRevision: Number(result.revision), canManage: false, rules: result.rules };
}

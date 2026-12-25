import type { Prisma } from '../../generated/prisma/client.js';
import { workflowTaskEvidence } from './workflow-task-evidence.js';
import { calculateEngagementProgress, type ProgressFact } from './engagement-progress-calculator.js';
import { closedTasks, currentCompletedBindings, effectiveEdges, hasCycle, MAX_EDGES, MAX_TASKS } from './workflow-dependencies.js';

type Scope = { firmId: string; clientId: string; engagementId: string };
type Tx = Prisma.TransactionClient;
const day = (value: Date) => value.toISOString().slice(0, 10);

/**
 * The caller supplies authorized work or progress scope within one repeatable-read transaction.
 * A native manual task or exact receipt-bound native template task is supported. Neither permits
 * unproven template evidence, professional N/A, linked PBC or rework. Unknown binding origins, mixed
 * retained tasks, and incomplete plans or dependency graphs do not produce progress figures.
 */
export async function nativeWorkflowFacts(tx: Tx, scope: Scope) {
  const { firmId, engagementId } = scope;
  const tasks = await tx.workTask.findMany({
    where: scope, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: MAX_TASKS + 1,
    select: { id: true, status: true, phase: true, title: true, dueDate: true, assigneeUserId: true, createdAt: true,
      mappingVersionId: true, fsliCode: true, completedAt: true },
  });
  if (tasks.length > MAX_TASKS) return null;
  const taskById = new Map(tasks.map(task => [task.id, task]));
  // A binding FK to a work task is firm-scoped, not engagement-scoped. Include both directions
  // so a mismatched binding cannot cause an apparently unbound task (or an omitted commitment).
  const [bindings, creation, retained, edges, receipts, items] = await Promise.all([
    tx.workflowTaskBinding.findMany({
      where: { firmId, OR: [{ engagementId }, { workTaskId: { in: [...taskById.keys()] } }] }, take: MAX_TASKS + 1,
      select: { id: true, clientId: true, engagementId: true, workTaskId: true, phase: true, ordinal: true,
        sourceKey: true, generation: true, assignmentSource: true, assigneeUserIdSnapshot: true, dueDatePolicy: true,
        requiredTask: true, createdAt: true, createdByUserId: true, heldAt: true, holdReason: true, revision: true, assignedRole: true, plannedEffortMinutes: true },
    }),
    tx.workflowTaskActivity.findMany({ where: { ...scope, kind: 'TASK_CREATED' }, take: MAX_TASKS + 1,
      select: { workflowTaskBindingId: true, workTaskId: true, actorUserId: true, taskRevision: true, occurredAt: true } }),
    tx.retainedPeriodTask.findFirst({ where: scope, select: { id: true } }),
    effectiveEdges(tx, firmId, engagementId),
    tx.workflowTaskPlanReceipt.findMany({ where: scope, take: MAX_TASKS + 1,
      select: { id: true, templateId: true, templateRevisionId: true, templateVersion: true, createdByUserId: true, taskCount: true, pbcDraftsDeferred: true } }),
    tx.workflowTaskPlanReceiptItem.findMany({ where: scope, take: MAX_TASKS + 1,
      select: { receiptId: true, templateRevisionId: true, templateStepId: true, workflowTaskBindingId: true, workTaskId: true, ordinal: true } }),
  ]);
  if (retained || bindings.length > MAX_TASKS || creation.length !== bindings.length || edges.length > MAX_EDGES ||
      receipts.length > MAX_TASKS || items.length > bindings.length || hasCycle(bindings.map(b => b.id), edges)) return null;
  const receiptsById = new Map(receipts.map(receipt => [receipt.id, receipt]));
  const byBinding = new Map(items.map(item => [item.workflowTaskBindingId, item]));
  const byStep = new Map(items.map(item => [item.templateStepId, item]));
  const revisionIds = [...new Set(receipts.map(receipt => receipt.templateRevisionId))];
  if (revisionIds.length !== receipts.length || new Set(receipts.map(receipt => receipt.templateId)).size !== receipts.length ||
      byBinding.size !== items.length || byStep.size !== items.length ||
      items.some(item => !receiptsById.has(item.receiptId))) return null;

  const bindingsById = new Set(bindings.map(binding => binding.id));
  if (items.some(item => !bindingsById.has(item.workflowTaskBindingId))) return null;
  const origins = new Map(creation.map(c => [c.workflowTaskBindingId, c]));
  const nativeTemplateSteps = new Map<string, {
    id: string; templateRevisionId: string; stableKey: string; sortOrder: number; phase: string; title: string;
    requiredTask: boolean; taskGroupName: string | null; dueDateOffsetDays: number | null; estimatedEffortMinutes: number | null;
    suggestedStaffingLevel: string | null; applicabilityCondition: string | null;
  }>();
  if (revisionIds.length) {
    const revisionScope = { firmId, templateRevisionId: { in: revisionIds } };
    const [revisions, steps, dependencies, pins] = await Promise.all([
      tx.workflowTemplateRevision.findMany({ where: { firmId, id: { in: revisionIds }, status: { in: ['PUBLISHED', 'SUPERSEDED'] } },
        select: { id: true, templateId: true, version: true } }),
      tx.workflowTemplateStep.findMany({ where: revisionScope, take: MAX_TASKS + 1,
        orderBy: [{ templateRevisionId: 'asc' }, { sortOrder: 'asc' }, { stableKey: 'asc' }],
        select: { id: true, templateRevisionId: true, stableKey: true, sortOrder: true, phase: true, title: true,
          requiredTask: true, taskGroupName: true, dueDateOffsetDays: true, estimatedEffortMinutes: true, suggestedStaffingLevel: true,
          applicabilityCondition: true, pbcObjective: true, pbcRequestReference: true, pbcEntityScope: true, pbcArea: true,
          pbcRequestedFormat: true, pbcControlTotals: true, pbcConfidentiality: true, pbcAcceptanceCriteria: true } }),
      tx.workflowTemplateDependency.findMany({ where: revisionScope, take: MAX_EDGES + 1 }),
      tx.workflowTaskPlanDependencyPin.findMany({ where: scope, take: MAX_EDGES + 1 }),
    ]);
    if (revisions.length !== receipts.length || steps.length !== items.length ||
        dependencies.length > MAX_EDGES || pins.length !== dependencies.length) return null;
    // Validate immutable template provenance independently of the current graph.
    // A later reviewed withdrawal masks, but never erases, its underlying pin.
    const byEdge = new Map(pins.map(pin => [pin.templateDependencyId, pin]));
    if (byEdge.size !== pins.length) return null;
    for (const edge of dependencies) {
      const pin = byEdge.get(edge.id);
      const from = byStep.get(edge.predecessorStepId), to = byStep.get(edge.successorStepId);
      if (!pin || !from || !to || pin.receiptId !== from.receiptId || pin.receiptId !== to.receiptId ||
          pin.templateRevisionId !== edge.templateRevisionId || from.templateRevisionId !== edge.templateRevisionId ||
          to.templateRevisionId !== edge.templateRevisionId || edge.dependencyType !== 'TASK_COMPLETED' ||
          pin.dependencyType !== edge.dependencyType || pin.predecessorTemplateStepId !== from.templateStepId ||
          pin.successorTemplateStepId !== to.templateStepId || pin.predecessorBindingId !== from.workflowTaskBindingId ||
          pin.successorBindingId !== to.workflowTaskBindingId || pin.createdByUserId !== receiptsById.get(pin.receiptId)?.createdByUserId) return null;
    }
    // A simulation records no exemption, even after independent approval. Only
    // the immutable plan identity belongs in the ordinary required-task graph.
    // Do not consult the proposal, receipt content or mutable simulation policy.
    const conditionalSteps = steps.filter(step => step.applicabilityCondition !== null);
    const links = conditionalSteps.length === 0 ? [] : await tx.nativeSimulatedConditionalTaskPlan.findMany({
      where: scope, take: MAX_TASKS + 1,
      select: { receiptId: true, templateRevisionId: true, templateStepId: true, bindingId: true, workTaskId: true, itemOrdinal: true },
    });
    const attached = new Map(links.map(link => [link.templateStepId, link]));
    const conditionalIds = new Set(conditionalSteps.map(step => step.id));
    if (attached.size !== links.length || links.some(link => !conditionalIds.has(link.templateStepId))) return null;
    const revisionsById = new Map(revisions.map(revision => [revision.id, revision]));
    const perReceipt = new Map<string, number>();
    for (const step of steps) {
      const item = byStep.get(step.id);
      if (!item || step.templateRevisionId !== item.templateRevisionId ||
          step.pbcRequestReference !== null) return null;
      const receipt = receiptsById.get(item.receiptId);
      if (step.applicabilityCondition !== null) {
        const link = attached.get(step.id);
        if (!step.applicabilityCondition.trim() || !step.requiredTask || !receipt || receipt.pbcDraftsDeferred) return null;
        if (link && (receipt.taskCount !== 1 || link.receiptId !== receipt.id ||
            link.templateRevisionId !== item.templateRevisionId || link.bindingId !== item.workflowTaskBindingId ||
            link.workTaskId !== item.workTaskId || link.itemOrdinal !== item.ordinal)) return null;
      }
      if (receipt?.pbcDraftsDeferred) {
        if (receipt.taskCount !== 1 || !step.requiredTask || step.dueDateOffsetDays === null ||
            !step.pbcObjective || !step.pbcArea || !step.pbcEntityScope || !step.pbcRequestedFormat ||
            !step.pbcConfidentiality || !step.pbcAcceptanceCriteria) return null;
      } else if ([step.pbcObjective, step.pbcEntityScope, step.pbcArea, step.pbcRequestedFormat, step.pbcControlTotals,
        step.pbcConfidentiality, step.pbcAcceptanceCriteria].some(field => field !== null)) return null;
      nativeTemplateSteps.set(step.id, step);
      // The receipt is dense; a source step's own sort order need not be.
      const ordinal = (perReceipt.get(item.receiptId) ?? 0) + 1;
      if (item.ordinal !== ordinal) return null;
      perReceipt.set(item.receiptId, ordinal);
    }
    for (const receipt of receipts) {
      const revision = revisionsById.get(receipt.templateRevisionId);
      if (!revision || revision.templateId !== receipt.templateId || revision.version !== receipt.templateVersion ||
          receipt.taskCount < 1 || receipt.taskCount !== perReceipt.get(receipt.id)) return null;
    }
  }
  for (const b of bindings) {
    const origin = origins.get(b.id), task = taskById.get(b.workTaskId);
    if (!task || b.engagementId !== engagementId || b.clientId !== scope.clientId || b.generation !== 1 ||
        task.assigneeUserId !== b.assigneeUserIdSnapshot || !origin || origin.workTaskId !== b.workTaskId ||
        origin.actorUserId !== b.createdByUserId || origin.taskRevision !== 1n ||
        origin.occurredAt.getTime() !== b.createdAt.getTime() || b.createdAt.getTime() !== task.createdAt.getTime()) return null;
    const item = byBinding.get(b.id);
    if (!item) {
      if (!/^MANUAL:[0-9a-f]{32}$/i.test(b.sourceKey) || b.dueDatePolicy !== 'MANUAL' ||
          !['MANUAL', 'MANUAL_REASSIGNMENT'].includes(b.assignmentSource)) return null;
      continue;
    }
    const receipt = receiptsById.get(item.receiptId);
    const step = nativeTemplateSteps.get(item.templateStepId);
    if (!receipt || !step || receipt.templateRevisionId !== item.templateRevisionId || receipt.createdByUserId !== b.createdByUserId ||
        item.workTaskId !== task.id || step.sortOrder !== b.ordinal ||
        b.sourceKey !== ('TEMPLATE:' + receipt.templateRevisionId.replaceAll('-', '') + ':' + step.stableKey) ||
        !['TEMPLATE', 'MANUAL_REASSIGNMENT'].includes(b.assignmentSource) ||
        b.dueDatePolicy !== (step.dueDateOffsetDays === null ? 'MANUAL' : 'TEMPLATE_OFFSET') ||
        b.phase !== step.phase || b.requiredTask !== step.requiredTask || task.title !== step.title ||
        b.assignedRole !== step.suggestedStaffingLevel || b.plannedEffortMinutes !== step.estimatedEffortMinutes ||
        task.mappingVersionId !== null || task.fsliCode !== null) return null;
  }
  const { unmet: incompleteEvidence, counts: evidenceCounts } = await workflowTaskEvidence(tx, scope);
  const closed = await closedTasks(tx, firmId, engagementId);
  const completed = currentCompletedBindings(bindings.filter(b => !incompleteEvidence.has(b.id) && taskById.get(b.workTaskId)?.status === 'COMPLETED')
    .map(b => b.id), edges, closed.notApplicable);
  const unmet = new Map<string, number>();
  for (const { predecessorBindingId, successorBindingId } of edges)
    if (!completed.has(predecessorBindingId)) unmet.set(successorBindingId, (unmet.get(successorBindingId) ?? 0) + 1);
  const bound = new Map(bindings.map(binding => [binding.workTaskId, binding]));
  if (tasks.some(task => !bound.has(task.id) && task.phase !== 'UNASSIGNED')) return null;
  return { tasks, taskById, bindings, bound, byBinding, nativeTemplateSteps, edges, unmet, evidenceCounts, closed };
}

export async function nativeEngagementProgress(tx: Tx, scope: Scope, gateOpen: boolean) {
  const graph = await nativeWorkflowFacts(tx, scope);
  if (!graph) return null;
  const { tasks, bound, unmet, evidenceCounts } = graph;
  const { firmId, engagementId } = scope;
  let unboundOrdinal = 100000;
  const facts: ProgressFact[] = [];
  for (const task of tasks) {
    const b = bound.get(task.id);
    const item = b && graph.byBinding.get(b.id);
    // The immutable template condition describes the task, not a professional N/A decision.
    const applicabilityCondition = (item && graph.nativeTemplateSteps.get(item.templateStepId)?.applicabilityCondition) ?? null;
    facts.push({
      taskId: task.id, title: task.title, phase: b?.phase ?? task.phase, ordinal: b?.ordinal ?? ++unboundOrdinal,
      requirement: b?.requiredTask === false ? 'OPTIONAL' : applicabilityCondition !== null ? 'CONDITIONAL' : 'MANDATORY',
      taskStatus: task.status,
      notApplicableRecorded: !!b && graph.closed.notApplicable.has(b.id), unmetDependencies: b ? unmet.get(b.id) ?? 0 : 0, unmetEvidence: b ? evidenceCounts.get(b.id) ?? 0 : 0,
      waitingForClient: false, rework: false, assigneeUserId: task.assigneeUserId, dueDate: task.dueDate ? day(task.dueDate) : null,
      applicabilityCondition, unmetNotApplicableApprovals: 0, onHold: b?.heldAt != null,
    });
  }
  const figures = calculateEngagementProgress({ kind: 'VERIFIED', facts, gateOpen });
  if (!figures) return null;
  const ids = [...new Set(tasks.flatMap(task => task.assigneeUserId ? [task.assigneeUserId] : []))];
  const names = new Map((ids.length ? await tx.user.findMany({
    where: { id: { in: ids }, grants: { some: { firmId } } }, select: { id: true, displayName: true },
  }) : []).map(user => [user.id, user.displayName]));
  const name = (id: string | null) => id ? names.get(id) ?? null : null;
  const { nextStep, steps, ...counts } = figures;
  return {
    ...counts, responsibleName: name(nextStep?.assigneeUserId ?? null),
    task: nextStep ? {
      action: nextStep.onHold ? 'Review the hold with a Manager, Partner or Administrator: ' + nextStep.title : nextStep.title,
      link: nextStep.onHold ? null : bound.has(nextStep.taskId)
        ? '/app/work?engagementId=' + engagementId + '&taskId=' + nextStep.taskId : '/app/practice/time?taskId=' + nextStep.taskId,
    } : null,
    steps: steps.map(step => ({
      taskId: step.taskId, title: step.title, phase: step.phase, ordinal: step.ordinal, requirement: step.requirement,
      state: step.state, condition: step.condition, assigneeUserId: step.assigneeUserId, assigneeName: name(step.assigneeUserId),
      dueDate: step.dueDate, applicabilityCondition: step.applicabilityCondition,
    })),
  };
}

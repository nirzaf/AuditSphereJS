import type { Prisma } from '../../generated/prisma/client.js';
import { calculateEngagementProgress, type ProgressFact } from './engagement-progress-calculator.js';
import { currentCompletedBindings, effectiveEdges, hasCycle, MAX_EDGES, MAX_TASKS } from './workflow-dependencies.js';

type Scope = { firmId: string; clientId: string; engagementId: string };
type Tx = Prisma.TransactionClient;
const day = (value: Date) => value.toISOString().slice(0, 10);

/**
 * The caller supplies an authorized, scoped lifecycle result from the same repeatable-read transaction.
 * A native manual task has no template rules, professional N/A, linked PBC or rework. Unknown binding
 * origins, mixed retained tasks, or an incomplete dependency graph are not an empty or verified plan.
 */
export async function nativeEngagementProgress(tx: Tx, scope: Scope, gateOpen: boolean) {
  const { firmId, engagementId } = scope;
  const tasks = await tx.workTask.findMany({
    where: scope, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: MAX_TASKS + 1,
    select: { id: true, status: true, phase: true, title: true, dueDate: true, assigneeUserId: true, createdAt: true },
  });
  if (tasks.length > MAX_TASKS) return null;
  const taskById = new Map(tasks.map(task => [task.id, task]));
  // A binding FK to a work task is firm-scoped, not engagement-scoped. Include both directions
  // so a mismatched binding cannot cause an apparently unbound task (or an omitted commitment).
  const [bindings, creation, retained, edges] = await Promise.all([
    tx.workflowTaskBinding.findMany({
      where: { firmId, OR: [{ engagementId }, { workTaskId: { in: [...taskById.keys()] } }] }, take: MAX_TASKS + 1,
      select: { id: true, clientId: true, engagementId: true, workTaskId: true, phase: true, ordinal: true,
        sourceKey: true, generation: true, assignmentSource: true, assigneeUserIdSnapshot: true, dueDatePolicy: true,
        requiredTask: true, createdAt: true, createdByUserId: true, heldAt: true },
    }),
    tx.workflowTaskActivity.findMany({ where: { ...scope, kind: 'TASK_CREATED' }, take: MAX_TASKS + 1,
      select: { workflowTaskBindingId: true, workTaskId: true, actorUserId: true, taskRevision: true, occurredAt: true } }),
    tx.retainedPeriodTask.findFirst({ where: scope, select: { id: true } }),
    effectiveEdges(tx, firmId, engagementId),
  ]);
  if (retained || bindings.length > MAX_TASKS || creation.length !== bindings.length || edges.length > MAX_EDGES ||
      hasCycle(bindings.map(b => b.id), edges)) return null;
  const origins = new Map(creation.map(c => [c.workflowTaskBindingId, c]));
  for (const b of bindings) {
    const origin = origins.get(b.id), task = taskById.get(b.workTaskId);
    if (!task || b.engagementId !== engagementId || b.clientId !== scope.clientId ||
        !/^MANUAL:[0-9a-f]{32}$/i.test(b.sourceKey) || b.generation !== 1 || b.dueDatePolicy !== 'MANUAL' ||
        !['MANUAL', 'MANUAL_REASSIGNMENT'].includes(b.assignmentSource) || task.assigneeUserId !== b.assigneeUserIdSnapshot ||
        !origin || origin.workTaskId !== b.workTaskId || origin.actorUserId !== b.createdByUserId || origin.taskRevision !== 1n ||
        origin.occurredAt.getTime() !== b.createdAt.getTime() || b.createdAt.getTime() !== task.createdAt.getTime()) return null;
  }
  const completed = currentCompletedBindings(bindings.filter(b => taskById.get(b.workTaskId)?.status === 'COMPLETED')
    .map(b => b.id), edges);
  const unmet = new Map<string, number>();
  for (const { predecessorBindingId, successorBindingId } of edges)
    if (!completed.has(predecessorBindingId)) unmet.set(successorBindingId, (unmet.get(successorBindingId) ?? 0) + 1);
  const bound = new Map(bindings.map(binding => [binding.workTaskId, binding]));
  let unboundOrdinal = 100000;
  const facts: ProgressFact[] = [];
  for (const task of tasks) {
    const b = bound.get(task.id);
    if (!b && task.phase !== 'UNASSIGNED') return null;
    facts.push({
      taskId: task.id, title: task.title, phase: b?.phase ?? task.phase, ordinal: b?.ordinal ?? ++unboundOrdinal,
      requirement: b?.requiredTask === false ? 'OPTIONAL' : 'MANDATORY', taskStatus: task.status,
      notApplicableRecorded: false, unmetDependencies: b ? unmet.get(b.id) ?? 0 : 0, unmetEvidence: 0,
      waitingForClient: false, rework: false, assigneeUserId: task.assigneeUserId, dueDate: task.dueDate ? day(task.dueDate) : null,
      applicabilityCondition: null, unmetNotApplicableApprovals: 0, onHold: b?.heldAt != null,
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

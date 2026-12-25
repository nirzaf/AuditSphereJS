import { archiveContentState } from '../governance/public.js';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, lockClient, lockFirm, refusal } from './billing.js';
import { canManageEngagement, canWorkOnEngagement, type EngagementScope } from './engagement-authority.js';
import { workflowTaskEvidence } from './workflow-task-evidence.js';
import { uuidv7 } from '../../platform/uuid.js';
import { trimText } from './resource-planning.js';

/**
 * Engagement workflow task dependencies (source WorkflowTaskDependencyQuery, PracticeTimeService.WorkflowDependencies and
 * the dependency part of WorkflowTaskCurrentnessQuery, docs/parity D-P48). A dependency only controls whether an
 * operational task may be completed or reopened; it never satisfies an audit, commercial or lifecycle gate. Amendments are
 * append-only: each toggles one predecessor edge of one successor task, binds both reviewed task revisions and advances
 * the successor's revision by exactly one. The retained plan pins the initial ordering separately. A first amendment
 * may withdraw a real template pin without rewriting it; subsequent amendments continue toggling the prior head.
 *
 * Authority (D-P46): the source read roles become the workflow-task work authority and the source management roles the
 * workflow-task management authority, both over the engagement.
 */
type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;
export type WorkflowDependencyActor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

export const MAX_TASKS = 500;
export const MAX_EDGES = 4000;
const MAX_REVISION = 9_007_199_254_740_991n;
const MAX_VERSION = 2_147_483_647;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const COMPLETED = 'COMPLETED', CANCELLED = 'CANCELLED';
export const NOT_APPLICABLE = 'TASK_NOT_APPLICABLE';
const GATE = (message: string) => refusal('gate.blocked', message);
const PROTECTED = (message: string) => refusal('protected-state.denied', message);
const GRAPH_BOUND = 'The required task graph exceeds the supported read bound. Refresh after the graph is reviewed.';

export type DependencyEdge = { predecessorBindingId: string; successorBindingId: string };

/** Source WorkflowTaskDependencyQuery.Effective: the required edges of one engagement, bounded. */
export async function effectiveEdges(client: Client, firmId: string, engagementId: string): Promise<DependencyEdge[]> {
  return client.$queryRaw<DependencyEdge[]>`
    SELECT "predecessorBindingId"::text AS "predecessorBindingId", "successorBindingId"::text AS "successorBindingId"
      FROM "WorkflowTaskEffectiveDependency"
     WHERE "firmId" = ${firmId}::uuid AND "engagementId" = ${engagementId}::uuid
     ORDER BY "successorBindingId", "predecessorBindingId"
     LIMIT ${MAX_EDGES + 1}`;
}

/** Source WorkflowTaskDependencyQuery.HasCycle: Kahn's algorithm over the complete vertex set. */
export function hasCycle(vertices: Iterable<string>, edges: Iterable<DependencyEdge>): boolean {
  const degree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const vertex of vertices) { degree.set(vertex, 0); outgoing.set(vertex, []); }
  for (const edge of edges) {
    if (!degree.has(edge.predecessorBindingId) || !degree.has(edge.successorBindingId)) return true;
    degree.set(edge.successorBindingId, degree.get(edge.successorBindingId)! + 1);
    outgoing.get(edge.predecessorBindingId)!.push(edge.successorBindingId);
  }
  const ready = [...degree].filter(([, count]) => count === 0).map(([vertex]) => vertex);
  let visited = 0;
  while (ready.length > 0) {
    const vertex = ready.shift()!;
    visited++;
    for (const next of outgoing.get(vertex)!) {
      const count = degree.get(next)! - 1;
      degree.set(next, count);
      if (count === 0) ready.push(next);
    }
  }
  return visited !== degree.size;
}

/**
 * Source WorkflowTaskCurrentnessQuery.ResolveCurrentCompletedBindings: a completed task is current only while every
 * required predecessor is current, so an incomplete predecessor invalidates its whole downstream chain. No evidence rule
 * or PBC link is ported yet, so a completed task is otherwise current (D-P48).
 */
export function currentCompletedBindings(completed: Iterable<string>, allEdges: DependencyEdge[], notApplicable: ReadonlySet<string> = new Set()): Set<string> {
  // A task that does not apply is settled whatever comes before it.
  const edges = notApplicable.size ? allEdges.filter(edge => !notApplicable.has(edge.successorBindingId)) : allEdges;
  const current = new Set([...completed, ...notApplicable]);
  const dependents = new Map<string, string[]>();
  for (const edge of edges) dependents.set(edge.predecessorBindingId, [...dependents.get(edge.predecessorBindingId) ?? [], edge.successorBindingId]);
  const invalid = [...new Set(edges.map(edge => edge.predecessorBindingId))].filter(id => !current.has(id));
  while (invalid.length > 0) {
    const predecessor = invalid.shift()!;
    for (const successor of dependents.get(predecessor) ?? []) if (current.delete(successor)) invalid.push(successor);
  }
  return current;
}

/**
 * How each cancelled task of the engagement ended at its current revision: the person who cancelled it, or a second person's
 * confirmation that the conditional task does not apply (docs/parity D-P109). Reopening moves the revision on and voids both.
 */
export async function closedTasks(client: Client, firmId: string, engagementId: string) {
  const rows = await client.$queryRaw<{ bindingId: string; kind: string; actorUserId: string }[]>`
    SELECT b.id::text AS "bindingId", a.kind, a."actorUserId"::text AS "actorUserId"
      FROM "WorkflowTaskBinding" b
      JOIN "WorkTask" w ON w."firmId" = b."firmId" AND w.id = b."workTaskId" AND w.status = ${CANCELLED}
      JOIN "WorkflowTaskActivity" a ON a."firmId" = b."firmId" AND a."workflowTaskBindingId" = b.id AND a."taskRevision" = b.revision
     WHERE b."firmId" = ${firmId}::uuid AND b."engagementId" = ${engagementId}::uuid AND a.kind IN ('TASK_CANCELLED', ${NOT_APPLICABLE})
     LIMIT ${MAX_TASKS + 1}`;
  return {
    notApplicable: new Set(rows.filter(row => row.kind === NOT_APPLICABLE).map(row => row.bindingId)),
    cancelledBy: new Map(rows.filter(row => row.kind !== NOT_APPLICABLE).map(row => [row.bindingId, row.actorUserId])),
  };
}

/** Bound tasks of one engagement by ordinal and binding id, at most 500 plus one to detect the bound. */
async function engagementTasks(client: Client, firmId: string, engagementId: string) {
  const bindings = await client.workflowTaskBinding.findMany({
    where: { firmId, engagementId }, orderBy: [{ ordinal: 'asc' }, { id: 'asc' }], take: MAX_TASKS + 1,
    select: { id: true, workTaskId: true, revision: true, clientId: true },
  });
  const tasks = new Map((await client.workTask.findMany({
    where: { firmId, id: { in: bindings.map(binding => binding.workTaskId) } }, select: { id: true, title: true, status: true },
  })).map(task => [task.id, task]));
  return bindings.flatMap(binding => {
    const task = tasks.get(binding.workTaskId);
    return task ? [{ taskId: task.id, bindingId: binding.id, title: task.title, status: task.status, revision: binding.revision, clientId: binding.clientId }] : [];
  });
}

/** Compute the whole engagement closure once. Exact commands and list rows
 * must not disagree about an unmet prerequisite, including a deferred PBC. */
export async function taskPrerequisites(client: Tx, scope: EngagementScope & { firmId: string }) {
  const { firmId, engagementId } = scope;
  const { unmet, counts, deferred } = await workflowTaskEvidence(client, scope);
  const edges = await effectiveEdges(client, firmId, engagementId);
  if (edges.length > MAX_EDGES) throw GATE(GRAPH_BOUND);
  const missing = new Map<string, number>();
  const completedDependents = new Set<string>();
  if (edges.length) {
    const tasks = await engagementTasks(client, firmId, engagementId);
    if (tasks.length > MAX_TASKS) throw GATE(GRAPH_BOUND);
    const bindings = new Set(tasks.map(task => task.bindingId));
    if (edges.some(edge => !bindings.has(edge.predecessorBindingId) || !bindings.has(edge.successorBindingId)))
      throw refusal('revision.stale', 'A required task changed while its prerequisites were read. Refresh before continuing.');
    const completed = new Set(tasks.filter(task => task.status === COMPLETED).map(task => task.bindingId));
    const { notApplicable } = await closedTasks(client, firmId, engagementId);
    const current = currentCompletedBindings([...completed].filter(id => !unmet.has(id)), edges, notApplicable);
    for (const { predecessorBindingId, successorBindingId } of edges) {
      if (!current.has(predecessorBindingId)) missing.set(successorBindingId, (missing.get(successorBindingId) ?? 0) + 1);
      // A dependent's recorded completion still protects it if its own evidence is no longer current.
      if (completed.has(successorBindingId)) completedDependents.add(predecessorBindingId);
    }
  }
  return (bindingId: string) => ({ dependencies: missing.get(bindingId) ?? 0,
    evidence: counts.get(bindingId) ?? 0, pendingPbc: deferred.has(bindingId),
    hasCompletedDependent: completedDependents.has(bindingId) });
}

/** Source reopening check: whether a completed task requires this one. */
export async function hasCompletedDependent(client: Client, firmId: string, engagementId: string, bindingId: string): Promise<boolean> {
  const edges = await effectiveEdges(client, firmId, engagementId);
  if (edges.length > MAX_EDGES) throw GATE(GRAPH_BOUND);
  const successors = edges.filter(edge => edge.predecessorBindingId === bindingId).map(edge => edge.successorBindingId);
  if (successors.length === 0) return false;
  const bindings = await client.workflowTaskBinding.findMany({ where: { firmId, engagementId, id: { in: successors } }, select: { workTaskId: true } });
  return await client.workTask.count({ where: { firmId, id: { in: bindings.map(binding => binding.workTaskId) }, status: COMPLETED } }) > 0;
}

// ---------------------------------------------------------------- reads

/** The latest amendment of each predecessor edge of one successor. */
async function heads(client: Client, firmId: string, scope: EngagementScope, successorBindingId: string) {
  return client.$queryRaw<{ predecessorBindingId: string; required: boolean; version: number; reason: string }[]>`
    SELECT DISTINCT ON ("predecessorBindingId") "predecessorBindingId"::text AS "predecessorBindingId", "required", "version", "reason"
      FROM "WorkflowTaskDependencyRevision"
     WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${scope.clientId}::uuid
       AND "engagementId" = ${scope.engagementId}::uuid AND "successorBindingId" = ${successorBindingId}::uuid
     ORDER BY "predecessorBindingId", "version" DESC
     LIMIT ${MAX_EDGES + 1}`;
}

async function engagementOf(client: Client, actor: WorkflowDependencyActor, engagementId: string) {
  const engagement = await client.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId }, select: { clientId: true } });
  if (!engagement) throw denied();
  return { clientId: engagement.clientId, engagementId };
}

/**
 * Source WorkflowTaskDependencyQuery.GetAsync: the engagement's complete task list and the target task's predecessor
 * references, refused rather than partial past 500 tasks. A withdrawn amendment stays listed with required false.
 */
export async function workflowDependencyWorkspace(actor: WorkflowDependencyActor, engagementId: string, taskId: string) {
  const scope = await engagementOf(db, actor, engagementId);
  if (!await canWorkOnEngagement(db, actor, scope)) throw denied();
  const tasks = await engagementTasks(db, actor.firmId, engagementId);
  if (tasks.length > MAX_TASKS)
    throw GATE('Task ordering supports engagements with at most 500 workflow tasks; no partial graph is editable.');
  const target = tasks.find(task => task.taskId === taskId);
  if (!target) throw denied();
  const [amended, pinned] = await Promise.all([
    heads(db, actor.firmId, scope, target.bindingId),
    db.workflowTaskPlanDependencyPin.findMany({
      where: { firmId: actor.firmId, ...scope, successorBindingId: target.bindingId },
      orderBy: { predecessorBindingId: 'asc' }, take: MAX_EDGES + 1, select: { predecessorBindingId: true },
    }),
  ]);
  if (amended.length > MAX_EDGES) throw GATE('The dependency history exceeds the read bound.');
  if (pinned.length > MAX_EDGES) throw GATE('The dependency graph exceeds the read bound.');
  const byBinding = new Map(tasks.map(task => [task.bindingId, task]));
  const saved = await db.workflowTaskBinding.count({
    where: { firmId: actor.firmId, ...scope, id: target.bindingId, revision: target.revision },
  });
  if ([...amended, ...pinned].some(edge => byBinding.get(edge.predecessorBindingId)?.clientId !== scope.clientId) || saved !== 1)
    throw refusal('revision.stale', 'Task ordering changed while it was read. Refresh the complete graph before reviewing.');
  const manage = await canManageEngagement(db, actor, scope) &&
    await archiveContentState(db, { firmId: actor.firmId, ...scope }) === 'WRITABLE';
  if (!await canWorkOnEngagement(db, actor, scope)) throw denied();
  const covered = new Set(amended.map(head => head.predecessorBindingId));
  return {
    engagementId, taskId, taskRevision: Number(target.revision),
    canManage: manage && target.status !== COMPLETED && target.status !== CANCELLED,
    tasks: tasks.map(task => ({ taskId: task.taskId, bindingId: task.bindingId, title: task.title, status: task.status, revision: Number(task.revision) })),
    references: [
      ...amended.map(head => ({
        predecessorTaskId: byBinding.get(head.predecessorBindingId)!.taskId, required: head.required, version: head.version, reason: head.reason,
      })),
      ...pinned.filter(pin => !covered.has(pin.predecessorBindingId)).map(pin => ({
        predecessorTaskId: byBinding.get(pin.predecessorBindingId)!.taskId, required: true, version: 0, reason: 'Pinned template ordering.',
      })),
    ],
  };
}

/** Source WorkflowTaskDependencyQuery.ReceiptAsync: the caller's own saved change for this exact task and key. */
export async function workflowDependencyReceipt(actor: WorkflowDependencyActor, engagementId: string, taskId: string, key: string) {
  const scope = await engagementOf(db, actor, engagementId);
  if (!await canManageEngagement(db, actor, scope)) throw denied();
  const binding = await db.workflowTaskBinding.findFirst({ where: { firmId: actor.firmId, engagementId, workTaskId: taskId }, select: { id: true } });
  const row = binding && await db.workflowTaskDependencyRevision.findFirst({
    where: { firmId: actor.firmId, engagementId, successorBindingId: binding.id, actorUserId: actor.userId, idempotencyKey: key },
    select: { id: true, taskRevision: true },
  });
  if (!await canManageEngagement(db, actor, scope)) throw denied();
  if (!row) throw GATE('No saved dependency change was found. Keep its recovery key; no change was resent.');
  return { engagementId, taskId, idempotencyKey: key, changeId: row.id, taskRevision: Number(row.taskRevision) };
}

// ---------------------------------------------------------------- command

export type WorkflowDependencyChangeRequest = {
  predecessorTaskId: string; required: boolean; expectedRevision: number; expectedPredecessorRevision: number;
  reason: string | null; idempotencyKey: string;
};

async function lockedTask(tx: Tx, firmId: string, taskId: string) {
  await tx.$queryRaw`SELECT id FROM "WorkTask" WHERE id = ${taskId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  return tx.workTask.findFirst({ where: { id: taskId, firmId }, select: { id: true, status: true, clientId: true, engagementId: true } });
}

async function lockedBinding(tx: Tx, firmId: string, taskId: string) {
  await tx.$queryRaw`SELECT id FROM "WorkflowTaskBinding" WHERE "workTaskId" = ${taskId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  return tx.workflowTaskBinding.findFirst({ where: { workTaskId: taskId, firmId } });
}

/**
 * Source PracticeTimeService.ChangeWorkflowDependencyAsync: a manager requires or withdraws one predecessor of an open
 * task with a reason, against both reviewed task revisions. The firm and engagement locks serialize every edit to the
 * engagement's graph, so opposite-edge races cannot form a cycle. A retry with the same key and content answers the
 * first change; the same key with different content conflicts.
 */
export function changeWorkflowDependency(actor: WorkflowDependencyActor, engagementId: string, taskId: string, request: WorkflowDependencyChangeRequest) {
  const reason = request.reason === null ? null : trimText(request.reason);
  if (request.predecessorTaskId === EMPTY_GUID || request.predecessorTaskId === taskId || request.idempotencyKey === EMPTY_GUID ||
      request.expectedRevision < 1 || request.expectedPredecessorRevision < 1 || reason === null || reason === '' || reason.length > 1000)
    throw refusal('request.invalid', 'Choose a different predecessor and review both task revisions and a reason.');
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const engagement = (await tx.$queryRaw<{ clientId: string }[]>`
      SELECT "clientId"::text AS "clientId" FROM "Engagement" WHERE "firmId" = ${actor.firmId}::uuid AND id = ${engagementId}::uuid FOR UPDATE`)[0];
    if (!engagement) throw denied();
    await lockClient(tx, actor.firmId, engagement.clientId);
    const scope = { clientId: engagement.clientId, engagementId };
    if (!await canManageEngagement(tx, actor, scope)) throw denied();
    const task = await lockedTask(tx, actor.firmId, taskId);
    const predecessorTask = await lockedTask(tx, actor.firmId, request.predecessorTaskId);
    const successor = await lockedBinding(tx, actor.firmId, taskId);
    const predecessor = await lockedBinding(tx, actor.firmId, request.predecessorTaskId);
    if (!task || !predecessorTask || !successor || !predecessor) throw denied();
    if (successor.engagementId !== engagementId || predecessor.engagementId !== engagementId ||
        successor.clientId !== engagement.clientId || predecessor.clientId !== engagement.clientId ||
        task.engagementId !== engagementId || predecessorTask.engagementId !== engagementId ||
        task.clientId !== scope.clientId || predecessorTask.clientId !== scope.clientId) throw denied();
    const digest = dotnetJsonHash({
      engagementId, taskId, PredecessorTaskId: request.predecessorTaskId, Required: request.required,
      ExpectedRevision: request.expectedRevision, ExpectedPredecessorRevision: request.expectedPredecessorRevision, reason,
    });
    const replay = await tx.workflowTaskDependencyRevision.findFirst({
      where: { firmId: actor.firmId, actorUserId: actor.userId, idempotencyKey: request.idempotencyKey },
      select: { id: true, taskRevision: true, requestDigest: true },
    });
    if (replay) {
      if (replay.requestDigest !== digest) throw refusal('idempotency.conflict', 'This dependency key was used for different reviewed content.');
      return { engagementId, taskId, idempotencyKey: request.idempotencyKey, changeId: replay.id, taskRevision: Number(replay.taskRevision) };
    }
    if (await archiveContentState(tx, { firmId: actor.firmId, ...scope }) !== 'WRITABLE')
      throw PROTECTED('Task dependencies cannot be changed in a read-only archive.');
    if (successor.revision !== BigInt(request.expectedRevision) || predecessor.revision !== BigInt(request.expectedPredecessorRevision))
      throw refusal('revision.stale', 'A task changed. Refresh and review both references again.');
    if (task.status === COMPLETED || task.status === CANCELLED || successor.revision >= MAX_REVISION ||
        (request.required && predecessorTask.status === CANCELLED))
      throw PROTECTED('Closed successors and cancelled required predecessors cannot be changed.');
    const nodes = await tx.workflowTaskBinding.findMany({ where: { firmId: actor.firmId, engagementId }, select: { id: true }, take: MAX_TASKS + 1 });
    const edges = await effectiveEdges(tx, actor.firmId, engagementId);
    if (nodes.length > MAX_TASKS || edges.length > MAX_EDGES)
      throw GATE('Task ordering exceeds the supported complete-graph bound; no partial graph was changed.');
    const isEdge = (edge: DependencyEdge) => edge.predecessorBindingId === predecessor.id && edge.successorBindingId === successor.id;
    if (edges.some(isEdge) === request.required) throw PROTECTED('This dependency already has the requested state.');
    const proposed = edges.filter(edge => !isEdge(edge));
    if (request.required) proposed.push({ predecessorBindingId: predecessor.id, successorBindingId: successor.id });
    if (proposed.length > MAX_EDGES || hasCycle(nodes.map(node => node.id), proposed))
      throw GATE('The reviewed dependency would create a cycle or exceed the complete-graph bound.');
    // Pins are version zero and have no amendment receipt. The effective view above
    // authorizes a first withdrawal only for a genuine pin; it records amendment v1.
    const previous = await tx.workflowTaskDependencyRevision.findFirst({
      where: { firmId: actor.firmId, ...scope, successorBindingId: successor.id, predecessorBindingId: predecessor.id },
      orderBy: { version: 'desc' }, select: { version: true },
    });
    if (previous?.version === MAX_VERSION) throw PROTECTED('The dependency version cannot advance further.');
    if (!await canManageEngagement(tx, actor, scope)) throw denied();
    const now = new Date();
    const revision = successor.revision + 1n;
    await tx.workflowTaskBinding.update({ where: { id: successor.id }, data: { revision } });
    const row = await tx.workflowTaskDependencyRevision.create({ data: {
      id: uuidv7(), firmId: actor.firmId, clientId: successor.clientId, engagementId, predecessorBindingId: predecessor.id,
      successorBindingId: successor.id, version: (previous?.version ?? 0) + 1, required: request.required, taskRevision: revision,
      predecessorRevision: predecessor.revision, reason, actorUserId: actor.userId, idempotencyKey: request.idempotencyKey,
      requestDigest: digest, occurredAt: now,
    }, select: { id: true } });
    await tx.workflowTaskActivity.create({ data: {
      id: uuidv7(), firmId: actor.firmId, clientId: successor.clientId, engagementId, workTaskId: task.id,
      workflowTaskBindingId: successor.id, kind: 'TASK_DEPENDENCIES_CHANGED', actorUserId: actor.userId, taskRevision: revision, occurredAt: now,
    } });
    return { engagementId, taskId, idempotencyKey: request.idempotencyKey, changeId: row.id, taskRevision: Number(revision) };
  });
}

import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiEngagementStatus } from '../../platform/ui-scope.js';
import { archiveContentSelection, pendingReleaseCutoffs, projectedArchiveContentState } from '../governance/public.js';
import { BillingRefusal } from './billing.js';
import { covers, engagementScope, workAuthority, type Authority } from './native-work-authority.js';
import { nativeWorkflowFacts } from './engagement-progress-query.js';
import {
  parseWorkflowQueueRequest, projectWorkflowQueue, workflowQueueContext,
  type WorkflowQueueRequest,
} from './workflow-queue-query.js';

type Tx = Prisma.TransactionClient;
const MAX_ENGAGEMENTS = 32;
const MAX_BINDINGS = 2000;
const day = (at: Date) => at.toISOString().slice(0, 10);
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const unsupported = () => new UiError(409, 'workflow.queue-evidence-unsupported',
  'The full authorized task population cannot be verified in this workspace. No partial page or counts were returned.');

// Work grants to an existing firm or client do not depend on starting an engagement.
const hasBroadTaskScope = (a: Authority, clientId: string | null) => a.work.some(g =>
  g.engagementId === null && (clientId === null || g.clientId === null || g.clientId === clientId));

export async function nativeTaskAvailability(actor: StaffSessionActor, at: Date) {
  if (process.env.WORKFLOW_EXPERIENCE_ENABLED !== 'true') return null;
  const unavailable = { nativeTasks: 'not_authorized' as const, expiresAt: Infinity };
  try {
    return await db.$transaction(async tx => {
      const a = await workAuthority(tx, actor, at, unsupported);
      if (!a || (!hasBroadTaskScope(a, null) && !await tx.engagement.findFirst({
        where: { firmId: actor.firmId, ...engagementScope(a.work) }, select: { id: true },
      }))) return unavailable;
      return { nativeTasks: 'available' as const, expiresAt: a.expiresAt };
    }, { isolationLevel: 'RepeatableRead' });
  } catch (error) {
    if (error instanceof UiError && error.getStatus() === 409) return unavailable;
    throw error;
  }
}

async function authorizedCandidates(tx: Tx, firmId: string, request: WorkflowQueueRequest, a: Authority) {
  // A WorkTask can exist only for time entry and need not have a workflow binding.
  // Source queue scope is the binding table. Reject retained workflow rows even
  // if they are the only tasks for a visible engagement.
  const filters = { ...(request.clientFilterId ? { clientId: request.clientFilterId } : {}),
    ...(request.engagementFilterId ? { id: request.engagementFilterId } : {}) };
  const where = { firmId, ...engagementScope(a.work), ...filters };
  if (!await tx.engagement.findFirst({ where, select: { id: true } })) {
    const clientId = request.clientFilterId;
    // An exact selected engagement still requires a matching scoped engagement. A broad grant
    // can report an empty queue only for its own firm or an existing, in-scope selected client.
    if (request.engagementFilterId || !hasBroadTaskScope(a, clientId) ||
        (clientId && !await tx.client.findFirst({ where: { firmId, id: clientId }, select: { id: true } }))) throw denied();
  }
  const firmWide = a.work.some(g => !g.clientId && !g.engagementId);
  const clients = a.work.flatMap(g => g.clientId && !g.engagementId ? [g.clientId] : []);
  const pairs = a.work.flatMap(g => g.clientId && g.engagementId ? [{ clientId: g.clientId, engagementId: g.engagementId }] : []);
  const scope = {
    firmId, ...(firmWide ? {} : { OR: [{ clientId: { in: clients } }, ...pairs] }),
    ...(request.clientFilterId ? { clientId: request.clientFilterId } : {}),
    ...(request.engagementFilterId ? { engagementId: request.engagementFilterId } : {}),
  };
  const [bindings, retained] = await Promise.all([
    tx.workflowTaskBinding.findMany({ where: scope, select: { id: true, clientId: true, engagementId: true }, take: MAX_BINDINGS + 1 }),
    tx.retainedPeriodTask.findFirst({ where: { ...scope, AND: { engagementId: { not: null } } }, select: { id: true } }),
  ]);
  if (retained || bindings.length > MAX_BINDINGS) throw unsupported();
  const ids = [...new Set(bindings.map(b => b.engagementId))];
  if (ids.length > MAX_ENGAGEMENTS) throw unsupported();
  const scoped = await tx.engagement.findMany({ where: { AND: [where, { id: { in: ids } }] },
    select: { id: true, clientId: true, serviceRoute: true, ...archiveContentSelection, periodStart: true, periodEnd: true,
      client: { select: { legalName: true, name: true } } } });
  if (scoped.length !== ids.length || bindings.some(b => !scoped.some(e => e.id === b.engagementId && e.clientId === b.clientId)))
    throw unsupported();
  return { scoped, bindings };
}

async function nativeRows(tx: Tx, actor: StaffSessionActor, request: WorkflowQueueRequest, a: Authority, at: Date) {
  const { scoped, bindings } = await authorizedCandidates(tx, actor.firmId, request, a);
  const cutoffs = await pendingReleaseCutoffs(tx, actor.firmId, scoped);
  const candidates = new Set(bindings.map(b => b.id));
  const result = [];
  for (const e of scoped) {
    if (!e.periodStart || !e.periodEnd || e.periodEnd < e.periodStart || !e.serviceRoute) throw unsupported();
    const pair = { clientId: e.clientId, engagementId: e.id };
    if (!a.work.some(g => covers(g, pair))) throw denied();
    const manage = a.management.some(g => covers(g, pair));
    // Validate *all* commitments, including completed predecessors, before
    // filtering by owner or limiting the page. No guessed evidence counts.
    const facts = await nativeWorkflowFacts(tx, { firmId: actor.firmId, ...pair });
    if (!facts) throw unsupported();
    const { taskById, byBinding, nativeTemplateSteps, edges, unmet, evidenceCounts } = facts;
    const done = new Set(facts.bindings.filter(b => taskById.get(b.workTaskId)?.status === 'COMPLETED').map(b => b.id));
    const completedDependents = new Set(edges.filter(d => done.has(d.successorBindingId)).map(d => d.predecessorBindingId));
    const state = uiEngagementStatus(e.state);
    const writable = projectedArchiveContentState(e, at, cutoffs.get(e.id)) === 'WRITABLE';
    for (const b of facts.bindings) {
      const task = taskById.get(b.workTaskId);
      if (!task || !candidates.delete(b.id) || b.revision < 1n || b.revision > BigInt(Number.MAX_SAFE_INTEGER)) throw unsupported();
      const item = byBinding.get(b.id);
      const step = item ? nativeTemplateSteps.get(item.templateStepId) : null;
      const active = task.status === 'OPEN' || task.status === 'IN_PROGRESS';
      const onHold = b.heldAt !== null;
      const unmetTaskDependencies = unmet.get(b.id) ?? 0;
      const unmetEvidencePrerequisites = evidenceCounts.get(b.id) ?? 0;
      const canAdvance = writable && b.revision < BigInt(Number.MAX_SAFE_INTEGER);
      const canEdit = active && manage && canAdvance;
      result.push({
        taskId: task.id, ...pair, clientName: e.client.legalName ?? e.client.name, engagementServiceRoute: e.serviceRoute,
        engagementPeriod: day(e.periodStart) + ' – ' + day(e.periodEnd), title: task.title, phase: b.phase, ordinal: b.ordinal,
        taskStatus: task.status, assigneeUserId: task.assigneeUserId, dueDate: task.dueDate ? day(task.dueDate) : null,
        mappingVersionId: task.mappingVersionId, fsliCode: task.fsliCode, unmetTaskDependencies, unmetEvidencePrerequisites,
        canComplete: active && canAdvance && !onHold && !unmetTaskDependencies && !unmetEvidencePrerequisites &&
          (task.assigneeUserId === actor.userId || manage),
        canAssign: canEdit, canChangeDueDate: canEdit, canCancel: canEdit,
        canSuspend: canEdit && !onHold, canResume: canEdit && onHold,
        canReopen: manage && canAdvance && (
          (task.status === 'CANCELLED' && !task.completedAt) ||
          (task.status === 'COMPLETED' && !!task.completedAt && state !== null && state !== 'Closed' &&
            state !== 'Completed' && !completedDependents.has(b.id))),
        revision: Number(b.revision), sourceKey: b.sourceKey,
        templateRevisionId: item?.templateRevisionId ?? null, templateStepId: item?.templateStepId ?? null,
        requiredTask: step?.requiredTask ?? null, manualRequiredTask: step ? null : (b.requiredTask ?? true),
        taskGroupName: step?.taskGroupName ?? null, applicabilityCondition: null, onHold, holdReason: b.holdReason,
        pbcRequestId: null, pbcState: null, reviewState: null, reviewComment: null,
      });
    }
  }
  if (candidates.size) throw unsupported();
  return result;
}

export async function workflowQueue(actor: StaffSessionActor, raw: Record<string, unknown>) {
  const at = new Date(), today = day(at);
  const { page, stamp } = await db.$transaction(async tx => {
    const a = await workAuthority(tx, actor, at, unsupported);
    if (!a) throw denied();
    const parsed = parseWorkflowQueueRequest(raw, actor.userId);
    if (!parsed.ok) throw new UiError(parsed.status, parsed.code, parsed.message);
    const request = parsed.value;
    const contextKey = workflowQueueContext(actor.firmId, actor.userId, request, today, a.stamp);
    const rows = await nativeRows(tx, actor, request, a, at).catch((error: unknown) => {
      if (error instanceof BillingRefusal && error.code === 'gate.blocked') throw unsupported();
      throw error;
    });
    const projected = projectWorkflowQueue(request, { actorUserId: actor.userId, today, contextKey, rows, populationComplete: true });
    if (!projected.ok) throw new UiError(projected.status, projected.code, projected.message);
    const ids = [...new Set(projected.value.tasks.flatMap(task => task.assigneeUserId ? [task.assigneeUserId] : []))];
    const names = new Map((ids.length ? await tx.user.findMany({
      where: { id: { in: ids }, grants: { some: { firmId: actor.firmId } } }, select: { id: true, displayName: true },
    }) : []).map(user => [user.id, user.displayName]));
    const tasks = projected.value.tasks.map(task => ({ ...task,
      assigneeDisplayName: task.assigneeUserId ? names.get(task.assigneeUserId) ?? null : null }));
    return { page: { ...projected.value, tasks }, stamp: a.stamp };
  }, { isolationLevel: 'RepeatableRead', timeout: 20000 });
  // A revoked, changed or expired grant must invalidate the entire page.
  // The HTTP boundary also checks the exact staff session after this read.
  const current = await db.$transaction(tx => workAuthority(tx, actor, new Date(), unsupported), { isolationLevel: 'RepeatableRead' });
  if (!current || current.stamp !== stamp || current.expiresAt <= Date.now()) throw denied();
  if (day(new Date()) !== today) throw new UiError(409, 'workflow.queue-day-changed', 'The UTC day changed. Refresh the work queue.');
  return page;
}

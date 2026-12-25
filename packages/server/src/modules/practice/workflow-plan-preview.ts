import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { effectiveEdges, MAX_EDGES, MAX_TASKS } from './workflow-dependencies.js';
import { deferredPlanDocument } from './workflow-plan-pbc.js';
import { previewPlanEvidence } from './workflow-plan-evidence.js';
import type { EngagementActor } from './engagement-authority.js';
import { uiEngagementStatus } from '../../platform/ui-scope.js';
import { canManageEngagement, canReadEngagement, canWorkOnEngagement, WORK_ROLES } from './engagement-authority.js';
import { denied, refusal } from './billing.js';
import { planningStaff } from './planning-staff.js';
import { dayOf } from './resource-planning.js';
import { projectWorkflowPlanSchedule } from './workflow-plan-schedule.js';

const guid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const emptyId = '00000000-0000-0000-0000-000000000000';
const owner = z.object({ stepKey: z.string().trim().min(1).max(80), assigneeUserId: guid.transform(x => x.toLowerCase()) }).strict();
const evidenceSelection = z.object({
  stepKey: z.string().trim().min(1).max(80), requirementKey: z.string().trim().min(1).max(80),
  sourceId: guid.transform(x => x.toLowerCase()).refine(id => id !== emptyId),
});
const participantId = guid.transform(x => x.toLowerCase()).refine(id => id !== emptyId);
export const pbcOwner = z.object({ stepKey: z.string().trim().min(1).max(80),
  clientOwnerUserId: participantId, firmOwnerUserId: participantId, reviewerUserId: participantId }).strict();
const previewInput = z.object({
  templateRevisionId: guid.transform(x => x.toLowerCase()), owners: z.array(owner).max(100).nullish(),
  pbcOwners: z.array(pbcOwner).max(100).nullish(), evidenceSelections: z.array(evidenceSelection).max(800).nullish(),
  deferPbcDrafts: z.boolean().optional(),
});
const conditionalCompilePin = z.object({
  policyId: guid, templateRevisionId: guid, templateStepId: guid,
  templateContentDigest: z.string().regex(/^[0-9a-f]{64}$/),
  conditionDigest: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
const unavailable = (reason: string) => refusal('workflow.plan-preview-unsupported', reason);
const invalid = (reason: string) => refusal('workflow.plan-invalid', reason);

type Client = Prisma.TransactionClient | typeof db;
type Tx = Prisma.TransactionClient;
export const executeInput = previewInput.extend({
  expectedPreviewDigest: z.string().regex(/^[0-9a-f]{64}$/),
  idempotencyKey: guid.transform(x => x.toLowerCase()).refine(id => id !== emptyId),
}).strict();
export const parsePreview = (body: unknown) => {
  const parsed = previewInput.safeParse(body);
  if (!parsed.success) throw invalid('Provide a valid published revision, owner selections and evidence selections.');
  return parsed.data;
};

export async function planScope(client: Client, actor: EngagementActor, engagementId: string) {
  const engagement = await client.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId },
    select: { id: true, clientId: true, serviceRoute: true, periodStart: true, periodEnd: true, state: true, version: true,
      client: { select: { status: true } }, holds: { where: { releasedAt: null }, select: { id: true }, take: 1 } } });
  if (!engagement || !await canReadEngagement(client, actor, { engagementId, clientId: engagement.clientId })) throw denied();
  return engagement;
}

export async function planManagement(client: Client, actor: EngagementActor, scope: { clientId: string; engagementId: string }) {
  return await canManageEngagement(client, actor, scope) && await canWorkOnEngagement(client, actor, scope);
}

// A preview and a prospective execution must inspect the same retained facts.
// Ignore only the bindings created inside this transaction during its final recheck.
export async function inspectWorkflowPlan(tx: Tx, actor: EngagementActor, engagementId: string,
  input: z.infer<typeof previewInput>, pendingBindingIds: readonly string[] = [], simulationPolicyId?: string) {
  const engagement = await planScope(tx, actor, engagementId);
  const scope = { firmId: actor.firmId, clientId: engagement.clientId, engagementId };

  const wanted = new Map<string, string>();
  for (const { stepKey, assigneeUserId } of input.owners ?? []) {
    if (wanted.has(stepKey) || assigneeUserId === emptyId) throw invalid('Owner selections must have unique stable step keys and valid staff IDs.');
    wanted.set(stepKey, assigneeUserId);
  }
  const revision = await tx.workflowTemplateRevision.findFirst({ where: { firmId: actor.firmId, id: input.templateRevisionId,
    status: { in: ['PUBLISHED', 'SUPERSEDED'] } } });
  if (!revision || (revision.status === 'SUPERSEDED' && !await tx.workflowTaskPlanReceipt.findFirst({
    where: { ...scope, templateRevisionId: revision.id, pbcDraftsDeferred: true, createdByUserId: actor.userId },
    select: { id: true },
  }))) throw refusal('protected-state.denied', 'Choose the current published revision of an active workflow template.');
  const template = await tx.workflowTemplate.findFirst({ where: { firmId: actor.firmId, id: revision.templateId, archivedAt: null }, select: { id: true } });
  if (!template) throw refusal('protected-state.denied', 'The workflow template is archived or unavailable.');
  if (revision.serviceRoute !== engagement.serviceRoute) throw refusal('gate.blocked', 'The published template service route does not match this engagement.');
  const templateScope = { firmId: actor.firmId, templateRevisionId: revision.id };
  const [steps, evidence, milestone, bindings, items, previous] = await Promise.all([
    tx.workflowTemplateStep.findMany({ where: templateScope, orderBy: [{ sortOrder: 'asc' }, { stableKey: 'asc' }], take: 101 }),
    tx.workflowTemplateEvidenceRequirement.findMany({
      where: templateScope, orderBy: [{ templateStepId: 'asc' }, { requirementKey: 'asc' }], take: 801,
      select: { id: true, templateStepId: true, requirementKey: true, kind: true },
    }),
    tx.engagementMilestonePlan.findFirst({
      where: { firmId: actor.firmId, clientId: engagement.clientId, engagementId },
      orderBy: { revision: 'desc' }, select: { id: true, revision: true, statutoryFilingCutoff: true },
    }),
    tx.workflowTaskBinding.findMany({
      where: { ...scope, id: { notIn: [...pendingBindingIds] },
        OR: [{ assignmentSource: { notIn: ['MANUAL', 'MANUAL_REASSIGNMENT'] } }, { sourceKey: { startsWith: 'TEMPLATE:' } }] },
      select: { id: true, workTaskId: true, assignmentSource: true, sourceKey: true }, take: 501,
    }),
    tx.workflowTaskPlanReceiptItem.findMany({ where: scope, take: 501,
      select: { workflowTaskBindingId: true, templateRevisionId: true, workTaskId: true, templateStepId: true, receiptId: true } }),
    tx.workflowTaskPlanReceipt.findFirst({ where: { ...scope, templateId: template.id },
      select: { id: true, templateVersion: true, templateRevisionId: true, taskCount: true, pbcDraftsDeferred: true, createdByUserId: true,
        milestonePlanId: true, milestonePlanRevision: true, scheduleBasisDate: true } }),
  ]);
  if (!steps.length || steps.length > 100) throw refusal('gate.blocked', 'Choose a published template with one to 100 task steps.');

  if (steps.some(step => step.pbcRequestReference !== null || (step.pbcObjective !== null && steps.length !== 1)))
    throw unavailable('Only one scheduled typed PBC step can be deferred in a native plan.');
  const byBinding = new Map(items.map(item => [item.workflowTaskBindingId, item]));
  if (bindings.length > MAX_TASKS || bindings.length !== items.length || byBinding.size !== items.length || bindings.some(binding => {
    const item = byBinding.get(binding.id);
    return !item || item.workTaskId !== binding.workTaskId || !['TEMPLATE', 'MANUAL_REASSIGNMENT'].includes(binding.assignmentSource) ||
      !binding.sourceKey.startsWith('TEMPLATE:' + item.templateRevisionId.replaceAll('-', '') + ':');
  })) throw unavailable('This engagement has unverified or unsupported plan bindings.');
  const retained = new Map(items.filter(item => item.templateRevisionId === revision.id).map(item => [item.templateStepId, item]));
  const sameRevision = previous?.templateRevisionId === revision.id;
  if (sameRevision ? previous.taskCount !== steps.length || retained.size !== steps.length ||
      steps.some(step => retained.get(step.id)?.receiptId !== previous.id) : retained.size !== 0)
    throw unavailable('The retained task plan does not match its published steps.');
  if ([...wanted.keys()].some(key => !steps.some(step => step.stableKey === key)))
    throw invalid('An owner selection references a step outside this template revision.');
  const schedule = projectWorkflowPlanSchedule(steps, milestone && {
    id: milestone.id, revision: milestone.revision, cutoffDay: dayOf(milestone.statutoryFilingCutoff),
  });
  if (!schedule.ok) throw refusal(schedule.error.code, schedule.error.message);

  const scopeOfEngagement = { clientId: engagement.clientId, engagementId };
  const members = await tx.membership.findMany({
    where: { firmId: actor.firmId, ...scopeOfEngagement, role: { in: WORK_ROLES }, user: { active: true } },
    take: 101, select: { userId: true, user: { select: { displayName: true, email: true } } },
  });
  if (members.length > 100) throw unavailable('This engagement roster exceeds the preview capacity.');
  const grades = new Map((await planningStaff(tx, actor.firmId, members.map(x => x.userId))).map(x => [x.userId, x.grade]));
  const roster = (await Promise.all(members.map(async member => {
    const grade = grades.get(member.userId);
    if (!grade || !await canWorkOnEngagement(tx, { firmId: actor.firmId, userId: member.userId }, scopeOfEngagement)) return null;
    return { userId: member.userId, displayName: member.user.displayName ?? member.user.email, staffingLevel: grade };
  }))).filter(x => x !== null);
  const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  roster.sort((a, b) => ordinal(a.staffingLevel, b.staffingLevel) || ordinal(a.displayName, b.displayName) || ordinal(a.userId, b.userId));

  const edges = await tx.workflowTemplateDependency.findMany({ where: templateScope, orderBy: { id: 'asc' }, take: 4951 });
  if (edges.length > 4950) throw refusal('gate.blocked', 'The published template has too many task dependencies.');
  const stepKeys = new Map(steps.map(step => [step.id, step.stableKey]));
  const { byStep, fingerprint: evidenceFingerprint } = await previewPlanEvidence(tx,
    { firmId: actor.firmId, ...scopeOfEngagement }, stepKeys, evidence, input.evidenceSelections ?? []);
  const predecessors = new Map<string, string[]>();
  for (const edge of edges) {
    const pred = stepKeys.get(edge.predecessorStepId), next = stepKeys.get(edge.successorStepId);
    if (!pred || !next) throw refusal('gate.blocked', 'The published template references a step outside this revision.');
    const list = predecessors.get(next) ?? [];
    list.push(pred);
    predecessors.set(next, list);
  }
  const visiting = new Set<string>(), known = new Set<string>();
  function acyclic(key: string): void {
    if (known.has(key)) return;
    if (visiting.has(key)) throw refusal('gate.blocked', 'The published template dependency graph is cyclic and cannot be instantiated.');
    visiting.add(key);
    for (const predecessor of predecessors.get(key) ?? []) acyclic(predecessor);
    visiting.delete(key);
    known.add(key);
  }
  for (const key of stepKeys.values()) acyclic(key);

  const document = await deferredPlanDocument(tx, actor, engagementId, steps, schedule.dueDates,
    !schedule.basis || !!edges.length || !!evidence.length || !!input.evidenceSelections?.length, input.pbcOwners ?? [],
    sameRevision ? previous : null, schedule.basis);
  const stepsView = steps.map(step => {
    const eligibleOwners = roster.filter(r => step.suggestedStaffingLevel === null || r.staffingLevel === step.suggestedStaffingLevel);
    const selectedAssigneeUserId = document?.retained?.assignee ?? wanted.get(step.stableKey) ??
      (step.suggestedStaffingLevel && eligibleOwners.length === 1 ? eligibleOwners[0].userId : null);
    if (selectedAssigneeUserId !== null && !eligibleOwners.some(x => x.userId === selectedAssigneeUserId))
      throw refusal('workflow.plan-assignee-ineligible', `The selected owner for '${step.stableKey}' is not an active eligible engagement assignee.`);
    return { stepKey: step.stableKey, templateStepId: step.id, title: step.title, instructions: step.instructions,
      phase: step.phase, sortOrder: step.sortOrder, dueDate: schedule.dueDates.get(step.stableKey) ?? null,
      plannedEffortMinutes: step.estimatedEffortMinutes, suggestedStaffingLevel: step.suggestedStaffingLevel,
      selectedAssigneeUserId, eligibleOwners, dependsOnStepKeys: (predecessors.get(step.stableKey) ?? []).sort(ordinal),
      missingEligibleAssignee: step.suggestedStaffingLevel !== null && eligibleOwners.length === 0,
      existingTaskId: retained.get(step.id)?.workTaskId ?? null, pbc: document?.pbc ?? null, evidenceRequirements: byStep.get(step.id) ?? null, taskGroupName: step.taskGroupName, requiredTask: step.requiredTask,
      applicabilityCondition: step.applicabilityCondition };
  });
  const milestonePlanRevision = schedule.basis ? Number(schedule.basis.revision) : null;
  if (milestonePlanRevision !== null && !Number.isSafeInteger(milestonePlanRevision))
    throw refusal('gate.blocked', 'The retained milestone revision is outside the supported range.');
  const facts = { engagementId, engagementGeneration: engagement.version, templateId: template.id,
    templateRevisionId: revision.id, templateVersion: revision.version, templateName: revision.name, templateContentDigest: revision.contentDigest,
    milestonePlanId: schedule.basis?.id ?? null, milestonePlanRevision, scheduleBasisDate: schedule.basis?.statutoryFilingCutoff ?? null,
    steps: stepsView, engagementStatus: document ? 'Active' : engagement.state };
  const eligibleState = engagement.client.status !== 'ARCHIVED' && !engagement.holds.length &&
    (engagement.state === 'LEAD_INGESTION' || uiEngagementStatus(engagement.state) === 'Active');
  // A conditional step becomes an ordinary task (docs/parity D-P109). This pin only belongs to the test-only simulation.
  const conditional = steps.filter(step => step.applicabilityCondition !== null);
  let conditionalPin: z.output<typeof conditionalCompilePin> | null = null;
  if (simulationPolicyId && guid.safeParse(simulationPolicyId).success &&
      (process.env.NODE_ENV === 'test' ||
        (process.env.NODE_ENV === 'development' && process.env.DEV_AUTH_ENABLED === 'true' &&
          process.env.NATIVE_PBC_LOCAL_SIMULATION_POLICY_ID?.toLowerCase() === simulationPolicyId)) &&
      !document && !input.deferPbcDrafts && !input.pbcOwners?.length && !input.evidenceSelections?.length &&
      revision.status === 'PUBLISHED' && engagement.serviceRoute === 'FinancialStatementAudit' && eligibleState &&
      steps.length === 1 && conditional.length === 1 && !evidence.length && !edges.length) {
    const step = conditional[0]!;
    if (step.requiredTask && step.applicabilityCondition?.trim() && step.pbcRequestReference === null &&
        step.pbcObjective === null && step.pbcEntityScope === null && step.pbcArea === null &&
        step.pbcRequestedFormat === null && step.pbcControlTotals === null && step.pbcConfidentiality === null &&
        step.pbcAcceptanceCriteria === null) {
      const [row] = await tx.$queryRaw<Array<{ pin: unknown }>>`SELECT native_workflow_sim_compile_gate(
        ${actor.firmId}::uuid,${scope.clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,
        ${revision.id}::uuid,${simulationPolicyId}::uuid) AS pin`;
      const parsed = conditionalCompilePin.safeParse(row?.pin);
      if (parsed.success && parsed.data.templateRevisionId === revision.id && parsed.data.templateStepId === step.id &&
          parsed.data.templateContentDigest === revision.contentDigest &&
          parsed.data.conditionDigest === createHash('sha256').update(step.applicabilityCondition, 'utf8').digest('hex'))
        conditionalPin = parsed.data;
    }
  }
  const supported = document ? input.deferPbcDrafts === true && wanted.size === 1 : evidence.every(row => row.kind === 'CURRENT_MATERIALITY_APPROVED') &&
    edges.length <= MAX_EDGES && edges.every(edge => edge.dependencyType === 'TASK_COMPLETED') &&
    !input.deferPbcDrafts && !input.evidenceSelections?.length &&
    (conditionalPin !== null || steps.every(step => (step.applicabilityCondition === null || (step.requiredTask && !!step.applicabilityCondition.trim())) &&
      step.pbcEntityScope === null && step.pbcArea === null &&
      step.pbcRequestedFormat === null && step.pbcControlTotals === null && step.pbcConfidentiality === null && step.pbcAcceptanceCriteria === null));
  // Never create a plan that pushes the complete engagement graph beyond its read limit.
  // Exclude only our own uncommitted inserts during the post-write check.
  const withinCapacity = !supported || !!previous || (
    await tx.workflowTaskBinding.count({ where: { ...scope, id: { notIn: [...pendingBindingIds] } } }) <= MAX_TASKS - steps.length &&
    (await effectiveEdges(tx, actor.firmId, engagementId)).length <= MAX_EDGES - edges.length
  );
  const canExecute = supported && eligibleState && withinCapacity && !previous && stepsView.every(step => step.selectedAssigneeUserId !== null) &&
    await planManagement(tx, actor, scopeOfEngagement);
  const previewDigest = createHash('sha256').update(JSON.stringify(['AuditSphereJS native task plan v6', scope,
    evidence.map(row => [row.id, row.templateStepId, row.requirementKey, row.kind]),
    edges.map(edge => [edge.id, edge.predecessorStepId, edge.successorStepId, edge.dependencyType]),
    engagement.serviceRoute, engagement.periodStart, engagement.periodEnd, eligibleState, withinCapacity, evidenceFingerprint, facts,
    ...(conditionalPin ? ['native-simulated-conditional-plan.v1', conditionalPin] : []),
    ...(document ? ['native-deferred-pbc.v1', document.reviewBasis, ...(document.retained ? [document.retained.stamp] : [])] : []),
    roster.map(person => [person.userId, person.staffingLevel]), previous?.id ?? null, document?.retained ? true : !!input.deferPbcDrafts])).digest('hex');
  return { clientId: engagement.clientId, edges, evidence, document, conditionalPin, view: { ...facts, previewDigest, previewOnly: !supported,
    ...(document ? { nativeDeferredPbc: true } : {}),
    ...(conditionalPin ? { nativeSimulatedConditionalPlanOnly: true } : {}),
    ...(document?.retained ? { nativeDraftOnly: true } : {}),
    alreadyInstantiated: !!previous, existingTaskCount: previous?.taskCount ?? 0,
    templateUpdateNotice: previous && !sameRevision ? `Template updated; this engagement retains v${previous.templateVersion}. Explicit plan migration is not available yet.` : null,
    pbcClientOwners: document?.clientOwners ?? [], pbcFirmOwners: document?.firmOwners ?? [],
    pbcReviewers: document?.reviewers ?? [], canExecute, canCreatePbcDrafts: document?.canCreate ?? false } };
}

export async function previewEngagementWorkflowPlan(actor: EngagementActor, engagementId: string, body: unknown, simulationPolicyId?: string) {
  const { clientId, view } = await db.$transaction(async tx => {
    await planScope(tx, actor, engagementId);
    return inspectWorkflowPlan(tx, actor, engagementId, parsePreview(body), [], simulationPolicyId);
  }, { isolationLevel: 'RepeatableRead' });
  if (view.nativeDeferredPbc || view.nativeSimulatedConditionalPlanOnly) {
    const fresh = await db.$transaction(tx => inspectWorkflowPlan(tx, actor, engagementId, parsePreview(body), [], simulationPolicyId),
      { isolationLevel: 'RepeatableRead' });
    if (fresh.clientId !== clientId || fresh.view.previewDigest !== view.previewDigest)
      throw refusal('generation.stale', 'The engagement or document participants changed. Refresh the plan preview.');
  }
  const current = await planScope(db, actor, engagementId);
  if (current.clientId !== clientId || current.version !== view.engagementGeneration)
    throw refusal('generation.stale', 'The engagement changed. Refresh the plan preview.');
  return view;
}

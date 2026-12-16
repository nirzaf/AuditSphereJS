import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { planningBasis } from '../governance/public.js';
import type { EngagementActor } from './engagement-authority.js';
import { canReadEngagement, canWorkOnEngagement, WORK_ROLES } from './engagement-authority.js';
import { denied, refusal } from './billing.js';
import { planningStaff } from './planning-staff.js';
import { dayOf } from './resource-planning.js';
import { projectWorkflowPlanSchedule } from './workflow-plan-schedule.js';

const guid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const currentMateriality = 'CURRENT_MATERIALITY_APPROVED';
const emptyId = '00000000-0000-0000-0000-000000000000';
const owner = z.object({ stepKey: z.string().trim().min(1).max(80), assigneeUserId: guid.transform(x => x.toLowerCase()) });
const previewInput = z.object({
  templateRevisionId: guid.transform(x => x.toLowerCase()), owners: z.array(owner).max(100).nullish(),
  pbcOwners: z.array(z.unknown()).max(100).nullish(), evidenceSelections: z.array(z.unknown()).max(800).nullish(),
  deferPbcDrafts: z.boolean().optional(),
});
const unavailable = (reason: string) => refusal('workflow.plan-preview-unsupported', reason);
const invalid = (reason: string) => refusal('workflow.plan-invalid', reason);

/** A non-mutating preview for published templates with task steps and contextual materiality evidence. No execution or PBC clearance is authorized by this receipt-free view. */
export async function previewEngagementWorkflowPlan(actor: EngagementActor, engagementId: string, body: unknown) {
  const scope = async (client: Prisma.TransactionClient | typeof db) => {
    const engagement = await client.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId } });
    if (!engagement || !await canReadEngagement(client, actor, { engagementId, clientId: engagement.clientId })) throw denied();
    return engagement;
  };
  const view = await db.$transaction(async tx => {
    const engagement = await scope(tx);
    const parsed = previewInput.safeParse(body);
    if (!parsed.success) throw invalid('Provide a valid published revision and unique owner selections.');
    const input = parsed.data;
    if (input.pbcOwners?.length)
      throw unavailable('Review PBC owners in the original AuditSphere.');
    if (input.evidenceSelections?.length)
      throw invalid('This preview only reads current materiality from the engagement context and does not accept a selected source.');
    const wanted = new Map<string, string>();
    for (const { stepKey, assigneeUserId } of input.owners ?? []) {
      if (wanted.has(stepKey) || assigneeUserId === emptyId) throw invalid('Owner selections must have unique stable step keys and valid staff IDs.');
      wanted.set(stepKey, assigneeUserId);
    }
    const revision = await tx.workflowTemplateRevision.findFirst({ where: { firmId: actor.firmId, id: input.templateRevisionId, status: 'PUBLISHED' } });
    if (!revision) throw refusal('protected-state.denied', 'Choose the current published revision of an active workflow template.');
    const template = await tx.workflowTemplate.findFirst({ where: { firmId: actor.firmId, id: revision.templateId, archivedAt: null }, select: { id: true } });
    if (!template) throw refusal('protected-state.denied', 'The workflow template is archived or unavailable.');
    if (revision.serviceRoute !== engagement.serviceRoute) throw refusal('gate.blocked', 'The published template service route does not match this engagement.');
    const templateScope = { firmId: actor.firmId, templateRevisionId: revision.id };
    const [steps, evidence, milestone, existingPlanFacts] = await Promise.all([
      tx.workflowTemplateStep.findMany({ where: templateScope, orderBy: [{ sortOrder: 'asc' }, { stableKey: 'asc' }], take: 101 }),
      tx.workflowTemplateEvidenceRequirement.findMany({
        where: templateScope, orderBy: { requirementKey: 'asc' }, take: 101,
        select: { templateStepId: true, requirementKey: true, kind: true },
      }),
      tx.engagementMilestonePlan.findFirst({
        where: { firmId: actor.firmId, clientId: engagement.clientId, engagementId },
        orderBy: { revision: 'desc' }, select: { id: true, revision: true, statutoryFilingCutoff: true },
      }),
      tx.workflowTaskBinding.findFirst({
        where: { firmId: actor.firmId, clientId: engagement.clientId, engagementId,
          assignmentSource: { notIn: ['MANUAL', 'MANUAL_REASSIGNMENT'] } }, select: { id: true },
      }),
    ]);
    if (!steps.length || steps.length > 100) throw refusal('gate.blocked', 'Choose a published template with one to 100 task steps.');
    if (steps.some(step => step.pbcObjective !== null || step.pbcRequestReference !== null) ||
        evidence.some(requirement => requirement.kind !== currentMateriality))
      throw unavailable('This template includes PBC or evidence that needs a selected source. Preview it in the original AuditSphere.');
    const stepIds = new Set(steps.map(step => step.id));
    const materialityByStep = new Map(evidence.map(req => [req.templateStepId, req.requirementKey]));
    if (materialityByStep.size !== evidence.length || evidence.some(req => !stepIds.has(req.templateStepId)))
      throw refusal('gate.blocked', 'The published template has invalid or duplicate materiality evidence declarations.');
    const [basis, safety] = evidence.length ? await Promise.all([
      planningBasis(tx, engagementId),
      tx.client.findFirst({ where: { id: engagement.clientId, firmId: actor.firmId }, select: { inputGeneration: true } }),
    ]) : [null, null];
    if (basis?.assessment && (basis.assessment.firmId !== actor.firmId || basis.assessment.clientId !== engagement.clientId)) throw denied();
    const generation = safety ? Number(safety.inputGeneration) : null;
    if (generation !== null && !Number.isSafeInteger(generation))
      throw refusal('gate.blocked', 'The client input generation is outside the supported range.');
    const assessment = basis?.assessment;
    const satisfied = basis?.ready === true;
    const materialityEvidence = {
      kind: currentMateriality, bindingRequired: false, satisfied, sourceId: assessment?.id ?? null,
      sourceState: satisfied ? 'APPROVED' : !assessment ? 'MISSING' : !basis?.current ? 'STALE' :
        assessment.status === 'APPROVED' ? 'APPROVAL_UNVERIFIED' : assessment.status,
      message: satisfied ? 'Current source-bound materiality has independent Partner approval.' :
        'Recalculate or independently approve the current materiality in audit planning.',
      sourceRevision: assessment?.mappingVersion ?? null, inputGeneration: generation,
    };
    if (existingPlanFacts) throw unavailable('This engagement has retained workflow bindings that need the full plan preview.');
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

    const edges = await tx.workflowTemplateDependency.findMany({ where: templateScope, take: 4951 });
    if (edges.length > 4950) throw refusal('gate.blocked', 'The published template has too many task dependencies.');
    const stepKeys = new Map(steps.map(step => [step.id, step.stableKey]));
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

    const stepsView = steps.map(step => {
      const eligibleOwners = roster.filter(r => step.suggestedStaffingLevel === null || r.staffingLevel === step.suggestedStaffingLevel);
      const selectedAssigneeUserId = wanted.get(step.stableKey) ??
        (step.suggestedStaffingLevel && eligibleOwners.length === 1 ? eligibleOwners[0].userId : null);
      if (selectedAssigneeUserId !== null && !eligibleOwners.some(x => x.userId === selectedAssigneeUserId))
        throw refusal('workflow.plan-assignee-ineligible', `The selected owner for '${step.stableKey}' is not an active eligible engagement assignee.`);
      return { stepKey: step.stableKey, templateStepId: step.id, title: step.title, instructions: step.instructions,
        phase: step.phase, sortOrder: step.sortOrder, dueDate: schedule.dueDates.get(step.stableKey) ?? null,
        plannedEffortMinutes: step.estimatedEffortMinutes, suggestedStaffingLevel: step.suggestedStaffingLevel,
        selectedAssigneeUserId, eligibleOwners, dependsOnStepKeys: (predecessors.get(step.stableKey) ?? []).sort(ordinal),
        missingEligibleAssignee: step.suggestedStaffingLevel !== null && eligibleOwners.length === 0,
        existingTaskId: null, pbc: null, evidenceRequirements: materialityByStep.has(step.id) ? [
          { requirementKey: materialityByStep.get(step.id), ...materialityEvidence },
        ] : null, taskGroupName: step.taskGroupName, requiredTask: step.requiredTask,
        applicabilityCondition: step.applicabilityCondition };
    });
    const milestonePlanRevision = schedule.basis ? Number(schedule.basis.revision) : null;
    if (milestonePlanRevision !== null && !Number.isSafeInteger(milestonePlanRevision))
      throw refusal('gate.blocked', 'The retained milestone revision is outside the supported range.');
    const facts = { engagementId, engagementGeneration: engagement.version, templateId: template.id,
      templateRevisionId: revision.id, templateVersion: revision.version, templateName: revision.name, templateContentDigest: revision.contentDigest,
      milestonePlanId: schedule.basis?.id ?? null, milestonePlanRevision, scheduleBasisDate: schedule.basis?.statutoryFilingCutoff ?? null,
      steps: stepsView, engagementStatus: engagement.state };
    return { clientId: engagement.clientId, evidenceFingerprint: assessment ? [
      assessment.id, assessment.inputHash, assessment.periodMappingId, assessment.publicationId, assessment.datasetDigest,
      assessment.invalidation?.id ?? null, basis?.current, basis?.independent,
    ] : null, ...facts };
  }, { isolationLevel: 'RepeatableRead' });
  const current = await scope(db);
  if (current.clientId !== view.clientId || current.version !== view.engagementGeneration)
    throw refusal('generation.stale', 'The engagement changed. Refresh the plan preview.');
  const { clientId, evidenceFingerprint, ...facts } = view;
  const previewDigest = createHash('sha256').update(JSON.stringify(['AuditSphereJS read-only preview v2', actor.firmId, clientId, evidenceFingerprint, facts])).digest('hex');
  return { ...facts, previewDigest, previewOnly: true, alreadyInstantiated: false, existingTaskCount: 0, templateUpdateNotice: null,
    pbcClientOwners: [], pbcFirmOwners: [], pbcReviewers: [], canExecute: false, canCreatePbcDrafts: false };
}

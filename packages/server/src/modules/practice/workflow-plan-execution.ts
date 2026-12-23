import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { z } from 'zod';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, lockClient, lockFirm, refusal } from './billing.js';
import { uuidv7 } from '../../platform/uuid.js';
import { parseDay } from './resource-planning.js';
import { executeInput, inspectWorkflowPlan, pbcOwner, planManagement, planScope, previewEngagementWorkflowPlan } from './workflow-plan-preview.js';
import { nativePbcPack, reviewNativePbcPack } from './workflow-pbc-pack.js';
import { persistPlanDocument } from './workflow-plan-pbc.js';
import { insertBoundTask } from './workflow-tasks.js';

type Tx = Prisma.TransactionClient;
type Scope = { firmId: string; clientId: string; engagementId: string };
const stale = () => refusal('revision.stale', 'Engagement, staffing, schedule or template inputs changed after preview. Review a fresh task plan.');
const conflict = () => refusal('idempotency.conflict', 'This plan was already saved. Recover it with its original request and key.');
const invalid = () => refusal('workflow.plan-invalid', 'Provide a valid preview digest and non-empty idempotency key for a supported task-only plan.');

async function currentManager(tx: Tx, actor: StaffSessionActor, scope: Scope) {
  if (!actor.staff || !await planManagement(tx, actor, scope)) throw denied();
  const session = await tx.staffSession.findFirst({
    where: { id: actor.sessionId, userId: actor.userId, revokedAt: null, expiresAt: { gt: new Date() } }, select: { createdAt: true },
  });
  const revocation = await tx.identitySessionRevocation.findFirst({
    where: { userId: actor.userId }, orderBy: { revokedBefore: 'desc' }, select: { revokedBefore: true },
  });
  if (!session || (revocation && session.createdAt < revocation.revokedBefore) ||
      String(revocation?.revokedBefore.getTime() ?? 0) !== actor.generation) throw denied();
}

async function lookup(tx: Tx, scope: Scope, idempotencyKey: string) {
  return tx.workflowTaskPlanReceipt.findFirst({ where: { ...scope, idempotencyKey }, include: {
    items: { orderBy: { ordinal: 'asc' }, take: 101 },
  } });
}
async function present(tx: Tx, record: Awaited<ReturnType<typeof lookup>>, replayed: boolean) {
  if (!record) throw denied();
  const { id: receiptId, engagementId, templateId, templateRevisionId, templateVersion, requestDigest,
    taskCount, createdAt, items } = record;
  if (taskCount < 1 || taskCount > 100 || taskCount !== items.length || items.some((item, i) =>
    item.ordinal !== i + 1 || item.firmId !== record.firmId || item.clientId !== record.clientId ||
    item.engagementId !== engagementId || item.templateRevisionId !== templateRevisionId)) throw stale();
  const pbcDrafts: { stepKey: string; templateStepId: string; taskId: string; pbcRequestId: string }[] = [];
  if (record.pbcDraftsDeferred) {
    const item = items[0];
    if (taskCount !== 1 || !item) throw stale();
    const link = await tx.workflowTaskPlanPbcDraftLink.findFirst({ where: { firmId: record.firmId, clientId: record.clientId,
      engagementId, receiptId, templateRevisionId, templateStepId: item.templateStepId, itemOrdinal: item.ordinal,
      workTaskId: item.workTaskId, workflowTaskBindingId: item.workflowTaskBindingId } });
    if (link) {
      const step = await tx.workflowTemplateStep.findFirst({ where: {
        firmId: record.firmId, templateRevisionId, id: item.templateStepId }, select: { stableKey: true } });
      if (!step) throw stale();
      // This identifier is the scoped native draft, not a delivery or acceptance receipt.
      pbcDrafts.push({ stepKey: step.stableKey, templateStepId: item.templateStepId,
        taskId: item.workTaskId, pbcRequestId: link.nativePbcDraftId });
    }
  }
  return { receiptId, engagementId, templateId, templateRevisionId, templateVersion, requestDigest, taskCount,
    replayed, createdAt: createdAt.toISOString(), taskIds: items.map(item => item.workTaskId), pbcDrafts };
}

export async function engagementPlanReceipt(actor: StaffSessionActor, engagementId: string, idempotencyKey: string) {
  const { firmId } = actor;
  return db.$transaction(async tx => {
    const { clientId } = await planScope(tx, actor, engagementId);
    // Wait for an in-flight execution before reporting a lost acknowledgement.
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid
      AND "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid FOR SHARE`;
    const receipt = await present(tx, await lookup(tx, { firmId, clientId, engagementId }, idempotencyKey), true);
    if ((await planScope(tx, actor, engagementId)).clientId !== clientId) throw denied();
    return receipt;
  });
}

/** Store task-only plans atomically. A requested owner change cannot reuse an earlier
 * key, even when a stale client resends the original digest with the changed body. */
export async function executeEngagementPlan(actor: StaffSessionActor, engagementId: string, body: unknown, simulationPolicyId?: string) {
  const { firmId } = actor;
  const { clientId } = await planScope(db, actor, engagementId);
  const scope = { firmId, clientId, engagementId };
  if (!await planManagement(db, actor, scope)) throw denied();
  const parsed = executeInput.safeParse(body);
  if (!parsed.success) throw invalid();
  const input = parsed.data;
  const { expectedPreviewDigest, templateRevisionId, idempotencyKey } = input;
  if ((!input.deferPbcDrafts && input.pbcOwners?.length) || input.evidenceSelections?.length) throw invalid();
  const owners = (input.owners ?? []).map(owner => [owner.stepKey, owner.assigneeUserId])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const executionInputDigest = createHash('sha256').update(JSON.stringify([templateRevisionId, expectedPreviewDigest, owners,
    ...(input.deferPbcDrafts ? ['defer-pbc.v1', input.pbcOwners ?? []] : [])])).digest('hex');
  return db.$transaction(async tx => {
    await lockFirm(tx, firmId);
    await lockClient(tx, firmId, clientId);
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid
      AND "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "StaffSession" WHERE id = ${actor.sessionId}::uuid FOR SHARE`;
    if ((await planScope(tx, actor, engagementId)).clientId !== clientId) throw denied();
    await currentManager(tx, actor, scope);
    const previous = await lookup(tx, scope, idempotencyKey);
    if (previous) {
      if (previous.templateRevisionId !== templateRevisionId || previous.requestDigest !== expectedPreviewDigest ||
          previous.executionInputDigest !== executionInputDigest) throw conflict();
      return present(tx, previous, true);
    }
    await tx.$queryRaw`SELECT id FROM "WorkflowTemplate" WHERE "firmId" = ${firmId}::uuid AND id =
      (SELECT "templateId" FROM "WorkflowTemplateRevision" WHERE id = ${templateRevisionId}::uuid AND "firmId" = ${firmId}::uuid) FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "WorkflowTemplateRevision" WHERE id = ${templateRevisionId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    const { view } = await inspectWorkflowPlan(tx, actor, engagementId, input, [], simulationPolicyId);
    if (view.alreadyInstantiated) throw conflict();
    if (view.previewDigest !== expectedPreviewDigest) throw stale();
    if (view.previewOnly || !view.canExecute) throw refusal('gate.blocked', 'This plan cannot be executed. Check its owners and engagement state.');

    const participants = [...new Set([actor.userId, ...view.steps.map(step => step.selectedAssigneeUserId!)])].sort();
    const ids = Prisma.join(participants.map(id => Prisma.sql`${id}::uuid`));
    await tx.$queryRaw`SELECT id FROM "User" WHERE id IN (${ids}) ORDER BY id FOR SHARE`;
    await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "engagementId" = ${engagementId}::uuid AND "userId" IN (${ids})
      ORDER BY "userId" FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "userId" IN (${ids}) AND "firmId" = ${firmId}::uuid AND "revokedAt" IS NULL
      AND capability IN ('ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'REVIEW_RESOLVE') ORDER BY id FOR SHARE`;
    const receiptId = uuidv7();
    const items: Prisma.WorkflowTaskPlanReceiptItemCreateManyInput[] = [];
    for (const step of view.steps) {
      const { selectedAssigneeUserId, stepKey, templateStepId, dueDate, sortOrder } = step;
      const dueDay = dueDate === null ? null : parseDay(dueDate);
      if (!selectedAssigneeUserId || (dueDate !== null && dueDay === null)) throw stale();
      const { bindingId, taskId } = await insertBoundTask(tx, actor, scope, {
        sourceKey: 'TEMPLATE:' + templateRevisionId.replaceAll('-', '') + ':' + stepKey,
        digest: dotnetJsonHash({ previewDigest: view.previewDigest, stepKey, templateStepId, dueDate, selectedAssigneeUserId, sortOrder }),
        title: step.title, phase: step.phase, ordinal: sortOrder, assignedRole: step.suggestedStaffingLevel, dueDate: dueDay,
        plannedEffortMinutes: step.plannedEffortMinutes, assigneeUserId: selectedAssigneeUserId, mappingVersionId: null, fsliCode: null,
      }, { requiredTask: step.requiredTask });
      items.push({ receiptId, ...scope, templateRevisionId, templateStepId, workflowTaskBindingId: bindingId, workTaskId: taskId, ordinal: items.length + 1 });
    }

    const end = await inspectWorkflowPlan(tx, actor, engagementId, input, items.map(item => item.workflowTaskBindingId), simulationPolicyId);
    if (end.clientId !== clientId || end.view.previewDigest !== expectedPreviewDigest || !end.view.canExecute) throw stale();
    const issuedAt = new Date();
    await tx.workflowTaskPlanReceipt.create({ data: {
      id: receiptId, ...scope, templateId: view.templateId, templateRevisionId, templateVersion: view.templateVersion,
      pbcDraftsDeferred: view.nativeDeferredPbc === true,
      engagementGeneration: view.engagementGeneration, milestonePlanId: view.milestonePlanId,
      milestonePlanRevision: view.milestonePlanRevision === null ? null : BigInt(view.milestonePlanRevision),
      scheduleBasisDate: view.scheduleBasisDate === null ? null : new Date(view.scheduleBasisDate),
      idempotencyKey, requestDigest: expectedPreviewDigest, executionInputDigest, taskCount: items.length,
      createdByUserId: actor.userId, createdAt: issuedAt,
    } });
    await tx.workflowTaskPlanReceiptItem.createMany({ data: items });
    if (end.conditionalPin) {
      if (!simulationPolicyId || items.length !== 1) throw stale();
      const [linked] = await tx.$queryRaw<Array<{ id: string }>>`SELECT native_workflow_sim_link(
        ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
        ${BigInt(actor.generation)}::bigint,${templateRevisionId}::uuid,${simulationPolicyId}::uuid,
        ${receiptId}::uuid,${executionInputDigest}) AS id`.catch((error: unknown): never => {
          const meta = (error as { meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } } } | null)?.meta;
          const sqlState = meta?.driverAdapterError?.cause?.originalCode ?? meta?.code;
          if (sqlState === '42501') throw denied();
          if (sqlState === '40001' || sqlState === '23514') throw stale();
          throw error;
        });
      if (!linked?.id) throw stale();
    }
    if (end.edges.length) {
      const bindingFor = new Map(items.map(item => [item.templateStepId, item.workflowTaskBindingId]));
      const pins = end.edges.map(edge => {
        const predecessorBindingId = bindingFor.get(edge.predecessorStepId);
        const successorBindingId = bindingFor.get(edge.successorStepId);
        if (!predecessorBindingId || !successorBindingId || edge.dependencyType !== 'TASK_COMPLETED') throw stale();
        return { id: uuidv7(), ...scope, receiptId, templateRevisionId, templateDependencyId: edge.id,
          predecessorTemplateStepId: edge.predecessorStepId, successorTemplateStepId: edge.successorStepId,
          predecessorBindingId, successorBindingId, dependencyType: edge.dependencyType,
          createdByUserId: actor.userId, createdAt: issuedAt };
      });
      await tx.workflowTaskPlanDependencyPin.createMany({ data: pins });
    }
    // Current materiality is a rule, not an assessment pin or an approval.
    // Persist its immutable template identity and its own task activity atomically.
    for (const declaration of end.evidence) {
      const { id: templateRequirementId, templateStepId, kind, requirementKey } = declaration;
      const step = view.steps.find(candidate => candidate.templateStepId === templateStepId);
      const item = items.find(candidate => candidate.templateStepId === templateStepId);
      const exact = step?.evidenceRequirements?.find(requirement => requirement.requirementKey === requirementKey);
      if (!step || !item || exact?.kind !== kind || kind !== 'CURRENT_MATERIALITY_APPROVED') throw stale();
      const { workflowTaskBindingId, workTaskId } = item;
      const changed = await tx.workflowTaskBinding.updateMany({
        where: { ...scope, id: workflowTaskBindingId, workTaskId, revision: 1n }, data: { revision: 2n },
      });
      if (changed.count !== 1) throw stale();
      const activityId = uuidv7(), occurredAt = new Date();
      const who = { ...scope, workflowTaskBindingId, workTaskId, taskRevision: 2n, actorUserId: actor.userId, occurredAt };
      await tx.workflowTaskActivity.create({ data: { ...who, id: activityId, kind: 'TASK_EVIDENCE_RULE_CHANGED' } });
      const sourceId = '00000000-0000-0000-0000-000000000000';
      const stepKey = step.stepKey;
      await tx.workflowTaskPlanEvidenceRule.create({ data: {
        ...who, id: uuidv7(), receiptId, templateRevisionId, templateStepId, templateRequirementId, activityId,
        ruleKey: uuidv7(), kind, sourceId, version: 1, state: 'REQUIRED', idempotencyKey: uuidv7(),
        requestDigest: dotnetJsonHash({ planPreviewDigest: view.previewDigest, stepKey, templateRequirementId, requirementKey, kind, sourceId }),
        reason: `Template prerequisite '${requirementKey}' (${kind}) declared on step '${stepKey}'.`,
      } });
    }
    await currentManager(tx, actor, scope);
    return present(tx, await lookup(tx, scope, idempotencyKey), false);
  }, { timeout: 30_000 });
}

const draftInput = executeInput.pick({ templateRevisionId: true, expectedPreviewDigest: true })
  .extend({ pbcOwners: z.tuple([pbcOwner]), pack: nativePbcPack.optional() }).strict();
const packInput = draftInput.omit({ expectedPreviewDigest: true }).extend({ pack: nativePbcPack }).strict();

function reviewedPack(actor: StaffSessionActor, view: Awaited<ReturnType<typeof previewEngagementWorkflowPlan>>,
  pack: z.infer<typeof nativePbcPack>) {
  if (!view.alreadyInstantiated || !view.nativeDraftOnly || !view.canCreatePbcDrafts)
    throw refusal('workflow.plan-pbc-pack-unavailable', 'Review a current retained, unsent document step.');
  return reviewNativePbcPack(actor, view, pack);
}

/** Review only the retained template definition, exact owners and scheduled
 * date. Hold, session, role and roster checks are the same as on save. */
export async function previewDeferredPlanPack(actor: StaffSessionActor, engagementId: string, body: unknown) {
  const { clientId } = await planScope(db, actor, engagementId);
  if (!await planManagement(db, actor, { clientId, engagementId })) throw denied();
  const parsed = packInput.safeParse(body);
  if (!parsed.success) throw refusal('workflow.plan-invalid', 'Review one exact scheduled request without delivery.');
  const { pack, ...input } = parsed.data;
  const view = await previewEngagementWorkflowPlan(actor, engagementId, input);
  return reviewedPack(actor, view, pack);
}

/** The existing retained item is the unique request boundary. Lock the plan,
 * task and authority, compare the reviewed preview, then link exactly one
 * draft. Recovery re-reads the original plan rather than resending a command. */
export async function createDeferredPlanDraft(actor: StaffSessionActor, engagementId: string, body: unknown) {
  const { firmId } = actor;
  const { clientId } = await planScope(db, actor, engagementId);
  const scope = { firmId, clientId, engagementId };
  if (!await planManagement(db, actor, scope)) throw denied();
  const parsed = draftInput.safeParse(body);
  if (!parsed.success) throw refusal('workflow.plan-invalid', 'Review one exact unsent document draft and its owners.');
  const { templateRevisionId, expectedPreviewDigest, pbcOwners, pack } = parsed.data;
  const input = { templateRevisionId, pbcOwners };
  return db.$transaction(async tx => {
    await lockFirm(tx, firmId);
    await lockClient(tx, firmId, clientId);
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid
      AND "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "StaffSession" WHERE id = ${actor.sessionId}::uuid FOR SHARE`;
    await currentManager(tx, actor, scope);
    const receipt = await tx.workflowTaskPlanReceipt.findFirst({
      where: { ...scope, templateRevisionId, pbcDraftsDeferred: true, createdByUserId: actor.userId, taskCount: 1 },
      include: { items: { take: 2 } },
    });
    if (!receipt || receipt.items.length !== 1) throw denied();
    const { workTaskId, workflowTaskBindingId } = receipt.items[0];
    await tx.$queryRaw`SELECT id FROM "WorkflowTemplate" WHERE "firmId"=${firmId}::uuid AND id=${receipt.templateId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "WorkflowTemplateRevision" WHERE id=${templateRevisionId}::uuid AND "firmId"=${firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "WorkTask" WHERE id=${workTaskId}::uuid AND "firmId"=${firmId}::uuid
      AND "clientId"=${clientId}::uuid AND "engagementId"=${engagementId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "WorkflowTaskBinding" WHERE id=${workflowTaskBindingId}::uuid AND "firmId"=${firmId}::uuid
      AND "clientId"=${clientId}::uuid AND "engagementId"=${engagementId}::uuid FOR UPDATE`;

    const { view, document } = await inspectWorkflowPlan(tx, actor, engagementId, input);
    if (!document?.retained || document.retained.item.receiptId !== receipt.id) throw stale();
    if (pack && document.retained.draft) throw stale();
    const reviewed = pack ? reviewedPack(actor, view, pack).reviewDigest : view.previewDigest;
    if (reviewed !== expectedPreviewDigest) throw stale();
    if (!document.retained.draft) {
      if (!view.canCreatePbcDrafts) throw refusal('gate.blocked', 'This task is not ready for a draft.');
      await persistPlanDocument(tx, actor, document);
    }
    const result = await present(tx, await lookup(tx, scope, receipt.idempotencyKey), true);
    const fresh = await inspectWorkflowPlan(tx, actor, engagementId, input);
    if (result.pbcDrafts.length !== 1 || !fresh.document?.retained?.draft ||
        fresh.document.retained.draft.id !== result.pbcDrafts[0].pbcRequestId ||
        fresh.document.reviewBasis !== document.reviewBasis) throw stale();
    await currentManager(tx, actor, scope);
    return result;
  }, { timeout: 30_000 });
}

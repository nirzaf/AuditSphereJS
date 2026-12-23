import type { Prisma, WorkflowTemplateStep } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, refusal } from './billing.js';
import { canManageEngagement, type EngagementActor } from './engagement-authority.js';
import { uuidv7 } from '../../platform/uuid.js';
import { nativePbcDraftAuthority } from './native-pbc-drafts.js';

type Selection = { stepKey: string; clientOwnerUserId: string; firmOwnerUserId: string; reviewerUserId: string };
const unsupported = () => refusal('workflow.plan-preview-unsupported',
  'Only a single required scheduled document step without other prerequisites can be deferred.');
const hasSession = (actor: EngagementActor): actor is StaffSessionActor => 'sessionId' in actor && 'staff' in actor && actor.staff === true;

type Plan = {
  id: string; templateRevisionId: string; createdByUserId: string; pbcDraftsDeferred: boolean;
  milestonePlanId: string | null; milestonePlanRevision: bigint | null; scheduleBasisDate: Date | null;
};
type Schedule = { id: string; revision: bigint | number; statutoryFilingCutoff: string };
const stale = () => refusal('revision.stale', 'The scheduled task, document owners or draft changed. Review the plan again.');

async function retainedDocument(tx: Prisma.TransactionClient,
  context: Awaited<ReturnType<typeof nativePbcDraftAuthority>>, actor: StaffSessionActor,
  receipt: Plan, step: WorkflowTemplateStep, dueDate: string, basis: Schedule | null) {
  if (!receipt.pbcDraftsDeferred || receipt.createdByUserId !== actor.userId ||
      receipt.templateRevisionId !== step.templateRevisionId) throw denied();
  if (!basis || receipt.milestonePlanId !== basis.id || receipt.milestonePlanRevision !== BigInt(basis.revision) ||
      receipt.scheduleBasisDate?.toISOString().slice(0, 10) !== basis.statutoryFilingCutoff) throw stale();

  const scope = context.scope;
  const item = await tx.workflowTaskPlanReceiptItem.findFirst({ where: {
    ...scope, receiptId: receipt.id, ordinal: 1, templateRevisionId: step.templateRevisionId, templateStepId: step.id,
  } });
  if (!item) throw stale();
  const [binding, task, link] = await Promise.all([
    tx.workflowTaskBinding.findFirst({ where: { ...scope, id: item.workflowTaskBindingId, workTaskId: item.workTaskId },
      select: { revision: true, generation: true, heldAt: true, assigneeUserIdSnapshot: true } }),
    tx.workTask.findFirst({ where: { ...scope, id: item.workTaskId }, select: { assigneeUserId: true, status: true, dueDate: true } }),
    tx.workflowTaskPlanPbcDraftLink.findFirst({ where: { ...scope, receiptId: receipt.id, itemOrdinal: 1,
      templateRevisionId: step.templateRevisionId, templateStepId: step.id, workTaskId: item.workTaskId,
      workflowTaskBindingId: item.workflowTaskBindingId } }),
  ]);
  if (!binding || binding.generation !== 1 || !task || task.assigneeUserId !== binding.assigneeUserIdSnapshot ||
      !task.assigneeUserId || task.dueDate?.toISOString().slice(0, 10) !== dueDate) throw stale();
  const draft = link && await tx.nativePbcDraft.findFirst({ where: { ...scope, id: link.nativePbcDraftId,
    planLinkId: link.id, createdByUserId: actor.userId, firmOwnerUserId: actor.userId, state: 'DRAFT', revision: 1n },
    select: { id: true, clientMembershipId: true, clientOwnerUserId: true, firmOwnerUserId: true, reviewerUserId: true,
      state: true, contentHash: true } });
  if (link && !draft) throw stale();
  return { item, draft, revision: binding.revision, assignee: task.assigneeUserId,
    writable: !binding.heldAt && ['OPEN', 'IN_PROGRESS'].includes(task.status) && !link,
    stamp: [item.receiptId, item.workflowTaskBindingId, item.workTaskId, String(binding.revision), binding.generation,
      binding.heldAt, task.status, task.dueDate, task.assigneeUserId, link?.id ?? null, draft?.contentHash ?? null] };
}

/** Preview a typed document step only under the same live commercial, participant,
 * management and staff-session checks as a native draft. Execution of this plan
 * records the work and a blocking prerequisite, not a client-facing request. */
export async function deferredPlanDocument(tx: Prisma.TransactionClient, actor: EngagementActor, engagementId: string,
  steps: WorkflowTemplateStep[], dueDates: ReadonlyMap<string, string | null>, hasExtraWork: boolean, selections: Selection[],
  previous: Plan | null, basis: Schedule | null) {
  if (!steps.some(step => step.pbcObjective !== null || step.pbcRequestReference !== null)) {
    if (selections.length) throw unsupported();
    return null;
  }
  if (!hasSession(actor)) throw denied();
  const step = steps[0], dueDate = step && dueDates.get(step.stableKey);
  if (hasExtraWork || steps.length !== 1 || !step?.requiredTask || !dueDate || step.dueDateOffsetDays === null ||
      step.applicabilityCondition !== null || step.pbcRequestReference !== null || !step.pbcObjective ||
      !step.pbcArea || !step.pbcRequestedFormat || !step.pbcConfidentiality || !step.pbcAcceptanceCriteria) throw unsupported();

  const context = await nativePbcDraftAuthority(tx, actor, engagementId);
  if (!await canManageEngagement(tx, actor, context.scope) || context.expires <= Date.now()) throw denied();
  if (step.pbcEntityScope !== context.entityScope) throw unsupported();
  const retained = previous ? await retainedDocument(tx, context, actor, previous, step, dueDate, basis) : null;
  const draft = retained?.draft;
  const selected = selections[0];
  if (selections.length > 1 || (selected && selected.stepKey !== step.stableKey)) throw unsupported();
  if (draft && selected && (draft.clientOwnerUserId !== selected.clientOwnerUserId ||
      draft.firmOwnerUserId !== selected.firmOwnerUserId || draft.reviewerUserId !== selected.reviewerUserId)) throw stale();
  const owners = draft ?? selected;
  const member = owners && context.clientOwners.find(c => c.id === owners.clientOwnerUserId);
  if (owners && (owners.firmOwnerUserId !== actor.userId || !member ||
      context.clientOwners.filter(c => c.id === owners.clientOwnerUserId).length !== 1 ||
      (draft && member.membershipId !== draft.clientMembershipId) ||
      !context.reviewers.some(r => r.id === owners.reviewerUserId))) throw denied();
  const clientOwners = retained ? context.clientOwners.map(c => ({ userId: c.id, displayName: c.email })) : [];
  const reviewers = retained ? context.reviewers.map(r => ({ userId: r.id, displayName: r.name })) : [];
  const firmOwners = retained ? [{ userId: actor.userId, displayName: actor.displayName?.trim() || actor.email }] : [];
  if (clientOwners.length > 100 || reviewers.length > 100 || new Set(clientOwners.map(o => o.userId)).size !== clientOwners.length ||
      [...clientOwners, ...firmOwners, ...reviewers].some(o => !o.displayName || o.displayName.length > 200)) throw unsupported();
  const definition = { objective: step.pbcObjective, entityScope: context.entityScope, area: step.pbcArea,
    requestedFormat: step.pbcRequestedFormat, controlTotals: step.pbcControlTotals,
    confidentiality: step.pbcConfidentiality, acceptanceCriteria: step.pbcAcceptanceCriteria };
  const pbc = { state: draft ? 'LINKED' : selected ? 'READY_DRAFT' : 'OWNERS_REQUIRED', reference: null, definition,
    periodStart: context.periodStart, periodEnd: context.periodEnd, dueDate,
    clientOwnerUserId: owners?.clientOwnerUserId ?? null, firmOwnerUserId: owners?.firmOwnerUserId ?? null,
    reviewerUserId: owners?.reviewerUserId ?? null, pbcRequestId: draft?.id ?? null, pbcRequestState: draft?.state ?? null };
  return { pbc, reviewBasis: context.reviewBasis, retained, clientOwners, firmOwners, reviewers,
    clientMembershipId: member?.membershipId, canCreate: !!retained?.writable && !!selected };
}

/** Both rows are insert-only. Deferred foreign keys require the new draft
 * and the exact plan link in this transaction. Only the database advances
 * the binding and writes its activity after the link has been inserted. */
export async function persistPlanDocument(tx: Prisma.TransactionClient, actor: StaffSessionActor,
  document: NonNullable<Awaited<ReturnType<typeof deferredPlanDocument>>>) {
  const { retained, pbc, reviewBasis, clientMembershipId } = document;
  if (!retained?.writable || !clientMembershipId || !pbc.clientOwnerUserId || !pbc.reviewerUserId ||
      pbc.firmOwnerUserId !== actor.userId || pbc.state !== 'READY_DRAFT') throw stale();
  const { firmId, clientId, engagementId, receiptId, ordinal, templateRevisionId, templateStepId,
    workflowTaskBindingId, workTaskId } = retained.item;
  const verified = await nativePbcDraftAuthority(tx, actor, engagementId);
  if (verified.reviewBasis !== reviewBasis || verified.scope.clientId !== clientId || verified.scope.firmId !== firmId) throw stale();
  if (await tx.nativePbcDraft.count({ where: { ...verified.scope, createdByUserId: actor.userId } }) >= 2000)
    throw refusal('gate.blocked', 'This draft list is at capacity.');
  const { objective, entityScope, area, requestedFormat, controlTotals, confidentiality, acceptanceCriteria } = pbc.definition;
  const linkId = uuidv7(), draftId = uuidv7(), epoch = BigInt(actor.generation);
  await tx.$executeRaw`INSERT INTO "NativePbcDraft" (id,"firmId","clientId","engagementId","planLinkId",
    "clientMembershipId","clientOwnerUserId","createdByUserId","reviewerUserId","requestId","actorEpoch","reviewBasis",
    "dueDate",objective,"entityScope",area,"requestedFormat","controlTotals",confidentiality,"acceptanceCriteria")
    VALUES (${draftId}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${linkId}::uuid,
      ${clientMembershipId}::uuid,${pbc.clientOwnerUserId}::uuid,${actor.userId}::uuid,${pbc.reviewerUserId}::uuid,
      ${linkId}::uuid,${epoch},${reviewBasis},${pbc.dueDate}::date,${objective},${entityScope},${area},${requestedFormat},
      ${controlTotals ?? ''},${confidentiality},${acceptanceCriteria})`;
  await tx.$executeRaw`INSERT INTO "WorkflowTaskPlanPbcDraftLink" (id,"firmId","clientId","engagementId",
    "receiptId","itemOrdinal","templateRevisionId","templateStepId","workflowTaskBindingId","workTaskId",
    "nativePbcDraftId","previousTaskRevision","actorUserId","actorEpoch") VALUES (
      ${linkId}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${receiptId}::uuid,${ordinal},
      ${templateRevisionId}::uuid,${templateStepId}::uuid,${workflowTaskBindingId}::uuid,${workTaskId}::uuid,
      ${draftId}::uuid,${retained.revision},${actor.userId}::uuid,${epoch})`;
}

import type { Prisma, WorkflowTemplateStep } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, refusal } from './billing.js';
import { canManageEngagement, type EngagementActor } from './engagement-authority.js';
import { nativePbcDraftAuthority } from './native-pbc-drafts.js';

type Selection = { stepKey: string; clientOwnerUserId: string; firmOwnerUserId: string; reviewerUserId: string };
const unsupported = () => refusal('workflow.plan-preview-unsupported',
  'Only a single required scheduled document step without other prerequisites can be deferred.');
const hasSession = (actor: EngagementActor): actor is StaffSessionActor => 'sessionId' in actor && 'staff' in actor && actor.staff === true;

/** Preview a typed document step only under the same live commercial, participant,
 * management and staff-session checks as a native draft. Execution of this plan
 * records the work and a blocking prerequisite, not a client-facing request. */
export async function deferredPlanDocument(tx: Prisma.TransactionClient, actor: EngagementActor, engagementId: string,
  steps: WorkflowTemplateStep[], dueDates: ReadonlyMap<string, string | null>, hasExtraWork: boolean, selections: Selection[]) {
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
  const selected = selections[0];
  if (selections.length > 1 || (selected && selected.stepKey !== step.stableKey)) throw unsupported();
  if (selected && (selected.firmOwnerUserId !== actor.userId ||
      context.clientOwners.filter(c => c.id === selected.clientOwnerUserId).length !== 1 ||
      !context.reviewers.some(r => r.id === selected.reviewerUserId))) throw denied();
  const definition = { objective: step.pbcObjective, entityScope: context.entityScope, area: step.pbcArea,
    requestedFormat: step.pbcRequestedFormat, controlTotals: step.pbcControlTotals,
    confidentiality: step.pbcConfidentiality, acceptanceCriteria: step.pbcAcceptanceCriteria };
  const pbc = { state: selected ? 'READY_DRAFT' : 'OWNERS_REQUIRED', reference: null, definition,
    periodStart: context.periodStart, periodEnd: context.periodEnd, dueDate,
    clientOwnerUserId: selected?.clientOwnerUserId ?? null, firmOwnerUserId: selected?.firmOwnerUserId ?? null,
    reviewerUserId: selected?.reviewerUserId ?? null, pbcRequestId: null, pbcRequestState: null };
  return { pbc, reviewBasis: context.reviewBasis };
}

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { refusal } from './billing.js';

const calendarDate = z.iso.date().refine(date => !date.startsWith('0000-'));
const stepKey = z.string().min(1).max(80).refine(value => value === value.trim());
const packItem = z.strictObject({
  stepKey,
  objective: z.string().trim().min(1).max(2000).nullish(),
  dueDate: calendarDate.nullish(),
});

/** Only one exact retained typed document step, unsent. Invalid queue requests
 * are refused at decoding; no provider/portal action is possible in this module. */
export const nativePbcPack = z.strictObject({
  items: z.tuple([packItem]),
  queueForDelivery: z.literal(false, { error: 'This PBC pack can create only an unsent draft.' }),
});

type Definition = Readonly<{
  objective: string; entityScope: string; area: string; requestedFormat: string; controlTotals: string | null;
  confidentiality: string; acceptanceCriteria: string;
}>;
type PbcStep = Readonly<{
  templateStepId: string; stepKey: string; title: string;
  pbc: Readonly<{
    state: string; definition: Definition | null; periodStart: string; periodEnd: string; dueDate: string | null;
    clientOwnerUserId: string | null; firmOwnerUserId: string | null; reviewerUserId: string | null;
    pbcRequestId: string | null;
  }> | null;
}>;
export type NativePbcPackPlan = Readonly<{
  engagementId: string; templateRevisionId: string; templateVersion: number; previewDigest: string;
  steps: readonly PbcStep[];
}>;
type Actor = Readonly<{ userId: string; firmId: string; generation: string }>;

const canonicalUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const uuid = (value: string | null): value is string =>
  value !== null && canonicalUuid.test(value) && value !== '00000000-0000-0000-0000-000000000000';
const bounded = (value: string, max: number) => value.length > 0 && value.length <= max && value === value.trim();
const unavailable = () => refusal('workflow.plan-pbc-pack-unavailable',
  'Refresh the retained plan and select one ready request with current assigned owners.');
const changed = () => refusal('workflow.plan-pbc-pack-unsupported',
  'This unsent draft must retain its scheduled due date and reviewed template description.');

function definitionFields(definition: Definition): Definition {
  if (!bounded(definition.objective, 2000) || !bounded(definition.entityScope, 500) || !bounded(definition.area, 200) ||
      !bounded(definition.requestedFormat, 200) || !bounded(definition.confidentiality, 100) ||
      !bounded(definition.acceptanceCriteria, 4000) ||
      (definition.controlTotals !== null && !bounded(definition.controlTotals, 2000))) throw unavailable();
  const { objective, entityScope, area, requestedFormat, controlTotals, confidentiality, acceptanceCriteria } = definition;
  return { objective, entityScope, area, requestedFormat, controlTotals, confidentiality, acceptanceCriteria };
}

/** Review wire corresponds to .NET 68b7367 EngagementWorkflowPlanService.PbcPacks.
 * Caller owns exact authorization/currentness and already-instantiated proof.
 * Digest is domain-separated for this native protocol, not a .NET hash: it binds
 * this implementation's independently verified plan digest and stable DTO order. */
export function reviewNativePbcPack(actor: Actor, plan: NativePbcPackPlan, pack: z.infer<typeof nativePbcPack>) {
  if (pack.queueForDelivery !== false) throw changed();
  const [selection] = pack.items, [step] = plan.steps;
  if (plan.steps.length !== 1 || !step || selection.stepKey !== step.stepKey || !stepKey.safeParse(step.stepKey).success ||
      !bounded(step.title, 200) || !uuid(step.templateStepId) || !uuid(plan.engagementId) || !uuid(plan.templateRevisionId) ||
      !uuid(actor.firmId) || !uuid(actor.userId) || !/^(?:0|[1-9][0-9]{0,18})$/.test(actor.generation) ||
      BigInt(actor.generation) > 9223372036854775807n || !/^[0-9a-f]{64}$/.test(plan.previewDigest) ||
      !Number.isInteger(plan.templateVersion) || plan.templateVersion < 1 || plan.templateVersion > 2147483647) throw unavailable();
  const pbc = step.pbc;
  if (!pbc || pbc.state !== 'READY_DRAFT' || pbc.pbcRequestId !== null || !pbc.definition ||
      pbc.dueDate === null || !calendarDate.safeParse(pbc.dueDate).success ||
      !calendarDate.safeParse(pbc.periodStart).success || !calendarDate.safeParse(pbc.periodEnd).success ||
      pbc.periodStart > pbc.periodEnd || !uuid(pbc.clientOwnerUserId) || !uuid(pbc.firmOwnerUserId) ||
      !uuid(pbc.reviewerUserId) || pbc.firmOwnerUserId !== actor.userId || pbc.reviewerUserId === pbc.firmOwnerUserId ||
      pbc.clientOwnerUserId === pbc.firmOwnerUserId || pbc.clientOwnerUserId === pbc.reviewerUserId) throw unavailable();
  const definition = definitionFields(pbc.definition);
  if ((selection.objective != null && selection.objective !== definition.objective) ||
      (selection.dueDate != null && selection.dueDate !== pbc.dueDate)) throw changed();
  const { engagementId, templateRevisionId, templateVersion } = plan;
  const item = { stepKey: step.stepKey, templateStepId: step.templateStepId, title: step.title, definition,
    periodStart: pbc.periodStart, periodEnd: pbc.periodEnd, dueDate: pbc.dueDate,
    clientOwnerUserId: pbc.clientOwnerUserId, firmOwnerUserId: pbc.firmOwnerUserId,
    reviewerUserId: pbc.reviewerUserId, recipientEmail: null };
  const queueForDelivery = false;
  const items = [item];
  const reviewDigest = createHash('sha256').update(JSON.stringify([
    'auditspherejs.native-pbc-pack-review.v1', actor.firmId, actor.userId, actor.generation,
    engagementId, templateRevisionId, templateVersion, plan.previewDigest, queueForDelivery, items,
  ])).digest('hex');
  return { engagementId, templateRevisionId, templateVersion, reviewDigest, queueForDelivery, items };
}

import type { Prisma } from '../../generated/prisma/client.js';
import { observeWorkflowProcedures, retainedWorkflowRequests } from '../fieldwork/public.js';
import { planningBasis } from '../governance/public.js';
import { denied, refusal } from './billing.js';

const materiality = 'CURRENT_MATERIALITY_APPROVED';
const acceptedPbc = 'PBC_ACCEPTED_OR_CLOSED';
const reviewedProcedure = 'CURRENT_PROCEDURE_REVIEWED';
const invalid = (message: string) => refusal('workflow.plan-invalid', message);
const blocked = (message: string) => refusal('gate.blocked', message);

type Scope = { firmId: string; clientId: string; engagementId: string };
type Declaration = { templateStepId: string; requirementKey: string; kind: string };
type Selection = { stepKey: string; requirementKey: string; sourceId: string };
type Observation = {
  sourceId: string | null; bindingRequired: boolean; satisfied: boolean; sourceState: string; message: string;
  sourceRevision: number | null; inputGeneration: number | null;
};
type EvidenceView = Observation & { requirementKey: string; kind: string };
const selectionKey = (step: string, requirement: string) => JSON.stringify([step, requirement]);
const positiveInteger = (value: bigint) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw blocked('The evidence revision or generation is outside the supported range.');
  return n;
};

/** A materiality requirement is contextual. A retained rule never freezes or grants approval. */
export async function currentTaskMateriality(tx: Prisma.TransactionClient, scope: Scope) {
  const safety = await tx.client.findFirst({ where: { id: scope.clientId, firmId: scope.firmId }, select: { inputGeneration: true } });
  if (!safety) throw denied();
  return materialityStatus(await planningBasis(tx, scope.engagementId), scope, positiveInteger(safety.inputGeneration));
}

function materialityStatus(basis: Awaited<ReturnType<typeof planningBasis>> | null, scope: Scope, generation: number) {
  const assessment = basis?.assessment;
  if (assessment && (assessment.firmId !== scope.firmId || assessment.clientId !== scope.clientId || assessment.engagementId !== scope.engagementId))
    throw denied();
  const satisfied = basis?.ready === true;
  return {
    bindingRequired: false, satisfied, sourceId: assessment?.id ?? null,
    sourceState: satisfied ? 'APPROVED' : !assessment ? 'MISSING' : !basis?.current ? 'STALE' :
      assessment.status === 'APPROVED' ? 'APPROVAL_UNVERIFIED' : assessment.status,
    message: satisfied ? 'Current source-bound materiality has independent Partner approval.' :
      'Recalculate or independently approve the current materiality in audit planning.',
    sourceRevision: assessment?.mappingVersion ?? null, inputGeneration: generation,
  };
}

/** Caller owns the authenticated, repeatable-read engagement snapshot. No result authorizes binding or clearance. */
export async function previewPlanEvidence(tx: Prisma.TransactionClient, scope: Scope, steps: ReadonlyMap<string, string>,
  requirements: Declaration[], selections: Selection[]) {
  const selected = new Map<string, string>();
  for (const { stepKey, requirementKey, sourceId } of selections) {
    const key = selectionKey(stepKey, requirementKey);
    if (selected.has(key)) throw invalid('Evidence selections must use unique template step and requirement keys with non-empty source IDs.');
    selected.set(key, sourceId);
  }

  const byStep = new Map<string, EvidenceView[]>();
  const identities = new Map<string, Set<string>>();
  const pbcIds = new Set<string>(), procedureIds = new Set<string>();
  const resolved = requirements.map(req => {
    const stepKey = steps.get(req.templateStepId);
    if (!stepKey || ![materiality, acceptedPbc, reviewedProcedure].includes(req.kind))
      throw blocked('The published template has unsupported evidence requirements.');
    const key = selectionKey(stepKey, req.requirementKey);
    const sourceId = selected.get(key) ?? null;
    selected.delete(key);
    if (req.kind === materiality && sourceId)
      throw invalid('Current materiality resolves from the engagement context and does not accept a selected source.');
    if (sourceId || req.kind === materiality) {
      const perStep = identities.get(stepKey) ?? new Set<string>();
      const identity = req.kind + ':' + (sourceId ?? '');
      if (perStep.has(identity))
        throw invalid(`Step '${stepKey}' binds more than one prerequisite to the same evidence kind and source. Choose a distinct exact source for each declaration.`);
      perStep.add(identity);
      identities.set(stepKey, perStep);
    }
    if (req.kind === acceptedPbc && sourceId) pbcIds.add(sourceId);
    if (req.kind === reviewedProcedure && sourceId) procedureIds.add(sourceId);
    return { ...req, sourceId };
  });
  if (selected.size) throw invalid('An evidence selection references a step or requirement outside this template revision.');
  if (requirements.length > steps.size * 8) throw blocked('The published template has excessive evidence requirements.');
  if (!requirements.length) return { byStep, fingerprint: null };
  const counts = new Map<string, number>();
  for (const { templateStepId } of requirements) {
    const n = (counts.get(templateStepId) ?? 0) + 1;
    if (n > 8) throw blocked('The published template has excessive evidence requirements.');
    counts.set(templateStepId, n);
  }
  const safety = await tx.client.findFirst({ where: { id: scope.clientId, firmId: scope.firmId }, select: { inputGeneration: true } });
  if (!safety) throw denied();
  const generation = positiveInteger(safety.inputGeneration);
  const [basis, requests, procedures] = await Promise.all([
    requirements.some(r => r.kind === materiality) ? planningBasis(tx, scope.engagementId) : null,
    retainedWorkflowRequests(tx, scope, [...pbcIds]),
    observeWorkflowProcedures(tx, scope, [...procedureIds], safety.inputGeneration),
  ]);
  if (requests.size !== pbcIds.size || procedures.size !== procedureIds.size) throw denied();
  const assessment = basis?.assessment;
  const contextual = materialityStatus(basis, scope, generation);
  const fingerprint: unknown[] = [generation, assessment ? [
    assessment.id, assessment.inputHash, assessment.periodMappingId, assessment.publicationId, assessment.datasetDigest,
    assessment.invalidation?.id ?? null, basis?.current, basis?.independent,
  ] : null];
  for (const { templateStepId, requirementKey, kind, sourceId } of resolved) {
    let observation: Observation;
    if (kind === materiality) observation = contextual;
    else if (!sourceId) {
      observation = { sourceId: null, bindingRequired: true, satisfied: false, sourceState: 'SOURCE_REQUIRED',
        message: `Select the exact ${kind === acceptedPbc ? 'PBC request' : 'audit procedure'} in this engagement.`,
        sourceRevision: null, inputGeneration: null };
    } else if (kind === acceptedPbc) {
      const request = requests.get(sourceId);
      if (!request) throw denied();
      if (!request.state.trim() || request.state.length > 80) throw blocked('The PBC request state is unsupported.');
      const accepted = request.state === 'ACCEPTED' || request.state === 'CLOSED';
      observation = { sourceId, bindingRequired: true, satisfied: accepted, sourceState: request.state,
        message: accepted ? 'The exact PBC request is accepted or closed.' : 'Accept or close the exact PBC request in its workspace.',
        sourceRevision: positiveInteger(request.revision), inputGeneration: generation };
      fingerprint.push([sourceId, request.updatedAt]);
    } else {
      const procedure = procedures.get(sourceId);
      if (!procedure) throw denied();
      const { fingerprint: proof, ...status } = procedure;
      observation = { sourceId, bindingRequired: true, satisfied: false, ...status };
      fingerprint.push(proof);
    }
    const views = byStep.get(templateStepId) ?? [];
    views.push({ requirementKey, kind, ...observation });
    byStep.set(templateStepId, views);
  }
  return { byStep, fingerprint };
}

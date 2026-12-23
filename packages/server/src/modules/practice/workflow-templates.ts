import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { activeGrants, isActive, roleCapabilityAllowed } from '../../platform/authorization.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { denied, lockFirm, refusal } from './billing.js';
import { uuidv7 } from '../../platform/uuid.js';
import { canReadEngagement } from './engagement-authority.js';

/**
 * Practice workflow templates (source WorkflowTemplateService, docs/parity D-P28): firm-wide operational checklist
 * templates. They only organise work and never satisfy a professional, commercial, lifecycle, release or archive gate.
 * A firm Partner drafts and edits a revision; another firm Partner, neither its author nor its last editor, reviews the
 * exact draft; a Partner then publishes the exact reviewed revision, superseding the published one. Every published
 * revision is content-locked by its digest here and by triggers in the database; a later change is a new revision.
 */
type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

const PHASES = ['CLIENT_ONBOARDING', 'AUDIT_PLANNING', 'AUDIT_FIELDWORK', 'MANAGER_REVIEW', 'PARTNER_SIGNOFF', 'REPORT_DELIVERY', 'ARCHIVE_CLOSE'];
const STAFFING_LEVELS = ['ENGAGEMENT_PARTNER', 'AUDIT_MANAGER', 'SENIOR_AUDITOR', 'STAFF_ASSOCIATE'];
const CURRENT_MATERIALITY = 'CURRENT_MATERIALITY_APPROVED';
const EVIDENCE_KINDS = [CURRENT_MATERIALITY, 'PBC_ACCEPTED_OR_CLOSED', 'CURRENT_PROCEDURE_REVIEWED'];
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const ROUTE = /^[A-Za-z0-9._-]*$/;
const INVALID = 'workflow.template-invalid';
const DRAFT = 'DRAFT';
const REVIEWED = 'REVIEWED';
const PUBLISHED = 'PUBLISHED';
const SUPERSEDED = 'SUPERSEDED';

/** .NET string.Trim and IsNullOrWhiteSpace: Unicode white space only. */
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const blankToNull = (value: string | null) => value === null || trim(value) === '' ? null : trim(value);
/** StringComparer.OrdinalIgnoreCase over the ASCII keys the step-key pattern allows. */
const fold = (value: string) => value.toUpperCase();
const ignoreCaseOrder = (left: string, right: string) => {
  const a = fold(left), b = fold(right);
  return a < b ? -1 : a > b ? 1 : 0;
};
const ordinalOrder = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

export type WorkflowTemplatePbcRequest = {
  objective: string | null; entityScope: string | null; area: string | null; requestedFormat: string | null;
  controlTotals: string | null; confidentiality: string | null; acceptanceCriteria: string | null;
};
export type WorkflowTemplateStepRequest = {
  stableKey: string | null; phase: string | null; title: string | null; instructions: string | null;
  suggestedStaffingLevel: string | null; estimatedEffortMinutes: number | null; dueDateOffsetDays: number | null;
  pbcRequestReference: string | null; requiredTask: boolean; sortOrder: number; dependsOnStepKeys: (string | null)[] | null;
  pbcDefinition: WorkflowTemplatePbcRequest | null; taskGroupName: string | null;
  evidenceRequirements: { requirementKey: string | null; kind: string | null }[] | null; applicabilityCondition: string | null;
};
export type WorkflowTemplateDraftRequest = {
  templateId: string | null; name: string | null; serviceRoute: string | null; industryKey: string | null;
  steps: WorkflowTemplateStepRequest[] | null; expectedRevision: number | null;
};

type PbcDefinition = {
  objective: string; entityScope: string; area: string; requestedFormat: string; controlTotals: string | null;
  confidentiality: string; acceptanceCriteria: string;
};
type Step = {
  stableKey: string; phase: string; title: string; instructions: string; suggestedStaffingLevel: string | null;
  estimatedEffortMinutes: number | null; dueDateOffsetDays: number | null; pbcRequestReference: string | null;
  requiredTask: boolean; sortOrder: number; dependsOnStepKeys: string[]; pbcDefinition: PbcDefinition | null;
  taskGroupName: string | null; evidenceRequirements: { requirementKey: string; kind: string }[]; applicabilityCondition: string | null;
};
type Definition = { name: string; serviceRoute: string; industryKey: string | null; steps: Step[] };

/** Source ReadRoles: any internal staff member holding a current firm-wide read grant, or a firm-wide Partner. */
async function canRead(actor: Actor, client: Tx | typeof db = db): Promise<boolean> {
  const at = new Date();
  const [identity, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    activeGrants(client, actor.userId, 'ENGAGEMENT_READ', at),
  ]);
  if (identity?.active && roleCapabilityAllowed(identity.role, 'ENGAGEMENT_READ', identity.role) &&
      grants.some(grant => isActive(grant, at) && grant.firmId === actor.firmId && grant.clientId === null && grant.engagementId === null))
    return true;
  return canConfigure(actor, client);
}

/** Source ConfigureRoles (Administrator, Partner) with RequireFirmWide: a firm-wide Partner (D-P14, D-P10). */
const canConfigure = (actor: Actor, client: Tx | typeof db = db) => firmPartnerAuthority(actor, true, new Date(), client);

function normalizePbc(pbc: WorkflowTemplatePbcRequest | null): PbcDefinition | null {
  if (pbc === null) return null;
  return {
    objective: trim(pbc.objective ?? ''), entityScope: trim(pbc.entityScope ?? ''), area: trim(pbc.area ?? ''),
    requestedFormat: trim(pbc.requestedFormat ?? ''), controlTotals: blankToNull(pbc.controlTotals),
    confidentiality: trim(pbc.confidentiality ?? ''), acceptanceCriteria: trim(pbc.acceptanceCriteria ?? ''),
  };
}

const validPbc = (pbc: PbcDefinition) =>
  pbc.objective.length >= 1 && pbc.objective.length <= 2000 && pbc.entityScope.length >= 1 && pbc.entityScope.length <= 500 &&
  pbc.area.length >= 1 && pbc.area.length <= 200 && pbc.requestedFormat.length >= 1 && pbc.requestedFormat.length <= 200 &&
  (pbc.controlTotals?.length ?? 0) <= 2000 && pbc.confidentiality.length >= 1 && pbc.confidentiality.length <= 100 &&
  pbc.acceptanceCriteria.length >= 1 && pbc.acceptanceCriteria.length <= 4000;

const between = (value: number | null, low: number, high: number) => value === null || (value >= low && value <= high);

/** Source NormalizeAndValidate, check for check and message for message. */
export function normalizeWorkflowTemplate(request: Omit<WorkflowTemplateDraftRequest, 'templateId' | 'expectedRevision'>):
  { value: Definition; error: null } | { value: null; error: string } {
  const fail = (error: string) => ({ value: null, error });
  const name = trim(request.name ?? '');
  const route = trim(request.serviceRoute ?? '');
  const industry = blankToNull(request.industryKey);
  if (name.length < 2 || name.length > 160 || route.length < 1 || route.length > 50 || !ROUTE.test(route) || (industry?.length ?? 0) > 80)
    return fail('Enter a template name, a valid service route, and an optional industry key within the allowed lengths.');
  if (request.steps === null || request.steps.length < 1 || request.steps.length > 500)
    return fail('A template must contain 1 to 500 steps.');
  const steps: Step[] = request.steps.map(s => ({
    stableKey: trim(s.stableKey ?? ''), phase: s.phase ?? '', title: trim(s.title ?? ''), instructions: trim(s.instructions ?? ''),
    suggestedStaffingLevel: blankToNull(s.suggestedStaffingLevel), estimatedEffortMinutes: s.estimatedEffortMinutes,
    dueDateOffsetDays: s.dueDateOffsetDays, pbcRequestReference: blankToNull(s.pbcRequestReference), requiredTask: s.requiredTask,
    sortOrder: s.sortOrder, dependsOnStepKeys: (s.dependsOnStepKeys ?? []).map(key => trim(key ?? '')),
    pbcDefinition: normalizePbc(s.pbcDefinition), taskGroupName: blankToNull(s.taskGroupName),
    evidenceRequirements: (s.evidenceRequirements ?? []).map(requirement => ({
      requirementKey: trim(requirement.requirementKey ?? ''), kind: trim(requirement.kind ?? ''),
    })),
    applicabilityCondition: blankToNull(s.applicabilityCondition),
  }));
  // Folded key -> the step's own key, so a dependency written in another case names the same step (D-P28).
  const keys = new Map<string, string>();
  for (const step of steps) {
    if (step.stableKey.length < 1 || step.stableKey.length > 80 || !KEY.test(step.stableKey) || keys.has(fold(step.stableKey)))
      return fail('Step keys must be unique, stable identifiers of at most 80 characters.');
    keys.set(fold(step.stableKey), step.stableKey);
    if (!PHASES.includes(step.phase) || step.title.length < 1 || step.title.length > 200 || step.instructions.length > 4000 ||
        (step.suggestedStaffingLevel !== null && !STAFFING_LEVELS.includes(step.suggestedStaffingLevel)) ||
        !between(step.estimatedEffortMinutes, 1, 1_000_000) || !between(step.dueDateOffsetDays, -3650, 3650) ||
        (step.pbcRequestReference?.length ?? 0) > 120 || (step.taskGroupName?.length ?? 0) > 120 ||
        step.sortOrder < 1 || step.sortOrder > 100_000)
      return fail(`Step '${step.stableKey}' has an unknown phase or a field outside its allowed range.`);
    if ((step.applicabilityCondition?.length ?? 0) > 500 || (step.applicabilityCondition !== null && !step.requiredTask))
      return fail(`Step '${step.stableKey}' may state an applicability condition of at most 500 characters, and only when it is required.`);
    if (step.dependsOnStepKeys.length > 100 || new Set(step.dependsOnStepKeys.map(fold)).size !== step.dependsOnStepKeys.length)
      return fail(`Step '${step.stableKey}' has duplicate or excessive dependencies.`);
    if (step.evidenceRequirements.length > 8)
      return fail(`Step '${step.stableKey}' may declare at most eight evidence requirements.`);
    const requirementKeys = new Set<string>();
    for (const requirement of step.evidenceRequirements) {
      if (requirement.requirementKey.length < 1 || requirement.requirementKey.length > 80 || !KEY.test(requirement.requirementKey) ||
          requirementKeys.has(fold(requirement.requirementKey)) || !EVIDENCE_KINDS.includes(requirement.kind))
        return fail(`Step '${step.stableKey}' has an invalid or duplicate evidence requirement key or unsupported evidence kind.`);
      requirementKeys.add(fold(requirement.requirementKey));
    }
    if (step.evidenceRequirements.filter(requirement => requirement.kind === CURRENT_MATERIALITY).length > 1)
      return fail(`Step '${step.stableKey}' may declare current approved materiality only once.`);
    if (step.pbcDefinition !== null && (step.dueDateOffsetDays === null || !validPbc(step.pbcDefinition)))
      return fail(`Step '${step.stableKey}' has an incomplete PBC request definition. Enter the objective, entity scope, area, requested format, confidentiality and acceptance criteria within their limits, and a due-date offset.`);
  }
  if (new Set(steps.map(step => step.sortOrder)).size !== steps.length)
    return fail('Each template step must have a distinct order number.');
  for (const step of steps)
    for (const predecessor of step.dependsOnStepKeys)
      if (!keys.has(fold(predecessor)) || fold(predecessor) === fold(step.stableKey))
        return fail(`Step '${step.stableKey}' references an unknown or self dependency '${predecessor}'.`);
  for (const step of steps) step.dependsOnStepKeys = step.dependsOnStepKeys.map(predecessor => keys.get(fold(predecessor))!);
  if (hasCycle(steps)) return fail('Template dependencies must form an acyclic graph.');
  return { value: { name, serviceRoute: route, industryKey: industry, steps }, error: null };
}

function hasCycle(steps: Step[]): boolean {
  const edges = new Map(steps.map(step => [fold(step.stableKey), step.dependsOnStepKeys.map(fold)]));
  const state = new Map<string, 1 | 2>();
  const visit = (key: string): boolean => {
    const seen = state.get(key);
    if (seen !== undefined) return seen === 1;
    state.set(key, 1);
    for (const predecessor of edges.get(key)!) if (visit(predecessor)) return true;
    state.set(key, 2);
    return false;
  };
  return [...edges.keys()].some(visit);
}

/**
 * Source Digest: SHA-256 of the .NET Web JSON of the definition, steps in sort order. Each step keeps the shape of the
 * source release that introduced its fields, so a step without them hashes as it did before; a conditional step wraps
 * that shape with its condition.
 */
export function workflowTemplateDigest(definition: Definition): string {
  const stepDigest = (step: Step) => {
    const base = {
      stableKey: step.stableKey, phase: step.phase, title: step.title, instructions: step.instructions,
      suggestedStaffingLevel: step.suggestedStaffingLevel, estimatedEffortMinutes: step.estimatedEffortMinutes,
      dueDateOffsetDays: step.dueDateOffsetDays, pbcRequestReference: step.pbcRequestReference, requiredTask: step.requiredTask,
      sortOrder: step.sortOrder, dependencies: [...step.dependsOnStepKeys].sort(ignoreCaseOrder),
    };
    const pbc = step.pbcDefinition === null ? null : {
      objective: step.pbcDefinition.objective, entityScope: step.pbcDefinition.entityScope, area: step.pbcDefinition.area,
      requestedFormat: step.pbcDefinition.requestedFormat, controlTotals: step.pbcDefinition.controlTotals,
      confidentiality: step.pbcDefinition.confidentiality, acceptanceCriteria: step.pbcDefinition.acceptanceCriteria,
    };
    if (step.evidenceRequirements.length > 0)
      return {
        ...base, taskGroupName: step.taskGroupName, pbcDefinition: pbc,
        evidenceRequirements: [...step.evidenceRequirements].sort((a, b) => ordinalOrder(a.requirementKey, b.requirementKey))
          .map(requirement => ({ requirementKey: requirement.requirementKey, kind: requirement.kind })),
      };
    if (pbc === null && step.taskGroupName === null) return base;
    if (pbc === null) return { ...base, taskGroupName: step.taskGroupName };
    if (step.taskGroupName === null) return { ...base, pbcDefinition: pbc };
    return { ...base, taskGroupName: step.taskGroupName, pbcDefinition: pbc };
  };
  return dotnetJsonHash({
    name: definition.name, serviceRoute: definition.serviceRoute, industryKey: definition.industryKey,
    steps: [...definition.steps].sort((a, b) => a.sortOrder - b.sortOrder).map(step => step.applicabilityCondition === null
      ? stepDigest(step) : { step: stepDigest(step), applicabilityCondition: step.applicabilityCondition }),
  });
}

type RevisionRow = {
  id: string; firmId: string; templateId: string; version: number; name: string; serviceRoute: string; industryKey: string | null;
  status: string; contentDigest: string; createdByUserId: string; createdAt: Date; lastEditedByUserId: string; updatedAt: Date;
  reviewedByUserId: string | null; reviewedAt: Date | null; publishedByUserId: string | null; publishedAt: Date | null; revision: bigint;
};
type TemplateRow = { id: string; firmId: string; archivedAt: Date | null; archivedByUserId: string | null };

const lockTemplate = async (tx: Tx, firmId: string, templateId: string) => (await tx.$queryRaw<TemplateRow[]>`
  SELECT "id", "firmId", "archivedAt", "archivedByUserId" FROM "WorkflowTemplate"
  WHERE "firmId" = ${firmId}::uuid AND "id" = ${templateId}::uuid FOR UPDATE`)[0] ?? null;

const lockRevision = async (tx: Tx, firmId: string, templateId: string, revisionId: string) => {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "WorkflowTemplateRevision"
    WHERE "firmId" = ${firmId}::uuid AND "templateId" = ${templateId}::uuid AND "id" = ${revisionId}::uuid FOR UPDATE`;
  return rows.length ? await tx.workflowTemplateRevision.findUnique({ where: { id: revisionId } }) as RevisionRow | null : null;
};

function stepRows(firmId: string, revisionId: string, steps: Step[]) {
  const ids = new Map(steps.map(step => [step.stableKey, uuidv7()]));
  return {
    steps: steps.map(step => ({
      id: ids.get(step.stableKey)!, firmId, templateRevisionId: revisionId, stableKey: step.stableKey, phase: step.phase,
      taskGroupName: step.taskGroupName, title: step.title, instructions: step.instructions,
      suggestedStaffingLevel: step.suggestedStaffingLevel, estimatedEffortMinutes: step.estimatedEffortMinutes,
      dueDateOffsetDays: step.dueDateOffsetDays, pbcRequestReference: step.pbcRequestReference, requiredTask: step.requiredTask,
      applicabilityCondition: step.applicabilityCondition, sortOrder: step.sortOrder,
      pbcObjective: step.pbcDefinition?.objective ?? null, pbcEntityScope: step.pbcDefinition?.entityScope ?? null,
      pbcArea: step.pbcDefinition?.area ?? null, pbcRequestedFormat: step.pbcDefinition?.requestedFormat ?? null,
      pbcControlTotals: step.pbcDefinition?.controlTotals ?? null, pbcConfidentiality: step.pbcDefinition?.confidentiality ?? null,
      pbcAcceptanceCriteria: step.pbcDefinition?.acceptanceCriteria ?? null,
    })),
    evidence: steps.flatMap(step => step.evidenceRequirements.map(requirement => ({
      id: uuidv7(), firmId, templateRevisionId: revisionId, templateStepId: ids.get(step.stableKey)!,
      requirementKey: requirement.requirementKey, kind: requirement.kind,
    }))),
    dependencies: steps.flatMap(step => step.dependsOnStepKeys.map(predecessor => ({
      id: uuidv7(), firmId, templateRevisionId: revisionId, predecessorStepId: ids.get(predecessor)!,
      successorStepId: ids.get(step.stableKey)!, dependencyType: 'TASK_COMPLETED',
    }))),
  };
}

async function addSteps(tx: Tx, firmId: string, revisionId: string, steps: Step[]) {
  const rows = stepRows(firmId, revisionId, steps);
  await tx.workflowTemplateStep.createMany({ data: rows.steps });
  if (rows.evidence.length) await tx.workflowTemplateEvidenceRequirement.createMany({ data: rows.evidence });
  if (rows.dependencies.length) await tx.workflowTemplateDependency.createMany({ data: rows.dependencies });
}

const decision = (actor: Actor, templateId: string, revisionId: string, kind: string, contentDigest: string, rationale: string, occurredAt: Date) =>
  ({ id: uuidv7(), firmId: actor.firmId, templateId, templateRevisionId: revisionId, kind, contentDigest, rationale, actorUserId: actor.userId, occurredAt });

type StepRow = Awaited<ReturnType<typeof db.workflowTemplateStep.findMany>>[number];
const pbcOf = (step: StepRow) => step.pbcObjective === null ? null : {
  objective: step.pbcObjective, entityScope: step.pbcEntityScope ?? '', area: step.pbcArea ?? '',
  requestedFormat: step.pbcRequestedFormat ?? '', controlTotals: step.pbcControlTotals,
  confidentiality: step.pbcConfidentiality ?? '', acceptanceCriteria: step.pbcAcceptanceCriteria ?? '',
};

/** The saved steps, their predecessors' own keys and their evidence declarations (source BuildViewAsync and LoadDefinitionAsync). */
async function savedSteps(client: Tx | typeof db, revision: Pick<RevisionRow, 'firmId' | 'id'>) {
  const where = { firmId: revision.firmId, templateRevisionId: revision.id };
  const [steps, edges, evidence] = await Promise.all([
    client.workflowTemplateStep.findMany({ where, orderBy: [{ sortOrder: 'asc' }] }),
    client.workflowTemplateDependency.findMany({ where }),
    client.workflowTemplateEvidenceRequirement.findMany({ where }),
  ]);
  const keyOf = new Map(steps.map(step => [step.id, step.stableKey]));
  return steps.map(step => ({
    row: step,
    dependsOn: edges.filter(edge => edge.successorStepId === step.id && keyOf.has(edge.predecessorStepId)).map(edge => keyOf.get(edge.predecessorStepId)!),
    evidence: evidence.filter(requirement => requirement.templateStepId === step.id),
  }));
}

async function savedDefinitionValid(tx: Tx, revision: RevisionRow): Promise<boolean> {
  const steps = await savedSteps(tx, revision);
  const validated = normalizeWorkflowTemplate({
    name: revision.name, serviceRoute: revision.serviceRoute, industryKey: revision.industryKey,
    steps: steps.map(({ row, dependsOn, evidence }) => ({
      stableKey: row.stableKey, phase: row.phase, title: row.title, instructions: row.instructions,
      suggestedStaffingLevel: row.suggestedStaffingLevel, estimatedEffortMinutes: row.estimatedEffortMinutes,
      dueDateOffsetDays: row.dueDateOffsetDays, pbcRequestReference: row.pbcRequestReference, requiredTask: row.requiredTask,
      sortOrder: row.sortOrder, dependsOnStepKeys: dependsOn, pbcDefinition: pbcOf(row), taskGroupName: row.taskGroupName,
      evidenceRequirements: evidence.map(requirement => ({ requirementKey: requirement.requirementKey, kind: requirement.kind })),
      applicabilityCondition: row.applicabilityCondition,
    })),
  });
  return validated.value !== null && workflowTemplateDigest(validated.value) === revision.contentDigest;
}

const rationaleOf = (value: string | null, message: string) => {
  const note = trim(value ?? '');
  if (note.length < 5 || note.length > 1000) throw refusal(INVALID, message);
  return note;
};

/** Source ListAsync: the newest 100 templates with their latest and current published revisions. */
export async function listWorkflowTemplates(actor: Actor) {
  if (!(await canRead(actor))) throw denied();
  const templates = await db.workflowTemplate.findMany({ where: { firmId: actor.firmId }, orderBy: [{ createdAt: 'desc' }], take: 100 });
  const revisions = await db.workflowTemplateRevision.findMany({
    where: { firmId: actor.firmId, templateId: { in: templates.map(template => template.id) } }, orderBy: [{ version: 'desc' }],
  });
  return templates.map(template => {
    const latest = revisions.find(revision => revision.templateId === template.id);
    const published = revisions.find(revision => revision.templateId === template.id && revision.status === PUBLISHED);
    return {
      templateId: template.id, latestRevisionId: latest?.id ?? null, version: latest?.version ?? null, name: latest?.name ?? null,
      serviceRoute: latest?.serviceRoute ?? null, industryKey: latest?.industryKey ?? null, revisionStatus: latest?.status ?? null,
      archived: template.archivedAt !== null, createdAt: template.createdAt.toISOString(),
      currentPublishedRevision: published ? {
        revisionId: published.id, version: published.version, name: published.name, serviceRoute: published.serviceRoute,
        industryKey: published.industryKey, contentDigest: published.contentDigest,
      } : null,
    };
  });
}

/** Source EngagementWorkflowPlanService.TemplatesAsync: at most 100 published choices for the exact engagement. */
export async function engagementWorkflowTemplates(actor: Actor, engagementId: string) {
  async function scope(client: Tx | typeof db) {
    const engagement = await client.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId },
      select: { clientId: true, serviceRoute: true } });
    if (!engagement || !await canReadEngagement(client, actor, { engagementId, clientId: engagement.clientId })) throw denied();
    return engagement;
  }

  type Choice = { templateId: string; revisionId: string; version: number; name: string;
    serviceRoute: string; industryKey: string | null; contentDigest: string; createdAt: Date };
  const { engagement, rows } = await db.$transaction(async tx => {
    const engagement = await scope(tx);
    // The Prisma models intentionally have no generated relation. Join on both firm and template;
    // keep sorting and the limit in PostgreSQL so drafts can never consume a result slot.
    const rows = engagement.serviceRoute === null ? [] : await tx.$queryRaw<Choice[]>`
      SELECT t.id "templateId", r.id "revisionId", r.version, r.name, r."serviceRoute",
        r."industryKey", r."contentDigest", t."createdAt"
      FROM "WorkflowTemplate" t
      JOIN "WorkflowTemplateRevision" r ON r."firmId" = t."firmId" AND r."templateId" = t.id
      WHERE t."firmId" = ${actor.firmId}::uuid AND t."archivedAt" IS NULL
        AND r.status = 'PUBLISHED' AND r."serviceRoute" = ${engagement.serviceRoute}
      ORDER BY r.name ASC, t.id ASC LIMIT 100`;
    return { engagement, rows };
  }, { isolationLevel: 'RepeatableRead' });
  const current = await scope(db);
  if (engagement.clientId !== current.clientId || engagement.serviceRoute !== current.serviceRoute) throw denied();
  return rows.map(({ templateId, createdAt, ...published }) => ({
    templateId, latestRevisionId: published.revisionId, version: published.version, name: published.name,
    serviceRoute: published.serviceRoute, industryKey: published.industryKey, revisionStatus: PUBLISHED,
    archived: false, createdAt: createdAt.toISOString(), currentPublishedRevision: published,
  }));
}

/** Source GetRevisionAsync: a revision of another template or firm is refused as access denied. */
export async function workflowTemplateRevision(actor: Actor, templateId: string, revisionId: string) {
  if (!(await canRead(actor))) throw denied();
  const revision = await db.workflowTemplateRevision.findFirst({ where: { firmId: actor.firmId, templateId, id: revisionId } });
  if (!revision) throw denied();
  const [template, steps] = await Promise.all([
    db.workflowTemplate.findUniqueOrThrow({ where: { id: revision.templateId } }),
    savedSteps(db, revision),
  ]);
  return {
    templateId: revision.templateId, revisionId: revision.id, version: revision.version, name: revision.name,
    serviceRoute: revision.serviceRoute, industryKey: revision.industryKey, status: revision.status,
    contentDigest: revision.contentDigest, revision: Number(revision.revision), createdByUserId: revision.createdByUserId,
    lastEditedByUserId: revision.lastEditedByUserId, reviewedByUserId: revision.reviewedByUserId,
    createdAt: revision.createdAt.toISOString(), updatedAt: revision.updatedAt.toISOString(),
    publishedAt: revision.publishedAt?.toISOString() ?? null, archivedAt: template.archivedAt?.toISOString() ?? null,
    steps: steps.map(({ row, dependsOn, evidence }) => ({
      id: row.id, stableKey: row.stableKey, phase: row.phase, title: row.title, instructions: row.instructions,
      suggestedStaffingLevel: row.suggestedStaffingLevel, estimatedEffortMinutes: row.estimatedEffortMinutes,
      dueDateOffsetDays: row.dueDateOffsetDays, pbcRequestReference: row.pbcRequestReference, requiredTask: row.requiredTask,
      sortOrder: row.sortOrder, dependsOnStepKeys: [...dependsOn].sort(ignoreCaseOrder), pbcDefinition: pbcOf(row),
      taskGroupName: row.taskGroupName,
      evidenceRequirements: [...evidence].sort((a, b) => ordinalOrder(a.requirementKey, b.requirementKey))
        .map(requirement => ({ requirementKey: requirement.requirementKey, kind: requirement.kind })),
      applicabilityCondition: row.applicabilityCondition,
    })),
  };
}

/** Source CreateDraftAsync: a new template, or the next draft revision of a template with no open revision. */
export async function createWorkflowTemplateDraft(actor: Actor, request: WorkflowTemplateDraftRequest): Promise<string> {
  if (!(await canConfigure(actor))) throw denied();
  const definition = normalizeWorkflowTemplate(request);
  if (definition.value === null) throw refusal(INVALID, definition.error);
  const value = definition.value;
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    if (!(await canConfigure(actor, tx))) throw denied();
    let templateId: string;
    let version: number;
    if (request.templateId !== null) {
      const template = await lockTemplate(tx, actor.firmId, request.templateId);
      if (!template || template.archivedAt !== null) throw denied();
      const revisions = await tx.workflowTemplateRevision.findMany({
        where: { firmId: actor.firmId, templateId: template.id }, orderBy: [{ version: 'desc' }], select: { version: true, status: true },
      });
      if (revisions.some(revision => revision.status === DRAFT || revision.status === REVIEWED))
        throw refusal('protected-state.denied', 'Finish or supersede the existing draft before creating another template revision.');
      templateId = template.id;
      version = (revisions[0]?.version ?? 0) + 1;
    } else {
      templateId = uuidv7();
      version = 1;
      await tx.workflowTemplate.create({ data: { id: templateId, firmId: actor.firmId, createdByUserId: actor.userId, createdAt: new Date() } });
    }
    const now = new Date();
    const revisionId = uuidv7();
    const contentDigest = workflowTemplateDigest(value);
    await tx.workflowTemplateRevision.create({ data: {
      id: revisionId, firmId: actor.firmId, templateId, version, name: value.name, serviceRoute: value.serviceRoute,
      industryKey: value.industryKey, status: DRAFT, contentDigest, createdByUserId: actor.userId, createdAt: now,
      lastEditedByUserId: actor.userId, updatedAt: now, revision: 1n,
    } });
    await addSteps(tx, actor.firmId, revisionId, value.steps);
    await tx.workflowTemplateDecision.create({ data: decision(actor, templateId, revisionId, 'DRAFT_CREATED', contentDigest, 'Draft revision created.', now) });
    return revisionId;
  });
}

/** Source UpdateDraftAsync: replaces the definition of the exact current draft revision. */
export async function updateWorkflowTemplateDraft(actor: Actor, templateId: string, revisionId: string, request: WorkflowTemplateDraftRequest): Promise<true> {
  if (!(await canConfigure(actor))) throw denied();
  const definition = normalizeWorkflowTemplate(request);
  if (definition.value === null) throw refusal(INVALID, definition.error);
  const value = definition.value;
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const template = await lockTemplate(tx, actor.firmId, templateId);
    const revision = await lockRevision(tx, actor.firmId, templateId, revisionId);
    if (!(await canConfigure(actor, tx))) throw denied();
    if (!template || template.archivedAt !== null || !revision) throw denied();
    if (revision.status !== DRAFT)
      throw refusal('protected-state.denied', 'Only a draft template revision can be edited. Create the next revision to change reviewed or published content.');
    if (request.expectedRevision === null || BigInt(request.expectedRevision) !== revision.revision)
      throw refusal('revision.stale', 'The template draft changed; reload it before saving.');
    const scope = { firmId: actor.firmId, templateRevisionId: revisionId };
    await tx.workflowTemplateDependency.deleteMany({ where: scope });
    await tx.workflowTemplateEvidenceRequirement.deleteMany({ where: scope });
    await tx.workflowTemplateStep.deleteMany({ where: scope });
    const now = new Date();
    const contentDigest = workflowTemplateDigest(value);
    await tx.workflowTemplateRevision.update({ where: { id: revisionId }, data: {
      name: value.name, serviceRoute: value.serviceRoute, industryKey: value.industryKey, contentDigest,
      lastEditedByUserId: actor.userId, updatedAt: now, revision: revision.revision + 1n,
    } });
    await addSteps(tx, actor.firmId, revisionId, value.steps);
    await tx.workflowTemplateDecision.create({ data: decision(actor, templateId, revisionId, 'DRAFT_EDITED', contentDigest, 'Draft definition edited.', now) });
  });
  return true;
}

/** Source ReviewAsync: an independent review of the exact, still-valid draft revision. */
export async function reviewWorkflowTemplate(actor: Actor, templateId: string, revisionId: string, expectedRevision: number, rationale: string | null): Promise<true> {
  if (!(await canConfigure(actor))) throw denied();
  const note = rationaleOf(rationale, 'Review rationale must be 5 to 1,000 characters.');
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const template = await lockTemplate(tx, actor.firmId, templateId);
    const revision = await lockRevision(tx, actor.firmId, templateId, revisionId);
    if (!(await canConfigure(actor, tx))) throw denied();
    if (!template || template.archivedAt !== null || !revision) throw denied();
    if (revision.status !== DRAFT) throw refusal('protected-state.denied', 'Only a draft revision can be reviewed.');
    if (revision.revision !== BigInt(expectedRevision)) throw refusal('revision.stale', 'The template draft changed; review the current revision.');
    if (revision.createdByUserId === actor.userId || revision.lastEditedByUserId === actor.userId)
      throw refusal('protected-state.denied', 'A template author or last editor cannot independently review this revision.');
    if (!(await savedDefinitionValid(tx, revision)))
      throw refusal(INVALID, 'The saved template content is invalid or its digest does not match. Reopen and save the draft.');
    const now = new Date();
    await tx.workflowTemplateRevision.update({ where: { id: revisionId }, data: {
      status: REVIEWED, reviewedByUserId: actor.userId, reviewedAt: now, revision: revision.revision + 1n,
    } });
    await tx.workflowTemplateDecision.create({ data: decision(actor, templateId, revisionId, 'REVIEWED', revision.contentDigest, note, now) });
  });
  return true;
}

/** Source PublishAsync: publishes the exact independently reviewed revision and supersedes the published one. */
export async function publishWorkflowTemplate(actor: Actor, templateId: string, revisionId: string, expectedRevision: number, rationale: string | null): Promise<true> {
  if (!(await canConfigure(actor))) throw denied();
  const note = rationaleOf(rationale, 'Publication rationale must be 5 to 1,000 characters.');
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const template = await lockTemplate(tx, actor.firmId, templateId);
    const revision = await lockRevision(tx, actor.firmId, templateId, revisionId);
    if (!(await canConfigure(actor, tx))) throw denied();
    if (!template || template.archivedAt !== null || !revision) throw denied();
    if (revision.status !== REVIEWED || revision.revision !== BigInt(expectedRevision) ||
        revision.reviewedByUserId === null || revision.reviewedByUserId === revision.lastEditedByUserId)
      throw refusal('revision.stale', 'Publish requires the exact independently reviewed revision. Reload and review it again if it changed.');
    if (!(await savedDefinitionValid(tx, revision)))
      throw refusal(INVALID, 'The reviewed template content is invalid or its digest does not match.');
    const now = new Date();
    const current = await tx.workflowTemplateRevision.findFirst({
      where: { firmId: actor.firmId, templateId, status: PUBLISHED }, orderBy: [{ version: 'desc' }],
    });
    if (current) {
      await tx.workflowTemplateRevision.update({ where: { id: current.id }, data: { status: SUPERSEDED } });
      await tx.workflowTemplateDecision.create({ data: decision(actor, templateId, current.id, 'SUPERSEDED', current.contentDigest,
        `Superseded by revision ${revision.version}.`, now) });
    }
    await tx.workflowTemplateRevision.update({ where: { id: revisionId }, data: {
      status: PUBLISHED, publishedByUserId: actor.userId, publishedAt: now, revision: revision.revision + 1n,
    } });
    await tx.workflowTemplateDecision.create({ data: decision(actor, templateId, revisionId, 'PUBLISHED', revision.contentDigest, note, now) });
  });
  return true;
}

/** Source ArchiveAsync: one-way archival of a template that has a saved revision; archiving again changes nothing. */
export async function archiveWorkflowTemplate(actor: Actor, templateId: string, rationale: string | null): Promise<true> {
  if (!(await canConfigure(actor))) throw denied();
  const note = rationaleOf(rationale, 'Archive rationale must be 5 to 1,000 characters.');
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const template = await lockTemplate(tx, actor.firmId, templateId);
    if (!(await canConfigure(actor, tx))) throw denied();
    if (!template) throw denied();
    if (template.archivedAt !== null) return;
    const latest = await tx.workflowTemplateRevision.findFirst({ where: { firmId: actor.firmId, templateId }, orderBy: [{ version: 'desc' }] });
    if (!latest) throw refusal('protected-state.denied', 'A template without a saved revision cannot be archived.');
    const now = new Date();
    await tx.workflowTemplate.update({ where: { id: templateId }, data: { archivedAt: now, archivedByUserId: actor.userId } });
    await tx.workflowTemplateDecision.create({ data: decision(actor, templateId, latest.id, 'ARCHIVED', latest.contentDigest, note, now) });
  });
  return true;
}

/** The workflow experience's shared read and configure authority (source ReadRoles and ConfigureRoles, D-P28). */
export { canRead as workflowExperienceReadable, canConfigure as workflowExperienceConfigurable };

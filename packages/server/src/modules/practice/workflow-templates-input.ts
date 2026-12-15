import { refusal } from './billing.js';
import type { WorkflowTemplateDraftRequest, WorkflowTemplateStepRequest } from './workflow-templates.js';

/**
 * Request decoding for the workflow-template routes (source UiEndpoints.WorkflowTasks WorkflowTemplateDraftInput,
 * WorkflowTemplateDecisionInput and WorkflowTemplateArchiveInput). JSON field names match case-insensitively and a
 * value of the wrong type refuses the request, as the source's binder does. A missing value takes the source record's
 * default (null text, false, 0); an explicit null for a number or flag the source declares non-nullable is refused. A null evidence requirement becomes an empty one, as the source endpoint maps it; a
 * null step, which the source dereferences and fails on, refuses the request (docs/parity D-P28).
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

const invalid = () => refusal('request.invalid', 'The request is invalid.');

function fieldsOf(body: unknown): Map<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  return new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
}

function text(fields: Map<string, unknown>, name: string): string | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid();
  return value;
}

function int32(fields: Map<string, unknown>, name: string): number | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) throw invalid();
  return value;
}

function int64(fields: Map<string, unknown>, name: string): number | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw invalid();
  return value;
}

/** A non-nullable source member: missing takes its default, but an explicit null is refused by the binder. */
function notNull<T>(fields: Map<string, unknown>, name: string, read: (fields: Map<string, unknown>, name: string) => T): T {
  if (fields.get(name) === null) throw invalid();
  return read(fields, name);
}

function bool(fields: Map<string, unknown>, name: string): boolean {
  const value = fields.get(name);
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw invalid();
  return value;
}

function list(fields: Map<string, unknown>, name: string): unknown[] | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw invalid();
  return value;
}

function stepOf(value: unknown): WorkflowTemplateStepRequest {
  const fields = fieldsOf(value);
  const dependsOn = list(fields, 'dependsonstepkeys');
  const evidence = list(fields, 'evidencerequirements');
  const pbcValue = fields.get('pbcdefinition');
  let pbcDefinition: WorkflowTemplateStepRequest['pbcDefinition'] = null;
  if (pbcValue !== undefined && pbcValue !== null) {
    const pbc = fieldsOf(pbcValue);
    pbcDefinition = {
      objective: text(pbc, 'objective'), entityScope: text(pbc, 'entityscope'), area: text(pbc, 'area'),
      requestedFormat: text(pbc, 'requestedformat'), controlTotals: text(pbc, 'controltotals'),
      confidentiality: text(pbc, 'confidentiality'), acceptanceCriteria: text(pbc, 'acceptancecriteria'),
    };
  }
  return {
    stableKey: text(fields, 'stablekey'), phase: text(fields, 'phase'), title: text(fields, 'title'),
    instructions: text(fields, 'instructions'), suggestedStaffingLevel: text(fields, 'suggestedstaffinglevel'),
    estimatedEffortMinutes: int32(fields, 'estimatedeffortminutes'), dueDateOffsetDays: int32(fields, 'duedateoffsetdays'),
    pbcRequestReference: text(fields, 'pbcrequestreference'), requiredTask: bool(fields, 'requiredtask'),
    sortOrder: notNull(fields, 'sortorder', int32) ?? 0,
    dependsOnStepKeys: dependsOn === null ? null : dependsOn.map(key => {
      if (key !== null && typeof key !== 'string') throw invalid();
      return key;
    }),
    pbcDefinition, taskGroupName: text(fields, 'taskgroupname'),
    evidenceRequirements: (evidence ?? []).map(item => {
      if (item === null) return { requirementKey: '', kind: '' };
      const requirement = fieldsOf(item);
      return { requirementKey: text(requirement, 'requirementkey'), kind: text(requirement, 'kind') };
    }),
    applicabilityCondition: text(fields, 'applicabilitycondition'),
  };
}

/** Source WorkflowTemplateDraftInput(TemplateId, Name, ServiceRoute, IndustryKey, Steps, ExpectedRevision). */
export function workflowTemplateDraftInput(body: unknown): WorkflowTemplateDraftRequest {
  const fields = fieldsOf(body);
  const templateId = text(fields, 'templateid');
  if (templateId !== null && !GUID.test(templateId)) throw invalid();
  const steps = list(fields, 'steps');
  return {
    templateId: templateId?.toLowerCase() ?? null, name: text(fields, 'name'), serviceRoute: text(fields, 'serviceroute'),
    industryKey: text(fields, 'industrykey'), steps: (steps ?? []).map(step => {
      if (step === null) throw invalid();
      return stepOf(step);
    }),
    expectedRevision: int64(fields, 'expectedrevision'),
  };
}

/** Source WorkflowTemplateDecisionInput(ExpectedRevision, Rationale): a missing revision binds as 0. */
export function workflowTemplateDecisionInput(body: unknown): { expectedRevision: number; rationale: string | null } {
  const fields = fieldsOf(body);
  return { expectedRevision: notNull(fields, 'expectedrevision', int64) ?? 0, rationale: text(fields, 'rationale') };
}

/** Source WorkflowTemplateArchiveInput(Rationale). */
export function workflowTemplateArchiveInput(body: unknown): { rationale: string | null } {
  return { rationale: text(fieldsOf(body), 'rationale') };
}

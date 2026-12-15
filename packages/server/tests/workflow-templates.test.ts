import { createHash } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { normalizeWorkflowTemplate, workflowTemplateDigest, type WorkflowTemplateStepRequest } from '../src/modules/practice/workflow-templates.js';
import { workflowTemplateDecisionInput, workflowTemplateDraftInput } from '../src/modules/practice/workflow-templates-input.js';

const step = (overrides: Partial<WorkflowTemplateStepRequest> = {}): WorkflowTemplateStepRequest => ({
  stableKey: 'plan', phase: 'AUDIT_PLANNING', title: 'Plan', instructions: 'Agree scope', suggestedStaffingLevel: null,
  estimatedEffortMinutes: 60, dueDateOffsetDays: -5, pbcRequestReference: null, requiredTask: true, sortOrder: 2,
  dependsOnStepKeys: null, pbcDefinition: null, taskGroupName: null, evidenceRequirements: null, applicabilityCondition: null,
  ...overrides,
});
const errorOf = (steps: WorkflowTemplateStepRequest[], name = 'Template', serviceRoute = 'audit') =>
  normalizeWorkflowTemplate({ name, serviceRoute, industryKey: null, steps }).error;

describe('workflow template definitions', () => {
  it('hashes the source System.Text.Json shape of each step, in sort order', () => {
    const result = normalizeWorkflowTemplate({
      name: '  Year-end <audit> & close ', serviceRoute: 'statutory-audit', industryKey: '   ', steps: [
        step(),
        step({
          stableKey: 'request-tb', phase: 'CLIENT_ONBOARDING', title: 'Request TB', instructions: ' ', suggestedStaffingLevel: 'AUDIT_MANAGER',
          estimatedEffortMinutes: null, dueDateOffsetDays: 3, pbcRequestReference: ' PBC-1 ', sortOrder: 1, dependsOnStepKeys: ['PLAN'],
          pbcDefinition: { objective: 'Trial balance', entityScope: 'Parent', area: 'Ledger', requestedFormat: 'XLSX', controlTotals: ' ',
            confidentiality: 'Internal', acceptanceCriteria: 'Ties to GL' },
          taskGroupName: 'Onboarding', evidenceRequirements: [
            { requirementKey: 'z-key', kind: 'PBC_ACCEPTED_OR_CLOSED' }, { requirementKey: 'A-key', kind: ' CURRENT_MATERIALITY_APPROVED' }],
        }),
        step({
          stableKey: 'sign', phase: 'PARTNER_SIGNOFF', title: 'Sign’s off', instructions: '', estimatedEffortMinutes: null,
          dueDateOffsetDays: null, sortOrder: 3, dependsOnStepKeys: ['request-tb', 'plan'], taskGroupName: 'Close',
          applicabilityCondition: 'Only when the client is listed',
        }),
      ],
    });
    expect(result.error).toBeNull();
    // What the source serialises for this definition with JsonSerializerDefaults.Web.
    const json = '{"name":"Year-end \\u003Caudit\\u003E \\u0026 close","serviceRoute":"statutory-audit","industryKey":null,"steps":[' +
      '{"stableKey":"request-tb","phase":"CLIENT_ONBOARDING","title":"Request TB","instructions":"","suggestedStaffingLevel":"AUDIT_MANAGER",' +
      '"estimatedEffortMinutes":null,"dueDateOffsetDays":3,"pbcRequestReference":"PBC-1","requiredTask":true,"sortOrder":1,"dependencies":["plan"],' +
      '"taskGroupName":"Onboarding","pbcDefinition":{"objective":"Trial balance","entityScope":"Parent","area":"Ledger","requestedFormat":"XLSX",' +
      '"controlTotals":null,"confidentiality":"Internal","acceptanceCriteria":"Ties to GL"},"evidenceRequirements":[' +
      '{"requirementKey":"A-key","kind":"CURRENT_MATERIALITY_APPROVED"},{"requirementKey":"z-key","kind":"PBC_ACCEPTED_OR_CLOSED"}]},' +
      '{"stableKey":"plan","phase":"AUDIT_PLANNING","title":"Plan","instructions":"Agree scope","suggestedStaffingLevel":null,' +
      '"estimatedEffortMinutes":60,"dueDateOffsetDays":-5,"pbcRequestReference":null,"requiredTask":true,"sortOrder":2,"dependencies":[]},' +
      '{"step":{"stableKey":"sign","phase":"PARTNER_SIGNOFF","title":"Sign\\u2019s off","instructions":"","suggestedStaffingLevel":null,' +
      '"estimatedEffortMinutes":null,"dueDateOffsetDays":null,"pbcRequestReference":null,"requiredTask":true,"sortOrder":3,' +
      '"dependencies":["plan","request-tb"],"taskGroupName":"Close"},"applicabilityCondition":"Only when the client is listed"}]}';
    expect(workflowTemplateDigest(result.value!)).toBe(createHash('sha256').update(json).digest('hex'));
  });

  it('refuses each invalid definition with the source message, in the source order', () => {
    expect(errorOf([step()], 'T')).toBe('Enter a template name, a valid service route, and an optional industry key within the allowed lengths.');
    expect(errorOf([step()], 'Template', 'audit route')).toBe('Enter a template name, a valid service route, and an optional industry key within the allowed lengths.');
    expect(errorOf([])).toBe('A template must contain 1 to 500 steps.');
    expect(errorOf([step(), step({ stableKey: 'PLAN', sortOrder: 3 })])).toBe('Step keys must be unique, stable identifiers of at most 80 characters.');
    expect(errorOf([step({ phase: ' AUDIT_PLANNING' })])).toBe("Step 'plan' has an unknown phase or a field outside its allowed range.");
    expect(errorOf([step({ estimatedEffortMinutes: 0 })])).toBe("Step 'plan' has an unknown phase or a field outside its allowed range.");
    expect(errorOf([step({ requiredTask: false, applicabilityCondition: 'When listed' })]))
      .toBe("Step 'plan' may state an applicability condition of at most 500 characters, and only when it is required.");
    expect(errorOf([step({ dependsOnStepKeys: ['a', 'A'] })])).toBe("Step 'plan' has duplicate or excessive dependencies.");
    expect(errorOf([step({ evidenceRequirements: Array.from({ length: 9 }, (_, i) => ({ requirementKey: `k${i}`, kind: 'PBC_ACCEPTED_OR_CLOSED' })) })]))
      .toBe("Step 'plan' may declare at most eight evidence requirements.");
    expect(errorOf([step({ evidenceRequirements: [{ requirementKey: '', kind: '' }] })]))
      .toBe("Step 'plan' has an invalid or duplicate evidence requirement key or unsupported evidence kind.");
    expect(errorOf([step({ evidenceRequirements: [{ requirementKey: 'a', kind: 'CURRENT_MATERIALITY_APPROVED' }, { requirementKey: 'b', kind: 'CURRENT_MATERIALITY_APPROVED' }] })]))
      .toBe("Step 'plan' may declare current approved materiality only once.");
    expect(errorOf([step({ dueDateOffsetDays: null, pbcDefinition: { objective: 'o', entityScope: 'e', area: 'a', requestedFormat: 'f', controlTotals: null, confidentiality: 'c', acceptanceCriteria: 'x' } })]))
      .toBe("Step 'plan' has an incomplete PBC request definition. Enter the objective, entity scope, area, requested format, confidentiality and acceptance criteria within their limits, and a due-date offset.");
    expect(errorOf([step(), step({ stableKey: 'two' })])).toBe('Each template step must have a distinct order number.');
    expect(errorOf([step({ dependsOnStepKeys: ['Plan'] })])).toBe("Step 'plan' references an unknown or self dependency 'Plan'.");
    expect(errorOf([step({ dependsOnStepKeys: ['missing'] })])).toBe("Step 'plan' references an unknown or self dependency 'missing'.");
    expect(errorOf([step({ dependsOnStepKeys: ['two'] }), step({ stableKey: 'two', sortOrder: 3, dependsOnStepKeys: ['PLAN'] })]))
      .toBe('Template dependencies must form an acyclic graph.');
  });

  it('names a dependency by the step key it refers to, whatever case it was written in', () => {
    const result = normalizeWorkflowTemplate({ name: 'Template', serviceRoute: 'audit', industryKey: null, steps: [
      step(), step({ stableKey: 'Review', sortOrder: 3, dependsOnStepKeys: [' PLAN '] })] });
    expect(result.value!.steps[1]!.dependsOnStepKeys).toEqual(['plan']);
  });
});

describe('workflow template requests', () => {
  it('binds field names case-insensitively and refuses values of the wrong type', () => {
    const request = workflowTemplateDraftInput({ Name: 'Template', SERVICEROUTE: 'audit', steps: [
      { stableKey: 'plan', sortOrder: 1, evidenceRequirements: [null], dependsOnStepKeys: [null] }] });
    expect(request.name).toBe('Template');
    expect(request.steps![0]).toMatchObject({ requiredTask: false, sortOrder: 1, evidenceRequirements: [{ requirementKey: '', kind: '' }], dependsOnStepKeys: [null] });
    expect(workflowTemplateDraftInput({}).steps).toEqual([]);
    for (const body of [[], null, { steps: [null] }, { steps: {} }, { templateId: 'x' }, { steps: [{ sortOrder: 1.5 }] },
      { steps: [{ sortOrder: null }] }, { steps: [{ requiredTask: 'yes' }] }, { name: 7 }, { steps: [{ estimatedEffortMinutes: 2 ** 31 }] }])
      expect(() => workflowTemplateDraftInput(body)).toThrow('The request is invalid.');
    expect(workflowTemplateDecisionInput({ rationale: 'Looks right.' })).toEqual({ expectedRevision: 0, rationale: 'Looks right.' });
    expect(() => workflowTemplateDecisionInput({ expectedRevision: null })).toThrow('The request is invalid.');
  });
});

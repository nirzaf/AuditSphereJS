import { createHash } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import {
  dotnetUtcInstant, normalizeReminderRule, workflowReminderRuleDigest, type WorkflowReminderRuleDefinitionRequest,
} from '../src/modules/practice/workflow-reminder-rules.js';
import {
  parseReminderInstant, workflowReminderRuleDecisionInput, workflowReminderRuleDraftInput, workflowReminderRuleStateInput,
} from '../src/modules/practice/workflow-reminder-rules-input.js';

const definition = (overrides: Partial<WorkflowReminderRuleDefinitionRequest> = {}): WorkflowReminderRuleDefinitionRequest => ({
  name: ' Task <due> & reminder ', sourceKind: 'task_due', recipientKind: 'engagement_reviewer', offsetDays: -2, repeatEveryDays: 0,
  timeZoneId: 'Europe/London', quietHoursStart: '20:00', quietHoursEnd: '07:30',
  effectiveFromUtc: new Date('2026-12-20T06:30:00.120Z'), maxScheduledWindowCount: null, ...overrides,
});
const errorOf = (overrides: Partial<WorkflowReminderRuleDefinitionRequest>, legacy = false) =>
  normalizeReminderRule(definition(overrides), legacy).error;
const SHAPE = 'Enter a name, supported source and recipient, bounded thresholds, timezone, quiet hours, and effective date.';
const BOUND = 'A repeating reminder rule requires an explicit maximum scheduled-window count from 1 to 100.';

describe('workflow reminder rule definitions', () => {
  it('hashes the source System.Text.Json shape, omitting a null window bound and leaving the instant unescaped', () => {
    const value = normalizeReminderRule(definition()).value!;
    expect(value.name).toBe('Task <due> & reminder');
    expect(value.sourceKind).toBe('TASK_DUE');
    const json = '{"name":"Task \\u003Cdue\\u003E \\u0026 reminder","sourceKind":"TASK_DUE","recipientKind":"ENGAGEMENT_REVIEWER",' +
      '"offsetDays":-2,"repeatEveryDays":0,"timeZoneId":"Europe/London","quietHoursStart":"20:00","quietHoursEnd":"07:30",' +
      '"effectiveFromUtc":"2026-12-20T06:30:00.12+00:00"}';
    expect(workflowReminderRuleDigest(value)).toBe(createHash('sha256').update(json).digest('hex'));
    const bounded = normalizeReminderRule(definition({ repeatEveryDays: 2, maxScheduledWindowCount: 5 })).value!;
    expect(workflowReminderRuleDigest(bounded)).toBe(createHash('sha256').update(json
      .replace('"repeatEveryDays":0', '"repeatEveryDays":2').replace('+00:00"}', '+00:00","maxScheduledWindowCount":5}')).digest('hex'));
  });

  it('writes UTC instants as System.Text.Json does', () => {
    expect(dotnetUtcInstant(new Date('2026-01-02T03:04:05.000Z'))).toBe('2026-01-02T03:04:05+00:00');
    expect(dotnetUtcInstant(new Date('2026-01-02T03:04:05.100Z'))).toBe('2026-01-02T03:04:05.1+00:00');
    expect(dotnetUtcInstant(new Date('2026-01-02T03:04:05.007Z'))).toBe('2026-01-02T03:04:05.007+00:00');
  });

  it('refuses what the source refuses, with its messages', () => {
    expect(errorOf({ name: 'x' })).toBe(SHAPE);
    expect(errorOf({ sourceKind: 'EMAIL' })).toBe(SHAPE);
    expect(errorOf({ offsetDays: -31 })).toBe(SHAPE);
    expect(errorOf({ offsetDays: 366 })).toBe(SHAPE);
    expect(errorOf({ repeatEveryDays: 91, maxScheduledWindowCount: 1 })).toBe(SHAPE);
    expect(errorOf({ maxScheduledWindowCount: 2 })).toBe(SHAPE);
    expect(errorOf({ repeatEveryDays: 1, maxScheduledWindowCount: 101 })).toBe(SHAPE);
    expect(errorOf({ repeatEveryDays: 1 })).toBe(BOUND);
    expect(errorOf({ repeatEveryDays: 1 }, true)).toBeNull();
    expect(errorOf({ quietHoursStart: '24:00' })).toBe(SHAPE);
    expect(errorOf({ quietHoursEnd: '7:30' })).toBe(SHAPE);
    expect(errorOf({ effectiveFromUtc: null })).toBe(SHAPE);
    expect(errorOf({ timeZoneId: 'Not/AZone' })).toBe('Choose a supported timezone.');
    expect(errorOf({ timeZoneId: 'europe/london' })).toBe('Choose a supported timezone.');
    expect(errorOf({ timeZoneId: '+03:00' })).toBe('Choose a supported timezone.');
    expect(errorOf({ timeZoneId: 'UTC' })).toBeNull();
    expect(normalizeReminderRule(null).error).toBe('Provide every required reminder rule field.');
  });
});

describe('workflow reminder rule requests', () => {
  it('parses offset instants exactly and refuses local or sub-millisecond times', () => {
    expect(parseReminderInstant('2026-12-20T09:30:00+03:00')?.toISOString()).toBe('2026-12-20T06:30:00.000Z');
    expect(parseReminderInstant('2026-12-20T06:30Z')?.toISOString()).toBe('2026-12-20T06:30:00.000Z');
    expect(parseReminderInstant('2026-12-20T06:30:00.1230000Z')?.toISOString()).toBe('2026-12-20T06:30:00.123Z');
    expect(parseReminderInstant('2026-12-20T06:30:00.1234Z')).toBeNull();
    expect(parseReminderInstant('2026-12-20T06:30:00')).toBeNull();
    expect(parseReminderInstant('2026-02-30T06:30:00Z')).toBeNull();
  });

  it('keeps .NET calendar, offset and UTC bounds without normalising invalid input', () => {
    const cases: Array<[string, string | null]> = [
      ['2026-12-20T09:60:00Z', null],
      ['2026-12-20T09:15:00+14:01', null],
      ['2026-12-20T09:15:00-14:30', null],
      ['0000-05-02T09:15:00Z', null],
      ['0001-01-01T00:01:00+01:00', null],
      ['9999-12-31T23:59:00-01:00', null],
      ['0004-02-29T09:15:00+03:00', '0004-02-29T06:15:00.000Z'],
      ['2026-12-20T09:15:00+14:00', '2026-12-19T19:15:00.000Z'],
      ['2026-12-20T09:15:00-14:00', '2026-12-20T23:15:00.000Z'],
      ['0001-01-01T03:00:00+03:00', '0001-01-01T00:00:00.000Z'],
      ['9999-12-31T23:59:59.999Z', '9999-12-31T23:59:59.999Z'],
    ];
    expect(cases.map(([input]) => [input, parseReminderInstant(input)?.toISOString() ?? null])).toEqual(cases);
  });

  it('binds like the source records', () => {
    const key = '0190A5A6-0000-7000-8000-000000000001';
    const draft = workflowReminderRuleDraftInput({ RequestKey: key, Definition: { NAME: 'Rule', effectiveFromUtc: '2026-12-20T06:30:00Z' } });
    expect(draft.requestKey).toBe(key.toLowerCase());
    expect(draft.ruleId).toBeNull();
    expect(draft.definition?.offsetDays).toBe(0);
    expect(draft.definition?.maxScheduledWindowCount).toBeNull();
    expect(workflowReminderRuleDraftInput({}).definition).toBeNull();
    expect(() => workflowReminderRuleDraftInput({ definition: { offsetDays: null } })).toThrow();
    expect(() => workflowReminderRuleDraftInput({ requestKey: 'nope' })).toThrow();
    expect(() => workflowReminderRuleDraftInput(null)).toThrow();
    expect(workflowReminderRuleDecisionInput({ rationale: 'Fine' })).toEqual({ expectedRevision: 0, contentDigest: null, rationale: 'Fine' });
    expect(workflowReminderRuleStateInput({}).publishedRevisionId).toBe('00000000-0000-0000-0000-000000000000');
    expect(() => workflowReminderRuleStateInput({ expectedRevision: null })).toThrow();
  });
});

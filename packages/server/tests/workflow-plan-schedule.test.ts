import { expect, test } from 'bun:test';
import { MAX_DAY, MIN_DAY, parseDay } from '../src/modules/practice/resource-planning.js';
import { projectWorkflowPlanSchedule } from '../src/modules/practice/workflow-plan-schedule.js';

const cutoff = (date: string) => ({ id: 'plan', revision: 9n, cutoffDay: parseDay(date)! });
const step = (stableKey: string, dueDateOffsetDays: number | null) => ({ stableKey, dueDateOffsetDays });

test('only steps with offsets require a retained statutory cutoff, and zero is an offset', () => {
  const unplanned = [step('manual', null)];
  for (const basis of [null, cutoff('2028-03-01')]) {
    expect(projectWorkflowPlanSchedule(unplanned, basis)).toEqual({
      ok: true, basis: null, dueDates: new Map([['manual', null]]),
    });
  }
  expect(projectWorkflowPlanSchedule([step('due', 0)], null)).toEqual({
    ok: false, error: { code: 'workflow.plan-schedule-required',
      message: 'Save the engagement statutory milestone plan before previewing template due dates.' },
  });
});

test('schedule uses civil calendar days and keeps the exact retained plan identity', () => {
  expect(projectWorkflowPlanSchedule([step('pre', -1), step('cutoff', 0), step('post', 2), step('manual', null)], cutoff('2028-03-01')))
    .toEqual({ ok: true, basis: { id: 'plan', revision: 9n, statutoryFilingCutoff: '2028-03-01' },
      dueDates: new Map([['pre', '2028-02-29'], ['cutoff', '2028-03-01'], ['post', '2028-03-03'], ['manual', null]]) });
});

test('calendar limits accept the endpoints and reject overflow without returning partial dates', () => {
  for (const [day, offset, boundary] of [[MIN_DAY, -1, '0001-01-01'], [MAX_DAY, 1, '9999-12-31']] as const) {
    const basis = { id: 'plan', revision: 1n, cutoffDay: day };
    expect(projectWorkflowPlanSchedule([step('valid', 0)], basis)).toEqual({
      ok: true, basis: { id: 'plan', revision: 1n, statutoryFilingCutoff: boundary }, dueDates: new Map([['valid', boundary]]),
    });
    expect(projectWorkflowPlanSchedule([step('valid', 0), step('overflow', offset)], basis)).toEqual({
      ok: false, error: { code: 'workflow.plan-date-out-of-range',
        message: "The due-date offset for 'overflow' falls outside the supported calendar range." },
    });
  }
});

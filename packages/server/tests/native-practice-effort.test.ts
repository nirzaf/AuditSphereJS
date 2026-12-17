import { expect, test } from 'bun:test';
import { projectPracticeEffort as project } from '../src/modules/practice/native-practice-effort.js';

const task = { plan: 60, role: 'SENIOR_AUDITOR', staffed: true, approved: '30' };
const scope = { engagementId: 'sample', label: 'Synthetic', hasPlan: true, tasks: [task], actualMinutes: '30', summaryCount: 1 };

test('effort is clipped per task and actuals include time on completed work', () => {
  const result = project({ ...scope, actualMinutes: '185', tasks: [
    { ...task, approved: '65' }, { ...task, staffed: false }, { ...task, staffed: false, approved: '60' },
  ] });
  expect(result.remainingMinutes).toBe(30);
  expect(result.approvedMinutesToDate).toBe(185);
  expect(result.resources).toEqual([{ role: task.role, knownRemainingMinutes: 30, unstaffedMinutes: 30, tasksWithoutEstimate: 0 }]);
  expect(result.limitations).toEqual(['MISSING_ASSIGNMENTS']);
  expect(result.costToComplete).toBeNull();
  expect(result.projectedContribution).toBeNull();
});

test('unplanned, unknown, and genuinely finished work are distinct', () => {
  expect(project({ ...scope, tasks: [], hasPlan: false }).remainingMinutes).toBeNull();
  expect(project({ ...scope, tasks: [] }).remainingMinutes).toBe(0);
  const incomplete = project({ ...scope, tasks: [task,{ ...task, role: null, staffed: false, plan: null }] });
  expect(incomplete.remainingMinutes).toBeNull();
  expect(incomplete.limitations).toEqual(['MISSING_ESTIMATES','MISSING_ASSIGNMENTS']);
  expect(incomplete.resources[1].tasksWithoutEstimate).toBe(1);
  expect(incomplete.resources[1].role).toBe('UNSPECIFIED');
});

test('independent limits suppress partial totals, never an overflow or a false zero', () => {
  const tasks = Array.from({ length: 500 }, () => task);
  expect(project({ ...scope, tasks, summaryCount: 2000 }).remainingMinutes).toBe(15000);
  const limited = project({ ...scope, tasks: [...tasks,task], summaryCount: 2001 });
  expect(limited.resources).toEqual([]);
  expect(limited.limitations).toEqual(['TASK_LIMIT','TIME_LIMIT']);
  expect(limited.approvedMinutesToDate).toBeNull();
  expect(limited.remainingMinutes).toBeNull();
  expect(() => project({ ...scope, actualMinutes: '9007199254740993' })).toThrow(RangeError);
});

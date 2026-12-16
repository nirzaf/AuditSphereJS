import { expect, test } from 'bun:test';
import {
  calendarNotes, defaultMilestones, milestoneChronologyError, milestoneWarnings,
} from '../src/modules/practice/statutory-milestones.js';
import { deadlineQuery, milestoneInput } from '../src/modules/practice/statutory-milestones-input.js';
import { isoDay, parseDay } from '../src/modules/practice/resource-planning.js';

const day = (value: string) => parseDay(value)!;
const iso = (days: { cutoff: number; fieldwork: number; draft: number; final: number; archive: number }) => ({
  cutoff: isoDay(days.cutoff), fieldwork: isoDay(days.fieldwork), draft: isoDay(days.draft), final: isoDay(days.final), archive: isoDay(days.archive),
});

test('the default schedule follows the source calculator', () => {
  expect(iso(defaultMilestones(day('2026-12-31'), day('2027-03-31')))).toEqual({
    cutoff: '2027-03-31', fieldwork: '2027-01-07', draft: '2027-02-24', final: '2027-03-20', archive: '2027-05-19',
  });
  // A one-day window: the final report falls back to the day before the cutoff and the draft goes past it.
  expect(iso(defaultMilestones(day('2026-12-31'), day('2027-01-01')))).toEqual({
    cutoff: '2027-01-01', fieldwork: '2027-01-01', draft: '2027-01-02', final: '2026-12-31', archive: '2027-03-01',
  });
  expect(() => defaultMilestones(day('2026-12-31'), day('2026-12-31'))).toThrow('Statutory filing cutoff must be strictly after the accounting period end date.');
});

test('chronology errors are reported in the source order', () => {
  const periodEnd = day('2026-12-31');
  const base = { cutoff: day('2027-03-31'), fieldwork: day('2027-01-07'), draft: day('2027-02-24'), final: day('2027-03-20'), archive: day('2027-05-19') };
  expect(milestoneChronologyError(periodEnd, base)).toBeNull();
  expect(milestoneChronologyError(periodEnd, { ...base, fieldwork: day('2026-12-30') })).toBe('Fieldwork cannot commence before the accounting period end date.');
  expect(milestoneChronologyError(periodEnd, { ...base, draft: day('2027-01-06') })).toBe('Draft report delivery target cannot precede fieldwork commencement.');
  expect(milestoneChronologyError(periodEnd, { ...base, final: day('2027-02-23') })).toBe('Final signed report cannot precede draft report delivery target.');
  expect(milestoneChronologyError(periodEnd, { ...base, final: day('2027-04-01') })).toBe('Final signed report delivery cannot exceed the statutory filing cutoff date.');
  expect(milestoneChronologyError(periodEnd, { ...base, archive: day('2027-03-19') })).toBe('Audit documentation archive deadline cannot precede the final signed report date.');
});

test('scheduling warnings and calendar notes use the source wording', () => {
  expect(milestoneWarnings(day('2027-03-31'), day('2027-01-07'), day('2027-01-10'), day('2027-03-29'))).toEqual([
    'Compressed fieldwork window: planned fieldwork is 3 days (recommended minimum 14 days).',
    'Tight statutory filing buffer: final report is scheduled only 2 days before filing cutoff (recommended minimum 5 days).',
  ]);
  expect(milestoneWarnings(day('2027-03-31'), day('2027-01-07'), day('2027-03-25'), day('2027-03-26'))).toEqual([
    'Compressed review window: 1 days between draft report and final report (recommended minimum 7 days).',
  ]);
  expect(calendarNotes({ cutoff: day('2027-03-31'), fieldwork: day('2027-01-08'), draft: day('2027-02-24'), final: day('2027-03-20'), archive: day('2027-05-19') })).toEqual([
    'Fieldwork start 2027-01-08 falls on a Friday, outside the Sunday to Thursday working week. The nearest later working day is 2027-01-10.',
    'The final signed report 2027-03-20 falls on a Saturday, outside the Sunday to Thursday working week. The nearest earlier working day is 2027-03-18.',
  ]);
});

test('route inputs keep the source messages', () => {
  expect(() => milestoneInput({})).toThrow('Enter the statutory filing cutoff date in YYYY-MM-DD format.');
  expect(() => milestoneInput({ statutoryFilingCutoff: '2027-02-30' })).toThrow('Enter the statutory filing cutoff date in YYYY-MM-DD format.');
  expect(() => milestoneInput({ statutoryFilingCutoff: '2027-03-31', draftReportDate: '24/02/2027' }))
    .toThrow('Enter each supplied milestone date in YYYY-MM-DD format, or leave it blank to use the calculated default.');
  expect(milestoneInput({ StatutoryFilingCutoff: '2027-03-31', fieldworkStartDate: '  ', finalReportDate: '2027-03-18', adjustmentReason: 'Board date' }))
    .toEqual({ statutoryFilingCutoff: day('2027-03-31'), fieldworkStartDate: null, draftReportDate: null, finalReportDate: day('2027-03-18'),
      adjustmentReason: 'Board date', warningOverrideReason: null });
  expect(deadlineQuery({})).toEqual({ days: 30, timing: 'all', page: 0 });
  expect(deadlineQuery({ days: '7', timing: 'overdue', page: '2' })).toEqual({ days: 7, timing: 'overdue', page: 2 });
  expect(() => deadlineQuery({ days: 'week' })).toThrow('Choose a valid deadline window and page.');
});

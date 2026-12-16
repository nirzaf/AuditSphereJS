import { describe, expect, test } from 'bun:test';
import { projectAnnualMilestones, suggestAnnualFields } from '../src/modules/commercial/annual-engagement-preparation.js';
import { dayOf } from '../src/modules/practice/resource-planning.js';

const day = (value: string) => new Date(`${value}T00:00:00Z`);
const source = (start: string | null, end: string | null, route: string | null = ' StatutoryAudit ', profile: string | null = ' standard ') => ({
  id: 'b0b4f5d0-1111-4222-8333-444455556666', serviceRoute: route, serviceProfileId: profile,
  periodStart: start === null ? null : day(start), periodEnd: end === null ? null : day(end),
});

describe('annual engagement preparation (source AnnualEngagementPreparationWorkspace)', () => {
  test('a one-year source suggests the next one-year period for the trimmed route and profile', () => {
    expect(suggestAnnualFields(source('2025-01-01', '2025-12-31'))).toEqual({
      serviceRoute: 'StatutoryAudit', serviceProfile: 'standard', periodStart: '2026-01-01', periodEnd: '2026-12-31',
      annualSourceEngagementId: 'b0b4f5d0-1111-4222-8333-444455556666',
    });
    expect(suggestAnnualFields(source('2023-03-01', '2024-02-29'))?.periodStart).toBe('2024-03-01');
    expect(suggestAnnualFields(source('2023-03-01', '2024-02-29'))?.periodEnd).toBe('2025-02-28');
    // DateOnly.AddYears(1) on Feb 29 gives Feb 28 of the common year.
    expect(suggestAnnualFields(source('2023-02-28', '2024-02-28'))).toMatchObject({ periodStart: '2024-02-29', periodEnd: '2025-02-27' });
  });

  test('a short or long period, a missing period, route or profile, or the calendar end is unsupported', () => {
    expect(suggestAnnualFields(source('2025-01-02', '2025-12-31'))).toBeNull();
    expect(suggestAnnualFields(source('2024-01-01', '2025-01-01'))).toBeNull();
    expect(suggestAnnualFields(source(null, '2025-12-31'))).toBeNull();
    expect(suggestAnnualFields(source('2025-01-01', '2025-12-31', '   '))).toBeNull();
    expect(suggestAnnualFields(source('2025-01-01', '2025-12-31', 'Audit', null))).toBeNull();
    expect(suggestAnnualFields(source('9999-01-01', '9999-12-31'))).toBeNull();
    expect(suggestAnnualFields(source('9998-01-01', '9998-12-31'))).toBeNull();
  });

  test('internal targets keep their offset from period end and the statutory cutoff is never reused', () => {
    const plan = { fieldworkStartDate: '2026-01-20', draftReportDate: '2026-03-01', finalReportDate: '2026-03-15', statutoryFilingCutoff: '2026-04-30', revision: 3 };
    const projected = projectAnnualMilestones(plan, dayOf(day('2025-12-31')), dayOf(day('2026-12-31')));
    expect(projected.map(m => [m.kind, m.offsetDaysFromSourcePeriodEnd, m.suggestedDate])).toEqual([
      ['FIELDWORK_START', 20, '2027-01-20'], ['DRAFT_REPORT', 60, '2027-03-01'], ['FINAL_REPORT', 74, '2027-03-15'], ['STATUTORY_CUTOFF', 120, null],
    ]);
    expect(projected.every(m => m.sourcePlanRevision === 3)).toBe(true);
    expect(projected[3]!.notice).toBe('Enter a separately verified current-year statutory cutoff; the previous deadline is not reused.');
  });

  test('a broken chronology or an offset outside a year proposes no date', () => {
    const disordered = projectAnnualMilestones({ fieldworkStartDate: '2026-03-01', draftReportDate: '2026-02-01', finalReportDate: '2026-03-15', statutoryFilingCutoff: '2026-04-30', revision: 1 },
      dayOf(day('2025-12-31')), dayOf(day('2026-12-31')));
    expect(disordered.slice(0, 3).every(m => m.suggestedDate === null && m.notice === 'Historical dates need review; no automatic date was proposed.')).toBe(true);
    const early = projectAnnualMilestones({ fieldworkStartDate: '2025-12-01', draftReportDate: '2027-02-01', finalReportDate: '2027-02-10', statutoryFilingCutoff: '2027-03-01', revision: 1 },
      dayOf(day('2025-12-31')), dayOf(day('2026-12-31')));
    expect(early.map(m => m.suggestedDate)).toEqual([null, null, null, null]);
    expect(early[0]!.offsetDaysFromSourcePeriodEnd).toBe(-30);
  });
});

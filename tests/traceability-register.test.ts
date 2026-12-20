import { describe, expect, test } from 'bun:test';
import {
  EXPECTED_COUNTS,
  SOURCE_SHA,
  counts,
  crosswalkStatus,
  load,
  problems,
  readLifecycle,
  scenarioTags,
  summary,
} from '../scripts/parity/traceability.js';
import {
  WORKPROGRAM_AREAS,
  WORKPROGRAM_PROCEDURES,
  type WorkprogramDuePhase,
} from '../packages/server/src/modules/fieldwork/workprogram-catalog.js';

const DUE_AT: Readonly<Record<string, WorkprogramDuePhase>> = {
  'Planning approval': 'PLANNING_APPROVAL',
  'Fieldwork submission; review follows': 'FIELDWORK_SUBMISSION',
  'Reviewed before report signing': 'PRE_SIGNING_REVIEW',
  'After signing and before final release': 'POST_SIGNING_BEFORE_RELEASE',
};

describe('Revision 2.3 traceability register', () => {
  const { rev, status } = load();

  test('is pinned to the approved source and holds every mandated identifier count', () => {
    expect(rev.sourceSha).toBe(SOURCE_SHA);
    expect(counts(rev, readLifecycle().length)).toEqual({ ...EXPECTED_COUNTS });
    expect(new Set(rev.procedures.map((p) => p.id)).size).toBe(165);
    expect(new Set(rev.scenarios.map((s) => s.id)).size).toBe(54);
    expect(rev.decisions.map((d) => d.id)).toEqual(['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10']);
  });

  test('the served workprogram catalogue matches all 165 procedures verbatim, in order, with their due-at gates', () => {
    expect(WORKPROGRAM_PROCEDURES.map((p) => p.code)).toEqual(rev.procedures.map((p) => p.id));
    rev.procedures.forEach((spec, i) => {
      const served = WORKPROGRAM_PROCEDURES[i]!;
      expect(served.title).toBe(spec.text);
      expect(served.areaCode).toBe(spec.area);
      expect(served.duePhase).toBe(DUE_AT[spec.dueAt]!);
    });
    expect(WORKPROGRAM_AREAS.map((a) => [a.code, a.title, a.procedureCount, [...a.owners]])).toEqual(
      rev.areas.map((a) => [a.id, a.title, a.count, [...a.owners]]),
    );
    const due = (gate: WorkprogramDuePhase) => WORKPROGRAM_PROCEDURES.filter((p) => p.duePhase === gate).length;
    expect([due('PLANNING_APPROVAL'), due('FIELDWORK_SUBMISSION'), due('PRE_SIGNING_REVIEW'), due('POST_SIGNING_BEFORE_RELEASE')])
      .toEqual([9, 113, 42, 1]);
  });

  test('every identifier has a permitted, evidenced classification', () => {
    expect(problems(rev, status)).toEqual([]);
    expect(summary(rev, status)).toContain('Denominator: 314 identifiers');
  });

  test('scenario evidence paths are unique and reproducibly ordered across test roots', () => {
    const tags = scenarioTags();
    expect(tags.size).toBeGreaterThan(0);
    for (const files of tags.values()) {
      expect(files).toEqual([...new Set(files)].sort());
      expect(files.every(file => !file.includes('\\'))).toBe(true);
    }
  });

  test('crosswalk evidence becomes verified only when it says so explicitly', () => {
    expect(crosswalkStatus('Unverified')).toBe('Unverified');
    expect(crosswalkStatus('[Partial checks](progress.md)')).toBe('Partial');
    expect(crosswalkStatus('[Records archive](x.md); live delivery unverified')).toBe('Partial');
    expect(crosswalkStatus('Implemented and verified by AC-04')).toBe('Implemented and verified');
    expect(crosswalkStatus('Not applicable: approved scope note')).toBe('Not applicable');
  });

  test('rejects a scenario marked verified without a test tagged with its identifier', () => {
    const forged = {
      ...status,
      scenarios: { ...status.scenarios, 'AC-03': { status: 'Implemented and verified' as const, note: 'claimed', evidence: [] } },
    };
    const issues = problems(rev, forged, new Map());
    expect(issues).toContain('AC-03: verified without evidence');
    expect(issues).toContain('AC-03: verified but no test is tagged [AC-03]');
  });

  test('rejects unknown identifiers and statuses outside the five classes', () => {
    const forged = {
      ...status,
      decisions: { ...status.decisions, D11: { status: 'Done' as never, note: 'x' } },
    };
    const issues = problems(rev, forged);
    expect(issues).toContain('decision D11 is not a Revision 2.3 identifier');
    expect(issues).toContain('D11: status "Done" is not permitted');
  });
});

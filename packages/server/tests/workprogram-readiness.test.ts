import { describe, expect, test } from 'bun:test';
import { WORKPROGRAM_PROCEDURES, matchesWorkprogramCopy, workprogramCatalogDigest, type WorkprogramDuePhase, type WorkprogramProcedureStatus } from '../src/modules/fieldwork/workprogram-catalog.js';
import {
  describeGate,
  evaluateWorkprogramGate,
  fieldworkMembershipDigest,
  workprogramStateDigest,
  type WorkprogramProcedureState,
} from '../src/modules/fieldwork/workprogram-readiness.js';

const adoption = { id: 'a', version: 1, catalogCode: 'REV23-STD-AUDIT', catalogVersion: 1 };

function program(statusFor: (phase: WorkprogramDuePhase) => WorkprogramProcedureStatus): WorkprogramProcedureState[] {
  return WORKPROGRAM_PROCEDURES.map((p) => {
    const status = statusFor(p.duePhase);
    return {
      code: p.code,
      duePhase: p.duePhase,
      applicability: status === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : 'APPLICABLE',
      status,
      revision: status === 'OPEN' ? 0 : 1,
      isAdHoc: false,
    };
  });
}

const fieldworkSubmitted = (phase: WorkprogramDuePhase): WorkprogramProcedureStatus =>
  phase === 'PLANNING_APPROVAL' || phase === 'FIELDWORK_SUBMISSION' ? 'SUBMITTED' : 'OPEN';

describe('workprogram gates derived from procedure evidence', () => {
  test('submitted membership follows the adoption and applicable due procedures independently of review progress', () => {
    const procedures = program(fieldworkSubmitted);
    const digest = fieldworkMembershipDigest(adoption.id, procedures);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(fieldworkMembershipDigest('other', procedures)).not.toBe(digest);
    expect(fieldworkMembershipDigest(adoption.id, program(() => 'REVIEWED').reverse())).toBe(digest);
    const exclude = (code: string) => fieldworkMembershipDigest(adoption.id, procedures.map(p =>
      p.code === code ? { ...p, applicability: 'NOT_APPLICABLE' } : p));
    expect(exclude('WF-02-03')).not.toBe(exclude('WF-04-05'));
    for (const later of procedures.filter(p => p.duePhase === 'PRE_SIGNING_REVIEW' || p.duePhase === 'POST_SIGNING_BEFORE_RELEASE'))
      expect(exclude(later.code)).toBe(digest);
  });

  test('no adoption never satisfies any gate', () => {
    for (const gate of ['PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION', 'MANAGER_REVIEW', 'REPORT_SIGNING', 'FINAL_RELEASE'] as const) {
      const result = evaluateWorkprogramGate({ adoption: null, procedures: [] }, gate);
      expect(result.ready).toBe(false);
      expect(result.missingFromAdoption.length).toBeGreaterThan(0);
    }
  });

  test('planning approval needs the nine planning procedures reviewed, regardless of fieldwork', () => {
    const reviewedPlanning = program((phase) => (phase === 'PLANNING_APPROVAL' ? 'REVIEWED' : 'OPEN'));
    expect(evaluateWorkprogramGate({ adoption, procedures: reviewedPlanning }, 'PLANNING_APPROVAL'))
      .toMatchObject({ ready: true, applicableCount: 9, satisfiedCount: 9, outstanding: [] });
    const submittedPlanning = program((phase) => (phase === 'PLANNING_APPROVAL' ? 'SUBMITTED' : 'OPEN'));
    expect(evaluateWorkprogramGate({ adoption, procedures: submittedPlanning }, 'PLANNING_APPROVAL'))
      .toMatchObject({ ready: false, satisfiedCount: 0 });
  });

  test('fieldwork submission needs all 122 planning and fieldwork procedures submitted', () => {
    const procedures = program(fieldworkSubmitted);
    const ready = evaluateWorkprogramGate({ adoption, procedures }, 'FIELDWORK_SUBMISSION');
    expect(ready).toMatchObject({ ready: true, applicableCount: 122, satisfiedCount: 122, outstanding: [] });

    const returned = procedures.map((p) => (p.code === 'WF-02-03' ? { ...p, status: 'RETURNED' as const, revision: 2 } : p));
    const blocked = evaluateWorkprogramGate({ adoption, procedures: returned }, 'FIELDWORK_SUBMISSION');
    expect(blocked).toMatchObject({ ready: false, applicableCount: 122, satisfiedCount: 121, outstanding: ['WF-02-03'] });
    expect(describeGate('FIELDWORK_SUBMISSION', blocked)).toBe('1 applicable procedures are not yet submitted: WF-02-03');
  });

  test('manager review needs independent review, not just submission', () => {
    const procedures = program(fieldworkSubmitted);
    const result = evaluateWorkprogramGate({ adoption, procedures }, 'MANAGER_REVIEW');
    expect(result.ready).toBe(false);
    expect(result.outstanding.length).toBe(122);
    expect(describeGate('MANAGER_REVIEW', result)).toContain('122 applicable procedures are not yet independently reviewed: WF-01-01');
    expect(describeGate('MANAGER_REVIEW', result)).toContain('and 117 more');
  });

  test('report signing adds the 42 pre-signing procedures and ignores the post-signing one', () => {
    const procedures = program((phase) => (phase === 'POST_SIGNING_BEFORE_RELEASE' ? 'OPEN' : 'REVIEWED'));
    expect(evaluateWorkprogramGate({ adoption, procedures }, 'REPORT_SIGNING')).toMatchObject({ ready: true, applicableCount: 164 });
    const release = evaluateWorkprogramGate({ adoption, procedures }, 'FINAL_RELEASE');
    expect(release).toMatchObject({ ready: false, outstanding: ['WF-20-10'] });
  });

  test('a reviewed exclusion accounts for a procedure at release', () => {
    const procedures = program((phase) => (phase === 'FIELDWORK_SUBMISSION' ? 'NOT_APPLICABLE' : 'REVIEWED'));
    expect(evaluateWorkprogramGate({ adoption, procedures }, 'FINAL_RELEASE')).toMatchObject({ ready: true, applicableCount: 52 });
  });

  test('an adoption missing a canonical procedure cannot pass, even if every adopted one is reviewed', () => {
    const procedures = program(() => 'REVIEWED').filter((p) => p.code !== 'WF-11-04');
    const result = evaluateWorkprogramGate({ adoption, procedures }, 'MANAGER_REVIEW');
    expect(result).toMatchObject({ ready: false, missingFromAdoption: ['WF-11-04'] });
    expect(describeGate('MANAGER_REVIEW', result)).toContain('1 required procedures are not adopted');
  });

  test('an addition or a later phase cannot substitute for a required planning procedure', () => {
    for (const replacement of [{ isAdHoc: true }, { duePhase: 'FIELDWORK_SUBMISSION' as const }]) {
      const procedures = program(() => 'REVIEWED');
      procedures[0] = { ...procedures[0]!, ...replacement };
      expect(evaluateWorkprogramGate({ adoption, procedures }, 'PLANNING_APPROVAL'))
        .toMatchObject({ ready: false, missingFromAdoption: ['WF-01-01'] });
    }
  });

  test('the stored catalogue digest covers the complete ordered template independently of additions', () => {
    const pin = { ...adoption, procedureCount: 165, catalogSha256: workprogramCatalogDigest() };
    const rows = WORKPROGRAM_PROCEDURES.map(({ code, ...rest }) => ({ ...rest, procedureCode: code, isAdHoc: false }));
    expect(matchesWorkprogramCopy(pin, [...rows, { ...rows[0]!, procedureCode: 'ADHOC-X', isAdHoc: true }])).toBe(true);
    expect(matchesWorkprogramCopy(pin, rows.slice(1))).toBe(false);
    expect(matchesWorkprogramCopy({ ...pin, procedureCount: 166 }, rows)).toBe(false);
    for (const change of [{ title: 'Changed' }, { areaCode: 'WF-02' }, { ordinal: 2 }, { isAdHoc: true },
      { duePhase: 'FIELDWORK_SUBMISSION' }, { procedureCode: 'WF-01-99' }])
      expect(matchesWorkprogramCopy(pin, [{ ...rows[0]!, ...change }, ...rows.slice(1)])).toBe(false);
  });

  test('the state digest changes with any revision or status', () => {
    const procedures = program(fieldworkSubmitted);
    const digest = workprogramStateDigest(procedures);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(workprogramStateDigest(procedures)).toBe(digest);
    const bumped = procedures.map((p, i) => (i === 0 ? { ...p, revision: 2 } : p));
    expect(workprogramStateDigest(bumped)).not.toBe(digest);
  });
});

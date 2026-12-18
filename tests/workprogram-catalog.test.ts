import { describe, expect, test } from 'bun:test';
import {
  WORKPROGRAM_AREAS,
  WORKPROGRAM_CATALOG_CODE,
  WORKPROGRAM_CATALOG_VERSION,
  WORKPROGRAM_PROCEDURES,
  evaluatePhaseReadiness,
  workprogramCatalogDigest,
  type EvaluatedProcedureState,
} from '../packages/server/src/modules/fieldwork/workprogram-catalog.js';

describe('Revision 2.3 Audit Work Programme Catalogue (WF-01..WF-20)', () => {
  test('preserves all 20 areas and 165 source procedures in exact order with canonical phase counts', () => {
    expect(WORKPROGRAM_CATALOG_CODE).toBe('REV23-STD-AUDIT');
    expect(WORKPROGRAM_CATALOG_VERSION).toBe(1);
    expect(WORKPROGRAM_AREAS.length).toBe(20);
    expect(WORKPROGRAM_PROCEDURES.length).toBe(165);

    const uniqueCodes = new Set(WORKPROGRAM_PROCEDURES.map((p) => p.code));
    expect(uniqueCodes.size).toBe(165);
    expect(WORKPROGRAM_PROCEDURES[0]?.code).toBe('WF-01-01');
    expect(WORKPROGRAM_PROCEDURES[WORKPROGRAM_PROCEDURES.length - 1]?.code).toBe('WF-20-10');

    for (const area of WORKPROGRAM_AREAS) {
      const areaProcs = WORKPROGRAM_PROCEDURES.filter((p) => p.areaCode === area.code);
      expect(areaProcs.length).toBe(area.procedureCount);
    }

    const digest = workprogramCatalogDigest();
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(workprogramCatalogDigest()).toBe(digest);
  });

  test('enforces exact Revision 2.3 phase split (9 Planning, 113 Fieldwork, 42 Pre-Signing, 1 Post-Signing)', () => {
    const initial: EvaluatedProcedureState[] = WORKPROGRAM_PROCEDURES.map((p) => ({
      code: p.code,
      duePhase: p.duePhase,
      applicability: 'APPLICABLE',
      status: 'OPEN',
    }));

    const baseline = evaluatePhaseReadiness(initial);
    expect(baseline.totalCount).toBe(165);
    expect(baseline.releaseReady).toBe(false);
    expect(baseline.phases.PLANNING_APPROVAL.totalCount).toBe(9);
    expect(baseline.phases.FIELDWORK_SUBMISSION.totalCount).toBe(113);
    expect(baseline.phases.PRE_SIGNING_REVIEW.totalCount).toBe(42);
    expect(baseline.phases.POST_SIGNING_BEFORE_RELEASE.totalCount).toBe(1);
    expect(baseline.phases.PLANNING_APPROVAL.submissionReady).toBe(false);

    // Mark Planning procedures SUBMITTED (7) and REVIEWED (1) + NOT_APPLICABLE (1)
    const updated: EvaluatedProcedureState[] = initial.map((item) => {
      if (item.code === 'WF-01-09') {
        return { ...item, applicability: 'NOT_APPLICABLE', status: 'NOT_APPLICABLE' };
      }
      if (item.code === 'WF-01-01') {
        return { ...item, status: 'REVIEWED' };
      }
      if (item.duePhase === 'PLANNING_APPROVAL') {
        return { ...item, status: 'SUBMITTED' };
      }
      return item;
    });
    const afterPlanning = evaluatePhaseReadiness(updated);
    expect(afterPlanning.phases.PLANNING_APPROVAL.applicableCount).toBe(8);
    expect(afterPlanning.phases.PLANNING_APPROVAL.notApplicableCount).toBe(1);
    expect(afterPlanning.phases.PLANNING_APPROVAL.submittedOrReviewedCount).toBe(8);
    expect(afterPlanning.phases.PLANNING_APPROVAL.submissionReady).toBe(true);
    expect(afterPlanning.phases.PLANNING_APPROVAL.reviewReady).toBe(false);

    // Complete all 165 procedures -> releaseReady is true
    const allDone: EvaluatedProcedureState[] = updated.map((item) =>
      item.applicability === 'NOT_APPLICABLE' ? item : { ...item, status: 'REVIEWED' },
    );
    const releaseCheck = evaluatePhaseReadiness(allDone);
    expect(releaseCheck.releaseAccountedCount).toBe(165);
    expect(releaseCheck.releaseReady).toBe(true);
  });
});

import { describe, expect, it } from 'bun:test';
import { calculateEngagementProgress, type ProgressFact } from '../src/modules/practice/engagement-progress-calculator.js';

// Source vectors: AuditSphere bf9f4413, EngagementProgressCalculatorTests.cs.
function step(ordinal: number, requirement: ProgressFact['requirement'], taskStatus: string,
  changes: Partial<ProgressFact> = {}): ProgressFact {
  return { taskId: `00000000-0000-4000-8000-${String(ordinal).padStart(12, '0')}`, title: `Step ${ordinal}`,
    phase: 'AUDIT_PLANNING', ordinal, requirement, taskStatus, notApplicableRecorded: false, unmetDependencies: 0,
    unmetEvidence: 0, waitingForClient: false, rework: false, assigneeUserId: null, dueDate: null,
    applicabilityCondition: null, unmetNotApplicableApprovals: 0, onHold: false, ...changes };
}
const calculate = (facts: readonly ProgressFact[], gateOpen = false) =>
  calculateEngagementProgress({ kind: 'VERIFIED', facts, gateOpen })!;

describe('source engagement progress calculator vectors', () => {
  it('counts required workload independently of optional steps and separates next action from earliest due date', () => {
    const result = calculate([
      step(1, 'MANDATORY', 'COMPLETED'),
      step(2, 'CONDITIONAL', 'CANCELLED', { notApplicableRecorded: true }),
      step(3, 'MANDATORY', 'OPEN', { dueDate: '2027-03-01' }),
      step(4, 'MANDATORY', 'OPEN', { dueDate: '2027-02-01', unmetDependencies: 1 }),
      step(5, 'OPTIONAL', 'COMPLETED'), step(6, 'OPTIONAL', 'CANCELLED'),
    ].reverse());
    expect(result).toMatchObject({ applicableRequired: 3, completedRequired: 1, pendingRequired: 1, blockedRequired: 1,
      notApplicable: 1, optionalApplicable: 1, optionalCompleted: 1, percentComplete: 33, nextDueDate: '2027-02-01',
      nextStep: { ordinal: 3 } });
  });
  it('never waives mandatory tasks or trusts stale completed evidence', () => {
    const result = calculate([
      step(1, 'MANDATORY', 'CANCELLED', { notApplicableRecorded: true }),
      step(2, 'CONDITIONAL', 'CANCELLED'), step(3, 'MANDATORY', 'COMPLETED', { unmetEvidence: 1 }),
      step(4, 'MANDATORY', 'COMPLETED'),
    ]);
    expect(result).toMatchObject({ applicableRequired: 4, completedRequired: 1, blockedRequired: 3,
      notApplicable: 0, percentComplete: 25 });
    expect(result.steps[2].condition).toBe('Completed, but its required evidence is no longer current');
  });
  it.each(['OPEN', 'IN_PROGRESS', 'CANCELLED'])('requires current professional approvals and no hold to exclude %s', status => {
    const reviewed = step(1, 'CONDITIONAL', status, { notApplicableRecorded: true });
    expect(calculate([reviewed], true)).toMatchObject({ applicableRequired: 0, notApplicable: 1,
      steps: [{ state: 'NOT_APPLICABLE' }] });
    for (const override of [{ unmetNotApplicableApprovals: 1 }, { onHold: true }]) {
      expect(calculate([{ ...reviewed, ...override }], true)).toMatchObject({
        applicableRequired: 1, blockedRequired: 1, notApplicable: 0 });
    }
    expect(calculate([{ ...reviewed, notApplicableRecorded: false }], true)).toMatchObject({ applicableRequired: 1, notApplicable: 0 });
    expect(calculate([{ ...reviewed, requirement: 'MANDATORY' }], true)).toMatchObject({ applicableRequired: 1, notApplicable: 0 });
  });
  it('caps open gates and distinguishes no required workload from an unavailable snapshot', () => {
    expect(calculateEngagementProgress({ kind: 'UNAVAILABLE' })).toBeNull();
    const facts = [step(1, 'MANDATORY', 'COMPLETED')];
    expect(calculate(facts, true).percentComplete).toBe(99);
    expect(calculate(facts).percentComplete).toBe(100);
    expect(calculate([]).percentComplete).toBeNull();
    expect(calculate([step(1, 'OPTIONAL', 'COMPLETED')]).percentComplete).toBeNull();
  });
});

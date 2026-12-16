// Source: AuditSphere bf9f4413, Domain/Practice/EngagementProgress.cs.
// Callers must establish complete, current, scoped facts before requesting a calculation.
export type ProgressFact = Readonly<{
  taskId: string; title: string; phase: string; ordinal: number;
  requirement: 'MANDATORY' | 'CONDITIONAL' | 'OPTIONAL'; taskStatus: string;
  notApplicableRecorded: boolean; unmetDependencies: number; unmetEvidence: number;
  waitingForClient: boolean; rework: boolean; assigneeUserId: string | null; dueDate: string | null;
  applicabilityCondition: string | null; unmetNotApplicableApprovals: number; onHold: boolean;
}>;
type State = 'COMPLETED' | 'PENDING' | 'BLOCKED' | 'NOT_APPLICABLE';

function classify(f: ProgressFact): readonly [State, string | null] {
  if (f.taskStatus === 'COMPLETED') {
    if (f.unmetEvidence > 0) return ['BLOCKED', 'Completed, but its required evidence is no longer current'];
    if (f.unmetDependencies > 0) return ['BLOCKED', 'Completed, but a required prerequisite is no longer current'];
    return ['COMPLETED', null];
  }
  const active = f.taskStatus === 'OPEN' || f.taskStatus === 'IN_PROGRESS';
  const cancelled = f.taskStatus === 'CANCELLED';
  if (cancelled && f.requirement === 'OPTIONAL') return ['NOT_APPLICABLE', 'Optional step cancelled'];
  if ((active || cancelled) && f.requirement === 'CONDITIONAL') {
    if (f.onHold) return ['BLOCKED', 'Task is on hold; review the hold before work continues'];
    if (f.notApplicableRecorded) return f.unmetNotApplicableApprovals > 0
      ? ['BLOCKED', 'Required procedure N/A approval is missing or no longer current']
      : ['NOT_APPLICABLE', 'Current independently reviewed task applicability'];
    if (cancelled) return f.unmetNotApplicableApprovals > 0
      ? ['BLOCKED', 'Cancelled, but required procedure N/A approval is missing or no longer current']
      : ['BLOCKED', 'Cancelled; an independently reviewed applicability decision is required before this conditional step can be excluded'];
  }
  if (cancelled) return ['BLOCKED', 'Cancelled; a required step must be reopened'];
  if (!active) return ['BLOCKED', 'Unrecognised task state'];
  if (f.onHold) return ['BLOCKED', 'Task is on hold; review the hold before work continues'];
  if (f.unmetDependencies > 0) return ['BLOCKED', `Waiting on ${f.unmetDependencies} prerequisite task(s)`];
  return ['PENDING', f.rework ? 'Rework required' : f.waitingForClient ? 'Waiting for client'
    : f.unmetEvidence > 0 ? `${f.unmetEvidence} evidence prerequisite(s) pending` : null];
}

export type ProgressInput = { kind: 'UNAVAILABLE' } | { kind: 'VERIFIED'; facts: readonly ProgressFact[]; gateOpen: boolean };
export function calculateEngagementProgress(input: ProgressInput) {
  if (input.kind === 'UNAVAILABLE') return null;
  const { facts, gateOpen } = input;
  // Normalized hex ordering matches Guid.CompareTo's unsigned field ordering.
  const steps = [...facts].sort((a, b) => {
    const x = a.taskId.toLowerCase(), y = b.taskId.toLowerCase();
    return a.ordinal - b.ordinal || (x < y ? -1 : x > y ? 1 : 0);
  }).map(f => {
    const [state, condition] = classify(f);
    const { taskId, title, phase, ordinal, requirement, assigneeUserId, dueDate, applicabilityCondition, onHold } = f;
    return { taskId, title, phase, ordinal, requirement, state, condition, assigneeUserId, dueDate, applicabilityCondition, onHold };
  });
  const required = steps.filter(s => s.requirement !== 'OPTIONAL');
  const applicable = required.filter(s => s.state !== 'NOT_APPLICABLE');
  const optional = steps.filter(s => s.requirement === 'OPTIONAL' && s.state !== 'NOT_APPLICABLE');
  const completedRequired = applicable.filter(s => s.state === 'COMPLETED').length;
  const percent = applicable.length ? Math.floor(completedRequired * 100 / applicable.length) : null;
  const outstanding = applicable.filter(s => s.state !== 'COMPLETED');
  const nextDueDate = outstanding.reduce<string | null>((earliest, step) => step.dueDate !== null &&
    (earliest === null || step.dueDate < earliest) ? step.dueDate : earliest, null);
  return { applicableRequired: applicable.length, completedRequired,
    pendingRequired: applicable.filter(s => s.state === 'PENDING').length,
    blockedRequired: applicable.filter(s => s.state === 'BLOCKED').length,
    notApplicable: required.length - applicable.length, optionalApplicable: optional.length,
    optionalCompleted: optional.filter(s => s.state === 'COMPLETED').length,
    percentComplete: percent === 100 && gateOpen ? 99 : percent, gateOpen,
    nextStep: outstanding.find(s => s.state === 'PENDING') ?? outstanding[0] ?? null, nextDueDate, steps };
}

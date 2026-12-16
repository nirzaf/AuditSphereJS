import { isoDay, MAX_DAY, MIN_DAY } from './resource-planning.js';

type ScheduledStep = { stableKey: string; dueDateOffsetDays: number | null };
type ScheduleBasis = { id: string; revision: bigint; cutoffDay: number };
type ScheduleFailure = { code: 'workflow.plan-schedule-required' | 'workflow.plan-date-out-of-range'; message: string };
type ScheduleResult =
  | { ok: true; basis: { id: string; revision: bigint; statutoryFilingCutoff: string } | null; dueDates: ReadonlyMap<string, string | null> }
  | { ok: false; error: ScheduleFailure };

/** Preview schedule only. The caller must supply the latest retained plan for the authorized engagement. */
export function projectWorkflowPlanSchedule(steps: readonly ScheduledStep[], milestone: ScheduleBasis | null): ScheduleResult {
  const needsCutoff = steps.some(step => step.dueDateOffsetDays !== null);
  if (needsCutoff && milestone === null)
    return { ok: false, error: { code: 'workflow.plan-schedule-required',
      message: 'Save the engagement statutory milestone plan before previewing template due dates.' } };

  const basisPlan = needsCutoff ? milestone : null;
  const dueDates = new Map<string, string | null>();
  for (const step of steps) {
    if (step.dueDateOffsetDays === null || basisPlan === null) {
      dueDates.set(step.stableKey, null);
      continue;
    }
    const day = basisPlan.cutoffDay + step.dueDateOffsetDays;
    if (!Number.isInteger(basisPlan.cutoffDay) || basisPlan.cutoffDay < MIN_DAY || basisPlan.cutoffDay > MAX_DAY ||
        !Number.isSafeInteger(step.dueDateOffsetDays) || day < MIN_DAY || day > MAX_DAY)
      return { ok: false, error: { code: 'workflow.plan-date-out-of-range',
        message: `The due-date offset for '${step.stableKey}' falls outside the supported calendar range.` } };
    dueDates.set(step.stableKey, isoDay(day));
  }
  return { ok: true, basis: basisPlan && {
    id: basisPlan.id, revision: basisPlan.revision, statutoryFilingCutoff: isoDay(basisPlan.cutoffDay),
  }, dueDates };
}

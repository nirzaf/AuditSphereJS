type EffortTask = Readonly<{ plan: number | null; role: string | null; staffed: boolean; approved: string }>;
export type EffortRow = Readonly<{
  engagementId: string; label: string; hasPlan: boolean; tasks: readonly EffortTask[];
  actualMinutes: string; summaryCount: number;
}>;

function minutes(value: string) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || String(parsed) !== value)
    throw new RangeError('The approved effort is outside the supported range.');
  return parsed;
}

// Cost, fee and overrun data do not follow from a role or a charge-out rate.
// Do not guess zero for missing task estimates or a bounded-out population.
export function projectPracticeEffort(row: EffortRow) {
  const taskBound = row.tasks.length > 500, timeBound = row.summaryCount > 2000;
  const limitations: string[] = [];
  if (!row.hasPlan) limitations.push('NO_TASKS');
  if (taskBound) limitations.push('TASK_LIMIT');
  if (timeBound) limitations.push('TIME_LIMIT');
  const grouped = new Map<string, { role: string; knownRemainingMinutes: number; unstaffedMinutes: number; tasksWithoutEstimate: number }>();
  let missing = false, unassigned = false, known = 0;
  for (const task of row.tasks.slice(0, 500)) {
    const role = task.role?.trim() || 'UNSPECIFIED';
    if (role.length > 100 || task.plan !== null && (!Number.isSafeInteger(task.plan) || task.plan < 0))
      throw new RangeError('Unsupported task input.');
    const resource = grouped.get(role) ?? { role, knownRemainingMinutes: 0, unstaffedMinutes: 0, tasksWithoutEstimate: 0 };
    const remaining = task.plan === null ? null : Math.max(0, task.plan - minutes(task.approved));
    if (remaining === null) {
      missing = true;
      resource.tasksWithoutEstimate++;
    } else {
      resource.knownRemainingMinutes += remaining;
      known += remaining;
      if (!task.staffed) resource.unstaffedMinutes += remaining;
    }
    if (!task.staffed && remaining !== 0) unassigned = true;
    grouped.set(role, resource);
  }
  if (!Number.isSafeInteger(known)) throw new RangeError('The planned effort is outside the supported range.');
  if (missing) limitations.push('MISSING_ESTIMATES');
  if (unassigned) limitations.push('MISSING_ASSIGNMENTS');
  return {
    engagementId: row.engagementId, label: row.label,
    remainingMinutes: row.hasPlan && !taskBound && !missing ? known : null,
    approvedMinutesToDate: timeBound ? null : minutes(row.actualMinutes),
    currency: null, costToComplete: null, projectedStaffCost: null, projectedContribution: null, budgetOverrunMinutes: null,
    limitations, resources: taskBound ? [] : [...grouped.values()].sort((a,b) => a.role < b.role ? -1 : a.role > b.role ? 1 : 0),
  };
}

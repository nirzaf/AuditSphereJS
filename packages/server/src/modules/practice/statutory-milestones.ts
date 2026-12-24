import { archiveContentState } from '../governance/public.js';
import { engagementSettingsAt, resolveSettings } from '../../platform/firm-settings.js';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { practiceDeadlineCalendar } from '../../typed-sql/generated/sql.js';
import { uiServiceRoute } from '../../platform/ui-scope.js';
import { activeGrants, grantCoversScope, isActive, roleCapabilityAllowed } from '../../platform/authorization.js';
import { hasCommittedAuditFreeze } from '../reporting/public.js';
import { denied, lockClient, lockFirm, refusal } from './billing.js';
import {
  type EngagementActor, type EngagementScope, WORK_ROLES, canManageEngagement, canReadEngagement, canWorkOnEngagement,
} from './engagement-authority.js';
import { uuidv7 } from '../../platform/uuid.js';
import { MAX_DAY, dateOfDay, dayOf, dayOfWeek, isoDay, todayDay, trimText } from './resource-planning.js';

/**
 * Statutory milestones, the deadline calendar and engagement deadline reminders (source StatutoryMilestoneService,
 * StatutoryMilestoneCalculator, PortfolioQuery.Deadlines and EngagementDeadlineReminderQuery, docs/parity D-P47).
 * Operational dates are calculated from an explicitly entered statutory filing cutoff; no jurisdictional deadline is
 * assumed, and a plan never moves a task's due date. Saving adds the next retained plan revision.
 *
 * Authority (D-P47): reading follows the source internal read roles, Administrator included, as active internal staff
 * with a current ENGAGEMENT_READ grant covering the engagement. Configuring follows the source configure roles as the
 * D-P46 management authority (REVIEWER or APPROVER with REVIEW_RESOLVE); the operational ADMIN configures nothing
 * (D-P10). The calendar and reminders use the D-P46 work authority and exclude a committed audit-file freeze.
 * PBC client-wait reminders are separate.
 */
type Tx = Prisma.TransactionClient;

export const ARCHIVE_DAYS_AFTER_FINAL_REPORT = 60;
type Minimums = { minFieldworkDays: string; minReviewDays: string; minFilingBufferDays: string };
const STANDARD_MINIMUMS: Minimums = resolveSettings('PLANNING', []) as Minimums;
const REASON_LIMIT = 1000;
const CHRONOLOGY = 'milestone.chronology-error';
const CUTOFF_AFTER_PERIOD = 'Statutory filing cutoff must be strictly after the accounting period end date.';

class MilestoneInvalid extends Error {}

export type CalculatedMilestones = {
  periodEnd: string; statutoryFilingCutoff: string; fieldworkStartDate: string; draftReportDate: string;
  finalReportDate: string; archiveDeadlineDate: string; hasAdjustments: boolean; warnings: string[];
  warningOverrideRequired: boolean; notes: string[] | null;
};

type Days = { cutoff: number; fieldwork: number; draft: number; final: number; archive: number };

const blank = (value: string | null) => value === null || trimText(value) === '';
const archiveOf = (final: number) => {
  const archive = final + ARCHIVE_DAYS_AFTER_FINAL_REPORT;
  if (archive > MAX_DAY) throw new MilestoneInvalid('The calculated milestone dates fall outside the supported calendar range.');
  return archive;
};

/** Source ResourceGridCalculator.IsWorkingDay: the firm working week is Sunday to Thursday (ADR-0017). */
const isWorkingDay = (day: number) => dayOfWeek(day) <= 4;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Source CalendarNotes: informational notes for milestones outside the working week; no date is moved. */
export function calendarNotes(days: Days): string[] {
  const notes: string[] = [];
  const check = (label: string, day: number, later: boolean) => {
    if (isWorkingDay(day)) return;
    let nearest = day;
    do nearest += later ? 1 : -1; while (!isWorkingDay(nearest));
    notes.push(`${label} ${isoDay(day)} falls on a ${WEEKDAYS[dayOfWeek(day)]}, outside the Sunday to Thursday working week. ` +
      `The nearest ${later ? 'later' : 'earlier'} working day is ${isoDay(nearest)}.`);
  };
  check('The statutory filing cutoff', days.cutoff, false);
  check('Fieldwork start', days.fieldwork, true);
  check('The draft report target', days.draft, false);
  check('The final signed report', days.final, false);
  check('The archive deadline', days.archive, false);
  return notes;
}

/** Source EvaluateWarnings: overridable scheduling warnings. */
export function milestoneWarnings(cutoff: number, fieldwork: number, draft: number, final: number, minimums = STANDARD_MINIMUMS): string[] {
  const [minFieldwork, minReview, minBuffer] = [minimums.minFieldworkDays, minimums.minReviewDays, minimums.minFilingBufferDays].map(Number) as [number, number, number];
  const warnings: string[] = [];
  const fieldworkDays = draft - fieldwork;
  if (fieldworkDays < minFieldwork)
    warnings.push(`Compressed fieldwork window: planned fieldwork is ${fieldworkDays} days (recommended minimum ${minFieldwork} days).`);
  const reviewDays = final - draft;
  if (reviewDays < minReview)
    warnings.push(`Compressed review window: ${reviewDays} days between draft report and final report (recommended minimum ${minReview} days).`);
  const bufferDays = cutoff - final;
  if (bufferDays < minBuffer)
    warnings.push(`Tight statutory filing buffer: final report is scheduled only ${bufferDays} days before filing cutoff (recommended minimum ${minBuffer} days).`);
  return warnings;
}

/** Source CalculateDefault: the standard schedule between the period end and the statutory cutoff. */
export function defaultMilestones(periodEnd: number, cutoff: number): Days {
  if (cutoff <= periodEnd) throw new MilestoneInvalid(CUTOFF_AFTER_PERIOD);
  const totalDays = cutoff - periodEnd;
  const fieldwork = periodEnd + Math.min(7, Math.max(1, Math.trunc(totalDays / 6)));
  const buffer = Math.min(15, Math.max(1, Math.trunc(totalDays / 8)));
  let final = cutoff - buffer;
  if (final <= fieldwork) final = cutoff - 1;
  const draft = fieldwork + Math.max(1, Math.trunc((final - fieldwork) * 2 / 3));
  return { cutoff, fieldwork, draft, final, archive: archiveOf(final) };
}

/** Source ValidateChronology: forbidden date orders, which no override can save. */
export function milestoneChronologyError(periodEnd: number, days: Days): string | null {
  if (days.cutoff <= periodEnd) return CUTOFF_AFTER_PERIOD;
  if (days.fieldwork < periodEnd) return 'Fieldwork cannot commence before the accounting period end date.';
  if (days.draft < days.fieldwork) return 'Draft report delivery target cannot precede fieldwork commencement.';
  if (days.final < days.draft) return 'Final signed report cannot precede draft report delivery target.';
  if (days.final > days.cutoff) return 'Final signed report delivery cannot exceed the statutory filing cutoff date.';
  if (days.archive < days.final) return 'Audit documentation archive deadline cannot precede the final signed report date.';
  return null;
}

export type MilestoneRequest = {
  statutoryFilingCutoff: number; fieldworkStartDate: number | null; draftReportDate: number | null; finalReportDate: number | null;
  adjustmentReason: string | null; warningOverrideReason: string | null;
};

type Evaluated = Days & { periodEnd: number; hasAdjustments: boolean; warnings: string[]; overrideRequired: boolean; notes: string[] };

/** Source chronology check then Evaluate: requested dates replace the defaults, and any change needs a reason. */
function evaluate(periodEnd: number, request: MilestoneRequest, minimums: Minimums): Evaluated {
  if (request.statutoryFilingCutoff <= periodEnd) throw refusal(CHRONOLOGY, CUTOFF_AFTER_PERIOD);
  let standard: Days;
  let candidate: Days;
  try {
    standard = defaultMilestones(periodEnd, request.statutoryFilingCutoff);
    const final = request.finalReportDate ?? standard.final;
    candidate = {
      cutoff: request.statutoryFilingCutoff, fieldwork: request.fieldworkStartDate ?? standard.fieldwork,
      draft: request.draftReportDate ?? standard.draft, final, archive: archiveOf(final),
    };
  } catch (error) {
    if (error instanceof MilestoneInvalid) throw refusal('milestone.invalid', error.message);
    throw error;
  }
  const chronology = milestoneChronologyError(periodEnd, candidate);
  if (chronology !== null) throw refusal(CHRONOLOGY, chronology);
  const hasAdjustments = candidate.fieldwork !== standard.fieldwork || candidate.draft !== standard.draft || candidate.final !== standard.final;
  if (hasAdjustments && blank(request.adjustmentReason))
    throw refusal('milestone.invalid', 'An adjustment reason is mandatory when altering calculated statutory milestones.');
  const warnings = milestoneWarnings(candidate.cutoff, candidate.fieldwork, candidate.draft, candidate.final, minimums);
  return {
    ...candidate, periodEnd, hasAdjustments, warnings, overrideRequired: warnings.length > 0 && blank(request.warningOverrideReason),
    notes: calendarNotes(candidate),
  };
}

const calculatedView = (value: Evaluated, notes: string[]): CalculatedMilestones => ({
  periodEnd: isoDay(value.periodEnd), statutoryFilingCutoff: isoDay(value.cutoff), fieldworkStartDate: isoDay(value.fieldwork),
  draftReportDate: isoDay(value.draft), finalReportDate: isoDay(value.final), archiveDeadlineDate: isoDay(value.archive),
  hasAdjustments: value.hasAdjustments, warnings: value.warnings, warningOverrideRequired: value.overrideRequired, notes,
});

type PlanRow = Prisma.EngagementMilestonePlanGetPayload<object>;

const warningsOf = (value: Prisma.JsonValue): string[] => Array.isArray(value) ? value.filter((w): w is string => typeof w === 'string') : [];

function planView(plan: PlanRow, canConfigure: boolean, notes: string[] | null) {
  return {
    id: plan.id, engagementId: plan.engagementId, periodEnd: isoDay(dayOf(plan.periodEnd)),
    statutoryFilingCutoff: isoDay(dayOf(plan.statutoryFilingCutoff)), fieldworkStartDate: isoDay(dayOf(plan.fieldworkStartDate)),
    draftReportDate: isoDay(dayOf(plan.draftReportDate)), finalReportDate: isoDay(dayOf(plan.finalReportDate)),
    archiveDeadlineDate: isoDay(dayOf(plan.archiveDeadlineDate)), adjustmentReason: plan.adjustmentReason,
    warningOverrideReason: plan.warningOverrideReason, warnings: warningsOf(plan.warnings), revision: Number(plan.revision),
    scheduledByUserId: plan.scheduledByUserId, scheduledAt: plan.scheduledAt.toISOString(), canConfigure, notes,
  };
}
export type MilestonePlanView = ReturnType<typeof planView>;

const planDays = (plan: PlanRow): Days => ({
  cutoff: dayOf(plan.statutoryFilingCutoff), fieldwork: dayOf(plan.fieldworkStartDate), draft: dayOf(plan.draftReportDate),
  final: dayOf(plan.finalReportDate), archive: dayOf(plan.archiveDeadlineDate),
});

const currentPlan = (client: Tx | typeof db, firmId: string, scope: EngagementScope) =>
  client.engagementMilestonePlan.findFirst({
    where: { firmId, clientId: scope.clientId, engagementId: scope.engagementId }, orderBy: { revision: 'desc' },
  });

/** Pin the latest persisted schedule without disclosing adjustment notes or projecting defaults. */
export async function milestoneRevision(tx: Tx, scope: EngagementScope & { firmId: string }) {
  const plan = await currentPlan(tx, scope.firmId, scope);
  return plan ? { id: plan.id, revision: plan.revision.toString(),
    periodEnd: plan.periodEnd.toISOString().slice(0, 10), fieldworkStart: plan.fieldworkStartDate.toISOString().slice(0, 10),
    draftReport: plan.draftReportDate.toISOString().slice(0, 10), finalReport: plan.finalReportDate.toISOString().slice(0, 10),
    filingCutoff: plan.statutoryFilingCutoff.toISOString().slice(0, 10) } : null;
}

async function engagementIn(client: Tx | typeof db, actor: EngagementActor, engagementId: string) {
  const engagement = await client.engagement.findFirst({
    where: { id: engagementId, firmId: actor.firmId }, select: { id: true, clientId: true, periodEnd: true },
  });
  if (!engagement) throw refusal('scope.denied', 'Access denied.');
  return engagement;
}

const scopeOf = (engagement: { id: string; clientId: string }): EngagementScope => ({ clientId: engagement.clientId, engagementId: engagement.id });

async function requireRead(actor: EngagementActor, scope: EngagementScope) {
  if (!await canReadEngagement(db, actor, scope)) throw denied();
}

/** Source GetMilestonesAsync: the current plan with its calendar notes, or null when none was recorded. */
export async function engagementMilestones(actor: EngagementActor, engagementId: string): Promise<MilestonePlanView | null> {
  const engagement = await engagementIn(db, actor, engagementId);
  const plan = await milestonesInScope(db, actor, scopeOf(engagement));
  if (plan === undefined) throw denied();
  return plan;
}

// A composite workspace can omit an unauthorized schedule without losing its other sections.
export async function milestonesInScope(client: Tx | typeof db, actor: EngagementActor, scope: EngagementScope) {
  if (!await canReadEngagement(client, actor, scope)) return undefined;
  const plan = await currentPlan(client, actor.firmId, scope);
  const canConfigure = !!plan && await canManageEngagement(client, actor, scope) &&
    await archiveContentState(client, { firmId: actor.firmId, ...scope }) === 'WRITABLE';
  if (!await canReadEngagement(client, actor, scope)) return undefined;
  return plan ? planView(plan, canConfigure, calendarNotes(planDays(plan))) : null;
}

const periodEndOf = (engagement: { periodEnd: Date | null }) => {
  if (engagement.periodEnd === null) throw refusal('milestone.invalid-period', 'The engagement period end is missing or malformed.');
  return dayOf(engagement.periodEnd);
};

/** Source CalculatePreviewAsync: the evaluated schedule, with amendment notes against the current plan. */
export async function previewMilestones(actor: EngagementActor, engagementId: string, request: MilestoneRequest): Promise<CalculatedMilestones> {
  const engagement = await engagementIn(db, actor, engagementId);
  const scope = scopeOf(engagement);
  await requireRead(actor, scope);
  const calculated = evaluate(periodEndOf(engagement), request, await engagementSettingsAt(db, actor.firmId, engagementId, 'PLANNING', new Date()));
  const current = await currentPlan(db, actor.firmId, scope);
  if (!current) return calculatedView(calculated, calculated.notes);
  const notes = [...calculated.notes];
  const before = planDays(current);
  const changed = (label: string, from: number, to: number) => {
    if (from !== to) notes.push(`${label} changes from ${isoDay(from)} to ${isoDay(to)} (plan revision ${current.revision}).`);
  };
  changed('The statutory filing cutoff', before.cutoff, calculated.cutoff);
  changed('Fieldwork start', before.fieldwork, calculated.fieldwork);
  changed('The draft report target', before.draft, calculated.draft);
  changed('The final signed report', before.final, calculated.final);
  if (notes.length > calculated.notes.length) {
    const late = await db.workTask.count({
      where: {
        firmId: actor.firmId, status: { in: ['OPEN', 'IN_PROGRESS'] }, dueDate: { gt: dateOfDay(calculated.final) },
        id: { in: (await db.workflowTaskBinding.findMany({
          where: { firmId: actor.firmId, engagementId: engagement.id }, select: { workTaskId: true },
        })).map(binding => binding.workTaskId) },
      },
    });
    notes.push(late === 0 ? 'No open task is due after the proposed final report date.'
      : `${late} open task(s) are due after the proposed final report date. Their due dates are not moved; reschedule them if needed.`);
  }
  return calculatedView(calculated, notes);
}

const reasonTooLong = (value: string | null) => value !== null && trimText(value).length > REASON_LIMIT;

/** Source SaveMilestonesAsync: locks the firm, client and engagement, re-evaluates, and adds the next plan revision. */
export async function saveMilestones(actor: EngagementActor, engagementId: string, request: MilestoneRequest): Promise<MilestonePlanView> {
  const snapshot = await engagementIn(db, actor, engagementId);
  if (!await canManageEngagement(db, actor, scopeOf(snapshot))) throw denied();
  if (reasonTooLong(request.adjustmentReason) || reasonTooLong(request.warningOverrideReason))
    throw refusal('request.invalid', `Keep each milestone reason to ${REASON_LIMIT} characters or fewer.`);
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    await lockClient(tx, actor.firmId, snapshot.clientId);
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    const engagement = await engagementIn(tx, actor, engagementId);
    if (engagement.clientId !== snapshot.clientId) throw refusal('scope.denied', 'Access denied.');
    const scope = scopeOf(engagement);
    if (!await canManageEngagement(tx, actor, scope)) throw denied();
    if (await archiveContentState(tx, { firmId: actor.firmId, ...scope }) !== 'WRITABLE')
      throw refusal('protected-state.denied', 'The engagement archive is read-only. Milestone revisions are unavailable.');
    const calculated = evaluate(periodEndOf(engagement), request, await engagementSettingsAt(tx, actor.firmId, engagementId, 'PLANNING', new Date()));
    if (calculated.overrideRequired)
      throw refusal('milestone.override-required', 'Scheduling warnings require a documented manager or partner override reason before saving.');
    const latest = await currentPlan(tx, actor.firmId, scope);
    const plan = await tx.engagementMilestonePlan.create({
      data: {
        id: uuidv7(), firmId: actor.firmId, clientId: engagement.clientId, engagementId: engagement.id,
        periodEnd: dateOfDay(calculated.periodEnd), statutoryFilingCutoff: dateOfDay(calculated.cutoff),
        fieldworkStartDate: dateOfDay(calculated.fieldwork), draftReportDate: dateOfDay(calculated.draft),
        finalReportDate: dateOfDay(calculated.final), archiveDeadlineDate: dateOfDay(calculated.archive),
        adjustmentReason: calculated.hasAdjustments && request.adjustmentReason !== null ? trimText(request.adjustmentReason) : null,
        warningOverrideReason: calculated.warnings.length > 0 && request.warningOverrideReason !== null ? trimText(request.warningOverrideReason) : null,
        warnings: calculated.warnings, revision: (latest?.revision ?? 0n) + 1n, scheduledByUserId: actor.userId, scheduledAt: new Date(),
      },
    });
    return planView(plan, true, null);
  });
}

// ---------------------------------------------------------------- deadline calendar

const DEADLINE_PAGE_SIZE = 25;
const DEADLINE_DAYS = [7, 30, 90];
const DEADLINE_TIMINGS = ['all', 'overdue', 'upcoming'];
const DEADLINE_KINDS = ['TASK_DUE', 'FIELDWORK_START', 'DRAFT_REPORT', 'FINAL_REPORT', 'STATUTORY_CUTOFF'];
const DEADLINE_TITLES = [null, 'Fieldwork start', 'Draft report target', 'Final report target', 'Recorded statutory cutoff'];
const deadlineScopeDenied = () => refusal('scope.denied', 'The deadline calendar is unavailable in your current engagement scope.');

/**
 * Source PortfolioQuery.ScopeAsync with the work roles: the engagements the actor's current work grants cover (D-P46) and
 * whose team the actor is on (R23-D08). Null without any current work grant; empty for a wide grant with no assignment.
 */
async function workScope(actor: EngagementActor, client: Tx | typeof db = db): Promise<string[] | null> {
  const at = new Date();
  const [identity, assignments, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.membership.findMany({ where: { userId: actor.userId, firmId: actor.firmId }, select: { clientId: true, engagementId: true, role: true } }),
    activeGrants(client, actor.userId, 'FIELDWORK_WRITE', at),
  ]);
  if (!identity?.active || !WORK_ROLES.includes(identity.role) || !roleCapabilityAllowed(identity.role, 'FIELDWORK_WRITE', identity.role)) return null;
  const current = grants.filter(grant => isActive(grant, at) && grant.firmId === actor.firmId);
  if (current.length === 0) return null;
  return assignments.filter(({ role, ...scope }) => roleCapabilityAllowed(role, 'FIELDWORK_WRITE', identity.role) &&
    current.some(grant => grantCoversScope(grant, { firmId: actor.firmId, ...scope }))).map(assignment => assignment.engagementId);
}

export type DeadlineQuery = { days: number; timing: string; page: number };

async function staffNames(firmId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const users = await db.user.findMany({
    where: { id: { in: ids }, grants: { some: { firmId } } }, select: { id: true, displayName: true, email: true },
  });
  return new Map(users.map(user => [user.id, user.displayName ?? user.email]));
}

/** Source PortfolioQuery.DeadlinesAsync: one page of scoped task due dates and recorded milestone dates. */
export async function deadlineCalendar(actor: EngagementActor, query: DeadlineQuery) {
  if (!DEADLINE_DAYS.includes(query.days) || !DEADLINE_TIMINGS.includes(query.timing) || query.page < 0 || query.page > 1000)
    throw refusal('request.invalid', 'Choose a valid deadline window and page.');
  const today = todayDay();
  const through = today + query.days;
  const scope = await workScope(actor);
  if (!scope) throw deadlineScopeDenied();
  const rows = await db.$queryRawTyped(practiceDeadlineCalendar(actor.firmId, scope.join(','), query.timing,
    isoDay(today), isoDay(through), query.page * DEADLINE_PAGE_SIZE, DEADLINE_PAGE_SIZE + 1));
  const page = rows.slice(0, DEADLINE_PAGE_SIZE);
  const names = await staffNames(actor.firmId, [...new Set(page.flatMap(row => row.staffId ? [row.staffId] : []))]);
  const items = page.map(row => ({
    sourceId: row.sourceId, engagementId: row.engagementId, clientId: row.clientId, clientName: row.clientName ?? '',
    serviceRoute: uiServiceRoute({ serviceRoute: row.serviceRoute, name: row.engagementName ?? '' }),
    periodStart: row.periodStart ?? '', periodEnd: row.periodEnd ?? '', kind: DEADLINE_KINDS[row.kind!],
    title: row.kind === 0 ? row.taskTitle! : DEADLINE_TITLES[row.kind!]!, date: row.date!,
    staffName: row.staffId ? names.get(row.staffId) ?? null : null,
  }));
  const rowScopes = new Map(rows.map(row => [row.engagementId!, row.clientId!]));
  await db.$transaction(async tx => {
    if (!await workScope(actor, tx)) throw deadlineScopeDenied();
    for (const [engagementId, clientId] of rowScopes)
      if (!await canWorkOnEngagement(tx, actor, { clientId, engagementId })) throw deadlineScopeDenied();
    // A freeze committed during paging invalidates the response instead of returning a
    // partial page. Only possibly frozen engagements need the full receipt lookup.
    const archives = await tx.engagement.findMany({
      where: { firmId: actor.firmId, id: { in: [...rowScopes.keys()] }, state: 'ARCHIVED_READ_ONLY' },
      select: { id: true, clientId: true },
    });
    for (const { id: engagementId, clientId } of archives)
      if (rowScopes.get(engagementId) === clientId && await hasCommittedAuditFreeze(tx, { firmId: actor.firmId, clientId, engagementId }))
        throw deadlineScopeDenied();
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  return {
    asOfDateUtc: isoDay(today), throughDateUtc: isoDay(through), days: query.days, timing: query.timing, page: query.page,
    hasMore: rows.length > DEADLINE_PAGE_SIZE, items,
  };
}

// ---------------------------------------------------------------- engagement reminders

const REMINDER_LIMIT = 50;
const TONE_ORDER: Record<string, number> = { OVERDUE: 0, DUE_TODAY: 1, UPCOMING: 2 };
const taskTone = (due: number, today: number, days: number) =>
  due < today ? ['OVERDUE', 'Task due date has passed.'] : due === today ? ['DUE_TODAY', 'Task is due today.'] : ['UPCOMING', `Task is due within ${days} days.`];
const milestoneTone = (due: number, today: number, days: number) =>
  due < today ? ['OVERDUE', 'Recorded milestone date has passed; review its current completion status.']
    : due === today ? ['DUE_TODAY', 'Recorded milestone is due today.'] : ['UPCOMING', `Recorded milestone falls within ${days} days.`];

type Reminder = { sourceId: string; kind: string; title: string; dueDate: string | null; tone: string; message: string; sourceHref: string };

const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Source EngagementDeadlineReminderQuery.GetAsync: tasks and recorded milestones due soon (7 days unless the firm says otherwise), overdue included. */
export async function engagementDeadlineReminders(actor: EngagementActor, engagementId: string) {
  const engagement = await db.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId }, select: { id: true, clientId: true } });
  if (!engagement) throw refusal('scope.denied', 'Access denied.');
  const scope = scopeOf(engagement);
  if (!await canWorkOnEngagement(db, actor, scope)) throw denied();
  const today = todayDay();
  const archiveScope = { ...scope, firmId: actor.firmId };
  const noReminders = { engagementId, asOfDateUtc: isoDay(today), items: [], truncated: false };
  if (await hasCommittedAuditFreeze(db, archiveScope)) {
    if (!await canWorkOnEngagement(db, actor, scope)) throw denied();
    return noReminders;
  }
  const days = Number((await engagementSettingsAt(db, actor.firmId, engagementId, 'PLANNING', new Date())).reminderDays);
  const window = Math.min(today + days, MAX_DAY);
  // Source ScheduledTasks limits the exact joined records in PostgreSQL, not the full list of binding IDs.
  const tasks = await db.$queryRaw<{ id: string; title: string; dueDate: string }[]>`
    SELECT t.id, t.title, to_char(t."dueDate", 'YYYY-MM-DD') AS "dueDate"
    FROM "WorkflowTaskBinding" b
    JOIN "WorkTask" t ON (t."firmId", t."clientId", t."engagementId", t.id) =
      (b."firmId", b."clientId", b."engagementId", b."workTaskId")
    WHERE b."firmId" = ${actor.firmId}::uuid AND b."clientId" = ${engagement.clientId}::uuid
      AND b."engagementId" = ${engagementId}::uuid AND b."heldAt" IS NULL
      AND t.status IN ('OPEN', 'IN_PROGRESS') AND t."dueDate" <= ${isoDay(window)}::date
    ORDER BY t."dueDate", t.id LIMIT ${REMINDER_LIMIT + 1}`;
  let plan: MilestonePlanView | null;
  try {
    plan = await engagementMilestones(actor, engagementId);
  } catch (error) {
    if (!await canWorkOnEngagement(db, actor, scope)) throw denied();
    throw error;
  }
  const reminders: Reminder[] = tasks.map(task => {
    const [tone, message] = taskTone(dayOf(new Date(`${task.dueDate}T00:00:00Z`)), today, days);
    return { sourceId: task.id, kind: 'TASK_DUE', title: task.title, dueDate: task.dueDate, tone, message,
      sourceHref: `/app/work?engagementId=${engagementId}&taskId=${task.id}` };
  });
  if (plan) {
    const milestone = (date: string, kind: string, title: string) => {
      const due = dayOf(new Date(`${date}T00:00:00Z`));
      if (due > window) return;
      const [tone, message] = milestoneTone(due, today, days);
      reminders.push({ sourceId: plan!.id, kind, title, dueDate: date, tone, message, sourceHref: `/app/engagements/${engagementId}/audit-plan` });
    };
    milestone(plan.fieldworkStartDate, 'FIELDWORK_START', 'Fieldwork start');
    milestone(plan.draftReportDate, 'DRAFT_REPORT', 'Draft report target');
    milestone(plan.finalReportDate, 'FINAL_REPORT', 'Final report target');
    milestone(plan.statutoryFilingCutoff, 'STATUTORY_CUTOFF', 'Recorded statutory cutoff');
  }
  const dueKey = (reminder: Reminder) => reminder.dueDate === null ? Number.MAX_SAFE_INTEGER : dayOf(new Date(`${reminder.dueDate}T00:00:00Z`));
  const ordered = reminders.sort((a, b) => (TONE_ORDER[a.tone] ?? 3) - (TONE_ORDER[b.tone] ?? 3) || dueKey(a) - dueKey(b) ||
    ordinal(a.kind, b.kind) || ordinal(a.sourceId, b.sourceId)).slice(0, REMINDER_LIMIT + 1);
  const truncated = ordered.length > REMINDER_LIMIT;
  if (truncated) ordered.pop();
  if (!await canWorkOnEngagement(db, actor, scope)) throw denied();
  if (await hasCommittedAuditFreeze(db, archiveScope)) return noReminders;
  return { engagementId, asOfDateUtc: isoDay(today), items: ordered, truncated };
}


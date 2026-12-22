import { staffRoles } from '@auditsphere/contracts';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { grantCoversScope, isActive } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { ENGAGEMENT_WORK_OPEN_STATES, firmPartnerAuthority, uiServiceRoute } from '../../platform/ui-scope.js';
import { denied, lockClient, lockFirm, refusal } from './billing.js';
import { uuidv7 } from './firm-ledger.js';

/**
 * Practice resource planning (source ResourcePlanningService, ResourceGridCalculator and ResourcePlanningWorkspaceQuery):
 * staff profiles, certifications, availability, week allocations and the resource grid. Profiles and plans are planning
 * data, not evidence; the grid keeps planned and actual utilization apart and shows over-allocation rather than hiding
 * it. Only staff on an engagement can be allocated to it.
 *
 * Authority (docs/parity D-P30): the source planning roles are firm-wide Administrator, Partner and Manager. Here the
 * Partner is a firm-wide APPROVER (D-P14), there is no Manager role, and the operational ADMIN holds no business
 * authority (D-P10), so only a firm-wide APPROVER changes plans. A firm-wide ADMIN may read the grid, because the source
 * Administrator reads it and decides certification reviews from it. A person is staff of the firm when they are an
 * active user with a staff role and a current grant in the firm; "staffed" on an engagement means a membership on it.
 */
export type Tx = Prisma.TransactionClient;
export type PlanningActor = Pick<StaffSessionActor, 'userId' | 'firmId'>;
type Client = Tx | typeof db;

export const MAX_WEEKLY_MINUTES = 80 * 60;
export const ASSIGNABLE_PHASES = ['PLANNING', 'FIELDWORK', 'COMPLETION', 'REPORTING'];
export const UNASSIGNED = 'UNASSIGNED';
export const AVAILABILITY_KINDS = ['LEAVE', 'TRAINING', 'PUBLIC_HOLIDAY'];

// ---------------------------------------------------------------- calendar days (source DateOnly)

const DAY_MS = 86_400_000;
const civil = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return date;
};
export const MIN_DAY = Math.floor(civil(1, 1, 1).getTime() / DAY_MS);
export const MAX_DAY = Math.floor(civil(9999, 12, 31).getTime() / DAY_MS);
export const dayOf = (date: Date) => Math.floor(date.getTime() / DAY_MS);
export const dateOfDay = (day: number) => new Date(day * DAY_MS);
/** 0 = Sunday, as DayOfWeek. 1970-01-01 was a Thursday. */
export const dayOfWeek = (day: number) => (((day + 4) % 7) + 7) % 7;
export const weekStartDay = (day: number) => day - dayOfWeek(day);
export const todayDay = () => dayOf(new Date());

export function isoDay(day: number): string {
  const date = dateOfDay(day);
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** Source TryDate: exactly yyyy-MM-dd, a real calendar day from 0001-01-01. */
export function parseDay(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  const date = civil(year, month, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return dayOf(date);
}

/** Source TryWeekRange: 1 to 12 whole weeks from the Sunday on or before the date, inside the DateOnly range. */
export function weekRange(day: number, weeks: number): { start: number; end: number } | null {
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 12) return null;
  const start = weekStartDay(day), end = start + 7 * weeks - 1;
  if (start < MIN_DAY || end > MAX_DAY) return null;
  return { start, end };
}

// ---------------------------------------------------------------- text, as the source trims and checks it

export const trimText = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
export const hasControl = (value: string) => /\p{Cc}/u.test(value);

/** Source profile skills: comma split, trimmed, empties removed, upper case, distinct, at most 30. */
export function normalizeSkills(value: string | null): string {
  const seen: string[] = [];
  for (const part of (value ?? '').split(',')) {
    const skill = trimText(part).toUpperCase();
    if (skill && !seen.includes(skill)) seen.push(skill);
    if (seen.length === 30) break;
  }
  return seen.join(',');
}

// ---------------------------------------------------------------- authority

export const ACTIVE_GRANT = (firmId: string, at: Date) =>
  ({ firmId, capability: { notIn: ['CURRENCY_CONFIGURE', 'CONSOLIDATION_CREATE'] }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] }) satisfies Prisma.RoleGrantWhereInput;

/** Source planning roles with RequireFirmWide (D-P30): a firm-wide Partner. */
export const firmPlanner = (actor: PlanningActor, client: Client = db) => firmPartnerAuthority(actor, true, new Date(), client);

/** Source "Administrator" with RequireFirmWide: an active ADMIN holding a current grant naming no client or engagement. */
export async function firmAdministrator(actor: PlanningActor, client: Client = db): Promise<boolean> {
  const at = new Date();
  const [identity, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.roleGrant.findMany({ where: { userId: actor.userId, ...ACTIVE_GRANT(actor.firmId, at) } }),
  ]);
  return !!identity?.active && identity.role === 'ADMIN' &&
    grants.some(grant => isActive(grant, at) && grant.clientId === null && grant.engagementId === null);
}

/** Readers of the grid: the planner, or the firm-wide Administrator who reviews certifications from it (D-P30). */
export const planningReader = async (actor: PlanningActor, client: Client = db) =>
  (await firmPlanner(actor, client)) || (await firmAdministrator(actor, client));

/** Source allocation authority: the planning role on a grant covering the engagement (a Partner, D-P30). */
async function engagementPlanner(actor: PlanningActor, clientId: string, engagementId: string, client: Client): Promise<boolean> {
  const at = new Date();
  const [identity, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.roleGrant.findMany({ where: { userId: actor.userId, ...ACTIVE_GRANT(actor.firmId, at) } }),
  ]);
  if (!identity?.active || identity.role !== 'APPROVER') return false;
  const scope = { firmId: actor.firmId, clientId, engagementId };
  return grants.some(grant => isActive(grant, at) && grantCoversScope(grant, scope));
}

const STAFF_ROLES: readonly string[] = staffRoles;

/** Source Users.UserKind == "Staff" in the firm: a staff role and a current grant in the firm. */
export async function firmStaff(client: Client, firmId: string, userId: string, requireActive: boolean) {
  const user = await client.user.findFirst({
    where: { id: userId, role: { in: [...STAFF_ROLES] }, grants: { some: ACTIVE_GRANT(firmId, new Date()) } },
    select: { id: true, displayName: true, email: true, active: true, role: true },
  });
  return user && (!requireActive || user.active) ? user : null;
}

/** Firm, actor and target locks in the source order, then the target must be current staff and the actor a planner. */
export async function lockPublication(tx: Tx, actor: PlanningActor, targetUserId: string,
  authorized: () => Promise<boolean>, clientId?: string): Promise<boolean> {
  await lockFirm(tx, actor.firmId);
  if (clientId) await lockClient(tx, actor.firmId, clientId);
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${targetUserId}::uuid FOR UPDATE`;
  return !!(await firmStaff(tx, actor.firmId, targetUserId, true)) && await authorized();
}

const invalid = (message: string) => refusal('resource.invalid', message);

// ---------------------------------------------------------------- commands

export type SaveStaffProfileRequest = {
  userId: string; department: string | null; skills: string | null; weeklyCapacityMinutes: number;
  targetUtilizationPercent: Prisma.Decimal;
};
export type AddCertificationRequest = { userId: string; name: string | null; issuer: string | null; expiresOn: number | null };
export type AddAvailabilityRequest = { userId: string; startDate: number; endDate: number; kind: string | null; minutesPerDay: number };
export type SetAllocationRequest = {
  engagementId: string; userId: string; weekStart: number; plannedMinutes: number; phase: string | null; riskArea: string | null;
};

/** Source SaveProfileAsync inside the caller's transaction. Returns the profile id. */
export async function saveStaffProfileIn(tx: Tx, actor: PlanningActor, request: SaveStaffProfileRequest): Promise<string> {
  if (!(await firmPlanner(actor, tx))) throw denied();
  const department = request.department === null ? null : trimText(request.department);
  const target = request.targetUtilizationPercent;
  if (request.weeklyCapacityMinutes < 0 || request.weeklyCapacityMinutes > MAX_WEEKLY_MINUTES || target.lt(0) || target.gt(100) ||
      !department || department.length > 100)
    throw invalid('A department, weekly capacity (0–80 hours) and target utilization (0–100%) are required.');
  if (!(await firmStaff(tx, actor.firmId, request.userId, false))) throw denied();
  if (!(await lockPublication(tx, actor, request.userId, () => firmPlanner(actor, tx)))) throw denied();
  const values = {
    department, skills: normalizeSkills(request.skills), weeklyCapacityMinutes: request.weeklyCapacityMinutes,
    targetUtilizationPercent: target, updatedAt: new Date(), updatedByUserId: actor.userId,
  };
  const profile = await tx.staffProfile.upsert({
    where: { firmId_userId: { firmId: actor.firmId, userId: request.userId } },
    create: { id: uuidv7(), firmId: actor.firmId, userId: request.userId, ...values },
    update: values,
  });
  if (!(await firmPlanner(actor, tx))) throw denied();
  return profile.id;
}

/** Source AddCertificationAsync inside the caller's transaction. */
export async function addStaffCertificationIn(tx: Tx, actor: PlanningActor, request: AddCertificationRequest): Promise<string> {
  if (!(await firmPlanner(actor, tx))) throw denied();
  const name = request.name === null ? '' : trimText(request.name);
  if (!name || name.length > 100) throw invalid('A certification name is required.');
  if (!(await firmStaff(tx, actor.firmId, request.userId, false))) throw denied();
  if (!(await lockPublication(tx, actor, request.userId, () => firmPlanner(actor, tx)))) throw denied();
  const issuer = request.issuer === null || trimText(request.issuer) === '' ? null : trimText(request.issuer);
  const certification = await tx.staffCertification.create({
    data: {
      id: uuidv7(), firmId: actor.firmId, userId: request.userId, name, issuer,
      expiresOn: request.expiresOn === null ? null : dateOfDay(request.expiresOn), recordedAt: new Date(), recordedByUserId: actor.userId,
    },
  });
  if (!(await firmPlanner(actor, tx))) throw denied();
  return certification.id;
}

/** Source AddAvailabilityAsync inside the caller's transaction. */
export async function addStaffAvailabilityIn(tx: Tx, actor: PlanningActor, request: AddAvailabilityRequest): Promise<string> {
  if (!(await firmPlanner(actor, tx))) throw denied();
  const kind = trimText(request.kind ?? '').toUpperCase();
  if (request.endDate < request.startDate || request.minutesPerDay < 1 || request.minutesPerDay > 24 * 60 || !AVAILABILITY_KINDS.includes(kind))
    throw invalid('A valid date range, kind and minutes per day are required.');
  if (!(await firmStaff(tx, actor.firmId, request.userId, false))) throw denied();
  if (!(await lockPublication(tx, actor, request.userId, () => firmPlanner(actor, tx)))) throw denied();
  const availability = await tx.staffAvailability.create({
    data: {
      id: uuidv7(), firmId: actor.firmId, userId: request.userId, startDate: dateOfDay(request.startDate),
      endDate: dateOfDay(request.endDate), kind, minutesPerDay: request.minutesPerDay, recordedAt: new Date(), recordedByUserId: actor.userId,
    },
  });
  if (!(await firmPlanner(actor, tx))) throw denied();
  return availability.id;
}

const staffed = (tx: Client, firmId: string, engagementId: string, userId: string) =>
  tx.membership.findFirst({ where: { firmId, engagementId, userId }, select: { userId: true } });

/** Source SetAllocationAsync inside the caller's transaction. Returns the allocation id, or null once removed. */
export async function setStaffAllocationIn(tx: Tx, actor: PlanningActor, request: SetAllocationRequest): Promise<string | null> {
  const phase = request.phase === null ? null : trimText(request.phase).toUpperCase();
  const riskArea = request.riskArea === null ? '' : trimText(request.riskArea);
  if (request.plannedMinutes < 0 || request.plannedMinutes > MAX_WEEKLY_MINUTES)
    throw invalid('Planned time must be between 0 and 80 hours in a week.');
  if (phase === null || (!ASSIGNABLE_PHASES.includes(phase) && !(phase === UNASSIGNED && request.plannedMinutes === 0)) ||
      riskArea.length > 100 || hasControl(riskArea))
    throw invalid('Choose a supported work phase and a bounded risk-area label.');
  const range = weekRange(request.weekStart, 1);
  if (!range) throw refusal('resource.invalid-range', 'Choose a date within a complete supported working week.');
  const engagement = await tx.engagement.findFirst({ where: { id: request.engagementId, firmId: actor.firmId }, select: { id: true, clientId: true } });
  if (!engagement) throw denied();
  const authorized = () => engagementPlanner(actor, engagement.clientId, engagement.id, tx);
  if (!(await authorized())) throw denied();
  const blocked = () => refusal('gate.blocked', 'Staff the person on this engagement before allocating time.');
  if (!(await staffed(tx, actor.firmId, engagement.id, request.userId))) throw blocked();
  if (!(await lockPublication(tx, actor, request.userId, authorized, engagement.clientId))) throw denied();
  if (!(await staffed(tx, actor.firmId, engagement.id, request.userId))) throw blocked();
  const slot = {
    firmId: actor.firmId, engagementId: engagement.id, userId: request.userId, weekStart: dateOfDay(range.start), phase, riskArea,
  };
  const existing = await tx.staffAllocation.findUnique({ where: { firmId_engagementId_userId_weekStart_phase_riskArea: slot }, select: { id: true } });
  let id: string | null = null;
  if (request.plannedMinutes === 0) {
    if (existing) await tx.staffAllocation.delete({ where: { id: existing.id } });
  } else {
    const values = { plannedMinutes: request.plannedMinutes, updatedAt: new Date(), updatedByUserId: actor.userId };
    id = existing
      ? (await tx.staffAllocation.update({ where: { id: existing.id }, data: values })).id
      : (await tx.staffAllocation.create({ data: { id: uuidv7(), clientId: engagement.clientId, ...slot, ...values } })).id;
  }
  if (!(await authorized())) throw denied();
  return id;
}

export const saveStaffProfile = (actor: PlanningActor, request: SaveStaffProfileRequest) =>
  db.$transaction(tx => saveStaffProfileIn(tx, actor, request)).then(() => true);
export const addStaffCertification = (actor: PlanningActor, request: AddCertificationRequest) =>
  db.$transaction(tx => addStaffCertificationIn(tx, actor, request));
export const addStaffAvailability = (actor: PlanningActor, request: AddAvailabilityRequest) =>
  db.$transaction(tx => addStaffAvailabilityIn(tx, actor, request));
export const setStaffAllocation = (actor: PlanningActor, request: SetAllocationRequest) =>
  db.$transaction(tx => setStaffAllocationIn(tx, actor, request)).then(() => true);

// ---------------------------------------------------------------- grid arithmetic (source ResourceGridCalculator)

export type AvailabilityDays = { startDate: number; endDate: number; minutesPerDay: number };
export type AllocationWeek = { weekStart: number; plannedMinutes: number };
export type WorkedDay = { workDate: number; minutes: number };
export type ResourceWeekCell = {
  weekStart: string; capacityMinutes: number; unavailableMinutes: number; plannedMinutes: number; approvedActualMinutes: number;
  plannedUtilizationPercent: string | null; actualUtilizationPercent: string | null; overAllocated: boolean; approvedBillableMinutes: number;
};

/** ADR-0017: the firm working week is Sunday to Thursday, the first five days of each Sunday-start week. */
const FIRM_WORKING_WEEK = [0, 1, 2, 3, 4];

/** Every configured weekly minute is kept; remainder minutes go to the earliest working days. */
export function dailyCapacityMinutes(weeklyCapacityMinutes: number, day: number): number {
  const index = FIRM_WORKING_WEEK.indexOf(day);
  if (index < 0 || weeklyCapacityMinutes <= 0) return 0;
  const days = FIRM_WORKING_WEEK.length;
  return Math.floor(weeklyCapacityMinutes / days) + (index < weeklyCapacityMinutes % days ? 1 : 0);
}

/**
 * Math.Round(numerator * 100m / capacity, 1) written as the source decimal would be: an exact quotient keeps its own
 * scale (0 or 1 place), and any other quotient rounds half to even to one place.
 */
export function utilizationPercent(minutes: number, capacity: number): string {
  const n = BigInt(minutes) * 100n, d = BigInt(capacity);
  if (n % d === 0n) return (n / d).toString();
  if ((n * 10n) % d === 0n) return tenths((n * 10n) / d);
  const scaled = n * 10n, q = scaled / d, r = scaled % d, twice = 2n * r;
  return tenths(twice > d || (twice === d && q % 2n === 1n) ? q + 1n : q);
}
const tenths = (value: bigint) => `${value / 10n}.${value % 10n}`;

export function buildWeekCells(weeklyCapacityMinutes: number, availability: AvailabilityDays[], allocations: AllocationWeek[],
  approvedTime: WorkedDay[], firstWeek: number, weeks: number, approvedBillableTime: WorkedDay[] = approvedTime): ResourceWeekCell[] {
  const cells: ResourceWeekCell[] = [];
  for (let w = 0; w < weeks; w++) {
    const start = weekStartDay(firstWeek) + 7 * w, end = start + 6;
    let unavailable = 0;
    for (let d = start; d <= end; d++) {
      const weekday = dayOfWeek(d);
      if (!FIRM_WORKING_WEEK.includes(weekday)) continue;
      const dayOff = availability.filter(a => a.startDate <= d && a.endDate >= d).reduce((sum, a) => sum + a.minutesPerDay, 0);
      unavailable += Math.min(dayOff, dailyCapacityMinutes(weeklyCapacityMinutes, weekday));
    }
    const capacity = Math.max(0, weeklyCapacityMinutes - unavailable);
    const planned = allocations.filter(a => a.weekStart === start).reduce((sum, a) => sum + a.plannedMinutes, 0);
    const within = (t: WorkedDay) => t.workDate >= start && t.workDate <= end;
    const actual = approvedTime.filter(within).reduce((sum, t) => sum + t.minutes, 0);
    const billable = approvedBillableTime.filter(within).reduce((sum, t) => sum + t.minutes, 0);
    cells.push({
      weekStart: isoDay(start), capacityMinutes: capacity, unavailableMinutes: unavailable, plannedMinutes: planned,
      approvedActualMinutes: actual,
      plannedUtilizationPercent: capacity > 0 ? utilizationPercent(planned, capacity) : null,
      actualUtilizationPercent: capacity > 0 ? utilizationPercent(billable, capacity) : null,
      overAllocated: planned > capacity, approvedBillableMinutes: billable,
    });
  }
  return cells;
}

// ---------------------------------------------------------------- reads

const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
/** Source "0.##" for a stored two-place percentage. */
export const percentText = (value: Prisma.Decimal) => value.toDecimalPlaces(2).toString();

type EngagementLabelSource = {
  id: string; name: string; serviceRoute: string | null; periodEnd: Date | null;
  client: { name: string; legalName: string | null; commercialName: string | null };
};
export const LABEL_SELECT = {
  id: true, name: true, serviceRoute: true, periodEnd: true, state: true,
  client: { select: { name: true, legalName: true, commercialName: true } },
} as const;
/** Source label: (CommercialName ?? LegalName) · ServiceRoute PeriodEnd, the date in ISO form as the database writes it. */
export const engagementLabel = (e: EngagementLabelSource) =>
  `${e.client.commercialName ?? e.client.legalName ?? e.client.name} · ${uiServiceRoute(e)} ${e.periodEnd ? isoDay(dayOf(e.periodEnd)) : ''}`;

/** Retained priced-ledger time counts as approved billable time unless a correction replaced it (D-P23).
 * Only the staff member and work day affect the grid; keep individual time records in PostgreSQL. */
async function approvedBillableTime(firmId: string, start: Date, end: Date): Promise<Map<string, WorkedDay[]>> {
  const days = await db.practiceTimeEntry.groupBy({
    by: ['staffUserId', 'workDate'],
    where: { firmId, workDate: { gte: start, lte: end }, correctionOriginal: { is: null } },
    _sum: { minutes: true },
  });
  const time = new Map<string, WorkedDay[]>();
  for (const day of days) {
    const row = { workDate: dayOf(day.workDate), minutes: day._sum.minutes ?? 0 };
    const prior = time.get(day.staffUserId);
    if (prior) prior.push(row);
    else time.set(day.staffUserId, [row]);
  }
  return time;
}

// Native time is nonbillable by construction. Only current independent approvals count, not old
// approval events for superseded entries. Return daily totals without fetching narratives or histories.
async function approvedNonBillableTime(firmId: string, start: Date, end: Date): Promise<Map<string, WorkedDay[]>> {
  const days = await db.nativePracticeTimeCurrent.groupBy({
    by: ['ownerUserId', 'workDate'],
    where: { firmId, status: 'APPROVED', workDate: { gte: start, lte: end } },
    _sum: { durationMinutes: true },
  });
  const time = new Map<string, WorkedDay[]>();
  for (const day of days) {
    const prior = time.get(day.ownerUserId);
    const row = { workDate: dayOf(day.workDate), minutes: day._sum.durationMinutes ?? 0 };
    if (prior) prior.push(row);
    else time.set(day.ownerUserId, [row]);
  }
  return time;
}

/** Source GetGridAsync. */
export async function resourceGrid(actor: PlanningActor, firstWeek: number, weeks: number) {
  if (!(await planningReader(actor))) throw denied();
  const range = weekRange(firstWeek, weeks);
  if (!range) throw refusal('resource.invalid-range', 'Choose 1 to 12 complete supported working weeks.');
  const { start, end } = range;
  const from = dateOfDay(start), to = dateOfDay(end);
  const at = new Date();
  const [users, profiles, certifications, availability, allocations, billableTime, nonBillableTime] = await Promise.all([
    db.user.findMany({
      where: { active: true, role: { in: [...STAFF_ROLES] }, grants: { some: ACTIVE_GRANT(actor.firmId, at) } },
      orderBy: [{ displayName: 'asc' }, { email: 'asc' }], select: { id: true, displayName: true, email: true },
    }),
    db.staffProfile.findMany({ where: { firmId: actor.firmId } }),
    db.staffCertification.findMany({ where: { firmId: actor.firmId } }),
    db.staffAvailability.findMany({ where: { firmId: actor.firmId, endDate: { gte: from }, startDate: { lte: to } } }),
    db.staffAllocation.findMany({ where: { firmId: actor.firmId, weekStart: { gte: from, lte: to } } }),
    approvedBillableTime(actor.firmId, from, to),
    approvedNonBillableTime(actor.firmId, from, to),
  ]);
  const engagementIds = [...new Set(allocations.map(a => a.engagementId))];
  const labels = new Map((await db.engagement.findMany({ where: { id: { in: engagementIds } }, select: LABEL_SELECT }))
    .map(e => [e.id, engagementLabel(e)]));
  const today = todayDay();
  const rows = users.map(u => {
    const profile = profiles.find(p => p.userId === u.id);
    const mine = allocations.filter(a => a.userId === u.id);
    const away = availability.filter(a => a.userId === u.id);
    const billable = billableTime.get(u.id) ?? [];
    const worked = [...billable, ...(nonBillableTime.get(u.id) ?? [])];
    return {
      userId: u.id, name: u.displayName ?? u.email, department: profile?.department ?? 'Unassigned',
      skills: (profile?.skills ?? '').split(',').filter(Boolean),
      certifications: certifications.filter(c => c.userId === u.id).sort((a, b) => ordinal(a.name, b.name)).map(c => ({
        id: c.id, name: c.name, expiresOn: c.expiresOn ? isoDay(dayOf(c.expiresOn)) : null,
        current: c.expiresOn === null || dayOf(c.expiresOn) >= today,
      })),
      weeklyCapacityMinutes: profile?.weeklyCapacityMinutes ?? 0,
      targetUtilizationPercent: profile ? profile.targetUtilizationPercent.toFixed(2) : '0',
      hasProfile: !!profile,
      weeks: buildWeekCells(profile?.weeklyCapacityMinutes ?? 0,
        away.map(a => ({ startDate: dayOf(a.startDate), endDate: dayOf(a.endDate), minutesPerDay: a.minutesPerDay })),
        mine.map(a => ({ weekStart: dayOf(a.weekStart), plannedMinutes: a.plannedMinutes })), worked, start, weeks, billable),
      availability: away.sort((a, b) => a.startDate.getTime() - b.startDate.getTime() || a.endDate.getTime() - b.endDate.getTime() ||
        ordinal(a.kind, b.kind) || ordinal(a.id, b.id)).map(a => ({
        id: a.id, startDate: isoDay(dayOf(a.startDate)), endDate: isoDay(dayOf(a.endDate)), kind: a.kind, minutesPerDay: a.minutesPerDay,
      })),
      allocations: mine.sort((a, b) => a.weekStart.getTime() - b.weekStart.getTime() || ordinal(a.engagementId, b.engagementId) ||
        ordinal(a.phase, b.phase) || ordinal(a.riskArea, b.riskArea)).map(a => ({
        engagementId: a.engagementId, engagementLabel: labels.get(a.engagementId) ?? 'Engagement', weekStart: isoDay(dayOf(a.weekStart)),
        phase: a.phase, riskArea: a.riskArea === '' ? null : a.riskArea, plannedMinutes: a.plannedMinutes,
      })),
    };
  });
  if (!(await planningReader(actor))) throw denied();
  return { firstWeek: isoDay(start), weeks, rows };
}

/** Source ResourcePlanningWorkspaceQuery: the grid and up to 200 active engagements offered for allocation. */
export async function resourcePlanningWorkspace(actor: PlanningActor, firstWeek: number, weeks: number) {
  const grid = await resourceGrid(actor, firstWeek, weeks);
  // Like the source, filter by current active state in PostgreSQL before reading labels.
  const engagements = (await db.engagement.findMany({
    where: { firmId: actor.firmId, state: { in: [...ENGAGEMENT_WORK_OPEN_STATES] } },
    select: LABEL_SELECT,
  }))
    .map(e => ({ id: e.id, label: engagementLabel(e) }))
    .sort((a, b) => ordinal(a.label, b.label) || ordinal(a.id, b.id))
    .slice(0, 200);
  if (!(await planningReader(actor))) throw denied();
  return { grid, engagements };
}

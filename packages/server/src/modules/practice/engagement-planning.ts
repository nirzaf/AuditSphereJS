import { staffRoles } from '@auditsphere/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { roundHalfEvenDiv } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { refusal } from './billing.js';
import { canPrepareBudget, draftLines } from './budget-workspaces.js';
import { canManageEngagement, canReadEngagement, canWorkOnEngagement } from './engagement-authority.js';
import { BUDGET_APPROVED, BUDGET_DRAFT, BUDGET_PHASES, BUDGET_UNASSIGNED, minorOf, sumText, totalText } from './engagement-budgets.js';
import { staffedTeamRows } from './engagement-staffing.js';
import { planningStaff } from './planning-staff.js';
import { ACTIVE_GRANT } from '../../platform/authorization.js';

/**
 * The engagement planning workspace (source EngagementPlanningQuery.GetAsync, StaffingService.ListAsync and
 * CandidatesAsync, PracticeTimeService.GetBudgetBreakdownAsync; docs/parity D-P51). Staffed means a Membership on the
 * engagement (D-P30): the team is its active members who hold one current staff grade, which is their staffing level.
 * Actual time includes retained priced snapshots (D-P23) and current approved native no-charge time.
 */
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId' | 'generation'>;
type Client = Prisma.TransactionClient | typeof db;

const NO_RISK_AREA = '—';
/** Source StaffingLevels rank and label for the matching staff grade. */
const LEVELS: Readonly<Record<string, { rank: number; label: string }>> = Object.freeze({
  ENGAGEMENT_PARTNER: { rank: 4, label: 'Engagement Partner' },
  AUDIT_MANAGER: { rank: 3, label: 'Audit Manager' },
  AUDIT_SUPERVISOR: { rank: 2, label: 'Audit Supervisor' },
  AUDIT_SENIOR: { rank: 2, label: 'Audit Senior' },
  AUDIT_ASSOCIATE: { rank: 1, label: 'Audit Associate' },
  AUDIT_JUNIOR: { rank: 1, label: 'Audit Junior' },
});
const level = (grade: string) => LEVELS[grade] ?? { rank: 0, label: grade };
const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const nameOf = (user: { displayName: string | null; email: string }) => user.displayName ?? user.email;
const riskAreaOf = (value: string | null) => (value === null || value.trim() === '' ? NO_RISK_AREA : value.trim());
const phaseOrder = (phase: string) => {
  const index = (BUDGET_PHASES as readonly string[]).indexOf(phase);
  return index < 0 ? 99 : index;
};

const unavailable = (code: string) => refusal(code, 'Planning unavailable.');

/**
 * Source StaffingService.ListAsync: active assignments, highest level first, then by name. Active staffing assignments
 * (D-P61) list with their source level and authorization role; a member placed by the native team assignment API keeps
 * its graded row (D-P51) until it is staffed.
 */
export async function planningTeamRows(client: Client, firmId: string, engagementId: string) {
  const staffed = await staffedTeamRows(client, firmId, engagementId);
  const staffedIds = new Set(staffed.map(r => r.userId));
  const members = await client.membership.findMany({
    where: { firmId, engagementId, role: { not: 'BILLING' }, user: { active: true }, userId: { notIn: [...staffedIds] } },
    select: { userId: true, role: true, user: { select: { displayName: true, email: true } } },
  });
  const grades = new Map((await planningStaff(client as Prisma.TransactionClient, firmId, members.map(m => m.userId))).map(g => [g.userId, g]));
  const graded = members.flatMap(m => {
    const g = grades.get(m.userId);
    return g ? [{ assignmentId: g.id, userId: m.userId, name: nameOf(m.user), rank: level(g.grade).rank, levelLabel: level(g.grade).label, authorizationRole: m.role, certified: g.certified }] : [];
  });
  return [...staffed, ...graded].sort((a, b) => b.rank - a.rank || ordinal(a.name, b.name) || ordinal(a.userId, b.userId))
    .map(({ rank: _rank, ...row }) => row);
}

/** Source StaffingService.CandidatesAsync: current firm staff other than the actor, by name. */
async function candidates(client: Client, actor: Actor, take: number) {
  const users = await client.user.findMany({
    where: { id: { not: actor.userId }, active: true, role: { in: [...staffRoles] }, grants: { some: ACTIVE_GRANT(actor.firmId, new Date()) } },
    orderBy: [{ displayName: 'asc' }, { email: 'asc' }, { id: 'asc' }], select: { id: true, displayName: true, email: true }, take,
  });
  const ids = users.map(u => u.id);
  const [profiles, staff] = await Promise.all([
    client.staffProfile.findMany({ where: { firmId: actor.firmId, userId: { in: ids } }, select: { userId: true, department: true } }),
    planningStaff(client as Prisma.TransactionClient, actor.firmId, ids),
  ]);
  const departments = new Map(profiles.map(p => [p.userId, p.department]));
  const certified = new Set(staff.filter(s => s.certified).map(s => s.userId));
  return users.map(u => ({ userId: u.id, name: nameOf(u), department: departments.get(u.id) ?? null, certified: certified.has(u.id) }));
}

type ActualRow = { minutes: number; costMinor: bigint; complete: boolean };
type NoChargeActual = { phase: string; riskArea: string | null; minutes: number };

/** Source CalculateBudgetActuals: no-charge time contributes minutes without a rate; missing billable prices still leave cost incomplete. */
export function budgetActuals(currency: string, entries: { phase: string | null; minutes: number; currency: string; hourlyRateSnapshot: Prisma.Decimal | null }[], noCharge: readonly NoChargeActual[] = []) {
  const rows = new Map<string, ActualRow & { phase: string; riskArea: string }>();
  const addMinutes = (phase: string, riskArea: string, minutes: number) => {
    const key = `${phase}\n${riskArea}`;
    const row = rows.get(key) ?? { phase, riskArea, minutes: 0, costMinor: 0n, complete: true };
    row.minutes += minutes;
    rows.set(key, row);
    return row;
  };
  for (const entry of entries) {
    const row = addMinutes(entry.phase ?? BUDGET_UNASSIGNED, NO_RISK_AREA, entry.minutes);
    if (entry.hourlyRateSnapshot === null) row.complete = false;
    else if (entry.currency.trim().toUpperCase() === currency.trim().toUpperCase()) row.costMinor += BigInt(entry.minutes) * minorOf(entry.hourlyRateSnapshot);
    else row.complete = false;
  }
  for (const entry of noCharge) addMinutes(entry.phase, riskAreaOf(entry.riskArea), entry.minutes);
  const rounded = new Map([...rows].map(([key, row]) => [key, { ...row, cost: row.complete ? roundHalfEvenDiv(row.costMinor, 60n) : null }]));
  const all = [...rounded.values()];
  const cost = all.every(r => r.cost !== null) ? all.reduce((total, r) => total + r.cost!, 0n) : null;
  return { minutes: all.reduce((total, r) => total + r.minutes, 0), cost, rows: rounded };
}
/** Source decimal text: a sum over nothing is 0m and reads "0"; a computed cost keeps six places. */
const actualText = (minor: bigint | null, computed: boolean) => (minor === null ? null : computed ? totalText([minor]) : '0');

/** Source GetBudgetBreakdownAsync for the latest approved budget, or null when none is approved (gate.blocked in the source). */
async function budgetBreakdown(client: Client, scope: { firmId: string; clientId: string; engagementId: string }) {
  const budget = await client.engagementBudget.findFirst({
    where: { ...scope, status: BUDGET_APPROVED }, orderBy: { version: 'desc' },
  });
  if (!budget) return null;
  const [lines, entries, noCharge] = await Promise.all([
    client.budgetLine.findMany({ where: { firmId: scope.firmId, budgetId: budget.id } }),
    client.practiceTimeEntry.findMany({
      where: { ...scope, correctionOriginal: { is: null } },
      select: { phase: true, minutes: true, currency: true, hourlyRateSnapshot: true },
    }),
    client.$queryRaw<NoChargeActual[]>`
      SELECT e.phase, e."riskArea", c."durationMinutes" AS minutes
      FROM "NativePracticeTimeEntry" e
      JOIN "NativePracticeTimeCurrent" c ON (c."firmId", c."clientId", c."engagementId", c."entryId", c."ownerUserId")
        = (e."firmId", e."clientId", e."engagementId", e.id, e."ownerUserId")
      WHERE (e."firmId", e."clientId", e."engagementId") = (${scope.firmId}::uuid, ${scope.clientId}::uuid, ${scope.engagementId}::uuid)
        AND c.status = 'APPROVED' AND NOT e.billable`,
  ]);
  const actuals = budgetActuals(budget.currency, entries, noCharge);
  const keys = new Map<string, { phase: string; riskArea: string }>();
  for (const line of lines) keys.set(`${line.phase}\n${riskAreaOf(line.riskArea)}`, { phase: line.phase, riskArea: riskAreaOf(line.riskArea) });
  for (const [key, row] of actuals.rows) keys.set(key, { phase: row.phase, riskArea: row.riskArea });
  const rows = [...keys.entries()]
    .sort(([, a], [, b]) => phaseOrder(a.phase) - phaseOrder(b.phase) || ordinal(a.riskArea, b.riskArea))
    .map(([key, k]) => {
      const mine = lines.filter(l => l.phase === k.phase && riskAreaOf(l.riskArea) === k.riskArea);
      const actual = actuals.rows.get(key);
      return {
        phase: k.phase, riskArea: k.riskArea, forecastMinutes: mine.reduce((total, l) => total + l.forecastMinutes, 0),
        forecastCost: mine.length > 0 ? sumText(mine.map(l => l.forecastCost)) : '0', actualMinutes: actual?.minutes ?? 0,
        actualCost: actual ? actualText(actual.cost, true) : '0',
      };
    });
  return {
    id: budget.id, version: budget.version.toString(), currency: budget.currency, rows,
    forecastMinutes: lines.reduce((total, l) => total + l.forecastMinutes, 0), forecastCost: sumText(lines.map(l => l.forecastCost)),
    actualMinutes: actuals.minutes, actualCost: actualText(actuals.cost, actuals.rows.size > 0),
  };
}

/** Source GET /api/ui/engagements/{id}/planning. Every refusal answers 403 with its code, as the source endpoint does. */
export async function engagementPlanning(actor: Actor, engagementId: string) {
  const engagement = await db.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId }, select: { id: true, clientId: true } });
  if (!engagement) throw unavailable('scope.denied');
  const scope = { clientId: engagement.clientId, engagementId };
  if (!(await canReadEngagement(db, actor, scope))) throw unavailable('scope.denied');
  const team = await planningTeamRows(db, actor.firmId, engagementId);
  // The budget breakdown needs work authority, as the source's GetBudgetActualAsync does.
  if (!(await canWorkOnEngagement(db, actor, scope))) throw unavailable('scope.denied');
  const budget = await budgetBreakdown(db, { ...scope, firmId: actor.firmId });
  if (!(await canReadEngagement(db, actor, scope))) throw unavailable('scope.denied');
  let canManage = await canManageEngagement(db, actor, scope);
  const teamIds = new Set(team.map(t => t.userId));
  let people = canManage ? (await candidates(db, actor, 100)).filter(c => !teamIds.has(c.userId)).slice(0, 100) : [];
  const latest = await db.engagementBudget.findFirst({ where: { firmId: actor.firmId, engagementId }, orderBy: { version: 'desc' } });
  let draft = null;
  if (canManage && latest?.status === BUDGET_DRAFT) {
    const { lines } = await draftLines(db, actor.firmId, latest.id, 200);
    draft = { id: latest.id, version: latest.version.toString(), currency: latest.currency, canApprove: latest.createdByUserId !== actor.userId, lines };
  }
  if (!(await canReadEngagement(db, actor, scope))) throw unavailable('scope.denied');
  const canPrepare = await canPrepareBudget(actor, engagementId);
  // Resolve management authority again after the reads, so a revoked grant never keeps a stale flag.
  canManage = canManage && (await canManageEngagement(db, actor, scope));
  if (!canManage) {
    people = [];
    draft = null;
  }
  return {
    team, budget, budgetState: budget ? 'APPROVED' : 'UNAVAILABLE', canManageStaffing: canManage, candidates: people,
    latestBudgetVersion: (latest?.version ?? 0n).toString(), draft, canPrepareBudget: canPrepare,
  };
}

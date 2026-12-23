import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { uiEngagementStatus } from '../../platform/ui-scope.js';
import { lockFirm, refusal } from './billing.js';
import { uuidv7 } from '../../platform/uuid.js';
import {
  ASSIGNABLE_PHASES, AVAILABILITY_KINDS, LABEL_SELECT, MAX_DAY, MIN_DAY, UNASSIGNED, addStaffAvailabilityIn, addStaffCertificationIn,
  buildWeekCells, dateOfDay, dayOf, engagementLabel, firmPlanner, hasControl, isoDay, lockPublication, normalizeSkills, parseDay,
  percentText, saveStaffProfileIn, setStaffAllocationIn, trimText, weekStartDay,
} from './resource-planning.js';
import type { Tx } from './resource-planning.js';

/**
 * Reviewed planning commands (source ResourcePlanningCommandWorkspace): a preview names the exact change and the state it
 * was reviewed against; the command runs only while that state still holds, and leaves an append-only receipt the actor
 * can recover after a lost response. Request and review-basis hashes are opaque SHA-256 identities bound to the actor's
 * session generation in place of the source session epoch (docs/parity D-P30). Nothing retries automatically.
 */
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId' | 'generation'>;

export type PlanningFields = {
  kind: string | null; userId: string; engagementId: string | null; department: string | null; skills: string | null;
  weeklyCapacityMinutes: number | null; targetUtilizationPercent: string | null; name: string | null; expiresOn: string | null;
  startDate: string | null; endDate: string | null; availabilityKind: string | null; minutesPerDay: number | null;
  weekStart: string | null; plannedMinutes: number | null; phase: string | null; riskArea: string | null;
};
export type PlanningCommandRequest = {
  requestId: string; fields: PlanningFields | null; requestHash: string | null; reviewBasis: string | null; reviewed: boolean;
};

const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const HASH = /^[0-9a-f]{64}$/;
const FIELD_ORDER: (keyof PlanningFields)[] = [
  'kind', 'userId', 'engagementId', 'department', 'skills', 'weeklyCapacityMinutes', 'targetUtilizationPercent', 'name', 'expiresOn',
  'startDate', 'endDate', 'availabilityKind', 'minutesPerDay', 'weekStart', 'plannedMinutes', 'phase', 'riskArea',
];

const planningDenied = () => refusal('scope.denied', 'Planning action unavailable.');
const planningInvalid = () => refusal('request.invalid', 'Review the bounded planning fields before submitting.');
const differentIntent = () => refusal('revision.stale', 'This request belongs to a different reviewed intent.');

export const emptyFields = (kind: string | null, userId: string): PlanningFields => ({
  kind, userId, engagementId: null, department: null, skills: null, weeklyCapacityMinutes: null, targetUtilizationPercent: null,
  name: null, expiresOn: null, startDate: null, endDate: null, availabilityKind: null, minutesPerDay: null, weekStart: null,
  plannedMinutes: null, phase: null, riskArea: null,
});
const ordered = (f: PlanningFields): PlanningFields =>
  Object.fromEntries(FIELD_ORDER.map(key => [key, f[key]])) as PlanningFields;
const sameFields = (a: PlanningFields | null, b: PlanningFields | null) =>
  a !== null && b !== null && JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

const withinText = (value: string | null, max: number) => value === null || (value.length <= max && !hasControl(value));
const blankToNull = (value: string | null) => value === null || trimText(value) === '' ? null : trimText(value);
const between = (value: number | null, low: number, high: number): value is number => value !== null && value >= low && value <= high;
const PERCENT = /^(?:\d+\.?\d*|\.\d+)$/;

/** Source Canonical: the normalized fields of exactly one action kind, or null when any other field is set. */
export function canonicalPlanningFields(f: PlanningFields | null): PlanningFields | null {
  if (f === null || f.userId === EMPTY_GUID || !withinText(f.department, 100) || !withinText(f.skills, 500) || !withinText(f.name, 100) ||
      !withinText(f.targetUtilizationPercent, 20))
    return null;
  let n: PlanningFields = {
    ...f, kind: f.kind === null ? '' : trimText(f.kind).toUpperCase(), department: blankToNull(f.department), skills: blankToNull(f.skills),
    name: blankToNull(f.name), availabilityKind: blankToNull(f.availabilityKind)?.toUpperCase() ?? null,
    phase: blankToNull(f.phase)?.toUpperCase() ?? null, riskArea: blankToNull(f.riskArea),
  };
  let shaped: PlanningFields | null = null;
  const base = emptyFields(n.kind, n.userId);
  switch (n.kind) {
    case 'PROFILE': {
      const raw = n.targetUtilizationPercent;
      if (n.department === null || !between(n.weeklyCapacityMinutes, 0, 4800) || raw === null || !PERCENT.test(raw)) break;
      const target = new Prisma.Decimal(raw);
      if (target.gt(100) || !target.toDecimalPlaces(2).eq(target)) break;
      n = { ...n, targetUtilizationPercent: percentText(target), skills: blankToNull(normalizeSkills(n.skills)) };
      shaped = {
        ...base, department: n.department, skills: n.skills, weeklyCapacityMinutes: n.weeklyCapacityMinutes,
        targetUtilizationPercent: n.targetUtilizationPercent,
      };
      break;
    }
    case 'CERTIFICATION':
      if (n.name !== null) shaped = { ...base, name: n.name, expiresOn: n.expiresOn };
      break;
    case 'AVAILABILITY':
      if (n.startDate !== null && n.endDate !== null && n.endDate >= n.startDate && between(n.minutesPerDay, 1, 1440) &&
          n.availabilityKind !== null && AVAILABILITY_KINDS.includes(n.availabilityKind))
        shaped = {
          ...base, startDate: n.startDate, endDate: n.endDate, availabilityKind: n.availabilityKind, minutesPerDay: n.minutesPerDay,
        };
      break;
    case 'ALLOCATION': {
      const week = n.weekStart === null ? null : parseDay(n.weekStart);
      if (n.engagementId === null || n.engagementId === EMPTY_GUID || week === null || !between(n.plannedMinutes, 0, 4800) ||
          !(ASSIGNABLE_PHASES.includes(n.phase ?? '') || (n.phase === UNASSIGNED && n.plannedMinutes === 0)) || !withinText(n.riskArea, 100))
        break;
      if (weekStartDay(week) < MIN_DAY) break;
      n = { ...n, weekStart: isoDay(weekStartDay(week)) };
      shaped = {
        ...base, engagementId: n.engagementId, weekStart: n.weekStart, plannedMinutes: n.plannedMinutes, phase: n.phase, riskArea: n.riskArea,
      };
      break;
    }
  }
  return shaped !== null && sameFields(n, shaped) ? ordered(shaped) : null;
}

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const planningRequestHash = (actor: Actor, requestId: string, fields: PlanningFields) =>
  sha256({ firmId: actor.firmId, userId: actor.userId, generation: actor.generation, requestId, fields: ordered(fields) });

const EFFECTS = {
  PROFILE: 'Updates planning department, skills, capacity and utilization target. It changes no authorization role.',
  CERTIFICATION: 'Adds a certification record. It does not staff this person or grant access.',
  AVAILABILITY: 'Adds an unavailability interval. Capacity is calculated by the existing planning rules; overlapping intervals are not additional leave days.',
};

export type PlanningPreview = {
  requestId: string; requestHash: string; reviewBasis: string; fields: PlanningFields;
  before: {
    userName: string; department: string | null; skills: string | null; weeklyCapacityMinutes: number | null;
    targetUtilizationPercent: string | null; plannedMinutes: number | null; engagementLabel: string | null; allocationPhase: string | null;
    allocationRiskArea: string | null; weekStart: string | null; capacityMinutes: number | null; unavailableMinutes: number | null;
    totalPlannedMinutes: number | null;
  };
  effect: string;
};

/** Source BuildAsync: the current state the action is reviewed against, its exact basis hash and its plain effect. */
async function buildPreview(tx: Tx, actor: Actor, requestId: string, f: PlanningFields): Promise<PlanningPreview> {
  const user = await tx.user.findUniqueOrThrow({ where: { id: f.userId }, select: { id: true, displayName: true, email: true, active: true, role: true } });
  const profile = await tx.staffProfile.findUnique({ where: { firmId_userId: { firmId: actor.firmId, userId: f.userId } } });
  let existing: { plannedMinutes: number; phase: string; riskArea: string } | undefined;
  let extra: unknown = null, label: string | null = null;
  let cell: ReturnType<typeof buildWeekCells>[number] | null = null;
  if (f.kind === 'ALLOCATION') {
    const engagement = await tx.engagement.findFirst({
      where: { firmId: actor.firmId, id: f.engagementId! }, select: { ...LABEL_SELECT, clientId: true },
    });
    if (!engagement) throw planningDenied();
    if (uiEngagementStatus(engagement.state) !== 'Active') throw refusal('protected-state.denied', 'Allocate only to a current active engagement.');
    const staff = await tx.membership.findFirst({ where: { firmId: actor.firmId, engagementId: engagement.id, userId: f.userId } });
    if (!staff) throw refusal('gate.blocked', 'Staff the person on this engagement before allocating time.');
    const week = parseDay(f.weekStart)!;
    if (week > MAX_DAY - 6) throw planningInvalid();
    const end = week + 6;
    const allocations = await tx.staffAllocation.findMany({
      where: { firmId: actor.firmId, userId: f.userId, weekStart: dateOfDay(week) }, orderBy: { id: 'asc' },
    });
    const availability = await tx.staffAvailability.findMany({
      where: { firmId: actor.firmId, userId: f.userId, endDate: { gte: dateOfDay(week) }, startDate: { lte: dateOfDay(end) } }, orderBy: { id: 'asc' },
    });
    const riskArea = f.riskArea ?? '';
    existing = allocations.find(a => a.engagementId === engagement.id && a.phase === f.phase && a.riskArea === riskArea);
    cell = buildWeekCells(profile?.weeklyCapacityMinutes ?? 0,
      availability.map(a => ({ startDate: dayOf(a.startDate), endDate: dayOf(a.endDate), minutesPerDay: a.minutesPerDay })),
      allocations.map(a => ({ weekStart: dayOf(a.weekStart), plannedMinutes: a.plannedMinutes })), [], week, 1)[0]!;
    label = engagementLabel(engagement);
    extra = { engagement, assignment: staff, allocations, availability };
  }
  if (f.kind === 'CERTIFICATION')
    extra = await tx.staffCertification.findMany({ where: { firmId: actor.firmId, userId: f.userId }, orderBy: { id: 'asc' } });
  if (f.kind === 'AVAILABILITY')
    extra = await tx.staffAvailability.findMany({
      where: { firmId: actor.firmId, userId: f.userId, endDate: { gte: dateOfDay(parseDay(f.startDate)!) }, startDate: { lte: dateOfDay(parseDay(f.endDate)!) } },
      orderBy: { id: 'asc' },
    });
  const reviewBasis = sha256({
    firmId: actor.firmId, userId: actor.userId, generation: actor.generation, fields: ordered(f), target: user, profile, extra,
  });
  const before = {
    userName: user.displayName ?? user.email, department: profile?.department ?? null, skills: profile?.skills ?? null,
    weeklyCapacityMinutes: profile?.weeklyCapacityMinutes ?? null,
    targetUtilizationPercent: profile ? percentText(profile.targetUtilizationPercent) : null, plannedMinutes: existing?.plannedMinutes ?? null,
    engagementLabel: label, allocationPhase: existing?.phase ?? null, allocationRiskArea: existing?.riskArea ? existing.riskArea : null,
    weekStart: f.weekStart, capacityMinutes: cell?.capacityMinutes ?? null, unavailableMinutes: cell?.unavailableMinutes ?? null,
    totalPlannedMinutes: cell?.plannedMinutes ?? null,
  };
  const effect = f.kind === 'PROFILE' || f.kind === 'CERTIFICATION' || f.kind === 'AVAILABILITY' ? EFFECTS[f.kind]
    : f.plannedMinutes === 0
      ? "Removes this engagement's allocation for this week, phase and risk area. Staffing, authorization and SharePoint permissions are unchanged."
      : `Sets this engagement's ${f.phase} allocation${f.riskArea === null ? '' : ' for ' + f.riskArea}. Over-allocation remains visible; staffing, authorization and SharePoint permissions are unchanged.`;
  return { requestId, requestHash: planningRequestHash(actor, requestId, f), reviewBasis, fields: ordered(f), before, effect };
}

const planner = (actor: Actor, client: Tx | typeof db = db) => firmPlanner(actor, client);

/** Firm and actor locks for the actor's request namespace, then current planning authority. */
async function lockRequest(tx: Tx, actor: Actor) {
  await lockFirm(tx, actor.firmId);
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR UPDATE`;
  return planner(actor, tx);
}

type ReceiptRow = Prisma.ResourcePlanningReceiptGetPayload<object>;
const receiptView = (r: ReceiptRow) => ({
  id: r.id, actorId: r.actorId, targetUserId: r.targetUserId, requestId: r.requestId, requestHash: r.requestHash,
  reviewBasis: r.reviewBasis, kind: r.kind, resourceId: r.resourceId, preview: JSON.parse(r.previewJson) as PlanningPreview,
  createdAt: r.createdAt.toISOString(),
});

/** Source PreviewAsync. */
export async function previewPlanningCommand(actor: Actor, request: PlanningCommandRequest | null) {
  const f = canonicalPlanningFields(request?.fields ?? null);
  if (request === null || request.requestId === EMPTY_GUID || f === null) throw planningInvalid();
  if (!(await planner(actor))) throw planningDenied();
  return db.$transaction(async tx => {
    if (!(await lockPublication(tx, actor, f.userId, () => planner(actor, tx)))) throw planningDenied();
    const preview = await buildPreview(tx, actor, request.requestId, f);
    if (!(await planner(actor, tx))) throw planningDenied();
    return preview;
  });
}

/** Source ExecuteAsync: replay an identical committed request, or run the reviewed action once against an unchanged basis. */
export async function executePlanningCommand(actor: Actor, request: PlanningCommandRequest | null) {
  if (request === null || request.requestId === EMPTY_GUID || !request.reviewed || !HASH.test(request.requestHash ?? '') ||
      !HASH.test(request.reviewBasis ?? ''))
    throw planningInvalid();
  if (!(await planner(actor))) throw planningDenied();
  return db.$transaction(async tx => {
    // The request namespace is locked before any changed-state validation, so a committed action stays recoverable.
    if (!(await lockRequest(tx, actor))) throw planningDenied();
    const prior = await tx.resourcePlanningReceipt.findUnique({
      where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId: request.requestId } },
    });
    if (prior) {
      if (prior.requestHash !== request.requestHash || prior.reviewBasis !== request.reviewBasis || prior.actorGeneration !== actor.generation)
        throw differentIntent();
      const priorPreview = JSON.parse(prior.previewJson) as PlanningPreview;
      const submitted = canonicalPlanningFields(request.fields);
      if (submitted !== null
        ? !sameFields(submitted, priorPreview.fields) || request.requestHash !== planningRequestHash(actor, request.requestId, submitted)
        : !sameFields(request.fields, priorPreview.fields))
        throw differentIntent();
      const replay = receiptView(prior);
      if (!(await planner(actor, tx))) throw planningDenied();
      return replay;
    }
    const f = canonicalPlanningFields(request.fields);
    if (f === null || request.requestHash !== planningRequestHash(actor, request.requestId, f)) throw planningInvalid();
    if (!(await lockPublication(tx, actor, f.userId, () => planner(actor, tx)))) throw planningDenied();
    const preview = await buildPreview(tx, actor, request.requestId, f);
    if (preview.reviewBasis !== request.reviewBasis) throw refusal('revision.stale', 'Planning inputs changed. Reload and review a new action.');
    const previewJson = JSON.stringify(preview);
    if (previewJson.length > 100_000) throw planningInvalid();
    let resourceId: string | null;
    switch (f.kind) {
      case 'PROFILE':
        resourceId = await saveStaffProfileIn(tx, actor, {
          userId: f.userId, department: f.department, skills: f.skills ?? '', weeklyCapacityMinutes: f.weeklyCapacityMinutes!,
          targetUtilizationPercent: new Prisma.Decimal(f.targetUtilizationPercent!),
        });
        break;
      case 'CERTIFICATION':
        resourceId = await addStaffCertificationIn(tx, actor, {
          userId: f.userId, name: f.name, issuer: null, expiresOn: f.expiresOn === null ? null : parseDay(f.expiresOn),
        });
        break;
      case 'AVAILABILITY':
        resourceId = await addStaffAvailabilityIn(tx, actor, {
          userId: f.userId, startDate: parseDay(f.startDate)!, endDate: parseDay(f.endDate)!, kind: f.availabilityKind, minutesPerDay: f.minutesPerDay!,
        });
        break;
      default:
        resourceId = await setStaffAllocationIn(tx, actor, {
          engagementId: f.engagementId!, userId: f.userId, weekStart: parseDay(f.weekStart)!, plannedMinutes: f.plannedMinutes!,
          phase: f.phase, riskArea: f.riskArea,
        });
    }
    const receipt = await tx.resourcePlanningReceipt.create({
      data: {
        id: uuidv7(), firmId: actor.firmId, actorId: actor.userId, actorGeneration: actor.generation, targetUserId: f.userId,
        requestId: request.requestId, kind: f.kind!, requestHash: request.requestHash!, reviewBasis: request.reviewBasis!, previewJson,
        resourceId, createdAt: new Date(),
      },
    });
    const view = receiptView(await tx.resourcePlanningReceipt.findUniqueOrThrow({ where: { id: receipt.id } }));
    if (!(await planner(actor, tx))) throw planningDenied();
    return view;
  });
}

/** Source LookupAsync: the actor's own receipt for a request, and only for its exact request hash. */
export async function lookupPlanningReceipt(actor: Actor, requestId: string, requestHash: string | null) {
  if (requestId === EMPTY_GUID || !HASH.test(requestHash ?? '')) throw planningInvalid();
  if (!(await planner(actor))) throw planningDenied();
  return db.$transaction(async tx => {
    if (!(await lockRequest(tx, actor))) throw planningDenied();
    const receipt = await tx.resourcePlanningReceipt.findUnique({
      where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } },
    });
    if (receipt && receipt.requestHash !== requestHash) throw planningDenied();
    const lookup = { found: receipt !== null, receipt: receipt ? receiptView(receipt) : null };
    if (!(await planner(actor, tx))) throw planningDenied();
    return lookup;
  });
}

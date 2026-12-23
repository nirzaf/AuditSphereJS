import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { roundHalfEvenDiv } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { BillingRefusal, lockClient, lockFirm, refusal } from './billing.js';
import { canManageEngagement } from './engagement-authority.js';
import { uuidv7 } from '../../platform/uuid.js';
import { RATE_APPROVED, steCanonicalRole } from './rate-cards-ui.js';

/**
 * Engagement budgets (source PracticeTimeService.ReviseBudgetAsync, ApproveBudgetAsync and the UI budget routes,
 * STE 4.5.1, docs/parity D-P50). A budget is a versioned set of forecast lines, each priced from the approved rate card
 * for its role (or the role's STE alias), activity and currency. A new version supersedes the open draft; a different
 * practitioner approves a draft, which supersedes the earlier approved version. The source grants preparation and
 * approval to Managers, Partners and Administrators on the engagement; here both need management authority (an active
 * REVIEWER or APPROVER with REVIEW_RESOLVE covering the engagement), and the operational ADMIN holds none (D-P10).
 */
type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

export const BUDGET_DRAFT = 'DRAFT';
export const BUDGET_APPROVED = 'APPROVED';
export const BUDGET_SUPERSEDED = 'SUPERSEDED';
/** Source BudgetPhases.Assignable; UNASSIGNED keeps legacy lines visible so totals reconcile. */
export const BUDGET_PHASES = ['PLANNING', 'FIELDWORK', 'COMPLETION', 'REPORTING'] as const;
export const BUDGET_UNASSIGNED = 'UNASSIGNED';

export type BudgetLineRequest = { role: string; activity: string; forecastMinutes: number; phase: string | null; riskArea: string | null };
export type ApprovedCard = { id: string; ratePerHour: Prisma.Decimal };

const accessDenied = () => refusal('scope.denied', 'Access denied.');
const trimOrNull = (value: string | null) => (value === null || value.trim() === '' ? null : value.trim());
/** Source NormalizePhase. */
export const normalizePhase = (phase: string | null) => (phase === null || phase.trim() === '' ? BUDGET_UNASSIGNED : phase.trim().toUpperCase());

/** Six-decimal text of a stored money value (D-P50: budget amounts render at the source's money scale). */
export const moneyText = (value: Prisma.Decimal) => value.toFixed(6);
export const minorOf = (value: Prisma.Decimal) => BigInt(value.toFixed(6).replace('.', ''));
const minorText = (minor: bigint) => {
  const text = minor.toString().padStart(7, '0');
  return `${text.slice(0, -6)}.${text.slice(-6)}`;
};
/** Source MoneyPolicy.Normalize(minutes * rate / 60): half-even to six decimals, exactly. */
export const forecastCostMinor = (minutes: number, ratePerHour: Prisma.Decimal) => roundHalfEvenDiv(BigInt(minutes) * minorOf(ratePerHour), 60n);
export const sumText = (values: Prisma.Decimal[]) => minorText(values.reduce((total, value) => total + minorOf(value), 0n));
export const costText = (minutes: number, ratePerHour: Prisma.Decimal) => minorText(forecastCostMinor(minutes, ratePerHour));
export const totalText = (minors: bigint[]) => minorText(minors.reduce((a, b) => a + b, 0n));

/**
 * Source ApprovedCardOrAliasAsync: the newest approved card for the exact role wins; only an explicit STE alias (for
 * example Senior for Audit Supervisor) may borrow the canonical role's card. Read each distinct requested slot in one
 * statement so every line in this pricing pass sees the same approved rate population.
 */
export async function approvedBudgetCards(client: Tx | typeof db, firmId: string,
  lines: readonly Pick<BudgetLineRequest, 'role' | 'activity'>[], currency: string): Promise<(ApprovedCard | null)[]> {
  if (lines.length === 0) return [];
  const key = (role: string, activity: string) => JSON.stringify([role, activity]);
  const slots = new Map<string, { role: string; activity: string }>();
  const requests = lines.map(line => {
    const role = line.role.trim(), activity = line.activity.trim(), canonical = steCanonicalRole(role);
    const exact = key(role, activity);
    slots.set(exact, { role, activity });
    if (canonical === null || canonical === role) return { exact, alias: null };
    const alias = key(canonical, activity);
    slots.set(alias, { role: canonical, activity });
    return { exact, alias };
  });
  const wanted = Prisma.join([...slots.values()].map(({ role, activity }) => Prisma.sql`(${role}::text, ${activity}::text)`));
  const rows = await client.$queryRaw<(ApprovedCard & { role: string; activity: string })[]>`
    SELECT wanted.role, wanted.activity, chosen.id, chosen."ratePerHour"
    FROM (VALUES ${wanted}) AS wanted(role, activity)
    JOIN LATERAL (
      SELECT r.id, r."ratePerHour" FROM "RateCardVersion" r
      WHERE r."firmId" = ${firmId}::uuid AND r.currency = ${currency}
        AND r.role = wanted.role AND r.activity = wanted.activity AND r.status = ${RATE_APPROVED}
      ORDER BY r.version DESC LIMIT 1
    ) chosen ON true`;
  const approved = new Map(rows.map(({ role, activity, id, ratePerHour }) => [key(role, activity), { id, ratePerHour }]));
  return requests.map(({ exact, alias }) => approved.get(exact) ?? (alias === null ? null : approved.get(alias) ?? null));
}

/** Source ValidateBudget and PhaseError. */
export function validateBudget(currency: string, lines: BudgetLineRequest[]): string | null {
  if (lines.length < 1 || lines.length > 200) return 'A budget needs 1 to 200 lines.';
  if (!/^[A-Za-z]{3}$/.test(currency.trim())) return 'Currency must be a three-letter code.';
  const keys = new Set<string>();
  for (const line of lines) {
    if (line.role.trim() === '' || line.activity.trim() === '') return 'Budget role and activity are required.';
    if (!Number.isSafeInteger(line.forecastMinutes) || line.forecastMinutes < 1 || line.forecastMinutes > 10_000_000)
      return 'Forecast minutes are outside the supported bound.';
    if (line.phase !== null && line.phase.trim() !== '' && !(BUDGET_PHASES as readonly string[]).includes(line.phase.trim().toUpperCase()))
      return 'The phase must be Planning, Fieldwork, Completion or Reporting.';
    if ((line.riskArea?.trim().length ?? 0) > 120) return 'The risk area is limited to 120 characters.';
    // Stored columns hold fifty characters; the source let a longer name fail at the database.
    if (line.role.trim().length > 50 || line.activity.trim().length > 50) return 'Budget role and activity are limited to 50 characters.';
    const key = [line.role.trim(), line.activity.trim(), normalizePhase(line.phase), trimOrNull(line.riskArea)].join('\n').toUpperCase();
    if (keys.has(key)) return 'A budget cannot repeat the same role, activity, phase and risk-area line.';
    keys.add(key);
  }
  return null;
}

/** The engagement in the actor's firm, or null; the client scopes every authority check. */
export async function budgetEngagement(client: Tx | typeof db, firmId: string, engagementId: string) {
  return client.engagement.findFirst({ where: { id: engagementId, firmId }, select: { id: true, clientId: true, version: true, state: true } });
}

/** Source ApprovalRoles on the engagement: management authority, re-read inside the caller's transaction. */
export const holdsBudgetAuthority = (client: Tx | typeof db, actor: Actor, engagement: { id: string; clientId: string }) =>
  canManageEngagement(client, actor, { clientId: engagement.clientId, engagementId: engagement.id });

/** Source ReviseBudgetAsync, inside the caller's transaction. Callers validate the request first. */
export async function reviseBudgetIn(tx: Tx, actor: Actor, engagementId: string, currencyInput: string, lines: BudgetLineRequest[],
  expectedVersion: bigint | null): Promise<{ id: string; createdAt: Date }> {
  const engagement = await budgetEngagement(tx, actor.firmId, engagementId);
  if (!engagement || !(await holdsBudgetAuthority(tx, actor, engagement))) throw accessDenied();
  await lockFirm(tx, actor.firmId);
  await lockClient(tx, actor.firmId, engagement.clientId);
  const previous = await tx.engagementBudget.findFirst({
    where: { firmId: actor.firmId, engagementId }, orderBy: { version: 'desc' }, select: { id: true, version: true, status: true },
  });
  if (expectedVersion !== null && expectedVersion !== (previous?.version ?? 0n))
    throw refusal('revision.stale', 'The budget changed; reload the current version.');
  const currency = currencyInput.trim().toUpperCase();
  const cards = await approvedBudgetCards(tx, actor.firmId, lines, currency);
  const resolved = lines.map((line, index) => {
    const card = cards[index];
    if (!card) throw refusal('time.rate-missing', 'An approved rate card is required for every budget line.');
    return { line, card };
  });
  if (previous?.status === BUDGET_DRAFT)
    await tx.engagementBudget.update({ where: { id: previous.id }, data: { status: BUDGET_SUPERSEDED } });
  const id = uuidv7();
  const createdAt = new Date();
  await tx.engagementBudget.create({
    data: {
      id, firmId: actor.firmId, clientId: engagement.clientId, engagementId, version: (previous?.version ?? 0n) + 1n, currency,
      status: BUDGET_DRAFT, createdByUserId: actor.userId, createdAt,
    },
  });
  await tx.budgetLine.createMany({
    data: resolved.map(({ line, card }) => ({
      id: uuidv7(), firmId: actor.firmId, budgetId: id, rateCardVersionId: card.id, role: line.role.trim(), activity: line.activity.trim(),
      phase: normalizePhase(line.phase), riskArea: trimOrNull(line.riskArea), forecastMinutes: line.forecastMinutes,
      ratePerHour: card.ratePerHour, forecastCost: costText(line.forecastMinutes, card.ratePerHour),
    })),
  });
  if (!(await holdsBudgetAuthority(tx, actor, engagement))) throw refusal('scope.denied', 'Budget preparation authority changed.');
  return { id, createdAt };
}

/** Source ApproveBudgetAsync, inside the caller's transaction: an independent approver approves the draft. */
export async function approveBudgetIn(tx: Tx, actor: Actor, budgetId: string): Promise<{ approvedAt: Date }> {
  const snapshot = await tx.engagementBudget.findFirst({ where: { id: budgetId, firmId: actor.firmId }, select: { engagementId: true } });
  if (!snapshot) throw accessDenied();
  const engagement = await budgetEngagement(tx, actor.firmId, snapshot.engagementId);
  if (!engagement || !(await holdsBudgetAuthority(tx, actor, engagement))) throw accessDenied();
  await lockFirm(tx, actor.firmId);
  await lockClient(tx, actor.firmId, engagement.clientId);
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "EngagementBudget" WHERE id = ${budgetId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  if (locked.length !== 1) throw accessDenied();
  const budget = await tx.engagementBudget.findUniqueOrThrow({ where: { id: budgetId } });
  if (budget.status === BUDGET_APPROVED) return { approvedAt: budget.approvedAt! };
  if (budget.status !== BUDGET_DRAFT) throw refusal('protected-state.denied', 'Only a draft budget can be approved.');
  if (budget.createdByUserId === actor.userId) throw refusal('protected-state.denied', 'Budget preparers cannot approve their own version.');
  await tx.engagementBudget.updateMany({
    where: { firmId: actor.firmId, engagementId: budget.engagementId, status: BUDGET_APPROVED, id: { not: budget.id } },
    data: { status: BUDGET_SUPERSEDED },
  });
  const approvedAt = new Date();
  await tx.engagementBudget.update({ where: { id: budgetId }, data: { status: BUDGET_APPROVED, approvedByUserId: actor.userId, approvedAt } });
  if (!(await holdsBudgetAuthority(tx, actor, engagement))) throw accessDenied();
  return { approvedAt };
}

const codeOnly = (error: unknown) => {
  if (error instanceof BillingRefusal) return new UiError(error.code === 'scope.denied' ? 403 : 400, error.code);
  return error;
};
const field = (body: Record<string, unknown>, name: string): unknown => {
  const key = Object.keys(body).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : body[key];
};
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const optionalText = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : typeof value === 'string' ? value : undefined;

/** Source BudgetLineRequest binding: a JSON value of the wrong type fails the request. */
export function bindBudgetLines(value: unknown): BudgetLineRequest[] | null {
  if (!Array.isArray(value)) return null;
  const lines: BudgetLineRequest[] = [];
  for (const raw of value) {
    const line = record(raw);
    if (!line) return null;
    const role = optionalText(field(line, 'role'));
    const activity = optionalText(field(line, 'activity'));
    const phase = optionalText(field(line, 'phase'));
    const riskArea = optionalText(field(line, 'riskArea'));
    const minutes = field(line, 'forecastMinutes');
    if (role === undefined || activity === undefined || phase === undefined || riskArea === undefined) return null;
    if (minutes !== undefined && (typeof minutes !== 'number' || !Number.isInteger(minutes) || Math.abs(minutes) > 2_147_483_647)) return null;
    lines.push({ role: role ?? '', activity: activity ?? '', forecastMinutes: (minutes as number | undefined) ?? 0, phase, riskArea });
  }
  return lines;
}

const VERSION = /^\d+$/;
const MAX_LONG = 9_223_372_036_854_775_807n;
/** Source long.TryParse(…, NumberStyles.None): digits only, within a signed 64-bit integer. */
export const parseVersion = (value: unknown): bigint | null =>
  typeof value === 'string' && VERSION.test(value) && BigInt(value) <= MAX_LONG ? BigInt(value) : null;

/** Source POST /api/ui/engagements/{id}/budgets: answers { id }, or { code } with 403 for scope.denied and 400 otherwise. */
export async function saveEngagementBudget(actor: StaffSessionActor, engagementId: string, body: unknown): Promise<{ id: string }> {
  const input = record(body);
  if (!input) throw new UiError(400, 'request.invalid');
  const currency = field(input, 'currency');
  const lines = bindBudgetLines(field(input, 'lines'));
  const version = parseVersion(field(input, 'expectedVersion'));
  if (lines === null || lines.length < 1 || lines.length > 200 || typeof currency !== 'string' || currency.trim() === '' || version === null)
    throw new UiError(400, 'request.invalid');
  try {
    if (validateBudget(currency, lines) !== null) throw refusal('time.invalid', 'The budget is invalid.');
    const saved = await db.$transaction(tx => reviseBudgetIn(tx, actor, engagementId, currency, lines, version));
    return { id: saved.id };
  } catch (error) {
    throw codeOnly(error);
  }
}

/** Source POST /api/ui/engagements/{id}/budgets/{budgetId}/approve (EngagementPlanningQuery.ApproveBudgetAsync): 204 when approved. */
export async function approveEngagementBudget(actor: StaffSessionActor, engagementId: string, budgetId: string): Promise<void> {
  try {
    const owned = await db.engagementBudget.count({ where: { firmId: actor.firmId, engagementId, id: budgetId } });
    if (owned !== 1) throw refusal('scope.denied', 'Budget unavailable.');
    await db.$transaction(tx => approveBudgetIn(tx, actor, budgetId));
  } catch (error) {
    throw codeOnly(error);
  }
}

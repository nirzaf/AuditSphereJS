import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
import { fitsScale, minorText, roundTo, type ExactDecimal } from '../../platform/decimal-input.js';

/**
 * Charge-out rate governance (source RateCardWorkspaceQuery, PracticeTimeService rate cards and
 * SteChargeOutRateBaseline, STE 4.5.1 / STE-GAP-009; docs/parity D-P11): GET and POST /api/ui/practice/rate-cards,
 * POST .../{id}/approve and POST .../ste-baseline.
 *
 * One person records a versioned rate for a role, activity and currency as a draft; a different firm-wide approver
 * approves it, which supersedes the slot's earlier approved rate. Quotations price their lines from approved versions
 * only. The source grants this to Managers, Partners and Administrators in firm scope; here it needs a current
 * firm-wide COMMERCIAL_MANAGE grant, whose role ceiling is the Partner (APPROVER) role (D-P10, D-P11).
 *
 * Refusals use the source's { code, message } shape: 403 for scope.denied, 409 for revision.stale, otherwise 400.
 */
export type RateCardVersionView = {
  id: string; version: number; ratePerHour: string; status: string; preparedByUserId: string;
  approvedByUserId: string | null; approvedAt: string | null; createdAt: string; canApprove: boolean;
};
export type RateCardSlot = { role: string; activity: string; currency: string; approved: RateCardVersionView | null; draft: RateCardVersionView | null };
export type SteBaselineLine = { role: string; ratePerHour: string; state: 'APPROVED' | 'DRAFT' | 'MISSING'; cardId: string | null; approvedByUserId: string | null };
export type RateCardWorkspaceView = { canRevise: boolean; slots: RateCardSlot[]; steBaseline: SteBaselineLine[] };

export const RATE_DRAFT = 'DRAFT';
export const RATE_APPROVED = 'APPROVED';
export const RATE_SUPERSEDED = 'SUPERSEDED';

/** Source SteChargeOutRateBaseline: the STE v2.1 default QAR schedule, initialised as ordinary drafts. */
export const STE_RATE_POLICY_VERSION = 'STE-QAR-CHARGEOUT-2026.1';
export const STE_RATE_ACTIVITY = 'General';
export const STE_RATE_CURRENCY = 'QAR';
export const STE_RATES: readonly { role: string; ratePerHour: string }[] = Object.freeze([
  { role: 'Engagement Partner', ratePerHour: '1000' },
  { role: 'Audit Manager', ratePerHour: '750' },
  { role: 'Audit Supervisor', ratePerHour: '500' },
  { role: 'Audit Associate', ratePerHour: '200' },
]);
const STE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  supervisor: 'Audit Supervisor', senior: 'Audit Supervisor', associate: 'Audit Associate', junior: 'Audit Associate',
});
/** Source CanonicalRole: the baseline role for a name, or null when the name is not part of the STE schedule. */
export function steCanonicalRole(role: string): string | null {
  const name = role.trim();
  if (STE_RATES.some(rate => rate.role === name)) return name;
  return STE_ALIASES[name.toLowerCase()] ?? null;
}

const DENIED = 'Access denied.';
const INVALID = 'time.invalid';
/** numeric(19, 6): thirteen integer digits. */
const MAX_RATE_MINOR = 10n ** 19n - 1n;

const fail = (code: string, message: string) =>
  new UiError(code === 'scope.denied' ? 403 : code === 'revision.stale' ? 409 : 400, code, message);
const field = (body: Record<string, unknown>, name: string): unknown => {
  const key = Object.keys(body).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : body[key];
};
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Source TryDecimal: an optional sign, digits and an optional point; no exponent, separator or space. */
function signedDecimal(value: string): { negative: boolean; value: ExactDecimal } | null {
  const match = /^([+-]?)(\d+\.?\d*|\.\d+)$/.exec(value);
  if (!match) return null;
  const [whole, fraction = ''] = match[2].split('.');
  // .NET decimal holds at most 28 to 29 significant digits; a larger value fails to parse there.
  if (whole.replace(/^0+/, '').length > 28) return null;
  const parsed = { digits: BigInt((whole || '0') + fraction), scale: fraction.length };
  return { negative: match[1] === '-' && parsed.digits !== 0n, value: parsed };
}

async function authorized(actor: StaffSessionActor, client: Prisma.TransactionClient | typeof db = db) {
  return firmCommercialAuthority(actor, new Date(), client);
}
/** Source LockFirmAsync: serializes rate governance writes per firm. */
async function lockFirm(tx: Prisma.TransactionClient, firmId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
  return rows.length === 1;
}

type VersionRow = {
  id: string; version: bigint; role: string; activity: string; currency: string; ratePerHour: Prisma.Decimal;
  status: string; createdByUserId: string; approvedByUserId: string | null; approvedAt: Date | null; createdAt: Date;
};
const SELECT = {
  id: true, version: true, role: true, activity: true, currency: true, ratePerHour: true, status: true,
  createdByUserId: true, approvedByUserId: true, approvedAt: true, createdAt: true,
} as const;

const versionView = (row: VersionRow, actor: StaffSessionActor): RateCardVersionView => ({
  id: row.id, version: Number(row.version), ratePerHour: row.ratePerHour.toFixed(6), status: row.status,
  preparedByUserId: row.createdByUserId, approvedByUserId: row.approvedByUserId,
  approvedAt: row.approvedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(),
  canApprove: row.status === RATE_DRAFT && row.createdByUserId !== actor.userId,
});

/** Source SteChargeOutRateBaseline.StatusAsync: APPROVED, DRAFT or MISSING per STE role; approved cards win. */
async function steBaselineStatus(tx: Prisma.TransactionClient, firmId: string): Promise<SteBaselineLine[]> {
  const exactRates = STE_RATES.map(line => Prisma.sql`(${line.role}::text, ${line.ratePerHour}::numeric)`);
  const selected = await tx.$queryRaw<Array<Pick<VersionRow, 'id' | 'role' | 'status' | 'approvedByUserId'>>>`
    SELECT DISTINCT ON (v.role) v.id, v.role, v.status, v."approvedByUserId"
    FROM "RateCardVersion" v
    JOIN (VALUES ${Prisma.join(exactRates)}) AS expected(role, rate)
      ON expected.role = v.role AND expected.rate = v."ratePerHour"
    WHERE v."firmId" = ${firmId}::uuid AND v.activity = ${STE_RATE_ACTIVITY} AND v.currency = ${STE_RATE_CURRENCY}
      AND v.status IN ('APPROVED', 'DRAFT')
    ORDER BY v.role, CASE WHEN v.status = 'APPROVED' THEN 0 ELSE 1 END, v.version DESC`;
  const byRole = new Map(selected.map(card => [card.role, card]));
  return STE_RATES.map(({ role, ratePerHour }) => {
    const card = byRole.get(role);
    return card
      ? { role, ratePerHour, state: card.status === RATE_APPROVED ? 'APPROVED' : 'DRAFT', cardId: card.id, approvedByUserId: card.approvedByUserId }
      : { role, ratePerHour, state: 'MISSING', cardId: null, approvedByUserId: null };
  });
}

/** Source RateCardWorkspaceQuery.GetAsync: the current approved and draft version of each slot, and the STE baseline. */
export async function rateCardWorkspace(actor: StaffSessionActor): Promise<RateCardWorkspaceView> {
  if (!(await authorized(actor))) throw fail('scope.denied', DENIED);
  return db.$transaction(async tx => {
    type SlotRow = VersionRow | (Pick<VersionRow, 'role' | 'activity' | 'currency'> & { id: null });
    // Select version heads inside PostgreSQL; the left join retains slots that contain only superseded versions.
    const selected = await tx.$queryRaw<SlotRow[]>`
      WITH heads AS (
        SELECT role, activity, currency,
          MAX(version) FILTER (WHERE status = 'APPROVED') AS approved,
          MAX(version) FILTER (WHERE status = 'DRAFT') AS draft
        FROM "RateCardVersion" WHERE "firmId" = ${actor.firmId}::uuid
        GROUP BY role, activity, currency
      )
      SELECT h.role, h.activity, h.currency, v.id, v.version, v.status,
        v."ratePerHour", v."createdByUserId", v."createdAt", v."approvedByUserId", v."approvedAt"
      FROM heads h LEFT JOIN "RateCardVersion" v ON v."firmId" = ${actor.firmId}::uuid AND v.role = h.role
        AND v.activity = h.activity AND v.currency = h.currency AND v.version IN (h.approved, h.draft)
      ORDER BY h.role, h.activity, h.currency, v.version DESC`;
    const slots = new Map<string, RateCardSlot>();
    for (const row of selected) {
      const { role, activity, currency } = row;
      const key = JSON.stringify([role, activity, currency]);
      const slot = slots.get(key) ?? { role, activity, currency, approved: null, draft: null };
      if (row.id !== null) {
        const version = versionView(row, actor);
        if (version.status === RATE_APPROVED) slot.approved = version;
        else if (version.status === RATE_DRAFT) slot.draft = version;
      }
      slots.set(key, slot);
    }
    return { canRevise: true, slots: [...slots.values()], steBaseline: await steBaselineStatus(tx, actor.firmId) };
  }, { isolationLevel: 'RepeatableRead' });
}

type RateDraft = { role: string; activity: string; currency: string; rateMinor: bigint; expectedVersion: bigint | null };

/** Source ValidateRateCard. */
function validateDraft(role: unknown, activity: unknown, currency: unknown, rate: { negative: boolean; value: ExactDecimal }): string | null {
  if (typeof role !== 'string' || role.trim() === '') return 'Rate role is required.';
  if (typeof activity !== 'string' || activity.trim() === '') return 'Rate activity is required.';
  // The source accepted any Unicode letter here and then failed at the database; only A to Z is stored.
  if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency.trim())) return 'Currency must be a three-letter code.';
  if (rate.negative || !fitsScale(rate.value, 6)) return 'Hourly rate must be non-negative and have at most 6 decimals.';
  // numeric(19, 6) holds thirteen integer digits; the source let a larger rate fail at the database.
  if (roundTo(rate.value, 6) > MAX_RATE_MINOR) return 'Hourly rate is too large.';
  return null;
}

async function withRateCardWrite<T>(actor: StaffSessionActor, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  if (!(await authorized(actor))) throw fail('scope.denied', DENIED);
  return db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw fail('gate.blocked', 'Firm safety state is unavailable.');
    if (!(await authorized(actor, tx))) throw fail('scope.denied', DENIED);
    return write(tx);
  }, { isolationLevel: 'ReadCommitted' });
}

/** Source ReviseRateCardAsync: a new draft version of the slot. The caller holds the firm lock. */
async function insertRateDraft(tx: Prisma.TransactionClient, actor: StaffSessionActor, draft: RateDraft): Promise<string> {
  const previous = await tx.rateCardVersion.findFirst({
    where: { firmId: actor.firmId, role: draft.role, activity: draft.activity, currency: draft.currency },
    orderBy: { version: 'desc' }, select: { version: true },
  });
  if (draft.expectedVersion !== null && draft.expectedVersion !== (previous?.version ?? 0n))
    throw fail('revision.stale', 'The rate card changed; reload the current version.');
  const id = randomUUID();
  await tx.rateCardVersion.create({
    data: {
      id, firmId: actor.firmId, version: (previous?.version ?? 0n) + 1n, role: draft.role, activity: draft.activity,
      currency: draft.currency, ratePerHour: minorText(draft.rateMinor, 6), status: RATE_DRAFT,
      createdByUserId: actor.userId, createdAt: new Date(),
    },
  });
  return id;
}

/** Source POST /practice/rate-cards. */
export async function saveRateCard(actor: StaffSessionActor, body: unknown): Promise<{ value: string }> {
  const input = record(body);
  if (!input) throw fail('request.invalid', 'Enter the hourly rate as a number.');
  const role = field(input, 'role');
  const activity = field(input, 'activity');
  const currency = field(input, 'currency');
  const ratePerHour = field(input, 'ratePerHour');
  const expected = field(input, 'expectedVersion');
  // A field of the wrong JSON type fails the source's request binding.
  for (const value of [role, activity, currency])
    if (value !== undefined && value !== null && typeof value !== 'string') throw fail('request.invalid', 'The request is invalid.');
  if (expected !== undefined && expected !== null && (typeof expected !== 'number' || !Number.isSafeInteger(expected)))
    throw fail('request.invalid', 'The request is invalid.');
  const rate = typeof ratePerHour === 'string' ? signedDecimal(ratePerHour) : null;
  if (!rate) throw fail('request.invalid', 'Enter the hourly rate as a number.');
  const problem = validateDraft(role, activity, currency, rate);
  if (problem) throw fail(INVALID, problem);
  const id = await withRateCardWrite(actor, tx => insertRateDraft(tx, actor, {
    role: (role as string).trim(), activity: (activity as string).trim(), currency: (currency as string).trim().toUpperCase(),
    rateMinor: roundTo(rate.value, 6), expectedVersion: expected === undefined || expected === null ? null : BigInt(expected),
  }));
  return { value: id };
}

/** Source ApproveRateCardAsync: a different firm-wide approver approves a draft, superseding the slot's approved rate. */
export async function approveRateCard(actor: StaffSessionActor, id: string): Promise<{ value: true }> {
  const snapshot = await db.rateCardVersion.findFirst({ where: { id, firmId: actor.firmId }, select: { id: true } });
  if (!snapshot) throw fail('scope.denied', DENIED);
  if (!(await authorized(actor))) throw fail('scope.denied', DENIED);
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw fail('gate.blocked', 'Firm safety state is unavailable.');
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "RateCardVersion" WHERE id = ${id}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (rows.length !== 1) throw fail('scope.denied', DENIED);
    if (!(await authorized(actor, tx))) throw fail('scope.denied', DENIED);
    const card = await tx.rateCardVersion.findUniqueOrThrow({ where: { id }, select: SELECT });
    if (card.status === RATE_APPROVED) return;
    if (card.status !== RATE_DRAFT) throw fail('protected-state.denied', 'Only a draft rate card can be approved.');
    if (card.createdByUserId === actor.userId) throw fail('protected-state.denied', 'Rate card preparers cannot approve their own version.');
    await tx.rateCardVersion.updateMany({
      where: { firmId: actor.firmId, role: card.role, activity: card.activity, currency: card.currency, status: RATE_APPROVED, id: { not: card.id } },
      data: { status: RATE_SUPERSEDED },
    });
    await tx.rateCardVersion.update({ where: { id }, data: { status: RATE_APPROVED, approvedByUserId: actor.userId, approvedAt: new Date() } });
  });
  return { value: true };
}

/**
 * Source SteChargeOutRateBaseline.InitializeDraftsAsync: a draft for every STE rate that has neither an approved
 * card nor a draft at that rate. Initialisation never approves; each draft needs a separate approver.
 */
export async function initializeSteRateBaseline(actor: StaffSessionActor): Promise<{ value: string[] }> {
  return withRateCardWrite(actor, async tx => {
    // One firm lock covers both the settled-card check and all inserts. A retry sees the
    // first transaction's drafts, and setup never leaves a partially initialized baseline.
    const created: string[] = [];
    for (const { role, ratePerHour } of STE_RATES) {
      const settled = await tx.rateCardVersion.findFirst({
        where: { firmId: actor.firmId, role, activity: STE_RATE_ACTIVITY, currency: STE_RATE_CURRENCY, ratePerHour, status: { in: [RATE_APPROVED, RATE_DRAFT] } },
        select: { id: true },
      });
      if (settled) continue;
      created.push(await insertRateDraft(tx, actor, {
        role, activity: STE_RATE_ACTIVITY, currency: STE_RATE_CURRENCY, rateMinor: BigInt(ratePerHour) * 1_000_000n, expectedVersion: null,
      }));
    }
    return { value: created };
  });
}

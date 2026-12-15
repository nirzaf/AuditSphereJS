import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { roundHalfEvenDiv } from '../../platform/decimal6.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';

/**
 * Firm pricing basis and limits (source FirmPricingPolicyService, STE 4.1.2 / AS-PAR-009; docs/parity D-P10):
 * GET and POST /api/ui/commercial-settings/pricing-policy, POST .../{id}/submit and .../{id}/approve.
 *
 * A rule administrator authors a versioned policy per currency and a distinct rule administrator approves it.
 * The latest approved version for a currency bounds new quotations and sets their validity window; earlier
 * quotations and documents are never rewritten. Authority follows D-P10: reading and administering both need a
 * current firm-wide COMMERCIAL_MANAGE grant, whose role ceiling is the Partner (APPROVER) role.
 *
 * The source's UI endpoints answer refusals as { code } only: 403 for scope.denied, otherwise 400.
 */
export type PricingPolicyItem = {
  id: string; version: string; currency: string; minimumFee: string | null; maximumFee: string | null;
  maxDiscountPercent: string | null; validityDays: string; status: string; current: boolean; canSubmit: boolean;
  canApprove: boolean; createdAt: string; approvedAt: string | null;
};
type PolicyRow = {
  id: string; version: bigint; currency: string; minimumFee: Prisma.Decimal | null; maximumFee: Prisma.Decimal | null;
  maxDiscountPercent: Prisma.Decimal | null; validityDays: number; status: string; createdByUserId: string;
  createdAt: Date; approvedAt: Date | null;
};

const DRAFT = 'DRAFT';
const PENDING = 'PENDING_APPROVAL';
const APPROVED = 'APPROVED';
const INVALID = 'pricing-policy.invalid';
/** numeric(18, 2): sixteen integer digits. */
const MAX_FEE_MINOR = 10n ** 18n - 1n;

const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
const requestInvalid = () => new UiError(400, 'request.invalid');
const field = (body: Record<string, unknown>, name: string): unknown => {
  const key = Object.keys(body).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : body[key];
};
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** An exact decimal as parsed text: digits and an optional point, no sign, exponent, separator or space (source DecimalInput). */
type ExactDecimal = { digits: bigint; scale: number };
function decimalInput(value: unknown): ExactDecimal | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 60 || !/^(\d+\.?\d*|\.\d+)$/.test(value)) return undefined;
  const [whole, fraction = ''] = value.split('.');
  // .NET decimal holds at most 28 to 29 significant digits; anything larger fails to parse there.
  if (whole.replace(/^0+/, '').length > 28) return undefined;
  return { digits: BigInt((whole || '0') + fraction), scale: fraction.length };
}
/** Round half-to-even to `scale` decimals, as the source's MoneyPolicy.Normalize does, returning minor units. */
function roundTo(value: ExactDecimal, scale: number): bigint {
  if (value.scale <= scale) return value.digits * 10n ** BigInt(scale - value.scale);
  return roundHalfEvenDiv(value.digits, 10n ** BigInt(value.scale - scale));
}
const minorText = (minor: bigint, scale: number) => {
  const text = minor.toString().padStart(scale + 1, '0');
  return text.slice(0, text.length - scale) + '.' + text.slice(text.length - scale);
};
/** Stored decimal as minor units at the column's scale. */
const storedMinor = (value: Prisma.Decimal | null, scale: number): bigint | null =>
  value === null ? null : BigInt(value.toFixed(scale).replace('.', ''));
/** The source's "0.######" rendering: exact text without trailing zeros. */
function exact(value: Prisma.Decimal | null): string | null {
  if (value === null) return null;
  const text = value.toFixed();
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/** Source NormalizeCurrency: three ASCII letters after trimming, upper-cased. */
export function normalizePolicyCurrency(currency: string | null | undefined): string | null {
  const code = (currency ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

async function authorized(actor: StaffSessionActor, client: Prisma.TransactionClient | typeof db = db) {
  return firmCommercialAuthority(actor, new Date(), client);
}
/** Source LockFirmAsync: serializes pricing policy writes per firm. */
async function lockFirm(tx: Prisma.TransactionClient, firmId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
  return rows.length === 1;
}
const SELECT = {
  id: true, version: true, currency: true, minimumFee: true, maximumFee: true, maxDiscountPercent: true,
  validityDays: true, status: true, createdByUserId: true, createdAt: true, approvedAt: true,
} as const;

/** Source ActiveAsync: the latest approved policy for a currency, or null when none governs it yet. */
export async function activePricingPolicy(client: Prisma.TransactionClient | typeof db, firmId: string, currency: string) {
  return client.firmPricingPolicy.findFirst({
    where: { firmId, currency, status: APPROVED }, orderBy: { version: 'desc' }, select: SELECT,
  });
}

/** Source WorkspaceAsync: policy versions with exact decimal text and server-computed actions. */
export async function pricingPolicyWorkspace(actor: StaffSessionActor): Promise<PricingPolicyItem[]> {
  if (!(await authorized(actor))) throw refuse('scope.denied');
  const rows: PolicyRow[] = await db.firmPricingPolicy.findMany({
    where: { firmId: actor.firmId }, orderBy: [{ currency: 'asc' }, { version: 'desc' }], take: 100, select: SELECT,
  });
  // D-P10: the rule administrator is the same firm-wide commercial authority that reads the list, so the
  // source's administrator flag holds for every reader here.
  return rows.map(p => ({
    id: p.id, version: p.version.toString(), currency: p.currency, minimumFee: exact(p.minimumFee),
    maximumFee: exact(p.maximumFee), maxDiscountPercent: exact(p.maxDiscountPercent),
    validityDays: String(p.validityDays), status: p.status,
    current: p.status === APPROVED && !rows.some(o => o.currency === p.currency && o.status === APPROVED && o.version > p.version),
    canSubmit: p.status === DRAFT,
    canApprove: p.status === PENDING && p.createdByUserId !== actor.userId,
    createdAt: p.createdAt.toISOString(), approvedAt: p.approvedAt?.toISOString() ?? null,
  }));
}

/** Source POST /commercial-settings/pricing-policy with SaveAsync: a new draft version, or the unchanged draft. */
export async function savePricingPolicy(actor: StaffSessionActor, body: unknown): Promise<{ id: string }> {
  const input = record(body);
  if (!input) throw requestInvalid();
  const currency = field(input, 'currency');
  const validity = field(input, 'validityDays');
  const reviewed = field(input, 'reviewed');
  const expected = field(input, 'expectedRevision');
  if (reviewed !== true || typeof currency !== 'string' || currency.length !== 3 ||
    typeof validity !== 'string' || !/^\d+$/.test(validity) || BigInt(validity) > 2147483647n) throw requestInvalid();
  if (expected !== undefined && expected !== null && (typeof expected !== 'number' || !Number.isSafeInteger(expected))) throw requestInvalid();
  const minimum = decimalInput(field(input, 'minimumFee'));
  const maximum = decimalInput(field(input, 'maximumFee'));
  const discount = decimalInput(field(input, 'maxDiscount'));
  if (minimum === undefined || maximum === undefined || discount === undefined) throw requestInvalid();
  const validityDays = Number(validity);

  if (!(await authorized(actor))) throw refuse('scope.denied');
  const code = normalizePolicyCurrency(currency);
  if (code === null) throw refuse(INVALID);
  const minimumMinor = minimum === null ? null : roundTo(minimum, 2);
  const maximumMinor = maximum === null ? null : roundTo(maximum, 2);
  // Compared before rounding, as the source compares the requested values.
  if (minimum !== null && maximum !== null && minimum.digits * 10n ** BigInt(maximum.scale) > maximum.digits * 10n ** BigInt(minimum.scale)) throw refuse(INVALID);
  if (discount !== null) {
    const fourPlaces = roundTo(discount, 4);
    const back = fourPlaces * 10n ** BigInt(Math.max(discount.scale, 4) - 4);
    const scaled = discount.digits * 10n ** BigInt(Math.max(discount.scale, 4) - discount.scale);
    if (back !== scaled || fourPlaces >= 100n * 10_000n) throw refuse(INVALID);
  }
  if (validityDays < 1 || validityDays > 365) throw refuse(INVALID);
  // numeric(18, 2) holds sixteen integer digits; the source let a larger limit fail at the database.
  if ((minimumMinor ?? 0n) > MAX_FEE_MINOR || (maximumMinor ?? 0n) > MAX_FEE_MINOR) throw refuse(INVALID);
  const discountMinor = discount === null ? null : roundTo(discount, 4);

  try {
    return await db.$transaction(async tx => {
      if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
      if (!(await authorized(actor, tx))) throw refuse('scope.denied');
      const latest = await tx.firmPricingPolicy.findFirst({
        where: { firmId: actor.firmId, currency: code }, orderBy: { version: 'desc' }, select: SELECT,
      });
      if (expected !== undefined && expected !== null && BigInt(expected) !== (latest?.version ?? 0n)) throw refuse('revision.stale');
      if (latest && latest.status === DRAFT && storedMinor(latest.minimumFee, 2) === minimumMinor &&
        storedMinor(latest.maximumFee, 2) === maximumMinor && storedMinor(latest.maxDiscountPercent, 4) === discountMinor &&
        latest.validityDays === validityDays) return { id: latest.id }; // an unchanged draft is idempotent
      const id = randomUUID();
      await tx.firmPricingPolicy.create({
        data: {
          id, firmId: actor.firmId, currency: code, version: (latest?.version ?? 0n) + 1n,
          minimumFee: minimumMinor === null ? null : minorText(minimumMinor, 2),
          maximumFee: maximumMinor === null ? null : minorText(maximumMinor, 2),
          maxDiscountPercent: discountMinor === null ? null : minorText(discountMinor, 4),
          validityDays, status: DRAFT, createdByUserId: actor.userId, createdAt: new Date(),
        },
      });
      return { id };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw refuse('pricing-policy.conflict');
    throw error;
  }
}

/** Source SubmitAsync: a draft moves to pending approval; a submitted or approved policy is already there. */
export async function submitPricingPolicy(actor: StaffSessionActor, policyId: string): Promise<void> {
  if (!(await authorized(actor))) throw refuse('scope.denied');
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    const policy = await tx.firmPricingPolicy.findFirst({ where: { id: policyId, firmId: actor.firmId }, select: { status: true } });
    if (!policy) throw refuse('scope.denied');
    if (policy.status === PENDING || policy.status === APPROVED) return;
    await tx.firmPricingPolicy.update({ where: { id: policyId }, data: { status: PENDING } });
  });
}

/** Source POST .../approve with ApproveAsync: a distinct rule administrator approves a submitted policy. */
export async function approvePricingPolicy(actor: StaffSessionActor, policyId: string, body: unknown): Promise<void> {
  const input = record(body);
  if (!input) throw requestInvalid();
  const reason = field(input, 'reason');
  if (field(input, 'reviewed') !== true || typeof reason !== 'string' || reason.trim() === '' || reason.length > 1000) throw requestInvalid();
  const trimmed = reason.trim();
  if (trimmed.length < 5 || trimmed.length > 1000) throw refuse(INVALID);
  if (!(await authorized(actor))) throw refuse('scope.denied');
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    const policy = await tx.firmPricingPolicy.findFirst({
      where: { id: policyId, firmId: actor.firmId }, select: { status: true, createdByUserId: true },
    });
    if (!policy) throw refuse('scope.denied');
    if (policy.status === APPROVED) return;
    if (policy.status !== PENDING) throw refuse('protected-state.denied');
    // The author of a pricing policy cannot approve it; a distinct second rule administrator decides.
    if (policy.createdByUserId === actor.userId) throw refuse('protected-state.denied');
    await tx.firmPricingPolicy.update({
      where: { id: policyId },
      data: { status: APPROVED, approvedByUserId: actor.userId, approvedAt: new Date(), approvalReason: trimmed },
    });
  });
}

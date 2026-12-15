import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { isRenderablePng, readPngSize } from '../../platform/png.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
import { decimalInput, fitsScale, minorText, roundTo } from '../../platform/decimal-input.js';

/**
 * Commercial settings (source CommercialSettingsQuery, CommercialDocumentService.SaveProfileAsync and
 * QuotationService.SaveRuleAsync/DeactivateRuleAsync; docs/parity C05, D-P10):
 * GET /api/ui/commercial-settings, POST .../profile, POST .../rules and POST .../rules/{id}/deactivate.
 *
 * The firm profile is an append-only series of versions that brand new commercial documents; approval
 * rules form the firm's quotation approval matrix. Reading and editing both need a current firm-wide
 * COMMERCIAL_MANAGE grant (D-P10), so `canEdit` holds for every reader here.
 */
export const DEFAULT_DISCOUNT_THRESHOLD_PERCENT = '10';
export const DEFAULT_APPROVAL_ROLE = 'Partner';
export const APPROVER_ROLES = ['Partner', 'Manager', 'Administrator'] as const;
const DISCOUNT = 'DISCOUNT_OVER_PERCENT';
const TERMS = 'NON_STANDARD_TERMS';
const MAX_LOGO_BASE64 = 174_764;
const MAX_LOGO_BYTES = 131_072;

type Client = Prisma.TransactionClient | typeof db;
type RuleRow = { id: string; version: bigint; kind: string; thresholdPercent: Prisma.Decimal | null; requiredRole: string };

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const requestInvalid = () => new UiError(400, 'request.invalid');
/** Rules refusals carry the code alone: 403 for scope.denied, otherwise 400. */
const ruleRefusal = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
/** Profile refusals use the source's Failure: code and message with StatusFor. */
const profileRefusal = (code: string, message: string) =>
  new UiError(code === 'scope.denied' ? 403 : code === 'revision.stale' ? 409 : 400, code, message);
const field = (body: Record<string, unknown>, name: string): unknown => {
  const key = Object.keys(body).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : body[key];
};
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
/** A JSON string field that may be absent or null (bound as null by the source). */
const text = (body: Record<string, unknown>, name: string): string | null | undefined => {
  const value = field(body, name);
  return value === undefined || value === null ? null : typeof value === 'string' ? value : undefined;
};
/** .NET string.Trim(): Unicode white space at both ends. */
const WS = '\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const EDGES = new RegExp(`^[${WS}]+|[${WS}]+$`, 'g');
const trim = (value: string | null) => (value ?? '').replace(EDGES, '');

async function authorized(actor: StaffSessionActor, client: Client = db) {
  return firmCommercialAuthority(actor, new Date(), client);
}
async function lockFirm(tx: Prisma.TransactionClient, firmId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
  return rows.length === 1;
}

/** Threshold text as the source renders a numeric(9, 4) value read back from the database. */
const threshold = (value: Prisma.Decimal | null) => (value === null ? null : value.toFixed(4));
/** Source QuotationService.RulesRevision: a digest of the active rules, ordered by id. */
export function approvalRulesRevision(rules: readonly RuleRow[]): string {
  return sha256([...rules].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(r => `${r.id}:${r.version}:${r.kind}:${r.requiredRole}:${threshold(r.thresholdPercent) ?? ''}`).join('|'));
}
const RULE_SELECT = { id: true, version: true, kind: true, thresholdPercent: true, requiredRole: true } as const;
/** Source ListRulesAsync: the firm's active approval rules by kind and threshold. */
export async function activeApprovalRules(client: Client, firmId: string): Promise<RuleRow[]> {
  return client.commercialApprovalRule.findMany({
    where: { firmId, active: true }, select: RULE_SELECT,
    orderBy: [{ kind: 'asc' }, { thresholdPercent: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
  });
}
/** The firm's latest commercial profile version, or null before one is saved. */
export async function latestCommercialProfile(client: Client, firmId: string) {
  return client.firmCommercialProfile.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });
}

/** Source GET /commercial-settings: profile, approval rules and the proof the rules form must echo. */
export async function commercialSettingsWorkspace(actor: StaffSessionActor) {
  if (!(await authorized(actor))) throw ruleRefusal('scope.denied');
  const [profile, rules] = await db.$transaction(async tx => [
    await latestCommercialProfile(tx, actor.firmId), await activeApprovalRules(tx, actor.firmId),
  ] as const, { isolationLevel: 'RepeatableRead' });
  if (rules.length > 100) throw new UiError(403, 'gate.blocked');
  if (!(await authorized(actor))) throw ruleRefusal('scope.denied');
  return {
    canEdit: true,
    profile: profile === null ? null : {
      version: profile.version.toString(), legalName: profile.legalName, address: profile.address, email: profile.contactEmail,
      phone: profile.contactPhone, accent: profile.accentColorHex, closing: profile.closingText,
      history: profile.firmHistoryAndRegistrations, credentials: profile.industryCredentials, methodology: profile.auditMethodology,
      hasLogo: profile.logoPngBytes !== null && profile.logoSha256Hex !== null, logoSha256Hex: profile.logoSha256Hex,
    },
    rulesRevision: approvalRulesRevision(rules),
    defaultDiscountThreshold: DEFAULT_DISCOUNT_THRESHOLD_PERCENT,
    defaultRole: DEFAULT_APPROVAL_ROLE,
    approverRoles: [...APPROVER_ROLES],
    rules: rules.map(r => ({ id: r.id, version: r.version.toString(), kind: r.kind, threshold: threshold(r.thresholdPercent), role: r.requiredRole })),
  };
}

/** Source POST /commercial-settings/profile with SaveProfileAsync: a new profile version, or the unchanged one. */
export async function saveCommercialProfile(actor: StaffSessionActor, body: unknown): Promise<{ id: string }> {
  const input = record(body);
  if (!input) throw requestInvalid();
  const names = ['legalName', 'address', 'email', 'phone', 'accent', 'closing', 'history', 'credentials', 'methodology', 'logoPngBase64'] as const;
  const values = Object.fromEntries(names.map(n => [n, text(input, n)])) as Record<(typeof names)[number], string | null | undefined>;
  const version = field(input, 'version');
  const removeRaw = field(input, 'removeLogo');
  if (field(input, 'reviewed') !== true || typeof version !== 'string' || !/^\d+$/.test(version) || BigInt(version) > 9223372036854775807n ||
    Object.values(values).some(v => v === undefined) || !(removeRaw === undefined || removeRaw === null || typeof removeRaw === 'boolean')) throw requestInvalid();
  const removeLogo = removeRaw === true;
  const expectedVersion = BigInt(version);
  const v = values as Record<(typeof names)[number], string | null>;

  if (!(await authorized(actor))) throw profileRefusal('scope.denied', 'Access denied.');
  const name = trim(v.legalName);
  const color = trim(v.accent);
  if (name.length < 2 || name.length > 200) throw profileRefusal('commercial.invalid', "Enter the firm's legal name (2 to 200 characters).");
  if (!/^#[0-9A-Fa-f]{6}$/.test(color)) throw profileRefusal('commercial.invalid', 'The accent colour must be a #RRGGBB value.');
  if ((v.address ?? '').length > 500 || (v.closing ?? '').length > 4000 || (v.email ?? '').length > 200 || (v.phone ?? '').length > 60)
    throw profileRefusal('commercial.invalid', 'A profile field is too long.');
  if ([v.history, v.credentials, v.methodology].some(x => (x ?? '').length > 16000))
    throw profileRefusal('commercial.invalid', 'Tender profile chapters must each be at most 16,000 characters.');
  if (v.logoPngBase64 !== null && removeLogo)
    throw profileRefusal('commercial.logo-invalid', 'Choose either a replacement PNG or Remove logo, not both.');

  let replacement: Buffer | null = null;
  let replacementHash: string | null = null;
  if (v.logoPngBase64 !== null) {
    const invalidLogo = 'Upload a PNG logo of at most 128 KiB.';
    const encoded = v.logoPngBase64;
    if (encoded.length < 1 || encoded.length > MAX_LOGO_BASE64 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw profileRefusal('commercial.logo-invalid', invalidLogo);
    replacement = Buffer.from(encoded, 'base64');
    if (replacement.length < 1 || replacement.length > MAX_LOGO_BYTES || replacement.toString('base64') !== encoded)
      throw profileRefusal('commercial.logo-invalid', invalidLogo);
    const size = readPngSize(replacement);
    if (!size || size.width < 16 || size.width > 1024 || size.height < 16 || size.height > 512 || !isRenderablePng(replacement))
      throw profileRefusal('commercial.logo-invalid', 'The logo must be a readable PNG between 16x16 and 1024x512 pixels.');
    replacementHash = sha256(replacement);
  }
  // The endpoint always binds a reviewed version, so the source's logo-review refusal cannot arise here.

  const fields = {
    legalName: name, address: trim(v.address), contactEmail: trim(v.email), contactPhone: trim(v.phone),
    closingText: trim(v.closing), firmHistoryAndRegistrations: trim(v.history), industryCredentials: trim(v.credentials),
    auditMethodology: trim(v.methodology),
  };
  return db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw profileRefusal('gate.blocked', 'Firm safety state is unavailable.');
    if (!(await authorized(actor, tx))) throw profileRefusal('scope.denied', 'Access denied.');
    const latest = await latestCommercialProfile(tx, actor.firmId);
    if (latest && ((latest.logoPngBytes === null) !== (latest.logoSha256Hex === null) ||
      (latest.logoPngBytes !== null && sha256(latest.logoPngBytes) !== latest.logoSha256Hex)))
      throw profileRefusal('commercial.logo-integrity', 'The stored firm logo cannot be verified. Review the retained profile before changing branding.');
    const logoBytes = removeLogo ? null : replacement ?? (latest?.logoPngBytes ? Buffer.from(latest.logoPngBytes) : null);
    const logoHash = removeLogo ? null : replacement ? replacementHash : latest?.logoSha256Hex ?? null;
    if (latest && (Object.keys(fields) as (keyof typeof fields)[]).every(k => latest[k] === fields[k]) &&
      latest.accentColorHex.toUpperCase() === color.toUpperCase() && latest.logoSha256Hex === logoHash &&
      (latest.logoPngBytes === null ? logoBytes === null : logoBytes !== null && Buffer.from(latest.logoPngBytes).equals(logoBytes)))
      return { id: latest.id };
    if (expectedVersion !== (latest?.version ?? 0n))
      throw profileRefusal('revision.stale', 'Commercial profile changed; review its current version.');
    const id = randomUUID();
    await tx.firmCommercialProfile.create({
      data: {
        id, firmId: actor.firmId, version: (latest?.version ?? 0n) + 1n, ...fields, accentColorHex: color.toUpperCase(),
        logoPngBytes: logoBytes === null ? null : new Uint8Array(logoBytes), logoSha256Hex: logoHash,
        createdByUserId: actor.userId, createdAt: new Date(),
      },
    });
    return { id };
  });
}

/** The proof a rules command echoes: 64 lower-case hex characters. */
const rulesProof = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

/** Source POST /commercial-settings/rules with SaveRuleAsync: a discount band version or a terms rule. */
export async function saveApprovalRule(actor: StaffSessionActor, body: unknown): Promise<{ id: string }> {
  const input = record(body);
  if (!input) throw requestInvalid();
  const proof = field(input, 'rulesRevision');
  const kind = field(input, 'kind');
  const role = field(input, 'role');
  const rawThreshold = field(input, 'threshold');
  if (field(input, 'reviewed') !== true || !rulesProof(proof) || !(role === 'Partner' || role === 'Manager' || role === 'Administrator')) throw requestInvalid();
  let percent: ReturnType<typeof decimalInput> = null;
  if (kind === DISCOUNT) {
    percent = rawThreshold === '' ? undefined : decimalInput(rawThreshold);
    if (!percent) throw requestInvalid();
  } else if (kind !== TERMS || (rawThreshold !== undefined && rawThreshold !== null)) throw requestInvalid();

  if (!(await authorized(actor))) throw ruleRefusal('scope.denied');
  if (percent && (!fitsScale(percent, 4) || roundTo(percent, 4) >= 100n * 10_000n)) throw ruleRefusal('quotation.invalid');
  const thresholdText = percent ? minorText(roundTo(percent, 4), 4) : null;
  return db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw ruleRefusal('gate.blocked');
    if (!(await authorized(actor, tx))) throw ruleRefusal('scope.denied');
    if (proof !== approvalRulesRevision(await activeApprovalRules(tx, actor.firmId))) throw ruleRefusal('revision.stale');
    const previous = await tx.commercialApprovalRule.findMany({
      where: { firmId: actor.firmId, kind: kind as string, thresholdPercent: thresholdText },
      orderBy: { version: 'desc' }, select: { id: true, version: true, active: true, requiredRole: true },
    });
    // A terms rule may exist for several roles; a band is one row per threshold, so a new version replaces it.
    if (kind === DISCOUNT) {
      if (previous.some(p => p.active)) await tx.commercialApprovalRule.updateMany({ where: { id: { in: previous.filter(p => p.active).map(p => p.id) } }, data: { active: false } });
    } else {
      const current = previous.find(p => p.active && p.requiredRole === role);
      if (current) return { id: current.id };
    }
    const id = randomUUID();
    await tx.commercialApprovalRule.create({
      data: {
        id, firmId: actor.firmId, kind: kind as string, thresholdPercent: thresholdText, requiredRole: role,
        version: (previous[0]?.version ?? 0n) + 1n, active: true, createdByUserId: actor.userId, createdAt: new Date(),
      },
    });
    return { id };
  });
}

/** Source POST /commercial-settings/rules/{id}/deactivate with DeactivateRuleAsync. */
export async function deactivateApprovalRule(actor: StaffSessionActor, ruleId: string, body: unknown): Promise<void> {
  const input = record(body);
  if (!input) throw requestInvalid();
  const proof = field(input, 'rulesRevision');
  if (field(input, 'reviewed') !== true || !rulesProof(proof)) throw requestInvalid();
  if (!(await authorized(actor))) throw ruleRefusal('scope.denied');
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw ruleRefusal('gate.blocked');
    if (!(await authorized(actor, tx))) throw ruleRefusal('scope.denied');
    if (proof !== approvalRulesRevision(await activeApprovalRules(tx, actor.firmId))) throw ruleRefusal('revision.stale');
    const rule = await tx.commercialApprovalRule.findFirst({ where: { id: ruleId, firmId: actor.firmId }, select: { active: true } });
    if (!rule) throw ruleRefusal('scope.denied');
    if (rule.active) await tx.commercialApprovalRule.update({ where: { id: ruleId }, data: { active: false } });
  });
}

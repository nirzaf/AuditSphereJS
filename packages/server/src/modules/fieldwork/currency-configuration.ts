import { z } from 'zod';
import { Prisma, type CurrencyConfiguration, type CurrencyApproval } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { roleCapabilityAllowed } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';

type Tx = Prisma.TransactionClient;
type Kind = 'SET' | 'POLICY';
type Definition = CurrencyConfiguration & { approval: CurrencyApproval | null };
const denied = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'request.invalid', 'Check the currency codes, dates, purpose and exact rate.');
const blocked = (reason: string) => new UiError(400, 'gate.blocked', reason);
const duplicate = () => new UiError(409, 'idempotency.conflict', 'This code or observation already exists.');
const limit = 1000;
const currency = z.string().regex(/^[A-Z]{3}$/);
const calendar = z.iso.date().refine(v => !v.startsWith('0000-'));
const optionalDate = calendar.or(z.literal('')).nullish().transform(v => v ? new Date(v) : null);
const code = z.string().max(100).trim().min(1);
const review = z.strictObject({ reviewed: z.boolean(), revision: z.string().regex(/^[a-f0-9]{64}$/) });
const setInput = review.extend({ code, source: z.string().max(2000).trim().min(1), version: z.int().positive().max(2147483647),
  effectiveFrom: optionalDate, effectiveTo: optionalDate }).refine(v => !v.effectiveFrom || !v.effectiveTo || v.effectiveFrom <= v.effectiveTo);
const policyInput = review.extend({ code, functionalCurrency: currency, presentationCurrency: currency,
  closingRule: z.literal('CLOSING'), averageRule: z.literal('AVERAGE'), historicalRule: z.literal('HISTORICAL') });
const rateInput = review.extend({ fromCurrency: currency, toCurrency: currency, date: calendar,
  purpose: z.enum(['CLOSING', 'AVERAGE', 'HISTORICAL', 'TRANSACTION']), direction: z.literal('DIRECT'),
  rate: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/).regex(/[1-9]/) }).refine(v => v.fromCurrency !== v.toCurrency);

async function authorize(tx: Tx, actor: Actor) {
  const now = new Date();
  const grant = await tx.roleGrant.findFirst({ where: { userId: actor.userId, firmId: actor.firmId, clientId: null,
    engagementId: null, capability: 'CURRENCY_CONFIGURE', revokedAt: null, grantedAt: { lte: now },
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], user: { active: true } }, select: { user: { select: { role: true } } } });
  if (!actor.staff || !grant || !roleCapabilityAllowed(grant.user.role, 'CURRENCY_CONFIGURE', grant.user.role)) throw denied();
}

function guarded<T>(actor: Actor, write: boolean, work: (tx: Tx) => Promise<T>) {
  return db.$transaction(async tx => {
    await authorize(tx, actor);
    // Serialize approvals with observation inserts and catalogue revisions in this firm only.
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`;
    await lockStaffSession(tx, actor);
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "firmId" = ${actor.firmId}::uuid AND "userId" = ${actor.userId}::uuid
      AND capability = 'CURRENCY_CONFIGURE' AND "revokedAt" IS NULL FOR SHARE`;
    await authorize(tx, actor);
    const result = await work(tx);
    await requireStaffSession(tx, actor);
    await authorize(tx, actor);
    return result;
  }, { isolationLevel: 'ReadCommitted', timeout: 20000 });
}

const revision = (a: Actor, value: unknown) => dotnetJsonHash({ firmId: a.firmId, userId: a.userId, epoch: a.generation, value });
function check(input: z.infer<typeof review>, current: string) {
  if (!input.reviewed || input.revision !== current)
    throw new UiError(409, 'revision.stale', 'Refresh and review the current currency configuration.');
}
function meta(row: Definition) {
  const { id, firmId, code, createdByUserId, createdAt, approval } = row;
  return { id, firmId, code, createdByUserId, createdAt, status: approval ? 'APPROVED' : 'DRAFT',
    approvedByUserId: approval?.approvedByUserId ?? null, approvedAt: approval?.approvedAt ?? null };
}
const day = (d?: Date | null) => d?.toISOString().slice(0, 10) ?? null;
function rateSet(row: Definition, first?: Date | null, last?: Date | null) {
  return { ...meta(row), version: row.version, source: row.source, effectiveFrom: day(row.effectiveFrom ?? first),
    effectiveTo: day(row.effectiveTo ?? last) };
}
function policyView(row: Definition) {
  return { ...meta(row), functionalCurrency: row.functionalCurrency, presentationCurrency: row.presentationCurrency,
    closingRateRule: 'CLOSING', averageRateRule: 'AVERAGE', historicalRateRule: 'HISTORICAL' };
}

async function catalogue(tx: Tx, actor: Actor) {
  const list = (kind: Kind) => tx.currencyConfiguration.findMany({ where: { kind, firmId: actor.firmId },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: limit + 1, include: { approval: true } });
  const sets = await list('SET'), policies = (await list('POLICY')).map(policyView);
  if (sets.length > limit || policies.length > limit) throw new UiError(400, 'window.exceeded');
  const bounds = await tx.currencyObservation.groupBy({ by: ['configurationId'],
    where: { configurationId: { in: sets.filter(s => !s.effectiveFrom || !s.effectiveTo).map(s => s.id) } },
    _min: { rateDate: true }, _max: { rateDate: true } });
  const range = new Map(bounds.map(r => [r.configurationId, r]));
  const rateSets = sets.map(s => rateSet(s, range.get(s.id)?._min.rateDate, range.get(s.id)?._max.rateDate));
  return { rateSets, policies, canWrite: true, revision: revision(actor, { rateSets, policies }) };
}

async function detail(tx: Tx, actor: Actor, kind: Kind, id: string) {
  const row = await tx.currencyConfiguration.findFirst({ where: { id, kind, firmId: actor.firmId }, include: { approval: true } });
  if (!row) throw denied();
  const independent = !row.approval && row.createdByUserId !== actor.userId;
  if (kind === 'POLICY') {
    const policy = policyView(row);
    return { policy, revision: revision(actor, policy), canApprove: independent };
  }
  const entries = await tx.currencyObservation.findMany({ where: { configurationId: id }, take: limit + 1,
    orderBy: [{ rateDate: 'asc' }, { fromCurrency: 'asc' }, { toCurrency: 'asc' }, { rateType: 'asc' }, { id: 'asc' }] });
  if (entries.length > limit) throw new UiError(400, 'window.exceeded');
  const set = rateSet(row, entries[0]?.rateDate, entries.at(-1)?.rateDate);
  const rates = entries.map(e => ({ id: e.id, firmId: row.firmId, rateSetVersionId: id, fromCurrency: e.fromCurrency,
    toCurrency: e.toCurrency, rateDate: day(e.rateDate), rateType: e.rateType, rate: e.rate.toFixed(6), direction: 'DIRECT', createdAt: e.createdAt }));
  const canApprove = independent && entries.length > 0 && entries.every(e => e.createdByUserId !== actor.userId);
  return { set, rates, revision: revision(actor, { set, rates }), canWrite: !row.approval, canApprove };
}

async function record(tx: Tx, a: Actor, action: string, configurationId: string, reviewedRevision: string, observationId?: string) {
  await tx.securityEvent.create({ data: { actorId: a.userId, action,
    detail: { firmId: a.firmId, configurationId, reviewedRevision, ...(observationId && { observationId }) } } });
}
export const currencyCatalogue = (a: Actor) => guarded(a, false, tx => catalogue(tx, a));
export const currencyDetail = (a: Actor, kind: Kind, id: string) => guarded(a, false, tx => detail(tx, a, kind, id));

export function createCurrencyConfiguration(a: Actor, kind: Kind, body: unknown) {
  const input = (kind === 'SET' ? setInput : policyInput).safeParse(body);
  if (!input.success) throw invalid();
  const v = input.data;
  return guarded(a, true, async tx => {
    const current = await catalogue(tx, a);
    check(v, current.revision);
    const items = kind === 'SET' ? current.rateSets : current.policies;
    if (items.some(row => row.code === v.code)) throw duplicate();
    if (items.length >= limit) throw new UiError(400, 'window.exceeded');
    const fields = 'version' in v ? { version: v.version, source: v.source, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo }
      : { functionalCurrency: v.functionalCurrency, presentationCurrency: v.presentationCurrency };
    const row = await tx.currencyConfiguration.create({ data: { ...fields, kind, code: v.code, firmId: a.firmId, createdByUserId: a.userId } });
    await record(tx, a, 'CURRENCY_' + kind + '_CREATED', row.id, v.revision);
    return { value: row.id };
  });
}

export function addCurrencyRate(a: Actor, id: string, body: unknown) {
  const input = rateInput.safeParse(body);
  if (!input.success) throw invalid();
  const v = input.data;
  return guarded(a, true, async tx => {
    const current = await detail(tx, a, 'SET', id);
    check(v, current.revision);
    if (!current.set || !current.canWrite || (current.set.effectiveFrom && v.date < current.set.effectiveFrom) ||
        (current.set.effectiveTo && v.date > current.set.effectiveTo)) throw blocked('Choose a draft set and a date in its effective range.');
    if (current.rates.some(r => r.fromCurrency === v.fromCurrency && r.toCurrency === v.toCurrency &&
      r.rateType === v.purpose && r.rateDate === v.date)) throw duplicate();
    if (current.rates.length >= limit) throw new UiError(400, 'window.exceeded');
    const observation = await tx.currencyObservation.create({ data: { configurationId: id, fromCurrency: v.fromCurrency,
      toCurrency: v.toCurrency, rateDate: new Date(v.date), rateType: v.purpose, rate: new Prisma.Decimal(v.rate), createdByUserId: a.userId } });
    await record(tx, a, 'CURRENCY_RATE_ADDED', id, v.revision, observation.id);
    return { value: true };
  });
}

export function approveCurrencyConfiguration(a: Actor, kind: Kind, id: string, body: unknown) {
  const input = review.safeParse(body);
  if (!input.success) throw invalid();
  return guarded(a, true, async tx => {
    const current = await detail(tx, a, kind, id);
    check(input.data, current.revision);
    if (!current.canApprove) throw blocked('An independent reviewer must approve a valid current draft.');
    await tx.currencyApproval.create({ data: { configurationId: id, approvedByUserId: a.userId, revision: current.revision } });
    await record(tx, a, 'CURRENCY_' + kind + '_APPROVED', id, current.revision);
    return { value: true };
  });
}

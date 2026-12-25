import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readableUiScope } from '../../platform/ui-scope.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { denied } from './period-journal.js';
import { lockPeriodWork, requireIntakeScope } from './period-ui.js';
import { canEditTrialBalance } from './trial-balance-state.js';
import { calculateRemeasurement, remeasurementInput, remeasurementLineDigest } from './remeasurement-calculation.js';

type Tx = Prisma.TransactionClient;
const day = (d: Date) => d.toISOString().slice(0, 10);
const exceeded = () => new UiError(400, 'window.exceeded');

async function authority(tx: Tx, actor: Actor, engagementId: string) {
  if (!actor.staff) throw denied();
  const scope = await requireIntakeScope(tx, actor, engagementId, false);
  const manage = await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope);
  if (!manage && !await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope)) throw denied();
  return { scope, manage };
}

async function ledgerLines(tx: Tx, scope: Awaited<ReturnType<typeof requireIntakeScope>>, periodId: string,
  functionalCurrency: string, ids?: string[]) {
  const lines = await tx.clientLedgerLine.findMany({ where: { ...(ids && { id: { in: ids } }), originalCurrency: { not: functionalCurrency },
    journal: { batch: { ...scope, periodId, importState: 'SEALED' } } },
    include: { journal: { select: { postingDate: true, stableJournalId: true, batch: { select: { normalizedDatasetDigest: true } } } } },
    orderBy: [{ journal: { postingDate: 'desc' } }, { journal: { stableJournalId: 'asc' } }, { stableLineId: 'asc' }, { id: 'asc' }], take: 501 });
  return lines.map(l => ({ ...l, debit: l.debit.toFixed(6), credit: l.credit.toFixed(6),
    originalAmount: l.originalAmount.toFixed(6), functionalAmount: l.functionalAmount.toFixed(6) }));
}

async function choices(tx: Tx, actor: Actor, engagementId: string, periodId: string) {
  const { scope, manage } = await authority(tx, actor, engagementId);
  const { firmId, clientId } = scope;
  const period = await tx.clientReportingPeriod.findFirst({ where: { id: periodId, firmId, clientId } });
  if (!period) throw denied();
  const profile = await tx.accountingProfileRevision.findFirst({ where: { firmId, clientId }, orderBy: { revision: 'desc' } });
  if (!profile) throw new UiError(400, 'gate.blocked', 'Configure the client accounting profile and functional currency first.');
  const functionalCurrency = profile.currency;
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: engagementId, firmId, clientId },
    select: { state: true, client: { select: { status: true } }, holds: { where: { releasedAt: null }, take: 1, select: { id: true } } } });
  const writable = !engagement.holds.length && engagement.client.status !== 'ARCHIVED' &&
    canEditTrialBalance(engagement.state) && ['DRAFT', 'ACTIVE'].includes(period.status);
  const approved = { firmId, approval: { isNot: null } };
  const orderBy = [{ approval: { approvedAt: 'desc' } }, { id: 'asc' }] satisfies Prisma.CurrencyConfigurationOrderByWithRelationInput[];
  const sets = await tx.currencyConfiguration.findMany({ where: { ...approved, kind: 'SET', AND: [
    { OR: [{ effectiveFrom: { lte: period.endDate } }, { effectiveFrom: null, observations: { some: { rateDate: { lte: period.endDate } } } }] },
    { OR: [{ effectiveTo: { gte: period.endDate } }, { effectiveTo: null, observations: { some: { rateDate: { gte: period.endDate } } } }] },
  ] }, orderBy, take: 501 });
  const rules = await tx.currencyConfiguration.findMany({ where: { ...approved, kind: 'POLICY', functionalCurrency }, orderBy, take: 501 });
  if (sets.length > 500 || rules.length > 500) throw exceeded();
  const rates = await tx.currencyObservation.findMany({ where: { configurationId: { in: sets.map(s => s.id) } },
    orderBy: { id: 'asc' }, take: 50001 });
  if (rates.length > 50000) throw exceeded();
  const reviewed = await ledgerLines(tx, scope, periodId, functionalCurrency);
  const baseRevision = dotnetJsonHash({ ...scope, user: actor.userId, epoch: actor.generation, periodId,
    end: day(period.endDate), revision: String(period.revision), profile: profile.profileId,
    profileRevision: String(profile.revision), functionalCurrency, sets, rules, rates, lines: reviewed.map(remeasurementLineDigest) });
  const view = { functionalCurrency, baseRevision, canPrepare: manage && writable, hasMoreLines: reviewed.length > 500,
    rateSets: sets.map(s => ({ id: s.id, label: s.code + ' v' + s.version + ' · ' + s.source })),
    policies: rules.map(p => ({ id: p.id, label: p.code + ' · ' + functionalCurrency + ' · closing CLOSING / historical HISTORICAL' })),
    glLines: reviewed.slice(0, 500).map(l => ({ id: l.id, currency: l.originalCurrency, originalAmount: l.originalAmount,
      functionalAmount: l.functionalAmount, label: day(l.journal.postingDate) + ' · ' + l.journal.stableJournalId + ' / ' + l.stableLineId + ' · ' + l.accountCode })) };
  return { view, scope, periodId, writable, rates, sets, reviewed, asOfDate: day(period.endDate) };
}

export async function remeasurementChoices(actor: Actor, engagementId: string, periodId: string) {
  const result = await db.$transaction(tx => choices(tx, actor, engagementId, periodId), { isolationLevel: 'RepeatableRead', timeout: 20000 });
  const current = await authority(db, actor, engagementId);
  if (result.view.canPrepare && !current.manage) throw denied();
  return result.view;
}

const approval = z.strictObject({ reviewed: z.literal(true), reviewToken: z.string().regex(/^[a-f0-9]{64}$/) });
const prepare = remeasurementInput.omit({ functionalCurrency: true }).extend({
  ...approval.shape, engagementId: z.uuid().toLowerCase(), clientId: z.uuid().toLowerCase(), periodId: z.uuid().toLowerCase(),
});
const stale = () => new UiError(409, 'revision.stale', 'Refresh and review the current inputs.');
const blocked = () => new UiError(400, 'gate.blocked', 'Current approved inputs and an open engagement are required.');
type Inputs = Awaited<ReturnType<typeof choices>>;
const money = z.string().regex(/^-?\d{1,13}\.\d{6}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const retainedItems = z.array(z.strictObject({
  Reference: z.string().min(1).max(200), EvidenceSnapshotId: z.uuid(), SourceEvidenceSha256: hash,
  SourceGeneralLedgerLineId: z.uuid(), SourceGlLineDigest: hash, IsMonetary: z.boolean(), Currency: z.string().regex(/^[A-Z]{3}$/),
  ForeignCurrencyAmount: money, PriorFunctionalCarryingAmount: money, RateDate: z.iso.date(),
  RateType: z.enum(['CLOSING', 'HISTORICAL']), RateSetVersionId: z.uuid(), ExchangeRateId: z.uuid(),
  AppliedRate: money, RemeasuredAmount: money, ForeignExchangeAdjustment: money, RoundingAdjustment: money,
})).min(1).max(500);

export async function remeasurementAccess(actor: Actor) {
  if (!actor.staff) throw denied();
  const now = new Date();
  const [read, manage, post] = await Promise.all([
    readableUiScope(actor, 'ENGAGEMENT_READ', now), readableUiScope(actor, 'ADJUSTMENT_MANAGE', now),
    readableUiScope(actor, 'ADJUSTMENT_POST', now),
  ]);
  const permitted = new Set([...(manage?.engagements ?? []), ...(post?.engagements ?? [])].map(e => e.id));
  const list = read?.engagements.filter(e => permitted.has(e.id)).sort((a, b) => a.id.localeCompare(b.id));
  if (!list?.length) throw denied();
  if (list.length > 20000) throw exceeded();
  return list;
}

export async function remeasurementWorkspace(actor: Actor) {
  const engagements = await remeasurementAccess(actor);
  const byClient = new Map<string, typeof engagements>();
  for (const e of engagements) {
    const group = byClient.get(e.clientId) ?? [];
    group.push(e);
    byClient.set(e.clientId, group);
  }
  const firmId = actor.firmId;
  const periods = await db.clientReportingPeriod.findMany({ where: { firmId, clientId: { in: [...byClient.keys()] } },
    select: { id: true, clientId: true, endDate: true, periodCode: true, client: { select: { name: true, legalName: true } } },
    orderBy: [{ endDate: 'desc' }, { id: 'asc' }], take: 501 });
  if (periods.length > 500 || periods.reduce((n, p) => n + byClient.get(p.clientId)!.length, 0) > 20000) throw exceeded();
  const contexts = periods.flatMap(p => byClient.get(p.clientId)!.map(e => ({
    clientId: p.clientId, periodId: p.id, engagementId: e.id, periodCode: p.periodCode, endDate: day(p.endDate),
    clientName: p.client.legalName ?? p.client.name, engagementLabel: e.serviceRoute?.trim() || 'Engagement ' + e.id,
  }))).sort((a, b) => b.endDate.localeCompare(a.endDate) || a.clientName.localeCompare(b.clientName));
  const ids = engagements.map(e => e.id);
  const history = await db.fxSchedule.findMany({ where: { firmId, engagementId: { in: ids } },
    select: { id: true, createdAt: true, decision: { select: { status: true } },
      period: { select: { periodCode: true, client: { select: { name: true, legalName: true } } } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 50 });
  if ((await remeasurementAccess(actor)).map(e => e.id).join() !== ids.join()) throw denied();
  return { contexts, history: history.map(h => ({ id: h.id, createdAt: h.createdAt, status: h.decision?.status ?? 'SUBMITTED',
    clientName: h.period.client.legalName ?? h.period.client.name, periodCode: h.period.periodCode })) };
}

async function calculate(tx: Tx, current: Inputs, input: z.infer<typeof remeasurementInput>, replay = false) {
  const { view, scope, rates, reviewed } = current;
  if (input.asOfDate !== current.asOfDate || input.functionalCurrency !== view.functionalCurrency ||
      !view.rateSets.some(r => r.id === input.rateSetId) || !view.policies.some(p => p.id === input.policyId)) throw blocked();
  const versions = await tx.documentVersion.findMany({ where: { engagementId: scope.engagementId,
    id: { in: input.items.map(i => i.snapshotId) } }, select: { id: true, sha256: true } });
  // Newly sealed lines can displace retained evidence from the bounded picker. Review by exact identity.
  const selected = replay ? await ledgerLines(tx, scope, current.periodId, input.functionalCurrency,
    input.items.map(i => i.sourceLineId)) : reviewed.slice(0, 500);
  return calculateRemeasurement(input, {
    snapshots: new Map(versions.map(v => [v.id, v.sha256])),
    lines: new Map(selected.map(l => [l.id, { currency: l.originalCurrency, digest: remeasurementLineDigest(l) }])),
    rates: rates.filter(r => r.configurationId === input.rateSetId).map(r => ({ ...r, rate: r.rate.toFixed(6), rateDate: day(r.rateDate) })),
  });
}

async function finalAuthority(tx: Tx, actor: Actor, engagementId: string, review: boolean) {
  const { scope, manage } = await authority(tx, actor, engagementId);
  if (review ? !await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope) : !manage) throw denied();
  await requireStaffSession(tx, actor);
}

export async function prepareRemeasurement(actor: Actor, body: unknown) {
  const parsed = prepare.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const { engagementId, clientId, periodId, reviewToken, rateSetId, policyId, asOfDate, items } = parsed.data;
  return db.$transaction(async tx => {
    const { scope, manage } = await authority(tx, actor, engagementId);
    if (!manage || clientId !== scope.clientId) throw denied();
    await lockPeriodWork(tx, actor, scope);
    const current = await choices(tx, actor, engagementId, periodId);
    if (reviewToken !== current.view.baseRevision) throw stale();
    if (!current.view.canPrepare) throw blocked();
    const functionalCurrency = current.view.functionalCurrency;
    const result = await calculate(tx, current, { rateSetId, policyId, asOfDate, functionalCurrency, items });
    const previous = await tx.fxSchedule.findFirst({ where: { ...scope, periodId, inputHash: result.inputHash }, select: { id: true } });
    if (previous) {
      await finalAuthority(tx, actor, engagementId, false);
      return { value: previous.id };
    }
    const row = await tx.fxSchedule.create({ data: { ...scope, periodId, rateSetId, policyId, asOfDate: new Date(asOfDate),
      functionalCurrency, items: result.items, total: result.totalForeignExchangeAdjustment,
      inputHash: result.inputHash, createdByUserId: actor.userId }, select: { id: true } });
    await tx.auditEvent.create({ data: { engagementId, actorId: actor.userId, action: 'FX_SUBMITTED', resourceType: 'FxSchedule',
      resourceId: row.id, resourceVersion: 1, payload: { clientId, periodId, inputHash: result.inputHash, reviewToken } } });
    await finalAuthority(tx, actor, engagementId, false);
    return { value: row.id };
  }, { timeout: 20000 });
}

async function inspect(tx: Tx, actor: Actor, id: string, writing: boolean) {
  const where = { firmId: actor.firmId, id };
  const ref = await tx.fxSchedule.findFirst({ where, select: { engagementId: true, periodId: true } });
  if (!ref) throw denied();
  const { engagementId, periodId } = ref;
  const { scope } = await authority(tx, actor, engagementId);
  if (writing) await lockPeriodWork(tx, actor, scope);
  const current = await choices(tx, actor, engagementId, periodId);
  const row = await tx.fxSchedule.findFirstOrThrow({ where: { ...scope, id }, include: { decision: true } });
  const stored = retainedItems.safeParse(row.items);
  if (!stored.success) throw blocked();
  const retained = stored.data;
  const items = retained.map(i => ({
    stableItemReference: i.Reference, evidenceSnapshotId: i.EvidenceSnapshotId, evidenceSha256: i.SourceEvidenceSha256,
    sourceGeneralLedgerLineId: i.SourceGeneralLedgerLineId, sourceGlLineDigest: i.SourceGlLineDigest,
    isMonetary: i.IsMonetary, foreignCurrency: i.Currency, foreignCurrencyAmount: i.ForeignCurrencyAmount,
    priorFunctionalCarryingAmount: i.PriorFunctionalCarryingAmount, rateDate: i.RateDate, rateType: i.RateType,
    appliedRate: i.AppliedRate, remeasuredFunctionalAmount: i.RemeasuredAmount,
    foreignExchangeAdjustment: i.ForeignExchangeAdjustment, roundingAdjustment: i.RoundingAdjustment,
  }));
  const { functionalCurrency, rateSetId, policyId, createdByUserId, inputHash } = row;
  const schedule = { ...ref, id, clientId: scope.clientId, asOfDate: day(row.asOfDate), functionalCurrency, inputHash,
    itemCount: items.length, totalForeignExchangeAdjustment: row.total.toFixed(6), status: row.decision?.status ?? 'SUBMITTED',
    createdByUserId, approvedByUserId: row.decision?.status === 'APPROVED' ? row.decision.actorId : null, items };
  const reviewToken = dotnetJsonHash({ base: current.view.baseRevision, schedule, rateSetId, policyId });
  const canApprove = !row.decision && current.writable && createdByUserId !== actor.userId &&
    await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope);
  const detail = { schedule, reviewToken, canApprove, rateSetVersionId: rateSetId, translationPolicyVersionId: policyId,
    rateSource: current.sets.find(s => s.id === rateSetId)?.source ?? 'Unavailable',
    closingRule: 'CLOSING', historicalRule: 'HISTORICAL', blocker: null };
  return { detail, retained, current };
}

export async function remeasurementDetail(actor: Actor, id: string) {
  const { detail } = await db.$transaction(tx => inspect(tx, actor, id, false), { isolationLevel: 'RepeatableRead', timeout: 20000 });
  const { scope } = await authority(db, actor, detail.schedule.engagementId);
  if (detail.canApprove && !await hasCapability(db, actor.userId, 'ADJUSTMENT_POST', scope)) throw denied();
  return detail;
}

export async function approveRemeasurement(actor: Actor, id: string, body: unknown) {
  const parsed = approval.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const approved = await db.$transaction(async tx => {
    const { detail, retained, current } = await inspect(tx, actor, id, true);
    if (detail.reviewToken !== parsed.data.reviewToken) throw stale();
    if (!detail.canApprove) throw blocked();
    const { schedule, reviewToken } = detail;
    const { engagementId, inputHash, asOfDate, functionalCurrency } = schedule;
    let valid = false;
    try {
      const replay = await calculate(tx, current, { asOfDate, functionalCurrency,
        rateSetId: detail.rateSetVersionId, policyId: detail.translationPolicyVersionId,
        items: retained.map(i => ({ reference: i.Reference, snapshotId: i.EvidenceSnapshotId, sourceLineId: i.SourceGeneralLedgerLineId,
          currency: i.Currency, isMonetary: i.IsMonetary, historicalRateDate: i.IsMonetary ? null : i.RateDate,
          foreignAmount: i.ForeignCurrencyAmount, priorCarrying: i.PriorFunctionalCarryingAmount })) }, true);
      valid = replay.inputHash === inputHash && replay.totalForeignExchangeAdjustment === schedule.totalForeignExchangeAdjustment &&
        isDeepStrictEqual(retained, replay.items);
    } catch (error) {
      if (!(error instanceof UiError) || error.getStatus() !== 400) throw error;
    }
    const status = valid ? 'APPROVED' : 'STALE';
    await tx.fxDecision.create({ data: { scheduleId: id, actorId: actor.userId, status, reviewToken } });
    await tx.auditEvent.create({ data: { engagementId, actorId: actor.userId, action: 'FX_' + status, resourceType: 'FxSchedule',
      resourceId: id, resourceVersion: 2, payload: { inputHash, reviewToken } } });
    await finalAuthority(tx, actor, engagementId, true);
    return valid;
  }, { timeout: 20000 });
  if (!approved) throw new UiError(409, 'generation.stale', 'The retained schedule no longer matches its sources.');
  return { value: true };
}

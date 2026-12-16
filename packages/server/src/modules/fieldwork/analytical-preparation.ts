import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativeAnalyticalPreparation, RetainedAnalyticalReview } from '../../generated/prisma/client.js';
import { planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { UiError } from '../../platform/ui-errors.js';
import { validateAnalyticalInputs } from './analytical-inspection.js';
import { AnalyticalPreparationInputError, analyticalPreparationRequestHash, decodeAnalyticalPreparation,
  projectAnalyticalPreparation } from './analytical-preparation-input.js';
import { blocked, completionAuthority, completionWrite, conflict, denied, stale as generationStale,
  type CompletionActor as Actor, type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';
import { accountingGeneration } from './period-acceptance.js';

const id = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const selection = z.strictObject({ periodId: id, comparisonPeriodId: id.optional() });
const receiptQuery = z.strictObject({ requestHash: z.string().regex(/^[a-f0-9]{64}$/) });
const invalid = () => new UiError(400, 'request.invalid', 'Choose the exact reporting periods and provide bounded analytical fields.');
const stale = () => new UiError(409, 'revision.stale', 'The accounting context changed. Review the current periods and inputs again.');
const iso = (date: Date) => date.toISOString().slice(0, 10);
const selectPeriod = { id: true, periodCode: true, startDate: true, endDate: true, currency: true, revision: true, status: true } as const;

function checked<T>(schema: z.ZodType<T>, raw: unknown) {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw invalid();
  return parsed.data;
}

function parse<T>(fn: () => T) {
  try { return fn(); }
  catch (e) {
    if (e instanceof AnalyticalPreparationInputError) throw invalid();
    throw e;
  }
}

async function authorize(tx: Tx, actor: Actor, current: Context) {
  if (!current.prepare || !await planningCapability(tx, actor.userId, 'ANALYTICAL_PREPARATION', current.scope)) throw denied();
}

// Recheck the additional accounting grant, safety state, selected periods and complete reply in a fresh snapshot.
async function consistent<T>(actor: Actor, engagementId: string, read: (tx: Tx, context: Context) => Promise<T>) {
  const load = () => db.$transaction(async tx => {
    const context = await completionAuthority(tx, actor, engagementId);
    await authorize(tx, actor, context);
    return { basis: context.basis, result: await read(tx, context) };
  }, { isolationLevel: 'RepeatableRead', timeout: 15000 });
  const before = await load();
  const fresh = await load();
  if (!isDeepStrictEqual(before, fresh)) throw stale();
  return fresh.result;
}

function periodRow(context: Context, row: { id: string; periodCode: string; startDate: Date; endDate: Date;
    currency: string; revision: bigint; status: string }) {
  const revision = Number(row.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) throw blocked('The reporting revision exceeds the supported range.');
  const startDate = iso(row.startDate), endDate = iso(row.endDate);
  const blockers: string[] = [];
  if (context.obstacle) blockers.push(context.obstacle);
  if (!['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW'].includes(context.stage))
    blockers.push('This engagement is not open for analytical preparation.');
  if (!['DRAFT', 'ACTIVE'].includes(row.status)) blockers.push('The reporting period is closed.');
  if (startDate !== context.periodStart || endDate !== context.periodEnd || row.currency !== context.currency)
    blockers.push('Choose the engagement reporting period and currency. Earlier periods are for comparison only.');
  return { id: row.id, code: row.periodCode, startDate, endDate, currency: row.currency,
    status: row.status, revision, canPrepare: !blockers.length, blockers };
}

export function analyticalContext(actor: Actor, rawId: string) {
  const engagementId = checked(id, rawId);
  return consistent(actor, engagementId, async (tx, context) => {
    const { scope } = context, { firmId, clientId } = scope;
    const { inputGeneration } = await accountingGeneration(tx, scope);
    const client = await tx.client.findFirstOrThrow({ where: { id: clientId, firmId },
      select: { name: true, legalName: true, commercialName: true } });
    const periods = await tx.clientReportingPeriod.findMany({ where: { firmId, clientId },
      select: selectPeriod, orderBy: [{ endDate: 'desc' }, { id: 'desc' }], take: 100 });
    return { engagementId, clientId, clientName: client.commercialName ?? client.legalName ?? client.name,
      engagementName: context.serviceRoute + ' ' + context.periodEnd, inputGeneration,
      periods: periods.map(row => periodRow(context, row)) };
  });
}

async function selected(tx: Tx, context: Context, periodId: string, comparisonPeriodId: string | null) {
  const { firmId, clientId, engagementId } = context.scope;
  const load = (id: string) => tx.clientReportingPeriod.findFirst({ where: { id, firmId, clientId }, select: selectPeriod });
  const period = await load(periodId);
  if (!period) throw denied();
  const comparison = comparisonPeriodId ? await load(comparisonPeriodId) : null;
  if (comparisonPeriodId && (!comparison || comparison.endDate >= period.startDate)) throw denied();
  const { inputGeneration } = await accountingGeneration(tx, context.scope);
  const current = periodRow(context, period);
  const blockers = [...current.blockers];
  if (comparison && comparison.currency !== current.currency) blockers.push('The comparison period uses another currency.');
  const reviewBasis = dotnetJsonHash(['native-analytical-preparation.v1', context.basis, inputGeneration, current,
    comparison ? periodRow(context, comparison) : null, blockers]);
  const state = { engagementId, clientId, periodId, comparisonPeriodId, currency: current.currency, inputGeneration,
    reviewBasis, canPrepare: !blockers.length, blockers };
  return { periodRevision: period.revision, comparisonPeriodRevision: comparison?.revision ?? null, state };
}

export function analyticalState(actor: Actor, rawId: string, query: unknown) {
  const engagementId = checked(id, rawId), { periodId, comparisonPeriodId } = checked(selection, query);
  return consistent(actor, engagementId, async (tx, context) => (await selected(tx, context, periodId, comparisonPeriodId ?? null)).state);
}

function receipt(row: NativeAnalyticalPreparation & { evidence: RetainedAnalyticalReview }) {
  const { id, evidenceId, actorId, requestId, requestHash, reason, evidenceReference, evidence: e } = row;
  if (e.id !== evidenceId || e.createdByUserId !== actorId || e.inputGeneration !== row.inputGeneration ||
      e.periodId !== row.periodId || e.comparisonPeriodId !== row.comparisonPeriodId ||
      e.createdAt.getTime() !== row.createdAt.getTime() || e.reviewedByUserId || e.reviewedAt ||
      e.status !== (e.ratio === null ? 'INSUFFICIENT_DATA' : 'DRAFT') || !validateAnalyticalInputs(e, e.inputHash)) throw stale();
  const createdAt = row.createdAt.toISOString();
  return { id, requestId, requestHash, evidenceId, actorId, reason, evidenceReference, createdAt,
    result: { evidenceId, kind: 'ANALYTICAL', status: e.status, area: e.area, measure: e.measure,
      currentAmount: e.currentAmount.toFixed(6), priorAmount: e.priorAmount.toFixed(6),
      varianceRatio: e.ratio?.toFixed(6) ?? null, actorId, createdAt } };
}

async function lookup(tx: Tx, actor: Actor, engagementId: string, requestId: string, requestHash: string) {
  const row = await tx.nativeAnalyticalPreparation.findFirst({ where: { firmId: actor.firmId, actorId: actor.userId, requestId },
    include: { evidence: true } });
  if (!row) return null;
  if (row.actorEpoch !== BigInt(actor.generation)) throw generationStale();
  if (row.engagementId !== engagementId || row.requestHash !== requestHash) throw conflict();
  return receipt(row);
}

export function analyticalLookup(actor: Actor, rawId: string, rawRequestId: string, query: unknown) {
  const engagementId = checked(id, rawId), requestId = checked(id, rawRequestId);
  const { requestHash } = checked(receiptQuery, query);
  return consistent(actor, engagementId, async tx => {
    const receipt = await lookup(tx, actor, engagementId, requestId, requestHash);
    return { found: !!receipt, receipt };
  });
}

export function prepareAnalytical(actor: Actor, rawId: string, body: unknown, execute: boolean) {
  const engagementId = checked(id, rawId);
  const cmd = parse(() => decodeAnalyticalPreparation(body, execute ? 'execute' : 'preview'));
  const { fields, requestId, reviewBasis, reason, evidenceReference } = cmd;
  const actorEpoch = BigInt(actor.generation);
  const requestHash = analyticalPreparationRequestHash({ ...actor, sessionEpoch: actorEpoch }, engagementId, cmd);
  const preview = async (tx: Tx, context: Context) => {
    const current = await selected(tx, context, fields.periodId, fields.comparisonPeriodId);
    const { state } = current;
    if (state.reviewBasis !== reviewBasis) throw stale();
    const result = parse(() => projectAnalyticalPreparation(state, fields));
    const { clientId, periodId, comparisonPeriodId, currency, canPrepare, blockers } = state;
    const { area, measure, currentAmount, priorAmount, budgetAmount, ratio, status } = result;
    return { current, result, view: { engagementId, clientId, periodId, comparisonPeriodId, requestId, reviewBasis,
      requestHash, area, measure, currentAmount, priorAmount, budgetAmount, varianceRatio: ratio, currency,
      resultStatus: status, canProceed: canPrepare, blockers } };
  };
  if (!execute) return consistent(actor, engagementId, async (tx, context) => (await preview(tx, context)).view);
  return completionWrite(actor, engagementId, async (tx, context) => {
    await authorize(tx, actor, context);
    const prior = await lookup(tx, actor, engagementId, requestId, requestHash);
    if (prior) return prior;
    const { current, result, view } = await preview(tx, context);
    if (!view.canProceed) throw blocked(view.blockers[0]);
    const { area, measure, currentAmount, priorAmount, budgetAmount, denominatorBasis, formulaVersion,
      explanation, seasonalityExplanation, periodId, comparisonPeriodId } = result;
    const evidenceId = randomUUID();
    const row = await tx.nativeAnalyticalPreparation.create({ data: {
      ...context.scope, id: randomUUID(), evidenceId, actorId: actor.userId, actorEpoch, requestId, requestHash,
      reviewBasis, periodId, comparisonPeriodId, periodRevision: current.periodRevision,
      comparisonPeriodRevision: current.comparisonPeriodRevision, engagementVersion: context.engagementVersion,
      inputGeneration: BigInt(current.state.inputGeneration), area, measure, currentAmount, priorAmount, budgetAmount,
      denominatorBasis, formulaVersion, explanation, seasonalityExplanation, reason, evidenceReference,
    } });
    // Read the trigger-created immutable evidence back. Do not use the preview as proof of persistence.
    const evidence = await tx.retainedAnalyticalReview.findFirstOrThrow({ where: { ...context.scope, id: evidenceId } });
    const saved = receipt({ ...row, evidence });
    if (saved.result.status !== result.status || saved.result.varianceRatio !== result.ratio ||
        saved.result.currentAmount !== currentAmount || saved.result.priorAmount !== priorAmount ||
        (evidence.budgetAmount?.toFixed(6) ?? null) !== budgetAmount || evidence.movementFlags !== result.movementFlags ||
        evidence.currency !== result.currency || evidence.area !== area || evidence.measure !== measure ||
        evidence.explanation !== explanation || evidence.seasonalityExplanation !== seasonalityExplanation ||
        evidence.denominatorBasis !== denominatorBasis || evidence.formulaVersion !== formulaVersion) throw stale();
    await tx.auditEvent.create({ data: { engagementId, actorId: actor.userId, action: 'ANALYTICAL_PREPARED',
      payload: { evidenceId, receiptId: row.id, periodId, comparisonPeriodId, status: saved.result.status } } });
    await authorize(tx, actor, context);
    if ((await selected(tx, context, periodId, comparisonPeriodId)).state.reviewBasis !== reviewBasis) throw stale();
    return saved;
  });
}

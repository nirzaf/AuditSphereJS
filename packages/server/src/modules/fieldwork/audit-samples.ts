import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { completionRead, completionWrite, denied, type CompletionActor as Actor, type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';
import { supplementalPlanning } from './manual-result-planning.js';
import { decimalText, drawSample, evaluateSample, SamplePlanError, sampleSeed, toMicro, type SamplePlan, type Selection, type Unit } from './sample-selection.js';

/** A ledger with more entries for one account is split first, for example by branch. */
const MOST_ENTRIES = 200_000, MOST_ITEMS = 2_000, MOST_SAMPLES = 200;
const amount = z.string().trim().regex(/^\d{1,14}(\.\d{1,6})?$/);
const size = z.number().int().min(1).max(MOST_ITEMS);
const words = (least: number, most: number) => z.string().trim().min(least).max(most).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\p{Cs}/u.test(value));
const plan = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('MONETARY_UNIT'), interval: amount }),
  z.strictObject({ method: z.literal('SYSTEMATIC'), size }),
  z.strictObject({ method: z.literal('STRATIFIED'), strata: z.array(z.strictObject({ name: words(1, 100), from: amount, below: amount.nullable(), size: size.nullable() })).min(1).max(10) }),
]);
type Plan = z.output<typeof plan>;
const draft = z.strictObject({ procedureId: z.guid(), accountCode: words(1, 100), side: z.enum(['DEBIT', 'CREDIT']), plan, tolerable: amount,
  objective: words(5, 1000), rationale: words(5, 2000) });
const confirmed = draft.extend({ digest: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.literal(true) });
const results = z.strictObject({ reviewed: z.literal(true), results: z.array(z.strictObject({ itemId: z.guid(), revision: z.number().int().nonnegative(), deviation: z.boolean(),
  auditedAmount: z.string().trim().regex(/^-?\d{1,14}(\.\d{1,6})?$/).nullable(), workPerformed: words(5, 4000), evidenceReference: words(1, 1000) })
  .refine(row => row.deviation || row.auditedAmount === null)).min(1).max(500) });
const decision = z.strictObject({ decision: z.enum(['ACCEPTED', 'RETURNED', 'WITHDRAWN']), basis: z.string().regex(/^[a-f0-9]{64}$/), comment: words(5, 2000), reviewed: z.literal(true) });

const invalid = (message: string) => new UiError(400, 'request.invalid', message);
const refused = (message: string) => new UiError(400, 'gate.blocked', message);
const changed = (message: string) => new UiError(400, 'revision.stale', message);
const parse = <T>(schema: z.ZodType<T>, body: unknown, message: string) => { const read = schema.safeParse(body); if (!read.success) throw invalid(message); return read.data; };
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const enginePlan = (value: Plan): SamplePlan => value.method === 'MONETARY_UNIT' ? { method: value.method, interval: toMicro(value.interval) } : value.method === 'SYSTEMATIC' ? value
  : { method: value.method, strata: value.strata.map(stratum => ({ ...stratum, from: toMicro(stratum.from), below: stratum.below === null ? null : toMicro(stratum.below) })) };

/** The accepted ledger of the year under audit. A ledger that is accepted later replaces it, and samples of the earlier one stay on record. */
async function currentLedger(tx: Tx, scope: Scope, periodEnd: string) {
  const [row] = await tx.$queryRaw<{ batchId: string }[]>`SELECT d."batchId" FROM "ClientLedgerDecision" d JOIN "ClientReportingPeriod" p ON p.id = d."periodId" AND p."firmId" = d."firmId"
    WHERE (d."firmId", d."clientId", d."engagementId") = (${scope.firmId}::uuid, ${scope.clientId}::uuid, ${scope.engagementId}::uuid) AND p."endDate" = ${periodEnd}::date
    ORDER BY d.generation DESC LIMIT 1`;
  return row?.batchId ?? null;
}

async function population(tx: Tx, batchId: string, accountCode: string) {
  const rows = await tx.$queryRaw<{ id: string; amount: string }[]>`SELECT l.id, l."functionalAmount"::text AS amount FROM "ClientLedgerLine" l
    JOIN "ClientLedgerJournal" j ON j."batchId" = l."batchId" AND j.id = l."journalId" WHERE l."batchId" = ${batchId}::uuid AND l."accountCode" = ${accountCode}
    ORDER BY j."postingDate", j."stableJournalId" COLLATE "C", l."stableLineId" COLLATE "C", l.id LIMIT ${MOST_ENTRIES + 1}`;
  if (rows.length > MOST_ENTRIES) throw refused('This account has more entries than one sample can cover.');
  const units: Unit[] = rows.map(row => ({ id: row.id, amount: toMicro(row.amount) }));
  return { units, digest: sha256(rows.map(row => [row.id, row.amount])) };
}

type Draft = z.output<typeof draft>;
async function draw(tx: Tx, context: Context, input: Draft) {
  const batchId = await currentLedger(tx, context.scope, context.periodEnd);
  if (!batchId) throw refused('A sample needs the general ledger of this year. Import it and let somebody else accept it.');
  const procedure = await tx.auditWorkprogramProcedure.findFirst({ where: { ...context.scope, id: input.procedureId },
    select: { id: true, events: { orderBy: { revision: 'desc' }, take: 1, select: { applicability: true, status: true } } } });
  const last = procedure?.events[0];
  if (!procedure || last?.applicability === 'NOT_APPLICABLE') throw refused('Choose a procedure that applies to this audit.');
  if (last && ['SUBMITTED', 'REVIEWED'].includes(last.status)) throw refused('This procedure is submitted already. The reviewer returns it before its sample changes.');
  const { units, digest: populationDigest } = await population(tx, batchId, input.accountCode);
  // Drawing the same plan again gives the same sample, so nobody can draw until a convenient one appears.
  const seed = sampleSeed(context.scope.engagementId, populationDigest, input.accountCode, input.side, input.procedureId, JSON.stringify(input.plan));
  let selection: Selection;
  try { selection = drawSample(units, input.side, enginePlan(input.plan), seed); }
  catch (error) { throw error instanceof SamplePlanError ? refused(error.message) : error; }
  if (selection.items.length > MOST_ITEMS) throw refused(`The plan selects ${selection.items.length} entries. The most for one sample is ${MOST_ITEMS}.`);
  return { batchId, populationDigest, selection, digest: sha256([batchId, populationDigest, input, seed]) };
}

const selectionView = (selection: Selection) => ({
  populationCount: selection.populationCount, eligibleCount: selection.eligibleCount, eligibleTotal: decimalText(selection.eligibleTotal),
  oppositeCount: selection.opposite.count, oppositeTotal: decimalText(selection.opposite.total), zeroCount: selection.zero, start: selection.start,
  selectedCount: selection.items.length, selectedTotal: decimalText(selection.items.reduce((total, item) => total + item.amount, 0n)),
  strata: selection.strata.map(row => ({ ...row, total: decimalText(row.total) })),
});

/** The entry as the auditor finds it in the client's ledger. */
async function entries(tx: Tx, ids: string[]) {
  const rows = await tx.clientLedgerLine.findMany({ where: { id: { in: ids } }, select: { id: true, partyIdentifier: true,
    journal: { select: { stableJournalId: true, documentNumber: true, postingDate: true } } } });
  return new Map(rows.map(row => [row.id, { journal: row.journal.stableJournalId, document: row.journal.documentNumber, party: row.partyIdentifier,
    postingDate: row.journal.postingDate.toISOString().slice(0, 10) }]));
}

const writer = (context: Context) => {
  if (!context.prepare) throw denied();
  if (context.obstacle) throw refused(context.obstacle);
  if (!['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL'].includes(context.stage)) throw refused('Samples are drawn and tested once fieldwork has started.');
};

export function previewSample(actor: Actor, engagementId: string, body: unknown) {
  const input = parse(draft, body, 'Fill in every field. Amounts have at most six decimals.');
  return completionRead(actor, engagementId, async (tx, context) => {
    writer(context);
    const drawn = await draw(tx, context, input), shown = drawn.selection.items.slice(0, 100), found = await entries(tx, shown.map(item => item.id));
    return { digest: drawn.digest, ...selectionView(drawn.selection),
      items: shown.map(item => ({ ...found.get(item.id)!, amount: decimalText(item.amount), stratum: item.stratum, reason: item.reason })) };
  });
}

export function createSample(actor: Actor, engagementId: string, body: unknown) {
  const { digest, reviewed: _, ...input } = parse(confirmed, body, 'Read the preview and confirm it.');
  return completionWrite(actor, engagementId, async (tx, context) => {
    writer(context);
    if (await tx.auditSample.count({ where: context.scope }) >= MOST_SAMPLES) throw refused('This engagement has the most samples it can hold.');
    const drawn = await draw(tx, context, input), id = randomUUID();
    if (drawn.digest !== digest) throw changed('The ledger or the plan changed after the preview. Read the new preview.');
    const same = await tx.auditSample.findFirst({ where: { ...context.scope, populationDigest: drawn.populationDigest, procedureId: input.procedureId, accountCode: input.accountCode,
      side: input.side, plan: { equals: input.plan }, decisions: { none: { decision: 'WITHDRAWN' } } }, select: { id: true } });
    if (same) throw refused('This sample exists already.');
    await tx.auditSample.create({ data: { ...context.scope, id, procedureId: input.procedureId, batchId: drawn.batchId, accountCode: input.accountCode, side: input.side, method: input.plan.method,
      plan: input.plan, objective: input.objective, rationale: input.rationale, tolerable: input.tolerable, populationDigest: drawn.populationDigest,
      selection: { ...selectionView(drawn.selection), seed: drawn.selection.seed }, createdBy: actor.userId } });
    await tx.auditSampleItem.createMany({ data: drawn.selection.items.map((item, index) => ({ ...context.scope, id: randomUUID(), sampleId: id, ordinal: index + 1, ledgerLineId: item.id,
      amount: decimalText(item.amount), stratum: item.stratum, reason: item.reason })) });
    await audit(tx, context.scope, actor, 'AUDIT_SAMPLE_DRAWN', id, { method: input.plan.method, accountCode: input.accountCode, items: drawn.selection.items.length, populationDigest: drawn.populationDigest });
    return { value: id };
  });
}

const audit = (tx: Tx, scope: Scope, actor: Actor, action: string, resourceId: string, payload: Prisma.InputJsonObject) =>
  tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId, action, resourceType: 'AuditSample', resourceId, payload } });

const latestResult = { results: { orderBy: { revision: 'desc' }, take: 1 } } as const;
const withState = { items: { orderBy: { ordinal: 'asc' }, include: latestResult }, decisions: { orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }] },
  procedure: { select: { procedureCode: true, title: true } } } satisfies Prisma.AuditSampleInclude;
type Loaded = Prisma.AuditSampleGetPayload<{ include: typeof withState }>;

/** What the reviewer reads: every item with its newest result. */
const basisOf = (sample: Loaded) => sha256([sample.id, sample.items.map(item => [item.id, item.results[0]?.id ?? null])]);
function stateOf(sample: Loaded, ledger: string | null) {
  const basis = basisOf(sample), last = sample.decisions[0], untested = sample.items.filter(item => !item.results.length).length;
  const status = last?.decision === 'WITHDRAWN' ? 'WITHDRAWN' : untested ? 'TESTING' : last?.basis === basis ? last.decision : 'TO_REVIEW';
  return { basis, untested, status, replaced: sample.batchId !== ledger };
}

function sampleView(sample: Loaded, ledger: string | null) {
  const { basis, ...state } = stateOf(sample, ledger), read = sample.plan as Plan;
  const tested = sample.items.flatMap(item => { const [result] = item.results; return result ? [{ amount: toMicro(item.amount.toFixed(6)), stratum: item.stratum, deviation: result.deviation,
    audited: result.auditedAmount === null ? null : toMicro(result.auditedAmount.toFixed(6)) }] : []; });
  const selection = sample.selection as ReturnType<typeof selectionView>;
  const evaluation = evaluateSample(enginePlan(read), toMicro(selection.eligibleTotal), tested);
  return { id: sample.id, ...state, basis, procedureCode: sample.procedure.procedureCode, procedureTitle: sample.procedure.title, accountCode: sample.accountCode, side: sample.side, plan: read,
    objective: sample.objective, rationale: sample.rationale, tolerable: decimalText(toMicro(sample.tolerable.toFixed(6))), createdAt: sample.createdAt.toISOString(), selection,
    // A projection says something only when every selected entry was tested.
    evaluation: { ...evaluation, known: decimalText(evaluation.known), projected: state.untested || evaluation.projected === null ? null : decimalText(evaluation.projected) } };
}

export function listSamples(actor: Actor, engagementId: string) {
  return completionRead(actor, engagementId, async (tx, context) => {
    const { scope } = context, batchId = await currentLedger(tx, scope, context.periodEnd);
    const accounts = batchId ? await tx.$queryRaw<{ code: string; name: string | null; debits: number; credits: number; debitTotal: string; creditTotal: string }[]>`
      SELECT l."accountCode" AS code, max(a."accountName") AS name, count(*) FILTER (WHERE l."functionalAmount" > 0)::int AS debits, count(*) FILTER (WHERE l."functionalAmount" < 0)::int AS credits,
        coalesce(sum(l."functionalAmount") FILTER (WHERE l."functionalAmount" > 0), 0)::text AS "debitTotal", coalesce(-sum(l."functionalAmount") FILTER (WHERE l."functionalAmount" < 0), 0)::text AS "creditTotal"
      FROM "ClientLedgerLine" l JOIN "ClientLedgerBatch" b ON b.id = l."batchId" LEFT JOIN "ClientLedgerAccount" a ON a."chartId" = b."chartId" AND a."accountCode" = l."accountCode"
      WHERE l."batchId" = ${batchId}::uuid GROUP BY l."accountCode" ORDER BY l."accountCode" LIMIT 2000` : [];
    const adoption = await tx.auditWorkprogramAdoption.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { id: true } });
    const procedures = adoption ? await tx.auditWorkprogramProcedure.findMany({ where: { ...scope, adoptionId: adoption.id }, orderBy: { ordinal: 'asc' },
      select: { id: true, procedureCode: true, title: true, events: { orderBy: { revision: 'desc' }, take: 1, select: { applicability: true, status: true } } } }) : [];
    const samples = await tx.auditSample.findMany({ where: scope, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: MOST_SAMPLES, include: withState });
    // The tolerable error of the approved materiality is the usual limit. The auditor may choose a lower one.
    const planning = context.obstacle ? null : await supplementalPlanning(tx, context);
    const materiality = planning && await tx.materialityAssessment.findUnique({ where: { id: planning.assessmentId }, select: { tolerableError: true } });
    return { engagementId, currency: context.currency, hasLedger: batchId !== null, obstacle: context.obstacle,
      canPrepare: context.prepare && !context.obstacle && ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL'].includes(context.stage),
      tolerableError: materiality ? decimalText(toMicro(materiality.tolerableError.toFixed(6))) : null, accounts: accounts.map(row => ({ ...row, debitTotal: decimalText(toMicro(row.debitTotal)), creditTotal: decimalText(toMicro(row.creditTotal)) })),
      procedures: procedures.filter(row => { const last = row.events[0]; return last?.applicability !== 'NOT_APPLICABLE' && !['SUBMITTED', 'REVIEWED'].includes(last?.status ?? 'OPEN'); })
        .map(row => ({ id: row.id, code: row.procedureCode, title: row.title })),
      samples: samples.map(sample => sampleView(sample, batchId)) };
  }, { allowPostReleaseRead: true });
}

async function loadSample(tx: Tx, scope: Scope, sampleId: string) {
  const sample = z.guid().safeParse(sampleId).success ? await tx.auditSample.findFirst({ where: { ...scope, id: sampleId }, include: withState }) : null;
  if (!sample) throw denied();
  return sample;
}
const ownWork = async (tx: Tx, sample: Loaded, userId: string) => sample.createdBy === userId ||
  !!await tx.auditSampleResult.findFirst({ where: { testedBy: userId, item: { sampleId: sample.id } }, select: { id: true } });

export function sampleDetail(actor: Actor, engagementId: string, sampleId: string) {
  return completionRead(actor, engagementId, async (tx, context) => {
    const { scope } = context, sample = await loadSample(tx, scope, sampleId), view = sampleView(sample, await currentLedger(tx, scope, context.periodEnd));
    const found = await entries(tx, sample.items.map(item => item.ledgerLineId));
    const people = new Map((await tx.user.findMany({ where: { id: { in: [sample.createdBy, ...sample.items.flatMap(item => item.results.map(result => result.testedBy)), ...sample.decisions.map(row => row.decidedBy)] } },
      select: { id: true, displayName: true, email: true } })).map(user => [user.id, user.displayName ?? user.email]));
    const open = view.status !== 'WITHDRAWN' && !context.obstacle;
    return { ...view, currency: context.currency, createdBy: people.get(sample.createdBy) ?? null, canTest: open && context.prepare && context.stage !== 'PORTAL_ACTIVE_PLANNING',
      canDecide: open && context.review && !await ownWork(tx, sample, actor.userId),
      items: sample.items.map(item => { const [result] = item.results; return { id: item.id, ordinal: item.ordinal, ...found.get(item.ledgerLineId)!, amount: decimalText(toMicro(item.amount.toFixed(6))), stratum: item.stratum,
        reason: item.reason, revision: result?.revision ?? 0, result: result ? { deviation: result.deviation, auditedAmount: result.auditedAmount === null ? null : decimalText(toMicro(result.auditedAmount.toFixed(6))),
          workPerformed: result.workPerformed, evidenceReference: result.evidenceReference, testedBy: people.get(result.testedBy) ?? null, testedAt: result.testedAt.toISOString() } : null }; }),
      decisions: sample.decisions.map(row => ({ decision: row.decision, comment: row.comment, decidedBy: people.get(row.decidedBy) ?? null, decidedAt: row.decidedAt.toISOString() })) };
  }, { allowPostReleaseRead: true });
}

export function recordSampleResults(actor: Actor, engagementId: string, sampleId: string, body: unknown) {
  const input = parse(results, body, 'Describe the work and the evidence for each entry. An audited amount belongs to an exception.');
  if (new Set(input.results.map(row => row.itemId)).size !== input.results.length) throw invalid('An entry appears twice.');
  return completionWrite(actor, engagementId, async (tx, context) => {
    writer(context);
    const sample = await loadSample(tx, context.scope, sampleId), items = new Map(sample.items.map(item => [item.id, item]));
    if (stateOf(sample, null).status === 'WITHDRAWN') throw refused('This sample was withdrawn.');
    const last = await tx.auditWorkprogramProcedureEvent.findFirst({ where: { ...context.scope, procedureId: sample.procedureId }, orderBy: { revision: 'desc' }, select: { status: true } });
    if (last && ['SUBMITTED', 'REVIEWED'].includes(last.status)) throw refused('This procedure is submitted already. The reviewer returns it before its results change.');
    for (const row of input.results) {
      const item = items.get(row.itemId);
      if (!item) throw denied();
      if ((item.results[0]?.revision ?? 0) !== row.revision) throw changed('Somebody else recorded a result meanwhile. Refresh the page.');
      if (row.auditedAmount !== null && toMicro(row.auditedAmount) === toMicro(item.amount.toFixed(6))) throw invalid('The audited amount equals the ledger, so there is no difference in the amount. Leave it empty.');
    }
    await tx.auditSampleResult.createMany({ data: input.results.map(row => ({ ...context.scope, id: randomUUID(), itemId: row.itemId, revision: row.revision + 1, deviation: row.deviation,
      auditedAmount: row.auditedAmount, workPerformed: row.workPerformed, evidenceReference: row.evidenceReference, testedBy: actor.userId })) });
    await audit(tx, context.scope, actor, 'AUDIT_SAMPLE_TESTED', sampleId, { items: input.results.length, exceptions: input.results.filter(row => row.deviation).length });
    return { value: true };
  });
}

export function decideSample(actor: Actor, engagementId: string, sampleId: string, body: unknown) {
  const input = parse(decision, body, 'Choose a decision and give your reason.');
  return completionWrite(actor, engagementId, async (tx, context) => {
    if (!context.review) throw denied();
    if (context.obstacle) throw refused(context.obstacle);
    const sample = await loadSample(tx, context.scope, sampleId), state = stateOf(sample, null);
    if (state.status === 'WITHDRAWN') throw refused('This sample was withdrawn.');
    if (await ownWork(tx, sample, actor.userId)) throw refused('You drew or tested this sample, so somebody else reviews it.');
    if (state.basis !== input.basis) throw changed('Results were added after you opened the sample. Read them first.');
    if (input.decision !== 'WITHDRAWN' && state.untested) throw refused(`${state.untested} entries are not tested yet.`);
    // Also an exception that was corrected later: what a sample found never disappears with it.
    if (input.decision === 'WITHDRAWN' && await tx.auditSampleResult.findFirst({ where: { deviation: true, item: { sampleId } }, select: { id: true } }))
      throw refused('This sample found exceptions, so it stays. Draw a second one if more work is needed.');
    await tx.auditSampleDecision.create({ data: { ...context.scope, id: randomUUID(), sampleId, decision: input.decision, basis: input.basis, comment: input.comment, decidedBy: actor.userId } });
    await audit(tx, context.scope, actor, `AUDIT_SAMPLE_${input.decision}`, sampleId, { basis: input.basis });
    return { value: true };
  });
}

/** What each sample found, for the review memorandum. */
export async function sampleSummaries(tx: Tx, scope: Scope) {
  const samples = await tx.auditSample.findMany({ where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: withState });
  return samples.map(sample => { const { status, procedureCode, accountCode, tolerable, evaluation } = sampleView(sample, null);
    return { status, procedureCode, accountCode, tolerable, deviations: evaluation.deviations, known: evaluation.known, projected: evaluation.projected }; });
}

/** Why a procedure cannot be submitted, or accepted, because of its samples. */
export async function sampleObstacle(tx: Tx, scope: Scope, procedureId: string, step: 'SUBMIT' | 'ACCEPT') {
  const samples = await tx.auditSample.findMany({ where: { ...scope, procedureId }, include: withState });
  if (!samples.length) return null;
  const { periodEnd } = await tx.engagement.findUniqueOrThrow({ where: { id: scope.engagementId }, select: { periodEnd: true } });
  const ledger = periodEnd && await currentLedger(tx, scope, periodEnd.toISOString().slice(0, 10));
  const open = samples.map(sample => stateOf(sample, ledger)).filter(state => state.status !== 'WITHDRAWN');
  if (!open.length) return null;
  const current = open.filter(state => !state.replaced), untested = current.reduce((total, state) => total + state.untested, 0);
  if (!current.length) return 'The general ledger was replaced after the sample of this procedure. Draw a new sample.';
  if (untested) return `${untested} selected ledger entries of this procedure are not tested yet.`;
  if (step === 'ACCEPT' && current.some(state => state.status !== 'ACCEPTED')) return 'Review the sample of this procedure first.';
  return null;
}

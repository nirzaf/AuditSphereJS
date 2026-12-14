import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { Capability } from '../../platform/authorization.js';
import { clientAcceptanceAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { acceptanceQuestionBanks, type AcceptanceQuestion } from './acceptance-questions.js';
import {
  answerMap, bankFor, evaluate, isAdverse, normalizeBoolean, parseRuleDocument, ruleSetCovers, summarize,
  type AcceptanceBlocker, type AcceptancePath, type AnswerState, type ChecklistAnswer, type ChecklistItem, type EvaluationSummary,
  type ScoringRuleDocument,
} from './acceptance-rules.js';

/**
 * Client acceptance (source AcceptanceChecklistService and AcceptanceWorkspaceQuery; docs/parity C06, D-P9):
 * GET /api/ui/clients/{id}/acceptance, POST .../acceptance/answers/{code}, .../acceptance/reviews,
 * .../acceptance/reviews/{reviewId} and .../acceptance/continuance, in the source wire shape.
 *
 * The path is derived from stored decisions only: no prior accepted decision means the full CE
 * onboarding bank, otherwise the RV continuance delta bank. Answers, reviews and decisions are
 * append-only evidence; a recorded decision makes its generation's evaluation immutable.
 */
type Client = Prisma.TransactionClient | typeof db;
type Decision = Prisma.ClientAcceptanceDecisionGetPayload<object>;
type Clearance = Prisma.ClientAcceptanceClearanceGetPayload<object>;

const ACCEPTED = ['Accepted', 'AcceptedWithConditions'];
const COUNTER = /^\d{1,19}$/;
const MAX_COUNTER = 9223372036854775807n;

export type AcceptanceChecklist = {
  clientId: string; generation: bigint; path: AcceptancePath; priorDecision: Decision | null; currentDecision: Decision | null;
  questions: readonly AcceptanceQuestion[]; items: ChecklistItem[]; clearances: Clearance[]; blockers: AcceptanceBlocker[];
  evaluation: EvaluationSummary; ready: boolean;
};
export type ApprovedScoringRules = { rules: ScoringRuleDocument; version: string; revisionId: string };

const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
const trimmed = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const optionalText = (value: unknown): value is string | null | undefined => value === undefined || value === null || typeof value === 'string';
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

/** The source's long.TryParse(NumberStyles.None): digits only, no sign or space, within Int64. */
export function counter(value: unknown, minimum: bigint): bigint | null {
  if (typeof value !== 'string' || !COUNTER.test(value)) return null;
  const parsed = BigInt(value);
  return parsed >= minimum && parsed <= MAX_COUNTER ? parsed : null;
}

const authority = (actor: StaffSessionActor, capability: Capability, clientId: string | null, client: Client = db) =>
  clientAcceptanceAuthority(actor, capability, clientId, new Date(), client);
async function activeStaff(client: Client, userId: string) {
  return (await client.user.findUnique({ where: { id: userId }, select: { active: true } }))?.active === true;
}
const lockClient = (tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string) =>
  tx.$queryRaw<{ inputGeneration: bigint }[]>`SELECT "inputGeneration" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;

/** The latest approved firm rule revision for one bank and template version, or null (source LoadApprovedAsync). */
export async function approvedScoringRules(client: Client, firmId: string, questions: readonly AcceptanceQuestion[]): Promise<ApprovedScoringRules | null> {
  const banks = new Set(questions.map(q => `${q.bank}\u0000${q.templateVersion}`));
  if (banks.size !== 1) return null;
  const { bank, templateVersion } = questions[0]!;
  const latest = await client.acceptanceScoringRuleSetDecision.findFirst({
    where: { firmId, revision: { bank, templateVersion } },
    orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
    select: { decision: true, revision: { select: { id: true, bank: true, templateVersion: true, revision: true, rulesJson: true, rulesSha256: true } } },
  });
  if (!latest || latest.decision !== 'APPROVE' || sha256(latest.revision.rulesJson) !== latest.revision.rulesSha256) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(latest.revision.rulesJson); } catch { return null; }
  const rules = parseRuleDocument(parsed);
  if (!rules || !ruleSetCovers(questions, rules)) return null;
  const revision = latest.revision;
  return { rules, version: `${revision.bank}:${revision.templateVersion}:r${revision.revision}`, revisionId: revision.id };
}

/** Reads the checklist from stored records only (source LoadAsync). */
export async function loadChecklist(client: Client, firmId: string, clientId: string, engagementId: string | null, generation: bigint,
  serviceRoute: string | null = null, opportunityId: string | null = null): Promise<AcceptanceChecklist> {
  const priorWhere: Prisma.ClientAcceptanceDecisionWhereInput = {
    firmId, clientId, decision: { in: ACCEPTED },
    ...(serviceRoute ? { serviceRoute } : {}),
    OR: opportunityId
      ? [{ generation: { lt: generation } }, { generation, OR: [{ opportunityId: null }, { opportunityId: { not: opportunityId } }] }]
      : engagementId
        ? [{ generation: { lt: generation } }, { generation, OR: [{ engagementId: null }, { engagementId: { not: engagementId } }] }]
        : [{ generation: { lt: generation } }],
  };
  const prior = await client.clientAcceptanceDecision.findFirst({ where: priorWhere, orderBy: [{ generation: 'desc' }, { decidedAt: { sort: 'desc', nulls: 'last' } }] });
  const path: AcceptancePath = prior ? 'CONTINUANCE' : 'NEW_CLIENT';
  const bank = bankFor(path);
  const questions = acceptanceQuestionBanks[bank];

  type Row = { questionCode: string; answer: string; answerState: string; applicabilityReason: string | null; evidenceReference: string | null;
    revision: bigint; answeredAt: Date; answeredByUserId: string; bank: string };
  const [current, previous] = await Promise.all([
    client.$queryRaw<Row[]>`SELECT DISTINCT ON ("questionCode") "questionCode", answer, "answerState", "applicabilityReason", "evidenceReference", revision, "answeredAt", "answeredByUserId", bank
      FROM "ClientAcceptanceResponse" WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid AND bank = ${bank} AND generation = ${generation}
      ORDER BY "questionCode", revision DESC`,
    client.$queryRaw<Row[]>`SELECT DISTINCT ON ("questionCode") "questionCode", answer, "answerState", "applicabilityReason", "evidenceReference", revision, "answeredAt", "answeredByUserId", bank
      FROM "ClientAcceptanceResponse" WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid AND bank = ${bank} AND generation < ${generation}
      ORDER BY "questionCode", revision DESC`,
  ]);
  const authors = [...new Set(current.map(r => r.answeredByUserId))];
  const names = new Map((authors.length ? await client.user.findMany({ where: { id: { in: authors } }, select: { id: true, displayName: true } }) : [])
    .map(u => [u.id, u.displayName]));
  const toAnswer = (r: Row): ChecklistAnswer => ({
    bank, code: r.questionCode, answer: r.answerState === 'ANSWERED' ? r.answer : null, evidenceReference: r.evidenceReference,
    answeredAt: r.answeredAt, revision: Number(r.revision), state: r.answerState as AnswerState, applicabilityReason: r.applicabilityReason,
  });
  const currentByCode = new Map(current.map(r => [r.questionCode, r]));
  const previousByCode = new Map(previous.map(r => [r.questionCode, r]));
  const answers = answerMap(current.map(toAnswer));

  // Only the newest review per area gates the decision; earlier reviews of the area are history.
  const latestByArea = await client.$queryRaw<{ id: string }[]>`SELECT DISTINCT ON (area) id FROM "ClientAcceptanceClearance"
    WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid AND "engagementId" IS NOT DISTINCT FROM ${engagementId}::uuid
    ORDER BY area, "createdAt" DESC, id DESC`;
  const stored = latestByArea.length ? await client.clientAcceptanceClearance.findMany({
    where: { id: { in: latestByArea.map(x => x.id) } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  }) : [];
  const seen = new Set<string>();
  const clearances = stored.filter(c => { const key = c.area.toUpperCase(); if (seen.has(key)) return false; seen.add(key); return true; });
  const blockers = evaluate(questions, answers,
    clearances.map(c => ({ area: c.area, status: c.status, evidenceReference: c.evidenceReference, clearedAt: c.clearedAt })));
  const items: ChecklistItem[] = questions.map(question => {
    const row = currentByCode.get(question.code);
    const answer = row ? toAnswer(row) : null;
    const old = previousByCode.get(question.code);
    return { question, answer, priorAnswer: old ? toAnswer(old) : null, adverse: isAdverse(question, answer),
      answeredBy: row ? names.get(row.answeredByUserId) ?? null : null };
  });
  const currentDecision = await client.clientAcceptanceDecision.findFirst({
    where: { firmId, clientId, engagementId, opportunityId, generation, decision: { not: 'Pending' }, ...(serviceRoute ? { serviceRoute } : {}) },
    orderBy: { decidedAt: { sort: 'desc', nulls: 'last' } },
  });
  const approved = await approvedScoringRules(client, firmId, questions);
  const evaluation = summarize(questions, items, blockers, approved?.rules ?? null, approved?.version ?? null, approved?.revisionId ?? null);
  return { clientId, generation, path, priorDecision: prior, currentDecision, questions, items, clearances, blockers, evaluation, ready: blockers.length === 0 };
}

async function continuanceRecorded(client: Client, pending: Decision): Promise<boolean> {
  return (await client.clientAcceptanceDecision.count({
    where: {
      firmId: pending.firmId, clientId: pending.clientId, generation: pending.generation, serviceRoute: pending.serviceRoute,
      decision: { not: 'Pending' },
      ...(pending.opportunityId ? { opportunityId: pending.opportunityId } : pending.engagementId ? { engagementId: pending.engagementId } : {}),
    },
  })) > 0;
}

/** Exactly one open continuance answers this context (source HasCurrentContinuanceAsync). */
export async function hasCurrentContinuance(client: Client, firmId: string, clientId: string, generation: bigint, serviceRoute: string | null,
  opportunityId: string | null = null, engagementId: string | null = null): Promise<boolean> {
  if (generation < 1n || (opportunityId && engagementId)) return false;
  const pending = await client.clientAcceptanceDecision.findMany({
    where: {
      firmId, clientId, generation, decision: 'Pending', ...(serviceRoute ? { serviceRoute } : {}),
      ...(opportunityId ? { opportunityId, engagementId: null }
        : engagementId ? { opportunityId: null, OR: [{ engagementId }, { engagementId: null }] }
          : { opportunityId: null, engagementId: null }),
    },
    take: 3,
  });
  if (pending.length > 2) return false;
  let open = 0;
  for (const row of pending) if (!(await continuanceRecorded(client, row))) open++;
  return open === 1;
}

/** Any continuance of this generation still awaits its decision (source HasOpenContinuanceAsync). */
export async function hasOpenContinuance(client: Client, firmId: string, clientId: string, generation: bigint): Promise<boolean> {
  if (generation < 1n) return true;
  const pending = await client.clientAcceptanceDecision.findMany({ where: { firmId, clientId, generation, decision: 'Pending' }, take: 3 });
  if (pending.length > 2) return true;
  for (const row of pending) if (!(await continuanceRecorded(client, row))) return true;
  return false;
}

const clearanceView = (c: Clearance) => ({
  id: c.id, area: c.area, specialist: c.specialistName, status: c.status, evidence: c.evidenceReference, conditions: c.conditions,
  createdAt: c.createdAt.toISOString(), clearedAt: c.clearedAt ? c.clearedAt.toISOString() : null,
});
export const evaluationView = (e: EvaluationSummary) => ({
  status: e.status, score: e.score === null ? null : Number(e.score.toString()), ruleSetVersion: e.ruleSetVersion,
  ruleSetRevisionId: e.ruleSetRevisionId, reasons: e.reasons, risks: e.risks, unansweredQuestions: e.unansweredQuestions, missingEvidence: e.missingEvidence,
});

/** The source AcceptanceWorkspace view for a loaded checklist and the actor's authority. */
export async function checklistView(actor: StaffSessionActor, c: AcceptanceChecklist, context: { serviceRoute?: string | null; opportunityId?: string | null; engagementId?: string | null } = {}) {
  const serviceRoute = context.serviceRoute ?? null, opportunityId = context.opportunityId ?? null, engagementId = context.engagementId ?? null;
  const currentContinuance = c.path !== 'CONTINUANCE' ||
    await hasCurrentContinuance(db, actor.firmId, c.clientId, c.generation, serviceRoute, opportunityId, engagementId);
  const [editor, reviewer, partner, manageScoring, approveScoring, open] = await Promise.all([
    authority(actor, 'FIELDWORK_WRITE', c.clientId), authority(actor, 'RISK_MANAGE', c.clientId), authority(actor, 'RISK_PARTNER_CLEAR', c.clientId),
    authority(actor, 'RISK_MANAGE', null), authority(actor, 'RISK_PARTNER_CLEAR', null), hasOpenContinuance(db, actor.firmId, c.clientId, c.generation),
  ]);
  const current = c.currentDecision, prior = c.priorDecision;
  const canStartContinuance = reviewer && !open && (
    (current !== null && ACCEPTED.includes(current.decision) && (serviceRoute === null || current.serviceRoute === serviceRoute) &&
      (opportunityId === null || current.opportunityId !== opportunityId) && (engagementId === null || current.engagementId !== engagementId)) ||
    (current === null && prior !== null && ACCEPTED.includes(prior.decision) && (serviceRoute === null || prior.serviceRoute === serviceRoute)));
  return {
    clientId: c.clientId, generation: c.generation.toString(), path: c.path,
    currentDecision: current?.decision ?? null, priorDecision: prior?.decision ?? null, ready: c.ready,
    canEdit: current === null && currentContinuance && editor,
    canReview: reviewer && current === null && currentContinuance,
    canDecide: partner && current === null && currentContinuance,
    canStartContinuance,
    questions: c.items.map(i => ({
      code: i.question.code, section: i.question.section, prompt: i.question.prompt, category: i.question.category, answerType: i.question.answerType,
      templateVersion: i.question.templateVersion, requiresEvidence: i.question.requiresEvidence, escalatesOnChange: i.question.escalatesOnChange,
      adverse: i.adverse, answer: i.answer?.answer ?? null, evidence: i.answer?.evidenceReference ?? null, revision: String(i.answer?.revision ?? 0),
      priorAnswer: i.priorAnswer?.answer ?? null, priorEvidence: i.priorAnswer?.evidenceReference ?? null, answeredBy: i.answeredBy,
      answerState: i.answer?.state ?? 'UNANSWERED', applicabilityReason: i.answer?.applicabilityReason ?? null,
    })),
    clearances: c.clearances.map(clearanceView),
    blockers: c.blockers.map(b => ({ kind: b.kind, message: b.message, questionCode: b.questionCode })),
    evaluation: evaluationView(c.evaluation),
    canManageScoring: manageScoring, canApproveScoring: approveScoring,
  };
}

/** GET /clients/{id}/acceptance (source AcceptanceWorkspaceQuery.GetAsync with no context). */
export async function clientAcceptanceWorkspace(actor: StaffSessionActor, clientId: string) {
  if (!(await authority(actor, 'ENGAGEMENT_READ', clientId))) throw new UiError(403, 'scope.denied');
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { inputGeneration: true } });
  if (!client) throw new UiError(403, 'gate.blocked');
  const checklist = await loadChecklist(db, actor.firmId, clientId, null, client.inputGeneration);
  const view = await checklistView(actor, checklist);
  const after = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { inputGeneration: true } });
  if (!(await authority(actor, 'ENGAGEMENT_READ', clientId))) throw new UiError(403, 'scope.denied');
  if (!after || after.inputGeneration !== client.inputGeneration) throw new UiError(403, 'generation.stale');
  return view;
}

type Guarded<T> = (tx: Prisma.TransactionClient, generation: bigint) => Promise<T>;
/** Locks the client row, re-checks the actor's authority inside the transaction, then runs the command. */
async function guarded<T>(actor: StaffSessionActor, clientId: string, capability: Capability, run: Guarded<T>): Promise<T> {
  if (!(await authority(actor, capability, clientId))) throw refuse('scope.denied');
  return db.$transaction(async tx => {
    const [row] = await lockClient(tx, actor, clientId);
    if (!row) throw refuse('gate.blocked');
    if (!(await activeStaff(tx, actor.userId)) || !(await authority(actor, capability, clientId, tx))) throw refuse('scope.denied');
    const result = await run(tx, row.inputGeneration);
    if (!(await authority(actor, capability, clientId, tx))) throw refuse('scope.denied');
    return result;
  });
}

function body(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new UiError(400, 'request.invalid');
  return payload as Record<string, unknown>;
}

/** POST /clients/{id}/acceptance/answers/{code} (source RecordAnswerAsync). Success has no body. */
export async function recordClientAcceptanceAnswer(actor: StaffSessionActor, clientId: string, questionCode: string, payload: unknown): Promise<void> {
  const input = body(payload);
  const expectedGeneration = counter(input['generation'], 1n), expectedRevision = counter(input['revision'], 0n);
  const fields = ['answer', 'evidence', 'answerState', 'applicabilityReason', 'serviceRoute'] as const;
  if (expectedGeneration === null || expectedRevision === null || !fields.every(k => optionalText(input[k])) ||
      !(input['opportunityId'] === undefined || input['opportunityId'] === null || typeof input['opportunityId'] === 'string'))
    throw new UiError(400, 'request.invalid');
  const opportunityRaw = input['opportunityId'] as string | null | undefined;
  if (opportunityRaw && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(opportunityRaw)) throw new UiError(400, 'request.invalid');
  const opportunityId = opportunityRaw ? opportunityRaw.toLowerCase() : null;
  const serviceRoute = trimmed(input['serviceRoute']) ? (input['serviceRoute'] as string) : null;
  if (opportunityId === '00000000-0000-0000-0000-000000000000' || (opportunityId !== null) !== (serviceRoute !== null)) throw refuse('acceptance.invalid');
  const evidence = trimmed(input['evidence']);
  if (evidence !== null && evidence.length > 500) throw refuse('acceptance.invalid');
  const state = (trimmed(input['answerState']) ?? 'ANSWERED').toUpperCase();
  const reason = trimmed(input['applicabilityReason']);
  if (reason !== null && reason.length > 2000) throw refuse('acceptance.invalid');

  await guarded(actor, clientId, 'FIELDWORK_WRITE', async (tx, generation) => {
    if (expectedGeneration !== generation) throw refuse('generation.stale');
    const opportunity = opportunityId ? await tx.opportunity.findFirst({
      where: { firmId: actor.firmId, id: opportunityId, acceptanceClientId: clientId, serviceRoute: serviceRoute!,
        entityScopeConfirmedByUserId: { not: null }, entityScopeConfirmedAt: { not: null } },
      select: { id: true, serviceRoute: true },
    }) : null;
    if (opportunityId && !opportunity) throw refuse('scope.denied');
    const checklist = await loadChecklist(tx, actor.firmId, clientId, null, generation, opportunity?.serviceRoute ?? null, opportunity?.id ?? null);
    if (checklist.path === 'CONTINUANCE' &&
        !(await hasCurrentContinuance(tx, actor.firmId, clientId, generation, opportunity?.serviceRoute ?? null, opportunity?.id ?? null)))
      throw refuse('gate.blocked');
    if (checklist.currentDecision) throw refuse('protected-state.denied');
    const code = questionCode.trim().toUpperCase();
    const item = checklist.items.find(x => x.question.code.toUpperCase() === code);
    if (!item) throw refuse('scope.denied'); // a question outside this path is not disclosed
    if (BigInt(item.answer?.revision ?? 0) !== expectedRevision) throw refuse('revision.stale');
    const raw = trimmed(input['answer']);
    let value: string;
    switch (state) {
      case 'ANSWERED':
        value = item.question.answerType === 'BOOLEAN' ? normalizeBoolean(raw) ?? '' : raw ?? '';
        if (value.length === 0 || value.length > 2000 || reason !== null) throw refuse('acceptance.invalid');
        break;
      case 'UNANSWERED':
        if (raw !== null || evidence !== null || reason !== null) throw refuse('acceptance.invalid');
        value = '__UNANSWERED__';
        break;
      case 'NOT_APPLICABLE':
        if (raw !== null || reason === null) throw refuse('acceptance.invalid');
        value = '__NOT_APPLICABLE__';
        break;
      default:
        throw refuse('acceptance.invalid');
    }
    const latest = item.answer;
    if (latest && latest.state === state && latest.answer === (state === 'ANSWERED' ? value : null) &&
        latest.evidenceReference === evidence && latest.applicabilityReason === reason) return; // idempotent
    const top = await tx.clientAcceptanceResponse.aggregate({
      where: { firmId: actor.firmId, clientId, bank: item.question.bank, questionCode: item.question.code }, _max: { revision: true },
    });
    await tx.clientAcceptanceResponse.create({
      data: {
        id: randomUUID(), firmId: actor.firmId, clientId, bank: item.question.bank, questionCode: item.question.code, answer: value,
        answerState: state, applicabilityReason: reason, evidenceReference: evidence, generation, revision: (top._max.revision ?? 0n) + 1n,
        answeredByUserId: actor.userId, answeredAt: new Date(),
      },
    });
  });
}

/** POST /clients/{id}/acceptance/reviews (source RequestClearanceAsync). Idempotent while the area has an open review. */
export async function requestClientAcceptanceReview(actor: StaffSessionActor, clientId: string, payload: unknown): Promise<string> {
  const input = body(payload);
  const expectedGeneration = counter(input['generation'], 1n);
  if (expectedGeneration === null || !optionalText(input['area']) || !optionalText(input['specialist'])) throw new UiError(400, 'request.invalid');
  if (!(await authority(actor, 'FIELDWORK_WRITE', clientId))) throw refuse('scope.denied');
  const area = ((input['area'] as string | null | undefined) ?? '').trim(), name = ((input['specialist'] as string | null | undefined) ?? '').trim();
  if (area.length < 2 || area.length > 100 || name.length < 2 || name.length > 200) throw refuse('acceptance.invalid');
  return guarded(actor, clientId, 'FIELDWORK_WRITE', async (tx, generation) => {
    if (expectedGeneration !== generation) throw refuse('generation.stale');
    if ((await loadChecklist(tx, actor.firmId, clientId, null, generation)).currentDecision) throw refuse('protected-state.denied');
    const open = await tx.clientAcceptanceClearance.findFirst({
      where: { firmId: actor.firmId, clientId, engagementId: null, area, status: { not: 'CLEARED' } }, orderBy: { id: 'asc' }, select: { id: true },
    });
    if (open) return open.id;
    const id = randomUUID();
    await tx.clientAcceptanceClearance.create({
      data: { id, firmId: actor.firmId, clientId, area, specialistName: name, status: 'PENDING', createdAt: new Date() },
    });
    return id;
  });
}

/** POST /clients/{id}/acceptance/reviews/{reviewId} (source RecordReviewAsync / RecordClearanceAsync). */
export async function recordClientAcceptanceReview(actor: StaffSessionActor, clientId: string, reviewId: string, payload: unknown): Promise<void> {
  const input = body(payload);
  const expectedGeneration = counter(input['generation'], 1n);
  if (expectedGeneration === null || !['status', 'evidence', 'conditions', 'expectedStatus'].every(k => optionalText(input[k])) ||
      typeof input['expectedStatus'] !== 'string' || typeof input['status'] !== 'string') throw new UiError(400, 'request.invalid');
  if (!(await db.clientAcceptanceClearance.count({ where: { firmId: actor.firmId, clientId, id: reviewId } }))) throw refuse('scope.denied');
  const status = (input['status'] as string).trim().toUpperCase();
  if (!['CLEARED', 'HOLD', 'CONDITIONS'].includes(status)) throw refuse('acceptance.invalid');
  const evidence = trimmed(input['evidence']), conditions = trimmed(input['conditions']);
  if ((evidence !== null && evidence.length > 500) || (conditions !== null && conditions.length > 2000)) throw refuse('acceptance.invalid');
  if (status === 'CLEARED' && evidence === null) throw refuse('acceptance.invalid');
  if (status === 'CONDITIONS' && conditions === null) throw refuse('acceptance.invalid');
  const expectedStatus = input['expectedStatus'] as string;
  await guarded(actor, clientId, 'RISK_MANAGE', async (tx, generation) => {
    if (expectedGeneration !== generation) throw refuse('generation.stale');
    if ((await loadChecklist(tx, actor.firmId, clientId, null, generation)).currentDecision) throw refuse('protected-state.denied');
    const [review] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "ClientAcceptanceClearance" WHERE id = ${reviewId}::uuid AND "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE`;
    if (!review) throw refuse('scope.denied');
    if (review.status !== expectedStatus) throw refuse('revision.stale');
    if (review.status === 'CLEARED') throw refuse('protected-state.denied');
    await tx.clientAcceptanceClearance.update({
      where: { id: reviewId },
      data: { status, evidenceReference: evidence, conditions, specialistUserId: actor.userId, clearedAt: status === 'CLEARED' ? new Date() : null },
    });
  });
}

/** POST /clients/{id}/acceptance/continuance (source StartContinuanceAsync): opens the next generation's continuance. */
export async function startClientAcceptanceContinuance(actor: StaffSessionActor, clientId: string, payload: unknown,
  opportunity: { id: string; serviceRoute: string } | null = null): Promise<bigint> {
  const input = body(payload);
  const expectedGeneration = counter(input['generation'], 1n);
  if (expectedGeneration === null) throw new UiError(400, 'request.invalid');
  return guarded(actor, clientId, 'RISK_MANAGE', async (tx, generation) => {
    if (expectedGeneration !== generation) throw refuse('generation.stale');
    if (await hasOpenContinuance(tx, actor.firmId, clientId, generation)) throw refuse('protected-state.denied');
    if (opportunity && !(await tx.opportunity.count({ where: { firmId: actor.firmId, id: opportunity.id, acceptanceClientId: clientId,
      serviceRoute: opportunity.serviceRoute, entityScopeConfirmedAt: { not: null }, entityScopeConfirmedByUserId: { not: null } } })))
      throw refuse('scope.denied');
    const accepted = await tx.clientAcceptanceDecision.findFirst({
      where: { firmId: actor.firmId, clientId, generation: { lte: generation }, decision: { in: ACCEPTED }, ...(opportunity ? { serviceRoute: opportunity.serviceRoute } : {}) },
      orderBy: [{ generation: 'desc' }, { decidedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    });
    if (!accepted) throw refuse('gate.blocked');
    if (generation >= MAX_COUNTER) throw refuse('gate.blocked');
    const next = generation + 1n;
    await tx.client.update({ where: { id: clientId }, data: { inputGeneration: next } });
    await tx.clientAcceptanceDecision.create({
      data: { id: randomUUID(), firmId: actor.firmId, clientId, decision: 'Pending', serviceRoute: accepted.serviceRoute, generation: next,
        path: 'CONTINUANCE', priorDecisionId: accepted.id, opportunityId: opportunity?.id ?? null },
    });
    return next;
  });
}

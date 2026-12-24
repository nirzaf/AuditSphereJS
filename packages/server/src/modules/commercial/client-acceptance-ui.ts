import { provisionAcceptedDirectory } from './accepted-directory.js';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { Capability } from '../../platform/authorization.js';
import { clientAcceptanceAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { settingsAt } from '../../platform/firm-settings.js';
import { acceptanceQuestionBanks, type AcceptanceQuestion } from './acceptance-questions.js';
import {
  answerMap, bankFor, evaluate, hasOnlyPendingQuestionPolicyBlockers, isAdverse, normalizeBoolean, parseRuleDocument, ruleSetCovers, summarize,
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
 * append-only evidence; a recorded decision makes its evaluation immutable.
 *
 * The `generation` of these routes is the number of the evaluation (Client.evaluationRound), and so is that of answers
 * and attachments. The `generation` of a stored decision is the client's inputGeneration it rests on. Only a changed
 * fact about the client raises that one, so a new evaluation leaves the decisions of open engagements current.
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
  evaluation: EvaluationSummary; ready: boolean; responsesFinalized: boolean;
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
  tx.$queryRaw<{ evaluationRound: bigint }[]>`SELECT "evaluationRound" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;

/**
 * Open evaluations use the current approved revision. Final decisions retain the approval they
 * used, even if retired later. A decision made without an approved score stays unscored.
 */
export async function approvedScoringRules(client: Client, firmId: string, questions: readonly AcceptanceQuestion[],
  retainedRevisionId?: string | null): Promise<ApprovedScoringRules | null> {
  if (retainedRevisionId === null) return null;
  const banks = new Set(questions.map(q => `${q.bank}\u0000${q.templateVersion}`));
  if (banks.size !== 1) return null;
  const { bank, templateVersion } = questions[0]!;
  const latest = await client.acceptanceScoringRuleSetDecision.findFirst({
    where: { firmId, revision: { bank, templateVersion },
      ...(retainedRevisionId ? { revisionId: retainedRevisionId, decision: 'APPROVE' } : {}) },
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
      ? [{ evaluationRound: { lt: generation } }, { evaluationRound: generation, OR: [{ opportunityId: null }, { opportunityId: { not: opportunityId } }] }]
      : engagementId
        ? [{ evaluationRound: { lt: generation } }, { evaluationRound: generation, OR: [{ engagementId: null }, { engagementId: { not: engagementId } }] }]
        : [{ evaluationRound: { lt: generation } }],
  };
  const prior = await client.clientAcceptanceDecision.findFirst({ where: priorWhere, orderBy: [{ evaluationRound: 'desc' }, { decidedAt: { sort: 'desc', nulls: 'last' } }] });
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
  // Select metadata only, even when a bank contains many large evidence revisions.
  const evidence = await client.$queryRaw<{
    questionCode: string; id: string; revision: bigint; action: string; fileName: string | null;
    contentSha256: string | null; byteCount: number | null; skipReason: string | null; createdAt: Date;
  }[]>`SELECT DISTINCT ON ("questionCode") "questionCode", id, revision, action, "fileName", "contentSha256", "byteCount", "skipReason", "createdAt"
    FROM "AcceptanceQuestionEvidence" WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid AND bank = ${bank} AND generation = ${generation}
    ORDER BY "questionCode", revision DESC`;
  const attachments = new Map(evidence.map(({ questionCode, revision, ...row }) => [questionCode, { ...row, revision: String(revision) }]));
  const blockers = evaluate(questions, answers,
    clearances.map(c => ({ area: c.area, status: c.status, evidenceReference: c.evidenceReference, clearedAt: c.clearedAt })), attachments);
  const items: ChecklistItem[] = questions.map(question => {
    const row = currentByCode.get(question.code);
    const answer = row ? toAnswer(row) : null;
    const old = previousByCode.get(question.code);
    return { question, answer, attachment: attachments.get(question.code) ?? null, priorAnswer: old ? toAnswer(old) : null, adverse: isAdverse(question, answer),
      answeredBy: row ? names.get(row.answeredByUserId) ?? null : null, answeredByUserId: row?.answeredByUserId ?? null };
  });
  const currentDecision = await client.clientAcceptanceDecision.findFirst({
    where: { firmId, clientId, engagementId, opportunityId, evaluationRound: generation, decision: { not: 'Pending' }, ...(serviceRoute ? { serviceRoute } : {}) },
    orderBy: { decidedAt: { sort: 'desc', nulls: 'last' } },
  });
  // Answers and attachments are shared across routes within the same bank and generation.
  // A decision on any route freezes these inputs, without conferring that route's approval.
  const responsesFinalized = currentDecision !== null || await client.clientAcceptanceDecision.count({
    where: { firmId, clientId, evaluationRound: generation, path, decision: { not: 'Pending' } },
  }) > 0;
  const approved = await approvedScoringRules(client, firmId, questions, currentDecision?.scoringRuleSetRevisionId);
  const evaluation = summarize(questions, items, blockers, approved?.rules ?? null, approved?.version ?? null, approved?.revisionId ?? null);
  return { clientId, generation, path, priorDecision: prior, currentDecision, responsesFinalized, questions, items, clearances, blockers, evaluation, ready: blockers.length === 0 };
}

async function continuanceRecorded(client: Client, pending: Decision): Promise<boolean> {
  return (await client.clientAcceptanceDecision.count({
    where: {
      firmId: pending.firmId, clientId: pending.clientId, evaluationRound: pending.evaluationRound, serviceRoute: pending.serviceRoute,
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
      firmId, clientId, evaluationRound: generation, decision: 'Pending', ...(serviceRoute ? { serviceRoute } : {}),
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

/** Any continuance of this evaluation still awaits its decision (source HasOpenContinuanceAsync). */
export async function hasOpenContinuance(client: Client, firmId: string, clientId: string, generation: bigint): Promise<boolean> {
  if (generation < 1n) return true;
  const pending = await client.clientAcceptanceDecision.findMany({ where: { firmId, clientId, evaluationRound: generation, decision: 'Pending' }, take: 3 });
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
    canEdit: !c.responsesFinalized && currentContinuance && editor,
    canReview: reviewer && !c.responsesFinalized && currentContinuance,
    canDecide: partner && current === null && currentContinuance,
    canStartContinuance,
    questions: c.items.map(i => ({
      code: i.question.code, section: i.question.section, prompt: i.question.prompt, category: i.question.category, answerType: i.question.answerType,
      questionRequirement: i.question.questionRequirement, attachmentRequirement: i.question.attachmentRequirement,
      answerRiskTreatment: i.question.answerRiskTreatment, attachment: i.attachment, evidenceRevision: i.attachment?.revision ?? '0',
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
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { evaluationRound: true } });
  if (!client) throw new UiError(403, 'gate.blocked');
  const checklist = await loadChecklist(db, actor.firmId, clientId, null, client.evaluationRound);
  const view = await checklistView(actor, checklist);
  const after = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { evaluationRound: true } });
  if (!(await authority(actor, 'ENGAGEMENT_READ', clientId))) throw new UiError(403, 'scope.denied');
  if (!after || after.evaluationRound !== client.evaluationRound) throw new UiError(403, 'generation.stale');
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
    const result = await run(tx, row.evaluationRound);
    if (!(await authority(actor, capability, clientId, tx))) throw refuse('scope.denied');
    return result;
  });
}

function body(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new UiError(400, 'request.invalid');
  return payload as Record<string, unknown>;
}

export type AnswerCommand = { questionCode: string; answer: string | null; evidence: string | null; state: string; reason: string | null;
  serviceRoute: string | null; opportunityId: string | null; engagementId?: string | null; expectedGeneration: bigint; expectedRevision: bigint };

/**
 * Appends one answer revision (source RecordAnswerAsync) inside the caller's transaction, after the
 * client row is locked. Returns the effective latest response id; an identical repeat appends nothing.
 */
export async function recordAnswerLocked(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string, command: AnswerCommand,
  generation: bigint): Promise<string> {
  const { evidence, reason, serviceRoute, opportunityId, engagementId = null } = command;
  if (opportunityId === '00000000-0000-0000-0000-000000000000' || (opportunityId && engagementId) || ((opportunityId ?? engagementId) !== null) !== (serviceRoute !== null)) throw refuse('acceptance.invalid');
  if (evidence !== null && evidence.length > 500) throw refuse('acceptance.invalid');
  if (reason !== null && reason.length > 2000) throw refuse('acceptance.invalid');
  const state = command.state.toUpperCase();
  if (command.expectedGeneration !== generation) throw refuse('generation.stale');
  const opportunity = opportunityId ? await tx.opportunity.findFirst({
    where: { firmId: actor.firmId, id: opportunityId, acceptanceClientId: clientId, serviceRoute: serviceRoute!,
      entityScopeConfirmedByUserId: { not: null }, entityScopeConfirmedAt: { not: null } },
    select: { id: true, serviceRoute: true },
  }) : null;
  if (opportunityId && !opportunity) throw refuse('scope.denied');
  if (engagementId && !await tx.engagement.count({ where: { id: engagementId, firmId: actor.firmId, clientId, serviceRoute } }))
    throw refuse('scope.denied');
  const checklist = await loadChecklist(tx, actor.firmId, clientId, engagementId, generation, serviceRoute, opportunityId);
  if (checklist.path === 'CONTINUANCE' &&
      !(await hasCurrentContinuance(tx, actor.firmId, clientId, generation, serviceRoute, opportunityId, engagementId)))
    throw refuse('gate.blocked');
  if (checklist.responsesFinalized) throw refuse('protected-state.denied');
  const code = command.questionCode.trim().toUpperCase();
  const item = checklist.items.find(x => x.question.code.toUpperCase() === code);
  if (!item) throw refuse('scope.denied'); // a question outside this path is not disclosed
  if (BigInt(item.answer?.revision ?? 0) !== command.expectedRevision) throw refuse('revision.stale');
  const raw = command.answer;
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
  const where = { firmId: actor.firmId, clientId, bank: item.question.bank, questionCode: item.question.code };
  if (latest && latest.state === state && latest.answer === (state === 'ANSWERED' ? value : null) &&
      latest.evidenceReference === evidence && latest.applicabilityReason === reason) {
    const current = await tx.clientAcceptanceResponse.findFirst({ where: { ...where, generation }, orderBy: { revision: 'desc' }, select: { id: true } });
    if (current) return current.id; // idempotent
  }
  const top = await tx.clientAcceptanceResponse.aggregate({ where, _max: { revision: true } });
  const id = randomUUID();
  await tx.clientAcceptanceResponse.create({
    data: {
      id, ...where, answer: value, answerState: state, applicabilityReason: reason, evidenceReference: evidence, generation,
      revision: (top._max.revision ?? 0n) + 1n, answeredByUserId: actor.userId, answeredAt: new Date(),
    },
  });
  return id;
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
  const command: AnswerCommand = {
    questionCode, answer: trimmed(input['answer']), evidence: trimmed(input['evidence']), state: trimmed(input['answerState']) ?? 'ANSWERED',
    reason: trimmed(input['applicabilityReason']), serviceRoute: trimmed(input['serviceRoute']) ? (input['serviceRoute'] as string) : null,
    opportunityId: opportunityRaw ? opportunityRaw.toLowerCase() : null, expectedGeneration, expectedRevision,
  };
  if (command.opportunityId === '00000000-0000-0000-0000-000000000000' || (command.opportunityId !== null) !== (command.serviceRoute !== null) ||
      (command.evidence?.length ?? 0) > 500 || (command.reason?.length ?? 0) > 2000) throw refuse('acceptance.invalid');
  await guarded(actor, clientId, 'FIELDWORK_WRITE', (tx, generation) => recordAnswerLocked(tx, actor, clientId, command, generation));
}

/** Requests a specialist review, or returns the open one for the area (source RequestClearanceAsync), under the client lock. */
export async function requestReviewLocked(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string, area: string, name: string,
  expectedGeneration: bigint, generation: bigint): Promise<string> {
  if (area.length < 2 || area.length > 100 || name.length < 2 || name.length > 200) throw refuse('acceptance.invalid');
  if (expectedGeneration !== generation) throw refuse('generation.stale');
  if ((await loadChecklist(tx, actor.firmId, clientId, null, generation)).responsesFinalized) throw refuse('protected-state.denied');
  const open = await tx.clientAcceptanceClearance.findFirst({
    where: { firmId: actor.firmId, clientId, engagementId: null, area, status: { not: 'CLEARED' } }, orderBy: { id: 'asc' }, select: { id: true },
  });
  if (open) return open.id;
  const id = randomUUID();
  await tx.clientAcceptanceClearance.create({
    data: { id, firmId: actor.firmId, clientId, area, specialistName: name, status: 'PENDING', createdAt: new Date() },
  });
  return id;
}

/** POST /clients/{id}/acceptance/reviews (source RequestClearanceAsync). Idempotent while the area has an open review. */
export async function requestClientAcceptanceReview(actor: StaffSessionActor, clientId: string, payload: unknown): Promise<string> {
  const input = body(payload);
  const expectedGeneration = counter(input['generation'], 1n);
  if (expectedGeneration === null || !optionalText(input['area']) || !optionalText(input['specialist'])) throw new UiError(400, 'request.invalid');
  if (!(await authority(actor, 'FIELDWORK_WRITE', clientId))) throw refuse('scope.denied');
  const area = ((input['area'] as string | null | undefined) ?? '').trim(), name = ((input['specialist'] as string | null | undefined) ?? '').trim();
  if (area.length < 2 || area.length > 100 || name.length < 2 || name.length > 200) throw refuse('acceptance.invalid');
  return guarded(actor, clientId, 'FIELDWORK_WRITE', (tx, generation) => requestReviewLocked(tx, actor, clientId, area, name, expectedGeneration, generation));
}

export type ReviewResult = { status: string; evidence: string | null; conditions: string | null; expectedStatus: string; expectedGeneration: bigint };

/** Records a specialist result (source RecordReviewAsync) under the client lock. A cleared review is final. */
export async function recordReviewLocked(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string, reviewId: string,
  result: ReviewResult, generation: bigint): Promise<void> {
  const { status, evidence, conditions } = result;
  if (!['CLEARED', 'HOLD', 'CONDITIONS'].includes(status)) throw refuse('acceptance.invalid');
  if ((evidence !== null && evidence.length > 500) || (conditions !== null && conditions.length > 2000)) throw refuse('acceptance.invalid');
  if (status === 'CLEARED' && evidence === null) throw refuse('acceptance.invalid');
  if (status === 'CONDITIONS' && conditions === null) throw refuse('acceptance.invalid');
  if (result.expectedGeneration !== generation) throw refuse('generation.stale');
  if ((await loadChecklist(tx, actor.firmId, clientId, null, generation)).responsesFinalized) throw refuse('protected-state.denied');
  const [review] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "ClientAcceptanceClearance" WHERE id = ${reviewId}::uuid AND "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE`;
  if (!review) throw refuse('scope.denied');
  if (review.status !== result.expectedStatus) throw refuse('revision.stale');
  if (review.status === 'CLEARED') throw refuse('protected-state.denied');
  await tx.clientAcceptanceClearance.update({
    where: { id: reviewId },
    data: { status, evidenceReference: evidence, conditions, specialistUserId: actor.userId, clearedAt: status === 'CLEARED' ? new Date() : null },
  });
}

/** POST /clients/{id}/acceptance/reviews/{reviewId} (source RecordReviewAsync / RecordClearanceAsync). */
export async function recordClientAcceptanceReview(actor: StaffSessionActor, clientId: string, reviewId: string, payload: unknown): Promise<void> {
  const input = body(payload);
  const expectedGeneration = counter(input['generation'], 1n);
  if (expectedGeneration === null || !['status', 'evidence', 'conditions', 'expectedStatus'].every(k => optionalText(input[k])) ||
      typeof input['expectedStatus'] !== 'string' || typeof input['status'] !== 'string') throw new UiError(400, 'request.invalid');
  if (!(await db.clientAcceptanceClearance.count({ where: { firmId: actor.firmId, clientId, id: reviewId } }))) throw refuse('scope.denied');
  const result: ReviewResult = { status: (input['status'] as string).trim().toUpperCase(), evidence: trimmed(input['evidence']),
    conditions: trimmed(input['conditions']), expectedStatus: input['expectedStatus'] as string, expectedGeneration };
  if (!['CLEARED', 'HOLD', 'CONDITIONS'].includes(result.status) || (result.evidence?.length ?? 0) > 500 || (result.conditions?.length ?? 0) > 2000 ||
      (result.status === 'CLEARED' && result.evidence === null) || (result.status === 'CONDITIONS' && result.conditions === null))
    throw refuse('acceptance.invalid');
  await guarded(actor, clientId, 'RISK_MANAGE', (tx, generation) => recordReviewLocked(tx, actor, clientId, reviewId, result, generation));
}

/**
 * Opens the next evaluation as a continuance (source StartContinuanceAsync) under the client lock and
 * returns its number with its Pending decision. The facts it rests on stay as they are.
 */
export async function startContinuanceLocked(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string, expectedGeneration: bigint,
  opportunityId: string | null, serviceRoute: string | null, generation: bigint): Promise<{ generation: bigint; decisionId: string }> {
  if (expectedGeneration !== generation) throw refuse('generation.stale');
  if (await hasOpenContinuance(tx, actor.firmId, clientId, generation)) throw refuse('protected-state.denied');
  if (opportunityId) {
    if (!(await tx.opportunity.count({ where: { firmId: actor.firmId, id: opportunityId, acceptanceClientId: clientId,
      serviceRoute: serviceRoute ?? '', entityScopeConfirmedAt: { not: null }, entityScopeConfirmedByUserId: { not: null } } })))
      throw refuse('scope.denied');
  } else if (serviceRoute?.trim()) throw refuse('acceptance.invalid');
  const accepted = await tx.clientAcceptanceDecision.findFirst({
    where: { firmId: actor.firmId, clientId, evaluationRound: { lte: generation }, decision: { in: ACCEPTED }, ...(serviceRoute?.trim() ? { serviceRoute } : {}) },
    orderBy: [{ evaluationRound: 'desc' }, { decidedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
  });
  if (!accepted) throw refuse('gate.blocked');
  if (generation >= MAX_COUNTER) throw refuse('gate.blocked');
  const next = generation + 1n;
  const decisionId = randomUUID();
  const { inputGeneration } = await tx.client.update({ where: { id: clientId }, data: { evaluationRound: next }, select: { inputGeneration: true } });
  await tx.clientAcceptanceDecision.create({
    data: { id: decisionId, firmId: actor.firmId, clientId, decision: 'Pending', serviceRoute: accepted.serviceRoute, generation: inputGeneration,
      evaluationRound: next, path: 'CONTINUANCE', priorDecisionId: accepted.id, opportunityId },
  });
  return { generation: next, decisionId };
}

/** POST /clients/{id}/acceptance/continuance (source StartContinuanceAsync): opens the next evaluation as a continuance. */
export async function startClientAcceptanceContinuance(actor: StaffSessionActor, clientId: string, payload: unknown): Promise<bigint> {
  const input = body(payload);
  const expectedGeneration = counter(input['generation'], 1n);
  if (expectedGeneration === null) throw new UiError(400, 'request.invalid');
  return (await guarded(actor, clientId, 'RISK_MANAGE', (tx, generation) =>
    startContinuanceLocked(tx, actor, clientId, expectedGeneration, null, null, generation))).generation;
}

type BasisOpportunity = { firmId: string; id: string; leadId: string; discoveryIdentitySha256: string | null; serviceRoute: string; entityScope: string;
  periodStart: Date; periodEnd: Date; entityScopeConfirmedByUserId: string | null; entityScopeConfirmedAt: Date | null };
type BasisClient = { id: string; name: string; legalName: string | null; registrationNumber: string | null; jurisdiction: string | null };

/**
 * The exact opportunity and prospect identity an acceptance decision was made on (source
 * OpportunityAcceptanceGate.BasisSha256). Any later change to them makes the decision stale.
 */
export function opportunityBasisSha256(opportunity: BasisOpportunity, client: BasisClient): string {
  return sha256(JSON.stringify({
    FirmId: opportunity.firmId, Id: opportunity.id, LeadId: opportunity.leadId, DiscoveryIdentitySha256: opportunity.discoveryIdentitySha256,
    ClientId: client.id, LegalName: client.legalName ?? client.name, RegistrationNumber: client.registrationNumber, Jurisdiction: client.jurisdiction,
    ServiceRoute: opportunity.serviceRoute, EntityScope: opportunity.entityScope,
    PeriodStart: opportunity.periodStart.toISOString().slice(0, 10), PeriodEnd: opportunity.periodEnd.toISOString().slice(0, 10),
    EntityScopeConfirmedByUserId: opportunity.entityScopeConfirmedByUserId, EntityScopeConfirmedAt: opportunity.entityScopeConfirmedAt?.toISOString() ?? null,
  }));
}

const basisSelect = { firmId: true, id: true, leadId: true, discoveryIdentitySha256: true, serviceRoute: true, entityScope: true, periodStart: true,
  periodEnd: true, entityScopeConfirmedByUserId: true, entityScopeConfirmedAt: true, acceptanceClientId: true } as const;
const clientBasisSelect = { id: true, name: true, legalName: true, registrationNumber: true, jurisdiction: true, inputGeneration: true, commercialStatus: true } as const;

/**
 * The opportunity has a current, unconditional Accepted decision on its exact basis and the client's
 * current facts (source OpportunityAcceptanceGate.IsCurrentUnconditionalAsync). Fails closed.
 */
export async function isCurrentUnconditionalAcceptance(client: Client, firmId: string, opportunityId: string): Promise<boolean> {
  const opportunity = await client.opportunity.findFirst({
    where: { firmId, id: opportunityId, acceptanceClientId: { not: null }, discoveryIdentitySha256: { not: null },
      entityScopeConfirmedByUserId: { not: null }, entityScopeConfirmedAt: { not: null } },
    select: basisSelect,
  });
  if (!opportunity?.acceptanceClientId || !/^[0-9a-fA-F]{64}$/.test(opportunity.discoveryIdentitySha256 ?? '')) return false;
  const prospect = await client.client.findFirst({ where: { firmId, id: opportunity.acceptanceClientId }, select: clientBasisSelect });
  if (!prospect) return false;
  const decision = await client.clientAcceptanceDecision.findFirst({
    where: { firmId, clientId: prospect.id, opportunityId: opportunity.id, engagementId: null, serviceRoute: opportunity.serviceRoute,
      generation: prospect.inputGeneration, decision: { not: 'Pending' } },
    orderBy: [{ decidedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
  });
  return decision !== null && decision.decision === 'Accepted' && decision.conditions === null && decision.decidedByUserId !== null &&
    decision.decidedAt !== null && decision.opportunityBasisSha256 === opportunityBasisSha256(opportunity, prospect);
}

const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type OpportunityAcceptanceStanding = { acceptanceProcess: 'CLIENT_ACCEPTANCE' | 'CONTINUANCE'; acceptanceStatus: string; canPrepareCommercial: boolean };

/**
 * Each opportunity's acceptance standing on a commercial page (source CommercialWorkspaceQuery.LeadAsync):
 * the newest decision on that exact opportunity and the client's current facts, else its newest
 * decision on earlier ones; commercial preparation only on a current unconditional acceptance of the
 * exact opportunity basis. A client and route with an earlier acceptance read as continuance.
 */
export async function opportunityAcceptanceStanding(client: Client, firmId: string, opportunities: readonly (BasisOpportunity & { acceptanceClientId: string | null })[]): Promise<Map<string, OpportunityAcceptanceStanding>> {
  const clientIds = [...new Set(opportunities.map(o => o.acceptanceClientId).filter((id): id is string => id !== null))];
  const routes = [...new Set(opportunities.map(o => o.serviceRoute))];
  const [prospects, decisions, priors] = await Promise.all([
    client.client.findMany({ where: { firmId, id: { in: clientIds } }, select: clientBasisSelect }),
    client.clientAcceptanceDecision.findMany({ where: { firmId, opportunityId: { in: opportunities.map(o => o.id) } } }),
    client.clientAcceptanceDecision.findMany({
      where: { firmId, clientId: { in: clientIds }, serviceRoute: { in: routes }, decision: { in: ['Accepted', 'AcceptedWithConditions'] } },
      distinct: ['clientId', 'serviceRoute'], select: { clientId: true, serviceRoute: true },
    }),
  ]);
  const prospectById = new Map(prospects.map(c => [c.id, c]));
  // Decided before pending, then newest decision first, then the higher id.
  const newest = (a: typeof decisions[number], b: typeof decisions[number]) =>
    Number(b.decidedAt !== null) - Number(a.decidedAt !== null) || (b.decidedAt?.getTime() ?? 0) - (a.decidedAt?.getTime() ?? 0) || ordinal(b.id, a.id);
  const standing = new Map<string, OpportunityAcceptanceStanding>();
  for (const o of opportunities) {
    const prospect = o.acceptanceClientId ? prospectById.get(o.acceptanceClientId) : undefined;
    const history = decisions.filter(d => d.opportunityId === o.id && d.clientId === o.acceptanceClientId).sort(newest);
    const current = prospect ? history.find(d => d.generation === prospect.inputGeneration) : undefined;
    const latest = current ?? history[0];
    const stale = latest !== undefined && latest.generation !== prospectById.get(latest.clientId)?.inputGeneration;
    const hasPrior = priors.some(p => p.clientId === o.acceptanceClientId && p.serviceRoute === o.serviceRoute);
    const canPrepare = prospect !== undefined && current !== undefined && current.decision === 'Accepted' && current.conditions === null &&
      current.decidedByUserId !== null && current.decidedAt !== null && current.opportunityBasisSha256 === opportunityBasisSha256(o, prospect);
    const status = canPrepare ? 'ACCEPTED' : stale ? 'STALE_ACCEPTANCE' : ({
      Pending: 'PENDING_ACCEPTANCE', Declined: 'DECLINED', Deferred: 'DEFERRED', AcceptedWithConditions: 'CONDITIONAL', Accepted: 'STALE_ACCEPTANCE',
    } as Record<string, string>)[latest?.decision ?? ''] ?? (hasPrior ? 'CONTINUANCE_REQUIRED' : 'PENDING_ACCEPTANCE');
    standing.set(o.id, { acceptanceProcess: hasPrior ? 'CONTINUANCE' : 'CLIENT_ACCEPTANCE', acceptanceStatus: status, canPrepareCommercial: canPrepare });
  }
  return standing;
}


function normalizeDecision(value: string): string | null {
  switch (value.trim().toUpperCase()) {
    case 'ACCEPTED': return 'Accepted';
    case 'ACCEPTED_WITH_CONDITIONS': case 'ACCEPTEDWITHCONDITIONS': return 'AcceptedWithConditions';
    case 'DECLINED': return 'Declined';
    case 'DEFERRED': return 'Deferred';
    default: return null;
  }
}

export type DecisionRequest = { serviceRoute: string; decision: string; rationale: string; conditions: string | null; generation: bigint;
  engagementId?: string | null; opportunityId?: string | null };

/**
 * Records the Partner's professional decision (source AcceptanceDecisionService.RecordAsync) inside
 * the caller's transaction, after the client row is locked. Idempotent for the same decision.
 */
export async function recordDecisionLocked(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string, request: DecisionRequest,
  generation: bigint): Promise<string> {
  const decision = normalizeDecision(request.decision);
  const rationale = request.rationale.trim(), conditions = request.conditions?.trim() ? request.conditions.trim() : null;
  const serviceRoute = request.serviceRoute.trim();
  const engagementId = request.engagementId ?? null, opportunityId = request.opportunityId ?? null;
  if (!serviceRoute || serviceRoute.length > 100 || !rationale || rationale.length > 4000 || (conditions?.length ?? 0) > 4000 || request.generation < 1n || !decision)
    throw refuse('acceptance.invalid');
  if (decision === 'AcceptedWithConditions' && !conditions) throw refuse('acceptance.invalid');
  if (decision === 'Accepted' && conditions) throw refuse('acceptance.invalid');
  if (generation !== request.generation) throw refuse('revision.stale');
  const prospect = await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId }, select: clientBasisSelect });
  if (!prospect) throw refuse('scope.denied');
  if (engagementId) {
    const engagement = await tx.engagement.findFirst({ where: { firmId: actor.firmId, clientId, id: engagementId }, select: { serviceRoute: true } });
    if (!engagement || engagement.serviceRoute !== serviceRoute) throw refuse('scope.denied');
  }
  let opportunity: (BasisOpportunity & { acceptanceClientId: string | null }) | null = null;
  if (opportunityId) {
    if (engagementId) throw refuse('acceptance.invalid');
    opportunity = await tx.opportunity.findFirst({
      where: { firmId: actor.firmId, id: opportunityId, acceptanceClientId: clientId, serviceRoute,
        entityScopeConfirmedByUserId: { not: null }, entityScopeConfirmedAt: { not: null } },
      select: basisSelect,
    });
    if (!opportunity) throw refuse('scope.denied');
  }
  const existing = await tx.clientAcceptanceDecision.findFirst({
    where: { firmId: actor.firmId, clientId, engagementId, serviceRoute, opportunityId, evaluationRound: request.generation, decision: { not: 'Pending' } },
    orderBy: { decidedAt: { sort: 'desc', nulls: 'last' } },
  });
  if (existing) {
    if (existing.decision === decision && existing.rationale === rationale && existing.conditions === conditions) return existing.id;
    throw refuse('protected-state.denied');
  }
  // The path, questions, evidence rules and clearances come from the stored records of the locked
  // evaluation; the request carries no path and cannot choose an easier checklist.
  const checklist = await loadChecklist(tx, actor.firmId, clientId, engagementId, generation, serviceRoute, opportunityId);
  if (checklist.path === 'CONTINUANCE' &&
      !(await hasCurrentContinuance(tx, actor.firmId, clientId, generation, serviceRoute, opportunityId, engagementId)))
    throw new UiError(400, 'gate.blocked', 'Start the current continuance review before recording its professional decision.');
  if (checklist.currentDecision) throw refuse('protected-state.denied');
  const accepting = decision === 'Accepted' || decision === 'AcceptedWithConditions';
  if (accepting && checklist.evaluation.status === 'RED')
    throw new UiError(400, 'gate.blocked', 'Red evaluation status stops progression. Record a non-acceptance decision or complete a new reviewed evaluation.');
  if (accepting && !checklist.ready && !hasOnlyPendingQuestionPolicyBlockers(checklist.blockers)) {
    const shown = checklist.blockers.slice(0, 3).map(x => x.message).join(' ');
    const more = checklist.blockers.length > 3 ? ` (+${checklist.blockers.length - 3} more)` : '';
    throw new UiError(400, 'gate.blocked', `Acceptance is blocked by ${checklist.blockers.length} outstanding item(s) on the ` +
      `${checklist.path === 'CONTINUANCE' ? 'continuance' : 'new-client'} checklist. ${shown}${more}`);
  }

  if (accepting && Number((await settingsAt(tx, actor.firmId, 'QUALITY', new Date())).acceptancePeople) > 1 &&
      checklist.items.some(item => item.answeredByUserId === actor.userId))
    throw new UiError(400, 'gate.blocked', 'Your firm asks for two people here. You answered questions of this evaluation, so another Partner accepts the client.');

  const templateVersion = checklist.items.length === 0 ? 'NONE'
    : [...new Set(checklist.items.map(x => `${x.question.bank}:${x.question.templateVersion}`))].sort().concat(checklist.path).join('|');
  const snapshot = JSON.stringify({
    Path: checklist.path,
    Evaluation: { ...evaluationView(checklist.evaluation) },
    Attachments: checklist.items.filter(x => x.attachment).map(x => ({ code: x.question.code, ...x.attachment })),
    Answers: checklist.items.filter(x => x.answer).sort((a, b) => ordinal(a.question.bank, b.question.bank) || ordinal(a.question.code, b.question.code))
      .map(x => ({ Bank: x.question.bank, Code: x.question.code, Revision: x.answer!.revision, State: x.answer!.state, Answer: x.answer!.answer,
        EvidenceReference: x.answer!.evidenceReference, ApplicabilityReason: x.answer!.applicabilityReason })),
  });
  const id = randomUUID();
  const now = new Date();
  await tx.clientAcceptanceDecision.create({
    data: {
      id, firmId: actor.firmId, clientId, engagementId, decision, serviceRoute, opportunityId: opportunity?.id ?? null,
      opportunityBasisSha256: opportunity ? opportunityBasisSha256(opportunity, prospect) : null, generation: prospect.inputGeneration,
      evaluationRound: generation, rationale, conditions,
      path: checklist.path, priorDecisionId: checklist.priorDecision?.id ?? null, evaluationTemplateVersion: templateVersion,
      evaluationSnapshotDigest: sha256(snapshot), scoringRuleSetRevisionId: checklist.evaluation.ruleSetRevisionId,
      decidedByUserId: actor.userId, decidedAt: now,
    },
  });
  if (decision === 'Accepted') {
    // Acceptance records professional eligibility; it never demotes a client that is already accepted.
    if (prospect.commercialStatus === 'PROSPECT') await tx.client.update({ where: { id: clientId }, data: { commercialStatus: 'ACCEPTED' } });
    const engagements = await tx.engagement.findMany({
      where: { firmId: actor.firmId, clientId, serviceRoute, ...(engagementId ? { id: engagementId } : {}),
        state: 'LEAD_INGESTION', directory: null },
      select: { id: true, firmId: true, clientId: true, serviceRoute: true, periodStart: true, periodEnd: true },
      orderBy: { id: 'asc' },
    });
    for (const target of engagements) await provisionAcceptedDirectory(tx, actor.userId, target, prospect.inputGeneration, id);
    const workspace = await tx.clientWorkspace.findFirst({ where: { firmId: actor.firmId, clientId, purpose: 'PRIMARY' }, select: { id: true } });
    if (!workspace) {
      await tx.clientWorkspace.create({
        data: { id: randomUUID(), firmId: actor.firmId, clientId, acceptanceDecisionId: id, purpose: 'PRIMARY',
          logicalKey: `client-workspace/${actor.firmId}/${clientId}`, state: 'WAITING_FOR_INTEGRATION', createdAt: now },
      });
    }
  }
  return id;
}

/** POST /clients/{id}/acceptance/decision (source RecordAsync from the acceptance workspace). Success has no body. */
export async function recordClientAcceptanceDecision(actor: StaffSessionActor, clientId: string, payload: unknown): Promise<void> {
  const input = body(payload);
  const generation = counter(input['generation'], 1n);
  if (generation === null || !['serviceRoute', 'decision', 'rationale', 'conditions'].every(k => optionalText(input[k])) ||
      typeof input['serviceRoute'] !== 'string' || typeof input['decision'] !== 'string' || typeof input['rationale'] !== 'string')
    throw new UiError(400, 'request.invalid');
  if (!normalizeDecision(input['decision'] as string) || !(input['serviceRoute'] as string).trim() || !(input['rationale'] as string).trim())
    throw refuse('acceptance.invalid');
  await guarded(actor, clientId, 'RISK_PARTNER_CLEAR', (tx, current) => recordDecisionLocked(tx, actor, clientId, {
    serviceRoute: input['serviceRoute'] as string, decision: input['decision'] as string, rationale: input['rationale'] as string,
    conditions: (input['conditions'] as string | null | undefined) ?? null, generation,
  }, current));
}

export { guarded as guardedAcceptance, authority as acceptanceAuthorityFor, activeStaff as acceptanceStaffActive, ACCEPTED as ACCEPTED_DECISIONS, MAX_COUNTER as MAX_ACCEPTANCE_COUNTER };

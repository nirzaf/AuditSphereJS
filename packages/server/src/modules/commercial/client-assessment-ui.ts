import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { Capability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { hasOnlyPendingQuestionPolicyBlockers, normalizeBoolean } from './acceptance-rules.js';
import {
  ACCEPTED_DECISIONS, MAX_ACCEPTANCE_COUNTER, acceptanceAuthorityFor, acceptanceStaffActive, checklistView, hasCurrentContinuance, loadChecklist,
  recordAnswerLocked, recordDecisionLocked, recordReviewLocked, requestReviewLocked, startContinuanceLocked,
} from './client-acceptance-ui.js';

/**
 * Reviewed client assessment actions and the assessment workspace (source AssessmentCommandWorkspace,
 * AssessmentWorkspaceQuery and AssessmentRouteQuery; docs/parity C06, D-P9):
 * POST /api/ui/clients/{id}/assessment/preview and .../commands, GET .../assessment/receipts/{requestId},
 * GET /api/ui/clients/{id}/assessment, GET /api/ui/assessments/{id} and .../decision.
 *
 * A preview names the exact action and a review basis over every input it depends on; the command
 * applies the action only on that same basis and publishes an immutable receipt with it, so an unknown
 * reply is recovered by lookup and never by repeating the POST.
 */
type Kind = 'ANSWER' | 'REQUEST_REVIEW' | 'RECORD_REVIEW' | 'DECISION' | 'CONTINUANCE';
export type AssessmentFields = {
  kind: string; generation: string; revision: string | null; questionCode: string | null; answer: string | null; evidence: string | null;
  area: string | null; specialist: string | null; reviewId: string | null; status: string | null; expectedStatus: string | null;
  conditions: string | null; serviceRoute: string | null; decision: string | null; rationale: string | null;
  engagementId: string | null; opportunityId: string | null; answerState: string; applicabilityReason: string | null;
};

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY = '00000000-0000-0000-0000-000000000000';
const HASH = /^[0-9a-f]{64}$/;
const STATES = ['ANSWERED', 'UNANSWERED', 'NOT_APPLICABLE'];
const DECISIONS = ['Accepted', 'AcceptedWithConditions', 'Declined', 'Deferred'];

const MESSAGES: Record<string, string> = {
  'scope.denied': 'Assessment command unavailable.',
  'request.invalid': 'Review the bounded fields for this assessment action.',
  'acceptance.invalid': 'Review the bounded fields for this assessment action.',
  'generation.stale': 'Reload the current evaluation before review.',
  'revision.stale': 'Assessment context changed. Refresh and review again.',
  'protected-state.denied': 'This evaluation has a professional decision and is immutable.',
  'gate.blocked': 'This assessment action is blocked.',
  'idempotency.conflict': 'This request belongs to another reviewed assessment action.',
};
/** The source's UI command status mapping (UiEndpoints.StatusFor), always with a message. */
function failure(code: string, message?: string): UiError {
  const status = code === 'scope.denied' ? 403 : ['generation.stale', 'revision.stale', 'idempotency.conflict'].includes(code) ? 409 : 400;
  return new UiError(status, code, message ?? MESSAGES[code] ?? 'The request could not be completed.');
}
/** Re-expresses a refusal from the shared acceptance commands in this route family's status and message. */
function remapped(error: unknown): unknown {
  if (!(error instanceof UiError)) return error;
  const response = error.getResponse() as { code?: string; message?: string };
  return response.code ? failure(response.code, response.message) : error;
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const json = (value: unknown) => JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
const COUNTER = /^\d{1,19}$/;
function counter(value: string | null, minimum: bigint): bigint | null {
  if (value === null || !COUNTER.test(value)) return null;
  const parsed = BigInt(value);
  return parsed >= minimum && parsed <= MAX_ACCEPTANCE_COUNTER && parsed.toString() === value ? parsed : null;
}
const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
const cleanText = (value: string | null, max: number) =>
  value === null || (value.length <= max && ![...value].some(c => { const n = c.charCodeAt(0); return (n < 32 || (n >= 127 && n < 160)) && !'\n\r\t'.includes(c); }));
const trimOrNull = (value: string | null) => (value === null || !value.trim() ? null : value.trim());

function capability(kind: string): Capability {
  return kind === 'DECISION' ? 'RISK_PARTNER_CLEAR' : kind === 'RECORD_REVIEW' || kind === 'CONTINUANCE' ? 'RISK_MANAGE' : 'FIELDWORK_WRITE';
}

function stringOrNull(raw: Record<string, unknown>, key: string): string | null | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return null;
  return typeof value === 'string' ? value : undefined;
}

/** The wire shape the source writes: engagement and opportunity identities are left out when absent. */
export function fieldsView(f: AssessmentFields) {
  const { engagementId, opportunityId, answerState, applicabilityReason, ...rest } = f;
  return { ...rest, ...(engagementId ? { engagementId } : {}), ...(opportunityId ? { opportunityId } : {}), answerState, applicabilityReason };
}

/**
 * The source's Canonical: bounded text, trimmed and upper-cased where the source normalizes, and
 * shaped per action. Any field that the action does not use rejects the request, so a reviewer can
 * never confirm a different action than the one previewed.
 */
export function canonicalFields(raw: unknown): AssessmentFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const keys = ['kind', 'generation', 'revision', 'questionCode', 'answer', 'evidence', 'area', 'specialist', 'reviewId', 'status', 'expectedStatus',
    'conditions', 'serviceRoute', 'decision', 'rationale', 'engagementId', 'opportunityId', 'answerState', 'applicabilityReason'] as const;
  const f = {} as Record<(typeof keys)[number], string | null>;
  for (const key of keys) {
    const value = stringOrNull(input, key);
    if (value === undefined) return null;
    f[key] = value;
  }
  for (const key of ['reviewId', 'engagementId', 'opportunityId'] as const) {
    if (f[key] !== null && !GUID.test(f[key]!)) return null;
    if (f[key] !== null) f[key] = f[key]!.toLowerCase();
  }
  if (counter(f.generation, 1n) === null || !cleanText(f.answer, 2000) || !cleanText(f.evidence, 500) || !cleanText(f.area, 100) ||
      !cleanText(f.specialist, 200) || !cleanText(f.conditions, 2000) || !cleanText(f.serviceRoute, 100) || !cleanText(f.rationale, 2000) ||
      !cleanText(f.questionCode, 50) || !cleanText(f.applicabilityReason, 2000)) return null;
  const n: AssessmentFields = {
    kind: (f.kind ?? '').trim().toUpperCase(), generation: f.generation!, revision: f.revision,
    questionCode: trimOrNull(f.questionCode)?.toUpperCase() ?? null, answer: trimOrNull(f.answer), evidence: trimOrNull(f.evidence),
    area: trimOrNull(f.area), specialist: trimOrNull(f.specialist), reviewId: f.reviewId,
    status: trimOrNull(f.status)?.toUpperCase() ?? null, expectedStatus: trimOrNull(f.expectedStatus)?.toUpperCase() ?? null,
    conditions: trimOrNull(f.conditions), serviceRoute: trimOrNull(f.serviceRoute), decision: trimOrNull(f.decision), rationale: trimOrNull(f.rationale),
    engagementId: f.engagementId, opportunityId: f.opportunityId,
    answerState: f.answerState === null ? 'ANSWERED' : f.answerState.trim().toUpperCase(), applicabilityReason: trimOrNull(f.applicabilityReason),
  };
  const base: AssessmentFields = { kind: n.kind, generation: n.generation, revision: null, questionCode: null, answer: null, evidence: null, area: null,
    specialist: null, reviewId: null, status: null, expectedStatus: null, conditions: null, serviceRoute: null, decision: null, rationale: null,
    engagementId: null, opportunityId: null, answerState: 'ANSWERED', applicabilityReason: null };
  let shaped: AssessmentFields | null = null;
  switch (n.kind) {
    case 'ANSWER':
      if (n.questionCode !== null && counter(n.revision, 0n) !== null && STATES.includes(n.answerState) &&
          ((n.answerState === 'ANSWERED' && n.answer !== null && n.applicabilityReason === null) ||
           (n.answerState === 'UNANSWERED' && n.answer === null && n.evidence === null && n.applicabilityReason === null) ||
           (n.answerState === 'NOT_APPLICABLE' && n.answer === null && n.applicabilityReason !== null && n.evidence === null)) &&
          ((n.opportunityId === null && n.serviceRoute === null) || (n.opportunityId !== null && n.opportunityId !== EMPTY && n.serviceRoute !== null)))
        shaped = { ...base, revision: n.revision, questionCode: n.questionCode, answer: n.answer, evidence: n.evidence, serviceRoute: n.serviceRoute,
          opportunityId: n.opportunityId, answerState: n.answerState, applicabilityReason: n.applicabilityReason };
      break;
    case 'REQUEST_REVIEW':
      if ((n.area?.length ?? 0) >= 2 && (n.specialist?.length ?? 0) >= 2) shaped = { ...base, area: n.area, specialist: n.specialist };
      break;
    case 'RECORD_REVIEW':
      if (n.reviewId !== null && n.reviewId !== EMPTY && ['CLEARED', 'HOLD', 'CONDITIONS'].includes(n.status ?? '') &&
          ['PENDING', 'HOLD', 'CONDITIONS'].includes(n.expectedStatus ?? '') &&
          (n.status !== 'CLEARED' || n.evidence !== null) && (n.status !== 'CONDITIONS' || n.conditions !== null))
        shaped = { ...base, evidence: n.evidence, reviewId: n.reviewId, status: n.status, expectedStatus: n.expectedStatus, conditions: n.conditions };
      break;
    case 'DECISION':
      if (n.serviceRoute !== null && n.rationale !== null && DECISIONS.includes(n.decision ?? '') && n.engagementId !== EMPTY &&
          n.opportunityId !== EMPTY && !(n.engagementId !== null && n.opportunityId !== null) &&
          (n.decision !== 'AcceptedWithConditions' || n.conditions !== null) && (n.decision !== 'Accepted' || n.conditions === null))
        shaped = { ...base, conditions: n.conditions, serviceRoute: n.serviceRoute, decision: n.decision, rationale: n.rationale,
          engagementId: n.engagementId, opportunityId: n.opportunityId };
      break;
    case 'CONTINUANCE':
      if (n.opportunityId !== EMPTY && (n.opportunityId === null || n.serviceRoute !== null))
        shaped = { ...base, serviceRoute: n.serviceRoute, opportunityId: n.opportunityId };
      break;
  }
  return shaped !== null && JSON.stringify(shaped) === JSON.stringify(n) ? shaped : null;
}

const requestHash = (actor: StaffSessionActor, clientId: string, requestId: string, f: AssessmentFields) =>
  sha256(json({ firmId: actor.firmId, userId: actor.userId, sessionEpoch: actor.generation, id: clientId, requestId, fields: f }));

type Tx = Prisma.TransactionClient;
const authorized = (actor: StaffSessionActor, clientId: string, kind: string, client: Tx | typeof db = db) =>
  acceptanceAuthorityFor(actor, capability(kind), clientId, client);

/** The source's firm, client and actor locks, then authority again inside the transaction. */
async function lock(tx: Tx, actor: StaffSessionActor, clientId: string, kind: string): Promise<bigint | null> {
  const [row] = await tx.$queryRaw<{ evaluationRound: bigint }[]>`SELECT "evaluationRound" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  if (!row) return null;
  // Serialize this actor's request namespace even when two requests name different clients.
  const [user] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR UPDATE`;
  if (!user || !(await acceptanceStaffActive(tx, actor.userId)) || !(await authorized(actor, clientId, kind, tx))) return null;
  return row.evaluationRound;
}

export type AssessmentPreview = {
  clientId: string; requestId: string; requestHash: string; reviewBasis: string; fields: ReturnType<typeof fieldsView>;
  before: { generation: string; path: string; decision: string | null; ready: boolean; answer: string | null; evidence: string | null;
    revision: string | null; reviewStatus: string | null; reviewConditions: string | null; answerState: string | null; applicabilityReason: string | null };
  effect: string;
};

const EFFECTS: Record<Kind, string> = {
  ANSWER: 'Appends an answer revision to this client evaluation. It makes no professional acceptance decision.',
  REQUEST_REVIEW: 'Requests specialist review or returns the existing open review. It grants no clearance or acceptance.',
  RECORD_REVIEW: 'Records this specialist result and evidence. A cleared review is final; it does not accept the client.',
  DECISION: "Records the Partner's exact professional decision. Unconditional acceptance may record repository intent; no engagement is activated.",
  CONTINUANCE: 'Starts the next evaluation with a pending decision. Open engagements keep the standing they have until the Partner decides.',
};

/** The source's BuildAsync: checks the action against locked state and states its exact review basis. */
async function build(tx: Tx, actor: StaffSessionActor, clientId: string, requestId: string, f: AssessmentFields, generation: bigint): Promise<AssessmentPreview> {
  if (generation.toString() !== f.generation) throw failure('generation.stale', 'Reload the current evaluation before review.');
  const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId },
    select: { name: true, legalName: true, registrationNumber: true, jurisdiction: true, commercialStatus: true } });
  if (!client) throw failure('scope.denied');
  const engagement = f.engagementId ? await tx.engagement.findFirst({
    where: { firmId: actor.firmId, clientId, id: f.engagementId, serviceRoute: f.serviceRoute ?? '' },
    select: { id: true, serviceRoute: true, periodStart: true, periodEnd: true },
  }) : null;
  if (f.engagementId && !engagement) throw failure('scope.denied');
  const opportunity = f.opportunityId ? await tx.opportunity.findFirst({
    where: { firmId: actor.firmId, id: f.opportunityId, acceptanceClientId: clientId, serviceRoute: f.serviceRoute ?? '',
      entityScopeConfirmedByUserId: { not: null }, entityScopeConfirmedAt: { not: null } },
    select: { id: true, leadId: true, acceptanceClientId: true, discoveryIdentitySha256: true, serviceRoute: true, entityScope: true,
      periodStart: true, periodEnd: true, entityScopeConfirmedByUserId: true, entityScopeConfirmedAt: true },
  }) : null;
  if (f.opportunityId && !opportunity) throw failure('scope.denied');
  const checklist = await loadChecklist(tx, actor.firmId, clientId, f.engagementId, generation, opportunity?.serviceRoute ?? null, opportunity?.id ?? null);
  if (checklist.path === 'CONTINUANCE' && (f.kind === 'ANSWER' || f.kind === 'DECISION') &&
      !(await hasCurrentContinuance(tx, actor.firmId, clientId, generation, opportunity?.serviceRoute ?? engagement?.serviceRoute ?? f.serviceRoute,
        opportunity?.id ?? null, f.engagementId)))
    throw failure('gate.blocked', 'Start the current continuance review before answering its checklist or recording a decision.');
  if (f.kind !== 'CONTINUANCE' && f.kind !== 'DECISION' && checklist.responsesFinalized) throw failure('protected-state.denied');
  if (f.kind !== 'CONTINUANCE' && checklist.currentDecision) throw failure('protected-state.denied');
  const question = f.kind === 'ANSWER' ? checklist.items.find(x => x.question.code.toUpperCase() === f.questionCode) ?? null : null;
  let review: Prisma.ClientAcceptanceClearanceGetPayload<object> | null = null;
  if (f.kind === 'ANSWER') {
    if (!question) throw failure('scope.denied');
    if (String(question.answer?.revision ?? 0) !== f.revision) throw failure('revision.stale', 'The answer changed. Reload before review.');
    if (f.answerState === 'ANSWERED' && question.question.answerType === 'BOOLEAN' && normalizeBoolean(f.answer) === null) throw failure('request.invalid');
    if (f.answerState === 'NOT_APPLICABLE' && !f.applicabilityReason?.trim()) throw failure('request.invalid');
  }
  if (f.kind === 'RECORD_REVIEW') {
    review = await tx.clientAcceptanceClearance.findFirst({ where: { firmId: actor.firmId, clientId, engagementId: null, id: f.reviewId! } });
    if (!review) throw failure('scope.denied');
    if (review.status !== f.expectedStatus) throw failure('revision.stale', 'The specialist review changed. Reload before review.');
  }
  if (f.kind === 'REQUEST_REVIEW')
    review = await tx.clientAcceptanceClearance.findFirst({
      where: { firmId: actor.firmId, clientId, engagementId: null, area: f.area!, status: { not: 'CLEARED' } }, orderBy: { id: 'asc' } });
  const accepting = f.kind === 'DECISION' && ACCEPTED_DECISIONS.includes(f.decision ?? '');
  if (accepting && checklist.evaluation.status === 'RED') throw failure('gate.blocked', 'Red evaluation status stops progression.');
  if (accepting && !checklist.ready && !hasOnlyPendingQuestionPolicyBlockers(checklist.blockers))
    throw failure('gate.blocked', 'Resolve required evidence and specialist blockers before acceptance.');
  if (f.kind === 'CONTINUANCE') {
    const accepted = await tx.clientAcceptanceDecision.count({ where: { firmId: actor.firmId, clientId, evaluationRound: { lte: generation },
      decision: { in: ACCEPTED_DECISIONS }, ...(f.serviceRoute !== null ? { serviceRoute: f.serviceRoute } : {}) } });
    if (generation >= MAX_ACCEPTANCE_COUNTER || accepted === 0)
      throw failure('gate.blocked', 'A current accepted decision for this service route is required to begin another evaluation.');
  }
  // Every effective answer, question definition and clearance is in the basis: the same status with changed evidence is still a new basis.
  const reviewBasis = sha256(json({
    firmId: actor.firmId, userId: actor.userId, sessionEpoch: actor.generation, id: clientId, fields: f,
    legalName: client.legalName ?? client.name, registrationNumber: client.registrationNumber, jurisdiction: client.jurisdiction, status: client.commercialStatus,
    generation: checklist.generation, path: checklist.path, currentDecision: checklist.currentDecision, priorDecision: checklist.priorDecision,
    targetEngagement: engagement && { id: engagement.id, serviceRoute: engagement.serviceRoute, periodStart: day(engagement.periodStart), periodEnd: day(engagement.periodEnd) },
    targetOpportunity: opportunity && { ...opportunity, periodStart: day(opportunity.periodStart), periodEnd: day(opportunity.periodEnd) },
    items: [...checklist.items].sort((a, b) => (a.question.code < b.question.code ? -1 : a.question.code > b.question.code ? 1 : 0)),
    clearances: [...checklist.clearances].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), targetReview: review, blockers: checklist.blockers,
  }));
  const answer = question?.answer ?? null;
  let effect = EFFECTS[f.kind as Kind];
  if (f.kind === 'DECISION' && f.decision !== 'Accepted') effect += engagement ? ' This engagement loses its Partner clearance until the Partner accepts it again.'
    : ' Open engagements for this service lose their Partner clearance until the Partner accepts them again.';
  if (engagement) effect = `Engagement ${engagement.id}: ${day(engagement.periodStart)} to ${day(engagement.periodEnd)}, ${engagement.serviceRoute}. ${effect}`;
  return {
    clientId, requestId, requestHash: requestHash(actor, clientId, requestId, f), reviewBasis, fields: fieldsView(f),
    before: {
      generation: generation.toString(), path: checklist.path, decision: checklist.currentDecision?.decision ?? null, ready: checklist.ready,
      answer: answer?.answer ?? null, evidence: answer?.evidenceReference ?? null, revision: question ? String(answer?.revision ?? 0) : null,
      reviewStatus: review?.status ?? null, reviewConditions: review?.conditions ?? null, answerState: answer?.state ?? null,
      applicabilityReason: answer?.applicabilityReason ?? null,
    },
    effect,
  };
}

type CommandRequest = { requestId: string; fields: AssessmentFields; reviewBasis: string | null; requestHash: string | null; reviewed: boolean };
function commandRequest(payload: unknown): CommandRequest {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw failure('request.invalid');
  const input = payload as Record<string, unknown>;
  const requestId = input['requestId'];
  const fields = canonicalFields(input['fields']);
  const text = (key: string) => (input[key] === undefined || input[key] === null ? null : typeof input[key] === 'string' ? input[key] as string : undefined);
  const reviewBasis = text('reviewBasis'), hash = text('requestHash');
  const reviewed = input['reviewed'] === undefined || input['reviewed'] === null ? false : input['reviewed'];
  if (typeof requestId !== 'string' || !GUID.test(requestId) || requestId === EMPTY || !fields || reviewBasis === undefined || hash === undefined ||
      typeof reviewed !== 'boolean') throw failure('request.invalid');
  return { requestId: requestId.toLowerCase(), fields, reviewBasis, requestHash: hash, reviewed };
}

/** POST /clients/{id}/assessment/preview: the exact action and its review basis, applying nothing. */
export async function previewAssessmentCommand(actor: StaffSessionActor, clientId: string, payload: unknown): Promise<{ value: AssessmentPreview }> {
  const request = commandRequest(payload);
  const f = request.fields;
  if (!(await authorized(actor, clientId, f.kind))) throw failure('scope.denied');
  try {
    const value = await db.$transaction(async tx => {
      const generation = await lock(tx, actor, clientId, f.kind);
      if (generation === null) throw failure('scope.denied');
      const preview = await build(tx, actor, clientId, request.requestId, f, generation);
      if (!(await authorized(actor, clientId, f.kind, tx))) throw failure('scope.denied');
      return preview;
    });
    return { value };
  } catch (error) { throw remapped(error); }
}

type ReceiptRow = Prisma.AssessmentCommandReceiptGetPayload<object>;
export const receiptView = (r: ReceiptRow) => ({
  id: r.id, clientId: r.clientId, actorId: r.actorId, requestId: r.requestId, requestHash: r.requestHash, reviewBasis: r.reviewBasis, kind: r.kind,
  generation: r.generation.toString(), resultGeneration: r.resultGeneration.toString(), resourceId: r.resourceId,
  preview: JSON.parse(r.previewJson) as AssessmentPreview, createdAt: r.createdAt.toISOString(),
});

async function dispatch(tx: Tx, actor: StaffSessionActor, clientId: string, f: AssessmentFields, generation: bigint): Promise<{ id: string; generation: bigint }> {
  switch (f.kind as Kind) {
    case 'ANSWER': {
      const id = await recordAnswerLocked(tx, actor, clientId, {
        questionCode: f.questionCode!, answer: f.answer, evidence: f.evidence, state: f.answerState, reason: f.applicabilityReason,
        serviceRoute: f.serviceRoute, opportunityId: f.opportunityId, expectedGeneration: generation, expectedRevision: BigInt(f.revision!),
      }, generation);
      return { id, generation };
    }
    case 'REQUEST_REVIEW':
      return { id: await requestReviewLocked(tx, actor, clientId, f.area!, f.specialist!, generation, generation), generation };
    case 'RECORD_REVIEW':
      await recordReviewLocked(tx, actor, clientId, f.reviewId!, { status: f.status!, evidence: f.evidence, conditions: f.conditions,
        expectedStatus: f.expectedStatus!, expectedGeneration: generation }, generation);
      return { id: f.reviewId!, generation };
    case 'DECISION':
      return { id: await recordDecisionLocked(tx, actor, clientId, { serviceRoute: f.serviceRoute!, decision: f.decision!, rationale: f.rationale!,
        conditions: f.conditions, generation, engagementId: f.engagementId, opportunityId: f.opportunityId }, generation), generation };
    default: {
      const started = await startContinuanceLocked(tx, actor, clientId, generation, f.opportunityId, f.serviceRoute, generation);
      return { id: started.decisionId, generation: started.generation };
    }
  }
}

/** POST /clients/{id}/assessment/commands: applies the reviewed action and publishes its immutable receipt with it. */
export async function executeAssessmentCommand(actor: StaffSessionActor, clientId: string, payload: unknown) {
  const request = commandRequest(payload);
  const f = request.fields;
  if (!request.reviewed || !HASH.test(request.requestHash ?? '') || !HASH.test(request.reviewBasis ?? '') ||
      request.requestHash !== requestHash(actor, clientId, request.requestId, f)) throw failure('request.invalid');
  if (!(await authorized(actor, clientId, f.kind))) throw failure('scope.denied');
  try {
    const value = await db.$transaction(async tx => {
      const generation = await lock(tx, actor, clientId, f.kind);
      if (generation === null) throw failure('scope.denied');
      const prior = await tx.assessmentCommandReceipt.findFirst({ where: { firmId: actor.firmId, actorId: actor.userId, requestId: request.requestId } });
      if (prior) {
        if (prior.clientId !== clientId || prior.requestHash !== request.requestHash || prior.reviewBasis !== request.reviewBasis)
          throw failure('idempotency.conflict');
        return receiptView(prior);
      }
      const preview = await build(tx, actor, clientId, request.requestId, f, generation);
      if (preview.reviewBasis !== request.reviewBasis) throw failure('revision.stale', 'Assessment context changed. Refresh and review again.');
      const result = await dispatch(tx, actor, clientId, f, generation);
      const receipt = await tx.assessmentCommandReceipt.create({
        data: {
          id: randomUUID(), firmId: actor.firmId, clientId, actorId: actor.userId, actorEpoch: BigInt(actor.generation), requestId: request.requestId,
          kind: f.kind, requestHash: request.requestHash!, reviewBasis: request.reviewBasis!, previewJson: JSON.stringify(preview),
          generation, resultGeneration: result.generation, resourceId: result.id, createdAt: new Date(),
        },
      });
      if (!(await authorized(actor, clientId, f.kind, tx))) throw failure('scope.denied');
      return receiptView(receipt);
    });
    return { value };
  } catch (error) { throw remapped(error); }
}

/** GET /clients/{id}/assessment/receipts/{requestId}?requestHash=: the exact outcome of an earlier command, if it was published. */
export async function lookupAssessmentReceipt(actor: StaffSessionActor, clientId: string, requestId: string, hash: unknown) {
  if (!GUID.test(requestId) || requestId === EMPTY || typeof hash !== 'string' || !HASH.test(hash) || !(await authorized(actor, clientId, 'ANSWER')))
    throw failure('scope.denied');
  const id = requestId.toLowerCase();
  // Serialize with execution before answering that no receipt exists; no outcome is inferred from a timeout.
  return db.$transaction(async tx => {
    if ((await lock(tx, actor, clientId, 'ANSWER')) === null) throw failure('scope.denied');
    const row = await tx.assessmentCommandReceipt.findFirst({ where: { firmId: actor.firmId, actorId: actor.userId, requestId: id } });
    if (row && (row.clientId !== clientId || row.requestHash !== hash))
      throw failure('idempotency.conflict', 'This reference belongs to another assessment action.');
    if (row && !(await authorized(actor, clientId, row.kind, tx))) throw failure('scope.denied');
    return { found: row !== null, receipt: row ? receiptView(row) : null };
  });
}

const readDenied = () => new UiError(403, 'scope.denied', 'Assessment unavailable.');
const optionalGuid = (value: unknown): string | null => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !GUID.test(value)) throw new UiError(400, 'request.invalid', 'Review the assessment link.');
  return value.toLowerCase();
};

/**
 * GET /clients/{id}/assessment[?decisionId=&engagementId=&opportunityId=] (source AssessmentWorkspaceQuery):
 * the checklist with its client, the exact selected decision, the primary repository intent, section
 * progress and the specialist timeline from append-only receipts. A decision is never substituted by
 * another client's or a newer one, and a historical or engagement decision is read-only.
 */
export async function clientAssessmentWorkspace(actor: StaffSessionActor, clientId: string, query: Record<string, unknown>) {
  const decisionId = optionalGuid(query['decisionId']), engagementId = optionalGuid(query['engagementId']), opportunityId = optionalGuid(query['opportunityId']);
  if (engagementId && opportunityId) throw readDenied();
  if (!(await acceptanceAuthorityFor(actor, 'ENGAGEMENT_READ', clientId))) throw readDenied();
  const result = await db.$transaction(async tx => {
    const [locked] = await tx.$queryRaw<{ evaluationRound: bigint }[]>`SELECT "evaluationRound" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR SHARE`;
    if (!locked || !(await acceptanceStaffActive(tx, actor.userId)) || !(await acceptanceAuthorityFor(actor, 'ENGAGEMENT_READ', clientId, tx))) throw readDenied();
    const target = engagementId ? await tx.engagement.findFirst({ where: { firmId: actor.firmId, clientId, id: engagementId },
      select: { id: true, serviceRoute: true, periodStart: true, periodEnd: true } }) : null;
    if (engagementId && (!target || !target.serviceRoute?.trim() || !target.periodStart || !target.periodEnd || target.periodStart > target.periodEnd)) throw readDenied();
    const targetOpportunity = opportunityId ? await tx.opportunity.findFirst({ where: { firmId: actor.firmId, acceptanceClientId: clientId, id: opportunityId },
      select: { id: true, serviceRoute: true, entityScope: true, periodStart: true, periodEnd: true, entityScopeConfirmedByUserId: true, entityScopeConfirmedAt: true } }) : null;
    if (opportunityId && (!targetOpportunity || !targetOpportunity.entityScopeConfirmedByUserId || !targetOpportunity.entityScopeConfirmedAt ||
      !targetOpportunity.serviceRoute.trim() || targetOpportunity.periodStart > targetOpportunity.periodEnd)) throw readDenied();
    const serviceRoute = targetOpportunity?.serviceRoute ?? target?.serviceRoute ?? null;
    const checklist = await loadChecklist(tx, actor.firmId, clientId, target?.id ?? null, locked.evaluationRound, serviceRoute, targetOpportunity?.id ?? null);
    let view = await checklistView(actor, checklist, { serviceRoute, opportunityId: targetOpportunity?.id ?? null, engagementId: target?.id ?? null });
    if (view.questions.length > 1000 || view.clearances.length > 1000 || view.blockers.length > 1000)
      throw new UiError(400, 'gate.blocked', 'Assessment exceeds the supported view. Contact your administrator.');
    const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId },
      select: { id: true, name: true, legalName: true, registrationNumber: true, commercialStatus: true } });
    if (!client) throw readDenied();
    const generation = checklist.generation;
    const decisions = { firmId: actor.firmId, clientId };
    const newest = [{ decidedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }] as const;
    const targetDecision = target ? await tx.clientAcceptanceDecision.findFirst({
      where: { ...decisions, engagementId: target.id, evaluationRound: generation, decision: { not: 'Pending' } }, orderBy: [...newest] }) : null;
    const targetOpportunityDecision = targetOpportunity ? await tx.clientAcceptanceDecision.findFirst({
      where: { ...decisions, opportunityId: targetOpportunity.id, evaluationRound: generation, decision: { not: 'Pending' } }, orderBy: [...newest] }) : null;
    const selected = decisionId ? await tx.clientAcceptanceDecision.findFirst({ where: { ...decisions, id: decisionId } })
      : targetOpportunity ? targetOpportunityDecision
        : target ? targetDecision
          : await tx.clientAcceptanceDecision.findFirst({
            where: { ...decisions, engagementId: null, opportunityId: null, evaluationRound: generation, decision: { not: 'Pending' } },
            orderBy: [{ decidedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }] });
    if (decisionId && !selected) throw readDenied();
    if (decisionId && target && selected?.engagementId !== target.id) throw readDenied();
    if (decisionId && targetOpportunity && selected?.opportunityId !== targetOpportunity.id) throw readDenied();
    const engagementContinuanceOpen = target !== null && await hasCurrentContinuance(tx, actor.firmId, clientId, generation, target.serviceRoute, null, target.id);
    const targetEngagement = target && {
      id: target.id, serviceRoute: target.serviceRoute!, periodStart: day(target.periodStart)!, periodEnd: day(target.periodEnd)!,
      state: targetDecision ? 'DECISION_RECORDED' : engagementContinuanceOpen ? 'EVALUATION_OPEN'
        : checklist.priorDecision ? 'FRESH_EVALUATION_REQUIRED' : checklist.currentDecision === null ? 'EVALUATION_OPEN' : 'EVALUATION_CLOSED',
    };
    const opportunityContinuanceOpen = targetOpportunity !== null &&
      await hasCurrentContinuance(tx, actor.firmId, clientId, generation, targetOpportunity.serviceRoute, targetOpportunity.id);
    const hasPriorForRoute = targetOpportunity !== null && checklist.priorDecision !== null;
    // The source writes CLIENT_CONTINUANCE here, which its own UI contract rejects; the UI's CONTINUANCE is served (docs/parity C06).
    const targetOpportunityView = targetOpportunity && {
      id: targetOpportunity.id, serviceRoute: targetOpportunity.serviceRoute, entityScope: targetOpportunity.entityScope,
      periodStart: day(targetOpportunity.periodStart)!, periodEnd: day(targetOpportunity.periodEnd)!,
      process: hasPriorForRoute ? 'CONTINUANCE' : 'CLIENT_ACCEPTANCE',
      state: targetOpportunityDecision?.decision === 'Accepted' ? 'DECISION_RECORDED'
        : targetOpportunityDecision?.decision === 'AcceptedWithConditions' ? 'CONDITIONAL_DECISION'
          : targetOpportunityDecision?.decision ?? (opportunityContinuanceOpen ? 'EVALUATION_OPEN' : hasPriorForRoute ? 'CONTINUANCE_REQUIRED' : 'EVALUATION_OPEN'),
    };
    let decider: string | null = null;
    if (selected?.decidedByUserId)
      decider = (await tx.user.findUnique({ where: { id: selected.decidedByUserId }, select: { displayName: true } }))?.displayName ?? null;
    if (selected?.priorDecisionId && !(await tx.clientAcceptanceDecision.count({ where: { ...decisions, id: selected.priorDecisionId } }))) throw readDenied();
    const selectedDecision = selected && {
      id: selected.id, engagementId: selected.engagementId, generation: selected.evaluationRound.toString(), decision: selected.decision,
      serviceRoute: selected.serviceRoute, rationale: selected.rationale, conditions: selected.conditions, path: selected.path,
      priorDecisionId: selected.priorDecisionId, decidedBy: decider, decidedAt: selected.decidedAt?.toISOString() ?? null, opportunityId: selected.opportunityId,
    };
    // Repository locations, signed URLs and raw provider diagnostics are deliberately absent from this projection.
    const repositories = await tx.clientWorkspace.findMany({ where: { ...decisions, purpose: 'PRIMARY' }, take: 2,
      select: { logicalKey: true, state: true, lastVerifiedAt: true } });
    if (repositories.length > 1) throw new UiError(400, 'gate.blocked', 'Workspace configuration requires administrator review.');
    const historical = selectedDecision !== null && selectedDecision.generation !== view.generation;
    if (historical || selected?.engagementId) view = { ...view, canEdit: false, canReview: false, canDecide: false, canStartContinuance: false };
    const sections: { section: string; answered: number; total: number }[] = [];
    for (const q of view.questions) {
      let entry = sections.find(s => s.section === q.section);
      if (!entry) sections.push(entry = { section: q.section, answered: 0, total: 0 });
      entry.total++;
      if (q.answerState === 'ANSWERED' || q.answerState === 'NOT_APPLICABLE') entry.answered++;
    }
    const specialistTimeline = await timeline(tx, actor, clientId);
    if (!(await acceptanceAuthorityFor(actor, 'ENGAGEMENT_READ', clientId, tx))) throw readDenied();
    const repository = repositories[0];
    return {
      checklist: view, client: { id: client.id, legalName: client.legalName ?? client.name, registrationNumber: client.registrationNumber, status: client.commercialStatus },
      selectedDecision, historical,
      repository: repository ? { logicalKey: repository.logicalKey, state: repository.state, lastVerifiedAt: repository.lastVerifiedAt?.toISOString() ?? null } : null,
      answered: sections.reduce((n, s) => n + s.answered, 0), total: sections.reduce((n, s) => n + s.total, 0),
      clearedReviews: view.clearances.filter(c => c.status === 'CLEARED').length, totalReviews: view.clearances.length,
      sections, specialistTimeline, targetEngagement, targetOpportunity: targetOpportunityView,
    };
  });
  return result;
}

/**
 * The specialist history from the append-only command receipts (source AssessmentWorkspaceQuery):
 * current review rows alone cannot show earlier results because a result updates them in place.
 */
async function timeline(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const corrupt = () => new UiError(400, 'gate.blocked', 'Assessment history requires administrator review.');
  const receipts = await tx.assessmentCommandReceipt.findMany({
    where: { firmId: actor.firmId, clientId, kind: { in: ['REQUEST_REVIEW', 'RECORD_REVIEW'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200,
  });
  const rows = receipts.map(receipt => {
    let preview: AssessmentPreview;
    try { preview = JSON.parse(receipt.previewJson) as AssessmentPreview; } catch { throw corrupt(); }
    if (!preview || preview.clientId !== clientId || preview.requestId !== receipt.requestId || preview.fields?.kind !== receipt.kind) throw corrupt();
    return { receipt, fields: preview.fields };
  });
  const actorIds = [...new Set(rows.map(x => x.receipt.actorId))];
  const names = new Map((await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, displayName: true } })).map(u => [u.id, u.displayName]));
  const reviewIds = [...new Set(rows.map(x => x.receipt.resourceId))];
  const reviews = new Map((await tx.clientAcceptanceClearance.findMany({ where: { firmId: actor.firmId, clientId, id: { in: reviewIds } },
    select: { id: true, area: true, specialistName: true } })).map(r => [r.id, r]));
  return rows.reverse().map(({ receipt, fields }) => {
    const review = reviews.get(receipt.resourceId);
    if (!review) throw corrupt();
    const isRequest = receipt.kind === 'REQUEST_REVIEW';
    const validRequest = isRequest && fields.area === review.area && fields.specialist === review.specialistName;
    const validResult = !isRequest && fields.reviewId === receipt.resourceId && ['CLEARED', 'HOLD', 'CONDITIONS'].includes(fields.status ?? '');
    if (!validRequest && !validResult) throw corrupt();
    return {
      id: receipt.id, reviewId: receipt.resourceId, action: isRequest ? 'Review requested' : 'Result recorded', area: review.area, specialist: review.specialistName,
      status: isRequest ? 'PENDING' : fields.status, evidence: fields.evidence, conditions: fields.conditions,
      actor: names.get(receipt.actorId) ?? 'Former or unavailable user', occurredAt: receipt.createdAt.toISOString(),
    };
  });
}

/**
 * GET /assessments/{id} and /assessments/{id}/decision (source AssessmentRouteQuery): resolves a client
 * or decision identity to its assessment route only for an actor with a client grant; otherwise it is
 * indistinguishable from missing. The decision link needs Partner authority (D-P9).
 */
export async function resolveAssessmentRoute(actor: StaffSessionActor, id: string, decision = false) {
  const client = await db.client.findFirst({ where: { firmId: actor.firmId, id }, select: { id: true } });
  const clientId = client?.id ?? (await db.clientAcceptanceDecision.findFirst({ where: { firmId: actor.firmId, id }, select: { clientId: true } }))?.clientId;
  if (!clientId) throw new UiError(403, 'scope.denied', 'Access denied.');
  if (!(await acceptanceAuthorityFor(actor, decision ? 'RISK_PARTNER_CLEAR' : 'ENGAGEMENT_READ', clientId)))
    throw new UiError(403, 'scope.denied', 'Access denied.');
  return { clientId, decisionId: clientId === id ? null : id };
}

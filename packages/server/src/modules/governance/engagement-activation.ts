import { ensureEngagementDirectory } from './engagement-directory.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Engagement, EngagementActivation, Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate, uiEngagementStatus, uiServiceRoute } from '../../platform/ui-scope.js';
import { activationEvidence, activatePortalIntent, openClientPortal } from '../commercial/public.js';
import { serviceIndependenceBlockers } from './service-independence.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
const unavailable = () => new UiError(403, 'scope.denied', 'This activation workspace is unavailable.');
const stale = () => new UiError(409, 'generation.stale', 'Activation context changed. Refresh and review again.');
const blocked = () => new UiError(400, 'gate.blocked', 'Resolve the displayed activation prerequisites first.');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const reference = z.guid().toLowerCase().refine(id => id !== '00000000-0000-0000-0000-000000000000');
const preview = z.object({ requestId: reference, reviewBasis: digest });
const confirmation = preview.extend({ reviewed: z.literal(true), expectedRequestHash: digest });
const identity = (actor: Actor, id: string) => ({ firmId: actor.firmId, userId: actor.userId, generation: actor.generation, id });
const requestHash = (actor: Actor, id: string, requestId: string) =>
  hash({ ...identity(actor, id), requestId, action: 'PARTNER_ACTIVATION' });

export async function canReviewActivation(tx: Tx, actor: Actor, engagementId: string, clientId: string) {
  const scope = { firmId: actor.firmId, engagementId, clientId };
  return actor.staff && await hasCapability(tx, actor.userId, 'RISK_PARTNER_CLEAR', scope) &&
    await hasCapability(tx, actor.userId, 'LIFECYCLE_COMMAND', scope);
}

async function authorize(tx: Tx, actor: Actor, engagementId: string, clientId: string) {
  if (!await canReviewActivation(tx, actor, engagementId, clientId)) throw unavailable();
  const session = await tx.staffSession.findFirst({
    where: { id: actor.sessionId, userId: actor.userId, revokedAt: null, expiresAt: { gt: new Date() } }, select: { createdAt: true },
  });
  const revocation = await tx.identitySessionRevocation.findFirst({
    where: { userId: actor.userId }, orderBy: { revokedBefore: 'desc' }, select: { revokedBefore: true },
  });
  if (!session || (revocation && session.createdAt < revocation.revokedBefore) ||
      String(revocation?.revokedBefore.getTime() ?? 0) !== actor.generation) throw unavailable();
}

// Read locks also make recovery wait for any in-flight writer before reporting a missing receipt.
async function guarded<T>(actor: Actor, id: string, write: boolean, run: (tx: Tx, e: Engagement) => Promise<T>) {
  return db.$transaction(async tx => {
    const { firmId, userId } = actor;
    const stub = await tx.engagement.findFirst({ where: { firmId, id }, select: { clientId: true } });
    if (!stub) throw unavailable();
    const { clientId } = stub;
    await authorize(tx, actor, id, clientId);
    if (write) {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${id}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "StaffSession" WHERE id = ${actor.sessionId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "userId" = ${userId}::uuid AND "engagementId" = ${id}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "userId" = ${userId}::uuid AND "revokedAt" IS NULL
        AND capability IN ('RISK_PARTNER_CLEAR', 'LIFECYCLE_COMMAND') FOR SHARE`;
    } else {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${id}::uuid AND "firmId" = ${firmId}::uuid FOR SHARE`;
    }
    const e = await tx.engagement.findFirst({ where: { firmId, clientId, id } });
    if (!e) throw unavailable();
    const result = await run(tx, e);
    await authorize(tx, actor, id, clientId);
    return result;
  }, { timeout: 30_000 });
}

function retained(row: EngagementActivation) {
  return { id: row.id, acceptanceDecisionId: row.acceptanceDecisionId, acceptancePath: row.acceptancePath,
    clientGeneration: String(row.clientGeneration), activatedAt: row.activatedAt.toISOString() };
}
function receipt(row: EngagementActivation) {
  return { ...retained(row), engagementId: row.engagementId, clientId: row.clientId, actorId: row.actorId,
    requestId: row.requestId, requestHash: row.requestHash, reviewBasis: row.reviewBasis,
    engagementGeneration: String(row.engagementGeneration), resultGeneration: String(row.resultGeneration) };
}

async function review(tx: Tx, actor: Actor, e: Engagement) {
  const { firmId, clientId, id: engagementId } = e;
  const client = await tx.client.findFirst({ where: { firmId, id: clientId }, select: { name: true, status: true, inputGeneration: true } });
  if (!client) throw unavailable();
  const prior = await tx.engagementActivation.findFirst({ where: { firmId, clientId, engagementId } });
  const activeHolds = await tx.engagementHold.count({ where: { firmId, clientId, engagementId, releasedAt: null } });
  const evidence = await activationEvidence(tx, actor, e);
  const { decision, commercial, letterTerms, linked } = evidence;
  const status = uiEngagementStatus(e.state);
  const clientGeneration = String(client.inputGeneration);
  const blockers: { code: string; message: string }[] = [];
  const block = (code: string, message: string) => blockers.push({ code, message });
  if (status !== 'Draft' || prior)
    block('engagement.not-draft', 'Only a draft engagement can be activated. Inspect retained activation evidence if it is already active.');
  else if (e.state !== 'LEAD_INGESTION' || client.status === 'ARCHIVED' ||
      await tx.engagementTransition.findFirst({ where: { engagementId, command: 'REJECT_PROSPECT' } }))
    block('engagement.protected', 'Activation is unavailable for this client or lifecycle stage.');
  if (e.version === 2147483647) block('engagement.revision-exhausted', 'Engagement revision capacity is exhausted. Contact an administrator.');
  if (!decision) block('acceptance.missing', 'Record a Partner acceptance decision for this client and exact service route.');
  else {
    if (decision.generation !== clientGeneration) block('acceptance.stale', 'Client evaluation changed. Record a current acceptance decision.');
    if (!evidence.unconditional) block('acceptance.not-unconditional', 'Resolve conditions or adverse decisions through a new unconditional Partner decision.');
  }
  if (activeHolds) block('holds.active', 'Resolve every unreleased engagement hold before activation.');
  if (!linked.length) block('advance.fee-agreement-missing', 'A linked fee agreement with a fully paid and allocated 50% advance is required before activation.');
  else if (linked.length > 1) block('advance.multiple-agreements', 'More than one fee agreement is linked to this engagement. Resolve the agreement links before activation.');
  else if (!evidence.advancePaid) block('advance.unpaid', 'Record the fully paid and allocated 50% advance before activation.');
  if (!commercial) block('commercial.not-current', "Record the client's acceptance of the exact approved offer dispatched for this engagement's linked fee agreement.");
  else if (!evidence.acceptedTerms) block('engagement-terms.not-accepted', letterTerms?.blocker ??
    "Record the client's agreement to the exact current, Partner-authorized engagement letter before activation.");
  for (const { code, message } of await serviceIndependenceBlockers(tx, { firmId, clientId, engagementId })) block(code, message);
  const state = {
    engagementId, clientId, clientName: client.name, serviceRoute: uiServiceRoute(e), serviceProfileId: e.serviceProfileId ?? '',
    periodStart: uiDate(e.periodStart), periodEnd: uiDate(e.periodEnd), status, engagementGeneration: String(e.version),
    clientGeneration, decision, activeHolds, eligible: !blockers.length, blockers, activation: prior && retained(prior), commercial, letterTerms,
  };
  const basis = { ...identity(actor, engagementId), state, evidence };
  return { state: { ...state, reviewBasis: hash(basis) }, basis };
}

/** For the firm commercial read model only. Disclose eligibility without exposing the Partner review or receipt. */
export async function activationEligibleInSnapshot(tx: Tx, actor: Actor, engagement: Engagement) {
  return (await review(tx, actor, engagement)).state.eligible;
}

export function activationState(actor: Actor, id: string) {
  return guarded(actor, id, false, async (tx, e) => (await review(tx, actor, e)).state);
}

export async function previewActivation(actor: Actor, id: string, body: unknown) {
  const parsed = preview.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Review the exact engagement and acceptance prerequisites.');
  const state = await activationState(actor, id);
  if (state.reviewBasis !== parsed.data.reviewBasis) throw stale();
  if (!state.eligible) throw blocked();
  return { engagementId: id, ...parsed.data, requestHash: requestHash(actor, id, parsed.data.requestId) };
}

async function previous(tx: Tx, actor: Actor, id: string, requestId: string, expected: string) {
  const row = await tx.engagementActivation.findUnique({
    where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } },
  });
  if (row && (row.engagementId !== id || row.requestHash !== expected))
    throw new UiError(409, 'idempotency.conflict', 'This reference belongs to a different activation intent.');
  return row && receipt(row);
}

export async function lookupActivation(actor: Actor, id: string, requestId: string, expected: unknown) {
  if (!reference.safeParse(requestId).success || typeof expected !== 'string' || !digest.safeParse(expected).success) throw unavailable();
  return guarded(actor, id, false, async tx => {
    const prior = await previous(tx, actor, id, requestId, expected);
    return { found: !!prior, receipt: prior };
  });
}

export function executeActivation(actor: Actor, id: string, body: unknown) {
  const parsed = confirmation.safeParse(body);
  if (!parsed.success || requestHash(actor, id, parsed.data.requestId) !== parsed.data.expectedRequestHash)
    throw new UiError(400, 'request.invalid', 'Preview and explicitly confirm this exact activation.');
  return commit(actor, id, parsed.data);
}

// The original bodyless endpoint still runs all activation gates and records its own request.
export async function activateDirect(actor: Actor, id: string) {
  const result = await commit(actor, id, null);
  return { id: result.id };
}

function commit(actor: Actor, id: string, request: z.infer<typeof confirmation> | null) {
  return guarded(actor, id, true, async (tx, e) => {
    const requestId = request?.requestId ?? randomUUID();
    const expected = requestHash(actor, id, requestId);
    const prior = await previous(tx, actor, id, requestId, expected);
    if (prior) return prior;
    const { state, basis } = await review(tx, actor, e);
    if (request && state.reviewBasis !== request.reviewBasis) throw stale();
    if (!state.eligible || !state.decision || !state.commercial) throw blocked();
    const activatedAt = new Date();
    const { firmId, clientId } = e;
    const actorId = actor.userId;
    // Reconcile pre-directory drafts only after all activation evidence has passed.
    await ensureEngagementDirectory(tx, actorId, e, { decisionId: state.decision.id });
    const row = await tx.engagementActivation.create({ data: {
      id: randomUUID(), firmId, clientId, engagementId: id, actorId, actorGeneration: actor.generation,
      requestId, requestHash: expected, reviewBasis: state.reviewBasis, acceptanceDecisionId: state.decision.id,
      acceptancePath: state.decision.path, clientGeneration: BigInt(state.clientGeneration), engagementGeneration: e.version,
      resultGeneration: e.version + 1, activatedAt, evidence: basis,
    } });
    const toState = 'PORTAL_ACTIVE_PLANNING';
    const updated = await tx.engagement.updateMany({
      where: { id, firmId, clientId, version: e.version, state: e.state }, data: { state: toState, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw stale();
    const evidence = { activationId: row.id, reviewBasis: row.reviewBasis, acceptanceDecisionId: row.acceptanceDecisionId,
      feeAgreementId: state.commercial.feeAgreementId, reviewed: !!request };
    await tx.engagementTransition.create({ data: {
      engagementId: id, actorId, command: 'ACTIVATE_PORTAL', fromState: e.state, toState, evidence, version: e.version, createdAt: activatedAt,
    } });
    await tx.auditEvent.create({ data: { engagementId: id, actorId, action: 'LIFECYCLE_ACTIVATE_PORTAL',
      payload: { from: e.state, to: toState, ...evidence } } });
    await activatePortalIntent(tx, e, state.commercial.proposalId, activatedAt);
    await openClientPortal(tx, actorId, { id, firmId, clientId, state: toState }, activatedAt);
    return receipt(row);
  });
}

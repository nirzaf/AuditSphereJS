import { createHash } from 'node:crypto';
import type { NativePbcDraft, Prisma } from '../../generated/prisma/client.js';
import { roleCapabilityAllowed } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { uiDate } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
import { commercialOnboardingCleared } from '../commercial/public.js';
import { denied, lockClient, lockFirm } from './billing.js';
import { canReadEngagement, canWorkOnEngagement, MANAGEMENT_ROLES, WORK_ROLES } from './engagement-authority.js';
import { uuidv7 } from '../../platform/uuid.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Scope = { firmId: string; clientId: string; engagementId: string };
const invalid = () => new UiError(400, 'request.invalid', 'Check the draft, its participants and the reviewed context.');
const blocked = () => new UiError(409, 'gate.blocked', 'An active, cleared engagement and current participants are required.');
const stale = () => new UiError(409, 'revision.stale', 'The engagement or its participants changed. Reload and review again.');
const epoch = () => new UiError(409, 'generation.stale', 'This request belongs to an earlier staff session generation.');
const conflict = () => new UiError(409, 'idempotency.conflict', 'That request already identifies a different draft.');
const activeStates = new Set(['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL']);
const requestFields = new Set(['requestId', 'expectedReviewBasis', 'objective', 'requestedFormat', 'clientMembershipId',
  'clientOwnerUserId', 'reviewerUserId', 'dueDate', 'reviewed']);

export function pbcId(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ||
      value === '00000000-0000-0000-0000-000000000000') throw invalid();
  return value.toLowerCase();
}

function text(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      value.includes(String.fromCharCode(0)) || /[\uD800-\uDFFF]/u.test(value)) throw invalid();
  return value.trim();
}

export function decodePbcDraft(value: unknown) {
  if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).some(k => !requestFields.has(k))) throw invalid();
  const v = value as Record<string, unknown>;
  if (v.reviewed !== true || typeof v.expectedReviewBasis !== 'string' || !/^[0-9a-f]{64}$/.test(v.expectedReviewBasis) ||
      typeof v.dueDate !== 'string' || !/^(?!0000)\d{4}-\d\d-\d\d$/.test(v.dueDate)) throw invalid();
  const dueDate = new Date(v.dueDate + 'T00:00:00Z');
  if (!Number.isFinite(dueDate.getTime()) || uiDate(dueDate) !== v.dueDate) throw invalid();
  return {
    requestId: pbcId(v.requestId), expectedReviewBasis: v.expectedReviewBasis, dueDate,
    clientMembershipId: pbcId(v.clientMembershipId), clientOwnerUserId: pbcId(v.clientOwnerUserId),
    reviewerUserId: pbcId(v.reviewerUserId), objective: text(v.objective, 2000), requestedFormat: text(v.requestedFormat, 200),
  };
}

type Request = ReturnType<typeof decodePbcDraft>;

/** Only authoritative staff seats and typed, active portal memberships enter the picker.
 * A commercial contact, pending invitation or imported PBC row is never a participant. */
async function participants(tx: Tx, actor: Actor, scope: Scope) {
  const at = new Date();
  const seats = await tx.membership.findMany({
    where: { ...scope, OR: [{ userId: actor.userId }, { role: { in: MANAGEMENT_ROLES } }], user: { active: true } },
    select: { userId: true, role: true, user: { select: { role: true, displayName: true, email: true } } },
    orderBy: { userId: 'asc' }, take: 502,
  });
  if (seats.length > 501) throw blocked();
  const grants = await tx.roleGrant.findMany({
    where: { firmId: scope.firmId, userId: { in: seats.map(s => s.userId) },
      capability: { in: ['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'REVIEW_RESOLVE'] },
      grantedAt: { lte: at }, revokedAt: null, AND: [
        { OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
        { OR: [{ clientId: null, engagementId: null }, { clientId: scope.clientId, engagementId: null },
          { clientId: scope.clientId, engagementId: scope.engagementId }] },
      ] },
    select: { id: true, userId: true, clientId: true, engagementId: true, capability: true, expiresAt: true, grantedAt: true },
    orderBy: { id: 'asc' }, take: 5001,
  });
  if (grants.length > 5000) throw blocked();
  const eligible = seats.filter(s => {
    const issuer = s.userId === actor.userId;
    if (s.role !== s.user.role || !(issuer ? WORK_ROLES : MANAGEMENT_ROLES).includes(s.role)) return false;
    const required = issuer ? ['ENGAGEMENT_READ', 'FIELDWORK_WRITE'] as const
      : ['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'REVIEW_RESOLVE'] as const;
    return required.every(capability => roleCapabilityAllowed(s.role, capability, s.user.role) &&
      grants.some(g => g.userId === s.userId && g.capability === capability));
  });
  if (!eligible.some(s => s.userId === actor.userId)) throw denied();
  const memberships = await tx.portalMembership.findMany({
    where: { ...scope, advanceClearedAt: { lte: at }, revokedAt: null, archivedAt: null, releasedAt: null,
      portalUser: { active: true, mustChangePassword: false } },
    select: { id: true, version: true, portalUserId: true, advanceClearedAt: true, portalUser: { select: { email: true } } },
    orderBy: { id: 'asc' }, take: 501,
  });
  if (memberships.length > 500) throw blocked();
  const ids = new Set(eligible.map(s => s.userId));
  const clientOwners = memberships.filter(m => !ids.has(m.portalUserId))
    .map(m => ({ membershipId: m.id, id: m.portalUserId, email: m.portalUser.email }));
  const reviewers = eligible.filter(s => s.userId !== actor.userId)
    .map(s => ({ id: s.userId, name: s.user.displayName?.trim() || s.user.email }));
  const authority = grants.filter(g => ids.has(g.userId));
  const expires = authority.reduce((n, g) => Math.min(n, g.expiresAt?.getTime() ?? Infinity), Infinity);
  return { reviewers, clientOwners, expires, proof: { eligible, authority, memberships } };
}

/** Safety is a current fact. Neither a successful historic activation nor an
 * older portal membership with no source proposal proves it by itself. */
async function authority(tx: Tx, actor: Actor, engagementId: string) {
  await requireStaffSession(tx, actor);
  const firmId = actor.firmId;
  const engagement = await tx.engagement.findFirst({ where: { firmId, id: engagementId },
    select: { clientId: true, periodStart: true, periodEnd: true, serviceRoute: true, state: true, version: true } });
  if (!engagement || !actor.staff) throw denied();
  const scope = { firmId, clientId: engagement.clientId, engagementId };
  if (!await canReadEngagement(tx, actor, scope) || !await canWorkOnEngagement(tx, actor, scope)) throw denied();
  const roster = await participants(tx, actor, scope);
  const { clientId } = engagement;
  if (!activeStates.has(engagement.state) || !engagement.serviceRoute?.trim() ||
      !engagement.periodStart || !engagement.periodEnd || engagement.periodStart > engagement.periodEnd) throw blocked();
  const client = await tx.client.findFirst({ where: { firmId, id: clientId }, select: { inputGeneration: true, status: true } });
  const intent = await tx.clientPortalIntent.findFirst({ where: { firmId, clientId, activatedEngagementId: engagementId },
    select: { id: true, sourceProposalId: true, state: true, updatedAt: true } });
  const activation = await tx.engagementActivation.findFirst({ where: scope, select: { id: true, reviewBasis: true } });
  if (client?.status !== 'ACTIVE' || !activation || !intent || intent.state !== 'READY_TO_INVITE' ||
      await tx.engagementHold.findFirst({ where: { ...scope, releasedAt: null }, select: { id: true } }) ||
      !await commercialOnboardingCleared(tx, scope)) throw blocked();
  const reviewBasis = createHash('sha256').update(JSON.stringify([
    'native-pbc-draft.review.v1', actor.userId, actor.generation, scope, engagement, String(client.inputGeneration),
    intent, activation, roster.proof,
  ])).digest('hex');
  if (roster.expires <= Date.now()) throw stale();
  return { scope, reviewBasis, expires: roster.expires, entityScope: engagement.serviceRoute,
    periodStart: uiDate(engagement.periodStart), periodEnd: uiDate(engagement.periodEnd),
    clientOwners: roster.clientOwners, reviewers: roster.reviewers };
}

type Context = Awaited<ReturnType<typeof authority>>;

function present(row: NativePbcDraft) {
  if (row.state !== 'DRAFT' || row.revision !== 1n || row.firmOwnerUserId !== row.createdByUserId ||
      row.reviewerUserId === row.createdByUserId || !/^[0-9a-f]{64}$/.test(row.contentHash)) throw blocked();
  return { id: row.id, requestId: row.requestId, objective: row.objective, requestedFormat: row.requestedFormat,
    dueDate: uiDate(row.dueDate), clientOwnerUserId: row.clientOwnerUserId, reviewerUserId: row.reviewerUserId,
    state: row.state, revision: String(row.revision), contentHash: row.contentHash, createdAt: row.createdAt.toISOString() };
}

async function read<T>(actor: Actor, engagementId: string, project: (tx: Tx, ctx: Context) => Promise<T>) {
  const snapshot = await db.$transaction(async tx => {
    const ctx = await authority(tx, actor, engagementId);
    return { reviewBasis: ctx.reviewBasis, value: await project(tx, ctx) };
  }, { isolationLevel: 'RepeatableRead', timeout: 20_000 });
  const fresh = await db.$transaction(tx => authority(tx, actor, engagementId), { isolationLevel: 'RepeatableRead', timeout: 20_000 });
  if (fresh.reviewBasis !== snapshot.reviewBasis || fresh.expires <= Date.now()) throw stale();
  return snapshot.value;
}

export function nativePbcDrafts(actor: Actor, engagementId: string) {
  return read(actor, engagementId, async (tx, c) => {
    const rows = await tx.nativePbcDraft.findMany({ where: { ...c.scope, createdByUserId: actor.userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 2001 });
    if (rows.length > 2000) throw blocked();
    return { engagementId, periodStart: c.periodStart, periodEnd: c.periodEnd, reviewBasis: c.reviewBasis,
      clientOwners: c.clientOwners, reviewers: c.reviewers, drafts: rows.map(present) };
  });
}

export function nativePbcDraftRequest(actor: Actor, engagementId: string, requestId: string) {
  return read(actor, engagementId, async (tx, c) => {
    const row = await tx.nativePbcDraft.findFirst({ where: { ...c.scope, createdByUserId: actor.userId, requestId } });
    if (row && row.actorEpoch !== BigInt(actor.generation)) throw epoch();
    return { found: !!row, receipt: row ? present(row) : null };
  });
}

function assertParticipants(c: Context, request: Request) {
  if (!c.clientOwners.some(o => o.membershipId === request.clientMembershipId && o.id === request.clientOwnerUserId) ||
      !c.reviewers.some(r => r.id === request.reviewerUserId)) throw denied();
}

function replay(actor: Actor, c: Context, r: Request, row: NativePbcDraft) {
  if (row.planLinkId !== null) throw conflict();
  if (row.actorEpoch !== BigInt(actor.generation)) throw epoch();
  if (row.engagementId !== c.scope.engagementId || row.clientId !== c.scope.clientId ||
      row.reviewBasis !== r.expectedReviewBasis || row.clientMembershipId !== r.clientMembershipId ||
      row.clientOwnerUserId !== r.clientOwnerUserId || row.reviewerUserId !== r.reviewerUserId ||
      uiDate(row.dueDate) !== uiDate(r.dueDate) || row.objective !== r.objective || row.requestedFormat !== r.requestedFormat)
    throw conflict();
  return present(row);
}

/** Actor-scoped request identity is retained on the draft. The origin is
 * inserted atomically by the database, never by an invitation or outbox. */
export function saveNativePbcDraft(actor: Actor, engagementId: string, r: Request) {
  return db.$transaction(async tx => {
    await lockStaffSession(tx, actor);
    const firmId = actor.firmId;
    await lockFirm(tx, firmId);
    const initial = await tx.engagement.findFirst({ where: { id: engagementId, firmId }, select: { clientId: true } });
    if (!initial) throw denied();
    const { clientId } = initial;
    await lockClient(tx, firmId, clientId);
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id=${engagementId}::uuid AND "firmId"=${firmId}::uuid
      AND "clientId"=${clientId}::uuid FOR UPDATE`;
    const c = await authority(tx, actor, engagementId);
    if (c.scope.clientId !== clientId) throw denied();
    assertParticipants(c, r);
    const key = { firmId, requestId: r.requestId, createdByUserId: actor.userId };
    const existing = await tx.nativePbcDraft.findFirst({ where: key });
    if (existing) return replay(actor, c, r, existing);
    if (c.reviewBasis !== r.expectedReviewBasis) throw stale();
    if (await tx.nativePbcDraft.count({ where: { ...c.scope, createdByUserId: actor.userId } }) >= 2000) throw blocked();
    const id = uuidv7();
    await tx.$executeRaw`INSERT INTO "NativePbcDraft" (id,"firmId","clientId","engagementId",
      "clientMembershipId","clientOwnerUserId","createdByUserId","reviewerUserId","requestId","actorEpoch","reviewBasis",
      "dueDate",objective,"entityScope",area,"requestedFormat","controlTotals",confidentiality,"acceptanceCriteria")
      VALUES (${id}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,
        ${r.clientMembershipId}::uuid,${r.clientOwnerUserId}::uuid,${actor.userId}::uuid,${r.reviewerUserId}::uuid,
        ${r.requestId}::uuid,${BigInt(actor.generation)},${c.reviewBasis},${uiDate(r.dueDate)}::date,
        ${r.objective},${c.entityScope},'Client documents',${r.requestedFormat},'','Confidential',
        'Readable, complete, and relevant to the request description.')`;
    const saved = await tx.nativePbcDraft.findFirstOrThrow({ where: { ...c.scope, ...key, id } });
    const origin = await tx.nativePbcDraftCommunication.findFirst({ where: { ...c.scope, draftId: id } });
    if (origin?.kind !== 'REQUEST' || origin.body !== saved.objective || origin.authorUserId !== actor.userId ||
        origin.revision !== saved.revision || origin.createdAt.getTime() !== saved.createdAt.getTime()) throw blocked();
    const current = await authority(tx, actor, engagementId);
    if (current.reviewBasis !== c.reviewBasis || current.expires <= Date.now()) throw stale();
    return replay(actor, c, r, saved);
  }, { isolationLevel: 'ReadCommitted', timeout: 25_000 });
}

export { authority as nativePbcDraftAuthority };

import { createHash } from 'node:crypto';
import { capabilities, qualityReviewCapabilities, staffRoles } from '@auditsphere/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { type Capability, roleCapabilityAllowed } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockClient, lockFirm, refusal } from './billing.js';
import { canManageEngagement } from './engagement-authority.js';
import { onSeparatedTeam } from '../../platform/team-separation.js';
import { uuidv7 } from '../../platform/uuid.js';
import { certificationApplicable } from './resource-certification-reviews.js';
import { todayDay } from './resource-planning.js';
import { ACTIVE_GRANT } from '../../platform/authorization.js';
import { approverNamingAuthority, uiDate, uiServiceRoute } from '../../platform/ui-scope.js';

/**
 * Engagement staffing (source StaffingService and StaffingChangeWorkspace, docs/parity D-P61). The source staffs a Staff
 * user at one of four levels and grants the matching authorization role on the engagement. Here a staffing level maps to
 * the engagement membership role that is the capability ceiling (ENGAGEMENT_PARTNER → APPROVER, AUDIT_MANAGER → REVIEWER,
 * SENIOR_AUDITOR and STAFF_ASSOCIATE → PREPARER), and the source role grant becomes engagement-scoped grants for every
 * non-opt-in capability that ceiling allows inside an engagement, reasoned "Engagement staffing: <level>". An identity role is a
 * ceiling, so only an APPROVER can be an Engagement Partner and only a REVIEWER or APPROVER an Audit Manager.
 * Hashes bind the actor's session generation in place of the source session epoch (D-P30).
 */
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId' | 'generation'>;
type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

export const STAFFING_PREFIX = 'Engagement staffing: ';
type Level = { rank: number; label: string; role: string; membershipRole: 'APPROVER' | 'REVIEWER' | 'PREPARER'; identities: readonly string[] };
/** Source StaffingLevels: rank, label and authorization role, with the membership ceiling and the identity roles that fit it. */
export const STAFFING_LEVELS: Readonly<Record<string, Level>> = Object.freeze({
  ENGAGEMENT_PARTNER: { rank: 4, label: 'Engagement Partner', role: 'Partner', membershipRole: 'APPROVER', identities: ['APPROVER'] },
  AUDIT_MANAGER: { rank: 3, label: 'Audit Manager', role: 'Manager', membershipRole: 'REVIEWER', identities: ['REVIEWER', 'APPROVER'] },
  SENIOR_AUDITOR: { rank: 2, label: 'Senior Auditor', role: 'Senior', membershipRole: 'PREPARER', identities: ['PREPARER', 'REVIEWER', 'APPROVER'] },
  STAFF_ASSOCIATE: { rank: 1, label: 'Staff Associate', role: 'Staff', membershipRole: 'PREPARER', identities: ['PREPARER', 'REVIEWER', 'APPROVER'] },
});
/**
 * D-P88: a seat on the team brings every right its work needs, so an audit can be finished without a grant made by hand. The person
 * who prepared something still never reviews it: that is checked where the work is reviewed. The quality review stays outside the team.
 */
const NOT_FROM_A_SEAT = new Set<string>(qualityReviewCapabilities);
/** Firm configuration and firm-wide commercial work never come from an engagement staffing grant. */
const FIRM_ONLY: readonly string[] = ['CURRENCY_CONFIGURE', 'CONSOLIDATION_CREATE', 'COMMERCIAL_MANAGE', 'DOCUMENT_TEMPLATE_MANAGE'];
/** Source ActorRankAsync over the actor's role: a Partner staffs any level, a Manager up to Audit Manager. */
const ACTOR_RANK: Readonly<Record<string, number>> = Object.freeze({ APPROVER: 4, REVIEWER: 3 });

const BELOW_OWN_ROLE = 'This place is below the person\'s role in the firm. They can do the procedures of this level, but not the records that need their own '
  + 'role on the team: findings, confirmations, populations, journal tests, opening balances and subsequent events. Choose the level of their role if they do that work.';
const HASH = /^[0-9a-f]{64}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const field = (body: Record<string, unknown>, name: string): unknown => {
  const key = Object.keys(body).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : body[key];
};
const requestGuid = (value: unknown) =>
  typeof value === 'string' && GUID.test(value) && value !== EMPTY_GUID ? value.toLowerCase() : null;
const hashText = (value: unknown) => (typeof value === 'string' && HASH.test(value) ? value : null);
const nameOf = (user: { displayName: string | null; email: string }) => user.displayName ?? user.email;

export type StaffingChangeFields = { action: 'ASSIGN' | 'REVOKE'; userId: string; level: string; assignmentId: string | null };

/** Source StaffingChangeWorkspace.Canonical. */
export function canonicalStaffingFields(raw: unknown): StaffingChangeFields | null {
  const f = record(raw);
  if (!f) return null;
  const userId = requestGuid(field(f, 'userId'));
  const actionRaw = field(f, 'action'), levelRaw = field(f, 'level'), assignmentRaw = field(f, 'assignmentId');
  const action = typeof actionRaw === 'string' ? actionRaw.trim().toUpperCase() : '';
  const level = typeof levelRaw === 'string' ? levelRaw.trim().toUpperCase() : '';
  const assignmentId = assignmentRaw === null || assignmentRaw === undefined ? null : requestGuid(assignmentRaw);
  if (userId === null || !Object.hasOwn(STAFFING_LEVELS, level) || (action !== 'ASSIGN' && action !== 'REVOKE')) return null;
  if (action === 'ASSIGN' && assignmentRaw !== null && assignmentRaw !== undefined) return null;
  if (action === 'REVOKE' && assignmentId === null) return null;
  return { action, userId, level, assignmentId };
}

const unavailable = () => refusal('scope.denied', 'Staffing change is unavailable.');
const denied = () => refusal('scope.denied', 'Access denied.');

async function engagementOf(client: Client, firmId: string, id: string) {
  return client.engagement.findFirst({ where: { firmId, id }, select: { id: true, clientId: true, version: true } });
}

/** Source Authorized: an Administrator, Partner or Manager covering the engagement; here management authority (D-P50). */
async function authorized(client: Client, a: Actor, engagement: { id: string; clientId: string } | null) {
  return engagement !== null && (await canManageEngagement(client, a, { clientId: engagement.clientId, engagementId: engagement.id }));
}

/**
 * docs/parity D-P5: a new engagement has no team, so nobody holds management authority on it yet. Someone who may name
 * its approver adds the first Engagement Partner, who staffs the rest. Their own completed assignment stays valid for a repeat.
 */
async function mayAssign(client: Client, a: Actor, engagement: Engagement | null, fields: StaffingChangeFields) {
  if (await authorized(client, a, engagement)) return true;
  if (engagement === null || fields.level !== 'ENGAGEMENT_PARTNER' || !await approverNamingAuthority(a, engagement.clientId, new Date(), client)) return false;
  return !await client.membership.findFirst({ where: { engagementId: engagement.id, role: 'APPROVER' }, select: { userId: true } }) ||
    !!await client.engagementStaffAssignment.findFirst({ where: { firmId: a.firmId, engagementId: engagement.id, userId: fields.userId,
      staffingLevel: fields.level, assignedByUserId: a.userId, revokedAt: null }, select: { id: true } });
}

async function actorRank(client: Client, a: Actor) {
  const user = await client.user.findUnique({ where: { id: a.userId }, select: { role: true, active: true } });
  return user?.active ? (ACTOR_RANK[user.role] ?? 0) : 0;
}

/** Engagement-scoped capabilities the membership ceiling allows for this identity. */
export function staffingCapabilities(membershipRole: string, identityRole: string): Capability[] {
  return (capabilities as readonly Capability[])
    .filter(c => !FIRM_ONLY.includes(c) && !NOT_FROM_A_SEAT.has(c) && roleCapabilityAllowed(membershipRole, c) && roleCapabilityAllowed(membershipRole, c, identityRole))
    .sort();
}

/** Source CertificationSnapshotAsync: the target holds one applicable, independently reviewed certification today. */
async function certified(client: Client, firmId: string, userId: string) {
  const sources = await client.staffCertification.findMany({ where: { firmId, userId }, orderBy: { id: 'asc' }, take: 1001 });
  if (sources.length > 1000) throw unavailable();
  const reviews = await client.staffCertificationReview.findMany({
    where: { firmId, certificationId: { in: sources.map(s => s.id) } }, orderBy: { revision: 'desc' }, distinct: ['certificationId'],
  });
  const decisions = new Map(reviews.map(r => [r.certificationId, r]));
  const today = todayDay();
  const entries = sources.map(s => ({ id: s.id, applicable: certificationApplicable(s, decisions.get(s.id) ?? null, today) }));
  return { entries, any: entries.some(e => e.applicable) };
}

type Engagement = { id: string; clientId: string; version: number };

/** The target staff identity: active, internal and current in the firm (D-P30). */
async function targetOf(client: Client, firmId: string, userId: string) {
  const user = await client.user.findFirst({
    where: { id: userId, role: { in: [...staffRoles] }, grants: { some: ACTIVE_GRANT(firmId, new Date()) } },
    select: { id: true, role: true, active: true, displayName: true, email: true },
  });
  if (!user) return null;
  const epoch = (await client.identitySessionRevocation.count({ where: { userId } })) + 1;
  return { ...user, epoch };
}

type PreviewView = {
  engagementId: string; requestId: string; requestHash: string; reviewBasis: string; fields: StaffingChangeFields; userName: string;
  authorizationRole: string; certified: boolean; removesLocalGrant: boolean; sharePointEffect: string; limitation?: string; targetEpoch: string;
  engagementGeneration: string; clientGeneration: string;
};

const requestHashOf = (a: Actor, id: string, requestId: string, fields: StaffingChangeFields) =>
  sha256({ firmId: a.firmId, userId: a.userId, generation: a.generation, id, requestId, action: 'STAFFING_CHANGE', fields });

async function activeAssignments(client: Client, firmId: string, engagementId: string) {
  const rows = await client.engagementStaffAssignment.findMany({
    where: { firmId, engagementId, revokedAt: null }, orderBy: { id: 'asc' }, take: 1001,
  });
  if (rows.length > 1000) throw unavailable();
  return rows;
}

/** Source PreviewAsync: the exact change, its effect and the state it was reviewed against. */
async function previewIn(client: Client, a: Actor, engagement: Engagement, requestId: string, fields: StaffingChangeFields): Promise<PreviewView> {
  const id = engagement.id;
  const clientRow = await client.client.findFirst({ where: { firmId: a.firmId, id: engagement.clientId }, select: { inputGeneration: true } });
  const target = await targetOf(client, a.firmId, fields.userId);
  if (!clientRow || !target || (fields.action === 'ASSIGN' && !target.active)) throw unavailable();
  const level = STAFFING_LEVELS[fields.level]!;
  const rank = await actorRank(client, a);
  if (level.rank > rank || (fields.action === 'ASSIGN' && fields.userId === a.userId)) throw unavailable();
  const active = await activeAssignments(client, a.firmId, id);
  const existing = active.find(x => x.userId === fields.userId) ?? null;
  if (fields.action === 'REVOKE' && (existing === null || existing.id !== fields.assignmentId || existing.staffingLevel !== fields.level))
    throw refusal('revision.stale', 'The assignment changed. Refresh and review again.');
  if (fields.action === 'ASSIGN') {
    if (existing !== null || (fields.level === 'ENGAGEMENT_PARTNER' && active.some(x => x.staffingLevel === fields.level)))
      throw refusal('staffing.conflict', 'The requested assignment is no longer available.');
    if (!level.identities.includes(target.role))
      throw refusal('staffing.ineligible', 'This person\'s role cannot be staffed at that level.');
    const membership = await client.membership.findUnique({ where: { userId_engagementId: { userId: fields.userId, engagementId: id } }, select: { role: true } });
    if (membership && membership.role !== level.membershipRole)
      throw refusal('staffing.conflict', 'This person already holds another engagement assignment; change it there first.');
    if (await onSeparatedTeam(client, { firmId: a.firmId, clientId: engagement.clientId, engagementId: id }, fields.userId))
      throw refusal('staffing.independence', 'The audit and the accounts preparation of one client need separate teams. This person works or worked on the other one.');
  }
  const certifications = await certified(client, a.firmId, fields.userId);
  if (fields.action === 'ASSIGN' && level.rank >= 3 && !certifications.any)
    throw refusal('staffing.certification', 'Partner and Manager levels need current certification.');
  const at = new Date();
  const grants = await client.roleGrant.findMany({
    where: { firmId: a.firmId, userId: fields.userId, clientId: engagement.clientId, engagementId: id, revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
    orderBy: { id: 'asc' }, select: { id: true, capability: true, reason: true, expiresAt: true }, take: 1001,
  });
  if (grants.length > 1000) throw unavailable();
  const removesLocalGrant = fields.action === 'REVOKE' && grants.some(g => g.reason?.startsWith(STAFFING_PREFIX) === true);
  // Client SharePoint sites are not provisioned here (D-P59), so a staffing change never touches Microsoft 365.
  const sharePointEffect = fields.action === 'ASSIGN'
    ? 'No client SharePoint site change: client sites are not provisioned in this deployment.'
    : 'No client SharePoint site change: client sites are not provisioned in this deployment; other active assignments keep their access.';
  const requestHash = requestHashOf(a, id, requestId, fields);
  const reviewBasis = sha256({
    firmId: a.firmId, userId: a.userId, generation: a.generation, id, engagementGeneration: engagement.version,
    clientGeneration: clientRow.inputGeneration.toString(), fields, targetEpoch: target.epoch, targetActive: target.active,
    targetRole: target.role, targetName: nameOf(target), rank,
    active: active.map(x => ({ id: x.id, userId: x.userId, level: x.staffingLevel })),
    certifications: certifications.entries, grants: grants.map(g => ({ ...g, expiresAt: g.expiresAt?.toISOString() ?? null })),
    day: todayDay(),
  });
  return {
    engagementId: id, requestId, requestHash, reviewBasis, fields, userName: nameOf(target), authorizationRole: level.role,
    certified: certifications.any, removesLocalGrant, sharePointEffect,
    // Most completion records ask for the same role on the team as in the firm, so say it before somebody is placed below their own.
    ...(fields.action === 'ASSIGN' && level.membershipRole !== target.role && { limitation: BELOW_OWN_ROLE }), targetEpoch: String(target.epoch),
    engagementGeneration: String(engagement.version), clientGeneration: clientRow.inputGeneration.toString(),
  };
}

type Envelope = { requestId: string | null; fields: StaffingChangeFields | null; requestHash: string | null; reviewBasis: string | null; reviewed: boolean };
function envelope(body: unknown): Envelope {
  const input = record(body) ?? {};
  return {
    requestId: requestGuid(field(input, 'requestId')), fields: canonicalStaffingFields(field(input, 'fields')),
    requestHash: hashText(field(input, 'requestHash')), reviewBasis: hashText(field(input, 'reviewBasis')),
    reviewed: field(input, 'reviewed') === true,
  };
}

/** Source StaffingChangeWorkspace.PreviewAsync. */
export async function previewStaffingChange(a: Actor, id: string, body: unknown): Promise<PreviewView> {
  const engagement = await engagementOf(db, a.firmId, id);
  if (!(await authorized(db, a, engagement))) throw unavailable();
  const r = envelope(body);
  if (r.requestId === null || r.fields === null) throw refusal('request.invalid', 'Select the exact staffing change.');
  const preview = await previewIn(db, a, engagement!, r.requestId, r.fields);
  if (!(await authorized(db, a, engagement))) throw unavailable();
  return preview;
}

async function lockStaffing(tx: Tx, a: Actor, engagement: Engagement, targetId: string) {
  await lockFirm(tx, a.firmId);
  await lockClient(tx, a.firmId, engagement.clientId);
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagement.id}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${a.userId}::uuid FOR SHARE`;
  if (targetId !== a.userId) await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${targetId}::uuid FOR UPDATE`;
}

/** Source StaffingService.AssignAsync inside the locked transaction; the checks already ran in the preview. */
async function assignIn(tx: Tx, a: Actor, engagement: Engagement, fields: StaffingChangeFields, now: Date) {
  const level = STAFFING_LEVELS[fields.level]!;
  const target = await tx.user.findUniqueOrThrow({ where: { id: fields.userId }, select: { role: true } });
  const { id: engagementId, clientId } = engagement;
  await tx.membership.upsert({
    where: { userId_engagementId: { userId: fields.userId, engagementId } },
    create: { userId: fields.userId, firmId: a.firmId, clientId, engagementId, role: level.membershipRole },
    update: {},
  });
  // Source reuse of an existing role grant: a capability already held on this engagement is not granted twice.
  const held = new Set((await tx.roleGrant.findMany({
    where: { firmId: a.firmId, userId: fields.userId, clientId, engagementId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    select: { capability: true },
  })).map(g => g.capability));
  const reason = STAFFING_PREFIX + level.label;
  const missing = staffingCapabilities(level.membershipRole, target.role).filter(c => !held.has(c));
  if (missing.length > 0)
    await tx.roleGrant.createMany({ data: missing.map(capability => ({
      userId: fields.userId, capability, firmId: a.firmId, clientId, engagementId, grantedBy: a.userId, grantedAt: now, reason,
    })) });
  const assignment = await tx.engagementStaffAssignment.create({ data: {
    id: uuidv7(), firmId: a.firmId, clientId, engagementId, userId: fields.userId, staffingLevel: fields.level,
    membershipRole: level.membershipRole, assignedAt: now, assignedByUserId: a.userId,
  } });
  await tx.auditEvent.create({ data: { engagementId, actorId: a.userId, action: 'ENGAGEMENT_STAFFING_ASSIGNED', resourceType: 'EngagementStaffAssignment',
    resourceId: assignment.id, payload: { assignmentId: assignment.id, userId: fields.userId, staffingLevel: fields.level,
      membershipRole: level.membershipRole, grantedCapabilities: missing } } });
  return assignment.id;
}

/** Source StaffingService.RevokeAsync: revoke the staffing record and its own grants, and end the person's sessions. */
async function revokeIn(tx: Tx, a: Actor, engagement: Engagement, fields: StaffingChangeFields, now: Date) {
  const { id: engagementId, clientId } = engagement;
  const stamped = await tx.engagementStaffAssignment.updateMany({
    where: { firmId: a.firmId, id: fields.assignmentId!, engagementId, userId: fields.userId, revokedAt: null },
    data: { revokedAt: now, revokedByUserId: a.userId },
  });
  if (stamped.count !== 1) throw refusal('revision.stale', 'The assignment changed. Refresh and review again.');
  const revoked = await tx.roleGrant.updateMany({
    where: { firmId: a.firmId, userId: fields.userId, clientId, engagementId, revokedAt: null, reason: { startsWith: STAFFING_PREFIX } },
    data: { revokedAt: now, revokedBy: a.userId },
  });
  // The membership is what opens the file (R23-D08): it stays only while another right that names this engagement needs it.
  const membershipRemoved = await tx.roleGrant.count({ where: { firmId: a.firmId, userId: fields.userId, clientId, engagementId,
    revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } }) === 0;
  if (membershipRemoved) await tx.membership.deleteMany({ where: { userId: fields.userId, engagementId, firmId: a.firmId } });
  // Source SessionEpoch++: every session the person started before now ends.
  await tx.identitySessionRevocation.create({ data: { userId: fields.userId, revokedBefore: now } });
  await tx.auditEvent.create({ data: { engagementId, actorId: a.userId, action: 'ENGAGEMENT_STAFFING_REVOKED', resourceType: 'EngagementStaffAssignment',
    resourceId: fields.assignmentId, payload: { assignmentId: fields.assignmentId, userId: fields.userId, staffingLevel: fields.level,
      revokedGrantCount: revoked.count, membershipRemoved } } });
  return fields.assignmentId!;
}

type ReceiptRow = { id: string; assignmentId: string; engagementId: string; actorId: string; requestId: string; requestHash: string; reviewBasis: string; previewJson: string; createdAt: Date };
const receiptView = (row: ReceiptRow) => ({
  id: row.id, assignmentId: row.assignmentId, engagementId: row.engagementId, actorId: row.actorId, requestId: row.requestId,
  requestHash: row.requestHash, reviewBasis: row.reviewBasis, preview: JSON.parse(row.previewJson) as PreviewView, createdAt: row.createdAt.toISOString(),
});
export type StaffingChangeReceipt = ReturnType<typeof receiptView>;

/** Source StaffingChangeWorkspace.ExecuteAsync: the reviewed change once, with its retained receipt. */
export async function executeStaffingChange(a: Actor, id: string, body: unknown): Promise<StaffingChangeReceipt> {
  const first = await engagementOf(db, a.firmId, id);
  if (!(await authorized(db, a, first))) throw unavailable();
  const r = envelope(body);
  if (!r.reviewed || r.requestId === null || r.fields === null || r.requestHash === null || r.reviewBasis === null ||
      r.requestHash !== requestHashOf(a, id, r.requestId, r.fields))
    throw refusal('request.invalid', 'Preview and confirm the exact staffing change.');
  const { requestId, fields, requestHash, reviewBasis } = r;
  return db.$transaction(async tx => {
    await lockStaffing(tx, a, first!, fields.userId);
    const engagement = await engagementOf(tx, a.firmId, id);
    if (!(await authorized(tx, a, engagement))) throw unavailable();
    const prior = await tx.engagementStaffingChange.findUnique({ where: { firmId_actorId_requestId: { firmId: a.firmId, actorId: a.userId, requestId } } });
    if (prior) {
      if (prior.engagementId !== id || prior.requestHash !== requestHash)
        throw refusal('idempotency.conflict', 'A changed staffing action cannot reuse the request.');
      return receiptView(prior);
    }
    const preview = await previewIn(tx, a, engagement!, requestId, fields);
    if (preview.reviewBasis !== reviewBasis) throw refusal('revision.stale', 'Staffing context changed. Review again.');
    const now = new Date();
    const assignmentId = fields.action === 'ASSIGN' ? await assignIn(tx, a, engagement!, fields, now) : await revokeIn(tx, a, engagement!, fields, now);
    const row = await tx.engagementStaffingChange.create({ data: {
      id: uuidv7(), firmId: a.firmId, engagementId: id, assignmentId, targetUserId: fields.userId, actorId: a.userId,
      actorGeneration: a.generation, requestId, action: fields.action, requestHash, reviewBasis, previewJson: JSON.stringify(preview), createdAt: now,
    } });
    // Re-authorize before commit, so an actor who revoked their own authority leaves nothing behind.
    if (!(await authorized(tx, a, engagement))) throw unavailable();
    return receiptView(row);
  });
}

/** Source StaffingChangeWorkspace.LookupAsync: the actor's own receipt, only for its exact request hash. */
export async function lookupStaffingChange(a: Actor, id: string, requestIdRaw: string, hashRaw: unknown) {
  const requestId = requestGuid(requestIdRaw), hash = hashText(hashRaw);
  const engagement = await engagementOf(db, a.firmId, id);
  if (!(await authorized(db, a, engagement)) || requestId === null || hash === null) throw unavailable();
  return db.$transaction(async tx => {
    // Wait for the firm lock, so absence is definitive only after an in-flight writer finishes.
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${a.firmId}::uuid FOR SHARE`;
    const row = await tx.engagementStaffingChange.findUnique({ where: { firmId_actorId_requestId: { firmId: a.firmId, actorId: a.userId, requestId } } });
    if (row && (row.engagementId !== id || row.requestHash !== hash))
      throw refusal('idempotency.conflict', 'This reference belongs to another staffing change.');
    if (!(await authorized(tx, a, engagement))) throw unavailable();
    return { found: row !== null, receipt: row ? receiptView(row) : null };
  });
}

/**
 * Source POST /api/ui/engagements/{id}/staffing (StaffingService.AssignAsync without a review receipt). The caller has
 * already confirmed the client-site review; the same checks run inside one locked transaction. This is also how a new
 * engagement gets its first Engagement Partner, see {@link mayAssign}.
 */
export async function assignStaffing(a: Actor, id: string, userIdRaw: unknown, levelRaw: unknown): Promise<string> {
  const fields = canonicalStaffingFields({ action: 'ASSIGN', userId: userIdRaw, level: levelRaw, assignmentId: null });
  if (fields === null) throw refusal('request.invalid', 'Select a staff member and level.');
  const first = await engagementOf(db, a.firmId, id);
  if (!(await mayAssign(db, a, first, fields))) throw denied();
  return db.$transaction(async tx => {
    await lockStaffing(tx, a, first!, fields.userId);
    const engagement = await engagementOf(tx, a.firmId, id);
    if (!(await mayAssign(tx, a, engagement, fields))) throw denied();
    const existing = await tx.engagementStaffAssignment.findFirst({ where: { firmId: a.firmId, engagementId: id, userId: fields.userId, revokedAt: null } });
    // Source: the same level again is the existing assignment; another level is a conflict.
    if (existing) {
      if (existing.staffingLevel === fields.level) return existing.id;
      throw refusal('staffing.conflict', 'This person is already staffed at another level; revoke that assignment first.');
    }
    await previewIn(tx, a, engagement!, uuidv7(), fields);
    const assignmentId = await assignIn(tx, a, engagement!, fields, new Date());
    if (!(await mayAssign(tx, a, engagement, fields))) throw denied();
    return assignmentId;
  });
}

/**
 * The Engagement Partner page of an engagement without an approver (docs/parity D-P5), for those who may name one: the
 * partners of the firm, with the staffing rule that stops each one who cannot be chosen. Once they have named the partner
 * it shows only that name, because the file belongs to its team from then on.
 */
export async function engagementPartnerChoice(a: Actor, id: string) {
  const engagement = await db.engagement.findFirst({ where: { firmId: a.firmId, id },
    select: { clientId: true, name: true, serviceRoute: true, periodStart: true, periodEnd: true, client: { select: { name: true } }, memberships: { select: { userId: true, role: true } } } });
  const authority = engagement && await approverNamingAuthority(a, engagement.clientId);
  if (!engagement || !authority) throw refusal('scope.denied', 'The Engagement Partner of this engagement is not yours to choose.');
  const scope = { firmId: a.firmId, clientId: engagement.clientId, engagementId: id };
  const chosen = await db.engagementStaffAssignment.findFirst({ where: { ...scope, staffingLevel: 'ENGAGEMENT_PARTNER', assignedByUserId: a.userId, revokedAt: null }, select: { userId: true } });
  if (chosen === null && engagement.memberships.some(place => place.role === 'APPROVER'))
    throw refusal('scope.denied', 'This engagement already has an approver, who manages its team.');
  const partners = await db.user.findMany({
    where: chosen ? { id: chosen.userId } : { id: { not: a.userId }, active: true, role: 'APPROVER', grants: { some: ACTIVE_GRANT(a.firmId, new Date()) } },
    orderBy: [{ displayName: 'asc' }, { email: 'asc' }, { id: 'asc' }], select: { id: true, displayName: true, email: true }, take: 100,
  });
  const problem = async (userId: string) => engagement.memberships.some(place => place.userId === userId) ? 'OTHER_PLACE' as const
    : await onSeparatedTeam(db, scope, userId) ? 'SEPARATE_TEAM' as const
      : (await certified(db, a.firmId, userId)).any ? null : 'CERTIFICATION' as const;
  return {
    engagementId: id, clientId: engagement.clientId, clientName: engagement.client.name, serviceRoute: uiServiceRoute(engagement),
    periodStart: uiDate(engagement.periodStart), periodEnd: uiDate(engagement.periodEnd), canOpenClient: authority === 'CLIENT_PREPARATION',
    partner: chosen ? nameOf(partners[0]!) : null,
    candidates: chosen ? [] : await Promise.all(partners.map(async partner => ({ userId: partner.id, name: nameOf(partner), problem: await problem(partner.id) }))),
  };
}

/** Source POST /api/ui/engagements/{id}/staffing/{assignmentId}/revoke (StaffingService.RevokeAsync). */
export async function revokeStaffing(a: Actor, id: string, assignmentId: string): Promise<void> {
  const first = await engagementOf(db, a.firmId, id);
  if (!(await authorized(db, a, first))) throw denied();
  const assignment = await db.engagementStaffAssignment.findFirst({ where: { firmId: a.firmId, engagementId: id, id: assignmentId } });
  if (!assignment) throw denied();
  await db.$transaction(async tx => {
    await lockStaffing(tx, a, first!, assignment.userId);
    const engagement = await engagementOf(tx, a.firmId, id);
    if (!(await authorized(tx, a, engagement))) throw denied();
    const current = await tx.engagementStaffAssignment.findFirst({ where: { firmId: a.firmId, engagementId: id, id: assignmentId } });
    if (!current) throw denied();
    if (current.revokedAt) return;
    if (STAFFING_LEVELS[current.staffingLevel]!.rank > (await actorRank(tx, a)))
      throw refusal('scope.denied', 'You cannot change staffing above your own level.');
    await revokeIn(tx, a, engagement!, { action: 'REVOKE', userId: current.userId, level: current.staffingLevel, assignmentId }, new Date());
    if (!(await authorized(tx, a, engagement))) throw denied();
  });
}

/** Source StaffingService.ListAsync rows for the active staffing assignments of one engagement. */
export async function staffedTeamRows(client: Client, firmId: string, engagementId: string) {
  const rows = await client.engagementStaffAssignment.findMany({ where: { firmId, engagementId, revokedAt: null }, take: 1000 });
  const users = await client.user.findMany({ where: { id: { in: rows.map(r => r.userId) }, active: true }, select: { id: true, displayName: true, email: true } });
  const byId = new Map(users.map(u => [u.id, u]));
  const certifiedUsers = new Set<string>();
  for (const userId of new Set(rows.map(r => r.userId))) if ((await certified(client, firmId, userId)).any) certifiedUsers.add(userId);
  return rows.flatMap(r => {
    const user = byId.get(r.userId);
    const level = STAFFING_LEVELS[r.staffingLevel];
    return user && level ? [{ assignmentId: r.id, userId: r.userId, name: nameOf(user), rank: level.rank, levelLabel: level.label,
      authorizationRole: level.role, certified: certifiedUsers.has(r.userId) }] : [];
  });
}

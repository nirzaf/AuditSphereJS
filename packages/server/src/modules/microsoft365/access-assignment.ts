import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { roleCapabilityAllowed, type Capability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { withGrantLock } from './access-revocation.js';
import { catalogue } from './administration.js';
import { fingerprint } from './tenant-administration.js';

const id = z.guid().toLowerCase();
export const proposal = z.strictObject({
  userId: id, role: z.enum(catalogue), scopeKind: z.enum(['FIRM_WIDE', 'CLIENT', 'GROUP', 'ENGAGEMENT']),
  clientId: id.nullable(), engagementId: id.nullable(), groupId: id.nullable(), replacesGrantId: id.nullable(),
  effectiveFrom: z.iso.datetime().nullable(), expiresAt: z.iso.datetime().nullable(),
  reason: z.string().max(1000).trim().min(5), confirmScopeExpansion: z.literal(false),
});
const assignment = z.strictObject({ request: proposal.extend({ confirmScopeExpansion: z.literal(true) }),
  reviewed: z.literal(true), reviewDigest: z.string().regex(/^[a-f0-9]{64}$/) });
type Proposal = z.infer<typeof proposal>;
const mappings = new Map<string, Capability>([
  ['ADMIN:Administrator', 'ENGAGEMENT_READ'], ['PREPARER:Staff', 'ENGAGEMENT_READ'],
  ['BILLING:FinanceManager', 'PRACTICE_MANAGE'], ['BILLING:FinanceReviewer', 'PRACTICE_POST'],
]);

async function evaluate(tx: Prisma.TransactionClient, actor: StaffSessionActor, p: Proposal) {
  const { firmId } = actor;
  const target = await tx.user.findFirst({ where: { id: p.userId, grants: { some: { firmId } } },
    select: { role: true, active: true, tenantId: true, entraObjectId: true,
      grants: { where: { firmId }, orderBy: { id: 'asc' }, take: 501 } } });
  if (!target) throw new UiError(403, 'scope.denied');
  if (target.grants.length >= 500) throw new UiError(409, 'access.limit');
  const now = new Date();
  const active = target.grants.filter(g => !g.revokedAt && g.grantedAt <= now && (!g.expiresAt || g.expiresAt > now));
  const prior = active.find(g => g.id === p.replacesGrantId);
  const capability = mappings.get(target.role + ':' + p.role);
  const blockingReasons: string[] = [];
  if (!target.active) blockingReasons.push('This identity is disabled.');
  if (actor.userId === p.userId) blockingReasons.push('Another administrator must change your access.');
  if (!capability || !roleCapabilityAllowed(target.role, capability))
    blockingReasons.push('This role has no supported local grant for the existing identity role.');
  if (p.groupId || p.engagementId || !(p.scopeKind === 'CLIENT' && p.clientId || p.scopeKind === 'FIRM_WIDE' && !p.clientId))
    blockingReasons.push('Select one client or firm-wide access. Engagement assignments require team review.');
  const independenceImpact: string[] = [];
  if (p.clientId) {
    // Acceptance changes serialize on the client row. Re-read under that lock at publication.
    const clients = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client"
      WHERE "firmId" = ${firmId}::uuid AND id = ${p.clientId}::uuid FOR UPDATE`;
    if (!clients.length) blockingReasons.push('The client scope is unavailable.');
    else {
      const checks = await tx.clientAcceptanceClearance.findMany({ where: { firmId, clientId: p.clientId,
        engagementId: null, area: { equals: 'Independence', mode: 'insensitive' } }, select: { status: true } });
      if (checks.some(c => c.status === 'HOLD')) blockingReasons.push('Release the client independence hold before granting access.');
      else if (!checks.length) independenceImpact.push('No independence clearance is recorded. Confirm independence before granting access.');
      else if (checks.some(c => c.status !== 'CLEARED')) independenceImpact.push('Client independence clearance is pending or conditional.');
    }
  }
  // A firm-wide grant covers every client (clientAcceptanceAuthority), so a hold on any client blocks it too.
  // The held client ids enter the review digest, so a hold recorded after preview makes the review stale.
  let heldClientIds: string[] = [];
  if (p.scopeKind === 'FIRM_WIDE' && !p.clientId) {
    const held = await tx.clientAcceptanceClearance.findMany({ where: { firmId, engagementId: null, status: 'HOLD',
      area: { equals: 'Independence', mode: 'insensitive' } }, select: { clientId: true }, distinct: ['clientId'],
      orderBy: { clientId: 'asc' } });
    heldClientIds = held.map(h => h.clientId);
    if (heldClientIds.length) {
      const count = heldClientIds.length === 1 ? 'one client' : heldClientIds.length + ' clients';
      if (p.role === 'Administrator')
        independenceImpact.push(`An independence hold is recorded on ${count}. Firm-wide administrator access includes them.`);
      else blockingReasons.push(`An independence hold is recorded on ${count}. Release it or grant access client by client.`);
    }
  }
  if (p.effectiveFrom && Date.parse(p.effectiveFrom) > now.getTime() + 60000)
    blockingReasons.push('Access must start on approval.');
  if (p.expiresAt && Date.parse(p.expiresAt) <= now.getTime() + 300000)
    blockingReasons.push('Expiry must be more than five minutes away.');
  if (p.replacesGrantId && (!prior || prior.engagementId || prior.capability !== capability))
    blockingReasons.push('Replace an active local grant for the same capability.');
  if (p.role === 'Administrator') {
    if (p.clientId) blockingReasons.push('Administrator access requires firm-wide scope.');
    if (p.expiresAt && !await tx.roleGrant.findFirst({ where: { firmId, userId: actor.userId,
      clientId: null, engagementId: null, revokedAt: null, grantedAt: { lte: now },
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(p.expiresAt) } }] } }))
      blockingReasons.push('A separate administrator must remain authorized beyond the expiry.');
  }
  const remaining = active.filter(g => g.id !== prior?.id);
  if (remaining.some(g => !g.engagementId && g.capability === capability && g.clientId === p.clientId))
    blockingReasons.push('This grant already exists. Select it for replacement to change expiry.');
  if (target.role === 'BILLING' && active.some(g => g.capability !== capability &&
      ['PRACTICE_MANAGE', 'PRACTICE_POST'].includes(g.capability) && (!g.clientId || !p.clientId || g.clientId === p.clientId)))
    blockingReasons.push('Separate finance management and review for this scope.');
  const currentAccess = active.map(g => ({ grantId: g.id, role: target.role + ' · ' + g.capability,
    scopeKind: g.engagementId ? 'ENGAGEMENT' : g.clientId ? 'CLIENT' : 'FIRM_WIDE', clientId: g.clientId,
    engagementId: g.engagementId, groupId: null, grantedAt: g.grantedAt, expiresAt: g.expiresAt, groupGrant: false }));
  const until = p.expiresAt ? Date.parse(p.expiresAt) : Infinity;
  const previousEnd = prior?.expiresAt?.getTime() ?? Infinity;
  const scopeExpansion = !prior || (prior.clientId !== null && prior.clientId !== p.clientId) || until > previousEnd;
  const scopeReduction = !!prior && ((p.clientId !== null && prior.clientId !== p.clientId) || until < previousEnd);
  const review = { userId: p.userId, userKind: 'Staff', currentAccess, scopeExpansion, scopeReduction,
    addedCapabilities: capability && !active.some(g => g.capability === capability) ? [capability] : [],
    removedCapabilities: [], independenceImpact, blockingReasons,
    warnings: ['Local grants only. Microsoft directory status is unverified. Engagement membership is unchanged.'] };
  const key = fingerprint(actor.sessionId, actor.generation, actor.userId, firmId, JSON.stringify(p));
  const digest = fingerprint(key, JSON.stringify({ target, review, capability, heldClientIds }));
  return { key, digest, capability, prior, now, review: { ...review, proposed: {
    grantId: '00000000-0000-0000-0000-000000000000', role: p.role + ' · ' + (capability ?? 'Unsupported'),
    scopeKind: p.scopeKind, clientId: p.clientId, engagementId: p.engagementId, groupId: p.groupId,
    grantedAt: now, expiresAt: p.expiresAt, groupGrant: false } } };
}

export function previewAccess(actor: StaffSessionActor, body: unknown) {
  const parsed = proposal.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'review.required');
  return withGrantLock(actor, parsed.data.userId, async tx => {
    const { review, digest } = await evaluate(tx, actor, parsed.data);
    return { review, digest };
  });
}

export function assignAccess(actor: StaffSessionActor, body: unknown) {
  const parsed = assignment.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'review.required');
  const { request, reviewDigest } = parsed.data;
  const p = proposal.parse({ ...request, confirmScopeExpansion: false });
  return withGrantLock(actor, p.userId, async tx => {
    const { firmId, userId: actorId } = actor;
    const { key, digest, review, capability, prior, now } = await evaluate(tx, actor, p);
    const receipt = fingerprint(key, reviewDigest);
    const result = (grantId: string) => ({ grantId, groupGrant: false, replaced: !!p.replacesGrantId });
    if (reviewDigest !== digest) {
      const event = await tx.securityEvent.findFirst({ where: { actorId, action: 'ACCESS_GRANT_ASSIGNED',
        detail: { path: ['receipt'], equals: receipt } } });
      const detail = event?.detail;
      if (detail && typeof detail === 'object' && !Array.isArray(detail) && typeof detail.grantId === 'string' &&
          review.currentAccess.some(g => g.grantId === detail.grantId)) return result(detail.grantId);
      throw new UiError(409, 'revision.stale');
    }
    if (!capability || review.blockingReasons.length) throw new UiError(400, 'roles.blocked', review.blockingReasons[0]);
    const detail = { firmId, targetUserId: p.userId, capability, reason: p.reason };
    if (prior) {
      const change = await tx.roleGrant.updateMany({ where: { id: prior.id, firmId, revokedAt: null },
        data: { revokedAt: now, revokedBy: actorId } });
      if (!change.count) throw new UiError(409, 'revision.stale');
      await recordSecurityEvent(tx, { actorId, action: 'ACCESS_GRANT_REVOKED',
        detail: { ...detail, grantId: prior.id, clientId: prior.clientId } });
    }
    const grant = await tx.roleGrant.create({ data: { firmId, userId: p.userId, capability, clientId: p.clientId,
      grantedAt: now, grantedBy: actorId, expiresAt: p.expiresAt, reason: p.reason } });
    await tx.staffSession.updateMany({ where: { userId: p.userId, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now } });
    await recordSecurityEvent(tx, { actorId, action: 'ACCESS_GRANT_ASSIGNED',
      detail: { ...detail, grantId: grant.id, clientId: p.clientId, replaced: p.replacesGrantId, receipt, reviewDigest } });
    return result(grant.id);
  });
}

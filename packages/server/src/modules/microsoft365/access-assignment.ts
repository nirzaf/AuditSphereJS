import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { roleCapabilityAllowed, type Capability, type StaffRole } from '../../platform/authorization.js';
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
type Job = { identity: StaffRole; rights: readonly Capability[] };
/**
 * Accounting work belongs to a client, not to one engagement, so its checks ask for a right that covers the client. Firm-wide it
 * opens only the clients on whose teams the person is (R23-D08).
 */
const CLIENT_ACCOUNTS: readonly Capability[] = ['FIELDWORK_WRITE', 'FIELDWORK_FINALIZE', 'NATIVE_PERIOD_MANAGE', 'NATIVE_PERIOD_READINESS', 'NATIVE_EXTERNAL_PERIOD_READ',
  'NATIVE_BOOKKEEPING_PROFILE', 'NATIVE_LEDGER_CAPTURE', 'COUNTERPARTY_MANAGE', 'COUNTERPARTY_REVIEW', 'NATIVE_ACCOUNT_ROLE_MANAGE', 'NATIVE_ACCOUNT_ROLE_REVIEW',
  'NATIVE_OPERATIONAL_OPENING_PREPARE', 'NATIVE_OPERATIONAL_OPENING_APPROVE', 'NATIVE_OPERATIONAL_JOURNAL_DRAFT', 'NATIVE_OPERATIONAL_JOURNAL_REVIEW',
  'NATIVE_OPERATIONAL_JOURNAL_POST', 'NATIVE_OPERATIONAL_JOURNAL_REVERSE', 'NATIVE_INVOICE_DRAFT', 'NATIVE_INVOICE_SUBMIT', 'NATIVE_INVOICE_REVIEW', 'NATIVE_INVOICE_APPROVE',
  'NATIVE_CREDIT_SUBMIT', 'NATIVE_CREDIT_REVIEW', 'NATIVE_CREDIT_APPROVE', 'NATIVE_OPEN_ITEM_READ', 'NATIVE_OPEN_ITEM_ALLOCATE_PREPARE', 'NATIVE_OPEN_ITEM_ALLOCATE_REVIEW',
  'NATIVE_MANUAL_SETTLEMENT_DRAFT'];
const auditor = (identity: StaffRole, ...own: Capability[]): Job => ({ identity, rights: ['ENGAGEMENT_READ', ...own, ...CLIENT_ACCOUNTS.filter(right => roleCapabilityAllowed(identity, right))] });
/**
 * What an administrator gives with each role (docs/parity D-P87): the role of the identity, which is a ceiling, and the rights
 * for work that belongs to the firm or to a client. Work on an engagement comes from its team.
 * The first right names the grant in the answer.
 */
const JOBS: Partial<Record<(typeof catalogue)[number], Job>> = {
  Administrator: { identity: 'ADMIN', rights: ['ENGAGEMENT_READ'] },
  Partner: auditor('APPROVER', 'COMMERCIAL_MANAGE', 'RISK_MANAGE', 'RISK_PARTNER_CLEAR', 'CURRENCY_CONFIGURE', 'CONSOLIDATION_CREATE', 'DOCUMENT_TEMPLATE_MANAGE',
    'NATIVE_PRACTICE_FORECAST_READ', 'NATIVE_PROCEDURE_INBOX', 'TAXONOMY_MANAGE'),
  Manager: auditor('REVIEWER', 'CURRENCY_CONFIGURE', 'CONSOLIDATION_CREATE', 'NATIVE_PROCEDURE_INBOX', 'TAXONOMY_MANAGE'),
  Senior: auditor('PREPARER'),
  Staff: auditor('PREPARER'),
  FinanceManager: { identity: 'BILLING', rights: ['PRACTICE_MANAGE', 'PRACTICE_READ'] },
  FinanceReviewer: { identity: 'BILLING', rights: ['PRACTICE_POST', 'PRACTICE_READ', 'PRACTICE_REOPEN_PERIOD'] },
  QualityPartner: { identity: 'APPROVER', rights: ['EQR_DECIDE'] },
};
/** Rights that only make sense for the whole firm. A role for one client leaves them out. */
const FIRM_RIGHTS: readonly Capability[] = ['CURRENCY_CONFIGURE', 'CONSOLIDATION_CREATE', 'DOCUMENT_TEMPLATE_MANAGE', 'NATIVE_PRACTICE_FORECAST_READ', 'NATIVE_PROCEDURE_INBOX', 'PRACTICE_REOPEN_PERIOD', 'TAXONOMY_MANAGE'];
const ROLE_NAMES: Record<StaffRole, string> = { ADMIN: 'administrator', APPROVER: 'Partner', REVIEWER: 'manager', PREPARER: 'staff', BILLING: 'finance' };

async function evaluate(tx: Prisma.TransactionClient, actor: StaffSessionActor, p: Proposal) {
  const { firmId } = actor;
  const target = await tx.user.findFirst({ where: { id: p.userId,
    OR: [{ grants: { some: { firmId } } }, { firmIdentityBindings: { some: { firmId } } }] },
    select: { email: true, role: true, active: true, tenantId: true, entraObjectId: true,
      grants: { where: { firmId }, orderBy: { id: 'asc' }, take: 501 } } });
  if (!target) throw new UiError(403, 'scope.denied');
  if (target.grants.length >= 500) throw new UiError(409, 'access.limit');
  const now = new Date();
  const active = target.grants.filter(g => !g.revokedAt && g.grantedAt <= now && (!g.expiresAt || g.expiresAt > now));
  const prior = active.find(g => g.id === p.replacesGrantId);
  const job = JOBS[p.role], rights = (job?.rights ?? []).filter(right => p.scopeKind === 'FIRM_WIDE' || !FIRM_RIGHTS.includes(right));
  // A replacement renews one right. Otherwise the person gets every right of the role they do not have yet.
  const missing = prior ? rights.filter(right => right === prior.capability)
    : rights.filter(right => !active.some(g => !g.engagementId && g.capability === right && (!g.clientId || g.clientId === p.clientId)));
  const newRole = job && job.identity !== target.role ? job.identity : null;
  const blockingReasons: string[] = [];
  if (!target.active) blockingReasons.push('This identity is disabled.');
  if (actor.userId === p.userId) blockingReasons.push('Another administrator must change your access.');
  if (!job) blockingReasons.push('This role is not used here. Choose another one.');
  if (newRole) {
    const [elsewhere, seat] = await Promise.all([
      tx.roleGrant.findFirst({ where: { userId: p.userId, firmId: { not: firmId }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true } }),
      tx.membership.findFirst({ where: { userId: p.userId, firmId: { not: firmId } }, select: { userId: true } }),
    ]);
    if (elsewhere || seat) blockingReasons.push('This person also works for another firm, so their role cannot be changed here.');
    if (active.some(g => !roleCapabilityAllowed(newRole, g.capability as Capability)))
      blockingReasons.push(`End the access that does not fit the role ${ROLE_NAMES[newRole]} first.`);
  }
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
  if (p.effectiveFrom && Date.parse(p.effectiveFrom) > now.getTime() + 60000)
    blockingReasons.push('Access must start on approval.');
  if (p.expiresAt && Date.parse(p.expiresAt) <= now.getTime() + 300000)
    blockingReasons.push('Expiry must be more than five minutes away.');
  if (p.replacesGrantId && (!prior || prior.engagementId || !rights.includes(prior.capability as Capability)))
    blockingReasons.push('Replace an active local grant for the same capability.');
  if (p.role === 'QualityPartner' && p.clientId) blockingReasons.push('Quality partner access requires firm-wide scope.');
  if (p.role === 'Administrator') {
    if (p.clientId) blockingReasons.push('Administrator access requires firm-wide scope.');
    if (p.expiresAt && !await tx.roleGrant.findFirst({ where: { firmId, userId: actor.userId,
      clientId: null, engagementId: null, revokedAt: null, grantedAt: { lte: now },
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(p.expiresAt) } }] } }))
      blockingReasons.push('A separate administrator must remain authorized beyond the expiry.');
  }
  const remaining = active.filter(g => g.id !== prior?.id);
  if (job && !missing.length || remaining.some(g => !g.engagementId && missing.includes(g.capability as Capability) && g.clientId === p.clientId))
    blockingReasons.push('This grant already exists. Select it for replacement to change expiry.');
  if (job?.identity === 'BILLING' && active.some(g => ['PRACTICE_MANAGE', 'PRACTICE_POST'].includes(g.capability) && !rights.includes(g.capability as Capability) && (!g.clientId || !p.clientId || g.clientId === p.clientId)))
    blockingReasons.push('Separate finance management and review for this scope.');
  const currentAccess = active.map(g => ({ grantId: g.id, role: target.role + ' · ' + g.capability,
    scopeKind: g.engagementId ? 'ENGAGEMENT' : g.clientId ? 'CLIENT' : 'FIRM_WIDE', clientId: g.clientId,
    engagementId: g.engagementId, groupId: null, grantedAt: g.grantedAt, expiresAt: g.expiresAt, groupGrant: false }));
  const until = p.expiresAt ? Date.parse(p.expiresAt) : Infinity;
  const previousEnd = prior?.expiresAt?.getTime() ?? Infinity;
  const scopeExpansion = !prior || (prior.clientId !== null && prior.clientId !== p.clientId) || until > previousEnd;
  const scopeReduction = !!prior && ((p.clientId !== null && prior.clientId !== p.clientId) || until < previousEnd);
  const review = { userId: p.userId, userKind: 'Staff', currentAccess, scopeExpansion, scopeReduction,
    addedCapabilities: missing.filter(right => !active.some(g => g.capability === right)),
    removedCapabilities: [], independenceImpact, blockingReasons,
    warnings: ['Local grants only. Microsoft directory status is unverified. Engagement membership is unchanged.',
      ...(newRole ? [`The role of this person changes from ${ROLE_NAMES[target.role as StaffRole] ?? target.role} to ${ROLE_NAMES[newRole]}. They sign in again.`] : [])] };
  // Bind both publication and receipt replay to the reviewed account, independently of grant changes.
  const { grants, ...identity } = target;
  // The digest binds the present role. The receipt must still be found after this request changed it.
  const recipient = { ...identity, role: job?.identity ?? identity.role, email: identity.email.trim().toLowerCase() };
  const key = fingerprint(actor.sessionId, actor.generation, actor.userId, firmId, JSON.stringify(p), JSON.stringify(recipient));
  const digest = fingerprint(key, JSON.stringify({ grants, review, missing, newRole }));
  return { key, digest, missing, newRole, prior, now, review: { ...review, proposed: {
    grantId: '00000000-0000-0000-0000-000000000000', role: p.role + ' · ' + (missing.join(', ') || 'Unsupported'),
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

export type AssignmentResult = { grantId: string; groupGrant: false; replaced: boolean };

export function assignAccess(actor: StaffSessionActor, body: unknown) {
  return assignReviewed(actor, body, async (_tx, result) => result);
}

/** Publishes one reviewed local grant, then lets `finish` add same-transaction work (the invitation intent). */
export function assignReviewed<T>(actor: StaffSessionActor, body: unknown,
  finish: (tx: Prisma.TransactionClient, result: AssignmentResult, targetUserId: string) => Promise<T>) {
  const parsed = assignment.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'review.required');
  const { request, reviewDigest } = parsed.data;
  const p = proposal.parse({ ...request, confirmScopeExpansion: false });
  return withGrantLock(actor, p.userId, async tx => {
    const { firmId, userId: actorId } = actor;
    const { key, digest, review, missing, newRole, prior, now } = await evaluate(tx, actor, p);
    const receipt = fingerprint(key, reviewDigest);
    const result = (grantId: string) => finish(tx, { grantId, groupGrant: false, replaced: !!p.replacesGrantId }, p.userId);
    if (reviewDigest !== digest) {
      const event = await tx.securityEvent.findFirst({ where: { actorId, action: 'ACCESS_GRANT_ASSIGNED',
        detail: { path: ['receipt'], equals: receipt } } });
      const detail = event?.detail;
      if (detail && typeof detail === 'object' && !Array.isArray(detail) && typeof detail.grantId === 'string' &&
          review.currentAccess.some(g => g.grantId === detail.grantId)) return result(detail.grantId);
      throw new UiError(409, 'revision.stale');
    }
    if (review.blockingReasons.length || !missing.length) throw new UiError(400, 'roles.blocked', review.blockingReasons[0]);
    const detail = { firmId, targetUserId: p.userId, reason: p.reason };
    if (newRole) {
      const { role: previousRole } = await tx.user.findUniqueOrThrow({ where: { id: p.userId }, select: { role: true } });
      await tx.user.update({ where: { id: p.userId }, data: { role: newRole } });
      await recordSecurityEvent(tx, { actorId, action: 'STAFF_ROLE_CHANGED', detail: { ...detail, previousRole, role: newRole } });
    }
    if (prior) {
      const change = await tx.roleGrant.updateMany({ where: { id: prior.id, firmId, revokedAt: null },
        data: { revokedAt: now, revokedBy: actorId } });
      if (!change.count) throw new UiError(409, 'revision.stale');
      await recordSecurityEvent(tx, { actorId, action: 'ACCESS_GRANT_REVOKED',
        detail: { ...detail, capability: prior.capability, grantId: prior.id, clientId: prior.clientId } });
    }
    const created: { id: string; capability: Capability }[] = [];
    for (const capability of missing) created.push({ capability, id: (await tx.roleGrant.create({ data: { firmId, userId: p.userId, capability, clientId: p.clientId,
      grantedAt: now, grantedBy: actorId, expiresAt: p.expiresAt, reason: p.reason } })).id });
    await tx.staffSession.updateMany({ where: { userId: p.userId, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now } });
    // The receipt names the first grant, so a repeated request finds the same answer.
    for (const [index, grant] of created.entries()) await recordSecurityEvent(tx, { actorId, action: 'ACCESS_GRANT_ASSIGNED',
      detail: { ...detail, capability: grant.capability, grantId: grant.id, clientId: p.clientId, replaced: p.replacesGrantId, ...(index === 0 && { receipt, reviewDigest }) } });
    return result(created[0]!.id);
  });
}

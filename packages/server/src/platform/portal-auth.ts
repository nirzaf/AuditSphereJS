import { createHash, randomBytes, scrypt as nodeScrypt, timingSafeEqual } from 'node:crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { commercialOnboardingCleared } from '../modules/commercial/public.js';
import { effectiveContact } from './client-contact.js';
import { db } from './db.js';
import { withUnitOfWork, type TransactionClient, type UnitOfWork } from './unit-of-work.js';

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 30 * 60 * 1000;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const PASSWORD_BYTES = 64;
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export type PortalCredentialPurpose = 'INVITATION' | 'PASSWORD_RESET';
export type PortalSessionCredentials = { sessionToken: string; csrfToken: string; expiresAt: Date; mustChangePassword: boolean };
export type PortalIdentity = { id: string; email: string; mustChangePassword: boolean };
export const PORTAL_SESSION_COOKIE = 'auditsphere_portal_session';
export const PORTAL_SOCKET_SESSION_COOKIE = 'auditsphere_portal_socket';

/** Parse only the opaque portal-session cookie; the token itself is never logged or returned. */
export function portalSessionTokenFromCookieHeader(header?: string): string | null {
  for (const item of header?.split(';') ?? []) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== PORTAL_SESSION_COOKIE) continue;
    try { return decodeURIComponent(item.slice(separator + 1).trim()) || null; } catch { return null; }
  }
  return null;
}

/** The duplicate HttpOnly cookie is scoped only to the Socket.IO endpoint. */
export function portalSocketSessionTokenFromCookieHeader(header?: string): string | null {
  for (const item of header?.split(';') ?? []) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== PORTAL_SOCKET_SESSION_COOKIE) continue;
    try { return decodeURIComponent(item.slice(separator + 1).trim()) || null; } catch { return null; }
  }
  return null;
}

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => nodeScrypt(password, salt, PASSWORD_BYTES, SCRYPT_OPTIONS, (error, key) => error ? reject(error) : resolve(key)));
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function equalHex(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
}

/** A login works as long as its contact does. A contact who left the client, or whose dates have passed, is signed out. */
function currentLogin(now: Date) {
  return { active: true, OR: [{ clientContactId: null }, { clientContact: effectiveContact(now) }] };
}

function credentialError(): UnauthorizedException {
  return new UnauthorizedException('Portal credentials are invalid or expired');
}

function validatePassword(password: string): void {
  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 256 || !/[a-z]/i.test(password) || !/\d/.test(password)) {
    throw new ForbiddenException('Password must be at least 12 characters and include a number');
  }
}

async function passwordHash(password: string): Promise<string> {
  validatePassword(password);
  const salt = randomBytes(16);
  const derived = await deriveKey(password, salt);
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

async function passwordMatches(password: string, encoded: string | null): Promise<boolean> {
  const [saltHex, hashHex] = encoded?.split(':') ?? [];
  if (!saltHex || !hashHex || !/^[a-f0-9]{32}$/.test(saltHex) || !/^[a-f0-9]{128}$/.test(hashHex)) {
    await deriveKey(password, randomBytes(16));
    return false;
  }
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await deriveKey(password, Buffer.from(saltHex, 'hex'));
  return timingSafeEqual(expected, actual);
}

async function createSession(portalUserId: string, mustChangePassword: boolean, now: Date): Promise<PortalSessionCredentials> {
  const sessionToken = randomBytes(32).toString('hex');
  const csrfToken = randomBytes(32).toString('hex');
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db.portalSession.create({ data: { portalUserId, tokenHash: digest(sessionToken), csrfHash: digest(csrfToken), mustChangePassword, expiresAt } });
  return { sessionToken, csrfToken, expiresAt, mustChangePassword };
}

// D02. Downloads of released bundles have their own rules. Invitations, uploads and
// workspace subscriptions must stop at release even if a membership timestamp lags.
const operationalEngagement = { state: { notIn: ['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'] } };

async function invitationMembership(tx: TransactionClient, portalMembershipId: string, now: Date) {
  const membership = await tx.portalMembership.findUnique({
    where: { id: portalMembershipId, engagement: operationalEngagement, portalUser: currentLogin(now) },
  });
  if (!membership || membership.releasedAt || membership.revokedAt || membership.archivedAt) throw credentialError();
  if (!membership.advanceClearedAt || membership.advanceClearedAt > now) {
    const proposalCredential = await tx.portalCredentialToken.findFirst({ where: {
      portalMembershipId: membership.id, portalUserId: membership.portalUserId, purpose: 'PROPOSAL_ACCEPTANCE',
      consumedAt: null, expiresAt: { gt: now }, proposal: { status: 'PRESENTED' },
    }, select: { id: true } });
    if (!proposalCredential) throw credentialError();
  } else if (!await commercialOnboardingCleared(tx, membership, now)) {
    throw credentialError();
  }
  return membership;
}

/** Payment activates operational access; a scoped proposal credential permits acceptance-only first login. */
export async function issuePortalInvitation(portalMembershipId: string, now = new Date(), unitOfWork?: UnitOfWork): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);
  await withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    const membership = await invitationMembership(tx, portalMembershipId, now);
    await tx.portalCredentialToken.updateMany({
      where: { portalUserId: membership.portalUserId, purpose: 'INVITATION', consumedAt: null },
      data: { consumedAt: now },
    });
    await tx.portalCredentialToken.create({ data: { portalUserId: membership.portalUserId, portalMembershipId: membership.id, tokenHash: digest(token), purpose: 'INVITATION', expiresAt } });
  }, { isolationLevel: 'RepeatableRead' });
  return { token, expiresAt };
}

/** Reset delivery is an adapter boundary: the raw token is returned once and never persisted or logged. */
export async function issuePortalPasswordReset(email: string, now = new Date()): Promise<{ token: string; expiresAt: Date } | null> {
  const user = await db.portalUser.findFirst({ where: { email: email.trim().toLowerCase(), ...currentLogin(now) }, select: { id: true } });
  if (!user) return null;
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(now.getTime() + RESET_TTL_MS);
  await db.$transaction(async (tx) => {
    await tx.portalCredentialToken.updateMany({ where: { portalUserId: user.id, purpose: 'PASSWORD_RESET', consumedAt: null }, data: { consumedAt: now } });
    await tx.portalCredentialToken.create({ data: { portalUserId: user.id, tokenHash: digest(token), purpose: 'PASSWORD_RESET', expiresAt } });
  });
  return { token, expiresAt };
}

export async function redeemPortalInvitation(token: string, now = new Date()): Promise<PortalSessionCredentials> {
  const tokenHash = digest(token);
  return withUnitOfWork(undefined, async ({ client: tx }) => {
    const credential = await tx.portalCredentialToken.findFirst({
      where: {
        tokenHash, purpose: 'INVITATION', consumedAt: null, expiresAt: { gt: now }, portalMembershipId: { not: null },
        portalUser: currentLogin(now),
        membership: { releasedAt: null, archivedAt: null, revokedAt: null },
      },
      select: { id: true, portalUserId: true, portalMembershipId: true },
    });
    if (!credential) throw credentialError();
    await invitationMembership(tx, credential.portalMembershipId!, now);
    const consumed = await tx.portalCredentialToken.updateMany({ where: { id: credential.id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
    if (consumed.count !== 1) throw credentialError();
    const sessionToken = randomBytes(32).toString('hex');
    const csrfToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await tx.portalSession.create({ data: { portalUserId: credential.portalUserId, tokenHash: digest(sessionToken), csrfHash: digest(csrfToken), mustChangePassword: true, expiresAt } });
    await tx.portalUser.update({ where: { id: credential.portalUserId }, data: { mustChangePassword: true, lastLoginAt: now } });
    return { sessionToken, csrfToken, expiresAt, mustChangePassword: true };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function loginPortalUser(email: string, password: string, now = new Date()): Promise<PortalSessionCredentials> {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await db.portalUser.findFirst({ where: { email: normalizedEmail, ...currentLogin(now) }, select: { id: true, passwordHash: true, mustChangePassword: true } });
  const matches = await passwordMatches(password, user?.passwordHash ?? null);
  if (!user || !matches || user.mustChangePassword) throw credentialError();
  await db.portalUser.update({ where: { id: user.id }, data: { lastLoginAt: now } });
  return createSession(user.id, false, now);
}

export async function completePortalPasswordReset(token: string, password: string, now = new Date()): Promise<void> {
  const tokenHash = digest(token);
  const eligible = await db.portalCredentialToken.findFirst({ where: { tokenHash, purpose: 'PASSWORD_RESET', consumedAt: null, expiresAt: { gt: now }, portalUser: currentLogin(now) }, select: { id: true } });
  if (!eligible) throw credentialError();
  const encoded = await passwordHash(password);
  await db.$transaction(async (tx) => {
    const credential = await tx.portalCredentialToken.findFirst({ where: { tokenHash, purpose: 'PASSWORD_RESET', consumedAt: null, expiresAt: { gt: now }, portalUser: currentLogin(now) }, select: { id: true, portalUserId: true } });
    if (!credential) throw credentialError();
    const consumed = await tx.portalCredentialToken.updateMany({ where: { id: credential.id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
    if (consumed.count !== 1) throw credentialError();
    await tx.portalUser.update({ where: { id: credential.portalUserId }, data: { passwordHash: encoded, mustChangePassword: false } });
    await tx.portalSession.updateMany({ where: { portalUserId: credential.portalUserId, revokedAt: null }, data: { revokedAt: now } });
  });
}

export async function completePortalFirstLogin(sessionToken: string, csrfToken: string, password: string, now = new Date()): Promise<PortalSessionCredentials> {
  const tokenHash = digest(sessionToken);
  const preflight = await db.portalSession.findFirst({
    where: { tokenHash, csrfHash: digest(csrfToken), revokedAt: null, expiresAt: { gt: now }, mustChangePassword: true, portalUser: { ...currentLogin(now), mustChangePassword: true } },
    select: { id: true },
  });
  if (!preflight) throw credentialError();
  const encoded = await passwordHash(password);
  return db.$transaction(async (tx) => {
    const current = await tx.portalSession.findFirst({
      where: { tokenHash, csrfHash: digest(csrfToken), revokedAt: null, expiresAt: { gt: now }, mustChangePassword: true, portalUser: { ...currentLogin(now), mustChangePassword: true } },
      select: { id: true, portalUserId: true },
    });
    if (!current) throw credentialError();
    const revoked = await tx.portalSession.updateMany({ where: { id: current.id, revokedAt: null, expiresAt: { gt: now } }, data: { revokedAt: now } });
    if (revoked.count !== 1) throw credentialError();
    // A new password ends every sign-in made with the old one.
    await tx.portalSession.updateMany({ where: { portalUserId: current.portalUserId, revokedAt: null }, data: { revokedAt: now } });
    await tx.portalUser.update({ where: { id: current.portalUserId }, data: { passwordHash: encoded, mustChangePassword: false } });
    const sessionTokenNext = randomBytes(32).toString('hex');
    const csrfTokenNext = randomBytes(32).toString('hex');
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    const fresh = await tx.portalSession.create({ data: { portalUserId: current.portalUserId, tokenHash: digest(sessionTokenNext), csrfHash: digest(csrfTokenNext), mustChangePassword: false, expiresAt } });
    // Record the first actual password rotation only, not a reset or later
    // login. A second invitation cannot rewrite the retained first proof.
    const rotated = await tx.nativePortalPasswordRotation.findUnique({where:{portalUserId:current.portalUserId}});
    if (!rotated) await tx.nativePortalPasswordRotation.create({data:{
      portalUserId:current.portalUserId,oldSessionId:current.id,newSessionId:fresh.id,
    }});
    return { sessionToken: sessionTokenNext, csrfToken: csrfTokenNext, expiresAt, mustChangePassword: false };
  });
}

export async function resolvePortalSession(sessionToken: string, allowFirstReset = false, now = new Date()): Promise<{ sessionId: string; identity: PortalIdentity; csrfHash: string }> {
  const session = await db.portalSession.findFirst({
    where: { tokenHash: digest(sessionToken), revokedAt: null, expiresAt: { gt: now }, portalUser: currentLogin(now) },
    include: { portalUser: { select: { id: true, email: true, mustChangePassword: true } } },
  });
  if (!session || (!allowFirstReset && (session.mustChangePassword || session.portalUser.mustChangePassword))) throw credentialError();
  return { sessionId: session.id, identity: { id: session.portalUser.id, email: session.portalUser.email, mustChangePassword: session.mustChangePassword }, csrfHash: session.csrfHash };
}

export async function logoutPortalSession(sessionToken: string, csrfToken: string, now = new Date()): Promise<void> {
  const tokenHash = digest(sessionToken);
  const session = await db.portalSession.findFirst({ where: { tokenHash, revokedAt: null, expiresAt: { gt: now } }, select: { id: true, csrfHash: true } });
  if (!session || !equalHex(session.csrfHash, digest(csrfToken))) throw credentialError();
  await db.portalSession.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: now } });
}

// Recheck the exact membership and the current commercial facts in one snapshot.
// A payment reversal must take effect even when the original membership timestamp remains.
export function hasOperationalPortalAccess(portalUserId: string, engagementId: string): Promise<boolean> {
  return db.$transaction(async tx => {
    const now = new Date();
    const membership = await tx.portalMembership.findFirst({
      where: {
        portalUserId, engagementId, engagement: operationalEngagement, advanceClearedAt: { lte: now },
        releasedAt: null, archivedAt: null, revokedAt: null,
        portalUser: { ...currentLogin(now), mustChangePassword: false },
      },
      select: { firmId: true, clientId: true, engagementId: true },
    });
    if (!membership) return false;
    // The release commits before the separate countdown transition. Bundle downloads
    // have their own grant and must remain available after the operational freeze.
    if (await tx.auditDeliverableRelease.findFirst({ where: membership, select: { id: true } })) return false;
    return commercialOnboardingCleared(tx, membership);
  }, { isolationLevel: 'RepeatableRead', timeout: 30_000 });
}

export async function assertPortalUploadAllowed(portalUserId: string, engagementId: string): Promise<void> {
  if (!await hasOperationalPortalAccess(portalUserId, engagementId))
    throw new ForbiddenException('Portal uploads are not available for this engagement');
}

/**
 * The portal has no firm switcher. Never pool a participant's memberships across tenants.
 * The first grant is the engagement the client works in: the one chosen for this sign-in, otherwise the one opened last.
 */
export async function financeIdentity(tx: TransactionClient, token: string) {
  if (!token) throw credentialError();
  const now = new Date();
  const session = await tx.portalSession.findFirst({
    where: { tokenHash: digest(token), revokedAt: null, expiresAt: { gt: now }, mustChangePassword: false,
      portalUser: { ...currentLogin(now), mustChangePassword: false } },
    select: { id: true, portalUserId: true, expiresAt: true, createdAt: true, portalMembershipId: true },
  });
  if (!session) throw credentialError();
  const memberships = await tx.portalMembership.findMany({
    where: { portalUserId: session.portalUserId, engagement: operationalEngagement, advanceClearedAt: { not: null },
      releasedAt: null, revokedAt: null, archivedAt: null },
    select: { id: true, version: true, firmId: true, clientId: true, engagementId: true, advanceClearedAt: true },
    orderBy: [{ advanceClearedAt: 'desc' }, { id: 'asc' }],
  });
  if (new Set(memberships.map(m => m.firmId)).size > 1) throw new ForbiddenException('Finance documents unavailable.');
  const grants = [];
  for (const m of memberships) {
    if (await commercialOnboardingCleared(tx, m)) grants.push(m);
  }
  const chosen = grants.findIndex(grant => grant.id === session.portalMembershipId);
  if (chosen > 0) grants.unshift(...grants.splice(chosen, 1));
  return { session, grants };
}

export type PortalFinanceGrant = Awaited<ReturnType<typeof financeIdentity>>['grants'][number];

/** Bind the snapshot to the exact session and current activation evidence, then fence a concurrent recall. */
export async function portalFinanceSnapshot<T>(token: string, read: (tx: TransactionClient, grants: PortalFinanceGrant[], session: Awaited<ReturnType<typeof financeIdentity>>['session']) => Promise<T>) {
  const options = { isolationLevel: 'RepeatableRead' as const, timeout: 30_000 };
  for (let repeated = false; ; repeated = true) {
    const { identity, result } = await db.$transaction(async tx => {
      const identity = await financeIdentity(tx, token);
      const result = await read(tx, identity.grants, identity.session);
      return { identity, result };
    }, options);
    const current = await db.$transaction(tx => financeIdentity(tx, token), options);
    if (JSON.stringify(identity) === JSON.stringify(current)) return result;
    // The client opened another of their engagements meanwhile: read once more, for that one. Any other change is a refusal.
    if (repeated || identity.session.portalMembershipId === current.session.portalMembershipId) throw new ForbiddenException('Finance documents unavailable.');
  }
}

/** The client chooses which of their open engagements to work in. The choice lasts for this sign-in. */
export async function choosePortalEngagement(token: string, engagementId: string): Promise<void> {
  await db.$transaction(async tx => {
    const { session, grants } = await financeIdentity(tx, token);
    const grant = grants.find(candidate => candidate.engagementId === engagementId);
    if (!grant) throw new ForbiddenException('This engagement is unavailable.');
    const { count } = await tx.portalSession.updateMany({
      where: { id: session.id, revokedAt: null, expiresAt: { gt: new Date() } }, data: { portalMembershipId: grant.id },
    });
    if (count !== 1) throw credentialError();
  });
}

export async function requirePortalCsrf(token: string, csrf: string) {
  const { csrfHash } = await resolvePortalSession(token);
  if (!equalHex(csrfHash, digest(csrf))) throw new ForbiddenException('Invalid portal security token');
}

async function releasedBundleIdentity(tx: TransactionClient, token: string) {
  if (!token) throw credentialError();
  const now = new Date();
  const session = await tx.portalSession.findFirst({
    where: {
      tokenHash: digest(token), revokedAt: null, expiresAt: { gt: now },
      mustChangePassword: false, portalUser: { ...currentLogin(now), mustChangePassword: false },
    },
    select: { id: true, portalUserId: true, expiresAt: true, createdAt: true },
  });
  if (!session) throw credentialError();
  const grants = await tx.portalMembership.findMany({
    where: {
      portalUserId: session.portalUserId,
      advanceClearedAt: { not: null },
      revokedAt: null,
      archivedAt: null,
      engagement: { state: { not: 'ARCHIVED_READ_ONLY' }, client: { status: { not: 'ARCHIVED' } } },
    },
    select: { id: true, version: true, firmId: true, clientId: true, engagementId: true, advanceClearedAt: true },
    orderBy: { id: 'asc' },
  });
  if (new Set(grants.map(g => g.firmId)).size > 1) throw new ForbiddenException('Released deliverables unavailable.');
  return { session, grants: grants.filter(g => g.advanceClearedAt && g.advanceClearedAt <= now) };
}

/**
 * The released final bundle: a client contact downloads and acknowledges it after uploads ended, until the engagement
 * file is closed (R23-D08). A revoked place, or a password that must change, still blocks it.
 */
export async function portalReleasedBundleSnapshot<T>(
  token: string,
  read: (
    tx: TransactionClient,
    grants: Awaited<ReturnType<typeof releasedBundleIdentity>>['grants'],
    session: Awaited<ReturnType<typeof releasedBundleIdentity>>['session'],
  ) => Promise<T>,
) {
  const options = { isolationLevel: 'RepeatableRead' as const, timeout: 30_000 };
  const { identity, result } = await db.$transaction(async tx => {
    const identity = await releasedBundleIdentity(tx, token);
    const result = await read(tx, identity.grants, identity.session);
    return { identity, result };
  }, options);
  const current = await db.$transaction(tx => releasedBundleIdentity(tx, token), options);
  if (JSON.stringify(identity) !== JSON.stringify(current)) throw new ForbiddenException('Released deliverables unavailable.');
  return result;
}

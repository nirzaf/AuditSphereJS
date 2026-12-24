import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { securitySetting } from './firm-settings.js';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * Server-side cookie session for the AuditSphere UI (decision D-P2). It mirrors the source
 * application's cookie authentication: an opaque HttpOnly session cookie, a readable XSRF-TOKEN
 * cookie that Angular's HttpClient echoes as X-XSRF-TOKEN, and a session generation that changes
 * when the user's sessions are revoked. Tokens are never logged or stored in clear.
 */
export const STAFF_SESSION_COOKIE = 'auditsphere_session';
export const STAFF_XSRF_COOKIE = 'XSRF-TOKEN';
export const STAFF_XSRF_HEADER = 'x-xsrf-token';
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

/** Session lookup and self-service mutations must resolve the same current firm. */
export function currentSessionFirm(client: Pick<Prisma.TransactionClient, 'roleGrant'>, userId: string, now: Date):
  Promise<{ firmId: string | null } | null> {
  return client.roleGrant.findFirst({
    where: { userId, grantedAt: { lte: now }, revokedAt: null, firmId: { not: null },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    orderBy: [{ grantedAt: 'asc' }, { id: 'asc' }], select: { firmId: true },
  });
}

export type StaffSessionActor = {
  sessionId: string;
  userId: string;
  firmId: string;
  generation: string;
  staff: boolean;
  displayName: string | null;
  email: string;
};

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** The XSRF token is bound to the secret session token, so it can be reissued without storage. */
export function staffXsrfToken(sessionToken: string): string {
  return digest(`auditsphere.ui.xsrf.v1:${sessionToken}`);
}

export function cookieFromHeader(header: string | undefined, name: string): string | null {
  for (const item of header?.split(';') ?? []) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(item.slice(separator + 1).trim()) || null; } catch { return null; }
  }
  return null;
}

export function staffXsrfMatches(sessionToken: string, received: string | undefined): boolean {
  if (!received || !TOKEN_PATTERN.test(received)) return false;
  const expected = Buffer.from(staffXsrfToken(sessionToken), 'hex');
  const actual = Buffer.from(received, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function createStaffSession(userId: string, now = new Date()): Promise<{ sessionToken: string; expiresAt: Date }> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { active: true } });
  if (!user?.active) throw new Error('Active local identity assignment missing');
  const sessionToken = randomBytes(32).toString('hex');
  const expiresAt = new Date(now.getTime() + await securitySetting(db, 'staffSessionHours', now) * 3_600_000);
  await db.staffSession.create({ data: { userId, tokenHash: digest(sessionToken), expiresAt, createdAt: now } });
  return { sessionToken, expiresAt };
}

/**
 * Resolve a live session to the acting identity. A session created before the user's latest
 * revocation is refused, as are inactive users and users without a current firm-scoped grant.
 */
export async function resolveStaffSession(sessionToken: string | null, now = new Date()): Promise<StaffSessionActor | null> {
  if (!sessionToken || !TOKEN_PATTERN.test(sessionToken)) return null;
  const session = await db.staffSession.findFirst({
    where: { tokenHash: digest(sessionToken), revokedAt: null, expiresAt: { gt: now } },
    select: { id: true, createdAt: true, user: { select: { id: true, active: true, email: true, displayName: true } } },
  });
  if (!session?.user.active) return null;
  const [revocation, grant] = await Promise.all([
    db.identitySessionRevocation.findFirst({ where: { userId: session.user.id }, orderBy: { revokedBefore: 'desc' }, select: { revokedBefore: true } }),
    currentSessionFirm(db, session.user.id, now),
  ]);
  if (revocation && session.createdAt < revocation.revokedBefore) return null;
  if (!grant?.firmId) return null;
  // Source TrustedActorResolver: the first signed-in request accepts the latest invitation whose grant is active (D-P62).
  await db.$executeRaw`UPDATE "UserAccessInvitation" i SET "firstAccessAt" = ${now}, "updatedAt" = GREATEST(i."updatedAt", ${now})
    WHERE i."firstAccessAt" IS NULL AND i.id = (SELECT x.id FROM "UserAccessInvitation" x
      JOIN "RoleGrant" g ON g.id = x."roleGrantId" AND g."firmId" = x."firmId" AND g."revokedAt" IS NULL
        AND g."userId" = x."userId" AND g."grantedAt" <= ${now}
        AND (g."expiresAt" IS NULL OR g."expiresAt" > ${now})
      WHERE x."firmId" = ${grant.firmId}::uuid AND x."userId" = ${session.user.id}::uuid
      ORDER BY x."createdAt" DESC, x.id DESC LIMIT 1)`;
  return {
    sessionId: session.id,
    userId: session.user.id,
    firmId: grant.firmId,
    generation: String(revocation?.revokedBefore.getTime() ?? 0),
    staff: true,
    displayName: session.user.displayName,
    email: session.user.email,
  };
}

/** Microsoft confirmed the person of this session again with multi-factor sign-in (docs/parity D-P77). */
export async function confirmStaffIdentity(sessionId: string, now = new Date()): Promise<void> {
  await db.staffSession.updateMany({ where: { id: sessionId, revokedAt: null, expiresAt: { gt: now } }, data: { identityConfirmedAt: now } });
}

export async function revokeStaffSession(sessionId: string, now = new Date()): Promise<void> {
  await db.staffSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: now } });
}

/** Only same-origin relative paths are accepted as a post-sign-in destination. */
export function localReturnUrl(received: unknown, fallback = '/ui/'): string {
  if (typeof received !== 'string' || !received.startsWith('/') || received.startsWith('//') || received.includes('\\')) return fallback;
  try {
    const url = new URL(received, 'http://local.invalid');
    if (url.origin !== 'http://local.invalid') return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return fallback; }
}

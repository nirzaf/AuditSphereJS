// The second step of a client's sign-in: a six-digit code from an app on their phone (RFC 6238, docs/parity D-P71).
// The key of each app is derived from PORTAL_SECOND_STEP_KEY and the id of its row, so a copy of the database is not enough
// to make a code. The key is shown only to the sign-in with a one-time link that starts it.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { recordSecurityEvent } from './audit.js';
import { securitySetting } from './firm-settings.js';
import type { Database } from './data.module.js';

type Tx = Prisma.TransactionClient;
const STEP_SECONDS = 30;
/** After this many wrong codes in a row, each further try needs a pause, whatever address it comes from. */
export type CodeRules = { attempts: number; pauseMinutes: number };
export const signInCodeRules = async (client: Parameters<typeof securitySetting>[0], now: Date): Promise<CodeRules> =>
  ({ attempts: await securitySetting(client, 'codeAttempts', now), pauseMinutes: await securitySetting(client, 'codePauseMinutes', now) });
/** After this many, only a new app helps. A guess is right three times in a million. */
const REFUSE_AFTER = 50;

/** True when the API can check codes. Without the key nobody signs in to the client portal. */
export const secondStepConfigured = (env = process.env) => (env.PORTAL_SECOND_STEP_KEY?.length ?? 0) >= 32 && !env.PORTAL_SECOND_STEP_KEY!.startsWith('replace-');

function appKey(id: string): Buffer {
  if (!secondStepConfigured()) throw new ServiceUnavailableException('Sign-in to the client portal is not configured');
  return Buffer.from(hkdfSync('sha256', process.env.PORTAL_SECOND_STEP_KEY!, Buffer.from(id.replaceAll('-', ''), 'hex'), 'auditsphere client portal sign-in app', 20));
}

/** The code of one 30-second step (RFC 4226 with SHA-1 and six digits, which every authenticator app supports). */
export function signInCode(key: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest(), offset = mac[19]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function base32(bytes: Buffer): string {
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{5}/g)!.map(five => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(five, 2)]).join('');
}

/** The key as text to type and as a link that an authenticator app opens or scans. */
export function signInApp(id: string, email: string): { key: string; uri: string } {
  const key = base32(appKey(id)), issuer = 'AuditSphere client portal';
  return { key, uri: `otpauth://totp/${encodeURIComponent(`${issuer}:${email}`)}?secret=${key}&issuer=${encodeURIComponent(issuer)}` };
}

/** Whether codes count now. PAUSED ends by itself, STOPPED only with a new app. */
export function signInAppState(app: { failedCodes: number; lastFailedAt: Date | null } | undefined, now: Date, { attempts, pauseMinutes }: CodeRules): 'READY' | 'PAUSED' | 'STOPPED' {
  if (!app || app.failedCodes < attempts) return 'READY';
  if (app.failedCodes >= REFUSE_AFTER) return 'STOPPED';
  return now.getTime() - app.lastFailedAt!.getTime() < pauseMinutes * 60_000 ? 'PAUSED' : 'READY';
}

/**
 * Accepts a code once and answers its app, or null for every reason not to. An app that no code has confirmed yet counts
 * only for the sign-in that was shown its key. Runs in its own transaction, so that a wrong code is counted although the
 * sign-in fails.
 */
export function spendSignInCode(database: Database, portalUserId: string, sessionId: string | null, code: string, now: Date): Promise<string | null> {
  return database.$transaction(async tx => {
    const rules = await signInCodeRules(tx, now);
    const [app] = await tx.$queryRaw<{ id: string; lastUsedStep: number | null; failedCodes: number; lastFailedAt: Date | null }[]>`
      SELECT id, "lastUsedStep", "failedCodes", "lastFailedAt" FROM "PortalAuthenticator"
      WHERE "portalUserId" = ${portalUserId}::uuid AND "revokedAt" IS NULL AND ("confirmedAt" IS NOT NULL OR "sessionId" = ${sessionId}::uuid) FOR UPDATE`;
    if (!app || signInAppState(app, now, rules) !== 'READY') return null;
    const key = appKey(app.id), current = Math.floor(now.getTime() / 1000 / STEP_SECONDS);
    // A phone's clock may be half a minute off.
    const step = !/^\d{6}$/.test(code) ? undefined : [current - 1, current, current + 1].find(step => step > (app.lastUsedStep ?? 0) && timingSafeEqual(Buffer.from(signInCode(key, step)), Buffer.from(code)));
    if (step === undefined) {
      await tx.portalAuthenticator.update({ where: { id: app.id }, data: { failedCodes: { increment: 1 }, lastFailedAt: now } });
      // Somebody knows the password, or holds the link, and not the phone.
      if (app.failedCodes + 1 === rules.attempts) await recordSecurityEvent(tx, { action: 'CLIENT_LOGIN_CODES_PAUSED', detail: { portalUserId } });
      return null;
    }
    await tx.portalAuthenticator.update({ where: { id: app.id }, data: { lastUsedStep: step, failedCodes: 0, lastFailedAt: null } });
    return app.id;
  });
}

/** Ends the app of a login: the phone is lost, or the login ended. */
export function endSignInApp(tx: Tx, portalUserId: string, actorId: string | null, reason: string, now: Date) {
  return tx.portalAuthenticator.updateMany({ where: { portalUserId, revokedAt: null }, data: { revokedAt: now, revokedBy: actorId, reason } });
}

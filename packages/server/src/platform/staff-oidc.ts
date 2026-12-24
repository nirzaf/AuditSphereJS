import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { db } from './db.js';
import { localReturnUrl } from './staff-session.js';
import { approvedSetupIdentity, installationOptions, type SetupTicket } from './setup-identity.js';

/**
 * Server-side Microsoft Entra sign-in for the AuditSphere UI, as in the source application's
 * OpenID Connect handler: authorization code flow with PKCE, a state and nonce bound to a short
 * signed HttpOnly cookie, an id_token verified against the workforce tenant, and a lookup of an
 * existing, active local user by tenant and immutable object ID. No user is ever created here and
 * no tokens are kept; the result is the same server-side staff session the UI already uses.
 */
import { STAFF_OIDC_CALLBACK_PATH, STAFF_OIDC_STATE_COOKIE, type StaffOidcConfig } from './staff-oidc-config.js';
export { STAFF_OIDC_CALLBACK_PATH, STAFF_OIDC_STATE_COOKIE, staffOidcConfig, type StaffOidcConfig } from './staff-oidc-config.js';
const STATE_TTL_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_MAX = 200;

const b64url = (value: Buffer) => value.toString('base64url');
const sign = (key: Buffer, payload: string) => createHmac('sha256', key).update(`oidc-state:${payload}`, 'utf8').digest();
const sameText = (left: string, right: string) => {
  const a = Buffer.from(left, 'utf8'), b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};
const secure = (env: NodeJS.ProcessEnv) => env.NODE_ENV === 'production' ? '; Secure' : '';

export function staffOidcStateCookie(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return `${STAFF_OIDC_STATE_COOKIE}=${value}; Path=${STAFF_OIDC_CALLBACK_PATH}; HttpOnly; SameSite=Lax; Max-Age=${STATE_TTL_MS / 1000}${secure(env)}`;
}
export function clearedStaffOidcStateCookie(env: NodeJS.ProcessEnv = process.env): string {
  return `${STAFF_OIDC_STATE_COOKIE}=; Path=${STAFF_OIDC_CALLBACK_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${secure(env)}`;
}

type PendingSignIn = { v: 1; state: string; nonce: string; verifier: string; returnUrl: string; exp: number;
  /** Set when a signed-in person proves themselves again; the answer must be about the same person and session. */
  confirm?: { userId: string; sessionId: string; context: string } };

/** Starts a sign-in: the browser goes to Microsoft carrying state, nonce and a PKCE challenge. */
export function beginStaffOidcSignIn(config: StaffOidcConfig, returnUrl: unknown, now = Date.now(), confirm?: PendingSignIn['confirm']): { location: string; stateCookie: string } {
  const pending: PendingSignIn = {
    v: 1, state: b64url(randomBytes(32)), nonce: b64url(randomBytes(32)), verifier: b64url(randomBytes(32)),
    returnUrl: localReturnUrl(returnUrl), exp: now + STATE_TTL_MS, ...(confirm && { confirm }),
  };
  const payload = b64url(Buffer.from(JSON.stringify(pending), 'utf8'));
  const authorize = new URL(`${config.authorityRoot}/${config.tenantId}/oauth2/v2.0/authorize`);
  authorize.search = new URLSearchParams({
    client_id: config.clientId, response_type: 'code', response_mode: 'query', redirect_uri: config.redirectUri,
    scope: 'openid profile email', state: pending.state, nonce: pending.nonce,
    code_challenge: b64url(createHash('sha256').update(pending.verifier, 'ascii').digest()), code_challenge_method: 'S256',
    // Microsoft asks for the second factor that the tenant demands for this authentication context.
    ...(confirm && { prompt: 'login', claims: JSON.stringify({ id_token: { acrs: { essential: true, value: confirm.context } } }) }),
  }).toString();
  return { location: authorize.toString(), stateCookie: `${payload}.${b64url(sign(config.stateKey, payload))}` };
}

function readPending(config: StaffOidcConfig, cookie: string | null, now: number): PendingSignIn | null {
  if (!cookie || cookie.length > 2048) return null;
  const dot = cookie.indexOf('.');
  if (dot <= 0) return null;
  const payload = cookie.slice(0, dot);
  let mac: Buffer;
  try { mac = Buffer.from(cookie.slice(dot + 1), 'base64url'); } catch { return null; }
  const expected = sign(config.stateKey, payload);
  if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<PendingSignIn>;
    if (value.v !== 1 || typeof value.state !== 'string' || typeof value.nonce !== 'string' || typeof value.verifier !== 'string'
      || typeof value.returnUrl !== 'string' || typeof value.exp !== 'number' || value.exp < now) return null;
    return value as PendingSignIn;
  } catch { return null; }
}

/** The Microsoft display name refreshes the stored name; a blank or unusable claim keeps it. */
export function signInDisplayName(claim: unknown): string | null {
  if (typeof claim !== 'string') return null;
  const name = claim.trim();
  return name.length === 0 || name.length > NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(name) ? null : name;
}

export type StaffOidcDependencies = { fetch?: typeof fetch; keys?: JWTVerifyGetKey };
export type StaffOidcOutcome =
  | { kind: 'signed-in'; userId: string; returnUrl: string }
  | { kind: 'confirmed'; userId: string; sessionId: string; returnUrl: string }
  | { kind: 'not-assigned' }
  | { kind: 'setup'; ticket: SetupTicket }
  | { kind: 'failed' };

const keySets = new Map<string, JWTVerifyGetKey>();
function keysFor(config: StaffOidcConfig): JWTVerifyGetKey {
  const url = `${config.authorityRoot}/${config.tenantId}/discovery/v2.0/keys`;
  let keys = keySets.get(url);
  if (!keys) keySets.set(url, keys = createRemoteJWKSet(new URL(url)));
  return keys;
}

/**
 * Completes the callback. Any protocol fault (missing or forged state, an error from Microsoft,
 * a refused code, a token for another tenant, audience or nonce) is a plain failure; a valid
 * identity with no active local user is "not assigned", as in the source.
 */
export async function completeStaffOidcSignIn(
  config: StaffOidcConfig,
  stateCookie: string | null,
  query: Record<string, unknown>,
  dependencies: StaffOidcDependencies = {},
  now = Date.now(),
): Promise<StaffOidcOutcome> {
  const pending = readPending(config, stateCookie, now);
  const code = query.code, state = query.state;
  if (!pending || query.error !== undefined || typeof code !== 'string' || typeof state !== 'string'
    || code.length === 0 || code.length > 4096 || !sameText(state, pending.state)) return { kind: 'failed' };

  let idToken: unknown;
  try {
    const response = await (dependencies.fetch ?? fetch)(`${config.authorityRoot}/${config.tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'authorization_code', code,
        redirect_uri: config.redirectUri, code_verifier: pending.verifier, scope: 'openid profile email',
      }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return { kind: 'failed' };
    idToken = ((await response.json()) as { id_token?: unknown }).id_token;
  } catch { return { kind: 'failed' }; }
  if (typeof idToken !== 'string') return { kind: 'failed' };

  let claims: Record<string, unknown>;
  try {
    ({ payload: claims } = await jwtVerify(idToken, dependencies.keys ?? keysFor(config), {
      issuer: `${config.authorityRoot}/${config.tenantId}/v2.0`, audience: config.clientId, algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'nonce', 'oid', 'tid'], clockTolerance: 300, currentDate: new Date(now),
    }));
  } catch { return { kind: 'failed' }; }
  const tenantId = claims.tid, objectId = claims.oid;
  if (typeof claims.nonce !== 'string' || !sameText(claims.nonce, pending.nonce)
    || typeof tenantId !== 'string' || tenantId.toLowerCase() !== config.tenantId
    || typeof objectId !== 'string' || !UUID.test(objectId)) return { kind: 'failed' };

  const user = await db.user.findUnique({
    where: { tenantId_entraObjectId: { tenantId: config.tenantId, entraObjectId: objectId.toLowerCase() } },
    select: { id: true, active: true },
  });
  if (!user && !pending.confirm && approvedSetupIdentity(installationOptions(), tenantId, objectId)) {
    // Only proof-backed setup can use this identity: the ticket names no user, firm or role (docs/parity D-P55).
    const contact = typeof claims.email === 'string' ? claims.email : claims.preferred_username;
    return { kind: 'setup', ticket: {
      tenantId: tenantId.toLowerCase(), objectId: objectId.toLowerCase(),
      email: typeof contact === 'string' && contact.length <= 320 ? contact.trim() : '', displayName: signInDisplayName(claims.name) ?? '',
    } };
  }
  if (!user?.active) return { kind: 'not-assigned' };
  if (pending.confirm) {
    const contexts = Array.isArray(claims.acrs) ? claims.acrs : [claims.acrs];
    return pending.confirm.userId === user.id && contexts.includes(pending.confirm.context)
      ? { kind: 'confirmed', userId: user.id, sessionId: pending.confirm.sessionId, returnUrl: pending.returnUrl } : { kind: 'failed' };
  }
  const name = signInDisplayName(claims.name);
  if (name) await db.user.updateMany({ where: { id: user.id, active: true }, data: { displayName: name } });
  return { kind: 'signed-in', userId: user.id, returnUrl: pending.returnUrl };
}

export const ACCESS_NOT_ASSIGNED_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>AuditSphere access not assigned</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#f6f7f9;color:#1c1f23}
main{max-width:34rem;padding:2rem;text-align:center}</style></head>
<body><main><h1>Access not assigned</h1>
<p>Your Microsoft identity has no current AuditSphere access. Contact an authorized AuditSphere administrator to be granted a role and scope.</p>
<p>Forwarding an invitation link cannot grant access.</p></main></body>
</html>
`;

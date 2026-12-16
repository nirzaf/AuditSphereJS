import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { StaffOidcConfig } from './staff-oidc-config.js';

/**
 * Initial installation setup (source InitialAdministratorSignIn and the /api/setup authentication, docs/parity C03 and
 * D-P55). Only the deployment-approved Microsoft identity may reach setup before it has a local user, and only with a
 * short, signed, HttpOnly setup ticket that carries its immutable tenant and object IDs. The ticket names no user, firm
 * or role, so it can never act as an application session; it can only reach the proof-backed setup endpoints.
 */
export const SETUP_COOKIE = 'auditsphere_setup';
export const SETUP_ROUTE = '/ui/setup/microsoft365';
const SETUP_TTL_MS = 30 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/i;
const TEXT = /[\u0000-\u001f\u007f-\u009f]/;

export type InstallationOptions = {
  firmId: string;
  firmName: string;
  installationId: string;
  proofHash: string;
  administratorTenantId: string;
  administratorObjectId: string;
};

const text = (value: string | undefined, max: number) => {
  const trimmed = value?.trim() ?? '';
  return trimmed.length >= 1 && trimmed.length <= max && !TEXT.test(trimmed) ? trimmed : null;
};

/**
 * The deployment's approval of initial setup: the firm, its installation, the digest of the privately supplied
 * bootstrap proof and the one Microsoft identity allowed to become the first administrator. Anything missing or
 * malformed means setup is not approved, exactly as in the source.
 */
export function installationOptions(env: NodeJS.ProcessEnv = process.env): InstallationOptions | null {
  const firmId = env.SETUP_FIRM_ID?.trim() ?? '', tenant = env.SETUP_INITIAL_ADMINISTRATOR_TENANT_ID?.trim() ?? '';
  const object = env.SETUP_INITIAL_ADMINISTRATOR_OBJECT_ID?.trim() ?? '', proofHash = env.SETUP_BOOTSTRAP_PROOF_HASH?.trim() ?? '';
  const installationId = text(env.SETUP_INSTALLATION_ID, 200), firmName = text(env.SETUP_FIRM_NAME, 200);
  if (!UUID.test(firmId) || firmId === '00000000-0000-0000-0000-000000000000' || !installationId || !firmName
    || !HASH.test(proofHash) || !UUID.test(tenant) || !UUID.test(object)) return null;
  return {
    firmId: firmId.toLowerCase(), firmName, installationId, proofHash: proofHash.toLowerCase(),
    administratorTenantId: tenant.toLowerCase(), administratorObjectId: object.toLowerCase(),
  };
}

/** True only for the approved identity, compared as GUIDs. */
export function approvedSetupIdentity(options: InstallationOptions | null, tenantId: unknown, objectId: unknown): options is InstallationOptions {
  return !!options && typeof tenantId === 'string' && typeof objectId === 'string' && UUID.test(tenantId) && UUID.test(objectId)
    && tenantId.toLowerCase() === options.administratorTenantId && objectId.toLowerCase() === options.administratorObjectId;
}

export type SetupTicket = { tenantId: string; objectId: string; email: string; displayName: string };
type SignedTicket = SetupTicket & { v: 1; exp: number };

const keyFor = (config: StaffOidcConfig) => createHash('sha256').update(`auditsphere.ui.setup.v1:${config.clientSecret}`, 'utf8').digest();
const mac = (key: Buffer, payload: string) => createHmac('sha256', key).update(`setup-ticket:${payload}`, 'utf8').digest();
const secure = (env: NodeJS.ProcessEnv) => env.NODE_ENV === 'production' ? '; Secure' : '';

export function issueSetupTicket(config: StaffOidcConfig, ticket: SetupTicket, now = Date.now()): string {
  const signed: SignedTicket = { v: 1, ...ticket, exp: now + SETUP_TTL_MS };
  const payload = Buffer.from(JSON.stringify(signed), 'utf8').toString('base64url');
  return `${payload}.${mac(keyFor(config), payload).toString('base64url')}`;
}

export function setupTicketCookie(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return `${SETUP_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SETUP_TTL_MS / 1000}${secure(env)}`;
}

export function clearedSetupTicketCookie(env: NodeJS.ProcessEnv = process.env): string {
  return `${SETUP_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure(env)}`;
}

/** A forged, expired, oversized or malformed ticket is simply absent. */
export function readSetupTicket(config: StaffOidcConfig | null, value: string | null, now = Date.now()): SetupTicket | null {
  if (!config || !value || value.length > 2048) return null;
  const dot = value.indexOf('.');
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  // Compare the canonical unpadded signature that was issued. A permissive
  // base64 decoder can accept multiple strings for the same signed bytes.
  const received = Buffer.from(value.slice(dot + 1), 'utf8');
  const expected = Buffer.from(mac(keyFor(config), payload).toString('base64url'), 'utf8');
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    const ticket = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<SignedTicket>;
    if (ticket.v !== 1 || typeof ticket.exp !== 'number' || ticket.exp < now || typeof ticket.tenantId !== 'string'
      || typeof ticket.objectId !== 'string' || typeof ticket.email !== 'string' || typeof ticket.displayName !== 'string') return null;
    return { tenantId: ticket.tenantId, objectId: ticket.objectId, email: ticket.email, displayName: ticket.displayName };
  } catch { return null; }
}

/** The anti-forgery token for a setup ticket, read by Angular from XSRF-TOKEN and echoed as X-XSRF-TOKEN. */
export function setupXsrfToken(ticketValue: string): string {
  return createHash('sha256').update(`auditsphere.setup.xsrf.v1:${ticketValue}`, 'utf8').digest('hex');
}

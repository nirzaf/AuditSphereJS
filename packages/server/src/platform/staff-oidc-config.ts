import { createHash } from 'node:crypto';

/** Settings for Microsoft web sign-in; kept free of database imports so configuration checks stay side-effect free. */
export const STAFF_OIDC_STATE_COOKIE = 'auditsphere_oidc';
export const STAFF_OIDC_CALLBACK_PATH = '/auth/signin-oidc';
const DEFAULT_AUTHORITY_ROOT = 'https://login.microsoftonline.com';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StaffOidcConfig = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorityRoot: string;
  stateKey: Buffer;
};

const blank = (value: string | undefined) => value === undefined || value === '';

/**
 * Reads the web sign-in settings. Returns null when none of ENTRA_WEB_CLIENT_ID,
 * ENTRA_WEB_CLIENT_SECRET and ENTRA_WEB_REDIRECT_URI is set; throws when only some are, or when
 * any is malformed, so a half-configured deployment fails at start-up rather than at sign-in.
 * The authority can be redirected to a local issuer only under NODE_ENV=test.
 */
export function staffOidcConfig(env: NodeJS.ProcessEnv = process.env): StaffOidcConfig | null {
  const clientId = env.ENTRA_WEB_CLIENT_ID, clientSecret = env.ENTRA_WEB_CLIENT_SECRET, redirectUri = env.ENTRA_WEB_REDIRECT_URI;
  const values = [clientId, clientSecret, redirectUri];
  if (values.every(blank)) {
    if (!blank(env.ENTRA_WEB_AUTHORITY_ROOT)) throw new Error('ENTRA_WEB_AUTHORITY_ROOT requires the Microsoft web sign-in settings');
    return null;
  }
  if (values.some(blank)) throw new Error('Microsoft web sign-in requires ENTRA_WEB_CLIENT_ID, ENTRA_WEB_CLIENT_SECRET and ENTRA_WEB_REDIRECT_URI together');
  const tenantId = env.M365_TENANT_ID ?? '';
  if (!UUID.test(tenantId)) throw new Error('Microsoft web sign-in requires M365_TENANT_ID to be the workforce tenant ID');
  if (!UUID.test(clientId!)) throw new Error('ENTRA_WEB_CLIENT_ID must be the application (client) ID');
  if (clientSecret!.length < 8 || clientSecret!.startsWith('replace-')) throw new Error('ENTRA_WEB_CLIENT_SECRET must be a generated client secret');
  if (!URL.canParse(redirectUri!)) throw new Error('ENTRA_WEB_REDIRECT_URI must be an absolute URL');
  const redirect = new URL(redirectUri!);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname);
  if (!(redirect.protocol === 'https:' || (redirect.protocol === 'http:' && loopback && env.NODE_ENV !== 'production'))
    || redirect.pathname !== STAFF_OIDC_CALLBACK_PATH || redirect.search || redirect.hash || redirect.username || redirect.password)
    throw new Error(`ENTRA_WEB_REDIRECT_URI must be an HTTPS URL ending in ${STAFF_OIDC_CALLBACK_PATH}`);
  let authorityRoot = DEFAULT_AUTHORITY_ROOT;
  if (!blank(env.ENTRA_WEB_AUTHORITY_ROOT)) {
    if (env.NODE_ENV !== 'test') throw new Error('ENTRA_WEB_AUTHORITY_ROOT may be overridden only in tests');
    const root = env.ENTRA_WEB_AUTHORITY_ROOT!;
    if (!URL.canParse(root) || !['http:', 'https:'].includes(new URL(root).protocol) || new URL(root).origin !== root) throw new Error('ENTRA_WEB_AUTHORITY_ROOT must be an origin');
    authorityRoot = root;
  }
  if (!blank(env.ENTRA_SIGNING_AUTH_CONTEXT) && !/^c([1-9]|[1-9]\d)$/.test(env.ENTRA_SIGNING_AUTH_CONTEXT!)) throw new Error('ENTRA_SIGNING_AUTH_CONTEXT must be the ID of an authentication context, c1 to c99');
  const stateKey = createHash('sha256').update(`auditsphere.ui.oidc-state.v1:${clientSecret}`, 'utf8').digest();
  return { tenantId: tenantId.toLowerCase(), clientId: clientId!.toLowerCase(), clientSecret: clientSecret!, redirectUri: redirect.toString(), authorityRoot, stateKey };
}


import { staffOidcConfig } from './staff-oidc-config.js';

/**
 * Settings for Microsoft 365 administrator consent (source TenantConsent and TenantConsentVerifierOptions, docs/parity
 * D-P56). Kept free of database imports so configuration checks stay side-effect free.
 *
 * The easiest setup reuses what the deployment already has: the consent application is the existing Microsoft 365
 * application (M365_CLIENT_ID, the selected-site identity), which is never the web sign-in application, and both
 * callbacks sit on the web sign-in origin. Only M365_TENANT_CONSENT_ENABLED=true is added.
 */
export const CONSENT_CALLBACK_PATH = '/auth/m365-consent/callback';
export const CONSENT_IDENTITY_CALLBACK_PATH = '/auth/m365-consent/identity-callback';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TenantConsentConfig = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  callbackUri: string;
  identityCallbackUri: string;
  authorityRoot: string;
};

/**
 * Returns null while consent is switched off. Throws when it is switched on without web sign-in, the tenant or the
 * Microsoft 365 application, or when that application is the web sign-in application, so a half-configured deployment
 * fails at start-up rather than in the middle of a consent.
 */
export function tenantConsentConfig(env: NodeJS.ProcessEnv = process.env): TenantConsentConfig | null {
  const enabled = env.M365_TENANT_CONSENT_ENABLED ?? '';
  if (enabled === '' || enabled === 'false') return null;
  if (enabled !== 'true') throw new Error('M365_TENANT_CONSENT_ENABLED must be true or false');
  const signIn = staffOidcConfig(env);
  if (!signIn) throw new Error('Microsoft 365 consent requires Microsoft web sign-in (ENTRA_WEB_CLIENT_ID, ENTRA_WEB_CLIENT_SECRET, ENTRA_WEB_REDIRECT_URI)');
  const clientId = env.M365_CLIENT_ID ?? '', clientSecret = env.M365_CLIENT_SECRET ?? '';
  if (!UUID.test(clientId)) throw new Error('Microsoft 365 consent requires M365_CLIENT_ID to be the application (client) ID');
  if (clientSecret.length < 8 || clientSecret.startsWith('replace-')) throw new Error('Microsoft 365 consent requires M365_CLIENT_SECRET to be a generated client secret');
  if (clientId.toLowerCase() === signIn.clientId) throw new Error('The Microsoft 365 application must not be the web sign-in application');
  const origin = new URL(signIn.redirectUri).origin;
  return {
    tenantId: signIn.tenantId, clientId: clientId.toLowerCase(), clientSecret,
    callbackUri: `${origin}${CONSENT_CALLBACK_PATH}`, identityCallbackUri: `${origin}${CONSENT_IDENTITY_CALLBACK_PATH}`,
    authorityRoot: signIn.authorityRoot,
  };
}

/** Source TenantConsentRedirect.Build: the fixed-tenant admin-consent request for the deployment's own application. */
export function consentRedirect(config: TenantConsentConfig, state: string): string {
  const url = new URL(`${config.authorityRoot}/${config.tenantId}/v2.0/adminconsent`);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('scope', 'https://graph.microsoft.com/.default');
  url.searchParams.set('redirect_uri', config.callbackUri);
  url.searchParams.set('state', state);
  return url.toString();
}

/** Source GraphTenantConsentVerifier.BuildIdentityChallenge: a fixed-tenant sign-in that names the consenting administrator. */
export function identityChallenge(config: TenantConsentConfig, state: string, nonce: string): string {
  const url = new URL(`${config.authorityRoot}/${config.tenantId}/oauth2/v2.0/authorize`);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('response_mode', 'query');
  url.searchParams.set('scope', 'openid profile');
  url.searchParams.set('prompt', 'select_account');
  url.searchParams.set('redirect_uri', config.identityCallbackUri);
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  return url.toString();
}

/**
 * Settings for the selected SharePoint site check (source SelectedSite:* and SelectedSiteCertificateOptions, docs/parity
 * C03 and D-P57). Kept free of database imports so configuration checks stay side-effect free.
 *
 * The easiest setup reuses the deployment's existing Microsoft 365 application (M365_CLIENT_ID and its secret), which
 * the tenant connection already names as its runtime credential. The only new setting is the unrelated control site
 * that this application must be refused, M365_SELECTED_SITE_NEGATIVE_CONTROL_URL. The check stays off while it is blank.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_AUTHORITY_ROOT = 'https://login.microsoftonline.com';
const DEFAULT_GRAPH_ROOT = 'https://graph.microsoft.com';
export const SELECTED_SITE_CREDENTIAL_REFERENCE = 'configuration:M365_CLIENT_ID';

export type SelectedSiteConfig = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  credentialReference: string;
  negativeControlSiteUrl: string;
  authorityRoot: string;
  graphRoot: string;
};

/** Source GraphSelectedResourceProbe.ValidSiteUrl, also refusing user info and a non-default port. */
export function sharePointSiteUrl(value: string): boolean {
  if (value.length > 2000 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' && url.search === '' && url.hash === ''
    && url.hostname.toLowerCase().endsWith('.sharepoint.com') && !value.includes('?') && !value.includes('#');
}

function testOrigin(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name] ?? '';
  if (value === '') return fallback;
  if (env.NODE_ENV !== 'test') throw new Error(`${name} may be overridden only in tests`);
  if (!URL.canParse(value) || !['http:', 'https:'].includes(new URL(value).protocol) || new URL(value).origin !== value) throw new Error(`${name} must be an origin`);
  return value;
}

/**
 * Returns null while no control site is set. Throws when it is set without the tenant and the Microsoft 365 application,
 * when that application is the web sign-in application, or when the control is not an exact SharePoint site address, so a
 * half-configured deployment fails at start-up.
 */
export function selectedSiteConfig(env: NodeJS.ProcessEnv = process.env): SelectedSiteConfig | null {
  const control = env.M365_SELECTED_SITE_NEGATIVE_CONTROL_URL ?? '';
  if (control === '') return null;
  if (!sharePointSiteUrl(control)) throw new Error('M365_SELECTED_SITE_NEGATIVE_CONTROL_URL must be the exact HTTPS address of a SharePoint site');
  const tenantId = env.M365_TENANT_ID ?? '', clientId = env.M365_CLIENT_ID ?? '', clientSecret = env.M365_CLIENT_SECRET ?? '';
  if (!UUID.test(tenantId)) throw new Error('The selected site check requires M365_TENANT_ID to be the directory (tenant) ID');
  if (!UUID.test(clientId)) throw new Error('The selected site check requires M365_CLIENT_ID to be the application (client) ID');
  if (clientSecret.length < 8 || clientSecret.startsWith('replace-')) throw new Error('The selected site check requires M365_CLIENT_SECRET to be a generated client secret');
  if (clientId.toLowerCase() === (env.ENTRA_WEB_CLIENT_ID ?? '').toLowerCase()) throw new Error('The Microsoft 365 application must not be the web sign-in application');
  return {
    tenantId: tenantId.toLowerCase(), clientId: clientId.toLowerCase(), clientSecret, credentialReference: SELECTED_SITE_CREDENTIAL_REFERENCE,
    negativeControlSiteUrl: control, authorityRoot: testOrigin(env, 'ENTRA_WEB_AUTHORITY_ROOT', DEFAULT_AUTHORITY_ROOT),
    graphRoot: testOrigin(env, 'M365_GRAPH_ROOT', DEFAULT_GRAPH_ROOT),
  };
}

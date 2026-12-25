import { runtimeDatabaseUrl } from './database-url.js';
import { z } from 'zod';
import { staffOidcConfig } from './staff-oidc-config.js';
import { selectedSiteConfig } from './selected-site-config.js';
import { tenantConsentConfig } from './tenant-consent-config.js';
import { feeInvoiceAutomationPolicy } from './fee-invoice-automation-config.js';
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.url().refine(value => URL.canParse(value) && ['postgres:', 'postgresql:'].includes(new URL(value).protocol)), REDIS_URL: z.url().refine(value => URL.canParse(value) && ['redis:', 'rediss:'].includes(new URL(value).protocol)),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  OBSERVABILITY_METRICS_TOKEN: z.preprocess(value => value === '' ? undefined : value, z.string().min(32).refine(value => !value.startsWith('replace-'), 'OBSERVABILITY_METRICS_TOKEN must be generated').optional()),
  // The keys of the client contacts' sign-in apps are derived from it. A new value ends every app.
  PORTAL_SECOND_STEP_KEY: z.preprocess(value => value === '' ? undefined : value, z.string().min(32).refine(value => !value.startsWith('replace-'), 'PORTAL_SECOND_STEP_KEY must be generated').optional()),
  OBSERVABILITY_METRICS_HOST: z.string().min(1).default('127.0.0.1'),
  OBSERVABILITY_METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9101),
  CLAMAV_HOST: z.string().min(1).default('127.0.0.1'),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DEV_AUTH_ENABLED: z.enum(['true', 'false']).default('false'),
  STORAGE_PROVIDER: z.enum(['graph', 'local-s3']).optional(),
  NOTIFICATION_PROVIDER: z.enum(['disabled', 'graph']).default('disabled'),
  M365_MAIL_TENANT_ID: z.preprocess(value => value === '' ? undefined : value, z.uuid().optional()),
  M365_MAIL_CLIENT_ID: z.preprocess(value => value === '' ? undefined : value, z.uuid().optional()),
  M365_MAIL_CLIENT_SECRET: z.preprocess(value => value === '' ? undefined : value, z.string().min(1).optional()),
  M365_NOTIFICATION_SENDER: z.preprocess(value => value === '' ? undefined : value, z.string().email().optional()),
  AUTH_PROVIDER: z.enum(['entra', 'development']).optional(),
  WEB_ORIGIN: z.url().refine(value => {
    const origin = new URL(value);
    return ['http:', 'https:'].includes(origin.protocol) && origin.origin === value;
  }, 'WEB_ORIGIN must be an HTTP(S) origin without a path, query or fragment').default('http://127.0.0.1:4200'),
  HOST: z.string().default('127.0.0.1'),
  /** Addresses or ranges of the proxies in front of the API, separated by commas. Only they may state the address of a caller. */
  TRUSTED_PROXIES: z.string().default('').transform(value => value.split(',').map(item => item.trim()).filter(Boolean))
    .pipe(z.array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]).refine(value => !value.endsWith('/0'), 'A trusted proxy cannot be every address'))),
  /** The folder with the built interfaces (`dist`). Set, the API serves them; empty, another web server does. */
  WEB_ROOT: z.preprocess(value => value === '' ? undefined : value, z.string().min(1).optional()),
});
/** Without them a live installation cannot work. */
const PRODUCTION_KEYS = ['M365_TENANT_ID', 'M365_CLIENT_ID', 'M365_CLIENT_SECRET', 'ENTRA_API_AUDIENCE', 'ENTRA_API_SCOPE', 'ENTRA_BROWSER_CLIENT_ID', 'ENTRA_BROWSER_API_SCOPE', 'ENTRA_BROWSER_REDIRECT_URI', 'SHAREPOINT_DRIVE_ID', 'SHAREPOINT_FOLDER_ID', 'ONEDRIVE_DRIVE_ID', 'ONEDRIVE_FOLDER_ID', 'CLAMAV_HOST', 'CLAMAV_PORT'];

/** Every problem of the settings at once, in the order somebody would repair them. A message names a setting and never its value. */
export function configurationProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  return examine(env).problems;
}

function examine(env: NodeJS.ProcessEnv) {
  const problems: string[] = [];
  const attempt = <T>(read: () => T): T | undefined => {
    try { return read(); } catch (error) { problems.push((error as Error).message); return undefined; }
  };
  const url = attempt(() => runtimeDatabaseUrl(env));
  const refused = problems.length > 0;
  const parsed = schema.safeParse({ ...env, DATABASE_URL: url });
  if (!parsed.success) {
    // A refused database address is already named above.
    const keys = [...new Set(parsed.error.issues.map(issue => issue.path.join('.')))].filter(key => key !== 'DATABASE_URL' || !refused);
    if (keys.length) problems.push(`Invalid configuration keys: ${keys.join(', ')}`);
  }
  const production = env.NODE_ENV === 'production';
  if (production && (env.DEV_AUTH_ENABLED === 'true' || env.DEV_AUTH_TOKEN)) problems.push('Development authentication is forbidden in production');
  else if (env.DEV_AUTH_ENABLED === 'true' && (!env.DEV_AUTH_TOKEN || env.DEV_AUTH_TOKEN.startsWith('replace-')))
    problems.push('Development authentication requires a generated local token');
  if (production) {
    if (env.AUTH_PROVIDER !== 'entra' || env.STORAGE_PROVIDER !== 'graph') problems.push('Production requires Entra identity and Graph storage');
    if (parsed.success && new URL(parsed.data.WEB_ORIGIN).protocol !== 'https:') problems.push('Production WEB_ORIGIN requires HTTPS');
    const missing = PRODUCTION_KEYS.filter(key => !env[key]);
    if (!env.OBSERVABILITY_METRICS_TOKEN) missing.push('OBSERVABILITY_METRICS_TOKEN');
    // The worker signs nobody in and must not hold the key.
    if (!env.PORTAL_SECOND_STEP_KEY && env.SERVICE_NAME !== 'auditsphere-worker') missing.push('PORTAL_SECOND_STEP_KEY');
    if (missing.length) problems.push(`Missing production configuration: ${missing.join(', ')}`);
  }
  for (const read of [staffOidcConfig, tenantConsentConfig, selectedSiteConfig, feeInvoiceAutomationPolicy]) attempt(() => read(env));
  if (env.NOTIFICATION_PROVIDER === 'graph' && (!env.M365_MAIL_TENANT_ID || !env.M365_MAIL_CLIENT_ID || !env.M365_MAIL_CLIENT_SECRET || !env.M365_NOTIFICATION_SENDER))
    problems.push('Graph notifications require separate M365_MAIL credentials and M365_NOTIFICATION_SENDER');
  return { parsed, refused, problems: [...new Set(problems)] };
}

/** The settings, or one error that names everything to repair. */
export function readConfiguration(env: NodeJS.ProcessEnv = process.env) {
  const { parsed, problems, refused } = examine(env);
  // A refused database address is reported alone, before anything else is judged.
  if (refused) throw new Error(problems[0]);
  if (problems.length || !parsed.success) throw new Error(problems.join('; '));
  return parsed.data;
}

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import { scanBytesWithClamAv } from './clamav.js';
import { configurationProblems } from './config.js';
import { runtimeDatabaseUrl } from './database-url.js';

export type SetupFinding = { item: string; state: 'ok' | 'problem' | 'off'; text: string };
type Env = NodeJS.ProcessEnv;
const WAIT = 8_000;
const ok = (item: string, text: string): SetupFinding => ({ item, state: 'ok', text });
const problem = (item: string, text: string): SetupFinding => ({ item, state: 'problem', text });
const off = (item: string, text: string): SetupFinding => ({ item, state: 'off', text });
/** Only a code: a driver's own message may repeat an address or a user name. */
const codeOf = (error: unknown) => String((error as { code?: unknown } | null)?.code ?? (error as Error | null)?.name ?? 'unknown');

async function withDatabase<T>(env: Env, url: string, read: (client: Client) => Promise<T>): Promise<T> {
  const ssl = env.NODE_ENV === 'production'
    ? { rejectUnauthorized: true, ...(env.DATABASE_TLS_CA_FILE ? { ca: readFileSync(env.DATABASE_TLS_CA_FILE, 'utf8') } : {}) } : undefined;
  const client = new Client({ connectionString: url, connectionTimeoutMillis: WAIT, query_timeout: WAIT, ssl });
  await client.connect();
  try { return await read(client); } finally { await client.end(); }
}

async function database(env: Env): Promise<SetupFinding> {
  const item = 'Database';
  let url: string | undefined;
  try { url = runtimeDatabaseUrl(env); } catch { url = undefined; }
  if (!url) return problem(item, 'No usable address. Set DATABASE_URL, or WORKER_DATABASE_URL for the worker.');
  try {
    return await withDatabase(env, url, async client => {
      const { rows: [server] } = await client.query<{ version: number; login: string; owner: boolean; tables: number }>(`
        SELECT current_setting('server_version_num')::int AS version, current_user AS login,
          (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r') AS tables,
          (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = 'Engagement' AND pg_get_userbyid(c.relowner) = current_user) AS owner`);
      if (server!.version < 180_000) return problem(item, `PostgreSQL 18 or newer is needed; the server runs version ${Math.floor(server!.version / 10_000)}.`);
      if (!server!.tables) return problem(item, 'Reached, but it is empty. Run "bun run db:migrate", then "bun run db:grants".');
      if (server!.owner && env.NODE_ENV === 'production')
        return problem(item, 'This login owns the tables, so nothing limits the application. Use a separate login and run "bun run db:grants".');
      const { rows: [right] } = await client.query<{ allowed: boolean }>(`SELECT has_table_privilege(current_user, 'public."Engagement"', 'SELECT') AS allowed`);
      return right!.allowed ? ok(item, 'Reached, and the login can read the application tables.') : problem(item, 'Reached, but the login has no rights. Run "bun run db:grants".');
    });
  } catch (error) { return problem(item, `Not reached (${codeOf(error)}). Check the address, the password, the network and the certificate.`); }
}

/** Compares the database with the migrations of this release. Needs the migration login and the repository. */
async function migrations(env: Env, folder: string): Promise<SetupFinding> {
  const item = 'Database version';
  if (!env.MIGRATION_DATABASE_URL || !existsSync(folder)) return off(item, 'Not compared. It needs MIGRATION_DATABASE_URL and the repository.');
  const known = readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  try {
    return await withDatabase(env, env.MIGRATION_DATABASE_URL, async client => {
      const { rows: [table] } = await client.query<{ found: boolean }>(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS found`);
      const done = table!.found ? new Set((await client.query<{ migration_name: string }>(
        'SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).rows.map(row => row.migration_name)) : new Set<string>();
      const pending = known.filter(name => !done.has(name)).length;
      return pending ? problem(item, `${pending} of ${known.length} database updates are missing. Back up, then run "bun run db:migrate" and "bun run db:grants".`)
        : ok(item, `All ${known.length} database updates are installed.`);
    });
  } catch (error) { return problem(item, `The migration login did not reach the database (${codeOf(error)}).`); }
}

async function queue(env: Env): Promise<SetupFinding> {
  const item = 'Redis';
  if (!env.REDIS_URL || !/^rediss?:\/\//.test(env.REDIS_URL)) return problem(item, 'No usable address. Set REDIS_URL.');
  const redis = new Redis(env.REDIS_URL, { lazyConnect: true, connectTimeout: WAIT, commandTimeout: WAIT, maxRetriesPerRequest: 1, retryStrategy: () => null });
  redis.on('error', () => undefined);
  try {
    await redis.connect();
    const memory = await redis.info('memory');
    const policy = /^maxmemory_policy:(\S+)/m.exec(memory)?.[1];
    if (policy && policy !== 'noeviction') return problem(item, `Reached, but it may delete waiting jobs (${policy}). Set maxmemory-policy to noeviction.`);
    return ok(item, 'Reached. Waiting jobs are kept.');
  } catch (error) { return problem(item, `Not reached (${codeOf(error)}). Check REDIS_URL and the network.`); } finally { redis.disconnect(); }
}

async function virusScanner(env: Env): Promise<SetupFinding> {
  const item = 'Virus scanner';
  try {
    await scanBytesWithClamAv(Buffer.from('AuditSphere setup check'), { host: env.CLAMAV_HOST || '127.0.0.1', port: Number(env.CLAMAV_PORT || 3310), timeoutMs: WAIT });
    return ok(item, 'Reached, and it scanned a test text.');
  } catch { return problem(item, 'Not reached. Nobody can upload or open client files until it works. Check CLAMAV_HOST and CLAMAV_PORT.'); }
}

function webFiles(env: Env): SetupFinding {
  const item = 'Web pages';
  if (!env.WEB_ROOT) return off(item, 'WEB_ROOT is empty, so another web server must deliver the pages.');
  const missing = ['ui/browser', 'web/browser'].filter(folder => !existsSync(join(resolve(env.WEB_ROOT!, folder), 'index.html')));
  return missing.length ? problem(item, `No built pages in ${missing.join(' and ')} below WEB_ROOT. Run "bun run build".`) : ok(item, 'The API can deliver both interfaces.');
}

/** Asks Microsoft for a token with each application secret, which also shows an expired secret. Nothing is read or changed there. */
async function microsoft(env: Env, item: string, prefix: 'M365' | 'M365_MAIL', send: typeof fetch): Promise<SetupFinding> {
  const [tenant, client, secret] = ['TENANT_ID', 'CLIENT_ID', 'CLIENT_SECRET'].map(name => env[`${prefix}_${name}`]);
  if (!tenant || !client || !secret) return problem(item, `Set ${prefix}_TENANT_ID, ${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET.`);
  try {
    const answer = await send(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, { method: 'POST', signal: AbortSignal.timeout(WAIT),
      body: new URLSearchParams({ client_id: client, client_secret: secret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
    if (answer.ok) return ok(item, 'Microsoft accepts the application and its secret.');
    // AADSTS7000222 is an expired secret, 7000215 a wrong one.
    const reason = /AADSTS\d+/.exec(await answer.text())?.[0] ?? `HTTP ${answer.status}`;
    return problem(item, reason === 'AADSTS7000222' ? `The secret has expired. Create a new one and set ${prefix}_CLIENT_SECRET.` : `Microsoft refuses the application or its secret (${reason}).`);
  } catch (error) { return problem(item, `Microsoft was not reached (${codeOf(error)}). Allow login.microsoftonline.com and graph.microsoft.com.`); }
}

/** Reads the settings and tries every service that they name. It changes nothing and never repeats a secret. */
export async function checkSetup(env: Env = process.env, options: { migrationsFolder?: string; fetch?: typeof fetch } = {}): Promise<SetupFinding[]> {
  const problems = configurationProblems(env);
  const send = options.fetch ?? fetch;
  return [
    ...(problems.length ? problems.map(text => problem('Settings', text)) : [ok('Settings', 'Complete and valid.')]),
    ...await Promise.all([
      database(env), migrations(env, options.migrationsFolder ?? resolve('prisma/migrations')), queue(env), virusScanner(env), webFiles(env),
      env.STORAGE_PROVIDER === 'graph' ? microsoft(env, 'Microsoft 365 files', 'M365', send) : off('Microsoft 365 files', 'Files stay in the local test storage. Live use needs STORAGE_PROVIDER=graph.'),
      env.NOTIFICATION_PROVIDER === 'graph' ? microsoft(env, 'E-mail', 'M365_MAIL', send) : off('E-mail', 'No e-mail is sent. Set NOTIFICATION_PROVIDER=graph and the M365_MAIL settings.'),
    ]),
    env.ENTRA_SIGNING_AUTH_CONTEXT ? ok('Signing of reports', 'A Partner confirms the identity before signing.')
      : off('Signing of reports', 'ENTRA_SIGNING_AUTH_CONTEXT is empty, so no Partner can sign a report with a certificate.'),
  ];
}

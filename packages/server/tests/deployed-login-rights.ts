import { AsyncLocalStorage } from 'node:async_hooks';
import http from 'node:http';
import { resolve } from 'node:path';
import { plugin } from 'bun';
import pg from 'pg';
import { grantLoginRights, grantSetupRights, loginRoles, setupRole } from '../scripts/login-role-grants.js';

/**
 * Integration suites create their fixtures as the database owner, which hides a right the deployed logins lack.
 * Loaded before a suite, this lends every database connection taken while an HTTP request is served with the rights of
 * `auditsphere_api` (`auditsphere_setup` for setup routes in the suites about them), and every one taken by a job the worker process runs with those of `auditsphere_worker`.
 * Fixture code outside both keeps the owner's rights. A suite that signs in with a restricted login itself is left alone.
 */
type Login = (typeof loginRoles)[number] | typeof setupRole;
/** The routes that write the Microsoft 365 setup. In the suites about it they use the setup login; every other request keeps the API's. */
const SETUP_ROUTES = /^\/(?:api\/setup\/|auth\/m365-consent\/|api\/ui\/administration\/microsoft365(?:$|\?|\/(?:prepare|connect|verify|setup|resources|templates|archive-library\/save)\b))/;
const loginOf = (request: unknown): Login =>
  process.env.REQUEST_LOGIN === setupRole && SETUP_ROUTES.test((request as http.IncomingMessage).url ?? '') ? setupRole : 'auditsphere_api';
const active = new AsyncLocalStorage<Login>();

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
  const next = () => Reflect.apply(emit, this, [event, ...args]) as boolean;
  return event === 'request' ? active.run(loginOf(args[0]), next) : next();
};

/** What `worker.ts` calls, by compiled file: a function, a `Class.method`, or a factory that returns the job processor. */
const WORKER_JOBS: Record<string, string[]> = {
  // Automatic fee-invoice drafting is missing on purpose: it is off by default and reads letters that the worker login may
  // not read (login-table-rights.integration.ts). Its suite keeps the owner's rights.
  'modules/commercial/client-login-mail.js': ['ClientLoginMailService.deliver'],
  'modules/commercial/commercial-mail-delivery.js': ['CommercialMailDeliveryService.deliver', 'CommercialMailDeliveryService.expireStale'],
  'modules/fieldwork/import-worker.js': ['createTrialBalanceImportProcessor()'],
  'modules/fieldwork/ledger-proof-worker.js': ['calculatePendingProofs'],
  'modules/fieldwork/period-validation.js': ['validatePendingPeriods'],
  'modules/fieldwork/uploads.js': ['UploadSweepService.sweep'],
  'modules/governance/lifecycle.js': ['enforceComplianceArchiveDeadline'],
  'modules/microsoft365/workspace-provisioning.js': ['WorkspaceProvisioningService.provisionPending'],
  'modules/practice/expense-receipts.js': ['ExpenseReceiptService.sweep'],
  'modules/practice/native-local-task-reminder-worker.js': ['processNativeTaskReminderPass'],
  'modules/reporting/package-worker.js': ['calculatePendingPackages'],
  'modules/reporting/statement-render-worker.js': ['StatementRenderService.renderNext'],
  'platform/document-templates.js': ['sweepUnfinishedDocumentTemplateAssetUploads'],
  'platform/notifications.js': ['dispatchPendingNotifications'],
  'platform/observability/archive-deadlines.js': ['sampleArchiveDeadlines'],
  'platform/observability/repository-bindings.js': ['sampleRepositoryBindings'],
  'platform/observability/uncertain-outcomes.js': ['sampleUncertainOutcomes'],
  'platform/outbox.js': ['dispatchPendingOutbox'],
  'platform/scheduler.js': ['createScheduledDeadlineProcessor()', 'enqueueDueDeadlines'],
};
type Job = (this: unknown, ...args: unknown[]) => unknown;
const asWorker = (job: Job): Job => function (...args) { return active.run('auditsphere_worker', () => job.apply(this, args)); };
Object.assign(globalThis, { workerJob: asWorker, workerProcessor: (factory: Job): Job => (...args) => asWorker(factory(...args) as Job) });
const base = resolve('packages/server').replaceAll('\\', '/');
const jobFiles = Object.keys(WORKER_JOBS).map(file => file.slice(0, -3).replaceAll('/', '[\\\\/]')).join('|');
plugin({ name: 'worker login', setup(build) {
  // Suites import the compiled server or a source file.
  build.onLoad({ filter: new RegExp(`packages[\\\\/]server[\\\\/](?:dist|src)[\\\\/](?:${jobFiles})\\.[jt]s$`) }, async ({ path }) => {
    let contents = await Bun.file(path).text();
    const file = path.replaceAll('\\', '/').slice(base.length).replace(/^\/(?:dist|src)\//, '').replace(/ts$/, 'js');
    for (const job of WORKER_JOBS[file] ?? []) {
      const [name, method] = job.replace('()', '').split('.') as [string, string?], before = contents;
      if (method) {
        if (new RegExp(`\\b${name}\\b[^;]*\\bclass\\b|\\bclass ${name}\\b`).test(contents)) contents += `\n${name}.prototype.${method} = workerJob(${name}.prototype.${method});\n`;
      } else contents = contents.replace(new RegExp(`export (async )?function ${name}\\b`),
        (_, asynchronous = '') => `export const ${name} = ${job === name ? 'workerJob' : 'workerProcessor'}(${name}Own); ${asynchronous}function ${name}Own`);
      if (contents === before) throw new Error(`${path} no longer defines ${job}`);
    }
    return { contents, loader: path.endsWith('.ts') ? 'ts' : 'js' };
  });
} });

const provisioned = new Map<string, Promise<void>>();
/** One batch: a first connection that waited for hundreds of round trips could outlast Prisma's limit for starting a transaction. */
async function provision(connectionString: string) {
  const statements: string[] = [...loginRoles, setupRole].flatMap(role => [
    `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role} LOGIN NOINHERIT; END IF; END $$`,
    `GRANT USAGE ON SCHEMA public TO ${role}`]);
  const collect = { query: (sql: string) => { statements.push(sql); } } as unknown as Pick<pg.Client, 'query'>;
  await grantLoginRights(collect);
  await grantSetupRights(collect);
  const owner = new pg.Client({ connectionString });
  await owner.connect();
  try { await owner.query(statements.join(';\n')); } finally { await owner.end(); }
}

type Lent = pg.PoolClient & { lentAs?: Login | null };
type Callback = (error: Error | undefined, client?: pg.PoolClient, release?: pg.PoolClient['release']) => void;
const connect = pg.Pool.prototype.connect as (this: pg.Pool) => Promise<Lent>;
async function lend(pool: pg.Pool, login: Login | null) {
  const client = await connect.call(pool);
  const connectionString = pool.options.connectionString;
  if (!connectionString || new URL(connectionString).username.startsWith('auditsphere_')) return client;
  try {
    if (login) {
      if (!provisioned.has(connectionString)) provisioned.set(connectionString, provision(connectionString));
      await provisioned.get(connectionString);
    }
    if ((client.lentAs ?? null) !== login) {
      await client.query(login ? `SET ROLE ${login}` : 'RESET ROLE');
      client.lentAs = login;
    }
    return client;
  } catch (error) {
    client.release(error as Error);
    throw error;
  }
}
pg.Pool.prototype.connect = function (this: pg.Pool, callback?: Callback) {
  const lent = lend(this, active.getStore() ?? null);
  if (!callback) return lent;
  lent.then(client => callback(undefined, client, client.release), (error: Error) => callback(error));
  return undefined;
} as typeof pg.Pool.prototype.connect;

/** A refused right often reaches the suite as a general error, so name it in the log. */
const receive = pg.Connection.prototype.emit;
pg.Connection.prototype.emit = function (this: pg.Connection, event: string | symbol, ...args: unknown[]) {
  const error = args[0] as { code?: string; message?: string } | undefined;
  if (event === 'errorMessage' && error?.code === '42501') console.error(`Database right refused: ${error.message}`);
  return Reflect.apply(receive, this, [event, ...args]) as boolean;
};

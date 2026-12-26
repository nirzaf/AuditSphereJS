import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'bun:test';
import ts from 'typescript';
import { Client } from 'pg';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { checkSetup } from '../src/platform/setup-check.js';
import { applyLoginRights } from '../scripts/apply-login-rights.js';

/**
 * Most suites connect as the database owner, so a table that no login may touch goes unnoticed until deployment.
 * This compares every table the server source reads or writes with the rights `db:roles` really grants.
 * It checks the columns that a Prisma write names. Raw SQL is checked by table, so its columns need a run under the login.
 */
type Right = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
const RIGHTS: Right[] = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
const CALLS: Record<string, Right[]> = {
  findMany: ['SELECT'], findFirst: ['SELECT'], findUnique: ['SELECT'], findFirstOrThrow: ['SELECT'], findUniqueOrThrow: ['SELECT'],
  count: ['SELECT'], aggregate: ['SELECT'], groupBy: ['SELECT'], create: ['INSERT'], createMany: ['INSERT'], createManyAndReturn: ['INSERT'],
  update: ['UPDATE'], updateMany: ['UPDATE'], updateManyAndReturn: ['UPDATE'], upsert: ['INSERT', 'UPDATE'], delete: ['DELETE'], deleteMany: ['DELETE'],
};
const SQL: Record<string, Right> = { FROM: 'SELECT', JOIN: 'SELECT', INTO: 'INSERT', UPDATE: 'UPDATE', 'DELETE FROM': 'DELETE' };

type Login = 'auditsphere_api' | 'auditsphere_worker';
/**
 * Files that only the worker process runs, by path below packages/server/src. Every other file counts for the API.
 * Jobs in shared files run with the worker's rights in their own suites (deployed-login-rights.ts).
 */
const WORKER_ONLY = ['worker.ts', 'modules/commercial/client-login-mail.ts', 'modules/commercial/commercial-mail-delivery.ts',
  'modules/commercial/fee-invoice-drafting.ts', 'modules/fieldwork/import-worker.ts', 'modules/fieldwork/ledger-proof-worker.ts', 'modules/fieldwork/period-intake-worker.ts',
  'modules/practice/native-local-task-reminder-worker.ts', 'modules/reporting/package-worker.ts', 'modules/reporting/statement-render-worker.ts',
  'platform/observability/archive-deadlines.ts', 'platform/observability/repository-bindings.ts', 'platform/observability/uncertain-outcomes.ts'];
const loginOf = (file: string): Login => WORKER_ONLY.includes(file) ? 'auditsphere_worker' : 'auditsphere_api';
/** Rights left out on purpose, with the reason. An entry that is no longer needed fails the test. */
const withheld = (login: Login, reason: string, rights: string[]) => rights.map(right => [`${login} ${right}`, reason] as const);
const SETUP = 'Only the setup login writes the Microsoft 365 setup (docs/microsoft365/permission-matrix.md)';
const WITHHELD = new Map<string, string>([
  ...withheld('auditsphere_api', SETUP, [
    'M365AdministratorBootstrap SELECT', 'M365AdministratorBootstrap INSERT', 'M365ConnectionRevision INSERT', 'M365ConnectionRevision UPDATE',
    'M365FirmWorkspaceConfiguration INSERT', 'M365FirmWorkspaceConfiguration UPDATE', 'M365FolderTemplateVersion INSERT', 'M365FolderTemplateVersion UPDATE',
    'M365IntegrationVerificationEvidence INSERT', 'M365SetupDraft INSERT', 'M365SetupDraft UPDATE', 'M365SetupSession SELECT', 'M365SetupSession INSERT',
    'M365SetupSession UPDATE', 'M365TenantCapabilityVerification INSERT', 'M365TenantConsentAttempt INSERT', 'M365TenantConsentAttempt UPDATE',
    'M365AdministrationEvent setupDraftId INSERT', 'M365AdministrationEvent setupRequestHash INSERT', 'M365AdministrationEvent setupRequestId INSERT',
    'M365AdministrationEvent setupRevisionAfter INSERT', 'M365ArchiveLibrary INSERT']),
  ...withheld('auditsphere_api', 'The worker publishes and completes operations. No route calls the evidence-based reconciliation that also writes these columns', [
    'OutboxEvent publishedAt UPDATE', 'OutboxEvent completedAt UPDATE', 'OutboxEvent dispatchClaimToken UPDATE', 'OutboxEvent dispatchClaimExpiresAt UPDATE',
    'background_operations completedAt UPDATE', 'background_operations progressRows UPDATE', 'background_operations result UPDATE']),
  ...withheld('auditsphere_api', 'The API queues and reads a package text; the worker renders it', ['PackageTextRender UPDATE']),
  ...withheld('auditsphere_worker', 'The guard reads the pin on insert only, and the worker only updates a render', ['StatementPin SELECT']),
  ...withheld('auditsphere_worker', 'Only suites call this function; delivery uses start_commercial_mail and finish_commercial_mail, which carry their own rights', [
    'commercial_mail_facts_for EXECUTE', 'Lead SELECT', 'Opportunity SELECT', 'OpportunityProposal SELECT', 'CommercialDocument SELECT',
    'ClientContact SELECT', 'ClientContact UPDATE', 'ClientContactRouting SELECT', 'ClientContactRouting UPDATE']),
  ...withheld('auditsphere_worker', 'Automatic fee-invoice drafting is off by default and does not work under this login. It checks letter and signed PDF bytes, which the worker may not read (docs/microsoft365/permission-matrix.md)', [
    'FeeInvoiceDraftOperation SELECT', 'FeeInvoiceDraftOperation INSERT', 'FeeInvoiceDraftOperation UPDATE', 'EngagementFeeAgreement SELECT',
    'FeeMilestone SELECT', 'FeeMilestone UPDATE', 'Firm UPDATE']),
  ...withheld('auditsphere_api', 'The setup check reads it with the migration login', ['_prisma_migrations SELECT']),
  ...withheld('auditsphere_api', 'Only the worker sends queued mail', ['outbound_recipients_current EXECUTE']),
]);

const root = resolve('packages/server/src');
const sources = () => (readdirSync(root, { recursive: true }) as string[]).map(file => file.replaceAll('\\', '/'))
  .filter(file => file.endsWith('.ts') && !file.startsWith('generated/'));

function uses(source: string, tables: Set<string>, models: Map<string, string>) {
  const found = new Set<string>();
  const add = (table: string | undefined, rights: Right[]) => { if (table) for (const right of rights) found.add(`${table} ${right}`); };
  for (const match of source.matchAll(new RegExp(`\\.\\s*(\\w+)\\s*\\.\\s*(${Object.keys(CALLS).join('|')})\\s*\\(`, 'g')))
    add(models.get(match[1]!), CALLS[match[2]!]!);
  for (const match of source.matchAll(/\b(DELETE FROM|FROM|JOIN|INTO|UPDATE)\s+(?:ONLY\s+)?(?:public\.)?"?(\w+)"?/g))
    if (tables.has(match[2]!)) add(match[2], match[1] === 'FROM' && source.slice(match.index - 7, match.index) === 'DELETE ' ? ['DELETE'] : [SQL[match[1]!]!]);
  // A row lock needs an update right on at least one column of the locked table.
  for (const match of source.matchAll(/`([^`]*\bFOR\s+(?:NO KEY UPDATE|UPDATE|KEY SHARE|SHARE)\b(?:\s+OF\s+(\w+))?[^`]*)`/g)) {
    const from = [...match[1]!.matchAll(/\b(?:FROM|JOIN)\s+(?:public\.)?"?(\w+)"?(?:\s+(?:AS\s+)?(\w+))?/g)];
    const locked = match[2] ? from.filter(row => row[2] === match[2]) : from.slice(0, 1);
    for (const row of locked) if (tables.has(row[1]!)) add(row[1], ['UPDATE']);
  }
  return found;
}

/** `Table column RIGHT` for each column that a Prisma create or update names directly. A spread or a variable is not followed. */
function columns(file: string, source: string, models: Map<string, string>) {
  const found = new Set<string>();
  const keys = (node: ts.Expression | undefined): string[] => node && ts.isArrayLiteralExpression(node) ? node.elements.flatMap(keys)
    : node && ts.isObjectLiteralExpression(node) ? node.properties.flatMap(row => row.name && (ts.isIdentifier(row.name) || ts.isStringLiteral(row.name)) ? [row.name.text] : []) : [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isPropertyAccessExpression(node.expression.expression)) {
      const table = models.get(node.expression.expression.name.text), call = node.expression.name.text, input = node.arguments[0];
      if (table && /^(create|update|upsert)/.test(call) && input && ts.isObjectLiteralExpression(input)) {
        const part = (name: string) => input.properties.find((row): row is ts.PropertyAssignment => ts.isPropertyAssignment(row) && ts.isIdentifier(row.name) && row.name.text === name)?.initializer;
        for (const [name, right] of call === 'upsert' ? [['create', 'INSERT'], ['update', 'UPDATE']] as const : [['data', call.startsWith('create') ? 'INSERT' : 'UPDATE']] as const)
          for (const key of keys(part(name))) found.add(`${table} ${key} ${right}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return found;
}

test('every table and column the server uses is granted to the login that runs it', async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner')
    .withPassword(randomBytes(16).toString('hex')).start();
  const directory = mkdtempSync(resolve(tmpdir(), 'login-rights-'));
  const client = new Client({ connectionString: container.getConnectionUri() });
  try {
    const uri = container.getConnectionUri();
    const cli = resolve('node_modules/prisma', (JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')) as { bin: { prisma: string } }).bin.prisma);
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'],
      { env: { ...process.env, DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 90_000, stdio: 'pipe' });
    const api = new URL(uri);
    api.username = 'auditsphere_api';
    api.password = randomBytes(24).toString('hex');
    writeFileSync(resolve(directory, '.env'), '', { mode: 0o600 });
    execFileSync(process.execPath, ['--no-env-file', resolve('packages/server/scripts/provision-local-roles.ts')],
      { cwd: directory, timeout: 45_000, stdio: 'ignore', env: { PATH: process.env.PATH, MIGRATION_DATABASE_URL: uri, DATABASE_URL: api.href } });
    // The setup check says the same about this database as an operator would find out.
    const about = async (item: string, settings: Record<string, string>) => {
      const found = (await checkSetup(settings, { fetch: (() => assert.fail('no network')) as unknown as typeof fetch })).find(finding => finding.item === item)!;
      return `${found.state}: ${found.text}`;
    };
    const updates = readdirSync('prisma/migrations', { withFileTypes: true }).filter(entry => entry.isDirectory()).length;
    assert.equal(await about('Database', { DATABASE_URL: api.href }), 'ok: Reached, and the login can read the application tables.');
    assert.equal(await about('Database version', { DATABASE_URL: api.href, MIGRATION_DATABASE_URL: uri }), `ok: All ${updates} database updates are installed.`);
    const empty = new URL(uri);
    empty.pathname = '/template1';
    assert.match(await about('Database', { DATABASE_URL: empty.href }), /^problem: Reached, but it is empty\. Run "bun run db:migrate"/);
    assert.match(await about('Database version', { DATABASE_URL: api.href, MIGRATION_DATABASE_URL: empty.href }), new RegExp(`^problem: ${updates} of ${updates} database updates are missing`));
    await client.connect();
    const { rows } = await client.query<{ name: string; login: string; rights: Right[] }>(`
      SELECT c.relname AS name, l.login, ARRAY(SELECT r FROM unnest($1::text[]) r WHERE has_table_privilege(l.login, c.oid, r)
        OR (r <> 'DELETE' AND has_any_column_privilege(l.login, c.oid, r))) AS rights
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN unnest(ARRAY['auditsphere_api', 'auditsphere_worker']) l(login)
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'p')`, [RIGHTS]);
    const { rows: fields } = await client.query<{ name: string; login: string; kind: Right; allowed: boolean }>(`
      SELECT c.relname || ' ' || a.attname AS name, l.login, w.kind, has_column_privilege(l.login, c.oid, a.attnum, w.kind) AS allowed
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        CROSS JOIN unnest(ARRAY['auditsphere_api', 'auditsphere_worker']) l(login) CROSS JOIN unnest(ARRAY['INSERT', 'UPDATE']) w(kind)
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`);
    const column = new Map(fields.map(row => [`${row.login} ${row.name} ${row.kind}`, row.allowed]));
    const granted = new Set(rows.flatMap(row => row.rights.map(right => `${row.login} ${row.name} ${right}`)));
    const tables = new Set(rows.map(row => row.name));
    const models = new Map([...tables].map(name => [name[0]!.toLowerCase() + name.slice(1), name]));
    for (const match of readFileSync('prisma/schema.prisma', 'utf8').matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
      const mapped = /@@map\("(\w+)"\)/.exec(match[2]!)?.[1];
      if (mapped) models.set(match[1]![0]!.toLowerCase() + match[1]!.slice(1), mapped);
    }

    const { rows: functions } = await client.query<{ name: string; definer: boolean; body: string; callers: string[] }>(`
      SELECT p.proname AS name, p.prosecdef AS definer, p.prosrc AS body,
        ARRAY(SELECT l FROM unnest(ARRAY['auditsphere_api', 'auditsphere_worker']) l WHERE has_function_privilege(l, p.oid, 'EXECUTE')) AS callers
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`);
    const { rows: triggers } = await client.query<{ table: string; name: string; rights: Right[] }>(`
      SELECT c.relname AS table, p.proname AS name, array_remove(ARRAY[CASE WHEN t.tgtype & 4 > 0 THEN 'INSERT' END,
        CASE WHEN t.tgtype & 16 > 0 THEN 'UPDATE' END, CASE WHEN t.tgtype & 8 > 0 THEN 'DELETE' END], NULL) AS rights
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND n.nspname = 'public'`);
    const names = [...new Set(functions.map(row => row.name))];
    const called = (text: string) => names.filter(name => new RegExp(`\\b${name}\\s*\\(`).test(text));

    const missing = new Map<string, Set<string>>();
    let checked = 0;
    const need = (login: string, right: string, where: string) => {
      checked++;
      if (!granted.has(`${login} ${right}`)) missing.set(`${login} ${right}`, (missing.get(`${login} ${right}`) ?? new Set()).add(where));
    };
    /** A function that is not a security definer runs with the rights of the login that calls it, as do the ones it calls. */
    const follow = (login: string, start: string[], where: string, trigger: boolean) => {
      const seen = new Set<string>(), queue = [...start];
      while (queue.length) {
        const name = queue.pop()!;
        if (seen.has(name)) continue;
        seen.add(name);
        for (const fn of functions.filter(row => row.name === name)) {
          if (!(trigger && start.includes(name)) && !fn.callers.includes(login)) missing.set(`${login} ${name} EXECUTE`, (missing.get(`${login} ${name} EXECUTE`) ?? new Set()).add(where));
          if (fn.definer) continue;
          // One template per statement keeps each row lock with the tables of its own statement.
          const body = fn.body.replaceAll('`', '').replace(/--.*$/gm, '');
          for (const use of uses(body.split(';').map(part => `\`${part}\``).join('\n'), tables, models)) need(login, use, `${where} through ${name}`);
          queue.push(...called(body));
        }
      }
    };
    for (const file of sources()) {
      const source = readFileSync(resolve(root, file), 'utf8');
      const used = uses(source, tables, models), functionsUsed = called([...source.matchAll(/`([^`]*)`/g)].map(match => match[1]!).join('\n'));
      for (const use of used) need(loginOf(file), use, file);
      follow(loginOf(file), functionsUsed, file, false);
      for (const use of columns(file, source, models)) {
        const [table, , right] = use.split(' '), key = `${loginOf(file)} ${use}`;
        // A relation or a renamed column is not in the map; a table without the right at all is reported once above.
        if (column.get(key) === false && granted.has(`${loginOf(file)} ${table} ${right}`)) missing.set(key, (missing.get(key) ?? new Set()).add(file));
      }
    }
    for (const login of ['auditsphere_api', 'auditsphere_worker']) for (const trigger of triggers)
      if (trigger.rights.some(right => granted.has(`${login} ${trigger.table} ${right}`))) follow(login, [trigger.name], `trigger on ${trigger.table}`, true);
    assert.ok(checked > 1000, `The scan found only ${checked} table uses`);
    const unexplained = [...missing].filter(([key]) => !WITHHELD.has(key)).map(([key, files]) => `${key}: ${[...files].join(', ')}`).sort();
    assert.deepEqual(unexplained, [], 'Grant these rights in login-role-grants.ts or record why they are withheld');
    assert.deepEqual([...WITHHELD.keys()].filter(key => !missing.has(key)), [], 'These withheld rights are no longer used or are now granted');

    // The operator applies the same rights to any database, after naming it. The setup login gets what the API login lacks.
    const target = `${new URL(uri).host}/auditsphere`;
    for (const [confirm, setup] of [[undefined, undefined], ['other/auditsphere', undefined], [target, 'yes']] as const)
      await assert.rejects(applyLoginRights(uri, confirm, setup), /--confirm|--setup/);
    const role = async () => (await client.query<{ login: boolean }>("SELECT rolcanlogin AS login FROM pg_roles WHERE rolname = 'auditsphere_setup'")).rows;
    assert.deepEqual(await role(), []);
    assert.deepEqual(await applyLoginRights(uri, target, undefined), { target, created: ['auditsphere_setup'] });
    assert.deepEqual(await role(), [{ login: false }], 'a new login cannot connect before the operator opens it');
    for (const [key, reason] of WITHHELD) if (reason === SETUP) {
      const [, table, field, right] = /^\S+ (\S+)(?: (\S+))? (\S+)$/.exec(key)!;
      const { rows: [answer] } = await client.query<{ setup: boolean; api: boolean }>(field
        ? "SELECT has_column_privilege('auditsphere_setup', $1, $2, $3) AS setup, has_column_privilege('auditsphere_api', $1, $2, $3) AS api"
        : "SELECT has_any_column_privilege('auditsphere_setup', $1, $2) AS setup, has_any_column_privilege('auditsphere_api', $1, $2) AS api",
        field ? [`"${table}"`, field, right] : [`"${table}"`, right]);
      assert.deepEqual([key, answer], [key, { setup: true, api: false }]);
    }
    const password = randomBytes(24).toString('hex');
    await client.query(`ALTER ROLE auditsphere_setup PASSWORD '${password}'`);
    await applyLoginRights(uri, target, 'open');
    const setupUrl = new URL(uri);
    setupUrl.username = 'auditsphere_setup';
    setupUrl.password = password;
    const operator = new Client({ connectionString: setupUrl.href });
    const ended = new Promise(done => operator.on('error', done));
    await operator.connect();
    await operator.query('SELECT 1 FROM "M365SetupDraft", "Engagement" LIMIT 0');
    await assert.rejects(operator.query('SET ROLE auditsphere_api'), /permission denied/);
    await assert.rejects(operator.query('DELETE FROM "M365SetupDraft"'), /permission denied/);
    await applyLoginRights(uri, target, 'closed');
    await ended;
    await assert.rejects(new Client({ connectionString: setupUrl.href }).connect(), /not permitted to log in/);
    await client.query('ALTER ROLE auditsphere_worker CREATEDB');
    await assert.rejects(applyLoginRights(uri, target, undefined), /auditsphere_worker has administrative rights/);
  } finally {
    await client.end().catch(() => undefined);
    await container.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}, 180_000);

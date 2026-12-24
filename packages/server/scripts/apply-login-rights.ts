import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { grantLoginRights, grantSetupRights, loginRoles, setupRole } from './login-role-grants.js';

/**
 * Applies the table rights of the deployed logins to any database, for example staging. It never sets a password and
 * never touches data. A login that does not exist yet is created without permission to connect.
 *
 *   MIGRATION_DATABASE_URL=<owner> bun run db:grants --confirm <host>/<database> [--setup open|closed]
 */
export async function applyLoginRights(ownerUrl: string, confirm: string | undefined, setup: string | undefined) {
  const url = new URL(ownerUrl), target = `${url.host}${url.pathname}`;
  if (confirm !== target) throw new Error(`Repeat the database to change: --confirm ${target}`);
  if (setup !== undefined && setup !== 'open' && setup !== 'closed') throw new Error('Use --setup open or --setup closed');
  const client = new Client({ connectionString: ownerUrl }), created: string[] = [];
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const role of [...loginRoles, setupRole]) {
      const unsafe = 'rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls';
      const { rows: [found] } = await client.query<{ unsafe: boolean }>(`SELECT ${unsafe} AS unsafe FROM pg_roles WHERE rolname = $1`, [role]);
      if (found?.unsafe) throw new Error(`${role} has administrative rights. Remove them first.`);
      if (!found) { await client.query(`CREATE ROLE ${role} NOLOGIN NOINHERIT`); created.push(role); }
      await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    }
    await grantLoginRights(client);
    await grantSetupRights(client);
    if (setup) await client.query(`ALTER ROLE ${setupRole} ${setup === 'open' ? 'LOGIN' : 'NOLOGIN'}`);
    // Ending the setup also ends what is still connected with it.
    if (setup === 'closed') await client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1', [setupRole]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; } finally { await client.end(); }
  return { target, created };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const option = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] ?? ''; };
  const ownerUrl = process.env.MIGRATION_DATABASE_URL;
  try {
    if (!ownerUrl) throw new Error('Set MIGRATION_DATABASE_URL to the database owner');
    const { target, created } = await applyLoginRights(ownerUrl, option('--confirm'), option('--setup'));
    console.log(`Login rights applied to ${target}.`);
    if (created.length) console.log(`Created without permission to connect: ${created.join(', ')}. Give each a password and LOGIN.`);
  } catch (error) { console.error(error instanceof Error ? error.message : 'The rights could not be applied'); process.exitCode = 1; }
}

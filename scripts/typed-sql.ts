// Prisma TypedSQL snapshot (spike SPK-07).
//
// `prisma generate --sql` must introspect every prisma/sql/*.sql file against a live, migrated
// PostgreSQL. The static, unit and Docker builds compile without a database, and a plain
// `prisma generate` removes the sql module from the generated client. So the typed query
// functions are generated here, against a throwaway database, and committed under
// packages/server/src/typed-sql/generated as Prisma wrote them (never edited by hand).
//
//   bun scripts/typed-sql.ts generate   regenerate the committed snapshot
//   bun scripts/typed-sql.ts check      fail when the snapshot differs from a fresh generation
//
// TYPED_SQL_DATABASE_URL points at a PostgreSQL to migrate and introspect; without it a
// postgres:18.6 Testcontainers database is started and removed.
import { comparableSnapshot } from './typed-sql-snapshot.ts';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const mode = process.argv[2];
if (!['generate', 'check'].includes(mode)) throw new Error('Expected generate or check');

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const generatedClient = 'packages/server/src/generated/prisma';
const snapshot = 'packages/server/src/typed-sql/generated';

function files(root: string) {
  if (!existsSync(root)) return new Map();
  return new Map(readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => {
      const path = join(entry.parentPath, entry.name);
      const name = path.slice(root.length + 1);
      return [name, comparableSnapshot(name, readFileSync(path, 'utf8'))];
    }));
}

async function withDatabase(work: (uri: string) => Promise<void>) {
  if (process.env.TYPED_SQL_DATABASE_URL) return work(process.env.TYPED_SQL_DATABASE_URL);
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('typed_sql').withUsername('owner')
    .withPassword(randomBytes(24).toString('hex')).start();
  try { return await work(container.getConnectionUri()); } finally { await container.stop(); }
}

await withDatabase(async uri => {
  const env = { ...process.env, DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
  execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, stdio: 'pipe', timeout: 120_000 });
  execFileSync(process.execPath, [cli, 'generate', '--sql'], { env, stdio: 'pipe', timeout: 120_000 });
});

// Prisma writes sql.ts (the barrel) and sql/<query>.ts next to the client.
const staging = mkdtempSync(join(tmpdir(), 'typed-sql-'));
try {
  cpSync(join(generatedClient, 'sql.ts'), join(staging, 'sql.ts'));
  cpSync(join(generatedClient, 'sql'), join(staging, 'sql'), { recursive: true });
  const fresh = files(staging);
  if (mode === 'generate') {
    rmSync(snapshot, { recursive: true, force: true });
    cpSync(staging, snapshot, { recursive: true });
    console.log(`TypedSQL snapshot generated: ${fresh.size} files`);
  } else {
    const committed = files(snapshot);
    const drift = [...new Set([...fresh.keys(), ...committed.keys()])].filter(name => fresh.get(name) !== committed.get(name));
    if (drift.length) throw new Error(`TypedSQL snapshot drift in ${drift.join(', ')}: run bun run db:typed-sql`);
    console.log('TypedSQL snapshot matches prisma/sql and the migrated schema');
  }
} finally {
  rmSync(staging, { recursive: true, force: true });
}

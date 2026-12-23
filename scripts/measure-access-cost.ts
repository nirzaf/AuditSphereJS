/**
 * Latency and database queries per request for one public, one staff and one portal read, on a disposable PostgreSQL.
 * Run after `bun --bun run build:server`: bun --tsconfig-override=tsconfig.tests.json scripts/measure-access-cost.ts
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { startedApi } from '../apps/api/tests/route-inventory.js';

const WARMUP = 20;
const SAMPLES = 200;
const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_access_cost')
  .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
try {
  const uri = container.getConnectionUri();
  const env = { NODE_ENV: 'test', SERVICE_NAME: 'access-cost', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
    AUTH_PROVIDER: 'development', WEB_ORIGIN: 'http://127.0.0.1:4200' };
  execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, ...env }, timeout: 90_000, stdio: 'pipe' });
  Object.assign(process.env, env);

  // Count every statement sent on the server package's own PostgreSQL driver, transaction control included.
  const pg = createRequire(resolve('packages/server/package.json'))('pg') as { Client: { prototype: { query: (...args: unknown[]) => unknown } } };
  const send = pg.Client.prototype.query;
  let queries = 0;
  pg.Client.prototype.query = function (this: unknown, ...args: unknown[]) { queries += 1; return send.apply(this, args); };

  const { app } = await startedApi();
  const { db, fixtureUser, STAFF_SESSION_COOKIE } = await import('@auditsphere/server');
  const server = app.getHttpAdapter().getInstance();
  server.log.level = 'silent';

  const firm = randomUUID(), portalUser = randomUUID();
  const staff = randomBytes(32).toString('hex'), portal = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 3_600_000);
  await db.firm.create({ data: { id: firm, name: 'Measured firm' } });
  await db.user.create({ data: { id: fixtureUser, email: 'partner@cost.test', displayName: 'Cost Partner', role: 'APPROVER' } });
  await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId: firm, grantedBy: fixtureUser, reason: 'Measurement' } as never });
  await db.staffSession.create({ data: { userId: fixtureUser, tokenHash: sha256(staff), expiresAt } });
  await db.portalUser.create({ data: { id: portalUser, email: 'client@cost.test', mustChangePassword: false } });
  await db.portalSession.create({ data: { portalUserId: portalUser, tokenHash: sha256(portal), csrfHash: sha256(randomUUID()), mustChangePassword: false, expiresAt } });

  const cases = [
    { name: 'public', url: '/api/v1/system/version', cookie: '' },
    { name: 'staff read', url: '/api/ui/session', cookie: `${STAFF_SESSION_COOKIE}=${staff}` },
    { name: 'portal read, service-checked', url: '/api/ui/portal/branding', cookie: `auditsphere_portal_session=${portal}` },
    { name: 'portal read, guarded', url: '/api/ui/portal/session', cookie: `auditsphere_portal_session=${portal}` },
  ];
  let call = 0;
  for (const { name, url, cookie } of cases) {
    const times: number[] = [];
    const counts: number[] = [];
    let status = 0;
    for (let index = 0; index < WARMUP + SAMPLES; index += 1) {
      call += 1;
      const before = queries, started = performance.now();
      const response = await server.inject({ method: 'GET', url, headers: { cookie },
        remoteAddress: `10.0.${call >> 8 & 255}.${call & 255}` });
      if (index < WARMUP) continue;
      times.push(performance.now() - started);
      counts.push(queries - before);
      status = response.statusCode;
    }
    times.sort((a, b) => a - b);
    counts.sort((a, b) => a - b);
    console.log(JSON.stringify({ name, url, status, samples: SAMPLES,
      medianMs: Number(times[SAMPLES / 2]!.toFixed(2)), p95Ms: Number(times[SAMPLES * 0.95]!.toFixed(2)),
      queriesPerRequest: counts[SAMPLES / 2] }));
  }
  await app.close();
  await db.$disconnect();
} finally {
  await container.stop();
}

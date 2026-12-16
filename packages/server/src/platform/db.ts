import 'dotenv/config';
import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool, type Client, type PoolConfig } from 'pg';
import { readFileSync } from 'node:fs';
import { operationalMetrics } from './observability/metrics.js';
import { safeOperationalCode } from './observability/logging.js';
const poolMax = Number(process.env.DATABASE_POOL_MAX || 10);
if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 50) throw new Error('DATABASE_POOL_MAX must be 1–50');
const poolConfig = {
  // pg-pool 3.14 awaits this hook before lending a new connection. An error
  // discards that connection. The pinned PrismaPg TIMESTAMPTZ parser treats
  // the server's wall time as UTC, so +03:00 would otherwise move an instant
  // three hours forward. Run after startup options; never edit the DSN.
  onConnect: async (client: Client) => {
    await client.query("SET TIME ZONE 'UTC'");
  },
  connectionString: process.env.SERVICE_NAME === 'auditsphere-worker' ? process.env.WORKER_DATABASE_URL || process.env.DATABASE_URL : process.env.DATABASE_URL,
  max: poolMax,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true, ...(process.env.DATABASE_TLS_CA_FILE ? { ca: readFileSync(process.env.DATABASE_TLS_CA_FILE, 'utf8') } : {}) } : undefined,
  application_name: process.env.SERVICE_NAME || 'auditsphere',
} satisfies PoolConfig & { onConnect: (client: Client) => Promise<void> };
export const databasePool = new Pool(poolConfig);
databasePool.on('error', error => {
  operationalMetrics.setDependency('postgres', 'down');
  console.error(JSON.stringify({ event: 'dependency.pool_error', dependency: 'postgres', errorCode: safeOperationalCode(error, 'DATABASE_POOL_ERROR'), action: 'Check PostgreSQL availability and pool pressure; request and queue state remains correlated by request ID.' }));
});
export const db = new PrismaClient({ adapter: new PrismaPg(databasePool as unknown as ConstructorParameters<typeof PrismaPg>[0], { disposeExternalPool: true }) });

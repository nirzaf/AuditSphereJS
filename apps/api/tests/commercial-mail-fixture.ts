import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type { CommercialMailDeliveryService } from '@auditsphere/server';

export function commercialWorker(uri: string) {
  const api = new URL(uri);
  api.username = 'auditsphere_api';
  api.password = randomBytes(24).toString('hex');
  const worker = new URL(uri);
  worker.username = 'auditsphere_worker';
  worker.password = randomBytes(24).toString('hex');
  const roleDir = mkdtempSync(resolve(tmpdir(), 'commercial-worker-'));
  try {
    writeFileSync(resolve(roleDir, '.env'), '', { mode: 0o600 });
    execFileSync(process.execPath, ['--no-env-file', resolve('packages/server/scripts/provision-local-roles.ts')], {
      cwd: roleDir, timeout: 45_000, stdio: 'ignore',
      env: { PATH: process.env.PATH, MIGRATION_DATABASE_URL: uri, DATABASE_URL: api.href, WORKER_DATABASE_URL: worker.href },
    });
  } finally {
    rmSync(roleDir, { recursive: true, force: true });
  }
  const run = async (action: 'disabled' | 'accept' | 'reject' | 'unknown' | 'preflight') => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--no-env-file', resolve('apps/api/tests/commercial-mail-worker.ts'), action], {
      cwd: tmpdir(), timeout: 30_000, env: { PATH: process.env.PATH, NODE_ENV: 'test', DOTENV_CONFIG_PATH: resolve(roleDir, 'empty.env'),
        DATABASE_URL: worker.href, NOTIFICATION_PROVIDER: 'disabled' },
    });
    return JSON.parse(stdout.trim()) as Awaited<ReturnType<CommercialMailDeliveryService['deliver']>> & { sent: string[] };
  };
  const rearm = async (firmId: string, userId: string, notification: string) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--no-env-file', resolve('apps/api/tests/commercial-mail-review.ts'),
      firmId, userId, notification], { cwd: tmpdir(), timeout: 30_000, env: {
      PATH: process.env.PATH, NODE_ENV: 'test', DOTENV_CONFIG_PATH: resolve(roleDir, 'empty.env'), DATABASE_URL: api.href,
    } });
    return JSON.parse(stdout.trim()) as boolean;
  };
  return { run, rearm };
}

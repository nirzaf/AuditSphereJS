// Runs a child script against a disposable database with only the provisioned
// auditsphere_api password login. The database must be named `auditsphere`.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

export async function runAsApiLogin(ownerUri: string, script: string, args: string[]): Promise<unknown> {
  const directory = mkdtempSync(resolve(tmpdir(), 'api-login-'));
  try {
    const api = new URL(ownerUri);
    api.username = 'auditsphere_api';
    api.password = randomBytes(24).toString('hex');
    writeFileSync(resolve(directory, '.env'), '', { mode: 0o600 });
    execFileSync(process.execPath, ['--no-env-file', resolve('packages/server/scripts/provision-local-roles.ts')], {
      cwd: directory, timeout: 45_000, stdio: 'ignore',
      env: { PATH: process.env.PATH, MIGRATION_DATABASE_URL: ownerUri, DATABASE_URL: api.href },
    });
    const { stdout } = await promisify(execFile)(process.execPath, ['--no-env-file', resolve(script), ...args],
      { timeout: 60_000, env: { PATH: process.env.PATH, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: api.href } });
    return JSON.parse(stdout.trim().split('\n').at(-1)!);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

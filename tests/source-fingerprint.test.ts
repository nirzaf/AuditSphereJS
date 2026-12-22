import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../scripts/source-fingerprint.ts', import.meta.url));
const scratch: string[] = [];

function put(cwd: string, path: string, bytes: string): void {
  const dest = join(cwd, path);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, bytes);
}

function fixture(): string {
  const cwd = mkdtempSync(join(tmpdir(), 'auditsphere-source-inputs-'));
  scratch.push(cwd);
  for (const path of ['package.json', 'bun.lock', 'bunfig.toml', '.npmrc', 'Dockerfile', '.dockerignore',
    'angular.json', 'prisma.config.ts', 'tsconfig.json', 'tsconfig.server.json', 'tsconfig.tools.json',
    'apps/api/src/main.ts', 'packages/server/src/main.ts', 'scripts/compatibility-smoke.ts', 'prisma/schema.prisma']) {
    const bytes = path.endsWith('.json') ? '{}\n' : `# fixture: ${path}\n`;
    put(cwd, path, bytes);
  }
  return cwd;
}

function invocation(cwd: string) {
  return spawnSync(process.execPath, ['--no-env-file', '-e',
    `import { sourceFingerprint } from ${JSON.stringify(helper)}; console.log(sourceFingerprint());`],
  { cwd, encoding: 'utf8', timeout: 5_000 });
}

function fingerprint(cwd: string): string {
  const result = invocation(cwd);
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toMatch(/^[a-f0-9]{64}$/);
  return result.stdout.trim();
}

afterEach(() => {
  for (const cwd of scratch.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

describe('Linux compatibility image source evidence', () => {
  test('binds the checked-in Bun install configuration and rejects its absence', () => {
    const cwd = fixture();
    const before = fingerprint(cwd);
    put(cwd, '.npmrc', '# changed synthetic install instructions\n');
    expect(fingerprint(cwd)).not.toBe(before);
    rmSync(join(cwd, '.npmrc'));
    expect(invocation(cwd).status).not.toBe(0);
  });

  test('includes root TypeScript configs consumed by the same Docker glob', () => {
    const cwd = fixture();
    const before = fingerprint(cwd);
    put(cwd, 'tsconfig.tools.json', '{"fixture":"changed"}');
    const afterEdit = fingerprint(cwd);
    expect(afterEdit).not.toBe(before);
    put(cwd, 'tsconfig.worker-smoke.json', '{"fixture":"added"}');
    expect(fingerprint(cwd)).not.toBe(afterEdit);
    rmSync(join(cwd, 'tsconfig.worker-smoke.json'));
    expect(fingerprint(cwd)).toBe(afterEdit);
  });

  test('keeps ignored local and generated artifacts out of the source reading', () => {
    const cwd = fixture();
    const before = fingerprint(cwd);
    put(cwd, '.env', '# ignored fixture\n');
    put(cwd, 'apps/api/dist/local-fixture.js', 'ignored build output');
    put(cwd, 'packages/server/src/generated/local-fixture.ts', 'ignored generated code');
    expect(fingerprint(cwd)).toBe(before);
    put(cwd, 'packages/server/src/typed-sql/generated/local-fixture.ts', 'committed build input');
    expect(fingerprint(cwd)).not.toBe(before);
  });
});

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, delimiter } from 'node:path';
import { spawnSync } from 'node:child_process';

const [tool, ...args] = process.argv.slice(2);
const expected = readFileSync(new URL('../.node-version', import.meta.url), 'utf8').trim();
const explicit = process.env.AUDITSPHERE_NODE_BIN;
const command = process.platform === 'win32' ? 'node.exe' : 'node';
const candidates = explicit ? [resolve(explicit)] : (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(path => join(path, command));
const executable = candidates.find(path => {
  if (!existsSync(path)) return false;
  const result = spawnSync(path, ['-p', 'process.versions.bun ? "bun" : process.versions.node'], { encoding: 'utf8', timeout: 3_000 });
  return result.status === 0 && result.stdout.trim() === expected;
});
if (!executable) throw new Error(`The ${tool} test runner requires Node ${expected}. Set AUDITSPHERE_NODE_BIN to its executable if PATH is managed.`);
const entrypoints = {
  angular: ['node_modules/@angular/cli/bin/ng.js', 'test', 'web', '--watch=false'],
  playwright: ['node_modules/@playwright/test/cli.js', 'test'],
};
if (!Object.hasOwn(entrypoints, tool)) throw new Error(`Unknown Node-only test runner: ${tool}`);
const result = spawnSync(executable, [...entrypoints[tool], ...args], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

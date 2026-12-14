import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const integration = args[0] === '--integration';
const roots = ['tests', 'apps/api/tests', 'packages/server/tests'];
function units(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? units(path) : /\.test\.(?:ts|mjs)$/.test(path) ? [path] : [];
  });
}
const files = integration ? args.slice(1) : args.length ? args : roots.flatMap(units).sort();
if (!files.length) throw new Error('No explicit Bun test files were selected');
if (files.some(file => !/^(?:tests|apps\/api\/tests|packages\/server\/tests)\/[\w./-]+\.(?:ts|mjs)$/.test(file) || file.split('/').includes('..'))) {
  throw new Error('A test path is outside the test roots');
}
// Each integration file gets a fresh process, matching the isolation of the prior runner.
const groups = integration ? files.map(file => [file]) : [files];
let failed = false;
for (const group of groups) {
  const result = spawnSync(process.execPath, ['test', '--tsconfig-override=tsconfig.tests.json', '--max-concurrency=1', ...group.map(file => `./${file}`)], { stdio: 'inherit' });
  if (result.error) throw result.error;
  failed ||= result.status !== 0;
}
if (failed) process.exitCode = 1;

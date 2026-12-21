import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

interface Manifest {
  name: string;
  version: string;
  packageManager: string;
  engines: { bun?: string; node?: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}
const read = (path: string): Manifest => JSON.parse(readFileSync(path, 'utf8'));
const project = read('package.json');
assert.equal(process.versions.bun, project.engines.bun, 'Use the exact Bun runtime');
assert.equal(project.packageManager, `bun@${process.versions.bun}`);
const config = readFileSync('bunfig.toml', 'utf8');
assert.match(config, /^linker = "isolated"$/m);
assert.match(config, /^minimumReleaseAge = 86400$/m);
const lock = Bun.JSON5.parse(readFileSync('bun.lock', 'utf8')) as { packages: Record<string, unknown>; workspaces: Record<string, Manifest> };
assert.ok(Object.keys(lock.packages).length > 800, 'Expected the complete workspace lockfile');

// Only local workspace references may omit a stable, exact package version.
const workspaceNames = new Set(Object.values(lock.workspaces).map(workspace => workspace.name));
function verifyPin(name: string, version: string) {
  if (version === 'workspace:*' && workspaceNames.has(name)) return;
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, `${name} requires an exact stable version`);
}
for (const path of Object.keys(lock.workspaces)) {
  const manifest = read(join(path, 'package.json'));
  for (const group of [manifest.dependencies, manifest.devDependencies, manifest.optionalDependencies])
    for (const [name, version] of Object.entries(group ?? {})) verifyPin(name, version);
}
for (const denied of ['latest', '^1.2.3', '1.2.3-rc.1', 'workspace:*'])
  assert.throws(() => verifyPin('synthetic-external-package', denied), /exact stable version/);

// Inspect resolved peers and published engine ranges without importing dependencies.
const inspected = new Set();
function dependency(pkgDir: string, name: string) {
  let current = pkgDir;
  while (true) {
    const manifest = join(current, 'node_modules', name, 'package.json');
    if (existsSync(manifest)) return { manifest: read(manifest), directory: dirname(manifest) };
    const upper = dirname(current);
    if (upper === current) return null;
    current = upper;
  }
}
function inspect(path: string) {
  const manifest = join(path, 'package.json');
  if (!existsSync(manifest)) return;
  const pkgDir = realpathSync(path);
  if (inspected.has(pkgDir)) return;
  inspected.add(pkgDir);
  const pkg = read(manifest);
  if (pkg.engines?.bun) assert.ok(Bun.semver.satisfies(process.versions.bun, pkg.engines.bun), `${pkg.name} Bun engine ${pkg.engines.bun}`);
  // Keep the prior Node API compatibility floor; native Bun is additionally exercised by tests.
  if (pkg.engines?.node) assert.ok(Bun.semver.satisfies('24.21.0', pkg.engines.node), `${pkg.name} Node API baseline ${pkg.engines.node}`);
  for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
    const resolved = dependency(pkgDir, name);
    if (!resolved && pkg.peerDependenciesMeta?.[name]?.optional) continue;
    assert.ok(resolved && Bun.semver.satisfies(resolved.manifest.version, range), `${pkg.name} peer ${name}@${range} resolved to ${resolved?.manifest.version ?? 'missing'}`);
  }
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
    const target = dependency(pkgDir, name);
    if (target) inspect(target.directory);
  }
  scan(join(pkgDir, 'node_modules'));
}
function scan(path: string) {
  if (!existsSync(path)) return;
  for (const name of readdirSync(path)) {
    if (name.startsWith('.')) continue;
    if (name.startsWith('@')) for (const child of readdirSync(join(path, name))) inspect(join(path, name, child));
    else inspect(join(path, name));
  }
}
scan(resolve('node_modules'));
for (const root of ['apps', 'packages']) for (const name of readdirSync(root)) scan(join(resolve(root, name), 'node_modules'));
assert.ok(inspected.size > 500, 'Expected resolved peers and engines across the workspace');

const directory = mkdtempSync(join(tmpdir(), 'auditsphere-bun-policy-'));
const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
function install(...flags: string[]) {
  const result = spawnSync(process.execPath, ['install', '--ignore-scripts', '--no-cache', ...flags], { cwd: directory, encoding: 'utf8', timeout: 30_000 });
  if (result.error) throw result.error;
  return result;
}
try {
  const manifest = { name: 'auditsphere-test-policy', private: true, dependencies: { 'synthetic-policy-dependency': 'file:./dependency' } };
  mkdirSync(join(directory, 'dependency'));
  write(join(directory, 'dependency', 'package.json'), {
    name: 'synthetic-policy-dependency', version: '1.0.0', scripts: { postinstall: 'bun blocked.js' },
  });
  writeFileSync(join(directory, 'dependency', 'blocked.js'), "await Bun.write('unexpected-install-script', 'blocked');\n");
  write(join(directory, 'package.json'), manifest);
  assert.equal(install().status, 0, 'Synthetic lockfile must install');
  assert.ok(!existsSync(join(directory, 'node_modules', 'synthetic-policy-dependency', 'unexpected-install-script')), 'Dependency scripts must never execute');
  write(join(directory, 'package.json'), { ...manifest, dependencies: {} });
  assert.notEqual(install('--frozen-lockfile').status, 0, 'A changed manifest must not overwrite the frozen lockfile');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log('Bun runtime, locked dependency policy, peers and install denial checks passed.');

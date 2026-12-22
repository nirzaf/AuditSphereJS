import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
export function sourceFingerprint() {
  const paths = new Set(['package.json', 'bun.lock', 'bunfig.toml', '.npmrc', 'Dockerfile', '.dockerignore',
    'angular.json', 'prisma.config.ts', 'tsconfig.json', 'tsconfig.server.json']);
  // These configs are passed as root inputs using COPY tsconfig*.json in Dockerfile.
  for (const item of readdirSync('.', { withFileTypes: true })) {
    if (item.isFile() && /^tsconfig.*\.json$/.test(item.name)) paths.add(item.name);
  }
  function visit(base: string) { for (const item of readdirSync(base, { withFileTypes: true })) {
    if (['node_modules', 'dist'].includes(item.name)) continue;
    if (item.name === 'generated' && base !== 'packages/server/src/typed-sql') continue;
    const path = `${base}/${item.name}`;
    if (item.isDirectory()) visit(path); else paths.add(path);
  } }
  for (const directory of ['apps', 'packages', 'scripts', 'prisma']) visit(directory);
  const hash = createHash('sha256');
  for (const path of [...paths].sort()) hash.update(path).update('\0').update(readFileSync(path)).update('\0');
  return hash.digest('hex');
}
